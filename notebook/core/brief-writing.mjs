// THE WRITING STEP OF THE MORNING BRIEF (2.0.0-beta.44, ticket 14, #1462).
//
// Until this release one long free-text contract asked the writer for a note from the whole context,
// and both checks were handed every source again: three AI calls over everything, growing without
// limit once mail, calendars, LinkedIn and the world came in, with a stranger's mail standing beside
// the instruction and nothing marking it as data. Now:
//
//   the instruction  one fixed text, brief-instruction.md (briefInstruction), to the standard of the
//                    President's Daily Brief, with the rule that everything in `items` is data;
//   the writer       is given the notebook's own records, the program's own lines, the world's ranked
//                    stories (as items) and today's collected items, each {id, source, kind, at, from,
//                    what, link?, note} inside one `items` list, never anywhere else (writerView), the
//                    whole call held under 50,000 tokens (boundView), asked for an answer under 4,000 and
//                    given a check's room for thinking on top (callLimit);
//   the answer       is the JSON shape of brief-shape.mjs plus `triage`, Hermes's inbox dispositions for
//                    every mail and LinkedIn item (draftRefusals, cutDraft); the program renders it, once
//                    it is read as a check's answer is (readDraft);
//   the checks       read only the rendered draft and what it cites, at most 15,000 tokens (checkContext),
//                    are asked for a verdict of at most 1,000 tokens and given 4,000 to write it in, since a
//                    model that thinks first spends part of the limit before it answers (readAnswer).
//
// Every other AI call of the brief (the thin repair, the weekly count of missed stories in brief-misses.mjs,
// the world's proposal in brief-world.mjs) has its limit from callLimit and reads its answer with readAnswer
// too (ticket 31, #1517).
//
// Pure: no AI, no files but the instruction, no clock. briefing.mjs calls these in its writer loop.
import fs from 'node:fs';
import {withoutReleaseDateField} from './brief-language.mjs';
import {checkDraft,MAX_MAIN} from './brief-shape.mjs';
import {plainText} from './brief-items.mjs';
import {wordTable} from './brief-words.mjs';
import {RELEASE_EXCERPT_LIMIT} from './brief-publication.mjs';

export const WRITER_INPUT_TOKENS=50000;
export const WRITER_OUTPUT_TOKENS=4000;
export const CHECK_INPUT_TOKENS=15000;
// A check (or a sentence repair) is asked for an answer of at most CHECK_ANSWER_TOKENS, and its call may write
// CHECK_OUTPUT_TOKENS. The two differ because a model's own thinking counts against the call's limit: Claude
// Haiku 5.5, Sonnet 5.5 and Opus 5.5 think before they answer unless told not to, and the AI connection does
// not tell them. With the limit at 1,000 (ticket 14) all four checks of a real first-day brief came back with
// no readable verdict and the person got the fallback note (#1510, 12 December 2026); with 4,096 before, and
// the writer's 4,000, they gave verdicts.
export const CHECK_ANSWER_TOKENS=1000;
export const CHECK_OUTPUT_TOKENS=WRITER_OUTPUT_TOKENS;
// EVERY CALL'S LIMIT (ticket 31, #1517). The room a check's call has for thinking, beyond the answer it is
// asked for, is given to every AI call of the brief: a call asked for an answer of at most `asked` tokens
// may write that answer and THINKING_TOKENS more, and never less than a check may write. Its instruction
// still asks for the short answer, so what it says stays as short as before; only a model's thinking, which
// the AI connection does not return, has room. Until then the weekly count's search phrasings had 300 tokens
// a call, the world's proposal the connection's default, and the writer exactly the 4,000 it was asked for.
export const THINKING_TOKENS=CHECK_OUTPUT_TOKENS-CHECK_ANSWER_TOKENS;
export const callLimit=asked=>Math.max(CHECK_OUTPUT_TOKENS,Math.ceil(Math.max(0,Number(asked)||0))+THINKING_TOKENS);
// What the one rewrite adds to the writer's call, each held to its room: the rejected answer (as long as an
// answer may be) and the reasons (each cut, the list cut). The writer's view is measured as the rewrite call
// with both rooms full (rewriteRoom), so both calls read the same items and the same "and N more" and
// neither goes over WRITER_INPUT_TOKENS, whatever the answer and the checks said.
export const REJECTED_TOKENS=WRITER_OUTPUT_TOKENS;
export const FEEDBACK_TOKENS=1500;
export const REASON_TOKENS=300;
// Suggested replies in one brief, urgent ones first.
export const MAX_REPLIES=3;
// Hermes v1.0.0, skills/email/email-inbox-triage/SKILL.md, step 3.
export const DISPOSITIONS=Object.freeze(['urgent reply','reply','action without reply','waiting','reference','noise']);
export const TRIAGED_KINDS=Object.freeze(['mail','linkedin']);
const WORLD_KINDS=['feed','search'];
const REPLY_DISPOSITIONS=['urgent reply','reply'];
const ADDRESS=/\bhttps?\b|www\./i;
const EM_DASH='—';
const REPLY_LIMIT=600,RECORD_TEXT=1500;

const arr=value=>Array.isArray(value)?value:[];
const str=value=>typeof value==='string'?value.trim():'';

// THE INSTRUCTION ----------------------------------------------------------------------------------

