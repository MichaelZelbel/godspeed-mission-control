import fs from 'node:fs';
import path from 'node:path';
import {atomic} from './records/store.mjs';
import {parse} from './records/yaml.mjs';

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
// A list setting as Hermes reads it (agent.skill_utils.parse_config_string_list): a YAML list, a
// flow list, a JSON-array string ("hermes config set" stores one) or one name.
export function configList(value){
 if(value===null||value===undefined||value==='')return [];
 if(Array.isArray(value))return value.map(v=>v.replace(/^["']|["']$/g,'')).filter(Boolean);
 let text=String(value).trim().replace(/^(["'])(\[.*\])\1$/,'$2');
 if(text.startsWith('['))return text.slice(1,text.lastIndexOf(']')).split(',').map(v=>v.trim().replace(/^["']|["']$/g,'')).filter(Boolean);
 return [text.replace(/^["']|["']$/g,'')].filter(Boolean);
}

function pluginNames(value, key) {
 if(value==null)return [];
 if(!Array.isArray(value)||value.some(name=>typeof name!=='string'))throw Error('Hermes plugins.'+key+' must be a YAML list of names.');
 return value;
}

export function editPluginSelection(text, additionsForDisabled) {
 let section,memberIndent,blockRoot=false;
 const enabled=[];
 let config;
 try {
  config=parse(text,{onEntry(entry){
   const [sectionKey,key]=entry.path;
   if(entry.path.length===1)blockRoot=true;
   if(sectionKey!=='plugins')return false;
   if(entry.path.length===1)section=entry;
   if(entry.path.length!==2)return false;
   memberIndent=entry.indent;
   if(key!=='enabled')return false;
   enabled.push(entry);
   return true;
  }});
 } catch {
  throw Error('Could not safely read the Hermes configuration. Check config.yaml and retry.');
 }
 const plugins=config.plugins;
 if(plugins!=null&&(typeof plugins!=='object'||Array.isArray(plugins)))throw Error('Hermes plugins must be a YAML mapping.');
 const disabled=pluginNames(plugins?.disabled,'disabled');
 const names=[...new Set([
  ...enabled.flatMap(entry=>pluginNames(entry.value,'enabled')),
  ...(additionsForDisabled?.(disabled)??[]),
 ])];
 if(!additionsForDisabled&&enabled.length<2)return {text,names};
 const unsupported=()=>Error('Could not safely edit the Hermes plugin selection. Use block mappings in config.yaml and retry.');
 if(!blockRoot&&/^\s*\{/m.test(text) ||
    section&&memberIndent===undefined&&Object.keys(plugins??{}).length)throw unsupported();
 const list=('['+names.map(name=>JSON.stringify(name)).join(', ')+']').replace(/[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
 const source=text.split('\n');
 const lineEnding=source.find(line=>line.endsWith('\r'))?'\r':'';
 const enabledLine=' '.repeat(memberIndent??2)+'enabled: '+list;
 if(!enabled.length){
  if(!section)return {text:text.replace(/\n?$/,'\n').replace(/^\n$/,'')+'plugins:'+lineEnding+'\n'+enabledLine+lineEnding+'\n',names};
  if(memberIndent===undefined){
   const comment=section.comments.get(section.start);
   const tail=source[section.start].slice(section.colon+1).trim();
   if(tail&&!/^(?:(?:\{[ \t]*\}|null|~)(?:[ \t]+#.*)?|#.*)$/i.test(tail))throw unsupported();
   source[section.start]=source[section.start].slice(0,section.colon+1)+(comment?' '+comment:'')+lineEnding;
  }
  source.splice(section.start+1,0,enabledLine+lineEnding);
  return {text:source.join('\n'),names};
 }

 for(const entry of enabled.toReversed()){
  const replacement=[];
  for(let line=entry.start;line<entry.end;line++){
   const original=source[line],comment=entry.comments.get(line);
   if(line===enabled[0].start)replacement.push(enabledLine+(comment?' '+comment:'')+(original.endsWith('\r')?'\r':''));
   else if(!original.trim()||original.trimStart().startsWith('#')&&comment)replacement.push(original);
   else if(comment)replacement.push(original.match(/^ */)[0]+comment+(original.endsWith('\r')?'\r':''));
  }
  source.splice(entry.start,entry.end-entry.start,...replacement);
 }
 return {text:source.join('\n'),names};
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
