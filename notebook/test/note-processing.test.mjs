import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {NoteProcessing,jobFor} from '../core/processing.mjs';
import {shapeProposal} from '../core/proposals.mjs';

// Until 6 October 2026 a captured note was processed only from its own menu;
// the screens' sweep call failed silently. Menerio processed every new note.
const setup=({device='vps',owner='vps'}={})=>{
  const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-processing-')),{device}),query=new QueryService(store),domains=new Domains(query);
  store.save('settings',{id:'installation',owner,timezone:'Europe/Berlin'});
  const ana=store.save('contacts',{name:'Fictional Ana',aliases:['Ani']});
  let calls=0;domains.provider=async input=>{calls++;const text=input.note.text;return {
    metadata:{type:'meeting_note',topics:['climbing'],summary:'Fictional summary',people:['Fictional Ana']},tags:['climbing'],
    suggestions:[
      {type:'add_claim',title:'Ana climbs',payload:{label:'Favorite sport',value:'climbing',subject:ana.id},evidence_quote:text.slice(0,20)},
      {type:'add_moment',title:'Trip',payload:{title:'Climbing trip',happened_at:'2026-10-12',status:'scheduled',participants:['Ani']},evidence_quote:text.slice(0,20)},
      {type:'add_moment',title:'Broken',payload:{label:'Knie',value:'Montag'},evidence_quote:text.slice(0,20)},
      {type:'add_claim',title:'Invented',payload:{label:'x',value:'y'},evidence_quote:'words that are not in the note'}]};};
  return {store,query,domains,ana,calls:()=>calls};
};

test('a note is processed on its own: tags, type, people linked, proposals, and the malformed ones left out',async()=>{
  const {store,query,domains,ana}=setup(),processing=new NoteProcessing({store,query,domains,device:'vps'});
  const t0=Date.now()-1000;
  await processing.tick({now:t0});
  const note=store.save('notes',{title:'Climbing',content:'Fictional Ana and I go climbing on Monday the 12th.'});
  // Within the quiet period after an edit nothing runs.
  assert.equal((await processing.tick({now:Date.parse(note.updated_at)+30000})).processed,0);
  const done=await processing.tick({now:Date.parse(note.updated_at)+180000});
  assert.equal(done.processed,1);
  const saved=store.get('notes',note.id);
  assert.equal(saved.metadata.type,'meeting_note');assert.deepEqual(saved.tags,['climbing']);
  assert.deepEqual(saved.metadata.matched_people.map(p=>p.contact_id),[ana.id],'the person is linked by name');
  const proposals=query.rows('review_queue');
  assert.deepEqual(proposals.map(p=>p.suggestion_type).sort(),['add_claim','add_moment']);
  const moment=proposals.find(p=>p.suggestion_type==='add_moment').payload;
  assert.equal(moment.status,'future_plan');assert.equal(moment.happened_at,'2026-10-12');assert.deepEqual(moment.participants.map(p=>p.contact_id),[ana.id]);
  assert.equal(proposals.find(p=>p.suggestion_type==='add_claim').payload.subject_id,ana.id);
  assert.equal(jobFor(query,note.id).state,'completed');
});

test('Add automatically puts a confident timeline suggestion on the timeline and leaves Roll Back available',async()=>{
  const {store,query,domains,ana}=setup();
  store.save('ai_suggestion_preferences',{id:'owner-preferences',suggestion_mode:'auto',suggestion_sensitivity:'conservative',auto_add_sensitive:true});
  domains.provider=async input=>({metadata:{type:'meeting_note',people:['Fictional Ana']},tags:[],suggestions:[{
    type:'add_moment',title:'Fictional first visit',payload:{title:'Fictional first visit',description:'A clear dated event',happened_at:'2026-10-12',status:'past_fact',impact_level:2,confidence_date:9,confidence_truth:9,participants:['Fictional Ana']},evidence_quote:input.note.text,
  }]});
  const note=store.save('notes',{title:'Fictional visit',content:'Fictional Ana visited on 12 October 2026.'});
  const result=await domains.invoke('process-note',{note_id:note.id});
  assert.equal(result.processed,1);
  const item=query.rows('review_queue')[0],moment=query.rows('moments')[0];
  assert.equal(item.status,'auto_applied_unreviewed');
  assert.equal(item.target_entity_id,moment.id);
  assert.equal(moment.title,'Fictional first visit');
  assert.equal(moment.source_note_id,note.id);
  assert.deepEqual(query.rows('moment_participants').map(p=>p.person_id),[ana.id]);
  const rolledBack=await domains.invoke('review-queue-bulk',{action:'rollback',scope:{ids:[item.id]}});
  assert.equal(rolledBack.succeeded,1);
  assert.equal(query.rows('moments').length,0);
});

