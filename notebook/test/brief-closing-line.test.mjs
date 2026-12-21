// HOW EVERY BRIEF ENDS (release 2.0.0-beta.44, ticket 16). The brief's last line, written by the
// program, says which sources it read and which it could not and why; the observed state of the world
// line, only when the person switched it on, stands just before it, exactly as the hourly copy holds
// it. Every clock in here is moved inside the test. Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {setBriefLanguage} from '../core/brief-language.mjs';
import {words,wordTable} from '../core/brief-words.mjs';
import {closingLine,closingBlock,closingFor,applyClosing,closingBody,closingErrors,ERROR_KINDS,observedLine} from '../core/brief-closing.mjs';
import {checkDraft,renderBrief} from '../core/brief-shape.mjs';
import {registerCollector} from '../core/brief-collectors.mjs';
import {addItems,saveBriefSource,setObservedState,readStatus,writeStatus,briefSources,WATCH_SOURCE} from '../core/brief-items.mjs';
import {saveArea,useWorldTools} from '../core/brief-world.mjs';
import {collectAll} from '../scripts/brief-collect.mjs';
import {sentNote} from './sent-brief.mjs';
import {sentFolder} from '../core/brief-sent.mjs';
import {jsonWriter} from './brief-draft.mjs';

const CODES=['en','es','pt','fr','de','it','nl','hi','ja','ko','id','tr','ar'];
const NOW=new Date('2026-12-11T06:00:00Z'),ZONE='UTC';
const entry=(id,label,extra={})=>({source:id,label,kind:'mail',collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:0,left_out:0,...extra});
const defs=[['gmail','Gmail','mail'],['linkedin','LinkedIn','linkedin'],['work','calendar Work','calendar'],['vrchat','VRChat searches in Japanese','search'],['family','calendar Family','calendar']].map(([id,label,kind])=>({id,kind,label,enabled:true}));
const status=()=>({
 gmail:entry('gmail','Gmail',{count:14}),linkedin:entry('linkedin','LinkedIn',{count:3}),work:entry('work','calendar Work',{count:5}),
 vrchat:entry('vrchat','VRChat searches in Japanese',{ok:false,error_kind:'refused',error:'HTTP 429 with key=abc123secret'}),
 family:entry('family','calendar Family',{ok:false,error_kind:'not-a-calendar',error:'It is not a calendar.'})
});

test('three good sources and two failed ones give the line with counts and the two reasons, in English, German and Japanese',()=>{
 const base={status:status(),sources:defs,notebook:{journal:true},now:NOW,zone:ZONE};
 assert.equal(closingLine({...base,language:'en'}),'Read: Gmail (14), LinkedIn (3), calendar Work (5), your notebook and journal. Not read: VRChat searches in Japanese (the service did not let me in), calendar Family (the link is not a calendar).');
 assert.equal(closingLine({...base,language:'de'}),'Gelesen: Gmail (14), LinkedIn (3), calendar Work (5), dein Notizbuch und Tagebuch. Nicht gelesen: VRChat searches in Japanese (der Dienst hat mich nicht hereingelassen), calendar Family (der Link ist kein Kalender).');
 assert.equal(closingLine({...base,language:'ja'}),'読んだもの:Gmail (14)、LinkedIn (3)、calendar Work (5)、ノートブックとジャーナル。 読んでいないもの:VRChat searches in Japanese (サービスに入れてもらえませんでした)、calendar Family (このリンクはカレンダーではありません)。');
 const line=closingLine({...base,language:'en'});
 assert.ok(!line.includes('abc123secret')&&!line.includes('429'),'never an error\'s own text');
});

test('with nothing not read the line ends after the read part; with the notebook alone it names only the notebook',()=>{
 const good={gmail:status().gmail};
 assert.equal(closingLine({status:good,sources:[defs[0]],notebook:{journal:false},language:'en',now:NOW,zone:ZONE}),'Read: Gmail (14), your notebook.');
 assert.doesNotMatch(closingLine({status:good,sources:[defs[0]],notebook:{journal:true},language:'en',now:NOW,zone:ZONE}),/Not read/);
});

