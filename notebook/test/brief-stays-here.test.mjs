// THE BRIEF AS SENT STAYS ON THIS COMPUTER (2.0.0-beta.44, ticket 08, #1456). The new brief reads mail
// and calendars and quotes them, so the brief, the drafts it threw away and the sentences it cut are
// kept in one file a day on the computer that wrote them (assistant-state/briefs/<day>.json), never in
// a synced record, for 30 days, and they go when a source they quote is disconnected.
// Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {briefing,savedBriefToday} from '../core/briefing.mjs';
import {registerCollector} from '../core/brief-collectors.mjs';
import {saveBriefSource,removeBriefSource,forgetSource,itemsFolder} from '../core/brief-items.mjs';
import {saveSentBrief,sentBrief,sentBriefs,forgetSentBriefs,pruneSentBriefs,SENT_FOLDER} from '../core/brief-sent.mjs';
import {devicePrivate,shared,inUpdateCopy,devicePrivatePaths} from '../core/file-policy.mjs';
import {FileSync} from '../core/sync/git.mjs';
import {words} from '../core/brief-words.mjs';
import {runMorningBrief} from '../scripts/morning-brief.mjs';
import {createService} from '../server/main.mjs';
import {jsonWriter} from './brief-draft.mjs';

const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const HEALTH='No fresh fictional health observations are available.';
const DAY='2026-12-10',NOW=new Date(DAY+'T07:00:00Z');
// What the fictional mailbox holds, and what the writer makes of it.
const MAIL='The fictional zebra-quartz parent evening for Pia is on Thursday at six.';
const WRITTEN=HEALTH+'\n\nYour mail says the fictional zebra-quartz parent evening for Pia is on Thursday at six.';
const OTHER_MAIL='A fictional marmalade-lantern delivery comes on Friday.';
const MODES=process.platform!=='win32';

const workspace=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-stays-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 return {root,store,query:new QueryService(store)};
};
const mailbox=(t,kind,text)=>{t.after(registerCollector(kind,{collect:()=>[{ref:kind+'-1',what:text,link:'https://mail.invalid/'+kind,from:'Fictional sender'}]}));};
const writer=(text=WRITTEN,verifier=()=>pass)=>async input=>{
 if(input.kind==='brief-verification'||input.kind==='brief-delivery-verification')return verifier(input);
 if(input.kind==='morning-brief')return typeof text==='function'?text(input):text;
 return HEALTH;
};
const brief=(world,provider=writer(),now=NOW)=>briefing({kind:'morning-brief',id:'brief-1456-'+now.toISOString()},{store:world.store,query:world.query,provider:jsonWriter(provider),now});
const walk=(dir,base=dir)=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name),base):[path.relative(base,path.join(dir,e.name)).split(path.sep).join('/')]);
// Every file that leaves this computer: what the sync, the search and an update copy may hold.
const syncedFiles=root=>walk(root).filter(name=>shared(name));
// The files among them that hold a piece of text, as a list of their names.
const holding=(root,text)=>syncedFiles(root).filter(name=>fs.readFileSync(path.join(root,name),'utf8').includes(text));

test('the folder is device-private: never synced, never in an update copy, never indexed, named in the sync ignore text',t=>{
 const {root,store}=workspace(t);
 const file=SENT_FOLDER+'/'+DAY+'.json';
 assert.equal(SENT_FOLDER,'assistant-state/briefs');
 assert.equal(devicePrivate(file),true);
 assert.equal(shared(file),false);
 assert.equal(inUpdateCopy(file),false);
 assert.ok(devicePrivatePaths.includes(SENT_FOLDER));
 const sync=new FileSync(store);
 assert.ok(sync.ignoreText().split('\n').includes(SENT_FOLDER+'/'),'the ignore text names the folder');
 // The sibling the assistant keeps stays as it was.
 assert.equal(shared('assistant-state/profile/state.json'),true);
});

