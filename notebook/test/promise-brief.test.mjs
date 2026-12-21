import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {jobExecutor} from '../core/runtime.mjs';
import {briefing} from '../core/briefing.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';
import {jsonWriter} from './brief-draft.mjs';
import {assertNoErrorSentence} from './no-error-sentence.mjs';
const CLOSE=/\n\nRead: [^\n]*$/;

// A promise of the mission control's that was missed, never kept or cannot be read opens the
// morning brief (tools/promises.js); a day with none leaves the brief exactly as it was, and no
// promise ever stops the brief.
const OK='No fresh health observations are recorded. Your day is open.';
const NEVER='A promise has never been kept: a weekly letter. It was first due 2020-01-06.';
function fixture(promises,{voice}={}){
 const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-promise-brief-'))),query=new QueryService(store);
 store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 if(promises!==null){
  const dir=path.join(store.root,'work','promises');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'README.md'),'# not a promise\n');
  for(const [name,text] of Object.entries(promises))fs.writeFileSync(path.join(dir,name),text);
 }
 if(voice){fs.mkdirSync(path.join(store.root,'profile'),{recursive:true});fs.writeFileSync(path.join(store.root,'profile','voice.md'),'```voice-rules\n'+voice+'\n```\n');}
 return {store,query};
}
const promise=(what,started='2020-01-01')=>'PROMISE: letter\nWHAT YOU GET: '+what+'\nCADENCE: weekly\nDUE: monday 09:00 UTC\nSTARTED: '+started+'\nRUNS IT: a routine\nPROOF: dates-in routines/ran/letter.txt\n';
const provider=async input=>input.kind==='brief-verification'?{passed:true,reason:'Fictional sources checked.'}:OK;
async function brief(store,query,id){const result=await jobExecutor(jsonWriter(provider),query)({kind:'morning-brief',id},{store,settings:{}});return sentNote(store,result).content.replace(CLOSE,'');}

test('a promise never kept opens the brief, above what the writer wrote',async()=>{
 const {store,query}=fixture({'letter.md':promise('a weekly letter')});
 assert.equal(await brief(store,query,'brief-never'),NEVER+'\n\n'+OK);
});

test('a day with every promise kept or not yet due is the brief without promises',async()=>{
 const without=fixture(null),quiet=fixture({'letter.md':promise('a weekly letter','2099-01-01')});
 assert.equal(await brief(quiet.store,quiet.query,'brief-quiet'),await brief(without.store,without.query,'brief-without'));
});