const INSTRUCTION=fs.readFileSync(new URL('./brief-instruction.md',import.meta.url),'utf8').replace(/^﻿?<!--[\s\S]*?-->\s*/,'');
export const CLAIM_SCOPE=' Keep each claim within its source’s exact scope and conditions. Use only, latest, first and similar claims about a whole set or order only when the cited evidence covers that set or order. Evidence that one check failed does not establish that it was the sole obstacle. State implications as implications.';
export const NEWS_VALUE=' Each news item must name one specific change or behavior the source supports, including the condition under which it applies, and explain what that changes for the reader. A list of products, features or areas covered, a change count, or telling the reader to look up release notes does not supply that implication. The reader need not take an action for the item to matter.';
// The fixed instruction with the brief's language and limits filled in: {language}, {code}, {next_label},
// {output_tokens}, {limit}. A placeholder not given stays as written.
export function briefInstruction(values={}){
 return INSTRUCTION.replace(/\{(\w+)\}/g,(whole,name)=>Object.hasOwn(values,name)?String(values[name]):whole).trim()+CLAIM_SCOPE+NEWS_VALUE;
}

// TOKENS -------------------------------------------------------------------------------------------

// The provider's own count where it offers one (provider.countTokens(text)), else an estimate that never
// counts low: four characters a token, but one token for every character of the scripts a tokenizer splits
// far finer (Chinese, Japanese, Korean, Hindi, Arabic), which four a token undercounts two to four times.
const WIDE=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Devanagari}\p{Script=Arabic}]/gu;
export function tokensOf(text,provider){
 const own=typeof provider?.countTokens==='function'?Number(provider.countTokens(String(text))):NaN;
 if(Number.isFinite(own)&&own>=0)return Math.ceil(own);
 let wide=0;const rest=String(text).replace(WIDE,()=>{wide++;return '';});
 return wide+Math.ceil(rest.length/4);
}
// The longest start of a text whose JSON string stays within max tokens.
export function cutToTokens(text,max,provider){
 const whole=String(text??''),fits=part=>tokensOf(JSON.stringify(part),provider)<=max;
 if(fits(whole))return whole;
 const chars=Array.from(whole);let low=0,high=chars.length;
 while(low<high){const mid=Math.ceil((low+high)/2);if(fits(chars.slice(0,mid).join('')))low=mid;else high=mid-1;}
 return chars.slice(0,low).join('');
}
// What one call sends: the AI connection puts the instruction in the system message and the whole
// request, instruction included, in the user message (runtime.mjs modelProvider), so it counts twice.
export const callTokens=(input,provider)=>tokensOf(JSON.stringify(input),provider)+tokensOf(str(input?.contract),provider);
// The writer's call as it is sent and as it is measured: one shape for both. It is asked for at most
// WRITER_OUTPUT_TOKENS (the instruction's {output_tokens}) and may write a check's room for thinking more.
export const writerCall=({context,contract,phase='write'})=>({kind:'morning-brief',phase,max_tokens:callLimit(WRITER_OUTPUT_TOKENS),context,contract});

// WHAT THE WRITER IS GIVEN -------------------------------------------------------------------------

// A collected item in the one shape every source shares; link only when it has one.
export function writerItem(item){
 const out={id:String(item.id),source:item.source,kind:item.kind,at:item.at,from:item.from??null,what:item.what};
 if(item.link)out.link=item.link;
 if(item.kind==='calendar'&&item.calendar?.repeat==='daily')out.repeats_daily=true;
 out.note=item.note??null;
 return out;
}

// The world's ranked stories (worldForBrief) as items, and the areas pointing at them by id, best first.
// A story's text is its first article's (title and summary), its note the program's account of it.
export function worldView(world,collected=[]){
 const byLink=new Map();
 for(const item of arr(collected))if(WORLD_KINDS.includes(item?.kind)&&item.link&&!byLink.has(item.link))byLink.set(item.link,item);
 const areas=[],items=[];
 for(const area of arr(world?.areas)){
  const ids=[];
  for(const story of arr(area?.stories)){
   if(!story?.key)continue;
   const first=arr(story.links)[0]||null,raw=first?byLink.get(first.link):null;
   const note=[area.name,story.independent+' independent '+(story.independent===1?'outlet':'outlets'),
    arr(story.countries).length?'countries: '+story.countries.join(', '):null,story.primary?'the maker\'s own announcement':null,
    story.big?'widely reported':null,story.changed==='wider'?'reported more widely since the brief told it':story.changed==='maker'?'the maker announced it since the brief told it':null].filter(Boolean).join('; ');
   const excerpt=first?.event_at?first.release_excerpt:null;
   const prefix=excerpt?plainText(story.title,300)+' ¶ ':'';
   const evidence=excerpt?prefix+excerpt:raw?.what||story.title;
   const item={id:story.key,source:'world',kind:'story',at:first?.published_at||null,
    published_at:first?.published_at||null,publication_day:first?.publication_day||null,publication_source:first?.publication_source||null,
    event_at:first?.event_at||null,found_at:first?.found_at||null,freshness:first?.freshness||'background',
    from:story.from||first?.outlet||null,what:plainText(first?.event_at?withoutReleaseDateField(evidence):evidence,excerpt?prefix.length+RELEASE_EXCERPT_LIMIT:undefined)};
   if(first?.link)item.link=first.link;
   item.note=note;
   items.push(item);ids.push(story.key);
  }
  areas.push({area:area.area,name:area.name,stake:area.stake??null,coverage:area.coverage||'ok',failed_sources:arr(area.failed_sources),quiet:!!area.quiet,more:Number(area.more)||0,stories:ids});
 }
 return {areas,items};
}

