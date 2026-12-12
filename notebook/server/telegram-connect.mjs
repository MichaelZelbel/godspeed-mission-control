import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {runChild} from '../core/child-process.mjs';
import {telegramAPI} from '../core/telegram-api.mjs';
import {telegramPhase} from '../shared/telegram-status.mjs';

// Telegram for the one-click server, connected from the web page after the account is made.
// The bot's key goes from the owner's browser to this server and nowhere else: it is checked
// with Telegram from here, kept in GODSPEED_TELEGRAM_DIR (mode 600, outside the notebook
// folder, so no sync can carry it) and never sent back to a browser or written to a log.
// The container's supervisor (docker/full-candidate/telegram-runner.mjs) watches that folder
// and runs the setup chat, then Hermes' gateway; nothing needs a redeploy or a terminal.
//
// Who owns the bot: whoever opens it from the link this page shows, which carries a one-time
// code. A bot's name can be found in Telegram's search, so "the first to press Start" was not
// enough for a server anybody can reach (decision D-291).
const KEY=/^[0-9]{5,15}:[A-Za-z0-9_-]{30,60}$/;
// Telegram by QR code (2.0.0-beta.44): Hermes' own onboarding service makes the bot when the
// person taps "Create Bot" in Telegram, and its token comes back to this server only. The
// helper below runs Hermes' own code with Hermes' own Python; the poll token and the bot token
// never leave this file's folder and are never part of an answer to a browser.
const PAIRING_HELPER=fileURLToPath(new URL('../assistant-files/telegram-pairing.py',import.meta.url));
export const PAIRING_WINDOW_MS=180000,PAIRING_POLL_MS=2000;
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
// What the owner's browser says along with the key (since 16 October 2026), for the setup chat:
// its time zone, offered as the city button (it was the image's TZ, Berlin, for everybody), and
// the address the page was opened at, named in the chat's last message when the server does not
// know its own. Anything else is dropped, never refused: the key is what matters here.
export function browserZone(value){
  const zone=String(value||'').trim();
  if(zone.length>64||!/^[A-Za-z]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(zone))return null;
  try{new Intl.DateTimeFormat('en',{timeZone:zone});return zone;}catch{return null;}
}
export function browserAddress(value){
  try{const url=new URL(String(value||'').trim());return ['https:','http:'].includes(url.protocol)&&url.hostname&&url.origin.length<=200?url.origin:null;}catch{return null;}
}

