// THE BRIEF AS SENT STAYS ON THIS COMPUTER (2.0.0-beta.44, ticket 08, #1456).
//
// From this release the brief reads mail and calendars, and quotes what it read. Until now the brief
// was saved as a synced note with every source the writer read beside it, its receipts kept the
// rejected drafts and the sentences it cut, and the chat saved the whole brief again as a message.
// Each of those puts a stranger's mail on every device and into the knowledge repository's history,
// where disconnecting the mailbox can no longer delete it.
//
// So the brief as sent lives here, one file per day, on the computer that wrote it:
//
//   <mission control>/assistant-state/briefs/<YYYY-MM-DD>.json
//     {day, created_at, text, delivery, cited:[{id, source}], told:[{id, source}], evidence, drafts:{rejected, cut, reasons}}
//
// cited is every collected item the brief was given (its evidence holds their text, so a disconnected
// source takes the brief with it); told is the part of them the brief as sent dealt with: the items it
// still cites, and every mail it sorted. The next briefs of the week are not given those again (toldOn
// below, scripts/brief-collect.mjs briefCollection; ticket 38, #1527).
//
// A brief that could not be written is kept the same way (ticket 17, #1465), so the dashboard shows it
// at the top: its text is the one sentence that says why and what fixes it, with failed: true and
// failure: {kind}. It is never an earlier brief to the next one (sentDaysBefore, sentAsNotes) and never
// today's brief to the chat (briefing.mjs savedBriefToday), so asking for today's brief writes it again.
// When Telegram refused the brief, the delivery check (brief-failure.mjs checkDelivery) adds
// delivery_failed (when it saw an unconfirmed delivery), not_delivered (the sentence that says so),
// and chat_shown_at (when the chat told it), through updateSentBrief. Older day files may also have
// resends ([{at, ok}], two at most). Those receipts still suppress the notice after a successful send.
//
// assistant-state/briefs is a device-private path (file-policy.mjs devicePrivatePaths): never synced,
// never in the update copy, never indexed for search, never in a backup. The folder is this account's
// only (0700), the files too (0600), where the system has modes. A file is deleted when it is older than 30 days
// (every run of the brief, saveSentBrief) and when a source it cites is disconnected
// (forgetSentBriefs, called by brief-items.mjs forgetSource).
//
// What the synced records keep instead are hashes, counts and kinds (digest, sentenceDigest,
// changesDigest below): enough to see that a check failed and why in a word, never the sentence.
import fs from 'node:fs';
import path from 'node:path';
import {atomic,hash} from './records/store.mjs';
import {dayOf} from './trackers.mjs';

export const SENT_FOLDER='assistant-state/briefs';
export const KEEP_DAYS=30;
export const fallbackRepairId=(job,day)=>'repair-brief-fallback-'+hash([job,day]);
const MODES=process.platform!=='win32';
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const FILE=/^(\d{4}-\d{2}-\d{2})\.json$/;
const SOURCE_ID=/^[a-z0-9][a-z0-9-]{0,62}$/;

const root=of=>typeof of==='string'?of:of?.root;
export const sentFolder=of=>path.join(root(of),...SENT_FOLDER.split('/'));
const fileOf=(of,day)=>path.join(sentFolder(of),day+'.json');
const shiftDay=(day,days)=>new Date(Date.UTC(+day.slice(0,4),+day.slice(5,7)-1,+day.slice(8,10))+days*86400000).toISOString().slice(0,10);
export const isDay=value=>typeof value==='string'&&DAY.test(value)&&shiftDay(value,0)===value;

function folder(dir){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 if(MODES)fs.chmodSync(dir,0o700);
 return dir;
}
function read(file){try{const data=JSON.parse(fs.readFileSync(file,'utf8'));return data&&typeof data==='object'&&typeof data.text==='string'?data:null;}catch{return null;}}

// Saves the day's brief, replacing the day's file. record: {day, text, created_at?, delivery?,
// cited?, told?, evidence?, drafts?, fallback?}. Day files older than 30 days go with every save.
const itemRefs=list=>(Array.isArray(list)?list:[]).filter(c=>c&&typeof c.id==='string'&&typeof c.source==='string').map(c=>({id:c.id,source:c.source}));
export function saveSentBrief(of,record){
 if(!record||!isDay(record.day))throw Error('A brief is saved under its day, like 2026-12-10');
 if(typeof record.text!=='string'||!record.text.trim())throw Error('A brief to keep has text');
 const cited=itemRefs(record.cited),told=itemRefs(record.told);
 const drafts=record.drafts&&typeof record.drafts==='object'?record.drafts:{};
 const saved={day:record.day,created_at:record.created_at||new Date().toISOString(),text:record.text,delivery:record.delivery||'notebook',cited,told,
  ...(record.news_incomplete===true?{news_incomplete:true}:{}),
  evidence:record.evidence??null,drafts:{rejected:drafts.rejected??null,cut:Array.isArray(drafts.cut)?drafts.cut:[],reasons:Array.isArray(drafts.reasons)?drafts.reasons:[]},
  ...(typeof record.fallback==='boolean'?{fallback:record.fallback}:{}),
  ...(record.failed===true?{failed:true,failure:{kind:typeof record.failure?.kind==='string'?record.failure.kind:'failed'}}:{}),...deliveryFields(record)};
 folder(sentFolder(of));
 const file=fileOf(of,record.day);
 atomic(file,JSON.stringify(saved,null,1)+'\n',{mode:0o600});
 if(MODES)fs.chmodSync(file,0o600);
 pruneSentBriefs(of,record.day);
 return saved;
}

