import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {nightlyCleanup,cleanupLog} from './cleanup.mjs';
import {pruneOlderUpgradeCopies} from './upgrade-copies.mjs';

// THE DISK KEEPER (8 December 2026). A server's disk reached 90% while Godspeed's own data was
// small: 92 GB of week-old temporary checkouts in /tmp, 103 GB of an add-on's work copies, 49 GB
// of Docker. The daily check had told its owner "Make room on your server" three times over two
// weeks, as a deadline, and nothing ever freed a byte. Since this change Godspeed frees the space
// itself, from things that can always be made again, and the owner hears only about what nobody
// but them can decide (scripts/connection-check.mjs, checkDisk).
//
// It runs every night (the Nightly cleanup routine) and at once whenever the daily connection
// check finds a server's disk at or above KEEP_BELOW. In this order, each step logged with what it
// freed:
//   1. temporary files: top-level entries of the temporary folder in which nothing was written for
//      TEMP_DAYS days, that no running program has open, and that are a plain file or folder of the
//      temporary folder's own file system (never a link, a socket, a pipe, a device or a mount,
//      never a folder holding one of those, never the system's own entries such as
//      systemd-private-*). On a desktop: the person's own temporary folder and only their own
//      entries in it. On a server also /tmp and /var/tmp, everybody's entries when Godspeed runs as
//      root, otherwise its own.
//   2. Godspeed's own leftovers: the nightly cleanup's places (cleanup.mjs, 30 days), the morning
//      brief's rehearsal copies after REHEARSAL_DAYS days, and copies made before updates beyond the
//      newest UPGRADE_COPIES_KEPT (upgrade-copies.mjs, which keeps fewer after an update that worked).
//   3. what installed add-ons declared rebuildable (rebuildable.json; the contract add-on authors
//      read is docs/full-version/addon-model.md, "Space an add-on can give back"): only entries of a
//      declared folder, only past the add-on's own age rule, never outside that folder.
//   4. on a server still at or above KEEP_BELOW: Docker's build cache older than a week and its
//      dangling images (never a volume, a container, or an image with a name or in use).
//   5. on a server still at or above KEEP_BELOW: npm's and bun's download caches.
// It never touches the mission control's own files, the notebook, the newest backups, a database,
// a .env, a configuration or a key: nothing outside the places above is ever looked at.
export const KEEP_BELOW=80,TELL_AT=85;
export const TEMP_DAYS=7,REHEARSAL_DAYS=7,UPGRADE_COPIES_KEPT=3;
export const DECLARATION='rebuildable.json';
const DAY=86400000;
const kitRoot=fileURLToPath(new URL('../../',import.meta.url));

// The system's own entries in a temporary folder: how running programs and sessions are reached.
const SYSTEM_TEMP=[/^systemd-private-/,/^snap-private-tmp$/,/^\..*-unix$/,/^tmux-/,/^ssh-/,/^\.X\d+-lock$/,/^krb5cc/];
const CLAIMED='.godspeed-removing';

const lstat=p=>{try{return fs.lstatSync(p);}catch{return null;}};
const readdir=p=>{try{return fs.readdirSync(p);}catch{return null;}};
const real=p=>{try{return fs.realpathSync(p);}catch{return null;}};
const inside=(child,parent)=>{const r=path.relative(parent,child);return r!==''&&!r.startsWith('..')&&!path.isAbsolute(r);};
const sameOrInside=(child,parent)=>child===parent||inside(child,parent);
const isFsRoot=p=>path.dirname(p)===p;

// How full the disk holding folder is, in whole percent.
export function diskPercent(folder){
 const s=fs.statfsSync(folder),used=s.blocks-s.bfree,total=used+s.bavail;
 return total>0?Math.round(used/total*100):0;
}
const freeBytes=folder=>{try{const s=fs.statfsSync(folder);return s.bavail*s.bsize;}catch{return null;}};

const SIZE_UNITS=['bytes','KB','MB','GB','TB'];
export const sizeWords=bytes=>{let unit=0,value=bytes;while(value>=1024&&unit<SIZE_UNITS.length-1){value/=1024;unit++;}return (unit>=2&&value<10?value.toFixed(1):Math.round(value))+' '+SIZE_UNITS[unit];};

