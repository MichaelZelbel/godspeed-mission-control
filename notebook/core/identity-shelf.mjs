import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {hash} from './records/store.mjs';
import {durable,windowsInvalid} from './file-policy.mjs';
import {newFindings} from './context-scan.mjs';
import {ShelfHistory,COMMIT_PREFIX} from './identity-history.mjs';
import {isNotebookAuthor} from './sync/git.mjs';
import {readSoul,syncSoul,soulChars,EXTRA,SOUL_LIMIT} from './assistant-soul.mjs';
import {normalized} from './packaged-skills.mjs';

// THE IDENTITY PAGE: THE FILES THAT MAKE THIS MISSION CONTROL BEHAVE AS IT DOES.
//
// Four parts, each a set of files in the mission control folder, seen and changed in the notebook
// (and by the assistant through the same path, MCP identity_files):
//
//   who      the persona paragraph of AGENTS.md, between its persona markers, and nothing else
//            of that file; Hermes' own identity file (SOUL.md) follows it (assistant-soul.mjs)
//   extra    assistant/extra-instructions.md: the owner's extra instructions, which Hermes reads
//            right after "who it is" (SOUL.md is the two together, assistant-soul.mjs)
//   rule:x   rules/x.md; the one-line list of rules in AGENTS.md (mc-compile-rules,
//            tools/compile-rules.js) is brought up to date in the same change. A rule's short
//            name is its own `title:` (ruleName), never its `description:`
//   profile:x  profile/x.md
//   skill:x  skills/x/SKILL.md; a skill the package keeps up to date stays the person's once they
//            change it (packaged-skills.mjs keeps an edited skill and offers the update for review)
//
// The page numbers rules, the files about the owner and skills (overview), and the chat on the
// page is given the same numbers (chatContext), so "change rule 13" means the rule the page shows
// as 13, and the rules read before every job carry the numbers AGENTS.md gives them.
//
// What the page shows must save: a field the person did not change is never refused for its
// length or form, and never written (rulePlan).
//
// Only those paths: a target names one by a narrow pattern, every folder on the way must be a
// real folder (not a link) inside the workspace, the file a regular file. Every change is written
// through the workspace's transaction writer under its lock, and kept as a version of its own
// with a message saying what changed (identity-history.mjs); undo and restore are new changes
// that bring an older text back. A file with two versions waiting in Settings > Review
// conflicting edits is not changed here until that review is settled.
const require=createRequire(import.meta.url);
let compiler=null;try{compiler=require(fileURLToPath(new URL('../../tools/compile-rules.js',import.meta.url)));}catch{}

export const MANUAL='AGENTS.md';
// What the page calls AGENTS.md: "manual" meant nothing to the owner (16 October 2026).
const MAIN='your assistant\'s main instructions (AGENTS.md)';
// Hermes cuts a context file past 20,000 characters (it keeps the start and the end and drops the
// middle: prompt_builder.py CONTEXT_FILE_MAX_CHARS); the starter's manual asks to stay under 19,000.
export const MANUAL_LIMIT=20000,MANUAL_WARN=19000;
// A rule's short name: a few words, so the owner can find it among fifty.
export const NAME_LIMIT=60;
import {PERSONA_BEGIN_LINE,PERSONA_END_LINE,personaParts,personaOf,withPersona,markedManual,unmarkedManual} from './persona.mjs';
export {PERSONA_BEGIN_LINE,PERSONA_END_LINE,personaParts,personaOf,withPersona,markedManual,unmarkedManual};
const SLUG=/^[a-z0-9][a-z0-9._-]{0,99}$/,NAME=/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/;
const chars=text=>[...String(text??'')].length;
const lf=text=>String(text??'').replace(/\r\n?/g,'\n');
export class ShelfError extends Error{constructor(message,code,extra={}){super(message);this.code=code;Object.assign(this,extra);}}
const refuse=(message,code='REFUSED',extra)=>{throw new ShelfError(message,code,extra);};

// ---- Headers (the lines between the two --- at the top of a rule or recipe) -------------------
export function splitFront(text){
  const m=/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m?{front:m[1],head:m[0],body:text.slice(m[0].length)}:{front:null,head:'',body:text};
}
// Read as tools/compile-rules.js reads it: `key: value`, a value in double quotes unquoted.
// A value YAML writes over the indented lines below its key (`key: >`) is read as one line.
export function readFront(front){
  const out={},lines=String(front||'').split(/\r?\n/);
  for(let i=0;i<lines.length;i++){const m=/^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/.exec(lines[i]);if(!m)continue;let v=m[2].trim();
    if(/^[>|][+-]?$/.test(v)){const parts=[];while(i+1<lines.length&&/^[ \t]+\S/.test(lines[i+1]))parts.push(lines[++i].trim());v=parts.join(v.startsWith('|')?'\n':' ');}
    else if(v.length>1&&v.startsWith('"')&&v.endsWith('"'))v=v.slice(1,-1).replace(/\\"/g,'"');
    out[m[1]]=v;}
  return out;
}
const quoted=value=>'"'+String(value).replace(/"/g,'\\"')+'"';
// Changes the given keys in place, keeps every other line as it was, adds new keys at the end.
export function setFront(text,updates,{quote=quoted}={}){
  const eol=text.includes('\r\n')?'\r\n':'\n',{front,body}=splitFront(text);
  const lines=front===null?[]:front.split(/\r?\n/),done=new Set();
  for(let i=0;i<lines.length;i++){const m=/^([a-zA-Z_][a-zA-Z0-9_]*):/.exec(lines[i]);if(m&&Object.hasOwn(updates,m[1])&&!done.has(m[1])){
    // A line that already says this is left exactly as it is written.
    const multi=i+1<lines.length&&/^[ \t]+\S/.test(lines[i+1]);if(!multi&&readFront(lines[i])[m[1]]===String(updates[m[1]])){done.add(m[1]);continue;}
    lines[i]=m[1]+': '+quote(updates[m[1]]);done.add(m[1]);
    // A value written over several lines (YAML's folded or indented forms) goes with its key.
    while(i+1<lines.length&&/^[ \t]+\S/.test(lines[i+1]))lines.splice(i+1,1);}}
  for(const [key,value] of Object.entries(updates))if(!done.has(key))lines.push(key+': '+quote(value));
  return '---'+eol+lines.join(eol)+eol+'---'+eol+(front===null?body.replace(/^\r?\n?/,''):body);
}
const oneLine=value=>String(value??'').replace(/\s*\r?\n\s*/g,' ').trim();
// A skill's description is read as YAML by the assistants: written as YAML's double-quoted text.
const yamlQuoted=value=>'"'+String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';

// ---- Names in words --------------------------------------------------------------------------
// "never-spend-my-money" -> "Never spend my money"; "merged:finish-the-whole-task" -> "Merged: finish
// the whole task". A hyphen between digits stays, so a date reads as a date.
export function inWords(value){
  const w=String(value??'').replace(/:\s*/g,': ').replace(/(?<=[\p{L}\d])[-_.]+(?=\p{L})|(?<=\p{L})[-_.]+(?=\d)/gu,' ').replace(/\s+/g,' ').trim();
  return w.charAt(0).toUpperCase()+w.slice(1);
}
// The first words of a sentence, at most `max` characters, marked as cut when they are.
export function firstWords(text,max=40){
  const plain=oneLine(text).replace(/[`*]/g,'');let out='';
  for(const word of plain.split(' ').filter(Boolean)){const next=out?out+' '+word:word;if(chars(next)>max)break;out=next;}
  if(!out)return [...plain].slice(0,max).join('');
  return out===plain?out:out.replace(/[,;:.!?]+$/,'')+'…';
}
// A rule's short name: its own `title:`; else its file name in words, when that is short; else the
// first words of its sentence. Never its `description:`: in an owner's own files that is often a
// long summary written for another program, and until 16 October 2026 the page showed it as the
// name and refused to save a rule whose untouched description was long ("Keep the rule's name
// short", on a rule where only "Read before every job" had been switched).
export function ruleName(slug,h){
  const own=oneLine(h.title);if(own)return own;
  const words=inWords(slug);if(chars(words)<=40)return words;
  return firstWords(h.line||words,40);
}
// The start of a page's first paragraph of prose, for its tile: past headings, comments, tables,
// code and rules, a hard-wrapped paragraph joined into one line (the page strips inline marks).
export function proseStart(body,max=220){
  for(const block of lf(body).replace(/<!--[\s\S]*?-->/g,'').replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm,'').split(/\n\s*\n/)){
    if(/^(?: {4}|\t)/.test(block.replace(/^\n+/,'')))continue;
    const lines=block.split('\n').filter(l=>l.trim()&&!/^\s*(#{1,6}\s|\||```|~~~|<|[-*_=]{3,}\s*$)/.test(l));
    if(!lines.length)continue;
    const text=lines.map(l=>l.trim().replace(/^(?:[-*+]|\d+[.)])\s+/,'')).join(' ');
    return [...text].length>max?[...text].slice(0,max).join('').replace(/\s+\S*$/,'')+'…':text;
  }
  return '';
}
// A rule's kind in words, as the page tags it and as the chat is told it.
export const KIND_WORDS={must:'Must',never:'Never',how:'How it works'};
const kindLine=r=>(KIND_WORDS[r.group]||KIND_WORDS.how)+': '+r.line;
// Where a rule that is not read before every job is read, in the page's words, and the order of
// those groups on the page: the companies, each skill, when its subject comes up, then the rest.
export function placeOf(where){
  const w=String(where??'').trim();
  if(w==='company'||w==='companies')return {key:'company',label:'For the companies',rank:0};
  const skill=/^skill:\s*(.+)$/.exec(w);if(skill)return {key:'skill:'+skill[1],label:'For the skill '+inWords(skill[1]).toLowerCase(),rank:1};
  if(['','search','when-it-matters','when-needed'].includes(w))return {key:'when-it-matters',label:'When its subject comes up',rank:2};
  return {key:w,label:inWords(w),rank:3};
}

