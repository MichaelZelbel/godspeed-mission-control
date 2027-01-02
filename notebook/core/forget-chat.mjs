// FORGET THIS CHAT (2.0.14, #1779). The list of chats to be forgotten (forgotten-chats.mjs) takes the saved messages
// out of the archive and out of every search. A chat leaves more than that: lines in the day log, facts with the
// person's own words as their source, the nightly run's receipts, quotes at the reminders, the Now note, and what an
// assistant saved while they talked. Here a chat is found, everything that goes is shown, and after the person's yes
// exactly that goes.
//
//   where = {root, store, index?, ask?}  root: the mission control. store: its open Store. index: the open search index
//     of a caller that has one. ask(words): ids of saved messages that mean it, from a notebook that runs elsewhere.
//
//   await find(where, words, {limit:5})
//     -> [{chat, guessed?, first, last, day, computers, app, project?, messages, starts, found:'words'|'meaning'}]
//     Newest first. No words: the newest chats. Needs no store. `guessed`: the messages were saved without the name of
//     their chat, and those of one app, computer and project with less than two hours between them are taken for one.
//   preview(where, chat)
//     -> {id, chat:{as above, unsaved?, forgotten?}, always:[{kind, title, words}], choice:[{id, kind, title, words,
//         ticked, why:'from'|'during'|'repeats'|'named'|'unsure', older?, with?}], texts:[file], stays:[{what, sentence}], secret}
//     Changes nothing. `id` stands for exactly this preview. `chat` is an id from find, or the name of a chat of which
//     nothing is saved yet ('<app>:<session>'): then only the list is written, and nothing said in it is saved later.
//     choice: `why` says where it comes from: 'from' the chat itself, 'during' it, 'repeats' its words, 'named' in it for
//     the first time, or 'unsure', when another chat is as possible; `older` was there before; `with` counts the links and
//     the like that go with it. texts: pages that repeat the chat, which nobody but the person can change. stays: what no
//     Godspeed removes, as far as it applies: what is 'history', 'backups', 'board', 'memory', 'database', 'shared', 'copy' or
//     'company'.
//   await forget(where, previewId, {also, yes})
//     -> {done:true, already?, id, went:{messages, traces, records}, kept:[title], rows_later?, computers, stays, secret, sentences}
//     yes: the person's own words. also: ids out of `choice`; left out, the ticked ones, and [] is none of them. Throws
//     with a `code` and a sentence for the person: YES, CHANGED, UNKNOWN (an id that was not in the preview), BUSY.
//   status(where) -> [{id, at, by, days, tools, computers:[{computer, state:'done'|'coming'|'waiting'|'old', why?, seen}]}]
//   await clean({root, open}) -> {ledger, notebook}   whether something was done there
//     What this computer still has to do, from the list alone; the hourly run calls it. open() gives the Store.
//
// WHICH CHAT A TRACE IS FROM. A message saved before 2.0.13 has an id made of the app and its words, so a "yes" in
// one chat and a "yes" in any other have the same. Its time decides then, or the words and the day. Where both chats
// are still possible nothing is removed: it is shown among the choices, not ticked.
//
// BROKEN OFF. The request goes on the list first. What the person chose is kept until all of it is done, in
// .godspeed/forgetting/, without a word of the chat, so the same call, or the next hourly run, goes on where it stopped.
// Everything in the notebook goes in one write. No AI is asked, and no text that is read here decides anything.
import fs from 'node:fs';
import path from 'node:path';
import {atomic,copy,decode,hash,withFileLockAsync} from './records/store.mjs';
import {readableTypes} from './records/layout.mjs';
import {readForgotten,isForgotten,writeForgotten,withoutForgotten,forgottenIn} from './forgotten-chats.mjs';
import {archiveRows,instant,redactionTerms} from './prompt-archive.mjs';
import {personsWords} from '../../tools/prompt-machine-openers.mjs';
import {DAY_LOG_SOURCE,archivedExchanges,dayLogBody,localDay,sourceRowsHash} from './day-log.mjs';
import {briefLanguage} from './brief-language.mjs';
import {ROUTINE_FOLDER,zoneOf} from './memory-daily.mjs';
import {dailyMemoryOwns,dailyMemorySubjectId} from './memory-daily-identity.mjs';
import {RECORD_ID,RECORD_TYPE,forgetInLedger,withoutForgottenChats} from './reminder-record.mjs';
import {NOW_NOTE_ID,NOW_NOTE_TYPE,buildNowNote,readNowNote,saveNowNote} from './now-note.mjs';
import {STOPWORDS} from './index/stopwords.mjs';
import {PAST_CHATS} from './index/past-chats.mjs';
import {searchText,UNSEARCHED} from './index/search-text.mjs';

