import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {hash,atomic} from './records/store.mjs';
import {addArea,findArea,listAreas,rhythmWords,nextTalkDay} from '../../third-party/addons/godspeed-coach/lib/areas.mjs';
import {loadSettings as coachSettings,saveSettings as saveCoach} from '../../third-party/addons/godspeed-coach/lib/settings.mjs';
import {localParts,addDays,zonedToUtc} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';
import {TALK_PROMPT,NOTEBOOK_TALK_JOB,NOTEBOOK_TICK_JOB,TALK_JOB,TICK_JOB} from '../../third-party/addons/godspeed-coach/lib/setup.mjs';
import {SWITCHABLE_NOTEBOOK_ROUTINES,CHAT_TIDY_JOB,CHAT_TIDY_SCRIPT,BRIEF_JOB,BRIEF_SCRIPT,BRIEF_COLLECT_JOB,BRIEF_COLLECT_SCRIPT,BRIEF_MISSES_JOB,BRIEF_MISSES_SCRIPT,NOTICES_JOB,NOTICES_SCRIPT,BRIEF_DELIVERY_JOB,BRIEF_DELIVERY_SCRIPT,EVENING_CHECK_JOB,EVENING_CHECK_SCRIPT} from './notebook-routines.mjs';
import {CONNECTION_NOTICE_PREFIX} from './connection-names.mjs';
import {NOTICES_FILE} from './notices.mjs';
import {hermesPython,scrubCredentials} from './runtime.mjs';
import {adoptedMissionControl} from './starter-workspace.mjs';

// The routines a reader's first goal starts (Teach It Once, Chapters 3, 5, 8, 24, 25 and 30): the
// nightly goal research, the daily round (two routines: one chooses the day's work, one does it),
// deadline reminders, a weekly check-in with the coach's reminders, and since 18 October 2026 the
// preparation of each coaching talk the night before it, and since 7 November 2026 (#286) the nightly
// "Remember what you said", and since 22 December 2026 the nightly day log (#1647) and the nightly "Now note" (#1648): ten routines in all. Until 8 October 2026
// the first goal started nothing with the original assistant: setup filed the goal and saved the
// clock, and the book's routines never ran unless a reader built them by hand.
//
// They are Hermes jobs that run the mission control's own programs and recipes, the ones an owner's
// schedule runs (mc-research with the goal-research recipe, mc-decide with the next-action recipe, mc-work-run with the work-item recipe,
// mc-due, the coach, mc-coach-prep with the coach-prep recipe), never replacements for them. NativeScheduler (native-scheduler.mjs) decides
// when they are made; this file says what they are, writes the scripts Hermes runs, prepares the
// coach's check-in, and keeps what a routine said on a computer where it would reach nobody.

// The one record that says the starting routines were made, or why not. Written once; a reader who
// later removes a routine never gets it back.
export const FLAG='starting-routines';
// Where a routine's reply is kept on a computer without a messenger.
export const RESULTS_FOLDER='From your routines';
export const CHECK_IN={slug:'weekly-check-in',title:'Weekly check-in',rhythm:'weekly sunday',time:'18:00',style:'review',tone:'gentle'};
const CHECK_IN_PREPARATION='Read the goals it serves and any other adopted goal (mc-goals list shows them), what the daily round did for them since the last talk (the decision records under routines/next-action/) and the last talk of this area. Choose one thing that moved or is stuck, in plain words. Then one question about it.';