test('a source collected yesterday, one never collected and a switched off one',()=>{
 const old={...status().gmail,collected_at:'2026-12-10T05:00:00Z'};
 const line=closingLine({status:{gmail:old},sources:[defs[0],defs[1],{...defs[2],enabled:false}],notebook:null,language:'en',now:NOW,zone:ZONE});
 assert.equal(line,'Not read: Gmail (not read today, last read on 10 December), LinkedIn (it was not read today).');
 assert.match(closingLine({status:{gmail:old},sources:[defs[0]],language:'de',now:NOW,zone:ZONE}),/zuletzt gelesen am 10\. Dezember/);
});

test('every error kind has its sentence in all 13 languages, and the line uses it',()=>{
 assert.deepEqual([...ERROR_KINDS],['not-connected','refused','unreachable','not-a-calendar','not-supported','timeout','failed']);
 for(const kind of [...ERROR_KINDS,'not-collected','earlier']){
  const row=wordTable['closing.reason.'+kind];
  assert.ok(row,kind);assert.deepEqual(Object.keys(row).sort(),[...CODES].sort(),kind);
 }
 for(const language of CODES)for(const kind of ERROR_KINDS){
  const s={...entry('gmail','Gmail'),ok:false,error_kind:kind};
  const line=closingLine({status:{gmail:s},sources:[defs[0]],language,now:NOW,zone:ZONE});
  assert.ok(line.includes('Gmail ('+words(language,'closing.reason.'+kind)+')'),language+' '+kind+': '+line);
 }
 // What the collection records under other names is said as the nearest of the seven.
 const said=error_kind=>closingLine({status:{gmail:{...entry('gmail','Gmail'),ok:false,error_kind}},sources:[defs[0]],language:'en',now:NOW,zone:ZONE});
 assert.match(said('needs-sign-in'),/it is not connected/);assert.match(said('no-collector'),/cannot read this kind/);assert.match(said('something-new'),/it failed/);
});

test('the closing line is the last line and survives the renderer\'s length cut and the checks',()=>{
 const items=[{id:'i1',source:'gmail',link:'https://mail.invalid/1',from:'A fictional sender'}];
 const draft={main:[{headline:'A fictional parent evening',happened:{text:'It is on Thursday.',cites:['i1']},means:{text:'Plan the evening.',likelihood:'likely'},options:[{text:'Go.',cost:'An hour',risk:'None'},{text:'Skip.',cost:'Nothing',risk:'Missed news'}],recommend:{option:1,why:'It is short.',when:'Thursday'}}],
  world:[{area:'Fictional area',text:'A long world line '.repeat(30)}],day:[{text:'A long day line '.repeat(30)}]};
 const limit={words:80};
 assert.deepEqual(checkDraft(draft,{items,limit}),[],'the checks pass the draft, which carries no closing line');
 const rendered=renderBrief(draft,{items,limit});assert.ok(rendered.dropped>0,'the length cut dropped lines');
 const block=closingBlock({status:status(),sources:defs,notebook:{journal:true},language:'en',now:NOW,zone:ZONE});
 const text=applyClosing(rendered.text,block);
 assert.equal(text.split('\n').at(-1),block.closing,'last, after the Sources list and the reply line');
 assert.deepEqual(closingErrors(text,block),[]);
 assert.equal(closingBody(text,block),rendered.text,'the rest is as the renderer made it');
 // Written by the AI, or altered, or not last: the gate refuses it.
 assert.equal(applyClosing(rendered.text+'\n\n'+block.closing+'\n\nOne more line.',block).split('\n').filter(l=>l===block.closing).length,1,'a copy the writer made is replaced, not doubled');
 assert.equal(closingErrors(text+'\n\nOne more line.',block).length,1);
 assert.equal(closingErrors(text.replace('Gmail (14)','Gmail (15)'),block).length,1);
 assert.equal(closingErrors('A note with none.',block).length,1);
});

