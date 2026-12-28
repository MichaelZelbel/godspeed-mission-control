#!/usr/bin/env node
// THE MORNING BRIEF, AS THE ROUTINE RUNS IT (3 November 2026, #160).
//
// On every install line the assistant (Hermes) runs the routines, and until this change its
// "Morning brief" routine was the starter morning-brief recipe: an AI wrote brief/<day>.md from the
// recipe's instructions, and the notebook's own briefing (core/briefing.mjs) never ran. That
// briefing is the one that carries the Charm Challenge line word for word (#134) and cuts a sentence
// that breaks one of the person's writing rules instead of losing the whole briefing (#138), so
// neither reached a real install. The routine is now a script (core/notebook-routines.mjs,
// BRIEF_SCRIPT; core/routine-scripts/godspeed_routines.py, brief), and the script runs this: the
// notebook's own briefing, saved in the notebook as "Your morning briefing", and its text printed,
// which Hermes delivers the way the routine delivers (Telegram when connected, else the notebook).
// A briefing the notebook keeps silent prints nothing, which is Hermes' silence; one that cannot be
// written (no AI or no safe fallback after checks refuse both drafts) fails the run in one sentence.
//
//   GODSPEED_WORKSPACE=<mission control> node notebook/scripts/morning-brief.mjs [--today] [--godspeed <mission control>]
//
// A briefing already saved today is never written again. --today (the assistant's `godspeed-brief`
// command, which is what the chat's "today's brief" runs) prints it unchanged; the routine prints
// nothing for it, so a person who already read it in the chat is not sent it a second time.
// Otherwise it runs as above. Silent stays silent: no output. The last --godspeed wins, so the
// root a wired command appends cannot be redirected by an argument before it. A reminder whose self
// check was skipped (#418) is said on stderr, once per file, after the briefing: stdout is what
// Hermes delivers to the person.
//
// --saved only reads: today's saved briefing, word for word, or nothing when none is saved (or the
// person hid it). Telegram's "today's brief" answers with it before the model sees the message
// (assistant-files/godspeed-reply/todays_brief.py, 9 November 2026), so it never writes one.
// --none-today only reads too: the sentence that none is saved, in the brief's language (brief-words.json,
// chat.none-today), for Telegram to send when --saved printed nothing; or nothing when today's brief
// could not be written, so the message goes to the assistant, which writes the brief again (ticket 17).
//
// A BRIEF NEVER BRINGS AN ERROR MESSAGE (20 December 2026; it said why it failed since ticket 17, #1465).
// Michael: "don't throw error messages at me ... do your job." When the AI fails (a crash, a stall, no
// answer), the brief is written once more after a short pause; when that fails too, or when only the
// person can fix the cause (no AI credit, a key the service refused), the brief is built from the
// collected records without any AI (core/briefing.mjs, job.withoutAI) and goes out like any brief, with no
// sentence about the failure in it: the daily connection check asks the person once (core/brief-ai-state.mjs). Only when even that cannot be built does
// nothing go out: the day is kept as failed for the dashboard and Settings, Routines, a repair item is
// filed for Mission Control, stdout stays empty and the exit status is 3 (BRIEF_FAILED). --today (the
// chat's call) takes the same way and keeps nothing on a total failure. --without-ai <kind> (and its
// older name --failed <kind>) builds the brief without AI at once: the routine's script calls it when
// this script itself crashed or ran out of time twice. When the day already holds a brief written
// before that, it prints that brief instead. --again prints a brief this run saved before it was
// stopped, for the routine's second try. --routine-status is still accepted and changes nothing: every
// brief that goes out now earns its morning sticker.
//
// The AI is the notebook's own: the one connected in Settings (.godspeed/provider.json), else the
// assistant the notebook was wired to (assistant.json), as the notebook's server chooses it.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {briefing,savedBriefToday,failedToday,SOURCES_CHANGED} from '../core/briefing.mjs';
import {words} from '../core/brief-words.mjs';
import {modelProvider,hermesProvider} from '../core/runtime.mjs';
import {savedSettings,startFile} from './native-start-script.mjs';
import {lateLine,jobsOf,takeAsked} from '../core/brief-late.mjs';
import {briefLanguage} from '../core/brief-language.mjs';
import {sentBrief,saveSentBrief} from '../core/brief-sent.mjs';
import {BRIEF_SCRIPT} from '../core/notebook-routines.mjs';
import {failureKind,recordFailedBrief,FAILURE_KINDS} from '../core/brief-failure.mjs';
import {newsLine} from '../core/brief-setup.mjs';
import {recordBriefAI} from '../core/brief-ai-state.mjs';
import {notebookAddress} from '../core/notebook-address.mjs';

