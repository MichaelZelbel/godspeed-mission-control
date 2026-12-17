import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {atomic} from '../core/records/store.mjs';
import {assistantEnvironment,scrubGitEnvironment} from '../core/assistant-files.mjs';
import {GODSPEED_PLUGINS} from '../core/godspeed-plugins.mjs';
import {CRON_PROVIDER,configList,editPluginSelection,readConfigValue} from '../core/hermes-config.mjs';

// THE CHAT STARTS AGAIN WHEN AN UPDATE CHANGED ITS ADD-ONS (issue #1568, 17 December 2026).
// Hermes loads its plugins once, when the chat (its gateway) starts. An update copies Godspeed's
// add-ons into HERMES_HOME/plugins (wire-assistant.mjs) under a gateway that goes on running with the
// old ones in memory, and nothing restarted it: on one server the sticker add-on of 2.0.0-beta.45.3
// was on disk and switched on, and the chat ran without it until someone ran `hermes gateway restart`
// by hand. Every earlier add-on change waited the same way.
//
// So after the wiring, when a service runs a gateway for this Hermes home and what that gateway loads
// from Godspeed changed since this step last looked, Hermes' own drain-aware restart is started in the
// background. It can wait up to half an hour for the chat's turns in progress, so nothing waits for
// it, and a restart that cannot be started never fails the update: the add-ons then load at the
// chat's next start, as before this step existed. It is not a plugin, because a plugin's fix would
// itself load only after a restart.
//
// The installer runs it after the new notebook answers, so the chat that starts again finds the
// notebook's tools. An update from inside the notebook's service (the Update now button, the automatic
// update) runs it in its last step instead (core/update.mjs, settle): its installer runs inside that
// service, which restarts right after it, and a restart started there would be stopped with it.

// WHAT THE GATEWAY LOADS FROM GODSPEED: the folders wire-assistant.mjs writes under plugins/ (the
// add-ons in GODSPEED_PLUGINS, the shared buttons library, the cron provider) and which of them
// config.yaml switches on.
export const ADDON_FOLDERS=[...GODSPEED_PLUGINS,'godspeed-buttons',CRON_PROVIDER];
// Never loaded when the gateway starts: what the wiring writes beside an add-on and the add-on reads
// on each use (these name the installed version's folder, so they change at every update and would
// restart the chat every time), and what an add-on writes there while it runs.
const NOT_LOADED=new Set(['mission-control.txt','progress-renderer.txt','step-command.txt','model-command.txt','backup-command.txt','report.json','follow-ups.json','self-restart-off']);
const leftOut=(name,top)=>name==='__pycache__'||name.endsWith('.pyc')||name.endsWith('.tmp')||top&&NOT_LOADED.has(name);
export const RECORD='gateway-addons.json',LOG='gateway-restart.log';
const LOG_LIMIT=1024*1024;
const WARNING=reason=>`The chat could not be restarted to load the updated add-ons (${reason}), so they load the next time it starts.\n`;

function hashFolder(hash,dir,below=''){
  let entries;
  try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch(error){hash.update((error.code==='ENOENT'?'missing':'unreadable')+'\0');return;}
  for(const entry of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    if(leftOut(entry.name,!below))continue;
    const file=path.join(dir,entry.name),name=below+entry.name;
    if(entry.isDirectory()){hash.update('folder\0'+name+'\0');hashFolder(hash,file,name+'/');}
    else if(entry.isSymbolicLink()){let target='';try{target=fs.readlinkSync(file);}catch{}hash.update('link\0'+name+'\0'+target+'\0');}
    else{let content;try{content=fs.readFileSync(file);}catch{content=Buffer.from('unreadable');}hash.update('file\0'+name+'\0'+createHash('sha256').update(content).digest('hex')+'\0');}
  }
}