test('a brief run keeps the brief in the day file and puts none of its text, or of what it read, in a synced file',async t=>{
 const world=workspace(t);const {root,store}=world;
 mailbox(t,'test-mail',MAIL);saveBriefSource(store,{id:'school-mail',kind:'test-mail'});
 const result=await brief(world);
 assert.equal(result.verified,true);assert.equal(result.brief_day,DAY);assert.equal(result.record_id,undefined);
 const saved=sentBrief(root,DAY);
 assert.ok(saved,'the day file exists');
 assert.equal(saved.day,DAY);assert.ok(saved.text.includes('zebra-quartz parent evening for Pia'));
 assert.deepEqual(Object.keys(saved).sort(),['cited','created_at','day','delivery','drafts','evidence','text','told']);
 assert.deepEqual(Object.keys(saved.drafts).sort(),['cut','reasons','rejected']);
 assert.ok(saved.cited.some(c=>c.source==='school-mail'&&/^item-/.test(c.id)),'it names the items of the source it read');
 const file=path.join(root,'assistant-state','briefs',DAY+'.json');
 if(MODES){assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);}
 // No synced file holds the brief or the mail, searched over every synced file.
 const files=syncedFiles(root);
 assert.ok(files.length>0,'the search saw the records');
 assert.ok(!files.some(name=>name.startsWith(SENT_FOLDER)));
 for(const text of ['zebra-quartz','Pia is on Thursday',HEALTH.slice(0,30),saved.text.slice(0,40)])assert.deepEqual(holding(root,text),[],'a synced file holds "'+text+'"');
 // The records the brief did write say that it was sent, never what it said.
 assert.equal(store.list('notes').filter(n=>n.source_app==='morning-brief').length,0);
 const bell=store.list('notifications').find(n=>n.brief_day===DAY);
 assert.ok(bell);assert.equal(bell.record_id,undefined);assert.equal(bell.status,'ready');
 // The brief is found as today's, word for word.
 const today=savedBriefToday(store,NOW);
 assert.equal(today.note.content,saved.text);assert.equal(today.hidden,false);
});

test('the receipts keep hashes, counts and kinds, and the drafts go into the day file',async t=>{
 const world=workspace(t);const {root,store,query}=world;
 mailbox(t,'test-mail',MAIL);saveBriefSource(store,{id:'school-mail',kind:'test-mail'});
 // Both checks refuse every draft, so the program writes the short checked fallback and keeps the refused draft.
 const REJECTED='The fictional zebra-quartz parent evening is cancelled, and Pia will swim on Thursday.';
 const refusing=writer(REJECTED,input=>input.check==='source-facts'?{passed:false,reason:'The sentence "'+REJECTED+'" is not in the mail',rejection_scope:'non-source',rejected_source_ids:[],findings:[{sentence:REJECTED,problem:'core-unsupported',reason:'Nothing says it was cancelled'}]}:pass);
 const result=await brief(world,refusing);
 assert.equal(result.verified,true);
 const receipts=query.rows('job_receipts').filter(r=>String(r.kind).startsWith('brief-'));
 assert.ok(receipts.length>=3);
 assert.ok(receipts.some(r=>r.kind==='brief-factual-fallback'||r.kind==='brief-cut'||r.kind==='brief-repair'),'a fallback or repair receipt was written');
 for(const receipt of receipts){
  const text=JSON.stringify(receipt);
  assert.ok(!text.includes('cancelled'),receipt.kind+' keeps the rejected draft');
  assert.ok(!text.includes('zebra-quartz'),receipt.kind+' keeps text of the mail');
  assert.ok(!text.includes('Nothing says it was cancelled'),receipt.kind+' keeps a reason');
  assert.equal(receipt.rejected_draft,undefined);
 }
 const fallback=receipts.find(r=>r.kind==='brief-factual-fallback');
 if(fallback){assert.match(fallback.rejected_hash,/^[0-9a-f]+$/);assert.equal(typeof fallback.reasons.count,'number');assert.ok(Array.isArray(fallback.reasons.hashes));}
 const verification=receipts.find(r=>r.kind==='brief-verification');
 assert.equal(verification.verdict.passed,false);assert.equal(verification.verdict.findings[0].problem,'core-unsupported');assert.match(verification.verdict.findings[0].sentence_hash,/^[0-9a-f]+$/);assert.equal(verification.verdict.reason,undefined);
 // What the receipts do not keep is in the day file, on this computer.
 const saved=sentBrief(root,DAY);
 assert.equal(saved.drafts.rejected,REJECTED);
 assert.ok(saved.drafts.reasons.some(r=>r.includes('cancelled')||r.includes('Nothing says')));
 for(const text of ['cancelled','Nothing says it was cancelled'])assert.deepEqual(holding(root,text),[],'a synced file holds "'+text+'"');
});

