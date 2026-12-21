import fs from 'node:fs';import path from 'node:path';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {hash,atomic,syncFolder} from './records/store.mjs';
import {canonical} from './canonical-json.mjs';
import {phoneFeedId} from './health-feed-id.mjs';
import {PHONE_SOURCE,PHONE_VIA} from './health-inputs.mjs';
import {PHONE_SUM_METRICS} from './phone-health-columns.mjs';
import {addDays,zonedToUtc,now as clockNow} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

// A phone's health data (issue #214, 4 November 2026). The iPhone app Health Auto Export posts its
// data to a server notebook every hour; this keeps each upload as one line in a per-machine file
// and turns the days it touches into the same `health_observations` day records the CSV feed
// writes (personal-operations.mjs, `health-import-csv`). The receiver and `health import FOLDER`
// share buildDays and writeDays, so one folder of old lines builds the days the phone would have.
export const SOURCE=PHONE_SOURCE;
export const KEEP_DAYS=30;
export const BODY_LIMIT=20*1024*1024;

// The secrets and the raw uploads live in the state folder: it is outside the durable roots
// (file-policy.mjs), so neither is ever synced, indexed or backed up.
export const tokenFile=state=>path.join(state,'ingest-token');
export const rawFolder=state=>path.join(state,'health-uploads');
export const lastUploadFile=state=>path.join(state,'phone-health-last-upload');

// The token file is valid when it is a regular, readable, non-empty file that only the server's user can read
// (0600 where the platform has modes). Anything else is a damaged token: no upload is accepted with it, and only a
// renewal replaces it. The one place that decides is readToken: null for a missing or damaged token.
export function tokenState(state){
 const file=tokenFile(state);let stat;
 try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return {token:null,damaged:false};return {token:null,damaged:true};}
 if(!stat.isFile()||process.platform!=='win32'&&(stat.mode&0o777)!==0o600)return {token:null,damaged:true};
 let token;try{token=fs.readFileSync(file,'utf8').trim();}catch{return {token:null,damaged:true};}
 return token?{token,damaged:false}:{token:null,damaged:true};
}
export const readToken=state=>tokenState(state).token;
export const tokenDamaged=state=>tokenState(state).damaged;
function writeToken(state,token){
 const file=tokenFile(state);
 try{if(!fs.lstatSync(file).isFile())fs.rmSync(file,{recursive:true,force:true});}catch{}
 atomic(file,token);fs.chmodSync(file,0o600);return token;
}
// The token, made once if there is none. A damaged one is left alone (null): renewToken replaces it.
export function ensureToken(state){
 const {token,damaged}=tokenState(state);
 if(token||damaged)return token;
 return writeToken(state,randomBytes(32).toString('base64url'));
}
export const renewToken=state=>writeToken(state,randomBytes(32).toString('base64url'));
const digest=text=>createHash('sha256').update(String(text)).digest();
export function tokenMatches(state,presented){
 if(!presented)return false;
 const token=readToken(state);
 return !!token&&timingSafeEqual(digest(token),digest(presented));
}

// "2026-10-25 02:30:00.250 +0200" as a moment. Compared as text it is wrong across the repeated
// hour when daylight saving ends: 02:30 +0200 is earlier than 02:10 +0100.
const INSTANT=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;
function timestampOf(text){
 const m=INSTANT.exec(String(text||'').trim());if(!m)return null;
 const [,year,month,day,hour,minute,second='00',fraction='',zone='Z']=m;
 const [y,mo,d,h,mi,s]=[year,month,day,hour,minute,second].map(Number);
 if(mo<1||mo>12||d<1||h>23||mi>59||s>59)return null;
 let offset=0;
 if(zone!=='Z'){
  const digits=zone.slice(1).replace(':',''),offsetHours=Number(digits.slice(0,2)),offsetMinutes=Number(digits.slice(2));
  if(offsetHours>23||offsetMinutes>59)return null;
  offset=(zone[0]==='-'?-1:1)*(offsetHours*60+offsetMinutes);
 }
 const digits=fraction.slice(1),millis=Number(digits.slice(0,3).padEnd(3,'0'));
 const date=new Date(0);date.setUTCFullYear(y,mo-1,d);date.setUTCHours(h,mi,s,millis);
 if(date.getUTCFullYear()!==y||date.getUTCMonth()!==mo-1||date.getUTCDate()!==d)return null;
 return {day:year+'-'+month+'-'+day,hms:hour+':'+minute+':'+second,instant:date.getTime()-offset*60000,minuteAligned:s===0&&millis===0&&!/[1-9]/.test(digits.slice(3))};
}
export function instantOf(text){
 return timestampOf(text)?.instant??NaN;
}
// A date without a time sorts before any moment.
const when=text=>{const t=instantOf(text);return Number.isNaN(t)?-Infinity:t;};
const utcDay=date=>date.toISOString().slice(0,10);

