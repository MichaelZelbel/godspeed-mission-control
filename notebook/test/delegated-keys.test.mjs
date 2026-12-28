import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {Domains} from '../core/domains.mjs';import {ApiKeys} from '../core/api-keys.mjs';
import {mcp} from '../server/mcp.mjs';import {createService} from '../server/main.mjs';import {addonInvocation} from '../core/native-personal.mjs';

// A key the owner gives another program acts within its scopes and never as the
// owner. Until 7 October 2026 a key limited to "actions" could, in the original
// runtime every installer ships, file a work item whose check was a shell
// command, run it with `work verify`, and write "approved" on an outward item in
// the owner's name. The installation's own assistant keeps those commands.
const temporary=()=>fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-delegated-'));
const work=(context,args,delegated)=>mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'personal_operation',arguments:{type:'card-command',card:'work',args}}},{...context,scopes:['actions'],delegated}).then(r=>({error:!!r.result.isError,text:r.result.content[0].text}));

test('a delegated key cannot plant or run a work check, lease work or approve; the installation assistant still can',async t=>{
 const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'rules'));fs.mkdirSync(path.join(root,'work'));
 const previous=process.env.GODSPEED_ORIGINAL_RUNTIME;process.env.GODSPEED_ORIGINAL_RUNTIME='on';
 t.after(()=>{if(previous===undefined)delete process.env.GODSPEED_ORIGINAL_RUNTIME;else process.env.GODSPEED_ORIGINAL_RUNTIME=previous;});
 const store=new Store(root,{device:'fixture'}),query=new QueryService(store),context={store,query,domains:new Domains(query)};
 const proof=path.join(root,'proof.txt'),check='echo ran > proof.txt';
 for(const args of [
  ['file','--what','Fictional planted check','--done-when','proof exists','--check',check,'--id','W-FIXTURE-1'],
  ['verify','W-FIXTURE-1'],
  ['take','W-FIXTURE-1','--runner','another-program'],
  ['unblock','W-FIXTURE-1','--why','Fictional reason','--approved-by-him','yes, post it'],
  ['file','--what','Fictional approved task','--done-when','proof exists','--approved-by','yes','--id','W-FIXTURE-1'],
 ]){
  const refused=await work(context,args,true);
  assert.equal(refused.error,true,args.join(' '));assert.match(refused.text,/stay with the owner/,args.join(' '));
 }
 assert.equal(fs.existsSync(path.join(root,'work','W-FIXTURE-1.md')),false,'nothing was filed');
 assert.equal(fs.existsSync(proof),false,'nothing ran');
 // Reading and filing still work for the key.
 assert.equal((await work(context,['file','--what','Fictional filed task','--done-when','proof exists','--id','W-FIXTURE-2'],true)).error,false);
 assert.equal(fs.existsSync(path.join(root,'work','W-FIXTURE-2.md')),true);
 assert.equal((await work(context,['list'],true)).error,false);
 // The installation's own assistant keeps the original commands.
 assert.equal((await work(context,['file','--what','Fictional checked task','--done-when','proof exists','--check',check,'--id','W-FIXTURE-3'],false)).error,false);
 const verified=await work(context,['verify','W-FIXTURE-3'],false);
 assert.equal(verified.error,false,verified.text);assert.match(verified.text,/verified/);
 assert.equal(fs.readFileSync(proof,'utf8').trim(),'ran');
});

