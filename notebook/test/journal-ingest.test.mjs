import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {ApiKeys} from '../core/api-keys.mjs';
import {createService} from '../server/main.mjs';
import {queueJournalEntry} from '../../third-party/addons/godspeed-journal/lib/delivery.mjs';
import {loadSettings,saveSettings} from '../../third-party/addons/godspeed-journal/lib/settings.mjs';
import {parse} from '../../third-party/addons/godspeed-journal/lib/store.mjs';

const request_id='36f40549-d288-422e-813c-9fb5f91355a0';
const entry={at:'2026-12-30T23:30:00.000Z',kind:'done',task:'t-20261230-2200-finished',met:['first step'],impact:3,moment:'no',source:'evidence',evidence:'https://example.com/result',evidence_id:'result',evidence_at:'2026-12-30T23:20:00.000Z',words:'A completed fictional task'};
const execFileAsync=promisify(execFile);
const cli=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));

function isolateJournalEnvironment(t) {
  for(const name of ['GODSPEED_JOURNAL_NOTEBOOK_URL','GODSPEED_JOURNAL_NOTEBOOK_TOKEN','GODSPEED_NOTEBOOK_URL','GODSPEED_NOTEBOOK_API_KEY','GODSPEED_JOURNAL_NOTEBOOK_WRITER']){
    const previous=process.env[name];
    delete process.env[name];
    t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
  }
}

const call=(url,args,key)=>fetch(url,{
  method:'POST',
  headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'journal_ingest',arguments:args}}),
});

test('the real notebook MCP accepts a journal delivery once, including after a restart',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-journal-mcp-'));
  let service;
  t.after(async()=>{await service?.close();fs.rmSync(root,{recursive:true,force:true});});
  const start=()=>createService({root,host:'0.0.0.0',port:0,token:'fictional-setup'});
  const url=()=> 'http://127.0.0.1:'+service.address.port+'/mcp';
  service=await start();
  const keys=new ApiKeys(service.store);
  const actions=keys.invoke('mc-api-keys/generate',{name:'Journal delivery',scopes:['actions']}).api_key;
  const notes=keys.invoke('mc-api-keys/generate',{name:'Note reads',scopes:['notes']}).api_key;
  const args={request_id,date:'2026-12-31',entry};
  assert.equal((await call(url(),args)).status,401);
  assert.equal((await call(url(),args,notes)).status,403);
  const result=async(input)=> (await (await call(url(),input,actions)).json()).result;
  for(const rejected of [{...args,date:'../../escape'},{...args,date:'2026-02-31'},{...args,path:'../escape'},{...args,entry:{...entry,path:'../escape'}},{...args,entry:{...entry,kind:'not-a-journal-kind'}}]){
    assert.equal((await result(rejected)).isError,true);
  }
  assert.equal(fs.existsSync(path.join(root,'routines','journal','entries')),false);
  const saved=JSON.parse((await result(args)).content[0].text);
  assert.deepEqual(saved,{ok:true,request_id,file:'routines/journal/entries/2026/12/31/'+request_id+'.md'});
  const read=parse(fs.readFileSync(path.join(root,saved.file),'utf8'));
  assert.deepEqual(read,{...entry,impact:'3'});
  await service.close();service=null;
  saveSettings(root,{...loadSettings(root),capture_enabled:false});
  service=await start();
  assert.deepEqual(JSON.parse((await result(args)).content[0].text),saved,'a lost acknowledgement remains retryable after pause and restart');
  assert.match((await result({...args,date:'2026-12-30'})).content[0].text,/already used/);
  assert.match((await result({...args,entry:{...entry,words:'Another entry'}})).content[0].text,/already used/);
  assert.match((await result({...args,request_id:'17e2f5ef-2a15-4f90-b15b-c6dbd051377b'})).content[0].text,/paused/);
  assert.deepEqual(fs.readdirSync(path.dirname(path.join(root,saved.file))),[path.basename(saved.file)]);
});

test('starting the notebook replays a durable journal entry without a new journal command',async t=>{
  isolateJournalEnvironment(t);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-journal-restart-'));
  fs.writeFileSync(path.join(root,'AGENTS.md'),'# Fictional journal workspace\n');
  let service;
  t.after(async()=>{await service?.close();fs.rmSync(root,{recursive:true,force:true});});
  service=await createService({root,port:0});
  const port=service.address.port,url='http://127.0.0.1:'+port+'/mcp';
  await service.close();service=null;
  await assert.rejects(fetch(url),'the notebook is unavailable while the entry is captured');
  const queued=queueJournalEntry(root,loadSettings(root),{kind:'note',words:'Captured while the notebook was off'});
  assert.equal(fs.existsSync(path.join(root,'routines','journal','entries')),false);
  service=await createService({root,port});
  const folder=path.join(root,'routines','journal','entries');
  let file;
  for (let attempt=0;attempt<80&&!file;attempt++) {
    if(fs.existsSync(folder)) {
      file=fs.readdirSync(folder,{recursive:true}).find(name=>String(name).endsWith('.md'));
    }
    if(!file)await delay(100);
  }
  assert.ok(queued);
  assert.ok(file,'the startup worker delivers the entry that was still waiting');
  assert.match(fs.readFileSync(path.join(folder,file),'utf8'),/Captured while the notebook was off/);
});

test('a malformed journal destination does not prevent the notebook from opening',async t=>{
  isolateJournalEnvironment(t);
  process.env.GODSPEED_JOURNAL_NOTEBOOK_URL='not an address';
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-journal-invalid-target-'));
  const service=await createService({root,port:0});
  t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
  const response=await fetch('http://127.0.0.1:'+service.address.port+'/health');
  assert.equal(response.status,200);
});

test('the installed journal CLI saves a task and its numeric impact using MCP',async t=>{
  isolateJournalEnvironment(t);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-journal-cli-mcp-'));
  fs.writeFileSync(path.join(root,'AGENTS.md'),'# Fictional journal workspace\n');
  const service=await createService({root,host:'0.0.0.0',port:0,token:'fictional-setup'});
  t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
  const key=new ApiKeys(service.store).invoke('mc-api-keys/generate',{name:'Journal delivery',scopes:['actions']}).api_key;
  const env={...process.env,GODSPEED_JOURNAL_NOTEBOOK_URL:'http://127.0.0.1:'+service.address.port+'/mcp',GODSPEED_JOURNAL_NOTEBOOK_TOKEN:key};
  const run=args=>execFileAsync(process.execPath,[cli,...args,'--godspeed',root,'--json'],{encoding:'utf8',windowsHide:true,env});
  const output=await run(['start','Fictional package task']);
  const task=JSON.parse(output.stdout).task;
  await run(['done',task.id,'--impact','3']);
  const dir=path.join(root,'routines','journal','entries');
  let saved=[];
  for(let attempt=0;attempt<80;attempt++){
    saved=fs.existsSync(dir)?fs.readdirSync(dir,{recursive:true}).filter(file=>file.endsWith('.md')).map(file=>parse(fs.readFileSync(path.join(dir,file),'utf8'))):[];
    if(saved.some(value=>value.kind==='done'))break;
    await delay(100);
  }
  assert.equal(saved.find(value=>value.kind==='start')?.task,task.id);
  assert.equal(saved.find(value=>value.kind==='done')?.impact,'3');
});
