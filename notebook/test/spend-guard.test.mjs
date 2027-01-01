import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store,atomic} from '../core/records/store.mjs';
import {runSpendGuard,saveSpendGuardSettings,spendGuardKeys,spendGuardStatus} from '../core/spend-guard.mjs';

const setup=()=>new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-spend-')));
const connect=(store,key='sk-fixture-secret')=>atomic(path.join(store.state,'provider.json'),JSON.stringify({url:'https://openrouter.ai/api/v1/chat/completions',key,model:'fixture/model'}));
const reply=({daily=2.5,balance=20,fail=false,credits,calls=[]}={})=>async(url,init)=>{calls.push({url:String(url),authorization:init.headers.Authorization});if(fail)return new Response('{}',{status:503});return new Response(JSON.stringify(String(url).endsWith('/key')?{data:{usage_daily:daily,limit:100,limit_remaining:90}}:credits??{data:{balance}}),{status:200,headers:{'content-type':'application/json'}});};

test('the contract threshold examples are isolated',async()=>{
 const daily=setup();connect(daily);assert.deepEqual((await runSpendGuard({store:daily,fetcher:reply({daily:2.5,balance:20})})).notices,['daily-spend']);
 assert.equal(daily.list('notifications')[0].body,'OpenRouter has spent $2.50 today, above your $2.00 daily limit. Change this limit in Settings under Connect AI.');
 const below=setup();connect(below);assert.deepEqual((await runSpendGuard({store:below,fetcher:reply({daily:1,balance:20})})).notices,[]);
 const credit=setup();connect(credit);assert.deepEqual((await runSpendGuard({store:credit,fetcher:reply({daily:1,balance:4})})).notices,['low-balance']);
 assert.equal(credit.list('notifications')[0].body,'Your lowest remaining OpenRouter balance is $4.00, below your $5.00 limit. Change this limit in Settings under Connect AI.');
});

test('daily spending and low credit notify once per kind in six hours without retaining the key',async()=>{
 const store=setup(),key='sk-fixture-never-retain';connect(store,key);saveSpendGuardSettings(store,{enabled:true,daily_limit:2,low_balance:5});let at=Date.parse('2026-11-17T10:00:00Z'),calls=[];
 const first=await runSpendGuard({store,fetcher:reply({daily:2.5,balance:4,calls}),now:()=>at});assert.deepEqual(first.notices,['daily-spend','low-balance']);assert.equal(calls.length,2);
 const second=await runSpendGuard({store,fetcher:reply({daily:2.5,balance:4}),now:()=>at+60*60*1000});assert.deepEqual(second.notices,[]);
 const restarted=new Store(store.root),third=await runSpendGuard({store:restarted,fetcher:reply({daily:2.5,balance:4}),now:()=>at+6*60*60*1000});assert.equal(third.notices.length,2);
 const durable=fs.readdirSync(store.state).map(file=>{try{return fs.readFileSync(path.join(store.state,file),'utf8');}catch{return '';}}).join('\n');assert.equal(durable.includes(key),true);assert.equal(durable.replace(fs.readFileSync(path.join(store.state,'provider.json'),'utf8'),'' ).includes(key),false);
});

test('each notice kind has its own six-hour window',async()=>{
 const store=setup();connect(store);const at=Date.parse('2026-11-17T10:00:00Z');
 assert.deepEqual((await runSpendGuard({store,fetcher:reply({daily:1,balance:4}),now:()=>at})).notices,['low-balance']);
 assert.deepEqual((await runSpendGuard({store,fetcher:reply({daily:2.5,balance:20}),now:()=>at+3600000})).notices,['daily-spend']);
 assert.deepEqual((await runSpendGuard({store,fetcher:reply({daily:2.5,balance:4}),now:()=>at+2*3600000})).notices,[]);
});

test('thresholds, off, no key and failed complete samples are silent',async()=>{
 const store=setup();let calls=[];assert.equal((await runSpendGuard({store,fetcher:reply({calls})})).reason,'No OpenRouter key');assert.equal(calls.length,0);
 connect(store);saveSpendGuardSettings(store,{enabled:false,daily_limit:2,low_balance:5});assert.equal((await runSpendGuard({store,fetcher:reply({calls})})).reason,'Spending check is off');assert.equal(calls.length,0);
 saveSpendGuardSettings(store,{enabled:true,daily_limit:3,low_balance:3});assert.deepEqual((await runSpendGuard({store,fetcher:reply({daily:2.5,balance:4})})).notices,[]);
 const failed=await runSpendGuard({store,fetcher:reply({fail:true})});assert.equal(failed.silent,true);assert.equal(store.get('spend_guard_runs','latest').failure,'request-failed');
 const invalid=await runSpendGuard({store,fetcher:reply({credits:{data:{total_credits:null,total_usage:null}}})});assert.equal(invalid.silent,true);assert.equal(store.get('spend_guard_runs','latest').failure,'invalid-response');
});

