import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {Store,atomic,encode,hash} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {archivedExchanges,dayLogBody,runDayLog,sourceRowsHash} from '../core/day-log.mjs';
import {rememberWhatYouSaid} from '../core/memory-daily.mjs';
import {RECORD_ID,RECORD_TYPE,readLedger} from '../core/reminder-record.mjs';
import {readNowNote,saveNowNote} from '../core/now-note.mjs';
import {readForgotten,writeForgotten} from '../core/forgotten-chats.mjs';
import {FORGOTTEN_WORDS,clean,find,forget,preview,status} from '../core/forget-chat.mjs';
import {WAYS,conflicts} from './two-computers.mjs';
const {createDueCommands}=createRequire(import.meta.url)('../../tools/due.js');

// Forget this chat (2.0.14, #1779): what came from it is shown, and after a yes exactly that goes. Every chat, person
// and record here is made up, in a folder of its own. The list itself is tested in forgotten-chats.test.mjs.
process.env.GODSPEED_RECORD_MS='0';
const DAY='2026-12-01',NOW=new Date('2026-12-02T04:20:00Z'),YES='yes, forget it';
const made=[],folder=()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-forget-chat-'));made.push(root);return root;};
test.after(()=>{for(const root of made)fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});
const row=(n,chat,text,answer='',more={})=>({id:String(n).padStart(16,'0'),at:`${DAY}T08:${String(n).padStart(2,'0')}:00`,machine:'laptop',tool:'claude-code',project:'p',text,...(chat?{chat:'claude-code:'+chat}:{}),...(answer?{answer}:{}),...more});
// The chat to be forgotten. Its words are said nowhere else.
const GONE=[
 row(2,'gone','I moved to Quokkaville on 1 November, and my zebrafinch Pixelbeak came along.','Welcome to Quokkaville! Shall Pixelbeak see Doctor Snorkelweed there?'),
 row(4,'gone','I decided that Snorkelweed looks after Pixelbeak from now on.','Snorkelweed it is. The appointment was booked for Thursday morning.'),
 row(6,'gone','The cage for Pixelbeak is still not ordered.','Noted.')];
const KEEP=[
 row(1,'keep','I decided to paint the harbour fence green.','A fine colour. The paint was ordered for you.'),
 row(3,'keep','I renewed the library card today.','Good.'),
 row(5,'later','We still need a tent for the summer trip.','Three tents fit.')];
const ALL=[KEEP[0],GONE[0],KEEP[1],GONE[1],KEEP[2],GONE[2]],WORDS=['quokkaville','zebrafinch','pixelbeak','snorkelweed'],CHAT='claude-code:gone';
const archive=(root,rows=ALL,name='laptop-2026-12.jsonl')=>atomic(path.join(root,'prompts','archive',name),rows.map(r=>JSON.stringify(r)+'\n').join(''));
const inside={created_at:`${DAY}T08:03:30.000Z`};
// As the notebook reads it back.
const save=(store,type,value,old)=>store.get(type,store.save(type,value,old).id);
const cite=(r,quote)=>({id:r.id,quote}),item=(kind,who,text,r,quote,more={})=>({kind,who,text,cites:[cite(r,quote)],...more});