test('Ask before adding and low confidence leave a timeline suggestion out of the timeline',async()=>{
  for(const [mode,confidence] of [['ask',9],['auto',5]]){
    const {store,query,domains}=setup();
    store.save('ai_suggestion_preferences',{id:'owner-preferences',suggestion_mode:mode,suggestion_sensitivity:'conservative',auto_add_sensitive:true});
    domains.provider=async input=>({metadata:{type:'meeting_note'},tags:[],suggestions:[{type:'add_moment',title:'Fictional visit',payload:{title:'Fictional visit',happened_at:'2026-10-12',status:'past_fact',confidence_date:confidence,confidence_truth:confidence,participants:[]},evidence_quote:input.note.text}]});
    const note=store.save('notes',{title:'Fictional visit',content:'A fictional visit happened on 12 October 2026.'});
    await domains.invoke('process-note',{note_id:note.id});
    assert.equal(query.rows('review_queue')[0].status,'pending_review');
    assert.equal(query.rows('moments').length,0);
  }
});

test('what processing writes does not trigger it again; a changed text does; notes from before the start never',async()=>{
  const {store,query,domains,calls}=setup(),processing=new NoteProcessing({store,query,domains,device:'vps'});
  const old=store.save('notes',{title:'Imported',content:'Processed long ago in Menerio, fictional.',updated_at:'2026-09-01T00:00:00Z'});
  store.save('notes',{id:old.id,updated_at:'2026-09-01T00:00:00Z'});
  await processing.tick({now:Date.now()});
  const note=store.save('notes',{title:'New',content:'A fictional new note about climbing with Fictional Ana.'});
  const later=Date.now()+600000;
  await processing.tick({now:later});assert.equal(calls(),1);
  await processing.tick({now:later+600000});assert.equal(calls(),1,'its own metadata and tags are not a new text');
  store.save('notes',{id:note.id,content:'A fictional changed note about climbing with Fictional Ana.'},store.get('notes',note.id)._hash);
  await processing.tick({now:Date.now()+1200000});assert.equal(calls(),2);
  assert.equal(jobFor(query,old.id),null,'the imported note was never processed');
});

test('the owner\'s own metadata stays; the model\'s earlier answer is replaced',async()=>{
  const {store,query,domains}=setup(),processing=new NoteProcessing({store,query,domains,device:'vps'});
  await processing.tick({now:Date.now()});
  const note=store.save('notes',{title:'Plan',content:'A fictional plan with Fictional Ana to climb.',metadata:{summary:'My own words',type:'idea',ai_fields:['type']}});
  await domains.invoke('process-note',{note_id:note.id});
  const m=store.get('notes',note.id).metadata;
  assert.equal(m.summary,'My own words');assert.equal(m.type,'meeting_note');
});

