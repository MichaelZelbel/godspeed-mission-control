import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {connectRoutineAI,routineAIStatus} from '../core/routine-ai.mjs';

// Saving a main AI in Settings changes two places: the notebook's own file and the assistant's
// profile (Hermes' home). Either both change or neither does, and the page says what went wrong.
const temporary=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-both-or-neither-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const choose=model=>({url:'https://openrouter.ai/api/v1/chat/completions',key:'sk-or-fictional-key',model});

test('a connection that cannot be finished leaves the assistant\'s profile as it was',t=>{
 const root=temporary(t),home=path.join(root,'hermes'),state=path.join(root,'state');fs.mkdirSync(home);fs.mkdirSync(state);
 fs.writeFileSync(path.join(home,'config.yaml'),'# mine\nmodel:\n  provider: "custom"\n  default: "kept"\n  base_url: "http://127.0.0.1:1/v1"\n  api_key: "k"\n');
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=kept\n');
 const before=['config.yaml','.env'].map(name=>fs.readFileSync(path.join(home,name),'utf8'));
 // The notebook's own file is the second write: when it fails, the first one is taken back.
 assert.throws(()=>connectRoutineAI({home,state,config:choose('new-model'),commit(){throw Error('disk full');}}),/disk full/);
 assert.deepEqual(['config.yaml','.env'].map(name=>fs.readFileSync(path.join(home,name),'utf8')),before);
 assert.equal(routineAIStatus({home,state}).model,'kept');
 assert.equal(fs.existsSync(path.join(state,'routine-ai.json')),false,'no record of a connection that did not happen');
 // A write inside connectRoutineAI that fails half way is taken back as well.
 fs.mkdirSync(path.join(state,'routine-ai.json'));
 assert.throws(()=>connectRoutineAI({home,state,config:choose('new-model')}));
 assert.deepEqual(['config.yaml','.env'].map(name=>fs.readFileSync(path.join(home,name),'utf8')),before);
});

test('when the assistant\'s profile cannot be written, Settings keeps the old AI and says so',async t=>{
 const root=temporary(t),hermesHome=path.join(root,'.hermes-home'),bin=path.join(root,'.hermes-bin');fs.mkdirSync(hermesHome);fs.mkdirSync(bin);
 let executable;
 if(process.platform==='win32'){executable=path.join(bin,'hermes.exe');try{fs.linkSync(process.execPath,executable);}catch{fs.copyFileSync(process.execPath,executable);}}
 else{executable=path.join(bin,'hermes');fs.writeFileSync(executable,'#!/bin/sh\nscript="$1"; shift\nexec "'+process.execPath+'" "$PWD/$script" "$@"\n',{mode:0o755});}
 fs.writeFileSync(path.join(root,'cron'),'process.exit(0)');
 fs.writeFileSync(path.join(root,'chat'),"process.stdin.resume();process.stdin.on('end',()=>{console.log('Connected.');});");
 fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});fs.writeFileSync(path.join(root,'.godspeed','assistant.json'),JSON.stringify({verified:true,executable,home:hermesHome}));
 const endpoint=http.createServer((req,res)=>{req.resume();req.on('end',()=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'Connected'}}]}));});});
 await new Promise(r=>endpoint.listen(0,'127.0.0.1',r));t.after(()=>endpoint.close());
 const saved=process.env.GODSPEED_ORIGINAL_RUNTIME;process.env.GODSPEED_ORIGINAL_RUNTIME='on';t.after(()=>{if(saved===undefined)delete process.env.GODSPEED_ORIGINAL_RUNTIME;else process.env.GODSPEED_ORIGINAL_RUNTIME=saved;});
 const {createService}=await import('../server/main.mjs');
 const service=await createService({root,port:0,device:'pc'}),base='http://127.0.0.1:'+service.address.port;
 t.after(()=>service.close());
 const url='http://127.0.0.1:'+endpoint.address().port+'/v1';
 const call=async(route,body)=>{const r=await fetch(base+'/api/'+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};};
 const providerFile=path.join(root,'.godspeed','provider.json'),configFile=path.join(hermesHome,'config.yaml');
 assert.equal((await call('provider',{url,key:'fictional-key',model:'first-model'})).status,200);
 // Hermes' side cannot finish: the connection record is the last thing it writes.
 const record=path.join(root,'.godspeed','routine-ai.json');fs.rmSync(record);fs.mkdirSync(record);
 const failed=await call('provider',{url,key:'fictional-key',model:'second-model'});
 assert.equal(failed.status,400);
 assert.match(failed.data.error,/Nothing was changed/);assert.match(failed.data.error,/first-model|assistant/i);
 assert.equal(JSON.parse(fs.readFileSync(providerFile,'utf8')).model,'first-model','the notebook keeps its AI');
 assert.match(fs.readFileSync(configFile,'utf8'),/default: "first-model"/,'and so does the assistant');
 assert.equal((await call('provider')).data.model,'first-model');
 // Once it can be written, the same save goes through for both.
 fs.rmdirSync(record);
 assert.equal((await call('provider',{url,key:'fictional-key',model:'second-model'})).status,200);
 assert.equal(JSON.parse(fs.readFileSync(providerFile,'utf8')).model,'second-model');
 assert.match(fs.readFileSync(configFile,'utf8'),/default: "second-model"/);
});