export const STARTING_ROUTINES=[
 {key:'research',name:'Nightly goal research',schedule:'15 0 * * *',script:'godspeed-goal-research.py',needs:'goal-research',what:'Every night at 00:15 it researches each of your goals, up to two hours in all: who leads the field, who got there from a start like yours, what was just proven wrong, and chances with a closing date. It writes research files and ideas, and contacts nobody. It runs before the morning choice, so that has the news.'},
 {key:'decide',name:'Daily round: choose today\'s work',schedule:'30 5 * * *',script:'godspeed-daily-round-choose.py',what:'Every morning at 05:30 it picks today\'s work on your goals, up to three of them, and tells you the one thing that needs you, if there is one, and the steps going out that evening unless you say stop. It sends its own message even when the notebook morning brief is switched on.'},
 {key:'work',name:'Daily round: do the work',schedule:'0 10,16 * * *',script:'godspeed-daily-round-work.py',what:'At 10:00 and 16:00 it does the work the morning picked, one piece at a time, checks each result, and tells you when something is ready for you to read or went out the way you allowed.'},
 {key:'due',name:'Deadline reminders',schedule:'0 8 * * *',script:'godspeed-deadline-reminders.py',what:'Every morning at 08:00 it tells you about the dates that need a mention today, and stays quiet on other days. It sends its own message even when the notebook morning brief is switched on.'},
 {key:'coach-gate',name:NOTEBOOK_TALK_JOB,schedule:'*/15 * * * *',script:'godspeed-coach-talks.py',prompt:TALK_PROMPT,what:'Opens your weekly check-in about your goal, Sundays at 18:00, and any other talk you ask for. It looks every 15 minutes whether one is due.'},
 {key:'coach-tick',name:NOTEBOOK_TICK_JOB,schedule:'*/15 * * * *',script:'godspeed-coach-reminders.py',what:'Sends the one reminder after a talk you did not answer, and the evening habit check once you agree on a habit.'},
 // Since 18 October 2026: each coaching talk is prepared the night before it, after the nightly
 // research (00:15) and before the daily round's choice (05:30), with up to two hours. A mission
 // control that already had its routines gets it once, when it has the coach-prep recipe
 // (NativeScheduler.addNewStartingRoutines).
 {key:'coach-prep',name:'Coaching talk preparation',schedule:'0 3 * * *',script:'godspeed-coach-prep.py',needs:'coach-prep',what:'Every night at 03:00 it prepares each coaching talk of the next day, such as your weekly check-in: it reads your goal and its research, what changed and what you said, and writes the opening of the talk and the notes it carries. It contacts nobody and says nothing; the talk opens with what it prepared.'},
 {key:'memory-daily',name:'Remember what you said',schedule:'40 3 * * *',script:'godspeed-remember-what-you-said.py',what:'Every night at 03:40 it turns qualifying things you typed into dated, quote-backed facts and events. It uses only your connected AI, says nothing, and you can pause it in Settings > Routines.'},
 // Since 22 December 2026 (#1647): a day log from both sides of every chat, written once a night after
 // "Remember what you said" (03:40), kept off 04:00 itself. It has its own switch and its own failure.
 {key:'day-log',name:'Nightly day log',schedule:'20 4 * * *',script:'godspeed-day-log.py',what:'Every night at 04:20 it writes one short note per day, "Day log", in your notebook: what you decided, what got done by you or by your assistant, and what is still open, each with the code of the chat it comes from. It reads both sides of your chats with your assistant, uses only your connected AI, sends nothing and contacts nobody, and you can pause it in Settings > Routines.'},
 // Since 5 November 2026 (#238): every install clears out the assistant's and the routines' own old
 // working files at night (core/cleanup.mjs), after the nightly research (00:15, up to two hours).
 // Since 8 December 2026 it is the disk keeper (core/disk-keeper.mjs), which frees more than that.
 // Since 22 December 2026 (#1648): the "now" note, written after the night's other work (the day log
 // before it, if there is one) and before the 05:30 choice. It runs when the day log was skipped. Since 1 January
 // 2027 it reads the chats for the reminders first (core/reminder-record.mjs), which needs an AI; the note does not.
 {key:'now-note',name:'Now note',schedule:'50 4 * * *',script:'godspeed-now-note.py',what:'Every night at 04:50 it writes one short note of what is going on right now: deadlines past their last day, what is coming up this week, the calendar, goals that need a look and what the last days left open. Every chat with your assistant reads it first. Before it writes, your AI reads what you said in your chats about your reminders, so nothing you finished is called open. It says nothing, and the calendar part never leaves this computer.'},
 {key:'cleanup',name:'Nightly cleanup',schedule:'45 2 * * *',script:'godspeed-nightly-cleanup.py',what:'Every night at 02:45 it frees disk space from what can always be made again: temporary files nobody changed for a week, the assistant\'s old request dumps, transcripts and routine outputs and your routines\' old run files after 30 days, old rehearsal and update copies, and what your add-ons say they can make again. It never touches your notebook, your own files, your settings or your newest backups, says nothing, and logs what it freed.'},
];