test('mirrored OpenRouter keys are deduplicated',()=>{
 const store=setup(),home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-'));connect(store,'same-key');atomic(path.join(home,'config.yaml'),'model:\n  provider: openrouter\nfallback_providers:\n  - provider: openrouter\n    model: fixture/backup\n    key_env: OPENROUTER_BACKUP_KEY\n');atomic(path.join(home,'.env'),'OPENROUTER_API_KEY=same-key\nOPENROUTER_BACKUP_KEY=backup-key\n');assert.deepEqual(spendGuardKeys({state:store.state,hermesHome:home}),['same-key','backup-key']);
});

test('every supported Hermes fallback representation contributes its OpenRouter key',()=>{
 const forms=[
  'fallback_providers: [{"provider":"openrouter","model":"x/y","api_key":"inline-key"}]\n',
  'fallback_providers: "[{\\"provider\\":\\"openrouter\\",\\"model\\":\\"x/y\\",\\"key_env\\":\\"FLOW_KEY\\"}]"\n',
  'fallback_providers: [{provider: openrouter, model: x/y, api_key_env: YAML_KEY}]\n',
  'fallback_model:\n  provider: openrouter\n  model: x/y\n  api_key: legacy-key\n',
 ];
 for(const [index,config] of forms.entries()){
  const store=setup(),home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-'));atomic(path.join(home,'config.yaml'),config);atomic(path.join(home,'.env'),'FLOW_KEY=flow-key\nYAML_KEY=yaml-key\n');
  assert.equal(spendGuardKeys({state:store.state,hermesHome:home}).length,1,'form '+index);
 }
});

test('two held keys for the same OpenRouter model are both checked',async()=>{
 const store=setup(),home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-')),calls=[];
 atomic(path.join(home,'config.yaml'),'fallback_providers: [{"provider":"openrouter","model":"x/y","api_key":"first-key"},{"provider":"openrouter","model":"x/y","api_key":"second-key"}]\n');
 assert.deepEqual(spendGuardKeys({state:store.state,hermesHome:home}),['first-key','second-key']);
 await runSpendGuard({store,hermesHome:home,fetcher:reply({daily:1,balance:20,calls})});assert.equal(calls.length,4);
});

// The server starts the hourly check once an OpenRouter key is saved, as the main AI or the
// backup (server/main.mjs), and not before. OpenRouter itself is stubbed; nothing leaves the machine.
test('connecting an OpenRouter key in Settings starts the hourly check, and nothing before',async t=>{
 const http=await import('node:http'),realFetch=globalThis.fetch;
 const previous=process.env.GODSPEED_ORIGINAL_RUNTIME;delete process.env.GODSPEED_ORIGINAL_RUNTIME;
 globalThis.fetch=(url,init)=>String(url).startsWith('https://openrouter.ai/')?Promise.resolve(new Response(JSON.stringify({choices:[{message:{content:'Connected'}}]}),{status:200,headers:{'content-type':'application/json'}})):realFetch(url,init);
 t.after(()=>{globalThis.fetch=realFetch;if(previous!==undefined)process.env.GODSPEED_ORIGINAL_RUNTIME=previous;});
 const other=await new Promise(resolve=>{const server=http.createServer(async(req,res)=>{for await(const _ of req);res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:'Connected'}}]}));});server.listen(0,'127.0.0.1',()=>{t.after(()=>new Promise(r=>server.close(r)));resolve('http://127.0.0.1:'+server.address().port+'/v1');});});
 const {createService}=await import('../server/main.mjs');
 const open=async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-spend-server-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const service=await createService({root,port:0}),base='http://127.0.0.1:'+service.address.port;t.after(()=>service.close());
  return {service,call:async(route,body)=>{const r=await realFetch(base+'/api/'+route,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};}};};
 const backup=await open();
 assert.equal((await backup.call('provider',{url:other,key:'other-key',model:'m'})).status,200);
 assert.equal(backup.service.store.get('jobs','spend-guard'),undefined,'no OpenRouter key, no check');
 assert.equal((await backup.call('spend-guard')).data.openrouter_connected,false);
 const added=await backup.call('backup-ai',{url:'https://openrouter.ai/api/v1',key:'sk-or-backup-secret',model:'x/y'});assert.equal(added.status,200,JSON.stringify(added.data));
 const job=backup.service.store.get('jobs','spend-guard');assert.deepEqual([job?.kind,job?.interval_ms,job?.paused],['spend-guard',3600000,false]);
 assert.equal((await backup.call('spend-guard')).data.openrouter_connected,true);assert.equal(JSON.stringify(job).includes('sk-or-backup-secret'),false);
 const main=await open();
 assert.equal((await main.call('provider',{url:'https://openrouter.ai/api/v1',key:'sk-or-main-secret',model:'x/y'})).status,200);
 assert.equal(main.service.store.get('jobs','spend-guard')?.kind,'spend-guard');
});

