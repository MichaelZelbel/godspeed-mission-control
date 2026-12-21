import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {briefing} from '../core/briefing.mjs';
import {hash} from '../core/records/store.mjs';
import {newsWindow,classify,thinCheck,MAX_GAP_DAYS} from '../core/briefing-news.mjs';import {draftItems,applyFindings} from '../core/briefing-cut.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';
import {words} from '../core/brief-words.mjs';
import {sentBrief} from '../core/brief-sent.mjs';
import {jsonWriter} from './brief-draft.mjs';
import {WRITER_OUTPUT_TOKENS,THINKING_TOKENS} from '../core/brief-writing.mjs';
import {addItems,saveBriefSource,writeStatus} from '../core/brief-items.mjs';
import {saveArea,useWorldTools} from '../core/brief-world.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {assertNoErrorSentence} from './no-error-sentence.mjs';
// Issue #387: on 10 November 2026 the brief went out at 153 words. Repair cut both numbered items
// over a wording nit each, week-old news counted as new without its date, a partly read pool was
// never widened, and the thin result passed every check.
const NOW=new Date('2026-11-10T06:00:00Z'),FUTURE='2099-01-01T00:00:00Z';
const HEALTH='No fresh fictional health observations are available.';
const workspace=name=>{const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-'+name+'-')));return {store,query:new QueryService(store)};};
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const fail=(findings)=>({passed:false,reason:'A fictional sentence reads wrong.',rejection_scope:'non-source',rejected_source_ids:[],findings});
const run=async(store,query,{write,check=()=>pass,repair=()=>({sentence:''}),now=NOW,job='brief-387'})=>{
 const calls=[];
 const provider=async input=>{
  calls.push(input);
  if(input.kind==='brief-verification')return check(input);
  if(input.kind==='brief-sentence-repair')return repair(input);
  return write(input);
 };
 const result=await briefing({kind:'morning-brief',id:job},{store,query,provider:jsonWriter(provider),now});
 const note=result.brief_day?sentNote(store,result):null;
 return {result,note,calls,writes:calls.filter(c=>c.kind==='morning-brief'),receipt:kind=>store.list('job_receipts').filter(r=>r.kind===kind).at(-1)};
};

// The 10 November shape: two news paragraphs and two numbered items, each with one wording nit.
const ITEM_ONE='1. Your 10:00 call clashes with the fictional dentist visit. He waits for you to pick one.';
const ITEM_TWO='2. The fictional sales pause needs your decision by Friday. She waits for you to say yes.';
// (Its news links are left out: a writer writes no web address since 2.0.0-beta.44, ticket 14.)
const TENTH=['Your Tuesday starts with two fictional appointments. '+HEALTH,'A fictional library shipped version 2.','A fictional standards body opened a review.',ITEM_ONE+'\n'+ITEM_TWO].join('\n\n');
const nits=draft=>[
 ...(draft.includes('He waits for you to pick one.')?[{sentence:'He waits for you to pick one.',problem:'wording',reason:'Nobody is waiting.'}]:[]),
 ...(draft.includes('She waits for you to say yes.')?[{sentence:'She waits for you to say yes.',problem:'wording',reason:'The sources name no person.'}]:[]),
];
const readerNits=input=>{if(input.check==='source-facts')return pass;const found=nits(input.context.draft);return found.length?fail(found):pass;};

test('the 10 November brief keeps both numbered items: repair rewrites only the flagged sentences',async()=>{
 const {store,query}=workspace('keeps-items');
 const {result,note,receipt,calls}=await run(store,query,{write:()=>TENTH,check:readerNits,repair:input=>({sentence:/dentist/.test(input.context.item)?'Pick one of the two.':'Say whether the pause goes ahead.'})});
 assert.equal(result.fallback,undefined);
 assert.match(note.content,/^1\. Your 10:00 call clashes with the fictional dentist visit\. Pick one of the two\.$/m);
 assert.match(note.content,/^2\. The fictional sales pause needs your decision by Friday\. Say whether the pause goes ahead\.$/m);
 const repair=receipt('brief-repair');
 assert.equal(repair.state,'verified');
 assert.deepEqual(repair.changes.map(c=>c.action),['rewrite','rewrite']);
 assert.equal(calls.filter(c=>c.kind==='brief-sentence-repair').length,2);
 assert.match(calls.find(c=>c.phase==='one-rewrite').context.check_feedback.join('\n'),/Flagged sentence "He waits for you to pick one\." \(wording\)/);
 assert.match(calls.find(c=>c.kind==='brief-verification').contract,/core-unsupported/);
});

test('only an item whose core fact is unsupported is cut, and the cut names its reason',async()=>{
 const {store,query}=workspace('cuts-unsupported');
 const check=input=>{if(input.check==='plain-words-and-delivery')return readerNits(input);const draft=input.context.draft;return draft.includes('sales pause')?fail([{sentence:'The fictional sales pause needs your decision by Friday.',problem:'core-unsupported',reason:'No source mentions a sales pause.'}]):pass;};
 const {note,receipt}=await run(store,query,{write:()=>TENTH,check,repair:()=>({sentence:'Pick one of the two.'})});
 assert.doesNotMatch(note.content,/sales pause/);
 assert.match(note.content,/^1\. Your 10:00 call clashes with the fictional dentist visit\. Pick one of the two\.$/m);
 const cut=receipt('brief-repair').changes.find(c=>c.action==='cut-item');
 assert.equal(cut.reason_hash,hash('No source mentions a sales pause.'));
 assert.match(cut.item_hash,/^[0-9a-f]{64}$/);
});

test('a flagged sentence with no usable rewrite is dropped alone, never its item',async()=>{
 const {store,query}=workspace('drops-sentence');
 const {note,receipt}=await run(store,query,{write:()=>TENTH,check:readerNits,repair:input=>({sentence:/dentist/.test(input.context.item)?'':'Say whether the pause goes ahead.'})});
 assert.match(note.content,/^1\. Your 10:00 call clashes with the fictional dentist visit\.$/m);
 assert.match(note.content,/^2\. The fictional sales pause needs your decision by Friday\. Say whether the pause goes ahead\.$/m);
 assert.deepEqual(receipt('brief-repair').changes.map(c=>c.action),['drop-sentence','rewrite']);
});

test('sentence repair cannot insert either check coverage notice inside a numbered item',async()=>{
 const {store,query}=workspace('repair-coverage');
 const {note,calls,receipt}=await run(store,query,{write:()=>TENTH,check:readerNits,repair:input=>({
  sentence:words('en',input.context.sentence.startsWith('He')?'coverage.promises':'coverage.dates'),
 })});
 assert.equal(calls.filter(call=>call.kind==='brief-sentence-repair').length,2);
 assert.deepEqual(receipt('brief-repair').changes.map(change=>change.action),['drop-sentence','drop-sentence']);
 assert.match(note.content,/fictional dentist visit/);
 assert.doesNotMatch(note.content,/could not be checked today/);
});

test('a rewritten sentence the recheck still flags is dropped, and its item stays',async()=>{
 const {store,query}=workspace('recheck-drops');
 const check=input=>{if(input.check==='source-facts')return pass;const draft=input.context.draft,found=[...nits(draft),...(draft.includes('Pick one of the two.')?[{sentence:'Pick one of the two.',problem:'wording',reason:'Still too pushy.'}]:[])];return found.length?fail(found):pass;};
 const {result,note,receipt}=await run(store,query,{write:()=>TENTH,check,repair:input=>({sentence:/dentist/.test(input.context.item)?'Pick one of the two.':'Say whether the pause goes ahead.'})});
 assert.equal(result.fallback,undefined);
 assert.doesNotMatch(note.content,/Pick one of the two|He waits for you/);
 assert.match(note.content,/^1\. Your 10:00 call clashes with the fictional dentist visit\.$/m);
 assert.match(note.content,/^2\. The fictional sales pause needs your decision by Friday\. Say whether the pause goes ahead\.$/m);
 assert.equal(receipt('brief-repair').state,'dropped-after-recheck');
});

test('a recheck that fails without naming its sentences takes the factual fallback',async()=>{
 const {store,query}=workspace('recheck-unnamed');
 const check=input=>{if(input.check==='source-facts')return pass;const draft=input.context.draft;return draft.includes('Pick one of the two.')?fail(undefined):nits(draft).length?fail(nits(draft)):pass;};
 const {result,note,receipt}=await run(store,query,{write:()=>TENTH,check,repair:input=>({sentence:/dentist/.test(input.context.item)?'Pick one of the two.':'Say whether the pause goes ahead.'})});
 assert.equal(result.fallback,true);
 assert.doesNotMatch(note.content,/Pick one of the two/);
 assert.equal(receipt('brief-repair').state,'failed');
 assert.equal(receipt('brief-repair').error_hash,hash('The recheck failed without naming its sentences'));
});

const earlierBrief=(store,day,at)=>store.save('notes',{title:'Your morning briefing',content:'An earlier fictional brief of '+day+'.',source_app:'morning-brief',brief_day:day,created_at:at});
test('news reaches back two days, and one day further for each missed morning',async()=>{
 for(const [day,start,gap] of [['2026-11-09','2026-11-08',0],['2026-11-06','2026-11-05',3]]){
  const {store,query}=workspace('window');earlierBrief(store,day,day+'T06:00:00Z');
  const {note}=await run(store,query,{write:()=>HEALTH});
  assert.equal(note.evidence.news_pool.search_start,start);
  assert.equal(note.evidence.news_pool.recovery_gap_days,gap);
 }
});

test('an older post found since the last brief says its date; one an earlier brief could tell is left out',async()=>{
 const {store,query}=workspace('older-news');earlierBrief(store,'2026-11-09','2026-11-09T06:00:00Z');
 const topic=store.save('watch_topics',{title:'Fictional release notes',paused:true}),link='https://fictional.invalid/release-post';
 const observation=store.save('watch_observations',{topic_id:topic.id,url:link,status:200,content:'Fictional release post.',observed_at:'2026-11-09T20:00:00Z',changed:true,comparison:{meaningful:true,evidence:'Fictional release post.',follow_up:'Read it',published:'2026-11-05'}});
 store.save('watch_findings',{topic_id:topic.id,score:60,what:'A fictional release post explains version 3.',link,status:'pending',expires:FUTURE,source_observation_id:observation.id,created_at:'2026-11-09T20:00:00Z'});
 const stale=store.save('watch_findings',{topic_id:topic.id,score:90,what:'An old fictional item.',link:'https://fictional.invalid/old',status:'pending',expires:FUTURE,created_at:'2026-11-04T08:00:00Z'});
 // The findings reach the writer as watch items (ticket 14), the older one with its age in its note.
 const {note,writes}=await run(store,query,{write:input=>{const post=input.context.items.find(i=>i.link===link);return JSON.stringify({main:[],world:[],day:[{text:HEALTH,cites:['health']},{text:'A fictional release post explains version 3.',cites:[post.id]}]});}});
 const told=writes[0].context.items.filter(i=>i.kind==='watch'&&/release-post|\/old$/.test(i.link));
 // The finding and the page it was found on: the same post, never the stale one.
 assert.ok(told.length>=1&&told.every(i=>i.link===link),'not the stale one: '+stale.link);
 for(const item of told)assert.match(item.note,/from 5 November/);
 assert.match(note.content.split('\n').find(line=>line.startsWith('A fictional release post explains version 3.')),/from 5 November/,'on the line that cites it');
 assert.match(note.content,new RegExp('^\\[1\\] Fictional release notes, '+link.replaceAll('.','\\.')+'$','m'));
 assert.match(writes[0].contract,/age_label/);
});

const serve=async t=>{
 const server=http.createServer((req,res)=>{if(req.url==='/broken'){res.statusCode=500;res.end('Fictional failure');}else res.end('Fictional wider source words.');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const saved=process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL;process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL='1';t.after(()=>{if(saved===undefined)delete process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL;else process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL=saved;});
 return 'http://127.0.0.1:'+server.address().port;
};
test('a partly read pool reads the owner\'s other watch topics before writing, and its record says so',async t=>{
 const base=await serve(t),{store,query}=workspace('widens');
 const brief=store.save('watch_topics',{title:'Fictional brief source',url:base+'/broken',include_in_brief:true});
 const other=store.save('watch_topics',{title:'Fictional other source',url:base+'/fine'});
 const {note,writes}=await run(store,query,{write:()=>HEALTH,now:new Date()});
 const pool=note.evidence.news_pool;
 assert.equal(pool.status,'partial');
 assert.deepEqual(pool.topics.find(p=>p.id===brief.id).problems,[{url:base+'/broken',reason:'could not be read'}]);
 assert.ok(pool.widened.reason.includes('partial'));
 assert.ok(pool.widened.topics_read.includes(other.id));
 assert.ok(writes[0].context.items.some(i=>i.kind==='watch'&&i.link===base+'/fine'&&i.what==='Fictional wider source words.'),'the wider read reaches the writer as an item');
});

test('a full pool of fresh news is not widened',async()=>{
 const {store,query}=workspace('full-pool');const now=new Date();
 for(const n of [1,2,3]){const topic=store.save('watch_topics',{title:'Fictional source '+n,url:'https://fictional.invalid/'+n,include_in_brief:true,next_run_at:FUTURE});store.save('watch_observations',{topic_id:topic.id,url:topic.url,status:200,content:'Fictional news '+n,observed_at:now.toISOString(),changed:true,comparison:{meaningful:true,evidence:'Fictional news '+n}});}
 const other=store.save('watch_topics',{title:'Fictional unread source',url:'https://fictional.invalid/other'});
 const news=(input,n)=>input.context.items.find(i=>i.link==='https://fictional.invalid/'+n).id;
 const {note,writes,receipt}=await run(store,query,{write:input=>JSON.stringify({main:[],world:[],day:[{text:HEALTH,cites:['health']},{text:'Fictional news 1.',cites:[news(input,1)]},{text:'Fictional news 2.',cites:[news(input,2)]}]}),now});
 assert.equal(note.evidence.news_pool.status,'complete');
 assert.equal(receipt('brief-final-check').state,'passed');
 assert.equal(receipt('brief-final-check').thin_repair,'not-applicable');
 assert.ok(!writes.some(w=>w.phase==='thin-repair'));
 assert.deepEqual([note.evidence.news_pool.fresh,note.evidence.news_pool.usable],[0,3]);
 assert.equal(note.evidence.news_pool.widened,null);
 assert.equal(store.list('watch_runs').filter(r=>r.topic_id===other.id).length,0);
});

for(const mode of ['green checks','sentence repair','thin repair'])test('recent articles keep their reporting labels through '+mode,async t=>{
 const {store,query}=workspace('dated-reporting');
 t.after(useWorldTools({publisher:async()=>null}));
 const area=saveArea(store,{name:'Fictional products',stake:'I test these projects.'});
 const source=saveBriefSource(store,{id:'fictional-news',kind:'feed',label:'Fictional news',area:area.id,url:'https://publisher.invalid/feed'});
 const at='2026-11-10T02:00:00Z',day='2026-11-10';
 const items=[
  {link:'https://publisher.invalid/rollout',what:'Limited access began last week.'},
  {link:'https://publisher.invalid/report',what:'A fictional test describes which accounts have access.'},
 ].map(item=>({...item,at,published_at:at}));
 addItems(store.root,{source,day,items,now:NOW});
 writeStatus(store.root,{[source.id]:{source:source.id,kind:'feed',ok:true,count:items.length,collected_at:NOW.toISOString()}});
 const {note,result,receipt,calls}=await run(store,query,{write:input=>{
  const story=link=>input.context.items.find(item=>item.link===link).id;
  const world=[
   {area:area.name,text:'Limited access has just begun.',cites:[story(items[0].link)]},
   {area:area.name,text:'The test explains which accounts can try it.',cites:[story(items[1].link)]},
  ];
  return {main:[],world:mode==='thin repair'&&input.phase!=='thin-repair'?world.slice(0,1):world,day:[{text:HEALTH,cites:['health']}]};
 },check:input=>{
  const sentence=input.context.draft.match(/Limited access has just begun\. \[\d+\] \(Published 10 November 02:00\. Event timing unverified\.\)/)?.[0];
  return mode==='sentence repair'&&input.check==='source-facts'&&sentence?fail([{sentence,problem:'wording',reason:'The coverage dates from today. The rollout began last week.'}]):pass;
 },repair:()=>({sentence:'The report describes access that began last week.'})});
 assert.equal(result.fallback,undefined);
 const claim=mode==='sentence repair'?'The report describes access that began last week.':'Limited access has just begun.';
 assert.ok(note.content.includes(claim));
 assert.equal(note.content.match(/\[\d+\] \(Published 10 November 02:00\. Event timing unverified\.\)/g)?.length,2);
 const saved=receipt('brief-final-check');
 assert.deepEqual([saved.state,saved.fresh_news,saved.usable_news],['passed',0,2]);
 const checks=calls.filter(call=>call.kind==='brief-verification');
 assert.deepEqual(checks.slice(-2).map(call=>call.check),['source-facts','plain-words-and-delivery']);
 assert.ok(checks.every(call=>/Event timing unverified/.test(call.context.draft)));
});

for(const mode of ['green checks','date-only finding','sentence repair'])test('the official Sunday release date wins through '+mode,async t=>{
 const {store,query}=workspace('verified-release-time');
 const now=new Date('2026-12-20T08:30:00Z'),published='2026-12-20T08:07:16Z',day='2026-12-20';
 const link='https://github.com/Fiction/Hermes/releases/tag/v1.0.8';
 t.after(useWorldTools({publisher:async url=>url===link?published:null}));
 store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 const area=saveArea(store,{name:'Personal AI',stake:'I run scheduled work on Hermes.'});
 const source=saveBriefSource(store,{id:'release-feed',kind:'feed',label:'Fictional releases',area:area.id,url:'https://github.com/Fiction/Hermes/releases.atom',maker:true});
 addItems(store.root,{source,day,now,items:[{link,at:published,what:'Hermes v1.0.8 ¶ Release Date: December 19. Retries now preserve their state.'}]});
 writeStatus(store.root,{[source.id]:{source:source.id,kind:'feed',ok:true,count:1,collected_at:now.toISOString()}});
 const label='Released Sunday 20 December 09:07',weak='It improves retries.';
 const {note,result,receipt,calls}=await run(store,query,{now,write:input=>{
  const release=input.context.items.find(item=>item.link===link);
  assert.equal(release.event_at,'2026-12-20T08:07:16.000Z');
  assert.match(release.what,/Retries now preserve their state/);
  assert.doesNotMatch(release.what,/Release Date|December 19/);
  return {main:[],world:[{area:area.name,text:'Hermes v1.0.8 shipped on Friday, December 19. '+weak,cites:[release.id]}],
   day:[{text:HEALTH,cites:['health']}]};
 },check:input=>{
  const draft=input.context.draft,numbered=weak+' [1] ('+label+')';
  assert.doesNotMatch(draft,/Friday|Saturday|December 19/);
  const [timing]=input.context.citation_dates;
  assert.deepEqual(timing,{source_id:timing.source_id,citation:1,fragment:'[1] ('+label+')',label,event_at_utc:'2026-12-20T08:07:16.000Z',published_at:'2026-12-20T08:07:16.000Z',display_time_zone:'Europe/Berlin',display_utc_offset:'+01:00'});
  assert.ok(input.context.program_lines.some(line=>line.line===timing.fragment));
  assert.ok(!input.context.program_lines.some(line=>line.line.includes(weak)));
  if(mode==='date-only finding'&&input.check==='source-facts')return fail([{sentence:label,problem:'wording',reason:'Mistook local 09:07 for 09:07 UTC.'}]);
  if(input.check==='source-facts')assert.ok(input.context.items.some(item=>item.link===link&&item.event_at===published.replace('Z','.000Z')&&!item.what.includes('December 19')));
  return mode==='sentence repair'&&input.check==='source-facts'&&draft.includes(numbered)
   ?fail([{sentence:numbered,problem:'wording',reason:'Explain how retries change.'}]):pass;
 },repair:input=>{
  assert.equal(input.context.citation_dates[0].display_time_zone,'Europe/Berlin');
  assert.ok(input.context.program_lines.some(line=>line.line==='[1] ('+label+')'));
  return {sentence:'Retries keep their state after the release on Saturday, December 19.'};
 }});
 assert.equal(result.fallback,undefined);
 assert.match(note.content,/Hermes v1\.0\.8 shipped\./);
 assert.ok(note.content.includes('[1] ('+label+')'));
 assert.doesNotMatch(note.content,/Friday|Saturday|December 19/);
 if(mode==='sentence repair'){
  assert.ok(calls.some(call=>call.kind==='brief-sentence-repair'));
  assert.equal(receipt('brief-repair').state,'verified');
  assert.match(note.content,/Retries keep their state after the release\./);
 }
 if(mode==='date-only finding'){
  assert.equal(receipt('brief-verification').program_findings,1);
  assert.ok(!calls.some(call=>call.kind==='brief-sentence-repair'));
 }
 assert.equal(receipt('brief-final-check').fresh_news,1);
 assert.deepEqual(calls.filter(call=>call.kind==='brief-verification').slice(-2).map(call=>call.check),['source-facts','plain-words-and-delivery']);
});

for(const outcome of ['recovers','repairs one legitimate finding','rejects the alternative','declines an unauthorized source','declines a coverage claim','has no alternative','is quiet'])test('a brief with a checked next step '+outcome+' when its recent news is missing',async t=>{
 const {store,query}=workspace('news-with-actions');
 const now=new Date('2026-12-20T08:30:00Z'),published='2026-12-20T08:07:16Z',day='2026-12-20';
 const release='https://github.com/Fiction/Tool/releases/tag/v1.0.8',other='https://maker.invalid/guides/persistent-jobs';
 t.after(useWorldTools({publisher:async url=>url===release?published:null}));
 store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 const area=saveArea(store,{name:'Personal AI',stake:'I run scheduled work on a small computer.'});
 const official=saveBriefSource(store,{id:'official',kind:'feed',label:'Fictional releases',area:area.id,url:'https://github.com/Fiction/Tool/releases.atom',maker:true});
 const guides=saveBriefSource(store,{id:'guide',kind:'feed',label:'Fictional vendor',area:area.id,url:'https://maker.invalid/feed'});
 const mail=saveBriefSource(store,{id:'gmail',kind:'mail',label:'Gmail'});
 t.after(useMailApi({gmailState:()=>({connected:true,kind:'gmail',address:'me@example.invalid'})}));
 const status=source=>({source:source.id,kind:source.kind,ok:true,count:1,collected_at:now.toISOString()});
 writeStatus(store.root,{[official.id]:status(official),[guides.id]:status(guides),[mail.id]:status(mail),linkedin:status({id:'linkedin',kind:'linkedin'})});
 const mailLink='https://mail.example.invalid/message/ref',mailLine='Fictional Anna asks you to confirm tomorrow’s delivery.';
 addItems(store.root,{source:mail,day,now,items:[{ref:'supplier',what:mailLine,from:'Fictional Anna <anna@example.invalid>',link:mailLink,at:published}]});
 if(outcome!=='is quiet')addItems(store.root,{source:official,day,now,items:[{link:release,at:published,what:'Version 1.0.8 includes desktop and mobile changes.'}]});
 if(!['has no alternative','is quiet'].includes(outcome))addItems(store.root,{source:guides,day,now,items:[
  {link:other,at:published,published_at:published,what:'Jobs retain their saved state after a reboot, so replay no longer starts a second copy.'},
 ]});
 const action=store.save('notes',{title:'Fictional supplier reply',content:'Fictional prepared reply to the supplier.'});
 store.save('work_items',{title:'Answer the fictional supplier',state:'awaiting_approval',draft_id:action.id});
 const next='Next: Read the fictional supplier reply before you allow it: /dashboard/notes/'+encodeURIComponent(action.id);
 const generic='Version 1.0.8 covers desktop and mobile, so read the release notes for details.',useful='Saved job state survives a reboot, so you can restart the computer without replaying the job.';
 const overclaim='Only Fictional Anna’s delivery needs a reply.';
 const correctsOld=outcome==='repairs one legitimate finding';
 let mailId;
 const {note,result,receipt,writes,calls}=await run(store,query,{now,write:input=>{
  const recovering=input.phase==='thin-repair',link=recovering?other:release;
  const source=input.context.items.find(item=>item.link===link);
  if(recovering){
   assert.deepEqual(input.context.missing.news,[source.id]);
   assert.deepEqual(input.context.missing.action_artifacts,[]);
   assert.match(input.contract,/name its exact version/);
   assert.match(input.contract,/only, latest, first/);
   assert.match(input.contract,/telling the reader to look up release notes does not supply that implication/);
   // The real rescue returned a useful world line plus a broken triage list and a rewritten day.
   // Neither can replace work the brief already checked, even if the model still returns them.
   return {world:[{text:outcome==='declines a coverage claim'?words('en','coverage.dates'):useful,cites:[outcome==='declines an unauthorized source'?mailId:source.id]}],
    day:[{text:'Next: Rewrite the schedule.',cites:[]}],triage:[{id:'unknown-mail',disposition:'reply'}]};
  }
  mailId=input.context.items.find(item=>item.link===mailLink).id;
  return {main:[],world:source?[{area:area.name,text:generic,cites:[source.id]}]:[],
   day:[{text:HEALTH,cites:['health']},{text:correctsOld?overclaim:mailLine,cites:[mailId]},{text:next,cites:[]}],
   triage:[{id:mailId,disposition:'reply',reason:'The supplier asked.',reply:'Tomorrow’s delivery works.'}]};
 },check:input=>{
  const draft=input.context.draft;
  if(draft.includes(generic))return input.check==='plain-words-and-delivery'&&input.contract.includes('only a generic summary or homework')
   ?fail([{sentence:generic,problem:'wording',reason:'The generic list and instruction to read the notes give no supported consequence.'}]):pass;
  if(correctsOld&&draft.includes(useful)&&draft.includes(overclaim))return fail([{sentence:overclaim,problem:'wording',reason:'The one email cannot establish that it is the only one.'}]);
  if(outcome==='rejects the alternative'&&draft.includes(useful)&&input.check==='source-facts')return fail([{sentence:useful,problem:'core-unsupported',reason:'The source does not establish that consequence.'}]);
  return pass;
 },repair:input=>({sentence:correctsOld&&input.context.sentence===overclaim?mailLine:''})});
 const saved=receipt('brief-final-check');
 assert.equal(result.fallback,undefined);
 const incomplete=['rejects the alternative','declines an unauthorized source','declines a coverage claim','has no alternative'].includes(outcome)?true:undefined;
 assert.equal(result.news_incomplete,incomplete);
 assert.equal(sentBrief(store.root,day).news_incomplete,incomplete);
 assert.ok(note.content.includes(next));
 assert.ok(note.content.includes(mailLine)&&note.content.includes(mailLink));
 assert.match(note.content,/Tomorrow’s delivery works/);
 assert.doesNotMatch(note.content,/Rewrite the schedule|unknown-mail/);
 assert.equal(saved.has_action,true);
 assert.ok(!note.content.includes(release));
 const attempts=writes.filter(call=>call.phase==='thin-repair');
 assert.equal(attempts.length,['recovers','repairs one legitimate finding','rejects the alternative','declines an unauthorized source','declines a coverage claim'].includes(outcome)?1:0);
 if(outcome==='recovers'||correctsOld){
  assert.ok(note.content.includes(useful)&&note.content.includes(other));
  assert.match(note.content,/Published 20 December 09:07\. Event timing unverified\./);
  assert.deepEqual([saved.state,saved.thin_repair,saved.usable_news],['passed','passed',1]);
  const checks=calls.filter(call=>call.kind==='brief-verification'&&call.context.draft.includes(useful));
  assert.deepEqual(checks.map(call=>call.check),Array.from({length:correctsOld?2:1},()=>['source-facts','plain-words-and-delivery']).flat());
  assert.doesNotMatch(note.content,/Only Fictional Anna/);
  for(const check of checks.slice(-2)){
   assert.ok(check.context.draft.includes(next)&&check.context.draft.includes(mailLine));
   assert.deepEqual(check.context.items.map(item=>item.link).filter(Boolean).sort(),[mailLink,other].sort());
  }
 }else if(outcome!=='is quiet'){
  assert.ok(!note.content.includes(other));
  assert.doesNotMatch(note.content,/could not be checked today/);
  // The area without a story that passed says so in one plain line, never that a check refused one (20 December 2026).
  assert.match(note.content,/\n\nNothing new in [^\n]+ today that matters to you\.\n\nSources:/);
  assertNoErrorSentence(note.content,outcome);
  assert.deepEqual([saved.state,saved.news_status],['news-incomplete','no-accepted-recent-story']);
  if(outcome==='declines an unauthorized source')assert.ok(!calls.some(call=>call.kind==='brief-verification'&&call.context.draft.includes(useful)));
 }else{
  assert.equal(saved.state,'passed');
  // An area with nothing new at all gets the same one plain line.
  assert.doesNotMatch(note.content,/No recent story passed/);
  assert.match(note.content,/\n\nNothing new in Personal AI today that matters to you\.\n\nSources:/);
 }
});

test('findings the writer does not get leave the pool thin, so it is widened',async()=>{
 const {store,query}=workspace('queued-findings');const now=new Date();
 const topic=store.save('watch_topics',{title:'Fictional feed',paused:true});
 for(const n of [1,2,3])store.save('watch_findings',{topic_id:topic.id,score:60+n,what:'Fictional story '+n+'.',link:'https://fictional.invalid/story-'+n,status:'pending',expires:FUTURE,created_at:now.toISOString()});
 const {note,writes}=await run(store,query,{write:()=>HEALTH,now});
 assert.equal(writes[0].context.items.filter(i=>i.kind==='watch'&&/story-/.test(i.link)).length,1);
 assert.deepEqual([note.evidence.news_pool.fresh,note.evidence.news_pool.usable],[0,1]);
 assert.deepEqual(note.evidence.news_pool.widened.reason,['thin']);
});

// The 153-word shape: an opening and one news item, while a prepared decision waited.
const thinFixture=name=>{
 const {store,query}=workspace(name),topic=store.save('watch_topics',{title:'Fictional feed',paused:true}),link='https://fictional.invalid/one-story';
 store.save('watch_findings',{topic_id:topic.id,score:60,what:'A fictional story.',link,status:'pending',expires:FUTURE});
 const draft=store.save('notes',{title:'Fictional supplier reply',content:'Fictional prepared reply to the supplier.'});
 store.save('work_items',{title:'Answer the fictional supplier',state:'awaiting_approval',draft_id:draft.id});
 // The writer cites the story, and the program puts its link under Sources (ticket 14).
 const lines=(input,...more)=>JSON.stringify({main:[],world:[],day:[{text:'Your day is open. '+HEALTH,cites:['health']},{text:'A fictional story.',cites:[input.context.items.find(i=>i.link===link).id]},...more.map(text=>({text,cites:[]}))]});
 return {store,query,link,lines,artifact:'/dashboard/notes/'+encodeURIComponent(draft.id),thinText:'Your day is open. '+HEALTH+'\nA fictional story. [1]\n\nSources:\n[1] Fictional feed, '+link};
};
test('a thin brief goes back once to add the decision that was waiting',async()=>{
 const {store,query,link,artifact,thinText,lines}=thinFixture('thin-repaired');
 const {result,note,writes,receipt}=await run(store,query,{now:new Date(),write:input=>input.phase==='thin-repair'?lines(input,'Read the fictional supplier reply before you allow it: '+artifact):lines(input)});
 const repair=writes.find(w=>w.phase==='thin-repair');
 assert.ok(repair);assert.equal(repair.context.missing.action_artifacts[0].link,artifact);assert.equal(repair.context.thin_draft,thinText);
 assert.equal(result.thin,undefined);
 assert.ok(note.content.includes(artifact)&&note.content.includes(link));
 assert.equal(receipt('brief-final-check').state,'passed');
 assert.equal(receipt('brief-final-check').thin_repair,'passed');
});

test('a thin repair that puts its step under another heading still ends with one Next line',async()=>{
 const {store,query,artifact,lines}=thinFixture('thin-repair-next');
 store.save('goals',{title:'Prepare a fictional guide',status:'adopted'});
 const {note,writes}=await run(store,query,{now:new Date(),write:input=>input.phase==='thin-repair'?lines(input,'What I need from you:\n1. Read the fictional supplier reply: '+artifact):lines(input)});
 assert.ok(writes.some(w=>w.phase==='thin-repair'));
 assert.ok(note.content.includes('What I need from you'));
 assert.equal(note.content.split(/\r?\n/).filter(l=>/^Next: Ask Godspeed to work on Prepare a fictional guide/.test(l)).length,1,note.content);
});

// The line that nothing new mattered in an area is said only where it is true (review, 20 December 2026): never
// for an area whose source could not be read today, and in a brief built from the records, which judges no
// story, only for an area that had none at all.
test('an area says nothing new mattered only when all its sources were read and, without AI, when it had no story',async t=>{
 const now=new Date('2026-12-20T08:30:00Z'),published='2026-12-20T08:07:16Z',day='2026-12-20';
 const area=(store,name)=>saveArea(store,{name,stake:'I follow it for work.'});
 const feed=(store,id,of)=>saveBriefSource(store,{id,kind:'feed',label:'Fictional '+id,area:of.id,url:'https://'+id+'.invalid/feed'});
 const status=(source,ok=true)=>({source:source.id,kind:'feed',ok,count:ok?1:0,collected_at:now.toISOString(),...(ok?{}:{error:'HTTP 403'})});
 {
  const {store,query}=workspace('area-failed');store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
  const broken=area(store,'Fictional robots'),quiet=area(store,'Fictional gardens');
  const a=feed(store,'robots',broken),b=feed(store,'gardens',quiet);
  writeStatus(store.root,{[a.id]:status(a,false),[b.id]:status(b)});
  const {note}=await run(store,query,{now,write:()=>({main:[],world:[],day:[{text:HEALTH,cites:['health']}],triage:[]})});
  assert.doesNotMatch(note.content,/Nothing new in Fictional robots/,'its source failed, so nobody knows');
  assert.match(note.content,/Nothing new in Fictional gardens today that matters to you\./);
 }
 {
  const {store,query}=workspace('area-without-ai');store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
  store.save('goals',{title:'Plant the fictional garden',status:'adopted'});
  const busy=area(store,'Fictional robots'),quiet=area(store,'Fictional gardens');
  const a=feed(store,'robots',busy),b=feed(store,'gardens',quiet);
  writeStatus(store.root,{[a.id]:status(a),[b.id]:status(b)});
  addItems(store.root,{source:a,day,now,items:[{link:'https://robots.invalid/news/1',at:published,published_at:published,what:'A fictional robot maker released a new arm.'}]});
  const result=await briefing({kind:'morning-brief',id:'brief-without-ai',withoutAI:{kind:'failed'}},{store,query,provider:null,now});
  const text=sentNote(store,result).content;
  assert.doesNotMatch(text,/Nothing new in Fictional robots/,'a story was collected, and no AI judged it');
  assert.match(text,/Nothing new in Fictional gardens today that matters to you\./);
  assertNoErrorSentence(text);
 }
});

// A thin brief is kept as thin on its receipt with why; the brief itself never says so (20 December 2026).
test('a brief still thin after its repair keeps why on its receipt, and the brief does not say so',async()=>{
 const {store,query,lines}=thinFixture('thin-told');
 const check=input=>input.check==='source-facts'&&/supplier/.test(input.context.draft)?{passed:false,reason:'Fictional unsupported claim.',rejection_scope:'non-source',rejected_source_ids:[]}:pass;
 const {result,note,receipt}=await run(store,query,{now:new Date(),check,write:input=>input.phase==='thin-repair'?lines(input,'The fictional supplier already agreed.'):lines(input)});
 assert.equal(result.thin.reasons[0],'nothing waits for your decision');assert.match(result.thin.reasons[1],/^only 1 recent news item came in since \d+ \w+$/);
 assert.equal(receipt('brief-final-check').state,'thin');
 assert.equal(receipt('brief-final-check').thin_repair,'failed');
 assert.equal(receipt('brief-final-check').thin_line,'receipt-only');
 assert.doesNotMatch(note.content,/thin today/);assertNoErrorSentence(note.content);
});

test('a repair that passes its checks but leaves the brief thin is recorded still thin, not passed',async()=>{
 const {store,query,lines}=thinFixture('thin-repair-still-thin');
 const {result,note,writes,receipt}=await run(store,query,{now:new Date(),write:input=>input.phase==='thin-repair'?lines(input,'A fictional quiet morning.'):lines(input)});
 assert.ok(writes.some(w=>w.phase==='thin-repair'));
 assert.ok(note.content.includes('A fictional quiet morning.'));
 assert.ok(result.thin);
 assert.equal(receipt('brief-final-check').state,'thin');
 assert.equal(receipt('brief-final-check').thin_repair,'still-thin');
 assert.doesNotMatch(note.content,/thin today/);
});

test('a thin repair whose model call fails leaves the checked brief to go out as it was',async()=>{
 const {store,query,thinText,lines}=thinFixture('thin-repair-throws');
 const {result,note,receipt}=await run(store,query,{now:new Date(),write:input=>{if(input.phase==='thin-repair')throw Error('Fictional provider outage');return lines(input);}});
 assert.ok(note.content.startsWith(thinText));
 assert.ok(result.thin);
 assert.equal(receipt('brief-final-check').thin_repair,'failed');
 assert.doesNotMatch(note.content,/thin today/);
});

// Ticket 31 (#1517): the thin repair is asked for the writer's answer and may think on top of it; its answer is
// read as the writer's is, and one with no draft in it leaves the brief as it was and keeps why.
test('a thin repair has room to think, is read with a sentence after its JSON, and keeps why when it had no draft',async()=>{
 {
  const {store,query,artifact,lines}=thinFixture('thin-repair-said');
  const {result,note,writes,receipt}=await run(store,query,{now:new Date(),write:input=>input.phase==='thin-repair'?lines(input,'Read the fictional supplier reply before you allow it: '+artifact)+'\nI added the {decision} that was waiting.':lines(input)});
  const repair=writes.find(w=>w.phase==='thin-repair');
  assert.ok(repair.max_tokens>=WRITER_OUTPUT_TOKENS+THINKING_TOKENS,'room to think and still write the whole answer: '+repair.max_tokens);
  assert.equal(result.thin,undefined);assert.ok(note.content.includes(artifact));
  assert.equal(receipt('brief-final-check').thin_repair,'passed');assert.equal(receipt('brief-final-check').thin_repair_problem,undefined);
 }
 {
  const {store,query,thinText,lines}=thinFixture('thin-repair-cut');
  const {result,note,receipt}=await run(store,query,{now:new Date(),write:input=>input.phase==='thin-repair'?lines(input,'A fictional decision waits.').slice(0,80):lines(input)});
  assert.ok(note.content.startsWith(thinText));assert.ok(result.thin);
  assert.equal(receipt('brief-final-check').thin_repair,'failed');assert.equal(receipt('brief-final-check').thin_repair_problem,'cut-off');
 }
});

test('a quiet installation with nothing to tell is flagged thin but not told so',async()=>{
 const {store,query}=workspace('thin-quiet');
 const {result,note,writes,receipt}=await run(store,query,{write:()=>HEALTH});
 assert.equal(note.content,HEALTH+'\n\nRead: Your watch topics (0), your notebook.');
 assert.ok(result.thin);
 assert.equal(receipt('brief-final-check').state,'thin');
 assert.equal(receipt('brief-final-check').thin_line,'not-needed');
 assert.ok(!writes.some(w=>w.phase==='thin-repair'));
});

test('the window, the news states and the thin check, one rule at a time',()=>{
 assert.deepEqual(newsWindow({previousBriefs:[],today:'2026-11-10'}),{search_start:'2026-11-08',recovery_gap_days:0,last_brief_at:null});
 assert.equal(newsWindow({previousBriefs:[{day:'2026-10-01',created_at:'2026-10-01T06:00:00Z'}],today:'2026-11-10'}).recovery_gap_days,MAX_GAP_DAYS);
 const span=newsWindow({previousBriefs:[{day:'2026-11-09',created_at:'2026-11-09T06:00:00Z'}],today:'2026-11-10'});
 assert.equal(classify({found_at:'2026-11-08T01:00:00Z'},span,'2026-11-10','UTC').state,'fresh');
 assert.deepEqual(classify({published:'2026-11-05',found_at:'2026-11-09T20:00:00Z'},span,'2026-11-10','UTC'),{state:'older',published:'2026-11-05',age_label:'from 5 November'});
 assert.equal(classify({published:'2026-11-05',found_at:'2026-11-09T05:00:00Z'},span,'2026-11-10','UTC').state,'stale');
 assert.equal(classify({published:'2026-12-01',found_at:'2026-11-09T20:00:00Z'},span,'2026-11-10','UTC').state,'fresh','a publication day in the future is not trusted');
 const context={action_artifacts:[{link:'/dashboard/notes/a'}],watch_findings:[{link:'https://x.invalid/1'}],source_receipts:[{url:'https://x.invalid/2',changed:true},{url:'https://x.invalid/3',changed:true,age_label:'from 1 November'}]};
 assert.equal(thinCheck('https://x.invalid/1 https://x.invalid/3',context).thin,true);
 assert.equal(thinCheck('https://x.invalid/1 https://x.invalid/2',context).thin,false);
 assert.equal(thinCheck('1. Decide on it.',context).thin,false);
 assert.equal(thinCheck('Good morning.\n\n1.\n\nHealth fine.',context).has_action,false,'a bare item number is no decision');
 assert.equal(thinCheck('See /dashboard/notes/a',context).thin,false);
});

test('a sentence both checks flag is cut once and the rest of the brief goes out',async()=>{
 // 8 December 2026, a copy of a real install: both checks flagged the same health sentence, the
 // second finding found it already gone, and the whole brief fell back to the short note.
 const {store,query}=workspace('both-checks');
 const STEPS='On Monday, your phone recorded 4,198 fictional steps.',MOVE='Tuesday gives you one small fictional move for the week.';
 const draft=['Two fictional steps are ready for you today.',MOVE,STEPS,'Next: walk 20 minutes after lunch.'].join('\n\n');
 const flagged=input=>{const d=input.context.draft;return [...(d.includes(STEPS)?[{sentence:STEPS,problem:'wording',reason:'Internal data.'}]:[]),...(input.check!=='source-facts'&&d.includes(MOVE)?[{sentence:MOVE,problem:'wording',reason:'Vague.'}]:[])];};
 const {result,note,receipt}=await run(store,query,{write:()=>draft,check:input=>{const found=flagged(input);return found.length?fail(found):pass;}});
 assert.equal(result.fallback,undefined);
 assert.equal(note.content,'Two fictional steps are ready for you today.\n\nNext: walk 20 minutes after lunch.\n\nRead: Your watch topics (0), your notebook.');
 const repair=receipt('brief-repair');assert.equal(repair.state,'verified');
 assert.deepEqual(repair.changes.filter(c=>c.sentence_hash===hash(STEPS)).map(c=>c.action),['drop-sentence'],'handled once');
 // A core-unsupported finding wins over a wording one for the same sentence.
 const both=await applyFindings('1. Keep this.\n2. Gone. Also gone.',[{sentence:'Gone.',problem:'wording',reason:'w'},{sentence:'Gone.',problem:'core-unsupported',reason:'c'}],{rewrite:async()=>'Rewritten.'});
 assert.equal(both.text,'1. Keep this.');assert.deepEqual(both.changes.map(c=>c.action),['cut-item']);
 // A sentence that was never on one line is still an error.
 await assert.rejects(applyFindings('One half\nand the other.',[{sentence:'half\nand',problem:'wording'}],{rewrite:async()=>''}),/not on one line/);
});

test('draft items and sentence repair keep to their lines',async()=>{
 assert.deepEqual(draftItems('Opening.\n\nNews one.\nMore news.\n\n1. First.\nStill first.\n2. Second.'),[{start:0,end:1},{start:2,end:4},{start:5,end:7},{start:7,end:8}]);
 await assert.rejects(applyFindings('Required line.\n\nOther.',[{sentence:'Required line.',problem:'wording'}],{protectedLines:['Required line.'],rewrite:async()=>''}),/word for word/);
 const out=await applyFindings('Intro.\n\n1. Keep this. Fix this.\n2. Drop item.',[{sentence:'Drop item.',problem:'core-unsupported',reason:'r'},{sentence:'Fix this.',problem:'wording',reason:'w'}],{rewrite:async()=>'Fixed https://new.invalid'});
 assert.equal(out.text,'Intro.\n\n1. Keep this.','a rewrite that brings a new link is not used');
 const paragraph=await applyFindings('Nothing on the calendar. Read one chapter.\n\nHealth fine.',[{sentence:'Nothing on the calendar.',problem:'core-unsupported',reason:'r'}],{rewrite:async()=>{throw Error('an unsupported sentence is not rewritten');}});
 assert.equal(paragraph.text,'Read one chapter.\n\nHealth fine.','in a plain paragraph an unsupported sentence goes alone (#500)');
 assert.equal(paragraph.changes[0].action,'drop-sentence');
 const emptied=await applyFindings('Good morning.\n\n1. Only this.\n\nHealth fine.',[{sentence:'Only this.',problem:'wording',reason:'w'}],{rewrite:async()=>''});
 assert.equal(emptied.text,'Good morning.\n\nHealth fine.');
 assert.equal(emptied.changes[0].item_emptied,true);
 const emptiedBullet=await applyFindings('Good morning.\n\n- Keep this.\n- Refuse all of this.\n- Keep this too.\n\nHealth fine.',[{sentence:'Refuse all of this.',problem:'wording',reason:'w'}],{rewrite:async()=>''});
 assert.equal(emptiedBullet.text,'Good morning.\n\n- Keep this.\n- Keep this too.\n\nHealth fine.','a wholly refused bullet and its empty wrapper go, while surrounding content stays unchanged');
 assert.equal(emptiedBullet.changes[0].item_emptied,true);
 const headless=await applyFindings('Good morning.\n\n1. Your call clashes with the dentist.\nDecide which one moves by noon.\n\nHealth fine.',[{sentence:'Your call clashes with the dentist.',problem:'wording',reason:'w'}],{rewrite:async()=>''});
 assert.equal(headless.text,'Good morning.\n\n1. Decide which one moves by noon.\n\nHealth fine.','a kept item keeps its number on its text');
 assert.equal(thinCheck(headless.text,{}).has_action,true);
 const charm='Charm Challenge: day 12 of 30.';
 const overRequired=await applyFindings('Good morning.\n\n1. Your call clashes with the dentist.\n'+charm+'\n\nHealth fine.',[{sentence:'Your call clashes with the dentist.',problem:'wording',reason:'w'}],{protectedLines:[charm],rewrite:async()=>''});
 assert.equal(overRequired.text,'Good morning.\n\n'+charm+'\n\nHealth fine.','a required line is never pulled onto an item number');
 assert.equal(overRequired.changes[0].item_emptied,true);
 assert.equal(thinCheck(overRequired.text,{}).has_action,false);
});
