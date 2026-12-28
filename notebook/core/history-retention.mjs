// Which earlier versions of records (record_history) are cleared, and which are kept.
//
// Every change to a record writes the old version as a file. Until 28 December 2026 nothing
// cleared them but three types (jobs, job_receipts, note_conversations): the owner's notebook held
// 24,307 files, about 98 MB, and 1,700 more every week. Two rules now:
//
// The careful rule is the default, also for a type nobody thought of: every version that was
// current in the last 90 days, and always the newest 20 versions of each record however old.
// The short rule is for the machine's own bookkeeping: two days. A type stands on that list only
// when nothing reads its versions later (checked in the code, 28 December 2026: the readers of
// record_history are the Activity Log (tracked types only), the notes' version panel
// (connectors.mjs), the instructions' earlier versions (identity-shelf.mjs), the lead comparison,
// the suggestion filter and the stale-save merge in versionOf, which falls back to the screen's copy).
// A type with a reader is not on the list: take it off here when a new reader appears.

export const KEEP_MS=90*86400000,KEEP_NEWEST=20,SHORT_MS=2*86400000;
// Type -> how many of the newest versions of each record the short rule still keeps.
export const SHORT_KEPT=new Map([['settings',3],...['notifications','health_observations','conversation_messages','note_ai_jobs','command_receipts','review_queue','review_queue_bulk_jobs','connector_status','work_tool_receipts','jobs','job_receipts','note_conversations'].map(t=>[t,0])]);

const of=(store,type)=>typeof store.ofType==='function'?store.ofType(type):store.list(type);
const at=t=>Date.parse(t)||0;
const revisionOf=h=>Number(h.snapshot?.revision)||Number(/-(\d+)-[0-9a-f]{12}$/.exec(h.id)?.[1])||0;

// The versions something still points at: a version is never cleared while one of these does.
function pinned(store){
  const ids=new Set(),hashes=new Set();
  // A lead comparison names the retained version of an on-time output (history_id), and finds
  // an earlier one again by the hash of the version it read (the last 12 characters of a history id).
  for(const c of of(store,'lead_comparisons'))for(const o of c.outputs||[]){if(o?.history_id)ids.add(o.history_id);if(typeof o?.source_hash==='string')hashes.add(o.source_hash.slice(0,12));}
  return {ids,hashes};
}

// The ids ('record_history/<id>') to clear now, oldest first, for the whole notebook.
export function historyToClear(store,now=Date.now()){
  const groups=new Map();
  for(const h of of(store,'record_history')){if(!h.source_uid)continue;let g=groups.get(h.source_uid);if(!g)groups.set(h.source_uid,g=[]);g.push(h);}
  const {ids,hashes}=pinned(store),current=uid=>{const key=store.keyOfUid?.get(uid);return key&&store.records?.get(key);};
  const out=[];
  for(const [uid,all] of groups){
    all.sort((a,b)=>revisionOf(a)-revisionOf(b)||at(a.recorded_at)-at(b.recorded_at));
    const type=all[0].source_type,short=SHORT_KEPT.get(type),n=all.length;
    let first=n;
    if(short!==undefined){
      // As before: two days after the version was written, and the newest few of a record that has any.
      all.forEach((h,i)=>{if(i>=n-short||at(h.recorded_at||h.updated_at)>=now-SHORT_MS)first=Math.min(first,i);});
    }else{
      // A version was current until the next one was saved: that moment, not the day it was written,
      // says whether it is still inside the 90 days.
      const live=current(uid);
      all.forEach((h,i)=>{
        const until=i<n-1?at(all[i+1].recorded_at):at(live?.updated_at)||at(h.recorded_at);
        if(i>=n-KEEP_NEWEST||until>=now-KEEP_MS)first=Math.min(first,i);
      });
    }
    if(first===0)continue;
    // The first version with the note's newest processed_at is the text its last processing read (suggestion-filter.mjs).
    let reads=null;
    if(type==='notes'){const live=current(uid);if(live?.processed_at)reads=all.find(h=>h.snapshot?.processed_at===live.processed_at)?.id;}
    for(let i=0;i<first;i++){
      const h=all[i];
      if(ids.has(h.id)||h.id===reads||(type==='collection_items'&&hashes.has(h.id.slice(-12))))continue;
      out.push(h);
    }
  }
  return out.sort((a,b)=>at(a.recorded_at)-at(b.recorded_at)).map(h=>'record_history/'+h.id);
}