// Bytes under a folder: links not followed, other file systems not entered, the folders in skip left out.
export function folderBytes(folder,{dev,skip=new Set()}={}){
 let total=0;const stack=[folder];
 while(stack.length){
  const p=stack.pop(),s=lstat(p);
  if(!s)continue;
  if(dev===undefined)dev=s.dev;
  if(s.dev!==dev||(p!==folder&&skip.has(p)))continue;
  if(s.isFile())total+=s.size;
  else if(s.isDirectory())for(const name of readdir(p)||[])stack.push(path.join(p,name));
 }
 return total;
}

// THE PATHS RUNNING PROGRAMS HAVE OPEN, on Linux: every process's working folder, program, open
// files and mapped libraries, and every folder above each. null when /proc cannot be read at all, and
// then nothing that could be in use is removed. Other users' processes are readable only to root;
// a keeper that is not root removes only its own user's entries, which those cannot be inside.
export function linuxOpenPaths(proc='/proc'){
 const pids=readdir(proc);if(!pids)return null;
 const open=new Set();
 const add=link=>{
  if(typeof link!=='string'||!link.startsWith('/'))return;
  let p=link.replace(/ \(deleted\)$/,'');
  while(!open.has(p)){open.add(p);const up=path.posix.dirname(p);if(up===p)break;p=up;}
 };
 for(const pid of pids){
  if(!/^\d+$/.test(pid))continue;
  const base=path.join(proc,pid);
  for(const name of ['cwd','exe'])try{add(fs.readlinkSync(path.join(base,name)));}catch{}
  for(const fd of readdir(path.join(base,'fd'))||[])try{add(fs.readlinkSync(path.join(base,'fd',fd)));}catch{}
  try{for(const line of fs.readFileSync(path.join(base,'maps'),'utf8').split('\n')){const at=line.indexOf(' /');if(at>=0)add(line.slice(at+1).trim());}}catch{}
 }
 return open;
}
// Whether a path is in use: on Linux from /proc; elsewhere nothing is known here, and on Windows a
// folder is claimed by renaming it first, which Windows refuses while a program has anything in it open.
function busyCheck({platform,openPaths}){
 if(platform!=='linux')return ()=>false;
 const open=openPaths();
 return open?p=>open.has(p):()=>true;
}

// What an entry holds: 'recent' when anything in it was written since the cutoff, 'live' when it
// holds a socket, a pipe, a device or another file system, 'unreadable' when a folder in it cannot
// be read, else 'old'.
function inspect(entry,dev,cutoff){
 const stack=[entry];
 while(stack.length){
  const p=stack.pop(),s=lstat(p);
  if(!s)continue;
  if(s.dev!==dev||s.isSocket()||s.isFIFO()||s.isBlockDevice()||s.isCharacterDevice())return 'live';
  if(s.mtimeMs>=cutoff)return 'recent';
  if(s.isDirectory()){const names=readdir(p);if(!names)return 'unreadable';for(const name of names)stack.push(path.join(p,name));}
 }
 return 'old';
}

// Removes a file or a whole folder without following a link or leaving its file system. True when all of it went.
function removeTree(p,dev,freed){
 const s=lstat(p);
 if(!s)return true;
 if(s.dev!==dev)return false;
 if(s.isDirectory()){
  let all=true;
  for(const name of readdir(p)||[])all=removeTree(path.join(p,name),dev,freed)&&all;
  if(!all)return false;
  try{fs.rmdirSync(p);return true;}catch{return false;}
 }
 try{fs.unlinkSync(p);}
 catch(error){
  // A read-only file on Windows: make it writable, then try once more.
  if(error.code!=='EPERM'||process.platform!=='win32')return false;
  try{fs.chmodSync(p,0o666);fs.unlinkSync(p);}catch{return false;}
 }
 freed.bytes+=s.size;freed.files++;
 return true;
}

const emptyStep=(step,what)=>({step,what,bytes:0,files:0,entries:0,kept:{},notes:[]});
const keep=(report,why)=>{report.kept[why]=(report.kept[why]||0)+1;};

