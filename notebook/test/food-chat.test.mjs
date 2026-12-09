import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {Domains} from '../core/domains.mjs';
import {chatContext} from '../core/chat-context.mjs';
import {trackers,entries} from '../core/trackers.mjs';
import {resetLimits} from '../core/food-products.mjs';
import {withTable} from './food-fixture.mjs';
import {createHash} from 'node:crypto';import {conversationOperations} from '../core/personal-operations.mjs';

// The food tracker in the notebook's own chat (D-321 step 5), with a stand-in model: the model is given
// the table's candidates with their ids, the checks are the notebook's own, and the answer is the
// server's line, every number from code.
async function fixture(now='2026-10-12T10:00:00Z'){
 process.env.GODSPEED_NOW=now;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-food-chat-')),store=new Store(root),query=new QueryService(store),domains=new Domains(query);
 store.save('settings',{id:'installation',timezone:'Europe/Berlin'});await withTable(root);
 return {root,store,query,domains,op:input=>domains.invoke('personal-operation',input)};
}
test.after(()=>{delete process.env.GODSPEED_NOW;});
let n=0;
function say(domains,message,ops,{reply='Okay!',language='en'}={}){
 const calls=[];domains.provider=async input=>{calls.push(input.kind);if(input.kind==='reply-language')return {lines:input.input.lines};return {reply,language,operations:ops.map(o=>({source_quote:message,...o}))};};
 return domains.invoke('conversation-chat',{message,conversation_id:'c1',request_id:'r'+(++n)}).then(r=>({...r,calls}));
}
const food=store=>trackers(store).find(c=>c.tracker.specialist==='food');
const refused=async(domains,message,ops)=>{await assert.rejects(say(domains,message,ops),/explicit request|you said|you named|one you|yourself|Say |barcode up by itself/);};

test('setup, the answer with yes, the target, lunch and the day answer with the server\'s lines',async()=>{
 const f=await fixture();
 const context=chatContext(f.query,{message:'track food, tofu with half a pack of rice',conversation_id:'c1'});
 const tofu=context.personal.food.candidates.find(c=>c.query==='tofu');
 assert.equal(tofu.foods[0].id,'H861000','the model is given the table\'s tofu with its id');
 assert.ok(context.personal.food.candidates.find(c=>c.query==='rice').foods.some(x=>x.id==='C352000'));
 let r=await say(f.domains,'track food, tofu with half a pack of rice',[{type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200,assumed:true},{food:'C352000',item:'rice',count:0.5,unit:'pack'}]}],{reply:'Tracked, about 640 kcal!'});
 assert.match(r.reply,/^Start a food tracker\? .* How big was the pack of rice\?$/);
 assert.equal(food(f.store),undefined);
 const id=chatContext(f.query,{message:'250 g, and yes',conversation_id:'c1'}).personal.food.proposals[0].id;
 r=await say(f.domains,'250 g, and yes',[{type:'tracker-create',proposal_id:id,answers:[{grams:250}]}]);
 assert.equal(r.reply,'Tracked: tofu 200 g (assumed), rice 125 g: 669 kcal, 41 g protein. Say "set my food target" when you want a daily target.');
 r=await say(f.domains,'set my food target: I am a woman, 34, 168 cm, 70 kg, lightly active, and I want to lose weight',[{type:'food',action:'target',sex:'female',age:34,height_cm:168,weight_kg:70,activity:'light',goal:'lose'}]);
 assert.match(r.reply,/^Your daily target: 1,451 kcal, 105 g protein, 41 g fat and 165 g carbohydrates\./);
 const lunch=chatContext(f.query,{message:'track lunch, two eggs and a slice of rye bread',conversation_id:'c1'}).personal.food.candidates;
 assert.ok(lunch.find(c=>c.query==='eggs').foods.some(x=>x.id==='E111100'));assert.ok(lunch.find(c=>c.query==='rye bread').foods.some(x=>x.id==='B271000'));
 r=await say(f.domains,'track lunch, two eggs and a slice of rye bread',[{type:'food',action:'track',meal:'lunch',items:[{food:'E111100',item:'eggs',count:2,unit:'egg',grams:120,assumed:true},{food:'B271000',item:'rye bread',count:1,unit:'slice',grams:50,assumed:true}]}],{reply:'Yum, 300 kcal.'});
 assert.equal(r.reply,'Tracked: eggs 120 g (assumed), rye bread 50 g (assumed): 271 kcal, 20 g protein. 511 kcal left today, 45 g protein to go.');
 r=await say(f.domains,'what did I eat today?',[{type:'food',action:'today'}],{reply:'Lots of things!'});
 assert.match(r.reply,/^Today: tofu 200 g, rice 125 g, eggs 120 g, rye bread 50 g\. Together 940 kcal/);
});

