#!/usr/bin/env node
// READ THE CHATS FOR THE REMINDERS, as a program of its own (core/reminder-record.mjs says what it does).
// `mc-due check` starts it before it takes any lock; the morning brief and the Now note start it before they
// write. It prints one line for a person who runs it by hand, and it never fails its caller: what could not
// be read is said by the sentences themselves.
//
//   node notebook/scripts/reminder-record.mjs --godspeed <mission control> [--ms 120000] [--calls 40]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {runChild} from '../core/child-process.mjs';
import {Store,NIGHTLY_LOCK_WAIT_MS} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {overSpendLimit} from '../core/day-log.mjs';
import {CALL_EXTRA_MS,READ_MS,clockNow,hasAI,readReminderRecord,recordWithoutAI} from '../core/reminder-record.mjs';

const MODEL=fileURLToPath(new URL('../bin/godspeed-model.mjs',import.meta.url));

// WHAT WAS SAID HERE SINCE THE LAST HOUR. This computer files its chats once an hour, so what somebody wrote at
// 09:00 is in the archive at 09:10 only when its collector runs now. It gets 45 seconds at most, and only where it
// already files chats for this mission control, under the name it files them by; a replayed moment (GODSPEED_NOW)
// collects nothing. It is never stopped half way, because it may be in the middle of a commit: after that time the
// reading goes on without it, and what it files later counts as not read.
const COLLECTOR_MS=45000;
export const COLLECTOR=fileURLToPath(new URL('../../tools/prompt-harvest.js',import.meta.url));
export function collectHere({root,env=process.env,home=os.homedir(),collector=COLLECTOR,ms=COLLECTOR_MS}){
 const read=file=>{try{return fs.readFileSync(path.join(home,'.godspeed',file),'utf8');}catch{return '';}},device=read('device.env');
 const setting=name=>env[name]??(device.match(new RegExp('^\\s*(?:export\\s+)?'+name+'\\s*=(.*)$','m'))?.[1]||'').trim().replace(/^["']|["']$/g,'');
 const plain=folder=>{const full=path.resolve(folder);return process.platform==='win32'?full.toLowerCase():full;};
 const last=read('prompt-harvest-godspeed').trim(),off=/^(off|0|no|false|none)$/i.test(setting('GODSPEED_PROMPT_ARCHIVE'));
 // As the collector names a machine (the server's own run names it by GODSPEED_DEVICE).
 const names=setting('GODSPEED_MACHINE')?[setting('GODSPEED_MACHINE')]:[os.hostname(),env.GODSPEED_DEVICE||''];
 const machine=names.find(name=>name&&fs.existsSync(path.join(root,'prompts','archive','status',name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')+'.json')));
 if(env.GODSPEED_NOW||off||!machine||!last||plain(last)!==plain(root)||!fs.existsSync(collector))return Promise.resolve(false);
 // GODSPEED_MACHINE_RUN tells it that a scheduled job's own chat ended, which is nothing to collect. This is no such end.
 const {GODSPEED_MACHINE_RUN:_,...rest}=env;
 return new Promise(resolve=>{
  const child=spawn(process.execPath,[collector,'--no-push'],{cwd:root,env:{...rest,GODSPEED_DIR:root,GODSPEED_MACHINE:machine},stdio:'ignore',windowsHide:true,detached:process.platform!=='win32'});
  const timer=setTimeout(()=>{child.unref();resolve(false);},ms),end=ok=>{clearTimeout(timer);resolve(ok);};
  child.once('error',()=>end(false));child.once('close',code=>end(code===0));
 });
}

// Everything here is inside `maxMs`: whether an AI is connected, the collector, and then the reading with what is left.
export async function run({root,maxMs=READ_MS,maxCalls=40,now=clockNow(),modelCommand=MODEL,collect=collectHere,clock=Date.now}){
 const deadline=clock()+maxMs,atMost=ms=>Math.max(1000,Math.min(ms,deadline-clock()));
 const store=new Store(root,{device:machineDevice(root).id,waitMs:NIGHTLY_LOCK_WAIT_MS});
 const command=[modelCommand,'--workspace',root];
 // No AI connected is the normal state of many installations: nothing is read, and the sentences stay as they were.
 const check=await runChild(process.execPath,[...command,'--check'],{cwd:root,env:process.env,timeoutMs:atMost(60000),maxBytes:65536});
 let configured;try{configured=JSON.parse(check.stdout)?.configured;}catch{}
 if(check.code===0?configured===false:!hasAI(root)){await recordWithoutAI({root,store,now});return {skipped:'no AI is connected'};}
 if(check.code!==0)return {skipped:'the AI could not be checked'};
 if(!fs.existsSync(path.join(root,'prompts','archive')))return {skipped:'no chats are kept'};
 if(overSpendLimit(store,now))return {skipped:'today\'s spending limit is reached'};
 await collect({root,ms:atMost(COLLECTOR_MS)});
 const model=async input=>{
  const result=await runChild(process.execPath,command,{cwd:root,env:process.env,input:JSON.stringify(input),timeoutMs:input.timeout_ms+CALL_EXTRA_MS,maxBytes:1024*1024});
  if(result.code!==0)throw Error('The AI did not answer');
  return JSON.parse(result.stdout);
 };
 return readReminderRecord({root,store,model,now,deadline,clock,maxCalls});
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const option=(name,otherwise)=>{const at=process.argv.lastIndexOf(name);return at>0&&process.argv[at+1]||otherwise;};
 const root=option('--godspeed',process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT);
 const number=(name,otherwise)=>{const n=Number(option(name,''));return Number.isFinite(n)&&n>0?n:otherwise;};
 if(!root){console.error('The reading of the chats does not know which mission control to read (--godspeed).');process.exit(2);}
 const maxMs=number('--ms',READ_MS);
 try{
  const result=await run({root:path.resolve(root),maxMs,maxCalls:number('--calls',Math.max(40,Math.round(maxMs/4000)))});
  console.log(result.skipped?'Not read: '+result.skipped+'.':'Read for '+result.complete+' of '+result.reminders+' reminders, '+result.calls+' questions, '+result.closed.length+' closed.');
  process.exit(0);
 }catch(error){console.error('The chats could not be read: '+String(error?.message||error).split('\n')[0].slice(0,200));process.exit(1);}
}