// One candidate entry: removed when it is a plain file or folder on dev, nothing in it was written
// since cutoff (cutoff null: age does not matter), nothing in it is live, and nothing has it open.
function removeEntry(entry,{dev,cutoff,busy,uid,platform,report}){
 const s=lstat(entry);
 if(!s||!(s.isFile()||s.isDirectory()))return keep(report,'not a plain file or folder');
 if(s.dev!==dev)return keep(report,'on another file system');
 if(uid!==undefined&&s.uid!==uid)return keep(report,'another user\'s');
 if(busy(entry))return keep(report,'in use');
 const state=inspect(entry,dev,cutoff===null?Infinity:cutoff);
 if(state==='recent')return keep(report,'written recently');
 if(state==='live')return keep(report,'in use');
 if(state==='unreadable')return keep(report,'not readable');
 let target=entry;
 if(platform==='win32'&&s.isDirectory()&&!entry.endsWith(CLAIMED)){
  target=entry+CLAIMED;
  try{fs.renameSync(entry,target);}catch{return keep(report,'in use');}
 }
 const freed={bytes:0,files:0};
 const all=removeTree(target,dev,freed);
 report.bytes+=freed.bytes;report.files+=freed.files;
 if(all)report.entries++;else keep(report,'partly removed');
}

// The folders that must never be swept or declared: the mission control, the assistant's home, the
// program itself and the person's home, and every folder above them.
function guard({root,home,kit,osHome}){
 const protectedRoots=[root,home,kit,osHome].filter(Boolean).map(p=>real(p)||path.resolve(p));
 const missionControl=real(root)||path.resolve(root),program=real(kit)||path.resolve(kit);
 return {
  // Why a folder may not be swept, or null when it may.
  refuse(folder,{allowInside=null}={}){
   if(isFsRoot(folder))return 'it is the top of a disk';
   if(protectedRoots.some(p=>sameOrInside(p,folder)))return 'it holds Godspeed\'s own files or your home';
   if(inside(folder,program))return 'it is inside Godspeed itself';
   // An add-on's own fetched folder holds its program: only a folder inside it may be declared.
   if(inside(folder,missionControl)&&!(allowInside&&inside(folder,allowInside)))return 'it is inside your mission control';
   return null;
  },
 };
}

// THE TEMPORARY FOLDERS: the person's own (os.tmpdir()) everywhere, and on a Linux server /tmp and
// /var/tmp as well. A folder that is a disk's top, or holds the mission control or a home, is never one.
export function tempFolders({server,platform=process.platform,tmpdir=os.tmpdir()}){
 const wanted=[tmpdir,...(server&&platform==='linux'?['/tmp','/var/tmp']:[])],seen=new Set(),out=[];
 for(const folder of wanted){
  const r=real(folder),s=r&&lstat(r);
  if(!s||!s.isDirectory()||seen.has(r))continue;
  seen.add(r);out.push(r);
 }
 return out;
}

function sweepTemp(context){
 const {server,platform,uid,now,busy,refuse,tmpdir}=context,report=emptyStep('temp','temporary files');
 // Root on a server may clear everybody's entries; anyone else clears only their own.
 const owner=uid===undefined||(server&&uid===0)?undefined:uid;
 for(const folder of tempFolders({server,platform,tmpdir})){
  const why=refuse(folder);
  if(why){report.notes.push(`${folder} was left alone: ${why}`);continue;}
  const dev=lstat(folder).dev;
  for(const name of readdir(folder)||[]){
   if(SYSTEM_TEMP.some(pattern=>pattern.test(name))){keep(report,'the system\'s own');continue;}
   removeEntry(path.join(folder,name),{dev,cutoff:now-TEMP_DAYS*DAY,busy,uid:owner,platform,report});
  }
 }
 return report;
}

