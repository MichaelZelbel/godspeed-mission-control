import {visibleRows} from './visibility.mjs';
import {hash} from './records/store.mjs';
import {procedure} from './procedures.mjs';
import {deadlineLive,remind} from './deadline-reminders.mjs';
import {watchCommand} from './watch-commands.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {Store} from './records/store.mjs';
import {carriedRoot} from './media-store.mjs';
import {QueryService} from './query.mjs';
import {checkVoice} from './voice-check.mjs';
import {ruleRefusals,describeRefusal,cutRefused,applyFindings,validFindings} from './briefing-cut.mjs';
import {newsWindow,classify,newsPool,freshLinks,ensureAgeLabels,thinCheck,thinReasons,newsLink,THIN_POOL} from './briefing-news.mjs';
import {recipeContext} from './recipe-context.mjs';
import {fileContext} from './context.mjs';
import {waitingSteps} from './waiting-steps.mjs';
import {localPath} from './local-path.mjs';
import {currentHealth,healthSafeReply,unknownHealthColumns,PHONE_VIA} from './health-inputs.mjs';
import {cycleOperation} from './cycle-operations.mjs';
import {finishedWork,finishedLine,plainTitle,nextLineError,hasNextLine,savedActionHeading,readsAsAction,hasListedAction} from './briefing-done.mjs';
import {addonCommand} from './native-personal.mjs';
import {dayOf} from './trackers.mjs';
import {linkFacts,ownerRelationships,newestOnly,fieldList} from './world-facts.mjs';
const {checkPromises,promiseSayings}=createRequire(import.meta.url)('../../tools/promises.js');
const BRIEFING_SOURCE_SELECTORS=Object.freeze({
 notes:({actionSources,previousNotes,dayNotes})=>[...new Map([...actionSources,...previousNotes,...dayNotes].map(note=>[note.id,note])).values()],
 watch_topics:({query,selectedTopics})=>visibleRows(query,'watch_topics').filter(t=>selectedTopics.has(t.id)),
 watch_findings:({context})=>context.watch_findings,
 goals:({context})=>context.goals,
 decisions:({context})=>context.current_decision?[context.current_decision]:[],
 approvals:({context})=>context.waiting_steps,
 work_items:({context})=>context.work,
 deadlines:({context})=>context.deadlines,
 health_observations:({context})=>context.health,
 health_episodes:({context})=>context.episodes,
 medications:({context})=>context.medications,
 watch_observations:({context})=>context.source_receipts,
 job_receipts:({rehearsals})=>rehearsals,
 lead_entries:({contribution})=>contribution?[contribution]:[],
});
export const BRIEFING_SOURCE_TABLES=Object.freeze(Object.keys(BRIEFING_SOURCE_SELECTORS));
// The only job receipts the brief reads: other kinds, such as the spend guard's (#974), are not its source.
const briefRehearsals=rows=>rows.filter(r=>r.kind==='brief-rehearsal').slice(-2);
// What the brief would read out of a table's raw rows: the one place a source table is narrower than the table.
const BRIEFING_RAW_READS={job_receipts:briefRehearsals};
export const briefingReads=(table,rows)=>(BRIEFING_RAW_READS[table]||(all=>all))(rows);
// The day a briefing note belongs to is the day it was asked for (brief_day), which a write that
// commits after local midnight must not move; notes saved before that field have only created_at.
const briefedOn=(note,zone)=>note.source_app==='morning-brief'&&(note.brief_day||(note.created_at&&dayOf(new Date(note.created_at),zone)));
const installationZone=store=>store.get('settings','installation')?.timezone||'UTC';
// The notes that may say whose a trip or appointment of today is (#386): one naming today, or a date
// range holding it, and anything written in the last three days.
const DAY_RANGE=/(\d{4}-\d{2}-\d{2})\s*(?:-|–|to|bis|until)\s*(\d{4}-\d{2}-\d{2})/gi;
const namesDay=(text,today)=>text.includes(today)||[...text.matchAll(DAY_RANGE)].some(([,from,to])=>from<=today&&today<=to);
function notesAboutDay(rows,today,nowMs){
 const recent=note=>{const made=Date.parse(note.created_at);return made<=nowMs&&made>=nowMs-3*86400000;};
 return rows.filter(note=>note.source_app!=='morning-brief'&&!note.is_trashed&&(namesDay(String(note.title||'')+'\n'+String(note.content||'').slice(0,4000),today)||recent(note)))
  .sort((a,b)=>String(b.updated_at||b.created_at||'').localeCompare(String(a.updated_at||a.created_at||''))).slice(0,20);
}

// Today's saved briefing note as the assistant may see it; hidden is true when a note for today
// exists but the person has hidden it, so that nothing is written beside it.
export function savedBriefToday(store,now=new Date()){
 const zone=installationZone(store),today=dayOf(now,zone),query=new QueryService(store);
 const mine=rows=>rows.filter(n=>briefedOn(n,zone)===today).at(-1);
 if(!mine(query.rows('notes')))return {note:null,hidden:false};
 const note=mine(visibleRows(query,'notes'));
 return note?{note,hidden:false}:{note:null,hidden:true};
}

const briefRequests=JSON.parse(fs.readFileSync(new URL('../assistant-files/godspeed-reply/brief-requests.json',import.meta.url),'utf8'));
const BRIEF_REQUESTS=Object.fromEntries(Object.entries(briefRequests.asks).map(([language,asks])=>[language,new Set(asks)]));
const BRIEF_REQUEST_FRAMES=Object.fromEntries(Object.entries(briefRequests.frames).map(([language,frames])=>[language,frames.map(frame=>new RegExp(frame))]));

export function asksForTodaysBrief(text){return Boolean(briefRequestLanguage(text));}