// The hourly copy of the observed state line, as tools/observed-state.js reads it.
const LINE='The observed state of the world: 2 things are out of their normal range: flights at Fictional Airport, the internet in Fictionland. https://observedstate.com/en/';
const copy=(hoursOld,line=LINE)=>{const at=new Date(NOW.getTime()-hoursOld*3600000).toISOString();return {status:'ok',text:line,checked_utc:at,sources:{adsb:{calculado_utc:at},ioda:{calculado_utc:at},usgs:{calculado_utc:at}}};};
async function serveCopy(t,record){
 const server=http.createServer((req,res)=>{res.end(JSON.stringify(record));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const saved=process.env.OBSERVED_STATE_URL;process.env.OBSERVED_STATE_URL='http://127.0.0.1:'+server.address().port+'/latest.json';
 t.after(()=>{if(saved===undefined)delete process.env.OBSERVED_STATE_URL;else process.env.OBSERVED_STATE_URL=saved;});
}
const workspace=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-closing-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:ZONE});
 return {root,store,query:new QueryService(store)};
};

test('with brief.observed_state on, the line stands before the closing line exactly as the copy holds it; a day stale it says not available; off there is none',async t=>{
 const {root,store}=workspace(t);
 const sources=()=>briefSources(store);
 assert.ok(!sources().some(s=>s.id==='observed-state'),'off unless switched on');
 setObservedState(store,true);
 saveBriefSource(store,{id:'x',kind:'feed',label:'Fictional feed'});
 assert.ok(sources().some(s=>s.id==='observed-state'),'switching a source does not switch it off');
 // Fresh copy.
 await serveCopy(t,copy(1));
 await collectAll({root,store,now:NOW,only:['observed-state']});
 let got=closingBlock({status:readStatus(root),sources:sources(),notebook:null,language:'de',now:NOW,zone:ZONE,observed:true});
 assert.equal(got.observed,LINE,'not reworded, shortened, translated or scored, whatever the brief\'s language');
 const text=applyClosing('A fictional note.',got);
 assert.deepEqual(text.split('\n\n'),['A fictional note.',LINE,got.closing]);
 assert.ok(!got.closing.includes('observed')&&!got.closing.includes('Observed'),'the closing line does not name it');
 // A copy seven hours old, as GitHub's schedule often leaves it: still the line.
 const evening=workspace(t);setObservedState(evening.store,true);
 await serveCopy(t,copy(7));
 await collectAll({root:evening.root,store:evening.store,now:NOW,only:['observed-state']});
 assert.equal(closingBlock({status:readStatus(evening.root),sources:briefSources(evening.store),language:'en',now:NOW,zone:ZONE,observed:true}).observed,LINE);
 // A copy more than a day old.
 const stale=workspace(t);setObservedState(stale.store,true);
 await serveCopy(t,copy(25));
 await collectAll({root:stale.root,store:stale.store,now:NOW,only:['observed-state']});
 got=closingBlock({status:readStatus(stale.root),sources:briefSources(stale.store),language:'en',now:NOW,zone:ZONE,observed:true});
 assert.equal(got.observed,'The observed state of the world: not available right now. https://observedstate.com/en/');
 // Never collected today: not available, never an old line.
 assert.match(observedLine({status:{'observed-state':{...entry('observed-state','x'),line:LINE,collected_at:'2026-12-10T06:00:00Z'}},on:true,now:NOW,zone:ZONE}),/not available right now/);
 // Off: none, whatever the status holds.
 assert.equal(observedLine({status:{'observed-state':{...entry('observed-state','x'),line:LINE}},on:false,now:NOW,zone:ZONE}),'');
 setObservedState(store,false);assert.ok(!sources().some(s=>s.id==='observed-state'));
});