// GODSPEED'S OWN LEFTOVERS. The nightly cleanup's places keep their own log lines (cleanup.mjs).
function sweepOwn(context){
 const {root,home,now,busy,platform}=context,report=emptyStep('own','Godspeed\'s own old working files');
 const cleaned=nightlyCleanup({root,home,now});
 for(const place of cleaned.places){report.bytes+=place.bytes;report.files+=place.files;report.entries+=place.files;}
 report.notes.push(...cleanupLog({...cleaned,disk_before:null,disk_after:null}).split('\n').slice(0,-1));
 const rehearsals=real(path.join(root,'.godspeed','brief-rehearsals')),s=rehearsals&&lstat(rehearsals);
 if(s?.isDirectory()){
  const part=emptyStep('rehearsals','');
  for(const name of readdir(rehearsals)||[])removeEntry(path.join(rehearsals,name),{dev:s.dev,cutoff:now-REHEARSAL_DAYS*DAY,busy,platform,report:part});
  report.bytes+=part.bytes;report.files+=part.files;report.entries+=part.entries;
  report.notes.push(`morning brief rehearsal copies: freed ${sizeWords(part.bytes)} in ${part.entries} cop${part.entries===1?'y':'ies'}`);
 }
 try{
  const copies=pruneOlderUpgradeCopies(path.join(root,'.godspeed','integrated-runtime','backups'),{keep:UPGRADE_COPIES_KEPT,measure:folderBytes});
  report.bytes+=copies.bytes;report.entries+=copies.removed.length;
  if(copies.removed.length||copies.failed.length)report.notes.push(`copies made before updates, beyond the newest ${UPGRADE_COPIES_KEPT}: freed ${sizeWords(copies.bytes)} in ${copies.removed.length}${copies.failed.length?`, ${copies.failed.length} could not be removed`:''}`);
 }catch{report.notes.push('copies made before updates: the folder could not be read');}
 return report;
}

