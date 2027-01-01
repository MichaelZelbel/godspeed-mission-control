// NO TEXT CALLS A REMINDER OPEN UNLESS THE CHATS WERE READ FOR IT (core/reminder-record.mjs). This walks through
// thousands of made-up worlds (test/reminder-world.mjs), asks every surface after every step, and never finds
//   a) a reminder worded as open while the archive at that moment holds words that say otherwise,
//   b) a reminder closed that no words in the archive speak about, or
//   c) a message about reminders that does not say so when the chats of a machine stopped arriving.
// Then it takes the guards away one at a time and wants to see the same walk fail, so that each one is known to matter.
//
//   GODSPEED_RECORD_WORLDS=20000 node --test notebook/test/reminder-record-property.test.mjs    a longer walk
//   GODSPEED_RECORD_SEED=7                                                                       from another number on
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {GUARDS} from './reminder-world.mjs';

const world=fileURLToPath(new URL('./reminder-world.mjs',import.meta.url));
const SEED=Number(process.env.GODSPEED_RECORD_SEED)||1,WORLDS=Number(process.env.GODSPEED_RECORD_WORLDS)||2000,AT_ONCE=Math.max(2,Math.min(12,os.availableParallelism()));
// In the surroundings of whoever runs this nothing may lean in: no clock, no limit, no private words of theirs.
const env={...process.env};for(const name of Object.keys(env))if(/^GODSPEED_/.test(name))delete env[name];
const walk=args=>new Promise((resolve,reject)=>{
 const child=spawn(process.execPath,[world,...args.map(String)],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});let out='',err='';
 child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);child.once('error',reject);
 child.once('close',code=>{try{if(code)throw Error('exit '+code);resolve(JSON.parse(out));}catch(error){reject(Error(error.message+'\n'+out.slice(0,500)+err.slice(0,2000)));}});
});
const again=(seed,more='')=>'Repeat it with: node notebook/test/reminder-world.mjs --from '+seed+' --count 1'+more+' --trace';

test('in '+WORLDS+' made-up histories nothing is called open that the chats call done, and nothing is closed without words',{timeout:600000},async t=>{
 const each=Math.ceil(WORLDS/AT_ONCE),walks=await Promise.all(Array.from({length:AT_ONCE},(_,i)=>walk(['--from',SEED+i*each,'--count',each])));
 const saw={};for(const w of walks)for(const [key,n] of Object.entries(w))if(typeof n==='number')saw[key]=(saw[key]||0)+n;
 t.diagnostic('from seed '+SEED+': '+JSON.stringify(saw));
 for(const {wrong} of walks)assert.equal(wrong,undefined,wrong&&'seed '+wrong.seed+', step '+wrong.step+': '+wrong.what+'\n'+JSON.stringify(wrong.more||wrong.stack,null,1)+'\n'+again(wrong.seed));
 // A walk that never meets these cases would prove nothing.
 for(const key of ['open','told','unknown','closed','ticked','cut','skipped','silent','overlooked','doubted','chatter','another'])assert.ok(saw[key]>WORLDS/100,'the walk met too few of: '+key+' ('+saw[key]+')');
});

// Without each of these the walk must fail. They stop at the first failure, so they are quick.
test('the walk finds out when a guard is gone',{concurrency:AT_ONCE,timeout:600000},async t=>{
 await Promise.all(Object.keys(GUARDS).map(guard=>t.test(guard,async t=>{
  const {wrong,walked}=await walk(['--from',1,'--count',1500,'--break',guard]);
  assert.ok(wrong,'nothing went wrong in '+walked+' histories without it');
  t.diagnostic('seed '+wrong.seed+', step '+wrong.step+': '+wrong.what);
 })));
});
