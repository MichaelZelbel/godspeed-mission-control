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
//   1. temporary files: top-level entries of the temporary folder that nothing was read, written to or
//      changed in for TEMP_DAYS days (VAR_TMP_DAYS in /var/tmp), that no running program has open, and
//      that are a plain file or folder of the temporary folder's own file system (never a link, a socket, a pipe, a device or a mount,
//      never a folder holding one of those, never the system's own entries such as
//      systemd-private-*). On a desktop: the person's own temporary folder and only their own
//      entries in it. On a server also /tmp and /var/tmp, everybody's entries when Godspeed runs as
//      root, otherwise its own.
//   2. Godspeed's own leftovers: the nightly cleanup's places (cleanup.mjs, 30 days), the morning
//      brief's rehearsal copies after REHEARSAL_DAYS days, and copies made before updates beyond the
//      newest UPGRADE_COPIES_KEPT (upgrade-copies.mjs, which keeps fewer after an update that worked).
//   3. what installed add-ons declared they can make again (disk-keeper.json; the contract add-on
//      authors read is docs/full-version/addon-model.md, "Space an add-on can give back"): only entries
//      matching a declared path, only past the add-on's own age rule, never outside that path.
//   4. on a server still at or above KEEP_BELOW: Docker's build cache older than a week and its
//      dangling images (never a volume, a container, or an image with a name or in use).
//   5. on a server still at or above KEEP_BELOW: npm's and bun's download caches.
// It never touches the mission control's own files, the notebook, the newest backups, a database,
// a .env, a configuration or a key: nothing outside the places above is ever looked at.
//
// Inside a container (the one-line Docker server install) it reaches only the container. The server
// around it has a keeper of its own with the same rules (docker/server/disk-keeper.sh, a daily timer
// the install sets up), which leaves its figures in .godspeed/host-disk.json (readHostDisk).
export const KEEP_BELOW=80,TELL_AT=85;
export const TEMP_DAYS=7,VAR_TMP_DAYS=30,REHEARSAL_DAYS=7,UPGRADE_COPIES_KEPT=3;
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