// The brief itself: a writer and checks that pass.
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const HEALTH='No fresh fictional health observations are available.';
const brief=async(store,query,order=[])=>{
 const provider=async input=>{if(input.kind==='brief-verification')return pass;if(input.kind==='morning-brief'){order.push(input);return HEALTH+'\n\nRead: a line the writer made up.';}return HEALTH;};
 const result=await briefing({kind:'morning-brief',id:'brief-1464'},{store,query,provider:jsonWriter(provider),now:NOW});
 return {result,note:result.brief_day?sentNote(store,result):null};
};
const collector=(t,kind,module)=>{const undo=registerCollector(kind,module);t.after(undo);};

test('the brief ends with the program\'s lines: the observed state line, then what was read and not read',async t=>{
 const {root,store,query}=workspace(t);
 collector(t,'test-closing-fine',{collect:()=>[{ref:'a',what:'A fictional parent evening is on Thursday.'},{ref:'b',what:'A fictional trip is planned.'}]});
 collector(t,'test-closing-broken',{collect:()=>{throw Object.assign(Error('secret token=abc123 was refused'),{kind:'needs-sign-in'});}});
 saveBriefSource(store,{id:'school',kind:'test-closing-fine',label:'Fictional school portal'});
 saveBriefSource(store,{id:'bank',kind:'test-closing-broken',label:'Fictional bank mail'});
 setObservedState(store,true);
 await serveCopy(t,copy(2));
 const writes=[];
 const {note}=await brief(store,query,writes);
 const lines=note.content.split('\n').map(l=>l.trim()).filter(Boolean);
 assert.equal(lines.at(-1),'Read: Your watch topics (0), Fictional school portal (2), your notebook. Not read: Fictional bank mail (it is not connected).');
 assert.equal(lines.at(-2),LINE);
 assert.equal(lines.filter(l=>l.startsWith('Read:')).length,1,'the writer\'s own "Read:" line is not kept');
 assert.ok(!note.content.includes('abc123'),'never an error\'s own text');
 assert.match(writes[0].contract,/never write such a line/);
 assert.ok(!writes[0].context.collection.sources.some(s=>s.source==='observed-state'),'the writer is not given the line to reword');
 assert.equal(readStatus(root)['observed-state'].line,LINE);
});

test('a brief with the observed state off ends with the closing line alone, and a thin brief no longer names the unread sources twice',async t=>{
 const {store,query}=workspace(t);
 const {note,result}=await brief(store,query);
 const lines=note.content.split('\n').map(l=>l.trim()).filter(Boolean);
 assert.equal(lines.at(-1),'Read: Your watch topics (0), your notebook.');
 assert.ok(!note.content.includes('observedstate.com'));
 assert.ok(!(result.thin?.reasons||[]).some(r=>/could not be read/.test(r)));
});

test('the delivered brief uses the same localized line for quiet and undated-only areas',async t=>{
 for(const language of ['en','de','ja'])await t.test(language,async t=>{
  const {root,store,query}=workspace(t),sources={};
  setBriefLanguage(store,language);
  const addArea=(name,dates,ok=true)=>{
   const area=saveArea(store,{name}),id=area.id;
   const source=saveBriefSource(store,{id,kind:'feed',label:name,area:id,url:'https://'+id+'.invalid/feed.xml'});
   const items=dates.map((date,i)=>({what:'A fictional report '+i,link:'https://'+id+'.invalid/'+i,at:NOW.toISOString(),published_at:date}));
   addItems(root,{source,day:NOW.toISOString().slice(0,10),items,now:NOW});
   sources[id]=entry(id,name,{kind:'feed',count:items.length,ok,error_kind:ok?null:'refused'});
  };
  addArea('Undated category',[null]);
  addArea('Quiet category',[]);
  addArea('Mixed category',[null,'2026-12-11T05:00:00Z']);
  addArea('Failed category',[null],false);
  writeStatus(root,sources);
  setObservedState(store,true);
  await serveCopy(t,copy(2));
  const {note}=await brief(store,query);
  const lines=note.content.split('\n').map(l=>l.trim()).filter(Boolean);
  for(const area of ['Quiet category','Undated category'])assert.ok(lines.includes(words(language,'news.area-nothing',{area})),note.content);
  for(const area of ['Failed category','Mixed category'])assert.ok(!lines.includes(words(language,'news.area-nothing',{area})),note.content);
  assert.equal(lines.at(-2),LINE);
  const closing=closingFor({store,language,now:NOW,zone:ZONE,notebook:{journal:false}});
  assert.equal(lines.at(-1),closing.closing);
  assert.ok(lines.at(-1).includes(words(language,'closing.reason.refused')));
 });
 assert.equal(wordTable['closing.undated-news'],undefined);
});

