// The Telegram gateway takes the machine over from a gateway some other Hermes command started,
// checked in the built image with its own Hermes, as the assistant's account (docker exec -u hermes).
//
// Hermes 1.0 keeps one gateway per machine, and a command that needs one (a chat, a cron run)
// starts its own in the background when none is running, without the bot's key. A plain
// "gateway run" then finds that one, says the machine is already served and quits within seconds.
// That is what the Telegram runner started until 9 December 2026: after the getting-to-know-you
// chat named a city, the runner restarted its gateway for the new clock, a waiting command had
// already started its own, and the bot stayed silent for minutes while the runner kept retrying.
// This starts such a background gateway, shows that a plain start gives way to it, and that the
// runner's own command (GATEWAY_ARGS) takes over. Everything runs in a throwaway Hermes home with
// its own one-per-machine lock folder, so the server's real gateway is never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {GATEWAY_ARGS,TelegramRunner} from './telegram-runner.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-gateway-takeover-'));
const hermes=new TelegramRunner({dir:path.join(root,'telegram')}).hermes;
const env={...process.env,HERMES_HOME:path.join(root,'home'),HERMES_GATEWAY_LOCK_DIR:path.join(root,'locks')};
fs.mkdirSync(env.HERMES_HOME,{recursive:true});fs.mkdirSync(env.HERMES_GATEWAY_LOCK_DIR,{recursive:true});
const started=[];
const start=(args,log)=>{
  const out=fs.openSync(path.join(root,log),'a');
  const child=spawn(hermes,args,{env,detached:true,stdio:['ignore',out,out]});
  child.exited=null;child.on('exit',code=>{child.exited=code??'signal';});started.push(child);return child;
};
const alive=child=>child.exited===null;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(seconds,test){for(let i=0;i<seconds*2;i++){if(test())return true;await sleep(500);}return false;}
const log=name=>{try{return fs.readFileSync(path.join(root,name),'utf8').trim().split('\n').slice(-12).join('\n');}catch{return '';}};
function fail(message){
  console.error(message);
  for(const name of ['background.log','plain.log','runner.log'])console.error(`--- ${name}\n${log(name)}`);
  finish(1);
}
function finish(code){
  for(const child of started)if(alive(child))try{process.kill(-child.pid,'SIGKILL');}catch{}
  fs.rmSync(root,{recursive:true,force:true});process.exit(code);
}

// A background gateway, started the way a Hermes command starts one for itself.
const background=start(['gateway','run','--idle-exit'],'background.log');
// It serves the machine once its control socket is there (about 10 s); then the runner's old command
// is asked once.
const ready=await until(90,()=>!alive(background)||fs.existsSync(path.join(env.HERMES_HOME,'gateway.sock')));
if(!alive(background))fail(`The background gateway ended before anything could be checked against it: exit ${background.exited}.`);
if(!ready)fail('The background gateway did not open its control socket within 90 s.');
const plain=spawnSync(hermes,['gateway','run'],{env,encoding:'utf8',timeout:60000});
fs.writeFileSync(path.join(root,'plain.log'),(plain.stdout||'')+(plain.stderr||''));
if(plain.status!==0||!/already serves/.test(plain.stdout||''))
  fail(`A plain gateway start did not give way to the background gateway (exit ${plain.status}); if Hermes no longer works this way, this check and GATEWAY_ARGS need a new look.`);
if(!alive(background))fail('The background gateway ended when a plain gateway start was asked.');
console.log('A plain "gateway run" gives way to a gateway another Hermes command started, as Hermes 1.0 does.');

// The runner's own command takes the machine over: the background gateway ends, its own one runs on.
const runner=start([...GATEWAY_ARGS],'runner.log');
const tookOver=await until(90,()=>!alive(background));
if(!tookOver)fail(`The Telegram runner's gateway (hermes ${GATEWAY_ARGS.join(' ')}) did not take over from the background gateway within 90 s.`);
await sleep(5000);
if(!alive(runner))fail(`The Telegram runner's gateway (hermes ${GATEWAY_ARGS.join(' ')}) ended after the background gateway did: exit ${runner.exited}.`);
console.log(`The Telegram runner's gateway (hermes ${GATEWAY_ARGS.join(' ')}) takes over and keeps running, so the bot answers.`);
finish(0);
