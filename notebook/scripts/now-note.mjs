#!/usr/bin/env node
// THE NOW NOTE, AS THE NIGHTLY ROUTINE BUILDS IT (ticket #1648; core/now-note.mjs says what it holds).
// It uses no AI and prints nothing, so the routine is silent. With --print it also prints the note
// (and this computer's calendar part) for a person to read, which is how to see it once by hand:
//
//   GODSPEED_WORKSPACE=<mission control> node notebook/scripts/now-note.mjs [--print] [--godspeed <mission control>]
//
// The last --godspeed wins, so the root a wired command appends cannot be redirected by an argument
// before it. A calendar that cannot be read is named on the error stream and never fails the run.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store,NIGHTLY_LOCK_WAIT_MS} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {refreshNowNote} from '../core/now-note.mjs';

const CALENDAR_TIMEOUT_MS=120000;

export async function run({root,print=false,lockWaitMs=NIGHTLY_LOCK_WAIT_MS,now=new Date(),out=text=>process.stdout.write(text),err=text=>process.stderr.write(text)}){
 const store=new Store(root,{device:machineDevice(root).id,waitMs:lockWaitMs});
 const built=await refreshNowNote(store,{now,signal:AbortSignal.timeout(CALENDAR_TIMEOUT_MS)});
 for(const c of built.notChecked)err('Not checked: the calendar "'+c.label+'" ('+c.kind+').\n');
 if(print)out(built.text+(built.calendar?'\n'+built.calendar:'')+'\n');
 return built;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const at=process.argv.lastIndexOf('--godspeed'),root=(at>0&&process.argv[at+1])||process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root){console.error('The now note does not know which mission control to read (GODSPEED_WORKSPACE).');process.exit(2);}
 try{
  await run({root:path.resolve(root),print:process.argv.includes('--print')});
  process.exit(0);
 }catch(error){
  console.error('The now note could not be built: '+String(error?.message||error).split('\n')[0].slice(0,200));
  process.exit(1);
 }
}