const HOUR=3600000,GAP_MS=2*HOUR,AFTER_MS=HOUR/2,LOCK_MS=30000,RUN=8,LATE_MS=3*HOUR;
export const FORGOTTEN_WORDS='said in a chat you asked Godspeed to forget';
const ARCHIVED='conversation_archive';
const NOTHING={requests:[],problems:[],rows:new Set(),chats:new Set(),when:new Map()};
// What is only there because of another record, and goes with it.
const PARTS=new Set(['moment_participants','moment_entities','event_corrections','note_chunks','media_analysis','embeddings','review_queue','comments','contact_group_memberships','shared_notes']);
// What an assistant saves for a person. A record of any other kind is shown only when it repeats the chat.
const SAVED=new Set([...readableTypes,'goals','decisions','action_items','habits','forecasts','work_items','contact_relationships','health_episodes','medications','subscriptions','watch_topics']);
const KINDS={notes:'note',contacts:'person',entities:'thing',claims:'fact',moments:'event',deadlines:'reminder',contact_groups:'group',collection_items:'collection entry',contact_topics:'topic',action_items:'task',review_queue:'suggestion',conversation_messages:'message in the notebook chat'};
// Where texts stand that no program can take a sentence out of. They are only named.
const TEXTS=['profile','rules','observations','goals','world','ideas','inbox','forecasts','contracts','coach','journal','routines/journal','assistant','assistant-state/briefs','prompts/library','.godspeed/brief-options'];
const SECRET=/\[(?:key|token|password|secret|credential)[^\]\n]*removed[^\]\n]*\]|\b(?:password|passwort|kennwort|passphrase|pin)\s*(?:is|ist|lautet|:|=)\s*\S{4,}|\b(?:api[ _-]?key|secret|token)\s*(?:is|ist|lautet|:|=)\s*(?=\S*\d)\S{8,}/iu;

const refuse=(code,message)=>{throw Object.assign(Error(message),{code});};
const field=value=>typeof value==='string'?value:'';
const at19=row=>field(row.at).slice(0,19);
const ms=row=>{const at=instant(row.at);return Number.isFinite(at)?at:null;};
const iso=at=>at===null?'':new Date(at).toISOString().replace(/\.\d+Z$/,'Z');
const uniq=list=>[...new Set(list.filter(Boolean))];
const plain=text=>field(text).normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
const short=(text,max=100)=>{const one=field(text).replace(/\s+/g,' ').trim();return one.length>max?one.slice(0,max).replace(/\s+\S*$/,'')+' ...':one;};
const names=(dir,end)=>{try{return fs.readdirSync(dir).filter(n=>n.endsWith(end)&&!n.startsWith('.')).sort();}catch{return [];}};
const json=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
const rowFiles=(root,kinds=['archive','machine-runs'])=>kinds.flatMap(kind=>names(path.join(root,'prompts',kind),'.jsonl').map(n=>path.join(root,'prompts',kind,n)));
const timezone=where=>where.store?zoneOf(where.store):Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
// The newest request, as every record it changed says it (records/store.mjs, commit). Every computer makes the same.
const newest=list=>list.requests.map(r=>field(r.at)+' '+r.id).sort().at(-1);

// ================================================================ the chats

// Every saved message with its chat, oldest first. Those to be forgotten are left out, by the mission control's own
// list or another one.
function savedRows(root,list=readForgotten(root)){
 const rows=new Map();
 for(const file of rowFiles(root,['archive']))for(const line of fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').split('\n')){
  let row;try{row=JSON.parse(line);}catch{continue;}
  if(!row||typeof row.id!=='string'||isForgotten(row,list))continue;
  rows.set([row.id,at19(row),field(row.chat)].join('|'),{...row,text:field(row.text),answer:field(row.answer)});
 }
 return [...rows.values()].sort((a,b)=>(ms(a)??0)-(ms(b)??0));
}
function conversations(rows){
 const all=new Map(),open=new Map();
 for(const row of rows){
  let chat=field(row.chat);const guessed=!chat;
  if(guessed){
   const place=[row.machine,row.tool,row.project].join('|'),before=open.get(place),at=ms(row);
   chat=before&&at!==null&&at-before.at<GAP_MS?before.chat:'guessed:'+row.id+'@'+at19(row);
   if(at!==null)open.set(place,{chat,at});
  }
  if(!all.has(chat))all.set(chat,{chat,guessed,rows:[]});
  all.get(chat).rows.push(row);
 }
 return all;
}
function described({chat,guessed,rows},zone){
 const first=ms(rows[0]),last=ms(rows.at(-1)),typed=rows.find(r=>r.text.trim());
 return {chat,...(guessed?{guessed}:{}),first:iso(first),last:iso(last),day:first===null?'':localDay(new Date(first),zone),computers:uniq(rows.map(r=>r.machine)),app:field(rows[0].tool),
  ...(rows[0].project?{project:rows[0].project}:{}),messages:rows.length,starts:short(typed?personsWords(typed.text)||typed.text:rows[0].answer)};
}
const fold=text=>text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
export async function find(where,words='',{limit=5}={}){
 const chats=[...conversations(savedRows(where.root)).values()],all=uniq(plain(fold(field(words)))),terms=all.some(t=>!STOPWORDS.has(t))?all.filter(t=>!STOPWORDS.has(t)):all;
 const last=c=>ms(c.rows.at(-1))??0,byTime=list=>[...list].sort((a,b)=>last(b)-last(a)),zone=timezone(where),out=new Map();
 if(!terms.length)return byTime(chats).slice(0,limit).map(c=>({...described(c,zone),found:'words'}));
 // A word of the question may be the start of a longer one. The chats with all of them, else those with the most.
 const starts=terms.map(t=>new RegExp('(?<![\\p{L}\\p{N}])'+t,'u'));
 const held=new Map(chats.map(c=>{const left=new Set(starts);for(const r of c.rows){if(!left.size)break;const text=fold(r.text+'\n'+r.answer);for(const s of left)if(s.test(text))left.delete(s);}return [c,starts.length-left.size];}));
 const most=Math.max(0,...held.values());
 if(most)for(const c of byTime(chats.filter(c=>held.get(c)===most)).slice(0,limit))out.set(c,'words');
 // Search by meaning always answers with something, so only its first few count.
 let ids=[];
 try{
  if(where.index?.searchHybrid){const {rows,mode}=await where.index.searchHybrid(words,{types:[PAST_CHATS],limit:20});if(mode==='words and meaning')ids=rows.map(r=>r.id);}
  else if(where.ask)ids=await where.ask(words)||[];
 }catch{/* the words alone decide */}
 for(const c of uniq(ids.map(id=>chats.find(c=>c.rows.some(r=>r.id===id)))).slice(0,3))if(out.size<limit&&!out.has(c))out.set(c,'meaning');
 return byTime(out.keys()).map(c=>({...described(c,zone),found:out.get(c)}));
}

