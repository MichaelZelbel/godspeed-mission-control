#!/usr/bin/env node
// THE NIGHTLY CLEANUP, AS THE ROUTINE RUNS IT (#238; since 8 December 2026 the disk keeper,
// core/disk-keeper.mjs, which says what it removes). It prints what each step freed and the disk
// before and after on the error stream, which is the routine's log, and nothing else: the owner is
// told only by the daily connection check, when the disk stays full after everything that can go went.
//
//   GODSPEED_WORKSPACE=<mission control> HERMES_HOME=<assistant home> node notebook/scripts/nightly-cleanup.mjs
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {keepDisk,keeperLog,readKeeperRecord,writeKeeperRecord,rememberRun} from '../core/disk-keeper.mjs';
import {atomic} from '../core/records/store.mjs';
import {isServerInstall} from '../core/about.mjs';

// One night's run: frees what it can and keeps what it freed in the keeper's record.
export function nightlyRun({root,home,env=process.env,keep=keepDisk}){
 const result=keep({root,home,server:isServerInstall({env}),env});
 try{writeKeeperRecord(root,rememberRun(readKeeperRecord(root),result,'night'),atomic);}catch{}
 return result;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const root=process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT,home=process.env.HERMES_HOME;
 if(!root||!home){console.error('The nightly cleanup does not know which mission control and assistant to look after.');process.exit(2);}
 try{
  console.error(keeperLog(nightlyRun({root:path.resolve(root),home:path.resolve(home)})));
  process.exit(0);
 }catch{
  console.error('The nightly cleanup stopped before it finished.');
  process.exit(1);
 }
}
