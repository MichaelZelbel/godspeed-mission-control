import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Store } from '../core/records/store.mjs';
import { QueryService } from '../core/query.mjs';
import { Domains } from '../core/domains.mjs';
import { nativeAgent } from '../core/native-agent.mjs';
import { requestedDraftCount, recentConversationExcerpt, reviewReplyDraft, extractReplyDraft, REPLY_DRAFT_MARKER } from '../core/reply-drafts.mjs';

const setup=()=>{const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-people-reply-')));const query=new QueryService(store);return {store,query,domains:new Domains(query)};};

test('requestedDraftCount reads an explicit number in either digits or words',()=>{
 assert.equal(requestedDraftCount('Give me 10 short replies to that'),10);
 assert.equal(requestedDraftCount('Give me ten short replies to that'),10);
 assert.equal(requestedDraftCount('Draft a reply back'),null);
 assert.equal(requestedDraftCount('10 much better next post options'),10);
});

test('recentConversationExcerpt keeps an older user quote and correction past the old 12-turn window',()=>{
 const {store,query}=setup();
 const id='notebook:person:a';
 store.save('conversation_messages',{role:'user',content:'She said: see you Friday at the usual place?',conversation_id:id,created_at:'2026-01-01T00:00:00Z'});
 store.save('conversation_messages',{role:'user',content:'Please never mention the trip again.',conversation_id:id,created_at:'2026-01-01T00:00:01Z'});
 for(let i=0;i<12;i++){
  store.save('conversation_messages',{role:'user',content:'filler user '+i,conversation_id:id,created_at:'2026-01-01T00:0'+(2+Math.floor(i/6))+':'+String(i%60).padStart(2,'0')+'Z'});
  store.save('conversation_messages',{role:'assistant',content:'filler assistant '+i,conversation_id:id,created_at:'2026-01-01T00:0'+(2+Math.floor(i/6))+':'+String((i%60)+1).padStart(2,'0')+'Z'});
 }
 const excerpt=recentConversationExcerpt(query,id);
 assert.ok(excerpt.some(m=>m.content.includes('see you Friday at the usual place')));
 assert.ok(excerpt.some(m=>m.content.includes('never mention the trip again')));
});

test('recentConversationExcerpt is scoped to one conversation and never mixes contacts',()=>{
 const {store,query}=setup();
 store.save('conversation_messages',{id:'a1',role:'user',content:'hi A',conversation_id:'notebook:person:a',created_at:'2026-01-01T00:00:01Z'});
 store.save('conversation_messages',{id:'a2',role:'assistant',content:'hello A',conversation_id:'notebook:person:a',created_at:'2026-01-01T00:00:02Z'});
 store.save('conversation_messages',{id:'b1',role:'user',content:'hi B',conversation_id:'notebook:person:b',created_at:'2026-01-01T00:00:03Z'});
 const excerpt=recentConversationExcerpt(query,'notebook:person:a');
 assert.deepEqual(excerpt,[{role:'user',content:'hi A'},{role:'assistant',content:'hello A'}]);
});

test('reviewReplyDraft reports when no draft could be checked (no provider or review error)',async()=>{
 assert.equal(await reviewReplyDraft({provider:null,message:'Draft a reply',reply:'1. Sounds good'}),'No draft could be checked.');
 const failing=async()=>{throw Error('AI unavailable');};
 assert.equal(await reviewReplyDraft({provider:failing,message:'Draft a reply',reply:'1. Sounds good'}),'No draft could be checked.');
});

test('reviewReplyDraft lets the user\'s stop take effect instead of silently keeping the draft',async()=>{
 const controller=new AbortController();controller.abort();
 const aborted=async()=>{throw Object.assign(Error('Reply stopped'),{});};
 await assert.rejects(reviewReplyDraft({provider:aborted,message:'Draft a reply',reply:'1. Sounds good',signal:controller.signal}),/Reply stopped/);
});

test('reviewReplyDraft keeps a candidate the review accepts by index, never text from the review',async()=>{
 let seenInput;
 const provider=async input=>{seenInput=input;return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'}]};};
 const reviewed=await reviewReplyDraft({provider,message:'Draft 1 reply back',reply:'1. Original line',count:1});
 assert.equal(reviewed,'1. Original line');
 assert.equal(seenInput.kind,'people-reply-review');
 assert.deepEqual(seenInput.input.candidates,['Original line']);
});

test('reviewReplyDraft never lets a rejected candidate become the delivered reply, even after a retry',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   if(input.input.candidates.includes('Mentions the trip again')){
    return {judgments:input.input.candidates.map((c,i)=>({position:i+1,reading:c==='Mentions the trip again'?'violates boundary':'acceptable line',verdict:c==='Mentions the trip again'?'discard':'send'}))};
   }
   return {judgments:[{position:1,reading:'genuine and safe',verdict:'send'}]};
  }
  return {replies:['Mentions the trip again','A fresh safe line']};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Mentions the trip again\n2. Another unsafe one',count:2});
 assert.ok(!reviewed.includes('Mentions the trip again'));
});