// This machine's own record of the starting routines in its Hermes, beside the notebook's other
// machine state (.godspeed, which never travels with the folder): {state: created | skipped |
// pending, jobs, ...}. Hermes' routines live in each machine's Hermes, so whether a machine got
// them is that machine's fact, not the mission control's.
const machineFile=store=>path.join(store.state,'starting-routines.json');
export function readMachineRecord(store){try{const record=JSON.parse(fs.readFileSync(machineFile(store),'utf8'));return record&&typeof record==='object'?record:null;}catch{return null;}}
export function writeMachineRecord(store,record){atomic(machineFile(store),JSON.stringify(record,null,2)+'\n');}

// WHICH OF HERMES' JOBS ARE THE READER'S OWN ROUTINES (17 October 2026). The starting routines are
// never put beside routines the reader already had in this Hermes: a Linux or Mac installer uses the
// reader's own ~/.hermes unless told to set one up beside it. Until this change every job counted,
// and every job Godspeed itself makes before a first goal kept the routines away for good: the
// getting-to-know-you invitation the Telegram setup plans (Hermes keeps a one-time job in
// cron/jobs.json for seven days after it ran, cron.completed_retention_days), a morning brief or a
// research watch switched on in the chat, a reminder asked for there ("every weekday at seven").
// Now a job counts only when all of this is true:
//  - it runs again. A one-time job (Hermes' schedule kind "once", or a repeat count of one) is a
//    reminder, not a routine, and a job Hermes marked completed never runs again;
//  - it works in another folder, or in none: every routine made for this mission control (by the
//    notebook, by Settings > Routines, by its recipes, the morning brief and the research watch)
//    works in this mission control's folder;
//  - and, with no folder, it was there before this mission control came to this machine (metAt
//    below): a reminder asked for in this mission control's chat was made after that. A job with no
//    date counts, since nothing says it is new.
// starterBorn() still keeps the starting routines away from an adopted mission control, whatever its Hermes has;
// since #225 it gets the notice sender, and each routine only when switched on (routine-switches.mjs).
export const OWN_ROUTINES_RULE=2;
const samePlace=(a,b)=>{const real=p=>{try{return fs.realpathSync(p);}catch{return path.resolve(p);}},n=p=>real(String(p)).replace(/[\\/]+$/,'');return process.platform==='win32'?n(a).toLowerCase()===n(b).toLowerCase():n(a)===n(b);};
export function ownRoutines(jobs,{root,since}){
 return jobs.filter(job=>{
  if(job.schedule?.kind==='once'||job.repeat?.times===1||job.state==='completed')return false;
  const folder=typeof job.workdir==='string'&&job.workdir.trim()?job.workdir:null;
  if(folder)return !samePlace(folder,root);
  const made=Date.parse(job.created_at);
  return !Number.isFinite(made)||!Number.isFinite(since)||made<since;
 });
}
// When this mission control came to this machine: the earliest moment this machine's own state
// (.godspeed, which never travels with the folder, so a copy from GitHub brings no older date)
// remembers. The notebook writes one record of it the first time it looks at this Hermes, at the
// install (wire-assistant.mjs) or at the first tick, and an installation from before that record
// existed has the others: when the notebook named this machine (device.json), first ticked
// (routine-results.json), planned the getting-to-know-you chat (context-setup.json), added the
// archive line to the manual, or decided about the starting routines. A later date than the true
// one only counts more jobs as the reader's own.
const MET_FILE='hermes-met.json';
const readState=(store,name)=>{try{return fs.readFileSync(path.join(store.state,name),'utf8');}catch{return null;}};
const readStateJson=(store,name)=>{try{return JSON.parse(readState(store,name));}catch{return null;}};
export function metAt(store){
 const here=readMachineRecord(store)||{};
 const times=[readStateJson(store,MET_FILE)?.at,readStateJson(store,'device.json')?.created_at,readStateJson(store,'routine-results.json')?.since,
  readStateJson(store,'context-setup.json')?.created_at,readState(store,'archive-line-added')?.trim(),here.decided_at,here.created_at];
 const known=times.map(t=>typeof t==='string'?Date.parse(t):NaN).filter(Number.isFinite);
 return known.length?Math.min(...known):NaN;
}
export function noteHermesMet(store,{home=null,now=Date.now()}={}){
 if(readStateJson(store,MET_FILE)?.at)return false;
 const known=metAt(store);
 atomic(path.join(store.state,MET_FILE),JSON.stringify({at:new Date(Number.isFinite(known)?Math.min(known,now):now).toISOString(),...(home?{home}:{})},null,2)+'\n');
 return true;
}