test('another machine, the daily limit and a missing model all leave notes alone',async()=>{
  const a=setup({device:'local',owner:'vps'});
  assert.equal((await new NoteProcessing({store:a.store,query:a.query,domains:a.domains,device:'local'}).tick()).skipped,'another machine runs the routines');
  const b=setup(),processing=new NoteProcessing({store:b.store,query:b.query,domains:b.domains,device:'vps'});
  await processing.tick();b.store.save('settings',{id:'processing',daily_limit:1});
  b.store.save('notes',{title:'One',content:'First fictional note mentioning Fictional Ana.'});b.store.save('notes',{title:'Two',content:'Second fictional note mentioning Fictional Ana.'});
  // A fixed clock of its own (noon, June 2099): the real clock plus ten minutes crossed midnight Berlin time late in the evening and the day's count started again.
  const noon=Date.parse('2099-06-15T10:00:00Z');
  await processing.tick({now:noon});const second=await processing.tick({now:noon+100000});
  assert.equal(second.skipped,'daily limit reached');assert.equal(b.calls(),1);
  b.domains.provider=null;b.store.save('settings',{id:'processing',daily_limit:10});
  assert.equal((await processing.tick({now:noon+200000})).skipped,'no model connected');
  assert.equal((await b.domains.invoke('sweep-note-processing',{})).waiting,1);
});

test('a timeline proposal without a title or date is left out, and an old one cannot be kept',async()=>{
  const note={id:'n1',uid:'u1'},person=()=>null,cites=()=>true;
  assert.equal(shapeProposal({type:'add_moment',payload:{label:'Knie',value:'Montag'},evidence_quote:'x'},{person,note,cites}),null);
  const {store,domains}=setup();
  const item=store.save('review_queue',{suggestion_type:'add_moment',title:'Old',payload:{label:'Knie',value:'Montag'},status:'pending_review'});
  await assert.rejects(domains.invoke('review-queue-bulk',{action:'keep',scope:{ids:[item.id]}}).then(r=>{if(r.errors?.length)throw new Error(r.errors[0].error||JSON.stringify(r.errors[0]));}),/no title or no date/);
});

test('a title beside the payload is read, and ill-shaped proposals never cost the note its tags and people',async()=>{
  // 6 October 2026: the model put the timeline title next to the payload; the one
  // proposal was "malformed", and the whole answer, tags and people included, was dropped.
  const {store,query,domains,ana}=setup();
  domains.provider=async input=>({metadata:{type:'task',people:['Ani']},tags:['knee'],suggestions:[
    {type:'add_moment',title:'Fictional knee appointment',payload:{happened_at:'2026-10-13',status:'future_plan',participants:['self']},evidence_quote:input.note.text.slice(0,25)},
    {type:'add_claim',payload:{},evidence_quote:input.note.text.slice(0,25)}]});
  const note=store.save('notes',{title:'Knee',content:'Ani asks whether the fictional knee appointment is next Tuesday.'});
  const r=await domains.invoke('process-note',{note_id:note.id});
  assert.equal(r.processed,1);assert.equal(query.rows('review_queue')[0].payload.title,'Fictional knee appointment');
  const saved=store.get('notes',note.id);assert.deepEqual(saved.tags,['knee']);assert.deepEqual(saved.metadata.matched_people.map(p=>p.contact_id),[ana.id]);
  domains.provider=async input=>({metadata:{type:'task'},tags:['knee'],suggestions:[{type:'add_claim',payload:{},evidence_quote:input.note.text.slice(0,25)}]});
  const other=store.save('notes',{title:'Knee 2',content:'Ani asks again about the fictional knee appointment next Tuesday.'});
  assert.equal((await domains.invoke('process-note',{note_id:other.id})).processed,0);assert.deepEqual(store.get('notes',other.id).tags,['knee'],'tags kept with no usable proposal');
});

