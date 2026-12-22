import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {TelegramRunner,notebookLink} from '../../docker/full-candidate/telegram-runner.mjs';
import {rejectedTelegramAPIEndpoints} from './telegram-api-endpoints.mjs';

// The one-click container's Telegram: the setup chat while the owner answers it, then Hermes'
// gateway, never both, started again after a pause when one stops, all without a redeploy.
function fixture({webAddress}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-telegram-runner-'));let clock=1_000_000,pid=0;
 const started=[],signals=[];
 const runner=new TelegramRunner({dir,env:{PATH:'/usr/bin',HOME:'/fictional',GODSPEED_ACCESS_TOKEN:'fictional-sign-in-code',GODSPEED_CANDIDATE_BOT_TOKEN:'fictional-other-bot',...(webAddress?{GODSPEED_WEB_ADDRESS:webAddress}:{})},now:()=>clock,python:'/fictional/python3',hermes:'/fictional/hermes',
  address:({env})=>env.GODSPEED_WEB_ADDRESS?{link:env.GODSPEED_WEB_ADDRESS+'/dashboard'}:{link:null},
  setup:'/kit/godspeed-telegram-setup',finish:'/kit/telegram-setup-finish.mjs',
  spawnProcess:(command,args,options)=>{const child=new EventEmitter();child.pid=++pid;child.kill=()=>{};Object.assign(child,{command,args,options});started.push(child);return child;},
  kill:(id,signal)=>{signals.push([id,signal]);const child=started.find(c=>c.pid===id);setImmediate(()=>child.emit('exit',null));}});
 const write=(name,value)=>value===null?fs.rmSync(path.join(dir,name),{force:true}):fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
 return {dir,runner,started,signals,write,advance:ms=>{clock+=ms;},state:()=>JSON.parse(fs.readFileSync(path.join(dir,'runner.json'),'utf8'))};
}
const tick=async runner=>{runner.tick();await new Promise(r=>setImmediate(r));};
const connection={token:'123456789:AAHfictionalKeyForTestsOnly_0123456789',bot_id:4242,username:'fictional_godspeed_bot',start_code:'fictionalStartCode0123456789abcd'};