test('the status line says the spending checks are off whenever they are saved off',()=>{
 const hourly='OpenRouter spending is checked hourly.',off='Spending checks are off.',none='Spending is not checked for the connected provider yet. The check starts automatically when an OpenRouter key is connected.';
 const store=setup();connect(store);assert.equal(spendGuardStatus(store).provider_message,hourly);
 for(let lap=0;lap<2;lap++){
  saveSpendGuardSettings(store,{enabled:false});const status=spendGuardStatus(store);assert.equal(status.enabled,false);assert.equal(status.openrouter_connected,true);assert.equal(status.provider_message,off);assert.doesNotMatch(status.provider_message,/hourly/);
  saveSpendGuardSettings(store,{enabled:true});assert.equal(spendGuardStatus(store).enabled,true);assert.equal(spendGuardStatus(store).provider_message,hourly);
 }
 const bare=setup();assert.equal(spendGuardStatus(bare).provider_message,none);
 saveSpendGuardSettings(bare,{enabled:false});assert.equal(spendGuardStatus(bare).provider_message,off);assert.doesNotMatch(spendGuardStatus(bare).provider_message,/checked hourly|starts automatically/);
});

// 28 December 2026: the guard went silent when it was needed.
const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
const refused=()=>new Response('{}',{status:403});
test('a balance below zero is a balance: the spending is still judged and the low credit is told',async()=>{
 const store=setup();connect(store);
 const result=await runSpendGuard({store,fetcher:async url=>String(url).endsWith('/key')?json({data:{usage_daily:40}}):json({data:{total_credits:100,total_usage:100.5}})});
 assert.deepEqual(result.notices,['daily-spend','low-balance']);
 assert.equal(store.get('spend_guard_runs','latest').status,'ok');
 assert.match(store.list('notifications').find(n=>/credit/.test(n.title)).body,/-\$0\.50/);
});
test('a key that may not see the balance still has its spending judged, and nobody is bothered about the balance',async()=>{
 const store=setup();connect(store);const at=Date.parse('2026-12-28T10:00:00Z');
 const fetcher=async url=>String(url).endsWith('/key')?json({data:{usage_daily:40}}):refused();
 assert.deepEqual((await runSpendGuard({store,fetcher,now:()=>at})).notices,['daily-spend']);
 assert.deepEqual((await runSpendGuard({store,fetcher,now:()=>at+30*3600000})).notices,['daily-spend'],'a day later too: only the spending');
 assert.match(spendGuardStatus(store).provider_message,/may not see the credit balance/);
 await runSpendGuard({store,fetcher:reply(),now:()=>at+31*3600000});
 assert.doesNotMatch(spendGuardStatus(store).provider_message,/credit balance/);
});
test('spending that cannot be read is told after a whole day, once, and again only after it could be read',async()=>{
 const store=setup();connect(store);const at=Date.parse('2026-12-28T10:00:00Z'),hour=3600000,down=reply({fail:true});
 const run=(fetcher,hours)=>runSpendGuard({store,fetcher,now:()=>at+hours*hour}).then(r=>r.notices);
 assert.deepEqual(await run(down,0),[]);assert.deepEqual(await run(down,1),[],'one hiccup is nobody\'s business');
 assert.deepEqual(await run(down,24),['check-failed']);
 assert.match(store.list('notifications')[0].body,/since 2026-12-28, so it cannot warn you/);
 assert.deepEqual(await run(down,60),[],'said once for one outage');
 assert.deepEqual(await run(reply({daily:1}),61),[]);assert.equal(store.get('spend_guard_runs','latest').unread_since,null);
 assert.deepEqual(await run(down,62),[]);assert.deepEqual(await run(down,86),['check-failed'],'a new outage is a new notice');
});
test('one key that fails does not hide what the other key spent',async()=>{
 const store=setup();connect(store,'sk-fixture-a');atomic(path.join(store.state,'provider-backup.json'),'{}');
 // the second key is held in the backup file
 const {BACKUP_FILE}=await import('../core/backup-ai.mjs');
 atomic(path.join(store.state,BACKUP_FILE),JSON.stringify({url:'https://openrouter.ai/api/v1/chat/completions',key:'sk-fixture-b',model:'fixture/model'}));
 const fetcher=async(url,init)=>init.headers.Authorization.endsWith('-b')?refused():String(url).endsWith('/key')?json({data:{usage_daily:40}}):json({data:{balance:20}});
 const result=await runSpendGuard({store,fetcher});
 assert.ok(result.notices.includes('daily-spend'));
});
test('the day log still sees an over-limit reading after a later check failed',async()=>{
 const {overSpendLimit}=await import('../core/day-log.mjs');
 const store=setup();connect(store);const at=Date.parse('2026-12-28T10:00:00Z');
 await runSpendGuard({store,fetcher:reply({daily:40,balance:20}),now:()=>at});
 assert.equal(overSpendLimit(store,new Date(at+60000)),true);
 await runSpendGuard({store,fetcher:reply({fail:true}),now:()=>at+30*60000});
 assert.equal(store.get('spend_guard_runs','latest').status,'failed');
 assert.equal(overSpendLimit(store,new Date(at+31*60000)),true,'the reading from half an hour ago still counts');
 assert.equal(overSpendLimit(store,new Date(at+3*3600000)),false,'a reading older than two hours is unknown');
});

