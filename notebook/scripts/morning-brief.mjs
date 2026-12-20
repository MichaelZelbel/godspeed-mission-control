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
// A BRIEF THAT CANNOT BE WRITTEN SAYS SO (ticket 17, #1465). Until 2.0.0-beta.44 it failed the run with
// one English sentence on stderr, which Hermes sent only to this computer. Now the cause is read from the
// error (core/brief-failure.mjs) and one sentence in the brief's language, with its fix, is printed on
// stdout and kept as the day's brief (failed: true), so Hermes delivers it, the dashboard shows it and the
// chat tells it once. The error's own first line still goes to stderr, and the exit status is 3
// (BRIEF_FAILED), so the routine's script records the run as failed while it delivers the sentence. No AI
// is asked for any of it. --today (the chat's call) prints the sentence the same way and keeps nothing:
// the chat already shows it. --failed <kind> keeps and prints the sentence of a kind without writing a
// brief: the routine's script calls it when this script itself crashed or ran out of time. When the
// day already holds a brief written before that, --failed prints that brief instead.
// The scheduled wrapper opts into exit 4 with --routine-status so it can deliver a checked
// fallback or a brief with incomplete news without a sticker. Other callers keep the normal exit
// status for a saved brief.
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
import {failureKind,failureSentence,providerLabel,recordFailedBrief,FAILURE_KINDS} from '../core/brief-failure.mjs';
import {newsLine} from '../core/brief-setup.mjs';
import {notebookAddress} from '../core/notebook-address.mjs';

// The exit status of a brief that could not be written and printed the sentence that says so.
export const BRIEF_FAILED=3;
const BRIEF_TEXT_ONLY=4;
// How long a first writing may have taken for a brief whose sources changed to be written once more.
export const RETRY_WITHIN_MS=20*60000;

const briefTextOnly=result=>result?.fallback||result?.news_incomplete===true;

function printRecoveredBrief(result,routineStatus){
 process.stdout.write(result.text+'\n');
 if(!result.kept)process.exit(BRIEF_FAILED);
 process.exit(routineStatus&&briefTextOnly(result)?BRIEF_TEXT_ONLY:0);
}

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
export async function runMorningBrief({root,provider=null,env=process.env,now=briefNow(env),late=null,startedAt=Date.now()}){
 const store=new Store(root,{device:machineDevice(root).id});
 const asked=late?takeAsked(store.root,{now:startedAt}):null;
 const {note:saved,hidden}=savedBriefToday(store,now);
 if(saved)return {result:null,existing:true,text:String(saved.content||''),notices:[]};
 if(hidden)return {result:null,existing:true,text:'',notices:[]};
 let query=notebookQuery(store,env);
 const ai=provider||notebookProvider(store,env);
 if(!ai)throw Error('The morning brief has no AI to write with: connect one in Settings, Your AI.');
 let notices=[],result;
 // A SOURCE THAT CHANGED WHILE THE BRIEF WAS WRITTEN (19 December 2026): the brief is written once more,
 // from fresh sources, and only a second such failure is the day's failure. Nothing of the first draft was
 // saved or sent (core/briefing.mjs saves it only after its sources are checked, under the writer lock),
 // and a receipt says what changed. A first writing that took longer than RETRY_WITHIN_MS is not repeated:
 // the routine stops a run after 55 minutes (godspeed_routines.py, LIMIT), and a brief takes a few.
 for(let attempt=0;;attempt++){
  const started=Date.now();
  try{result=await briefing({id:'morning-brief',kind:'morning-brief'},{store,query,provider:ai,now,notices});break;}
  catch(error){
   if(attempt||error?.code!==SOURCES_CHANGED||Date.now()-started>RETRY_WITHIN_MS)throw error;
   console.error('The brief\'s sources changed while it was written ('+(error.changed||[]).slice(0,5).join(', ')+'); writing it once more.');
   // A brief another run saved meanwhile is the day's, and that run delivered it.
   const again=savedBriefToday(store,now);
   if(again.note||again.hidden)return {result:null,existing:true,text:again.note?String(again.note.content||''):'',notices};
   query=notebookQuery(store,env);notices=[];
  }
 }
 // The brief as sent is kept on this computer (core/brief-sent.mjs), not as a note.
 const note=result.brief_day?sentBrief(store.root,result.brief_day):null;
 let text=note?String(note.text||'').trim():'';
 if(note&&late&&!asked){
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
  const routineStatus=process.argv.includes('--routine-status');
  const failedAt=process.argv.indexOf('--failed');
  if(failedAt>0){
   const kind=process.argv[failedAt+1];
   // A day that already holds a written brief keeps it, as the brief's own catch below does.
   printRecoveredBrief(recordFailedBrief({store:new Store(root,{device:machineDevice(root).id}),kind:FAILURE_KINDS.includes(kind)?kind:'failed',now:briefNow()}),routineStatus);
  }
  const today=process.argv.includes('--today');
  try{
   const {text,existing,notices,result}=await runMorningBrief({root,late:today?null:{}});
   if(text&&(today||!existing))process.stdout.write(text+'\n');
   for(const line of notices)console.error(line);
   process.exit(routineStatus&&!today&&briefTextOnly(result)?BRIEF_TEXT_ONLY:0);
  }catch(error){
   // The error's first line for the routine's log; the person gets the sentence on stdout.
   console.error(String(error?.message||error).split('\n')[0].slice(0,400));
   const store=new Store(root,{device:machineDevice(root).id});
   if(today){process.stdout.write(failureSentence(failureKind(error),briefLanguage(store),{provider:providerLabel(root)})+'\n');process.exit(BRIEF_FAILED);}
   // A brief written before the error stays the day's brief, and the run delivered it.
   printRecoveredBrief(recordFailedBrief({store,error,now:briefNow()}),routineStatus);
  }
 }catch(error){
  // One plain sentence: the routine's script shows it as the run's last line in Settings > Routines.
  console.error(String(error?.message||error).split('\n')[0].slice(0,400));
  process.exit(1);
 }
}