test('a promise file that cannot be read is said at the top, and the brief is saved',async()=>{
 const {store,query}=fixture({'broken.md':'PROMISE: half a file\n'});
 const content=await brief(store,query,'brief-unreadable');
 assert.match(content.split('\n')[0],/^A promise file cannot be read: broken\.md \(no WHAT YOU GET; /);
 assert.ok(content.endsWith(OK));
});

test('a promise whose own words break the writing rules is told without them',async()=>{
 const {store,query}=fixture({'letter.md':promise('a synergy letter')},{voice:'BANNED-WORD: synergy'});
 assert.equal(await brief(store,query,'brief-voice'),'A promise has never been kept. It was first due 2020-01-06.\n\n'+OK);
});

test('promises that cannot be checked are said, and never stop the brief',async()=>{
 const {store,query}=fixture(null);
 fs.mkdirSync(path.join(store.root,'work'),{recursive:true});fs.writeFileSync(path.join(store.root,'work','promises'),'a file where the folder should be\n');
 const content=await brief(store,query,'brief-cannot');
 assert.equal(content,'Your promises could not be checked today.\n\n'+OK);
 assertNoErrorSentence(content);
 const repair=store.list('work_items').find(item=>item.id.startsWith('repair-brief-unread-'));
 assert.equal(repair?.state,'needs_review');assert.match(repair.error,/promises: .*ENOTDIR/);
});

for(const banned of [null,'Versprechen','Termine','Deine Termine']){
 test('a brief without AI says the missing checks in German'+(banned?' with '+banned+' banned':''),async t=>{
  const openerOnly=banned==='Deine Termine';
  const {store,query}=fixture(null,{voice:banned?(openerOnly?'BANNED-OPENER: ':'BANNED-WORD: ')+banned:undefined});
  t.after(()=>fs.rmSync(store.root,{recursive:true,force:true,maxRetries:5}));
  store.save('settings',{...store.get('settings','installation'),language:'de'});
  fs.mkdirSync(path.join(store.root,'work'),{recursive:true});
  fs.writeFileSync(path.join(store.root,'work','promises'),'a file where the folder should be\n');
  let first=true;
  const failing=Object.create(query);
  failing.rows=function(table,...rest){
   if(table==='deadlines'&&first){first=false;throw Error('Fictional date failure');}
   return query.rows(table,...rest);
  };
  const result=await briefing({id:'brief-unchecked-without-ai',withoutAI:{kind:'timeout'}},{store,query:failing,now:new Date('2026-12-11T07:00:00Z')});
  const content=sentNote(store,result).content;
  const openers=[
   'Deine Versprechen konnten heute nicht geprüft werden.',
   'Deine Termine konnten heute nicht geprüft werden.',
  ];
  const expected=openers.filter(line=>!banned||openerOnly||!line.includes(banned));
  const paragraphs=content.split('\n\n');
  assert.equal(result.fallback,true);
  assert.deepEqual(paragraphs.slice(0,expected.length),expected);
  assert.deepEqual(paragraphs.filter(line=>openers.includes(line)),expected);
  if(banned&&!openerOnly){
   const omitted=openers.find(line=>line.includes(banned));
   const repair=store.list('work_items').find(item=>item.line===omitted);
   assert.equal(repair?.state,'needs_review');assert.match(repair.error,new RegExp(banned));
  }
  assert.match(content,/^Als Nächstes:/m);
  assert.doesNotMatch(content,/ENOTDIR|Fictional date failure/);
  assertNoErrorSentence(content);
 });
}

test('a promise line the writing rules refuse even without its words is left out, and a repair is filed',async()=>{
 const {store,query}=fixture({'letter.md':promise('a weekly letter')},{voice:'BANNED-WORD: promise'});
 assert.equal(await brief(store,query,'brief-left-out'),OK);
 const repair=store.list('work_items').find(w=>w.line_name==='the promise lines');
 assert.equal(repair?.state,'needs_review');assert.match(repair.error,/Configured voice check failed: promise/);
});

test('a permission error reading promises is reported in the saved brief',async t=>{
 const {store,query}=fixture({});
 const dir=path.join(store.root,'work','promises');
 const exists=fs.existsSync,readdir=fs.readdirSync;
 t.mock.method(fs,'existsSync',function(file){return file===dir?false:exists.apply(this,arguments);});
 t.mock.method(fs,'readdirSync',function(file){
  if(file===dir)throw Object.assign(Error('EACCES: fictional permission denied'),{code:'EACCES'});
  return readdir.apply(this,arguments);
 });
 assert.equal(await brief(store,query,'brief-promises-denied'),'Your promises could not be checked today.\n\n'+OK);
 const repair=store.list('work_items').find(item=>item.id.startsWith('repair-brief-unread-'));
 assert.match(repair.error,/EACCES/);
});

for(const check of ['promises','dates']){
 test('a failed repair for the omitted '+check+' coverage line still saves the brief',async t=>{
  const word=check==='promises'?'promises':'dates';
  const {store,query}=fixture(null,{voice:'BANNED-WORD: '+word});
  t.after(()=>fs.rmSync(store.root,{recursive:true,force:true,maxRetries:5}));
  if(check==='promises'){
   fs.mkdirSync(path.join(store.root,'work'),{recursive:true});fs.writeFileSync(path.join(store.root,'work','promises'),'not a directory');
  }else{
   const rows=query.rows;
   t.mock.method(query,'rows',function(table,...args){
    if(table==='deadlines')throw Error('Fictional unreadable dates');
    return rows.call(this,table,...args);
   });
  }
  const save=store.saveAsync;
  t.mock.method(store,'saveAsync',async function(table,record){
   if(table==='work_items'&&record.line_name==='a check coverage line')throw Error('Fictional repair write failure');
   return save.apply(this,arguments);
  });
  const errors=t.mock.method(console,'error',()=>{});
  assert.equal(await brief(store,query,'brief-omission-repair-failed'),OK);
  assert.ok(store.list('work_items').some(item=>item.id.startsWith('repair-brief-unread-')));
  assert.ok(errors.mock.calls.some(({arguments:[message]})=>message.includes('Your '+check+' could not be checked today.')&&message.includes('Configured voice check failed: '+word)&&message.includes('Fictional repair write failure')));
 });
}

for(const operation of ['lookup','write']){
 test('a failed unread-promises repair '+operation+' still saves the brief',async t=>{
  const {store,query}=fixture(null);
  t.after(()=>fs.rmSync(store.root,{recursive:true,force:true,maxRetries:5}));
  fs.mkdirSync(path.join(store.root,'work'),{recursive:true});
  fs.writeFileSync(path.join(store.root,'work','promises'),'not a directory');
  const method=operation==='lookup'?'get':'saveAsync',original=store[method];
  t.mock.method(store,method,function(table,value,...rest){
   const id=operation==='lookup'?value:value?.id;
   if(table==='work_items'&&id?.startsWith('repair-brief-unread-'))throw Error('Fictional repair '+operation+' failed');
   return original.call(this,table,value,...rest);
  });
  const errors=t.mock.method(console,'error',()=>{});
  assert.equal(await brief(store,query,'brief-unread-repair-failed'),'Your promises could not be checked today.\n\n'+OK);
  assert.ok(errors.mock.calls.some(({arguments:[message]})=>message.includes('ENOTDIR')&&message.includes('Fictional repair '+operation+' failed')));
 });
}