export class TelegramConnection{
  // hermes: () => {python, source}, Hermes' own Python and folder (core/runtime.mjs, hermesPython), for the QR way.
  constructor({dir=process.env.GODSPEED_TELEGRAM_DIR,mode=process.env.GODSPEED_TELEGRAM,environmentBot=!!process.env.GODSPEED_CANDIDATE_BOT_TOKEN,originalRuntime=process.env.GODSPEED_ORIGINAL_RUNTIME==='on',hermesHome=process.env.HERMES_HOME,api=process.env.GODSPEED_TELEGRAM_API||'https://api.telegram.org',fetcher=fetch,hermes=null,clock=Date.now,pairWindowMs=PAIRING_WINDOW_MS,pairPollMs=PAIRING_POLL_MS}={}){
    Object.assign(this,{dir,mode,environmentBot,originalRuntime,hermesHome,api,fetcher,hermes,clock,pairWindowMs,pairPollMs});
    this.lastPoll=0;this.polling=null;
  }
  // On a server whose operator set the bot in its environment, or switched Telegram off,
  // the page has nothing to connect. So does any install the supervisor does not run.
  get available(){return !!this.dir&&this.originalRuntime&&!['on','off'].includes(this.mode);}
  // Why the page cannot connect (issue #919): the operator switched Telegram off, or the
  // assistant does not run this notebook (no GODSPEED_ORIGINAL_RUNTIME or no GODSPEED_TELEGRAM_DIR),
  // where #917's installer advice is right. The two need different words on the page.
  get unavailableReason(){return this.mode==='off'?'switched-off':!this.originalRuntime||!this.dir?'no-assistant':null;}
  file(name){return path.join(this.dir,name);}
  read(name){try{return JSON.parse(fs.readFileSync(this.file(name),'utf8'));}catch{return null;}}
  status(){
    if(this.mode==='on'&&this.environmentBot)return {available:false,managed:'environment',connected:true,phase:telegramPhase.ready};
    if(!this.available)return {available:false,managed:null,connected:false,phase:telegramPhase.none,...(this.unavailableReason?{reason:this.unavailableReason}:{})};
    const connection=this.read('connection.json');
    if(!connection?.token)return {available:true,managed:'web',connected:false,phase:telegramPhase.none};
    const setup=this.read('setup.json')||{},mine=String(setup.bot_id||'')===String(connection.bot_id),runner=this.read('runner.json');
    let endpointSafe=true;try{telegramAPI(this.api);}catch{endpointSafe=false;}
    const phase=mine&&setup.problem==='refused'?telegramPhase.refused:mine&&setup.done&&(!endpointSafe||runner?.state==='gateway-route-failed')?telegramPhase.gatewayRouteFailed:mine&&setup.done?telegramPhase.ready:mine&&setup.owner_id?telegramPhase.settingUp:telegramPhase.waiting;
    // The message itself too, to copy: a bot its owner has chatted with before shows no Start
    // button, and only "/start <code>" makes its sender the owner (godspeed-telegram-setup). The
    // link already carries the code, so this shows the signed-in owner nothing new.
    return {available:true,managed:'web',connected:true,phase,bot:{username:connection.username,name:connection.name},
      ...(phase===telegramPhase.waiting?{link:`https://t.me/${connection.username}?start=${connection.start_code}`,start_message:'/start '+connection.start_code}:{}),
      ...([telegramPhase.settingUp,telegramPhase.ready].includes(phase)?{owner:setup.owner_name||null}:{}),
      connected_at:connection.connected_at};
  }
  async telegram(token,method){
    let api,response;
    try{api=telegramAPI(this.api);}catch{throw fail('Telegram API requires HTTPS or a loopback HTTP endpoint');}
    try{response=await this.fetcher(`${api}/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)});}
    catch{throw fail('Your server could not reach Telegram. Try again in a minute.',502);}
    const data=await response.json().catch(()=>({}));
    if([401,404].includes(response.status)||data.error_code===401)throw fail('Telegram does not know this key. Copy the whole key from BotFather\'s last message and try again.');
    if(!response.ok||!data.ok)throw fail('Telegram did not answer as expected. Try again in a minute.',502);
    return data.result;
  }
  async connect(token,{timezone,address}={}){
    if(!this.available)throw fail('Telegram is not connected from this page on this server.',409);
    token=String(token||'').trim();
    if(!KEY.test(token))throw fail('That is not a bot key. BotFather\'s key is a number, a colon and about 35 letters, like 123456789:AAH4kq...');
    const me=await this.telegram(token,'getMe');
    if(!me?.is_bot||!me.username)throw fail('Telegram says this key does not belong to a bot.');
    const hook=await this.telegram(token,'getWebhookInfo');
    if(hook?.url)throw fail('This bot is still connected to another service. Make a new bot for your mission control with BotFather, then paste its key here.',409);
    const old=this.read('connection.json'),same=String(old?.bot_id||'')===String(me.id);
    fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
    if(!same){fs.rmSync(this.file('setup.json'),{force:true});this.hermesTelegram(null);}
    else if(old.token!==token)this.hermesTelegram(token);   // BotFather's /revoke: same bot, new key
    const zone=browserZone(timezone)||(same?old.timezone:null),web=browserAddress(address)||(same?old.web_address:null);
    this.write({token,bot_id:me.id,username:me.username,name:me.first_name||me.username,start_code:same&&old.start_code?old.start_code:randomBytes(24).toString('base64url'),connected_at:same?old.connected_at:new Date().toISOString(),
      ...(zone?{timezone:zone}:{}),...(web?{web_address:web}:{})});
    this.dropPairing();
    return this.status();
  }
  // Runs Hermes' onboarding code once and returns its one JSON line, or null when it cannot run.
  async helper(args,{stdin}={}){
    let found;try{found=this.hermes?.();}catch{found=null;}
    if(!found?.python)return null;
    try{
      const result=await runChild(found.python,['-B','-I',PAIRING_HELPER,found.source||'',...args],{cwd:this.dir,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},input:stdin,timeoutMs:30000,maxBytes:64*1024});
      return result.code===0?JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)):null;
    }catch{return null;}
  }
  // The quick way: the owner scans a code and taps "Create Bot" in Telegram. Only the link, the
  // QR payload and the expiry go to the page; {quick:false} means today's BotFather way is the
  // way for now.
  async pair({timezone,address}={}){
    if(!this.available)throw fail('Telegram is not connected from this page on this server.',409);
    fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
    const made=await this.helper(['create']);
    // The two addresses go to the owner's browser and phone, so only Telegram's own are passed on.
    const telegramLink=(value,schemes)=>{try{const url=new URL(String(value));return schemes.includes(url.protocol)&&(url.protocol==='tg:'||['t.me','telegram.me'].includes(url.hostname))?url.href:null;}catch{return null;}};
    const link=telegramLink(made?.deep_link,['https:']),code=made?.qr_payload?telegramLink(made.qr_payload,['https:','tg:']):link;
    if(!made||made.error||typeof made.pairing_id!=='string'||typeof made.poll_token!=='string'||!link||!code){this.dropPairing();return {quick:false};}
    const zone=browserZone(timezone),web=browserAddress(address);
    this.writePairing({pairing_id:made.pairing_id,poll_token:made.poll_token,started_at:this.clock(),...(zone?{timezone:zone}:{}),...(web?{web_address:web}:{})});
    this.lastPoll=0;
    return {quick:true,deep_link:link,qr_payload:code,expires_at:typeof made.expires_at==='string'?made.expires_at:null};
  }
  // Asked again and again by the page: the service itself is asked at most every two seconds, for
  // at most three minutes. When the bot is made, its token goes into today's connect().
  async pairStatus(){
    if(!this.available)throw fail('Telegram is not connected from this page on this server.',409);
    const pairing=this.read('pairing.json');
    if(!pairing?.pairing_id||!pairing.poll_token)return {state:'none'};
    if(this.clock()-pairing.started_at>=this.pairWindowMs){this.dropPairing();return {state:'expired'};}
    if(this.polling||this.clock()-this.lastPoll<this.pairPollMs)return {state:'waiting'};
    this.lastPoll=this.clock();
    this.polling=this.helper(['poll',pairing.pairing_id,'-'],{stdin:pairing.poll_token+'\n'});
    let answer;try{answer=await this.polling;}finally{this.polling=null;}
    if(!answer?.ready||typeof answer.token!=='string')return {state:'waiting'};
    // The pairing stays until connect() has the bot: a Telegram blip must not orphan the bot just made.
    return {state:'connected',status:await this.connect(answer.token,{timezone:pairing.timezone,address:pairing.web_address})};
  }
  dropPairing(){fs.rmSync(this.file('pairing.json'),{force:true});}
  writePairing(pairing){
    const file=this.file('pairing.json'),temporary=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify(pairing),{mode:0o600});fs.renameSync(temporary,file);
  }
  disconnect(){
    if(!this.available)throw fail('Telegram is not connected from this page on this server.',409);
    fs.rmSync(this.file('connection.json'),{force:true});fs.rmSync(this.file('setup.json'),{force:true});this.dropPairing();
    this.hermesTelegram(null);
    return this.status();
  }
  write(connection){
    const file=this.file('connection.json'),temporary=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify(connection),{mode:0o600});fs.renameSync(temporary,file);
  }
  // Hermes' own copy of the bot (TELEGRAM_* in its .env, written by the setup chat at the
  // hand-over): removed for another bot or none, and given the new key for a revoked one.
  hermesTelegram(token){
    if(!this.hermesHome)return;
    const file=path.join(this.hermesHome,'.env');let lines;
    try{lines=fs.readFileSync(file,'utf8').split(/\r?\n/);}catch{return;}
    const kept=token===null?lines.filter(line=>!/^TELEGRAM_(BOT_TOKEN|ALLOWED_USERS|HOME_CHANNEL)=/.test(line)):lines.map(line=>/^TELEGRAM_BOT_TOKEN=/.test(line)?'TELEGRAM_BOT_TOKEN='+token:line);
    fs.writeFileSync(file,kept.join('\n'),{mode:0o600});
  }
}
