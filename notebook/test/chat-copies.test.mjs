import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {Scheduler} from '../core/jobs/scheduler.mjs';
import {saveConversationState} from '../core/conversation-state.mjs';

const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-chat-copies-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return new Store(root,{device:'vps'});};
const chat=messages=>({messages,summary:'',summarizedUpTo:0,session_id:'s1'});
const copies=store=>store.list('conversation_messages').filter(m=>m.state_snapshot!==undefined&&m.role===undefined);

test('saving a growing chat twice writes no copy of the whole conversation',t=>{
 const store=workspace(t),key='note:fictional';
 const first=[{role:'user',content:'First fictional question?'}];
 saveConversationState(store,{context_key:key,state:chat(first)});
 saveConversationState(store,{context_key:key,state:chat([...first,{role:'assistant',content:'First fictional answer.'}])});
 assert.equal(store.list('note_conversations')[0].state.messages.length,2,'the chat itself is saved');
 assert.equal(copies(store).length,0);
});

test('the prune trims old chat history, keeps recent history, real messages and, for now, the old copies',async t=>{
 const store=workspace(t);
 store.save('conversation_messages',{context_key:'note:fictional',state_snapshot:chat([{role:'user',content:'Old copy'}])});
 const real=store.save('conversation_messages',{role:'assistant',content:'A real message',conversation_id:'c1'});
 const chatRecord=store.save('note_conversations',{id:'chat-x',context_key:'note:fictional',state:chat([{role:'user',content:'One'}])});
 store.save('note_conversations',{id:chatRecord.id,state:chat([{role:'user',content:'One'},{role:'assistant',content:'Two'}])});
 assert.ok(store.list('record_history').some(h=>h.source_type==='note_conversations'),'the chat has an earlier version');
 const scheduler=new Scheduler(store,{device:'vps',executor:async()=>({verified:true})});
 // Now: everything is recent, so nothing goes.
 await scheduler.prune(Date.now());
 assert.equal(copies(store).length,1,'a recent copy stays');
 assert.ok(store.list('record_history').some(h=>h.source_type==='note_conversations'),'recent history stays');
 // Three days on: the history goes; the old copy stays for now (machines on the last release could not take its removal), as do the message and the chat.
 scheduler.prunedAt=0;await scheduler.prune(Date.now()+3*86400000);
 assert.equal(copies(store).length,1,'the old copy stays until the release after this one');
 assert.equal(store.list('record_history').filter(h=>h.source_type==='note_conversations').length,0);
 assert.ok(store.get('conversation_messages',real.id),'a message with a role stays');
 assert.equal(store.get('note_conversations',chatRecord.id).state.messages.length,2,'the chat stays');
});