// What the delivery check and the chat add to a day (see the top): only these, each of its own type.
const ISO=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function deliveryFields(record){
 const out={};
 if(ISO(record.delivery_failed))out.delivery_failed=record.delivery_failed;
 if(typeof record.not_delivered==='string'&&record.not_delivered.trim())out.not_delivered=record.not_delivered;
 if(Array.isArray(record.resends))out.resends=record.resends.filter(r=>r&&ISO(r.at)).slice(0,2).map(r=>({at:r.at,ok:r.ok===true}));
 if(ISO(record.chat_shown_at))out.chat_shown_at=record.chat_shown_at;
 return out;
}

// Adds the delivery check's and the chat's fields to a day's brief, keeping the rest of it. Null when
// that day holds no brief.
export function updateSentBrief(of,day,change){
 const current=sentBrief(of,day);
 if(!current)return null;
 const {delivery_failed,not_delivered,resends,chat_shown_at,...kept}=current;
 const next={...kept,...deliveryFields({delivery_failed,not_delivered,resends,chat_shown_at,...change})};
 folder(sentFolder(of));
 const file=fileOf(of,day);
 atomic(file,JSON.stringify(next,null,1)+'\n',{mode:0o600});
 if(MODES)fs.chmodSync(file,0o600);
 return next;
}

// The brief of one day, or null.
export function sentBrief(of,day){return isDay(day)?read(fileOf(of,day)):null;}

// The briefs kept, newest day first. days: how many days back from today (or from the newest brief
// when no today is given), at most.
export function sentBriefs(of,{days=KEEP_DAYS,today=null}={}){
 let names;try{names=fs.readdirSync(sentFolder(of));}catch{return [];}
 const all=names.map(name=>FILE.exec(name)?.[1]).filter(Boolean).sort().reverse();
 const first=today&&isDay(today)?today:all[0];if(!first)return [];
 const oldest=shiftDay(first,-Math.max(1,days));
 return all.filter(day=>day<=first&&day>=oldest).map(day=>read(fileOf(of,day))).filter(Boolean);
}

// The days that hold a brief, newest first, with when each was made.
export const sentBriefDays=(of,options)=>sentBriefs(of,options).map(b=>({day:b.day,created_at:b.created_at,delivery:b.delivery,...(b.failed?{failed:true}:{})}));

// Day files older than the days kept (30 days back from today, that day included) are deleted. Returns the days removed.
export function pruneSentBriefs(of,today,{keep=KEEP_DAYS}={}){
 if(!isDay(today))return [];
 const oldest=shiftDay(today,-keep),removed=[];
 let names;try{names=fs.readdirSync(sentFolder(of));}catch{return removed;}
 for(const name of names){const day=FILE.exec(name)?.[1];if(day&&day<oldest){fs.rmSync(path.join(sentFolder(of),name),{force:true});removed.push(day);}}
 return removed;
}

// A source disconnected: every brief that cites one of its items goes, and that day's saved options.
// The day file of a brief whose delivery was not committed, so the day can be written again.
export function forgetSentBrief(of,day){if(isDay(day))fs.rmSync(fileOf(of,day),{force:true});}
export function forgetSentBriefs(of,sourceId){
 if(!SOURCE_ID.test(String(sourceId||'')))throw Error('Choose a source by its id');
 const removed=[];
 let names;try{names=fs.readdirSync(sentFolder(of));}catch{return removed;}
 for(const name of names){
  const day=FILE.exec(name)?.[1];if(!day)continue;
  const file=path.join(sentFolder(of),name),brief=read(file);
  // A file that cannot be read cannot be shown to cite nothing, so it goes too.
  if(brief&&!brief.cited?.some(c=>c?.source===sourceId))continue;
  fs.rmSync(file,{force:true});
  fs.rmSync(path.join(root(of),'.godspeed','brief-options',day+'.json'),{force:true});
  removed.push(day);
 }
 return removed;
}

// WHAT THE SYNCED RECEIPTS KEEP INSTEAD OF TEXT: hashes, counts and kinds.
// A reason is written by the program (a rule the draft broke), by the checking AI (free words that
// may repeat the draft) or by a rule that quotes a sentence. Its kind is the rule, in one word, when
// the program wrote it, else 'review'; the reason itself is only ever a hash.
const KINDS=[
 [/^Briefing produced no text/,'no-text'],[/heads-up line/,'cycle-line'],[/Charm Challenge line/,'charm-line'],[/finished work line/,'done-line'],
 [/^Include the date line/,'date-line'],[/plain writing style/,'writing-style'],[/complete checked contribution/,'contribution'],
 [/^Configured voice check failed/,'voice'],[/already saved today/,'duplicate'],[/\(calendar\)$/,'weekday'],[/^Write the sentence/,'language'],
 [/^Flagged sentence/,'flagged-sentence'],[/^Final exact briefing check failed/,'final-check'],[/^The repaired note/,'repair-check'],
 [/^Nothing of the note is left/,'nothing-left'],[/^Could not make a checked factual fallback/,'fallback'],[/^Briefing check returned no/,'no-verdict'],
 [/^Your full morning briefing/,'fallback-note'],
];
export const reasonKind=reason=>{const text=String(reason??'');return KINDS.find(([pattern])=>pattern.test(text))?.[1]||'review';};
const unique=list=>[...new Set(list)].sort();
const MAX_HASHES=40;