test('German in, German out, without a second call',async()=>{
 const f=await fixture();
 const held=await say(f.domains,'track Frühstück, 60 g Haferflocken',[{type:'food',action:'track',meal:'breakfast',items:[{food:'C133000',item:'Haferflocken',grams:60}]}],{language:'de'});
 assert.match(held.reply,/^Einen Ernährungs-Tracker starten\? .* Ich habe mir diese Mahlzeit gemerkt\.$/);
 const id=chatContext(f.query,{message:'ja',conversation_id:'c1'}).personal.food.proposals[0].id;
 const r=await say(f.domains,'ja',[{type:'tracker-create',proposal_id:id}],{language:'de'});
 assert.equal(r.reply,'Erfasst: Haferflocken 60 g: 209 kcal, 8 g Eiweiß. Sag "setz mein Ernährungsziel", wenn du ein Tagesziel möchtest.');
 assert.ok(!r.calls.includes('reply-language'),'written in German by code, no rewrite');
});

test('refusals: a food she did not name, grams she did not say, an age she did not give, a quoted or refused "track"',async()=>{
 const f=await fixture();
 const held=await f.op({type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200}]});await f.op({type:'tracker-create',proposal_id:held.proposal_id});
 await refused(f.domains,'track lunch, two eggs',[{type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200,assumed:true}]}]);
 await refused(f.domains,'track lunch, tofu',[{type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:250}]}]);
 await refused(f.domains,'set my food target, I am a woman',[{type:'food',action:'target',sex:'female',age:34}]);
 await refused(f.domains,'if I said track food, tofu, what would happen?',[{type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200,assumed:true}]}]);
 await refused(f.domains,"don't track my lunch",[{type:'food',action:'track',meal:'lunch',items:[{food:'H861000',item:'tofu',grams:200,assumed:true}]}]);
 await refused(f.domains,'show me my lunch',[{type:'food',action:'settings',numbers:false}]);
 await refused(f.domains,'track food 4008400401621',[{type:'food',action:'barcode',code:'4008400401621'}]);
 assert.equal(entries(f.store,food(f.store)).length,1,'nothing was written');
});

test('stop showing calories, and a barcode in the message is looked up before the model answers',async()=>{
 const f=await fixture();resetLimits();
 const held=await f.op({type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200}]});await f.op({type:'tracker-create',proposal_id:held.proposal_id});
 let r=await say(f.domains,'stop showing calories',[{type:'food',action:'settings',numbers:false}]);
 assert.match(r.reply,/^Done: no more calories or other numbers in my food replies\./);
 const calls=[];f.domains.foodFetcher=async(url,init)=>{calls.push({url:String(url),ua:init.headers['User-Agent']});return new Response(JSON.stringify({status:1,product:{code:'4008400401621',product_name:'Nutella',brands:'Ferrero',nutriments:{'energy-kcal_100g':539,proteins_100g:6.3,fat_100g:30.9,carbohydrates_100g:57.5}}}));};
 let seen=null;f.domains.provider=async input=>{if(input.kind!=='conversation-chat')return {lines:[]};seen=input.context.personal.food;return {reply:'ok',language:'en',operations:[{type:'food',action:'track',source_quote:'track 20 g of 4008400401621',items:[{food:'off:4008400401621',item:'Nutella',grams:20}]}]};};
 r=await f.domains.invoke('conversation-chat',{message:'track 20 g of 4008400401621',conversation_id:'c1',request_id:'bar'});
 assert.equal(calls.length,1);assert.equal(calls[0].ua,'GodspeedMissionControl/2.0 (https://godspeedmissioncontrol.com)');
 assert.ok(seen.candidates.some(c=>c.products.some(p=>p.id==='off:4008400401621')),'the model was given the product');
 assert.equal(r.reply,'Tracked: Nutella.','numbers stay off');
});