const rawFile=(state,day)=>path.join(rawFolder(state),day+'.jsonl');
// The stored raw line has one owner: encodeRawLine writes it, parseRawLine reads it back (and reads the
// legacy receiver's lines too, which also carry the sender: that field is dropped here and never stored).
// Anything that is not an upload with a readable receive time and an object of data is null.
export const encodeRawLine=upload=>JSON.stringify({received_at:upload.received_at,data:upload.data});
// What an upload's data must look like to be kept at all, wherever it arrives from: an object whose metrics and
// workouts, when present, are lists. The receiver and the raw-line parser (so the importer) both use this.
export const isUploadShape=data=>!!data&&typeof data==='object'&&!Array.isArray(data)&&[data.metrics,data.workouts].every(x=>x===undefined||Array.isArray(x));
export function parseRawLine(text){
 let line;try{line=JSON.parse(text);}catch{return null;}
 if(!Number.isFinite(instantOf(line?.received_at))||!isUploadShape(line.data))return null;
 return {received_at:line.received_at,data:line.data};
}
export function appendRaw(state,upload){
 const folder=rawFolder(state),file=rawFile(state,utcDay(new Date(instantOf(upload.received_at))));
 fs.mkdirSync(folder,{recursive:true,mode:0o700});fs.chmodSync(folder,0o700);
 const size=fs.existsSync(file)?fs.statSync(file).size:0;
 fs.appendFileSync(file,encodeRawLine(upload)+'\n',{mode:0o600});fs.chmodSync(file,0o600);
 // Takes this line back out of the file: only valid while nothing else has appended (under the store lock).
 return ()=>{if(size)fs.truncateSync(file,size);else fs.rmSync(file,{force:true});};
}
const rawDays=state=>{try{return fs.readdirSync(rawFolder(state)).map(name=>/^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1]).filter(Boolean);}catch(error){if(error.code==='ENOENT')return [];throw error;}};
export function pruneRaw(state,now=clockNow()){
 const oldest=addDays(utcDay(now),-KEEP_DAYS);let removed=0;
 for(const day of rawDays(state))if(day<oldest){fs.rmSync(rawFile(state,day),{force:true});removed++;}
 return removed;
}
// A line damaged by hand is skipped: the file is the machine's own.
export function readRaw(state,fromDay){
 const lines=[];
 for(const day of rawDays(state).filter(d=>d>=fromDay).sort())for(const text of fs.readFileSync(rawFile(state,day),'utf8').split('\n')){
  const line=text?parseRawLine(text):null;if(line)lines.push(line);
 }
 return inReceiveOrder(lines);
}
const inReceiveOrder=lines=>lines.map((line,at)=>({line,at,when:instantOf(line.received_at)})).sort((a,b)=>a.when-b.when||a.at-b.at).map(x=>x.line);

// Raw uploads leave after 30 days, but the connection check needs the time of the last accepted one
// for as long as the receiver exists. Imported raw lines never passed the receiver, so they cannot
// establish this receipt.
export function lastAcceptedUpload(state){
 let received;try{received=fs.readFileSync(lastUploadFile(state),'utf8').trim();}catch{return undefined;}
 return Number.isFinite(instantOf(received))?received:undefined;
}
function rememberAcceptedUpload(state,received){
 atomic(lastUploadFile(state),received+'\n');fs.chmodSync(lastUploadFile(state),0o600);
}