// ================================================================ whose trace is it

// Whether what names the saved message `id` is from a chat on the list: 'yes', 'no', or 'maybe' when another chat is
// just as possible. `at` is the time of the message where the trace knows it, `day` its day, `quote` what it quotes,
// `before` a time the message was older than. `rest` holds the messages of all other chats, by id.
const byId=rows=>{const out=new Map();for(const r of rows)out.set(r.id,[...out.get(r.id)||[],r]);return out;};
function teller({list,rest,zone}){
 const dayOf=at=>localDay(new Date(instant(at)),zone);
 return ({id,at=null,day='',quote='',before=''})=>{
  const when=list.when.get(id),others=rest.get(id)||[];
  if(!when)return 'no';
  // An id that says when its message was said is the id of no other one.
  if(when.alone||!when.times.size)return others.length?'maybe':'yes';
  if(at!==null)return when.times.has(new Date(at).toISOString().slice(0,19))?'yes':'no';
  const end=before?instant(before):Infinity,fits=t=>!(instant(t)>end)&&(!day||dayOf(t)===day),mine=[...when.times].some(fits);
  const theirs=others.some(r=>fits(r.at)&&(!quote||(r.text+'\n'+r.answer).includes(quote)));
  return mine?theirs?'maybe':'yes':theirs?'no':others.length||day||before?'maybe':'yes';
 };
}
// The first words of a text that stand in the chat eight or more in a row, or ''.
function repeater(rows){
 const runs=new Set(),known=new Set();
 for(const text of rows.flatMap(r=>[r.text,r.answer])){const w=plain(text);for(const x of w)known.add(x);for(let i=0;i+RUN<=w.length;i++)runs.add(w.slice(i,i+RUN).join(' '));}
 return text=>{
  if(!runs.size)return '';
  const w=plain(text);
  for(let i=0,n=0;i<w.length;i++){
   n=known.has(w[i])?n+1:0;if(n<RUN||!runs.has(w.slice(i-RUN+1,i+1).join(' ')))continue;
   let to=i+1;while(to<w.length&&to<i+12&&runs.has(w.slice(to-RUN+1,to+1).join(' ')))to++;
   return w.slice(i-RUN+1,to).join(' ');
  }
  return '';
 };
}
// Whether a text says something of these: four words of one in a row, or all of a shorter one.
function says(text,phrases){
 const all=' '+plain(text).join(' ')+' ';
 return phrases.some(p=>{const w=plain(p),n=Math.min(4,w.length);for(let i=0;n&&i+n<=w.length;i++)if(all.includes(' '+w.slice(i,i+n).join(' ')+' '))return true;return false;});
}
const loosely=text=>new RegExp(field(text).trim().split(/\s+/).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+'),'g');
const titleOf=r=>short(field(r.title)||field(r.name)||(r.attribute?r.attribute+': '+(r.value??''):'')||field(r.content)||KINDS[r.type]||r.type);
const kindOf=r=>KINDS[r.type]||r.type.replace(/_/g,' ').replace(/s$/,'');

// ================================================================ what came from it

// Everything that came from the chats on `list`, and what becomes of it. Changes nothing.
//   always, choice   as in preview; an entry of `choice` with `record` is a whole record, one without is a line or quote
//   edits            uid -> {old, patch}: the records that stay without the chat's words
//   files            the receipts of the nightly run, without them
//   phrases          what was said, to see whether the Now note says it
// `chosen` holds the ids the person chose, and `going` the uids of the records that go as a whole.
function traces({root,store},{list,rest,zone,repeats,chosen=new Set()}){
 const tell=teller({list,rest,zone}),always=[],choice=[],edits=new Map(),files=[],phrases=[],seen=new Set(),going=uid=>chosen.has(uid);
 const edit=(old,patch)=>{if(!going(old.uid))edits.set(old.uid,{old,patch:{...edits.get(old.uid)?.patch,...patch}});};
 const take=(state,id,entry)=>{
  if(state==='yes'){if(!always.some(a=>a.kind===entry.kind&&a.title===entry.title&&a.words===entry.words))always.push(entry);}
  else if(state==='maybe'&&!choice.some(c=>c.id===id))choice.push({id,...entry,ticked:false,why:'unsure'});
  const gone=state==='yes'||state==='maybe'&&chosen.has(id);if(gone)phrases.push(entry.words);return gone;
 };
 // ---- the day log. Its text is written again from what is left.
 let both=null;const terms=redactionTerms(),made=(day,which)=>{both||=[NOTHING,list].map(forgotten=>archiveRows(root,{forgotten}));return sourceRowsHash(archivedExchanges(root,{day,timezone:zone,terms,rows:both[which]}));};
 const logs=store.list('notes',{removed:true}).filter(n=>n.source_app===DAY_LOG_SOURCE&&Array.isArray(n.items)),lost=new Set();
 for(const note of logs){
  seen.add(note.uid);
  for(const item of note.items){
   const from=(item.cites||[]).map(c=>tell({id:c.id,day:note.day,quote:c.quote}));
   if(take(from.includes('yes')?'yes':from.includes('maybe')?'maybe':'no',item.id,{kind:'line in the day log',title:note.title,words:item.text}))lost.add(item.id);
  }
 }
 for(const note of logs){
  const items=note.items.filter(i=>!lost.has(i.id)).map(i=>i.closes?.some(id=>lost.has(id))?{...i,closes:i.closes.filter(id=>!lost.has(id))}:i);
  if(items.length===note.items.length&&items.every((i,n)=>i===note.items[n]))continue;
  // The next night makes a day again when its messages changed, and asks the AI for it. That these went is known here,
  // so the day counts as made from the others, if it was up to date before.
  edit(note,{items,content:dayLogBody(note.day,items,briefLanguage(store)),...(note.source_rows===made(note.day,0)?{source_rows:made(note.day,1)}:{})});
 }
 // ---- facts and events the nightly run made out of it, and what its words ended
 for(const r of [...store.list('claims',{removed:true}),...store.list('moments',{removed:true})]){
  const state=r.source_type===ARCHIVED&&r.source_id?tell({id:r.source_id,quote:r.evidence_quote,before:r.created_at}):'no';
  if(state!=='no'){
   seen.add(r.uid);choice.push({id:r.uid,record:true,kind:kindOf(r),title:titleOf(r),words:field(r.evidence_quote),ticked:state==='yes',why:state==='yes'?'from':'unsure'});
   if(going(r.uid))phrases.push(titleOf(r));
   else if(state==='yes'&&(r.evidence_quote||r.description&&r.description===r.evidence_quote))edit(r,{evidence_quote:null,...(r.description===r.evidence_quote?{description:''}:{})});
  }
  const end=r.closure_evidence;
  if(end?.source_type===ARCHIVED&&end.quote&&take(tell({id:end.source_id,quote:end.quote,before:r.updated_at}),'words:'+r.uid,{kind:'words that ended a fact',title:titleOf(r),words:end.quote}))edit(r,{closure_evidence:{...end,quote:null}});
  // ---- reminders it closed. They stay closed.
  if(r.category!=='obligation')continue;
  seen.add(r.uid);
  const shown=r.shown_by,same=r.evidence===FORGOTTEN_WORDS?'':repeats(r.evidence),page=store.get('deadlines',field(r.deadline_id)),entry={kind:'words at a reminder',title:field(page?.title)||titleOf(r),words:field(shown?.quote)||same};
  if(!entry.words||!take(same?'yes':tell({id:shown.exchange,day:shown.day,quote:shown.quote}),'words:'+r.uid,entry))continue;
  const {quote:_,...rest}=shown||{};
  edit(r,{evidence:FORGOTTEN_WORDS,...(shown?{shown_by:rest}:{})});
  const log=field(edits.get(page?.uid)?.patch.log??page?.log),less=log.replace(loosely(r.evidence),()=>FORGOTTEN_WORDS);
  if(page&&less!==log)edit(page,{log:less});
 }
 // ---- the receipts of "Remember what you said": no quote and no planned change. Their ids stay, or a message another
 // computer still sends would be read again.
 const folder=path.join(root,ROUTINE_FOLDER),runs=path.join(folder,'runs');let days=[];try{days=fs.readdirSync(runs);}catch{}
 for(const dir of [path.join(folder,'pending'),...days.map(d=>path.join(runs,d))])for(const name of names(dir,'.json')){
  if(/^(?:refused|skipped)-/.test(name))continue;
  const file=path.join(dir,name),r=json(file);if(!Array.isArray(r?.message_ids)||!r.message_ids.some(id=>list.when.has(id)))continue;
  const mine=(id,quote)=>take(tell({id,quote,before:r.prepared_at}),'receipt:'+r.id+':'+id,{kind:'note of the nightly run',title:'What the nightly run read in it',words:field(quote)});
  const effects=(r.plan?.effects||[]).filter(e=>{
   if(!mine(e.citation?.id,e.citation?.quote))return true;
   // Somebody it named for the first time.
   for(const who of e.type==='fact'?[e.subject]:e.participants||[]){
    const type={'new-person':'contact','new-thing':'entity'}[who?.type],made=type&&store.get(type==='contact'?'contacts':'entities',dailyMemorySubjectId(type,who.name));
    if(made&&!made.purged&&dailyMemoryOwns(made)&&!seen.has(made.uid)){seen.add(made.uid);choice.push({id:made.uid,record:true,kind:kindOf(made),title:titleOf(made),words:field(e.citation.quote),ticked:false,why:'named'});}
   }
   return false;
  });
  const refusals=(r.refusals||[]).map(x=>{if(!x?.quote||!mine(x.message_id,x.quote))return x;const {quote:_,...rest}=x;return rest;});
  const text=JSON.stringify({...r,plan:r.plan&&{...r.plan,effects,...Object.fromEntries([['people','new-person'],['things','new-thing']].map(([key,type])=>[key,(r.plan[key]||[]).filter(who=>effects.some(e=>(e.type==='fact'?[e.subject]:e.participants).some(s=>s.type===type&&s.id===who.id)))]))},refusals},null,2)+'\n';
  if(effects.length!==(r.plan?.effects||[]).length||refusals.some((x,i)=>x!==r.refusals[i]))files.push({file:path.relative(root,file).split(path.sep).join('/'),text});
 }
 // ---- what was found for the reminders. The ledger of this computer is cleaned by its own module.
 const known=store.get(RECORD_TYPE,RECORD_ID),less=known&&withoutForgottenChats(known.reminders,list),ledger=withoutForgottenChats(json(path.join(root,'.godspeed','reminder-record.json'))?.reminders,list);
 if(less)edit(known,{reminders:less.reminders});
 for(const g of [...less?.gone||[],...ledger?.gone||[]])take('yes','',{kind:'words at a reminder',title:field(store.get('deadlines','due-'+g.slug)?.title)||g.slug,words:field(g.quote)});
 return {always,choice,edits,files,phrases,seen};
}

// What is left of a chat that no Godspeed removes, each in a sentence of its own and only where it applies.
const DATABASES=new Set(['codex','hermes','opencode']);
function whatStays(root,tools,saved=true){
 const kept=tools.filter(t=>DATABASES.has(t)),shared=['.git','.godspeed/sync-config.json'].some(name=>fs.existsSync(path.join(root,name)));
 return [
  saved&&shared&&['history','Old versions stay in your private GitHub repository and on the computers that share it.'],
  saved&&['backups','Backups keep it until newer ones replace them.'],
  tools.includes('hermes')&&['board','Tasks you made in this chat on the task board of Hermes stay.'],
  ['memory','What '+(joined(uniq(tools.map(appName)))||'the AI program')+' wrote into its own memory stays there.'],
  kept.length&&['database','Leftovers nobody sees can stay in the files of '+joined(kept.map(appName))+' until it is closed.'],
  tools.includes('opencode')&&['shared','If you shared this chat on the internet, OpenCode keeps it until you stop sharing it on the computer where it happened.'],
  ['copy','A copy of this chat that went on with other messages is another chat, and stays.'],
  ['company','The company behind the AI or the chat app may keep a copy of its own.'],
 ].filter(Boolean).map(([what,sentence])=>({what,sentence}));
}

// The records an assistant saved while they talked, and those that repeat the chat.
function savedMeanwhile({store},{rows,repeats,seen}){
 const first=ms(rows[0]||{}),last=ms(rows.at(-1)||{}),out=[];
 for(const r of store.read().values()){
  if(r.purged||seen.has(r.uid)||UNSEARCHED.has(r.type)||r.type===NOW_NOTE_TYPE||r.type==='fact_slots')continue;
  const made=Date.parse(r.created_at),during=first!==null&&made>=first-1000&&made<=last+AFTER_MS&&SAVED.has(r.type)&&!dailyMemoryOwns(r),words=repeats(searchText(r));
  if(during||words)out.push({id:r.uid,record:true,kind:kindOf(r),title:titleOf(r),words,ticked:false,why:during?'during':'repeats',...(first!==null&&made<first-1000?{older:true}:{})});
 }
 return out;
}
// Texts that are no records and repeat the chat. Nobody but the person can say what becomes of such a page.
function textsThatRepeat(root,repeats){
 const out=[],look=(name,depth)=>{
  let entries=[];try{entries=fs.readdirSync(path.join(root,name),{withFileTypes:true});}catch{return;}
  for(const e of entries){
   const file=name?name+'/'+e.name:e.name;
   if(e.isDirectory()){if(depth&&!e.name.startsWith('.')&&e.name!=='node_modules')look(file,depth-1);continue;}
   if(!e.isFile()||!/\.(?:md|txt|jsonl?)$/.test(e.name)||e.name.startsWith('.'))continue;
   try{const full=path.join(root,file);if(fs.statSync(full).size<=1024*1024&&repeats(fs.readFileSync(full,'utf8').replace(/\\[nrt]/g,' ')))out.push(file);}catch{}
  }
 };
 look('',0);look('work',0);for(const name of TEXTS)look(name,4);
 return out.sort();
}

// ================================================================ the preview

// What this chat alone left, by the request as it will be written. What an earlier forgotten chat left and the person
// kept is no matter of this one. A chat that is forgotten already has its words in the earlier request.
function looked(where,chat){
 const {root,store}=where,now=readForgotten(root),zone=timezone(where),all=savedRows(root,NOTHING),saved=conversations(all.filter(r=>!isForgotten(r,now))).get(chat);
 if(!saved&&(!/^[^:\s]+:\S+$/.test(chat)||chat.startsWith('guessed:')))refuse('CHANGED','This chat is not there any more as it was. Search for it again.');
 const rows=saved?.rows||[],ask={chats:saved?.guessed?[]:[chat],rows},list=forgottenIn([writeForgotten(root,{...ask,id:'preview',dry:true}),...now.requests.filter(r=>!saved&&r.chats?.includes(chat))].map(r=>JSON.stringify(r)));
 store.scan();
 return {rows,ask,saved,zone,repeats:repeater(rows),...tracesNow(where,list,all)};
}
// `all` are the saved messages, those of the chats on the list too: their words say what repeats them.
const tracesNow=(where,list,all,chosen)=>traces(where,{list,rest:byId(all.filter(r=>!isForgotten(r,list))),zone:timezone(where),repeats:repeater(all.filter(r=>isForgotten(r,list))),chosen});
function shown(where,chat){
 const seen=looked(where,chat),{root}=where,{rows,zone}=seen,forgotten=readForgotten(root).chats.has(chat);
 const places=uniq(rows.map(r=>[r.tool,r.machine].join('\0'))).map(p=>p.split('\0')),note=readNowNote(where.store);
 const always=[...(rows.length?[{kind:'saved messages',title:rows.length+(rows.length===1?' saved message':' saved messages'),words:''}]:[]),
  ...places.map(([app,computer])=>({kind:'copy of the app',title:'The copy '+appName(app)+' keeps on '+computer,words:''})),
  ...places.filter(([app])=>app==='codex').map(([,computer])=>({kind:'pictures',title:'Pictures Codex made in this chat, on '+computer,words:''})),...seen.always,
  ...(note&&says(note.text,seen.phrases)?[{kind:'Now note',title:'The Now note is written again',words:''}]:[])];
 const choice=[...seen.choice,...savedMeanwhile(where,seen)],texts=rows.length?textsThatRepeat(root,seen.repeats):[];
 // What goes with a record is part of the preview: nothing goes that was not in it.
 const all=[...where.store.read().values()];
 for(const c of choice)if(c.record){const r=all.find(x=>x.uid===c.id);c.hash=versionOf(r,all);const parts=partsOf(r,all).length;if(parts)c.with=parts;}
 const key=hash([chat,rows.map(r=>[r.id,r.at,r.text,r.answer]),always,choice.map(({id,hash,ticked,words})=>[id,hash,ticked,words])]).slice(0,24);
 return {key,seen,answer:{id:Buffer.from(chat).toString('base64url')+'.'+key,
  chat:rows.length?described(seen.saved,zone):{chat,app:chat.split(':')[0],messages:0,unsaved:true,...(forgotten?{forgotten}:{})},
  always,choice,texts,stays:whatStays(root,rows.length?uniq(rows.map(r=>r.tool)):[chat.split(':')[0]],!!rows.length),secret:rows.some(r=>SECRET.test(r.text)||SECRET.test(r.answer))}};
}
const listed=({hash:_,record:__,...entry})=>entry;
export function preview(where,chat){const {answer}=shown(where,field(chat));return {...answer,choice:answer.choice.map(listed)};}
const APPS={'claude-code':'Claude Code',codex:'Codex',hermes:'Hermes',opencode:'OpenCode',openclaw:'OpenClaw',telegram:'Telegram',cowork:'Cowork'};
export const appName=tool=>APPS[tool]||(tool?tool.replace(/[-_]/g,' ').replace(/^\w/,c=>c.toUpperCase()):'the app');

// ================================================================ the removal

// What is there only because of this record. A fact that was the last one of its kind takes the heading it stood under.
function partsOf(r,all){
 const parts=all.filter(p=>PARTS.has(p.type)&&!p.purged&&p.uid!==r.uid&&((p.references||[]).some(ref=>ref.uid===r.uid)||Object.values(p).includes(r.id)));
 const subject=x=>[x.subject_type||'self',x.subject_id||'',x.attribute].join('|');
 if(r.type==='claims'&&!all.some(c=>c.type==='claims'&&c.uid!==r.uid&&!c.purged&&subject(c)===subject(r)))parts.push(...all.filter(s=>s.type==='fact_slots'&&!s.purged&&subject(s)===subject(r)));
 return parts;
}
// What the person said yes to: this version of the record, and what goes with it.
const versionOf=(r,all)=>hash([r._hash,...partsOf(r,all).map(p=>p.uid).sort()]);
// The tombstones of these records. An id is often made of the title, so a tombstone gets one that says nothing,
// unless something that stays points to it by the old one: that record is the person's and is not changed for this.
function tombstones(store,records){
 const going=new Set(records.map(r=>r.uid)),pointed=new Map(),out=[],removeKeys=[],kept=[];
 for(const r of store.read().values())if(!going.has(r.uid))for(const ref of r.references||[]){
  const to=records.find(x=>x.type===ref.type&&(ref.uid?ref.uid===x.uid:[x.id,...x.former_ids||[],...x.aliases||[]].includes(ref.id)));
  if(to)pointed.set(to.uid,(pointed.get(to.uid)||new Set()).add(ref.id));
 }
 for(const r of records){
  const by=pointed.get(r.uid),says=r.id!==r.type+'-'+r.uid.slice(0,8)&&!/^(?:memory-)?[0-9a-f-]{16,}$/.test(r.id),former=[...by||[]].filter(id=>id!==r.id);
  if(by){if(says)kept.push(titleOf(r));out.push({...store.purgeRecord(r),...(former.length?{former_ids:former}:{})});}
  else if(says){removeKeys.push(r.type+'/'+r.id);out.push(store.purgeRecord(r,{id:'forgotten-'+hash(r.uid).slice(0,16)}));}
  else out.push(store.purgeRecord(r));
 }
 return {records:out,removeKeys,kept};
}
const plansIn=root=>path.join(root,'.godspeed','forgetting');
const planFile=(root,id)=>path.join(plansIn(root),id+'.json');

// Everything in the notebook in one write: the records the person chose, what the list takes out of the others, and
// the receipts. One that changed since the person said yes to it stays.
function removeFromNotebook(where,plan){
 const {root,store}=where,list=readForgotten(root);store.scan();
 const all=[...store.read().values()],byUid=new Map(all.map(r=>[r.uid,r])),chosen=(plan?.records||[]).filter(([uid,was])=>{const r=byUid.get(uid);return r&&!r.purged&&versionOf(r,all)===was;}).map(([uid])=>byUid.get(uid));
 const going=uniq([...chosen,...chosen.flatMap(r=>partsOf(r,all))]).map(copy);
 const {edits,files,phrases}=tracesNow(where,list,savedRows(root,NOTHING),new Set([...going.map(r=>r.uid),...plan?.words||[]]));
 const mark=newest(list),stones=tombstones(store,going),changed=[...edits.values()].map(({old,patch})=>({...store.prepare(old.type,{...patch,forgotten_at:mark},old),...(old.type==='deadlines'?{updated_at:old.updated_at}:{})}));
 // Whether the Now note says something of it is known only now, and a run that goes on later has to know it too.
 const note=readNowNote(store),now=!!note&&(!!plan?.now||says(note.text,[...phrases,...going.map(titleOf)]));
 if(plan&&now&&!plan.now)atomic(planFile(root,plan.id),JSON.stringify({...plan,now}));
 if(stones.records.length||changed.length||files.length)store.commit([...stones.records,...changed],{removeKeys:stones.removeKeys,files});
 return {now,kept:stones.kept,records:chosen.length,traces:changed.length+files.length};
}
// The saved messages of every chat on the list, out of every file here. The collector's own lock: it adds to the same
// files. Busy for half a minute: it takes them out itself on its next run (mc-prompt-archive, obey).
async function removeRows(root,waitMs){
 const list=readForgotten(root),files=rowFiles(root).filter(file=>{const text=fs.readFileSync(file,'utf8');return withoutForgotten(text,list)!==text;});if(!files.length)return true;
 const lock=path.join(root,'prompts','archive','.harvest.lock');let fd=null;
 for(const end=Date.now()+waitMs;fd===null;){
  try{fd=fs.openSync(lock,'wx');}catch(error){
   if(error.code!=='EEXIST'&&error.code!=='EPERM')throw error;
   try{if(Date.now()-fs.statSync(lock).mtimeMs>HOUR){fs.unlinkSync(lock);continue;}}catch{}
   if(Date.now()>end)return false;await new Promise(done=>setTimeout(done,200));
  }
 }
 try{fs.writeSync(fd,String(process.pid));fs.closeSync(fd);for(const file of files){const was=fs.readFileSync(file);atomic(file,withoutForgotten(was.toString('utf8'),list),{expected:was});}}finally{fs.rmSync(lock,{force:true});}
 return true;
}
// The words are in the search file too (index/search.mjs, forgetForGood). A notebook that is running has that file open,
// which shows in the log SQLite keeps beside it, hears of every change here and does this itself.
async function removeFromSearch({store,index}){
 const file=path.join(store.state,'search.sqlite');
 if(index){if(index.background)await index.refreshPastChats();else index.rebuild();return;}
 if(!fs.existsSync(file)||fs.existsSync(file+'-wal'))return;
 const {SearchIndex}=await import('./index/search.mjs'),own=new SearchIndex(store);await own.close();
}
// Two versions of a record that waited for the person's decision, or were kept after it, hold its words as well. One
// about a record that is gone has nothing left to decide.
function removeFromConflicts({root,store}){
 const dir=path.join(root,'conflicts'),files=names(dir,'.json');if(!files.length)return;
 const gone=new Map([...store.read().values()].filter(r=>r.purged||r.forgotten_at).map(r=>[r.uid,r]));
 for(const name of files){
  const file=path.join(dir,name),c=json(file)||{};
  const about=[c.base,c.local,c.remote].map(text=>{try{return gone.get(decode(Buffer.from(text,c.encoding==='base64'?'base64':'utf8').toString('utf8'),c.path).uid);}catch{return null;}}).find(Boolean);
  if(about&&(about.purged||c.resolved_at))fs.rmSync(file,{force:true});
 }
}
async function carryOut(where,plan){
 const {root,store}=where,step=where.step||(()=>{});
 step('request');
 const cut=await store.withLockAsync(()=>removeFromNotebook(where,plan),{timeoutMs:LOCK_MS});step('notebook');
 await forgetInLedger(root);step('ledger');
 const rows=await removeRows(root,where.waitMs??LOCK_MS);step('rows');
 if(cut.now)saveNowNote(store,{...await buildNowNote(store,{calendar:false}),forgotten_at:newest(readForgotten(root))});step('now');
 removeFromConflicts(where);if(plan||cut.traces)await removeFromSearch(where);step('search');
 if(plan)fs.rmSync(planFile(root,plan.id),{force:true});
 return {...cut,rows};
}

export async function forget(where,previewId,{also,yes}={}){
 if(typeof yes!=='string'||!/[\p{L}\p{N}]/u.test(yes))refuse('YES','Nothing was removed. This needs the person\'s own yes, in their words.');
 const {root,store}=where,[name,key]=String(previewId??'').split('.'),chat=Buffer.from(name||'','base64url').toString('utf8');
 if(!chat||!/^[0-9a-f]{24}$/.test(key||''))refuse('UNKNOWN','Nothing was removed. This is not the id of a preview.');
 fs.mkdirSync(plansIn(root),{recursive:true});
 return withFileLockAsync(path.join(root,'.godspeed','forgetting.lock'),async()=>{
  const asked=()=>readForgotten(root).requests.find(r=>r.id===key);
  let plan=json(planFile(root,key)),secret=!!plan?.secret,messages=plan?.messages||0;
  if(asked()&&!plan)return answer(where,asked(),{already:true});
  if(!asked())await store.withLockAsync(()=>{
   const now=shown(where,chat);
   if(now.key!==key)refuse('CHANGED','Nothing was removed. The chat, or something that came from it, changed since you looked. Look at it again.');
   const wanted=also===undefined?now.answer.choice.filter(c=>c.ticked).map(c=>c.id):[...new Set(also)],picked=wanted.map(id=>now.answer.choice.find(c=>c.id===id)||refuse('UNKNOWN','Nothing was removed. One of the things you named was not in the list you saw.'));
   ({secret}=now.answer);messages=now.seen.rows.length;
   plan={version:1,id:key,at:new Date().toISOString(),messages,secret,records:picked.filter(c=>c.record).map(c=>[c.id,c.hash]),words:picked.filter(c=>!c.record).map(c=>c.id)};
   atomic(planFile(root,key),JSON.stringify(plan));
   writeForgotten(root,{...now.seen.ask,id:key});
  },{timeoutMs:LOCK_MS});
  const done=await carryOut(where,plan);
  return answer(where,asked(),{...done,messages,secret});
 },{timeoutMs:LOCK_MS}).catch(error=>{if(error.code==='WRITER_BUSY')refuse('BUSY','Nothing more was removed just now, because Mission Control is busy. Ask again in a minute, with the same yes.');throw error;});
}

// ================================================================ what is told afterwards

const many=(n,one,more=one+'s')=>n+' '+(n===1?one:more),joined=list=>list.length>1?list.slice(0,-1).join(', ')+' and '+list.at(-1):list[0]||'';
function answer(where,request,{already=false,messages=0,records=0,traces:lines=0,kept=[],rows=true,secret=false}){
 const {root}=where,computers=status(where).find(r=>r.id===request.id)?.computers||[],open=computers.filter(c=>c.state!=='done'),old=open.filter(c=>c.state==='old').map(c=>c.computer),coming=open.filter(c=>c.state!=='old').map(c=>c.computer),stays=whatStays(root,request.tools,already||!!messages);
 const sentences=[
  already?'This chat was forgotten already.':messages?'Done. '+many(messages,'saved message')+' of this chat '+(messages===1?'is':'are')+(rows?' gone.':' to go within the next hour, because another program is using the saved chats right now. No search shows them any more.'):'Done. Nothing said in this chat is saved from now on.',
  ...(!already&&records?[many(records,'thing')+' you chose '+(records===1?'is':'are')+' gone for good, with the earlier versions the notebook kept.']:[]),
  ...(!already&&lines?[many(lines,'other place')+' said something from this chat, and '+(lines===1?'does':'do')+' not any more.']:[]),
  ...(kept.length?['Only the name of '+joined(kept.map(k=>'"'+k+'"'))+' is still written down, because something you kept points to it.']:[]),
  ...(coming.length?[joined(coming)+' still '+(coming.length===1?'has':'have')+' to remove '+(coming.length===1?'its':'their')+' own copy. That happens within about an hour, or when the computer is next on.']:[]),
  ...(old.length?['Godspeed is too old on '+joined(old)+' to take part, and can go on saving this chat there. Update it, and it will remove it.']:[]),
  ...stays.map(x=>x.sentence),
  ...(secret?['Something in this chat looked like a password or a key. Change it, because a copy may still exist somewhere.']:[]),
 ];
 return {done:true,...(already?{already}:{}),id:request.id,went:{messages,records,traces:lines},kept,...(rows?{}:{rows_later:true}),computers,stays,secret,sentences};
}

// How far every computer is. Each writes that into prompts/forgotten/done/ after its hourly run. A computer that ran
// well after the request and wrote nothing there runs a version that knows nothing of it.
export function status({root}){
 const read=(...at)=>names(path.join(root,...at),'.json').map(n=>json(path.join(root,...at,n))).filter(x=>x&&field(x.machine));
 const done=new Map(read('prompts','forgotten','done').map(d=>[d.machine,d])),seen=new Map(read('prompts','archive','status').map(s=>[s.machine,s]));
 return readForgotten(root).requests.map(({id,at,by,days=[],tools=[]})=>({id,at:field(at),by:field(by),days,tools,computers:uniq([...seen.keys(),...done.keys()]).sort().map(computer=>{
  const mine=done.get(computer),last=field(seen.get(computer)?.at),waits=mine?.waiting?.find?.(w=>w?.id===id);
  const state=mine?.done?.includes?.(id)?'done':waits?'waiting':!mine&&instant(last)>instant(at)+LATE_MS?'old':'coming';
  return {computer,state,...(waits?{why:field(waits.why)}:{}),seen:last};
 })})).sort((a,b)=>b.at.localeCompare(a.at));
}

// The ledger of the reminders is on this computer only, so it is cleaned on every run. What was broken off is finished,
// and a plan nobody went on with before its request was written is thrown away. And what came from a forgotten chat can
// arrive late: a day log another computer wrote that night, a receipt of its run. So the notebook is gone through once a
// day in the week after this computer heard of a request. Not in the first hours: the computer where the person said yes
// is sending its own changes then, and a record gone there and edited here would have to be decided by the person.
const SETTLE_MS=6*HOUR,DAILY_MS=20*HOUR,WEEK_MS=7*24*HOUR;
export async function clean({root,open,now=Date.now()}){
 const list=readForgotten(root),plans=names(plansIn(root),'.json').filter(n=>n!=='state.json').map(n=>json(path.join(plansIn(root),n))).filter(p=>p?.id);
 for(const p of plans)if(!list.requests.some(r=>r.id===p.id)&&now-Date.parse(p.at)>HOUR)fs.rmSync(planFile(root,p.id),{force:true});
 if(!list.requests.length)return {ledger:false,notebook:false};
 const ledger=await forgetInLedger(root),file=path.join(plansIn(root),'state.json'),mark=hash(JSON.stringify(list.requests)),unfinished=plans.filter(p=>list.requests.some(r=>r.id===p.id));
 if(!fs.existsSync(path.join(root,'notebook')))return {ledger,notebook:false};
 let state=json(file);const write=()=>{fs.mkdirSync(plansIn(root),{recursive:true});atomic(file,JSON.stringify(state));};
 if(state?.mark!==mark){state={mark,heard:now,at:0};write();}
 const since=now-state.heard,late=since>SETTLE_MS&&(!state.at||since<WEEK_MS&&now-state.at>DAILY_MS);
 if(!unfinished.length&&!late)return {ledger,notebook:false};
 return withFileLockAsync(path.join(root,'.godspeed','forgetting.lock'),async()=>{
  const where={root,store:await open()};for(const plan of unfinished.length?unfinished:[null])await carryOut(where,plan);
  if(late){state={...state,at:now};write();}
  return {ledger,notebook:true};
 },{timeoutMs:LOCK_MS});
}