// ADD-ON DECLARED SPACE (docs/full-version/addon-model.md, "Space an add-on can give back"). An add-on
// says which of its folders hold data that can always be made again, in a file rebuildable.json:
//   {"format":1,"folders":[{"path":"/home/forge/.archon/workspaces","entries":"*/*/worktrees/*",
//     "older_than_days":7,"what":"the Forge's work copies of your projects"}]}
// shipped at the top of its folder when Godspeed fetched it (.godspeed/addons/<id>/, where a relative
// path is read from that folder), or written by its own installer to .godspeed/rebuildable/<id>.json
// in the mission control (paths absolute there). Entries are the paths under the folder that match
// entries ("*" by default, at most four parts, * standing for any part of a name).
const ADDON_ID=/^[a-z0-9][a-z0-9-]{0,39}$/;
const PATTERN_PART=/^[A-Za-z0-9._*@+-]{1,100}$/;
export function readDeclarations(root){
 const found=[],problems=[];
 const take=(id,file,base)=>{
  let data;try{data=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code!=='ENOENT')problems.push(`${id}: ${DECLARATION} could not be read`);return;}
  if(data?.format!==1||!Array.isArray(data.folders)){problems.push(`${id}: ${DECLARATION} is not format 1 with a list of folders`);return;}
  for(const folder of data.folders.slice(0,20)){
   const days=folder?.older_than_days,entries=folder?.entries===undefined?'*':folder.entries;
   const what=typeof folder?.what==='string'?folder.what.replace(/\s+/g,' ').trim().slice(0,120):'';
   const parts=typeof entries==='string'?entries.split('/'):[];
   if(typeof folder?.path!=='string'||!folder.path||folder.path.includes('\0')){problems.push(`${id}: a folder without a path`);continue;}
   if(!base&&!path.isAbsolute(folder.path)){problems.push(`${id}: ${folder.path} is not a full path`);continue;}
   if(!Number.isInteger(days)||days<1||days>3650){problems.push(`${id}: ${folder.path} has no age rule of 1 to 3650 days`);continue;}
   if(!parts.length||parts.length>4||parts.some(part=>!PATTERN_PART.test(part)||part==='.'||part==='..')){problems.push(`${id}: ${folder.path} has entries Godspeed cannot read`);continue;}
   found.push({addon:id,path:path.resolve(base||'/',folder.path),parts,days,what:what||`what ${id} can make again`,own:base});
  }
 };
 const addons=path.join(root,'.godspeed','addons');
 for(const id of readdir(addons)||[]){
  const folder=path.join(addons,id);
  if(ADDON_ID.test(id)&&lstat(folder)?.isDirectory())take(id,path.join(folder,DECLARATION),folder);
 }
 const written=path.join(root,'.godspeed','rebuildable');
 for(const name of readdir(written)||[]){
  const id=name.replace(/\.json$/,'');
  if(name.endsWith('.json')&&ADDON_ID.test(id)&&lstat(path.join(written,name))?.isFile())take(id,path.join(written,name),null);
 }
 return {folders:found,problems};
}
const glob=part=>new RegExp('^'+part.replace(/[.+@-]/g,'\\$&').replace(/\*/g,'.*')+'$');
// The entries of a declared folder: real folders all the way down, on its own file system.
function declaredEntries(base,parts,dev){
 let level=[base];
 parts.forEach((part,index)=>{
  const match=glob(part),last=index===parts.length-1,next=[];
  for(const folder of level)for(const name of readdir(folder)||[]){
   if(!match.test(name))continue;
   const p=path.join(folder,name),s=lstat(p);
   if(s&&s.dev===dev&&(last||s.isDirectory()))next.push(p);
  }
  level=next;
 });
 return level;
}
function sweepAddons(context){
 const {root,now,busy,platform,refuse}=context,report=emptyStep('addons','what add-ons can make again');
 const {folders,problems}=readDeclarations(root);
 report.notes.push(...problems);
 for(const folder of folders){
  const declared=lstat(folder.path);
  if(!declared){continue;}
  if(!declared.isDirectory()){report.notes.push(`${folder.addon}: ${folder.path} is not a folder, so it was left alone`);continue;}
  const base=real(folder.path);
  const why=refuse(base,{allowInside:folder.own&&real(folder.own)});
  if(why){report.notes.push(`${folder.addon}: ${folder.path} was left alone: ${why}`);continue;}
  const part=emptyStep('addon',folder.what);
  for(const entry of declaredEntries(base,folder.parts,declared.dev))removeEntry(entry,{dev:declared.dev,cutoff:now-folder.days*DAY,busy,platform,report:part});
  report.bytes+=part.bytes;report.files+=part.files;report.entries+=part.entries;
  for(const [why,count] of Object.entries(part.kept))report.kept[why]=(report.kept[why]||0)+count;
  report.notes.push(`${folder.what} (${folder.addon}): freed ${sizeWords(part.bytes)} in ${part.entries} entr${part.entries===1?'y':'ies'}`);
 }
 return report;
}

// A program on the PATH, or null.
export function findProgram(name,env=process.env,platform=process.platform){
 const key=Object.keys(env).find(k=>k.toUpperCase()==='PATH')||'PATH';
 const names=platform==='win32'?[name+'.exe',name+'.cmd',name]:[name];
 for(const folder of String(env[key]||'').split(path.delimiter).filter(Boolean))for(const n of names){
  const p=path.join(folder,n);
  try{if(fs.statSync(p).isFile())return p;}catch{}
 }
 return null;
}

// DOCKER, on a server only: its build cache older than a week and its dangling images, nothing else.
const DOCKER_COMMANDS=[['builder','prune','-f','--filter','until=168h'],['image','prune','-f']];
function sweepDocker(context){
 const {root,run,env,platform,free}=context,report=emptyStep('docker','Docker\'s build cache and unnamed images');
 const docker=findProgram('docker',env,platform);
 if(!docker){report.notes.push('no Docker on this computer');return report;}
 const before=free(root);
 for(const args of DOCKER_COMMANDS){
  const r=run(docker,args,{encoding:'utf8',timeout:300000,windowsHide:true,env});
  const said=String(r?.stdout||'').split('\n').map(line=>line.trim()).filter(line=>/^Total/i.test(line)).pop();
  report.notes.push(`docker ${args.slice(0,2).join(' ')}: ${r?.status===0?(said||'done'):'did not work'}`);
 }
 const after=free(root);
 if(before!==null&&after!==null)report.bytes=Math.max(0,after-before);
 return report;
}

