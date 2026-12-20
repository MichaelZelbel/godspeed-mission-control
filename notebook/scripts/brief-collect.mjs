#!/usr/bin/env node
// THE BRIEF COLLECTION (2.0.0-beta.44, ticket 01, #1449). Every source of the morning brief is read
// before the brief is written, into the list core/brief-items.mjs keeps on this computer. The
// "Brief collection" routine runs this half an hour before the brief (core/native-scheduler.mjs,
// followCollection; core/routine-scripts/godspeed_routines.py, brief_collect), and the brief runs
// it at its own start for every source not collected today and once more for a source that timed
// out earlier today (core/briefing.mjs, briefCollection below).
//
//   GODSPEED_WORKSPACE=<mission control> node notebook/scripts/brief-collect.mjs [--godspeed <mission control>]
//
// Each enabled source runs with its own time limit (its collector's, 60 seconds unless it says
// otherwise), all at once. A source that fails or runs out of time is recorded in status.json and
// never stops the others or the brief. One collection runs at a time on this computer: a
// second caller waits for the running one (up to the longest limit), then collects only what that
// run did not. It prints nothing and sends nothing; only a failure of its own files fails the run,
// with one sentence that carries nothing it collected.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {dayOf} from '../core/trackers.mjs';
import {scrubCredentials} from '../core/runtime.mjs';
import {briefSources,addItems,readItems,countItems,readStatus,writeStatus,pruneItems,takeCollectLock,collectedOn,forgetSource,KEEP_DAYS} from '../core/brief-items.mjs';
import {toldOn} from '../core/brief-sent.mjs';
import {collectorFor,DEFAULT_TIMEOUT_MS} from '../core/brief-collectors.mjs';
import {prepareMailSources} from '../core/brief-mail.mjs';
import {sweepCalendars} from '../core/brief-calendar.mjs';
import {collectPublisherDates,PUBLISHER_COLLECT_TIMEOUT_MS,WORLD_KINDS} from '../core/brief-world.mjs';

// How much longer than the longest source a caller waits for a running collection.
export const LOCK_MARGIN_MS=5000;
const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';
// One sentence of a failure, without anything that looks like a credential.
const sentence=error=>scrubCredentials(String(error?.message||error||'It failed.').split('\n')[0]).trim().slice(0,300)||'It failed.';
const errorKind=error=>typeof error?.kind==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(error.kind)?error.kind:'failed';
// What a collector may add to its source's status: plain values, never item text (brief-collectors.mjs).
const RESERVED=new Set(['source','label','kind','collected_at','ok','error_kind','error','count','left_out','brief_timeout_retry_day']);
function ownStatus(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 let text;try{text=JSON.stringify(Object.fromEntries(Object.entries(value).filter(([key])=>!RESERVED.has(key))));}catch{return {};}
 return text.length<=20000?JSON.parse(text):{};
}

async function collectOne({store,query,provider,source,collector,previous,now,today}){
 const base={source:source.id,label:source.label,kind:source.kind,collected_at:now.toISOString()};
 const failed=(error_kind,error)=>({...base,ok:false,error_kind,error,count:countItems(store.root,source.id,today),left_out:0});
 if(!collector)return failed('no-collector','Godspeed cannot read this kind of source on this computer yet.');
 const since=previous?.ok&&Number.isFinite(Date.parse(previous.collected_at))?new Date(previous.collected_at):new Date(now.getTime()-86400000);
 const controller=new AbortController();let timer;
 const limit=new Promise((_,reject)=>{timer=setTimeout(()=>{const seconds=Math.round(collector.timeoutMs/1000);controller.abort();reject(Object.assign(Error('It took longer than '+seconds+(seconds===1?' second':' seconds')+' and was stopped.'),{kind:'timeout'}));},collector.timeoutMs);});
 try{
  const found=await Promise.race([Promise.resolve().then(()=>collector.collect({store,query,provider,source,since,now,signal:controller.signal})),limit]);
  const items=Array.isArray(found)?found:Array.isArray(found?.items)?found.items:null;
  if(!items)return failed('failed','It returned no list of what it found.');
  // A collector may count what it left out itself (LinkedIn mail of a template it does not know): that is added to the list's own count.
  const lefts=Number(Array.isArray(found)?0:found.status?.left_out);
  return {...base,ok:true,error_kind:null,error:null,items,own:ownStatus(Array.isArray(found)?null:found.status),collector_left_out:Number.isInteger(lefts)&&lefts>0?lefts:0};
 }catch(error){return failed(errorKind(error),sentence(error));}
 finally{clearTimeout(timer);controller.abort();}
}

