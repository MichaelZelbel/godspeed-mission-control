// #1696 and what lay behind it. On a fresh server the notebook's chat page sent the connected model's
// name with every message; the assistant was then asked for it with a key its running program never
// saw, and every first message failed. And a conversation the assistant already has keeps the AI it
// was made with, whatever flags come later, so a person who connected another AI kept getting answers
// from the old one. The stand-in below keeps those rules as Hermes 1.0 does (measured on the public
// 2.0.3 server image, 30 December 2026): one row per named conversation in state.db, creation flags
// used once and then dropped without a word, `/model` and `/reasoning` change its model and effort and
// never the address and the key it was made with.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {nativeAgent,OTHER_AI} from '../core/native-agent.mjs';
import {connectRoutineAI} from '../core/routine-ai.mjs';
import {chatBrain,keptConversation,CHAT_BRAIN_FILE} from '../core/chat-brain.mjs';

function hermes(home){
 const calls=[],db=new DatabaseSync(path.join(home,'state.db'));db.exec('CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY,title TEXT,model TEXT,address TEXT,key TEXT,effort TEXT,stuck INTEGER,model_config TEXT)');
 const configured=()=>{const text=fs.readFileSync(path.join(home,'config.yaml'),'utf8'),get=name=>new RegExp('^[ \\t]+'+name+':[ \\t]*"?([^"\\n]*)"?','m').exec(text)?.[1]||'';return {model:get('default'),address:get('base_url'),key:get('api_key')};};
 const state={failCommands:false};
 const spawnProcess=(exe,args,options)=>{
  const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
  child.stdin.on('data',data=>queueMicrotask(()=>{
   const said=String(data),flag=name=>{const at=args.indexOf(name);return at<0?'':args[at+1];},title=flag('--continue');
   calls.push({said:said.split('\n')[0],whole:said,args,env:options.env});
   const end=(text,code=0,error='')=>{child.stdout.write(JSON.stringify({type:'result',text,...(error?{error}:{})})+'\n');if(error)child.stderr.write(error+'\n');child.emit('close',code);};
   if(state.refuse)return end('',1,'HTTP 401: Incorrect API key provided');
   if(flag('--provider')==='openai-api'&&!state.direct)return end('',1,"No usable credentials found for provider 'openai-api'. Set OPENAI_API_KEY.");
   if(!db.prepare('SELECT 1 FROM sessions WHERE title=?').get(title)){const now=flag('--provider')?{address:options.env.OPENAI_BASE_URL,key:options.env.OPENAI_API_KEY}:configured();db.prepare('INSERT INTO sessions(title,model,address,key,effort,model_config) VALUES(?,?,?,?,?,?)').run(title,flag('--model')||now.model,now.address,now.key,flag('--reasoning'),JSON.stringify({gateway_runtime:{provider:'custom',base_url:now.address}}));}
   const command=/^\/(model|reasoning) (.+)$/.exec(said);
   if(command){
    if(state.confirms)return end('This conversation is long. Confirm the change first.');
    if(state.failCommands)return end('',1,'the gateway is restarting');
    const now=configured(),value=command[2]==='reset'?'':command[2];
    if(command[1]==='model')db.prepare('UPDATE sessions SET model=? WHERE title=?').run(value||now.model,title);
    else db.prepare('UPDATE sessions SET effort=? WHERE title=?').run(value,title);
    return end('switched');
   }
   const row=db.prepare('SELECT * FROM sessions WHERE title=?').get(title);
   if(state.works)child.stdout.write(JSON.stringify({type:'tool_use',name:'terminal'})+'\n');
   if(row.stuck||state.unreachable)return end('',1,row.stuck?row.stuck===2?"This chat can't use the API key it was started with any more.\n\nDetails: launch_credentials_unavailable (model.api_key: changed)":"No usable credentials found for provider 'openai-api'. Set OPENAI_API_KEY.":'the service does not answer');
   end([row.model,row.address,row.key,row.effort].join(' ').trim());
  }));
  return child;
 };
 return {calls,spawnProcess,state,db,close:()=>db.close()};
}
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-chat-brain-')),home=path.join(dir,'home');fs.mkdirSync(home);
 const h=hermes(home);t.after(()=>{h.close();fs.rmSync(dir,{recursive:true,force:true});});
 const providerFile=path.join(dir,'provider.json'),brainFile=path.join(dir,CHAT_BRAIN_FILE);
 // What Settings does with an address, a key and a model.
 const connect=(model,address='https://one.example/v1',key='key-one')=>{const config={url:address+'/chat/completions',key,model};fs.writeFileSync(providerFile,JSON.stringify(config));connectRoutineAI({home,state:dir,config});};
 const agent=(file=brainFile)=>nativeAgent({executable:'hermes',home,cwd:dir,providerFile,brainFile:file,spawnProcess:h.spawnProcess});
 return {...h,dir,home,brainFile,connect,agent};
}
const ask=async(agent,values={})=>(await agent({message:'Hello',conversation_id:'notebook:general',...values})).reply;