// A mission control in which that chat left everything a chat leaves, next to what another one left. It is made once,
// and every test gets a copy.
let first=null;
async function world(){
 first||=makeWorld();const {root:from,store:_,...w}=await first,root=folder();fs.cpSync(from,root,{recursive:true});
 return {...w,root,store:new Store(root)};
}
async function makeWorld(){
 const root=folder();fs.mkdirSync(path.join(root,'.godspeed'));archive(root);
 const store=new Store(root),query=new QueryService(store),domains=new Domains(query),w={root,store};
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now:NOW,terms:[],model:async()=>({
  facts:[{subject:{kind:'self'},kind:'home-city',value:'Quokkaville',date:'2026-11-01',one_or_many:'one',confidence:'certain',citation:cite(GONE[0],'I moved to Quokkaville on 1 November')}],people:[],things:[],events:[]})});
 w.fact=store.list('claims').find(f=>f.value==='Quokkaville');assert.ok(w.fact,'the nightly run made a fact of it');
 await runDayLog({root,store,now:NOW,timezone:'UTC',terms:[],model:async()=>({items:[
  item('decided','person','Paint the harbour fence green.',KEEP[0],'I decided to paint the harbour fence green'),
  item('decided','person','Snorkelweed looks after Pixelbeak.',GONE[1],'I decided that Snorkelweed looks after Pixelbeak'),
  item('open','person','Order the cage for Pixelbeak.',GONE[2],'The cage for Pixelbeak is still not ordered'),
  item('open','person','Choose a tent.',KEEP[2],'We still need a tent for the summer trip')]})});
 w.log=store.get('notes','day-log-'+DAY);assert.equal(w.log.items.length,4);
 // The day after closes one item of each.
 const next='2026-12-02',items=[{id:next+'-1',kind:'done',who:'person',text:'Both open things are settled.',cites:[cite(KEEP[2],'We still need a tent')],closes:[w.log.items[2].id,w.log.items[3].id]}];
 store.save('notes',{id:'day-log-'+next,title:'Day log '+next,content:dayLogBody(next,items),folder_path:'Day log',source_app:'day-log',skip_processing:true,day:next,items,source_rows:'x',built_at:NOW.toISOString()});
 process.env.GODSPEED_NOW='2026-12-01T12:00:00Z';
 const due=args=>createDueCommands({root,commandArgs:args,date:DAY,store,copy:false}),quiet=fn=>{const log=console.log;console.log=()=>{};try{return fn();}finally{console.log=log;}};
 for(const [slug,title] of [['vet-visit','Arrange a visit to the vet'],['library-card','Renew the library card']])quiet(()=>due(['add',slug,'--title',title,'--done-when','It is finished.','--from',DAY,'--target','2026-12-20']).run());
 const closing=(slug,r,quote,who='person')=>({slug,window:DAY,day:DAY,who,quote,exchange:r.id});
 assert.equal(quiet(()=>due([]).closeFromRecord([closing('vet-visit',GONE[1],'I decided that Snorkelweed looks after Pixelbeak'),closing('library-card',KEEP[1],'I renewed the library card today')])).length,2);
 store.scan(true);
 const found=(r,quote)=>({id:hash(quote).slice(0,10),ex:r.id,at:Date.parse(r.at+'Z'),day:DAY,who:'person',state:'done',quote}),reminders=()=>({'vet-visit':{items:[found(GONE[1],'I decided that Snorkelweed looks after Pixelbeak')],look:null},'library-card':{items:[found(KEEP[1],'I renewed the library card today')],look:null}});
 atomic(path.join(root,'.godspeed','reminder-record.json'),JSON.stringify({version:2,began:NOW.toISOString(),ai:true,next:1,blocks:[],reminders:reminders()}));
 store.save(RECORD_TYPE,{id:RECORD_ID,written_by:'laptop',began:NOW.toISOString(),ai:true,days:[],reminders:reminders()});
 saveNowNote(store,{text:'Left open: Order the cage for Pixelbeak.',day:DAY,built_at:NOW.toISOString()});
 // What the assistant saved while they talked: one thing about it, twice edited, and one about something else.
 store.save('notes',{id:'zebrafinch-diary',title:'Zebrafinch diary',content:'Pixelbeak eats well.',...inside});
 w.note=save(store,'notes',{...store.get('notes','zebrafinch-diary'),content:'Pixelbeak eats well and sings.'},store.get('notes','zebrafinch-diary')._hash);
 w.shopping=save(store,'notes',{id:'shopping',title:'Shopping list',content:'Bread and apples.',...inside});
 w.old=save(store,'notes',{id:'old-note',title:'Old note',content:'The harbour in winter.',created_at:'2026-05-01T08:00:00.000Z'});
 delete process.env.GODSPEED_NOW;
 const index=new SearchIndex(store);index.rebuild();await index.close();
 return w;
}
const files=(dir,at='')=>fs.readdirSync(path.join(dir,at),{withFileTypes:true}).flatMap(e=>e.name==='.git'?[]:e.isDirectory()?files(dir,at+e.name+'/'):[at+e.name]);
const plain=text=>(text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]).join(' ');
// Every file of the mission control that holds words of the chat: one of its own names, or four of its words in a row.
function left(root,rows=GONE){
 const runs=new Set(rows.flatMap(r=>[r.text,r.answer||'']).flatMap(text=>{const w=plain(text).split(' ');return w.slice(3).map((_,i)=>w.slice(i,i+4).join(' '));}));
 return files(root).filter(name=>{const text=name+'\n'+fs.readFileSync(path.join(root,name),'latin1'),low=text.toLowerCase(),said=plain(text.replace(/\\[nrt"]/g,' '));return WORDS.some(w=>low.includes(w))||[...runs].some(r=>said.includes(r));});
}
const snapshot=root=>new Map(files(root).filter(f=>f.startsWith('notebook/')).map(f=>[f,fs.readFileSync(path.join(root,f),'latin1')]));
const code=expected=>error=>{assert.equal(error.code,expected,error.stack);assert.match(error.message,/^Nothing (?:more )?was removed/);return true;};

test('a chat that left a day log line, a fact, a closed reminder, a receipt and a note: nothing of its words is left, and nothing else changed',async()=>{
 const w=await world(),{root,store}=w;
 assert.ok(left(root).length>8,'the words are in many places: '+left(root));
 const [chat]=await find(w,'zebrafinch');assert.equal(chat.chat,CHAT);assert.equal(chat.messages,3);
 const before=snapshot(root),seen=preview(w,chat.chat);
 assert.deepEqual(snapshot(root),before,'looking changes nothing');
 const kinds=seen.always.map(a=>a.kind);
 for(const kind of ['saved messages','copy of the app','line in the day log','words at a reminder','note of the nightly run','Now note'])assert.ok(kinds.includes(kind),kind+' in '+kinds);
 const choice=title=>seen.choice.find(c=>c.title.includes(title));
 assert.deepEqual(seen.choice.map(c=>[c.title,c.ticked,c.why]).sort(),[['Shopping list',false,'during'],['Zebrafinch diary',false,'during'],[choice('Quokkaville').title,true,'from']].sort());
 const done=await forget(w,seen.id,{also:[w.fact.uid,w.note.uid],yes:YES});
 assert.equal(done.went.messages,3);assert.equal(done.went.records,2);assert.deepEqual(done.kept,[]);
 assert.deepEqual(left(root),[]);
 store.scan(true);
 // The reminder stays closed.
 const closing=store.list('moments').find(m=>m.deadline_id==='due-vet-visit');assert.equal(closing.evidence,FORGOTTEN_WORDS);assert.ok(!closing.removed_at);assert.match(store.get('deadlines','due-vet-visit').log,/said in a chat you asked Godspeed to forget/);
 const open=createDueCommands({root,commandArgs:[],date:DAY,store,copy:false}).stateRows(DAY,false,{}).filter(r=>['overdue','open','now','soon','later'].includes(r.state));assert.deepEqual(open.map(r=>r.slug),[]);
 // The day log holds the other chat's lines, and what closed a line that is gone does not name it any more.
 const log=store.get('notes','day-log-'+DAY);assert.deepEqual(log.items.map(i=>i.text),['Paint the harbour fence green.','Choose a tent.']);assert.equal(log.content,dayLogBody(DAY,log.items));
 assert.equal(log.source_rows,sourceRowsHash(archivedExchanges(root,{day:DAY,timezone:'UTC',terms:[]})),'the next night does not ask the AI for that day again');
 assert.deepEqual(store.get('notes','day-log-2026-12-02').items[0].closes,[w.log.items[3].id]);
 assert.equal(readLedger(root).reminders['library-card'].items.length,1);assert.equal(store.get(RECORD_TYPE,RECORD_ID).reminders['library-card'].items.length,1);
 assert.ok(readNowNote(store).text);
 // Every other record is byte for byte what it was.
 const after=snapshot(root),changed=[...before].filter(([f,text])=>after.get(f)!==text).map(([f])=>f.replace(/^notebook\/(_system\/)?/,'').replace(/[0-9a-f]{8}-[0-9a-f-]{20,}|[0-9a-f]{32}/g,'#').replace(/-[0-9a-f]{8}\./,'-#.')).sort();
 assert.deepEqual(changed,['Day log/Day log 2026-12-01.md','Day log/Day log 2026-12-02.md','Deadlines/Arrange a visit to the vet.md','Facts/lives-in - Quokkaville.md','Timeline/2026-12-01 Done Arrange a visit to the vet.md','Zebrafinch diary.md','fact_slots/fact-slots-#.json','now_note/current.json','record_history/#.json','reminder_record/current.json']);
 for(const r of [w.shopping,w.old])assert.deepEqual(store.get('notes',r.id),r);
 // The nightly run counts its messages as read.
 const again=await rememberWhatYouSaid({root,store,query:new QueryService(store),domains:new Domains(new QueryService(store)),notebook:true,now:new Date('2026-12-03T04:20:00Z'),terms:[],model:async()=>assert.fail('asked again')});
 assert.equal(again.failed,0);assert.ok(!store.list('claims').some(c=>c.value==='Quokkaville'));
});

// ================================================================ whose trace it is
// Messages saved before 2.0.13 have an id of the app and the words, so every "yes" has the same.
test('an id that another chat has too takes nothing of that chat: what both may have left is shown and stays',async()=>{
 const root=folder(),store=new Store(root),id='ab'.repeat(8),said=(n,chat,day=DAY)=>({...row(n,chat,'yes, please do that now','Done.'),id,at:`${day}T09:${String(n).padStart(2,'0')}:00`});
 archive(root,[said(1,'keep','2026-11-20'),said(2,'gone','2026-11-28'),said(3,'keep'),said(4,'gone')]);
 const line=day=>{const items=[{id:day+'-1',kind:'decided',who:'person',text:'It is done on '+day+'.',cites:[{id,quote:'yes, please do that now'}],closes:[]}];return save(store,'notes',{id:'day-log-'+day,title:'Day log '+day,content:dayLogBody(day,items),folder_path:'Day log',source_app:'day-log',day,items,source_rows:'x'});};
 const [theirs,mine,both]=['2026-11-20','2026-11-28',DAY].map(line),fact=(name,created_at)=>save(store,'claims',{attribute:'note',value:name,source_type:'conversation_archive',source_id:id,evidence_quote:'yes, please do that now',created_at});
 const early=fact('early','2026-11-21T04:00:00.000Z'),late=fact('late','2026-12-02T04:00:00.000Z'),w={root,store},seen=preview(w,CHAT);
 assert.deepEqual(seen.always.filter(a=>a.kind==='line in the day log').map(a=>a.title),['Day log 2026-11-28']);
 const unsure=seen.choice.filter(c=>c.why==='unsure');assert.deepEqual(unsure.map(c=>[c.id,c.ticked]).sort(),[[both.items[0].id,false],[late.uid,false]].sort());
 assert.ok(!seen.choice.some(c=>c.id===early.uid),'a fact from before that chat did not come from it');
 await forget(w,seen.id,{yes:YES});
 assert.deepEqual(store.get('notes',theirs.id),theirs);assert.deepEqual(store.get('notes',both.id),both);assert.deepEqual([early,late].map(f=>store.get('claims',f.id)),[early,late]);assert.deepEqual(store.get('notes',mine.id).items,[]);
});
test('such a line goes when the person chose it',async()=>{
 const root=folder(),store=new Store(root),id='cd'.repeat(8);archive(root,[{...row(1,'keep','yes, please do that now'),id},{...row(2,'gone','yes, please do that now'),id}]);
 const items=[{id:DAY+'-1',kind:'decided',who:'person',text:'It is done.',cites:[{id,quote:'yes, please do that now'}],closes:[]}];store.save('notes',{id:'day-log-'+DAY,title:'Day log',content:dayLogBody(DAY,items),source_app:'day-log',day:DAY,items});
 const w={root,store},seen=preview(w,CHAT);await forget(w,seen.id,{yes:YES,also:[DAY+'-1']});assert.deepEqual(store.get('notes','day-log-'+DAY).items,[]);
});

test('a notebook that is running takes the words out of its own search file, whoever removed them',async()=>{
 const w=await world(),{root}=w,theirs=await Store.open(root,{watch:true}),index=new SearchIndex(theirs,{background:true}),stop=theirs.onChange(({changed,gone})=>{index.update(changed);index.forget(gone);});
 const has=()=>['','-wal'].some(end=>{let text='';try{text=fs.readFileSync(path.join(root,'.godspeed','search.sqlite'+end),'latin1').toLowerCase();}catch{}return WORDS.some(x=>text.includes(x));});
 try{
  await index.ready;await index.refreshPastChats();assert.ok(has());
  await forget(w,preview(w,CHAT).id,{yes:YES,also:[w.fact.uid,w.note.uid]});
  for(const end=Date.now()+20000;has()&&Date.now()<end;){theirs.scan();await new Promise(done=>setTimeout(done,100));}
  assert.ok(!has());assert.ok(!index.search('Zebrafinch').length);assert.ok(index.search('Shopping').length);
 }finally{stop();theirs.unwatch();await index.close();}
 assert.deepEqual(left(root),[]);
});

// ================================================================ when nothing may go
test('without a yes, or when something changed since the preview, nothing goes and nothing is written',async()=>{
 const w=await world(),{root,store}=w,seen=preview(w,CHAT),before=snapshot(root),rows=fs.readFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),'utf8');
 const nothing=()=>{assert.deepEqual(snapshot(root),before);assert.equal(readForgotten(root).requests.length,0);assert.ok(!fs.existsSync(path.join(root,'.godspeed','forgetting'))||!fs.readdirSync(path.join(root,'.godspeed','forgetting')).length);};
 for(const yes of [undefined,'','  ','?',true,1])await assert.rejects(forget(w,seen.id,{yes}),code('YES'));
 for(const id of [undefined,'','x',seen.id.slice(0,-1),CHAT])await assert.rejects(forget(w,id,{yes:YES}),code('UNKNOWN'));
 await assert.rejects(forget(w,seen.id.slice(0,-1)+(seen.id.endsWith('0')?'1':'0'),{yes:YES}),code('CHANGED'));
 await assert.rejects(forget(w,seen.id,{yes:YES,also:[w.old.uid]}),code('UNKNOWN'),'a record that was not in the preview cannot be named');
 nothing();
 // A new message in the chat, a new one in another chat, a changed record.
 archive(root,[...ALL,row(9,'keep','Something else entirely.')]);assert.equal(preview(w,CHAT).id,seen.id,'another chat changes nothing about this one');
 archive(root,[...ALL,row(9,'gone','One more thing.')]);await assert.rejects(forget(w,seen.id,{yes:YES}),code('CHANGED'));
 atomic(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),rows);nothing();
 store.save('notes',{...w.note,content:'Something the person wrote meanwhile.'},w.note._hash);await assert.rejects(forget(w,seen.id,{yes:YES}),code('CHANGED'));
 assert.equal(store.get('notes',w.note.id).content,'Something the person wrote meanwhile.');assert.equal(readForgotten(root).requests.length,0);
 assert.throws(()=>preview(w,'guessed:nothing@2026-12-01T08:00:00'),e=>e.code==='CHANGED');
});

test('what was not chosen stays, and no longer quotes the chat',async()=>{
 const w=await world(),{root,store}=w,seen=preview(w,CHAT);await forget(w,seen.id,{yes:YES,also:[]});
 const fact=store.get('claims',w.fact.id);assert.equal(fact.value,'Quokkaville');assert.equal(fact.evidence_quote,null);assert.equal(fact.source_id,w.fact.source_id);
 assert.deepEqual(store.get('notes',w.note.id),w.note);
 assert.ok(!JSON.stringify(store.list('record_history').filter(h=>h.source_uid===w.fact.uid)).includes('I moved'));
 const names=left(root,[{text:'I moved to Quokkaville on 1 November'}]).filter(f=>!/Facts|Zebrafinch|record_history|search\.sqlite/.test(f));
 assert.deepEqual(names.filter(f=>!/changes\.log/.test(f)),[]);
 // An earlier version that another computer still has does not come back with the next write.
 const old=w.fact,history={format:1,type:'record_history',id:old.uid+'-1-x',uid:'history-x',revision:1,device:'history',created_at:old.updated_at,updated_at:old.updated_at,source_uid:old.uid,source_type:'claims',source_id:old.id,snapshot:old,references:[],aliases:[]};
 store.withLock(()=>store.commit([history]));assert.ok(!store.get('record_history',history.id));
});

test('a change the nightly run planned and did not make is not made after the chat is forgotten',async()=>{
 const root=folder(),store=new Store(root),query=new QueryService(store),domains=new Domains(query),w={root,store};archive(root);
 const night=(more)=>rememberWhatYouSaid({root,now:NOW,terms:[],...more}),pending=()=>fs.readdirSync(path.join(root,'routines','remember-what-you-said','pending'));
 await night({store,query,domains,notebook:false,model:async()=>({facts:[{subject:{kind:'self'},kind:'home-city',value:'Quokkaville',date:'2026-11-01',one_or_many:'one',confidence:'certain',citation:cite(GONE[0],'I moved to Quokkaville on 1 November')}],people:[],things:[],events:[]})});
 assert.equal(pending().length,1);assert.ok(left(root).some(f=>f.includes('/pending/')));
 await forget(w,preview(w,CHAT).id,{yes:YES});assert.deepEqual(left(root),[]);assert.equal(pending().length,1);
 const run=await night({store,query,domains,notebook:true,model:async()=>assert.fail('asked again')});assert.equal(run.failed,0);assert.equal(run.completed,1);assert.equal(pending().length,0);assert.ok(!store.list('claims').length);
});
test('somebody first named in the chat, and a page that repeats it, are shown and go only when they are chosen',async()=>{
 for(const chosen of [false,true]){
  const root=folder(),store=new Store(root),query=new QueryService(store),w={root,store},talk=row(2,'gone','Doctor Snorkelweed from Quokkaville opened a practice on 30 November 2026.','Noted.');archive(root,[talk]);
  await rememberWhatYouSaid({root,store,query,domains:new Domains(query),notebook:true,now:NOW,terms:[],model:async()=>({facts:[],people:[{id:'p1',name:'Doctor Snorkelweed'}],things:[],events:[{what:'Doctor Snorkelweed opened a practice',day:'2026-11-30',participants:[{kind:'new-person',id:'p1'}],citation:cite(talk,'Doctor Snorkelweed from Quokkaville opened a practice on 30 November 2026')}]})});
  const person=store.list('contacts')[0];assert.ok(person,'the nightly run made a person');
  const copy=save(store,'notes',{id:'copied',title:'Copied',content:'I heard: doctor Snorkelweed from Quokkaville opened a practice on 30 November.'}),short=save(store,'notes',{id:'short',title:'Practice',content:'They opened a practice on 30 November.'});
  const seen=preview(w,CHAT),why=Object.fromEntries(seen.choice.map(c=>[c.id,[c.why,c.ticked]])),event=store.list('moments')[0];
  assert.deepEqual(why,{[event.uid]:['from',true],[person.uid]:['named',false],[copy.uid]:['repeats',false]});
  await forget(w,seen.id,{yes:YES,...(chosen?{also:[event.uid,person.uid,copy.uid]}:{})});
  assert.equal(store.list('moments').length,0);assert.deepEqual(store.get('notes','short'),short);
  if(chosen){assert.deepEqual(left(root),[]);assert.equal(store.list('moment_participants').length,0);}
  else{assert.deepEqual(store.get('notes','copied'),copy);assert.equal(store.list('contacts')[0].name,'Doctor Snorkelweed');}
 }
});

test('what the person kept of one forgotten chat is not offered as coming from the next one',async()=>{
 const w=await world(),{root,store}=w;await forget(w,preview(w,CHAT).id,{yes:YES,also:[]});
 const other=preview(w,'claude-code:keep');assert.ok(!other.choice.some(c=>c.id===w.fact.uid),JSON.stringify(other.choice));assert.deepEqual(other.always.filter(a=>a.kind==='line in the day log').map(a=>a.words),['Paint the harbour fence green.']);
 const again=preview(w,CHAT);assert.equal(again.chat.forgotten,true);assert.deepEqual(again.choice.map(c=>[c.id,c.why]),[[w.fact.uid,'from']]);
 await forget(w,other.id,{yes:YES});assert.ok(store.get('claims',w.fact.id));
 await forget(w,preview(w,CHAT).id,{yes:YES});assert.ok(!store.list('claims').length,'and it can still be removed later');assert.equal(readForgotten(root).requests.length,3);
});
test('two versions of a record that waited for a decision go with it, and those of another record stay',async()=>{
 const w=await world(),{root,store}=w,page='notebook/x.md',saved=(name,record,more={})=>atomic(path.join(root,'conflicts',name+'.json'),JSON.stringify({id:name,path:page,encoding:'utf8',base:null,local:encode(record),remote:encode(record),...more}));
 const {_hash:_,...note}=w.note,{_hash:__,...list}=w.shopping;saved('gone',note);saved('other',{...list,references:[{type:'notes',id:w.note.id,uid:w.note.uid}]});saved('broken',note,{local:'{',remote:null});
 await forget(w,preview(w,CHAT).id,{yes:YES,also:[w.note.uid]});
 assert.deepEqual(fs.readdirSync(path.join(root,'conflicts')).sort(),['broken.json','other.json']);
});

// ================================================================ broken off
for(const at of ['request','notebook','ledger','rows','now','search'])test(`broken off after "${at}", the same call goes on and ends the same, and so does the hourly run`,async()=>{
 for(const way of ['call','hourly']){
  const w=await world(),{root,store}=w,seen=preview(w,CHAT),choice={yes:YES,also:[w.fact.uid,w.note.uid]};
  await assert.rejects(forget({...w,step:name=>{if(name===at)throw Error('the power went');}},seen.id,choice),/the power went/);
  assert.equal(readForgotten(root).requests.length,1,'the request is written first');
  const kept=fs.readdirSync(path.join(root,'.godspeed','forgetting'));assert.equal(kept.length,1);assert.ok(!WORDS.some(x=>fs.readFileSync(path.join(root,'.godspeed','forgetting',kept[0]),'utf8').toLowerCase().includes(x)));
  if(way==='call')assert.equal((await forget(w,seen.id,choice)).done,true);else assert.equal((await clean({root,open:()=>new Store(root)})).notebook,true);
  store.scan(true);assert.deepEqual(left(root),[],way);assert.deepEqual(store.get('notes','shopping'),w.shopping);assert.ok(!store.list('claims').length);
  assert.deepEqual(fs.readdirSync(path.join(root,'.godspeed','forgetting')).filter(n=>n!=='state.json'),[]);
  const after=snapshot(root),again=await forget(w,seen.id,choice);assert.equal(again.already,true);assert.deepEqual(snapshot(root),after);
 }
});
test('a record somebody changed after the yes stays when the removal goes on later',async()=>{
 const w=await world(),{store}=w,seen=preview(w,CHAT),choice={yes:YES,also:[w.fact.uid,w.note.uid]};
 await assert.rejects(forget({...w,step:()=>{throw Error('the power went');}},seen.id,choice));
 store.save('notes',{...w.note,content:'Something the person wrote meanwhile.'},w.note._hash);await forget(w,seen.id,choice);
 assert.equal(store.get('notes',w.note.id).content,'Something the person wrote meanwhile.');assert.ok(!store.list('claims').length);
});

// ================================================================ finding
test('chats are found by their words, newest first, and by what they mean where that is on',async()=>{
 const root=folder(),w={root};archive(root,[...ALL,row(20,'cafe','Das Café Zürich war schön.'),row(21,'fence','The harbour fence again.')]);
 assert.deepEqual((await find(w,'')).map(c=>c.chat.slice(12)),['fence','cafe','gone','later','keep']);assert.equal((await find(w,'',{limit:2})).length,2);
 assert.deepEqual((await find(w,'the harbour fence')).map(c=>c.chat.slice(12)),['fence','keep']);
 const [c]=await find(w,'cafe zurich');assert.deepEqual(c,{chat:'claude-code:cafe',first:`${DAY}T08:20:00Z`,last:`${DAY}T08:20:00Z`,day:c.day,computers:['laptop'],app:'claude-code',project:'p',messages:1,starts:'Das Café Zürich war schön.',found:'words'});
 assert.deepEqual(await find(w,'volcano'),[]);
 const meant=await find({root,ask:async()=>[GONE[0].id,'unknown']},'my sick bird');assert.deepEqual(meant.map(c=>[c.chat,c.found]),[[CHAT,'meaning']]);
 assert.deepEqual(await find({root,ask:async()=>{throw Error('no notebook');}},'volcano'),[]);
});
test('messages without the name of their chat are taken for one when less than two hours lie between them',async()=>{
 const root=folder(),store=new Store(root),w={root,store},at=(n,time,more)=>({...row(n,null,'message '+n),at:`${DAY}T${time}:00`,...more});
 archive(root,[at(1,'08:00'),at(2,'09:30'),at(3,'11:00'),at(4,'13:30'),at(5,'09:00',{machine:'desk'}),at(6,'09:10',{tool:'codex'}),row(7,'keep','Another one')]);
 const found=await find(w,'message',{limit:9});assert.deepEqual(found.map(c=>[c.guessed,c.messages]).sort(),[[true,1],[true,1],[true,1],[true,3]]);
 const three=found.find(c=>c.messages===3);await forget(w,preview(w,three.chat).id,{yes:YES});
 assert.deepEqual(fs.readFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),'utf8').trim().split('\n').map(l=>Number(JSON.parse(l).id)),[4,5,6,7]);
 assert.deepEqual(readForgotten(root).requests[0].chats,[]);assert.throws(()=>preview(w,three.chat),e=>e.code==='CHANGED');
});
test('the chat the person is in can be forgotten before a word of it is saved',async()=>{
 const root=folder(),store=new Store(root),w={root,store},now='claude-code:the-one-i-am-in',seen=preview(w,now);
 assert.equal(seen.chat.unsaved,true);assert.deepEqual([seen.always,seen.choice],[[],[]]);
 const done=await forget(w,seen.id,{yes:YES});assert.match(done.sentences[0],/Nothing said in this chat is saved from now on/);
 archive(root,[{...row(1,'x','My zebrafinch'),chat:now},row(2,'keep','Hello')]);assert.deepEqual((await find(w,'')).map(c=>c.chat),['claude-code:keep']);
 assert.equal(preview(w,now).chat.forgotten,true);
 assert.throws(()=>preview(w,'not a chat'),e=>e.code==='CHANGED');
});
test('a password in the chat is named, and the sentences are plain',async()=>{
 const root=folder(),store=new Store(root),w={root,store};archive(root,[row(1,'gone','The password is Tr0ub4dor, keep it.','Noted.')]);
 const seen=preview(w,CHAT);assert.equal(seen.secret,true);const done=await forget(w,seen.id,{yes:YES}),said=done.sentences.join(' ');
 assert.match(said,/Change it/);assert.match(said,/Backups keep it/);assert.deepEqual(done.stays.map(s=>s.what),['backups','memory','copy','company']);assert.doesNotMatch(said,/\.(?:json|mjs|md)\b|prompts\/|\u2014|Tr0ub4dor/);
});
test('what no Godspeed removes is said, as far as it applies to this chat',async()=>{
 const root=folder(),store=new Store(root),w={root,store},stays=chat=>preview(w,chat).stays;archive(root,[{...row(1,'x','Put the gutter on the board'),tool:'hermes',chat:'hermes:one'},row(2,'gone','Hello')]);
 atomic(path.join(root,'.godspeed','sync-config.json'),'{}');
 assert.deepEqual(stays('hermes:one').map(s=>s.what),['history','backups','board','memory','database','copy','company']);assert.match(stays('hermes:one')[2].sentence,/task board of Hermes stay/);
 assert.deepEqual(stays(CHAT).map(s=>s.what),['history','backups','memory','copy','company']);assert.deepEqual(stays('codex:now').map(s=>s.what),['memory','database','copy','company']);
});