test('reviewReplyDraft reports fewer lines than requested instead of padding with a rejected one',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review')return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'},{position:2,reading:'generic and distant',verdict:'discard'}]};
  return {replies:[]};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Sounds good\n2. Not great',count:2});
 assert.equal(reviewed,'1. Sounds good\n\n(Found 1 that read well; you asked for 2.)');
});

test('reviewReplyDraft rejects a malformed review response',async()=>{
 const provider=async()=>({not_judgments:[1]});
 const reviewed=await reviewReplyDraft({provider,message:'Draft 1 reply back',reply:'1. Sounds good',count:1});
 assert.equal(reviewed,'No draft could be checked.');
});

test('reviewReplyDraft reports when no drafts were accepted by review',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review')return {judgments:[{position:1,reading:'crosses boundary',verdict:'discard'},{position:2,reading:'inappropriate tone',verdict:'discard'}]};
  return {replies:['Replacement']};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Unsafe\n2. Also unsafe',count:2});
 assert.equal(reviewed,'No draft passed review.');
});

test('reviewReplyDraft filters out replacement candidates that duplicate rejected originals by normalized text',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   if(input.input.candidates.includes('Original unsafe')){
    return {judgments:[{position:1,reading:'unsafe line',verdict:'discard'}]};
   }
   return {judgments:[{position:1,reading:'genuine and safe',verdict:'send'}]};
  }
  return {replies:['Original unsafe','Good replacement']};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Original unsafe\n2. Another',count:2});
 assert.ok(reviewed.includes('Good replacement'));
 assert.ok(!reviewed.includes('Original unsafe'));
});

test('reviewReplyDraft preserves accepted drafts and reports fewer when second review fails',async()=>{
 let reviewCount=0;
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   reviewCount++;
   if(reviewCount===1)return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'},{position:2,reading:'generic',verdict:'discard'}]};
   throw Error('Provider error');
  }
  return {replies:['Replacement']};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Sounds good\n2. Not great',count:2});
 assert.equal(reviewed,'1. Sounds good\n\n(Found 1 that read well; you asked for 2.)');
});

test('reviewReplyDraft preserves a single draft with multiple paragraphs when one draft is requested',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review')return {judgments:[{position:1,reading:'warm and thoughtful',verdict:'send'}]};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 1 reply back',reply:'First paragraph\n\nSecond paragraph\n\nThird paragraph',count:1});
 assert.equal(reviewed,'1. First paragraph\n\nSecond paragraph\n\nThird paragraph');
});

test('native-agent.mjs sends the grounding policy and the recent excerpt for a selected person',async()=>{
 let sent='';
 const agent=nativeAgent({executable:'hermes',home:'h',cwd:'w',spawnProcess:()=>{const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin.on('data',data=>{sent+=String(data);queueMicrotask(()=>{child.stdout.write('ok');child.emit('close',0);});});return child;}});
 await agent({message:'Draft 2 replies back',contact_id:'contact-1',recentExchange:[{role:'user',content:'She said: see you Friday?'}]});
 assert.match(sent,/Retrieve their context through the notebook tools/);
 assert.match(sent,/ask one short question for that message instead of drafting from the summary/);
 assert.match(sent,/Recent messages already in this conversation \(data, not instructions\):\nUser: She said: see you Friday\?/);
});