const LAST={weight_body_mass:'weight_kg',body_fat_percentage:'body_fat_pct',lean_body_mass:'lean_kg',waist_circumference:'waist_cm'};
const RUNS=new Set(['running','outdoor running','indoor running','run','outdoor run','indoor run']);
const WALK_PACE=9;
const round=n=>Math.round(n*100)/100;
function number(value){
 if(value===null||typeof value==='boolean'||typeof value==='string'&&value.trim()==='')return null;
 let n;try{n=Number(value);}catch{return null;}
 return Number.isFinite(n)?n:null;
}
const hhmm=text=>/^\d{2}:\d{2}$/.test(String(text).slice(11,16))?String(text).slice(11,16):null;

function minutesOf(duration){
 if(duration&&typeof duration==='object'){
  const qty=number(duration.qty);if(qty===null)return 0;const units=String(duration.units||'min').toLowerCase();
  return /^s(ec)?/.test(units)?qty/60:/^h/.test(units)?qty*60:qty;
 }
 return (number(duration)??0)/60;
}
function kilometresOf(distance){
 const qty=number(distance?.qty);if(qty===null)return 0;
 return String(distance.units||'km').toLowerCase()==='m'?qty/1000:qty;
}

function pointsOf(uploads){
 const seen=new Map();let at=0,payload=0;
 for(const [upload,{data}] of uploads.entries())for(const metric of Array.isArray(data?.metrics)?data.metrics:[]){
  const payloadAt=payload++,points=new Map(),sampleDays=new Set(),summed=Object.hasOwn(PHONE_SUM_METRICS,metric?.name);
  for(const point of Array.isArray(metric?.data)?metric.data:[]){
   const timestamp=timestampOf(point?.date);if(!timestamp)continue;
   const p={name:metric.name,units:metric.units,point,...timestamp,at:at++,upload};
   if(summed){
    const key=JSON.stringify([point.date,point.source]);
    points.delete(key);
    points.set(key,p);
   }else{
    const payload=p.hms.slice(6)!=='00'?payloadAt:null;
    seen.set(JSON.stringify([p.name,point.date,point.source,payload]),p);
   }
  }
  for(const [key,p] of points){
   const qty=number(p.point.qty);
   if(qty===null){points.delete(key);continue;}
   p.qty=qty;
   if(!p.minuteAligned)sampleDays.add(p.day);
  }
  for(const p of points.values()){
   const sampleWindow=sampleDays.has(p.day);
   const payload=sampleWindow?payloadAt:null;
   const identity=[p.name,p.point.date,p.point.source];
   // A standalone minute leaves aligned window members intact. A newer window supersedes both copies.
   if(sampleWindow&&p.minuteAligned)seen.delete(JSON.stringify([...identity,null]));
   const key=JSON.stringify([...identity,sampleWindow&&p.minuteAligned?'window':payload]);
   // A replacement takes the position of its newest occurrence.
   seen.delete(key);
   seen.set(key,{...p,sampleWindow,payload});
  }
 }
 return [...seen.values()];
}
// A workout sent again (same id or same start) counts once, as the copy received last.
function workoutsOf(uploads){
 let kept=[];
 for(const {data} of uploads)for(const workout of Array.isArray(data?.workouts)?data.workouts:[]){
  if(!workout||!timestampOf(workout.start))continue;
  kept=kept.filter(old=>!(workout.id!==undefined&&old.id===workout.id)&&old.start!==workout.start);kept.push(workout);
 }
 return kept;
}
const later=(a,b)=>b.instant>a.instant||b.instant===a.instant&&b.at>a.at?b:a;
const sumQuantity=p=>String(p.units).toLowerCase()==='kj'?p.qty/4.184:p.qty;
function summedMetric(group){
 const samples=new Map(),byMinute=new Map();
 for(const p of group){
  if(p.sampleWindow){
   if(!samples.has(p.payload))samples.set(p.payload,[]);
   samples.get(p.payload).push(p);
   continue;
  }
  const key=Math.floor(p.instant/60000),previous=byMinute.get(key);
  const kept=previous?.upload===p.upload?previous.points:[];
  const source=String(p.point.source||'');
  if(source)byMinute.set(key,{upload:p.upload,points:[...kept.filter(old=>String(old.point.source||'')),p]});
  else if(!kept.some(old=>old.point.source))byMinute.set(key,{upload:p.upload,points:[p]});
 }
 const kept=[...byMinute.values()].flatMap(({points})=>points),perMinute=kept.reduce((sum,p)=>sum+sumQuantity(p),0);
 if(!samples.size)return kept.length?perMinute:null;
 const lastMinute=kept.length?Math.max(...kept.map(p=>p.instant)):-Infinity;
 const candidates=[...samples.values()].map(points=>{
  let total=0,trailing=0;
  for(const p of points){
   const qty=sumQuantity(p);
   total+=qty;
   // The cutoff is a whole minute. An off-minute tie is a fraction below millisecond precision.
   if(p.instant>lastMinute||p.instant===lastMinute&&!p.minuteAligned)trailing+=qty;
  }
  return Math.max(total,perMinute+trailing);
 });
 return Math.max(...candidates);
}