// ================================================================ the other computers
test('another computer takes the words out of what only it has, by the list alone, and later of what arrived since',async()=>{
 const w=await world(),{root,store}=w,start=Date.now(),H=3600000;writeForgotten(root,{chats:[CHAT]});let opened=0;const run=hours=>clean({root,now:start+hours*H,open:()=>{opened++;return store;}});
 assert.deepEqual(await run(0),{ledger:true,notebook:false});
 const ledger=fs.readFileSync(path.join(root,'.godspeed','reminder-record.json'),'utf8');assert.ok(!ledger.includes('Snorkelweed'));assert.ok(ledger.includes('library card'));
 assert.deepEqual(await run(1),{ledger:false,notebook:false});assert.equal(opened,0,'the other computer is still sending its own changes');
 assert.deepEqual(await run(7),{ledger:false,notebook:true});
 assert.deepEqual(store.get('notes','day-log-'+DAY).items.map(i=>i.text),['Paint the harbour fence green.','Choose a tent.']);
 assert.ok(store.get('notes',w.note.id),'what the person has to choose is no matter of this computer');const fact=store.get('claims',w.fact.id);assert.equal(fact.value,'Quokkaville');assert.equal(fact.evidence_quote,null);
 assert.deepEqual(await run(8),{ledger:false,notebook:false});assert.deepEqual(await run(30),{ledger:false,notebook:true});assert.deepEqual(await run(400),{ledger:false,notebook:false});assert.equal(opened,2);
 const empty=folder();assert.deepEqual(await clean({root:empty,open:()=>assert.fail('nothing to do')}),{ledger:false,notebook:false});
});
for(const [way,setup] of Object.entries(WAYS))test(`synced as a ${way}: the other computer loses it as well, and nothing of it comes back`,async()=>{
 const w=await world(),install=setup(folder()),a=install('laptop'),synced=m=>{const s=m.sync.reconcile();assert.equal(s.state,'synced',JSON.stringify(s));};
 for(const part of ['notebook','prompts','routines'])if(fs.existsSync(path.join(w.root,part)))fs.cpSync(path.join(w.root,part),path.join(a.dir,part),{recursive:true});
 a.store.scan(true);synced(a);const b=install('desktop');synced(b);b.store.scan(true);const search=async()=>{const index=new SearchIndex(b.store);index.rebuild();await index.close();};await search();
 assert.equal(b.store.get('notes',w.note.id).title,'Zebrafinch diary');fs.cpSync(path.join(w.root,'.godspeed','reminder-record.json'),path.join(b.dir,'.godspeed','reminder-record.json'));
 const here={root:a.dir,store:a.store};await forget(here,preview(here,CHAT).id,{yes:YES,also:[w.fact.uid,w.note.uid]});
 // The other one writes something of its own meanwhile.
 b.store.save('notes',{id:'desk-note',title:'Desk note',content:'Written on the desktop.'});
 synced(a);synced(b);synced(a);const late=7*3600000;await clean({root:b.dir,open:()=>b.store});await clean({root:b.dir,now:Date.now()+late,open:()=>b.store});synced(b);await search();
 for(const m of [a,b]){m.store.scan(true);assert.deepEqual(left(m.dir),[],path.basename(m.dir));assert.deepEqual(conflicts(m.dir),[]);assert.ok(m.store.get('notes','desk-note'));assert.deepEqual(m.store.get('notes','shopping'),w.shopping);assert.ok([...m.store.read().values()].some(r=>r.uid===w.note.uid&&r.purged));}
});