// The exit status of a day on which not even the brief without AI could be built; nothing was printed.
export const BRIEF_FAILED=3;
// How long a first writing may have taken for a brief whose sources changed, or whose AI failed, to be
// written once more.
export const RETRY_WITHIN_MS=20*60000;
// The pause before the second writing after the AI failed (GODSPEED_BRIEF_RETRY_PAUSE_MS for a test).
export const RETRY_PAUSE_MS=60000;
// The causes only the person can fix: the second writing would fail the same way.
export const PERSON_FIXABLE=new Set(['ai-credit','ai-key','no-ai']);

// Nothing could be built: the day stays failed for the dashboard and Settings, Routines, and Mission
// Control gets a repair item. Nothing is printed. A brief written earlier today is printed instead.
function nothingToSend(store,error,kind=null){
 const recorded=recordFailedBrief({store,error,kind,now:briefNow()});
 if(recorded.kept){process.stdout.write(recorded.text+'\n');process.exit(0);}
 const id='repair-brief-none-'+recorded.day;
 try{if(!store.get('work_items',id))store.save('work_items',{id,kind:'repair',title:'Repair the morning briefing of '+recorded.day+': nothing could be built, so nothing went out',state:'needs_review',job_id:'morning-brief',brief_day:recorded.day,error:recorded.kind+': '+String(error?.message||error||'').split('\n')[0].slice(0,300),check:'The next morning briefing goes out',allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3});}
 catch(saveError){console.error('The repair item could not be saved: '+String(saveError?.message||saveError).split('\n')[0].slice(0,200));}
 process.exit(BRIEF_FAILED);
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,''));}catch{return null;}};

// The notebook server's own order (server/main.mjs): the AI connected in Settings, then the assistant.
export function notebookProvider(store,env=process.env){
 const saved=readJson(path.join(store.state,'provider.json'));
 if(saved?.url&&saved?.key&&saved?.model)return modelProvider(saved);
 const descriptor=readJson(env.GODSPEED_ASSISTANT_CONFIG||path.join(store.state,'assistant.json'));
 if(descriptor?.verified)return hermesProvider({executable:descriptor.executable,home:descriptor.home,cwd:store.root,sourceRoot:descriptor.sourceRoot});
 return null;
}

// The notebook server's own query (server/main.mjs): with the original assistant, goals, forecasts
// and work are the assistant's cards (goals/, forecasts/, work/), and the notebook's own repair items
// beside them. Until #163 this script read the notebook's goal records instead, so on an install
// whose goals are cards the briefing found none. Without a connected assistant the server does not
// start in that mode, and the briefing refuses the same way rather than write without the cards.
//
// WHICH RUNTIME THIS NOTEBOOK HAS is the installation's, not the caller's (8 December 2026). The
// notebook server is told in its environment (GODSPEED_ORIGINAL_RUNTIME=on, which the installer
// writes into the start.mjs the service runs), but Hermes runs the Morning brief routine, and the
// chat's godspeed-brief, from its own environment, which has none of the notebook's settings: on a
// real install the routine's brief read 4 leftover goal records instead of the owner's 13 goal
// cards. A caller that names the runtime is followed; one that does not gets the installation's.
export function originalRuntime(store,env=process.env){
 if(env.GODSPEED_ORIGINAL_RUNTIME)return env.GODSPEED_ORIGINAL_RUNTIME==='on';
 return savedSettings(startFile(store.root)).GODSPEED_ORIGINAL_RUNTIME==='on';
}
export function notebookQuery(store,env=process.env){
 const query=new QueryService(store);
 if(originalRuntime(store,env)){
  const descriptor=readJson(env.GODSPEED_ASSISTANT_CONFIG||path.join(store.state,'assistant.json'));
  if(!descriptor?.verified||!descriptor.home)throw Error('The morning brief cannot read your goals and work: the assistant this notebook runs with is not connected.');
  query.nativeHermesHome=descriptor.home;
 }
 return query;
}