// Collects every enabled source, or those named in only. With missing, collects sources not
// collected today and today's timeouts that have not had a brief retry. Returns {ran, busy, results},
// where busy means the other collection did not finish in time, and results lists what ran here.
export async function collectAll({root,store=null,query=null,provider=null,now=new Date(),only=null,missing=false,waitMs=null}={}){
 store||=new Store(root,{device:machineDevice(root).id});query||=new QueryService(store);
 const zone=zoneOf(store),today=dayOf(now,zone);
 // A connected Gmail brings its two sources, a disconnected one has what it brought deleted (brief-mail.mjs). Never stops a collection.
 try{prepareMailSources(store);}catch(error){console.error('The Gmail sources of the brief could not be prepared: '+sentence(error));}
 const wanted=briefSources(store).filter(s=>s.enabled!==false&&(!only||only.includes(s.id)));
 const collectors=new Map(await Promise.all(wanted.map(async s=>[s.id,await collectorFor(s.kind).catch(()=>null)])));
 const longest=Math.max(DEFAULT_TIMEOUT_MS,...[...collectors.values()].filter(Boolean).map(c=>c.timeoutMs));
 const before=readStatus(store.root);
 const publisherWait=briefSources(store).some(s=>s.enabled!==false&&WORLD_KINDS.includes(s.kind))?PUBLISHER_COLLECT_TIMEOUT_MS:0;
 const lock=await takeCollectLock(store.root,{waitMs:waitMs??longest+publisherWait+LOCK_MARGIN_MS});
 if(!lock)return {ran:false,busy:true,results:[]};
 try{
  pruneItems(store.root,{today,defined:briefSources(store).map(s=>s.id)});
  // A calendar removed, here or on another computer, leaves no link or copy behind (brief-calendar.mjs).
  try{sweepCalendars(store,{now:now.getTime()});}catch{}
  const status=readStatus(store.root);
  const retries=new Set((missing?wanted:[]).filter(({id})=>{
   const entry=status[id];
   return collectedOn(entry,today,zone)&&entry.ok===false&&entry.error_kind==='timeout'&&entry.brief_timeout_retry_day!==today;
  }).map(s=>s.id));
  // Claim the retry before making the request. A later collection cannot repeat it if this
  // process stops mid-read, and a waiting brief rechecks the claim under the same lock.
  if(retries.size){
   for(const id of retries)status[id].brief_timeout_retry_day=today;
   writeStatus(store.root,status);
  }
  // A caller that waited collects only what the other run did not, or a newly timed-out source.
  const todo=wanted.filter(({id})=>{
   const entry=status[id],at=entry?.collected_at;
   const collectedWhileWaiting=lock.waited&&at&&at!==before[id]?.collected_at;
   return retries.has(id)||(!collectedWhileWaiting&&!(missing&&collectedOn(entry,today,zone)));
  });
  const runs=await Promise.all(todo.map(source=>collectOne({store,query,provider,source,collector:collectors.get(source.id),previous:status[source.id],now,today})));
  // A source disconnected while it was read keeps nothing (brief-items.mjs forgetSource).
  const defined=new Set(briefSources(store).map(s=>s.id)),results=[];
  const latest=readStatus(store.root);
  for(const run of runs){
   if(!defined.has(run.source))continue;
   const {items,own,collector_left_out=0,...entry}=run;
   if(status[run.source]?.brief_timeout_retry_day===today)entry.brief_timeout_retry_day=today;
   if(entry.ok)try{
    const stored=addItems(store.root,{source:todo.find(s=>s.id===run.source),day:today,items,now});
    Object.assign(entry,{count:stored.count,left_out:stored.left_out+collector_left_out},own);
   }catch(error){Object.assign(entry,{ok:false,error_kind:'not-kept',error:sentence(error),count:countItems(store.root,run.source,today),left_out:0});}
   latest[run.source]=entry;results.push(entry);
  }
  writeStatus(store.root,latest);
  try{await collectPublisherDates({store,today,only});}catch(error){console.error('The brief could not keep its publisher dates: '+sentence(error));}
  return {ran:true,busy:false,results};
 }finally{lock.release();}
}

