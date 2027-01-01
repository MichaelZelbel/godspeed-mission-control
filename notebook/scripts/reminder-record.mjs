#!/usr/bin/env node
// READ THE CHATS FOR THE REMINDERS, as a program of its own (core/reminder-record.mjs says what it does).
// `mc-due check` starts it before it takes any lock; the morning brief and the Now note start it before they
// write. It prints one line for a person who runs it by hand, and it never fails its caller: what could not
// be read is said by the sentences themselves.
//
//   node notebook/scripts/reminder-record.mjs --godspeed <mission control> [--ms 150000] [--calls 40]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {runChild} from '../core/child-process.mjs';
import {Store,NIGHTLY_LOCK_WAIT_MS} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {overSpendLimit} from '../core/day-log.mjs';
import {clockNow,hasAI,readReminderRecord,recordWithoutAI} from '../core/reminder-record.mjs';

const MODEL=fileURLToPath(new URL('../bin/godspeed-model.mjs',import.meta.url));

export async function run({root,maxMs=150000,maxCalls=40,now=clockNow(),modelCommand=MODEL}){
 const store=new Store(root,{device:machineDevice(root).id,waitMs:NIGHTLY_LOCK_WAIT_MS});
 const command=[modelCommand,'--workspace',root];
 // No AI connected is the normal state of many installations: nothing is read, and the sentences stay as they were.
 const check=await runChild(process.execPath,[...command,'--check'],{cwd:root,env:process.env,timeoutMs:60000,maxBytes:65536});
 let configured;try{configured=JSON.parse(check.stdout)?.configured;}catch{}
 if(check.code===0?configured===false:!hasAI(root)){await recordWithoutAI({root,store,now});return {skipped:'no AI is connected'};}
 if(check.code!==0)return {skipped:'the AI could not be checked'};
 if(!fs.existsSync(path.join(root,'prompts','archive')))return {skipped:'no chats are kept'};
 if(overSpendLimit(store,now))return {skipped:'today\'s spending limit is reached'};
 const model=async input=>{
  const result=await runChild(process.execPath,command,{cwd:root,env:process.env,input:JSON.stringify(input),timeoutMs:input.timeout_ms+5000,maxBytes:1024*1024});
  if(result.code!==0)throw Error('The AI did not answer');
  return JSON.parse(result.stdout);
 };
 return readReminderRecord({root,store,model,now,maxMs,maxCalls});
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const option=(name,otherwise)=>{const at=process.argv.lastIndexOf(name);return at>0&&process.argv[at+1]||otherwise;};
 const root=option('--godspeed',process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT);
 const number=(name,otherwise)=>{const n=Number(option(name,''));return Number.isFinite(n)&&n>0?n:otherwise;};
 if(!root){console.error('The reading of the chats does not know which mission control to read (--godspeed).');process.exit(2);}
 const maxMs=number('--ms',150000);
 try{
  const result=await run({root:path.resolve(root),maxMs,maxCalls:number('--calls',Math.max(40,Math.round(maxMs/4000)))});
  console.log(result.skipped?'Not read: '+result.skipped+'.':'Read for '+result.complete+' of '+result.reminders+' reminders, '+result.calls+' questions, '+result.closed.length+' closed.');
  process.exit(0);
 }catch(error){console.error('The chats could not be read: '+String(error?.message||error).split('\n')[0].slice(0,200));process.exit(1);}
}