// The briefing, and the words to deliver: the saved note's, or '' when the briefing stays silent.
// `existing` says the note was already saved, so only the one who asks for it prints it again.
// `notices` are the self checks the reminders skipped on the way.
// The clock: the real time, or GODSPEED_NOW (a frozen clock, as the notebook's server reads it) so a
// test can run a brief on any day and hour.
export function briefNow(env=process.env){
 const frozen=env.GODSPEED_NOW&&Date.parse(env.GODSPEED_NOW);
 return Number.isFinite(frozen)?new Date(frozen):new Date();
}

// `late` is set by the routine's own run (not by the chat's "today's brief"): a brief written more
// than 30 minutes after its hour begins with the program's line saying so (core/brief-late.mjs).
// `late.jobs` stands in for Hermes's own record of its jobs. A run a person started (the first brief at
// setup, Send now, Run now) found the mark they left and has no such line (ticket 40): the run takes
// the mark away as it starts, also on a day whose brief is written already. startedAt: the real clock,
// which the mark is held against; GODSPEED_NOW moves the brief's day, never that.
export async function runMorningBrief({root,provider=null,env=process.env,now=briefNow(env),late=null,again=false,startedAt=Date.now(),withoutAI=null,pauseMs=Number(env.GODSPEED_BRIEF_RETRY_PAUSE_MS??RETRY_PAUSE_MS)}){
 const store=new Store(root,{device:machineDevice(root).id});
 const asked=late?takeAsked(store.root,{now:startedAt}):null;
 const {note:saved,hidden}=savedBriefToday(store,now);
 if(saved)return {result:null,existing:true,text:String(saved.content||''),notices:[]};
 if(hidden)return {result:null,existing:true,text:'',notices:[]};
 let query=notebookQuery(store,env);
 const ai=withoutAI?null:provider||notebookProvider(store,env);
 let notices=[],result;
 const job={id:'morning-brief',kind:'morning-brief'};
 const write=async options=>{
 // A SOURCE THAT CHANGED WHILE THE BRIEF WAS WRITTEN (19 December 2026): the brief is written once more,
 // from fresh sources, and only a second such failure is the day's failure. Nothing of the first draft was
 // saved or sent (core/briefing.mjs saves it only after its sources are checked, under the writer lock),
 // and a receipt says what changed. A first writing that took longer than RETRY_WITHIN_MS is not repeated:
 // the routine stops a run after 55 minutes (godspeed_routines.py, LIMIT), and a brief takes a few.
 for(let attempt=0;;attempt++){
  const started=Date.now();
  try{result=await briefing({...job,...options},{store,query,provider:options.withoutAI?null:ai,now,notices});return null;}
  catch(error){
   if(attempt||error?.code!==SOURCES_CHANGED||Date.now()-started>RETRY_WITHIN_MS)throw error;
   console.error('The brief\'s sources changed while it was written ('+(error.changed||[]).slice(0,5).join(', ')+'); writing it once more.');
   // A brief another run saved meanwhile is the day's, and that run delivered it.
   const meanwhile=savedBriefToday(store,now);
   if(meanwhile.note||meanwhile.hidden)return {result:null,existing:true,text:meanwhile.note?String(meanwhile.note.content||''):'',notices};
   query=notebookQuery(store,env);notices=[];
  }
 }
 };
 // The AI failed: once more after a pause, unless only the person can fix it; then without AI.
 const started=Date.now();
 let done=null,kind=withoutAI||(ai?null:'no-ai');
 const markBriefWorked=()=>{try{recordBriefAI(store.state,{cause:'worked',day:now.toISOString().slice(0,10)});}catch{}};
 if(!kind){
  try{done=await write({});markBriefWorked();}
  catch(error){
   kind=failureKind(error);
   console.error('The brief could not be written with AI ('+kind+'): '+String(error?.message||error).split('\n')[0].slice(0,300));
   // A brief whose sources changed during both of its writings was written twice already: a third and
   // fourth writing would cost the AI again for the same churn, so the brief is built from the records.
   if(!PERSON_FIXABLE.has(kind)&&error?.code!==SOURCES_CHANGED&&Date.now()-started<RETRY_WITHIN_MS){
    await pause(pauseMs);
    // A brief saved since this run began (its first writing saved it, then failed) goes out from here:
    // none was saved when it began, so this run is the one to deliver it.
    const saved=savedBriefToday(store,now);
    if(saved.note||saved.hidden)return {result:null,existing:false,text:saved.note?String(saved.note.content||''):'',notices};
    query=notebookQuery(store,env);notices=[];
    try{done=await write({});kind=null;markBriefWorked();}
    catch(retry){kind=failureKind(retry);console.error('The brief could not be written with AI again ('+kind+'): '+String(retry?.message||retry).split('\n')[0].slice(0,300));}
   }
  }
 }
 if(kind&&!done&&!result){
  query=notebookQuery(store,env);notices=[];
  // Only the person can fix these: the daily connection check asks for it, once, from this record.
  try{recordBriefAI(store.state,{cause:kind==='ai-key'?'refused':kind==='ai-credit'?'no-credit':null,day:now.toISOString().slice(0,10)});}catch{}
  done=await write({withoutAI:{kind}});
  if(result)result={...result,without_ai:kind};
 }
 if(done)return done;
 // The brief as sent is kept on this computer (core/brief-sent.mjs), not as a note.
 const note=result.brief_day?sentBrief(store.root,result.brief_day):null;
 let text=note?String(note.text||'').trim():'';
 // The line is the scheduled run's alone: the second run after a timeout (--again) and a brief built without AI
 // started late for another reason, never because the computer was off.
 if(note&&late&&!asked&&!again&&!kind){
  const descriptor=readJson(env.GODSPEED_ASSISTANT_CONFIG||path.join(store.state,'assistant.json')),home=descriptor?.home||env.HERMES_HOME;
  let jobs=late.jobs;if(!jobs)try{jobs=jobsOf(home);}catch{jobs=[];}
  const line=lateLine({jobs,script:BRIEF_SCRIPT,root:store.root,zone:store.get('settings','installation')?.timezone,now,language:briefLanguage(store)});
  if(line){text=line+'\n\n'+text;saveSentBrief(store.root,{...note,text});}
 }
 // The first brief after the update opens with one program line: what is new, and the calendar's
 // secret address it still needs (core/brief-setup.mjs, newsLine). Once, and only for the routine's run.
 if(note&&late){
  const web=notebookAddress({env:{...env,...savedSettings(startFile(store.root))}}).link;
  const news=newsLine(store,{link:web?web+'/settings#morning-brief':null,now});
  if(news){text=news+'\n\n'+text;saveSentBrief(store.root,{...note,text});}
 }
 return {result,existing:false,text,notices};
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const at=process.argv.lastIndexOf('--godspeed'),root=(at>0&&process.argv[at+1])||process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root){console.error('The morning brief does not know which mission control to read (GODSPEED_WORKSPACE).');process.exit(2);}
 try{
  if(process.argv.includes('--saved')){
   const {note}=savedBriefToday(new Store(root,{device:machineDevice(root).id}));
   const text=String(note?.content||'').trim();
   if(text)process.stdout.write(text+'\n');
   process.exit(0);
  }
  if(process.argv.includes('--none-today')){
   const store=new Store(root,{device:machineDevice(root).id});
   if(!failedToday(store,briefNow()))process.stdout.write(words(briefLanguage(store),'chat.none-today')+'\n');
   process.exit(0);
  }
  const option=name=>{const at=process.argv.indexOf(name);return at>0?process.argv[at+1]||'failed':null;};
  const forced=option('--without-ai')||option('--failed');
  const withoutAI=forced?(FAILURE_KINDS.includes(forced)||forced==='no-ai'?forced:'failed'):null;
  const today=process.argv.includes('--today'),again=process.argv.includes('--again');
  const store=new Store(root,{device:machineDevice(root).id});
  let outcome;
  try{outcome=await runMorningBrief({root,late:today?null:{},again,withoutAI});}
  catch(error){
   // Nothing could be built, not even without AI. The error's first line for the routine's log; nothing
   // for the person: the chat says the brief is not ready yet (the morning-brief recipe), the routine stays silent.
   console.error(String(error?.message||error).split('\n')[0].slice(0,400));
   if(today)process.exit(BRIEF_FAILED);
   nothingToSend(store,error,withoutAI);
  }
  const {text,existing,notices}=outcome;
  // A brief already saved today is printed for the chat and for a second try or a forced brief without AI
  // (this run saved it before it was stopped); the routine's ordinary run prints nothing for it.
  if(text&&(today||again||withoutAI||!existing))process.stdout.write(text+'\n');
  for(const line of notices)console.error(line);
  process.exit(0);
 }catch(error){
  // One plain sentence: the routine's script shows it as the run's last line in Settings > Routines.
  console.error(String(error?.message||error).split('\n')[0].slice(0,400));
  process.exit(1);
 }
}