// What the brief is given about its sources (core/briefing.mjs): it collects first every enabled
// source not collected today and retries today's timeouts once, then reads each source's status
// and today's items. A collection that cannot run leaves the sources as they were.
//
// AN ITEM IS TOLD ONCE (ticket 38, #1527). The mail window reaches back to the last good collection and
// at least 24 hours (core/brief-mail.mjs windowStart), so two collections less than a day apart, a late
// brief or a collection run again bring a mail a second time, into today's items. So the items given
// leave out what a brief of today or of the seven days before told, the days whose items are kept
// (pruneItems): what it cites and every mail it sorted (core/brief-sent.mjs toldOn), matched by the
// item's id, which is its source and its own id there (a mail's Message-ID). A calendar event is left
// out only when a brief of today told it: an event on today's calendar is told today, whatever an
// earlier brief said about it as tomorrow's. What is collected and kept does not change. sentRoot:
// where the briefs as sent are kept (a rehearsal's copy has none).
export function untold(items,told,today){
 return items.filter(item=>!told.has(item.id)||item.kind==='calendar'&&!told.get(item.id).has(today));
}
export async function briefCollection({store,query,provider=null,now=new Date(),sentRoot=store.root}){
 let busy=false;
 try{busy=(await collectAll({root:store.root,store,query,provider,now,missing:true})).busy;}
 catch(error){console.error('The brief\'s sources could not be collected: '+sentence(error));}
 const zone=zoneOf(store),today=dayOf(now,zone),status=readStatus(store.root),enabled=briefSources(store).filter(s=>s.enabled!==false);
 const sources=enabled.map(source=>{
  const entry=status[source.id]||null,fresh=collectedOn(entry,today,zone);
  return {source:source.id,label:source.label,kind:source.kind,collected_at:entry?.collected_at||null,collected_today:fresh,ok:fresh?entry.ok===true:null,error_kind:fresh?entry.error_kind||null:busy?'still-collecting':'not-collected',error:fresh?entry.error||null:null,count:fresh?entry.count||0:0,left_out:fresh?entry.left_out||0:0,...(fresh&&Array.isArray(entry.unread)?{unread:entry.unread}:{})};
 });
 const watch=status.watch&&collectedOn(status.watch,today,zone)?{widened:status.watch.widened||null}:null;
 let told=new Map();
 try{told=toldOn(sentRoot,today,{days:KEEP_DAYS});}catch(error){console.error('What earlier briefs told could not be read: '+sentence(error));}
 return {sources,items:untold(readItems(store.root,{day:today,sources:enabled.map(s=>s.id)}),told,today),watch,status,enabled};
}

// The routine's run. Not a top-level await: morning-brief.mjs reaches this module again through
// core/briefing.mjs, and a module still awaiting at its top level would wait for itself.
async function main(root){
 try{
  const store=new Store(path.resolve(root),{device:machineDevice(path.resolve(root)).id});
  // The AI the brief writes with judges whether a watched page changed; without one, a page that
  // changed fails its topic alone (core/procedures.mjs).
  const {notebookProvider,briefNow}=await import('./morning-brief.mjs');
  let provider=null;try{provider=notebookProvider(store);}catch{}
  // The brief's own clock (GODSPEED_NOW when a test freezes it, else the real time), so the routine and
  // the brief agree on the day and on when the last collection was (ticket 38, #1527).
  const {busy}=await collectAll({root:store.root,store,provider,now:briefNow()});
  if(busy)console.error('Another brief collection was still running, so this one collected nothing.');
  process.exit(0);
 }catch(error){
  console.error('The brief collection could not keep what it found: '+sentence(error));
  process.exit(1);
 }
}
// Disconnecting a source's mailbox (tools/mc-mail.js disconnect gmail): the items and the status of each source named are deleted
// at once. It waits, up to the longest time limit, for a collection that is running, so one that read the mailbox just before
// cannot write its items back afterwards.
export async function forgetSources({root,ids}){
 const lock=await takeCollectLock(root,{waitMs:DEFAULT_TIMEOUT_MS*3+LOCK_MARGIN_MS});
 try{for(const id of ids)forgetSource(root,id);}finally{lock?.release();}
 return ids;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const at=process.argv.lastIndexOf('--godspeed'),root=(at>0&&process.argv[at+1])||process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root){console.error('The brief collection does not know which mission control to read (GODSPEED_WORKSPACE).');process.exit(2);}
 const forget=process.argv.flatMap((arg,i)=>arg==='--forget'&&/^[a-z0-9][a-z0-9-]{0,62}$/.test(process.argv[i+1]||'')?[process.argv[i+1]]:[]);
 if(process.argv.includes('--forget')&&!forget.length){console.error('--forget needs the id of a source.');process.exit(2);}
 if(forget.length){
  forgetSources({root:path.resolve(root),ids:forget}).then(()=>process.exit(0),error=>{console.error('The collected items could not be deleted: '+sentence(error));process.exit(1);});
 }else main(root);
}