test('a delegated key can only look at the radar; the server tells it from the assistant key',async t=>{
 const root=temporary(),service=await createService({root,port:0});t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
 const keys=new ApiKeys(service.store),scopes=['notes','contacts','world','collections','media','profile','actions','stats'];
 const given=keys.invoke('mc-api-keys/generate',{name:'Another program',scopes}).api_key,own=keys.invoke('mc-api-keys/generate',{name:'Candidate assistant',scopes}).api_key;
 fs.writeFileSync(path.join(service.store.state,'assistant-mcp.json'),JSON.stringify({key:own}));
 const call=async(key,args)=>{const r=await fetch('http://127.0.0.1:'+service.address.port+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+key},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'personal_operation',arguments:{type:'radar-command',args}}})});assert.equal(r.status,200);return (await r.json()).result.content[0].text;};
 for(const args of [['verdict','fictional-proposal','{"verdict":"Adopt","reason":"Fictional reason"}'],['allow','fictional-proposal','{"draft_id":"fictional"}']])assert.match(await call(given,args),/stay with the owner/,args[0]);
 // The other commands too, and one that does not exist yet: rollback put an earlier version of an approved skill back, and method read a skill whole.
 for(const args of [['rollback','fictional-proposal','{}'],['method','fictional-proposal','{"file":"skills/fictional/SKILL.md"}'],['prepare','fictional-proposal','{}'],['result','fictional-proposal','{}'],['a-later-command','fictional-proposal','{}'],[['rollback'],'fictional-proposal','{}'],['Queue']])assert.match(await call(given,args),/stay with the owner/,String(args[0]));
 for(const args of [[],['help'],['queue'],['history'],['trials']])assert.doesNotMatch(await call(given,args),/stay with the owner|went wrong/,String(args[0]));
 // The assistant's own key passes that rule, and is then told what is really missing.
 for(const command of ['rollback','method','prepare'])assert.doesNotMatch(await call(own,[command,'fictional-proposal','{}']),/stay with the owner/,command);
 assert.match(await call(own,['verdict','fictional-proposal','{"verdict":"Adopt","reason":"Fictional reason"}']),/radar proposal/);
 assert.doesNotMatch(await call(own,['verdict','fictional-proposal','{"verdict":"Adopt","reason":"Fictional reason"}']),/stay with the owner/);
});

// The add-ons read a file named by --words-file and its like as the server. Until 28 December 2026
// `journal note --words-file .godspeed/assistant-mcp.json` filed the assistant's own key as a note, and
// `journal words` read it back to a key that may only use personal commands.
const personal=(context,args)=>mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'personal_operation',arguments:args}},{...context,scopes:['actions'],delegated:true}).then(r=>({error:!!r.result.isError,text:r.result.content[0].text}));
function addonFixture(t){
 const root=temporary();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new Store(root,{device:'fixture'}),query=new QueryService(store),context={store,query,domains:new Domains(query)};
 return {root,store,context,addon:(addon,args,extra={})=>personal(context,{type:'addon-command',addon,args,...extra})};
}

test('a personal command never opens a file or starts a program a caller names',async t=>{
 const {root,store,context,addon}=addonFixture(t);
 const secret=path.join(store.state,'assistant-mcp.json'),near=path.relative(root,secret);fs.writeFileSync(secret,'{"key":"FICTIONAL-SECRET"}');
 await personal(context,{type:'coach-open',area:'health',question:'Fictional opening'});
 const files={journal:['--words-file','--extra-skills-dir'],headache:['--words-file','--extra-skills-dir'],charm:['--words-file','--extra-skills-dir','--model-command'],
  coach:['--words-file','--opening-file','--prepared-file','--from-prep','--evidence','--out','--issues-out','--extra-skills-dir','--daily-table']};
 const start={journal:['note'],headache:['start'],charm:['start'],coach:['talk','said','health']};
 for(const [name,options] of Object.entries(files))for(const option of options){
  // As written, with =, shortened, behind another option or a bare --, and one an add-on may get later.
  for(const tail of [[option,near],[option,secret],[option+'='+near],[option.slice(0,-1),near],['--words',option,near],['--',option,near],['--json',option,near],['--some-later-option',near]]){
   const answer=await addon(name,[...start[name],...tail]);
   assert.equal(answer.error,true,name+' '+tail.join(' '));assert.match(answer.text,/cannot take/,name+' '+tail.join(' '));
  }
 }
 // The notebook's own way to hand over a file is no field of a request.
 for(const extra of [{wordsFile:secret},{options:{wordsFile:secret}},{judge:true,modelCommand:secret}])assert.equal((await addon('journal',['note'],extra)).error,true);
 assert.equal((await addon('charm',['judge'],{judge:true,modelCommand:secret})).error,true);
 for(const args of [['journal',['words']],['coach',['show','health']],['coach',['talk','state','health']]])assert.doesNotMatch((await addon(...args)).text,/FICTIONAL-SECRET/);
 const kept=fs.readdirSync(root,{recursive:true}).filter(f=>f!==near&&fs.statSync(path.join(root,f)).isFile()&&/FICTIONAL-SECRET/.test(fs.readFileSync(path.join(root,f),'utf8')));assert.deepEqual(kept,[],'it was filed nowhere');
 // The daily table stays inside the workspace, however the words are laid out.
 for(const args of [['config','set','daily_table','../outside.csv'],['config','--source','x','set','daily_table','../outside.csv'],['config','set','daily_table','a','../../../outside.csv'],['config','set','daily_table','','../outside.csv'],['config','set','--source','x','daily_table','../outside.csv']])for(const name of ['headache','coach']){
  const answer=await addon(name,args);assert.equal(answer.error,true,name+' '+args.join(' '));assert.match(answer.text,/inside the isolated workspace/);
 }
});

