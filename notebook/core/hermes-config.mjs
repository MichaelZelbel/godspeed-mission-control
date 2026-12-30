import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {atomic,withFileLockSoon} from './records/store.mjs';
import {Document,isAlias,isMap,isScalar,parseDocument,visit} from '../vendor/yaml/index.mjs';

// Hermes' own clock reads HERMES_TIMEZONE, then `timezone` in its config.yaml, then the machine's
// zone (hermes_time.py). The notebook passes the installation's zone whenever it runs a Hermes
// command itself, but a routine asked for in the chat ("every weekday at seven") is made by Hermes,
// which on a Linux server then read seven o'clock on the server's clock, usually UTC. Until
// 8 October 2026 only the one-click server's Telegram setup wrote the reader's zone there. A zone
// already in the file is someone's choice and stays.
export function withTimezone(text,timezone){
 if(!timezone)return text;
 const line=String(text).match(/^timezone:[ \t]*(.*?)[ \t]*(?:#.*)?$/m);
 if(line&&line[1].replace(/^["']|["']$/g,'').trim())return text;
 return line?text.replace(line[0],'timezone: '+JSON.stringify(timezone)):String(text).replace(/\n*$/,'\n')+'timezone: '+JSON.stringify(timezone)+'\n';
}
// ONE KEY OF HERMES' config.yaml, CHANGED IN PLACE. The file is block-style YAML as Hermes, the
// installers and wire-assistant.mjs write it (two spaces per level; a list's "- " items may stand
// at the level of their key, as Hermes' own writer puts them). Everything else in it, comments
// included, is kept as it was. keys: the path, e.g. ['tools','tool_search','enabled']; value: the
// YAML text for it, written on the key's own line.
const escapeKey=key=>key.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const linesOf=text=>{const out=[];let at=0;for(const line of text.split('\n')){out.push({at,line});at+=line.length+1;}return out;};
const indentOf=line=>line.match(/^ */)[0].length;
// Where the lines that belong to the key on line i end (an index into lines): deeper lines, blank
// lines and comments, and "- " items at the key's own level.
function childrenEnd(lines,i,indent){
 let end=i+1,j=i+1;
 for(;j<lines.length;j++){
  const {line}=lines[j],bare=line.trim();
  if(!bare||bare.startsWith('#')){continue;}
  if(indentOf(line)>indent||(indentOf(line)===indent&&/^-(\s|$)/.test(bare))){end=j+1;continue;}
  break;
 }
 return end;
}
export function setConfigValue(text,keys,value){
 text=String(text||'').replace(/^﻿/,'').replace(/\r\n/g,'\n');
 let lines=linesOf(text),from=0,to=lines.length,indent=0;
 for(let depth=0;depth<keys.length;depth++){
  const pattern=new RegExp('^'+' '.repeat(indent)+escapeKey(keys[depth])+':(?:[ \\t]+(.*?))?[ \\t]*$');
  let found=-1;for(let i=from;i<to;i++){if(pattern.test(lines[i].line)){found=i;break;}}
  const last=depth===keys.length-1;
  if(found===-1){
   // Missing from here down: written in full at the end of the block it belongs to.
   const rest=keys.slice(depth).map((k,n)=>' '.repeat(indent+2*n)+k+':'+(n===keys.length-depth-1?' '+value:'')).join('\n');
   // A comment that closes the file stays its last words: a new section goes above it.
   let end=to;
   if(depth===0){
    let k=to;while(k>from&&(!lines[k-1].line.trim()||/^\s*#/.test(lines[k-1].line)))k--;
    if(lines.slice(k,to).some(l=>/^\s*#/.test(l.line))){while(k<to&&!/^\s*#/.test(lines[k].line))k++;end=k;}
   }
   const before=end<lines.length?lines[end].at:text.length;
   const head=text.slice(0,before).replace(/\n*$/,'\n');
   return (head===('\n')?'':head)+rest+'\n'+(end<lines.length?text.slice(before):'');
  }
  const own=lines[found].line.match(pattern)[1]||'';
  if(last){
   // The key's own line takes the value; any list items or deeper lines under it go.
   const end=childrenEnd(lines,found,indent),start=lines[found].at,stop=end<lines.length?lines[end].at:text.length;
   return text.slice(0,start)+' '.repeat(indent)+keys[depth]+': '+value+'\n'+text.slice(stop);
  }
  if(own&&!own.startsWith('#')){
   // A flow mapping or a scalar where a section belongs ("agent: {}"): it becomes the section.
   const start=lines[found].at,end=childrenEnd(lines,found,indent),stop=end<lines.length?lines[end].at:text.length;
   const flow=own.match(/^\{\s*\}$/)?'':null;
   if(flow===null)return text;// a value we do not understand is the owner's: left alone
   text=text.slice(0,start)+' '.repeat(indent)+keys[depth]+':\n'+text.slice(stop);
   lines=linesOf(text);
  }
  from=found+1;to=childrenEnd(lines,found,indent);indent+=2;
 }
 return text;
}
// ONE KEY OF config.yaml REMOVED, with every line that belongs to it (the list or the section under
// it); everything else stays as it was. Removing a key that is not there changes nothing.
export function deleteConfigValue(text,keys){
 text=String(text||'').replace(/^﻿/,'').replace(/\r\n/g,'\n');
 const lines=linesOf(text);let from=0,to=lines.length,indent=0;
 for(let depth=0;depth<keys.length;depth++){
  const pattern=new RegExp('^'+' '.repeat(indent)+escapeKey(keys[depth])+':(?:[ \\t]+(.*?))?[ \\t]*$');
  let found=-1;for(let i=from;i<to;i++){if(pattern.test(lines[i].line)){found=i;break;}}
  if(found===-1)return text;
  const end=childrenEnd(lines,found,indent);
  if(depth===keys.length-1){
   // Blank lines and comments after the key's own lines belong to what follows, not to the key.
   let stop=end;while(stop>found+1&&(!lines[stop-1].line.trim()||/^\s*#/.test(lines[stop-1].line)))stop--;
   const start=lines[found].at,cut=stop<lines.length?lines[stop].at:text.length;
   return text.slice(0,start)+text.slice(cut);
  }
  from=found+1;to=end;indent+=2;
 }
 return text;
}
// The value of one key as written (the text after "key:", or the list under it), or null.
export function readConfigValue(text,keys){
 text=String(text||'').replace(/^﻿/,'').replace(/\r\n/g,'\n');
 const lines=linesOf(text);let from=0,to=lines.length,indent=0;
 for(let depth=0;depth<keys.length;depth++){
  const pattern=new RegExp('^'+' '.repeat(indent)+escapeKey(keys[depth])+':(?:[ \\t]+(.*?))?[ \\t]*$');
  let found=-1;for(let i=from;i<to;i++){if(pattern.test(lines[i].line)){found=i;break;}}
  if(found===-1)return null;
  if(depth===keys.length-1){
   const own=(lines[found].line.match(pattern)[1]||'').replace(/\s+#.*$/,'');
   if(own)return own;
   const items=lines.slice(found+1,childrenEnd(lines,found,indent)).map(l=>l.line.trim()).filter(l=>l.startsWith('- ')).map(l=>l.slice(2).trim());
   return items.length?items:'';
  }
  from=found+1;to=childrenEnd(lines,found,indent);indent+=2;
 }
 return null;
}
// Hermes sends shutdown and online notices to Telegram by default. Give bot installs a
// quiet restart unless the owner already set a preference. Some add-ons treat the mere
// presence of a Telegram section as a connected chat, so leave botless profiles alone.
export function quietTelegramGateway(text,botToken){
 if(!botToken?.trim())return text;
 const {doc}=pluginDocument(text);
 const keys=['platforms','telegram','gateway_restart_notification'];
 const eol=text.includes('\r\n')?'\r\n':'\n';
 const unsafe=()=>Error('Could not safely set the Telegram restart preference.');
 const mapping=value=>Boolean(value)&&Object.getPrototypeOf(value)===Object.prototype;
 const settings=doc.toJS()??{};
 // The owner's choice counts wherever Hermes reads it, with any value.
 const places=[settings.platforms?.telegram,settings.gateway?.platforms?.telegram,settings.gateway?.telegram,settings.telegram];
 if(places.flatMap(place=>[place,place?.extra]).some(place=>mapping(place)&&Object.hasOwn(place,keys[2])))return text;
 const platforms=settings.platforms??{};
 if(!mapping(platforms))throw unsafe();
 const telegram=platforms.telegram??{};
 if(!mapping(telegram))throw unsafe();
 if(doc.warnings.length)throw unsafe();

 const expected={...settings,platforms:{...platforms,telegram:{...telegram,[keys[2]]:false}}};
 const checked=(start,end,replacement)=>{
  const next=text.slice(0,start)+replacement+text.slice(end);
  if(!isDeepStrictEqual(pluginDocument(next).doc.toJS(),expected))throw unsafe();
  return next;
 };
 const hasMerge=map=>map.items.some(({key})=>typeof key?.value==='symbol'&&key.value.description==='<<');
 // Anything shared through an alias, anchor, merge or tag is not edited: the preference is left out.
 const shared=(node,deep)=>{let found=false;const look=n=>{if(isAlias(n)||n.anchor||n.tag||(isMap(n)&&hasMerge(n)))found=true;};if(node)deep?visit(node,{Node(_,n){look(n);}}):look(node);return found;};
 const root=doc.contents;
 if(!isMap(root)){
  const [start,end]=root?.range??[doc.range[1],doc.range[1]];
  const prefix=start&&text[start-1]!=='\n'&&text[start-1]!=='\uFEFF'?eol:'';
  return checked(start,end,prefix+'platforms:'+eol+'  telegram:'+eol+'    '+keys[2]+': false'+eol);
 }
 if(shared(root))throw unsafe();
 const find=(map,key)=>map.items.find(({key:node})=>node?.value===key);
 const intoFlow=(map,entry)=>{const end=map.range[1]-1;return checked(end,end,flowSeparator(map)+entry);};
 // A new line goes directly under its parent's key line, with the indentation of the first child.
 const under=(pair,map,lines)=>{
  const colon=pair.srcToken.sep.find(token=>token.type==='map-value-ind').offset,line=text.indexOf('\n',colon);
  const at=line<0?text.length:line+1,indent=' '.repeat(map.srcToken.indent);
  return checked(at,at,(line<0?eol:'')+lines(indent));
 };
 // A key with nothing after it, or null.
 const empty=node=>isScalar(node)&&node.value===null;
 const intoEmpty=(pair,entry)=>{
  const colon=pair.srcToken.sep.find(token=>token.type==='map-value-ind').offset,end=pair.value.range[1];
  return checked(colon+1,end,' {'+entry+'}'+(text[end]==='#'?' ':''));
 };
 const quiet=keys[2]+': false';
 const platformsPair=find(root,'platforms');
 if(!platformsPair){
  if(root.flow)return intoFlow(root,'platforms: {telegram: {'+quiet+'}}');
  const end=root.range[2],indent=' '.repeat(root.srcToken.indent);
  return checked(end,end,(text[end-1]==='\n'?'':eol)+indent+'platforms:'+eol+indent+'  telegram:'+eol+indent+'    '+quiet+eol);
 }
 const platformsMap=platformsPair.value;
 if(shared(platformsMap))throw unsafe();
 if(empty(platformsMap))return intoEmpty(platformsPair,'telegram: {'+quiet+'}');
 if(!isMap(platformsMap))throw unsafe();
 const telegramPair=find(platformsMap,'telegram');
 if(!telegramPair){
  if(platformsMap.flow)return intoFlow(platformsMap,'telegram: {'+quiet+'}');
  return under(platformsPair,platformsMap,i=>i+'telegram:'+eol+i+'  '+quiet+eol);
 }
 const value=telegramPair.value;
 if(shared(value,true))throw unsafe();
 if(isMap(value))return value.flow?intoFlow(value,quiet):under(telegramPair,value,i=>i+quiet+eol);
 if(!empty(value))throw unsafe();
 return intoEmpty(telegramPair,quiet);
}

// A list setting as Hermes reads it (agent.skill_utils.parse_config_string_list): a YAML list, a
// flow list, a JSON-array string ("hermes config set" stores one) or one name.
export function configList(value){
 if(value===null||value===undefined||value==='')return [];
 if(Array.isArray(value))return value.map(v=>v.replace(/^["']|["']$/g,'')).filter(Boolean);
 let text=String(value).trim().replace(/^(["'])(\[.*\])\1$/,'$2');
 if(text.startsWith('['))return text.slice(1,text.lastIndexOf(']')).split(',').map(v=>v.trim().replace(/^["']|["']$/g,'')).filter(Boolean);
 return [text.replace(/^["']|["']$/g,'')].filter(Boolean);
}

// The plugins the owner switched off, read with the YAML reader (a comment after an entry, quoted
// keys, a list over several lines are all fine). A file that is not valid YAML throws: it says nothing.
export function disabledPlugins(text){
 const doc=parseDocument(String(text||'').replace(/^\uFEFF/,''),{uniqueKeys:false,merge:true});
 if(doc.errors.length)throw Error('Could not read the Hermes configuration.');
 return configList(doc.toJS()?.plugins?.disabled);
}

// Settings and installer writers take the same lock before reading the profile.
export function withHermesConfigLock(file,fn) {
 fs.mkdirSync(path.dirname(file),{recursive:true});
 return withFileLockSoon(file+'.lock',fn);
}

// The comparison also catches independent edits made during staging or a rename retry.
export function publishHermesConfig(file,text,original) {
 atomic(file,text,{mode:0o600,expected:original});
}

function pluginNames(value, key) {
 if(value==null)return [];
 if(!Array.isArray(value)||value.some(name=>typeof name!=='string'))throw Error('Hermes plugins.'+key+' must be a YAML list of names.');
 return value;
}

function pluginDocument(text) {
 const invalid=()=>Error('Could not safely read the Hermes configuration. Check config.yaml and retry.');
 const doc=parseDocument(text,{uniqueKeys:false,keepSourceTokens:true,merge:true});
 if(doc.errors.length||doc.contents&&!isMap(doc.contents)&&doc.contents.value!==null)throw invalid();
 const section=doc.contents?.items?.find(({key})=>key?.value==='plugins');
 const pluginAlias=isAlias(section?.value)?section.value:null;
 const plugins=pluginAlias?pluginAlias.resolve(doc):section?.value;
 if(pluginAlias&&!isMap(plugins))throw invalid();
 if(plugins&&!isMap(plugins)&&!(isScalar(plugins)&&plugins.value===null))throw invalid();
 visit(doc,{Map(_,map){
  const keys=new Set();
  for(const {key} of map.items){
   const value=isScalar(key)?key.value:key;
   if(keys.has(value)&&!(map===plugins&&!pluginAlias&&value==='enabled'))throw invalid();
   keys.add(value);
  }
 },Alias(_,alias){
  if(!alias.resolve(doc))throw invalid();
 }});
 return {doc,section,plugins,pluginAlias};
}

function yamlComments(token,start,end) {
 if(!token||typeof token!=='object')return [];
 if(token.type==='comment')return token.offset>=start&&token.offset<end?[token.source]:[];
 return Object.values(token).flatMap(value=>yamlComments(value,start,end));
}

function flowSeparator(map) {
 const last=map.srcToken.items.at(-1);
 const trailingComma=!last?.key&&last?.start.some(token=>token.type==='comma');
 return !map.items.length?'':trailingComma?' ':', ';
}

const inlineYaml=value=>JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));

// Replacing an enabled list must not change settings that reference its original value.
// Move each referenced anchor to its first surviving alias, where later aliases can still find it.
function preserveSelectionAnchors(text,doc,enabled) {
 const replaced=new Set();
 for(const {value} of enabled)visit(value,{Node(_,node){replaced.add(node);}});
 const edits=[];
 const moved=new Set();
 visit(doc,{Alias(_,alias,ancestors){
  if(replaced.has(alias)||ancestors.some(node=>replaced.has(node)))return;
  const source=alias.resolve(doc);
  if(!replaced.has(source)||moved.has(source))return;
  moved.add(source);
  edits.push([alias.range[0],alias.range[1],'&'+source.anchor+' '+inlineYaml(source.toJS(doc))]);
 }});
 for(const [start,end,replacement] of edits.reverse())text=text.slice(0,start)+replacement+text.slice(end);
 return text;
}

export function editPluginSelection(text, additionsForDisabled) {
 let {doc,section,plugins,pluginAlias}=pluginDocument(text);
 let pairs=isMap(plugins)?plugins.items:[];
 let enabled=pairs.filter(({key})=>key?.value==='enabled');
 const decode=(node,key)=>{
  try{return pluginNames(node?.toJS(doc),key);}
  catch(error){
   if(error instanceof ReferenceError)throw Error('Could not safely read the Hermes configuration. Check config.yaml and retry.');
   throw error;
  }
 };
 const inherited=isMap(plugins)?plugins.toJS(doc):{};
 const disabled=pluginNames(inherited.disabled,'disabled');
 const names=[...new Set([
  ...(enabled.length?enabled.flatMap(({value})=>decode(value,'enabled')):pluginNames(inherited.enabled,'enabled')),
  ...(additionsForDisabled?.(disabled)??[]),
 ])];
 if(!additionsForDisabled&&enabled.length<2)return {text,names};
 if(enabled.length<2&&Array.isArray(inherited.enabled)&&JSON.stringify(pluginNames(inherited.enabled,'enabled'))===JSON.stringify(names))return {text,names};

 const list='['+names.map(inlineYaml).join(', ')+']';
 if(pluginAlias){
  // Override this section's selection while keeping the shared anchor and its other users intact.
  const [start,end]=pluginAlias.range;
  text=text.slice(0,start)+'{<<: '+text.slice(start,end)+', enabled: '+list+'}'+text.slice(end);
  pluginDocument(text);
  return {text,names};
 }

 const withAnchors=preserveSelectionAnchors(text,doc,enabled);
 if(withAnchors!==text){
  text=withAnchors;
  ({doc,section,plugins}=pluginDocument(text));
  pairs=plugins.items;
  enabled=pairs.filter(({key})=>key?.value==='enabled');
 }
 const eol=text.includes('\r\n')?'\r\n':'\n';
 const splice=(start,end,value)=>text=text.slice(0,start)+value+text.slice(end);
 const append=(end,value)=>splice(end,end,(end&&!text.slice(0,end).endsWith('\n')?eol:'')+value+eol);

 if(!section){
  if(doc.contents?.flow){
   const end=doc.contents.range[1]-1;
   splice(end,end,flowSeparator(doc.contents)+'plugins: {enabled: '+list+'}');
  }else{
   const block='plugins:'+eol+'  enabled: '+list;
   if(isScalar(doc.contents)&&doc.contents.source){
    const [start,end]=doc.contents.range;
    splice(start,end,block);
   }else append(doc.contents?.range[2]??doc.range[1],block);
  }
 }else if(!isMap(plugins)||plugins.flow){
  if(enabled.length>1){
   const first=enabled[0];
   const replacement=doc.createNode(names,{flow:true});
   replacement.flow=true;
   replacement.comment=first.value?.comment;
   plugins.items=pairs.filter(pair=>pair===first||!enabled.includes(pair));
   first.value=replacement;
   const flow=new Document();
   flow.contents=plugins;
   const formatted=flow.toString({lineWidth:0,verifyAliasOrder:false}).trim().replaceAll('\n',eol+'  ');
   splice(plugins.range[0],plugins.range[1],formatted);
  }else if(enabled.length){
   const {value,srcToken}=enabled[0];
   const anchor=srcToken.sep.find(token=>token.type==='anchor');
   const start=anchor?.offset??value.range[0],end=value.range[1];
   splice(start,end,(start===end?' ':'')+list);
  }else if(plugins?.flow&&(pairs.length||doc.contents.flow)){
   const end=plugins.range[1]-1;
   splice(end,end,flowSeparator(plugins)+'enabled: '+list);
  }else{
   const colon=section.srcToken.sep.find(token=>token.type==='map-value-ind').offset+1;
   const end=plugins?.range[2]??colon;
   const comments=yamlComments(section.srcToken,colon,end);
   if(doc.contents.flow){
    splice(colon,end,' {enabled: '+list+'}');
    return {text,names};
   }
   splice(colon,end,(comments.length?' '+comments.join(eol+'  '):'')+eol+'  enabled: '+list+(text[end]==='\n'||text.slice(end,end+2)==='\r\n'?'':eol));
  }
 }else if(!enabled.length){
  append(plugins.range[2],' '.repeat(plugins.srcToken.indent)+'enabled: '+list);
 }else{
  for(const entry of enabled.toReversed()){
   const start=text.lastIndexOf('\n',entry.key.range[0]-1)+1;
   const end=entry.value.range[2];
   const indent=' '.repeat(entry.key.srcToken.indent);
   const comments=yamlComments(entry.srcToken,start,end);
   const lines=comments.map(comment=>indent+comment);
   if(entry===enabled[0])lines.unshift(indent+text.slice(...entry.key.range.slice(0,2))+': '+list);
   splice(start,end,lines.length?lines.join(eol)+eol:'');
  }
 }
 pluginDocument(text);
 return {text,names};
}

// WHAT THE ASSISTANT OF A MISSION CONTROL MADE FROM THE STARTER NEEDS FROM HERMES, written on every
// wiring. Each one was found by a live run of the book's prompts (9 October 2026), and each would
// hit any model:
//
// - No Hermes memory beside the notebook. memory_enabled: false switches off only Hermes' notes;
//   its profile of the user (memories/USER.md) stays on unless user_profile_enabled is false too,
//   and the assistant wrote "Jo moved to Lisbon" there and answered from it, while her page in the
//   notebook still said Leeds. Both are off, and the memory tool is not offered at all.
// - No clarify tool. The notebook's chat runs Hermes for one turn (`hermes chat --oneshot`), where
//   nobody can answer it, so Hermes tells the model to pick an answer itself, and it did ("your
//   answers: target, not costly-day"). Without the tool the assistant asks in its reply, and the
//   reader answers in the next message, on every channel.
// - The notebook's tools are offered directly. Hermes puts every tool of an MCP server behind its
//   tool search by default (tools.tool_search.enabled "auto"); called by name they "do not exist",
//   and the morning brief never reached the notebook. Hermes has no switch per server, so the search
//   is off: the notebook's 47 tools cost about 6,000 tokens of every request.
// - Hermes knows its scheduler runs. Without a gateway, Hermes' cronjob tool tells the model that a
//   routine "will NOT fire until the gateway is started" and to say so; under Godspeed the notebook
//   runs `hermes cron tick` itself, and the model repeated the warning over AGENTS.md. The cron
//   provider godspeed_notebook (godspeed-cron-provider.py, installed as a Hermes plugin) is Hermes'
//   own built-in ticker under another name, which is how Hermes knows that jobs fire without its
//   gateway (hermes_cli/cron.py, _builtin_gateway_liveness).
export const CRON_PROVIDER='godspeed_notebook';
// Hermes stops a cron job's script after cron.script_timeout_seconds (default 3600, one setting for
// every job, no per-job flag). The nightly goal research may run 120 minutes plus its fix round
// (8100 seconds), so Hermes gives scripts 9000 seconds; a larger value the owner chose stays.
export const SCRIPT_TIMEOUT_SECONDS=9000;
export const QUICK_ALIASES=[['radar','/mc-radar'],['subs','/subscription-review']];
// A CHAT THAT ANSWERS AT ONCE AND SAYS NOTHING ELSE. Three things made the Telegram chat on the
// maintainer's server slow or noisy; all three are Hermes settings, changed there by hand on 25 and
// 26 October 2026, and each is read out of the Hermes the install puts on the machine (0.21.2):
//
// - The answer appeared only once it was fully written. Hermes sends a reply as it is written only
//   with streaming.enabled, which is off by default ("costs extra edit/draft API calls"), and in a
//   Telegram private chat its transport is Telegram's own live draft, where the answer grows in one
//   bubble and only the finished answer stays (display.platforms.telegram.streaming; the master
//   switch above still gates it).
// - "Let me check" sentences stayed in the chat: Hermes' mid-turn commentary
//   (interim_assistant_messages) and its heartbeat while a turn runs long
//   (long_running_notifications) are both on for Telegram. Hermes reads each of them per platform
//   first, at display.platforms.<platform>.<key>, before the display-level key and its own defaults
//   (gateway/display_config.py, resolve_display_setting; gateway/run_turn.py asks for the heartbeat
//   by that name).
// - A message waited 4 minutes 9 seconds (26 October 2026) while the long chat was summarised in
//   front of it. Hermes no longer resets a gateway chat daily, and its own trigger is a share of the
//   window (0.75 of 272,000 tokens), which a real chat of 224,000 tokens had not reached.
//   compression.threshold_tokens is Hermes' absolute cap, off by default; 100,000 tokens summarises
//   long before anyone is kept waiting for it.
// - Every routine's message arrived framed as "Cronjob Response: <name> (job_id: <code>)" with a
//   footer on how to stop the job (9 November 2026): Hermes wraps what a routine delivers unless
//   cron.wrap_response is false, so the owner got a code in each one, and the words the notebook
//   records for the chat (godspeed-cron-provider.py) were not the words he read.
export const COMPRESSION_THRESHOLD_TOKENS=100000;
// Hermes' own words for true and false (gateway/display_config.py), plus YAML's bare off, and the
// ways a file says a key holds nothing.
const HERMES_TRUE=['true','1','yes','on'],HERMES_FALSE=['false','0','no','off'],HERMES_UNSET=['','null','~','none'];
// The value here is still Hermes' own, not the owner's: the key is missing, or it holds the value
// Hermes itself writes as its default.
const hermesOwn=(text,keys,defaults)=>{const now=readConfigValue(text,keys);return now===null||defaults.includes(String(now).trim().replace(/^["']|["']$/g,'').toLowerCase());};
export function godspeedHermesSettings(text){
 let out=String(text||'');
 out=setConfigValue(out,['memory','memory_enabled'],'false');
 out=setConfigValue(out,['memory','user_profile_enabled'],'false');
 // Toolsets the owner switched off stay off; clarify and memory join them.
 const disabled=configList(readConfigValue(out,['agent','disabled_toolsets']));
 const wanted=[...disabled,...['clarify','memory'].filter(n=>!disabled.includes(n))];
 out=setConfigValue(out,['agent','disabled_toolsets'],'['+wanted.map(n=>JSON.stringify(n)).join(', ')+']');
 out=setConfigValue(out,['tools','tool_search','enabled'],'"off"');
 out=setConfigValue(out,['cron','provider'],CRON_PROVIDER);
 // The brief never enters the chat AI's conversation (2.0.0-beta.44): a brief that quotes mail would sit there as if
 // the owner had written it. A chosen option reaches the AI in Godspeed's own words (core/brief-options.mjs); "what did
 // item 3 mean?" is answered from the saved brief (godspeed-brief). Off on every wiring, also where it was on.
 out=setConfigValue(out,['cron','mirror_delivery'],'false');
 // /radar and /subs, which the radar and subscription recipes give a person to type, answered
 // "Unknown command" in Telegram (18 October 2026): Hermes names a recipe's command after the recipe,
 // /mc_radar and /subscription_review. Each is now also a short name for its recipe (Hermes'
 // quick_commands, type alias), with the rest of the message passed on. A short name the owner gave
 // another meaning is theirs and stays.
 for(const [name,target] of QUICK_ALIASES)if(readConfigValue(out,['quick_commands',name])===null){out=setConfigValue(out,['quick_commands',name,'type'],'alias');out=setConfigValue(out,['quick_commands',name,'target'],JSON.stringify(target));}
 const current=Number(readConfigValue(out,['cron','script_timeout_seconds']));
 if(!(current>=SCRIPT_TIMEOUT_SECONDS))out=setConfigValue(out,['cron','script_timeout_seconds'],String(SCRIPT_TIMEOUT_SECONDS));
 // The settings of a chat that answers at once, explained above. Each goes in where the key is
 // missing or still holds Hermes' own default; any other value is the owner's and stays.
 for(const [keys,value,defaults] of [
  [['streaming','enabled'],'true',HERMES_FALSE],
  [['display','platforms','telegram','streaming'],'true',HERMES_TRUE],
  [['display','platforms','telegram','interim_assistant_messages'],'false',HERMES_TRUE],
  [['display','platforms','telegram','long_running_notifications'],'false',HERMES_TRUE],
  [['compression','threshold_tokens'],String(COMPRESSION_THRESHOLD_TOKENS),HERMES_UNSET],
  [['cron','wrap_response'],'false',HERMES_TRUE],
 ])if(hermesOwn(out,keys,defaults))out=setConfigValue(out,keys,value);
 return out;
}

// /backupai IN TELEGRAM (22 October 2026, core/backup-ai.mjs): a Hermes quick command of type exec,
// which Hermes runs without any AI, so it works when the main AI is the one that fails. It exists
// only where the one-click server's Telegram runner can hand the chat to the backup setup
// (docker/full-candidate/telegram-runner.mjs); everywhere else Godspeed's own command is taken out
// again. A /backupai the owner defined for something else is theirs and stays.
// where: {node, script, dir} on the one-click server, else null.
export const BACKUP_COMMAND='backupai';
export function backupQuickCommand(text,where){
 const command=readConfigValue(text,['quick_commands',BACKUP_COMMAND,'command']);
 const exists=readConfigValue(text,['quick_commands',BACKUP_COMMAND])!==null,ours=typeof command==='string'&&/backup-ai\.mjs/.test(command);
 if(!where)return ours?deleteConfigValue(text,['quick_commands',BACKUP_COMMAND]):text;
 if(exists&&!ours)return text;
 const quote=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
 const line=[quote(where.node),quote(where.script),'telegram-request','--dir',quote(where.dir)].join(' ');
 let out=setConfigValue(text,['quick_commands',BACKUP_COMMAND,'type'],'exec');
 out=setConfigValue(out,['quick_commands',BACKUP_COMMAND,'command'],JSON.stringify(line));
 return out;
}

// Only an existing configuration is changed: wire-assistant.mjs writes the first one, and a file
// holding nothing but a zone would keep it from writing the rest.
export function setHermesTimezone(home,timezone){
 const file=path.join(home,'config.yaml');if(!timezone||!fs.existsSync(file))return false;
 const text=fs.readFileSync(file,'utf8').replace(/^﻿/,''),next=withTimezone(text,timezone);
 if(next===text)return false;
 atomic(file,next);if(process.platform!=='win32')fs.chmodSync(file,0o600);return true;
}
