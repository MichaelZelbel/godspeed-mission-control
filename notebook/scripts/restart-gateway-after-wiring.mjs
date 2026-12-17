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
// So after the wiring, when what the gateway of this Hermes home loads from Godspeed changed, the
// gateway is sent SIGUSR1: Hermes' own drain-aware restart (its systemd unit's reload, and what the
// chat guard, assistant-files/godspeed-chat-guard, sends itself). The gateway finishes the turns in
// progress and ends with code 75, and its service starts it again with the new add-ons. Sending it
// needs no root and no other program, and nothing waits for the drain. It is sent only to a gateway a
// service starts again: one started by hand would stay down. It is not a plugin, because a plugin's fix
// would itself load only after a restart.
//
// Until the same day's review the step started `hermes gateway restart` in the background and counted
// the add-ons as loaded once that command had started, so a restart Hermes refused (a system service
// and an installer that is not root, a user service without its session) was never tried again. Now
// the record names the gateway process that has not loaded them yet, and while that same process (the
// same number, started at the same time) still runs, the next update asks again and says so.
//
// The installer runs it after the new notebook answers, so the chat that starts again finds the
// notebook's tools. An update from inside the notebook's service (the Update now button, the automatic
// update) runs it in its last step instead (core/update.mjs, settle), once the new notebook answers
// there; its installer runs before the new notebook starts.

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
// What a person reads, one sentence each.
export const SAY={
 again:'The chat had not restarted since an earlier update changed its add-ons, so it was asked again; if this comes back after the next update, run: hermes gateway restart\n',
 noService:'The chat runs without a service that starts it again, so it was not restarted, and the updated add-ons load the next time it starts.\n',
 otherAccount:'The chat runs as another account, so this one may not be able to restart it; if the updated add-ons are missing, run "hermes gateway restart" as that account.\n',
 failed:reason=>`The chat could not be checked for updated add-ons (${reason}), so they load the next time it starts.\n`,
};