test('the first message on a fresh server is answered, also when the page names the connected model',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();
 assert.equal(await ask(agent,{model:'model/a'}),'model/a https://one.example/v1 key-one');
 assert.equal(await ask(agent,{model:'model/a'}),'model/a https://one.example/v1 key-one');
 assert.equal(s.calls.length,2,'a new conversation costs no extra start of the assistant');
 for(const call of s.calls){for(const flag of ['--model','--provider'])assert.equal(call.args.includes(flag),false);assert.notEqual(call.env.OPENAI_API_KEY,'key-one');}
});

const recentMessages=()=>[{role:'user',content:'My cat is called Fiction.'},{role:'assistant',content:'Noted.'}];
const titles=calls=>[...new Set(calls.map(c=>c.args[c.args.indexOf('--continue')+1].slice('godspeed-notebook-'.length+24)))];

test('a conversation goes on with the AI connected later: another model, another address, another key',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent,{recentMessages});
 // Another model of the same connection: the assistant's own conversation goes on.
 s.connect('model/b');assert.equal(await ask(agent,{recentMessages}),'model/b https://one.example/v1 key-one');
 assert.deepEqual(s.calls.map(c=>c.said),['Hello','/model reset','Hello']);assert.deepEqual(titles(s.calls),['']);
 // Another address, then another key: no command can move it there, so a new one takes the messages along.
 s.connect('model/b','https://two.example/v1','key-two');assert.equal(await ask(agent,{recentMessages}),'model/b https://two.example/v1 key-two');
 s.connect('model/b','https://two.example/v1','key-three');assert.equal(await ask(agent,{recentMessages}),'model/b https://two.example/v1 key-three');
 assert.deepEqual(s.calls.slice(3).map(c=>c.said),['Hello','Hello']);assert.deepEqual(titles(s.calls),['','-2','-3']);
 for(const call of s.calls.slice(3))assert.match(call.whole,/User: My cat is called Fiction\.\nAssistant: Noted\./);
 for(const call of s.calls.slice(0,3))assert.doesNotMatch(call.whole,/Fiction/);
 // Nothing changed: the same conversation, nothing but the message, also after a restart of the notebook.
 assert.equal(await ask(s.agent(),{recentMessages}),'model/b https://two.example/v1 key-three');
 assert.equal(s.calls.length,6);assert.deepEqual(titles(s.calls.slice(-1)),['-3']);assert.doesNotMatch(s.calls.at(-1).whole,/Fiction/);
 const kept=fs.readFileSync(s.brainFile,'utf8');assert.doesNotMatch(kept,/key-|example/);
});

test('a conversation from before this version goes on with the AI connected now',async t=>{
 const s=setup(t),before=async()=>{await ask(s.agent());fs.rmSync(s.brainFile);s.calls.length=0;};
 // The same AI: nothing is said but the message. Another model: said once.
 s.connect('model/old');await before();await ask(s.agent(),{recentMessages});assert.deepEqual(s.calls.map(c=>c.said),['Hello']);
 fs.rmSync(s.brainFile);s.calls.length=0;s.connect('model/new');
 const agent=s.agent();assert.equal(await ask(agent,{recentMessages}),'model/new https://one.example/v1 key-one');await ask(agent,{recentMessages});
 assert.deepEqual(s.calls.map(c=>c.said),['/model reset','Hello','Hello']);assert.deepEqual(titles(s.calls),['']);
 // Another address: a new one, with the messages. Its record lost, the newest is the one that goes on.
 fs.rmSync(s.brainFile);s.calls.length=0;s.connect('model/new','https://two.example/v1','key-two');
 assert.equal(await ask(s.agent(),{recentMessages}),'model/new https://two.example/v1 key-two');
 assert.deepEqual(s.calls.map(c=>c.said),['Hello']);assert.deepEqual(titles(s.calls),['-2']);assert.match(s.calls[0].whole,/Fiction/);
 fs.rmSync(s.brainFile);assert.equal(await ask(s.agent(),{recentMessages}),'model/new https://two.example/v1 key-two');assert.deepEqual(titles(s.calls),['-2']);
});