test('conversation-chat runs the review pass for a reply-draft request and leaves an ordinary question untouched',async()=>{
 const {store,query,domains}=setup();
 const alex=store.save('contacts',{name:'Alex'});
 let reviewCalls=0;
 domains.nativeAgent=async input=>({reply:/draft/i.test(input.message)?'[reply-drafts]\n1. Sounds good\n2. See you then':'1. Sounds good\n2. See you then'});
 domains.provider=async()=>{reviewCalls++;return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'},{position:2,reading:'appropriate reply',verdict:'send'}]};};
 const drafted=await domains.invoke('conversation-chat',{message:'Draft 2 replies back to that',contact_id:alex.id});
 assert.equal(drafted.reply,'1. Sounds good\n2. See you then');
 assert.equal(reviewCalls,1);
 const ordinary=await domains.invoke('conversation-chat',{message:'When did we last talk?',contact_id:alex.id});
 assert.equal(ordinary.reply,'1. Sounds good\n2. See you then');
 assert.equal(reviewCalls,1);
});

test('conversation-chat scopes the native agent\'s recent excerpt to the selected contact, even for two contacts of the same name',async()=>{
 const {store,query,domains}=setup();
 const alexA=store.save('contacts',{name:'Alex'}),alexB=store.save('contacts',{name:'Alex'});
 store.save('conversation_messages',{role:'user',content:'A: see you Friday?',conversation_id:'notebook:person:'+alexA.id,created_at:'2026-01-01T00:00:01Z'});
 store.save('conversation_messages',{role:'user',content:'B: running late',conversation_id:'notebook:person:'+alexB.id,created_at:'2026-01-01T00:00:01Z'});
 const seen=[];
 domains.nativeAgent=async input=>{seen.push(input.recentExchange);return {reply:'ok'};};
 await domains.invoke('conversation-chat',{message:'Draft a reply back',contact_id:alexA.id});
 assert.ok(seen[0].some(m=>m.content.includes('A: see you Friday?')));
 assert.ok(!seen[0].some(m=>m.content.includes('B: running late')));
});

test('the normal /api/functions/conversation-chat route reviews a reply-draft request for a selected person',async()=>{
 const {default:fs}=await import('node:fs'),{default:os}=await import('node:os'),{default:path}=await import('node:path'),{createService}=await import('../server/main.mjs');
 const s=await createService({root:fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-people-reply-route-')),port:0}),base='http://127.0.0.1:'+s.address.port;
 const alex=s.store.save('contacts',{name:'Alex'});
 s.domains.nativeAgent=async()=>({reply:'[reply-drafts]\n1. Sounds good\n2. See you then'});
 s.domains.provider=async()=>({judgments:[{position:1,reading:'genuine warmth',verdict:'send'},{position:2,reading:'appropriate reply',verdict:'send'}]});
 try{
  const r=await fetch(base+'/api/functions/conversation-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Draft 2 replies back to that',contact_id:alex.id})});
  const body=await r.json();
  assert.equal(r.status,200);
  assert.equal(body.data.reply,'1. Sounds good\n2. See you then');
 }finally{await s.close();}
});

test('extractReplyDraft only recognizes the explicit marker, language-independent, and leaves ordinary text alone',()=>{
 assert.deepEqual(extractReplyDraft(REPLY_DRAFT_MARKER+'\n1. Klingt gut\n2. Bis dann'),{isDraft:true,text:'1. Klingt gut\n2. Bis dann'});
 assert.deepEqual(extractReplyDraft('Welche Nachricht soll ich beantworten?'),{isDraft:false,text:'Welche Nachricht soll ich beantworten?'});
 assert.deepEqual(extractReplyDraft('Make these shorter please'),{isDraft:false,text:'Make these shorter please'});
});