test('a cut brief and the repair item of a fallback keep hashes and kinds, not the cut sentences',async t=>{
 const rule=(world,rules)=>{fs.mkdirSync(path.join(world.root,'profile'),{recursive:true});fs.writeFileSync(path.join(world.root,'profile','voice.md'),'# Voice\n\n```voice-rules\n'+rules.join('\n')+'\n```\n');};
 // One sentence breaks the person's rule and is cut; the rest of the brief goes out.
 const cutting=workspace(t);rule(cutting,['BANNED-WORD: realm']);
 const KEPT='The fictional zebra-quartz list waits for you.';
 await brief(cutting,writer(HEALTH+' Your realm is open today. '+KEPT));
 const cut=cutting.query.rows('job_receipts').find(r=>r.kind==='brief-cut');
 assert.ok(cut,'the cut was receipted');assert.equal(cut.state,'verified');assert.equal(cut.cut.count,1);assert.equal(cut.cut.hashes.length,1);assert.equal(typeof cut.errors.count,'number');
 assert.ok(!JSON.stringify(cut).includes('realm is open'));
 const cutBrief=sentBrief(cutting.root,DAY);
 assert.ok(!cutBrief.text.includes('realm'));
 assert.ok(cutBrief.drafts.cut.some(c=>String(c.sentence).includes('realm is open')),'the cut sentence is kept in the day file');
 assert.deepEqual(holding(cutting.root,'realm is open'),[]);
 // Every sentence breaks it: the short fallback goes out and a repair item is opened.
 const broken=workspace(t);rule(broken,['BANNED-WORD: realm']);
 const result=await brief(broken,writer('Your realm is open today. The realm of your list waits.'));
 assert.equal(result.fallback,true);
 const repair=broken.store.list('work_items').find(w=>w.kind==='repair');
 assert.ok(repair,'a repair item was opened');
 const text=JSON.stringify(repair);
 assert.ok(!text.includes('realm is open')&&!text.includes('realm of your list'),'the repair item keeps the cut sentences');
 assert.equal(typeof repair.refusals.count,'number');assert.ok(repair.refusals.count>0);assert.ok(Array.isArray(repair.refusals.kinds));
 assert.equal(typeof repair.cut.count,'number');assert.equal(repair.brief_day,DAY);assert.equal(repair.note_id,undefined);
 for(const receipt of broken.query.rows('job_receipts').filter(r=>String(r.kind).startsWith('brief-')))assert.ok(!JSON.stringify(receipt).includes('realm of your list'),receipt.kind);
 assert.deepEqual(holding(broken.root,'realm of your list'),[]);
 assert.ok(sentBrief(broken.root,DAY).drafts.cut.some(c=>String(c.sentence).includes('realm of your list')));
});

test('the rehearsal writes no day file',async t=>{
 const world=workspace(t);const {root,store,query}=world;
 mailbox(t,'test-mail',MAIL);saveBriefSource(store,{id:'school-mail',kind:'test-mail'});
 const result=await briefing({kind:'morning-brief',id:'rehearsal-1456',rehearsal:true},{store,query,provider:jsonWriter(writer()),now:NOW});
 assert.equal(result.rehearsal,true);
 assert.equal(sentBrief(root,DAY),null);
 assert.equal(fs.existsSync(path.join(root,'assistant-state','briefs')),false);
});