test('nothing runs until a key is saved; then the setup chat runs with the key and the one-time code',async()=>{
 const f=fixture();
 await tick(f.runner);assert.equal(f.started.length,0);assert.equal(f.state().state,'idle');
 f.write('connection.json',connection);await tick(f.runner);
 assert.equal(f.started.length,1);const [setup]=f.started;
 assert.deepEqual([setup.command,setup.args],['/fictional/python3',['/kit/godspeed-telegram-setup']]);
 const env=setup.options.env;
 assert.equal(env.GODSPEED_TELEGRAM_TOKEN,connection.token);assert.equal(env.GODSPEED_TELEGRAM_START_CODE,connection.start_code);
 assert.equal(env.GODSPEED_TG_FLOW,'notebook');assert.equal(env.GODSPEED_TG_STATE,path.join(f.dir,'setup.json'));
 assert.match(env.GODSPEED_TG_FINISH,/telegram-setup-finish\.mjs"$/);assert.equal(env.TELEGRAM_BOT_TOKEN,undefined,'Hermes does not get the bot during setup');
 assert.ok(env.PATH.startsWith('/fictional'+path.delimiter),'hermes_cli is importable for the provider list');
 await tick(f.runner);assert.equal(f.started.length,1,'one chat at a time');
});

test('the chat is told the browser\'s time zone and where the notebook opens, the server\'s own address first',async()=>{
 const f=fixture({webAddress:'https://203-0-113-7.sslip.io'});f.write('connection.json',{...connection,timezone:'Europe/Vienna',web_address:'https://seen-in-the-browser.example'});await tick(f.runner);
 assert.equal(f.started[0].options.env.GODSPEED_TG_BROWSER_TZ,'Europe/Vienna');
 assert.equal(f.started[0].options.env.GODSPEED_TG_NOTEBOOK_URL,'https://203-0-113-7.sslip.io/dashboard');
 const g=fixture();g.write('connection.json',{...connection,web_address:'https://seen-in-the-browser.example'});await tick(g.runner);
 assert.equal(g.started[0].options.env.GODSPEED_TG_NOTEBOOK_URL,'https://seen-in-the-browser.example/dashboard','the page\'s address when the server knows none');
 assert.equal(g.started[0].options.env.GODSPEED_TG_BROWSER_TZ,'','no zone known, none made up');
 // An address that opens only on the server itself is no use on a phone.
 assert.equal(notebookLink({},{web_address:'http://127.0.0.1:47832'},()=>({link:'http://127.0.0.1:47831/dashboard'})),'');
 assert.equal(notebookLink({},null,()=>{throw Error('unreadable');}),'');
});

test("the gateway finds the assistant's own commands, such as godspeed-brief for today's brief",async()=>{
 const f=fixture();f.runner.env={...f.runner.env,HERMES_HOME:'/fictional/hermes-home'};
 f.write('connection.json',connection);f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(f.runner);
 const gateway=f.started.find(child=>child.args?.[0]==='gateway');assert.ok(gateway,'the gateway runs');
 assert.deepEqual(gateway.options.env.PATH.split(path.delimiter),[path.join('/fictional/hermes-home','bin'),'/usr/bin']);
});

test('a chat that stops is started again after a pause; once done, the gateway takes the bot at once',async()=>{
 const f=fixture();f.write('connection.json',connection);await tick(f.runner);
 f.started[0].emit('exit',1);await tick(f.runner);assert.equal(f.started.length,1,'not at once after a failure');assert.equal(f.state().state,'waiting-to-retry');
 f.advance(5001);await tick(f.runner);assert.equal(f.started.length,2);
 f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});f.started[1].emit('exit',0);await tick(f.runner);
 assert.equal(f.started.length,3);const gateway=f.started[2];
 assert.deepEqual([gateway.command,gateway.args],['/fictional/hermes',['gateway','run','--replace']]);
 assert.equal(gateway.options.env.TELEGRAM_BOT_TOKEN,connection.token);assert.equal(gateway.options.env.TELEGRAM_ALLOWED_USERS,'111');assert.equal(gateway.options.env.TELEGRAM_HOME_CHANNEL,'111');
 assert.equal(gateway.options.env.GODSPEED_TELEGRAM_TOKEN,undefined);
 // The assistant with tools never holds the web sign-in code or another bot's key.
 assert.equal(gateway.options.env.GODSPEED_ACCESS_TOKEN,undefined);assert.equal(gateway.options.env.GODSPEED_CANDIDATE_BOT_TOKEN,undefined);assert.equal(gateway.options.env.HOME,'/fictional');
 gateway.emit('exit',1);await tick(f.runner);assert.equal(f.started.length,3);f.advance(5001);await tick(f.runner);
 assert.equal(f.started.length,4,'a gateway that stopped comes back, and nothing else stops with it');
});

test('the gateway uses the configured local Bot API after setup',async()=>{
 const f=fixture(),home=path.join(f.dir,'hermes');fs.mkdirSync(home);fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n');
 Object.assign(f.runner.env,{HERMES_HOME:home,GODSPEED_TELEGRAM_API:'http://127.0.0.1:8081'});
 f.write('connection.json',connection);f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(f.runner);
 const routed=fs.readFileSync(path.join(home,'config.yaml'),'utf8');assert.match(routed,/platforms:\n  telegram:\n(?:    gateway_restart_notification: false\n)?    extra:\n      base_url: "http:\/\/127\.0\.0\.1:8081\/bot"\n      base_file_url: "http:\/\/127\.0\.0\.1:8081\/file\/bot"/);
 assert.equal(f.started[0].options.env.TELEGRAM_BOT_TOKEN,connection.token);
 const again=fixture(),againHome=path.join(again.dir,'hermes');fs.mkdirSync(againHome);fs.writeFileSync(path.join(againHome,'config.yaml'),routed);
 Object.assign(again.runner.env,{HERMES_HOME:againHome,GODSPEED_TELEGRAM_API:'http://127.0.0.1:8081'});
 again.write('connection.json',connection);again.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(again.runner);
 assert.equal(again.started.length,1,'an already routed endpoint still starts the gateway');
});

