import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createService} from '../server/main.mjs';
import {PastChats} from '../server/past-chats.mjs';
import {ApiKeys} from '../core/api-keys.mjs';
import {Store,atomic} from '../core/records/store.mjs';
import {readForgotten,writeForgotten} from '../core/forgotten-chats.mjs';

// The server behind the page Past chats (2.0.14, #1780): who may have a chat forgotten, and what the page is told.
// What goes and what stays is tested in forget-chat.test.mjs. Every chat and every person here is made up.
for(const key of Object.keys(process.env))if(/^(GODSPEED_|HERMES_)/.test(key))delete process.env[key];
process.env.GODSPEED_RECORD_MS='0';
const made=[],folder=()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-past-chats-'));made.push(root);return root;};
test.after(()=>{for(const root of made)fs.rmSync(root,{recursive:true,force:true,maxRetries:5});});
const row=(n,chat,day,text,more={})=>({id:String(n).padStart(16,'0'),at:`${day}T08:${String(n%60).padStart(2,'0')}:00`,machine:'laptop',tool:'claude-code',project:'p',text,answer:'I see.',chat:'claude-code:'+chat,...more});
const DOCTOR='claude-code:doctor',ROWS=[
 row(1,'doctor','2026-12-01','Doctor Snorkelweed says my knee needs rest for six weeks, and no running.'),
 row(2,'doctor','2026-12-01','What can I do instead of running?'),
 row(3,'fence','2026-12-02','Which green is right for the harbour fence?',{tool:'codex',chat:'codex:fence'})];
const archive=(root,rows=ROWS)=>atomic(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),rows.map(r=>JSON.stringify(r)+'\n').join(''));
const saved=root=>fs.readFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),'utf8');
async function notebook(t,{rows=ROWS,...options}={}){
 const root=folder();process.env.GODSPEED_ASSISTANT_CONFIG=path.join(root,'no-assistant.json');if(rows)archive(root,rows);
 const store=new Store(root),knee=store.save('notes',{id:'knee-diary',title:'Knee diary',content:'Rest, then swimming.',created_at:'2026-12-01T08:01:30.000Z'});
 const service=await createService({root,port:0,...options});t.after(()=>service.close());
 const open=(port,headers={})=>{
  const base='http://127.0.0.1:'+port,ask=async(route,init={})=>{const r=await fetch(base+'/api/past-chats'+route,{...init,headers:{'Content-Type':'application/json',...headers,...init.headers}});return {status:r.status,body:await r.json()};};
  return {base,get:route=>ask(route),post:(route,input,more={})=>ask(route,{method:'POST',headers:{Origin:base,...more},body:JSON.stringify(input)})};
 };
 return {root,service,knee,open,...open(service.address.port)};
}
const YES='Forget this chat';

test('the page shows the newest chats, finds one by its words, and says when there are more',async t=>{
 const n=await notebook(t),all=(await n.get('')).body;
 assert.deepEqual(all.data.map(c=>[c.chat,c.day,c.app_name,c.messages,c.starts,c.computers]),[['codex:fence','2026-12-02','Codex',1,'Which green is right for the harbour fence?',['laptop']],[DOCTOR,'2026-12-01','Claude Code',2,'Doctor Snorkelweed says my knee needs rest for six weeks, and no running.',['laptop']]]);assert.equal(all.more,false);
 const one=(await n.get('?limit=1')).body;assert.equal(one.data.length,1);assert.equal(one.more,true);
 assert.deepEqual((await n.get('?q='+encodeURIComponent('--yes snorkelweed'))).body.data.map(c=>c.chat),[DOCTOR],'words that look like an option are only words');
 assert.deepEqual((await n.get('?q=volcano')).body,{data:[],more:false});
 assert.deepEqual((await n.get('/status')).body,{data:[]});assert.equal((await n.get('/everything')).status,404);
});
test('a notebook without a saved chat answers with none',async t=>{
 const n=await notebook(t,{rows:null});assert.deepEqual((await n.get('')).body,{data:[],more:false});
 const gone=await n.post('/preview',{chat:'guessed:1'});assert.equal(gone.status,409);assert.match(gone.body.error,/^This chat is not there any more/);
 assert.equal((await n.post('/preview',{})).status,400);
});