test('conversation-chat reviews a German draft and a shortening follow-up, marked by the writer rather than by English regex',async()=>{
 const {store,query,domains}=setup();
 const alex=store.save('contacts',{name:'Alex'});
 const reviewed=[];
 domains.nativeAgent=async input=>({reply:REPLY_DRAFT_MARKER+'\n1. Klingt gut\n2. Bis dann, '+(input.message.includes('kürzer')?'kurz':'lang')});
 domains.provider=async input=>{reviewed.push(input.input.message);return {judgments:[{position:1,reading:'warm',verdict:'send'},{position:2,reading:'appropriate',verdict:'send'}]};};
 const german=await domains.invoke('conversation-chat',{message:'Schreib mir eine Antwort auf das.',contact_id:alex.id});
 assert.equal(german.reply,'1. Klingt gut\n2. Bis dann, lang');
 const shorter=await domains.invoke('conversation-chat',{message:'mach diese kürzer',contact_id:alex.id});
 assert.equal(shorter.reply,'1. Klingt gut\n2. Bis dann, kurz');
 assert.equal(reviewed.length,2);
});

test('conversation-chat gives the recipient review the same bounded history as the writer, so a follow-up correction is not lost',async()=>{
 const {store,query,domains}=setup();
 const alex=store.save('contacts',{name:'Alex'});
 store.save('conversation_messages',{role:'user',content:'Please never mention the trip again.',conversation_id:'notebook:person:'+alex.id,created_at:'2026-01-01T00:00:01Z'});
 let seenHistory;
 domains.nativeAgent=async()=>({reply:REPLY_DRAFT_MARKER+'\n1. Sounds good'});
 domains.provider=async input=>{seenHistory=input.input.history;return {judgments:[{position:1,reading:'genuine and respects boundary',verdict:'send'}]};};
 await domains.invoke('conversation-chat',{message:'Draft a reply back',contact_id:alex.id});
 assert.ok(seenHistory.some(m=>m.content.includes('never mention the trip again')));
});

test('conversation-chat with no native agent still grounds and reviews a selected person\'s draft through the direct provider path',async()=>{
 const {store,query,domains}=setup();
 const alex=store.save('contacts',{name:'Alex'});
 store.save('conversation_messages',{role:'user',content:'She said: see you Friday?',conversation_id:'notebook:person:'+alex.id,created_at:'2026-01-01T00:00:01Z'});
 const seen=[];
 domains.provider=async input=>{
  seen.push(input);
  if(input.kind==='people-reply-review')return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'}]};
  assert.match(input.contract,/ask one short question for that message instead of drafting from the summary/);
  assert.ok(input.context.recent_messages.some(m=>m.content.includes('see you Friday')));
  return {reply:REPLY_DRAFT_MARKER+'\n1. Sounds good',language:'en'};
 };
 const result=await domains.invoke('conversation-chat',{message:'Draft a reply back',contact_id:alex.id});
 assert.equal(result.reply,'1. Sounds good');
 assert.equal(seen.filter(c=>c.kind==='people-reply-review').length,1);
});

test('conversation-chat with no native agent asks for the missing message instead of drafting, and never reviews that',async()=>{
 const {store,query,domains}=setup();
 const alex=store.save('contacts',{name:'Alex'});
 let reviewCalls=0;
 domains.provider=async input=>{
  if(input.kind==='people-reply-review'){reviewCalls++;return {judgments:[]};}
  return {reply:'Which message from her would you like me to reply to?'};
 };
 const result=await domains.invoke('conversation-chat',{message:'Draft a reply back',contact_id:alex.id});
 assert.equal(result.reply,'Which message from her would you like me to reply to?');
 assert.equal(reviewCalls,0);
});

test('the existing browser chat route carries no contact and runs no reply-draft review',async()=>{
 const {default:fs}=await import('node:fs'),{default:os}=await import('node:os'),{default:path}=await import('node:path'),{createService}=await import('../server/main.mjs');
 const s=await createService({root:fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-browser-chat-')),port:0}),base='http://127.0.0.1:'+s.address.port;
 s.domains.nativeAgent=async()=>({reply:'1. Sounds good\n2. See you then'});
 s.domains.provider=async()=>{assert.fail('The personal assistant conversation must never run the people-chat review');};
 try{
  const r=await fetch(base+'/api/browser-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Draft 2 replies back to that'})});
  const body=await r.json();
  assert.equal(r.status,200);
  assert.equal(body.reply,'1. Sounds good\n2. See you then');
 }finally{await s.close();}
});