// A list of reasons or error messages as {count, kinds, hashes}.
export function digest(list){
 const items=(Array.isArray(list)?list:list==null?[]:[list]).map(String);
 return {count:items.length,kinds:unique(items.map(reasonKind)),hashes:items.slice(0,MAX_HASHES).map(item=>hash(item))};
}
// One error message as {error_kind, error_hash}.
export const errorDigest=message=>({error_kind:reasonKind(message),error_hash:hash(String(message??''))});
// A list of sentences (or {sentence, refusals} entries, as a cut keeps them) as {count, hashes, kinds}.
export function sentenceDigest(list){
 const items=Array.isArray(list)?list:list==null?[]:[list];
 const sentences=items.map(item=>typeof item==='string'?item:String(item?.sentence??''));
 const refusals=items.flatMap(item=>Array.isArray(item?.refusals)?item.refusals:[]);
 return {count:items.length,hashes:sentences.slice(0,MAX_HASHES).map(item=>hash(item)),kinds:unique(refusals.map(reasonKind))};
}
// The changes a repair made: each keeps its action, and every text it holds as a hash.
export function changesDigest(changes){
 return (Array.isArray(changes)?changes:[]).slice(0,MAX_HASHES).map(change=>{
  const out={};
  for(const [key,value] of Object.entries(change||{})){
   if(typeof value==='string'&&key!=='action')out[key+'_hash']=hash(value);
   else if(Array.isArray(value))out[key+'_kinds']=unique(value.map(reasonKind));
   else if(typeof value!=='object')out[key]=value;
  }
  return out;
 });
}
// A checking AI's verdict as {passed, rejection_scope, rejected_source_ids, reason_hash, findings:[{problem, sentence_hash}]}.
export function verdictDigest(verdict){
 const v=verdict&&typeof verdict==='object'?verdict:{};
 return {passed:v.passed===true,rejection_scope:typeof v.rejection_scope==='string'?v.rejection_scope:null,
  rejected_source_ids:Array.isArray(v.rejected_source_ids)?v.rejected_source_ids.map(String):[],
  reason_hash:v.reason==null?null:hash(String(v.reason)),
  findings:(Array.isArray(v.findings)?v.findings:[]).slice(0,MAX_HASHES).map(f=>({problem:typeof f?.problem==='string'?f.problem:null,sentence_hash:f?.sentence==null?null:hash(String(f.sentence)),reason_hash:f?.reason==null?null:hash(String(f.reason))}))};
}
// What the briefs kept from today back over the days given told (ticket 38, #1527): each collected item's
// id with the days whose brief told it. A brief that could not be written told nothing.
export function toldOn(of,today,{days}){
 const told=new Map();
 if(!isDay(today))return told;
 for(const brief of sentBriefs(of,{days,today}))if(!brief.failed)for(const item of itemRefs(brief.told)){
  if(!told.has(item.id))told.set(item.id,new Set());
  told.get(item.id).add(brief.day);
 }
 return told;
}

// The earlier days that hold a brief, for the window of news the next brief tells.
export const sentDaysBefore=(of,today)=>sentBriefs(of,{days:KEEP_DAYS,today}).filter(b=>b.day<today&&!b.failed).map(b=>({day:b.day,created_at:b.created_at}));
// The kept briefs as the brief's earlier notes: {id, title, content, created_at}, oldest first. Without their date
// lines: what was still to do that day may be done by now.
const withoutDates=b=>{const dates=new Set(b.evidence?.due_lines||[]);return dates.size?b.text.split('\n').filter(line=>!dates.has(line.trim())).join('\n').replace(/\n{3,}/g,'\n\n').trim():b.text;};
export const sentAsNotes=(of,today,count=3)=>sentBriefs(of,{days:KEEP_DAYS,today}).filter(b=>b.day<=today&&!b.failed).slice(0,count).reverse()
 .map(b=>({id:'brief-'+b.day,title:'Your morning briefing',content:withoutDates(b),created_at:b.created_at,source_app:'morning-brief',brief_day:b.day,sent:true,verification_id:null,delivery_verification_id:null}));

// Today, in the installation's time zone: the real clock, or GODSPEED_NOW when a test freezes it.
export function briefToday(store,env=process.env){
 const frozen=env.GODSPEED_NOW&&Date.parse(env.GODSPEED_NOW);
 return dayOf(Number.isFinite(frozen)?new Date(frozen):new Date(),store.get('settings','installation')?.timezone||'UTC');
}
