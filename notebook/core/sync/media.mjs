import fs from 'node:fs';
import path from 'node:path';
import { atomic,hash } from '../records/store.mjs';
import { carriedName,carriedRoot } from '../media-store.mjs';
import { mediaFileName } from '../media-names.mjs';
// Two kinds of fault. One that every other file would meet as well (no
// connection, a refused pairing, a busy server, a full disk) ends the round.
// One that belongs to a single picture or file is noted under its name, and
// the round goes on. Until 28 December 2026 any fault ended the round, so one
// file missing on either side, or one with a long name, kept every file after
// it from ever being copied.
const endsRound=(message,cause)=>Object.assign(new Error(message,{cause}),{endsRound:true});
const itemFault=reason=>Object.assign(new Error(reason),{reason});
const ROUND_STATUS=new Map([[401,'The server refused the pairing of this computer. Pair it again.'],[403,'The server refused the pairing of this computer. Pair it again.'],...[423,429,502,503,504].map(status=>[status,'The server cannot copy pictures and files right now (HTTP '+status+').'])]);
const NO_CONNECTION='The connection to your server did not work.';
const FULL=new Set(['ENOSPC','EDQUOT']);
const reasonFor=error=>error.reason||(error.code?'this computer could not read or save it ('+error.code+')':'its record cannot be used');
// The sentence a person reads: the file's own name, without the folders it is
// kept in, for the first ten. The full list stays in the status as `failed`.
const NAMED=10;
function couldNotCopy(failed){
  const more=failed.length-NAMED,names=failed.slice(0,NAMED).map(f=>(f.path.split('/').pop()||'a file without a name')+' ('+f.reason+')').join(', ')+(more>0?' and '+more+' more':'');
  return (failed.length===1?'One picture or file could not be copied: ':failed.length+' pictures or files could not be copied: ')+names+'. The others are not held up, and the next round tries again.';
}
export class MediaSync {
  constructor(store,mediaRoot){this.store=store;this.root=mediaRoot;this.configPath=path.join(store.state,'pair.json');this.last=null;this.hashes=new Map();}
  // The sha256 of a downloaded media file, cached by its size and mtime so an
  // unchanged file is not re-read and re-hashed on every idle reconcile round.
  // Re-hashing 200 MB of already-downloaded media stalled the server event loop
  // for over a second every minute (SY12, 2026-10-07). A changed size or mtime
  // recomputes it, so a real local change is still caught.
  fileHash(file){
    const stat=fs.statSync(file),cached=this.hashes.get(file);
    if(cached&&cached.size===stat.size&&cached.mtimeMs===stat.mtimeMs)return cached.sha;
    const sha=hash(fs.readFileSync(file));this.hashes.set(file,{size:stat.size,mtimeMs:stat.mtimeMs,sha});return sha;
  }
  // The file already in the notebook's own copy (media-store.mjs), which a
  // clone of the private GitHub copy brings, so it need not be downloaded.
  carried(mapping){
    let file;try{file=path.join(carriedRoot(this.store),carriedName(mapping.sha256,mapping.path));}catch{return null;}
    return fs.existsSync(file)&&this.fileHash(file)===mapping.sha256?file:null;
  }
  config(){return fs.existsSync(this.configPath)?JSON.parse(fs.readFileSync(this.configPath,'utf8')):null;}
  // The name of the server this machine is paired with, which the routine owner is set to when
  // the server runs the routines, or null when it is not paired. A pairing made before
  // 9 October 2026 did not keep the name; only a server named 'vps' made pairing codes then.
  server(){const config=this.config();if(!config)return null;return typeof config.device==='string'&&/^[a-z0-9][a-z0-9-]{0,39}$/.test(config.device)?config.device:'vps';}
  manifest(){return fs.readdirSync(this.root).filter(n=>n.endsWith('.mapping.json')).map(n=>JSON.parse(fs.readFileSync(path.join(this.root,n),'utf8')));}
  async pair(origin,code){
    const url=new URL(origin);if(url.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw new Error('Pairing requires HTTPS');
    const response=await fetch(new URL('/api/pair/claim',url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code}),signal:AbortSignal.timeout(15000)});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'Pairing failed');
    atomic(this.configPath,JSON.stringify({origin:url.origin,key:result.key,offline:'all',...(typeof result.device==='string'?{device:result.device}:{})}));fs.chmodSync(this.configPath,0o600);return {paired:true};
  }
  async request(route,options={}){
    const config=this.config();if(!config)throw new Error('Pair this computer with your server first');
    let response;try{response=await fetch(new URL(route,config.origin),{...options,headers:{...options.headers,'X-Godspeed-Pair-Key':config.key},signal:AbortSignal.timeout(120000)});}catch(error){throw endsRound(NO_CONNECTION,error);}
    if(response.ok)return response;
    if(ROUND_STATUS.has(response.status))throw endsRound(ROUND_STATUS.get(response.status));
    throw itemFault(response.status===404?'it is missing on the server':response.status===413?'it is too large for the server':'the server refused it with HTTP '+response.status);
  }
  async download(name){
    const response=await this.request('/api/media/blob/'+encodeURIComponent(name));
    try{return Buffer.from(await response.arrayBuffer());}catch(error){throw endsRound(NO_CONNECTION,error);}
  }
  // The place of a stored file. The rule for stored names is mediaFileName;
  // the record-id rule used here before refuses names that rule allows.
  file(mapping){let name;try{name=mediaFileName(mapping.file);}catch{throw itemFault('its stored name cannot be used');}return path.join(this.root,name);}
  async reconcile(){
    try{
      const config=this.config();if(!config)return {state:'unpaired'};
      let remote,local,downloaded=0,uploaded=0,found=0,carried;const failed=[];
      try{remote=(await(await this.request('/api/media/manifest')).json()).data;if(!Array.isArray(remote))throw new Error('Not a list');}
      catch(error){throw error.endsRound?error:endsRound("The server's list of pictures and files could not be read.",error);}
      try{local=this.manifest();}catch(error){throw endsRound('The list of pictures and files on this computer could not be read.',error);}
      const item=async(mapping,work)=>{
        try{await work();}catch(error){
          if(error.endsRound)throw error;
          if(FULL.has(error.code))throw endsRound('This computer has no room left for more pictures and files.',error);
          failed.push({path:String(mapping?.path??''),reason:reasonFor(error)});
        }
      };
      for(const mapping of remote)await item(mapping,async()=>{
        if(mapping.removed_at){
          const prior=local.find(m=>m.path===mapping.path);
          if(!prior||prior.sha256===mapping.sha256){atomic(path.join(this.root,hash(mapping.path)+'.mapping.json'),JSON.stringify(mapping));return;}
          // The review is made once, and a decision on it stays: saved again
          // every round, a dismissed review came back as pending every minute
          // with a new history file each time (6 October 2026). Once decided,
          // this machine's mapping records it and the round leaves it alone.
          const id='media-delete-conflict-'+hash([mapping.path,prior.sha256,mapping.sha256]).slice(0,24);
          if(prior.removal_review===id)return;
          const review=this.store.get('review_queue',id);
          if(!review)this.store.save('review_queue',{id,suggestion_type:'media_conflict',title:'Review removed media with an offline edited version',payload:{local:prior,remote:mapping},status:'pending_review'});
          else if(review.status!=='pending_review')atomic(path.join(this.root,hash(prior.path)+'.mapping.json'),JSON.stringify({...prior,removal_review:id}));
          return;
        }
        if(config.offline==='selected'&&!config.selected?.includes(mapping.path))return;
        const file=this.file(mapping);
        if(fs.existsSync(file)){if(this.fileHash(file)!==mapping.sha256)throw itemFault('the file on this computer does not match its record, an integrity mismatch');}
        else if(carried=this.carried(mapping)){atomic(file,fs.readFileSync(carried));found++;}
        else {const bytes=await this.download(mapping.file);if(hash(bytes)!==mapping.sha256)throw itemFault('what the server sent does not match its record, an integrity mismatch');atomic(file,bytes);downloaded++;}
        const prior=local.find(m=>m.path===mapping.path);
        if(prior?.removed_at&&prior.sha256===mapping.sha256){await this.request('/api/media/tombstone',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(prior)});return;}
        if(prior&&prior.sha256!==mapping.sha256){const id='media-conflict-'+hash([mapping.path,prior.sha256,mapping.sha256]).slice(0,24);if(!this.store.get('review_queue',id))this.store.save('review_queue',{id,suggestion_type:'media_conflict',title:'Keep both media versions for '+mapping.path,payload:{local:prior,remote:mapping},status:'pending_review'});return;}
        atomic(path.join(this.root,hash(mapping.path)+'.mapping.json'),JSON.stringify(mapping));
      });
      for(const mapping of local.filter(m=>!m.removed_at&&!remote.some(r=>r?.path===m.path)))await item(mapping,async()=>{
        const file=this.file(mapping);if(!fs.existsSync(file))throw itemFault('it is missing on this computer');
        const bytes=fs.readFileSync(file);if(hash(bytes)!==mapping.sha256)throw itemFault('the file on this computer does not match its record, an integrity mismatch');
        await this.request('/api/media/transfer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mapping,data:bytes.toString('base64')})});uploaded++;
      });
      this.last={state:failed.length?'pending':'synced',at:new Date().toISOString(),downloaded,uploaded,found,...(failed.length?{failed,error:couldNotCopy(failed)}:{})};
    }catch(e){this.last={state:'pending',at:new Date().toISOString(),error:e.message};}
    atomic(path.join(this.store.state,'media-sync-status.json'),JSON.stringify(this.last));return this.last;
  }
}