test('which computers are done is read from what each of them wrote',()=>{
 const root=folder();archive(root);const ask=writeForgotten(root,{chats:[CHAT],at:'2026-12-02T10:00:00Z',by:'laptop'});
 const ran=(machine,at)=>atomic(path.join(root,'prompts','archive','status',machine+'.json'),JSON.stringify({machine,at})),did=(machine,more)=>atomic(path.join(root,'prompts','forgotten','done',machine+'.json'),JSON.stringify({version:1,machine,at:'2026-12-02T11:00:00Z',done:[],waiting:[],...more}));
 ran('laptop','2026-12-02T10:30:00Z');did('laptop',{done:[ask.id]});ran('asleep','2026-12-01T10:00:00Z');ran('ancient','2026-12-02T18:00:00Z');ran('desk','2026-12-02T18:00:00Z');did('desk',{waiting:[{id:ask.id,why:'Codex is open'}]});
 const [one]=status({root});assert.equal(one.id,ask.id);assert.deepEqual(one.computers.map(c=>[c.computer,c.state,c.why]),[['ancient','old',undefined],['asleep','coming',undefined],['desk','waiting','Codex is open'],['laptop','done',undefined]]);
 assert.deepEqual(status({root:folder()}),[]);
});
test('the hourly run cleans what only this computer has on an older Node too',async()=>{
 const {root}=await world(),home=folder(),tool=fileURLToPath(new URL('../../tools/forget-chat.js',import.meta.url)),env={...process.env,HOME:home,USERPROFILE:home,GODSPEED_HOME:home};writeForgotten(root,{chats:[CHAT]});
 const old=(...args)=>spawnSync(process.execPath,['--no-experimental-sqlite',tool,...args,'--godspeed',root],{env,cwd:home,encoding:'utf8',windowsHide:true});
 const r=old('clean');assert.equal(r.status,0,r.stderr);const ledger=fs.readFileSync(path.join(root,'.godspeed','reminder-record.json'),'utf8');assert.ok(!ledger.includes('Snorkelweed'));assert.ok(ledger.includes('library card'));
 assert.match(old('find','x').stderr,/^This needs Node 22/);
});