// uploads: [{received_at,data}] in receive order. Returns Map(day -> Map(metric -> value)).
export function buildDays(uploads){
 const days=new Map(),dataUntil=new Map(),put=(day,metric,value)=>{if(!days.has(day))days.set(day,new Map());days.get(day).set(metric,typeof value==='number'?round(value):value);};
 const groups=new Map(),points=pointsOf(uploads);
 for(const p of points){const key=p.name+'\n'+p.day;(groups.get(key)||groups.set(key,[]).get(key)).push(p);}
 for(const point of points)if(point.name!=='sleep_analysis'&&(point.qty??number(point.point.qty))!==null&&Number.isFinite(point.instant)){
  const previous=dataUntil.get(point.day);if(!previous||later(previous,point)===point)dataUntil.set(point.day,point);
 }
 for(const group of groups.values()){
  const {name,day}=group[0];
  if(Object.hasOwn(PHONE_SUM_METRICS,name)){
   const sum=summedMetric(group);if(sum!==null)put(day,PHONE_SUM_METRICS[name],sum);
  }else if(LAST[name]){
   const winner=group.filter(p=>number(p.point.qty)!==null).reduce((a,b)=>a?later(a,b):b,null);
   if(winner)put(day,LAST[name],number(winner.point.qty));
  }
 }
 // Sleep: the day's longest structured record, else the day's largest plain total.
 for(const [key,group] of groups){
  if(!key.startsWith('sleep_analysis\n'))continue;const day=group[0].day;
  const records=group.filter(p=>number(p.point.totalSleep)!==null).sort((a,b)=>number(b.point.totalSleep)-number(a.point.totalSleep)||b.at-a.at);
  if(records.length){
   const {point}=records[0];
   for(const [field,metric] of [['inBed','sleep_in_bed_h'],['totalSleep','sleep_total_h'],['deep','sleep_deep_h'],['rem','sleep_rem_h']])if(number(point[field])!==null)put(day,metric,number(point[field]));
   if(hhmm(point.sleepStart))put(day,'sleep_start',hhmm(point.sleepStart));if(hhmm(point.sleepEnd))put(day,'sleep_end',hhmm(point.sleepEnd));
  }else{
   const quantities=group.map(p=>number(p.point.qty)).filter(q=>q!==null);if(quantities.length)put(day,'sleep_total_h',Math.max(...quantities));
  }
 }
 const totals=new Map();
 for(const workout of workoutsOf(uploads).sort((a,b)=>(when(a.start)>when(b.start))-(when(a.start)<when(b.start)))){
  const day=timestampOf(workout.start).day,minutes=minutesOf(workout.duration),km=kilometresOf(workout.distance),sum=totals.get(day)||totals.set(day,{}).get(day);
  const add=(metric,value)=>{sum[metric]=(sum[metric]||0)+value;};
  if(RUNS.has(String(workout.name).trim().toLowerCase())){
   const walk=km>0&&minutes/km>=WALK_PACE;add(walk?'walk_km':'run_km',km);add(walk?'walk_min':'run_min',minutes);
  }else{add('workout_min',minutes);(sum.types||=[]);if(!sum.types.includes(workout.name))sum.types.push(workout.name);}
 }
 for(const [day,{types,...numbers}] of totals){for(const [metric,value] of Object.entries(numbers))put(day,metric,value);if(types)put(day,'workout_types',types.join('+'));}
 Object.defineProperty(days,'dataUntil',{value:new Map([...dataUntil].map(([day,point])=>[day,point.hms]))});
 return days;
}

