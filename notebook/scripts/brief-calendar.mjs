#!/usr/bin/env node
// THE BRIEF'S CALENDARS, FOR SETUP AND SETTINGS (2.0.0-beta.44, ticket 11, #1459; core/brief-calendar.mjs
// says how a calendar is read and where its secret link is kept).
//
//   node notebook/scripts/brief-calendar.mjs add <label> - [--note <sentence>]    the link on standard input
//   node notebook/scripts/brief-calendar.mjs remove <id>
//   node notebook/scripts/brief-calendar.mjs check <id>
//   [--godspeed <mission control>]   else GODSPEED_WORKSPACE or GODSPEED_ROOT
//
// add reads the link from standard input ("-"), so it never stands in a command line, a process
// list or a shell's history: that is how setup and Settings pass it. A link given in the command line
// instead is refused (error_kind link-in-command-line, exit 2) and nothing is kept: the ticket named
// that form too, but nothing needs it, and it is the one way the link could reach a command line.
// Each command prints one line of JSON:
//   add     {ok: true, id, label, note, events} or {ok: false, error_kind, error}
//   remove  {ok: true, removed}
//   check   {ok, events_today, error_kind}
// The link itself is never printed, also not inside an error.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {addCalendarLink,removeCalendarLink,checkCalendarLink} from '../core/brief-calendar.mjs';

const USAGE='Use: brief-calendar.mjs add <label> - [--note <sentence>] (the link on standard input) | remove <id> | check <id> [--godspeed <mission control>]';

async function readInput(){
 const chunks=[];
 for await(const chunk of process.stdin)chunks.push(chunk);
 return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).map(line=>line.trim()).find(Boolean)||'';
}
// Anything printed passes through here: the link, should any message ever carry it, is cut out.
const hide=(text,link)=>link&&link.length>=8?String(text).split(link).join('[the link]'):String(text);

export async function main(argv=process.argv.slice(2)){
 const options={};const words=[];
 for(let i=0;i<argv.length;i++){
  if(argv[i]==='--godspeed'||argv[i]==='--note'){options[argv[i].slice(2)]=argv[i+1];i++;}
  else words.push(argv[i]);
 }
 const root=options.godspeed||process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 const [command,...rest]=words;
 const say=value=>process.stdout.write(JSON.stringify(value)+'\n');
 if(!root){console.error('The brief\'s calendars do not know which mission control to use (GODSPEED_WORKSPACE).');return 2;}
 if(!['add','remove','check'].includes(command)||(command==='add'?rest.length!==2:rest.length!==1)){console.error(USAGE);return 2;}
 const resolved=path.resolve(root),store=new Store(resolved,{device:machineDevice(resolved).id});
 if(command==='add'){
  const [label,given]=rest;let link=null;
  if(given!=='-'){
   say({ok:false,error_kind:'link-in-command-line',error:'Give the calendar\'s link on standard input, with "-" in its place, so it never stands in a command line. Nothing was kept.'});
   return 2;
  }
  try{
   link=await readInput();
   const added=await addCalendarLink(store,{label,url:link,note:options.note??null});
   say({ok:true,id:added.id,label:added.label,note:added.note,events:added.events});return 0;
  }catch(error){
   say({ok:false,error_kind:typeof error?.kind==='string'?error.kind:'failed',error:hide(String(error?.message||error).split('\n')[0],link)});return 1;
  }
 }
 if(command==='remove'){
  try{say({ok:true,...removeCalendarLink(store,rest[0])});return 0;}
  catch(error){say({ok:false,error_kind:'failed',error:String(error?.message||error).split('\n')[0]});return 1;}
 }
 const checked=await checkCalendarLink(store,rest[0]);
 say(checked);return checked.ok?0:1;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href)process.exitCode=await main();