// Only folders, files and links count: anything else (a pipe, a device) is never opened, since reading
// a pipe would wait for ever and hold the installation up.
function hashFolder(hash,dir,below=''){
  let entries;
  try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch(error){hash.update((error.code==='ENOENT'?'missing':'unreadable')+'\0');return;}
  for(const entry of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    if(leftOut(entry.name,!below))continue;
    const file=path.join(dir,entry.name),name=below+entry.name;
    if(entry.isDirectory()){hash.update('folder\0'+name+'\0');hashFolder(hash,file,name+'/');}
    else if(entry.isSymbolicLink()){let target='';try{target=fs.readlinkSync(file);}catch{}hash.update('link\0'+name+'\0'+target+'\0');}
    else if(entry.isFile()){let content;try{content=fs.readFileSync(file);}catch{content=Buffer.from('unreadable');}hash.update('file\0'+name+'\0'+createHash('sha256').update(content).digest('hex')+'\0');}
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
// The systemd service that holds the process, from /proc/<pid>/cgroup: the last part of its cgroup's
// path when that is a .service unit, and whether a user's own systemd runs it (user@<uid>.service).
// A process in a terminal's session (session-4.scope) or in a part of a service (a/b) has none.
function systemdUnit(proc,pid){
  let text;try{text=fs.readFileSync(path.join(proc,String(pid),'cgroup'),'utf8');}catch{return null;}
  for(const line of text.split('\n')){
    const where=line.split(':').slice(2).join(':').trim(),unit=where.split('/').pop();
    if(unit.endsWith('.service'))return {unit,user:/\/user@\d+\.service\//.test(where)};
  }
  return null;
}
// Whether systemd starts the gateway again once it ends with Hermes' restart code, 75: the gateway must be
// the unit's main process (a gateway started from a shell inside some other service ends alone, and
// that service runs on without it), and the unit must restart on 75: RestartForceExitStatus names it,
// or Restart= is always, on-failure while 75 is not counted a success, or on-success while it is. Hermes' own units run the
// gateway as their main process with Restart=always and RestartForceExitStatus=75. A unit systemd
// cannot be asked about counts as one that does not. GODSPEED_SYSTEMCTL lets a test stand in for systemctl.
export function systemdRestarts({unit,user},pid,{env=process.env,run=spawnSync,uid=process.getuid?.()}={}){
  const runtime=user&&!env.XDG_RUNTIME_DIR&&uid!==undefined?{XDG_RUNTIME_DIR:'/run/user/'+uid}:{};
  const said=run(env.GODSPEED_SYSTEMCTL||'systemctl',[...(user?['--user']:[]),'show','-p','MainPID','-p','Restart','-p','RestartForceExitStatus','-p','SuccessExitStatus','--',unit],{encoding:'utf8',timeout:5000,env:{...env,...runtime}});
  if(said?.status!==0)return false;
  const value=name=>(new RegExp('^'+name+'=(.*)$','m').exec(said.stdout||'')?.[1]||'').trim(),names75=list=>/(^|\s)75(\s|$)/.test(list);
  if(Number(value('MainPID'))!==pid)return false;
  const restart=value('Restart'),success=names75(value('SuccessExitStatus'));
  return names75(value('RestartForceExitStatus'))||restart==='always'||restart==='on-failure'&&!success||restart==='on-success'&&success;
}
// On a Mac, the launchd job of Hermes' gateway (ai.hermes.gateway or ai.hermes.gateway-<profile>, with
// its plist in ~/Library/LaunchAgents) whose process this is, when launchd starts it again after it
// ends (KeepAlive true, as Hermes writes it, or SuccessfulExit false). GODSPEED_LAUNCHCTL and
// GODSPEED_LAUNCH_AGENTS let a test stand in for launchd, as in install-native-notebook.sh.
export function launchdJob(pid,{env=process.env,run=spawnSync,uid=process.getuid?.()}={}){
  const agents=env.GODSPEED_LAUNCH_AGENTS||path.join(os.homedir(),'Library','LaunchAgents');
  let labels=[];try{labels=fs.readdirSync(agents).filter(name=>/^ai\.hermes\.gateway(?:-[^/]+)?\.plist$/.test(name)).map(name=>name.slice(0,-'.plist'.length));}catch{}
  for(const label of labels){
    let plist='';try{plist=fs.readFileSync(path.join(agents,label+'.plist'),'utf8');}catch{}
    if(!/<key>KeepAlive<\/key>\s*(?:<true\/>|<dict>[\s\S]*?<key>SuccessfulExit<\/key>\s*<false\/>)/.test(plist))continue;
    for(const domain of ['gui/'+uid,'user/'+uid]){
      const said=run(env.GODSPEED_LAUNCHCTL||'launchctl',['print',domain+'/'+label],{encoding:'utf8',timeout:5000});
      if(said?.status===0&&new RegExp('^\\s*pid = '+pid+'\\s*$','m').test(said.stdout||''))return label;
    }
  }
  return null;
}

// THE GATEWAY THAT RUNS FOR THIS HERMES HOME, as the gateway records itself in HERMES_HOME/gateway.pid
// ({"pid","kind":"hermes-gateway","start_time","hermes_home",...}), or null: a record naming another
// home, a process that is gone, or a number now used by another process is no gateway of this home.
// startTime tells this process from a later one given the same number. `service` names the service that
// starts it again after Hermes' restart, and is null when none would: a gateway started by hand, or a
// unit that does not restart it. `scope` says which service manager: 'system' or 'user' (systemd's,
// for the whole computer or one account) or 'launchd'. GODSPEED_PROC lets a test stand in for /proc.
export function runningGateway(home,{platform=process.platform,proc=process.env.GODSPEED_PROC||'/proc',isAlive=alive,restarts=systemdRestarts,launchd=launchdJob}={}){
  let record;try{record=JSON.parse(fs.readFileSync(path.join(home,'gateway.pid'),'utf8'));}catch{return null;}
  if(typeof record==='number')record={pid:record};
  if(!record||typeof record!=='object')return null;
  const pid=record.pid,recorded=Number.isFinite(Number(record.start_time))&&record.start_time!==null?Number(record.start_time):null;
  if(!Number.isInteger(pid)||pid<=1||'kind' in record&&record.kind!=='hermes-gateway')return null;
  if(typeof record.hermes_home==='string'&&record.hermes_home.trim()&&!samePlace(record.hermes_home,home))return null;
  if(!isAlive(pid))return null;
  if(platform==='linux'){
    const started=startTicks(proc,pid);
    if(recorded!==null&&started!==null&&recorded!==started)return null;
    const unit=systemdUnit(proc,pid),comesBack=!!unit&&restarts(unit,pid);
    return {pid,startTime:recorded??started,service:comesBack?unit.unit:null,scope:comesBack?(unit.user?'user':'system'):null};
  }
  const job=platform==='darwin'?launchd(pid):null;
  return {pid,startTime:recorded,service:job,scope:job?'launchd':null};
}

// The Hermes the notebook uses (.godspeed/assistant.json, choose-assistant.mjs): the one checked to load
// for this account, which can be another than the first `hermes` on the PATH.
function assistantOf(root){
  try{const descriptor=JSON.parse(fs.readFileSync(path.join(root,'.godspeed','assistant.json'),'utf8').replace(/^﻿/,''));return descriptor?.verified&&typeof descriptor.executable==='string'?descriptor:null;}catch{return null;}
}
const isFile=file=>{try{return fs.statSync(file).isFile();}catch{return false;}};
function note(state,line){
  try{const log=path.join(state,LOG);fs.mkdirSync(state,{recursive:true});try{if(fs.statSync(log).size>LOG_LIMIT)fs.truncateSync(log,0);}catch{}fs.appendFileSync(log,line+'\n');}catch{}
}

// Where the signal cannot be sent (the gateway runs as another account), Hermes' own command is tried in
// a session of its own, as hermes-update.mjs runs Hermes: the assistant's environment, from the mission
// control's folder. It may wait half an hour for the chat's turns, so nothing waits for it. Only for a
// gateway systemd runs for the whole computer: there Hermes asks systemd, and without root it refuses
// and says so in the log. A service of another account is one Hermes cannot see from this one, and
// then it would stop the gateway and run one itself, inside this background process.
async function startHermesRestart({hermes,root,home,state,env,spawnImpl,now}){
  let out;
  try{
    out=fs.openSync(path.join(state,LOG),'a');
    const child=spawnImpl(hermes,['gateway','restart'],{cwd:root,env:scrubGitEnvironment(assistantEnvironment({home,workspace:root,env})),detached:true,stdio:['ignore',out,out],windowsHide:true});
    const started=await new Promise(resolve=>{child.once('error',error=>resolve({ok:false,error}));child.once('spawn',()=>resolve({ok:true}));});
    if(started.ok)child.unref();else fs.writeSync(out,now().toISOString()+' '+hermes+' could not be started: '+started.error.message+'\n');
    return started;
  }catch(error){return {ok:false,error};}
  finally{if(out!==undefined)try{fs.closeSync(out);}catch{}}
}

// The step itself. root: the mission control; home: the Hermes home the wiring wrote to (from
// assistant.json when not given); hermes: the Hermes found, for the case the signal cannot be sent.
// The record holds the fingerprint and the gateway process that has not loaded it yet (none when no
// gateway ran: one that starts later loads what is on disk). No record yet counts as a change, so the
// first update that carries this step restarts a chat that has run since before it.
export async function restartChatAfterWiring({root,home,hermes,platform=process.platform,env=process.env,spawnImpl=spawn,signal=(pid,name)=>process.kill(pid,name),say=text=>process.stderr.write(text),now=()=>new Date(),...look}={}){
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
  const keep=waiting=>{fs.mkdirSync(state,{recursive:true});atomic(file,JSON.stringify({home,fingerprint,...(waiting?{pid:waiting.pid,startTime:waiting.startTime??null}:{}),at:now().toISOString()})+'\n');};
  const gateway=runningGateway(home,{platform,...look});
  if(!gateway){keep(null);return {restarted:false,why:'no gateway'};}
  let record=null;try{record=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
  const ours=record?.home===home;
  // The process the last run asked to restart, or found it could not, still runs: it has not loaded them.
  const waiting=ours&&record.pid===gateway.pid&&(record.startTime??null)===(gateway.startTime??null);
  if(ours&&record.fingerprint===fingerprint&&!waiting)return {restarted:false,why:'unchanged',pid:gateway.pid};
  const at=now().toISOString(),what='the chat ('+(gateway.service||'no service')+', process '+gateway.pid+')';
  if(!gateway.service){
    keep(gateway);note(state,at+' The add-ons changed, but '+what+' runs without a service that starts it again, so it was not restarted.');say(SAY.noService);
    return {restarted:false,why:'not run by a service',pid:gateway.pid};
  }
  try{signal(gateway.pid,'SIGUSR1');}
  catch(error){
    // Ended just now: its service starts a new one, which loads what is on disk.
    if(error?.code==='ESRCH'){keep(null);return {restarted:false,why:'no gateway'};}
    const fallback=gateway.scope==='system';
    note(state,at+' The add-ons changed, but '+what+' could not be sent the restart signal ('+(error?.message||error)+')'+(fallback?', so '+hermes+' gateway restart was tried.':'.'));
    const started=fallback?await startHermesRestart({hermes,root,home,state,env,spawnImpl,now}):{ok:false};
    keep(gateway);say(SAY.otherAccount);
    return {restarted:false,why:'another account',pid:gateway.pid,fallback:started.ok};
  }
  keep(gateway);note(state,at+' The add-ons changed, so '+what+' was sent SIGUSR1 to restart'+(waiting?' again':'')+'.');
  if(waiting)say(SAY.again);
  return {restarted:true,again:waiting,pid:gateway.pid,service:gateway.service};
}

// node restart-gateway-after-wiring.mjs <mission control folder> <HERMES_HOME> <the hermes found>,
// after wire-assistant.mjs. It always ends with 0, and says at most one sentence.
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [root,home,hermes]=process.argv.slice(2);
  if(!root||!home)process.stderr.write('Usage: node restart-gateway-after-wiring.mjs <mission control folder> <HERMES_HOME> <hermes>\n');
  else try{await restartChatAfterWiring({root,home,hermes});}
  catch(error){process.stderr.write(SAY.failed(error?.message||String(error)));}
  process.exit(0);
}