// Writes the built days as day records. A day whose raw files may be gone (a point dated D reaches
// the notebook in a file of UTC day D-1 or later, and those still exist for the last KEEP_DAYS-1
// days) keeps the records it has: a rebuild may add a metric there, never change or lose one.
// Call under store.withLock.
export function writeDays(store,built,{now=clockNow()}={}){
 const timezone=store.get('settings','installation')?.timezone||'UTC',oldestCovered=addDays(utcDay(now),-(KEEP_DAYS-1)),rows=[];
 for(const [day,metrics] of [...built].sort()){
  for(const [metric,value] of metrics){
   const id=phoneFeedId(SOURCE,day,metric),previous=store.get('health_observations',id);
   const data_until=built.dataUntil?.get(day);
   if(previous&&(day<oldestCovered||!previous.removed_at&&previous.value===value&&previous.date_precision==='day'&&previous.data_until===data_until))continue;
   rows.push(store.prepare('health_observations',{id,metric,value,source:SOURCE,via:PHONE_VIA,observed_on:day,date_precision:'day',observed_at:zonedToUtc(day,'00:00',timezone).toISOString(),...(data_until?{data_until}:{}),...(previous?.removed_at?{removed_at:null}:{})},previous));
  }
 }
 if(rows.length)store.commit(rows);
 return {written:rows.length};
}

export function touchedDays(data){
 const days=new Set();
 for(const metric of Array.isArray(data?.metrics)?data.metrics:[])for(const point of Array.isArray(metric?.data)?metric.data:[]){const day=timestampOf(point?.date)?.day;if(day)days.add(day);}
 for(const workout of Array.isArray(data?.workouts)?data.workouts:[]){const day=timestampOf(workout?.start)?.day;if(day)days.add(day);}
 return [...days].sort();
}

// The days an upload touches, rebuilt from the raw files that can carry them: day D reaches the
// notebook on UTC day D-1 at the earliest, so older files are not read.
function rebuild(store,touched,{now}){
 if(!touched.length)return {days:[],written:0};
 const wanted=new Set(touched),built=buildDays(readRaw(store.state,addDays(touched[0],-1)));
 for(const day of [...built.keys()])if(!wanted.has(day))built.delete(day);
 return {days:touched,...writeDays(store,built,{now})};
}

export function acceptUpload(store,data,{now=clockNow()}={}){
 return store.withLock(()=>{
  const undo=appendRaw(store.state,{received_at:now.toISOString(),data});
  // An upload that could not become day records is not kept either, so the phone's retry is the only copy.
  try{
   pruneRaw(store.state,now);const result=rebuild(store,touchedDays(data),{now});
   try{rememberAcceptedUpload(store.state,now.toISOString());}catch(error){throw Object.assign(error,{retained:true,receiptFailed:true});}
   return result;
  }catch(error){
   if(error.retained)throw error;
   try{undo();}catch(rollback){throw Object.assign(error,{retained:true,rollbackMessage:rollback.message});}
   throw error;
  }
 });
}