// Mail that is reference by its sender alone (a newsletter, a notification, a no-reply address): the
// first mail left out when a call is too long, before any mail a person wrote.
const AUTOMATED=/(?:^|[\s<"(])[^\s<>"@]*(?:no-?reply|do-?not-?reply|newsletter|notification|notify|mailer|digest|updates|alert|marketing|bounce|news|info)[^\s<>"@]*@/i;
export const referenceMail=item=>TRIAGED_KINDS.includes(item?.kind)&&AUTOMATED.test(String(item.from||''));

// ONE RECORD AS THE WRITER AND THE CHECKS READ IT (13 December 2026). A record of a notebook used for
// months carries its history: a goal filed from a mission control has a change log of one entry a day or
// more (on a real install twelve goals held 330,000 characters of logs, about 83,000 tokens, more than the
// writer's whole call). Every text in it is cut to RECORD_TEXT characters and every list in it to its newest
// RECORD_LIST entries (a log is written oldest first), at any depth. The store's own fields go: _hash and the
// like, and what it stamps on every record (records/store.mjs save), which says nothing about the person.
// A record the brief is compared with or copies from keeps texts as long as a whole brief (WHOLE_TEXT): an
// earlier brief (previous: "do not repeat unchanged prior advice"), today's round (current_decision, its
// "For you today") and a step waiting for approval (waiting_steps, whose proposal is reproduced as named).
// The writer and the checks read the same cut, so a check sees what the writer saw.
const RECORD_LIST=5,WHOLE_TEXT=10000;
const WHOLE=new Set(['previous','current_decision','waiting_steps']);
const textFor=name=>WHOLE.has(name)?WHOLE_TEXT:RECORD_TEXT;
const STORE_FIELDS=new Set(['format','uid','device','revision','user_id']);
const STORE_DEFAULTS=new Set(['tags','aliases','references','metadata']);
const emptied=value=>Array.isArray(value)?!value.length:!!value&&typeof value==='object'&&!Object.keys(value).length;
const cutValue=(value,text)=>{
 if(typeof value==='string')return value.length>text?value.slice(0,text):value;
 if(Array.isArray(value))return value.slice(-RECORD_LIST).map(inner=>cutValue(inner,text));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!key.startsWith('_')).map(([key,inner])=>[key,cutValue(inner,text)]));
 return value;
};
// A record without what the store keeps for itself: what compactRecord starts from, uncut.
export const withoutStoreFields=row=>Object.fromEntries(Object.entries(row).filter(([key,value])=>!key.startsWith('_')&&!STORE_FIELDS.has(key)&&!(STORE_DEFAULTS.has(key)&&emptied(value))));
export function compactRecord(row,{text=RECORD_TEXT}={}){
 if(!row||typeof row!=='object'||Array.isArray(row))return cutValue(row,text);
 return cutValue(withoutStoreFields(row),text);
}
// The notebook's lists of records in the writer's view, each record cut as above (the lists themselves
// keep every record; boundView shortens them when it must). health_freshness keeps its days and leaves
// out its observations, which are the very rows of health.
const RECORD_LISTS=['goals','waiting_steps','work','deadlines','health','episodes','medications','day_notes','previous','rehearsals'];
const healthSummary=health=>{
 if(!health||typeof health!=='object')return health;
 const {observations,...summary}=health;
 return summary;
};
export function writerRecords(view){
 const out={...view};
 for(const name of RECORD_LISTS)if(Array.isArray(out[name]))out[name]=out[name].map(row=>compactRecord(row,{text:textFor(name)}));
 if(out.current_decision&&typeof out.current_decision==='object')out.current_decision=compactRecord(out.current_decision,{text:WHOLE_TEXT});
 if(Array.isArray(out.people?.facts))out.people={...out.people,facts:out.people.facts.map(row=>compactRecord(row))};
 if(out.health_freshness&&out.health_freshness.observations===view.health)out.health_freshness=healthSummary(out.health_freshness);
 return out;
}

