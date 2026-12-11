import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store,atomic} from '../core/records/store.mjs';import {fileContext} from '../core/context.mjs';
import {writeEntry} from '../../third-party/addons/godspeed-journal/lib/store.mjs';
const setup=()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-journal-'));return {root,store:new Store(root),settings:{timezone:Intl.DateTimeFormat().resolvedOptions().timeZone}};};
test('the brief reads journal entries of the last seven days, newest first, and not older ones',()=>{
 const {root,store,settings}=setup();
 const today=new Date();const old=new Date(today.getTime()-10*86400000);const recent=new Date(today.getTime()-3*86400000);
 writeEntry(root,settings,{kind:'note',words:'I paid the bill online, so this is all done'},today);
 writeEntry(root,settings,{kind:'note',words:'Three days ago note'},recent);
 writeEntry(root,settings,{kind:'note',words:'Ten days ago note'},old);
 const withJournal=fileContext(store,20000,{journalDays:7}).files;
 const texts=withJournal.map(f=>f.content);
 assert.ok(texts.some(t=>t.includes('paid the bill online')),'today');
 assert.ok(texts.some(t=>t.includes('Three days ago')),'3 days ago');
 assert.ok(!texts.some(t=>t.includes('Ten days ago')),'10 days ago stays out');
 assert.ok(texts.findIndex(t=>t.includes('paid the bill'))<texts.findIndex(t=>t.includes('Three days ago')),'newest first');
 const off=fileContext(store,20000).files;assert.ok(!off.some(f=>f.path.startsWith('routines/journal')),'off by default');
});
test('a journal entry marked private stays out, and the journal cannot crowd out the rest',()=>{
 const {root,store,settings}=setup();
 const now=new Date();
 const {file}=writeEntry(root,settings,{kind:'note',words:'Fictional visible'},now);
 const hidden=writeEntry(root,settings,{kind:'note',words:'Fictional hidden'},new Date(now.getTime()+1000));
 atomic(path.join(root,hidden.file),'private: true\n'+fs.readFileSync(path.join(root,hidden.file),'utf8'));
 atomic(path.join(root,'profile/me.md'),'Fictional profile');
 for(let i=0;i<30;i++)writeEntry(root,settings,{kind:'note',words:'Fictional long '+i+' '+'x'.repeat(500)},new Date(now.getTime()+(i+2)*1000));
 const {files}=fileContext(store,4000,{journalDays:7});
 assert.ok(!files.some(f=>f.content.includes('Fictional hidden')));
 assert.ok(files.some(f=>f.path==='profile/me.md'),'profile still read');
 assert.ok(files.reduce((n,f)=>n+f.content.length,0)<=4000);
});
test('the seven days are the owner\'s days in the installation zone, whatever zone the machine is in',()=>{
 for(const timezone of ['Pacific/Kiritimati','Pacific/Pago_Pago','Europe/Berlin']){
  const {root,store}=setup();const settings={timezone};const now=new Date('2026-12-10T09:30:00Z');
  writeEntry(root,settings,{kind:'note',words:'Fictional this morning'},now);
  writeEntry(root,settings,{kind:'note',words:'Fictional six days back'},new Date(now.getTime()-6*86400000));
  writeEntry(root,settings,{kind:'note',words:'Fictional eight days back'},new Date(now.getTime()-8*86400000));
  const texts=fileContext(store,20000,{journalDays:7,now,zone:timezone}).files.map(f=>f.content).join('\n');
  assert.ok(texts.includes('this morning'),timezone);assert.ok(texts.includes('six days back'),timezone);assert.ok(!texts.includes('eight days back'),timezone);
 }
});