test('exactly what was chosen on the page goes, and each computer is named',async t=>{
 const n=await notebook(t);atomic(path.join(n.root,'prompts','archive','status','laptop.json'),JSON.stringify({machine:'laptop',at:'2026-12-02T09:00:00Z'}));
 const seen=(await n.post('/preview',{chat:DOCTOR})).body;
 assert.equal(seen.chat.app_name,'Claude Code');assert.deepEqual(seen.choice.map(c=>[c.id,c.ticked]),[[n.knee.uid,false]]);assert.ok(seen.stays.length);assert.ok(saved(n.root).includes('Snorkelweed'),'a look removes nothing');
 const done=await n.post('/forget',{preview:seen.id,also:[n.knee.uid],yes:YES});
 assert.equal(done.status,200,JSON.stringify(done.body));assert.deepEqual([done.body.done,done.body.went.messages,done.body.went.records],[true,2,1]);assert.deepEqual(done.body.computers.map(c=>[c.computer,c.state]),[['laptop','coming']]);
 assert.ok(!saved(n.root).includes('Snorkelweed'));assert.ok(saved(n.root).includes('harbour fence'));assert.ok(!n.service.store.get('notes','knee-diary')?.content);
 assert.deepEqual((await n.get('')).body.data.map(c=>c.chat),['codex:fence']);
 const [asked]=(await n.get('/status')).body.data;assert.deepEqual([asked.apps,asked.tools,asked.days],[['Claude Code'],['claude-code'],['2026-12-01','2026-12-01']]);assert.ok(!('by' in asked));
 assert.equal((await n.post('/forget',{preview:seen.id,also:[],yes:YES})).body.already,true,'a second press says so');
});
test('nothing chosen means nothing else goes, and a chat that changed since is looked at again',async t=>{
 const n=await notebook(t),seen=(await n.post('/preview',{chat:DOCTOR})).body;
 archive(n.root,[...ROWS,row(4,'doctor','2026-12-02','And may I swim?')]);
 const late=await n.post('/forget',{preview:seen.id,also:[],yes:YES});assert.equal(late.status,409);assert.match(late.body.error,/^Nothing was removed\. The chat, or something that came from it, changed/);assert.ok(saved(n.root).includes('Snorkelweed'));
 const again=(await n.post('/preview',{chat:DOCTOR})).body,strange=await n.post('/forget',{preview:again.id,also:['some-id'],yes:YES});
 assert.equal(strange.status,400);assert.match(strange.body.error,/^Nothing was removed/);assert.ok(saved(n.root).includes('Snorkelweed'));
 assert.equal((await n.post('/forget',{preview:again.id,also:[],yes:YES})).body.went.records,0);assert.ok(!saved(n.root).includes('Snorkelweed'));assert.equal(n.service.store.get('notes','knee-diary').title,'Knee diary');
});