// A computer whose getting-to-know-you chat filed the city before any goal, with the release of
// 16 October 2026: the city wrote the installation record, and no record of starting routines
// (setTimezone writes that record now). An installation record with no record of starting routines
// otherwise means a mission control set up before 8 October 2026, which the routines leave alone;
// one written since 16 October on a machine where that chat filed the city is this new one, still
// waiting for its first goal. 16 October is the day setTimezone came, so no older installation is
// taken for one.
const CITY_FIRST_SINCE=Date.parse('2026-10-16T00:00:00Z');
export function cityFiledFirst(store,installation){
 const written=Date.parse(installation?.created_at);
 return Number.isFinite(written)&&written>=CITY_FIRST_SINCE&&readStateJson(store,'context-setup.json')?.timezone_from==='answer';
}
// A messenger this machine's Hermes can send to (the coach's own test: a Telegram bot in its .env).
export function telegramInHermes(home){try{return /^\s*TELEGRAM_BOT_TOKEN\s*=\s*\S+/m.test(fs.readFileSync(path.join(home,'.env'),'utf8'));}catch{return false;}}

// A CHAT APP THIS MACHINE'S HERMES HAS, whichever one (27 October 2026). telegramInHermes above is
// the coach's own test and knows one app by the name of its key; what the night chat tidy-up needs
// is "this install has a chat app", because it is made for every install that has one. The gateway's
// routing table says it for any app: it keys the owner's own chat of a chat app as
// agent:main:<app>:dm:<id> (today agent:main:telegram:dm:<id>), which is also how the routine finds
// the chat. So a chat app counts when Hermes has a Telegram bot in its .env (true from the moment
// the owner connects it, before the first message is routed), or when the gateway already routes a
// private chat through any app: a second chat app Hermes routes the same way needs no new code here
// either. The table is read read-only and a database that cannot be read counts as no chat app.
// The assistant's own terminal and desktop app are routed the same way, as agent:main:local:dm:<id>,
// and are no chat app: until 27 October 2026 one conversation in the terminal counted as one
// (godspeed_routines.py, CHAT_KEY, says what that did to the routine).
// The assistant's own surfaces and its non-chat entry points (cli, tui, cron, webhook, api_server) are no chat app; the same six are refused by godspeed_routines.py and the godspeed-chat-tidy plugin.
export const OWNER_CHAT_KEY_LIKE='agent:main:%:dm:%',OWNER_CHAT_KEY=/^agent:main:(?!(?:local|cli|tui|cron|webhook|api_server):)[^:]+:dm:.+$/;
export function routedOwnerChats(home){
 const file=path.join(home,'state.db');if(!fs.existsSync(file))return [];
 let db;
 try{
  db=new DatabaseSync(file,{readOnly:true});
  return db.prepare('select session_key from gateway_routing where scope = ? and session_key like ?')
   .all(path.join(home,'sessions'),OWNER_CHAT_KEY_LIKE).map(row=>row.session_key).filter(key=>OWNER_CHAT_KEY.test(key));
 }catch{return [];}finally{try{db?.close();}catch{}}
}
export function chatAppInHermes(home){return telegramInHermes(home)||routedOwnerChats(home).length>0;}