// Which add-ons config.yaml switches on, in Hermes' load order, and the cron provider it names. A
// selection that cannot be read counts as one value, so it never restarts the chat over and over.
export function addonSelection(home){
  let text;try{text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');}catch{return null;}
  try{
    return {enabled:editPluginSelection(text).names,disabled:configList(readConfigValue(text,['plugins','disabled'])).sort(),
      cron:String(readConfigValue(text,['cron','provider'])??'').replace(/^["']|["']$/g,'')};
  }catch{return {unreadable:true};}
}

export function addonFingerprint(home){
  const hash=createHash('sha256');
  for(const name of ADDON_FOLDERS){hash.update('add-on\0'+name+'\0');hashFolder(hash,path.join(home,'plugins',name));}
  hash.update('selection\0'+JSON.stringify(addonSelection(home)));
  return hash.digest('hex');
}

const samePlace=(a,b)=>{const real=p=>{try{return fs.realpathSync(p);}catch{return path.resolve(p);}};return real(a)===real(b);};
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error?.code==='EPERM';}};
// /proc/<pid>/stat's 22nd field, when the process started in clock ticks since boot, which Hermes
// records as start_time: the same number proves the same process, not a later one given its number.
// The name in brackets may hold spaces, so the fields are counted from its closing bracket.
function startTicks(proc,pid){
  try{const text=fs.readFileSync(path.join(proc,String(pid),'stat'),'utf8'),ticks=Number(text.slice(text.lastIndexOf(')')+2).split(' ')[19]);return Number.isFinite(ticks)?ticks:null;}
  catch{return null;}
}
// The systemd unit of Hermes' own gateway service that runs the process (hermes-gateway.service, or
// hermes-gateway-<profile>.service), from /proc/<pid>/cgroup.
function systemdUnit(proc,pid){
  try{return /\/(hermes-gateway[^/\s]*\.service)[ \t]*$/m.exec(fs.readFileSync(path.join(proc,String(pid),'cgroup'),'utf8'))?.[1]||null;}catch{return null;}
}
// On a Mac, the launchd job of Hermes' gateway (ai.hermes.gateway or ai.hermes.gateway-<profile>, with
// its plist in ~/Library/LaunchAgents) whose process this is. GODSPEED_LAUNCHCTL and
// GODSPEED_LAUNCH_AGENTS let a test stand in for launchd, as in install-native-notebook.sh.
export function launchdJob(pid,{env=process.env,run=spawnSync,uid=process.getuid?.()}={}){
  let labels=[];
  try{labels=fs.readdirSync(env.GODSPEED_LAUNCH_AGENTS||path.join(os.homedir(),'Library','LaunchAgents')).filter(name=>/^ai\.hermes\.gateway(?:-[^/]+)?\.plist$/.test(name)).map(name=>name.slice(0,-'.plist'.length));}catch{}
  for(const label of labels)for(const domain of ['gui/'+uid,'user/'+uid]){
    const said=run(env.GODSPEED_LAUNCHCTL||'launchctl',['print',domain+'/'+label],{encoding:'utf8',timeout:5000});
    if(said?.status===0&&new RegExp('^\\s*pid = '+pid+'\\s*$','m').test(said.stdout||''))return label;
  }
  return null;
}

// THE GATEWAY THAT RUNS FOR THIS HERMES HOME, as the gateway records itself in HERMES_HOME/gateway.pid
// ({"pid","kind":"hermes-gateway","start_time","hermes_home",...}), or null: a record naming another
// home, a process that is gone, or a number now used by another process is no gateway of this home.
// `service` names the service that runs it, and is null for a gateway started by hand. Such a one is
// never restarted: Hermes' restart of a gateway no service runs stops it and runs the new one inside
// the restart command itself, which here is a background process of the installer, and inside the
// notebook's service it would be stopped with that service. GODSPEED_PROC lets a test stand in for /proc.
export function runningGateway(home,{platform=process.platform,proc=process.env.GODSPEED_PROC||'/proc',isAlive=alive,launchd=launchdJob}={}){
  let record;try{record=JSON.parse(fs.readFileSync(path.join(home,'gateway.pid'),'utf8'));}catch{return null;}
  if(typeof record==='number')record={pid:record};
  if(!record||typeof record!=='object')return null;
  const pid=record.pid;
  if(!Number.isInteger(pid)||pid<=1||'kind' in record&&record.kind!=='hermes-gateway')return null;
  if(typeof record.hermes_home==='string'&&record.hermes_home.trim()&&!samePlace(record.hermes_home,home))return null;
  if(!isAlive(pid))return null;
  if(platform==='linux'){
    const started=startTicks(proc,pid);
    if(record.start_time!=null&&started!==null&&Number(record.start_time)!==started)return null;
    return {pid,service:systemdUnit(proc,pid)};
  }
  return {pid,service:platform==='darwin'?launchd(pid):null};
}

// The Hermes the notebook uses (.godspeed/assistant.json, choose-assistant.mjs): the one checked to load
// for this account, which can be another than the first `hermes` on the PATH.
function assistantOf(root){
  try{const descriptor=JSON.parse(fs.readFileSync(path.join(root,'.godspeed','assistant.json'),'utf8').replace(/^﻿/,''));return descriptor?.verified&&typeof descriptor.executable==='string'?descriptor:null;}catch{return null;}
}
const isFile=file=>{try{return fs.statSync(file).isFile();}catch{return false;}};

// `hermes gateway restart` in a session of its own, so the installer, its terminal and the update can
// end while it waits for the chat to finish its turns; what it says goes to gateway-restart.log. As
// hermes-update.mjs runs Hermes: the assistant's environment, from the mission control's folder.
async function startRestart({hermes,root,home,state,env,spawnImpl,gateway,now}){
  const log=path.join(state,LOG);let out;
  try{
    fs.mkdirSync(state,{recursive:true});
    try{if(fs.statSync(log).size>LOG_LIMIT)fs.truncateSync(log,0);}catch{}
    out=fs.openSync(log,'a');
    fs.writeSync(out,now().toISOString()+' The add-ons the chat loads changed, so the chat ('+gateway.service+', process '+gateway.pid+') restarts: '+hermes+' gateway restart\n');
    const child=spawnImpl(hermes,['gateway','restart'],{cwd:root,env:scrubGitEnvironment(assistantEnvironment({home,workspace:root,env})),detached:true,stdio:['ignore',out,out],windowsHide:true});
    const started=await new Promise(resolve=>{child.once('error',error=>resolve({ok:false,error}));child.once('spawn',()=>resolve({ok:true}));});
    if(started.ok)child.unref();else fs.writeSync(out,now().toISOString()+' It could not be started: '+started.error.message+'\n');
    return started;
  }catch(error){return {ok:false,error};}
  finally{if(out!==undefined)try{fs.closeSync(out);}catch{}}
}

// The step itself. root: the mission control; home: the Hermes home the wiring wrote to (from
// assistant.json when not given); hermes: the Hermes found, used when assistant.json names none for
// this home. The fingerprint is recorded once the gateway loads it or will: when a restart started, or
// when no gateway runs (one that starts later loads what is on disk). No record yet counts as a
// change, so the first update that carries this step restarts a chat that has run since before it.
export async function restartChatAfterWiring({root,home,hermes,platform=process.platform,env=process.env,spawnImpl=spawn,now=()=>new Date(),...look}={}){
  // The Windows setup updates Hermes and the notebook its own way, and this installer never runs there.
  if(platform==='win32')return {restarted:false,why:'windows'};
  root=path.resolve(root);
  const assistant=assistantOf(root);
  home=home||assistant?.home;
  if(!home)return {restarted:false,why:'no Hermes home'};
  home=path.resolve(home);
  if(assistant&&typeof assistant.home==='string'&&samePlace(assistant.home,home)&&isFile(assistant.executable))hermes=assistant.executable;
  hermes=hermes||'hermes';
  const state=path.join(root,'.godspeed','integrated-runtime'),file=path.join(state,RECORD),fingerprint=addonFingerprint(home);
  const keep=()=>{fs.mkdirSync(state,{recursive:true});atomic(file,JSON.stringify({home,fingerprint,at:now().toISOString()})+'\n');};
  const gateway=runningGateway(home,{platform,...look});
  if(!gateway){keep();return {restarted:false,why:'no gateway'};}
  let record=null;try{record=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
  if(record?.home===home&&record.fingerprint===fingerprint)return {restarted:false,why:'unchanged',pid:gateway.pid};
  if(!gateway.service)return {restarted:false,why:'not run by a service',pid:gateway.pid};
  const started=await startRestart({hermes,root,home,state,env,spawnImpl,gateway,now});
  if(!started.ok)return {restarted:false,why:'could not start',error:started.error,pid:gateway.pid};
  keep();
  return {restarted:true,pid:gateway.pid,service:gateway.service};
}

// node restart-gateway-after-wiring.mjs <mission control folder> <HERMES_HOME> <the hermes found>,
// after wire-assistant.mjs. It always ends with 0, and says at most one sentence.
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,home,hermes]=process.argv.slice(2);
  if(!root||!home)process.stderr.write('Usage: node restart-gateway-after-wiring.mjs <mission control folder> <HERMES_HOME> <hermes>\n');
  else try{
    const result=await restartChatAfterWiring({root,home,hermes});
    if(result.why==='could not start')process.stderr.write(WARNING(result.error?.message||'unknown error'));
  }catch(error){process.stderr.write(WARNING(error?.message||String(error)));}
  process.exit(0);
}
