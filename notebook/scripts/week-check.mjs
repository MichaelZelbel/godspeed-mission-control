#!/usr/bin/env node
// THE WEEKLY CHECK (ticket #1650; core/week-check.mjs says what it looks for). It reads what the person's chats
// say about their deadlines first, which closes what they finished, and changes nothing else.
//
//   GODSPEED_WORKSPACE=<mission control> node notebook/scripts/week-check.mjs [--date YYYY-MM-DD] [--json] [--godspeed <mission control>]
//
// Prints the problems first, each with its source, then what could not be checked; --json prints the same
// as one JSON object. The last --godspeed wins, so the root a wired command appends cannot be redirected
// by an argument before it (`godspeed-week-check`, written by wire-assistant.mjs).
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {weekCheck,weekCheckText} from '../core/week-check.mjs';
import {clockNow} from '../core/reminder-record.mjs';

const CALENDAR_TIMEOUT_MS=120000;

export async function run({root,date,json=false,now=clockNow(),out=text=>process.stdout.write(text),readEvents}){
 const store=new Store(root,{device:machineDevice(root).id});
 const result=await weekCheck(store,{date,now,signal:AbortSignal.timeout(CALENDAR_TIMEOUT_MS),...(readEvents?{readEvents}:{})});
 out(json?JSON.stringify(result,null,2)+'\n':weekCheckText(result));
 return result;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const args=process.argv.slice(2),at=args.lastIndexOf('--godspeed'),root=(at>=0&&args[at+1])||process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 const dateAt=args.lastIndexOf('--date'),date=dateAt>=0?args[dateAt+1]:undefined;
 if(!root){console.error('The weekly check does not know which mission control to read (GODSPEED_WORKSPACE).');process.exit(2);}
 if(date!==undefined&&!/^\d{4}-\d{2}-\d{2}$/.test(date)){console.error('--date needs a day written year first, like 2026-12-22.');process.exit(2);}
 try{
  await run({root:path.resolve(root),date,json:args.includes('--json')});
  process.exit(0);
 }catch(error){
  console.error('The weekly check could not run: '+String(error?.message||error).split('\n')[0].slice(0,200));
  process.exit(1);
 }
}