const kit=fileURLToPath(new URL('../../',import.meta.url));
const runner=fileURLToPath(new URL('./routine-scripts/godspeed_routines.py',import.meta.url));

// THE PYTHON HERMES ITSELF RUNS ON, and Hermes' own folder (runtime.mjs, hermesPython), kept in the
// routines' settings for whoever starts one of their scripts by hand or in a test with the same
// Python. No routine needs it since the night chat tidy-up stopped speaking Hermes' control channel
// (28 December 2026). It is looked for the way the model picker and the add-ons look for it, from this machine's own Hermes
// (.godspeed/assistant.json names the source folder when it knows one), never from a path written
// by hand. Both are null on a machine where it was not found.
function hermesRuntime({home,state,hermes}){
 let sourceRoot;try{sourceRoot=JSON.parse(fs.readFileSync(path.join(state,'assistant.json'),'utf8').replace(/^﻿/,'')).sourceRoot;}catch{}
 if(typeof sourceRoot!=='string'||!path.isAbsolute(sourceRoot))sourceRoot=undefined;
 if(!hermes||!path.isAbsolute(hermes))return {hermes_python:null,hermes_source:sourceRoot||null};
 try{const {python,source}=hermesPython({executable:hermes,sourceRoot,home});return {hermes_python:python||null,hermes_source:source||sourceRoot||null};}
 catch{return {hermes_python:null,hermes_source:sourceRoot||null};}
}

// Hermes runs only scripts in its own scripts folder, with its own Python on every system.
export function routineFiles({root,home,state,device=null,timezone,node=process.execPath,hermes=null,workouts=path.join(kit,'third-party','addons','godspeed-workouts','bin','godspeed-workouts.mjs'),workoutsNotebook=null}){
 // tools: the kit's own programs (mc-decide, mc-work-run, due.js), run where they are; bin: the
 // assistant's command folder, first on the path for the recipes they run.
 // device: this machine's name, so a routine run where another machine runs the routines stays quiet
 // (godspeed_routines.py, elsewhere; 9 December 2026, #1435).
 const config={root,home,device:typeof device==='string'&&device?device:null,bin:path.join(home,'bin'),tools:path.join(kit,'tools'),node,hermes:hermes&&path.isAbsolute(hermes)?hermes:null,...hermesRuntime({home,state,hermes}),brief:path.join(kit,'notebook','scripts','morning-brief.mjs'),brief_collect:path.join(kit,'notebook','scripts','brief-collect.mjs'),brief_misses:path.join(kit,'notebook','scripts','brief-misses.mjs'),brief_delivery:path.join(kit,'notebook','scripts','brief-delivery-check.mjs'),brief_words:path.join(kit,'notebook','core','brief-words.json'),reports:path.join(kit,'notebook','scripts','background-report.mjs'),connection_check:path.join(kit,'notebook','scripts','connection-check.mjs'),mail_count:path.join(kit,'notebook','scripts','mail-count.mjs'),memory_daily:path.join(kit,'notebook','scripts','memory-daily.mjs'),now_note:path.join(kit,'notebook','scripts','now-note.mjs'),day_log:path.join(kit,'notebook','scripts','day-log.mjs'),connection_notice_prefix:CONNECTION_NOTICE_PREFIX,cleanup:path.join(kit,'notebook','scripts','nightly-cleanup.mjs'),coach:path.join(kit,'third-party','addons','godspeed-coach','bin','godspeed-coach.mjs'),coach_app:path.join(state,'coach-app'),journal:path.join(kit,'third-party','addons','godspeed-journal','bin','godspeed-journal.mjs'),journal_app:path.join(state,'journal-app'),workouts,workouts_notebook:workoutsNotebook,notices:path.join(state,NOTICES_FILE),adopted:adoptedMissionControl(root),timezone};
 const files={'godspeed_routines.py':fs.readFileSync(runner,'utf8').replace(/\r\n/g,'\n'),'godspeed-routines.json':JSON.stringify(config,null,2)+'\n'};
 for(const routine of [...STARTING_ROUTINES,...SWITCHABLE_NOTEBOOK_ROUTINES,{key:'chat-tidy',name:CHAT_TIDY_JOB,script:CHAT_TIDY_SCRIPT},{key:'brief',name:BRIEF_JOB,script:BRIEF_SCRIPT},{key:'brief-collect',name:BRIEF_COLLECT_JOB,script:BRIEF_COLLECT_SCRIPT},{key:'brief-misses',name:BRIEF_MISSES_JOB,script:BRIEF_MISSES_SCRIPT},{key:'brief-delivery',name:BRIEF_DELIVERY_JOB,script:BRIEF_DELIVERY_SCRIPT},{key:'connection-evening',name:EVENING_CHECK_JOB,script:EVENING_CHECK_SCRIPT},{key:'notices',name:NOTICES_JOB,script:NOTICES_SCRIPT}])files[routine.script]='# Written by the Godspeed Mission Control notebook for the routine "'+routine.name+'".\n# The notebook writes it again when its own folders change; the work is in godspeed_routines.py.\nfrom godspeed_routines import main\n\nmain('+JSON.stringify(routine.key)+')\n';
 return files;
}
export function writeRoutineFiles(home,files){
 const folder=path.join(home,'scripts');let changed=0;
 for(const [name,text] of Object.entries(files)){const file=path.join(folder,name);if(fs.existsSync(file)&&fs.readFileSync(file,'utf8')===text)continue;atomic(file,text);changed++;}
 return changed;
}