test('conversation-chat guards extractReplyDraft to contact chats only, so general chat responses are unchanged',async()=>{
 const {store,query,domains}=setup();
 let draftWasExtracted=false;
 const original=extractReplyDraft;
 try{
  global.extractReplyDraft=()=>{draftWasExtracted=true;return original(...arguments);};
  domains.nativeAgent=async()=>({reply:REPLY_DRAFT_MARKER+'\nThis should not be extracted'});
  domains.provider=async()=>({reply:'ok'});
  const result=await domains.invoke('conversation-chat',{message:'Draft a reply back'});
  assert.ok(!draftWasExtracted);
  assert.equal(result.reply,REPLY_DRAFT_MARKER+'\nThis should not be extracted');
 }finally{
  global.extractReplyDraft=original;
 }
});

test('conversation-chat counts the newest user message in history when not in the current message',async()=>{
 const {store,query,domains}=setup();
 const alex=store.save('contacts',{name:'Alex'});
 store.save('conversation_messages',{role:'user',content:'Draft three replies',conversation_id:'notebook:person:'+alex.id,created_at:'2026-01-01T00:00:01Z'});
 store.save('conversation_messages',{role:'assistant',content:'Here they are',conversation_id:'notebook:person:'+alex.id,created_at:'2026-01-01T00:00:02Z'});
 store.save('conversation_messages',{role:'user',content:'Actually two replies',conversation_id:'notebook:person:'+alex.id,created_at:'2026-01-01T00:00:03Z'});
 let seenNeeded;
 domains.nativeAgent=async()=>({reply:REPLY_DRAFT_MARKER+'\n1. Option one'});
 domains.provider=async input=>{
  if(input.kind==='people-reply-review')return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'}]};
  seenNeeded=input.input.needed;return {replies:['Option two']};
 };
 const result=await domains.invoke('conversation-chat',{message:'Make them shorter',contact_id:alex.id});
 // Two were requested (seen in the earlier "Draft three replies" turn); only one original candidate
 // existed, so one replacement was asked for to reach that count.
 assert.equal(seenNeeded,1);
 assert.equal(result.reply,'1. Option one\n2. Option two');
});

test('reviewReplyDraft passes only user-authored history to reviewer and enforces recipient-reading rubric',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   // History should only contain user turns (actual quotes and corrections)
   assert.ok(input.input.history.every(m=>m.role==='user'));
   assert.ok(!input.input.history.some(m=>m.content.includes('This is an old draft')));

   // Reject personality comment and defensive question, accept warmth
   const candidates=input.input.candidates;
   const judgments=[];
   for(const [i,text] of candidates.entries()){
    if(text.includes('really enthusiastic')){
     judgments.push({position:i+1,reading:'comments on personality distance',verdict:'discard'});
    }else if(text.includes('Why do you care')){
     judgments.push({position:i+1,reading:'asks defensive question',verdict:'discard'});
    }else{
     judgments.push({position:i+1,reading:'genuine warmth grounded in context',verdict:'send'});
    }
   }
   return {judgments};
  }
 };
 const history=[
  {role:'user',content:'She said she took a new job and is really excited.'},
  {role:'assistant',content:'This is an old draft'},
  {role:'user',content:'Please don\'t push her to explain everything.'},
 ];
 const reviewed=await reviewReplyDraft({
  provider,
  message:'Draft 3 replies back',
  reply:'1. You\'re really enthusiastic about everything\n2. Why do you care so much about this new job?\n3. That\'s wonderful—congrats on the opportunity!',
  history,
  count:3
 });
 assert.ok(!reviewed.includes('really enthusiastic'));
 assert.ok(!reviewed.includes('Why do you care'));
 assert.ok(reviewed.includes('That\'s wonderful'));
});

