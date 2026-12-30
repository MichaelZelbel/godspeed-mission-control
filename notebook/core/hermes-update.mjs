import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {answersTo,atomic} from './records/store.mjs';
import {runChild} from './child-process.mjs';
import {assistantEnvironment,scrubGitEnvironment} from './assistant-files.mjs';
import {hermesPython,scrubCredentials} from './runtime.mjs';
import {aiProbe} from './connection-check.mjs';
import {GODSPEED_PLUGINS,enabledGodspeedPlugins} from './godspeed-plugins.mjs';
import {disabledPlugins} from './hermes-config.mjs';
import {connectRoutineAI,hermesSettingsFor,readRecord} from './routine-ai.mjs';
import {readSavedProvider} from './saved-provider.mjs';
import {now as clockNow} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

export const UPDATE_FILE='hermes-update.json';
const DAY=24*60*60*1000,WAIT=7*DAY,RETRY=30*DAY,UPDATE_LIMIT=40*60*1000,RELEASE_LIMIT=120000;
export const UPDATE_TRANSACTION_LIMIT=5*UPDATE_LIMIT+10*60*1000;
const versionOf=value=>{const found=/(?:^|[^0-9])(\d+)\.(\d+)\.(\d+)(?:$|[^0-9])/.exec(String(value||''));return found?[+found[1],+found[2],+found[3]].join('.'):null;};
const compare=(a,b)=>a.split('.').map(Number).reduce((result,n,index)=>result||n-b.split('.').map(Number)[index],0);
const errorText=result=>[result?.stderr,result?.stdout,result?.error?.message].filter(Boolean).join('\n');
const failure=({step,result})=>({step,output:scrubCredentials(errorText(result)).trim().slice(-2000)});
const backupName=file=>/^godspeed-pre-update-[0-9a-f-]+\.zip$/.test(file);
const dayIn=(moment,timezone)=>{const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:timezone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(moment).filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));return `${parts.year}-${parts.month}-${parts.day}`;};
const HERMES_REPOSITORY={owner:'NousResearch',name:'hermes-agent'};
export const HERMES_HTTPS_ORIGIN=`https://github.com/${HERMES_REPOSITORY.owner}/${HERMES_REPOSITORY.name}.git`;
export const HERMES_RELEASES_URL=`https://api.github.com/repos/${HERMES_REPOSITORY.owner}/${HERMES_REPOSITORY.name}/releases?per_page=100`;
export const SCENARIO_HERMES_RELEASES_PATH='/releases';
export const scenarioHermesReleaseUrl=port=>`http://127.0.0.1:${port}${SCENARIO_HERMES_RELEASES_PATH}`;
const scenarioHermesReleaseUrlPattern=new RegExp(`^http://127\\.0\\.0\\.1:\\d+${SCENARIO_HERMES_RELEASES_PATH}$`);
export const isScenarioHermesReleaseUrl=value=>scenarioHermesReleaseUrlPattern.test(value||'');
const hermesRepositoryPath=`${HERMES_REPOSITORY.owner}/${HERMES_REPOSITORY.name}`.toLowerCase();
export const officialHermesRemote=value=>['https://github.com/','git@github.com:','ssh://git@github.com/'].some(prefix=>String(value||'').trim().replace(/\/+$/,'').replace(/\.git$/i,'').toLowerCase()===prefix+hermesRepositoryPath);

export const FOREIGN_CHECKOUT_REASON='This Hermes checkout belongs to another user.';
// Godspeed can neither update nor repair a Hermes copy another account owns (git refuses it, and its
// dependency sync needs that account). The updater skips such a copy and the chat check reports it.
export function foreignCheckout(source,getuid=()=>process.getuid?.()){
 const uid=getuid?.();if(uid===undefined||!source)return false;
 try{return fs.statSync(source).uid!==uid;}catch{return false;}
}

const STATE_UNREADABLE='Godspeed could not read the Hermes update state.';
const PUBLICATION_FAILED='Godspeed could not save the dashboard bell and repair item.';
class UpdateStateError extends Error {
 constructor(){super(STATE_UNREADABLE);}
}

// One rule for a rollback follow-up waiting to be saved, used when it is written and when it is read back.
const validPending=(version,notice)=>/^\d+\.\d+\.\d+$/.test(version)&&objectRecord(notice)&&typeof notice.step==='string'&&(notice.output===null||typeof notice.output==='string');

export function readHermesUpdate(store){
 let text;
 try{text=readRegularFile(path.join(store.state,UPDATE_FILE));}
 catch(error){if(error.code==='ENOENT')return {};throw new UpdateStateError();}
 try{
  const state=JSON.parse(text);
  if(!objectRecord(state))throw new UpdateStateError();
  const pending=state.pendingNotices;
  if(pending!==undefined&&(!objectRecord(pending)||Object.entries(pending).some(([version,notice])=>!validPending(version,notice))))throw new UpdateStateError();
  return state;
 }catch{throw new UpdateStateError();}
}