test('an unsafe configured Bot API does not start the gateway or change its config',async()=>{
 for(const api of [...rejectedTelegramAPIEndpoints,'http://192.0.2.1']){
  const f=fixture(),home=path.join(f.dir,'hermes'),config=path.join(home,'config.yaml'),original='model:\n  provider: openrouter\n';fs.mkdirSync(home);fs.writeFileSync(config,original);
  Object.assign(f.runner.env,{HERMES_HOME:home,GODSPEED_TELEGRAM_API:api});
  f.write('connection.json',connection);f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(f.runner);
  assert.equal(f.started.length,0,api);assert.equal(f.state().state,'gateway-route-failed',api);assert.equal(fs.readFileSync(config,'utf8'),original,api);
 }
 const unreadable=fixture(),unreadableHome=path.join(unreadable.dir,'hermes');fs.mkdirSync(unreadableHome);
 Object.assign(unreadable.runner.env,{HERMES_HOME:unreadableHome,GODSPEED_TELEGRAM_API:'http://127.0.0.1:8081'});
 unreadable.write('connection.json',connection);unreadable.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(unreadable.runner);
 assert.equal(unreadable.started.length,0);assert.equal(unreadable.state().state,'gateway-route-failed');
});

test('a failed gateway config replacement or permission update is reported without starting Hermes',async()=>{
 for(const operation of ['replace','chmod']){
  const f=fixture(),home=path.join(f.dir,'hermes'),config=path.join(home,'config.yaml'),original='model:\n  provider: openrouter\n';fs.mkdirSync(home);fs.writeFileSync(config,original);
  Object.assign(f.runner.env,{HERMES_HOME:home,GODSPEED_TELEGRAM_API:'http://127.0.0.1:8081'});
  const originalOperation=operation==='replace'?fs.renameSync:fs.chmodSync;
  if(operation==='replace')fs.renameSync=(from,to)=>{if(to===config)throw Error('replacement refused');return originalOperation(from,to);};
  else fs.chmodSync=(file,mode)=>{if(file===config)throw Error('permission update refused');return originalOperation(file,mode);};
  try{
   f.write('connection.json',connection);f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(f.runner);
   assert.equal(f.started.length,0,operation);assert.equal(f.state().state,'gateway-route-failed',operation);
   if(operation==='replace')assert.equal(fs.readFileSync(config,'utf8'),original);
   if(operation==='chmod'){
    await tick(f.runner);
    assert.equal(f.started.length,0,'a persistent permission failure must not be bypassed on the next tick');
    assert.equal(f.state().state,'gateway-route-failed');
   }
  }finally{if(operation==='replace')fs.renameSync=originalOperation;else fs.chmodSync=originalOperation;}
 }
});

test("the gateway is started without Hermes' online ping, unless the owner chose otherwise, and starts even if the setting cannot be written",async()=>{
 const key='gateway_restart_notification',plain='model:\n  provider: openrouter\n';
 const start=async(config,{api,setup=true}={})=>{
  const f=fixture(),home=path.join(f.dir,'hermes'),file=path.join(home,'config.yaml');fs.mkdirSync(home);fs.writeFileSync(file,config);
  Object.assign(f.runner.env,{HERMES_HOME:home,...(api?{GODSPEED_TELEGRAM_API:api}:{})});
  f.write('connection.json',connection);if(setup)f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(f.runner);
  return {f,file,text:()=>fs.readFileSync(file,'utf8')};
 };
 // Written when missing, with or without a local Bot API.
 for(const api of [undefined,'http://127.0.0.1:8081']){
  const r=await start(plain,{api});
  assert.equal(r.f.started[0].args[0],'gateway');
  assert.match(r.text(),/platforms:\n  telegram:\n(?:.*\n)*?    gateway_restart_notification: false\n/,String(api));
 }
 // The owner's own value stays.
 const own='platforms:\n  telegram:\n    '+key+': true\n';
 const kept=await start(own);assert.equal(kept.f.started.length,1);assert.equal(kept.text(),own);
 // The setup chat is not the gateway: nothing is written.
 const setup=await start(plain,{setup:false});
 assert.equal(setup.f.started.length,1);assert.notEqual(setup.f.started[0].args[0],'gateway');assert.equal(setup.text(),plain);
 // A settings file that cannot be replaced: the gateway still starts, the file is as it was.
 const original=fs.renameSync,f=fixture(),home=path.join(f.dir,'hermes'),config=path.join(home,'config.yaml');
 fs.mkdirSync(home);fs.writeFileSync(config,plain);f.runner.env.HERMES_HOME=home;
 fs.renameSync=(from,to)=>{if(to===config)throw Error('replacement refused');return original(from,to);};
 try{f.write('connection.json',connection);f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});await tick(f.runner);}finally{fs.renameSync=original;}
 assert.equal(f.started.length,1,'an unwritable setting does not stop the gateway');assert.equal(f.started[0].args[0],'gateway');assert.equal(fs.readFileSync(config,'utf8'),plain);
});