test('disconnecting a source deletes the days that cite it and that day\'s options, and keeps the others',async t=>{
 const world=workspace(t);const {root,store}=world;
 mailbox(t,'test-mail',MAIL);mailbox(t,'test-other',OTHER_MAIL);
 saveBriefSource(store,{id:'school-mail',kind:'test-mail'});
 const second=new Date('2026-12-11T07:00:00Z');
 await brief(world,writer(),NOW);
 // The second morning the school mailbox is gone, so only the other source is read.
 removeBriefSource(store,'school-mail');
 assert.equal(sentBrief(root,DAY),null,'removing the source deleted the brief that cited it');
 saveBriefSource(store,{id:'neighbours',kind:'test-other'});
 const options=path.join(root,'.godspeed','brief-options');fs.mkdirSync(options,{recursive:true});
 fs.writeFileSync(path.join(options,DAY+'.json'),'{}');fs.writeFileSync(path.join(options,'2026-12-11.json'),'{}');
 await brief(world,writer(HEALTH+'\n\nA fictional marmalade-lantern delivery comes on Friday.'),second);
 assert.ok(sentBrief(root,'2026-12-11'));
 // Both days again, one citing each source.
 saveSentBrief(root,{day:DAY,text:'Cites the school.',cited:[{id:'item-a',source:'school-mail'}]});
 saveSentBrief(root,{day:'2026-12-09',text:'Cites both.',cited:[{id:'item-b',source:'neighbours'},{id:'item-c',source:'school-mail'}]});
 forgetSource(store.root,'school-mail');
 assert.equal(sentBrief(root,DAY),null);assert.equal(sentBrief(root,'2026-12-09'),null);
 assert.ok(sentBrief(root,'2026-12-11'),'a brief that cited only the other source stays');
 assert.equal(fs.existsSync(path.join(options,DAY+'.json')),false,'the day\'s options went with its brief');
 assert.equal(fs.existsSync(path.join(options,'2026-12-11.json')),true,'another day\'s options stay');
 assert.deepEqual(forgetSentBriefs(root,'neighbours'),['2026-12-11']);
 assert.deepEqual(sentBriefs(root),[]);
});

test('a brief older than 30 days is deleted by the next brief run',async t=>{
 const world=workspace(t);const {root}=world;
 saveSentBrief(root,{day:'2026-11-09',text:'Thirty-one days old.'});
 saveSentBrief(root,{day:'2026-11-10',text:'Thirty days old.'});
 saveSentBrief(root,{day:'2026-11-12',text:'Twenty-eight days old.'});
 assert.deepEqual(pruneSentBriefs(root,'2026-11-12'),[],'saving one already counts from its own day');
 await brief(world);
 assert.equal(sentBrief(root,'2026-11-09'),null,'31 days old is gone');
 assert.ok(sentBrief(root,'2026-11-10'),'30 days old is still kept');
 assert.ok(sentBrief(root,'2026-11-12'));
 assert.ok(sentBrief(root,DAY));
});

test('the chat shows today\'s brief and saves one line, not the brief',async t=>{
 const world=workspace(t);const {root,store,query}=world;
 mailbox(t,'test-mail',MAIL);saveBriefSource(store,{id:'school-mail',kind:'test-mail'});
 // The chat reads the clock it is given: the brief of the real today.
 const today=new Date().toISOString().slice(0,10);
 saveSentBrief(root,{day:today,text:'A fictional zebra-quartz brief, kept here only.\n\nNext: do the one thing.',cited:[{id:'item-x',source:'school-mail'}]});
 let calls=0;
 const domains=new Domains(query,{provider:async()=>{calls++;return {reply:'unused'};}});
 const answer=await domains.invoke('conversation-chat',{conversation_id:'notebook:stays',message:"today's brief"},{session:'local'});
 assert.equal(answer.reply,'A fictional zebra-quartz brief, kept here only.\n\nNext: do the one thing.');
 assert.equal(calls,0);
 const said=query.rows('conversation_messages').filter(m=>m.role==='assistant');
 assert.equal(said.length,1);
 assert.equal(said[0].content,words('en','chat.brief-shown'));
 assert.deepEqual(holding(root,'zebra-quartz'),[]);
 // In the brief's language when the installation has one.
 store.save('settings',{id:'installation',timezone:'UTC',language:'de'});
 await domains.invoke('conversation-chat',{conversation_id:'notebook:stays-de',message:"today's brief"},{session:'local'});
 assert.ok(query.rows('conversation_messages').some(m=>m.content===words('de','chat.brief-shown')));
});