const notebookOrder=[['day_notes'],['previous'],['workspace_sources','files'],['work'],['rehearsals'],['people','facts'],['deadlines'],['goals']];
// The room the collected items keep in the writer's call: up to this many tokens of them are left out only
// after the notebook's lists have given way. Until 13 December 2026 every item went before any record was
// shortened, so a notebook bigger than the call (a real one, see compactRecord) left the writer no mail and
// no calendar at all, and the brief ended with "and 36 more; ask for them".
const ITEMS_ROOM=Math.floor(WRITER_INPUT_TOKENS*0.4);
// One call held under its budget. The items are left out in this order: the world's lower-ranked stories
// (each area keeps its best one), reference mail, then the oldest items, all counted in left_out; but
// while they take no more than ITEMS_ROOM, the notebook's lists are shortened first (never counted: they
// are the person's own), and only then the rest of the items go, in the same order.
// It is measured as the call it must fit: contract and extra are the rewrite's (the instruction with the
// rewrite's words, and rewriteRoom()), so the first call, which adds neither, fits too.
export function boundView(view,{contract,budget=WRITER_INPUT_TOKENS,provider,extra={}}={}){
 const current={...view,items:[...arr(view.items)],world:arr(view.world).map(area=>({...area,stories:[...arr(area.stories)]}))};
 const measure=()=>callTokens(writerCall({context:{...current,...extra},contract,phase:'one-rewrite'}),provider);
 let total=measure(),left_out=0;
 if(total<=budget)return {view:current,left_out,tokens:total};
 const size=item=>tokensOf(JSON.stringify(item),provider)+1;
 let itemTokens=current.items.reduce((sum,item)=>sum+size(item),0);
 const order=[];
 const ranks=Math.max(0,...current.world.map(area=>area.stories.length));
 for(let rank=ranks-1;rank>=1;rank--)for(const area of current.world)if(area.stories[rank])order.push(area.stories[rank]);
 const at=item=>Date.parse(item.at)||0,oldest=(a,b)=>at(a)-at(b)||String(a.id).localeCompare(String(b.id));
 order.push(...current.items.filter(referenceMail).sort(oldest).map(item=>item.id));
 order.push(...[...current.items].sort(oldest).map(item=>item.id));
 const leaveOut=(beyondRoom=false)=>{
  for(const id of order){
   if(total<=budget||beyondRoom&&itemTokens<=ITEMS_ROOM)break;
   const index=current.items.findIndex(item=>item.id===id);if(index<0)continue;
   const [item]=current.items.splice(index,1);left_out++;
   for(const area of current.world){const k=area.stories.indexOf(id);if(k>=0)area.stories.splice(k,1);}
   const cost=size(item);total-=cost;itemTokens-=cost;
   if(total<=budget)total=measure();
  }
  total=measure();
 };
 leaveOut(true);
 // The notebook gives way one record at a time, always from the list of notebookOrder that is longest in
 // tokens (the earlier one among equals): size decides, not the order, which only names the lists that may
 // give way. Taken in that order, list by list, a real install's notebook lost every note of the day, every
 // earlier brief and 38 of its 40 workspace files while its twelve goals and twenty work items stayed whole;
 // by size it kept all of those and gave way six goals and seven work items.
 const listOf=keys=>{const parent=keys.length>1?current[keys[0]]:current,list=parent?.[keys.at(-1)];return Array.isArray(list)?list:[];};
 while(total>budget){
  let longest=null,most=0;
  for(const keys of notebookOrder){const list=listOf(keys);if(!list.length)continue;const tokens=tokensOf(JSON.stringify(list),provider);if(tokens>most){longest=keys;most=tokens;}}
  if(!longest)break;
  const shorter=listOf(longest).slice(0,-1);
  if(longest.length>1)current[longest[0]]={...current[longest[0]],[longest[1]]:shorter};else current[longest[0]]=shorter;
  total=measure();
 }
 leaveOut();
 return {view:current,left_out,tokens:total};
}

// The notebook's own records a line may cite, by id: what a check is given for a cited one. "health"
// stands for the health sentence's sources. Each is cut as the writer reads it (compactRecord); a record
// is the person's own, not data from others, and is never put among the items.
export function notebookRecords(context){
 const records=new Map();
 const add=(id,row,text)=>{if(id!=null&&String(id)&&!records.has(String(id)))records.set(String(id),compactRecord(row||{},{text}));};
 for(const name of ['goals','waiting_steps','work','deadlines','episodes','medications','day_notes','previous','health'])for(const row of arr(context[name]))add(row?.id,row,textFor(name));
 if(context.current_decision)add(context.current_decision.id,context.current_decision,WHOLE_TEXT);
 for(const artifact of arr(context.action_artifacts))add(artifact?.record_id,artifact);
 if(context.contribution){add(context.contribution.id,context.contribution);add(context.contribution.note_id,context.contribution);}
 for(const fact of arr(context.people?.facts))add(fact?.id,fact);
 // A file of the workspace the brief read (a calendar export, a note): cited as "file:" and its path.
 for(const file of arr(context.workspace_sources?.files))if(file?.path)add('file:'+file.path,file);
 // The dated columns are the evidence for the health sentence. The raw observations duplicate them
 // and can fill the entire review budget, crowding out the evidence for every other sentence too.
 records.set('health',{health_latest:context.health_latest??null,health_partial_days:context.health_partial_days??null,health_freshness:healthSummary(context.health_freshness)??null});
 return records;
}

// THE ANSWER ---------------------------------------------------------------------------------------

// The writer's answer, read as a check's is (readAnswer): the first complete JSON object that holds main,
// world or day, bare, in a fence or between sentences, as {value, problem}. Until ticket 31 it was the whole
// answer, else the text from its first brace to its last, so a sentence with a brace of its own beside the
// draft lost it, and a draft cut off by its limit could not be told from one in words.
export const DRAFT_FIELDS=Object.freeze(['main','world','day']);
export const readDraft=raw=>readAnswer(raw,DRAFT_FIELDS);
// The writer's answer as an object, or null.
export const parseDraft=raw=>readDraft(raw).value;
// The rejected answer as the rewrite is given it, never longer than an answer may be (a route that does
// not enforce max_tokens can send more): the object when it fits, else the start of its text.
export function rejectedDraft(raw,provider){
 const parsed=parseDraft(raw);
 if(parsed&&tokensOf(JSON.stringify(parsed),provider)<=REJECTED_TOKENS)return parsed;
 return cutToTokens(parsed?JSON.stringify(parsed):String(raw??''),REJECTED_TOKENS,provider);
}
// The reasons the rewrite is given: each cut to REASON_TOKENS, the same one once, in their order (the
// program's own first), as many as FEEDBACK_TOKENS hold.
export function rewriteFeedback(reasons,provider){
 const out=[];let total=2;
 for(const reason of arr(reasons)){
  const text=cutToTokens(String(reason??'').trim(),REASON_TOKENS,provider);
  if(!text||out.includes(text))continue;
  const cost=tokensOf(JSON.stringify(text),provider)+1;
  if(total+cost>FEEDBACK_TOKENS)break;
  out.push(text);total+=cost;
 }
 return out;
}
// Both rooms full: what the writer's view is measured with (boundView's extra).
export const rewriteRoom=()=>({rejected_draft:'x'.repeat(REJECTED_TOKENS*4),check_feedback:['x'.repeat(FEEDBACK_TOKENS*4)]});
// What the rewrite adds, measured on the call itself: should a provider's own count make it longer than the
// rooms' estimate, reasons go from the end, then the rejected answer is cut, until the call fits.
export function rewriteAdditions({view,contract,rejected,reasons,provider,budget=WRITER_INPUT_TOKENS}){
 let rejected_draft=rejected,check_feedback=rewriteFeedback(reasons,provider);
 const size=()=>callTokens(writerCall({context:{...view,rejected_draft,check_feedback},contract,phase:'one-rewrite'}),provider);
 while(size()>budget&&check_feedback.length)check_feedback=check_feedback.slice(0,-1);
 for(let room=REJECTED_TOKENS;size()>budget&&room>0;room=Math.floor(room/2))
  rejected_draft=cutToTokens(typeof rejected_draft==='string'?rejected_draft:JSON.stringify(rejected_draft),Math.floor(room/2),provider);
 return {rejected_draft,check_feedback,tokens:size()};
}