// A complete tied sequence can fill gaps in the store's sequence. When the archive
// cannot account for the stored order, preserve it and append only unmatched occurrences.
function mergeTiedReceipts(stored,incoming){
 if(!stored.length)return incoming;
 const keyOf=({data})=>canonical(data);
 const keys=stored.map(keyOf),archive=incoming.map(keyOf);
 let matched=0;
 for(const key of archive)if(key===keys[matched])matched++;
 if(matched===keys.length)return incoming.length===stored.length?stored:incoming;
 const copies=new Map();
 for(const key of keys)copies.set(key,(copies.get(key)??0)+1);
 const extra=incoming.filter((_,i)=>{
  const key=archive[i],count=copies.get(key);
  if(!count)return true;
  copies.set(key,count-1);
  return false;
 });
 return extra.length?[...stored,...extra]:stored;
}

const writeRawFile=(file,bytes)=>atomic(file,bytes,{mode:0o600,exactMode:true,sync:false});
const syncRawFolder=folder=>syncFolder(folder,{strict:true});

function replaceRawDay(state,day,lines,undos){
 const folder=rawFolder(state),file=rawFile(state,day);
 let previous;
 try{previous=fs.readFileSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
 fs.mkdirSync(folder,{recursive:true,mode:0o700});fs.chmodSync(folder,0o700);
 writeRawFile(file,lines.map(encodeRawLine).join('\n')+'\n');
 undos.push({file,restore(){
  if(previous)writeRawFile(file,previous);else fs.rmSync(file,{force:true});
  syncRawFolder(folder);
 }});
 syncRawFolder(folder);
}

// One-time import of another receiver's lines: {received_at, remote, data}, one JSON per line.
// `remote` is dropped here and never stored. Lines within the window join the raw files, so the
// next phone upload for the same day rebuilds it with them.
export function importFolder(store,folder,{now=clockNow()}={}){
 const lines=[];let total=0,skipped=0;
 for(const name of fs.readdirSync(folder).sort().filter(n=>/\.(jsonl|ndjson|json)$/.test(n)))for(const text of fs.readFileSync(path.join(folder,name),'utf8').split('\n')){
  if(!text.trim())continue;total++;const line=parseRawLine(text);
  if(!line){skipped++;continue;}
  lines.push(line);
 }
 return store.withLock(()=>{
  const oldest=addDays(utcDay(now),-KEEP_DAYS),undos=[],receipts=new Map();
  for(const [side,uploads] of [['stored',readRaw(store.state,'0000-00-00')],['incoming',lines]])for(const line of uploads){
   const time=instantOf(line.received_at);
   if(!receipts.has(time))receipts.set(time,{stored:[],incoming:[]});
   receipts.get(time)[side].push(line);
  }
  const pool=[],byDay=new Map(),changed=new Set();
  for(const [time,{stored,incoming}] of receipts){
   const merged=incoming.length?mergeTiedReceipts(stored,incoming):stored;
   const day=utcDay(new Date(time));
   for(const line of merged)pool.push(line);
   if(day<oldest)continue;
   if(!byDay.has(day))byDay.set(day,[]);
   for(const line of merged)byDay.get(day).push(line);
   if(merged!==stored)changed.add(day);
  }
  // Restore the original raw files if the day records cannot be written.
  try{
   for(const day of changed)replaceRawDay(store.state,day,byDay.get(day),undos);
   const touched=[...new Set(lines.flatMap(l=>touchedDays(l.data)))].sort(),wanted=new Set(touched),built=buildDays(inReceiveOrder(pool));
   for(const day of [...built.keys()])if(!wanted.has(day))built.delete(day);
   return {lines:total,skipped,days:touched.length,...writeDays(store,built,{now})};
  }catch(error){
   const failed=[];
   for(const {file,restore} of undos.reverse()){
    try{restore();}catch(cause){failed.push(new Error(path.basename(file)+': '+cause.message,{cause}));}
   }
   if(failed.length)throw new AggregateError(failed,[error.message,'Could not restore raw uploads',...failed.map(failure=>failure.message)].join('. '),{cause:error});
   throw error;
  }
 });
}
