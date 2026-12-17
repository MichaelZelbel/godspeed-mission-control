import fs from 'node:fs';
import path from 'node:path';
import {atomic} from './records/store.mjs';
import {setConfigValue,readConfigValue,deleteConfigValue,withHermesConfigLock,publishHermesConfig} from './hermes-config.mjs';
import {telegramInHermes} from './starting-routines.mjs';
import {parseDocument} from '../vendor/yaml/index.mjs';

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
 {id:'bit',label:'Bit',words:'Bit is another Godspeed sticker set, with a sticker for the same moods as Speedy\'s: done, copy, morning and the rest.'},
 {id:'mochi',label:'Mochi',words:'Mochi is a third Godspeed sticker set, with a sticker for the same moods as Speedy\'s: done, copy, morning and the rest.'},
 {id:'off',label:'Off',words:'No stickers are sent; the assistant\'s answers, your morning brief and its questions come as words only.'},
];
const SETS=['speedy','bit','mochi'];
const FILE='stickers.json';
const key=name=>['plugins','entries',PLUGIN,'settings',name];
const unquote=v=>typeof v==='string'?v.trim().replace(/^(["'])(.*)\1$/,'$2').trim():'';
const read=file=>{try{return fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');}catch{return '';}};

// A setting as the plugin reads it (sticker_sender._as_text): text, or a list or a mapping made into the comma form.
function asText(value){
 if(value===null||value===undefined)return '';
 if(Array.isArray(value))return value.filter(v=>v!==null&&v!==undefined).map(v=>String(v).trim()).join(',').trim();
 if(typeof value==='object')return Object.entries(value).map(([k,v])=>String(k).trim()+'='+(v===null||v===undefined?'':String(v).trim())).join(',').trim();
 return String(value).trim();
}
function dotenv(home){
 const found={};
 for(const line of read(path.join(home||'','.env')).split(/\r?\n/)){
  const m=line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if(m)found[m[1]]=m[2].replace(/^(["'])(.*)\1$/,'$2');
 }
 return found;
}
// The config as a document, or null when the YAML cannot be read.
function parsed(config){
 try{const doc=parseDocument(String(config||''));return doc.errors.length?null:(doc.toJS()||{});}catch{return null;}
}
// One of the plugin's settings the way the plugin finds it: plugins.entries.<id>.settings.<name>, then the
// older .config subtree, then the STICKERS_<NAME> setting Hermes holds in its environment (.env).
function effective(config,name,env={}){
 const entry=((((parsed(config)||{}).plugins||{}).entries||{})[PLUGIN])||{};
 for(const tree of ['settings','config']){
  const value=asText(entry[tree]&&typeof entry[tree]==='object'?entry[tree][name]:'');
  if(value)return value;
 }
 return asText(env['STICKERS_'+name.toUpperCase()]);
}
const platformList=raw=>String(raw||'').replace(/^\[(.*)\]$/,'$1').split(',').map(item=>unquote(item).toLowerCase()).filter(Boolean);
const isOff=(config,env)=>platformList(effective(config,'platforms',env)).includes('none');

// What the config says the choice is: speedy, bit, mochi, off, or "own" (a set the owner named by hand).
// `env` is Hermes' .env as a mapping: the plugin still honours STICKERS_SET and STICKERS_PLATFORMS there.
export function stickerChoice(config,env={}){
 const set=effective(config,'set',env)||'speedy',lower=set.toLowerCase();
 const choice=isOff(config,env)?'off':SETS.includes(lower)?lower:'own';
 return {choice,set:SETS.includes(lower)?lower:set};
}

// The config with `id` chosen. `before` is what the owner's platforms setting held before Off, as it
// was written (null: there was none), to be written back when a set is picked after Off. The answer's
// `before` is set only when this call turned Off on, so the caller knows what to keep. `tags` is the
// owner's own tags, set aside (to be kept by the caller) when their own set gives way to a published one:
// the published sets have no use for tags made for another set, and a tag the set lacks sends nothing.
export function withStickerChoice(config,id,{before,env={}}={}){
 if(![...SETS,'off'].includes(id))throw Error('Choose Speedy, Bit, Mochi or Off.');
 let text=String(config||'');
 if(id==='off'){
  if(isOff(text,env))return {text,before:undefined};
  const raw=readConfigValue(text,key('platforms')),was=Array.isArray(raw)?'['+raw.join(', ')+']':raw===''?null:raw;
  return {text:setConfigValue(text,key('platforms'),'"none"'),before:was};
 }
 const was=stickerChoice(text,env);
 let tags;
 if(was.choice==='own'||(was.choice==='off'&&!SETS.includes(was.set))){
  const own=readConfigValue(text,key('tags'));
  if(own!==''&&own!==null){tags=Array.isArray(own)?'['+own.join(', ')+']':own;text=deleteConfigValue(text,key('tags'));}
 }
 if(isOff(text,env)){
  text=typeof before==='string'&&before?setConfigValue(text,key('platforms'),before):deleteConfigValue(text,key('platforms'));
  // A none the plugin still finds elsewhere (the older .config subtree, STICKERS_PLATFORMS) would keep it off:
  // the setting is then written, and it wins over both.
  if(isOff(text,env))text=setConfigValue(text,key('platforms'),'"telegram"');
 }
 // The set the owner already has, in their own spelling, is not written again.
 const now=stickerChoice(text,env);
 if(!(now.choice===id&&readConfigValue(text,key('set'))!==null))text=setConfigValue(text,key('set'),JSON.stringify(id));
 return {text,before:undefined,tags};
}

// What a save must read back as, in the plugin's own terms. A config that does not parse, or in which the
// plugin would not find what was written (settings in a form this module cannot edit in place: a flow
// mapping, quoted plugin keys, other indentation), is refused with the file left as it was.
function checkSaved(text,id,env){
 const refuse=why=>{throw Error('Your choice was not saved, because Hermes\' settings file has the sticker settings in a form that cannot be changed safely ('+why+'). Nothing was changed.');};
 if(parsed(text)===null)refuse('the file would not be valid');
 const now=stickerChoice(text,env);
 if(id==='off'?now.choice!=='off':(now.choice!==id||isOff(text,env)))refuse('the plugin would not read it back as '+id);
}

// What Settings shows: nothing where Telegram is not connected (the stickers are sent there and nowhere
// else), otherwise the current choice and the four it can be.
export function stickerStatus({home,state,telegram}){
 if(!home||!fs.existsSync(home))return {available:false};
 const connected=telegram===undefined?telegramInHermes(home):!!telegram;
 if(!connected)return {available:false};
 return {available:true,...stickerChoice(read(path.join(home,'config.yaml')),dotenv(home)),sets:STICKER_SETS};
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
  const env=dotenv(home),next=withStickerChoice(config,choice,{before:record.platforms_before,env});
  checkSaved(next.text,choice,env);
  if(next.text!==config)publishHermesConfig(file,next.text,original);
  // What is remembered is written after the settings, so a crash between the two can lose the remembered
  // platforms or tags (the owner then has the defaults), never leave a setting half written.
  let kept=record;
  if(choice==='off'&&next.before!==undefined)kept={...kept,platforms_before:next.before};
  else if(choice!=='off'&&'platforms_before' in kept){const {platforms_before,...rest}=kept;kept=rest;}
  if(next.tags!==undefined)kept={...kept,tags_aside:next.tags};
  if(JSON.stringify(kept)!==JSON.stringify(record)){fs.mkdirSync(state,{recursive:true});atomic(recordFile,JSON.stringify(kept));}
 });
 return stickerStatus({home,state,telegram});
}
