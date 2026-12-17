import fs from 'node:fs';
import path from 'node:path';
import {atomic} from './records/store.mjs';
import {setConfigValue,readConfigValue,deleteConfigValue,withHermesConfigLock,publishHermesConfig} from './hermes-config.mjs';
import {telegramInHermes} from './starting-routines.mjs';

// STICKERS IN SETTINGS (2.0.0-beta.45.3, ticket 03). The hermes-telegram-stickers plugin comes with
// every install (ticket 01); this is where its owner chooses which set speaks, or none. The choice is
// the plugin's own settings in Hermes' config.yaml, plugins.entries.hermes-telegram-stickers.settings,
// which is where `hermes plugins config` writes them and where the plugin reads them:
//   set        speedy (the plugin's default), bit or mochi
//   platforms  where a sticker is sent; "none" means nowhere, for a reply's tag and for send_tag alike
//
// OFF is platforms: "none" and nothing else: the plugin stays enabled, so a tag the assistant writes is
// still taken out of the reply, and the brief's and the questions' stickers (ticket 02, which ask the
// plugin through send_tag) stay away too. The platforms the owner had are remembered in
// <state>/stickers.json and written back when a set is picked again; with none to restore, the
// setting is taken out, which is the plugin's default (telegram).
//
// WHAT THE OWNER SET BY HAND IS HIS: a set name that is none of the three (their own set) is shown as
// the current choice ("own") and left alone until another is picked; their own tags and their platforms
// are never rewritten, except that Off and the way back from Off change platforms as above.
export const PLUGIN='hermes-telegram-stickers';
export const STICKER_SETS=[
 {id:'speedy',label:'Speedy',words:'Speedy is Godspeed\'s own character, and the set you get unless you choose another.'},
 {id:'bit',label:'Bit',words:'Bit is the second Godspeed sticker set.'},
 {id:'mochi',label:'Mochi',words:'Mochi is the third Godspeed sticker set.'},
 {id:'off',label:'Off',words:'No stickers are sent; the assistant\'s answers, your morning brief and its questions come as words only.'},
];
const SETS=['speedy','bit','mochi'];
const FILE='stickers.json';
const key=name=>['plugins','entries',PLUGIN,'settings',name];
const unquote=v=>typeof v==='string'?v.trim().replace(/^(["'])(.*)\1$/,'$2').trim():'';
const read=file=>{try{return fs.readFileSync(file,'utf8').replace(/^﻿/,'');}catch{return '';}};

// The platforms setting as the plugin reads it: a comma list, a YAML flow list or a block list, in quotes or not.
function platformList(raw){
 if(raw===null||raw==='')return [];
 const items=Array.isArray(raw)?raw:String(raw).trim().replace(/^(["'])(.*)\1$/,'$2').replace(/^\[(.*)\]$/,'$1').split(',');
 return items.map(item=>unquote(String(item)).toLowerCase()).filter(Boolean);
}
const isOff=config=>platformList(readConfigValue(config,key('platforms'))).includes('none');

// What the config says the choice is: speedy, bit, mochi, off, or "own" (a set the owner named by hand).
export function stickerChoice(config){
 const set=unquote(readConfigValue(config,key('set'))||'')||'speedy',lower=set.toLowerCase();
 const choice=isOff(config)?'off':SETS.includes(lower)?lower:'own';
 return {choice,set:SETS.includes(lower)?lower:set};
}

// The config with `id` chosen. `before` is what the owner's platforms setting held before Off, as it
// was written (null: there was none), to be written back when a set is picked after Off. The answer's
// `before` is set only when this call turned Off on, so the caller knows what to keep.
export function withStickerChoice(config,id,{before}={}){
 if(![...SETS,'off'].includes(id))throw Error('Choose Speedy, Bit, Mochi or Off.');
 let text=String(config||'');
 if(id==='off'){
  if(isOff(text))return {text,before:undefined};
  const raw=readConfigValue(text,key('platforms')),was=Array.isArray(raw)?'['+raw.join(', ')+']':raw===''?null:raw;
  return {text:setConfigValue(text,key('platforms'),'"none"'),before:was};
 }
 if(isOff(text))text=typeof before==='string'&&before?setConfigValue(text,key('platforms'),before):deleteConfigValue(text,key('platforms'));
 const now=stickerChoice(text);
 // The set the owner already has, in their own spelling, is not written again.
 if(!(now.choice===id&&readConfigValue(text,key('set'))!==null))text=setConfigValue(text,key('set'),JSON.stringify(id));
 return {text,before:undefined};
}

// What Settings shows: nothing where Telegram is not connected (the stickers are sent there and nowhere
// else), otherwise the current choice and the four it can be.
export function stickerStatus({home,state,telegram}){
 if(!home||!fs.existsSync(home))return {available:false};
 const connected=telegram===undefined?telegramInHermes(home):!!telegram;
 if(!connected)return {available:false};
 return {available:true,...stickerChoice(read(path.join(home,'config.yaml'))),sets:STICKER_SETS};
}

function readRecord(state){try{const data=JSON.parse(read(path.join(state,FILE))||'null');return data&&typeof data==='object'&&!Array.isArray(data)?data:{};}catch{return {};}}

// A choice made in Settings, written at once. Returns the status again.
export function saveStickers({home,state,choice,telegram}){
 if(![...SETS,'off'].includes(choice))throw Error('Choose Speedy, Bit, Mochi or Off.');
 const file=path.join(home,'config.yaml'),recordFile=path.join(state,FILE);
 withHermesConfigLock(file,()=>{
  let original=null;
  try{original=fs.readFileSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
  const config=original!==null?new TextDecoder('utf-8',{fatal:true}).decode(original):'';
  const record=readRecord(state);
  const next=withStickerChoice(config,choice,{before:record.platforms_before});
  if(next.text!==config)publishHermesConfig(file,next.text,original);
  if(choice==='off'&&next.before!==undefined){fs.mkdirSync(state,{recursive:true});atomic(recordFile,JSON.stringify({...record,platforms_before:next.before}));}
  else if(choice!=='off'&&'platforms_before' in record){const {platforms_before,...rest}=record;fs.mkdirSync(state,{recursive:true});atomic(recordFile,JSON.stringify(rest));}
 });
 return stickerStatus({home,state,telegram});
}