export function updateStatus(store){
 let state;
 try{state=readHermesUpdate(store);}
 catch(error){if(!(error instanceof UpdateStateError))throw error;return {enabled:false,reason:STATE_UNREADABLE,last:null};}
 const last=state.last;
 const reason=Object.keys(state.pendingNotices||{}).length?PUBLICATION_FAILED:state.reason||last?.reason||null;
 return {enabled:state.enabled!==false,reason,last:last?{at:last.at,result:last.result,version:last.version,reason:last.reason}:null};
}

const settingsState=state=>typeof state.enabled==='boolean'?{enabled:state.enabled}:{};
const transactionState=state=>{const {enabled,...transaction}=state;return transaction;};

// GitHub's release record, rather than a local tag timestamp, is the authority
// for when a stable Hermes release became available to an installation. Hermes' list still holds old
// releases named by date (v2026.9.24); a first number of four digits or more is a date, never a newer version (Hermes' own stable-tag rule).
export function releaseCandidates(releases){
 if(!Array.isArray(releases))throw Error('Hermes releases did not return a release list.');
 return releases.map(release=>({tag:release?.tag_name,version:/^v?((?!\d{4,}\.)\d+\.\d+\.\d+)$/.exec(release?.tag_name||'')?.[1],at:Date.parse(release?.published_at),prerelease:release?.prerelease===true||release?.draft===true}))
  .filter(release=>release.version&&!release.prerelease&&Number.isFinite(release.at));
}

export const readTestedTag=()=>{try{return JSON.parse(fs.readFileSync(new URL('./hermes-tested.json',import.meta.url),'utf8')).tag||null;}catch{return null;}};
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
// The update goes to the newest stable release, as `hermes update` does. It is taken once the first stable
// release newer than the installed one is a week old and the newest one is a day old. A newer main version
// (the first number) is taken only when Godspeed was tested with it (hermes-tested.json).
export function releaseDecision(releases,installed,now=Date.now(),failed={},tested=readTestedTag()){
 const current=versionOf(installed);if(!current)return {reason:'Hermes did not report its installed version.'};
 const newer=releaseCandidates(releases).filter(item=>!item.prerelease&&compare(item.version,current)>0).sort((a,b)=>compare(a.version,b.version));
 if(!newer.length)return {reason:'Hermes is up to date.'};
 const first=newer[0],newest=newer[newer.length-1],major=Number(newest.version.split('.')[0]),testedMajor=versionOf(tested)?Number(versionOf(tested).split('.')[0]):Number(current.split('.')[0]);
 if(major>Math.max(testedMajor,Number(current.split('.')[0])))return {reason:'Hermes '+major+'.0 waits until Godspeed has been tested with it.'};
 if(now-first.at<WAIT){const days=Math.ceil((WAIT-(now-first.at))/DAY);return {reason:'Hermes '+first.version+' is not a week old yet; the update is taken in about '+plural(days,'day')+'.'};}
 if(now-newest.at<DAY)return {reason:'Hermes '+newest.version+' came out less than a day ago; it is taken tomorrow at 04:15.'};
 if(failed[newest.version]&&now-Date.parse(failed[newest.version])<RETRY){const days=Math.ceil((RETRY-(now-Date.parse(failed[newest.version])))/DAY);return {reason:'Hermes '+newest.version+' did not work here; it is tried again in about '+plural(days,'day')+'.'};}
 return {target:newest};
}

// (9 December 2026): An update that died half way (a reboot, out of memory, a power cut, Godspeed restarted
// by "Update now") left its lock behind for ever, so every later update said "already running" and the
// daily chat check stayed away too. The lock holds its owner's process number: it counts only while that
// process is alive (EPERM means alive but not ours). A lock with no number is believed for as long as the
// longest update can take, which also covers the instant between creating the file and writing the number.
export const updateLockLive=(lock,now=Date.now())=>{
 let text,stat;try{text=fs.readFileSync(lock,'utf8');stat=fs.statSync(lock);}catch{return false;}
 const pid=/^\d+$/.test(text.trim())?Number(text.trim()):0;
 // Older than the longest update can take, it is stale whatever number it holds: after a reboot that
 // number can belong to some other process.
 if(now-stat.mtimeMs>UPDATE_TRANSACTION_LIMIT)return false;
 if(!pid)return true;
 try{process.kill(pid,0);return true;}catch(error){return error?.code==='EPERM';}
};

export const eligibleRelease=(releases,installed,now,failed,tested)=>releaseDecision(releases,installed,now,failed,tested).target||null;