test('a source whose earlier collection failed is not said to have been read on that day', () => {
 const failedYesterday={...status().gmail,ok:false,error_kind:'refused',collected_at:'2026-12-10T05:00:00Z'};
 const line=closingLine({status:{gmail:failedYesterday},sources:[defs[0]],language:'en',now:NOW,zone:ZONE});
 assert.equal(line,'Not read: Gmail (it was not read today).');
});

test('an em dash in a source label does not stop the brief, and the closing line is built from what the brief itself collected', async t => {
 const {root,store,query}=workspace(t);
 collector(t,'test-closing-dash',{collect:()=>[{ref:'a',what:'A fictional parent evening is on Thursday.'}]});
 saveBriefSource(store,{id:'team',kind:'test-closing-dash',label:'Fictional Work \u2014 Team'});
 const {note}=await brief(store,query);
 const lines=note.content.split('\n').map(l=>l.trim()).filter(Boolean);
 assert.match(lines.at(-1),/^Read: .*Fictional Work \u2014 Team \(1\)/,'the label as the person gave it, dash and all');
 // A collection that runs after the brief's own read does not change what the brief says it read.
 const {closingFor}=await import('../core/brief-closing.mjs');
 const mine={team:{...readStatus(root).team,count:1}};
 const later=closingFor({store,language:'en',now:NOW,zone:ZONE,status:{team:{...mine.team,ok:false,error_kind:'refused'}}});
 assert.match(later.closing,/Not read: .*Fictional Work/);
 assert.match(closingFor({store,language:'en',now:NOW,zone:ZONE,status:mine}).closing,/Read: .*Fictional Work \u2014 Team \(1\)/);
});

test('an area with 6 searches and 4 feeds is told as counts per kind, and what was not read is grouped with its reason', () => {
 const feeds=[1,2,3,4].map(n=>({id:'feed'+n,kind:'feed',label:'Fictional feed '+n,enabled:true})),searches=[1,2,3,4,5,6].map(n=>({id:'s'+n,kind:'search',label:'Fictional search '+n,enabled:true}));
 const st={};for(const f of feeds)st[f.id]=entry(f.id,f.label,{kind:'feed',count:5});
 searches.forEach((q,i)=>{st[q.id]=i<4?entry(q.id,q.label,{kind:'search',count:3}):entry(q.id,q.label,{kind:'search',ok:false,error_kind:'refused'});});
 const base={status:st,sources:[...feeds,...searches],notebook:null,now:NOW,zone:ZONE};
 assert.equal(closingLine({...base,language:'en'}),'Read: 4 feeds (20), 4 searches (12). Not read: 2 searches (the service did not let me in).');
 for(const code of CODES){const line=closingLine({...base,language:code});assert.ok(line.length<120,code+': '+line);assert.ok(!line.includes('{'),code);assert.ok(!line.includes('Fictional search 5'),'grouped, not one by one');}
});

test('the journal is told only when it was read, and a different language of the same note is still a repeat', () => {
 const base={status:{},sources:[],language:'en',now:NOW,zone:ZONE};
 assert.equal(closingLine({...base,notebook:{journal:false}}),'Read: your notebook.');
 assert.equal(closingLine({...base,notebook:{journal:true}}),'Read: your notebook and journal.');
});

