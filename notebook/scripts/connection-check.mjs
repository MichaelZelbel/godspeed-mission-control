#!/usr/bin/env node
// THE DAILY CONNECTION CHECK, AS THE ROUTINE RUNS IT (4 November 2026, #200; core/connection-check.mjs and, for the owner's routines, core/routine-check.mjs
// says what it checks and when it speaks). It prints nothing: what it has to say is queued as a notice,
// which the routine's script says in the same run (routine-scripts/godspeed_routines.py, connection_check).
//
//   GODSPEED_WORKSPACE=<mission control> node notebook/scripts/connection-check.mjs [--hermes <path>] [--hermes-source <folder>] [--evening]
//
// --evening is the routine "Evening connection check" at 20:00 (ticket 17, #1465): it checks only what
// tomorrow's morning brief reads (checkBriefSources), and nothing of the morning run.
//
// A failure is one fixed sentence, never the error's own text: a git error can carry an address with
// a token in it, and nothing here may put a key in a log.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {checkConnections,checkDisk,defaultProbes,checkBriefSources,briefSourceProbes} from '../core/connection-check.mjs';
import {checkRoutines} from '../core/routine-check.mjs';
import {isServerInstall} from '../core/about.mjs';

const option=name=>{const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;};
const dayIn=(timezone,env=process.env)=>/^\d{4}-\d{2}-\d{2}$/.test(env.GODSPEED_TODAY||'')?env.GODSPEED_TODAY:new Intl.DateTimeFormat('en-CA',{timeZone:timezone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());

// The connections, the owner's routines (core/routine-check.mjs, #239) and, on a server, the disk (checkDisk,
// which frees space itself first); each runs even when another failed, and the first failure is thrown.
// disk: what the tests put in place of the disk's reading and the keeper.
export async function runConnectionCheck({root,home=process.env.HERMES_HOME,hermes,hermesSource,env=process.env,probes,jobs,disk={},evening=false,sourceProbes}){
 const store=new Store(root,{device:machineDevice(root).id});
 const timezone=store.get('settings','installation')?.timezone||'UTC',day=dayIn(timezone,env);
 if(evening){
  // The Daily connection check cannot look at itself: this evening run applies the routines' rule to that one job (core/routine-check.mjs, self).
  const sources=await checkBriefSources({store,day,probes:sourceProbes||briefSourceProbes({store,home,env,api:env.GODSPEED_TELEGRAM_API||undefined})});
  checkRoutines({store,home,day,timezone,self:true,...(jobs?{jobs}:{})});
  return sources;
 }
 const failures=[],server=isServerInstall({env});let record;
 try{record=await checkConnections({store,day,probes:probes||defaultProbes({store,home,hermes,hermesSource,api:env.GODSPEED_TELEGRAM_API||undefined})});}catch(error){failures.push(error);}
 try{checkRoutines({store,home,day,timezone,...(jobs?{jobs}:{})});}catch(error){failures.push(error);}
 if(server)try{record={...record,disk:await checkDisk({store,home,day,...disk})};}catch(error){failures.push(error);}
 if(failures.length)throw failures[0];
 return record;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const root=process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root||!process.env.HERMES_HOME){console.error('The daily connection check does not know which mission control to read.');process.exit(2);}
 try{
  await runConnectionCheck({root:path.resolve(root),hermes:option('--hermes'),hermesSource:option('--hermes-source'),evening:process.argv.includes('--evening')});
  process.exit(0);
 }catch{
  console.error('The daily connection check stopped before it finished.');
  process.exit(1);
 }
}