// The weekly check-in is a coach talk about the goal. The coach's clock is the installation's (its
// own default is UTC, so "Sunday at six" was read on the wrong clock), and without a messenger the
// talk waits in the chat instead of being refused.
export function prepareCheckIn(root,{timezone,delivery,goal,now=new Date()}){
 const settings=coachSettings(root);
 // This machine now opens the talks (a server that took the routines over included).
 saveCoach(root,{...settings,timezone,talk_delivery:delivery==='telegram'?'messenger':'chat',tick_host:os.hostname()});
 if(findArea(root,CHECK_IN.slug))return null;
 return addArea(root,{...CHECK_IN,starts:addDays(localParts(now,timezone).date,1),serves:goal||'',preparation:CHECK_IN_PREPARATION});
}

// WHEN THE TWO COACH ROUTINES REALLY RUN, for Settings > Routines. Both wake every 15 minutes to
// look, and until 9 October 2026 their rows said exactly that ("Runs every 15 minutes."), so the
// weekly check-in read as a talk every quarter of an hour. The check-in's row now says the day and
// time of its talks, from the coach's areas, and the next talk; the reminders say what they look for.
// {rhythm, next_talk} for those two jobs, {} for any other.
export function coachRoutineTimes(job,root,{now=new Date()}={}){
 const name=String(job.title||''),every=/^\*\/(\d+) \* \* \* \*$/.exec(String(job.schedule||'').trim());
 if(name===NOTEBOOK_TICK_JOB||name===TICK_JOB)return every?{rhythm:'Checks every '+(Number(every[1])===1?'minute':every[1]+' minutes')+' for a due reminder or habit question.'}:{};
 if(name!==NOTEBOOK_TALK_JOB&&name!==TALK_JOB)return {};
 let areas=[];try{areas=listAreas(root).filter(a=>a.on&&a.rhythm);}catch{}
 if(!areas.length)return {};
 areas.sort((a,b)=>(b.slug===CHECK_IN.slug)-(a.slug===CHECK_IN.slug)||a.slug.localeCompare(b.slug));
 const words=areas.length===1?rhythmWords(areas[0]):areas.map(a=>rhythmWords(a)+' for '+a.title).reduce((all,one,i,list)=>all+(i===0?'':i===list.length-1?' and ':', ')+one,'');
 const timezone=coachSettings(root).timezone||'UTC',today=localParts(now,timezone).date;
 const moments=areas.map(a=>{for(let from=today,i=0;i<2;i++,from=addDays(from,1)){const day=nextTalkDay(a,from);if(!day)return null;const at=zonedToUtc(day,a.time,timezone);if(at>now)return at;}return null;}).filter(Boolean).sort((a,b)=>a-b);
 return {rhythm:'Runs '+words+'.',...(moments.length?{next_talk:moments[0].toISOString()}:{})};
}