// Issue #729: a chat message that names no food, barcode or product makes no request to Open Food
// Facts or the BLS, even when it carries a number shaped like a barcode, and even for a person who
// keeps a food tracker. Every request either way is caught: the chat's food fetcher and the global one.
test('a message with no food in it reaches neither Open Food Facts nor the BLS',async()=>{
 const hosts=[],realFetch=globalThis.fetch;
 const spy=async url=>{hosts.push(new URL(String(url)).hostname);return new Response(JSON.stringify({status:0}));};
 globalThis.fetch=spy;
 try{
  for(const tracker of [false,true]){
   const f=await fixture();resetLimits();f.domains.foodFetcher=spy;
   if(tracker){const held=await f.op({type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200}]});await f.op({type:'tracker-create',proposal_id:held.proposal_id});}
   let seen;f.domains.provider=async input=>{if(input.kind==='conversation-chat')seen=input.context.personal;return {reply:'ok',language:'en',lines:input.input?.lines,operations:[]};};
   // 96385074 and 4008400401621 are real barcodes by their check digit; 20261118 and 100000000 are not.
   for(const message of ['Raise my AI spending limit to 100000000 cents, account 96385074','Watch the domain shop4008400401621.com for me','Is example.com free since 20261118?']){
    await f.domains.invoke('conversation-chat',{message,conversation_id:'c1',request_id:'nofood'+(++n)});
    if(!tracker)assert.equal(seen.food,null,'no food context for: '+message);
   }
  }
  assert.deepEqual(hosts,[],'no request to Open Food Facts or the BLS');
  const f=await fixture();resetLimits();f.domains.foodFetcher=spy;f.domains.provider=async()=>({reply:'ok',language:'en',operations:[]});
  await f.domains.invoke('conversation-chat',{message:'track 20 g of 4008400401621',conversation_id:'c1',request_id:'withfood'});
  assert.deepEqual(hosts,['world.openfoodfacts.org'],'a barcode named with food is still looked up');
 }finally{globalThis.fetch=realFetch;}
});

// Issue #729, sent back: a barcode she pastes or scans on its own, or beside a product or brand name, is
// still looked up, and its product reaches the model as a candidate, with a food tracker or without one.
test('a bare or branded barcode is still looked up and given to the model',async()=>{
 const products={'4008400401621':'Nutella','4000417025005':'Ritter Sport'};
 for(const tracker of [true,false])for(const [message,code] of [['4008400401621','4008400401621'],['Nutella 4008400401621','4008400401621'],['Ritter Sport 4000417025005.','4000417025005']]){
  // A fresh notebook for each message: a looked-up product is cached and not fetched again.
  const f=await fixture();resetLimits();
  if(tracker){const held=await f.op({type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200}]});await f.op({type:'tracker-create',proposal_id:held.proposal_id});}
  const hosts=[];f.domains.foodFetcher=async url=>{url=new URL(String(url));hosts.push(url.hostname);const code=url.pathname.match(/\d{8,14}/)[0];return new Response(JSON.stringify({status:1,product:{code,product_name:products[code],nutriments:{'energy-kcal_100g':500,proteins_100g:6,fat_100g:30,carbohydrates_100g:50}}}));};
  let seen;f.domains.provider=async input=>{if(input.kind==='conversation-chat')seen=input.context.personal.food;return {reply:'ok',language:'en',lines:input.input?.lines,operations:[]};};
  await f.domains.invoke('conversation-chat',{message,conversation_id:'c1',request_id:'bare'+(++n)});
  assert.deepEqual(hosts,['world.openfoodfacts.org'],`looked up once for: ${message} (tracker: ${tracker})`);
  assert.ok(seen?.candidates.some(c=>c.products.some(p=>p.id==='off:'+code)),`the model was given the product for: ${message} (tracker: ${tracker})`);
 }
});