// The limit counted one record per note, so a note that kept changing was
// processed again after each quiet period and still counted once: with a
// limit of three, ten paid calls in a day, and the screen said two.
// The runs happen at a time in the late morning in Berlin, never "now": run in the ten minutes
// before midnight there, the day changed during the test and the limit started again.
const lateMorningInBerlin=()=>{const hour=t=>Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',hour:'numeric',hourCycle:'h23'}).format(t));let t=Date.now()+1000;while(hour(t)!==11)t+=15*60000;return t;};
test('the daily limit counts every processing run, not every note',async()=>{
  const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-processing-limit-')),{device:'local'}),query=new QueryService(store);
  store.save('settings',{id:'installation',owner:'local',timezone:'Europe/Berlin',delivery:'notebook'});
  store.save('settings',{id:'processing',enabled:true,daily_limit:3,quiet_minutes:0,min_chars:5,retry_minutes:30,max_attempts:3,since:'2000-01-01T00:00:00.000Z'});
  let paid=0;const failing=new Set();const domains={provider:()=>{},invoke:async(name,input)=>{paid++;if(failing.has(input.note_id))throw Error('Fictional model failure');return {processed:1};}};
  const processing=new NoteProcessing({store,query,domains,device:'local'});
  const journal=store.save('notes',{title:'Today journal',content:'08:00 started the day'});
  let now=lateMorningInBerlin();
  for(let i=0;i<10;i++){await processing.tick({now});store.save('notes',{id:journal.id,content:store.get('notes',journal.id).content+'\n'+(9+i)+':00 another entry'});now+=60000;}
  assert.equal(paid,3);assert.equal(processing.status.processed_today,3);
  // A failed run is a paid run too.
  const other=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-processing-limit-'));const s2=new Store(other,{device:'local'}),q2=new QueryService(s2);
  s2.save('settings',{id:'installation',owner:'local',timezone:'Europe/Berlin'});s2.save('settings',{id:'processing',enabled:true,daily_limit:2,quiet_minutes:0,min_chars:5,retry_minutes:0,max_attempts:5,since:'2000-01-01T00:00:00.000Z'});
  const p2=new NoteProcessing({store:s2,query:q2,domains,device:'local'}),broken=s2.save('notes',{title:'Broken note',content:'This one always fails'});failing.add(broken.id);paid=0;
  const start=lateMorningInBerlin();for(let i=0;i<5;i++)await p2.tick({now:start+i*60000});
  assert.equal(paid,2);
});

// Until 13 November 2026 processing settings written in part before the
// runner's first run (from a screen, the API or another computer) left no
// start, and processing never started.
test('processing settings written in part before the first run keep what was written, and processing still starts',async()=>{
  const {store,query,domains}=setup(),processing=new NoteProcessing({store,query,domains,device:'vps'});
  await query.executeAsync({table:'settings',operation:'upsert',values:{id:'processing',daily_limit:5}});
  await processing.tick({now:Date.now()-1000});
  const started=store.get('settings','processing');
  assert.ok(started.since,'the first run gives the saved settings a start');
  assert.equal(started.daily_limit,5);
  const note=store.save('notes',{title:'Climbing',content:'Fictional Ana and I go climbing on Monday the 12th.'});
  assert.equal((await processing.tick({now:Date.parse(note.updated_at)+180000})).processed,1);
  await query.executeAsync({table:'settings',operation:'upsert',values:{id:'processing',quiet_minutes:5}});
  const later=store.get('settings','processing');
  assert.equal(later.since,started.since);assert.equal(later.daily_limit,5);assert.equal(later.quiet_minutes,5);
});

// #808: a key the AI refused was kept as the provider's own words ("Model provider failed with HTTP
// 401: Invalid key"), which the note's badge shows as its tooltip. It keeps the plain sentence.
test('a refused key is kept in plain words for the note\'s badge, never the provider\'s',async()=>{
  const {store,query,domains}=setup(),processing=new NoteProcessing({store,query,domains,device:'vps'});
  // The way runtime.mjs raises the failure now: with its cause attached (#861).
  domains.provider=async()=>{throw Object.assign(new Error('Model provider failed with HTTP 401: Invalid key'),{aiCause:'refused',aiStatus:401});};
  await processing.tick({now:Date.now()-1000});
  const note=store.save('notes',{title:'Climbing',content:'Fictional Ana and I go climbing on Monday the 12th.'});
  const failed=await processing.tick({now:Date.parse(note.updated_at)+180000});
  assert.equal(failed.failed,note.id);
  assert.equal(jobFor(query,note.id).last_error,'Your AI key or sign-in was refused. Check it in Settings, Your AI, then try again.');
});