// THE PACKAGE CACHES, on a server only: npm's and bun's downloads, which they fetch again when needed.
export function packageCaches({env=process.env,osHome=os.homedir()}={}){
 return [
  {what:'npm\'s download cache',path:env.npm_config_cache?path.join(env.npm_config_cache,'_cacache'):path.join(osHome,'.npm','_cacache')},
  {what:'bun\'s download cache',path:env.BUN_INSTALL_CACHE_DIR||path.join(osHome,'.bun','install','cache')},
 ];
}
function sweepCaches(context){
 const {busy,platform,refuse,env,osHome}=context,report=emptyStep('caches','npm\'s and bun\'s download caches');
 for(const cache of packageCaches({env,osHome})){
  const folder=real(cache.path),s=folder&&lstat(folder);
  if(!s?.isDirectory())continue;
  const why=refuse(folder);
  if(why){report.notes.push(`${cache.what}: left alone: ${why}`);continue;}
  const before=report.bytes;
  removeEntry(folder,{dev:s.dev,cutoff:null,busy,platform,report});
  report.notes.push(`${cache.what}: freed ${sizeWords(report.bytes-before)}`);
 }
 return report;
}

// Runs the steps in order and says what each freed. The last two run only on a server whose disk is
// still at or above KEEP_BELOW after the first three. A step that fails is reported and the rest still run.
export function keepDisk({root,home,server=false,kit=kitRoot,now=Date.now(),platform=process.platform,uid=process.getuid?.(),
 tmpdir=os.tmpdir(),osHome=os.homedir(),env=process.env,openPaths=linuxOpenPaths,run=spawnSync,percent=diskPercent,free=freeBytes}){
 root=path.resolve(root);home=home?path.resolve(home):null;
 const context={root,home,server,now,platform,uid,tmpdir,osHome,env,run,free,busy:busyCheck({platform,openPaths}),refuse:guard({root,home,kit,osHome}).refuse};
 const reading=()=>{try{return percent(root);}catch{return null;}};
 const before=reading(),steps=[];
 const step=(name,sweep)=>{try{steps.push(sweep(context));}catch(error){steps.push({...emptyStep(name,name),failed:true,notes:['stopped early: '+String(error?.message||error).split('\n')[0]]});}};
 step('temp',sweepTemp);
 step('own',sweepOwn);
 step('addons',sweepAddons);
 if(server){
  if((reading()??100)>=KEEP_BELOW)step('docker',sweepDocker);
  if((reading()??100)>=KEEP_BELOW)step('caches',sweepCaches);
 }
 return {at:new Date(now).toISOString(),before,after:reading(),freed:steps.reduce((sum,s)=>sum+s.bytes,0),steps};
}

export function keeperLog(result){
 const percentWords=p=>p===null?'unknown':p+'%';
 const lines=[];
 for(const s of result.steps){
  const kept=Object.entries(s.kept).map(([why,count])=>`${count} ${why}`).join(', ');
  lines.push(`${s.what}: freed ${sizeWords(s.bytes)}${s.entries?` in ${s.entries} entr${s.entries===1?'y':'ies'}`:''}${kept?`; kept ${kept}`:''}${s.failed?' (stopped early)':''}`);
  for(const note of s.notes)lines.push('  '+note);
 }
 lines.push(`disk: ${percentWords(result.before)} full before, ${percentWords(result.after)} after; freed ${sizeWords(result.freed)} in all`);
 return lines.join('\n');
}

// THE KEEPER'S RECORD, in this machine's state: what each run freed (the notice says what Godspeed
// already freed this week) and the day the owner was last told (at most once a week).
export const RECORD='disk-keeper.json';
export function readKeeperRecord(root){
 try{const data=JSON.parse(fs.readFileSync(path.join(root,'.godspeed',RECORD),'utf8'));return {runs:Array.isArray(data?.runs)?data.runs:[],...(typeof data?.told==='string'?{told:data.told}:{})};}
 catch{return {runs:[]};}
}
export function writeKeeperRecord(root,record,write){
 const file=path.join(root,'.godspeed',RECORD);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 write(file,JSON.stringify({...record,runs:record.runs.slice(-30)},null,2)+'\n');
}
export const rememberRun=(record,result,by)=>({...record,runs:[...record.runs,{at:result.at,by,freed:result.freed,before:result.before,after:result.after}]});
export const freedSince=(record,since)=>record.runs.filter(r=>Date.parse(r.at)>=since).reduce((sum,r)=>sum+(Number(r.freed)||0),0);