const disposition=value=>{
 const said=String(value??'').toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim();
 return DISPOSITIONS.includes(said)?said:said==='action'?'action without reply':null;
};
const cleanReply=value=>{const text=plainText(value,REPLY_LIMIT);return text&&!ADDRESS.test(text)&&!text.includes(EM_DASH)?text:'';};

// The writer's triage of the mail and LinkedIn items it was given: {entries: Map id -> {id, disposition,
// reason, reply}, noise: Set of ids, errors: what it must fix}.
export function triageOf(draft,items=[]){
 const mail=arr(items).filter(item=>TRIAGED_KINDS.includes(item?.kind)),ids=new Set(mail.map(item=>String(item.id)));
 const entries=new Map(),noise=new Set(),errors=[];
 for(const entry of arr(draft?.triage)){
  const id=String(entry?.id??''),said=disposition(entry?.disposition);
  if(!ids.has(id)){errors.push('triage names "'+id+'", which is not one of the mail or LinkedIn items you were given.');continue;}
  if(entries.has(id)){errors.push('The mail "'+id+'" has more than one disposition in triage; give it one.');continue;}
  if(!said){errors.push('The mail "'+id+'" needs one of these dispositions: '+DISPOSITIONS.join(', ')+'.');continue;}
  if(!str(entry.reason))errors.push('The mail "'+id+'" needs the reason for its disposition.');
  const reply=REPLY_DISPOSITIONS.includes(said)?cleanReply(entry.reply):'';
  if(REPLY_DISPOSITIONS.includes(said)&&str(entry.reply)&&!reply)errors.push('The suggested reply to "'+id+'" may hold no web address and no em dash.');
  entries.set(id,{id,disposition:said,reason:str(entry.reason),reply});
  if(said==='noise')noise.add(id);
 }
 const missing=mail.filter(item=>!entries.has(String(item.id)));
 if(missing.length)errors.push('Give every mail and LinkedIn item one disposition in triage; these have none: '+missing.map(item=>item.id).join(', ')+'.');
 return {entries,noise,errors};
}

