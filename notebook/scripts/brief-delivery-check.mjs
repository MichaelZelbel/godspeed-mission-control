#!/usr/bin/env node
// THE BRIEF DELIVERY CHECK, AS THE ROUTINE RUNS IT (release 2.0.0-beta.44, ticket 17, #1465;
// core/brief-failure.mjs, checkDelivery, says what it looks at and when it sends).
//
//   GODSPEED_WORKSPACE=<mission control> HERMES_HOME=<hermes home> node notebook/scripts/brief-delivery-check.mjs [--hermes <path>]
//
// Reads Hermes's last run and adds a status to the saved brief when delivery could not be confirmed.
// Hermes owns all delivery. The watcher runs locally and prints nothing unless it cannot run.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {machineDevice} from '../core/device-id.mjs';
import {jobsOf} from '../core/brief-late.mjs';
import {checkDelivery} from '../core/brief-failure.mjs';
export function runDeliveryCheck({root,home=process.env.HERMES_HOME,now=new Date(),jobs}){
 const store=new Store(root,{device:machineDevice(root).id});
 return checkDelivery({store,jobs:jobs||jobsOf(home),now});
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const root=process.env.GODSPEED_WORKSPACE||process.env.GODSPEED_ROOT;
 if(!root||!process.env.HERMES_HOME){console.error('The brief delivery check does not know which mission control to read.');process.exit(2);}
 try{
  runDeliveryCheck({root:path.resolve(root)});
  process.exit(0);
 }catch{
  console.error('The brief delivery check stopped before it finished.');
  process.exit(1);
 }
}