// 1 January 2027: OpenRouter connected only as Hermes' backup, naming no key, was never checked.
test('a backup entry that names no key uses the standard OpenRouter key, as Hermes does',()=>{
 const keysFor=(config,env)=>{const store=setup(),home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-'));if(config!==null)atomic(path.join(home,'config.yaml'),config);atomic(path.join(home,'.env'),env);return spendGuardKeys({state:store.state,hermesHome:home});};
 const bare='fallback_providers: [{"provider":"openrouter","model":"x/y"}]\n';
 assert.deepEqual(keysFor(bare,'OPENROUTER_API_KEY=standard-key\n'),['standard-key']);
 assert.deepEqual(keysFor('fallback_providers: [{"provider":"openrouter","model":"x/y","key_env":"NOT_SET"}]\n','OPENROUTER_API_KEY=standard-key\n'),['standard-key']);
 assert.deepEqual(keysFor('fallback_providers: [{"provider":"openrouter","model":"x/y","api_key":"own-key"}]\n','OPENROUTER_API_KEY=standard-key\n'),['own-key']);
 assert.deepEqual(keysFor('fallback_providers: [{"provider":"other","model":"x/y"}]\n','OPENROUTER_API_KEY=standard-key\n'),[]);
 assert.deepEqual(keysFor(bare+'fallback_model:\n  provider: openrouter\n  model: a/b\n','OPENROUTER_API_KEY=standard-key\n'),['standard-key'],'the same key twice counts once');
});

test('the hourly check starts at launch for a Hermes backup that names no key',async t=>{
 const env={GODSPEED_ORIGINAL_RUNTIME:'on'};
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-spend-server-')),home=path.join(root,'.hermes-home');fs.mkdirSync(home,{recursive:true});
 atomic(path.join(home,'config.yaml'),'model:\n  default: x\nfallback_providers: [{"provider":"openrouter","model":"x/y"}]\n');atomic(path.join(home,'.env'),'OPENROUTER_API_KEY=sk-or-standard-secret\n');
 const assistant=path.join(root,'assistant-test.json');fs.writeFileSync(assistant,JSON.stringify({verified:true,executable:'hermes',home}));env.GODSPEED_ASSISTANT_CONFIG=assistant;
 for(const [name,value] of Object.entries(env)){const was=process.env[name];process.env[name]=value;t.after(()=>{if(was===undefined)delete process.env[name];else process.env[name]=was;});}
 const {createService}=await import('../server/main.mjs');
 const service=await createService({root,port:0,provider:async()=>'{}'});
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
 const job=service.store.get('jobs','spend-guard');assert.deepEqual([job?.kind,job?.interval_ms,job?.paused],['spend-guard',3600000,false]);
 assert.equal(JSON.stringify(job).includes('sk-or-standard-secret'),false);
});
