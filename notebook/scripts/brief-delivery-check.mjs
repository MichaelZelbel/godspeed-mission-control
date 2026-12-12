#!/usr/bin/env node
// THE BRIEF DELIVERY CHECK, AS THE ROUTINE RUNS IT (release 2.0.0-beta.44, ticket 17, #1465;
// core/brief-failure.mjs, checkDelivery, says what it looks at and when it sends).
//
//   GODSPEED_WORKSPACE=<mission control> HERMES_HOME=<hermes home> node notebook/scripts/brief-delivery-check.mjs [--hermes <path>]
//
// It reads Hermes's own record of the brief's last run (<hermes home>/cron/jobs.json). When the brief
// did not reach the person, it sends the day's brief again with `hermes send -t <target>`, the text on
// stdin, so no brief stands in a command line. It prints nothing: the routine is kept on "local", and a
// resend that fails leaves the dashboard line and the chat's note in place. A failure of its own is one
// fixed sentence on stderr, never the error's words.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {jobsOf} from '../core/brief-late.mjs';
import {checkDelivery} from '../core/brief-failure.mjs';
import {runChild} from '../core/child-process.mjs';

const option=name=>{const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:undefined;};

// One `hermes send`: true when Hermes said it went out (exit 0). Never a shell, never the text as an
// argument; a send that takes longer than a minute is stopped and counts as not sent.
export function hermesSend({hermes='hermes',home,env=process.env,timeoutMs=60000,run=runChild}={}){
 return async ({target,text})=>{
  if(!/^[A-Za-z][\w.-]*(?::[\w@.+-]{1,128})?$/.test(String(target||'')))return false;
  try{const done=await run(hermes,['send','-t',target,'-q'],{env:{...env,HERMES_HOME:home},input:text,timeoutMs});return done.code===0;}
  catch{return false;}
 };
}

export async function runDeliveryCheck({root,home=process.env.HERMES_HOME,hermes,env=process.env,now=new Date(),send,jobs}){
 const store=new Store(root,{device:machineDevice(root).id});
 return checkDelivery({store,jobs:jobs||jobsOf(home),now,send:send||hermesSend({hermes:hermes||'hermes',home,env})});
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const root=process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root||!process.env.HERMES_HOME){console.error('The brief delivery check does not know which mission control to read.');process.exit(2);}
 try{
  await runDeliveryCheck({root:path.resolve(root),hermes:option('--hermes')});
  process.exit(0);
 }catch{
  console.error('The brief delivery check stopped before it finished.');
  process.exit(1);
 }
}
