import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

function journalWorkItems(queue) {
  let items;
  try {
    if(!fs.lstatSync(queue).isDirectory())return [];
    items=fs.readdirSync(queue,{withFileTypes:true});
  }
  catch(error) { if(error.code==='ENOENT')return [];throw error; }
  return items.filter(item=>{
    if(!item.isFile()||!item.name.endsWith('.json'))return false;
    try { return JSON.parse(fs.readFileSync(path.join(queue,item.name),'utf8')).folder==='routines/journal'; }
    catch(error) { if(error.code&&error.code!=='ENOENT')throw error;return false; }
  });
}

function abandonedClaim(lock,gitRunning) {
  try {
    const stat=fs.lstatSync(lock);
    if(!stat.isFile()||Date.now()-stat.mtimeMs<15*60000)return null;
    const body=fs.readFileSync(lock,'utf8'),owner=JSON.parse(body);
    if(owner.host!==os.hostname()||!Number.isSafeInteger(owner.pid)||owner.pid<=0||typeof owner.token!=='string')return null;
    try { process.kill(owner.pid,0); }
    catch(error) { if(error.code==='ESRCH'&&!gitRunning())return body; }
    return null;
  } catch { return null; }
}

// Older add-ons queued requests to commit their already-saved Markdown. The
// notebook now commits the journal files itself, so retire the old journal
// work requests under the same lock their detached helper uses. The other
// add-ons' requests and today's journal files are left in place.
export function retireLegacyJournalQueue(state,gitDir,{gitRunning}) {
  const queue=path.join(gitDir,'godspeed-addons-sync');
  if(!journalWorkItems(queue).length)return true;
  const lock=path.join(gitDir,'godspeed-addons-sync.lock');
  const archiveRoot=path.join(state,'retired-journal-git-queue');
  const claim=JSON.stringify({pid:process.pid,host:os.hostname(),at:new Date().toISOString(),token:randomUUID()});
  const takeLock=()=>{
    try { fs.writeFileSync(lock,claim,{flag:'wx',mode:0o600});return true; }
    catch(error) { if(error.code==='EEXIST')return false;throw error; }
  };
  if(!takeLock()){
    // Never take a live helper's lock or infer abandonment from age alone.
    // Only a dead same-machine owner with no Git left running can be retired.
    const abandoned=abandonedClaim(lock,gitRunning);
    if(!abandoned||abandoned!==fs.readFileSync(lock,'utf8'))return false;
    fs.mkdirSync(archiveRoot,{recursive:true});
    const retiredLock=path.join(archiveRoot,'abandoned-lock-'+randomUUID()+'.json');
    try { fs.renameSync(lock,retiredLock); }
    catch(error) { if(error.code==='ENOENT')return false;throw error; }
    if(fs.readFileSync(retiredLock,'utf8')!==abandoned){
      // Another helper replaced the file in the gap before rename. Restore
      // its lock if it has not already created another one.
      try { fs.linkSync(retiredLock,lock); }
      catch(error) { if(error.code!=='EEXIST')throw error; }
      return false;
    }
    if(!takeLock())return false;
  }
  try {
    const items=journalWorkItems(queue);
    if(items.length){
      const archive=path.join(archiveRoot,randomUUID());
      fs.mkdirSync(archive,{recursive:true});
      for(const item of items)fs.renameSync(path.join(queue,item.name),path.join(archive,item.name));
    }
    return true;
  } finally {
    try { if(fs.readFileSync(lock,'utf8')===claim)fs.unlinkSync(lock); }
    catch(error) { if(error.code!=='ENOENT')throw error; }
  }
}