test('a brief note saved before this release is still found for its own day, and a day file wins',t=>{
 const {store}=workspace(t);
 store.save('notes',{title:'Your morning briefing',content:'An older fictional brief, saved as a note.',source_app:'morning-brief',brief_day:DAY});
 const found=savedBriefToday(store,NOW);
 assert.equal(found.note.content,'An older fictional brief, saved as a note.');
 assert.equal(found.hidden,false);
 assert.equal(savedBriefToday(store,new Date('2026-12-11T07:00:00Z')).note,null,'only for its own day');
 saveSentBrief(store.root,{day:DAY,text:'The brief as sent.'});
 assert.equal(savedBriefToday(store,NOW).note.content,'The brief as sent.');
 // Nothing deleted the note.
 assert.equal(store.list('notes').filter(n=>n.source_app==='morning-brief').length,1);
});

test('the routine reads the day file: a late line is added there, and an existing brief is found',async t=>{
 const world=workspace(t);const {root,store}=world;
 saveSentBrief(root,{day:DAY,text:'The brief as sent.\n\nNext: one step.'});
 const again=await runMorningBrief({root,env:{GODSPEED_NOW:NOW.toISOString()},now:NOW});
 assert.equal(again.existing,true);assert.equal(again.text,'The brief as sent.\n\nNext: one step.');
});

test('the server serves the brief to the signed-in owner and refuses anyone else',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-stays-server-'));
 const service=await createService({root,port:0,webPort:0,token:'fixture-brief-token',provider:async()=>({reply:'unused'})});
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});
 service.store.save('settings',{id:'installation',timezone:'UTC'});
 const prior=process.env.GODSPEED_NOW;process.env.GODSPEED_NOW=NOW.toISOString();t.after(()=>{if(prior===undefined)delete process.env.GODSPEED_NOW;else process.env.GODSPEED_NOW=prior;});
 saveSentBrief(root,{day:DAY,text:'The fictional brief of the tenth.',evidence:{secret:'EVIDENCE-NOT-SERVED'},drafts:{rejected:'REJECTED-NOT-SERVED'}});
 saveSentBrief(root,{day:'2026-12-08',text:'The fictional brief of the eighth.'});
 const local='http://127.0.0.1:'+service.address.port,web='http://127.0.0.1:'+service.webAddress.port;
 const today=await fetch(local+'/api/brief/sent');
 assert.equal(today.status,200);
 const body=await today.json();
 assert.deepEqual(Object.keys(body).sort(),['created_at','day','delivery','text']);
 assert.equal(body.text,'The fictional brief of the tenth.');
 assert.ok(!JSON.stringify(body).includes('NOT-SERVED'));
 const eighth=await (await fetch(local+'/api/brief/sent?day=2026-12-08')).json();
 assert.equal(eighth.text,'The fictional brief of the eighth.');
 const none=await fetch(local+'/api/brief/sent?day=2026-12-01');assert.equal(none.status,200);assert.deepEqual(await none.json(),{day:'2026-12-01',brief:null});
 assert.equal((await fetch(local+'/api/brief/sent?day=../../secrets')).status,400);
 const days=await (await fetch(local+'/api/brief/sent/days')).json();
 assert.deepEqual(days.days.map(d=>d.day),[DAY,'2026-12-08']);assert.equal(days.today,DAY);
 // Anyone who is not signed in is refused, on both addresses.
 for(const route of ['/api/brief/sent','/api/brief/sent/days']){
  const refused=await fetch(web+route);
  assert.equal(refused.status,401,route);
  assert.equal((await refused.json()).code,'SIGN_IN_REQUIRED');
 }
});

test('the Home page of the notebook has the card that shows the brief',()=>{
 const home=fs.readFileSync(new URL('../ui/src/local/Home.tsx',import.meta.url),'utf8');
 const card=fs.readFileSync(new URL('../ui/src/local/SentBrief.tsx',import.meta.url),'utf8');
 assert.match(home,/<SentBrief\/>/);
 assert.match(card,/\/api\/brief\/sent\/days/);assert.match(card,/\/api\/brief\/sent/);
});