// How a new rule from the assistant is added (the settings record "rules"): at once, or shown to
// the owner first. No record, or any other value, is "automatic", as every rule was added before.
export const NEW_RULES=['automatic','ask-first'];
// Every rule the assistant adds waits for the owner's answer (9 December 2026): automatic asks
// yes or no, ask-first also offers to change the wording or a rule much like it.
const NEW_RULES_WORDS={automatic:'Ask yes or no','ask-first':'Ask first'};
// "Is there already a rule that says this?": words of three letters or more shared by the two
// texts, without these, each cut to a rough stem. Similar is at least two shared words, one of them
// a word of the rule's own name (what the rule is about), that make up more than half of the new
// rule's words; or, for a short new rule, every word of the rule's name, making up at least half of
// the new rule's words ("never sign emails as me" is the rule "Never sign as me"). When the name has
// a single such word, the new rule also needs another word of the name (NAME_SKIP below aside):
// "never sign emails as me" has "sign" and "as", "Ask me about doubt" has "doubt" and "ask" of "When
// in doubt, ask", while "Sign me up for the gym" and "Never sign up for newsletters" share only "sign"
// and are not "Never sign as me". Near-duplicates of the starter rules match. A single word in
// common never turns an automatic save into a question, and neither do everyday words a long rule happens to use: "Put
// emoji in an email you draft for me" shares "email" and "draft" with "Never send anything in my
// name", and is still not that rule.
const STOP=new Set('a an the and or but if then so to of in on at for from by with without about into over under as is are be been being was were do does did done not no never always must i me my mine you your it its this that these those there here what which who whom when where why how any anything something everything some all each every one ever just only also than too very can could should would will shall may might ask asked'.split(' '));
const plainWords=text=>String(text??'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9 ]+/g,' ').split(/\s+/).filter(Boolean);
const stem=w=>w.replace(/(ing|ed|es|s)$/,'').replace(/(.)\1$/,'$1');
const contentWords=text=>new Set(plainWords(text).filter(w=>w.length>2&&!STOP.has(w)).map(stem));
// The words of a rule's name for that second word: any word but "never" and the like and the
// pronouns of the owner and the assistant ("as" and "in" count, "me" does not).
const NAME_SKIP=new Set('never always not no don dont i me my mine you your'.split(' '));
const nameWords=text=>new Set(plainWords(text).filter(w=>!NAME_SKIP.has(w)).map(w=>w.length>2&&!STOP.has(w)?stem(w):w));
// A rule shown to the owner first waits here for their answer: at most this many, for this long.
// A restart forgets them; answering one then says it is no longer waiting, and the rule is shown again.
const PROPOSALS_KEPT=20,PROPOSAL_MS=24*60*60*1000;
const ANSWERS=['add','reword','change','leave'];
// The changes the assistant makes only after the owner's yes to them (offerChange, 9 December 2026).
export const CHANGES=['save','remove_rule','undo','restore','rules_setting'];
// The owner's words, compared as they read: case, curly quotes and spacing aside (ownerAsked).
const spoken=s=>String(s??'').toLowerCase().replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/\s+/g,' ').trim();
const bare=s=>spoken(s).normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/ß/g,'ss').replace(/[^\p{L}\p{N} ]+/gu,' ').replace(/\s+/g,' ').trim();
// A yes to a change shown to the owner (9 December 2026): the whole message says yes and nothing
// else, in English or German, with at most the words that name the change ("Yes, remove it", "Ja,
// mach das bitte"). A question, a no, a "but" or any other word is no yes, and the change waits.
const YES=new Set('yes yeah yep yup ok okay sure alright absolutely definitely agreed perfect fine ja jo jep jawohl klar genau gerne gern passt einverstanden naturlich sicher'.split(' '));
const YES_PHRASES=['do it','do that','go ahead','go for it','please do','of course','all right','sounds good','mach das','mach es','machs','mach','leg los','in ordnung','auf jeden fall'].map(p=>p.split(' '));
const YES_ALSO=new Set([...YES_PHRASES.flat(),...'please pls bitte thanks thank you danke then dann now jetzt it that this them so es das sie ihn remove delete undo restore change save switch bring back add apply losch losche entfern entferne andere andern speicher speichere ruckgangig zuruck stell um'.split(' ')]);
// A Telegram reply as the assistant's program keeps it: '[Replying to your previous message: "<the
// message answered>"]', a blank line, then what the owner wrote (hermes-agent gateway/run_inbound.py).
// ownWords splits the two: text is the owner's own words, quoted the message they answered.
const REPLY=/^\[Replying to[^\]:"]*: "([\s\S]*)"\]\n\n([\s\S]*)$/;
const ownWords=raw=>{const m=REPLY.exec(String(raw??''));return m?{text:m[2],quoted:m[1]}:{text:String(raw??'')};};
export const isYes=raw=>{
  const text=ownWords(raw).text;if(/[?¿]/.test(text))return false;
  const words=bare(text).split(' ').filter(Boolean);
  if(!words.length||words.length>8||!words.every(w=>YES.has(w)||YES_ALSO.has(w)))return false;
  return words.some(w=>YES.has(w))||YES_PHRASES.some(p=>words.some((_,i)=>p.every((w,j)=>words[i+j]===w)));
};
// The notebook's copy of a message it handed the assistant's program, page context appended, is
// recorded in that program's own store too, moments later (newestOwnerMessages).
const RELAY_MS=5*60*1000;
// Why an answer to a proposal was not taken (ownerAnswer), said so the assistant knows what to do
// next instead of asking again and again (9 December 2026, the review of #1443).
const again=say=>' Send them this, word for word, as one message, and wait for their answer: "'+say+'"';
const NOT_HEARD={
  none:say=>'Nothing was changed: the owner has not answered since you proposed it.'+again(say),
  'not-yes':say=>'Nothing was changed: their newest message is no plain yes (such as yes, ok, do it, ja, mach das).'+again(say),
  words:()=>'Nothing was changed: pass their answer as words, copied exactly from their newest message (all of it, or at least three words of it).',
  'not-shown':say=>'Nothing was changed: the message right before their answer did not show them this change, so their answer may be about something else.'+again(say),
  used:say=>'Nothing was changed: that message of theirs already answered another proposal, and one answer makes one change.'+again(say)
};
// The rows of the assistant's program's own store (Hermes' state.db) that are the owner's own
// messages: its cron runs, its helpers, the notes and summaries it writes itself as "user" rows,
// and the turns it took back are not (review of #1443). Columns an older store lacks are skipped.
const HERMES_NOT_OWNER_SOURCES=['cron','tool','subagent'];
const hermesNote=text=>/^\[/.test(text)&&!REPLY.test(text);
// Whether a message of the owner's holds the words passed as theirs: all of it, or at least three
// words of it (ownerAsked).
const holds=(text,said,plain)=>bare(text)===plain||plain.split(' ').length>=3&&spoken(text).includes(said);

export class IdentityShelf{
  constructor(store,{assistantHome=()=>null,now=()=>new Date(),recentWindowMs=20*60*1000}={}){
    this.store=store;this.root=store.root;this.assistantHome=assistantHome;this.now=now;this.recentWindowMs=recentWindowMs;this.history=new ShelfHistory(store);
    this.proposals=new Map();
    // The owner's messages that answered a proposal, and which: one answer makes one change.
    this.answered=new Map();
  }
  // ---- Paths --------------------------------------------------------------------------------
  target(target){
    const t=String(target??'');
    if(t==='who')return {kind:'who',target:t,file:MANUAL,label:'who it is'};
    if(t==='extra')return {kind:'extra',target:t,file:EXTRA,label:'the extra instructions',missingOk:true};
    const m=/^(rule|profile|skill):(.+)$/.exec(t);if(!m)refuse('Choose a part of this page: who it is, the extra instructions, a rule, something it knows about you or a skill.','UNKNOWN_TARGET');
    const [,kind,name]=m;
    if(name.includes('..')||windowsInvalid(name)||!(kind==='rule'?SLUG:NAME).test(name)||kind==='rule'&&['readme','memory'].includes(name.toLowerCase()))refuse('That is not one of the files this page shows.','UNKNOWN_TARGET');
    const file=kind==='rule'?'rules/'+name+'.md':kind==='profile'?'profile/'+name+'.md':'skills/'+name+'/SKILL.md';
    return {kind,target:t,name,file,label:kind==='rule'?'the rule "'+name+'"':kind==='profile'?file:'the skill "'+name+'"'};
  }
  // The absolute path of a workspace file, refusing links and anything outside the workspace.
  // missing: whether the file itself may be absent (a new rule, a removed one brought back).
  safePath(relative,{missing=false}={}){
    if(!durable(relative))refuse('That is not one of the files this page shows.','UNKNOWN_TARGET');
    const parts=relative.split('/');let at=this.root;
    const realRoot=fs.realpathSync(this.root);
    for(const part of parts.slice(0,-1)){
      at=path.join(at,part);let stat=null;try{stat=fs.lstatSync(at);}catch{}
      if(!stat){if(missing)continue;refuse('This file is missing.','MISSING',{status:404});}
      if(stat.isSymbolicLink()||!stat.isDirectory())refuse('This folder leads outside your mission control, so it is not changed here.','LINKED');
    }
    const file=path.join(this.root,...parts);let stat=null;try{stat=fs.lstatSync(file);}catch{}
    if(!stat&&!missing)refuse('This file is missing.','MISSING',{status:404});
    if(stat&&(stat.isSymbolicLink()||!stat.isFile()))refuse('This file leads outside your mission control, so it is not changed here.','LINKED');
    let real=path.dirname(file);while(!fs.existsSync(real))real=path.dirname(real);real=fs.realpathSync(real);
    if(real!==realRoot&&!real.startsWith(realRoot+path.sep))refuse('This file leads outside your mission control, so it is not changed here.','LINKED');
    return file;
  }
  readBytes(relative){const file=this.safePath(relative,{missing:true});try{return fs.readFileSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
  readText(relative){const bytes=this.readBytes(relative);return bytes===null?null:bytes.toString('utf8');}
  realFolder(relative){const dir=path.join(this.root,relative);let stat=null;try{stat=fs.lstatSync(dir);}catch{}return !!stat&&stat.isDirectory()&&!stat.isSymbolicLink();}
  // ---- What the page lists --------------------------------------------------------------------
  ruleNames(){return this.realFolder('rules')?fs.readdirSync(path.join(this.root,'rules'),{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.md')&&!['README.md','MEMORY.md'].includes(e.name)&&SLUG.test(e.name.slice(0,-3))).map(e=>e.name.slice(0,-3)).sort():[];}
  // A folder's README (what the folder is for) is not a page about the owner, as it is no rule.
  profileNames(){return this.realFolder('profile')?fs.readdirSync(path.join(this.root,'profile'),{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.md')&&!['readme.md','memory.md'].includes(e.name.toLowerCase())&&NAME.test(e.name.slice(0,-3))&&!windowsInvalid(e.name)).map(e=>e.name.slice(0,-3)).sort():[];}
  skillNames(){
    if(!this.realFolder('skills'))return [];
    return fs.readdirSync(path.join(this.root,'skills'),{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.name.startsWith('.')&&NAME.test(e.name)&&!windowsInvalid(e.name)).map(e=>e.name)
      .filter(name=>{try{const s=fs.lstatSync(path.join(this.root,'skills',name,'SKILL.md'));return s.isFile()&&!s.isSymbolicLink();}catch{return false;}}).sort();
  }
  // Paths with two versions waiting for the owner's review (conflicts/, Settings).
  waitingReviews(){
    const dir=path.join(this.root,'conflicts');if(!fs.existsSync(dir))return new Set();
    const out=new Set();for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json'))){try{const c=JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));if(!c.resolved_at&&typeof c.path==='string')out.add(c.path);}catch{}}return out;
  }
  // ---- Reading one part -------------------------------------------------------------------------
  view(t,text){
    if(text===null)return null;
    if(t.kind==='who')return personaOf(text);
    if(t.kind==='extra')return lf(text).trim()||null;
    if(t.kind==='rule')return this.ruleFields(t.name,text);
    if(t.kind==='skill'){const {front,body}=splitFront(text),h=readFront(front);return {name:h.name||t.name,description:h.description||'',steps:lf(body).replace(/^\n+/,'')};}
    const {front,body}=splitFront(text);return {text:lf(body).replace(/^\n+/,''),kept_details:front!==null};
  }
  ruleFields(slug,text){
    const {front,body}=splitFront(text),h=readFront(front);
    return {slug,title:ruleName(slug,h),line:oneLine(h.line),group:['must','never','how'].includes(h.group)?h.group:'how',always:h.where===undefined||h.where==='always',where:h.where===undefined?'always':String(h.where),story:lf(body).replace(/^\n+/,'')};
  }
  viewText(t,view){return view===null?null:typeof view==='string'?view:JSON.stringify(view);}
  // kept_under: a list of rules kept by the owner's own program keeps the file under 19,000 (checkManual).
  manualInfo(text){return {exists:text!==null,chars:chars(text||''),limit:MANUAL_LIMIT,warn:MANUAL_WARN,kept_under:this.rulesKeeper(text)?MANUAL_WARN:null};}
  skillOrigin(name,bytes){
    let ledger={},known={};
    try{ledger=JSON.parse(fs.readFileSync(path.join(this.store.state,'packaged-skills.json'),'utf8'));}catch{}
    try{known=JSON.parse(fs.readFileSync(fileURLToPath(new URL('../data/recipe-revisions.json',import.meta.url)),'utf8'));}catch{}
    const digest=normalized(bytes),key=hash(path.join(this.root,'skills',name,'SKILL.md')),revisions=known[name+'/SKILL.md']||[];
    if(ledger[key]===digest||revisions.includes(digest))return 'shipped';
    return ledger[key]!==undefined||revisions.length?'changed':'own';
  }
  read(target){
    const t=this.target(target),text=this.readText(t.file),waiting=this.waitingReviews();
    if(t.kind==='who'){
      if(text===null)return {...t,state:'no-manual',manual:this.manualInfo(null)};
      const persona=personaOf(text);
      if(persona===null)return {...t,state:'no-markers',proposal:markedManual(text).persona,manual:this.manualInfo(text),review_waiting:waiting.has(MANUAL)};
      return {...t,state:'ok',text:persona,hash:hash(persona),manual:this.manualInfo(text),soul:this.soulInfo(),review_waiting:waiting.has(MANUAL)};
    }
    // None yet is a part like any other: it is written by its first save.
    if(t.kind==='extra'){const now=lf(text??'').trim();return {...t,state:text===null?'missing':'ok',text:now,hash:hash(now),soul:this.soulSize(),review_waiting:waiting.has(EXTRA)};}
    if(text===null)refuse('This file is missing.','MISSING',{status:404});
    this.safePath(t.file);
    return {...t,state:'ok',fields:this.view(t,text),hash:hash(Buffer.from(text,'utf8')),review_waiting:waiting.has(t.file)||t.kind==='rule'&&waiting.has(MANUAL),
      ...(t.kind==='rule'?{manual:this.manualInfo(this.readText(MANUAL))}:{}),...(t.kind==='skill'?{origin:this.skillOrigin(t.name,Buffer.from(text,'utf8'))}:{})};
  }
  // What the assistant's program reads first (SOUL.md): ours (written from "who it is" and the
  // extra instructions), its owner's own text (shown on the page, with "Bring it here"), or none.
  soulInfo(){const home=this.assistantHome(),soul=readSoul(home);return {kind:soul.kind,...(soul.kind==='own'?{text:soul.text,...(soul.linked?{linked:true}:{})}:{}),...this.soulSize()};}
  // How long SOUL.md is when written from the two parts: Hermes reads at most SOUL_LIMIT of it.
  soulSize(persona,extra){
    try{persona??=personaOf(this.readText(MANUAL)||'');extra??=this.readText(EXTRA);}catch{}
    return {chars:soulChars(persona||'',extra||''),limit:SOUL_LIMIT,warn:SOUL_LIMIT-1000};
  }
  rulesState(manual){
    if(!compiler)return 'unavailable';if(manual===null)return 'no-manual';
    if(manual.indexOf(compiler.BEGIN)===-1||manual.indexOf(compiler.END)===-1)return 'no-place';
    const result=this.compiled(manual,new Map());if(result.problem)return 'problem';if(result.next===manual)return 'ok';
    return this.rulesKeeper(manual)?'kept-elsewhere':'out-of-step';
  }
  // The program that keeps the list of rules, when it is not this kit's own: the opening line of the
  // list names it ("compiled from rules/ by scripts/compile-rules.py"). Null for
  // the kit's own list (mc-compile-rules), for a list whose opening line names no program, and for a
  // manual without a list.
  rulesKeeper(manual){
    if(!compiler||manual===null||manual===undefined)return null;
    const i=manual.indexOf(compiler.BEGIN),close=i===-1?-1:manual.indexOf('-->',i);if(close===-1)return null;
    const line=manual.slice(i+compiler.BEGIN.length,close);if(/\bmc-compile-rules\b/.test(line))return null;
    const named=/\bby\s+(\S+?)[.,;:]?(?=\s|$)/.exec(line);
    return named?{program:named[1]}:null;
  }
  // Everything the page shows, numbered. Rules come in the order the page lists them: first the
  // ones read before every job, with the numbers AGENTS.md gives them (ruleNumbers), then the rest
  // grouped by where they are read (placeOf), numbered on. The files about the owner and the
  // skills are numbered 1, 2, 3 in their own lists.
  overview(){
    const manual=this.readText(MANUAL),waiting=this.waitingReviews();
    const persona=manual===null?null:personaOf(manual);
    const who=manual===null?{state:'no-manual'}:persona===null?{state:'no-markers',proposal:markedManual(manual).persona}:{state:'ok',text:persona,hash:hash(persona)};
    const read=this.ruleNames().map(slug=>{try{const text=this.readText('rules/'+slug+'.md');return {text,rule:{target:'rule:'+slug,...this.ruleFields(slug,text),story:undefined,review_waiting:waiting.has('rules/'+slug+'.md')}};}catch{return null;}}).filter(Boolean);
    const numbers=this.ruleNumbers(manual,read);
    // about: what the tile says under the name of a rule without its one sentence (most rules read
    // only for one job have none): its description, the one place its file says what it is.
    // stated: the file names its kind; a rule read before every job is always listed under one.
    const rules=read.map(({rule,text})=>{const h=readFront(splitFront(text).front);return {...rule,n:numbers.get(rule.slug),stated:rule.always||h.group!==undefined,...(rule.line?{}:{about:oneLine(h.description)}),...(rule.always?{}:{place:(({key,label})=>({key,label}))(placeOf(rule.where))})};}).sort((a,b)=>a.n-b.n);
    const profile=this.profileNames().map(name=>{try{const text=this.readText('profile/'+name+'.md'),body=lf(splitFront(text).body),title=(body.match(/^#\s+(.+)$/m)||[])[1]||inWords(name);return {target:'profile:'+name,name,title:oneLine(title),preview:proseStart(body),review_waiting:waiting.has('profile/'+name+'.md')};}catch{return null;}}).filter(Boolean).map((p,i)=>({n:i+1,...p}));
    const skills=this.skillNames().map(name=>{try{const bytes=this.readBytes('skills/'+name+'/SKILL.md'),h=readFront(splitFront(bytes.toString('utf8')).front);return {target:'skill:'+name,name,title:inWords(h.name||name),description:h.description||'',origin:this.skillOrigin(name,bytes),review_waiting:waiting.has('skills/'+name+'/SKILL.md')};}catch{return null;}}).filter(Boolean).map((k,i)=>({n:i+1,...k}));
    let extra;try{const e=this.read('extra');extra={state:e.state,text:e.text,hash:e.hash,review_waiting:e.review_waiting};}catch(error){extra={state:'unavailable',text:'',reason:error.message};}
    return {manual:{...this.manualInfo(manual),review_waiting:waiting.has(MANUAL),rules_list:this.rulesState(manual),rules_program:this.rulesKeeper(manual)?.program??null},who,extra,soul:this.soulInfo(),rules,profile,skills,new_rules:this.newRules()};
  }
  // slug -> number. The rules read before every job keep the number the list in AGENTS.md gives
  // them (the compiler reads it back, compile-rules.js listed): that list is what the assistant
  // reads, and where it is up to date it is exactly the compiler's own order (numbered). A rule
  // the list does not carry yet follows in the compiler's order. The rules read only when their
  // subject comes up are numbered on, group by group in the page's order, by file name inside one.
  ruleNumbers(manual,read){
    const out=new Map(),always=read.filter(r=>r.rule.always),rest=read.filter(r=>!r.rule.always);
    const listed=compiler&&manual!==null?compiler.listed(manual):new Map();let last=0;
    for(const {rule} of always)if(listed.has(rule.slug)){out.set(rule.slug,listed.get(rule.slug));last=Math.max(last,listed.get(rule.slug));}
    const order=compiler?compiler.numbered(always.map(r=>({name:r.rule.slug+'.md',text:r.text})),{keepFrame:true}).rules.map(r=>r.slug):[];
    for(const slug of [...order,...always.map(r=>r.rule.slug)])if(!out.has(slug))out.set(slug,++last);
    const placed=rest.map(r=>({slug:r.rule.slug,place:placeOf(r.rule.where)})).sort((a,b)=>a.place.rank-b.place.rank||a.place.label.localeCompare(b.place.label)||a.slug.localeCompare(b.slug));
    for(const {slug} of placed)out.set(slug,++last);
    return out;
  }
  // A part named the way the page names it: 'rule 29, "Tickets arrive readable"', 'skill 4, "Keep
  // a note"', and a file about the owner by its own title alone, '"My projects and priorities"' (a
  // page is in a book or a magazine, 26 October 2026); a rule removed has no number left.
  // Every version's message says this, never a file name (16 October 2026: 'Changed the rule
  // "tickets-reach-fictional-alex-as-formatted-markdown"'). Messages written before stay as they were.
  pageName(t){
    try{
      if(t.kind==='rule'){
        const read=this.ruleNames().map(slug=>{const text=this.readText('rules/'+slug+'.md');return {text,rule:this.ruleFields(slug,text)};});
        const n=this.ruleNumbers(this.readText(MANUAL),read).get(t.name),title=read.find(r=>r.rule.slug===t.name)?.rule.title||inWords(t.name);
        return n?'rule '+n+', "'+title+'"':'the rule "'+title+'"';
      }
      if(t.kind==='profile'||t.kind==='skill'){
        const names=t.kind==='profile'?this.profileNames():this.skillNames(),i=names.indexOf(t.name),text=this.readText(t.file);
        const title=t.kind==='profile'?oneLine((lf(splitFront(text||'').body).match(/^#\s+(.+)$/m)||[])[1]||inWords(t.name)):inWords(readFront(splitFront(text||'').front).name||t.name);
        if(t.kind==='profile')return '"'+title+'"';
        return i>=0?'skill '+(i+1)+', "'+title+'"':'the skill "'+title+'"';
      }
    }catch{}
    return t.label;
  }
  // What the chat on the page is told with every message: that the owner has the page open, and
  // the numbers it shows, so "change rule 13" reaches the rule shown as 13. Each rule's sentence
  // comes after its kind in words ("Never: use your real employer or client names ..."): the
  // sentence only says what it means after its heading in AGENTS.md, and quoted without it, it
  // says the opposite (16 October 2026, "which rule is number 13?"). detail adds "who it is" and
  // the extra instructions, for an assistant without tools to read them (domains.mjs).
  chatContext({label,detail=false}={}){
    const o=this.overview(),name=oneLine(label).slice(0,40),always=o.rules.filter(r=>r.always),rest=o.rules.filter(r=>!r.always);
    const said=r=>r.line?'. '+(r.always||r.stated?KIND_WORDS[r.group]+': ':'')+r.line:'';
    const lines=['The owner has the notebook page '+(name?'"'+name+'" ':'')+'open that shows who you are, your rules, what you know about them and your skills, numbered as below. When they name one by its number ("rule 13", "skill 4"), they mean the one with that number here. Change these only with the identity_files tool, as that page does: read the part first, then change it with its expected_hash and their words. A change is made only after their yes to it: the first call answers with a proposal, so show its "say" as one message, word for word, and wait; when their next message says yes, call again with the proposal and their yes as words. Never change these files with file tools.',
      'Who you are: target "who".'+(detail&&o.who.text?' Now: "'+oneLine(o.who.text)+'"':''),
      'Extra instructions, read right after who you are: target "extra".'+(detail?o.extra.text?' Now: "'+oneLine(o.extra.text)+'"':' None yet.':'')];
    if(always.length)lines.push('Rules read before every job, numbered as in AGENTS.md. Each sentence follows its kind: "Must:" is something you always do, "Never:" something you must never do (AGENTS.md lists it under "I must never"), "How it works:" how things work here. Quote a rule with its kind, never its sentence alone: a "Never" sentence alone says the opposite.',...always.map(r=>r.n+'. '+r.title+' ('+r.target+')'+said(r)));
    if(rest.length)lines.push('Rules read only when their subject comes up:',...rest.map(r=>r.n+'. '+r.title+' ('+r.target+'; '+r.place.label.toLowerCase()+')'+said(r)));
    if(o.profile.length)lines.push('What you know about them:',...o.profile.map(p=>p.n+'. '+p.title+' ('+p.target+')'));
    if(o.skills.length)lines.push('Skills:',...o.skills.map(k=>k.n+'. '+k.title+' ('+k.target+')'));
    lines.push('New rules: '+NEW_RULES_WORDS[o.new_rules]+'. Every rule you add waits for their answer: add_rule answers with a proposal, so show its "say" as one message, word for word, and wait for their answer.',
      ...this.waitingProposals().map(p=>'Waiting for their answer: proposal '+p.id+', "'+kindLine(p.proposed)+'"'),
      ...this.waitingChanges().map(p=>'Waiting for their answer: proposal '+p.id+' ('+p.action+(p.target?' '+p.target:'')+'), "'+oneLine(p.say)+'"'));
    return lines.join('\n');
  }
  // A cheap sign of whether any file the page shows changed: the chat compares it before and after
  // a reply, so the page shows what the assistant changed (domains.mjs).
  fingerprint(){
    const files=[MANUAL,EXTRA,...this.ruleNames().map(s=>'rules/'+s+'.md'),...this.profileNames().map(n=>'profile/'+n+'.md'),...this.skillNames().map(n=>'skills/'+n+'/SKILL.md')];
    return hash(files.map(f=>{try{const s=fs.statSync(path.join(this.root,f));return f+':'+s.size+':'+s.mtimeMs;}catch{return f+':-';}}).join('\n'));
  }
  // ---- The list of rules in AGENTS.md ---------------------------------------------------------
  // What AGENTS.md becomes with the rule files as they would be after `changes` (slug -> text or
  // null). The block keeps the opening line and closing paragraph it has, and a block already
  // longer than the compiler's limit may stay as long as it is, never longer.
  //
  // A list kept by a program of the owner's (rulesKeeper) is changed here only while this page
  // writes it exactly as it stands: the list compiled from the rule files as they are now must be
  // the manual's list to the byte. Then a changed rule changes one line of it the way that
  // program would. A list that program writes otherwise (its own headings, numbering or order, a
  // field it reads another way) or one that is behind its rule files is left to that program, and
  // the change is refused before anything is written (15 October 2026: one mission control
  // keeps its list with a compile-rules program of its own, and its push is refused when the list
  // is not what that program writes).
  gather(manual,changes){
    const keeper=this.rulesKeeper(manual);
    if(keeper){const now=this.compiled(manual,new Map());if(!now.problem&&!now.empty&&!now.noPlace&&now.next!==manual){const program=keeper.program||'a program of your own';
      return {problem:'The list of rules in '+MAIN+' is kept by '+program+', and it is not the list this page would write from your rules, so rules are not changed here. Change the rule file in rules/ and run '+program+'.',code:'RULES_KEPT_ELSEWHERE'};}}
    return this.compiled(manual,changes);
  }
  compiled(manual,changes){
    if(!compiler)return {problem:'The program that keeps the list of rules is missing from this installation.'};
    const files=new Map(this.ruleNames().map(slug=>[slug,this.readText('rules/'+slug+'.md')]));
    for(const [slug,text] of changes){if(text===null)files.delete(slug);else files.set(slug,text);}
    const i=manual.indexOf(compiler.BEGIN),j=manual.indexOf(compiler.END),ceiling=i>=0&&j>i?j+compiler.END.length-i+1:0;
    const result=compiler.compileText({files:[...files].map(([slug,text])=>({name:slug+'.md',text})),agentsText:manual,keepFrame:true,ceiling});
    if(result.problems?.length)return {problem:result.problems[0].replace(/`/g,'')};
    // The longest rules by the number and the name the page shows them with, never by file name.
    if(result.tooLong){const numbers=compiler.listed(manual),named=slug=>{let title=inWords(slug);try{const text=files.get(slug);if(text)title=ruleName(slug,readFront(splitFront(text).front));}catch{}return (numbers.has(slug)?'rule '+numbers.get(slug)+', ':'')+'"'+title+'"';};
      return {problem:'The list of rules your assistant reads before every job would be '+result.tooLong.size.toLocaleString('en')+' characters, and it may be at most '+Math.max(result.tooLong.limit,ceiling).toLocaleString('en')+'. Shorten a rule\'s sentence, or merge two rules that say the same thing. The longest now: '+result.tooLong.longest.map(r=>named(r.slug)+' ('+r.chars+' characters)').join('; ')+'.',code:'RULES_TOO_LONG'};}
    if(result.empty)return {next:manual,empty:true};
    if(result.noMarkers)return {next:manual,noPlace:true};
    return {next:result.next};
  }
  // ---- Checks every change to AGENTS.md passes ----------------------------------------------------
  checkManual(before,after){
    const now=chars(after),was=chars(before||''),keeper=this.rulesKeeper(before);
    // A manual whose list of rules a program of the owner's keeps stays under the line such a
    // program keeps it under: one such compile-rules program refuses a manual past 19,000 characters,
    // and the push with it (its runtime-limits.json, "warn").
    if(keeper&&now>MANUAL_WARN&&now>was)refuse('This would make '+MAIN+' '+now.toLocaleString('en')+' characters long. Your list of rules is kept by '+(keeper.program||'a program of your own')+', and this page keeps a file like that under '+MANUAL_WARN.toLocaleString('en')+'. Make something shorter first.','MANUAL_TOO_LONG',{manual:{chars:now,limit:MANUAL_WARN}});
    if(now>=MANUAL_LIMIT&&now>was)refuse('This would make '+MAIN+' '+now.toLocaleString('en')+' characters long. Your assistant\'s program reads only '+MANUAL_LIMIT.toLocaleString('en')+' and drops the middle of a longer one. Make something shorter first.','MANUAL_TOO_LONG',{manual:{chars:now,limit:MANUAL_LIMIT}});
    const found=newFindings(before||'',after);
    if(found.length)refuse('Your assistant\'s program would refuse to read all of '+MAIN+' with "'+found[0].words+'" in it, because those words look like an attempt to take over an assistant. Please say it another way.','LOOKS_LIKE_TAKEOVER',{findings:found});
    return {chars:now,limit:MANUAL_LIMIT,warn:MANUAL_WARN,...(now>=MANUAL_WARN?{warning:'Your assistant reads its main instructions (AGENTS.md) in full before every job, and they are now '+now.toLocaleString('en')+' characters long. Short enough for you to read all of it? Its program stops at '+MANUAL_LIMIT.toLocaleString('en')+'.'}:{})};
  }
  // ---- Writing ----------------------------------------------------------------------------------
  // One change: plan(current) returns {writes: [{file, text|null}], message}; everything it writes
  // is published together, then committed as one version. Runs under the workspace lock.
  // dry: everything is checked as for the change itself and nothing is written; the answer says
  // whether anything would change, and the hash it was checked against (offerChange).
  async change(t,plan,{expected_hash,by='notebook',words,dry=false}={}){
    let outcome;
    const result=await this.store.withLockAsync(()=>{
      let current;try{current=this.read(t.target);}catch(error){if(error.code==='MISSING'&&t.missingOk)current={...t,state:'missing',hash:null};else throw error;}
      if(expected_hash!==undefined&&expected_hash!==current.hash)refuse('This changed since you opened it. Open it again to see the newest version.','CHANGED',{status:409});
      const waiting=this.waitingReviews();
      const {writes,message,extra={}}=plan(current);
      for(const w of writes)if(waiting.has(w.file))refuse('Two versions of '+(w.file===MANUAL?MAIN:w.file)+' are waiting for you in Settings, under Review conflicting edits. Settle that first, then change it here.','REVIEW_WAITING',{status:409});
      const before=new Map(writes.map(w=>[w.file,this.readBytes(w.file)]));
      for(const w of writes)this.safePath(w.file,{missing:true});
      const manualWrite=writes.find(w=>w.file===MANUAL),manual=manualWrite?this.checkManual(before.get(MANUAL)?.toString('utf8')??'',manualWrite.text??''):null;
      if(writes.some(w=>w.file===MANUAL||w.file===EXTRA))this.checkSoul(before,writes);
      const changed=writes.filter(w=>{const old=before.get(w.file);return w.text===null?old!==null:old===null||!old.equals(Buffer.from(w.text,'utf8'));});
      if(dry)return {dry:true,unchanged:!changed.length,hash:current.hash??null};
      if(!changed.length){outcome={unchanged:true};return {saved:true,unchanged:true,...extra};}
      this.store.publishFiles(changed.map(w=>w.text===null?{file:w.file,delete:true}:{file:w.file,text:w.text}));
      // What is on disk now is what is reported, never what was meant to be written.
      const after=new Map(changed.map(w=>[w.file,this.readBytes(w.file)]));
      for(const w of changed){const got=after.get(w.file);if(w.text===null?got!==null:got===null||!got.equals(Buffer.from(w.text,'utf8')))throw Error('The saved file does not hold the change');}
      const fullMessage=COMMIT_PREFIX+message+(by==='assistant'?' (asked in chat)':'');
      let recorded;try{recorded=this.history.record(changed.map(w=>({file:w.file,before:before.get(w.file),after:after.get(w.file)})),fullMessage,{body:words?'Asked in chat: '+oneLine(words).slice(0,500):undefined});}
      catch(error){recorded={commit:null,note:String(error.message).split('\n')[0]};}
      outcome={soulChanged:changed.some(w=>w.file===MANUAL||w.file===EXTRA)};
      return {saved:true,message:fullMessage,files:changed.map(w=>w.file),recorded:{where:recorded.kind||null,commit:recorded.commit||null,...(recorded.note?{note:recorded.note}:{})},...(manual?{manual}:{}),...extra};
    },{timeoutMs:30000});
    if(dry)return result;
    if(outcome?.soulChanged)result.soul=this.followPersona();
    // What the part holds now, read back from disk.
    try{const now=this.read(t.target);result.now=now.kind==='who'||now.kind==='extra'?{text:now.text,hash:now.hash,state:now.state}:{fields:now.fields,hash:now.hash};}catch(error){if(error.code==='MISSING')result.now={removed:true};else throw error;}
    return result;
  }
  // What the assistant's program reads first (SOUL.md) is "who it is" and the extra instructions
  // together: a change that would make that longer than its program reads, or put words in the
  // extra instructions that it refuses to read at all, is refused before anything is written.
  checkSoul(before,writes){
    const was=file=>before.has(file)?before.get(file)?.toString('utf8')??'':this.readText(file)??'';
    const now=file=>{const w=writes.find(x=>x.file===file);return w?w.text??'':was(file);};
    const size=soulChars(personaOf(now(MANUAL))||'',now(EXTRA)),earlier=soulChars(personaOf(was(MANUAL))||'',was(EXTRA));
    if(size>SOUL_LIMIT&&size>earlier)refuse('This would make what your assistant reads first, "who it is" and the extra instructions together, '+size.toLocaleString('en')+' characters long. Its program reads only '+SOUL_LIMIT.toLocaleString('en')+' and drops the middle of a longer text. Make something shorter first.','SOUL_TOO_LONG',{soul:{chars:size,limit:SOUL_LIMIT}});
    const found=newFindings(lf(was(EXTRA)),lf(now(EXTRA)));
    if(found.length)refuse('Your assistant\'s program would refuse to read your extra instructions with "'+found[0].words+'" in them, because those words look like an attempt to take over an assistant. Please say it another way.','LOOKS_LIKE_TAKEOVER',{findings:found});
  }
  // Hermes' identity file follows "who it is" and the extra instructions, unless its owner wrote
  // their own (assistant-soul.mjs).
  followPersona({take=false}={}){
    const home=this.assistantHome();if(!home)return {kind:'no-assistant',written:false};
    try{const persona=personaOf(this.readText(MANUAL)||'');if(persona===null)return {kind:readSoul(home).kind,written:false,reason:'no-persona'};
      const outcome=syncSoul({home,persona,extra:this.readText(EXTRA)??'',take,now:this.now()});return {kind:outcome.kind,written:outcome.written,...(outcome.reason?{reason:outcome.reason}:{}),...(outcome.kept?{kept_copy:true}:{})};}
    catch(error){return {kind:'unknown',written:false,reason:String(error.message).split('\n')[0]};}
  }
  // "Bring it here": a SOUL.md its owner wrote moves into the extra instructions, as a change of
  // its own with an earlier version, after any extra instructions already there; then SOUL.md is
  // written from this page, and the owner's file is kept beside it as a copy (syncSoul).
  async bringSoulHere(options={}){
    const home=this.assistantHome(),soul=readSoul(home);
    if(soul.kind==='no-assistant')refuse('Your assistant\'s program is not connected on this computer.','NO_ASSISTANT',{status:404});
    if(soul.kind!=='own')return {saved:true,unchanged:true,soul:this.followPersona()};
    if(soul.linked||soul.text===null)refuse('That text is a link to a file somewhere else, so it is not brought here. Copy what you want to keep into the extra instructions yourself.','LINKED');
    const t=this.target('extra'),own=lf(soul.text).trim();
    const result=await this.change(t,current=>({writes:[{file:EXTRA,text:[current.text,own].filter(Boolean).join('\n\n')+'\n'}],message:'brought in the text the assistant\'s program read first'}),{...options,expected_hash:undefined});
    result.soul=this.followPersona({take:true});
    return result;
  }
  async save(target,input={},options={}){
    const t=this.target(target);
    if(t.kind==='who'){
      const text=lf(input.text??input.fields?.text).trim();
      if(!text)refuse('"Who it is" cannot be empty.','BLANK');
      return this.change(t,current=>{if(current.state!=='ok')refuse('Your assistant\'s main instructions (AGENTS.md) have no marked "who it is" paragraph yet. Add the marks first.','NO_MARKERS');
        // Only a change is held to the length: the paragraph as it stands always saves.
        if(text!==current.text&&chars(text)>4000)refuse('Keep "who it is" to a few paragraphs, at most 4,000 characters.','TOO_LONG');
        const manual=this.readText(MANUAL);return {writes:[{file:MANUAL,text:withPersona(manual,text)}],message:'changed who it is'};},options);
    }
    // The extra instructions: the whole text; none at all removes the file, an earlier version keeps it.
    if(t.kind==='extra'){
      const text=lf(input.text??input.fields?.text??'').trim();
      return this.change(t,current=>{const eol=(this.readText(EXTRA)||'').includes('\r\n')?'\r\n':'\n';
        return {writes:[{file:EXTRA,text:text?(text+'\n').replace(/\n/g,eol):null}],message:!text?'removed the extra instructions':current.state==='missing'?'added the extra instructions':'changed the extra instructions'};},options);
    }
    const fields=input.fields||{};
    if(t.kind==='rule')return this.change(t,current=>this.rulePlan(t,current,fields,'changed '+this.pageName(t)),options);
    if(t.kind==='skill')return this.change(t,()=>{
      const old=this.readText(t.file),old_description=readFront(splitFront(old).front).description,description=fields.description===undefined?oneLine(old_description):oneLine(fields.description);
      // A description changed here is held to what the assistants read; one left as it was always saves.
      if(description!==oneLine(old_description)){if(!description)refuse('Say in one sentence what this skill is for: your assistant picks a skill by it.','BLANK');if(description.length>1024)refuse('Keep what the skill is for under 1,024 characters.','TOO_LONG');}
      const steps=lf(fields.steps??splitFront(old).body);if(!steps.trim())refuse('A skill needs its steps.','BLANK');
      const headed=description===oneLine(old_description)?old:setFront(old,{description},{quote:yamlQuoted});
      return {writes:[{file:t.file,text:splitFront(headed).head+this.fitBody(old,steps)}],message:'changed '+this.pageName(t)};
    },options);
    return this.change(t,()=>{
      const old=this.readText(t.file),body=lf(input.text??fields.text??'');if(!body.trim())refuse('This page cannot be empty.','BLANK');
      return {writes:[{file:t.file,text:splitFront(old).head+this.fitBody(old,body)}],message:'changed '+this.pageName(t)};
    },options);
  }
  // New text for the part below a file's header, with the blank lines and line endings it had.
  fitBody(old,text){
    const body=old===null?'':splitFront(old).body,eol=(old||'').includes('\r\n')?'\r\n':'\n';
    const lead=body.match(/^(?:\r?\n)*/)[0],trail=body.match(/(?:\r?\n)*$/)[0]||eol;
    return lead+lf(text).replace(/^\n+/,'').replace(/\n+$/,'').replace(/\n/g,eol)+trail;
  }
  // A rule's file as the page's fields describe it, and the list in AGENTS.md brought up to date with it.
  // What the page shows must save (16 October 2026). Each field is checked and written only when
  // the person changed it: a name, a sentence or a kind left as the page showed it is never refused
  // for its length or form and never rewritten, and `description:` is never written from the name
  // (a new rule gets its sentence there). The short name lives in `title:`.
  rulePlan(t,current,fields,message,{create=false}={}){
    const old=create?null:this.readText(t.file),was=old===null?null:this.ruleFields(t.name,old);
    const given=key=>fields[key]!==undefined&&fields[key]!==null;
    const line=given('line')?oneLine(fields.line):was?.line??'';
    const always=given('always')?fields.always!==false:was?.always??true;
    const group=given('group')?String(fields.group):was?.group??'how';
    let title=given('title')?oneLine(fields.title):was?.title??'';
    if(create&&!title)title=firstWords(line,NAME_LIMIT);
    const changed={line:create||line!==was.line,always:create||always!==was.always,group:create||group!==was.group,title:create||title!==was.title};
    if(changed.group&&!['must','never','how'].includes(group))refuse('Choose what kind of rule this is.','BAD_GROUP');
    if(changed.title&&!title)refuse('Give the rule a name: a few words, so you can find it.','BLANK');
    if(changed.title&&chars(title)>NAME_LIMIT)refuse('Keep the rule\'s name to a few words, at most '+NAME_LIMIT+' characters, so you can find it. The whole rule goes in its sentence and its story.','TOO_LONG');
    if(always&&!line&&(changed.line||changed.always))refuse('Write the rule in one sentence: that sentence is what your assistant reads before every job.','BLANK');
    if(changed.line&&chars(line)>400)refuse('Keep the one sentence under 400 characters; the whole story goes below it.','TOO_LONG');
    let story=lf(given('story')?fields.story:was?.story??'');
    if(create&&!/^#\s/.test(story.trimStart()))story='# '+title+'\n\n'+story;
    const oldWhere=old===null?undefined:readFront(splitFront(old).front).where;
    const where=always?'always':oldWhere&&oldWhere!=='always'?oldWhere:'when-it-matters';
    const updates=create?{name:t.name,title,description:line||title,where,group,line,order:String(fields.order??this.nextOrder(group))}
      :{...(changed.title?{title}:{}),...(changed.always?{where}:{}),...(changed.group?{group}:{}),...(changed.line?{line}:{})};
    const base=old??'';const text=setFront(base,updates);const {head}=splitFront(text);
    const next=head+this.fitBody(old,story);
    const manual=this.readText(MANUAL);let writes=[{file:t.file,text:next}];
    if(manual!==null){const gathered=this.gather(manual,new Map([[t.name,next]]));if(gathered.problem)refuse(gathered.problem,gathered.code||'RULES_PROBLEM');if(gathered.next!==manual)writes.push({file:MANUAL,text:gathered.next});}
    return {writes,message};
  }
  nextOrder(group){let max=0;for(const slug of this.ruleNames()){const h=readFront(splitFront(this.readText('rules/'+slug+'.md')).front);if((h.group||'how')===group&&/^\d+$/.test(h.order||''))max=Math.max(max,Number(h.order));}return max+1;}
  // The file a new rule would get, and its short name.
  newRuleTarget(fields){
    const title=oneLine(fields.title)||firstWords(fields.line,NAME_LIMIT);if(!title)refuse('Give the rule a name or its one sentence.','BLANK');
    if(chars(title)>NAME_LIMIT)refuse('Keep the rule\'s name to a few words, at most '+NAME_LIMIT+' characters, so you can find it. The whole rule goes in its sentence and its story.','TOO_LONG');
    const base=title.normalize('NFKD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60).replace(/-+$/,'')||'rule';
    const taken=new Set(this.ruleNames());let slug=base;for(let n=2;taken.has(slug)||fs.existsSync(path.join(this.root,'rules',slug+'.md'));n++)slug=base+'-'+n;
    return {t:{...this.target('rule:'+slug),missingOk:true},title};
  }
  async addRule(fields={},options={}){
    const {t,title}=this.newRuleTarget(fields);
    return this.change(t,current=>this.rulePlan(t,current,{...fields,title},'added the rule "'+title+'"',{create:true}),{...options,expected_hash:undefined}).then(result=>({...result,target:t.target}));
  }
  // ---- A new rule from the assistant ---------------------------------------------------------------
  newRules(){return this.store.get('settings','rules')?.new_rules==='ask-first'?'ask-first':'automatic';}
  async setNewRules(mode){
    if(!NEW_RULES.includes(mode))refuse('Choose Ask yes or no, or Ask first.','BAD_MODE');
    await this.store.saveAsync('settings',{id:'rules',new_rules:mode});
    return {saved:true,new_rules:mode};
  }
  // The rules that say much the same as these fields (STOP above), most alike first, at most three.
  similarRules(fields){
    const text=oneLine(fields.title)+' '+oneLine(fields.line),proposed=contentWords(text),said=nameWords(text);if(!proposed.size)return [];
    return this.overview().rules.map(r=>{const own=contentWords(r.title+' '+(r.line||r.about||'')),named=contentWords(r.title),shared=[...proposed].filter(w=>own.has(w));
      return {rule:r,shared:shared.length,named:shared.some(w=>named.has(w)),wholeName:named.size>0&&[...named].every(w=>proposed.has(w))&&(named.size>1||[...nameWords(r.title)].filter(w=>said.has(w)).length>=2),cover:shared.length/proposed.size};})
      .filter(x=>x.named&&(x.shared>=2&&x.cover>0.5||x.wholeName&&x.cover>=0.5)).sort((a,b)=>b.cover-a.cover||b.shared-a.shared).slice(0,3)
      .map(({rule:r})=>({target:r.target,n:r.n,title:r.title,group:r.group,line:r.line||r.about||''}));
  }
  // A rule the assistant was asked to add. Nothing is written: the answer is a proposal, the one
  // message to show the owner (say) and the id the assistant answers it with. Until 9 December 2026
  // a rule was saved at once when new rules were added automatically, on any three words of the
  // owner's newest message, a rule read before every job too. Now automatic asks yes or no
  // (offerChange, answered with their yes); ask first also offers to change the wording, or a rule
  // much like it (answerRule).
  async offerRule(fields={},options={}){
    const mode=this.newRules();
    if(mode==='automatic')return {...await this.offerChange('add_rule',undefined,{fields},options),new_rules:mode};
    const similar=this.similarRules(fields);
    const {t,title}=this.newRuleTarget(fields),proposed={...fields,title};
    this.rulePlan(t,null,proposed,'',{create:true});
    const id='rule-'+randomUUID().slice(0,8);
    const shown={title,group:proposed.group||'how',line:oneLine(proposed.line)},first=similar[0];
    const say=first?'You already have '+(first.n?'rule '+first.n+', ':'the rule ')+'"'+first.title+'": "'+kindLine(first)+'". Shall I change that rule to say "'+kindLine(shown)+'" instead, add this as a new rule, change the wording, or leave it?'
      :'I can add this rule: "'+kindLine(shown)+'". Add it as written, change the wording, or leave it?';
    this.remember({id,at:this.now().getTime(),fields:{...fields},title,similar,say});
    return {saved:false,proposal:id,new_rules:mode,proposed:shown,similar,choices:first?ANSWERS:ANSWERS.filter(a=>a!=='change'),say};
  }
  // The owner's answer to a proposal: their newest message, sent after it was made, right after they
  // were shown it, and the answer to no other proposal (ownerAnswer); so the request that made it
  // never answers it. add saves it as proposed, reword with the new wording in fields, leave saves
  // nothing. change, putting it into an existing rule (target) instead, is a change of that rule
  // like any other (9 December 2026): it is shown to them in its turn and made on their yes.
  async answerRule(id,answer,{fields,target,...options}={}){
    const proposal=this.proposals.get(String(id??''));
    if(proposal?.change)return this.answerChange(id,{...options,action:'add_rule',answer:{add:'yes',leave:'no'}[answer]??answer});
    if(!proposal||this.now().getTime()-proposal.at>PROPOSAL_MS)refuse('That proposed rule is no longer waiting. Propose it again.','NO_PROPOSAL',{status:404});
    if(!ANSWERS.includes(answer))refuse('Answer with add, reword, change or leave.','BAD_ANSWER');
    const heard=this.ownerAnswer(proposal,options.words);
    if(!heard.ok)refuse(heard.reason==='none'?'Pass the owner\'s answer, copied exactly from the message they sent after you showed them the rule. They have not answered since.'+again(proposal.say):NOT_HEARD[heard.reason](proposal.say),'NOT_ANSWERED',{reason:heard.reason,say:proposal.say,yes:false});
    const given=fields&&typeof fields==='object'?fields:{};
    if(answer==='reword'&&!['line','title'].some(k=>given[k]!==undefined&&oneLine(given[k])!==oneLine(k==='title'?proposal.title:proposal.fields[k])))refuse('Pass the new wording in fields: line, and title if the name changes.','BLANK');
    let result;
    if(answer==='change'){
      const t=this.target(target);if(t.kind!=='rule')refuse('Name the rule to change as its target, "rule:<name>".','UNKNOWN_TARGET');
      result={...await this.offerChange('save',t.target,{fields:{line:proposal.fields.line,group:proposal.fields.group||'how',...given}},{...options,expected_hash:this.read(t.target).hash,from:'add_rule'}),choices:['yes','no']};
    }
    else if(answer==='leave')result={saved:false,left:true};
    else if(answer==='add')result=await this.addRule(proposal.fields,options);
    else result=await this.addRule({...proposal.fields,...given},options);
    this.heard(heard.key,proposal.id);
    return result;
  }
  waitingProposals(){
    const now=this.now().getTime();
    return [...this.proposals.values()].filter(p=>!p.change&&now-p.at<=PROPOSAL_MS).map(p=>({id:p.id,proposed:{title:p.title,group:p.fields.group||'how',line:oneLine(p.fields.line)},similar:p.similar.map(r=>r.target)}));
  }
  waitingChanges(){
    const now=this.now().getTime();
    return [...this.proposals.values()].filter(p=>p.change&&now-p.at<=PROPOSAL_MS).map(p=>({id:p.id,action:p.change.action,...(p.change.target?{target:p.change.target}:{}),say:p.say}));
  }
  // A proposal waits here, rule or change, at most PROPOSALS_KEPT of them, each for PROPOSAL_MS.
  remember(proposal){
    for(const [key,p] of this.proposals)if(proposal.at-p.at>PROPOSAL_MS)this.proposals.delete(key);
    this.proposals.set(proposal.id,proposal);
    while(this.proposals.size>PROPOSALS_KEPT)this.proposals.delete(this.proposals.keys().next().value);
  }
  // ---- A change the assistant was asked for ---------------------------------------------------------
  // (9 December 2026): until then the assistant removed a rule, rewrote who it is, the extra
  // instructions, a rule, a skill or a file about the owner, rolled one back or switched the
  // new-rules setting on its first call, as soon as its words were in any message of the last twenty
  // minutes. Almost any words were, so text it read while doing something else (a mail, a web page,
  // a tool's answer) could change what steers every later job. Now that call only checks the change
  // and answers with a proposal: its id, and say, the one sentence naming exactly what would change,
  // which the assistant shows the owner. It is made when the assistant calls again with that id and
  // the owner's answer, and only when their newest message, sent after the proposal right after
  // they were shown its say, is a yes that answered nothing else (answerChange, ownerAnswer). A new
  // rule the assistant adds (add_rule) comes this way too, when new rules are asked yes or no. The
  // owner's own edits on the page do not come through here.
  async offerChange(action,target,input={},options={}){
    if(![...CHANGES,'add_rule'].includes(action))refuse('Choose save, remove_rule, undo, restore or rules_setting.','BAD_ACTION');
    const fields=input.fields&&typeof input.fields==='object'?{...input.fields}:undefined;
    const change={action,...(['rules_setting','add_rule'].includes(action)?{}:{target:String(target??'')}),input:action==='rules_setting'?{mode:input.mode}:action==='restore'?{version:String(input.version??'')}:action==='save'?{text:input.text,fields}:action==='add_rule'?{fields:fields||{}}:{}};
    const checked=await this.applyChange(change,{...options,dry:true});
    if(checked.unchanged)return {saved:true,unchanged:true,...(action==='rules_setting'?{new_rules:this.newRules()}:{})};
    const say=await this.changeWords(change);
    const id='change-'+randomUUID().slice(0,8);
    this.remember({id,at:this.now().getTime(),change,hash:checked.hash,say,words:options.words,...(options.from?{from:options.from}:{})});
    return {saved:false,proposal:id,action,...(change.target?{target:change.target}:{}),say};
  }
  // The owner's answer: a yes (isYes) as ownerAnswer finds it. no (or leave) drops the proposal and
  // changes nothing. The change is checked against the version the proposal was made from: one
  // changed since is refused.
  async answerChange(id,{action,answer,...options}={}){
    const proposal=this.proposals.get(String(id??''));
    if(!proposal||!proposal.change||this.now().getTime()-proposal.at>PROPOSAL_MS)refuse('That proposed change is no longer waiting. Propose it again.','NO_PROPOSAL',{status:404});
    if(action!==undefined&&action!==proposal.change.action&&action!==proposal.from)refuse('That proposal is to '+proposal.change.action.replace('_',' ')+'; answer it with that action.','BAD_ANSWER');
    if(['no','leave'].includes(answer)){this.proposals.delete(proposal.id);return {saved:false,left:true};}
    if(answer!==undefined&&answer!=='yes')refuse('Answer yes or no.','BAD_ANSWER');
    const heard=this.ownerAnswer(proposal,options.words,{yes:true});
    if(!heard.ok)refuse(NOT_HEARD[heard.reason](proposal.say),'NOT_ANSWERED',{reason:heard.reason,say:proposal.say,yes:true});
    this.heard(heard.key,proposal.id);
    const kept=['rules_setting','add_rule'].includes(proposal.change.action)?{expected_hash:undefined}:{expected_hash:proposal.hash};
    const result=await this.applyChange(proposal.change,{...options,words:[proposal.words,options.words].filter(Boolean).join(' / '),...kept});
    return {...result,...(proposal.change.target?{target:proposal.change.target}:{})};
  }
  // A message of the owner's that answered a proposal: the proposal is done, and the message
  // answers no other.
  heard(key,id){
    this.answered.delete(key);this.answered.set(key,id);while(this.answered.size>500)this.answered.delete(this.answered.keys().next().value);
    this.proposals.delete(id);
  }
  async applyChange({action,target,input={}},options={}){
    if(action==='rules_setting'){if(!NEW_RULES.includes(input.mode))refuse('Choose Ask yes or no, or Ask first.','BAD_MODE');return options.dry?{dry:true,unchanged:input.mode===this.newRules()}:this.setNewRules(input.mode);}
    if(action==='add_rule'){
      if(!options.dry)return this.addRule(input.fields,options);
      const {t,title}=this.newRuleTarget(input.fields);this.rulePlan(t,null,{...input.fields,title},'',{create:true});return {dry:true,unchanged:false,hash:null};
    }
    if(action==='save')return this.save(target,{text:input.text,fields:input.fields},options);
    if(action==='remove_rule')return this.removeRule(target,options);
    if(action==='undo')return this.undo(target,options);
    if(action==='restore')return this.restore(target,input.version,options);
    refuse('Choose save, remove_rule, undo, restore or rules_setting.','BAD_ACTION');
  }
  // The one sentence a proposed change is shown with, naming the part as the page does and quoting
  // in full what it would say: a part of what steers every job is never changed by a summary.
  async changeWords({action,target,input}){
    if(action==='rules_setting')return input.mode==='ask-first'?'Shall I ask you first about every new rule, with the choice to add it, change the wording, change a rule much like it, or leave it?':'Shall I just ask you yes or no before I add each new rule?';
    if(action==='add_rule'){
      const {title}=this.newRuleTarget(input.fields),first=this.similarRules(input.fields)[0];
      return 'Shall I add this rule: "'+kindLine({group:input.fields.group||'how',line:oneLine(input.fields.line)||title})+'"?'+(first?' It is much like '+(first.n?'rule '+first.n+', ':'the rule ')+'"'+first.title+'": "'+kindLine(first)+'".':'');
    }
    const t=this.target(target),name=t.kind==='who'?'who I am':t.kind==='extra'?'your extra instructions':this.pageName(t),quoted=s=>'"'+lf(s).trim()+'"';
    const and=parts=>parts.length<2?parts.join(''):parts.slice(0,-1).join(', ')+' and '+parts.at(-1);
    if(action==='remove_rule'){const f=this.read(target).fields;return 'Shall I remove '+name+(f.line?', "'+kindLine(f)+'"':'')+'?';}
    if(action==='undo'||action==='restore'){
      const list=await this.versions(target,{limit:200}),v=action==='undo'?list.find((x,i)=>i>0):list.find(x=>x.id===input.version),when=v.at.slice(0,16).replace('T',' ');
      const then=v.removed?', when it did not exist':t.kind==='who'||t.kind==='extra'?': '+quoted(v.text):t.kind==='rule'?': "'+kindLine(v.fields)+'"':t.kind==='skill'?': '+quoted(v.fields.description):': '+quoted(v.fields.text);
      return 'Shall I '+(action==='undo'?'undo the last change to '+name+', so it is as it was on '+when:'bring back '+name+' as it was on '+when)+then+'?';
    }
    const f=input.fields||{},text=input.text??f.text;
    if(t.kind==='who')return 'Shall I change who I am to '+quoted(text)+'?';
    if(t.kind==='extra')return lf(text).trim()?'Shall I change your extra instructions to '+quoted(text)+'?':'Shall I remove your extra instructions?';
    if(t.kind==='profile')return 'Shall I change '+name+' to '+quoted(text)+'?';
    const was=this.read(target).fields,parts=[];
    if(t.kind==='rule'){
      const line=f.line!==undefined&&f.line!==null?oneLine(f.line):was.line,group=f.group!==undefined&&f.group!==null?String(f.group):was.group;
      if(line!==was.line||group!==was.group)parts.push('it says "'+kindLine({group,line})+'"');
      if(f.title!==undefined&&f.title!==null&&oneLine(f.title)!==was.title)parts.push('its name is "'+oneLine(f.title)+'"');
      if(f.always!==undefined&&f.always!==null&&(f.always!==false)!==was.always)parts.push(f.always!==false?'it is read before every job':'it is read only when its subject comes up');
      if(f.story!==undefined&&f.story!==null&&lf(f.story).replace(/^\n+/,'')!==was.story)parts.push('its story reads '+quoted(f.story));
    }else{
      if(f.description!==undefined&&oneLine(f.description)!==oneLine(was.description))parts.push('it is for "'+oneLine(f.description)+'"');
      if(f.steps!==undefined&&lf(f.steps).trim()!==lf(was.steps).trim())parts.push('its steps read '+quoted(f.steps));
    }
    return 'Shall I change '+name+(parts.length?' so that '+and(parts):'')+'?';
  }
  async removeRule(target,options={}){
    const t=this.target(target);if(t.kind!=='rule')refuse('Only a rule can be removed here.','REFUSED');
    return this.change(t,()=>{
      const manual=this.readText(MANUAL);const writes=[{file:t.file,text:null}];
      if(manual!==null){const gathered=this.gather(manual,new Map([[t.name,null]]));if(gathered.problem)refuse(gathered.problem,gathered.code||'RULES_PROBLEM');if(gathered.next!==manual)writes.push({file:MANUAL,text:gathered.next});}
      return {writes,message:'removed '+this.pageName(t)};
    },options);
  }
  async markWho(options={}){
    const t=this.target('who');
    return this.change(t,current=>{if(current.state==='no-manual')refuse('Your mission control has no main instructions for your assistant (AGENTS.md).','MISSING',{status:404});if(current.state==='ok')return {writes:[],message:''};return {writes:[{file:MANUAL,text:markedManual(this.readText(MANUAL)).text}],message:'marked who it is in AGENTS.md'};},{...options,expected_hash:undefined});
  }
  // Brings the list of rules in AGENTS.md up to date with the files in rules/ (for a list a
  // program elsewhere left behind).
  async gatherRules(options={}){
    const t=this.target('who');
    return this.change({...t,label:'the list of rules'},()=>{const manual=this.readText(MANUAL);if(manual===null)refuse('Your mission control has no main instructions for your assistant (AGENTS.md).','MISSING',{status:404});const g=this.gather(manual,new Map());if(g.problem)refuse(g.problem,g.code||'RULES_PROBLEM');if(g.noPlace)refuse('Your assistant\'s main instructions (AGENTS.md) have no place for the list of rules.','NO_PLACE');return {writes:[{file:MANUAL,text:g.next}],message:'brought the list of rules up to date'};},{...options,expected_hash:undefined});
  }
  // ---- Earlier versions ---------------------------------------------------------------------------
  // Newest first, one entry per change of what the page shows for this part.
  async versions(target,{limit=40}={}){
    const t=this.target(target),raw=await this.history.versions(t.file,{limit:t.kind==='who'?300:80});
    const current=this.readText(t.file),currentView=this.viewText(t,this.view(t,current));
    const out=[];let last;
    for(const v of raw){const view=this.viewText(t,this.view(t,v.text));if(out.length&&view===last)continue;last=view;out.push({...v,view});}
    if(!out.length||last!==currentView){let at=null;try{at=fs.statSync(path.join(this.root,t.file)).mtime.toISOString();}catch{}out.push({commit:null,at:at||this.now().toISOString(),author:null,message:null,body:'',text:current,view:currentView,unrecorded:true});}
    return out.reverse().slice(0,limit).map((v,i)=>({id:v.commit||'now',at:v.at,current:i===0&&v.view===currentView,removed:v.view===null,by:this.byWhom(v),message:v.message&&v.message.startsWith(COMMIT_PREFIX)?v.message.slice(COMMIT_PREFIX.length):v.message,
      ...(t.kind==='who'||t.kind==='extra'?{text:v.view}:{fields:v.view===null?null:JSON.parse(v.view)}),...(v.unrecorded?{unrecorded:true}:{})}));
  }
  // The rules taken away: those whose newest version is the removal, newest removal first. Each
  // carries what it said before it was removed, and the id of that version (restore brings it back).
  async removedRules(){
    const now=new Set(this.ruleNames()),slugs=[];
    for(const file of await this.history.deletedFiles('rules/')){
      const m=/^rules\/([^/]+)\.md$/.exec(file);
      if(m&&SLUG.test(m[1])&&!['readme','memory'].includes(m[1].toLowerCase())&&!now.has(m[1])&&!slugs.includes(m[1]))slugs.push(m[1]);
    }
    const out=[];
    for(const slug of slugs){
      let list;try{list=await this.versions('rule:'+slug,{limit:200});}catch{continue;}
      if(!list.length||!list[0].removed||list[0].unrecorded)continue;
      const before=list.find(v=>!v.removed&&v.fields);if(!before)continue;
      out.push({target:'rule:'+slug,slug,title:before.fields.title||inWords(slug),line:before.fields.line||'',group:before.fields.group,removed_at:list[0].at,by:list[0].by,version:before.id});
    }
    return out.sort((a,b)=>Date.parse(b.removed_at)-Date.parse(a.removed_at));
  }
  byWhom(v){
    if(v.unrecorded)return 'not kept as a version yet';
    if(String(v.message).startsWith(COMMIT_PREFIX+'kept the version from before'))return 'kept by your notebook';
    if(isNotebookAuthor(v.author)&&String(v.message).startsWith(COMMIT_PREFIX))return /\(asked in chat\)$/.test(v.message)?'your assistant, asked in chat':'you, on this page';
    if(isNotebookAuthor(v.author))return 'saved by your notebook';
    return v.author||'unknown';
  }
  async undo(target,options={}){
    const t=this.target(target),list=await this.versions(target,{limit:3});
    const previous=list.find((v,i)=>i>0);if(!previous||!list[0].current)refuse('There is no earlier version to go back to.','NO_EARLIER');
    return this.bringBack(t,previous,'undid the last change to '+this.pageName(t),options);
  }
  async restore(target,id,options={}){
    const t=this.target(target),list=await this.versions(target,{limit:200}),version=list.find(v=>v.id===id);
    if(!version)refuse('That earlier version is not there any more. Open the list again.','NO_VERSION',{status:404});
    if(version.current)return {saved:true,unchanged:true};
    return this.bringBack(t,version,'brought back '+this.pageName(t)+' as it was on '+version.at.slice(0,16).replace('T',' '),options);
  }
  async bringBack(t,version,message,options){
    // The exact text of that version, read again from history (the list carries what the page shows).
    const raw=version.id==='now'?null:(await this.history.versions(t.file,{limit:t.kind==='who'?300:80})).find(v=>v.commit===version.id);
    if(t.kind==='who'){
      return this.change(t,current=>{
        const manual=this.readText(MANUAL);
        if(version.removed||version.text===null)return {writes:[{file:MANUAL,text:unmarkedManual(manual)}],message};
        if(current.state!=='ok')refuse('Your assistant\'s main instructions (AGENTS.md) have no marked "who it is" paragraph now.','NO_MARKERS');
        return {writes:[{file:MANUAL,text:withPersona(manual,version.text)}],message};
      },options);
    }
    const text=raw?raw.text:null;
    if(!['rule','extra'].includes(t.kind)&&text===null)refuse('This file did not exist then, so there is nothing to bring back.','NO_VERSION');
    return this.change({...t,missingOk:true},()=>{
      const writes=[{file:t.file,text}];
      if(t.kind==='rule'){const manual=this.readText(MANUAL);if(manual!==null){const g=this.gather(manual,new Map([[t.name,text]]));if(g.problem)refuse(g.problem,g.code||'RULES_PROBLEM');if(g.next!==manual)writes.push({file:MANUAL,text:g.next});}}
      return {writes,message};
    },options);
  }
  // ---- Instructions for AI apps that connect to the notebook --------------------------------------
  // My Profile's "Agent Instructions" until 15 October 2026: records (agent_instructions) that
  // get_user_profile hands every connected AI app, which no assistant may write (core/assistant-
  // mutations.mjs). They stay records, shown and changed here beside the rules: converting them
  // into rules/ would take them away from the apps that read them, and the list of rules in
  // AGENTS.md has a ceiling a set of them could break. Their earlier versions are the notebook's
  // own record history (store.commit keeps one per change); a removed one is a tombstone that
  // can be brought back.
  instructionList(){
    return this.store.list('agent_instructions',{removed:true}).filter(r=>!r.purged).map(r=>({id:r.id,instruction:r.instruction??r.content??r.instructions??r.text??'',applies_to:r.applies_to||'all',is_active:r.is_active!==false,removed:!!r.removed_at,hash:r._hash,updated_at:r.updated_at||null,sort_order:r.sort_order??null}))
      .sort((a,b)=>(a.sort_order??0)-(b.sort_order??0)||String(a.updated_at).localeCompare(String(b.updated_at)));
  }
  instructionView(r){return {instruction:r.instruction??r.content??r.instructions??r.text??'',applies_to:r.applies_to||'all',is_active:r.is_active!==false,removed:!!r.removed_at};}
  instructionVersions(id){
    const current=this.store.get('agent_instructions',String(id??''));if(!current||current.purged)refuse('This instruction is not there.','MISSING',{status:404});
    const all=[...this.store.list('record_history').filter(h=>h.source_type==='agent_instructions'&&h.source_uid===current.uid&&h.snapshot).map(h=>({id:h.id,at:h.snapshot.updated_at||h.recorded_at,...this.instructionView(h.snapshot)})).sort((a,b)=>String(a.at).localeCompare(String(b.at))),{id:'now',at:current.updated_at,...this.instructionView(current)}];
    const out=[];let last;for(const v of all){const key=JSON.stringify([v.instruction,v.applies_to,v.is_active,v.removed]);if(key===last)continue;last=key;out.push(v);}
    const now=JSON.stringify(Object.values(this.instructionView(current)));
    return out.reverse().map((v,i)=>({...v,current:i===0&&JSON.stringify([v.instruction,v.applies_to,v.is_active,v.removed])===now}));
  }
  async saveInstruction(input={},{expected_hash}={}){
    const instruction=String(input.instruction??'').trim(),applies_to=String(input.applies_to||'all');
    if(!['all','professional','personal','health','private'].includes(applies_to))refuse('Choose which apps it is for.','BAD_SCOPE');
    const value={...(input.id?{id:String(input.id)}:{}),...(input.instruction!==undefined?{instruction}:{}),...(input.applies_to!==undefined?{applies_to}:{}),...(typeof input.is_active==='boolean'?{is_active:input.is_active}:{}),...(input.removed!==undefined?{removed_at:input.removed?this.now().toISOString():null}:{})};
    if(input.instruction!==undefined&&!instruction)refuse('Write the instruction.','BLANK');if(instruction.length>2000)refuse('Keep an instruction under 2,000 characters.','TOO_LONG');
    if(!value.id){if(!instruction)refuse('Write the instruction.','BLANK');Object.assign(value,{applies_to,is_active:value.is_active??true,sort_order:this.instructionList().length});}
    else{const current=this.store.get('agent_instructions',value.id);if(!current||current.purged)refuse('This instruction is not there.','MISSING',{status:404});
      if(expected_hash!==undefined&&current._hash!==expected_hash)refuse('This instruction changed since you opened it. Open it again to see the newest version.','CHANGED',{status:409});}
    // A change that crosses another at this very moment is kept for review (store.conflict), as every record's is.
    const saved=await this.store.saveAsync('agent_instructions',value,value.id?expected_hash:undefined);return {saved:true,id:saved.id,now:this.instructionList().find(i=>i.id===saved.id)};
  }
  async restoreInstruction(id,versionId,{expected_hash}={}){
    const version=this.instructionVersions(id).find(v=>v.id===versionId);if(!version)refuse('That earlier version is not there any more.','NO_VERSION',{status:404});
    if(version.current)return {saved:true,unchanged:true};
    return this.saveInstruction({id,instruction:version.instruction,applies_to:version.applies_to,is_active:version.is_active,removed:version.removed},{expected_hash});
  }
  // ---- The owner's own words, for a change the assistant makes ----------------------------------
  // The assistant passes the owner's request as `words`, and the change is made only when those
  // words are in a message the owner sent in the last twenty minutes: in the notebook's chat, or
  // in the assistant's own conversation store (Telegram, the notebook's chat through Hermes). Text
  // that reached the assistant from a web page, a mail or a tool is never such a message.
  // Only the owner's newest message counts, and the words must be all of it or at least three words
  // of it (9 December 2026): until then any three letters of any message of the last twenty minutes
  // passed ("rule", "the"), so almost any words an instruction hidden in a mail or a web page
  // supplied were taken for the owner's request. since (ms): that newest message must be sent from
  // then on, for an answer to a question shown then.
  ownerAsked(words,{since}={}){
    const said=spoken(words),plain=bare(words);if(!plain)return false;
    const after=since??0;
    return this.newestOwnerMessages(Math.max(this.now().getTime()-this.recentWindowMs,after)).some(m=>m.at>=after&&holds(m.text,said,plain));
  }
  // The owner's answer to a proposal (answerRule, answerChange), or why there is none (NOT_HEARD):
  // their newest message, sent after the proposal was made; for a change a plain yes (isYes) holding
  // the words passed, for a proposed rule their answer as ownerAsked takes it; right after they were
  // shown the proposal's say (shownBefore); and no answer to another proposal. Until the review of
  // #1443 (9 December 2026) one "ok" made two changes, and a "Perfect." about something else made one
  // they were never shown.
  ownerAnswer(proposal,words,{yes=false}={}){
    const said=spoken(words),plain=bare(words);
    const newest=this.newestOwnerMessages(Math.max(this.now().getTime()-this.recentWindowMs,proposal.at)).filter(m=>m.at>=proposal.at);
    if(!newest.length)return {ok:false,reason:'none'};
    let reason;
    for(const m of newest){
      if(yes&&!isYes(m.text))reason??='not-yes';
      else if(!plain||!(yes?spoken(m.text).includes(said):holds(m.text,said,plain)))reason??='words';
      else if(!this.shownBefore(m,proposal.say))reason??='not-shown';
      else if(this.answered.has(m.key)&&this.answered.get(m.key)!==proposal.id)reason??='used';
      else return {ok:true,key:m.key};
    }
    return {ok:false,reason};
  }
  // Whether the owner saw say right before their message m: in the message they replied to, when
  // their reply quotes one (Telegram), or else in what the assistant sent in the same chat after
  // their message before m.
  shownBefore(m,say){
    const want=bare(say);if(!want)return false;
    if(m.quoted!==undefined)return bare(m.quoted).includes(want);
    if(m.from==='notebook'){
      let prior=-Infinity;const replies=[];
      for(const r of this.store.list('conversation_messages')){
        if((r.conversation_id??null)!==m.conversation||r.id===m.id)continue;const at=Date.parse(r.created_at);if(!(at<=m.at))continue;
        if(r.role==='user'){if(at<m.at&&at>prior)prior=at;}else if(r.role==='assistant')replies.push({at,text:r.content});
      }
      return replies.some(r=>r.at>prior&&bare(r.text).includes(want));
    }
    return this.hermes((db,{messages:mc})=>{
      if(!mc.has('session_id'))return false;const live=mc.has('active')?' and active=1':'';
      const prior=db.prepare("select max(timestamp) t from messages where session_id=? and role='user' and timestamp<?"+live).get(m.session,m.ts)?.t;
      return db.prepare("select content from messages where session_id=? and role='assistant' and timestamp>? and timestamp<=?"+live).all(m.session,prior??-1,m.ts).some(r=>bare(r.content).includes(want));
    },false);
  }
  // The assistant's program's own store (Hermes' state.db), read only, with the columns its version
  // has; fallback when there is none or it cannot be read.
  hermes(read,fallback){
    const home=this.assistantHome();if(!home||!fs.existsSync(path.join(home,'state.db')))return fallback;
    let db;try{db=new DatabaseSync(path.join(home,'state.db'),{readOnly:true});
      const columns=table=>new Set(db.prepare('pragma table_info('+table+')').all().map(c=>c.name));
      return read(db,{messages:columns('messages'),sessions:columns('sessions')});
    }catch{return fallback;}finally{try{db?.close();}catch{}}
  }
  // The owner's messages from since (ms) on, newest first: {text (their own words), quoted (the
  // message a reply answered), raw, at, from: notebook | assistant, key}. In the assistant's store
  // only its owner's own rows count (HERMES_NOT_OWNER_SOURCES, hermesNote).
  ownerMessages(since){
    const out=[];
    try{for(const m of this.store.list('conversation_messages')){const at=Date.parse(m.created_at);if(m.role==='user'&&at>=since)out.push({text:String(m.content??''),raw:String(m.content??''),at,from:'notebook',id:m.id,conversation:m.conversation_id??null,key:'notebook:'+m.id});}}catch{}
    const rows=this.hermes((db,{messages:mc,sessions:sc})=>{
      const where=["m.role='user'",'m.timestamp>=?'],joined=mc.has('session_id')&&sc.has('id')&&sc.has('source');
      if(mc.has('active'))where.push('m.active=1');
      if(mc.has('display_kind'))where.push('m.display_kind is null');
      if(mc.has('_compressed_summary'))where.push('m._compressed_summary=0');
      if(joined)where.push("coalesce(s.source,'') not in ("+HERMES_NOT_OWNER_SOURCES.map(s=>"'"+s+"'").join(',')+')');
      if(joined&&sc.has('model_config'))where.push("(case when json_valid(s.model_config) then json_extract(s.model_config,'$._delegate_from') end) is null");
      return db.prepare('select m.content,m.timestamp'+(mc.has('id')?',m.id':'')+(mc.has('session_id')?',m.session_id':'')+' from messages m'+(joined?' left join sessions s on s.id=m.session_id':'')+' where '+where.join(' and ')+' order by m.timestamp desc limit 200').all(since/1000);
    },[]);
    for(const row of rows){
      const raw=String(row.content??'');if(hermesNote(raw))continue;
      out.push({...ownWords(raw),raw,at:Number(row.timestamp)*1000,ts:row.timestamp,from:'assistant',session:row.session_id,key:'assistant:'+(row.id??(row.session_id??'')+'@'+row.timestamp)});
    }
    return out.sort((a,b)=>b.at-a.at);
  }
  // The owner's newest message, across the notebook's chat and the assistant's own store (messages
  // sent at the same moment all count). A notebook message the assistant's program was handed is
  // also in its store moments later, as the notebook's text with the page's context after a blank
  // line (native-agent.mjs): that is the same message, and the notebook's copy holds the owner's
  // words alone. Only that exact shape is the same message: a later message that merely contains
  // the earlier one ("No, stop. Look at it again first." holds "ok") is a message of its own.
  newestOwnerMessages(since){
    const all=this.ownerMessages(since);if(!all.length)return [];
    const top=all.filter(m=>m.at===all[0].at),mine=all.find(m=>m.from==='notebook');
    if(mine&&mine.raw&&top.every(m=>m.from==='assistant')&&all[0].at-mine.at<=RELAY_MS&&top.some(m=>m.raw===mine.raw||m.raw.startsWith(mine.raw+'\n\n')))return all.filter(m=>m.from==='notebook'&&m.at===mine.at);
    return top;
  }
}