// WHAT TAKES THE SPACE, for the owner, named by what it is: each folder directly in the mission
// control and in the assistant's home, each folder an add-on declared, the temporary folders, and on a
// Linux server Docker's storage, the logs and each account's home. Nested places are counted once.
const MISSION_CONTROL_NAMES={notebook:'your notebook','.godspeed':'Godspeed\'s working files and backups',archives:'your archives',routines:'the files your routines keep'};
const HOME_NAMES={sessions:'your assistant\'s conversation history',logs:'your assistant\'s logs',backups:'your assistant\'s backups',cron:'your routines\' records'};
export function spacePlaces({root,home,server,platform=process.platform,tmpdir=os.tmpdir(),declared=[]}){
 const places=[],seen=new Set();
 const add=(p,what)=>{const r=real(p);if(r&&!seen.has(r)&&lstat(r)?.isDirectory()){seen.add(r);places.push({path:r,what});}};
 const children=(area,names,fallback)=>{const r=real(area);if(r)for(const name of readdir(r)||[])add(path.join(r,name),names[name]||fallback(name));};
 children(root,MISSION_CONTROL_NAMES,name=>`the ${name} folder of your mission control`);
 if(home)children(home,HOME_NAMES,name=>`the ${name} folder of your assistant`);
 for(const folder of declared)add(folder.path,folder.what);
 for(const folder of tempFolders({server,platform,tmpdir}))add(folder,'temporary files that are in use or less than a week old');
 if(server&&platform==='linux'){
  add('/var/lib/docker','Docker\'s programs and their data');add('/var/lib/containerd','Docker\'s programs and their data, in containerd');
  add('/var/log','the server\'s logs');add('/root','the files of the server\'s administrator account');
  for(const user of readdir('/home')||[])add(path.join('/home',user),`the files of the account ${user}`);
 }
 return {places,areas:[root,home].filter(Boolean).map(p=>real(p)).filter(Boolean)};
}
export function biggestPlaces({places,areas},count=3){
 const skip=new Set([...places.map(p=>p.path),...areas]);
 return places.map(p=>({...p,bytes:folderBytes(p.path,{skip})})).filter(p=>p.bytes>0).sort((a,b)=>b.bytes-a.bytes).slice(0,count);
}

const listWords=items=>items.length<2?items.join(''):items.slice(0,-1).join(', ')+' and '+items.at(-1);
// The one notice, said at most once a week while the disk stays at or above TELL_AT after the keeper
// ran: the figure, what Godspeed already freed, what holds the space now, and the one decision left.
export function diskNotice({percent,freed,places,used=null}){
 const named=places.map(p=>`${p.what} (${sizeWords(p.bytes)})`),measured=places.reduce((sum,p)=>sum+p.bytes,0);
 const facts=[
  `Your server's disk is ${percent}% full.`,
  freed>0?`This week Godspeed already removed ${sizeWords(freed)} of old temporary files and other leftovers that can always be made again, and nothing else can go without losing something you may need.`
   :'Godspeed removes old temporary files and other leftovers that can always be made again every night, and right now none are left to remove.',
  ...(named.length?[`Most of the space now holds ${listWords(named)}.`]:[]),
  ...(used!==null&&measured<used/2?['Much of the rest is used by other programs on this server, outside Godspeed.']:[]),
  'If the disk fills up, your notebook, your backups and your assistant stop.',
  'The one decision left is yours: a bigger disk for this server. If it is still this full in a week, Godspeed tells you again.',
 ];
 return {text:facts.join(' '),about:'your server\'s disk',facts};
}
export const usedBytes=folder=>{try{const s=fs.statfsSync(folder);return (s.blocks-s.bfree)*s.bsize;}catch{return null;}};