const HOUR=60*60*1000,DUE_WAIT_NIGHTS=7,SOON='A scheduled job runs soon; the update waits for tomorrow at 04:15.';
const objectRecord=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function schedulerInstant(value){
 const match=typeof value==='string'&&/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(\.\d{1,6})?(Z|[+-]\d{2}:[0-5]\d)$/.exec(value);
 if(!match)throw Error('Missing or invalid scheduler timestamp');
 const [,date,hour,minute,second,fraction,offset]=match;
 const midnight=new Date(date);
 const whole=Date.parse(`${date}T${hour}:${minute}:${second}${offset}`);
 if(!Number.isFinite(whole)||midnight.toISOString().slice(0,10)!==date)throw Error('Invalid scheduler timestamp');
 // Hermes writes microseconds, which Date.parse truncates at the cutoff.
 return whole+Number(fraction||0)*1000;
}

function readRegularFile(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK);
 try{
  if(!fs.fstatSync(fd).isFile())throw Error('Expected a regular file');
  return fs.readFileSync(fd,'utf8');
 }finally{fs.closeSync(fd);}
}

function scheduledAgents(file){
 const data=JSON.parse(readRegularFile(file));
 const jobs=Array.isArray(data)?data:data?.jobs;
 if(!Array.isArray(jobs)&&!objectRecord(jobs))throw Error('Invalid jobs list');
 const entries=Array.isArray(jobs)?jobs.map(job=>[null,job]):Object.entries(jobs);
 const active=new Set(),upcoming=[];
 for(const [key,job] of entries){
  if(!objectRecord(job))throw Error('Invalid job');
  const {enabled,no_agent,state,paused_at,script}=job;
  const id=job.id==null||job.id===''?key:job.id;
  if(typeof id!=='string'||!id.trim()||
    [enabled,no_agent].some(value=>value!==undefined&&typeof value!=='boolean')||
    [state,paused_at,script].some(value=>value!=null&&typeof value!=='string'))throw Error('Invalid job fields');
  if(enabled===false||no_agent===true||state?.trim()==='paused'||paused_at)continue;
  active.add(id);
  if(script||state==='completed')continue;
  const kind=job.schedule?.kind,recurring=kind==='cron'||kind==='interval';
  if(!recurring&&kind!=='once'&&(job.schedule!=null||state==='error'||job.pending_slot!=null)){
   throw Error('Invalid job schedule kind');
  }
  if(state==='error'&&kind==='once')continue;
  upcoming.push(schedulerInstant(job.next_run_at));
  if(recurring&&job.pending_slot!=null)upcoming.push(schedulerInstant(job.pending_slot.scheduled_at));
 }
 return {active,upcoming};
}

// What the scheduler says right before the gateway stops: a job running, a job due within the hour, or neither.
function scheduledUpdate(home,now){
 try{
  const cron=path.join(home,'cron');
  const {active,upcoming}=scheduledAgents(path.join(cron,'jobs.json'));
  const ledger=path.join(cron,'executions.db');
  if(!fs.statSync(ledger).isFile())throw Error('Execution ledger is not a regular file');
  // SQLite also opens the journal and WAL sidecars itself.
  for(const suffix of ['-journal','-wal','-shm']){
   const sidecar=fs.statSync(ledger+suffix,{throwIfNoEntry:false});
   if(sidecar&&!sidecar.isFile())throw Error('Execution ledger sidecar is not a regular file');
  }
  const db=new DatabaseSync(ledger,{readOnly:true});
  try{
   const claims=db.prepare("SELECT job_id, claimed_at FROM executions WHERE status IN ('claimed', 'running')").all();
   if(claims.some(row=>typeof row.job_id!=='string'||!row.job_id.trim()))throw Error('Invalid execution job ID');
   const claimed=claims.filter(row=>active.has(row.job_id)).map(row=>schedulerInstant(row.claimed_at));
   const at=now().getTime();
   return {running:claimed.some(claim=>claim>at-4*HOUR),due:upcoming.some(due=>due<=at+HOUR)};
  }finally{db.close();}
 }catch{return {unreadable:true};}
}

function attentionRecord(store,type,baseId,kind,version){
 const prefix=(type==='work_items'?'hermes-update-repair':kind)+'-'+version+'-';
 const records=store.list(type,{removed:true});
 const live=records.filter(record=>!record.removed_at);
 const existing=live.find(record=>String(record.uid).startsWith(prefix))||live.find(record=>
  record.kind===kind&&(record.metadata?.hermes_update_version===version||type==='notifications'&&answersTo(record,baseId))
 );
 if(existing)return {id:existing.id,existing};
 let id=baseId;
 for(let suffix=2;records.some(record=>answersTo(record,id));suffix++)id=baseId+'-'+suffix;
 return {id,uid:prefix+randomUUID()};
}