test('a model and an effort the person picks are used in a conversation that exists, and taken back again',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent);
 assert.equal(await ask(agent,{model:'model/other',effort:'high'}),'model/other https://one.example/v1 key-one high');
 assert.equal(await ask(agent,{model:'model/other',effort:'high'}),'model/other https://one.example/v1 key-one high');
 assert.equal(await ask(agent),'model/a https://one.example/v1 key-one');
 assert.deepEqual(s.calls.map(c=>c.said),['Hello','/model model/other','/reasoning high','Hello','Hello','/model reset','/reasoning reset','Hello']);
 // In a new conversation the pick is part of making it.
 assert.equal(await ask(agent,{conversation_id:'notebook:second',model:'model/other',effort:'low'}),'model/other https://one.example/v1 key-one low');
 assert.equal(s.calls.at(-1).said,'Hello');assert.equal(s.calls.length,9);
});

test('a move that fails still sends the message, and the next message tries again',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent);s.connect('model/b');
 s.state.failCommands=true;assert.equal(await ask(agent),'model/a https://one.example/v1 key-one');
 s.state.failCommands=false;assert.equal(await ask(agent),'model/b https://one.example/v1 key-one');
});

// Measured on 2.0.3: a conversation its page began was begun with a provider of its own, whose key
// nothing can change, so it answers with "No usable credentials" for ever.
test('a conversation that holds a key of its own is begun anew once, with the messages the notebook keeps',async t=>{
 const s=setup(t);s.connect('model/a');await ask(s.agent());fs.unlinkSync(s.brainFile);s.db.exec("UPDATE sessions SET stuck=1,model_config=NULL");s.calls.length=0;
 const agent=s.agent();
 assert.equal(await ask(agent,{recentMessages}),'model/a https://one.example/v1 key-one');
 assert.deepEqual(s.calls.map(c=>c.said),['Hello','Hello']);
 assert.doesNotMatch(s.calls[0].whole,/Fiction/);assert.match(s.calls[1].whole,/Fiction/);
 // It stays in the new one, which changes its model like any other.
 assert.equal(await ask(agent,{recentMessages}),'model/a https://one.example/v1 key-one');s.connect('model/b');
 assert.equal(await ask(agent,{recentMessages}),'model/b https://one.example/v1 key-one');
 assert.deepEqual(s.calls.slice(2).map(c=>c.said),['Hello','/model reset','Hello']);assert.deepEqual(titles(s.calls.slice(1)),['-2']);
});

test('a conversation whose key is gone after a restart of the assistant is begun anew, unless work was done',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent,{recentMessages});s.db.exec('UPDATE sessions SET stuck=2');
 // The assistant had begun to work for this message: asked again it could do the work twice.
 s.state.works=true;await assert.rejects(ask(agent,{recentMessages}));assert.equal(s.calls.length,2);
 s.state.works=false;assert.equal(await ask(agent,{recentMessages}),'model/a https://one.example/v1 key-one');
 assert.equal(s.calls.length,4);assert.deepEqual(titles(s.calls.slice(-1)),['-2']);assert.match(s.calls.at(-1).whole,/Fiction/);
});

test('a refused key is said as it is in a conversation this version knows, and tried anew once in one from before',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent,{recentMessages});s.state.refuse=true;
 await assert.rejects(ask(agent,{recentMessages}),/key|sign-in/);assert.equal(s.calls.length,2);
 fs.rmSync(s.brainFile);await assert.rejects(ask(s.agent(),{recentMessages}),/key|sign-in/);assert.equal(s.calls.length,4);
});

test('a model change the assistant politely refuses is made in a new conversation, never recorded as done',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent,{recentMessages});s.state.confirms=true;
 assert.equal(await ask(agent,{recentMessages,model:'model/other'}),'model/other https://one.example/v1 key-one');
 assert.deepEqual(s.calls.map(c=>c.said),['Hello','/model model/other','Hello']);assert.deepEqual(titles(s.calls),['','-2']);assert.match(s.calls[2].whole,/Fiction/);
});

