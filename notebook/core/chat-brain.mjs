// WHICH AI A KEPT CONVERSATION ANSWERS WITH (#1696, 30 December 2026).
//
// The assistant (Hermes) keeps the model, the address and the key a named conversation was made with,
// and says nothing when it is later asked with others: `--continue <name> --create-if-missing` drops
// the flags of an existing conversation. So a person who connected another AI in Settings kept talking
// to the old one, with the old key, in every conversation they already had, while Settings said
// "Connected"; and a model picked under the chat was ignored from the second message on.
//
// That holds for an AI connected by address and key. The key of a named service (OpenRouter, OpenAI and
// the like) stands in the assistant's own .env, and its conversations take a new one by themselves.
//
// Another model of the same connection is said with Hermes' own `/model` and `/reasoning`, which keep
// what was said; each costs a start of the assistant (about 3.5 seconds). `/model` cannot take a
// conversation to another address or key: for an AI connected by address it changes the model's name
// and goes on asking the old address (measured on the public 2.0.3 image). So when the connection
// changed, the next message begins a new conversation with the assistant, and the notebook hands it
// the messages it keeps of this one (native-agent.mjs). The person sees one conversation.
//
// What each conversation was last told is kept beside the notebook's other machine state, with a hash
// of the connection in it and never the key.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {atomic} from './records/store.mjs';
import {homeAI} from './routine-ai.mjs';

export const CHAT_BRAIN_FILE='chat-ai.json';
const MOST_KEPT=500;
const connection=({provider,base_url,key})=>createHash('sha256').update(JSON.stringify([provider,base_url,...(provider==='custom'?[key]:[])])).digest('hex').slice(0,24);

// The newest conversation the assistant has under this name or one begun after it (name-2, name-3 ...):
// its number, and the provider, address and model its last answer came from where Hermes says so.
// None is null. A store that cannot be read counts as a conversation nothing is known of: telling a
// new one its model costs a moment, leaving an old one costs the answer.
export function keptConversation(home,name){
 const file=path.join(home,'state.db');if(!fs.existsSync(file))return null;
 let db;try{
  db=new DatabaseSync(file,{readOnly:true});let newest=null;
  for(const row of db.prepare('SELECT * FROM sessions WHERE title=? OR (title>? AND title<?)').all(name,name+'-',name+'.')){
   const part=row.title===name?1:Number(/^-([2-9]|[1-9]\d+)$/.exec(row.title.slice(name.length))?.[1]);
   if(part&&part>(newest?.part||0))newest={part,row};
  }
  if(!newest)return null;
  let ran={};try{ran=JSON.parse(newest.row.model_config||'{}').gateway_runtime||{};}catch{}
  // An answer of the backup AI says nothing about where the conversation itself points.
  if(ran.fallback_active)ran={};
  return {part:newest.part,model:newest.row.model||'',provider:ran.provider||'',address:ran.base_url||''};
 }catch{return {part:1,model:'',provider:'',address:''};}finally{try{db?.close();}catch{}}
}

const modelOf=(home,title)=>{let db;try{db=new DatabaseSync(path.join(home,'state.db'),{readOnly:true});return db.prepare('SELECT model FROM sessions WHERE title=?').get(title)?.model||'';}catch{return '';}finally{try{db?.close();}catch{}}};

// Whether a conversation from before this record points somewhere else than the home does now. Only
// for the providers Settings writes, whose names Hermes repeats as they are; of any other (an app
// sign-in, a provider of the person's own) nothing is concluded.
const WRITTEN_BY_SETTINGS=new Set(['custom','openrouter','openai-api','anthropic','gemini']);
const plain=address=>String(address||'').replace(/\/+$/,'');
const elsewhere=(kept,ai)=>WRITTEN_BY_SETTINGS.has(ai.provider)&&!!kept.provider&&(kept.provider!==ai.provider||(!!ai.base_url&&!!kept.address&&plain(kept.address)!==plain(ai.base_url)));

// file: where it is kept; without one (a test, a one-off run) it is remembered while the program runs.
export function chatBrain({home,file}){
 let memory={};
 const read=()=>{if(!file)return memory;try{const kept=JSON.parse(fs.readFileSync(file,'utf8'));return kept&&typeof kept==='object'&&!Array.isArray(kept)?kept:{};}catch{return {};}};
 return {
  // How this message is asked: in the assistant's conversation `title`, with `flags` when the message
  // makes it. `begins` says that it goes on from an earlier one, so it needs the messages kept of it.
  // `commands` come first when only the model or the effort changed, and `stayed` says afterwards
  // whether the assistant left the model as it was: it refuses politely (a very long conversation wants
  // a confirmation first), so its answer is no proof. `fresh` is the conversation to begin instead then,
  // or when this one cannot use its key any more; `known` whether this record had it. `other` is the
  // connection of a model picked from another AI than the home's, which makes a conversation of its own.
  plan(name,{model='',effort='',other=null}={}){
   const ai=other||homeAI(home),last=read()[name],kept=last?null:keptConversation(home,name),part=last?.part||kept?.part||1;
   const title=n=>n>1?name+'-'+n:name,told=n=>({ai:connection(ai),model:model||ai.model,effort,...(n>1?{part:n}:{})});
   const flags=[...(model?['--model',model]:[]),...(effort?['--reasoning',effort]:[])];
   if(!last&&!kept)return {title:name,now:told(1),flags,commands:[],known:true};
   const anew=()=>{const next=Math.max(part,last?keptConversation(home,name)?.part||1:part)+1;return {title:title(next),now:told(next),flags,commands:[],known:true,begins:true};};
   if(last?last.ai!==connection(ai):elsewhere(kept,ai))return anew();
   const now=told(part),commands=[];
   if(last?last.model!==now.model:now.model&&kept.model!==now.model)commands.push('/model '+(model||'reset'));
   if(last?last.effort!==effort:effort)commands.push('/reasoning '+(effort||'reset'));
   const stayed=()=>{const model=modelOf(home,title(part));return !!model&&model!==now.model&&model===(last||kept).model;};
   return {title:title(part),now,flags:[],commands,stayed,fresh:anew,known:!!last,...(!last&&part>1?{begins:true}:{})};
  },
  // Called once the conversation answered with it, so a failed switch is tried again next time.
  told(name,now){
   const kept=read(),last=kept[name];if(last&&last.ai===now.ai&&last.model===now.model&&last.effort===now.effort&&last.part===now.part)return;
   delete kept[name];kept[name]=now;
   const names=Object.keys(kept);for(const old of names.slice(0,Math.max(0,names.length-MOST_KEPT)))delete kept[old];
   memory=kept;if(file)try{atomic(file,JSON.stringify(kept)+'\n');}catch(error){console.error('Godspeed Mission Control: which AI a conversation uses could not be kept:',error.message);}
  },
 };
}
