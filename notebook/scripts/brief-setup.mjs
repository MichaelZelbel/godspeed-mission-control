#!/usr/bin/env node
// SET UP THE MORNING BRIEF, FROM AN INSTALLER (2.0.0-beta.44, ticket 19, #1467; core/brief-setup.mjs
// says what it does and why).
//
//   node notebook/scripts/brief-setup.mjs --godspeed <mission control> --hermes <hermes>
//     [--hour HH:MM] [--zone <IANA zone>] [--language <code>] [--observed-state yes|no]
//     [--area <name> [--stake <words>]] [--calendar-name <name> --calendar -]
//     [--deliver telegram|local] [--no-send] [--again <command>]
//   node notebook/scripts/brief-setup.mjs --status --godspeed <folder>     prints brief=yes|no calendar=yes|no
//   node notebook/scripts/brief-setup.mjs --send-now --godspeed <folder>   writes one brief now
//
// HERMES_HOME names the assistant's home. --godspeed falls back to GODSPEED_WORKSPACE, then GODSPEED.
// The calendar's secret address is read from standard input only ("--calendar -"): never from the
// command line, where every process list and shell history would show it, and it is never printed.
// --again is the command that sets the brief up again where there is no notebook to open (the server
// installer); the brief's one line after an update names it. Every line printed is a sentence for the
// person; a failure is one sentence on standard error and exit 1 (2 for a wrong command line).
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice,claimLegacyOwner} from '../core/device-id.mjs';
import {NativeScheduler} from '../core/native-scheduler.mjs';
import {setUpBrief,checked,briefStatus,briefRoutineOf,startDetached} from '../core/brief-setup.mjs';
import {chooseAssistant} from './choose-assistant.mjs';

const USAGE='Use: brief-setup.mjs --godspeed <folder> --hermes <hermes> [--hour HH:MM] [--zone <zone>] [--language <code>] [--observed-state yes|no] [--area <name> --stake <words>] [--calendar-name <name> --calendar -] [--deliver telegram|local] [--no-send] [--again <command>] | --status | --send-now';
const VALUES=new Set(['--godspeed','--hermes','--hour','--zone','--language','--observed-state','--area','--stake','--calendar-name','--calendar','--deliver','--again']);
const FLAGS=new Set(['--status','--send-now','--no-send']);

export function parse(argv){
 const options={};
 for(let i=0;i<argv.length;i++){
  const name=argv[i];
  if(FLAGS.has(name)){options[name.slice(2)]=true;continue;}
  if(!VALUES.has(name)||i+1>=argv.length)throw Object.assign(Error(USAGE),{usage:true});
  options[name.slice(2)]=argv[++i];
 }
 if(options.calendar!==undefined&&options.calendar!=='-')throw Object.assign(Error('The calendar\'s secret address is read from standard input only: give --calendar - and send the address on standard input. Nothing was saved.'),{usage:true});
 if(options['observed-state']!==undefined&&!['yes','no'].includes(options['observed-state']))throw Object.assign(Error('--observed-state is yes or no'),{usage:true});
 return options;
}

async function readLine(stdin){
 const chunks=[];
 for await(const chunk of stdin)chunks.push(typeof chunk==='string'?Buffer.from(chunk,'utf8'):chunk);
 return Buffer.concat(chunks).toString('utf8').split(/\r?\n/).map(line=>line.trim()).find(Boolean)||'';
}
const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,''));}catch{return null;}};

// deps: what the tests stand in for (Hermes's runner, the run that writes the first brief, the
// assistant check, the readers' installs, standard input and output).
export async function main(argv=process.argv.slice(2),{env=process.env,stdin=process.stdin,print=line=>process.stdout.write(line+'\n'),run,start,choose=chooseAssistant,readers=true}={}){
 const options=parse(argv);
 const root=options.godspeed||env.GODSPEED_WORKSPACE||env.GODSPEED;
 if(!root||!fs.existsSync(root))throw Error('Name the mission control\'s folder with --godspeed.');
 const home=env.HERMES_HOME;
 if(!home)throw Error('Set HERMES_HOME to the assistant\'s home.');
 const device=machineDevice(root,env),store=new Store(root,{device:device.id});
 if(options.status){const s=briefStatus({store,home});print('brief='+(s.brief?'yes':'no')+' calendar='+(s.calendar?'yes':'no'));return 0;}
 // A notebook set up before 6 October 2026 names the old shared machine "local" as the one that runs
 // the routines; this machine takes them over the way the notebook does when it starts (device-id.mjs).
 try{await claimLegacyOwner(store,device);}catch{}
 const executable=options.hermes||env.GODSPEED_HERMES||'hermes';
 const scheduler=new NativeScheduler(store,{executable,home,device:store.device,...(run?{run}:{}),lifecycle:{acquire:()=>()=>{}}});
 const begin=start||((id,how)=>startDetached(scheduler,id,how));
 if(options['send-now']){
  const job=briefRoutineOf({store,home});
  if(!job){print('There is no morning brief here yet.');return 0;}
  if(!scheduler.owns()){print('Your morning brief is written on the computer named '+scheduler.owner()+'.');return 0;}
  await begin(job.id,{by:'send-now'});print('Your first brief is being written now and arrives in a few minutes.');return 0;
 }
 const calendar=options.calendar==='-'?{name:options['calendar-name'],url:await readLine(stdin)}:null;
 const answers={hour:options.hour,zone:options.zone,language:options.language,
  observedState:options['observed-state']===undefined?undefined:options['observed-state']==='yes',
  area:options.area,stake:options.stake,calendar,deliver:options.deliver};
 checked(answers);
 // The brief writes with the assistant the notebook was wired to (.godspeed/assistant.json). A server
 // installed with the installer has no notebook to wire it, so the Hermes found here is checked and
 // kept once, the way the Linux and Mac installer keeps it.
 const descriptor=readJson(path.join(store.state,'assistant.json'));
 if(!descriptor?.verified&&path.isAbsolute(executable))try{await choose({root:store.root,found:executable,home,say:print});}catch(error){print('The assistant could not be checked ('+String(error?.message||error).split('\n')[0]+'); the brief tries it when it runs.');}
 const result=await setUpBrief({store,scheduler,...answers,send:options['no-send']?'no':'new',
  again:options.again||null,readers,start:begin,say:print});
 return result.routine||result.elsewhere?0:1;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 try{process.exitCode=await main();}
 catch(error){console.error(String(error?.message||error).split('\n')[0].slice(0,400));process.exitCode=error?.usage?2:1;}
}