// The times an entry counts as recently used by: when it was read, written to or changed (what
// `tar x` leaves in change time while it keeps the old modification time). Only the temporary
// folders judge by all three (9 December 2026); everything else still goes by modification time.
// A folder's access time is left out: listing it, as this keeper does, sets it to now.
export const newestOf=s=>s.isDirectory()?[s.mtimeMs,s.ctimeMs]:[s.atimeMs,s.mtimeMs,s.ctimeMs];
const written=s=>[s.mtimeMs];
// What an entry holds: 'recent' when anything in it was used since the cutoff, 'live' when it
// holds a socket, a pipe, a device or another file system, 'unreadable' when a folder in it cannot
// be read, else 'old'. shared: a folder in it is not root's own or others may write to it.
const othersMayChange=s=>s.uid!==0||(s.mode&0o022)!==0;
function inspect(entry,dev,cutoff,times=written){
 const stack=[entry];let shared=false;
 while(stack.length){
  const p=stack.pop(),s=lstat(p);
  if(!s)continue;
  if(s.dev!==dev||s.isSocket()||s.isFIFO()||s.isBlockDevice()||s.isCharacterDevice())return {state:'live'};
  if(Math.max(...times(s,p))>=cutoff)return {state:'recent'};
  if(s.isDirectory()){
   if(othersMayChange(s))shared=true;
   const names=readdir(p);if(!names)return {state:'unreadable'};
   for(const name of names)stack.push(path.join(p,name));
  }
 }
 return {state:'old',shared};
}
// Whether every folder above an entry is root's own and closed to others, or root's own and sticky
// (like /tmp, where only an entry's owner may move it). Otherwise another account could swap a
// folder on the way for a link while the entry is removed.
function rootOnlyAbove(entry){
 for(let p=path.dirname(entry);;p=path.dirname(p)){
  const s=lstat(p);
  if(!s||!s.isDirectory()||s.uid!==0||((s.mode&0o022)!==0&&(s.mode&0o1000)===0))return false;
  if(path.dirname(p)===p)return true;
 }
}
// What a tree holds now: its bytes and files, links not followed, other file systems not entered.
function tally(p,dev){
 const out={bytes:0,files:0},stack=[p];
 while(stack.length){
  const q=stack.pop(),s=lstat(q);
  if(!s||s.dev!==dev)continue;
  if(s.isDirectory())for(const name of readdir(q)||[])stack.push(path.join(q,name));
  else{out.bytes+=s.size;out.files++;}
 }
 return out;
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
//
// Root never walks a tree another account can change while it is being removed: that account could
// swap a folder in it for a link between reading the folder and removing what it holds, and have
// root remove files anywhere. Such a tree goes by rm run as the account that owns it, which can then
// only ever remove that account's own files; one root owns but others may change stays.
function removeEntry(entry,{dev,cutoff,busy,uid,platform,report,keeper,run,times}){
 const s=lstat(entry);
 if(!s||!(s.isFile()||s.isDirectory()))return keep(report,'not a plain file or folder');
 if(s.dev!==dev)return keep(report,'on another file system');
 if(uid!==undefined&&s.uid!==uid)return keep(report,'another user\'s');
 if(busy(entry))return keep(report,'in use');
 const {state,shared}=inspect(entry,dev,cutoff===null?Infinity:cutoff,times);
 if(state==='recent')return keep(report,'written recently');
 if(state==='live')return keep(report,'in use');
 if(state==='unreadable')return keep(report,'not readable');
 if(keeper===0&&platform!=='win32'&&(shared||othersMayChange(s)||!rootOnlyAbove(entry))){
  if(s.uid===0)return keep(report,'others can change it');
  const before=tally(entry,dev);
  let r;try{r=run('rm',['-rf','--',entry],{uid:s.uid,gid:s.gid,encoding:'utf8',timeout:600000,windowsHide:true});}catch{r=null;}
  const left=lstat(entry)?tally(entry,dev):{bytes:0,files:0};
  report.bytes+=Math.max(0,before.bytes-left.bytes);report.files+=Math.max(0,before.files-left.files);
  if(!lstat(entry))report.entries++;else keep(report,r?.status===0?'partly removed':'not removable by its owner');
  return;
 }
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
export const SYSTEM_TEMP_FOLDERS=['/tmp','/var/tmp'];
export function tempFolders({server,platform=process.platform,tmpdir=os.tmpdir(),systemTemp=SYSTEM_TEMP_FOLDERS}){
 const wanted=[tmpdir,...(server&&platform==='linux'?systemTemp:[])],seen=new Set(),out=[];
 for(const folder of wanted){
  const r=real(folder),s=r&&lstat(r);
  if(!s||!s.isDirectory()||seen.has(r))continue;
  seen.add(r);out.push(r);
 }
 return out;
}

// UNDER A TEST the keeper sweeps only temporary folders the test made itself and marked with
// TEST_TEMP_MARK; given any other (the computer's own temporary folder, /tmp, /var/tmp, the test
// run's shared folder), it stops before any step runs. On 8 December 2026 tests that left a server's
// folders at their default swept this computer's C:\tmp, which is what Node makes of /tmp on Windows.
// A test is a file run by node --test (NODE_TEST_CONTEXT), anything the notebook's test runner
// starts (GODSPEED_TEST_RUN_DIR), or a *.test.mjs file run on its own.
export const TEST_TEMP_MARK='.godspeed-test-temp';
export const underTest=(env=process.env,argv=process.argv)=>Boolean(env.NODE_TEST_CONTEXT||env.GODSPEED_TEST_RUN_DIR||/\.test\.[cm]?js$/.test(argv[1]||''));
function checkTestTemp(folders){
 const unmarked=folders.filter(folder=>!lstat(path.join(folder,TEST_TEMP_MARK))?.isFile());
 if(unmarked.length)throw new Error('Under a test the disk keeper sweeps only temporary folders the test made and marked with '+TEST_TEMP_MARK+', and it was given '+unmarked.join(', ')+', so nothing was swept.');
}

// How long an entry in a temporary folder may sit unused: 30 days in /var/tmp, which programs use
// for what has to outlast a reboot, and a week in every other one.
export const tempDays=folder=>/(^|\/)var\/tmp$/.test(folder.split(String.fromCharCode(92)).join('/'))?VAR_TMP_DAYS:TEMP_DAYS;
function sweepTemp(context){
 const {server,platform,uid,now,busy,refuse,tmpdir,systemTemp,times}=context,report=emptyStep('temp','temporary files');
 // Root on a server may clear everybody's entries; anyone else clears only their own.
 const owner=uid===undefined||(server&&uid===0)?undefined:uid;
 for(const folder of tempFolders({server,platform,tmpdir,systemTemp})){
  const why=refuse(folder);
  if(why){report.notes.push(`${folder} was left alone: ${why}`);continue;}
  const dev=lstat(folder).dev;
  for(const name of readdir(folder)||[]){
   if(name===TEST_TEMP_MARK)continue;
   if(SYSTEM_TEMP.some(pattern=>pattern.test(name))){keep(report,'the system\'s own');continue;}
   removeEntry(path.join(folder,name),{dev,cutoff:now-tempDays(folder)*DAY,busy,uid:owner,platform,report,keeper:uid,run:context.run,times});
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
  for(const name of readdir(rehearsals)||[])removeEntry(path.join(rehearsals,name),{dev:s.dev,cutoff:now-REHEARSAL_DAYS*DAY,busy,platform,report:part,keeper:context.uid,run:context.run});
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
// lists what it can always make again in a file disk-keeper.json, the shape the Forge ships:
//   {"format":1,"addon":"godspeed-forge",
//    "account":{"settings":"/etc/godspeed-forge/driver.json","key":"server.factory_user"},
//    "rebuildable":[{"path":"~/.archon/workspaces/*/*/worktrees/*","older_than_days":3,"what":"factory work copies: ..."}]}
// The file sits in the add-on's own folder: in the mission control's .godspeed/addons/<id>/, in the
// person's ~/.godspeed/addons/<id>/, or on Linux in /usr/local/lib/<id>/ (an add-on installed for the
// whole server); or an installer writes it to .godspeed/rebuildable/<id>.json in the mission control.
// A path is full, or starts with ~/ (the home of the add-on's account), or, in a file in the add-on's
// folder, is read from that folder. At least one fixed folder comes before the first *, each * stands
// for one name or part of one and never for more than one folder level, and what the last part
// matches is removed whole once nothing in it changed for older_than_days days. never_while is words
// for people: the keeper always applies its own checks (in use, links, other file systems, owner).
export const DECLARATION='disk-keeper.json';
export const SYSTEM_ADDONS='/usr/local/lib';
const ADDON_ID=/^[a-z0-9][a-z0-9-]{0,39}$/;
const ACCOUNT_NAME=/^[a-z_][a-z0-9_.-]{0,31}$/i;
const PATTERN_PART=/^[A-Za-z0-9._*@+-]{1,100}$/;
const words=(text,most)=>typeof text==='string'?text.replace(/\s+/g,' ').trim().slice(0,most):'';

// A file the keeper acts on must belong to it or to root and be writable by nobody else. Windows has
// no such owner and mode here, and there the folders it is read from are the person's own.
const trusted=(s,uid,platform)=>platform==='win32'||uid===undefined||((s.uid===0||s.uid===uid)&&(s.mode&0o002)===0);

// The accounts of a Linux computer: name -> {name, uid, home}.
export function readAccounts(file='/etc/passwd'){
 const accounts=new Map();
 let text;try{text=fs.readFileSync(file,'utf8');}catch{return accounts;}
 for(const line of text.split('\n')){
  const [name,,uid,,,home]=line.split(':');
  if(ACCOUNT_NAME.test(name||'')&&/^\d+$/.test(uid||'')&&path.posix.isAbsolute(home||'')&&home!=='/')accounts.set(name,{name,uid:Number(uid),home});
 }
 return accounts;
}

// Whose home ~/ means: the account the file names, as a name or read from the add-on's own settings
// file, else the account the keeper runs as (also when that settings file or its key is not there,
// the way the Forge itself falls back). {name, uid, home} or {problem}.
function declaredAccount(account,{uid,platform,osHome,accounts}){
 const own={name:null,uid,home:osHome};
 if(account===undefined)return own;
 let name=account;
 if(account&&typeof account==='object'){
  const {settings,key}=account;
  if(typeof settings!=='string'||!path.isAbsolute(settings)||typeof key!=='string'||!key)return {problem:'its account is not a full path to a settings file and a key in it'};
  let s;try{s=fs.statSync(settings);}catch{return own;}
  if(!s.isFile()||!trusted(s,uid,platform))return {problem:`${settings} may be changed by other accounts, so the account it names was not used`};
  let data;try{data=JSON.parse(fs.readFileSync(settings,'utf8'));}catch{return {problem:`${settings} could not be read`};}
  name=key.split('.').reduce((value,part)=>value&&typeof value==='object'?value[part]:undefined,data);
  if(name===undefined||name===null||name==='')return own;
 }
 if(typeof name!=='string'||!ACCOUNT_NAME.test(name))return {problem:'its account is not an account name'};
 if(platform!=='linux')return {problem:'another account is looked up on Linux only'};
 return accounts().get(name)||{problem:`there is no account ${name} on this computer`};
}

// Where installed add-ons keep their file: [{id, file, own}], own being the folder a relative path is read from.
export function declarationFiles({root,osHome=os.homedir(),platform=process.platform,systemAddons=SYSTEM_ADDONS}){
 const files=[],seen=new Set();
 const take=(id,file,own)=>{const r=real(file);if(r&&!seen.has(r)&&lstat(r)?.isFile()){seen.add(r);files.push({id,file:r,own});}};
 const addonFolders=parent=>{for(const id of readdir(parent)||[]){const own=path.join(parent,id);if(ADDON_ID.test(id)&&lstat(own)?.isDirectory())take(id,path.join(own,DECLARATION),own);}};
 addonFolders(path.join(root,'.godspeed','addons'));
 if(osHome)addonFolders(path.join(osHome,'.godspeed','addons'));
 if(platform==='linux'&&systemAddons)addonFolders(systemAddons);
 const written=path.join(root,'.godspeed','rebuildable');
 for(const name of readdir(written)||[]){const id=name.replace(/\.json$/,'');if(name.endsWith('.json')&&ADDON_ID.test(id))take(id,path.join(written,name),null);}
 return files;
}

// Every folder the installed add-ons declared, and what in their files could not be used.
// Each folder: {addon, pattern, base (the fixed folder before the first *), parts, days, what, name (for the owner), own, account}.
export function readDeclarations(root,{osHome=os.homedir(),platform=process.platform,uid=process.getuid?.(),passwd='/etc/passwd',systemAddons=SYSTEM_ADDONS}={}){
 const folders=[],problems=[];
 // passwd: the accounts file, or the accounts themselves (a Map, as readAccounts answers).
 let known=null;const accounts=()=>known??=(passwd instanceof Map?passwd:readAccounts(passwd));
 for(const {id,file,own} of declarationFiles({root,osHome,platform,systemAddons})){
  const problem=text=>problems.push(`${id}: ${text}`);
  const s=lstat(file);
  if(!trusted(s,uid,platform)){problem(`${file} may be changed by other accounts, so it was not used`);continue;}
  let data;try{data=JSON.parse(fs.readFileSync(file,'utf8'));}catch{problem(`${file} could not be read`);continue;}
  if(data?.format!==1||!Array.isArray(data.rebuildable)){problem(`${file} is not format 1 with a rebuildable list`);continue;}
  if(data.addon!==id){problem(`${file} names the add-on ${JSON.stringify(data.addon)}, not ${id}`);continue;}
  let account;const who=()=>account??=declaredAccount(data.account,{uid,platform,osHome,accounts});
  for(const item of data.rebuildable.slice(0,20)){
   const pattern=item?.path,days=item?.older_than_days;
   if(typeof pattern!=='string'||!pattern||pattern.includes('\0')){problem('an entry without a path');continue;}
   if(!Number.isInteger(days)||days<1||days>3650){problem(`${pattern} has no age rule of 1 to 3650 days`);continue;}
   const p=platform==='win32'?pattern.replace(/\\/g,'/'):pattern;
   let start,rest,mine=null;
   if(p.startsWith('~/')){mine=who();if(mine.problem){problem(`${pattern} was left alone: ${mine.problem}`);continue;}start=mine.home;rest=p.slice(2);}
   else if(path.isAbsolute(p)){start=path.parse(p).root;rest=p.slice(start.length);}
   else if(own){start=own;rest=p;}
   else{problem(`${pattern} is not a full path`);continue;}
   const segments=rest.split('/'),first=segments.findIndex(part=>part.includes('*')),parts=segments.slice(first);
   if(segments.some(part=>!part||part==='.'||part==='..')){problem(`${pattern} has a part Godspeed cannot read`);continue;}
   if(first<1){problem(`${pattern} needs a fixed folder and then a * for what may go`);continue;}
   if(parts.length>4||parts.some(part=>!PATTERN_PART.test(part))){problem(`${pattern} has a part Godspeed cannot read`);continue;}
   const what=words(item.what,300)||`what ${id} can make again`;
   folders.push({addon:id,pattern,base:path.join(start,...segments.slice(0,first)),parts,days,what,name:words(what.split(/[:;]/)[0],100),own,account:mine});
  }
 }
 return {folders,problems};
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
 const {root,now,busy,platform,refuse,uid}=context,report=emptyStep('addons','what add-ons can make again');
 const {folders,problems}=readDeclarations(root,context);
 report.notes.push(...problems);
 for(const folder of folders){
  const declared=lstat(folder.base);
  if(!declared)continue;
  if(!declared.isDirectory()){report.notes.push(`${folder.addon}: ${folder.base} is not a folder, so it was left alone`);continue;}
  const base=real(folder.base),account=folder.account,accountHome=account&&(real(account.home)||account.home);
  const why=refuse(base,{allowInside:folder.own&&real(folder.own)})||(accountHome&&sameOrInside(accountHome,base)?'it holds the whole home folder of the add-on\'s account':null);
  if(why){report.notes.push(`${folder.addon}: ${folder.base} was left alone: ${why}`);continue;}
  // Whose entries may go: in an account's home only that account's; elsewhere anyone's when the
  // keeper is root, else only the keeper's own.
  let owner=uid===0?undefined:uid;
  if(account){
   if(uid!==undefined&&uid!==0&&account.uid!==uid){report.notes.push(`${folder.addon}: ${folder.pattern} belongs to the account ${account.name}, which only root may clean`);continue;}
   owner=account.uid;
  }
  const part=emptyStep('addon',folder.what);
  for(const entry of declaredEntries(base,folder.parts,declared.dev))removeEntry(entry,{dev:declared.dev,cutoff:now-folder.days*DAY,busy,uid:owner,platform,report:part,keeper:uid,run:context.run});
  report.bytes+=part.bytes;report.files+=part.files;report.entries+=part.entries;
  for(const [reason,count] of Object.entries(part.kept))report.kept[reason]=(report.kept[reason]||0)+count;
  report.notes.push(`${folder.name} (${folder.addon}, ${folder.pattern}): freed ${sizeWords(part.bytes)} in ${part.entries} entr${part.entries===1?'y':'ies'}`);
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
  removeEntry(folder,{dev:s.dev,cutoff:null,busy,platform,report,keeper:context.uid,run:context.run});
  report.notes.push(`${cache.what}: freed ${sizeWords(report.bytes-before)}`);
 }
 return report;
}

// Runs the steps in order and says what each freed. The last two run only on a server whose disk is
// still at or above KEEP_BELOW after the first three. A step that fails is reported and the rest still run.
export function keepDisk({root,home,server=false,kit=kitRoot,now=Date.now(),platform=process.platform,uid=process.getuid?.(),
 tmpdir=os.tmpdir(),osHome=os.homedir(),env=process.env,openPaths=linuxOpenPaths,run=spawnSync,percent=diskPercent,free=freeBytes,passwd='/etc/passwd',systemAddons=SYSTEM_ADDONS,systemTemp=SYSTEM_TEMP_FOLDERS,times=newestOf}){
 root=path.resolve(root);home=home?path.resolve(home):null;
 if(underTest())checkTestTemp(tempFolders({server,platform,tmpdir,systemTemp}));
 const context={root,home,server,now,platform,uid,tmpdir,osHome,env,run,free,passwd,systemAddons,systemTemp,times,busy:busyCheck({platform,openPaths}),refuse:guard({root,home,kit,osHome}).refuse};
 const reading=()=>{try{return percent(root);}catch{return null;}};
 const before=reading(),steps=[];
 const step=(name,sweep)=>{try{steps.push(sweep(context));}catch(error){steps.push({...emptyStep(name,name),failed:true,notes:['stopped early: '+String(error?.message||error).split('\n')[0]]});}};
 step('temp',sweepTemp);
 step('own',sweepOwn);
 step('addons',sweepAddons);
 // Docker and the caches only on a measured disk: one that cannot be read is no reason to empty them.
 const notes=[];
 if(server)for(const [name,sweep] of [['docker',sweepDocker],['caches',sweepCaches]]){
  const level=reading();
  if(level===null){notes.push(`the disk could not be measured, so ${name==='docker'?'Docker':'the package caches'} were left alone`);continue;}
  if(level>=KEEP_BELOW)step(name,sweep);
 }
 return {at:new Date(now).toISOString(),before,after:reading(),freed:steps.reduce((sum,s)=>sum+s.bytes,0),steps,notes};
}

export function keeperLog(result){
 const percentWords=p=>p===null?'unknown':p+'%';
 const lines=[];
 for(const s of result.steps){
  const kept=Object.entries(s.kept).map(([why,count])=>`${count} ${why}`).join(', ');
  lines.push(`${s.what}: freed ${sizeWords(s.bytes)}${s.entries?` in ${s.entries} entr${s.entries===1?'y':'ies'}`:''}${kept?`; kept ${kept}`:''}${s.failed?' (stopped early)':''}`);
  for(const note of s.notes)lines.push('  '+note);
 }
 for(const note of result.notes||[])lines.push(note);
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

// THE SERVER AROUND THE CONTAINER. On the one-line Docker install its own keeper
// (docker/server/disk-keeper.sh) leaves what it saw here once a day: how full the server's disk is,
// what it freed this week and what holds the space there. Figures older than a day and a half, or
// from the future, are not used, so a keeper that stopped never speaks for the disk.
export const HOST_DISK='host-disk.json';
const HOST_FRESH_MS=36*3600000;
export function readHostDisk(root,now=Date.now()){
 let data;try{data=JSON.parse(fs.readFileSync(path.join(root,'.godspeed',HOST_DISK),'utf8'));}catch{return null;}
 const at=Date.parse(data?.at);
 if(data?.format!==1||!Number.isFinite(at)||now-at>HOST_FRESH_MS||at-now>3600000)return null;
 const percent=Number.isInteger(data.percent)&&data.percent>=0&&data.percent<=100?data.percent:null;
 const places=(Array.isArray(data.places)?data.places:[])
  .filter(p=>typeof p?.what==='string'&&p.what.length>0&&p.what.length<=200&&Number.isFinite(p.bytes)&&p.bytes>0)
  .slice(0,20).map(p=>({path:null,what:p.what,bytes:p.bytes}));
 return {at:data.at,percent,freed:Number.isFinite(data.freed_week)&&data.freed_week>0?data.freed_week:0,places};
}

// WHAT TAKES THE SPACE, for the owner, named by what it is: each folder directly in the mission
// control and in the assistant's home, each folder an add-on declared, the temporary folders, and on a
// Linux server Docker's storage, the logs and each account's home. Nested places are counted once.
const MISSION_CONTROL_NAMES={notebook:'your notebook','.godspeed':'Godspeed\'s working files and backups',archives:'your archives',routines:'the files your routines keep'};
const HOME_NAMES={sessions:'your assistant\'s conversation history',logs:'your assistant\'s logs',backups:'your assistant\'s backups',cron:'your routines\' records'};
export function spacePlaces({root,home,server,platform=process.platform,tmpdir=os.tmpdir(),systemTemp=SYSTEM_TEMP_FOLDERS,declared=[]}){
 const places=[],seen=new Set();
 const add=(p,what)=>{const r=real(p);if(r&&!seen.has(r)&&lstat(r)?.isDirectory()){seen.add(r);places.push({path:r,what});}};
 const children=(area,names,fallback)=>{const r=real(area);if(r)for(const name of readdir(r)||[])add(path.join(r,name),names[name]||fallback(name));};
 children(root,MISSION_CONTROL_NAMES,name=>`the ${name} folder of your mission control`);
 if(home)children(home,HOME_NAMES,name=>`the ${name} folder of your assistant`);
 // A declared place is only what its path can match: the rest of its fixed folder (the Forge's own
 // clones beside its work copies, say) is not what the add-on can make again.
 for(const folder of declared){
  const r=real(folder.base),s=r&&lstat(r);
  if(s?.isDirectory())places.push({path:r,what:folder.name,entries:declaredEntries(r,folder.parts,s.dev)});
 }
 for(const folder of tempFolders({server,platform,tmpdir,systemTemp}))add(folder,'temporary files that are in use or less than a week old');
 if(server&&platform==='linux'){
  add('/var/lib/docker','Docker\'s programs and their data');add('/var/lib/containerd','Docker\'s programs and their data, in containerd');
  add('/var/log','the server\'s logs');add('/root','the files of the server\'s administrator account');
  for(const user of readdir('/home')||[])add(path.join('/home',user),`the files of the account ${user}`);
 }
 return {places,areas:[root,home].filter(Boolean).map(p=>real(p)).filter(Boolean)};
}
export function biggestPlaces({places,areas},count=3){
 const skip=new Set([...places.flatMap(p=>p.entries||[p.path]),...areas]);
 const measure=p=>p.entries?p.entries.reduce((sum,entry)=>sum+folderBytes(entry,{skip}),0):folderBytes(p.path,{skip});
 return places.map(p=>({path:p.path,what:p.what,bytes:measure(p)})).filter(p=>p.bytes>0).sort((a,b)=>b.bytes-a.bytes).slice(0,count);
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