export class HermesUpdate{
 constructor({store,descriptor,ask,run=runChild,now=clockNow,platform=process.platform,getuid=()=>process.getuid?.(),isDocker=()=>false,fetcher=globalThis.fetch,lifecycle=null,releaseLimit=RELEASE_LIMIT,releaseUrl=HERMES_RELEASES_URL,tested=readTestedTag}={}){Object.assign(this,{store,descriptor,ask,run,now,platform,getuid,isDocker,fetcher,lifecycle,releaseLimit,releaseUrl,tested});this.running=null;}
 state(){return readHermesUpdate(this.store);}
 save(next){atomic(path.join(this.store.state,UPDATE_FILE),JSON.stringify(next,null,2)+'\n');return next;}
 setEnabled(enabled){return this.save({...transactionState(this.state()),enabled});}
 commit(change){const state=this.state();return this.save({...change(transactionState(state)),...settingsState(state)});}
 environment(){return scrubGitEnvironment(assistantEnvironment({home:this.descriptor?.home,workspace:this.store.root}));}
 async command(executable,args,{cwd,timeoutMs=120000,env=this.environment()}={}){
  try{return await this.run(executable,args,{cwd:cwd||this.store.root,timeoutMs,maxBytes:1024*1024,windowsHide:true,shell:false,env})||{code:0,stdout:'',stderr:''};}
  catch(error){return {code:typeof error?.code==='number'?error.code:1,stdout:error?.stdout||'',stderr:error?.stderr||'',error};}
 }
 async git(args,cwd){return this.command('git',args,{cwd});}
 // When the checkout last moved (installed, or updated by anyone), from git's own log of HEAD; null when git cannot say.
 async movedAt(source){const result=await this.git(['log','-g','-1','--date=unix','--format=%gd','HEAD'],source),seconds=result.code===0?/@\{(\d+)\}/.exec(result.stdout)?.[1]:null;return seconds?new Date(Number(seconds)*1000):null;}
 async eligibility(){
  if(this.platform==='win32')return {reason:'Windows updates are managed by its installer.'};
  const executable=this.descriptor?.executable,sourceRaw=this.descriptor?.sourceRoot||hermesPython({executable,home:this.descriptor?.home}).source,source=sourceRaw&&path.resolve(sourceRaw);
  if(this.isDocker()||path.resolve(executable||'.').startsWith('/opt/hermes/'))return {reason:'This Hermes installation is managed by Docker.'};
  if(!this.descriptor?.verified||!path.isAbsolute(executable||'')||!source||!fs.existsSync(source))return {reason:'This assistant installation is not a recorded native Hermes checkout.'};
  try{fs.statSync(source);}catch{return {reason:'The recorded Hermes source cannot be read.'};}
  if(foreignCheckout(source,this.getuid))return {reason:FOREIGN_CHECKOUT_REASON};
  const inside=await this.git(['rev-parse','--is-inside-work-tree'],source);if(inside.code!==0||inside.stdout.trim()!=='true')return {reason:'The recorded Hermes source is not a Git checkout.'};
  const dirty=await this.git(['status','--porcelain'],source);if(dirty.code!==0)return {reason:'The Hermes checkout could not be checked.'};
  // The two reasons a crashed update can leave behind still name the program and the checkout: a run that finds the lock of a dead update uses them to start the gateway again, never to update.
  if(dirty.stdout.trim())return {reason:'The Hermes checkout has uncommitted changes.',executable,source,recoverable:true};
  const head=await this.git(['rev-parse','HEAD'],source);if(head.code!==0)return {reason:'The Hermes checkout has no recoverable commit.',executable,source,recoverable:true};
  const origin=await this.git(['remote','get-url','--all','origin'],source),urls=origin.stdout.trim().split(/\r?\n/).filter(Boolean);if(origin.code!==0||urls.length!==1||!officialHermesRemote(urls[0]))return {reason:"This Hermes checkout's origin is not the official Hermes repository."};
  return {source,head:head.stdout.trim(),executable};
 }
 async releaseValue(value,abort){
  let timeout;try{return await Promise.race([value,new Promise((resolve,reject)=>{timeout=setTimeout(()=>{abort.abort();reject(Error('Hermes release discovery timed out.'));},this.releaseLimit);})]);}finally{clearTimeout(timeout);}
 }
 async releases(){
  const abort=new AbortController();
  try{
   const response=await this.releaseValue(this.fetcher(this.releaseUrl,{headers:{Accept:'application/vnd.github+json','User-Agent':'godspeed-mission-control'},signal:abort.signal}),abort);
   if(!response?.ok)throw Object.assign(Error('Hermes releases request failed ('+(response?.status||'unknown')+').'),{stderr:await this.releaseValue(response?.text?.()||'',abort),code:response?.status||1});
   return {releases:await this.releaseValue(response.json(),abort)};
  }catch(error){return {error};}finally{abort.abort();}
 }
 plugins(){try{return enabledGodspeedPlugins(disabledPlugins(fs.readFileSync(path.join(this.descriptor.home,'config.yaml'),'utf8')));}catch{return GODSPEED_PLUGINS;}}
 async validate({expect,ai=true}={}){
  const version=await this.command(this.descriptor.executable,['--version']);if(version.code!==0||!versionOf(version.stdout)||expect&&versionOf(version.stdout)!==expect)return {ok:false,...failure({step:'program version',result:version})};
  const cron=await this.command(this.descriptor.executable,['cron','list']);if(cron.code!==0)return {ok:false,...failure({step:'Hermes cron',result:cron})};
  for(const plugin of this.plugins()){const result=await this.command(this.descriptor.executable,['plugins','doctor',path.join(this.descriptor.home,'plugins',plugin),'--ci']);if(result.code!==0)return {ok:false,...failure({step:'Godspeed plugin '+plugin,result})};}
  const gateway=await this.command(this.descriptor.executable,['gateway','status']);if(gateway.code!==0)return {ok:false,...failure({step:'chat gateway',result:gateway})};
  if(ai&&this.ask){const result=await aiProbe({store:this.store,home:this.descriptor.home,hermes:this.descriptor.executable,hermesSource:this.descriptor.sourceRoot,ask:this.ask})();if(result.set_up&&!result.ok&&result.kind!=='sign-in')return {ok:false,step:'AI probe',output:''};}
  return {ok:true,version:versionOf(version.stdout)};
 }
 notice({version,step,rollback}){
  const id='hermes-update-'+version;
  this.store.transaction(store=>{
   const kind=rollback?'hermes-update-rolled-back':'hermes-update-reinstall';
   const bell=attentionRecord(store,'notifications',id,kind,version);
   store.commit([store.prepare('notifications',{
    id:bell.id,uid:bell.uid,status:'pending',is_read:false,kind,
    title:rollback?'A Hermes update was undone':'A Hermes update may not have recovered',
    body:rollback?`Hermes ${version} did not pass its ${step} check, so Godspeed put the earlier version back.`:
     `Hermes ${version} did not pass its ${step} check and could not be put back. Run the Hermes installer again.`,
    link:'/dashboard/settings#assistant-update'
   },bell.existing)]);
   if(!rollback)return;
   const repair=attentionRecord(store,'work_items','repair-'+id,'repair',version);
   if(repair.existing)store.guardRecord(repair.existing);
   else store.save('work_items',{
    id:repair.id,uid:repair.uid,kind:'repair',state:'needs_review',title:`Review the failed Hermes ${version} update`,
    error:`Hermes ${version} did not pass its ${step} check.`,check:'A later Hermes update passes validation.',
    allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3
   });
  });
 }
 // Both bells close once Hermes is healthy: a person who ran the installer again clears the reinstall one too, or every later night would end in "checked" and never try an update.
 settleRestoredUpdates(){for(const bell of this.store.list('notifications').filter(entry=>(entry.kind==='hermes-update-rolled-back'||entry.kind==='hermes-update-reinstall')&&entry.status==='pending'))this.store.save('notifications',{id:bell.id,status:'resolved',resolved_at:this.now().toISOString()});}
 backupFile(){return path.join(this.descriptor.home,'backups','godspeed-pre-update-'+randomUUID()+'.zip');}
 async backup(){
  const file=this.backupFile();fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const result=await this.command(this.descriptor.executable,['backup','--output',file,'--keep','0'],{timeoutMs:UPDATE_LIMIT});
  return result.code===0&&fs.existsSync(file)?{file}:{error:failure({step:'pre-update backup',result})};
 }
 removeOlderBackup(old,file){
  if(!old||old===file||path.dirname(old)!==path.join(this.descriptor.home,'backups')||!backupName(path.basename(old)))return;
  try{fs.unlinkSync(old);}catch{}
 }
 // The backup holds the AI of the day it was made. A model saved in Settings since then is the
 // person's current choice: after the import it is written into the profile again, under the same
 // lock Settings takes, so Settings and the assistant go on using the same AI. What goes wrong here is
 // said in the log and never stops the way back: an assistant with yesterday's AI answers, a stopped one not.
 keepChosenAI(){
  try{
   const state=this.store.state,saved=readSavedProvider(path.join(state,'provider.json')),connected=readRecord(state).connected;
   if(!saved||!connected)return;
   const want=hermesSettingsFor(saved);
   if(connected.provider!==want.provider||connected.model!==want.model)return;
   connectRoutineAI({home:this.descriptor.home,state,config:saved});
  }catch(error){console.error('Godspeed Mission Control: the AI chosen in Settings could not be put back after the Hermes update was undone:',error.message);}
 }
 async rollback(eligible,head,backup){
  const stop=await this.command(eligible.executable,['gateway','stop'],{cwd:eligible.source});if(stop.code!==0)return false;
  const reset=await this.git(['reset','--hard',head],eligible.source);if(reset.code!==0)return false;
  const restored=await this.command(eligible.executable,['import',backup,'--force'],{cwd:eligible.source,timeoutMs:UPDATE_LIMIT});if(restored.code!==0)return false;
  this.keepChosenAI();
  const dependencies=await this.command(eligible.executable,['pm','install'],{cwd:eligible.source,timeoutMs:UPDATE_LIMIT});if(dependencies.code!==0)return false;
  const restart=await this.command(eligible.executable,['gateway','restart'],{cwd:eligible.source,timeoutMs:120000});return restart.code===0;
 }
 async applyRelease(eligible){
  const result=await this.command(eligible.executable,['update','--no-backup','--yes'],{cwd:eligible.source,timeoutMs:UPDATE_LIMIT});return result.code===0?{ok:true}:{ok:false,...failure({step:'Hermes update',result})};
 }
 async runNow({timezone}={}){
  if(this.running)return {result:'skipped',reason:'A Hermes update is already running.'};
  let state;
  try{state=this.state();}catch(error){if(!(error instanceof UpdateStateError))throw error;return {result:'failed',reason:STATE_UNREADABLE};}
  // The lock of an update that died may have left the gateway stopped, so a run that finds one goes on to check it, switched off or not.
  const updateLock=path.join(this.store.state,'hermes-update.lock'),deadLock=fs.existsSync(updateLock)&&!updateLockLive(updateLock,this.now().getTime());
  if(state.enabled===false&&!Object.keys(state.pendingNotices||{}).length&&!deadLock)return {result:'skipped',reason:'Keeping the assistant up to date is switched off.'};
  if(fs.existsSync(path.join(this.store.state,'workspace.lock')))return {result:'skipped',reason:'Another Godspeed process is using this workspace.'};
  const release=this.lifecycle?.acquire('assistant update');if(this.lifecycle&&!release)return {result:'skipped',reason:'Godspeed is still handling a chat or routine.'};
  const lock=path.join(this.store.state,'hermes-update.lock');let fd;
  let interrupted=false;
  try{fd=fs.openSync(lock,'wx');fs.writeFileSync(fd,String(process.pid));}catch{
   // The lock is taken over only when its owner is gone. Removing it and trying 'wx' once more means two
   // processes finding the same dead lock cannot both win: the second one's 'wx' fails and it skips.
   try{
    if(updateLockLive(lock,this.now().getTime()))throw Error('live');
    fs.unlinkSync(lock);fd=fs.openSync(lock,'wx');fs.writeFileSync(fd,String(process.pid));interrupted=true;
   }catch{release?.();return {result:'skipped',reason:'A Hermes update is already running.'};}
  }
  this.running=this.runTransaction({interrupted,timezone}).catch(error=>{
   if(error instanceof UpdateStateError)return {result:'failed',reason:STATE_UNREADABLE};
   return this.record({result:'failed',reason:'Hermes update could not finish.',detail:scrubCredentials(errorText({error})).trim().slice(-2000)});
  });
  try{return await this.running;}finally{this.running=null;try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(lock);}catch{}release?.();}
 }
 async tick(timezone){
  const now=this.now(),parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:timezone||'UTC',hour:'2-digit',minute:'2-digit',year:'numeric',month:'2-digit',day:'2-digit',hourCycle:'h23'}).formatToParts(now).filter(part=>part.type!=='literal').map(part=>[part.type,part.value])),day=`${parts.year}-${parts.month}-${parts.day}`;
  if(parts.hour<'04'||parts.hour==='04'&&parts.minute<'15')return null;
  try{
   if(this.state().last?.day===day)return null;
   const result=await this.runNow({timezone});
   if(result?.reason===STATE_UNREADABLE)return result;
   this.commit(state=>{
    const last=state.last||{at:now.toISOString(),result:result?.result||'skipped',reason:result?.reason||null,output:null};
    return {...state,last:{...last,day}};
   });
   return result;
  }catch(error){if(!(error instanceof UpdateStateError))throw error;return {result:'failed',reason:STATE_UNREADABLE};}
 }
 publishRollbackNotice(version,notice){
  try{this.notice({version,step:notice.step,rollback:true});}
  catch(error){return failure({step:'rollback records',result:{error}}).output;}
  // The records are saved; if marking them done fails, the entry stays and the next check saves nothing twice.
  try{
   this.commit(state=>{
    const pendingNotices={...state.pendingNotices};
    delete pendingNotices[version];
    const last=state.last?.result==='rolled-back'&&state.last.at===state.failed?.[version]
     ?{...state.last,reason:notice.step,output:notice.output}:state.last;
    return {...state,pendingNotices,last};
   });
  }catch(error){return failure({step:'rollback records',result:{error}}).output;}
  return null;
 }
 async runTransaction({interrupted=false,timezone}={}){
  const state=this.state(),pending=Object.entries(state.pendingNotices||{});
  if(pending.length){
   const refusals=pending.map(([version,notice])=>this.publishRollbackNotice(version,notice));
   if(!interrupted&&refusals.every(error=>error===null))return this.state().last;
  }
  if(state.enabled===false&&!interrupted)return {result:'skipped',reason:'Keeping the assistant up to date is switched off.'};
  const eligible=await this.eligibility();if(eligible.reason&&!(interrupted&&eligible.recoverable))return this.record({result:'skipped',reason:eligible.reason});
  const before=await this.command(eligible.executable,['--version']);const installed=versionOf(before.stdout);if(before.code!==0||!installed)return this.record({result:'skipped',reason:'Hermes did not report its installed version.'});
  if(interrupted){
   // The earlier run may have died with the chat gateway stopped: check Hermes, start the gateway again if
   // that is what is wrong, and only then go on to the normal decision.
   this.record({result:'interrupted',version:installed,reason:'An earlier Hermes update did not finish.'});
   let checked=await this.validate({expect:installed});
   if(!checked.ok){const restart=await this.command(eligible.executable,['gateway','restart'],{cwd:eligible.source});checked=restart.code===0?await this.validate({expect:installed}):{ok:false,...failure({step:'chat gateway restart',result:restart})};}
   if(!checked.ok)return this.record({result:'check-failed',version:installed,reason:checked.step,detail:checked.output});
  }
  // A checkout with changed files is never updated; its gateway was looked after above.
  if(eligible.reason)return this.record({result:'skipped',reason:eligible.reason});
  // Only after an interrupted update is put right: switching updates off must not leave the gateway stopped.
  if(state.enabled===false)return {result:'skipped',reason:'Keeping the assistant up to date is switched off.'};
  if(this.store.list('notifications').some(entry=>entry.status==='pending'&&(entry.kind==='hermes-update-rolled-back'||entry.kind==='hermes-update-reinstall'))){
   const checked=await this.validate({expect:installed});if(checked.ok){this.settleRestoredUpdates();return this.record({result:'checked',version:installed});}
   return this.record({result:'check-failed',version:installed,reason:checked.step,detail:checked.output});
  }
  // A Hermes installed or changed today stays as it is until the next 04:15 (19 December 2026). The
  // installer had just put in the version Godspeed was tested with, and once Hermes 1.0.7 was a day
  // old every fresh install updated it on its first tick: the owner's first goal waited over five
  // minutes for the update, and the first brief and chat were refused while it ran.
  const moved=await this.movedAt(eligible.source);
  if(moved&&dayIn(moved,timezone)===dayIn(this.now(),timezone))return this.record({result:'skipped',version:installed,reason:'Hermes was installed or changed today; it is checked for an update tomorrow at 04:15.'});
  const listed=await this.releases();if(listed.error)return this.record({result:'failed',version:installed,reason:'Hermes release discovery failed.',detail:failure({step:'release discovery',result:{error:listed.error}}).output});
  const failed=this.state().failed;
  let decision,target;try{decision=releaseDecision(listed.releases,installed,this.now().getTime(),failed,this.tested());target=decision.target;}catch(error){return this.record({result:'failed',version:installed,reason:'Hermes release discovery failed.',detail:failure({step:'release discovery',result:{error}}).output});}
  if(!target)return this.record({result:'skipped',version:installed,reason:decision.reason||'No eligible stable Hermes release is ready.'});
  const preview=await this.command(eligible.executable,['update','--check'],{cwd:eligible.source});if(preview.code!==0)return this.record({result:'failed',version:installed,reason:'Hermes could not check its stable release.',detail:failure({step:'update check',result:preview}).output});
  if(versionOf(preview.stdout)!==target.version)return this.record({result:'skipped',version:installed,reason:'Hermes did not offer the eligible stable release.'});
  const stopOptions={cwd:eligible.source,env:this.environment()};
  const schedule=scheduledUpdate(this.descriptor.home,()=>this.now());
  if(schedule.unreadable)return this.record({result:'skipped',version:installed,reason:'The scheduled jobs or their run history could not be read; the update waits for tomorrow at 04:15.'});
  // A running job always makes the update wait. A job only due soon makes it wait for seven nights, not
  // necessarily in a row: a night counts once, an old, missing or broken count is zero.
  if(schedule.running)return this.record({result:'skipped',version:installed,reason:SOON});
  if(schedule.due){
   const wait=this.state().dueWait,counted=Number.isInteger(wait?.nights)&&wait.nights>=0&&typeof wait.last==='string'?wait.nights:0,day=dayIn(this.now(),timezone);
   if(counted<DUE_WAIT_NIGHTS){
    this.commit(state=>({...state,dueWait:{nights:counted+(wait?.last===day?0:1),last:day}}));
    return this.record({result:'skipped',version:installed,reason:SOON});
   }
  }
  const stopped=await this.command(eligible.executable,['gateway','stop'],stopOptions);if(stopped.code!==0)return this.record({result:'failed',version:installed,reason:'Hermes could not pause its chat gateway.',detail:failure({step:'chat gateway stop',result:stopped}).output});
  const backup=await this.backup();if(backup.error){
   const restart=await this.command(eligible.executable,['gateway','restart'],{cwd:eligible.source});
   return this.record(restart.code===0?{result:'failed',version:installed,reason:'Hermes could not make its pre-update backup.',detail:backup.error.output}:{result:'failed',version:installed,reason:'Hermes could not restart its chat gateway.',detail:failure({step:'chat gateway restart',result:restart}).output});
  }
  // The count is cleared only once the stop and the backup worked; otherwise the next night tries again. The
  // gateway is stopped here, so a refused write must not end the run: a count that stays does no harm.
  try{if(this.state().dueWait)this.commit(({dueWait,...state})=>state);}catch{}
  const updated=await this.applyRelease(eligible);
  let checked=updated.ok?null:updated;
  if(!checked){const restart=await this.command(eligible.executable,['gateway','restart'],{cwd:eligible.source});checked=restart.code===0?await this.validate({expect:target.version}):{ok:false,...failure({step:'chat gateway restart',result:restart})};}
  if(checked.ok){this.removeOlderBackup(this.state().backup,backup.file);this.settleRestoredUpdates();return this.record({result:'updated',version:target.version,backup:backup.file});}
  const rolledBack=await this.rollback(eligible,eligible.head,backup.file);
  if(rolledBack){
   const restored=await this.validate({expect:installed,ai:checked.step!=='AI probe'});
   if(restored.ok){
    const previousBackup=this.state().backup;
    const pendingNotice={step:checked.step,output:checked.output||null};
    if(!validPending(target.version,pendingNotice))throw Error('Invalid rollback follow-up');
    const reason=checked.step+' failed. '+PUBLICATION_FAILED;
    const entry={result:'rolled-back',version:installed,failed:target.version,reason,detail:checked.output,backup:backup.file,pendingNotice};
    // One refused write must not lose the hold on the broken release, or the next night installs it again.
    let result;try{result=this.record(entry);}catch{result=this.record(entry);}
    this.removeOlderBackup(previousBackup,backup.file);
    const publicationError=this.publishRollbackNotice(target.version,pendingNotice);
    if(publicationError===null)return this.state().last;
    const output=[result.output,publicationError].filter(Boolean).join('\n').slice(-2000);
    return this.commit(state=>({...state,last:{...state.last,output}})).last;
   }
  }
  this.removeOlderBackup(this.state().backup,backup.file);
  // The hold and the backup path are saved first, so a busy store cannot lose them.
  const unrecovered=this.record({result:'rollback-failed',version:target.version,failed:target.version,reason:checked.step,detail:checked.output,backup:backup.file});
  // The notice waits for a busy store (the wait every lock of this store has, withLockSoon) instead of failing at once.
  const wait=this.store.lockWaitMs;this.store.lockWaitMs=wait||30000;
  try{this.notice({version:target.version,step:checked.step,rollback:false});}
  catch{
   // Settings shows this reason, so it has to say what to do when the bell could not be saved.
   const reason=checked.step+' failed and the earlier version could not be put back. Run the Hermes installer again.';
   return this.commit(state=>({...state,last:{...state.last,reason}})).last;
  }finally{this.store.lockWaitMs=wait;}
  return unrecovered;
 }
 record({result,version,failed,reason,detail,backup,pendingNotice}){
  const at=this.now().toISOString();
  return this.commit(state=>({
   ...state,
   ...(backup?{backup}:{}),
   last:{at,result,version,reason:reason||null,output:detail||null},
   ...(pendingNotice?{pendingNotices:{...state.pendingNotices,[failed]:pendingNotice}}:{}),
   ...(failed?{failed:{...state.failed,[failed]:at}}:{})
  })).last;
 }
}