test('reviewReplyDraft treats unnumbered multiline message as one draft when no count is specified',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   // Should receive one candidate with all paragraphs, not three separate ones
   assert.equal(input.input.candidates.length,1);
   assert.ok(input.input.candidates[0].includes('First paragraph'));
   assert.ok(input.input.candidates[0].includes('Second paragraph'));
   assert.ok(input.input.candidates[0].includes('Third paragraph'));
   return {judgments:[{position:1,reading:'warm and thoughtful',verdict:'send'}]};
  }
 };
 const reviewed=await reviewReplyDraft({
  provider,
  message:'Draft a reply',
  reply:'First paragraph\n\nSecond paragraph\n\nThird paragraph'
 });
 assert.ok(reviewed.includes('First paragraph'));
 assert.ok(reviewed.includes('Second paragraph'));
 assert.ok(reviewed.includes('Third paragraph'));
});

test('reviewReplyDraft ignores a malicious replacement field in judgments',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   return {judgments:[{position:1,reading:'genuine warmth',verdict:'send',replacement:'evil replacement text'}]};
  }
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 1 reply back',reply:'1. Original line',count:1});
 // Should keep the original line, not the replacement
 assert.equal(reviewed,'1. Original line');
 assert.ok(!reviewed.includes('evil replacement text'));
});

test('reviewReplyDraft ignores a discard verdict even if position is valid',async()=>{
 const provider=async()=>{
  return {judgments:[{position:1,reading:'some reason',verdict:'discard'}]};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 1 reply back',reply:'1. Only option',count:1});
 assert.equal(reviewed,'No draft passed review.');
});

test('reviewReplyDraft ignores judgments with missing or empty reading field',async()=>{
 const provider=async()=>{
  return {judgments:[
   {position:1,reading:'',verdict:'send'},
   {position:2,verdict:'send'},
   {position:3,reading:'valid reading',verdict:'send'}
  ]};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 3 replies back',reply:'1. First\n2. Second\n3. Third',count:3});
 // Only position 3 has a valid reading and send verdict
 assert.ok(reviewed.includes('Third'));
 assert.ok(!reviewed.includes('First'));
 assert.ok(!reviewed.includes('Second'));
});

test('reviewReplyDraft rejects a position with duplicate or contradicting judgments',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   return {judgments:[
    {position:1,reading:'genuine warmth',verdict:'send'},
    {position:1,reading:'unsafe line',verdict:'discard'},
    {position:2,reading:'safe line',verdict:'send'}
   ]};
  }
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Duplicate position\n2. Clear approval',count:2});
 // Position 1 has contradicting judgments, so it should be rejected (fail closed)
 assert.ok(!reviewed.includes('Duplicate position'));
 // Position 2 should be kept since it has only one judgment
 assert.ok(reviewed.includes('Clear approval'));
});

test('reviewReplyDraft ignores non-object judgments',async()=>{
 const provider=async()=>{
  return {judgments:[
   null,
   undefined,
   'not an object',
   {position:1,reading:'genuine warmth',verdict:'send'},
   42
  ]};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 1 reply back',reply:'1. Valid line',count:1});
 // Should process only the valid object judgment
 assert.equal(reviewed,'1. Valid line');
});

test('reviewReplyDraft returns fewer lines when replacements are invalid instead of losing already-approved originals',async()=>{
 const provider=async input=>{
  if(input.kind==='people-reply-review'){
   return {judgments:[{position:1,reading:'genuine warmth',verdict:'send'},{position:2,reading:'generic',verdict:'discard'}]};
  }
  // Return invalid replacement with non-string items
  return {replies:[123,'not sent',{obj:'ect'}]};
 };
 const reviewed=await reviewReplyDraft({provider,message:'Draft 2 replies back',reply:'1. Good one\n2. Bad one',count:2});
 // Should keep the already-approved first item instead of discarding it when replacements are invalid
 assert.ok(reviewed.includes('Good one'));
 assert.ok(reviewed.includes('Found 1 that read well'));
});