// What Hermes itself adds to a reply, which is never what the routine said to the person
// (9 October 2026, a live run: the daily round's whole note was Hermes' "File-mutation verifier"
// block). The same list as godspeed_routines.py TRAILERS: the verifier's header with its bullet
// lines, a repaired tool name Hermes printed, a notice that replaced a reply the model never
// finished (to the end of the reply), and a network notice.
const TRAILERS=[
 /^[ \t]*(?:⚠️?[ \t]*)?File-mutation verifier:.*(?:\n[ \t]+(?:•|-|\*).*)*/gm,
 /^[ \t]*\u{1f527}[ \t]*Auto-repaired tool name:.*$/gmu,
 /^[ \t]*⚠️?[ \t]*(?:No reply:|\*\*Response Stopped|\*\*No visible answer)[\s\S]*/m,
 /^[ \t]*\u{1f501}[ \t]*Response dominated by repeated text.*$/gmu,
 /^[ \t]*\[System: [^\]\n]*\][ \t]*$/gm,
];
export function stripTrailers(text){
 let out=String(text||'').replace(/\r\n/g,'\n');
 for(const pattern of TRAILERS)out=out.replace(pattern,'');
 return out.replace(/\n{3,}/g,'\n\n').trim();
}
// The person-facing reply of one Hermes run document (cron/output/<job>/<time>.md), or null when it
// was silent, failed or said nothing. Hermes keeps it there and sends it nowhere when the delivery
// is "local", which is every routine on a computer without a messenger.
// Hermes' leading provider-fallback line and the blank line after it never open a result (#1619). The
// same sentence is matched in notebook/assistant-files/godspeed-cron-provider.py (FALLBACK_LINE), which
// strips it from what is delivered; change both together.
const FALLBACK_LINE=/^\u26a0\ufe0f Provider fallback: [^\r\n]+ unavailable; using [^\r\n]+ for this response\.(?:\r?\n(?:\r?\n)?|$)/;
export const stripFallbackLine=text=>typeof text==='string'?text.replace(FALLBACK_LINE,''):text;
const SILENT=/^\[?\s*silent\s*\]?$|^no[_ ]reply$/i;
export function finalReply(text){
 text=String(text||'').replace(/\r\n/g,'\n');let reply=null;
 const response=text.lastIndexOf('\n## Response\n\n');
 if(response!==-1)reply=text.slice(response+'\n## Response\n\n'.length);
 else if(/^\*\*Mode:\*\* no_agent/m.test(text)){const cut=text.indexOf('\n---\n\n');if(cut!==-1)reply=text.slice(cut+'\n---\n\n'.length);}
 reply=stripTrailers(stripFallbackLine(reply));if(!reply||reply==='(No response generated)')return null;
 const lines=reply.split('\n').map(l=>l.trim()).filter(Boolean);
 if(SILENT.test(reply)||SILENT.test(lines[0])||SILENT.test(lines.at(-1)))return null;
 return reply;
}

