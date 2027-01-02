import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { threadId } from 'node:worker_threads';
import { randomUUID, createHash } from 'node:crypto';
import { durable,durableRoots,durableFiles,recordsFolder,legacyRecordsFolder,isRecordPath } from '../file-policy.mjs';
import { walkBackup } from '../backup-walk.mjs';
import { watchTree } from '../watch-tree.mjs';
import { touchesSuggestions, suggestionChanges } from '../review-sources.mjs';
import { encode as encodeFile, decode as decodeFile, safe as safeName, candidate, fits, folderFor, nameFor, candidateName, systemPath, isReadable, key as nameKey, childrenOf, own } from './layout.mjs';
import { parse as parseYaml } from './yaml.mjs';

export const hash = value => createHash('sha256').update(Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
// The frontmatter block a record's file opens with, as layout.mjs reads it (decode()). Kept
// here for the arriving page that carries frontmatter of its own (#897).
const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n([\s\S]*))?$/;
// What an arriving page holds (#897): its body, and, when the page carries frontmatter of
// its own, the title, tags, favorite and pinned state it was written with. The note's body is
// the text below that frontmatter, so the record's frontmatter is written around the body
// and the file never ends up with two frontmatter blocks. Frontmatter that does not parse is
// left out; the file's name still names the note.
function arrivingPage(text,reason){
  if(text.charCodeAt(0)===0xfeff)text=text.slice(1);
  if(reason!=='Frontmatter without a record')return {content:text};
  const match=text.match(FRONTMATTER);
  if(!match)return {content:text};
  // One line break the closing --- already accounts for is dropped, so the body is what the
  // person wrote below the frontmatter, the way a record the notebook saves itself reads back.
  const value={content:(match[2]??'').replace(/^\r?\n/,'')};
  let data=null;try{data=parseYaml(match[1]??'');}catch{}
  if(!data||typeof data!=='object')return value;
  if(data.title!=null&&String(data.title).trim())value.title=String(data.title).trim();
  const listed=Array.isArray(data.tags)?data.tags:typeof data.tags==='string'?data.tags.split(','):[];
  const tags=listed.map(tag=>typeof tag==='string'?tag.trim():tag&&typeof tag==='object'&&typeof tag.name==='string'?tag.name.trim():'').filter(Boolean);
  if(tags.length)value.tags=tags;
  if(data.favorite===true)value.is_favorite=true;
  if(data.pinned===true)value.is_pinned=true;
  return value;
}
export const slug = value => String(value).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'record';
// For new ids and names: German letters spelled out and accents dropped, so a note called
// "Orthopäde Termin" is orthopaede-termin-..., not orthopa-de-termin-... (6 October 2026).
// slug() itself stays as it was, because facts keep the keys it made.
export const readableSlug = value => slug(String(value).replace(/[äÄ]/g, 'ae').replace(/[öÖ]/g, 'oe').replace(/[üÜ]/g, 'ue').replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, ''));
export const safe = safeName;
const sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
// Windows scanners can briefly hold a file during an atomic swap or a delete.
export function retrying(work,ms=1500){
  const deadline=Date.now()+ms;
  for(;;){try{return work();}catch(error){
    if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code)||Date.now()>=deadline)throw error;
    sleep(25);
  }}
}
// A rename is on disk only once the folder that names the file is: Linux keeps
// it in memory until that folder is synced (until 6 October 2026 only the file
// itself was). Windows cannot open a folder for this, and NTFS needs it not.
export function syncFolder(dir){
  if(process.platform==='win32')return;
  let fd;try{fd=fs.openSync(dir,'r');fs.fsyncSync(fd);}catch{}finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
}
// `sync: false` leaves the folder to the caller, who syncs each folder once
// after many writes (a transaction) instead of once per file. `expected` checks for
// changes after staging, within each rename attempt. The check and rename are separate syscalls.
export function atomic(file, text, { sync = true, mode = 0o666, expected } = {}) {
  const dir = path.dirname(file); fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    retrying(()=>{
      if(expected!==undefined){
        let current=null;
        try{current=fs.readFileSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(current===null||expected===null ? current!==expected : !current.equals(expected)){
          throw Error('The file changed while preparing its replacement. Retry the operation: '+file);
        }
      }
      fs.renameSync(tmp,file);
    });
  } catch (error) {
    // A temporary file left in notebook/ would be committed by sync as if it
    // were the owner's (until 6 October 2026 a failed write left it there).
    try{retrying(()=>fs.unlinkSync(tmp),500);}catch{}
    throw error;
  }
  if (sync) syncFolder(dir);
}
// ---- The writer lock ----------------------------------------------------
// One writer at a time, across every program that opens the workspace: the
// server, the sync worker, the command line, the backup thread. The lock file
// names its writer by process, thread and a token of this one acquisition.
const busy=()=>Object.assign(new Error('Workspace is being written by another process'),{code:'WRITER_BUSY'});
const heldLocks=new Set();
// Whether the writer a lock names is gone. Until 6 October 2026 only a process
// that no longer existed counted, so a lock whose number now belonged to an
// unrelated program (after a restart) blocked every save for good, and an
// empty one (a crash between creating and naming it) stopped the workspace
// from opening at all.
function lockIsStale(text,stat){
  let owner=null;try{owner=JSON.parse(text);}catch{}
  // A writer that has just created the lock may not have written its name
  // yet; one still nameless after ten seconds died in between.
  if(!owner||typeof owner!=='object'||!Number.isInteger(owner.pid)||owner.pid<=0)return Date.now()-stat.mtimeMs>=10000;
  const at=Number.isFinite(Date.parse(owner.at))?Date.parse(owner.at):stat.mtimeMs;
  // Written before this computer started: whoever has that number now is not its writer.
  if(at<Date.now()-os.uptime()*1000-60000)return true;
  if(owner.pid===process.pid){
    // This program's own number from before it started is a restarted
    // container's, which reuses numbers; a lock this very thread wrote and no
    // longer holds was left by a release that failed. Any other is another
    // thread of this program (the backup), alive.
    if(at<Date.now()-process.uptime()*1000-1000)return true;
    return typeof owner.token==='string'&&owner.thread===threadId&&!heldLocks.has(owner.token);
  }
  // EPERM: alive but not ours to signal (on Windows, the server the installer's task started).
  try{process.kill(owner.pid,0);return false;}catch(error){return error.code==='ESRCH';}
}
// The lock as it is now, read so that a file replaced while it was read is never taken for the one found.
function lookAt(lock){
  const before=fs.statSync(lock,{bigint:true}),text=fs.readFileSync(lock,'utf8'),after=fs.statSync(lock,{bigint:true});
  if(before.ino!==after.ino||before.mtimeNs!==after.mtimeNs||before.size!==after.size)return null;
  return {text,ino:after.ino,mtimeMs:Number(after.mtimeMs)};
}
// Takes over a lock its writer left behind, one program at a time. Until 6
// October 2026 two programs that both found the same dead writer each removed
// "its" lock, the second removing the first one's fresh lock, and then both
// wrote at once. Now the lock is read again under a short-lived break lock and
// removed only if it is still the very file, with the very bytes, found dead.
// Whatever races here reads as busy, which withLockAsync retries: true means
// the lock is gone and acquisition may be tried once more.
function takeOver(lock){
  let seen;try{seen=lookAt(lock);}catch(error){return error.code==='ENOENT';}
  if(!seen||!lockIsStale(seen.text,seen))return false;
  const breaker=lock+'.break',mine=randomUUID();let fd;
  try{fd=fs.openSync(breaker,'wx');}catch(error){
    // A break lock is held for a moment; one older than ten seconds belongs to
    // a program that died holding it. It is removed, and the next try breaks.
    if(error.code==='EEXIST')try{if(Date.now()-fs.statSync(breaker).mtimeMs>10000)fs.unlinkSync(breaker);}catch{}
    return false;
  }
  try{
    fs.writeFileSync(fd,mine);
    let again;try{again=lookAt(lock);}catch(error){return error.code==='ENOENT';}
    if(!again||again.ino!==seen.ino||again.text!==seen.text||!lockIsStale(again.text,again))return false;
    try{fs.unlinkSync(lock);}catch(error){return error.code==='ENOENT';}
    return true;
  }catch{return false;}
  finally{try{fs.closeSync(fd);}catch{}try{if(fs.readFileSync(breaker,'utf8')===mine)fs.unlinkSync(breaker);}catch{}}
}
// Releasing the lock must not fail on a scanner's brief hold: a lock left
// behind names this process, which is alive, so every later write elsewhere
// would wait on it. Only this acquisition's own lock is removed, never one
// another writer has put there since.
function release(lock,token,ino){
  let text,stat;try{stat=fs.statSync(lock,{bigint:true});text=fs.readFileSync(lock,'utf8');}catch(error){if(error.code==='ENOENT')return;throw error;}
  let owner=null;try{owner=JSON.parse(text);}catch{}
  if(owner?.token!==token&&!(owner===null&&ino&&stat.ino===ino))return;
  try{retrying(()=>fs.unlinkSync(lock),3000);}catch(error){if(error.code!=='ENOENT')throw error;}
}
function acquireLock(lock){
  const token=randomUUID();let fd;
  for(let tries=0;;tries++){
    try{fd=fs.openSync(lock,'wx');break;}catch(error){
      if(process.platform==='win32'&&['EPERM','EACCES','EBUSY'].includes(error.code))throw busy();
      if(error.code!=='EEXIST')throw error;
      if(tries||!takeOver(lock))throw busy();
    }
  }
  let ino;
  try{ino=fs.fstatSync(fd,{bigint:true}).ino;fs.writeFileSync(fd,JSON.stringify({pid:process.pid,thread:threadId,token,at:new Date().toISOString()}));fs.fsyncSync(fd);}
  catch(error){try{fs.closeSync(fd);}catch{}try{release(lock,token,ino);}catch{}throw error;}
  fs.closeSync(fd);heldLocks.add(token);return {token,ino};
}
// Synchronous callers use the same lock protocol and a bounded acquisition wait.
export function withFileLockSoon(lock,fn,{timeoutMs=30000}={}){
  const deadline=Date.now()+timeoutMs;
  let held;
  for(;;){
    try{held=acquireLock(lock);break;}
    catch(error){
      if(error.code!=='WRITER_BUSY'||Date.now()>=deadline)throw error;
      sleep(25+Math.floor(Math.random()*25));
    }
  }
  try{return fn();}
  finally{heldLocks.delete(held.token);release(lock,held.token,held.ino);}
}
async function waitForLock(lock,{signal,timeoutMs=30000}={}){
  const until=timeoutMs===Infinity?Infinity:Date.now()+timeoutMs;
  for(;;){
    signal?.throwIfAborted();let seen=null;try{seen=lookAt(lock);}catch(error){if(error.code==='ENOENT'){signal?.throwIfAborted();return;}}
    if(seen&&lockIsStale(seen.text,seen))return 'stale';
    if(Date.now()>=until)throw Error('Workspace is still being written. Your request has not been repeated.');
    await new Promise(resolve=>setTimeout(resolve,25));
  }
}
// A durable operation outside the notebook records can use the same stale-safe
// lock protocol as the workspace writer. Its caller chooses the lock's scope.
export async function withFileLockAsync(lock,fn,{signal,timeoutMs=30000}={}){
  const deadline=timeoutMs===Infinity?Infinity:Date.now()+timeoutMs;
  for(;;){
    signal?.throwIfAborted();let held;
    try{held=acquireLock(lock);}catch(error){
      if(error.code!=='WRITER_BUSY')throw error;
      const remaining=deadline===Infinity?Infinity:deadline-Date.now();
      if(remaining<=0)throw Error('Workspace is still being written. Your request has not been repeated.');
      if(await waitForLock(lock,{signal,timeoutMs:remaining})==='stale')await new Promise(resolve=>setTimeout(resolve,5+Math.random()*20));
      continue;
    }
    try{return await fn();}finally{heldLocks.delete(held.token);release(lock,held.token,held.ino);}
  }
}
// A record's file: readable Markdown with YAML frontmatter for what a person
// reads, JSON for machine bookkeeping (see layout.mjs). decode() throws an
// error whose code is NOT_RECORD for an owner's own Markdown page.
export const encode = encodeFile;
export const decode = decodeFile;
const posix = file => file.split(path.sep).join('/');
// The ids a record answered to before (a rename, a merge). Until 6 October
// 2026 they went into `aliases`, which for a person are nicknames and for a
// note Obsidian's alternative titles: two people called "Lexi" were then one
// identity twice, and the second could not be saved. Ids already written into
// aliases are still found, but names are never checked for uniqueness.
export const identityIds = record => [record.id, ...(record.former_ids || [])];
export const answersTo = (record, id) => record.id === id || (record.former_ids || []).includes(id) || (record.aliases || []).includes(id);
// A copy that shares the (immutable) strings: what structuredClone did per
// record and per read, at a fraction of the cost, since a note's text is
// most of its size.
// Own keys only, each set as data: a "__proto__" key is copied as a key, not
// made the copy's prototype (until 6 October 2026 it was).
export function copy(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(copy);
  const out = {}; for (const key of Object.keys(value)) own(out, key, copy(value[key])); return out;
}
// The records the store holds are frozen: they live as long as their files
// do not change, so code that changed one in place instead of a copy would
// change what the next save writes. It fails loudly instead.
// GODSPEED_FREEZE_RECORDS=0 turns this off.
const freezing = process.env.GODSPEED_FREEZE_RECORDS !== '0';
function deepFreeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const key of Object.keys(value)) deepFreeze(value[key]); } return value; }
// What is wrong with a set of records as a whole. Each problem carries a key
// that names it, so a write can tell the problems it would add from those the
// notebook already has.
function integrity(records){
  const problems=[],uids=new Map(records.map(r=>[r.uid,r]));
  const keys=new Set(records.flatMap(r=>[r.type+'/'+r.id,...[...(r.former_ids||[]),...(r.aliases||[])].map(a=>r.type+'/'+a)]));
  for(const r of records)for(const ref of r.references||[]){
    const target=ref.uid?uids.get(ref.uid):null;
    if(!(ref.uid?target&&target.type===ref.type&&answersTo(target,ref.id):keys.has(ref.type+'/'+ref.id)))problems.push({record:r.id,error:'Missing or inconsistent reference',reference:ref,key:['reference',r.type,r.id,ref.type,ref.id,ref.uid||'',ref.field||''].join('\0')});
  }
  const ids=new Set(),aliases=new Map();
  for(const r of records){
    if(ids.has(r.uid))problems.push({error:'Duplicate UUID',key:'uid\0'+r.uid});ids.add(r.uid);
    if(!r.removed_at)for(const alias of identityIds(r)){const key=r.type+'/'+String(alias).toLowerCase();if(aliases.has(key)&&aliases.get(key)!==r.uid)problems.push({error:'Ambiguous case-insensitive identity or alias',alias,key:'alias\0'+key});aliases.set(key,r.uid);}
  }
  return {problems,keys:new Set(problems.map(p=>p.key))};
}
const referenceProblems=checked=>checked.problems.filter(p=>p.error==='Missing or inconsistent reference').map(({key,...problem})=>problem);
// One durable file or folder copied into a backup. `copied` notes the file
// each copy was taken from, by its identity, size and times; one taken from a
// file unchanged since is not copied again. `seen` collects what is there now.
// (9 December 2026): a device-private path (the assistant's undo archive,
// assistant-state/history) is never copied. It grows without a bound, reached
// several gigabytes on a server, nothing reads it back, and seven nightly
// backups were each holding a full copy of it.
function copyInto(root,destination,name,copied,seen=null,links=null){
  walkBackup(root,name,{
    directory:folder=>fs.mkdirSync(path.join(destination,...folder.split('/')),{recursive:true}),
    link:link=>links?.add(link),
    file:(file,info)=>{
      const source=path.join(root,...file.split('/')),target=path.join(destination,...file.split('/'));
      seen?.add(file);
      if(sameFile(copied.get(file),info))return;
      fs.copyFileSync(source,target);
      // A file that changed while it was copied is copied again on the next look.
      let after=null;try{after=fs.lstatSync(source,{bigint:true});}catch{}
      copied.set(file,sameFile(info,after)?info:null);
    }
  });
}
export const sameFile=(a,b)=>!!a&&!!b&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
// ---- Reading is not a change (#1720) ------------------------------------------
// On Windows the folder watcher also reports a file whose last-access time was updated by a read (the
// notebook's own, a backup's, a virus scan's). Such an event must cost one stat, not a read. A file is
// the same file when its identity, size, write time and change time are the same as when its text was
// read. The change time moves on every real edit, also one that puts the old write time back, and a file
// replaced by another (rename) has another identity. The stat describes the bytes read: it is taken from
// the open file before and after the read, and kept only if both agree, so an edit made during the read
// is read again next time. A stat that cannot be trusted (no change time, identity 0 as some network
// drives give, a change time in the future) keeps nothing, and the file is read as before. A change time
// less than IDENTITY_SETTLE_MS old is not kept either: a file system with a coarse clock (two seconds on
// FAT, a few milliseconds on Linux) could give an edit made right after the read the same times.
export const IDENTITY_SETTLE_MS=2000;
const identityOf=stat=>stat&&typeof stat.ino==='bigint'&&stat.ino!==0n&&typeof stat.ctimeNs==='bigint'&&stat.ctimeNs>0n&&typeof stat.mtimeNs==='bigint'&&stat.mtimeNs>0n?{ino:stat.ino,size:stat.size,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs}:null;
const settled=(id,at)=>!!id&&id.ctimeNs/1000000n+BigInt(IDENTITY_SETTLE_MS)<=BigInt(at);
// The identity to keep for a stat taken now (for a file that was decided about without being read).
export const identityNow=stat=>{const id=identityOf(stat);return id&&settled(id,Date.now())?id:null;};
// True when the file at `file` still has this identity. One lstat; false when it cannot tell.
export function unchangedFile(file,id){
  if(!id)return false;
  let stat;try{stat=fs.lstatSync(file,{bigint:true});}catch{return false;}
  return sameFile(id,stat);
}
// The file's text and the identity that describes exactly these bytes (null when none can be trusted).
export function readWithIdentity(file){
  const at=Date.now(),fd=fs.openSync(file,'r');
  try{
    const before=fs.fstatSync(fd,{bigint:true}),text=fs.readFileSync(fd,'utf8'),after=fs.fstatSync(fd,{bigint:true}),id=identityOf(before);
    return {text,id:id&&settled(id,at)&&sameFile(id,after)?id:null};
  }finally{try{fs.closeSync(fd);}catch{}}
}
// The same, side by side with others: for reading ahead.
async function readWithIdentityAsync(file){
  const at=Date.now(),handle=await fs.promises.open(file,'r');
  try{
    const before=await handle.stat({bigint:true}),text=await handle.readFile('utf8'),after=await handle.stat({bigint:true}),id=identityOf(before);
    return {text,id:id&&settled(id,at)&&sameFile(id,after)?id:null};
  }finally{try{await handle.close();}catch{}}
}
// How many files are read at once when the store reads ahead. 16 is where the measured gain on Windows
// (10 ms alone, 1.0 to 1.4 ms each with 8 to 32 at once, because a virus scanner looks at each open) stops.
export const READ_AHEAD_LIMIT=16;
// The short rule for a folder event (see applyDirty) is used only where it is known to be right: Windows names
// the folder after a file is added in it and gives a change for it. Elsewhere a folder event is walked as ever.
const SHORT_FOLDER_RULE=process.platform==='win32';
// For each folder: the files the store holds directly in it (name -> file path) and the subfolders it knows.
function folderKids(entries,folders){
  const kids=new Map(),of=dir=>{let k=kids.get(dir);if(!k)kids.set(dir,k={files:new Map(),dirs:new Set()});return k;};
  for(const [file,entry] of entries){const at=entry.name.lastIndexOf('/');of(at<0?'':entry.name.slice(0,at)).files.set(entry.name.slice(at+1),file);}
  for(const name of folders.keys()){const at=name.lastIndexOf('/');of(at<0?'':name.slice(0,at)).dirs.add(name.slice(at+1));}
  return kids;
}
// A folder's inode, kept to tell the same folder from another put in its place; none when it is 0 or cannot be read.
function rememberFolder(folders,name,dir){try{const ino=fs.lstatSync(dir,{bigint:true}).ino;if(ino!==0n)folders.set(name,ino);}catch{}}
// Every record file under the notebook folder, at any depth: [file, name] pairs. Dot folders (an editor's
// own settings, its trash) and linked folders are not the notebook's.
function listRecordFiles(recordsRoot,folders=null,failed=null){
  const files=[],walk=(dir,relative)=>{
    let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return;if(failed&&relative){failed.push(relative);return;}throw error;}
    for(const entry of entries){
      if(entry.name.startsWith('.')||entry.isSymbolicLink())continue;
      const name=relative?relative+'/'+entry.name:entry.name,file=path.join(dir,entry.name);
      if(entry.isDirectory()){if(folders)rememberFolder(folders,name,file);walk(file,name);}else if(entry.isFile()&&candidate(name))files.push([file,name]);
    }
  };
  walk(recordsRoot,'');
  return files;
}
// Reads the files with `limit` reads open at once, only at start (Store.open), before anything can save: a
// handle kept open across awaits makes a note's atomic rename fail on Windows, and a save that waits for it
// on the same thread would wait for ever. Returns
// them as a Map from file to {text,id}. scan() stays synchronous and uses what is here instead of reading
// a file itself, after checking by one stat that the file is still the one that was read. Why this and not a
// worker thread or an async scan: scan() is called all over the program in straight-line code, and the time
// goes to the wait in each open, which any number of reads in flight shares. A file that fails or vanishes
// is simply left out; scan() reads it as it always did.
export async function readAheadOf(recordsRoot,limit=READ_AHEAD_LIMIT){
  const files=listRecordFiles(recordsRoot),ahead=new Map(),io=fs.promises;let next=0;
  const worker=async()=>{
    while(next<files.length){
      const [file]=files[next++];
      try{
        ahead.set(file,await readWithIdentityAsync(file));
      }catch{}
    }
  };
  await Promise.all(Array.from({length:Math.max(1,Math.min(limit,files.length))},worker));
  return ahead;
}
// A file's bytes, or null when there is none.
function readOrNull(file){try{return fs.readFileSync(file);}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}}
const MISSING='missing';
function stateOf(file){try{return hash(fs.readFileSync(file));}catch(error){return error.code==='ENOENT'||error.code==='ENOTDIR'?MISSING:error.code==='EISDIR'?'folder':'unreadable';}}
const finished=dir=>fs.existsSync(path.join(dir,'completed'))||fs.existsSync(path.join(dir,'rolled-back'));
// The order transactions were prepared in, which is the order they are
// replayed in. One prepared before 6 October 2026 is placed by when it was.
let sequence=0;
const nextOrder=()=>String(Date.now()).padStart(15,'0')+'-'+String(++sequence).padStart(9,'0');
function preparedOrder(dir){
  const file=path.join(dir,'prepared');
  try{const order=JSON.parse(fs.readFileSync(file,'utf8'))?.order;if(typeof order==='string')return order;}catch{}
  try{return String(Math.floor(fs.statSync(file).mtimeMs)).padStart(15,'0')+'-0';}catch{return '';}
}
// How long a nightly routine waits for its turn at the writer lock, in milliseconds (#1657).
export const NIGHTLY_LOCK_WAIT_MS = 60000;
export class Store {
  // waitMs: when set, every lock this store takes, the one the constructor takes included, waits up to that long
  // for the writer instead of failing at once as 'Workspace is being written by another process'. The nightly
  // scripts ask for it (since 22 December 2026, #1657); everyone else keeps the immediate failure.
  // A store given no waitMs reads GODSPEED_LOCK_WAIT_MS, which the routine runner sets for every routine
  // (routine-scripts/godspeed_routines.py, #1717); an explicit waitMs, 0 included, always wins. The
  // setting is capped, so a wrong value cannot hold a program for longer than a routine's own limit.
  constructor(root, { device = 'local', failAfter = null, watch = false, waitMs, ahead = null } = {}) {
    this.ahead = ahead;
    if (waitMs === undefined) waitMs = Math.min(Number(process.env.GODSPEED_LOCK_WAIT_MS) || 0, 5 * NIGHTLY_LOCK_WAIT_MS);
    this.lockWaitMs = waitMs > 0 ? waitMs : 0;
    this.root = path.resolve(root); this.device = safe(device); this.failAfter = failAfter;
    this.recordsRoot = path.join(this.root, recordsFolder); this.state = path.join(this.root, '.godspeed');
    fs.mkdirSync(this.state, { recursive: true });
    this.withLock(() => { this.moveLegacyRecords(); fs.mkdirSync(this.recordsRoot, { recursive: true }); this.recover(); });
    if (watch) this.watch(); else this.scan();
    this.ahead = null;
  }
  // Opens a store the way `new Store` does, after reading its files side by side (readAheadOf). The notebook
  // server starts this way: one file at a time took over eight minutes on a PC with a virus scanner and 46,759
  // files, sixteen at a time took 24 seconds.
  static async open(root, options = {}) {
    let ahead = null;
    try { ahead = await readAheadOf(path.join(path.resolve(root), recordsFolder)); } catch {}
    return new Store(root, { ...options, ahead });
  }
  // Records lived in records/ until 2026-10-05. A workspace that still has that
  // folder, and no notebook folder yet, has it renamed once, before any pending
  // transaction is replayed into it.
  moveLegacyRecords() {
    const legacy = path.join(this.root, legacyRecordsFolder);
    if (fs.existsSync(this.recordsRoot) || !fs.existsSync(legacy) || !fs.lstatSync(legacy).isDirectory()) return;
    fs.renameSync(legacy, this.recordsRoot);
  }
  // waitMs: how long to wait for the writer; 0 tries once. It defaults to this store's own wait (#1657), and
  // withLockAsync passes 0 because it does its own waiting. Views that override withLock with a one-argument
  // function (staged views, read-only copies) ignore it and keep working.
  withLock(fn,{waitMs=this.lockWaitMs}={}) {
    if(waitMs)return this.withLockSoon(fn,{timeoutMs:waitMs});
    const lock=path.join(this.state,'workspace.lock'),held=acquireLock(lock);
    this.holding=(this.holding||0)+1;
    try{return fn();}
    finally{this.holding--;heldLocks.delete(held.token);release(lock,held.token,held.ino);}
  }
  // Waits until the writer lock is free, or its writer gone ('stale': the next
  // acquisition takes it over).
  async waitForWriter({signal,timeoutMs=30000}={}) {
    return waitForLock(path.join(this.state,'workspace.lock'),{signal,timeoutMs});
  }
  async withLockAsync(fn,{signal,timeoutMs=30000}={}) {
    const deadline=Date.now()+timeoutMs;
    for(;;){
      signal?.throwIfAborted();let entered=false;
      try{return this.withLock(()=>{entered=true;return fn();},{waitMs:0});}
      catch(error){
        // Retry only acquisition. Once a transaction callback has started, its
        // failure is uncertain and must never replay its work automatically.
        if(entered||error.code!=='WRITER_BUSY')throw error;
        const remaining=deadline-Date.now();if(remaining<=0)throw Error('Workspace is still being written. Your request has not been repeated.');
        // A stale lock another program is taking over this very moment: a short pause, not a busy loop.
        if(await this.waitForWriter({signal,timeoutMs:remaining})==='stale')await new Promise(resolve=>setTimeout(resolve,5+Math.random()*20));
      }
    }
  }
  // The writer lock, waited for synchronously at a moment that must not be
  // thrown away (a backup's snapshot): a save or a sync round holding it now is
  // over in moments, like sync's lockSoon. Retries acquisition for a bounded
  // time, then gives up as withLock would. Only acquisition is retried; once
  // the work has started its failure is never repeated (7 October 2026: a
  // backup threw its whole copy away when anything held the lock at the
  // snapshot).
  withLockSoon(fn,{timeoutMs=30000}={}){
    return withFileLockSoon(path.join(this.state,'workspace.lock'),()=>{
      this.holding=(this.holding||0)+1;
      try{return fn();}
      finally{this.holding--;}
    },{timeoutMs});
  }
  // Where a record's file is now, or where a new one would be written.
  file(record) {
    if (!this.records) this.scan();
    const current = this.fileOf.get(record.type + '/' + record.id);
    if (current) return current;
    return path.join(this.recordsRoot, ...this.planPaths([record]).targets.get(record.type + '/' + record.id).split('/'));
  }
  // One read of the vault serves every step inside. A note save read all of it
  // four times - once to find the record, once per get, twice in the commit -
  // and on a real workspace that was almost the whole cost of saving. Nothing
  // else can write while the caller holds the workspace lock, so re-reading
  // between those steps could not learn anything new. A write still refreshes
  // the view itself, through scan(true), before anyone reads what it wrote.
  snapshot(fn) {
    if (this.snapshotDepth) return fn();
    this.scan(); this.snapshotDepth = 1;
    try { return fn(); } finally { this.snapshotDepth = 0; }
  }
  // A program that watches the vault (the notebook server) may let reads reuse
  // the last full read for `reuseFor` milliseconds, and calls invalidate() on
  // every change it sees. Reads made while this process holds the writer lock
  // always read the vault as it is, so a write never acts on a reused view.
  invalidate() { this.stale = true; }
  scan(force = false) {
    if (this.snapshotDepth && !force && this.records) return this.records;
    // A store that watches the folder (the notebook server) re-reads only the
    // files the watcher or another writer's change journal named. Reading all
    // of them per request is what held the server: on a real imported
    // workspace (16,000 files, 114 MB) a read took longer than the two
    // seconds it was allowed to be reused, so an open dashboard kept the
    // server reading for 138 of 240 seconds and the health check waited 30.
    if (!force && this.watching && this.records) { this.readJournal(); if (this.checking && this.holding && this.checkEpoch === this.checkingEpoch) this.dirtyAll = true; if (!this.dirtyAll) { this.applyDirty(); this.settlePages(); return this.records; } force = true; }
    if (!force && this.reuseFor && this.records && !this.holding && !this.stale && Date.now() - this.scannedAt < this.reuseFor) return this.records;
    // If the look below throws (a folder that cannot be listed for a moment), nothing is lost: the next scan
    // looks again, and the names that were waiting are still waiting.
    const waiting = this.dirty ? [...this.dirty] : [], waitingExact = this.mustRead ? [...this.mustRead] : [];
    this.stale = false; this.scannedAt = Date.now(); this.dirtyAll = false; this.dirty?.clear(); this.checkEpoch = (this.checkEpoch || 0) + 1;
    // How often the vault was actually read, which is what a save costs.
    this.reads = (this.reads || 0) + 1;
    const folders=new Map(),prior=this.entries||new Map(),entries=new Map();
    try{
      // A watching store that already holds entries does not fail because one folder cannot be listed for a
      // moment: what it holds under that folder stays, the rest is looked at, and the folder is looked at again
      // later. (The very first read throws, as ever; a save would otherwise meet the same error every time.)
      const failed=this.watching&&this.entries?[]:null;
      const files=listRecordFiles(this.recordsRoot,folders,failed);
      for(const [file,name] of files){const entry=this.readEntry(file,name,prior.get(file));if(entry)entries.set(file,entry);}
      if(failed?.length){
        const under=name=>failed.some(f=>!f||name===f||name.startsWith(f+'/'));
        for(const [file,entry] of prior)if(!entries.has(file)&&under(entry.name))entries.set(file,entry);
        for(const [name,ino] of this.folderIds||[])if(!folders.has(name)&&under(name))folders.set(name,ino);
        // A name that was waiting and lies there waits on, with its mark.
        for(const name of waiting)if(under(name))(this.unlisted||=new Map()).set(name,waitingExact.includes(name)||!!this.unlisted.get(name));
        this.lookLater(failed);
      }
    }catch(error){
      this.dirtyAll=true;if(this.dirty)for(const name of waiting)this.dirty.add(name);
      if(waitingExact.length){this.mustRead||=new Set();for(const name of waitingExact)this.mustRead.add(name);}
      throw error;
    }
    this.entries=entries;this.folderIds=folders;this.ahead=null;
    this.derive();
    this.settlePages();
    return this.records;
  }
  // One file as the store holds it: its text and either its record, the fact
  // that it is an owner's own page, or the problem that keeps it from being
  // read. The text is kept so that a file reported as changed but holding the
  // same bytes costs one read and nothing more. A file whose identity is the one
  // held (see "Reading is not a change") is not read at all; `exact` makes it read
  // the actual bytes whatever the identity says.
  readEntry(file,name,previous,stat=null,exact=false){
    const ahead=this.ahead?.get(file);if(ahead)this.ahead.delete(file);
    // The same file as when it was read (identity, size, write time and change time): nothing to read.
    if(!exact&&previous?.id&&previous.name===name&&(stat?sameFile(previous.id,stat):unchangedFile(file,previous.id)))return previous;
    let text,id=null;
    if(!exact&&ahead&&unchangedFile(file,ahead.id)){text=ahead.text;id=ahead.id;}
    else try{({text,id}=readWithIdentity(file));}catch(error){if(error.code==='ENOENT'||error.code==='EISDIR'||error.code==='ENOTDIR')return null;return {name,problem:error.message};}
    if(previous&&previous.text===text&&previous.name===name){previous.id=id;return previous;}
    try{const record=decode(text,file);record._hash=hash(encode(record));if(freezing)deepFreeze(record);return {name,text,id,record};}
    catch(error){
      // An owner's own page in the notebook folder is not a record. A file
      // that held a record a moment ago and lost its frontmatter is.
      if(error.code==='NOT_RECORD'&&(previous?.record||previous?.lost))return {name,text,id,lost:true,was:previous.record||previous.was,reason:error.message,problem:'This file held a record and lost its frontmatter'};
      if(error.code==='NOT_RECORD')return {name,text,id,document:true,reason:error.message};
      return {name,text,id,problem:error.message};
    }
  }
  // The store's view from what it holds per file. No file is read here.
  derive(){
    const before=this.records;
    const records = new Map(), problems = [], uids = new Map(), aliases = new Map(), fileOf = new Map(), keyOfUid = new Map(), documents = new Set();
    // Which file names are in use, compared as a file system that ignores case
    // would (null for a page that is not a record), and who holds each file.
    const pathIndex=new Map(),keyOfFile=new Map(),index=(name,key)=>{const k=nameKey(name),list=pathIndex.get(k);if(list)list.push(key);else pathIndex.set(k,[key]);};
    for(const [file,entry] of this.entries){
      if(entry.document){documents.add(file);index(entry.name,null);continue;}
      if(entry.problem){problems.push({file,error:entry.problem});continue;}
      try{
        const record=entry.record,key=record.type+'/'+record.id;
        if (uids.has(record.uid)) problems.push({ file, error: 'Duplicate UUID', other: uids.get(record.uid) });
        uids.set(record.uid, key); records.set(key, record); fileOf.set(key, file); keyOfUid.set(record.uid, key); keyOfFile.set(file, key); index(entry.name, key);
        for (const alias of record.removed_at ? [] : identityIds(record)) {
          const akey = record.type + '/' + alias.toLowerCase();
          if (aliases.has(akey) && aliases.get(akey) !== key) problems.push({ file, error: 'Ambiguous alias', alias });
          aliases.set(akey, key);
        }
      }catch(e){problems.push({file,error:e.message});}
    }
    this.records = records; this.fileOf = fileOf; this.keyOfUid = keyOfUid; this.pathIndex = pathIndex; this.keyOfFile = keyOfFile; this.documents = documents; this.problems = problems; this.lastScan = new Date().toISOString();
    // A page without a record's frontmatter that the notebook has not decided about yet (897):
    // one that arrives from outside becomes a note, one the notebook saw before it first looked
    // stays the owner's own page. Nothing here writes; the adoption happens in settlePages(),
    // which never runs under the writer lock a save or a commit is holding.
    if(this.watching&&this.knownPages){
      const seen=new Set();
      for(const [file,entry] of this.entries){
        if(entry.lost&&this.rewrittenNote(entry)&&entry.text.trim())this.pendingAdoption?.add(file);
        if(!entry.document)continue;
        const relative=posix(path.relative(this.recordsRoot,file)),k=nameKey(relative);seen.add(k);
        if(this.knownPages.has(k))continue;
        if(this.adoptablePage(entry))this.pendingAdoption?.add(file);
        else{this.knownPages.set(k,relative);this.pagesDirty=true;}
      }
      if(this.knownPages.size>seen.size)for(const k of [...this.knownPages.keys()])if(!seen.has(k)){this.knownPages.delete(k);this.pagesDirty=true;}
    }
    const checked=integrity([...records.values()]);this.integrityFor=records;this.integrityNow=checked;
    this.problems.push(...referenceProblems(checked),...this.setAsideProblems());
    this.byTypeCache=null;this.byTypeFor=records;
    if(before&&this.listeners?.size)this.announce(before,records);
    return records;
  }
  // Kept under its old name for the tests that count what the store holds.
  get decodedCache(){return this.entries;}
  // Records of one type, without filtering every record of every type.
  ofType(type){
    // A transaction's or a guard's view (Object.create of the store) holds a
    // records map of its own and changes it in place: no cache for those.
    if(this.byTypeFor!==this.records)return [...this.records.values()].filter(r=>r.type===type);
    if(!this.byTypeCache){this.byTypeCache=new Map();for(const record of this.records.values()){let list=this.byTypeCache.get(record.type);if(!list)this.byTypeCache.set(record.type,list=[]);list.push(record);}}
    return this.byTypeCache.get(type)||[];
  }
  // Who wants to hear which records changed (the search index): the records
  // now current, and the records gone or removed since the last view.
  onChange(listener){(this.listeners||=new Set()).add(listener);return ()=>this.listeners.delete(listener);}
  announce(before,after){
    const changed=[],gone=[];
    for(const [key,record] of after){const old=before.get(key);if(!old||old._hash!==record._hash)changed.push(record);}
    for(const [key,record] of before)if(!after.has(key)||after.get(key).uid!==record.uid)gone.push(record);
    if(!changed.length&&!gone.length)return;
    for(const listener of this.listeners)try{listener({changed,gone});}catch{}
  }
  // ---- Watching the folder -------------------------------------------------
  // The notebook server watches notebook/ and tells the store which files
  // changed; the store then reads only those. Writers in other processes (the
  // sync worker, the command line) also append the files they wrote to a
  // change journal, so a write made under the workspace lock sees them at
  // once, before the watcher has delivered its events.
  watch(){
    if(this.watching)return;
    this.dirty=new Set();this.dirtyAll=false;
    this.journalFile=path.join(this.state,'changes.log');
    // The pages the notebook has already decided about (#897): a page without a record's
    // frontmatter that the notebook saw before its first look at this machine stays the
    // owner's own page; anything that arrives after that becomes a note. Kept per machine
    // in the state folder, never carried between them.
    this.pageFile=path.join(this.state,'owner-pages.json');
    this.knownPages=new Map();this.pendingAdoption=new Set();this.adopting=false;this.pagesDirty=false;this.pagesKnown=false;
    try{const saved=JSON.parse(fs.readFileSync(this.pageFile,'utf8'));if(saved&&saved.format===1&&Array.isArray(saved.pages)){for(const page of saved.pages)this.knownPages.set(nameKey(String(page)),String(page));this.pagesKnown=true;}}catch{}
    // Watch first, then note the journal, then read everything: a change made
    // in between is at worst read twice, never missed.
    const start=()=>{
      try{
        this.watcher=watchTree(this.recordsRoot,(event,name)=>this.touched(name==null?null:String(name),false,event));
        this.watcher.on('error',()=>{this.flood();try{this.watcher.close();}catch{}this.watcher=null;this.rewatch=setTimeout(start,1000);this.rewatch.unref?.();});
        // A recovery re-arm is not a startup: the watcher starts without
        // announcing what is already there, so whatever was written while the
        // last watcher was dark is reported by no event and is reached only
        // when the next scan reads everything. At the first start the
        // scan(true) below reads everything anyway.
        this.flood();
      }catch{this.flood();this.rewatch=setTimeout(start,1000);this.rewatch.unref?.();}
    };
    fs.mkdirSync(this.recordsRoot,{recursive:true});start();
    this.journalAt=this.journalPosition();
    // Watching is said before the first read so that the pages it finds are decided about
    // here (a page that arrived while the notebook was stopped becomes a note now).
    this.watching=true;this.scan(true);
  }
  unwatch(){this.watching=false;this.checkEpoch=(this.checkEpoch||0)+1;clearTimeout(this.rewatch);clearTimeout(this.retryLook);this.retryLook=null;try{this.watcher?.close();}catch{}this.watcher=null;if(this.pagesDirty)this.persistPages();}
  // A page (a Markdown file without a record's frontmatter) the notebook would make a note of:
  // one the person or a tool wrote into the notes folder, never one in the system folder and
  // never a page of the retired Lexicon, which stays the owner's own page for good.
  adoptablePage(entry){
    return entry.document&&entry.name.endsWith('.md')&&!entry.name.split('/').includes('_system')
      &&(entry.reason==='No frontmatter'||entry.reason==='Frontmatter without a record');
  }
  // A note's file rewritten from outside as plain text: the text still belongs to the note that
  // was in that file, so it is taken into that note (only notes; other types hold fields a
  // plain text cannot carry).
  rewrittenNote(entry){
    return entry.was?.type==='notes'&&this.adoptablePage({document:true,name:entry.name,reason:entry.reason});
  }
  // Runs after a read that may have found pages. Never under the writer lock and never twice
  // at once: a save's scan calls here while the lock is held and lets a later scan decide.
  settlePages(){
    if(!this.watching||this.adopting||this.holding||!this.entries)return;
    if(!this.pagesKnown){
      // The first look on this machine: the pages already here are recorded and left as they
      // are, so an update never rewrites them; what arrives from now on becomes a note.
      for(const [file,entry] of this.entries)if(entry.document){const relative=posix(path.relative(this.recordsRoot,file));this.knownPages.set(nameKey(relative),relative);}
      this.pagesKnown=true;this.pendingAdoption.clear();this.persistPages();
      return;
    }
    if(this.pendingAdoption.size){try{this.adoptPending();}catch{}}
    else if(this.pagesDirty)this.persistPages();
  }
  // Makes the queued pages notes. Each page's words, name and place are kept: the record is
  // written into the very file, with the page's whole text as the note's body and the file's
  // folder as the note's folder, so nothing moves and nothing is lost.
  adoptPending(){
    const files=[...this.pendingAdoption];this.pendingAdoption.clear();this.adopting=true;
    try{
      const records=[],paths=new Map(),kept=new Map();
      this.withLock(()=>{
        for(const file of files){
          const entry=this.entries.get(file);
          if(!entry||!(entry.document||(entry.lost&&this.rewrittenNote(entry))))continue; // gone, or a record's file now
          let text=null;try{text=fs.readFileSync(file,'utf8');}catch{continue;}
          let reason=null;try{decode(text,file);}catch(error){if(error.code==='NOT_RECORD')reason=error.message;}
          if(!reason||!this.adoptablePage({document:true,name:entry.name,reason})){if(!entry.lost)kept.set(file,entry);continue;}
          const relative=posix(path.relative(this.recordsRoot,file));
          if(entry.lost){
            const record=this.prepare('notes',arrivingPage(text,reason),entry.was);
            records.push(record);paths.set('notes/'+record.id,relative);continue;
          }
          const parts=relative.split('/');
          // A page in Trash/ was trashed where it was written; the rest of its folder is the
          // note's folder. Any other folder is the note's folder as it is spelled on disk.
          const folder=parts.slice(0,-1).join('/'),trashed=folder==='Trash'||folder.startsWith('Trash/');
          let stat=null;try{stat=fs.statSync(file);}catch{continue;}
          const value={folder_path:(trashed?folder.slice('Trash'.length):folder).replace(/^\//,''),created_at:new Date(stat.mtimeMs).toISOString(),...arrivingPage(text,reason)};
          if(!value.title)value.title=parts.at(-1).replace(/\.md$/,'')||'Untitled';
          if(trashed)value.is_trashed=true;
          const record=this.prepare('notes',value);
          records.push(record);paths.set('notes/'+record.id,relative);
        }
        if(records.length)this.commit(records,{paths,cascade:false});
      });
      // A page left unadopted (the retired Lexicon's, a JSON one) is decided about too, so it
      // is never asked about again.
      for(const [file] of kept){const relative=posix(path.relative(this.recordsRoot,file)),k=nameKey(relative);if(!this.knownPages.has(k)){this.knownPages.set(k,relative);this.pagesDirty=true;}}
      this.persistPages();
    }catch(error){
      // The workspace was being written, or the write was refused: the pages stay queued for
      // the next read to try again, and no page is left half decided about.
      for(const file of files){const entry=this.entries.get(file);if(entry?.document||entry?.lost)this.pendingAdoption.add(file);}
      throw error;
    }finally{this.adopting=false;}
  }
  persistPages(){
    if(!this.pageFile)return;
    try{atomic(this.pageFile,JSON.stringify({format:1,pages:[...this.knownPages.values()].sort()})+'\n');this.pagesDirty=false;}catch{}
  }
  // A path relative to notebook/; null means "something changed, I cannot
  // say what" (an overflowing watcher), which costs one full read.
  // `exact`: another program named it in the change journal, so its bytes are read whatever its attributes say
  // (a network drive may keep showing the attributes it had).
  // `kind`: the watcher's event type ('change' or 'rename'); a name without a known type counts as a rename (the
  // journal, verify(), the check, other callers). A folder named by a change only has its listing compared with
  // what is held (see applyDirty); one named by a rename, or by a rename and a change in one batch, is walked.
  touched(name,exact=false,kind=null){
    if(name==null){this.flood();return;}
    const relative=name.split('\\').join('/').replace(/^\/+/,'');
    if(!relative){this.flood();return;}
    if(relative.split('/').some(part=>part.startsWith('.')))return;
    this.dirty.add(relative);if(exact)(this.mustRead||=new Set()).add(relative);
    if(kind==='change'){if(!this.renamed?.has(relative))(this.changeOnly||=new Set()).add(relative);}
    else{(this.renamed||=new Set()).add(relative);this.changeOnly?.delete(relative);}
  }
  // The watcher said "something changed, I cannot say what" (a read of the whole folder by a backup or a scanner
  // overflows it), or it was lost and came back. A watching store then looks at every file's attributes in the
  // background and names the ones that are new, missing or different; it opens no record file, so no save can
  // meet an open handle, and the thread is never held for long (a synchronous look took 13 to 14 s on 46,780
  // files). A flood during a check means one more check afterwards. A scan() with the writer lock held, or with
  // `force`, does the full synchronous look as ever, so a save always acts on what is really there. A check that
  // fails falls back to that look.
  flood(){
    if(!this.watching||!this.entries){this.dirtyAll=true;return;}
    if(this.checking){this.checkAgain=true;return;}
    this.checkAgain=false;
    const epoch=this.checkEpoch||0;this.checkingEpoch=epoch;
    this.checking=this.lookAround(epoch).then(()=>false,()=>{this.dirtyAll=true;return false;}).then(()=>{
      this.checking=null;
      if(this.watching&&this.checkAgain){this.checkAgain=false;this.flood();}
      // What the check named is read now, as an ordinary event would be, so the index and the owner's pages follow.
      if(this.watching&&!this.checking&&(this.dirty.size||this.dirtyAll)){try{this.scan();}catch{}}
    });
  }
  // A folder that could not be listed is looked at again after a pause, by one more background check: after 10 s,
  // then after twice as long each time, up to ten minutes, until every folder could be listed again. One that is
  // locked for days must not make another wait that long, so a folder not known as locked starts again at 10 s.
  // The names an event or another program's journal gave for a locked folder wait for the same look (`unlisted`).
  lookLater(folders){
    if(!this.watching)return;
    const known=this.locked||=new Set(),fresh=folders.filter(folder=>!known.has(folder));for(const folder of fresh)known.add(folder);
    if(fresh.length)this.lookPause=0;else if(this.retryLook)return;
    clearTimeout(this.retryLook);const pause=this.lookPause||10000;this.lookPause=Math.min(pause*2,600000);
    this.retryLook=setTimeout(()=>{
      this.retryLook=null;if(!this.watching)return;
      const names=this.unlisted||new Map();this.unlisted=null;for(const [name,exact] of names)this.touched(name,exact);
      this.flood();
    },pause);this.retryLook.unref?.();
  }
  async lookAround(epoch){
    const io=fs.promises,files=[],unlistable=[],here=()=>this.watching&&(this.checkEpoch||0)===epoch;
    const walk=async(dir,relative)=>{
      let entries;try{entries=await io.readdir(dir,{withFileTypes:true});}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return;unlistable.push(relative);return;}
      const folders=[];
      for(const entry of entries){
        if(entry.name.startsWith('.')||entry.isSymbolicLink())continue;
        const name=relative?relative+'/'+entry.name:entry.name,file=path.join(dir,entry.name);
        if(entry.isDirectory())folders.push([file,name]);else if(entry.isFile()&&candidate(name))files.push([file,name]);
      }
      for(const [file,name] of folders){if(!here())return;await walk(file,name);}
    };
    await walk(this.recordsRoot,'');
    if(!here())return;
    const seen=new Set(),named=[];let next=0;
    const worker=async()=>{
      while(next<files.length&&here()){
        const [file,name]=files[next++];seen.add(file);
        const entry=this.entries.get(file);
        let stat=null;try{stat=await io.lstat(file,{bigint:true});}catch(error){if(error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;}
        if(!stat)continue;
        if(!(entry&&entry.id&&entry.name===name&&sameFile(entry.id,stat)))named.push(name);
      }
    };
    await Promise.all(Array.from({length:Math.max(1,Math.min(READ_AHEAD_LIMIT,files.length))},worker));
    if(!here())return;
    for(const name of named)this.touched(name);
    const kept=name=>unlistable.some(f=>!f||name===f||name.startsWith(f+'/')); // '' is the notebook folder itself
    for(const [file,entry] of this.entries)if(!seen.has(file)&&!kept(entry.name))this.touched(entry.name);
    this.locked=new Set(unlistable.filter(f=>this.locked?.has(f)));if(unlistable.length)this.lookLater(unlistable);else this.lookPause=0;
  }
  applyDirty(){
    if(!this.dirty.size)return false;
    const names=[...this.dirty],mustRead=this.mustRead||new Set(),exact=new Set(),changeOnly=SHORT_FOLDER_RULE?(this.changeOnly||new Set()):new Set();this.dirty.clear();this.mustRead=null;this.changeOnly=null;this.renamed=null;
    // Only the files these names mean are listed: every save of the notebook's own comes back here
    // as an event, and until 28 December 2026 each one listed every file it holds.
    const byKey=new Map(names.map(name=>[nameKey(name),[]]));for(const [file,entry] of this.entries)byKey.get(nameKey(entry.name))?.push(file);
    // A name as its folder spells it now, or null. On a file system that
    // ignores case, plan.md still opens after another program renamed it
    // Plan.md, so a name only counts once its folder lists it that way: until
    // 6 October 2026 the store then held the record under both spellings, as
    // a duplicate.
    const listings=new Map(),gone=error=>error.code==='ENOENT'||error.code==='ENOTDIR',listing=dir=>{if(!listings.has(dir)){let list=null;try{list=fs.readdirSync(dir);}catch(error){if(!gone(error))unlistable.add(path.relative(this.recordsRoot,dir).split(path.sep).join('/'));list=gone(error)?null:undefined;}listings.set(dir,list&&{list,set:new Set(list)});}return listings.get(dir);};
    // A folder that is there and cannot be listed for a moment (another program holds it, its permissions are being
    // changed) says nothing about what is in it: the name is undefined then, what is held under it stays, and it is
    // looked at again later. Until 30 December 2026 its notes left the view for up to ten minutes (#1728).
    const unlistable=new Set();
    const spelled=name=>{let dir=this.recordsRoot;const out=[];for(const part of name.split('/')){const list=listing(dir);if(list===undefined)return undefined;const real=list&&(list.set.has(part)?part:list.list.find(n=>nameKey(n)===nameKey(part)));if(!real)return null;out.push(real);dir=path.join(dir,real);}return out.join('/');};
    const absolute=name=>path.join(this.recordsRoot,...name.split('/')),affected=new Map(),stats=new Map();let kids=null;
    this.folderIds||=new Map();
    const walk=(dir,relative)=>{let list;try{list=fs.readdirSync(dir,{withFileTypes:true});}catch(error){if(!gone(error))unlistable.add(relative);return;}for(const e of list){if(e.name.startsWith('.')||e.isSymbolicLink())continue;const n=relative+'/'+e.name,f=path.join(dir,e.name);if(e.isDirectory()){rememberFolder(this.folderIds,n,f);walk(f,n);}else if(e.isFile()&&candidate(n))affected.set(f,n);}};
    for(const name of names){
      // The file as kept, spelled as its folder spells it, with the identity it was read with: nothing to do.
      // (Most events of a mass read name files like this; each costs one stat and a look into a set.)
      if(!mustRead.has(name)){
        const kept=this.entries.get(absolute(name));
        if(kept&&kept.id&&kept.name===name&&spelled(name)===name){let st=null;try{st=fs.lstatSync(absolute(name),{bigint:true});}catch{}if(st&&sameFile(kept.id,st))continue;}
      }
      const key=nameKey(name);for(const file of byKey.get(key)||[]){affected.set(file,this.entries.get(file).name);if(mustRead.has(name))exact.add(file);}
      const real=spelled(name);if(real===undefined){(this.unlisted||=new Map()).set(name,mustRead.has(name)||!!this.unlisted.get(name));continue;}
      let stat=null;if(real)try{stat=fs.lstatSync(absolute(real),{bigint:true});}catch(error){if(error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;}
      if(stat?.isFile()){if(candidate(real)){affected.set(absolute(real),real);if(mustRead.has(name))exact.add(absolute(real));else stats.set(absolute(real),stat);}continue;}
      if(stat?.isSymbolicLink())continue;
      // A folder that is known, spelled as it is kept and still the same folder (the same inode; a folder put in
      // its place by a rename has another): only what its listing adds or loses is looked at. A file that was
      // there and still is there is not touched: an edit of it raises its own event, a flood has its own check.
      // Every file of a folder of 24,506 history copies used to be read, or at best stat-ed, after each save.
      if(stat?.isDirectory()&&real===name&&stat.ino!==0n&&this.folderIds.get(name)===stat.ino&&!mustRead.has(name)&&changeOnly.has(name)){
        let list=null;try{list=fs.readdirSync(absolute(name),{withFileTypes:true});}catch{}
        if(list){
          kids||=folderKids(this.entries,this.folderIds);
          const known=kids.get(name)||{files:new Map(),dirs:new Set()},nowFiles=new Set(),nowDirs=new Set();
          for(const e of list){
            if(e.name.startsWith('.')||e.isSymbolicLink())continue;
            const child=name+'/'+e.name;
            if(e.isDirectory()){nowDirs.add(e.name);if(!known.dirs.has(e.name)){rememberFolder(this.folderIds,child,absolute(child));walk(absolute(child),child);}}
            else if(e.isFile()&&candidate(child)){nowFiles.add(e.name);if(!known.files.has(e.name))affected.set(absolute(child),child);}
          }
          for(const [child,file] of known.files)if(!nowFiles.has(child))affected.set(file,this.entries.get(file).name);
          for(const child of known.dirs)if(!nowDirs.has(child)){
            const gone=name+'/'+child+'/';this.folderIds.delete(gone.slice(0,-1));
            for(const k of [...this.folderIds.keys()])if(k.startsWith(gone))this.folderIds.delete(k);
            for(const [file,entry] of this.entries)if(nameKey(entry.name).startsWith(nameKey(gone)))affected.set(file,entry.name);
          }
          continue;
        }
      }
      // A folder: renamed, moved, deleted or new. Everything known under it
      // and everything now in it is read again.
      const prefix=key+'/';for(const [file,entry] of this.entries)if(nameKey(entry.name).startsWith(prefix))affected.set(file,entry.name);
      // What is kept about this folder and everything under it is forgotten under the name the event gave (`real`
      // is null when the folder is gone under that name): it is walked again, or it is gone.
      for(const k of [...this.folderIds.keys()]){const nk=nameKey(k);if(nk===key||nk.startsWith(prefix))this.folderIds.delete(k);}
      if(stat?.isDirectory()){if(stat.ino!==0n)this.folderIds.set(real,stat.ino);walk(absolute(real),real);}
    }
    let changed=false;
    const read=(file,name)=>{const previous=this.entries.get(file),entry=this.readEntry(file,name,previous,stats.get(file),exact.has(file));if(entry===previous)return;changed=true;if(entry)this.entries.set(file,entry);else this.entries.delete(file);};
    for(const [file,name] of affected){
      const real=spelled(name);if(real===undefined)continue;
      if(real===name){read(file,name);continue;}
      // Gone, or spelled otherwise now: the old spelling holds nothing any more.
      if(this.entries.delete(file))changed=true;
      if(real&&candidate(real)&&!affected.has(absolute(real)))read(absolute(real),real);
    }
    if(unlistable.size)this.lookLater([...unlistable]);
    if(changed){this.dirtyChanges=(this.dirtyChanges||0)+1;this.derive();}
    return changed;
  }
  // A store (watching or not) learns of an edit made outside the notebook (Obsidian,
  // the assistant editing a file) only once the watcher's event has been
  // handled, which can be after a save of the same record arrived. Under the
  // lock, exactly the files a write will overwrite or delete are read again
  // first, so the save is compared with what is really there and the version
  // it replaces goes into the history (until 6 October 2026 such an edit was
  // overwritten, with no conflict and no history copy). True if any changed.
  freshen(files){
    if(!this.entries)return false;
    let changed=false,vanished=false;
    for(const file of new Set(files)){
      const previous=file&&this.entries.get(file);if(!previous)continue;
      const entry=this.readEntry(file,previous.name,previous,null,true);if(entry===previous)continue;
      changed=true;if(entry)this.entries.set(file,entry);else{this.entries.delete(file);vanished=true;}
    }
    // A file that went (renamed in Obsidian, say) is looked for everywhere.
    if(vanished)this.scan(true);else if(changed)this.derive();
    return changed;
  }
  journalPosition(){try{const fd=fs.openSync(this.journalFile||path.join(this.state,'changes.log'),'r');try{const head=Buffer.alloc(64),n=fs.readSync(fd,head,0,64,0);return {epoch:head.subarray(0,n).toString('utf8').split('\n')[0],size:fs.fstatSync(fd).size};}finally{fs.closeSync(fd);}}catch(error){if(error.code==='ENOENT')return {epoch:null,size:0};throw error;}}
  readJournal(){
    const now=this.journalPosition(),was=this.journalAt||{epoch:null,size:0};
    if(now.epoch===was.epoch&&now.size===was.size)return;
    this.journalAt=now;
    if(now.epoch!==was.epoch&&was.epoch!==null||now.size<was.size){this.dirtyAll=true;return;}
    const from=now.epoch===was.epoch?was.size:0,fd=fs.openSync(this.journalFile,'r');
    try{
      const buffer=Buffer.alloc(now.size-from);fs.readSync(fd,buffer,0,buffer.length,from);
      for(const line of buffer.toString('utf8').split('\n')){
        if(!line||line.startsWith('#'))continue;
        const tab=line.indexOf('\t'),writer=line.slice(0,tab),name=line.slice(tab+1);
        if(writer===this.writerId)continue;
        if(name==='*'){this.dirtyAll=true;return;}
        this.touched(name,true);
      }
    }finally{fs.closeSync(fd);}
  }
  // Tell every watching store which files under notebook/ this process
  // wrote ('*' for "anything may have changed"). Writers hold the workspace
  // lock, so lines never interleave. A journal past four megabytes starts
  // over under a new epoch, which a reader answers with one full read. So does
  // one after a purge (`anew`): a file is often named after its record's title.
  journal(names,{anew=false}={}){
    if(!names.length)return;
    const file=path.join(this.state,'changes.log');
    let epoch=null;try{const stat=fs.statSync(file);if(!anew&&stat.size<4*1024*1024)epoch=true;}catch(error){if(error.code!=='ENOENT')throw error;}
    if(!epoch)fs.writeFileSync(file,'#'+randomUUID()+'\n');
    // Tagged per store, not per process: two stores in one process (an
    // import beside the server) must still see each other's writes.
    this.writerId||=process.pid+'-'+randomUUID().slice(0,8);
    fs.appendFileSync(file,names.map(name=>this.writerId+'\t'+name+'\n').join(''));
  }
  // The watcher's safety net, run now and then in the background: a file
  // whose size or time differs from what the store read is read again.
  async verify(){
    if(!this.watching)return 0;
    const io=fs.promises,seen=new Set();let marked=0;
    const walk=async(dir,relative)=>{
      let list;try{list=await io.readdir(dir,{withFileTypes:true});}catch{return;}
      for(const e of list){
        if(e.name.startsWith('.')||e.isSymbolicLink())continue;
        const name=relative?relative+'/'+e.name:e.name,file=path.join(dir,e.name);
        if(e.isDirectory()){await walk(file,name);continue;}
        if(!e.isFile()||!candidate(name))continue;
        seen.add(file);
        let stat;try{stat=await io.stat(file);}catch{continue;}
        const entry=this.entries.get(file);
        // The first look at a file only notes its size and time, unless it
        // changed around the time it was read.
        if(!entry||entry.size!==undefined&&(entry.size!==stat.size||entry.mtimeMs!==stat.mtimeMs)||entry.size===undefined&&stat.mtimeMs>(this.scannedAt||0)-3000){this.touched(name);marked++;}
        if(entry){entry.size=stat.size;entry.mtimeMs=stat.mtimeMs;}
      }
    };
    await walk(this.recordsRoot,'');
    for(const [file,entry] of this.entries)if(!seen.has(file)){this.touched(entry.name);marked++;}
    return marked;
  }
  validateReferences(records) { return referenceProblems(integrity(records)); }
  // Callers get copies: a record they change is theirs, never the view's.
  // Inside a snapshot the view is the snapshot's, so a read asks for none of its own: that is what
  // one read serving every step inside means (snapshot above). It learns nothing new either way,
  // because scan() hands back the held view unchanged; what it saves is the asking. A reminder is a
  // record now (#90), and the one that lists them reaches here for its pages, its moments and the
  // installation's clock, so one chat context asked nine times and one Settings poll six
  // (notebook/test/chat-context-snapshot.test.mjs, 30 October 2026).
  read() { if (!this.snapshotDepth || !this.records) this.scan(); return this.records; }
  list(type, { removed = false } = {}) { this.read(); return this.ofType(type).filter(r => removed || !r.removed_at).map(copy); }
  get(type, id) { this.read(); const record = this.records.get(type + '/' + id) || this.ofType(type).find(r => (r.former_ids || []).includes(id)) || this.ofType(type).find(r => (r.aliases || []).includes(id)); return record && copy(record); }
  prepare(type, value, old = null) {
    const now = new Date().toISOString(), uid = safe(String(old?.uid || value.uid || randomUUID()));
    const id = old?.id || value.id || readableSlug(value.name || value.title || type) + '-' + uid.slice(0, 8);
    const record = { tags: [], aliases: [], references: [], metadata: {}, user_id: 'owner', ...old, ...value,
      format: 1, type: safe(type), id: safe(id), uid, device: old?.device || this.device,
      revision: (old?.revision || 0) + 1, created_at: old?.created_at || value.created_at || now, updated_at: now };
    delete record._hash;
    if (type === 'notes') Object.assign(record, { is_favorite: false, is_pinned: false, is_trashed: false,
      folder_path: '', structured_fields: {}, related: [], ai_visibility: 'visible', ...record });
    return record;
  }
  // The tombstone of a record the person asked to be gone (D-321): its identity and when it went,
  // nothing it held. Committed, it also takes the record's history copies with it (commit). `id` gives it
  // another name, for one that was made out of the record's own title (forget-chat.mjs).
  purgeRecord(old, { id = old.id } = {}) {
    const now = new Date().toISOString();
    return { format: 1, type: safe(old.type), id: safe(id), uid: safe(String(old.uid)), device: old.device || this.device, revision: (old.revision || 0) + 1,
      created_at: old.created_at || now, updated_at: now, removed_at: now, purged: true, tags: [], aliases: [], references: [], metadata: {}, user_id: old.user_id || 'owner' };
  }
  save(type, value, expectedHash) {
    return this.withLock(() => this.saveUnderLock(type,value,expectedHash));
  }
  saveAsync(type,value,expectedHash,options) {
    return this.withLockAsync(()=>this.saveUnderLock(type,value,expectedHash),options);
  }
  // Stage a complete record operation under one writer lock and publish once.
  // Reads through the staged view see earlier changes, without nested locks.
  transaction(work) {
    return this.withLock(()=>{
      this.scan();const before=new Map(this.records),changed=new Map(),files=new Map(),watched=new Set(),view=Object.create(this);
      view.records=new Map(before);view.scan=()=>view.records;view.withLock=fn=>fn();
      view.get=(type,id)=>view.records.get(type+'/'+id)||[...view.records.values()].find(r=>r.type===type&&(r.former_ids||[]).includes(id))||[...view.records.values()].find(r=>r.type===type&&(r.aliases||[]).includes(id))||null;
      view.list=(type,{removed=false}={})=>[...view.records.values()].filter(r=>r.type===type&&(removed||!r.removed_at));
      view.guardRecord=record=>watched.add(record.type+'/'+record.id);
      view.commit=(records,options={})=>{for(const item of options.files||[])files.set(item.file,item);for(const raw of records){const record={...raw};delete record._hash;const key=record.type+'/'+record.id;changed.set(key,record);view.records.set(key,{...record,_hash:hash(encode(record))});}};
      const result=work(view,changed,before,files);
      if(result&&typeof result.then==='function')throw Error('Record transactions must finish synchronously');
      // A record edited outside since the work read it is not overwritten unseen.
      const refreshed=this.freshen([...new Set([...changed.keys(),...watched])].map(key=>this.fileOf.get(key)));
      for(const key of watched){
        if(before.get(key)?._hash!==this.records.get(key)?._hash){
          throw Object.assign(Error('A record in this transaction changed.'),{code:'CONFLICT'});
        }
      }
      if(refreshed)for(const [key,record] of changed){
        const seen=before.get(key),now=this.records.get(key)||null;
        if(seen&&seen._hash!==now?._hash)this.conflict(record.type,record,copy(now),copy(seen));
      }
      this.commit([...changed.values()],{files:[...files.values()]});return result;
    });
  }
  saveUnderLock(type,value,expectedHash) {
      let old = value.id ? this.get(type, value.id) : null;
      if (old && this.freshen([this.fileOf.get(old.type + '/' + old.id)])) old = this.get(type, value.id);
      if (expectedHash !== undefined && expectedHash !== (old?._hash || null)) {
        this.conflict(type,value,old);
      }
      if (type === 'moments' && old) throw new Error('Events are append-only; add a correction event');
      const record = this.prepare(type, value, old); this.commit([record]); return record;
  }
  // The version of a record that carried `version` (its hash), from the
  // record's own history, or null when the history does not hold it. This is
  // what a save that started from an older version is compared against field
  // by field: the copy a screen sends along may be a list row without the text.
  versionOf(record,version){
    if(!record||typeof version!=='string'||!/^[0-9a-f]{64}$/.test(version))return null;
    if(record._hash===version){const current={...record};delete current._hash;return current;}
    if(!this.records)this.scan();
    const tail='-'+version.slice(0,12);
    for(let revision=Number(record.revision)||0;revision>0;revision--){
      const kept=this.records.get('record_history/'+record.uid+'-'+revision+tail);
      if(kept?.snapshot&&kept.source_uid===record.uid&&hash(encode(kept.snapshot))===version)return copy(kept.snapshot);
    }
    return null;
  }
  conflict(type,value,old,base=null){
    const conflict = { id: randomUUID(), type, record_id: old?.id||value.id, kind:'stale-write',base,local:{...old,...value}, remote: old, at: new Date().toISOString() };
    atomic(path.join(this.root, 'conflicts', conflict.id + '.json'), JSON.stringify(conflict, null, 2));
    const error = new Error('This record changed. Both versions were saved for review.'); error.code = 'CONFLICT'; error.recordUid = value.uid; throw error;
  }
  // The file each of these records is written to, relative to notebook/. A
  // record keeps a file that still fits it; otherwise it goes to its folder
  // under its own name, with " 2", " 3" for a name another file there already
  // has, compared as a file system that ignores case would. Renaming a parent
  // (a collection) also moves the records placed under it: `moved`.
  planPaths(records,{removeKeys=[],forced=null,proposed=null,cascade=true}={}){
    if(!this.records)this.scan();
    const keyOf=r=>r.type+'/'+r.id,relative=file=>posix(path.relative(this.recordsRoot,file));
    const view=proposed||new Map([...this.records,...records.map(r=>[keyOf(r),r])]),find=(type,id)=>view.get(type+'/'+id);
    const batch=new Map(records.map(r=>[keyOf(r),r])),moved=[];
    if(cascade)for(const record of records)for(const child of childrenOf.get(record.type)||[])for(const [k,r] of this.records){
      if(r.type!==child.type||r[child.field]!==record.id||batch.has(k))continue;
      const file=this.fileOf.get(k);if(!file||fits(r,relative(file),find))continue;
      const copy={...r};delete copy._hash;moved.push(copy);batch.set(k,copy);
    }
    const all=[...records,...moved],moving=new Set([...removeKeys,...all.map(keyOf)]);
    // A structural rename gives a record a new id; its file is the old one's.
    const currentOf=r=>{const file=this.fileOf.get(keyOf(r));if(file)return file;const old=this.keyOfUid?.get(r.uid);return old&&moving.has(old)?this.fileOf.get(old):undefined;};
    const freed=new Set(),listings=new Map(),claimed=new Map();
    for(const k of moving)if(this.fileOf.has(k))freed.add(this.fileOf.get(k));
    // Who holds a file name: a record not moving, a page (null), or nobody.
    const takenBy=k=>{if(claimed.has(k))return claimed.get(k);const holder=(this.pathIndex?.get(k)||[]).find(h=>h===null||!moving.has(h));return holder;};
    const entries=dir=>{if(!listings.has(dir)){let names=[];try{names=fs.readdirSync(path.join(this.recordsRoot,...dir.split('/').filter(Boolean)));}catch(error){if(error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;}listings.set(dir,names);}return listings.get(dir);};
    // Anything else already there (a folder, a picture, a file being moved in
    // the same write is not) keeps its name.
    const onDisk=rel=>{const dir=path.posix.dirname(rel),base=path.posix.basename(rel),folder=dir==='.'?'':dir;return entries(folder).some(name=>nameKey(name)===nameKey(base)&&!freed.has(path.join(this.recordsRoot,...folder.split('/').filter(Boolean),name)));};
    // A folder that exists, or that this write already uses, in another letter
    // case is used as it is spelled: two spellings would be one folder on
    // Windows and macOS. A folder holding nothing but files moving out of it
    // (the one-folder-per-type layout being converted) does not count.
    const absolute=dir=>path.join(this.recordsRoot,...dir.split('/').filter(Boolean)),kept=new Map();
    const holds=dir=>{if(!kept.has(dir)){let names=[];try{names=fs.readdirSync(absolute(dir),{withFileTypes:true});}catch{}kept.set(dir,names.some(e=>e.isDirectory()?holds((dir?dir+'/':'')+e.name):!freed.has(path.join(absolute(dir),e.name))));}return kept.get(dir);};
    const folders=new Map();
    const spelled=folder=>folder.split('/').filter(Boolean).reduce((done,part)=>{
      const here=(done?done+'/':'')+part,claimed=folders.get(nameKey(here));if(claimed)return claimed;
      const match=entries(done).find(name=>nameKey(name)===nameKey(part)&&holds((done?done+'/':'')+name));return (done?done+'/':'')+(match||part);
    },'');
    const targets=new Map(),claim=(k,rel)=>{targets.set(k,rel);claimed.set(nameKey(rel),k);const parts=rel.split('/');for(let i=1;i<parts.length;i++)if(!folders.has(nameKey(parts.slice(0,i).join('/'))))folders.set(nameKey(parts.slice(0,i).join('/')),parts.slice(0,i).join('/'));};
    if(forced)for(const r of all)if(forced.has(keyOf(r)))claim(keyOf(r),forced.get(keyOf(r)));
    for(const r of all){
      const k=keyOf(r);if(targets.has(k))continue;
      const current=currentOf(r);if(!current)continue;
      const rel=relative(current),holder=takenBy(nameKey(rel));
      if(fits(r,rel,find)&&(holder===undefined||holder===k))claim(k,rel);
    }
    for(const r of all){
      const k=keyOf(r);if(targets.has(k))continue;
      if(!isReadable(r)){claim(k,systemPath(r));continue;}
      const folder=spelled(folderFor(r,find)),name=nameFor(r);
      for(let n=1;;n++){const rel=(folder?folder+'/':'')+candidateName(name,n);if(takenBy(nameKey(rel))===undefined&&!onDisk(rel)){claim(k,rel);break;}}
    }
    return {targets,moved};
  }
  // Records whose file is not where the layout puts it, or not in the form it
  // writes today, oldest first: what converting a workspace changes.
  layoutChanges(){
    this.scan();
    const relative=file=>posix(path.relative(this.recordsRoot,file)),find=(type,id)=>this.records.get(type+'/'+id);
    const pending=[...this.records.entries()].filter(([k,r])=>{const file=this.fileOf.get(k);return !fits(r,relative(file),find)||fs.readFileSync(file,'utf8')!==encode(r);})
      .map(([,r])=>r).sort((a,b)=>String(a.created_at||'').localeCompare(String(b.created_at||''))||a.type.localeCompare(b.type)||a.uid.localeCompare(b.uid))
      .map(r=>{const copy={...r};delete copy._hash;return copy;});
    const {targets}=this.planPaths(pending);
    return pending.map(r=>({record:r,type:r.type,id:r.id,from:relative(this.fileOf.get(r.type+'/'+r.id)),to:targets.get(r.type+'/'+r.id)}));
  }
  // `paths` places records at given files (relative to notebook/), for a
  // merge or a conversion that already decided where each one is; then
  // nothing else moves (`cascade` false).
  commit(records,{removeKeys=[],files=[],paths=null,cascade=!paths}={}) {
    // Every record names its file through its type, id and uid (an earlier
    // version is kept under the uid), including records that never went
    // through prepare(): a merge, a conversion, a transaction's own objects.
    for(const record of records){safe(record.type);safe(record.id);safe(String(record.uid));}
    this.scan();
    // A purge (purgeRecord) keeps nothing of the record: no history copy of its last version, and
    // the copies of its earlier versions go too (D-321, "delete my cycle tracker").
    // And a record that words of a forgotten chat were taken out of says so in `forgotten_at` (forget-chat.mjs). A
    // version that does not say the same is from before that and is not kept: not the one this write replaces, not
    // one that is there, and not one another computer made meanwhile and sends here.
    const saved=new Map(records.filter(r=>r.type!=='record_history').map(r=>[r.uid,r]));
    const mayStay=(uid,version)=>{const r=saved.get(uid)||this.records.get(this.keyOfUid?.get(uid));return !r||r.purged!==true&&(!r.forgotten_at||version?.forgotten_at===r.forgotten_at);};
    records=records.filter(r=>r.type!=='record_history'||mayStay(r.source_uid,r.snapshot));
    if([...saved.values()].some(r=>r.purged===true||r.forgotten_at))removeKeys=[...removeKeys,...this.ofType('record_history').filter(r=>saved.has(r.source_uid)&&!mayStay(r.source_uid,r.snapshot)).map(r=>'record_history/'+r.id)];
    this.freshen([...records.flatMap(r=>[this.fileOf.get(r.type+'/'+r.id),this.fileOf.get(this.keyOfUid?.get(r.uid))]),...removeKeys.map(k=>this.fileOf.get(k))]);
    records=this.withSuggestionChanges(records);
    const history=[];
    for(const record of records){
      const old=this.records.get(record.type+'/'+record.id)||removeKeys.map(k=>this.records.get(k)).find(r=>r?.uid===record.uid);
      if(old&&record.type!=='record_history'&&mayStay(record.uid,old)&&old._hash!==hash(encode(record))){
        const snapshot={...old};delete snapshot._hash;
        const id=old.uid+'-'+old.revision+'-'+old._hash.slice(0,12);
        if(!this.records.has('record_history/'+id)&&!records.some(r=>r.type==='record_history'&&r.id===id)){
          const digest=hash(id),uid=digest.slice(0,8)+'-'+digest.slice(8,12)+'-5'+digest.slice(13,16)+'-a'+digest.slice(17,20)+'-'+digest.slice(20,32);
          history.push({format:1,type:'record_history',id,uid,revision:1,device:'history',created_at:old.updated_at,updated_at:old.updated_at,recorded_at:old.updated_at,source_uid:old.uid,source_type:old.type,source_id:old.id,snapshot,references:[],aliases:[]});
        }
      }
    }
    records=[...records,...history];
    const proposed = new Map(this.records);
    for(const key of removeKeys)proposed.delete(key);
    for (const record of records) proposed.set(record.type + '/' + record.id, record);
    // Only what this write would break is refused. Until 6 October 2026 the
    // whole notebook had to be right, so one reference broken elsewhere (one
    // that arrived through sync, say) refused every later save of anything.
    const checked=integrity([...proposed.values()]),known=(this.integrityFor===this.records&&this.integrityNow||integrity([...this.records.values()])).keys;
    const errors=checked.problems.filter(p=>!known.has(p.key)).map(({key,...problem})=>problem);
    if (errors.length) throw new Error('Reference validation failed: ' + JSON.stringify(errors));
    const {targets,moved}=this.planPaths(records,{removeKeys,forced:paths,proposed,cascade});records=[...records,...moved];
    const fileAt=record=>path.join(this.recordsRoot,...targets.get(record.type+'/'+record.id).split('/')),written=new Set(records.map(fileAt)),relative=file=>posix(path.relative(this.root,file));
    // A file deleted that another record still holds is left: a conversion
    // writes in groups, and a later group may still be reading from there.
    const batch=new Set([...records.map(r=>r.type+'/'+r.id),...removeKeys]),held=file=>{const k=this.keyOfFile?.get(file);return k!==undefined&&!batch.has(k);};
    const deletes=[],dropped=new Set(),drop=file=>{if(!file||written.has(file)||held(file)||dropped.has(file)||!fs.existsSync(file))return;dropped.add(file);deletes.push({file:relative(file),delete:true});};
    for(const record of records)drop(this.fileOf.get(record.type+'/'+record.id));
    for(const key of removeKeys)drop(this.fileOf.get(key));
    const writes=records.map(record=>({file:relative(fileAt(record)),text:encode(record)}));
    for(const item of files){if(!durable(item.file))throw Error('File is outside durable state');writes.push({file:item.file,text:item.text});}
    // A record's new file is written before its old one is deleted, so a save
    // interrupted part-way never leaves a record with no file at all and no
    // history copy (7 October 2026: a multi-record move that died mid-write lost
    // the records whose old file was deleted before their new one was written).
    // The exception is a delete whose file this same transaction writes again
    // under another spelling (a rename by letter case): on a file system that
    // ignores case that delete must still go first, or it would remove what was
    // just written.
    const writeKeys=new Set(writes.map(w=>nameKey(w.file))),recase=item=>writeKeys.has(nameKey(item.file));
    const items=[...deletes.filter(recase),...writes,...deletes.filter(item=>!recase(item))];
    const staged=this.stage(items);
    this.publish(staged);this.prune(staged.manifest.filter(item=>item.delete).map(item=>path.resolve(this.root,item.file)));this.refreshView(records,removeKeys,targets,checked);
    if([...saved.values()].some(r=>r.purged===true))this.journal(['*'],{anew:true});
  }
  // A note trashed, deleted or with the quoted words taken out withdraws the suggestions it
  // made, and brings them back when it comes back (review-sources.mjs). Here, so every way a note
  // is saved does it, in the same write: the screens, the local door add-ons use, the assistant's
  // tools, the chat. A suggestion this same write also changes is changed from that version.
  withSuggestionChanges(records){
    const notes=records.filter(r=>r.type==='notes'&&touchesSuggestions(this.records.get('notes/'+r.id),r));
    if(!notes.length)return records;
    const out=[...records],at=new Map(out.map((r,i)=>[r.type+'/'+r.id,i])),now=new Date().toISOString();
    const current=item=>{const i=at.get('review_queue/'+item.id);return i===undefined?item:out[i];};
    const bySource=new Map();
    for(const item of [...this.ofType('review_queue'),...records.filter(r=>r.type==='review_queue'&&!this.records.has('review_queue/'+r.id))]){
      if(!item.source_note_id)continue;let list=bySource.get(item.source_note_id);if(!list)bySource.set(item.source_note_id,list=[]);list.push(item);
    }
    for(const note of notes){
      const items=(bySource.get(note.id)||[]).map(current);
      for(const {item,patch} of suggestionChanges(this.records.get('notes/'+note.id),note,items,now)){
        const key='review_queue/'+item.id,i=at.get(key);
        if(i!==undefined)out[i]={...out[i],...patch};
        else{at.set(key,out.length);out.push(this.prepare('review_queue',patch,this.records.get(key)));}
      }
    }
    return out;
  }
  // A folder left empty by a record moving or going away goes too, up to the
  // notebook folder: Git never carries an empty folder, so it would only stay
  // on this machine.
  prune(files){
    for(const file of files)for(let dir=path.dirname(file);dir.startsWith(this.recordsRoot+path.sep);dir=path.dirname(dir)){
      try{fs.rmdirSync(dir);}catch{break;}
    }
  }
  // The commit wrote exactly these files under the writer lock, so the view is
  // brought up to date from them instead of reading the whole vault again,
  // which doubled the cost of every save. Each record is decoded from the very
  // text that went to disk, so the view holds what a fresh read would find.
  refreshView(records, removeKeys = [], targets = null, checked = null) {
    if (!this.records||!targets) return this.scan(true);
    // The indexes of files belong to this store alone and change in place.
    const view = new Map(this.records), fileOf = this.fileOf, keyOfUid = this.keyOfUid, pathIndex = this.pathIndex, keyOfFile = this.keyOfFile, written = new Set(), dropped = new Set();
    const nameOf = file => nameKey(posix(path.relative(this.recordsRoot, file)));
    const release = (key, file) => { if (keyOfFile.get(file) === key) keyOfFile.delete(file); const k = nameOf(file), rest = (pathIndex.get(k) || []).filter(h => h !== key); if (rest.length) pathIndex.set(k, rest); else pathIndex.delete(k); };
    for (const key of removeKeys) { if (fileOf.has(key)) { dropped.add(fileOf.get(key)); release(key, fileOf.get(key)); } view.delete(key); fileOf.delete(key); }
    for (const record of records) {
      const key = record.type + '/' + record.id, file = path.join(this.recordsRoot, ...targets.get(key).split('/')), text = encode(record), fresh = decode(text, file);
      if (fileOf.has(key)) { if (fileOf.get(key) !== file) dropped.add(fileOf.get(key)); release(key, fileOf.get(key)); }
      fresh._hash = hash(encode(fresh)); if (freezing) deepFreeze(fresh); view.set(key, fresh); fileOf.set(key, file); keyOfUid.set(fresh.uid, key); written.add(file);
      keyOfFile.set(file, key); pathIndex.set(nameOf(file), [...(pathIndex.get(nameOf(file)) || []).filter(h => h !== key && h !== null), key]);
      this.entries?.set(file, { name: posix(path.relative(this.recordsRoot, file)), text, record: fresh }); this.documents?.delete(file);
    }
    for (const file of dropped) if (!written.has(file)) this.entries?.delete(file);
    if (removeKeys.length) for (const [uid, key] of keyOfUid) if (!view.has(key)) keyOfUid.delete(uid);
    // The commit checked the references of the new state before writing; a
    // reference broken before it, and left as it was, is still reported.
    this.problems = [...(this.problems || []).filter(p => p.file && !written.has(p.file) && !dropped.has(p.file) && p.error !== 'Missing or inconsistent reference'), ...(checked ? referenceProblems(checked) : [])];
    const before = this.records;
    this.records = view; this.fileOf = fileOf; this.keyOfUid = keyOfUid; this.pathIndex = pathIndex; this.keyOfFile = keyOfFile; this.lastScan = new Date().toISOString(); this.byTypeCache = null; this.byTypeFor = view;
    this.integrityFor = checked ? view : null; this.integrityNow = checked;
    if (this.listeners?.size) this.announce(before, view);
    return view;
  }
  // ---- Transactions --------------------------------------------------------
  // A write is staged whole in .godspeed/transactions/<id>, marked prepared,
  // put in place file by file, then marked completed and discarded. A
  // program that dies in between leaves it prepared, and the next program to
  // open the workspace finishes it (recover).
  //
  // The file a transaction item names. One an older version prepared still
  // names records/; it is replayed into the folder those records moved to.
  target(item){
    const name=String(item.file).replaceAll('\\','/').replace(new RegExp('^'+legacyRecordsFolder+'/'),recordsFolder+'/'),file=path.resolve(this.root,name);
    if(!file.startsWith(this.root+path.sep)||!(durable(name)||/^conflicts\/[\w-]+\.json$/.test(name)))throw new Error('Invalid transaction target');
    return {name,file};
  }
  // Each file a transaction writes is one it may write, inside the workspace,
  // not a folder, with every folder above it a folder; those missing are made
  // now. Returns the folders made.
  checkTargets(items){
    const made=[],seen=new Set();
    try{
      for(const item of items){
        const {name,file}=this.target(item);if(item.delete)continue;
        let at=this.root;
        for(const part of path.relative(this.root,path.dirname(file)).split(path.sep).filter(Boolean)){
          at=path.join(at,part);if(seen.has(at))continue;
          let stat=null;try{stat=fs.statSync(at);}catch(error){if(error.code!=='ENOENT')throw error;}
          if(stat&&!stat.isDirectory())throw new Error('Invalid transaction target: '+posix(path.relative(this.root,at))+' is a file where a folder is needed');
          if(!stat){try{fs.mkdirSync(at);}catch(error){throw new Error('Invalid transaction target: the folder '+posix(path.relative(this.root,at))+' cannot be made ('+error.code+')');}made.push(at);}
          seen.add(at);
        }
        let stat=null;try{stat=fs.statSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(stat?.isDirectory())throw new Error('Invalid transaction target: '+name+' is a folder');
      }
      return made;
    }catch(error){for(const folder of made.reverse())try{fs.rmdirSync(folder);}catch{}throw error;}
  }
  // Stages a transaction: each item's new bytes and what its target held
  // before, so a failed write can be undone and a replay can tell a target
  // someone changed since. Every target is checked before the transaction is
  // marked prepared: a target that cannot be written is a write refused,
  // never a prepared transaction stuck for good (until 6 October 2026 one
  // was, and every later start of the workspace failed on it).
  stage(items){
    const tx=randomUUID(),dir=path.join(this.state,'transactions',tx),manifest=[],deleted=new Set();let made=[];
    try{
      made=this.checkTargets(items);fs.mkdirSync(dir,{recursive:true});
      items.forEach((entry,i)=>{
        const {file}=this.target(entry),key=nameKey(entry.file),item={file:entry.file};
        // On a file system that ignores case, a target an earlier delete in
        // this transaction removes under another spelling is gone by then.
        const aliased=!entry.delete&&deleted.has(key)&&!(fs.existsSync(path.dirname(file))&&fs.readdirSync(path.dirname(file)).includes(path.basename(file)));
        const before=aliased?null:readOrNull(file);
        if(entry.delete){item.delete=true;deleted.add(key);}
        else{atomic(path.join(dir,i+'.after'),entry.text,{sync:false});Object.assign(item,{staged:i+'.after',hash:hash(entry.text)});}
        if(before){atomic(path.join(dir,i+'.before'),before,{sync:false});Object.assign(item,{existed:true,before:i+'.before',before_hash:hash(before)});}else item.existed=false;
        manifest.push(item);
      });
      syncFolder(dir);atomic(path.join(dir,'manifest.json'),JSON.stringify(manifest));
      atomic(path.join(dir,'prepared'),JSON.stringify({tx,order:nextOrder()}));
      return {dir,manifest,made};
    }catch(error){try{fs.rmSync(dir,{recursive:true,force:true});}catch{}for(const folder of made.reverse())try{fs.rmdirSync(folder);}catch{}throw error;}
  }
  // Puts a prepared transaction in place. A failure while this program lives
  // (a file another program holds, a full disk) is undone from the
  // before-images and the transaction discarded, so it can never be replayed
  // later over newer saves: until 6 October 2026 it stayed prepared, and the
  // next program to open the workspace replayed it over everything saved
  // since. Only if undoing fails as well does it stay prepared, for recover()
  // to judge. failAfter stands for the program dying half-way: nothing is
  // undone then.
  publish({dir,manifest,made}){
    try{this.applyTransaction(dir,manifest);}
    catch(error){
      let rolledBack=false;
      if(!error.crash)try{this.rollBack(dir,manifest,made);rolledBack=true;}catch{}
      // A failed save whose rollback also failed must not be left prepared for
      // recover() to replay forward: a save the caller was told failed would
      // then reappear. It is set aside instead, kept and reported (7 October
      // 2026). A crash (the program dying half-way, error.crash) is left
      // prepared on purpose, for recover() to judge by staleness.
      if(!error.crash&&!rolledBack)try{this.setAside(dir,'a failed save could not be rolled back, so it was set aside rather than replayed');}catch{}
      // What this store holds may no longer be what is on disk.
      this.invalidate();if(this.watching)for(const item of manifest){const {name}=this.target(item);if(isRecordPath(name))this.touched(name.slice(recordsFolder.length+1));}
      throw error;
    }
  }
  applyTransaction(dir, manifest) {
    const targets=manifest.map(item=>this.target(item));
    for (let i = 0; i < manifest.length; i++) {
      const item = manifest[i], {file} = targets[i];
      if(item.delete){try{retrying(()=>fs.unlinkSync(file));}catch(error){if(error.code!=='ENOENT')throw error;}continue;}
      const text = fs.readFileSync(path.join(dir, item.staged));
      if (hash(text) !== item.hash) throw new Error('Corrupt transaction stage');
      atomic(file, text, { sync: false });
      if (this.failAfter === i + 1) throw Object.assign(new Error('Injected crash'), { crash: true });
    }
    for (const folder of new Set(targets.map(t => path.dirname(t.file)))) syncFolder(folder);
    // Other watching stores learn of these files at once; one that does not
    // (the journal could not be written) still hears of them from its watcher.
    try{this.journal(targets.map(t=>t.name).filter(name=>name.startsWith(recordsFolder+'/')).map(name=>name.slice(recordsFolder.length+1)));}catch{}
    atomic(path.join(dir, 'completed'), new Date().toISOString());
    this.discardCompletedTransaction(dir);
  }
  // Undoes what a failed transaction did, last item first: a file it wrote
  // gets its before-image back, or goes if it did not exist before (only while
  // it still holds what this transaction wrote); a file it deleted comes back.
  // A file holding anything else was changed by someone else meanwhile, and is
  // left as it is.
  rollBack(dir,manifest,made=[]){
    for(let i=manifest.length-1;i>=0;i--){
      const item=manifest[i],{file}=this.target(item),current=readOrNull(file),now=current&&hash(current),left=item.delete?current===null:now===item.hash;
      if(item.existed){
        if(now===item.before_hash||!left&&current!==null)continue;
        const bytes=fs.readFileSync(path.join(dir,item.before));if(hash(bytes)!==item.before_hash)throw new Error('Corrupt transaction stage');
        atomic(file,bytes,{sync:false});
      }else if(!item.delete&&left)retrying(()=>fs.unlinkSync(file));
    }
    for(const folder of [...made].reverse())try{fs.rmdirSync(folder);}catch{}
    atomic(path.join(dir,'rolled-back'),new Date().toISOString());
    this.discardCompletedTransaction(dir);
  }
  discardCompletedTransaction(dir) {
    const root=path.resolve(this.state,'transactions'),name=path.basename(dir);
    if(path.dirname(path.resolve(dir))!==root||! /^(?:\.completed-)?[a-f0-9-]{36}$/.test(name))throw new Error('Invalid transaction cleanup path');
    if(!name.startsWith('.completed-')&&!finished(dir))return;
    // Rename out of the recovery namespace before deleting any payload. A crash
    // during cleanup can then never replay partially deleted staging files.
    const discarded=name.startsWith('.completed-')?dir:path.join(root,'.completed-'+name);
    try{if(discarded!==dir)fs.renameSync(dir,discarded);fs.rmSync(discarded,{recursive:true});}catch{}
  }
  // Finishes what a program that died half-way had prepared, oldest first,
  // but only where that cannot undo anything saved since: every file it names
  // must still be as it found it or as it leaves it. One that fails that (a
  // later save, an edit, a sync changed one of its files), or that names a
  // file it may not write, is set aside, kept and reported, and the
  // workspace opens anyway. Until 6 October 2026 every prepared transaction
  // was replayed, in no particular order, over whatever was there, and one
  // that could not be replayed stopped every later start.
  recover() {
    const root = path.join(this.state, 'transactions'); if (!fs.existsSync(root)) return;
    const pending=[];
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if(name.startsWith('.completed-')||finished(dir)){this.discardCompletedTransaction(dir);continue;}
      if(fs.existsSync(path.join(dir,'prepared')))pending.push({dir,name,order:preparedOrder(dir)});
    }
    if(!pending.length)return;
    pending.sort((a,b)=>a.order.localeCompare(b.order)||a.name.localeCompare(b.name));
    // The live records, so staleness can judge a prepared save by the record's
    // identity and revision, not only by file. Refreshed after each replay, so
    // a later prepared save sees the earlier one's effect.
    this.scan();
    for(const {dir} of pending){
      let manifest=null;try{manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));}catch{}
      const stale=Array.isArray(manifest)?this.staleness(dir,manifest):'its list of files cannot be read';
      if(stale)this.setAside(dir,stale);else{this.applyTransaction(dir,manifest);this.scan(true);}
    }
  }
  // Why replaying a prepared transaction would change more than it meant to,
  // or null. Every file it names must hold what it found or what it leaves; on
  // a file system that ignores case, items naming one file under two
  // spellings (a rename by letter case) share their states.
  staleness(dir,manifest){
    let targets;try{targets=manifest.map(item=>this.target(item));}catch{return 'it names a file it may not write';}
    for(const {name,file} of targets)for(let at=path.dirname(file);at.startsWith(this.root+path.sep);at=path.dirname(at)){let stat=null;try{stat=fs.statSync(at);}catch{}if(stat&&!stat.isDirectory())return 'a file stands where the folder of '+name+' must be';}
    // Prepared by a version before 6 October 2026, which kept no before-image
    // of a page it was about to create, and none at all for whole files.
    let legacyCommit=false;try{legacyCommit=fs.readFileSync(path.join(dir,'prepared'),'utf8')!=='prepared';}catch{}
    const states=new Map(),allow=(key,state)=>{if(state===undefined)return;let set=states.get(key);if(!set)states.set(key,set=new Set());set.add(state);};
    for(let i=0;i<manifest.length;i++){
      const item=manifest[i],{name}=targets[i],key=nameKey(name);
      if(!item.delete){let staged=null;try{staged=fs.readFileSync(path.join(dir,item.staged));}catch{}if(!staged||hash(staged)!==item.hash)return 'its copy of '+name+' is damaged';}
      allow(key,item.delete?MISSING:item.hash);
      if(item.existed===true)allow(key,item.before_hash);
      else if(item.existed===false)allow(key,MISSING);
      else{const before=readOrNull(path.join(dir,i+'.before'));allow(key,before?hash(before):!item.delete&&legacyCommit&&isRecordPath(name)?MISSING:undefined);}
    }
    for(const {name,file} of targets)if(!states.get(nameKey(name)).has(stateOf(file)))return name+' was changed after this save was prepared';
    // A save must not be replayed over a newer save of the same record. When the
    // record it would write has since moved to a third file, every file this
    // names reads as missing or as it left it, so the file check above passes
    // and the old page would come back beside the new, two files with one uid
    // (a Duplicate UUID that stops sync). So, by identity: if the record this
    // would write lives now at a higher revision, it was saved again since this
    // was prepared and this is stale (7 October 2026).
    if(this.records)for(let i=0;i<manifest.length;i++){
      const item=manifest[i];if(item.delete)continue;
      let record=null;try{record=decode(fs.readFileSync(path.join(dir,item.staged),'utf8'),targets[i].file);}catch{continue;}
      if(record.type==='record_history')continue;
      const key=this.keyOfUid.get(record.uid),live=key&&this.records.get(key);
      // Already exactly this save (its hash) means a replay that changes nothing;
      // otherwise a live record at the same revision or higher is a different,
      // newer save of the record, and replaying this one would put the old page
      // back beside it: two files with one uid. A lower live revision is the
      // record this save was based on, not yet applied, so it still replays.
      if(live&&live._hash!==hash(encode(record))&&Number(live.revision)>=Number(record.revision))return targets[i].name+' names a record that was saved again after this save was prepared';
    }
    return null;
  }
  // Kept, never deleted, out of the recovery namespace, and reported until
  // someone has looked at it (a file named reviewed in its folder).
  setAside(dir,reason){
    try{
      atomic(path.join(dir,'set-aside.json'),JSON.stringify({at:new Date().toISOString(),reason},null,2));
      const root=path.join(this.state,'transactions-set-aside');fs.mkdirSync(root,{recursive:true});
      let target=path.join(root,path.basename(dir));for(let n=2;fs.existsSync(target);n++)target=path.join(root,path.basename(dir)+'-'+n);
      fs.renameSync(dir,target);
    }catch{(this.unmovable||=new Set()).add(dir);}
  }
  setAsideProblems(){
    if(!this.state)return [];
    const root=path.join(this.state,'transactions-set-aside');let names=[];try{names=fs.readdirSync(root);}catch{}
    return [...names.map(name=>path.join(root,name)),...(this.unmovable||[])].filter(dir=>!fs.existsSync(path.join(dir,'reviewed')))
      .map(dir=>({file:dir,set_aside:path.basename(dir),error:'A save that could not finish was set aside instead of replayed, because a file it would change was changed after it. It is kept for review'}));
  }
  // Whole files written through the same transactions (sync's pages, a
  // resolved conflict, a restore). Deletes go first, as in commit(): on a
  // file system that ignores case, a page renamed by letter case would
  // otherwise lose the file just written.
  publishFiles(items){
    for(const item of items)if(!durable(item.file)&&!/^conflicts\/[\w-]+\.json$/.test(item.file))throw new Error('File is outside durable state');
    this.publish(this.stage([...items.filter(item=>item.delete).map(item=>({file:item.file,delete:true})),...items.filter(item=>!item.delete).map(item=>({file:item.file,text:item.text}))]));
  }
  structural(type, id, action, options = {}) {
    return this.withLock(() => {
      const old = this.get(type, id); if (!old) throw new Error('Record not found');
      if(type==='moments'&&action!=='rename')throw new Error('Events are append-only; use an explicit event correction');
      if (action === 'display-name') { const next = this.prepare(type, { name: options.name }, old); this.commit([next]); return next; }
      if(action==='rename'){
        const nextId=safe(options.id);if(nextId.toLowerCase()===old.id.toLowerCase())throw new Error('A path rename must change its spelling beyond case');
        const next={...this.prepare(type,{former_ids:[...new Set([...(old.former_ids||[]),old.id])]},old),id:nextId};
        const changed=[...this.records.values()].filter(r=>r.uid!==old.uid&&(r.references||[]).some(ref=>ref.uid===old.uid||ref.type===type&&ref.id===old.id)).map(r=>{
          const patch=structuredClone(r);for(const ref of patch.references)if(ref.uid===old.uid||ref.type===type&&ref.id===old.id){ref.uid=old.uid;ref.id=nextId;if(ref.field){const keys=ref.field.split('.');let object=patch;for(const key of keys.slice(0,-1))object=object[key]??={};const key=keys.at(-1);object[key]=Array.isArray(object[key])?object[key].map(v=>v===old.id?nextId:v):nextId;}}
          return this.prepare(r.type,patch,r);
        });
        this.commit([next,...changed],{removeKeys:[type+'/'+old.id]});return next;
      }
      if (action === 'remove') { const next = this.prepare(type, { removed_at: new Date().toISOString() }, old); this.commit([next]); return next; }
      if (action === 'merge') {
        const target = this.get(type, options.target); if (!target || old.uid === target.uid) throw new Error('Invalid merge target');
        // A record merged into another answers through that one, and a removed
        // one takes nothing in. Until 7 October 2026 a person could be merged
        // twice, or into a tombstone, which hid them and everything moved to
        // them. An imported person already marked as merged into this target
        // may still be merged into it, which finishes that merge.
        if(old.removed_at||old.merged_into&&!identityIds(target).concat(target.uid).includes(old.merged_into))throw new Error('This record was already merged or removed');
        if(target.removed_at||target.merged_into)throw new Error('The record to merge into was itself merged or removed; merge into the record it went into');
        let changed = [...this.records.values()].filter(r => (r.references || []).some(ref => ref.uid === old.uid || (ref.type === type && ref.id === id)))
          .map(r => {
            const patch = structuredClone(r);
            for (const ref of r.references) if (ref.field && (ref.uid === old.uid || (ref.type === type && ref.id === id))) {
              const keys=ref.field.split('.');let object=patch;
              for(const key of keys.slice(0,-1))object=object[key]??=( {} );
              const key=keys.at(-1);object[key]=Array.isArray(object[key])?[...new Set(object[key].map(v=>v===old.id?target.id:v))]:target.id;
            }
            return this.prepare(r.type, { ...patch, references: r.references.map(ref => ref.uid === old.uid || (ref.type === type && ref.id === id) ? { ...ref, uid: target.uid, id: target.id } : ref) }, r);
          });
        changed = changed.filter(r => r.uid !== old.uid && r.uid !== target.uid);
        if (type === 'contacts') changed = this.personMergeChanges(old, target, changed);
        const tombstone = this.prepare(type, { removed_at: new Date().toISOString(), merged_into: target.uid }, old);
        // The merged record answers to the source's ids; a person merged into
        // another also keeps their name and nicknames as nicknames.
        const names = type === 'contacts' ? [old.name, ...(old.aliases || [])].filter(n => typeof n === 'string' && n.trim() && n !== target.name) : (old.aliases || []);
        const merged = this.prepare(type, { aliases: [...new Set([...(target.aliases || []), ...names])], former_ids: [...new Set([...(target.former_ids || []), ...identityIds(old)])], merged_sources: [...(target.merged_sources || []), old.uid] }, target);
        // The removed source retains its own id; aliases resolve by UUID provenance.
        this.commit([...changed, tombstone, merged]); return merged;
      }
      throw new Error('Unknown structural operation');
    });
  }
  // What else a person merge changes, given the links already moved from the
  // source to the target. The target keeps one membership per group, one
  // section per slug, one setting per fact, one link per note or event, and
  // one current value of a fact that holds one: where the target has one
  // already, theirs stays and the source's goes, and the source's value
  // becomes history on the day of the merge (as merge into yourself does). A
  // private section stays private when the target's section of that name was
  // not. A relationship between the two is gone. Waiting suggestions about the
  // source are about the target now, and a duplicate-person suggestion this
  // merge carried out is done. Until 7 October 2026 every link was kept: two
  // memberships of one group, two current home cities.
  personMergeChanges(old, target, changed) {
    const now = new Date().toISOString(), mine = new Set(identityIds(target)), theirs = new Set(identityIds(old));
    const holder = { contact_group_memberships: r => r.contact_id, profile_categories: r => r.contact_id, fact_slots: r => r.subject_type === 'contact' ? r.subject_id : null, person_documents: r => r.contact_id, moment_participants: r => r.person_id || r.contact_id };
    const slot = { contact_group_memberships: r => r.group_id, profile_categories: r => r.slug, fact_slots: r => r.attribute, person_documents: r => r.note_id, moment_participants: r => r.moment_id };
    const movedUids = new Set(changed.map(r => r.uid)), kept = new Map(), extra = [];
    const keyOf = r => holder[r.type] && mine.has(holder[r.type](r)) ? r.type + '\0' + slot[r.type](r) : null;
    for (const r of this.records.values()) if (!r.removed_at && !movedUids.has(r.uid)) { const key = keyOf(r); if (key && !kept.has(key)) kept.set(key, r); }
    const drop = r => this.prepare(r.type, { removed_at: now }, this.records.get(r.type + '/' + r.id));
    changed = changed.map(r => {
      if (r.removed_at) return r;
      if (r.type === 'contact_relationships' && r.source_type === 'contact' && r.target_type === 'contact' && mine.has(r.source_id) && mine.has(r.target_id)) return drop(r);
      const key = keyOf(r); if (!key) return r;
      const first = kept.get(key); if (!first) { kept.set(key, r); return r; }
      if (r.type === 'profile_categories' && r.visibility_scope === 'private' && first.visibility_scope !== 'private') {
        if (movedUids.has(first.uid)) first.visibility_scope = 'private';
        else { const strict = this.prepare(first.type, { visibility_scope: 'private' }, first); extra.push(strict); kept.set(key, strict); }
      }
      return drop(r);
    });
    // One current value of a fact that holds one, the target's first.
    let zone = [...this.records.values()].find(r => r.type === 'profiles' && !r.removed_at)?.timezone || 'UTC', today;
    try { today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()); } catch { today = new Date().toISOString().slice(0, 10); }
    const holds = c => (!c.valid_from || c.valid_from <= today) && (!c.valid_to || c.valid_to > today);
    const single = c => (kept.get('fact_slots\0' + c.attribute)?.cardinality || c.cardinality) !== 'many';
    const ofTarget = c => c.type === 'claims' && !c.removed_at && c.subject_type === 'contact' && mine.has(c.subject_id);
    const answered = new Set([...this.records.values()].filter(c => ofTarget(c) && !movedUids.has(c.uid) && holds(c)).map(c => c.attribute));
    for (const c of changed) if (ofTarget(c) && holds(c) && single(c)) {
      if (answered.has(c.attribute)) Object.assign(c, { valid_to: today, closure_evidence: { source_type: 'merge', source_id: old.id, quote: null } });
      else answered.add(c.attribute);
    }
    // Waiting suggestions name the target instead of the source.
    const swap = (value, idish) => Array.isArray(value) ? (idish ? [...new Set(value.map(v => theirs.has(v) ? target.id : v))] : value.map(v => swap(v, false)))
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v, /(^|_)ids?$/.test(k))]))
      : idish && theirs.has(value) ? target.id : value;
    for (const item of this.records.values()) {
      if (item.type !== 'review_queue' || item.removed_at || !['pending', 'pending_review', 'auto_applied_unreviewed'].includes(item.status || 'pending_review')) continue;
      const payload = swap(item.payload || {}, false), entity = ['contact', 'contacts'].includes(item.target_entity_type) && theirs.has(item.target_entity_id) ? target.id : item.target_entity_id;
      if (JSON.stringify(payload) === JSON.stringify(item.payload || {}) && entity === item.target_entity_id) continue;
      const patch = { payload, ...(entity !== item.target_entity_id ? { target_entity_id: entity } : {}) };
      if (item.suggestion_type === 'merge_duplicate_person' && Array.isArray(payload.merge_contact_ids)) {
        payload.merge_contact_ids = payload.merge_contact_ids.filter(id => id !== payload.keep_contact_id);
        if (!payload.merge_contact_ids.length) Object.assign(patch, { status: 'kept', reviewed_at: now, applied_at: now, target_entity_type: 'contact', target_entity_id: payload.keep_contact_id });
      }
      extra.push(this.prepare('review_queue', patch, item));
    }
    return [...changed, ...extra];
  }
  // A backup holds the writer lock only for the moment that makes it one
  // consistent copy. Every durable file is copied first without the lock;
  // then, under it, each is looked at again (which file it is, its size and
  // times) and only those changed meanwhile are copied once more, those gone
  // removed. The notebook replaces a file by renaming a new one over it, so a
  // changed file is always a different file. Counting, media, hashes and the
  // manifest follow without the lock. Until 6 October 2026 the whole copy and
  // hash ran under it, which at 16,000 records held every other save back for
  // seven minutes, and the server's saves gave up after thirty seconds.
  backup(destination,{finalize}={}) {
    if (fs.existsSync(destination)) throw new Error('Backup destination already exists');
    fs.mkdirSync(destination, { recursive: true });
    const roots=[...durableRoots,...durableFiles,'conflicts'],copied=new Map();let at,links=new Set();
    for(const name of roots)copyInto(this.root,destination,name,copied);
    this.withLockSoon(()=>{
      this.recover();const seen=new Set();links=new Set();
      for(const name of roots)copyInto(this.root,destination,name,copied,seen,links);
      for(const name of copied.keys())if(!seen.has(name)){fs.rmSync(path.join(destination,...name.split('/')),{force:true});copied.delete(name);}
      at=new Date().toISOString();
    });
    atomic(path.join(destination, 'backup.json'), JSON.stringify({ format: 1, at, records: Store.inspect(destination).records.size, ...(links.size?{links_not_copied:[...links].sort()}:{}) }));
    finalize?.(destination);
    return destination;
  }
  // A workspace or a backup, only read: no lock, no state folder, nothing
  // recovered or moved, a records/ folder from before 2026-10-05 read where it
  // is. Restoring checks a backup this way: until 6 October 2026 it opened the
  // backup as a workspace, which wrote into it (a lock, its state folder, and
  // records/ renamed to notebook/), so the same backup could not be restored
  // twice, nor one on read-only media at all.
  static inspect(root) {
    const view = Object.create(Store.prototype);
    view.root = path.resolve(root); view.device = 'local'; view.state = path.join(view.root, '.godspeed'); view.recordsRoot = path.join(view.root, recordsFolder);
    const legacy = path.join(view.root, legacyRecordsFolder);
    if (!fs.existsSync(view.recordsRoot) && fs.existsSync(legacy)) view.recordsRoot = legacy;
    view.withLock = () => { throw new Error('This copy is only read'); };
    view.scan(); return view;
  }
  restore(source) {
    // Empty destination: not only no record, but no durable file of any kind at
    // a path the restore would write, so an owner's own page (no uid) with a
    // backup file's name is never overwritten without a copy (7 October 2026:
    // the check counted records only and missed owner pages).
    if (this.scan().size || this.entries.size) throw new Error('Restore requires an empty workspace');
    for(const name of [...durableRoots.filter(r=>r!==recordsFolder),...durableFiles])if(fs.existsSync(path.join(this.root,name)))throw new Error('Restore requires empty durable state');
    const manifest = JSON.parse(fs.readFileSync(path.join(source, 'backup.json'), 'utf8')); if (manifest.format !== 1) throw new Error('Unsupported backup format');
    return this.withLock(() => {
      // A problem the backup already carried (a reference that arrived by sync,
      // an Obsidian-duplicated uid) is restored faithfully and left among the
      // store's reported problems, not refused: a notebook kept working with it,
      // so its backup must be restorable (7 October 2026). Its bytes and record
      // count are still verified by the caller (archives.restore).
      const checked=Store.inspect(source);
      // A backup from before 2026-10-05 holds records/; its files go to notebook/.
      const legacy=checked.recordsRoot!==path.join(checked.root,recordsFolder),as=relative=>legacy?relative.replace(new RegExp('^'+legacyRecordsFolder+'/'),recordsFolder+'/'):relative;
      const items=[];const visit=(relative)=>{
        const target=path.join(source,relative),info=fs.lstatSync(target);if(info.isSymbolicLink())throw new Error('Restore cannot follow symbolic links');
        if(info.isDirectory())for(const name of fs.readdirSync(target))visit(path.posix.join(relative,name));
        else{const name=as(relative);if(durable(name)||/^conflicts\/[\w-]+\.json$/.test(name))items.push({file:name,text:fs.readFileSync(target)});}
      };
      for(const name of [...durableRoots,...durableFiles,'conflicts',...(legacy?[legacyRecordsFolder]:[])])if(fs.existsSync(path.join(source,name)))visit(name);
      this.publishFiles(items);
      this.scan(); return this.records.size;
    });
  }
}
// The fields every stored record carries (prepare, above), plus the tombstone's
// removed_at (purgeRecord): the write-filter check judges a filter field by them
// (query.mjs, issue 950). Built from a real prepare output so the list cannot
// drift from what records actually carry; purged is the tombstone's own marker,
// not a field a filter names.
export const envelopeFields = new Set([...Object.keys(Store.prototype.prepare.call({ device: '' }, 'contacts', {})), 'removed_at']);