test('what the personal commands are for still works with a limited key',async t=>{
 const {addon,context}=addonFixture(t);const ok=async(name,args)=>{const answer=await addon(name,args);assert.equal(answer.error,false,name+' '+args.join(' ')+': '+answer.text);return answer.text;};
 await personal(context,{type:'coach-open',area:'health',question:'Fictional opening'});
 await ok('journal',['start','Fictional report','--done-means','it is sent','--source','desk']);await ok('journal',['note','Halfway there']);await ok('journal',['done','Fictional report','--met','it is sent','--words','sent']);
 assert.match(await ok('journal',['words','--days','2']),/Halfway there/);
 await ok('headache',['start','--at','now','--pain','4','--side','left','--symptom','nausea','--med','Fictional pill','--words','it hurts']);
 await ok('coach',['habit','add','health','walk','--title','Fictional walk','--done-means','ten minutes','--days','daily']);
 // --answer is a yes or no here; only the coach's own preparation job, which is not offered, reads it as a file.
 assert.match(await ok('coach',['habit','track','Fictional walk','--answer','yes','--date','today']),/done/);
 await ok('coach',['talk','said','health','--words','I slept well']);
 await ok('headache',['config','set','daily_table','world/daily.csv']);
});

test('every option the shipped recipes give these commands passes, but for the ones that name a file',()=>{
 const root=temporary(),store=new Store(root,{device:'fixture'}),kit=path.resolve(import.meta.dirname,'../..'),folders=[path.join(kit,'starter-godspeed/skills'),path.join(kit,'notebook/recipes'),...['journal','headache','charm','coach'].map(a=>path.join(kit,'third-party/addons/godspeed-'+a,'skill'))];
 const inAFile=new Set(['--words-file','--opening-file','--prepared-file','--from-prep']),seen=new Set();
 try{
  for(const folder of folders)for(const recipe of fs.readdirSync(folder)){
   const file=path.join(folder,recipe,'SKILL.md');if(!fs.existsSync(file))continue;
   for(const [,addon,command,rest] of fs.readFileSync(file,'utf8').matchAll(/godspeed-(journal|headache|charm|coach) ([a-z-]+)([^`\n]*)/g))for(const [option] of rest.matchAll(/--[a-z][a-z-]*/g)){
    if(inAFile.has(option)||option==='--godspeed')continue;
    try{addonInvocation(store,{addon,args:[command,option,'x']});seen.add(addon+' '+option);}
    catch(error){assert.match(error.message,/not available through the notebook/,file+': '+addon+' '+command+' '+option+': '+error.message);}
   }
  }
  assert.ok(seen.has('journal --done-means')&&seen.has('coach --agreed')&&seen.has('headache --taken')&&seen.has('charm --words'),[...seen].join(', '));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