// A starting routine that went wrong prints nothing (godspeed_routines.py, went_wrong), so Hermes records
// the run as having worked. Its own record beside Hermes' says it failed, and Settings > Routines says so:
// {last_status, last_error} for the row of that run, with its count of failures in a row and the start of
// that row of failures for the daily connection check, {} otherwise. Only the record written by that very
// run counts.
export const ROUTINE_STATUS='godspeed-routines-status.json';
// What a routine's script recorded of its last run, or null. A failure comes with its start (a record from
// before 23 December 2026 has none: its own time) and `error`, its sentence first and then the technical words,
// without credentials: older records hold a program's last line as it was printed.
export function recordedRun(home,key){
 let status;try{status=JSON.parse(fs.readFileSync(path.join(home,ROUTINE_STATUS),'utf8'))?.[key];}catch{}
 if(!status||typeof status!=='object')return null;
 return status.failed?{...status,failing_since:status.failing_since||status.at,error:[status.failed,scrubCredentials(status.detail)].filter(Boolean).join('\n').slice(0,500)}:status;
}
// The morning brief on which nothing could go out prints nothing either, so Hermes records the run as ok;
// its script keeps it as failed under "brief" (godspeed_routines.py brief, ticket 17).
const STATUS_KEPT=[...STARTING_ROUTINES,{key:'brief',script:BRIEF_SCRIPT}];
export function routineStatus(home,job){
 const routine=STATUS_KEPT.find(r=>r.script===job?.script);if(!routine||!job.last_run_at)return {};
 const status=recordedRun(home,routine.key),ran=Date.parse(job.last_run_at),at=Date.parse(status?.at);
 if(!status?.failed||!Number.isFinite(ran)||!Number.isFinite(at)||Math.abs(ran-at)>10*60000)return {};
 return {last_status:'error',last_error:status.error,failure_streak:Number.isInteger(status.failure_streak)&&status.failure_streak>0?status.failure_streak:0,failing_since:status.failing_since};
}
const runWords=(day,time)=>new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(day+'T00:00:00Z'))+', '+time.slice(0,5).replace('-',':');

// A job whose replies reach nobody: "local", or "origin" with no chat it came from and no
// messenger to fall back to (a routine asked for in the notebook's chat on a computer).
export function reachesNobody(job,{messenger=false}={}){
 const deliver=String(job.deliver||'').trim();
 return deliver==='local'||(!deliver||deliver==='origin')&&!job.origin&&!messenger;
}

// After each tick on the machine that runs the routines of a mission control made from the starter
// (NativeScheduler.tick decides that): every new reply of a Hermes job whose replies reach nobody
// becomes one note in "From your routines", whoever made the job (the starting routines, a routine
// asked for in the chat, or Settings > Routines). Silent and failed runs are skipped. A run is
// saved once: its note's name comes from the run, and what was read is remembered in this
// machine's own state. Runs from before this machine started keeping them are left alone, so an
// older installation does not get a backlog of notes at once.
export function saveRoutineResults(store,{home,jobs,messenger=false,now=Date.now()}){
 const progressFile=path.join(store.state,'routine-results.json');let progress=null;
 try{progress=JSON.parse(fs.readFileSync(progressFile,'utf8'));}catch{}
 const started=!progress||typeof progress.since!=='string'||typeof progress.jobs!=='object'||!progress.jobs;
 if(started)progress={since:new Date(now).toISOString(),jobs:{}};
 const before=started?'':JSON.stringify(progress),since=Date.parse(progress.since),saved=[];
 for(const job of jobs){
  if(!job?.id||!/^[A-Za-z0-9_-]+$/.test(job.id)||!reachesNobody(job,{messenger}))continue;
  // The Morning brief keeps its own note, "Your morning briefing" (scripts/morning-brief.mjs, #160):
  // what its run printed is that note's text, and a second copy here would show it twice.
  if(job.script===BRIEF_SCRIPT)continue;
  const folder=path.join(home,'cron','output',job.id);if(!fs.existsSync(folder))continue;
  for(const name of fs.readdirSync(folder).filter(n=>/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.md$/.test(n)).sort()){
   if(progress.jobs[job.id]&&name<=progress.jobs[job.id])continue;
   const file=path.join(folder,name);progress.jobs[job.id]=name;
   // A file's time comes from the system's coarse clock and can trail Date.now() by a few milliseconds,
   // so a run written right after the first look could read as older and be lost: allow two seconds.
   if(fs.statSync(file).mtimeMs<since-2000)continue;
   const reply=finalReply(fs.readFileSync(file,'utf8'));if(!reply)continue;
   const id='routine-result-'+hash(job.id+'/'+name).slice(0,20);if(store.get('notes',id))continue;
   const [day,time]=name.slice(0,-3).split('_');
   saved.push(store.save('notes',{id,title:(job.name||'Routine')+', '+runWords(day,time),content:reply,folder_path:RESULTS_FOLDER,source_app:'routine',routine_id:job.id,observation_day:day}));
  }
 }
 if(JSON.stringify(progress)!==before)atomic(progressFile,JSON.stringify(progress));
 return saved;
}