// The language ('en', 'de') of a message that only asks for today's brief, else null.
export function briefRequestLanguage(text){
 if(typeof text!=='string'||[...text].length>80)return null;
 const plain=text.toLowerCase().replaceAll('’',"'").replace(/[^\p{L}\p{N}_\s']/gu,' ').replace(/\s+/g,' ').trim();
 for(const language of Object.keys(BRIEF_REQUESTS)){
  const candidates=new Set([plain]);
  for(const frame of BRIEF_REQUEST_FRAMES[language])for(const candidate of [...candidates])candidates.add(candidate.replace(frame,'').trim());
  if([...candidates].some(candidate=>BRIEF_REQUESTS[language].has(candidate)))return language;
 }
 return null;
}

// No brief saved yet this morning (#1070): the chat says so plainly and offers to make one. It writes
// no brief of its own and saves none; a hidden brief is not "none saved", so it gets no such answer.
const NO_BRIEF_YET={en:'No morning briefing has been saved yet this morning. Would you like me to make one? Just ask me to, and I will.',de:'Heute Morgen wurde noch kein Morgenbriefing gespeichert. Soll ich eines erstellen? Sag einfach Bescheid.'};
export function missingBriefAnswer(store,message){
 const language=briefRequestLanguage(message);
 if(!language)return null;
 const today=savedBriefToday(store);
 return today.hidden||today.note?null:NO_BRIEF_YET[language];
}

// Today's saved briefing when the message only asks for it, else null. Every chat answers such a
// message with this note and asks no AI, so no check of the AI stands in front of it (#1039).
export function savedBriefAnswer(store,message){return asksForTodaysBrief(message)?savedBriefToday(store).note:null;}

function hasVisibleAction(text){
 const lines=text.split('\n'),first=lines.map(savedActionHeading).find(head=>head?.plain);
 return !!first&&readsAsAction(first.body)||hasListedAction(lines);
}

function restoreVisibleAction(text,goalNext){
 const lines=text.split('\n'),headings=lines.map(savedActionHeading);
 const first=headings.findIndex(head=>head?.plain);
 if(hasVisibleAction(text))return null;
 const survivor=headings.findIndex(head=>head&&readsAsAction(head.body));
 const action=survivor<0?goalNext():headings[survivor].line;
 if(!action)return null;
 const insertAt=Math.min(first<0?lines.length:first,survivor<0?lines.length:survivor);
 if(survivor>=0){
  lines.splice(survivor,1);
  if(!lines[survivor]?.trim()&&!lines[survivor-1]?.trim())lines.splice(survivor,1);
 }
 const assembled=[lines.slice(0,insertAt).join('\n').trimEnd(),action,lines.slice(insertAt).join('\n').trimStart()].filter(Boolean).join('\n\n');
 return {text:assembled,addedAction:survivor<0?action:null,moved:survivor<0?null:{from:text.split('\n')[survivor],to:action}};
}

export async function briefing(job,{store,query,provider,now=new Date(),notices}){
 if(job.rehearsal){
  const copy=path.join(store.state,'brief-rehearsals',randomUUID());fs.mkdirSync(copy,{recursive:true,mode:0o700});
  await store.waitForWriter();await store.withLockAsync(()=>{
   // A rehearsal reads records only, so the notebook's pictures and PDFs stay where they are.
   const media=carriedRoot(store);
   fs.cpSync(store.recordsRoot,path.join(copy,path.basename(store.recordsRoot)),{recursive:true,preserveTimestamps:true,filter:source=>source!==media&&!source.startsWith(media+path.sep)});
   // A rehearsal is a copy of the workspace, so the rooms the brief reads come along as they are.
   // 'due' is among them not to read a reminder out of it - a reminder is a record now (#90) and
   // the line below takes its self check from there - but because a file in it that no program can
   // read has no record on purpose and is said as "needs a look" every day until it is fixed: the
   // rehearsal must say the same thing the real brief would.
   for(const name of ['profile','rules','due','coach','journal','world','routines/headache','routines/charm']){const source=path.join(store.root,name);if(fs.existsSync(source))fs.cpSync(source,path.join(copy,name),{recursive:true,preserveTimestamps:true});}
   // file-newer tests only existence and mtime. Reproduce that evidence without
   // copying unrelated deliverables or credential contents into the rehearsal.
   // Which reminders have such a self check is the records' answer (deadline-records.mjs:
   // SELF-CHECK and SELF-CHECK-ARG are self_check and self_check_arg), read under the lock this
   // already holds.
   for(const reminder of store.list('deadlines')){
    if(!reminder.native_slug||String(reminder.self_check||'').trim().toLowerCase()!=='file-newer')continue;
    const value=String(reminder.self_check_arg||'').trim();if(!value)continue;
    const original=localPath(store.root,value),relative=path.relative(store.root,original);
    if(relative.split(path.sep).some(p=>p.startsWith('.')))throw Error('Rehearsal dependency must not use private runtime state');
    if(!fs.existsSync(original))continue;
    const target=localPath(copy,relative),stat=fs.statSync(original);
    if(fs.existsSync(target))continue;
    if(stat.isDirectory())fs.mkdirSync(target,{recursive:true});
    else {fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,'',{mode:0o600});}
    fs.utimesSync(target,stat.atime,stat.mtime);
   }
  });
  const rehearsalStore=new Store(copy,{device:store.device}),rehearsalQuery=new QueryService(rehearsalStore);
  return {...await runBriefing(job,{store:rehearsalStore,query:rehearsalQuery,provider,now,notices,promiseRoot:store.root}),rehearsal_workspace:copy};
 }
 return runBriefing(job,{store,query,provider,now,notices});
}
async function runBriefing(job,{store,query,provider,now,notices,promiseRoot=store.root}){
 if(!provider)throw Error('Connect an assistant before writing a briefing');
 let promises;try{promises=promiseSayings(checkPromises(promiseRoot,{now}));}catch{promises=[{line:'Your promises could not be checked today.',fallback:'Your promises could not be checked today.'}];}
 remind({},{store,query,notices});
 const voiceFile=path.join(store.root,'profile','voice.md'),voice=fs.existsSync(voiceFile)?fs.readFileSync(voiceFile,'utf8'):null;
 // A line Godspeed requires word for word that breaks those same rules is left out and reported (issue #117).
 const leftOut=[];
 const watch=visibleRows(query,'watch_topics').filter(t=>!t.paused&&t.include_in_brief);
 if(watch.length)await procedure({id:job.id+'-sources',kind:'watch',topic_ids:watch.map(t=>t.id)},{store,query,provider});
 const rehearsals=briefRehearsals(visibleRows(query,'job_receipts'));
 const previousNotes=visibleRows(query,'notes').filter(n=>n.source_app==='morning-brief').slice(-3);
 const zone=installationZone(store),today=dayOf(now,zone),dayNotes=notesAboutDay(visibleRows(query,'notes'),today,now.getTime());
 const currentDecision=visibleRows(query,'decisions').filter(d=>dayOf(new Date(d.created_at),zone)===today&&(d.state==null||d.state==='selected')).at(-1)||null;
 const context={goals:visibleRows(query,'goals').filter(g=>['active','adopted'].includes(g.status)),current_decision:currentDecision,waiting_steps:waitingSteps(store,now.toISOString()),work:visibleRows(query,'work_items').slice(-20),deadlines:visibleRows(query,'deadlines').filter(d=>d.status!=='closed'),health:visibleRows(query,'health_observations').filter(h=>Date.parse(h.observed_at)>=Date.now()-7*86400000),episodes:visibleRows(query,'health_episodes').filter(h=>Date.parse(h.onset_at)>=Date.now()-30*86400000),medications:visibleRows(query,'medications').filter(h=>Date.parse(h.taken_at)>=Date.now()-30*86400000),source_receipts:[],previous:previousNotes.map(n=>({id:n.id,title:n.title,content:n.content,created_at:n.created_at,verification_id:n.verification_id,delivery_verification_id:n.delivery_verification_id})),rehearsals:rehearsals.map(r=>({id:r.id,state:r.state,error:r.error,result:r.result,finished_at:r.finished_at}))};
 const health=currentHealth(query,{now:now.getTime()});context.health=health.observations;context.health_freshness=health;
 const unknownColumns=unknownHealthColumns(health);
 const unknownSources=column=>health.observations.filter(row=>row.via===PHONE_VIA&&row.observed_on===column.date&&(row.metric===column.column||column.data_until&&row.data_until===column.data_until)).map(row=>String(row.id));
 const summaryLine=column=>'On '+column.date+', '+column.column+' was '+column.value+' so far'+(column.data_until?'; phone data stopped at '+column.data_until:'')+'.';
 const weekLine=columns=>{const days=new Set(columns.map(column=>column.date)).size;return days?'This week has '+days+' unknown phone-health '+(days===1?'day.':'days.'):'';};
 const unknownSummaries=unknownColumns.map(column=>({date:column.date,line:summaryLine(column),source_ids:unknownSources(column)}));
 const healthSummaryLines=unknownSummaries.map(summary=>summary.line),unknownWeekLine=weekLine(unknownSummaries);
 context.episodes=context.episodes.filter(row=>Date.parse(row.onset_at)<=Date.now());context.medications=context.medications.filter(row=>Date.parse(row.taken_at)<=Date.now());
 // News is what came out since search_start, two days back plus the mornings without a brief; an
 // older item only when no earlier brief could have told it, with its date (#387).
 const span=newsWindow({previousBriefs:query.rows('notes').map(n=>({day:briefedOn(n,zone),created_at:n.created_at})).filter(b=>b.day),today});
 const aged=(row,c)=>c.state==='older'?{...row,age_label:c.age_label,published:c.published}:row;
 // The brief's one finding, and the latest evidence of the selected feeds and of that finding, not
 // every repeat of every source collected by other workflows.
 const readNews=extraTopics=>{
  const observations=visibleRows(query,'watch_observations'),byId=new Map(observations.map(o=>[o.id,o]));
  const findings=JSON.parse(watchCommand({store,query},['queue']).result).map(f=>({row:{...f,found_at:f.created_at},...classify({published:byId.get(f.source_observation_id)?.comparison?.published,found_at:f.created_at},span,today,zone)}));
  const told=findings.filter(f=>f.state!=='stale').slice(0,1),chosen=told.map(f=>aged(f.row,f));
  const selected=new Set([...watch.map(t=>t.id),...chosen.map(f=>f.topic_id),...extraTopics]),latest=new Map();
  for(const source of observations.filter(o=>selected.has(o.topic_id)&&Date.parse(o.observed_at)<=Date.now()).sort((a,b)=>a.observed_at.localeCompare(b.observed_at)))latest.set(JSON.stringify([source.topic_id,source.url]),source);
  const receipts=[...latest.values()].map(o=>({row:o,...classify({published:o.comparison?.published,found_at:o.observed_at},span,today,zone)}));
  // The pool counts the findings the writer gets, and the stale ones it was spared.
  const items={findings:[...told,...findings.filter(f=>f.state==='stale')].map(f=>({link:f.row.link,state:f.state})),receipts:receipts.map(r=>({url:r.row.url,changed:r.row.changed,state:r.state}))};
  return {selected,findings:chosen,receipts:receipts.filter(r=>r.state!=='stale').map(r=>aged(r.row,r)),pool:newsPool({window:span,topics:watch,runs:visibleRows(query,'watch_runs'),observations,...items}),links:freshLinks(items)};
 };
 let news=readNews([]);
 // A partly read or thin pool reads the owner's other watch topics, and retries the failed brief
 // sources once, before anything is written. A failure there costs that part, not the morning.
 if(news.pool.status==='partial'||news.pool.fresh<THIN_POOL){
  const before=news,reason=[...(before.pool.status==='partial'?['partial']:[]),...(before.pool.fresh<THIN_POOL?['thin']:[])];
  const briefIds=new Set(watch.map(t=>t.id)),topicsRead=[...before.pool.topics.filter(t=>t.status==='partial').map(t=>t.id),...visibleRows(query,'watch_topics').filter(t=>!t.paused&&!briefIds.has(t.id)).map(t=>t.id)];
  const added=new Set();let error=null;
  if(topicsRead.length){
   const started=new Date().toISOString();
   try{await procedure({id:job.id+'-wider-sources',kind:'watch',topic_ids:topicsRead,force_sources:true},{store,query,provider});}catch(e){error=e.message;}
   for(const o of visibleRows(query,'watch_observations'))if(topicsRead.includes(o.topic_id)&&!briefIds.has(o.topic_id)&&String(o.observed_at)>=started&&o.status>=200&&o.status<300)added.add(o.topic_id);
  }
  news=readNews([...added]);
  news.pool.widened={reason,topics_read:topicsRead,added:news.pool.fresh-before.pool.fresh,added_links:news.links.filter(link=>!before.links.includes(link)),...(error?{error}:{})};
 }
 context.watch_findings=news.findings;context.source_receipts=news.receipts;context.news_pool=news.pool;
 const selectedTopics=news.selected;

 let contribution=visibleRows(query,'lead_entries').filter(e=>e.status==='ready'&&e.note_id&&e.content).sort((a,b)=>String(b.delivery_day).localeCompare(String(a.delivery_day))).find(e=>visibleRows(query,'notes').some(n=>n.id===e.note_id&&n.content===e.content));
 if(contribution){const refusals=ruleRefusals(contribution.content+'\n/dashboard/notes/'+encodeURIComponent(contribution.note_id),voice);if(refusals.length){leftOut.push({name:'the checked contribution',line:contribution.title||contribution.id,refusals});contribution=null;}}
 context.contribution=contribution?{id:contribution.id,note_id:contribution.note_id,title:contribution.title,content:contribution.content,link:'/dashboard/notes/'+encodeURIComponent(contribution.note_id),state:'draft',source_ids:contribution.evidence?.map(e=>e.source_id)||[]}:null;
 const actionSources=[],actionArtifacts=[];
 if(contribution){const source=visibleRows(query,'notes').find(n=>n.id===contribution.note_id);actionSources.push(source);actionArtifacts.push({kind:'review-checked-contribution',record_id:contribution.id,title:contribution.title,goal:context.goals.find(g=>g.id===contribution.goal_id)?.title||null,link:context.contribution.link,next_step:'Review this exact checked draft and decide whether to use it. It has not been sent or published.'});}
 for(const item of context.work.filter(w=>w.state==='awaiting_approval'&&w.draft_id)){
  const source=visibleRows(query,'notes').find(n=>n.id===item.draft_id);if(!source)continue;
  actionSources.push(source);actionArtifacts.push({kind:'review-prepared-work',record_id:item.id,title:item.title,goal:context.goals.find(g=>g.id===item.goal_id)?.title||null,link:'/dashboard/notes/'+encodeURIComponent(source.id),content:source.content,source_hash:source._hash,next_step:'Read the exact prepared change before deciding whether to allow it. Permission has not been granted.'});
 }
 context.action_artifacts=actionArtifacts;
 // The work finished and checked since the last briefing, named by its title (#377): the program
 // puts this line in the note itself, so a draft that tells the work in its own words still names it.
 context.done_line=finishedLine(finishedWork(context.work,{previous:previousNotes.at(-1)||null,today,dayOf:value=>dayOf(value,zone)}));
 if(context.done_line){const refusals=ruleRefusals(context.done_line,voice);if(refusals.length){leftOut.push({name:'the finished work line',line:context.done_line,refusals});context.done_line=null;}}
 // Her cycle heads-up (D-321 step 4): one line, only on the day two days before the forecast window
 // and only when she switched it on; null otherwise. The brief carries it word for word.
 try{context.cycle_heads_up=cycleOperation({store,query},{action:'brief'}).line||null;}catch{context.cycle_heads_up=null;}
 if(context.cycle_heads_up){const refusals=ruleRefusals(context.cycle_heads_up,voice);if(refusals.length){leftOut.push({name:'the cycle heads-up line',line:context.cycle_heads_up,refusals});context.cycle_heads_up=null;}}
 // The Charm Challenge line, written by the add-on itself. A rehearsal never settles a finish into the record (--no-write).
 try{context.charm_line=String(JSON.parse(addonCommand(store,{addon:'charm',args:job.rehearsal?['brief','--no-write']:['brief']}).result).reply||'').trim()||null;}catch{context.charm_line=null;}
 if(context.charm_line){const refusals=ruleRefusals(context.charm_line,voice);if(refusals.length){leftOut.push({name:'the Charm Challenge line',line:context.charm_line,refusals});context.charm_line=null;}}
 for(const out of leftOut){const id='repair-brief-line-'+hash([out.name,out.line]),old=store.get('work_items',id);if(old&&old.state!=='verified')continue;store.save('work_items',{id,kind:'repair',title:'The morning briefing left out '+out.name+', because it breaks your writing rules',state:'needs_review',job_id:job.id,line_name:out.name,line:out.line,refusals:out.refusals,error:out.refusals.map(describeRefusal).join('; '),check:'The line passes the writing rules in profile/voice.md, or the rule is changed',allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3});}
 context.workflow=recipeContext(store,'morning-note');
 context.workspace_sources=fileContext(store,20000,{exclude:['work']});
 context.day_notes=dayNotes.map(n=>({id:n.id,title:n.title,content:String(n.content||'').slice(0,2000),created_at:n.created_at,updated_at:n.updated_at}));
 // Who is around the owner, and what is dated to hold today about them, so that an event in the
 // owner's calendar is not read as the owner's own trip when a note or fact names someone else (#386).
 // Failing to read it costs this part, not the morning.
 const peopleAround=()=>{try{return query.withSnapshot(()=>{
  const own=visibleRows(query,'profile_facts').filter(r=>!r.removed_at&&!r.deleted_at),facts=newestOnly([...own,...linkFacts(query)],fieldList(store.root),today);
  const names=new Map(visibleRows(query,'contacts').map(c=>[c.id,c.name])),holds=f=>(!f.valid_from||f.valid_from<=today)&&(!f.valid_to||f.valid_to>today);
  return {relationships:ownerRelationships(query,facts,today).current,facts:facts.filter(f=>(f.valid_from||f.valid_to)&&holds(f)).slice(0,40).map(f=>({id:String(f.id),subject:f.subject_type==='self'?'you':f.subject_name||names.get(f.subject_id||f.contact_id)||null,attribute:f.attribute,value:f.value,valid_from:f.valid_from||null,valid_to:f.valid_to||null,evidence:f.evidence_quote||null}))};
 });}catch{return {relationships:[],facts:[],unavailable:true};}};
 context.people=peopleAround();
 const sourceRefs=Object.fromEntries(Object.entries(BRIEFING_SOURCE_SELECTORS).map(([table,select])=>[table,select({actionSources,previousNotes,dayNotes,context,contribution,query,rehearsals,selectedTopics})]));
 const ids=rows=>rows.map(r=>r.id).sort();
 const approvalContract='Approval requests may come only from current_decision and waiting_steps. Reproduce only the live proposals those records name; never use historical, answered, rejected, expired or cancelled approval material. ';
 const checkCurrentSources=()=>query.withSnapshot(()=>{
  for(const [type,selected] of Object.entries(sourceRefs)){const current=new Map(visibleRows(query,type).map(r=>[r.id,r]));if(selected.some(r=>current.get(r.id)?._hash!==r._hash))throw Error('Briefing sources changed during judgment; retain its checks and prepare a new draft');}
  if(hash(ids(context.goals))!==hash(ids(visibleRows(query,'goals').filter(g=>['active','adopted'].includes(g.status))))||hash(ids(context.deadlines))!==hash(ids(visibleRows(query,'deadlines').filter(d=>d.status!=='closed')))||hash(context.health_freshness)!==hash(currentHealth(query,{now:now.getTime()}))||hash(context.workspace_sources)!==hash(fileContext(store,20000,{exclude:['work']}))||hash(context.workflow)!==hash(recipeContext(store,'morning-note'))||hash(context.people)!==hash(peopleAround()))throw Error('Briefing sources changed during judgment; retain its checks and prepare a new draft');
 });
 const writerContract='Write only the short useful morning note from these actual sources. Use concise everyday language and the configured voice, without em dashes, headings or machinery chatter. health_freshness.days is authoritative for daily health totals. A column whose state is settled (a manual value or the Food tracker totals) is known and may be used. Include one factual health sentence using only fresh recorded inputs, or honestly say fresh observations are missing. Explain the useful next action and the goal it serves in everyday words. Put the one concrete thing to do today on a line of its own that starts with "Next:" and then what to do, opening with the action itself (for example "Next: buy 12 litres of bottled water.", "Next: walk 20 minutes after lunch." or "Next: email the landlord about the lease."). User decisions must refer to an actual action_artifacts item with its exact link and reviewed content; an unprepared work item or a goal is not a finished proposal to approve. When contribution is present, make reviewing that checked contribution the main user action; include its complete copy-ready content unchanged and exactly its usable notebook link. Do not confuse that choice with approval for a different unprepared workflow. It is a draft awaiting the user’s choice, not a posted result. When no prepared artifact needs a decision, do not invent an approval request. Retain uncertainty. Do not repeat unchanged prior advice or claim a draft caused real-world progress. No unsupported figures, invented links, medical diagnosis or requests for self-management. When cycle_heads_up is a line, put it in word for word as one line of its own, and say nothing else about the cycle. When done_line is a line, the program puts it in the note itself: do not repeat it or rename that work. When charm_line is a line, put it in word for word as one line of its own, and say nothing else about the Charm Challenge. An event in the owner’s calendar, a booking or a trip is not proof that the owner is the one who goes: the calendar’s organizer is the calendar’s owner. Before any sentence about the owner’s own day (travel, an appointment, an absence), compare it with day_notes and people. When the event, a note or a fact names someone else, say whose it is. When it is unclear, leave it out. When the owner’s own event overlaps a trip attributed to them, treat that as doubt about the trip, never as a reason to propose moving the event. News is what came out since news_pool.search_start; when a watch_findings or source_receipts item has age_label, say how old it is, in the note’s language.';
 context.approval_contract=approvalContract;
 // The same words may open a later day's briefing; within one day they are a repeat (#195).
 const savedToday=visibleRows(query,'notes').filter(n=>briefedOn(n,zone)===today);
 const codeGate=text=>{const errors=[];if(typeof text!=='string'||!text.trim())errors.push('Briefing produced no text');else{if(context.cycle_heads_up&&!text.split(/\r?\n/).some(line=>line.trim()===context.cycle_heads_up))errors.push('Include the cycle heads-up line word for word, as one line of its own');if(context.charm_line&&!text.split(/\r?\n/).some(line=>line.trim()===context.charm_line))errors.push('Include the Charm Challenge line word for word, as one line of its own');if(context.done_line&&!text.split(/\r?\n/).some(line=>line.trim()===context.done_line))errors.push('Include the finished work line word for word, as one line of its own');if(text.includes('\u2014'))errors.push('Use the configured plain writing style');if(context.contribution&&(!text.includes(context.contribution.content)||!text.includes(context.contribution.link)))errors.push('Include the complete checked contribution and its usable link');if(voice){const checked=checkVoice(text,voice);if(checked.configured&&!checked.passed)errors.push('Configured voice check failed: '+checked.hits.map(h=>h.value).join(', '));}if(savedToday.some(n=>n.content.trim()===text.trim()))errors.push('The same note was already saved today; do not repeat it');}return errors;};
 const text=(value,max=500)=>typeof value==='string'&&value.trim()&&value.length<=max&&!/[\r\n\u0000-\u001f]/.test(value)?value.trim():null;
 const goalsWorkedFirst=(excluded=()=>false)=>{
  const workedOn=new Set(context.work.filter(row=>row.state==='verified'&&row.kind!=='repair'&&row.goal_id!=null&&!excluded(row)).map(row=>row.goal_id));
  return [...context.goals].sort((a,b)=>Number(workedOn.has(b.id))-Number(workedOn.has(a.id)));
 };
 // Every fallback names an active goal by its record title alone, which no refused sentence can make unsupported (#1104).
 const goalSentence=title=>'One of your saved goals is '+title+'.';
 const goalLine=()=>{const row=goalsWorkedFirst().find(r=>text(r.title));return row?goalSentence(text(row.title)):null;};
 // The one action a fallback can always offer for a saved goal; the first-day brief is judged on having a concrete next action.
 const goalNext=()=>{const row=goalsWorkedFirst().find(r=>text(r.title));return row?'Next: Ask Godspeed to work on '+text(row.title)+' and show you one concrete result today.':null;};
 const passes=(head,line)=>line&&!codeGate([head,line].join('\n\n')).length&&!ruleRefusals(line,voice).length?line:null;
 const factualFallback=rejectedIds=>{
  const parts=[],excluded=row=>row?.id!=null&&rejectedIds.has(String(row.id));
  const add=line=>{if(!line)return false;const candidate=[...parts,line].join('\n\n');if(codeGate(candidate).some(error=>!error.startsWith('Include ')))return false;parts.push(line);return true;};
  const addFirst=(rows,line)=>rows.some(row=>add(line(row)));
  add('Your full morning briefing for '+today+' could not be written today, because the checks refused what was drafted. A repair item has been opened for it.');
  const contribution=context.contribution;
  if(contribution&&([contribution.id,contribution.note_id,...contribution.source_ids].some(id=>id!=null&&rejectedIds.has(String(id)))))context.contribution=null;
  const required=[context.done_line,context.cycle_heads_up,context.charm_line].filter(Boolean);
  // A goal line states only the record's own title, which no refused draft sentence can make unsupported, so a rejected id never drops it (#1105).
  const goals=goalsWorkedFirst(excluded);
  const goal=goals.find(row=>text(row.title)),anyGoal=goals.length>0;
  addFirst(goals,row=>text(row.title)?goalSentence(text(row.title)):null);
  const verified=context.work.filter(row=>row.state==='verified'&&row.kind!=='repair'&&!excluded(row)).sort((a,b)=>String(b.verification?.at||b.updated_at||'').localeCompare(String(a.verification?.at||a.updated_at||'')));
  // Work the daily round filed in the work register reaches the notebook as a legacy row with its
  // fields as written, WHAT for its title (9 November 2026: a first day's verified playbook went
  // unnamed, so the fallback said nothing of the work that was done).
  const workTitle=row=>plainTitle(text(row.title))||plainTitle(text(row.legacy_fields?.WHAT));
  const done=verified.find(workTitle);
  if(context.done_line)add(context.done_line);else addFirst(verified,row=>{const title=workTitle(row);return title?'Godspeed has verified this work: '+title+(/[.?!]$/.test(title)?'':'.'):null;});
  const due=context.deadlines.filter(row=>!excluded(row)&&deadlineLive(row,now.getTime())&&row.due_at&&Number.isFinite(Date.parse(row.due_at))&&Date.parse(row.due_at)>=now.getTime()).sort((a,b)=>Date.parse(a.due_at)-Date.parse(b.due_at));
  addFirst(due,row=>{const on=row.native_file?String(row.due_at).slice(0,10):dayOf(new Date(row.due_at),row.timezone||zone);return text(row.title)?'A dated obligation is '+text(row.title)+', due '+on+'.':null;});
  const keptSummaries=unknownSummaries.filter(summary=>!summary.source_ids.some(id=>rejectedIds.has(id)));
  const unknownAdded=[...keptSummaries.map(summary=>summary.line),weekLine(keptSummaries)].filter(Boolean).filter(line=>add(line)).length>0;
  const observedAt=row=>row.date_precision==='day'&&row.observed_on?String(row.observed_on)+'T00:00:00Z':row.observed_at||row.created_at||'';
  const settled=row=>row.via!==PHONE_VIA||context.health_freshness?.days?.find(day=>day.date===row.observed_on)?.columns?.[row.metric]?.state==='complete';
  const healthAdded=addFirst(context.health.filter(row=>!excluded(row)&&settled(row)).sort((a,b)=>String(observedAt(b)).localeCompare(String(observedAt(a)))),row=>{const metric=text(row.metric,60),value=row.value;return metric&&(typeof value==='number'||typeof value==='string'&&text(value,30))?'A recorded health observation is '+metric+': '+value+'.':null;})||unknownAdded;
  if(!healthAdded&&!context.health.some(row=>!excluded(row)))add('There are no fresh health observations to report.');
  const action=context.contribution
   ?add('Next: Review this checked draft before deciding. It has not been sent.')||add('Next: Review this unsent draft.')
   :done&&add('Next: review the work Godspeed verified and say what it should do with it.')||add(goal?'Next: Ask Godspeed to work on '+text(goal.title)+' and show you one concrete result today.':anyGoal?'Next: Ask Godspeed to complete one goal step.':'Next: Tell Godspeed one goal to work on today, then ask it for the first concrete step.')||add(anyGoal?'Next: Ask Godspeed to complete one goal step.':'Next: Tell Godspeed one goal.')||add(anyGoal?'Next: Work on one goal step today.':'Next: Name one goal today.')||add(anyGoal?'Next: Do one goal step.':'Next: Name one goal.');
  for(const line of required)add(line);
  if(context.contribution){add(context.contribution.content);add(context.contribution.link);}
  const result=parts.join('\n\n');
  if(!action||codeGate(result).length||ruleRefusals(result,voice).length)throw Error('Could not make a checked factual fallback from the available sources');
  return result;
 };
 // The note that says the full brief could not be written. It carries the lines the program writes
 // and checks word for word, and the checked contribution only when no review left its sources in
 // doubt; it states nothing else from the sources. null when every wording breaks a rule.
 const honestNote=(unidentified,rejectedIds)=>{
  if(unidentified)context.contribution=null;
  const c=context.contribution,own=[context.done_line,context.cycle_heads_up,context.charm_line,...(c?[c.content,c.link]:[])].filter(Boolean);
  // A malformed review cannot safely tell us which drafted claims to retain. A current goal and a
  // live deadline still support an imperative, not a claim: open the dated obligation and choose
  // its first step. This leaves every refused sentence out while the person still gets somewhere
  // concrete to begin (#656).
  const clean=value=>typeof value==='string'&&value.trim()&&value.length<=500&&!/[\r\n\u0000-\u001f]/.test(value)?value.trim():null;
  const goal=context.goals.find(row=>clean(row.title));
  const due=context.deadlines.filter(row=>!rejectedIds.has(String(row.id))&&deadlineLive(row,now.getTime())&&row.due_at&&Number.isFinite(Date.parse(row.due_at))&&Date.parse(row.due_at)>=now.getTime()&&clean(row.title)).sort((a,b)=>Date.parse(a.due_at)-Date.parse(b.due_at))[0];
  const next=goal&&due?'Next: open '+clean(due.title)+' and choose the first step to finish before '+(due.native_file?String(due.due_at).slice(0,10):dayOf(new Date(due.due_at),due.timezone||zone))+'.':null;
  for(const opening of ['Your full morning briefing for '+today+' could not be written today, because the checks refused what was drafted. A repair item has been opened for it.','The full note for '+today+' could not be written. A repair item is open.']){
   const action=passes(opening,next)||passes(opening,goalNext());
   const goalPart=passes(opening,goalLine());
   const text=[opening,...(goalPart?[goalPart]:[]),...own,...(action?[action]:[])].join('\n\n');
   if(!codeGate(text).length&&!ruleRefusals(text,voice).length)return text;
  }
  return null;
 };
 // The Charm Challenge line is the person's own count, written by the add-on and checked word for word
 // by the gate above. Without this the plain-words check, with a real model, failed every brief while a
 // challenge ran, calling the line unexplained jargon (walk-through, 26 October 2026).
 const ownLines=context.charm_line?' The line "'+context.charm_line+'" is the person\'s own Charm Challenge count: they started it themselves, the program writes it and checks it word for word. Never fail the draft because of that line; judge the rest of the note.':'';
 const doneNote=context.done_line?' The line "'+context.done_line+'" is written by the program from the work records whose recorded check passed (work); never fail the draft because of that line.':'';
 // Which sentences failed, so that repair touches only those (#387).
 const findingsRule=' When a sentence fails, also return findings:[{sentence,problem,reason}] with sentence copied exactly from the draft; problem is "core-unsupported" when the item’s main fact (its subject, decision or number) has no support in the sources, else "wording" (an invented detail, tone or phrasing).';
 class VerificationReceiptError extends Error {}
 const verify=async(text,check,reviews)=>{const freshness=' health_freshness.days is authoritative. Code rendered every unknown phone column as “so far” with its stopped time. A settled manual or Food-tracker column is known and may be used.';const raw=await provider({kind:'brief-verification',check,context:{sources:context,draft:text},contract:(check==='source-facts'?'Check this exact draft against its actual dated sources and previous notes. Return JSON {passed:boolean,reason:string,rejection_scope:"source-claims"|"non-source",rejected_source_ids:string[]}. If source claims are rejected, set rejection_scope to "source-claims" and list every exact source record id. If the failure is about missing content, clarity, usefulness, or another non-source condition, set rejection_scope to "non-source" and rejected_source_ids to []. Fail unsupported claims, stale health, invented outcomes, absent health sentence and unchanged advice. Read the underlying records, not only a collected summary. Fail a sentence that says the owner (you) travels, attends or is away when the event’s own description, a day_notes note or a people fact names someone else, even when a collected summary says "with" the owner. List those record ids. Do not rewrite or send.':'Independently read this as a tired person seeing none of the work. Check clear meaning, usefulness, actual reachable decision artifacts, one current health sentence, no jargon or internal codes, and no repeated unanswered advice. Return JSON {passed:boolean,reason:string,rejection_scope:"source-claims"|"non-source",rejected_source_ids:string[]}. Use "source-claims" and exact source ids only when rejecting claims from saved records; use "non-source" and [] for every other failure. Do not rewrite or send.')+findingsRule+freshness+ownLines+doneNote});
  let verdict;try{verdict=typeof raw==='string'?JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g,'')):raw;}catch{verdict={passed:false,reason:'Briefing check returned no valid verdict'};}if(!verdict||typeof verdict!=='object')verdict={passed:false,reason:'Briefing check returned no verdict'};
  const review={verdict,check,draft:text};
  reviews.push(review);
  try{review.receipt=await store.saveAsync('job_receipts',{kind:check==='source-facts'?'brief-verification':'brief-delivery-verification',check,job_id:job.id,state:verdict.passed===true?'verified':'failed',source_hash:hash(context),draft_hash:hash(text),verdict,finished_at:new Date().toISOString()});}catch(error){throw new VerificationReceiptError(error.message,{cause:error});}
 };
 const verifyBrief=async(text,reviews=[])=>{
  for(const name of ['source-facts','plain-words-and-delivery'])await verify(text,name,reviews);
  return reviews;
 };
 let draft,modelDraft,check,deliveryCheck,feedback=[],cutReceipt=null,fallback=null;const allReasons=[],rejectedIds=new Set(),invalidReviews=[];
 const knownIds=new Set([...Object.values(sourceRefs).flat(),...context.action_artifacts.map(artifact=>({id:artifact.record_id})),...context.people.facts.map(f=>({id:f.id})),...(context.contribution?[{id:context.contribution.id},{id:context.contribution.note_id},...context.contribution.source_ids.map(id=>({id}))]:[])].filter(row=>row?.id!=null).map(row=>String(row.id)));
 const collectRejections=review=>{
  if(review.verdict.passed===true)return;
  const {rejection_scope:scope,rejected_source_ids:ids=[]}=review.verdict;
  if(!['source-claims','non-source'].includes(scope)||!Array.isArray(ids)||(scope==='source-claims'&&!ids.length)||(scope==='non-source'&&ids.length)){invalidReviews.push({check:review.check,reason:review.verdict.reason||'No accepted evidence'});return;}
  for(const id of ids){if(knownIds.has(String(id)))rejectedIds.add(String(id));else invalidReviews.push({check:review.check,reason:'Unknown source id '+String(id)});}
 };
 const failureReasons=reviews=>reviews.filter(r=>r.verdict.passed!==true).flatMap(r=>[r.verdict.reason||'No accepted evidence',...(validFindings(r.verdict.findings,r.draft)?r.verdict.findings.map(f=>'Flagged sentence "'+f.sentence+'" ('+f.problem+'): '+String(f.reason||'')):[])]);
 // The lines Godspeed requires word for word, and the text with any of them a cut lost put back.
 // The finished work line goes first in the model's note, once (#377).
 const doneFirst=text=>!text||!context.done_line||text.split(/\r?\n/).some(line=>line.trim()===context.done_line)?text:context.done_line+'\n\n'+text;
 // The writer is asked for a "Next:" line but a free model sometimes puts its step under another heading, and the first-day brief is judged on a concrete next action. A missing line is supplied here, before the checks, so their receipts hash the final text. It is never a gate: an existing line is kept whatever its verb (#449) and a refused line leaves the note as written.
 const withNext=text=>{
  if(!text||hasNextLine(text))return text;
  const assembled=restoreVisibleAction(text,goalNext);
  return assembled&&!codeGate(assembled.text).length?assembled.text:text;
 };
 const requiredLines=()=>[...healthSummaryLines,unknownWeekLine,context.done_line,context.cycle_heads_up,context.charm_line].filter(Boolean);
 const protectedLines=()=>{const c=context.contribution;return [...requiredLines(),...(c?[...c.content.split(/\r?\n/),c.link]:[])];};
 const restoreRequired=text=>{const c=context.contribution,missing=[...requiredLines().filter(line=>!text.split(/\r?\n/).some(l=>l.trim()===line)),...(c&&!text.includes(c.content)?[c.content]:[]),...(c&&!text.includes(c.link)?[c.link]:[])];return {text:missing.length?text.trimEnd()+'\n\n'+missing.join('\n\n'):text,missing};};
 const ownLinesOf=text=>text.split(/\r?\n/).filter(l=>l.trim()&&!protectedLines().some(p=>p.trim()===l.trim()));
 // Repair of the sentences the checks flagged on the rewritten draft (#387): a wording finding
 // rewrites or drops that sentence, a core-unsupported one cuts its item. The repaired text is
 // checked again. If the final drop costs the brief its action, only a checked replacement can
 // go back in. When repair cannot save the brief, the factual fallback takes over.
 const repairFlagged=async(text,findings,voiceCut)=>{
  const changes=(voiceCut?.cut??[]).map(c=>({action:'cut-rule',sentence:c.sentence,refusals:c.refusals})),reasons=[],requiredReviews=[];
  const rewriteWithModel=async(sentence,item,reason)=>{
   const raw=await provider({kind:'brief-sentence-repair',context:{sources:context,draft:text,item,sentence,reason},contract:'Rewrite only this one sentence so it says only what the sources support, in the same language and voice. Keep the item’s subject and the decision or fact it carries. Add no link, number or name the sentence and sources do not already have. Return JSON {sentence:string}; an empty string when no supported version exists.'});
   try{const value=typeof raw==='string'?JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g,'')):raw;const replacement=typeof value?.sentence==='string'?value.sentence.trim():'';
    return replacement&&savedActionHeading(sentence)?.body&&!savedActionHeading(replacement)?'Next: '+replacement:replacement;}catch{return '';}
  };
  const settle=async(source,list,rewrite,finalDrop=false)=>{
   const protectedText=protectedLines();
   const applied=await applyFindings(source,list,{protectedLines:protectedText,voice,rewrite,finalDrop});
   changes.push(...applied.changes);
   const lines=applied.text.split('\n');
   const cleaned=finalDrop?lines.filter((line,i)=>{
    const heading=savedActionHeading(line);
    if(!heading||heading.body||protectedText.includes(line.trim()))return true;
    const following=lines.slice(i+1).find(next=>next.trim());
    return /^(?:\d+[.)]|[-*\u2022])\s/.test(following?.trim()||'');
   }).join('\n'):applied.text;
   const cut=cutRefused(cleaned,voice,protectedText);
   changes.push(...cut.cut.map(c=>({action:'cut-rule',sentence:c.sentence,refusals:c.refusals})));
   const restored=restoreRequired(cut.text).text,errors=codeGate(restored);
   if(errors.length)throw Error('The repaired note fails its checks: '+errors.join('; '));
   if(!ownLinesOf(restored).length)throw Error('Nothing of the note is left after repair');
   return restored;
  };
  const save=fields=>store.saveAsync('job_receipts',{kind:'brief-repair',job_id:job.id,source_hash:hash(context),changes,draft_hash:hash(text),finished_at:new Date().toISOString(),...fields});
  let recoveryError,requiredRecheck=false;
  try{
   const repaired=voiceCut?.text??await settle(text,findings,rewriteWithModel);
   if(!voiceCut){requiredRecheck=true;await verifyBrief(repaired,requiredReviews);requiredRecheck=false;}
   const failing=requiredReviews.filter(r=>r.verdict.passed!==true);
   if(!voiceCut&&!failing.length&&hasVisibleAction(repaired)){
    const [facts,reader]=requiredReviews,receipt=await save({state:'verified',repaired_hash:hash(repaired)});
    return {text:repaired,check:facts.receipt,deliveryCheck:reader.receipt,receipt};
   }
   reasons.push(...failureReasons(requiredReviews));allReasons.push(...reasons);
   if(!failing.every(r=>validFindings(r.verdict.findings,repaired))){failing.forEach(collectRejections);await save({state:'failed',repaired_hash:hash(repaired),recheck_reasons:reasons,error:'The recheck failed without naming its sentences'});return null;}
   const recheckFindings=failing.flatMap(r=>r.verdict.findings);
   const stillRefused=(body,list)=>list.some(({sentence})=>body.includes(sentence));
   const drop=async(source,list,otherFindings=[])=>{
    const settled=await settle(source,list,async()=>'',true);
    if(stillRefused(settled,[...recheckFindings,...list,...otherFindings]))throw Error('The repaired note still contains refused text');
    return settled;
   };
   let finalText=failing.length?await drop(repaired,recheckFindings):repaired;
   let recovery;
   const assembled=restoreVisibleAction(finalText,goalNext);
   const usable=assembled&&(!assembled.addedAction||!ruleRefusals(assembled.addedAction,voice).length)&&!codeGate(assembled.text).length&&!stillRefused(assembled.text,recheckFindings);
   if(usable){
    const {text:candidate,addedAction,moved}=assembled,reviews=[];
    try{
     await verifyBrief(candidate,reviews);
     if(reviews.every(review=>review.verdict.passed===true)){
      const [candidateFacts,candidateDelivery]=reviews;
      recovery={check:candidateFacts.receipt,deliveryCheck:candidateDelivery.receipt};
      finalText=candidate;
     }
    }catch(cause){
     recoveryError=cause instanceof VerificationReceiptError?'Could not save an action recovery check receipt.':'An action recovery check did not complete.';
    }
    const retainedFindings=new Map();
    const recoveryFindings=[];
    let unlocated=false;
    for(const review of reviews){
     if(review.verdict.passed===true)continue;
     const findings=review.verdict.findings;
     const refused=failureReasons([review]);
     reasons.push(...refused);allReasons.push(...refused);
     const located=validFindings(findings,candidate);
     if(located)recoveryFindings.push(...findings);
     const disputed=located?findings.filter(f=>!addedAction?.includes(f.sentence)||finalText.includes(f.sentence)).map(f=>{
      if(!moved||!moved.to.includes(f.sentence)||moved.from.includes(f.sentence))return f;
      const body=savedActionHeading(moved.to).body;
      const start=moved.to.indexOf(body),end=moved.to.indexOf(f.sentence)+f.sentence.length;
      const originalBody=moved.from.indexOf(body);
      const originalEnd=originalBody+end-start;
      const sentence=originalBody>=0&&end>start&&end<moved.to.length?moved.from.slice(0,originalEnd):moved.from;
      return {...f,sentence};
     }):[];
     collectRejections(review);
     if(located&&!disputed.length&&review.verdict.rejection_scope==='non-source')continue;
     if(!located||!validFindings(disputed,finalText)){
      const message='The '+review.check+' action recovery check failed without naming its sentences';
      reasons.push(message);allReasons.push(message);
      unlocated=true;continue;
     }
     for(const finding of disputed)if(!retainedFindings.has(finding.sentence)||finding.problem==='core-unsupported')retainedFindings.set(finding.sentence,finding);
    }
    if(unlocated)throw Error('The action recovery check failed without naming its sentences');
    if(retainedFindings.size){
     finalText=await drop(finalText,[...retainedFindings.values()],recoveryFindings);
     if(moved&&!hasVisibleAction(finalText)){
      const replacement=restoreVisibleAction(finalText,goalNext);
      if(!replacement||codeGate(replacement.text).length||stillRefused(replacement.text,[...recheckFindings,...recoveryFindings,...retainedFindings.values()]))throw Error('The remaining draft has no concrete next action');
      const finalReviews=[];
      try{await verifyBrief(replacement.text,finalReviews);}
      catch{throw Error('The replacement action check did not complete');}
      finally{
       finalReviews.forEach(collectRejections);
       const refused=failureReasons(finalReviews);
       reasons.push(...refused);allReasons.push(...refused);
      }
      if(finalReviews.some(review=>review.verdict.passed!==true))throw Error('The replacement action was refused');
      const [facts,reader]=finalReviews;
      recovery={check:facts.receipt,deliveryCheck:reader.receipt};
      finalText=replacement.text;
     }
    }
   }
   if(voiceCut&&!recovery&&hasVisibleAction(text))throw Error('The voice cut left no checked next action');
   if(!voiceCut&&!failing.length&&finalText===repaired&&!recovery){
    const [facts,reader]=requiredReviews,receipt=await save({state:'verified',repaired_hash:hash(repaired),recheck_reasons:reasons});
    return {text:repaired,check:facts.receipt,deliveryCheck:reader.receipt,receipt};
   }
   const receipt=await save({state:recovery?'verified':'dropped-after-recheck',repaired_hash:hash(finalText),recheck_reasons:reasons,...(recoveryError?{error:recoveryError}:{})});
   return {text:finalText,check:receipt,deliveryCheck:receipt,...recovery,receipt,dropped:true};
  }catch(error){
   if(requiredRecheck){
    const refused=failureReasons(requiredReviews);
    reasons.push(...refused);allReasons.push(...refused);
   }
   requiredReviews.forEach(collectRejections);
   await save({state:'failed',error:[recoveryError,requiredRecheck?'The required sentence recheck did not complete.':error.message].filter(Boolean).join(' '),...(reasons.length?{recheck_reasons:reasons}:{})});
   return null;
  }
 };
 const useFactualFallback=async()=>{
  const rejected=draft,reasons=[...feedback];let honest=null;
  try{
   if(invalidReviews.length)throw Error('Could not make a checked factual fallback: '+[...new Map(invalidReviews.map(review=>[review.check,review.reason])).entries()].map(([check,reason])=>check+': '+reason).join('; '));
   draft=factualFallback(rejectedIds);
  }catch(error){
   // The short honest note states no fact from the sources, so no check can refuse it for a
   // claim about something it did not read (#491). Only when even it breaks a rule is the brief
   // not saved, with the reason.
   const note=honestNote(invalidReviews.length>0,rejectedIds);
   if(!note){
    await store.saveAsync('job_receipts',{kind:'brief-factual-fallback',job_id:job.id,state:'failed',source_hash:hash(context),rejected_draft:rejected,rejected_hash:hash(rejected),reasons,all_reasons:allReasons,fallback_error:error.message,finished_at:new Date().toISOString()});
    throw error;
   }
   draft=note;honest=error.message;
  }
  const receipt=await store.saveAsync('job_receipts',{kind:'brief-factual-fallback',job_id:job.id,state:'verified',source_hash:hash(context),draft_hash:hash(draft),rejected_draft:rejected,rejected_hash:hash(rejected),reasons,all_reasons:allReasons,rejected_source_ids:[...rejectedIds],...(honest?{honest_note:true,fallback_error:honest,checks:['no source facts','voice','required lines','duplicate']}:{checks:['visible sources','voice','required lines','duplicate','length']}),finished_at:new Date().toISOString()});
  check=receipt;deliveryCheck=receipt;fallback={day:today,refusals:reasons,cut:[],draft_hash:hash(rejected),checked:true};cutReceipt=receipt;
 };
 for(let attempt=0;attempt<2;attempt++){
  const raw=await provider({kind:'morning-brief',phase:attempt?'one-rewrite':'write',context:{...context,...(attempt?{rejected_draft:modelDraft,check_feedback:feedback}:{})},contract:writerContract+(attempt?' Correct the rejected note using these exact failure reasons. This is the single permitted rewrite. Keep every numbered item and the decision or fact it carries. Change only the sentences the reasons name. Leave an item out only when a reason says its core fact is unsupported.':'')});
  let healthError=null;
  try{modelDraft=healthSafeReply(raw,'text',health).replace(/\r\n?/g,'\n');}catch(error){healthError=error.message;modelDraft='';}
  draft=[...healthSummaryLines,unknownWeekLine,withNext(doneFirst(modelDraft))].filter(Boolean).join('\n\n');
  const code=[...(healthError?[healthError]:[]),...codeGate(draft)],[facts,reader]=await verifyBrief(draft);
  // The "Next:" line's verb is a request on the first draft only (owner, PR #449, 12 November 2026):
  // it may ask for the one rewrite, and whatever the rewrite says is kept, never cut or replaced for it.
  const nextAsk=attempt===0?nextLineError(draft):null;
  feedback=[...code,...(nextAsk?[nextAsk]:[]),...failureReasons([facts,reader])];
  allReasons.push(...feedback);
  [facts,reader].forEach(collectRejections);
  await store.saveAsync('job_receipts',{kind:'brief-code-gate',job_id:job.id,attempt,state:code.length?'failed':'verified',source_hash:hash(context),draft_hash:hash(draft),errors:code,finished_at:new Date().toISOString()});
  if(!feedback.length){check=facts.receipt;deliveryCheck=reader.receipt;break;}
  if(attempt===1){
   if(code.some(e=>/already saved today/.test(e)))throw Error('The same note was already saved today');
   if([facts,reader].some(r=>r.verdict.passed!==true)){
    const failing=[facts,reader].filter(r=>r.verdict.passed!==true);
    // Sentences the checks name are repaired or dropped even when a review named no source record:
    // a claim about something no source holds (a calendar that was never read) has no record to
    // name, and the brief was lost for it (nightly run, 13 November 2026, #491).
    if(failing.every(r=>validFindings(r.verdict.findings,draft))){
     const repaired=await repairFlagged(draft,failing.flatMap(r=>r.verdict.findings));
     if(repaired){draft=repaired.text;check=repaired.check;deliveryCheck=repaired.deliveryCheck;if(repaired.dropped)cutReceipt=repaired.receipt;break;}
    }
    await useFactualFallback();break;
   }
   check=facts.receipt;deliveryCheck=reader.receipt;
   const required=requiredLines(),c=context.contribution;
   const cut=cutRefused(draft,voice,protectedLines()),{text,missing}=restoreRequired(cut.text);
   const remaining=codeGate(text);
   if(!remaining.length&&ownLinesOf(text).length){
    if(!hasVisibleAction(text)&&restoreVisibleAction(text,goalNext)){
     const recovered=await repairFlagged(draft,[],{text,cut:cut.cut});
     if(!recovered){await useFactualFallback();break;}
     if(recovered.text!==text){
      draft=recovered.text;check=recovered.check;deliveryCheck=recovered.deliveryCheck;cutReceipt=recovered.receipt;break;
     }
    }
    cutReceipt=await store.saveAsync('job_receipts',{kind:'brief-cut',job_id:job.id,state:'verified',errors:code,cut:cut.cut,restored:missing,draft_hash:hash(draft),kept_hash:hash(text),finished_at:new Date().toISOString()});
    draft=text;break;
   }
   // Nothing useful is left: the short note that says so, with the lines Godspeed owes word for word.
   const day=new Date().toISOString().slice(0,10),own_lines=[...required,...(c?[c.content,c.link]:[])];
   const refusals=[...code,...remaining.filter(e=>!code.includes(e))];
   const fallbackHead='Your full morning briefing for '+day+' could not be written today, because what was drafted broke your writing rules. A repair item has been opened for it.';
   const fallbackGoal=passes(fallbackHead,goalLine()),fallbackNext=passes(fallbackHead,goalNext());
   const fallbackText=[fallbackHead,...(fallbackGoal?[fallbackGoal]:[]),...own_lines,...(fallbackNext?[fallbackNext]:[])].join('\n\n');
   const fallbackErrors=codeGate(fallbackText);
   if(fallbackErrors.length){
    await store.saveAsync('job_receipts',{kind:'brief-cut',job_id:job.id,state:'failed',errors:code,cut:cut.cut,restored:missing,draft_hash:hash(draft),fallback_errors:fallbackErrors,finished_at:new Date().toISOString()});
    const repairId='repair-brief-fallback-'+hash([job.id,day]);
    if(!store.get('work_items',repairId))await store.saveAsync('work_items',{id:repairId,kind:'repair',title:'Repair the morning briefing of '+day+': nothing went out, because even the short fallback breaks your writing rules',state:'needs_review',job_id:job.id,refusals:[...refusals,...fallbackErrors],cut:cut.cut,draft_hash:hash(draft),error:[...refusals,...fallbackErrors].join('; '),check:'The next morning briefing is written in full',allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3});
    throw Error('Final exact briefing check failed: '+fallbackErrors.join('; '));
   }
   cutReceipt=await store.saveAsync('job_receipts',{kind:'brief-cut',job_id:job.id,state:'fallback',errors:code,cut:cut.cut,restored:missing,draft_hash:hash(draft),kept_hash:hash(fallbackText),finished_at:new Date().toISOString()});
   fallback={day,refusals,cut:cut.cut,draft_hash:hash(draft)};draft=fallbackText;break;
  }
 }
 // A brief with nothing to decide and under two fresh news items is thin (#387). One rewrite that
 // adds the missing decision or news must pass every check; a brief still thin says so and why,
 // where the installation had sources or decisions to fill it. A repair that passes its checks
 // but leaves the brief thin is recorded as 'still-thin', never 'passed' (#412).
 let thin=thinCheck(draft,context),thinRepair='not-applicable';
 if(thin.thin&&!fallback&&(thin.missing_actions.length||thin.missing_news.length)){
  thinRepair='failed';
  const missingNews=[...context.watch_findings,...context.source_receipts].filter(item=>thin.missing_news.includes(newsLink(item)));
  // The checked brief is already deliverable: a failure in this optional step leaves it as it was.
  try{
   const raw=await provider({kind:'morning-brief',phase:'thin-repair',context:{...context,thin_draft:draft,missing:{action_artifacts:thin.missing_actions,news:missingNews}},contract:writerContract+' The checked note in thin_draft gives the owner nothing to decide and too little fresh news. Write it again, keeping what it says, and add the decisions and news in missing.'});
   const repaired=[...healthSummaryLines,unknownWeekLine,withNext(doneFirst(healthSafeReply(raw,'text',health).replace(/\r\n?/g,'\n')))].filter(Boolean).join('\n\n');
   if(!codeGate(repaired).length){
    const [facts,reader]=await verifyBrief(repaired);
    if(facts.verdict.passed===true&&reader.verdict.passed===true){draft=repaired;check=facts.receipt;deliveryCheck=reader.receipt;thin=thinCheck(draft,context);thinRepair=thin.thin?'still-thin':'passed';}
   }
  }catch{}
 }
 const agedNews=[...context.watch_findings,...context.source_receipts].filter(item=>item.age_label);
 if(agedNews.length){const labelled=ensureAgeLabels(draft,agedNews,voice);if(!codeGate(labelled).length)draft=labelled;}
 const thinNote=thin.thin?{reasons:thinReasons(thin,context.news_pool,{fallback:!!fallback})}:null;let thinLine='not-needed';
 if(thinNote&&(watch.length||context.action_artifacts.length)){
  const line='This brief is thin today: '+thinNote.reasons.join('; ')+'.',told=draft.trimEnd()+'\n\n'+line;
  if(!ruleRefusals(line,voice,{skipOpener:true}).length&&!codeGate(told).length){draft=told;thinLine='told';}else thinLine='refused';
 }
 // A promise that was missed, never kept or cannot be read opens the brief. It goes in after the
 // writing and its checks, not among the required lines, which a repair puts back at the end.
 if(promises.length){
  const own=new Set(codeGate(draft)),added=text=>codeGate(text).filter(error=>!own.has(error));
  const lines=promises.map(p=>added([p.line,draft].join('\n\n')).length?p.fallback:p.line),told=[...lines,draft].join('\n\n'),errors=added(told);
  if(!errors.length)draft=told;
  else{const id='repair-brief-line-'+hash(['the promise lines',lines]),old=store.get('work_items',id);if(!old||old.state==='verified')await store.saveAsync('work_items',{id,kind:'repair',title:'The morning briefing left out a promise that was not kept, because it breaks your writing rules',state:'needs_review',job_id:job.id,line_name:'the promise lines',line:lines.join('\n'),error:errors.join('; '),check:'The line passes the writing rules in profile/voice.md, or the rule is changed',allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3});}
 }
 const finalHash=hash(draft);
 // The final receipt links the exact saved text to the earlier checks and repair.
 const amendedRepair=cutReceipt?.kind==='brief-repair'&&[check,deliveryCheck].some(receipt=>(receipt.id===cutReceipt.id?receipt.repaired_hash:receipt.draft_hash)!==finalHash);
 const finalReceipt=await store.saveAsync('job_receipts',{kind:'brief-final-check',job_id:job.id,state:thin.thin?'thin':'passed',has_action:thin.has_action,fresh_news:thin.fresh_news,thin_repair:thinRepair,...(thinNote?{reasons:thinNote.reasons,thin_line:thinLine}:{}),...(amendedRepair?{verification_id:check.id,delivery_verification_id:deliveryCheck.id,cut_receipt_id:cutReceipt.id}:{}),draft_hash:finalHash,finished_at:new Date().toISOString()});
 const finalErrors=codeGate(draft);if(finalErrors.length)throw Error('Final exact briefing check failed: '+finalErrors.join('; '));
 if(amendedRepair)check=deliveryCheck=finalReceipt;
 if(job.rehearsal){checkCurrentSources();return {verified:true,silent:true,rehearsal:true,source_hash:hash(context),draft_hash:finalHash,verification_ids:[check.id,deliveryCheck.id],...(fallback?{fallback:true}:{}),...(cutReceipt&&!fallback?{cut:true}:{}),...(thinNote?{thin:thinNote}:{}),...(leftOut.length?{left_out:leftOut.map(o=>o.name)}:{})};}
 const key='brief-'+hash([today,draft]);if(store.get('notifications',key))return {verified:true,silent:true};
 const note=store.prepare('notes',{title:'Your morning briefing',content:draft,source_app:'morning-brief',brief_day:today,verification_id:check.id,delivery_verification_id:deliveryCheck.id,...(cutReceipt?{cut_receipt_id:cutReceipt.id}:{}),...(fallback?{fallback:true}:{}),sources:context.source_receipts.map(s=>s.id),evidence:context});
 await store.waitForWriter();
 let suppressed=false;await store.withLockAsync(()=>{if(store.get('notifications',key)){suppressed=true;return;}checkCurrentSources();const findings=context.watch_findings.filter(f=>draft.includes(f.what)&&draft.includes(f.link)).map(f=>store.get('watch_findings',f.id)).filter(f=>f?.status==='pending'),entry=context.contribution?store.get('lead_entries',context.contribution.id):null;if(entry&&(entry._hash!==contribution._hash||entry.status!=='ready'||!visibleRows(query,'notes').some(n=>n.id===entry.note_id&&n.content===entry.content)))throw Error('The contribution changed during briefing checks; preserve it and retry later');store.commit([note,...(fallback?[store.prepare('work_items',{id:'repair-brief-fallback-'+hash([job.id,fallback.day]),kind:'repair',title:'Repair the morning briefing of '+fallback.day+': only the short fallback went out',state:'needs_review',job_id:job.id,note_id:note.id,refusals:fallback.refusals,cut:fallback.cut,draft_hash:fallback.draft_hash,error:fallback.refusals.join('; '),check:'The next morning briefing is written in full',allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3})]:[]),store.prepare('notifications',{id:key,record_id:note.id,verification_id:check.id,status:'ready'}),...findings.map(f=>store.prepare('watch_findings',{status:'shown',shown_at:new Date().toISOString(),channel:'brief',delivery_note_id:note.id},f)),...(entry?[store.prepare('lead_entries',{status:'queued',brief_queued_at:new Date().toISOString(),delivery_note_id:note.id},entry)]:[])]);});
 if(suppressed)return {verified:true,silent:true};
 return {verified:true,record_id:note.id,content_hash:store.get('notes',note.id)._hash,delivery:'notebook',...(fallback?{fallback:true}:{}),...(cutReceipt&&!fallback?{cut:true}:{}),...(thinNote?{thin:thinNote}:{}),...(leftOut.length?{left_out:leftOut.map(o=>o.name)}:{})};
}