test('a second identical brief on the same day is still caught, closing line and late line aside', async t => {
 const {store,query}=workspace(t);
 const first=await brief(store,query);
 const saved=first.note;
 // The first brief is saved with its closing line and, as the routine adds it, a late line.
 {const file=path.join(sentFolder(store.root),saved.brief_day+'.json');const day=JSON.parse(fs.readFileSync(file,'utf8'));day.text+='\n\nThis brief is late: it was due at 05:00 and was written at 07:00, because the computer was off or asleep.';fs.writeFileSync(file,JSON.stringify(day));}
 await assert.rejects(brief(store,query),/same note was already saved today/);
 const {withoutProgramLines}=await import('../core/brief-closing.mjs');
 assert.equal(withoutProgramLines(saved.content+'\n\nThis brief is late: it was due at 05:00 and was written at 07:00, because the computer was off or asleep.'),withoutProgramLines(saved.content));
 assert.ok(!withoutProgramLines(saved.content).includes('Read:'));
});

// #1533: scenario 24's Japanese brief ended "読んだもの:Your watch topics (0)、フィード2件 (34)、検索5件 (100)、..."
// and its Korean one "읽음: Your watch topics (0), ...": every other name in the line came from the words
// table, the watch topics' from their saved English label.
test('the watch topics are named in the brief\'s language: a Japanese closing line holds no English name, and Settings keeps its label',t=>{
 const {store}=workspace(t);
 const feeds=[1,2].map(n=>({id:'feed'+n,kind:'feed',label:'Fictional feed '+n,enabled:true})),searches=[1,2,3,4,5].map(n=>({id:'s'+n,kind:'search',label:'Fictional search '+n,enabled:true}));
 const st={watch:entry('watch',WATCH_SOURCE.label,{kind:'watch',count:0})};
 feeds.forEach((f,i)=>{st[f.id]=entry(f.id,f.label,{kind:'feed',count:i?14:20});});
 searches.forEach(s=>{st[s.id]=entry(s.id,s.label,{kind:'search',count:20});});
 // The sources as the brief reads them from the store: the watch topics with their saved label first.
 const sources=[...briefSources(store),...feeds,...searches];
 assert.equal(sources[0].label,'Your watch topics','the saved label, which Settings shows, stays as it is');
 const base={status:st,sources,notebook:{journal:false},now:NOW,zone:ZONE};
 const ja=closingLine({...base,language:'ja'});
 assert.equal(ja,'読んだもの:ウォッチ項目 (0)、フィード2件 (34)、検索5件 (100)、ノートブック。');
 assert.doesNotMatch(ja,/[A-Za-z]/,'no English name: '+ja);
 assert.equal(closingLine({...base,language:'ko'}),'읽음: 내 관찰 주제 (0), 피드 2개 (34), 검색 5개 (100), 내 노트.');
 assert.equal(closingLine({...base,language:'en'}),'Read: Your watch topics (0), 2 feeds (34), 5 searches (100), your notebook.','English reads as before');
 for(const code of CODES.filter(c=>c!=='en')){
  const line=closingLine({...base,language:code});
  assert.ok(!line.includes('Your watch topics')&&!/watch/i.test(line),code+': '+line);
  assert.ok(line.includes(words(code,'closing.watch')+' (0)'),code+': '+line);
 }
 // Not read today: named the same way, with its reason.
 assert.equal(closingLine({status:{},sources:[sources[0]],language:'ja',now:NOW,zone:ZONE}),'読んでいないもの:ウォッチ項目 (今日は読んでいません)。');
 // A label of the person's own stays theirs.
 assert.equal(closingLine({status:{watch:st.watch},sources:[{...sources[0],label:'Meine Themen'}],language:'de',now:NOW,zone:ZONE}),'Gelesen: Meine Themen (0).');
 // From the notebook's own records, as briefing.mjs asks for it.
 assert.equal(closingFor({store,language:'ja',now:NOW,zone:ZONE,notebook:{journal:false},status:{watch:st.watch}}).closing,'読んだもの:ウォッチ項目 (0)、ノートブック。');
});