test('a new key of a named service keeps the conversation, whose key the assistant reads itself',async t=>{
 const s=setup(t);s.connect('model/a','https://openrouter.ai/api/v1','key-one');const agent=s.agent();await ask(agent,{recentMessages});
 s.connect('model/a','https://openrouter.ai/api/v1','key-two');assert.match(fs.readFileSync(path.join(s.home,'.env'),'utf8'),/key-two/);await ask(agent,{recentMessages});
 assert.deepEqual(s.calls.map(c=>c.said),['Hello','Hello']);assert.deepEqual(titles(s.calls),['']);
});

test('an AI that does not answer is said as it is, and no conversation is begun anew for it',async t=>{
 const s=setup(t);s.connect('model/a');const agent=s.agent();await ask(agent);s.state.unreachable=true;s.calls.length=0;
 await assert.rejects(ask(agent),/The AI request failed/);assert.equal(s.calls.length,1);
 // Nor for one from before this record: something may have been done for the message already.
 const kept=fs.readFileSync(s.brainFile);fs.rmSync(s.brainFile);await assert.rejects(ask(agent),/The AI request failed/);assert.equal(s.calls.length,2);fs.writeFileSync(s.brainFile,kept);
 s.state.unreachable=false;assert.equal(await ask(agent),'model/a https://one.example/v1 key-one');
 assert.equal(JSON.parse(fs.readFileSync(s.brainFile,'utf8'))[s.calls[0].args[s.calls[0].args.indexOf('--continue')+1]].part,undefined);
});

test('a store that cannot be read counts as a conversation that exists; no store is none',t=>{
 const s=setup(t);assert.equal(keptConversation(s.home,'x'),null);assert.equal(keptConversation(path.join(s.dir,'nowhere'),'x'),null);
 const odd=path.join(s.dir,'odd');fs.mkdirSync(odd);fs.writeFileSync(path.join(odd,'state.db'),'not a database');assert.equal(keptConversation(odd,'x').part,1);
 for(const title of ['x','x-2','x-10','x-1','x-02','x-y','xx-90'])s.db.prepare('INSERT INTO sessions(title,model) VALUES(?,?)').run(title,'model of '+title);
 assert.deepEqual(keptConversation(s.home,'x'),{part:10,model:'model of x-10',provider:'',address:''});
 // An answer of the backup AI does not say where the conversation points.
 s.db.prepare("UPDATE sessions SET model_config=? WHERE title='x-10'").run(JSON.stringify({gateway_runtime:{provider:'openrouter',base_url:'https://backup.example/v1',fallback_active:true}}));
 assert.equal(keptConversation(s.home,'x').provider,'');
 // A damaged record of ours is read as none, never as an error in the chat.
 fs.writeFileSync(s.brainFile,'{"cut');s.connect('model/a');assert.deepEqual(chatBrain({home:s.home,file:s.brainFile}).plan('new').commands,[]);
});

test('where the assistant has another AI than Settings, a picked model is asked of the one it belongs to, or the chat says why not',async t=>{
 const {connect,agent,calls,state,dir}=setup(t),ask=agent();connect('own','https://own.example/v1','own-key');
 fs.writeFileSync(path.join(dir,'provider.json'),JSON.stringify({url:'https://settings.example/v1/chat/completions',key:'settings-key',model:'small'}));
 assert.equal((await ask({message:'One',conversation_id:'c'})).reply,'own https://own.example/v1 own-key');
 // The running assistant never sees this child's key: said once, in words that help, and the chat goes on where it was.
 let before=calls.length;
 await assert.rejects(ask({message:'Two',conversation_id:'c',model:'large'}),{message:OTHER_AI('large','own')});
 assert.equal(calls.length,before+1);
 assert.equal((await ask({message:'Three',conversation_id:'c'})).reply,'own https://own.example/v1 own-key');
 // One that answers in the child itself uses it, in a conversation of its own, and comes back.
 state.direct=true;
 assert.equal((await ask({message:'Four',conversation_id:'c',model:'large'})).reply,'large https://settings.example/v1 settings-key');
 before=calls.length;
 assert.equal((await ask({message:'Five',conversation_id:'c',model:'large'})).reply,'large https://settings.example/v1 settings-key');
 assert.equal(calls.length,before+1,'the second message with the same pick begins nothing anew');
 assert.equal((await ask({message:'Six',conversation_id:'c'})).reply,'own https://own.example/v1 own-key');
});