// The suggested replies a brief shows: urgent ones first, at most three, each with its mail's sender.
export function suggestedReplies(triage,items=[]){
 const byId=new Map(arr(items).map(item=>[String(item.id),item]));
 const sender=item=>{const from=String(item?.from||'').replace(/\s*<[^>]*>\s*/g,' ').replace(/["']/g,'').trim();return from||String(item?.from||item?.source||'');};
 return [...triage.entries.values()].filter(entry=>entry.reply&&REPLY_DISPOSITIONS.includes(entry.disposition))
  .sort((a,b)=>REPLY_DISPOSITIONS.indexOf(a.disposition)-REPLY_DISPOSITIONS.indexOf(b.disposition))
  .slice(0,MAX_REPLIES).map(entry=>({id:entry.id,reply:entry.reply,from:sender(byId.get(entry.id))||entry.id}));
}

const partialArea=(areas,name)=>{const said=str(name).toLowerCase();return arr(areas).some(area=>area.coverage==='partial'&&(String(area.name||'').toLowerCase()===said||String(area.area||'').toLowerCase()===said));};
const linesOf=draft=>[...arr(draft?.main).map((m,k)=>['Main item '+(k+1),m?.happened?.cites]),...arr(draft?.world).map((l,k)=>['World line '+(k+1),l?.cites]),...arr(draft?.day).map((l,k)=>['Day line '+(k+1),l?.cites])];

// What the writer must fix, one sentence each: checkDraft's refusals (brief-shape.mjs), then a brief
// with no line, the triage, noise mentioned, and an area called quiet whose sources failed.
// items: what the writer was given; notebookIds: the notebook's records a line may cite; world: the areas.
export function draftRefusals(draft,{items=[],notebookIds=[],labels,limit,likelihoods,world=[]}={}){
 if(!draft||typeof draft!=='object'||Array.isArray(draft))return ['Answer with the one JSON object asked for: main, world and day.'];
 const known=[...arr(items),...arr(notebookIds).map(id=>({id}))];
 const errors=checkDraft(draft,{items:known,labels,limit,likelihoods});
 if(!arr(draft.main).length&&!arr(draft.world).length&&!arr(draft.day).length)errors.push('The brief has no line: write its main items, world lines and day lines.');
 const triage=triageOf(draft,items);errors.push(...triage.errors);
 for(const [where,cites] of linesOf(draft))for(const id of arr(cites))if(triage.noise.has(String(id)))errors.push(where+' mentions "'+id+'", which you sorted as noise: never mention noise.');
 arr(draft.world).forEach((line,k)=>{if(line?.quiet&&partialArea(world,line.area))errors.push('World line '+(k+1)+' calls '+str(line.area)+' quiet, but some of its sources failed: its coverage is unknown, so never call it quiet.');});
 return errors;
}

// The cut of a refused rewrite: what still breaks a rule goes, the rest stays. Lines and main items that
// break a rule of their own are dropped, cites of unknown ids and noise are left out, a partly read area
// is not called quiet, main items beyond three and beyond the limit go from the end. null when nothing
// is left. The triage is kept for the replies and the noise.
export function cutDraft(draft,{items=[],notebookIds=[],labels,limit,likelihoods,world:areas=[]}={}){
 if(!draft||typeof draft!=='object'||Array.isArray(draft))return null;
 const known=[...arr(items),...arr(notebookIds).map(id=>({id}))],ids=new Set(known.map(item=>String(item.id)));
 const triage=triageOf(draft,items);
 const opts={items:known,labels,limit,likelihoods};
 const ok=part=>!checkDraft({main:[],world:[],day:[],...part},opts).length;
 const noisy=cites=>arr(cites).some(id=>triage.noise.has(String(id)));
 const keep=cites=>arr(cites).map(String).filter(id=>ids.has(id));
 const main=arr(draft.main).filter(m=>m&&typeof m==='object'&&!noisy(m.happened?.cites))
  .map(m=>({...m,happened:{...(m.happened||{}),cites:keep(m.happened?.cites)}})).filter(m=>ok({main:[m]})).slice(0,MAX_MAIN);
 const world=arr(draft.world).filter(l=>l&&typeof l==='object'&&!noisy(l.cites))
  .map(l=>({...l,cites:keep(l.cites),quiet:!!l.quiet&&!partialArea(areas,l.area)})).filter(l=>(str(l.text)||l.quiet)&&ok({world:[l]}));
 const day=arr(draft.day).filter(l=>l&&typeof l==='object'&&!noisy(l.cites)).map(l=>({...l,cites:keep(l.cites)})).filter(l=>str(l.text)&&ok({day:[l]}));
 const cut={main,world,day,more:draft.more,triage:arr(draft.triage)};
 while(cut.main.length&&checkDraft(cut,opts).length)cut.main.pop();
 return cut.main.length||cut.world.length||cut.day.length?cut:null;
}

// Every id the draft cites, in order of first citation.
export function citedIds(draft){
 const seen=[];
 for(const [,cites] of linesOf(draft))for(const id of arr(cites))if(!seen.includes(String(id)))seen.push(String(id));
 return seen;
}

// The draft the program renders: the program's own lines as day lines marked stake, which the length
// limit never drops (before: the finished-work line; after: the cycle, Charm Challenge, "Next:" and
// date lines and the checked contribution with its link, in today's order; a line is a text or {text,
// cites}), a line of the writer's that only repeats one of them left out, the suggested replies after the
// first line citing their mail, noise left out, and the items the program left out counted into "and N
// more". The writer's lines are rebuilt from their own fields only, so no writer marks a line stake or a
// reply; its health sentence (citing "health") is stake, since the check of facts asks for it.
export function assemble(draft,{before=[],after=[],replies=[],replyLine=reply=>reply.reply,noise=new Set(),leftOut=0}={}){
 const own=list=>list.filter(Boolean).map(line=>typeof line==='string'?{text:line,cites:[]}:{text:String(line.text??''),cites:arr(line.cites).map(String)}).filter(line=>line.text.trim());
 const first=own(before),last=own(after);
 const program=new Set([...first,...last].flatMap(line=>line.text.split(/\r?\n/)).map(line=>line.trim()).filter(Boolean));
 const strip=text=>String(text??'').split(/\r?\n/).filter(line=>!program.has(line.trim())).join('\n').trim();
 const quiet=cites=>arr(cites).some(id=>noise.has(String(id)));
 const day=[];
 for(const line of arr(draft?.day)){
  if(!line||typeof line!=='object'||quiet(line.cites))continue;
  const text=strip(line.text),cites=arr(line.cites).map(String);
  if(text)day.push({text,cites,...(cites.includes('health')?{stake:true}:{})});
 }
 // A suggested reply goes under the line about its mail, which already names the sender; with no such
 // line it comes last and cites the mail itself.
 for(const reply of replies){
  const at=day.findIndex(d=>!d.reply&&d.cites.includes(reply.id));
  const line={text:replyLine(reply),cites:at>=0?[]:[reply.id],reply:true};
  if(at>=0)day.splice(at+1,0,line);else day.push(line);
 }
 const stake=line=>({...line,stake:true});
 const more=(Number.isFinite(Number(draft?.more))?Math.max(0,Math.floor(Number(draft.more))):0)+leftOut;
 const world=arr(draft?.world).filter(l=>l&&typeof l==='object'&&!quiet(l.cites)).map(l=>({area:l.area,text:l.text,cites:arr(l.cites).map(String),quiet:!!l.quiet}));
 return {main:arr(draft?.main).filter(m=>!quiet(m?.happened?.cites)),world,day:[...first.map(stake),...day,...last.map(stake)],more};
}

// The links the brief as it stands still gives: a link counts only while its "[n]" tag stands before the
// Sources list, so a line that a cut or a repair took out leaves no link, no told story and no shown
// finding behind. A line a repair emptied down to what the program put around its words (a label in
// prefixes, such as an area's "Robots:", and its "[n]" tags or "(source)" marks) goes first. Entries
// whose tag is gone leave the list, and its label goes when none is left.
// links: renderBrief's [{n, id, url}]. Returns {text, links}.
const MARKS=/(?:\s*(?:\[\d+\]|\([^()]*\)))+\s*$/;
// THE SOURCES LIST ALWAYS STANDS WHERE THE BRIEF CITES (#1645). The renderer writes the list, but a check's
// finding or a cut can take its heading, an entry or the whole list out of a brief whose lines still carry
// "[n]" tags, and a reviewer can rewrite the heading into another spelling or language. settleSources puts it
// right from what the brief really cites: every entry kept or rebuilt only for a tag that stands in the
// body and names a link that was read (links), once each, under the one heading of the brief's own
// language, after the body and before the reply hint. A brief with no tag gets no list.
const headingKey=line=>String(line).trim().replace(/^[#>\s*_]+/,'').replace(/[\s*_:\uFF1A]+$/,'').trim().toLocaleLowerCase();
const SOURCE_HEADINGS=new Set(Object.values(wordTable['label.sources']||{}).map(headingKey).filter(Boolean));
const ENTRY=/^\[(\d+)\]\s+\S/;
const plainEntry=link=>{try{return '['+link.n+'] '+new URL(link.url).hostname.replace(/^www\./,'')+', '+link.url;}catch{return null;}};
export function settleSources(text,links,sourcesLabel,{reply=''}={}){
 const original=String(text??''),byN=new Map(arr(links).filter(l=>l&&Number.isFinite(Number(l.n))&&typeof l.url==='string'&&l.url).map(l=>[Number(l.n),l]));
 const heads=new Set([...SOURCE_HEADINGS,headingKey(sourcesLabel)]);
 const lines=original.split('\n'),rest=[],found=new Map();let removed=false;
 const take=line=>{const entry=ENTRY.exec(line.trim());if(!entry)return false;const link=byN.get(Number(entry[1]));if(link&&line.includes(link.url)&&!found.has(link.n))found.set(link.n,line.trim());return true;};
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  if(heads.has(headingKey(line))&&line.trim().length<=60){
   removed=true;
   while(i+1<lines.length&&ENTRY.test(lines[i+1].trim())){take(lines[i+1]);i++;}
   continue;
  }
  // An entry whose heading is gone: a line of the program's own list form that holds a link that was read.
  const entry=ENTRY.exec(line.trim()),link=entry&&byN.get(Number(entry[1]));
  if(link&&line.includes(link.url)){take(line);removed=true;continue;}
  rest.push(line);
 }
 const tags=new Set();for(const line of rest)for(const m of line.matchAll(/\[(\d+)\]/g))tags.add(Number(m[1]));
 const entries=[],urls=new Set();
 for(const n of [...tags].sort((a,b)=>a-b)){
  const link=byN.get(n);if(!link||urls.has(link.url))continue;
  const line=found.get(n)||plainEntry(link);if(!line)continue;
  urls.add(link.url);entries.push(line);
 }
 if(!removed&&!entries.length)return original;
 const body=rest.join('\n').replace(/\n{3,}/g,'\n\n');
 if(!entries.length)return body.trim()?body.replace(/\s+$/,''):'';
 const list=sourcesLabel+':\n'+entries.join('\n'),blocks=body.split('\n');
 const hint=reply?blocks.lastIndexOf(reply):-1;
 const before=(hint>=0?blocks.slice(0,hint):blocks).join('\n').trim(),after=hint>=0?blocks.slice(hint).join('\n').trim():'';
 return [before,list,after].filter(Boolean).join('\n\n');
}
export function givenLinks(text,links,sourcesLabel,prefixes=[],reportingLabels={},settle=null){
 if(settle)text=settleSources(text,links,sourcesLabel,settle);
 let lines=String(text??'').split('\n'),at=lines.indexOf(sourcesLabel+':');
 if(at<0)return {text,links:[]};
 const labels=new Set(arr(prefixes).map(p=>String(p).trim()).filter(Boolean));
 const emptied=line=>{const marks=MARKS.exec(line);if(!marks)return false;const rest=line.slice(0,marks.index).trim();return !rest||labels.has(rest);};
 lines=[...lines.slice(0,at).filter(line=>!emptied(line)),...lines.slice(at)];at=lines.indexOf(sourcesLabel+':');
 const tags=new Set();
 for(const line of lines.slice(0,at))for(const found of line.matchAll(/\[(\d+)\]/g))tags.add(Number(found[1]));
 const entry=/^\[(\d+)\] /;let end=at+1;
 while(end<lines.length&&entry.test(lines[end]))end++;
 const kept=lines.slice(at+1,end).filter(line=>tags.has(Number(entry.exec(line)[1])));
 const annotated=lines.slice(0,at).map(line=>line.replace(/\[(\d+)\]/g,(tag,n)=>{
  const label=reportingLabels[n];
  return label&&!line.includes(tag+' ('+label+')')?tag+' ('+label+')':tag;
 }));
 const out=[...annotated,...(kept.length?[lines[at],...kept]:[]),...lines.slice(end)];
 const tidy=[];for(const line of out){if(!line.trim()&&(!tidy.length||!tidy.at(-1).trim()))continue;tidy.push(line);}
 while(tidy.length&&!tidy.at(-1).trim())tidy.pop();
 return {text:tidy.join('\n'),links:arr(links).filter(link=>tags.has(Number(link.n)))};
}

// THE CHECKS ---------------------------------------------------------------------------------------

// A CHECK'S ANSWER, READ (ticket 28, #1510). Until then a verdict was JSON.parse of the whole answer with a
// leading and a trailing fence taken off, so a sentence before the fence, or an answer cut off by its limit,
// was "no valid verdict", and the receipts could not say which. Now an answer that is an object is used as
// it is; an answer in words gives the first complete JSON object that holds field, bare, in a fence or
// between sentences. Otherwise problem says why there is none:
//   empty        the answer was empty;
//   cut-off      a JSON object began and the answer ended before it closed (the call's limit);
//   no-json      the answer held no complete JSON object;
//   no-field     it held JSON objects, none with field;
//   two-answers  a later object holds field with another value, so the answer is not one verdict.
// A later object that names field and is cut off is cut-off too: the answer's last word is not known.
// {value, problem}: value is the object or null, problem null or one of ANSWER_PROBLEMS. Whatever the case,
// no value means no verdict, and a check with no verdict has failed.
// field may be a list (the writer's main, world and day): an object holds the answer when it has any of
// them, and two answers are the same when all of them are (ticket 31).
export const ANSWER_PROBLEMS=Object.freeze(['empty','cut-off','no-json','no-field','two-answers']);
// The index of the brace that closes the JSON object opening at text[start], or -1 when the text ends first.
function objectEnd(text,start){
 let depth=0,quoted=false,escaped=false;
 for(let i=start;i<text.length;i++){
  const c=text[i];
  if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
  if(c==='"')quoted=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0)return i;
 }
 return -1;
}
// The braces tried at most: an answer is a few thousand tokens, and a route that does not enforce its
// limit (Hermes) may send more.
const ANSWER_STARTS=200;
export function readAnswer(raw,field){
 const fields=Array.isArray(field)?field:[field];
 const holds=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&fields.some(name=>Object.hasOwn(value,name));
 const said=value=>JSON.stringify(fields.map(name=>value[name]));
 if(raw&&typeof raw==='object')return holds(raw)?{value:raw,problem:null}:{value:null,problem:'no-field'};
 const text=typeof raw==='string'?raw:'';
 if(!text.trim())return {value:null,problem:'empty'};
 let found=null,after=-1,objects=0,open=false,tried=0;
 for(let at=text.indexOf('{');at>=0&&tried<ANSWER_STARTS;at=text.indexOf('{',at+1)){
  // A JSON object opens with {" or {}; a brace in a sentence ("the {id} field") is passed over.
  if(at<=after||!/^\{\s*["}]/.test(text.slice(at,at+32)))continue;
  tried++;
  const end=objectEnd(text,at);
  // An answer cut off inside a second one that names field: its last word is not known, so there is none.
  if(end<0){if(found&&fields.some(name=>text.slice(at).includes('"'+name+'"')))return {value:null,problem:'cut-off'};open=true;continue;}
  let value;try{value=JSON.parse(text.slice(at,end+1));}catch{continue;}
  objects++;
  if(!holds(value))continue;
  if(!found){found=value;after=end;continue;}
  // A second answer after the first: the same verdict said again is one answer, another one is none.
  if(said(value)!==said(found))return {value:null,problem:'two-answers'};
  after=end;
 }
 if(found)return {value:found,problem:null};
 return {value:null,problem:open?'cut-off':objects?'no-field':'no-json'};
}

// What a check (or a sentence repair) is given: the rendered draft, the collected items it cites and the
// notebook records it cites, with the calendar and the language, held under 15,000 tokens by leaving
// out cited items from the end, then cited records. Never the whole context.
// program_lines are the lines of the draft the program wrote itself, each {line, from} with the records it is
// written from (the date lines, the "Next:" line, the finished-work line and the like), and world the owner's
// areas as the program read them today ({area, name, coverage, failed_sources, quiet}, no stories): both are
// small and never cut. Until 13 December 2026 a check was given neither, so it called a date line, a goal's
// "Next:" line and an area's quiet line unsupported, because nothing it was given held what they came from.
export function checkContext({draft,cited=[],items=[],links=[],records=new Map(),calendar=[],language=null,contract='',kind='brief-verification',provider,budget=CHECK_INPUT_TOKENS,programLines=[],world=[],extra={}}){
 const byId=new Map(arr(items).map(item=>[String(item.id),item]));
 const numberByLink=new Map(arr(links).map(link=>[link.url,link.n]));
 let given=arr(cited).map(String).filter(id=>byId.has(id)).map(id=>{
  const item=byId.get(id),number=numberByLink.get(str(item.link));
  return number===undefined?item:{...item,citation_number:number};
 });
 let notebook=arr(cited).map(String).filter(id=>records.has(id)).map(id=>({id,...records.get(id)}));
 const program_lines=arr(programLines).map(p=>({line:str(p?.line),from:str(p?.from)})).filter(p=>p.line);
 const areas=arr(world).map(a=>({area:a?.area??null,name:a?.name??null,stake:a?.stake??null,coverage:a?.coverage||'ok',failed_sources:arr(a?.failed_sources),quiet:!!a?.quiet}));
 const make=()=>({draft,items:given,notebook,calendar,language,program_lines,world:areas,...extra});
 while(callTokens({kind,context:make(),contract},provider)>budget&&(given.length||notebook.length)){if(given.length)given=given.slice(0,-1);else notebook=notebook.slice(0,-1);}
 return make();
}