// A new device has no food table: the chat fetches it first, outside the transaction, then tracks the
// meal and saves a receipt with the real result (9 December 2026). Until then the meal was lost and the
// receipt said it was done.
test('food tracked in the chat on a device without the table is saved, with its real receipt',async()=>{
 const zip=fs.readFileSync(new URL('./fixtures/bls-4.0/BLS_4_0_2025_DE.zip',import.meta.url)),sha256=createHash('sha256').update(zip).digest('hex');
 const f=await fixture();resetLimits();
 const held=await f.op({type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200}]});await f.op({type:'tracker-create',proposal_id:held.proposal_id});
 const before=entries(f.store,food(f.store)).length;
 fs.rmSync(path.join(f.root,'.godspeed','food'),{recursive:true,force:true});
 let fetched=0;Object.assign(f.domains,{foodEnv:{},foodFetcher:async()=>{fetched++;return new Response(zip);},foodSha256:sha256});
 const r=await say(f.domains,'track dinner, 150 g tofu',[{type:'food',action:'track',meal:'dinner',items:[{food:'H861000',item:'tofu',grams:150}]}]);
 assert.equal(fetched,1,'the table was fetched once');
 assert.equal(entries(f.store,food(f.store)).length,before+1,'the meal was saved');
 assert.match(r.reply,/Tracked/);
 const receipt=f.store.list('command_receipts').find(x=>x.operation==='food'&&x.state==='verified'&&x.result&&x.id.startsWith('personal-')&&Object.keys(x.result).length);
 assert.ok(receipt&&typeof receipt.result.then!=='function','the receipt holds the real result, not an empty one');
});

test('a download that fails answers plainly and saves neither a meal nor a receipt',async()=>{
 const f=await fixture();resetLimits();
 const held=await f.op({type:'food',action:'track',items:[{food:'H861000',item:'tofu',grams:200}]});await f.op({type:'tracker-create',proposal_id:held.proposal_id});
 const before=entries(f.store,food(f.store)).length,receipts=f.store.list('command_receipts').length;
 fs.rmSync(path.join(f.root,'.godspeed','food'),{recursive:true,force:true});
 Object.assign(f.domains,{foodEnv:{},foodFetcher:async()=>{throw new Error('offline');}});
 await assert.rejects(say(f.domains,'track dinner, 150 g tofu',[{type:'food',action:'track',meal:'dinner',items:[{food:'H861000',item:'tofu',grams:150}]}]),/food table could not be fetched/);
 assert.equal(entries(f.store,food(f.store)).length,before);assert.equal(f.store.list('command_receipts').length,receipts,'no receipt');
});

test('a result that is still a Promise inside the transaction throws and leaves no receipt',()=>{
 return fixture().then(f=>{
  const message='track dinner, 150 g tofu',op={type:'food',action:'track',meal:'dinner',items:[{food:'H861000',item:'tofu',grams:150}],source_quote:message};
  const receipts=f.store.list('command_receipts').length;
  // The trial run on a copy and the real transaction both refuse a Promise: here a food lookup that waits.
  f.domains.foodEnv={};f.domains.foodFetcher=()=>new Promise(()=>{});fs.rmSync(path.join(f.root,'.godspeed','food'),{recursive:true,force:true});
  assert.throws(()=>conversationOperations(f.domains,{message,conversation_id:'c9',request_id:'p1'},[op]),/not finished yet/);
  assert.equal(f.store.list('command_receipts').length,receipts,'no receipt for work not done');
 });
});
