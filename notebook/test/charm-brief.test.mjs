import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {jobExecutor} from '../core/runtime.mjs';
import {addonCommand} from '../core/native-personal.mjs';
import {readEvents} from '../../third-party/addons/godspeed-charm/lib/record.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';
import {jsonWriter} from './brief-draft.mjs';
const CLOSE=/\n\nRead: [^\n]*$/;

// The Charm Challenge line in the notebook's own morning brief: written by the add-on, carried word
// for word as one line, enforced by the gate like the cycle heads-up, and never ending a challenge
// from a rehearsal.
const RUNNING='Charm Challenge: day 10 of 21, 12 days to go.';
const FINISH='Charm Challenge done: 21 days. Restarts on the way: 0.';
const OK='No fresh health observations are recorded. Your day is open.';
function fixture(start){
 process.env.GODSPEED_CHARM_NOW='2026-10-21T08:00:00Z';
 const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-charm-brief-'))),query=new QueryService(store);
 store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 if(start)addonCommand(store,{addon:'charm',args:['start']});
 return {store,query};
}
const finishes=store=>readEvents(store.root).filter(e=>e.kind==='finish').length;
test.after(()=>{delete process.env.GODSPEED_CHARM_NOW;delete process.env.GODSPEED_NOW;});

// Until 2.0.0-beta.44 the writer was told to put the line in, and the gate sent a draft without it back
// for the one rewrite. Since ticket 14 the program puts it in itself, word for word, after the writer's lines
// (the gate still refuses a note without it).
test('a running challenge puts its line in the brief, written by the program, never by the writer',async()=>{
 const {store,query}=fixture(true);
 process.env.GODSPEED_CHARM_NOW='2026-10-30T08:00:00Z';process.env.GODSPEED_NOW='2026-10-30T08:00:00Z';
 let writes=0;
 const provider=async input=>{
  if(input.kind==='brief-verification')return {passed:true,reason:'Fictional sources checked.'};
  assert.equal(input.context.charm_line,RUNNING);
  assert.match(input.contract,/The program writes [^.]*the Charm Challenge line \(charm_line\)/);assert.match(input.contract,/Never repeat or reword a line the program writes/);
  writes++;return OK;
 };
 const result=await jobExecutor(jsonWriter(provider),query)({kind:'morning-brief',id:'brief-charm'},{store,settings:{}});
 assert.equal(writes,1,'no rewrite is asked for the line');assert.ok(sentNote(store,result).content.replace(CLOSE,'').endsWith(RUNNING));
});

// The walk-through of 26 October 2026, with a real model: the plain-words check failed the whole
// note twice, calling the line "an unexplained internal game/tracking mechanic", while the gate
// requires it. Both checks are told the line is the person's own and is checked in code.
test('the brief\'s checks are told the line is the person\'s own, so they never fail the note for it',async()=>{
 const {store,query}=fixture(true);
 process.env.GODSPEED_CHARM_NOW='2026-10-30T08:00:00Z';process.env.GODSPEED_NOW='2026-10-30T08:00:00Z';
 const contracts=[];
 const provider=async input=>{
  if(input.kind==='brief-verification'){
   contracts.push(input.contract);
   // As the real model judged: the line fails the note unless the check is told what it is.
   if(input.context.draft.includes(RUNNING)&&!input.contract.includes('"'+RUNNING+'"'))return {passed:false,reason:'An unexplained internal game/tracking mechanic.'};
   return {passed:true,reason:'Fictional sources checked.'};
  }
  return OK+'\n\n'+RUNNING;
 };
 const result=await jobExecutor(jsonWriter(provider),query)({kind:'morning-brief',id:'brief-charm-checks'},{store,settings:{}});
 assert.ok(sentNote(store,result).content.replace(CLOSE,'').endsWith(RUNNING));
 assert.equal(contracts.length,2,'one source check and one plain-words check, no rewrite');
 for(const contract of contracts)assert.match(contract,/the person's own Charm Challenge count/);
});

test('no challenge: no line, and the gate ignores it',async()=>{
 const {store,query}=fixture(false);
 const provider=async input=>{if(input.kind==='brief-verification')return {passed:true,reason:'Fictional sources checked.'};assert.equal(input.context.charm_line,null);return OK;};
 await jobExecutor(jsonWriter(provider),query)({kind:'morning-brief',id:'brief-no-charm'},{store,settings:{}});
});

test('on the finish day the line is the finish line; a rehearsal writes no finish event, the real brief does',async()=>{
 const {store,query}=fixture(true);
 process.env.GODSPEED_CHARM_NOW='2026-11-11T08:00:00Z';process.env.GODSPEED_NOW='2026-11-11T08:00:00Z';
 const seen=[];
 const provider=async input=>{if(input.kind==='brief-verification')return {passed:true,reason:'Fictional sources checked.'};seen.push(input.context.charm_line);return OK+'\n'+input.context.charm_line;};
 assert.equal(finishes(store),0);
 await jobExecutor(jsonWriter(provider),query)({kind:'morning-brief',id:'brief-rehearse',rehearsal:true},{store,settings:{}});
 assert.match(seen[0],/^Charm Challenge done: 21 days\./);
 assert.equal(finishes(store),0);
 await jobExecutor(jsonWriter(provider),query)({kind:'morning-brief',id:'brief-finish'},{store,settings:{}});
 assert.equal(seen[1],seen[0]);assert.equal(finishes(store),1);
});

// The scenarios (charm-challenge, briefing-breaks-a-rule) ask for the morning line the way the
// briefing does: the personal operation addon-command with the add-on's own `brief --no-write`.
test('addon-command brief --no-write answers a JSON with the one line of a started challenge, and writes nothing',async()=>{
 const {store,query}=fixture(false);
 const {Domains}=await import('../core/domains.mjs');
 const domains=new Domains(query);
 await domains.invoke('personal-operation',{type:'charm',action:'start'});
 const before=readEvents(store.root).length;
 const answer=await domains.invoke('personal-operation',{type:'addon-command',addon:'charm',args:['brief','--no-write']});
 const reply=String(JSON.parse(answer.result).reply||'').trim();
 assert.match(reply,/^Charm Challenge: day 1 of 21/);
 assert.equal(readEvents(store.root).length,before);
});