// ================================================================ the command
test('mc-forget finds, shows, asks for the yes and removes, for a program and for a person',async()=>{
 const w=await world(),{root,store}=w,home=folder(),tool=fileURLToPath(new URL('../../tools/forget-chat.js',import.meta.url));
 const env={...process.env,HOME:home,USERPROFILE:home,GODSPEED_HOME:home,GODSPEED_ROOT:home,GODSPEED_DIR:home,GODSPEED_NOTEBOOK_URL:'http://127.0.0.1:9/mcp'};
 const mc=(...args)=>{const r=spawnSync(process.execPath,[tool,...args,'--godspeed',root],{env,cwd:home,encoding:'utf8',windowsHide:true});assert.doesNotMatch(r.stderr,/Experimental|\n\s+at /);return r;},data=(...args)=>JSON.parse(mc(...args,'--json').stdout);
 assert.match(mc('help').stdout,/mc-forget preview <chat>/);assert.equal(mc('everything').status,1);
 atomic(path.join(root,'.godspeed','sync-config.json'),'{}'); // a notebook is set up here and does not answer
 const [found]=data('find','sick','zebrafinch','--limit','1');assert.equal(found.chat,CHAT);assert.match(mc('find','zebrafinch').stdout,/2026-12-01, laptop, Claude Code: "I moved to Quokkaville[^]*\(3 messages\)\n  claude-code:gone/);assert.match(mc('find','volcano').stdout,/No saved chat/);
 const seen=data('preview',CHAT),said=mc('preview',CHAT).stdout;assert.equal(seen.id,preview(w,CHAT).id);
 for(const words of ['This always goes:','3 saved messages','This is your choice:','[x] fact','[ ] note "Shopping list", saved while you talked','This stays:','Nothing is removed yet.',seen.id])assert.ok(said.includes(words),words+' in '+said);
 const before=snapshot(root);
 for(const args of [[],['--yes'],['--yes','']])assert.equal(data('forget',seen.id,...args).error.code,'YES');
 assert.equal(mc('forget',seen.id,'--yes',YES,'--also').status,1);assert.equal(mc('forget',seen.id,'--yes',YES,'--all').status,1);assert.equal(mc('forget').status,1);assert.match(mc('forget',seen.id).stderr,/^Nothing was removed\. This needs the person's own yes/);
 assert.deepEqual(snapshot(root),before);assert.equal(readForgotten(root).requests.length,0);
 const done=mc('forget',seen.id,'--yes',YES,'--also',[w.fact.uid,w.note.uid].join(','));assert.equal(done.status,0,done.stderr);assert.match(done.stdout,/^Done\. 3 saved messages of this chat are gone\./);
 store.scan(true);assert.deepEqual(left(root),[]);assert.deepEqual(store.get('notes','shopping'),w.shopping);
 assert.equal(data('forget',seen.id,'--yes',YES).already,true);assert.equal(data('status').length,1);assert.match(mc('status').stdout,/a chat of 2026-12-01/);assert.equal(mc('clean').status,0);
});
test('"this chat" is the one of the program that asks, and is never guessed',async()=>{
 const {root}=await world(),home=folder(),tool=fileURLToPath(new URL('../../tools/forget-chat.js',import.meta.url));
 const clear=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(?:CLAUDE_CODE_SESSION_ID|CODEX_THREAD_ID|HERMES_SESSION_ID|OPENCODE)$/.test(k)));
 const look=here=>spawnSync(process.execPath,[tool,'preview','this','--json','--godspeed',root],{env:{...clear,HOME:home,USERPROFILE:home,GODSPEED_HOME:home,...here},cwd:home,encoding:'utf8',windowsHide:true}),said=here=>JSON.parse(look(here).stdout);
 assert.equal(said({CLAUDE_CODE_SESSION_ID:'gone'}).chat.chat,CHAT);
 for(const [name,chat] of [['CODEX_THREAD_ID','codex:new'],['HERMES_SESSION_ID','hermes:new']]){const p=said({[name]:'new'});assert.deepEqual([p.chat.chat,p.chat.unsaved,p.always],[chat,true,[]]);}
 // One program that was started out of another: the name could be that of the wrong chat.
 assert.match(said({CLAUDE_CODE_SESSION_ID:'gone',CODEX_THREAD_ID:'new'}).error.message,/^More than one AI program could be meant by "this": claude-code:gone, codex:new\./);
 assert.match(said({CLAUDE_CODE_SESSION_ID:'gone',OPENCODE:'1'}).error.message,/claude-code:gone, opencode/);
 for(const here of [{},{OPENCODE:'1'}])assert.match(said(here).error.message,/does not tell which chat this is\. About an hour after/);
});
test('a program gives the words, the yes and the choice on the input',async()=>{
 const w=await world(),{root,store}=w,home=folder(),tool=fileURLToPath(new URL('../../tools/forget-chat.js',import.meta.url)),env={...process.env,HOME:home,USERPROFILE:home,GODSPEED_HOME:home};
 const mc=(what,input)=>JSON.parse(spawnSync(process.execPath,[tool,what,'--stdin','--json','--godspeed',root],{env,cwd:home,input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',windowsHide:true}).stdout);
 assert.deepEqual(mc('find',{words:'--limit zebrafinch',limit:1}).map(c=>c.chat),[CHAT]);assert.deepEqual(mc('find',{words:'volcano',means:[GONE[1].id]}).map(c=>[c.chat,c.found]),[[CHAT,'meaning']]);
 const seen=mc('preview',{chat:CHAT}),before=snapshot(root);
 for(const input of ['','nonsense',{preview:seen.id,yes:true},{preview:seen.id,yes:YES,also:'none'},{preview:seen.id,yes:YES,also:[1]},{preview:seen.id}])assert.ok(mc('forget',input).error,JSON.stringify(input));
 assert.deepEqual(snapshot(root),before);
 assert.equal(mc('forget',{preview:seen.id,yes:YES,also:[w.note.uid]}).went.records,1);store.scan(true);assert.ok(!store.get('notes','zebrafinch-diary')?.content);assert.equal(store.get('claims',w.fact.id)?.value,'Quokkaville','what was ticked and not chosen stays');
});
