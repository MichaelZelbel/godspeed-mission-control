import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {TelegramConnection} from '../server/telegram-connect.mjs';

// Telegram by QR code: Hermes' own onboarding code (run through assistant-files/telegram-pairing.py)
// talks to a local stand-in of the onboarding service, named through Hermes' own
// TELEGRAM_ONBOARDING_URL, and the bot's own API is a stand-in too. Nothing here reaches Telegram
// or the Nous service, and every token is made up.
const KEY='123456789:AAHfictionalKeyForTestsOnly_0123456789',POLL='fictional-poll-token-0123456789';
const here=path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'));
const helperFile=path.join(here,'..','assistant-files','telegram-pairing.py');

// Hermes' own Python and folder, where this machine has them (GODSPEED_TEST_HERMES_SOURCE names
// the folder); otherwise a small stand-in module of the same name and shape, written for the test,
// so the helper and the server still run end to end.
const FIXTURE=`import json, os, urllib.request
from dataclasses import dataclass
@dataclass(frozen=True)
class TelegramPairing:
    pairing_id: str
    poll_token: str
    suggested_username: str
    deep_link: str
    qr_payload: str
    expires_at: str | None = None
@dataclass(frozen=True)
class TelegramBotSetupResult:
    token: str
    bot_username: str | None = None
    owner_user_id: int | None = None
def _url():
    return os.environ.get("TELEGRAM_ONBOARDING_URL", "https://setup.hermes-agent.nousresearch.com").rstrip("/")
def create_pairing(api_url=None, bot_name="Hermes Agent", timeout=10.0):
    try:
        req = urllib.request.Request(_url() + "/v1/telegram/pairings", data=json.dumps({"bot_name": bot_name}).encode(), headers={"Content-Type": "application/json"})
        data = json.load(urllib.request.urlopen(req, timeout=timeout))
    except Exception:
        return None
    return TelegramPairing(data["pairing_id"], data["poll_token"], data["suggested_username"], data["deep_link"], data.get("qr_payload") or data["deep_link"], data.get("expires_at"))
def poll_pairing_result_once(api_url, pairing, timeout=10.0):
    req = urllib.request.Request(_url() + "/v1/telegram/pairings/" + pairing.pairing_id, headers={"Authorization": "Bearer " + pairing.poll_token})
    data = json.load(urllib.request.urlopen(req, timeout=timeout))
    if data.get("status") != "ready":
        return None
    return TelegramBotSetupResult(data["token"], data.get("bot_username"), data.get("owner_user_id"))
`;
function hermes(){
 const candidates=[process.env.GODSPEED_TEST_HERMES_SOURCE,process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'hermes','hermes-agent'),path.join(os.homedir(),'.hermes','hermes-agent')].filter(Boolean);
 for(const source of candidates){
  for(const python of [path.join(source,'venv','Scripts','python.exe'),path.join(source,'venv','bin','python3'),path.join(source,'.venv','bin','python3')]){
   if(!fs.existsSync(python)||!fs.existsSync(path.join(source,'hermes_cli','telegram_managed_bot.py')))continue;
   const probe=spawnSync(python,['-I','-c','import sys;sys.path.insert(0,sys.argv[1])\nimport hermes_cli.telegram_managed_bot','--',source].slice(0,3).concat([source]),{encoding:'utf8'});
   if(probe.status===0)return {python,source};
  }
 }
 return null;
}
function standInPython(t){
 const real=hermes();if(real)return real;
 const source=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-stand-in-'));t.after(()=>fs.rmSync(source,{recursive:true,force:true}));
 fs.mkdirSync(path.join(source,'hermes_cli'));fs.writeFileSync(path.join(source,'hermes_cli','__init__.py'),'');fs.writeFileSync(path.join(source,'hermes_cli','telegram_managed_bot.py'),FIXTURE);
 for(const python of ['python3','python']){if(spawnSync(python,['-c','import sys;sys.exit(0 if sys.version_info>=(3,10) else 1)']).status===0)return {python,source};}
 return null;
}
// The onboarding service: creates pairings, and answers "ready" once told to (ready.set).
async function onboarding({refuse=false}={}){
 const state={ready:false,polls:0,created:0,authorizations:[]};
 const server=http.createServer((req,res)=>{
  const send=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
  req.resume();
  if(refuse)return send(503,{error:'down'});
  if(req.method==='POST'&&req.url==='/v1/telegram/pairings'){state.created++;return send(201,{pairing_id:'pair-1',poll_token:POLL,suggested_username:'fictional_bot',deep_link:state.deepLink||'https://t.me/fictional_bot?start=pair-1',qr_payload:'https://t.me/fictional_bot?start=pair-1',expires_at:'2026-12-10T12:30:00Z'});}
  if(req.method==='GET'&&req.url==='/v1/telegram/pairings/pair-1'){state.polls++;state.authorizations.push(req.headers.authorization);return send(200,state.ready?{status:'ready',token:KEY,bot_username:'fictional_godspeed_bot',owner_user_id:777}:{status:'pending'});}
  send(404,{});
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 state.url='http://127.0.0.1:'+server.address().port;state.close=()=>new Promise(resolve=>{server.closeAllConnections?.();server.close(resolve);});
 return state;
}
async function fixture(t,{refuse=false,python=true,...options}={}){
 const service=await onboarding({refuse}),previous=process.env.TELEGRAM_ONBOARDING_URL;
 process.env.TELEGRAM_ONBOARDING_URL=service.url;
 t.after(async()=>{if(previous===undefined)delete process.env.TELEGRAM_ONBOARDING_URL;else process.env.TELEGRAM_ONBOARDING_URL=previous;await service.close();});
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-telegram-pairing-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'telegram'),found=python?standInPython(t):null;
 if(python&&!found)return null;
 const calls=[];
 const fetcher=async(url)=>{calls.push(url);const [,token,method]=/\/bot([^/]+)\/(\w+)$/.exec(url);
  if(token!==KEY)return new Response(JSON.stringify({ok:false,error_code:401}),{status:401});
  return new Response(JSON.stringify({ok:true,result:method==='getMe'?{id:4242,is_bot:true,first_name:'Fictional',username:'fictional_godspeed_bot'}:{url:''}}),{status:200});};
 const time={now:1000000};
 const connection=new TelegramConnection({dir,mode:'web',environmentBot:false,originalRuntime:true,hermesHome:path.join(root,'hermes'),api:'https://telegram.invalid',fetcher,hermes:found?()=>found:null,clock:()=>time.now,pairPollMs:2000,...options});
 return {service,dir,connection,time,calls};
}

test('pair() hands the page only the link, the QR payload and the expiry, and keeps the poll token in a private file',async t=>{
 const f=await fixture(t);if(!f)return t.skip('no Python 3.10 or newer here');
 const answer=await f.connection.pair({timezone:'Europe/Vienna',address:'https://203-0-113-7.sslip.io'});
 assert.deepEqual(answer,{quick:true,deep_link:'https://t.me/fictional_bot?start=pair-1',qr_payload:'https://t.me/fictional_bot?start=pair-1',expires_at:'2026-12-10T12:30:00Z'});
 assert.equal(JSON.stringify(answer).includes(POLL),false);
 const kept=JSON.parse(fs.readFileSync(path.join(f.dir,'pairing.json'),'utf8'));assert.equal(kept.poll_token,POLL);
 if(process.platform!=='win32')assert.equal(fs.statSync(path.join(f.dir,'pairing.json')).mode&0o777,0o600);
});

test('pairStatus() says waiting, then connects through connect() once the service says ready, and no answer holds a token',async t=>{
 const f=await fixture(t);if(!f)return t.skip('no Python 3.10 or newer here');
 await f.connection.pair({timezone:'Europe/Vienna',address:'https://203-0-113-7.sslip.io'});
 const first=await f.connection.pairStatus();assert.deepEqual(first,{state:'waiting'});
 f.service.ready=true;f.time.now+=2500;
 const done=await f.connection.pairStatus();
 assert.equal(done.state,'connected');assert.equal(done.status.phase,'waiting');assert.equal(done.status.bot.username,'fictional_godspeed_bot');
 const saved=JSON.parse(fs.readFileSync(path.join(f.dir,'connection.json'),'utf8'));
 assert.equal(saved.token,KEY,'kept where a pasted token is kept');assert.equal(saved.timezone,'Europe/Vienna');
 assert.equal(done.status.link,'https://t.me/fictional_godspeed_bot?start='+saved.start_code,'the owner rule is today\'s: whoever opens this link');
 for(const body of [first,done])for(const secret of [KEY,POLL])assert.equal(JSON.stringify(body).includes(secret),false);
 assert.equal(fs.existsSync(path.join(f.dir,'pairing.json')),false,'the poll token is gone once the bot is made');
 assert.ok(f.service.authorizations.every(h=>h==='Bearer '+POLL),'the helper polled with the poll token it was given');
 assert.deepEqual(await f.connection.pairStatus(),{state:'none'});
});

test('a service that sends an address that is not Telegram\'s gives the fallback answer',async t=>{
 const f=await fixture(t);if(!f)return t.skip('no Python 3.10 or newer here');
 f.service.deepLink='javascript:alert(1)';
 assert.deepEqual(await f.connection.pair(),{quick:false});
});

test('a Telegram blip while connecting keeps the pairing, so the next ask connects',async t=>{
 const f=await fixture(t);if(!f)return t.skip('no Python 3.10 or newer here');
 await f.connection.pair();f.service.ready=true;f.time.now+=2500;
 const real=f.connection.fetcher;f.connection.fetcher=async()=>{throw new TypeError('fetch failed');};
 await assert.rejects(f.connection.pairStatus(),/could not reach Telegram/);
 assert.equal(fs.existsSync(path.join(f.dir,'pairing.json')),true);
 f.connection.fetcher=real;f.time.now+=2500;
 assert.equal((await f.connection.pairStatus()).state,'connected');
});

test('the service is asked at most every two seconds',async t=>{
 const f=await fixture(t);if(!f)return t.skip('no Python 3.10 or newer here');
 await f.connection.pair();
 for(let i=0;i<5;i++)await f.connection.pairStatus();
 assert.equal(f.service.polls,1);
 f.time.now+=2000;await f.connection.pairStatus();assert.equal(f.service.polls,2);
});

test('polling stops after three minutes, even if the bot is made after that',async t=>{
 const f=await fixture(t);if(!f)return t.skip('no Python 3.10 or newer here');
 await f.connection.pair();
 f.time.now+=179000;assert.deepEqual(await f.connection.pairStatus(),{state:'waiting'});
 const polls=f.service.polls;f.service.ready=true;f.time.now+=1000;
 assert.deepEqual(await f.connection.pairStatus(),{state:'expired'});
 assert.deepEqual(await f.connection.pairStatus(),{state:'none'});
 assert.equal(f.service.polls,polls,'no poll after the window');assert.equal(fs.existsSync(path.join(f.dir,'connection.json')),false);
 assert.equal(fs.existsSync(path.join(f.dir,'pairing.json')),false);
});

test('a service that refuses gives the fallback answer, and so does a computer without Hermes\' Python',async t=>{
 const down=await fixture(t,{refuse:true});if(!down)return t.skip('no Python 3.10 or newer here');
 assert.deepEqual(await down.connection.pair(),{quick:false});assert.equal(fs.existsSync(path.join(down.dir,'pairing.json')),false);
 const none=await fixture(t,{python:false});
 assert.deepEqual(await none.connection.pair(),{quick:false});assert.equal(none.service.created,0);
});

test('the helper prints one JSON line per command and takes the poll token from standard input',async t=>{
 const found=standInPython(t);if(!found)return t.skip('no Python 3.10 or newer here');
 const service=await onboarding(),env={...process.env,TELEGRAM_ONBOARDING_URL:service.url};t.after(()=>service.close());
 const run=(args,input)=>new Promise(resolve=>{const child=spawn(found.python,['-B','-I',helperFile,found.source,...args],{env});let out='';child.stdout.on('data',d=>out+=d);child.on('close',status=>resolve({status,stdout:out}));child.stdin.end(input||'');});
 const created=await run(['create']);assert.equal(created.status,0);assert.equal(created.stdout.trim().split('\n').length,1);
 const pairing=JSON.parse(created.stdout);assert.deepEqual(Object.keys(pairing).sort(),['deep_link','expires_at','pairing_id','poll_token','qr_payload']);
 assert.deepEqual(JSON.parse((await run(['poll','pair-1','-'],POLL+'\n')).stdout),{ready:false});
 service.ready=true;
 assert.deepEqual(JSON.parse((await run(['poll','pair-1','-'],POLL+'\n')).stdout),{ready:true,token:KEY,bot_username:'fictional_godspeed_bot',owner_user_id:777});
 assert.match((await run(['bogus'])).stdout,/"error"/);
});

// The installer's Telegram stop, run from install.sh itself in a shell with a stand-in Hermes Python.
const bash=spawnSync('bash',['-c','command -v jq >/dev/null && echo yes'],{encoding:'utf8'}).stdout.trim()==='yes';
function installer(t,{python,token='',answer=''}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-telegram-installer-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const stand=path.join(root,'hermes-python'),envFile=path.join(root,'env'),marker=path.join(root,'ran');
 fs.writeFileSync(stand,'#!/bin/bash\necho ran >> "'+toPosix(marker)+'"\necho "[the QR code is drawn here]" >&2\n'+python+'\n',{mode:0o755});
 fs.writeFileSync(path.join(root,'helper.py'),'# stand-in helper');
 const script=`set -u
ok(){ echo "OK $*"; }; warn(){ echo "WARN $*"; }; log(){ echo "LOG $*"; }; say(){ :; }; chown(){ :; }
ask(){ printf '%s' "$ANSWER"; }
kb_hermes_bin(){ echo /nonexistent; }; sleep(){ :; }
eval "$(sed -n '/^telegram_api() {/,/^# PHASE 1/p' "${toPosix(path.join(here,'..','..','server','install.sh'))}")"
telegram_api(){ printf '{"ok":true,"result":{"username":"fictional_godspeed_bot"}}'; }
connect_telegram "$ENVFILE" "$(id -un)"; echo "RESULT $?"`;
 const run=spawnSync('bash',['-c',script],{encoding:'utf8',env:{...process.env,ENVFILE:toPosix(envFile),ANSWER:answer,KB_HERMES_PYTHON:toPosix(stand),KB_TELEGRAM_PAIRING_HELPER:toPosix(path.join(root,'helper.py')),KB_HERMES_SOURCE:toPosix(root),...(token?{KB_TELEGRAM_TOKEN:token}:{})}});
 return {run,envFile,marker,all:run.stdout+run.stderr};
}
function toPosix(file){return file.replace(/\\/g,'/').replace(/^([A-Za-z]):/,(m,d)=>'/'+d.toLowerCase());}

test('the installer takes the QR way first, and the owner the service names is the only one allowed',{skip:!bash&&'bash and jq are needed'},t=>{
 const r=installer(t,{python:`echo '{"token":"${KEY}","bot_username":"fictional_godspeed_bot","owner_user_id":777}'`});
 assert.match(r.run.stdout,/RESULT 0/);assert.match(r.all,/your bot is made: @fictional_godspeed_bot/);
 const env=fs.readFileSync(r.envFile,'utf8');
 assert.match(env,new RegExp('TELEGRAM_BOT_TOKEN='+KEY));assert.match(env,/TELEGRAM_ALLOWED_USERS=777\n/);assert.match(env,/TELEGRAM_HOME_CHANNEL=777\n/);
 assert.match(r.all,/open @fictional_godspeed_bot in Telegram and press Start/);assert.doesNotMatch(r.all,/BotFather/);assert.equal(r.all.includes(KEY),false,'the token is never printed');
});

test('when the QR way fails, today\'s BotFather text and prompt follow unchanged',{skip:!bash&&'bash and jq are needed'},t=>{
 const r=installer(t,{python:`echo '{"error":"No bot was made"}'; exit 0`});
 assert.match(r.all,/the BotFather way follows/);assert.match(r.all,/open the account called BotFather and send it \/newbot/);
 assert.match(r.all,/Telegram skipped\. Your assistant has no ear yet/);assert.match(r.run.stdout,/RESULT 1/);
 assert.equal(fs.existsSync(r.envFile)&&fs.readFileSync(r.envFile,'utf8').includes('TELEGRAM_BOT_TOKEN'),false);
});

test('a token handed over in KB_TELEGRAM_TOKEN skips the QR way',{skip:!bash&&'bash and jq are needed'},t=>{
 const r=installer(t,{python:`echo '{"token":"${KEY}"}'`,token:KEY});
 assert.equal(fs.existsSync(r.marker),false,'Hermes\' Python was never started');assert.match(r.all,/the token is good: your bot is @fictional_godspeed_bot/);
});

// The BotFather way: the owner is the one who sends "/start <code>", never whoever writes first.
function hello(t,updates,environment={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-telegram-hello-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const envFile=path.join(root,'env'),feed=path.join(root,'updates.json');
 fs.writeFileSync(feed,JSON.stringify({ok:true,result:updates}));
 const script=`set -u
ok(){ echo "OK $*"; }; warn(){ echo "WARN $*"; }; log(){ echo "LOG $*"; }; say(){ :; }; chown(){ :; }
ask(){ :; }; sleep(){ :; }
eval "$(sed -n '/^telegram_api() {/,/^# PHASE 1/p' "${toPosix(path.join(here,'..','..','server','install.sh'))}")"
telegram_start_code(){ printf 'abc123code'; }
telegram_api(){ cat "$FEED"; }
telegram_hello "$ENVFILE" "$(id -un)" '${KEY}' fictional_godspeed_bot; echo "RESULT $?"`;
 const run=spawnSync('bash',['-c',script],{encoding:'utf8',env:{...process.env,ENVFILE:toPosix(envFile),FEED:toPosix(feed),...environment}});
 return {run,envFile,all:run.stdout+run.stderr};
}
const priv=(id,text)=>({message:{chat:{type:'private',id},from:{id,first_name:'Fictional'},text}});

test('a stranger who writes first does not become the owner; only /start with the code does',{skip:!bash&&'bash and jq are needed'},t=>{
 const r=hello(t,[priv(666,'/start'),priv(555,'/start abc123code'),priv(666,'hi there'),priv(666,'/start wrongcode')]);
 assert.match(r.run.stdout,/RESULT 0/);assert.match(r.all,/https:\/\/t\.me\/fictional_godspeed_bot\?start=abc123code/);
 const env=fs.readFileSync(r.envFile,'utf8');
 assert.match(env,/TELEGRAM_ALLOWED_USERS=555\n/);assert.match(env,/TELEGRAM_HOME_CHANNEL=555\n/);assert.equal(env.includes('666'),false);
});

test('settings that could not be saved are never called connected',{skip:!bash&&'bash and jq are needed'},t=>{
 // As root in the server image (28 December 2026) the account could not write the file, and the installer still said "answers you".
 const r=hello(t,[priv(555,'/start abc123code')],{ENVFILE:'/dev/null/no-folder/env'});
 assert.match(r.run.stdout,/RESULT 1/);assert.match(r.all,/could not be saved/);assert.doesNotMatch(r.all,/answers Fictional/);
});

test('with only strangers\' messages nobody is paired and the allowlist stays empty',{skip:!bash&&'bash and jq are needed'},t=>{
 const r=hello(t,[priv(666,'hi'),priv(666,'/start'),priv(666,'/start nottherightcode')]);
 assert.match(r.run.stdout,/RESULT 1/);
 const env=fs.readFileSync(r.envFile,'utf8');
 assert.match(env,/TELEGRAM_ALLOWED_USERS=\n/);assert.equal(env.includes('666'),false);
});