test('a new key or a disconnect stops what runs; a finished chat of another bot does not count',async()=>{
 const f=fixture();f.write('connection.json',connection);f.write('setup.json',{bot_id:9999,owner_id:5,chat_id:5,done:true});
 await tick(f.runner);assert.deepEqual(f.started[0].args,['/kit/godspeed-telegram-setup']);
 f.write('connection.json',{...connection,token:'123456789:AAHtheSameBotAfterRevokeInBotFather_012'});await tick(f.runner);
 assert.deepEqual(f.signals,[[1,'SIGTERM']]);await tick(f.runner);
 assert.equal(f.started.length,2,'started again at once with the new key');assert.equal(f.started[1].options.env.GODSPEED_TELEGRAM_TOKEN,'123456789:AAHtheSameBotAfterRevokeInBotFather_012');
 f.write('connection.json',null);await tick(f.runner);await tick(f.runner);
 assert.deepEqual(f.signals.at(-1),[2,'SIGTERM']);assert.equal(f.started.length,2);assert.equal(f.state().state,'idle');
});

test('a city named later in the chat restarts the gateway, once that chat is not mid-answer',async()=>{
 const f=fixture(),home=path.join(f.dir,'hermes'),workspace=path.join(f.dir,'workspace');fs.mkdirSync(home);fs.mkdirSync(path.join(workspace,'.godspeed'),{recursive:true});
 const config=path.join(home,'config.yaml'),chat=path.join(workspace,'.godspeed','context-setup.json'),past=new Date(Date.now()-120000);
 fs.writeFileSync(config,'model:\n  provider: openrouter\ntimezone: "UTC"\n');fs.utimesSync(config,past,past);
 Object.assign(f.runner.env,{HERMES_HOME:home,GODSPEED_WORKSPACE:workspace});
 f.write('connection.json',connection);f.write('setup.json',{bot_id:4242,owner_id:111,chat_id:111,done:true});
 await tick(f.runner);assert.equal(f.started.length,1);assert.equal(f.runner.child.zone,'UTC');
 await tick(f.runner);assert.deepEqual(f.signals,[],'the same clock: nothing to do');
 fs.writeFileSync(config,'model:\n  provider: openrouter\ntimezone: "Europe/Vienna"\n');
 await tick(f.runner);assert.deepEqual(f.signals,[],'not in the half minute after the change');
 fs.utimesSync(config,past,past);fs.writeFileSync(chat,JSON.stringify({state:'started',updated_at:new Date().toISOString()}));
 await tick(f.runner);assert.deepEqual(f.signals,[],'not while the chat that changed it is answering');
 fs.writeFileSync(chat,JSON.stringify({state:'started',updated_at:past.toISOString()}));
 await tick(f.runner);assert.deepEqual(f.signals,[[1,'SIGTERM']]);
 await tick(f.runner);await tick(f.runner);assert.equal(f.started.length,2,'started again at once, with the new clock');assert.equal(f.runner.child.zone,'Europe/Vienna');
});