test('nothing but a press on the page has a chat forgotten',async t=>{
 const token='synthetic-setup-code',n=await notebook(t,{token,webPort:0,device:'vps'}),seen=(await n.post('/preview',{chat:DOCTOR})).body,ask={preview:seen.id,also:[],yes:YES},before=saved(n.root);
 const web=n.open(n.service.webAddress.port),send=async(base,route,input)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});assert.equal(r.status,200,route);return {...await r.json(),cookie:r.headers.get('set-cookie')};};
 const assistant=new ApiKeys(n.service.store).invoke('mc-api-keys/generate',{name:'Another program',scopes:['notes','profile']}).api_key,media=(await send(n.base,'/api/pair/claim',{code:(await send(n.base,'/api/pair/create',{})).code})).key;
 const invite=new URLSearchParams((await send(web.base,'/api/auth/bootstrap',{token})).path.split('#')[1]).get('invite'),Cookie=(await send(web.base,'/api/auth/setup',{username:'owner-test',password:'correct horse battery staple',invite})).cookie.split(';')[0];
 assert.ok(assistant&&media&&Cookie);
 const tries={
  'without an Origin':()=>n.post('/forget',ask,{Origin:''}),
  'from another site':()=>n.post('/forget',ask,{Origin:'https://elsewhere.example'}),
  'from a page without an address':()=>n.post('/forget',ask,{Origin:'null'}),
  'from another site on this computer':()=>n.post('/forget',ask,{'Sec-Fetch-Site':'same-site'}),
  'as a form':()=>n.post('/forget',ask,{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'}),
  'by an address':()=>n.get('/forget?preview='+encodeURIComponent(seen.id)+'&also=&yes=yes'),
  'without the choice':()=>n.post('/forget',{preview:seen.id,yes:YES}),
  'with a choice that is no list':()=>n.post('/forget',{...ask,also:'none'}),
  'without a yes':()=>n.post('/forget',{preview:seen.id,also:[]}),
  'with an empty yes':()=>n.post('/forget',{...ask,yes:' '}),
  'without a preview':()=>n.post('/forget',{chat:DOCTOR,also:[],yes:YES}),
  'from the web without a sign-in':()=>web.post('/forget',ask),
  'from the web with the key of an assistant':()=>web.post('/forget',ask,{Authorization:'Bearer '+assistant}),
  'from the web with the key for the media':()=>web.post('/forget',ask,{'X-Godspeed-Pair-Key':media}),
  'from another site, with the sign-in':()=>web.post('/forget',ask,{Cookie,Origin:'https://elsewhere.example'}),
  'from a program, with the sign-in':()=>web.post('/forget',ask,{Cookie,Origin:''}),
 };
 for(const [how,press] of Object.entries(tries)){const r=await press();assert.ok([400,401,403,404].includes(r.status),how+': '+r.status+' '+JSON.stringify(r.body));}
 assert.equal(saved(n.root),before);assert.equal(readForgotten(n.root).requests.length,0);
 for(const route of ['','?q=knee','/status'])assert.equal((await web.get(route)).status,401,'the words of a chat need a sign-in too');
 assert.equal((await fetch(n.base+'/api/past-chats',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403,'another site cannot make this computer read all chats');
 // The owner who signed in on the web is the same person.
 const mine=n.open(n.service.webAddress.port,{Cookie});assert.equal((await mine.get('')).body.data.length,2);
 assert.equal((await mine.post('/forget',ask)).body.done,true);assert.ok(!saved(n.root).includes('Snorkelweed'));
});

// ================================================================ when the program does not do it
const stand=(root,code)=>{const file=path.join(root,'stand-in.js');fs.writeFileSync(file,code);return file;};
function alone({root=folder(),code,limits}){const log=[];return {root,log,chats:new PastChats({store:{root,scan(){}},index:{},tool:stand(root,code),limits,log:line=>log.push(line)})};}
test('a look that fails or takes too long says so in plain words, and no word of a chat reaches the log',async()=>{
 const failing=alone({code:`process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({error:{code:'FAILED',message:'Unexpected token in "my knee hurts"'}}));process.exitCode=1;});`});
 await assert.rejects(failing.chats.preview({chat:DOCTOR}),e=>e.status===500&&/^Godspeed could not find out what this chat left behind\. Nothing was removed\./.test(e.message));
 assert.equal(failing.log.length,1);assert.doesNotMatch(failing.log.join(),/knee|doctor/);
 const silent=alone({code:'process.exit(3)'});await assert.rejects(silent.chats.find({words:'knee'}),/Your saved chats could not be read/);assert.doesNotMatch(silent.log.join(),/knee/);
 const slow=alone({code:'setTimeout(()=>{},60000)',limits:{preview:300}});await assert.rejects(slow.chats.preview({chat:DOCTOR}),e=>e.status===504&&/took too long/.test(e.message));
 const busy=alone({code:`console.log(JSON.stringify({error:{code:'WRITER_BUSY',message:'x'}}));process.exitCode=1;`});await assert.rejects(busy.chats.preview({chat:DOCTOR}),e=>e.status===503&&/^Mission Control is busy/.test(e.message));
});
test('the words of a person stand nowhere behind the command, where every other program could read them',async()=>{
 const one=alone({code:`let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log(JSON.stringify([{chat:'a:b',app:'codex',args:process.argv.slice(2),input:JSON.parse(t)}])));`});
 const [seen]=(await one.chats.find({words:'my knee'})).data;assert.ok(!seen.args.join(' ').includes('knee'),seen.args.join(' '));assert.equal(seen.input.words,'my knee');
});
test('a page that is closed stops the look and not the removal',async()=>{
 const code=ms=>`const fs=require('fs');fs.writeFileSync('began',String(process.pid));process.stdin.resume().on('end',()=>setTimeout(()=>{fs.writeFileSync('finished','x');console.log('{"done":true}');},${ms}));`;
 const one=alone({code:code(20000)}),gone=new AbortController(),look=one.chats.preview({chat:DOCTOR},gone.signal),began=path.join(one.root,'began'),soon=async(what,is)=>{for(const end=Date.now()+15000;!is();){assert.ok(Date.now()<end,what);await new Promise(done=>setTimeout(done,50));}};
 await Promise.all([assert.rejects(look,e=>e.code==='ABORTED'),soon('it starts',()=>fs.existsSync(began)&&fs.readFileSync(began,'utf8')).then(()=>gone.abort())]);
 const pid=Number(fs.readFileSync(began,'utf8'));await soon('it is stopped',()=>{try{process.kill(pid,0);return false;}catch{return true;}});assert.ok(!fs.existsSync(path.join(one.root,'finished')));
 const two=alone({code:code(300)});assert.equal((await two.chats.forget({preview:'a.b',also:[],yes:YES})).done,true);assert.ok(fs.existsSync(path.join(two.root,'finished')));
});
test('a yes that was saved before something went wrong is not called a failure',async()=>{
 const one=alone({code:`console.log(JSON.stringify({error:{code:'BUSY',message:'x'}}));process.exitCode=1;`}),key='0123456789abcdef01234567',preview='Y2xhdWRl.'+key;archive(one.root);
 await assert.rejects(one.chats.forget({preview,also:[],yes:YES}),e=>e.status===503&&/^Mission Control is busy with something else\. Nothing was removed/.test(e.message));
 writeForgotten(one.root,{chats:[DOCTOR],id:key});const r=await one.chats.forget({preview,also:[],yes:YES});assert.deepEqual([r.later,r.id,r.done],[true,key,undefined]);
});
