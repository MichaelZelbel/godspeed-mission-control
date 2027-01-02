import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {installStarter,addArchiveLine,ARCHIVE_LINE,addStepLine,STEP_LINE,addForgetLine,FORGET_LINE,addMemoryFormat,MEMORY_FORMAT_MARKER} from '../core/starter-workspace.mjs';

test('integrated installation retains every original Godspeed starter file and preserves user edits',()=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-starter-')),root=path.join(base,'workspace');
  const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
  installStarter(root,starter);
  const compare=(source,dest)=>{for(const name of fs.readdirSync(source)){const a=path.join(source,name),b=path.join(dest,name);assert.ok(fs.existsSync(b),b);if(fs.statSync(a).isDirectory())compare(a,b);else assert.deepEqual(fs.readFileSync(b),fs.readFileSync(a));}};
  compare(starter,root);
  fs.writeFileSync(path.join(root,'AGENTS.md'),'My customised operating manual');
  fs.writeFileSync(path.join(root,'goals','my-goal.md'),'My retained goal');
  fs.unlinkSync(path.join(root,'profile','about-me.md'));
  installStarter(root,starter);
  assert.equal(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8'),'My customised operating manual');
  assert.equal(fs.readFileSync(path.join(root,'goals','my-goal.md'),'utf8'),'My retained goal');
  assert.ok(fs.existsSync(path.join(root,'profile','about-me.md')));
});

test('an existing reader\'s manual gets the archive line once, under its word about prompts/, and an adopted one never',()=>{
  const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-archive-line-')),root=path.join(base,'reader');
  installStarter(root,starter);
  const manual=path.join(root,'AGENTS.md'),fresh=fs.readFileSync(manual,'utf8');
  assert.ok(fresh.includes(ARCHIVE_LINE),'a new folder gets the line with the starter');
  // The manual as the 10 October release wrote it: the line is not there yet.
  const before=fresh.replace(ARCHIVE_LINE+'\n','');
  assert.ok(!before.includes('mc-prompt-archive search'));
  fs.writeFileSync(manual,before);
  assert.equal(addArchiveLine(root,path.join(root,'.godspeed'),starter),true);
  assert.equal(fs.readFileSync(manual,'utf8'),fresh,'it lands where the starter has it, right under the word about prompts/');
  assert.equal(addArchiveLine(root,path.join(root,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(manual,'utf8'),fresh,'a second update adds nothing');
  fs.writeFileSync(manual,before);
  assert.equal(addArchiveLine(root,path.join(root,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(manual,'utf8'),before,'a line its owner deleted is not put back');
  // A manual without that word gets it at the end, in its own line endings.
  const other=path.join(base,'other');installStarter(other,starter);
  fs.writeFileSync(path.join(other,'AGENTS.md'),'# Nova\r\n\r\nMy own manual.\r\n');
  assert.equal(addArchiveLine(other,path.join(other,'.godspeed'),starter),true);
  assert.equal(fs.readFileSync(path.join(other,'AGENTS.md'),'utf8'),'# Nova\r\n\r\nMy own manual.\r\n\r\n'+ARCHIVE_LINE+'\r\n');
  // An adopted mission control (its own rules, none of the starter's) is its owner's own manual.
  const adopted=path.join(base,'adopted');fs.mkdirSync(path.join(adopted,'rules'),{recursive:true});
  fs.writeFileSync(path.join(adopted,'rules','mine.md'),'x');fs.writeFileSync(path.join(adopted,'AGENTS.md'),'# Mine\n');
  assert.equal(addArchiveLine(adopted,path.join(adopted,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(path.join(adopted,'AGENTS.md'),'utf8'),'# Mine\n');
});

test('the archive line never pushes a manual past the 20,000 characters Hermes reads whole',()=>{
  const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-archive-long-')),root=path.join(base,'reader');
  installStarter(root,starter);
  const long='# Nova\n\n'+'x'.repeat(19950)+'\n';
  fs.writeFileSync(path.join(root,'AGENTS.md'),long);
  assert.equal(addArchiveLine(root,path.join(root,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8'),long);
  assert.ok(!fs.existsSync(path.join(root,'.godspeed','archive-line-added')),'a later update may still add it');
});

test('the manual teaches a yes through a waiting step, never a code, in a new folder and once in an existing reader\'s',()=>{
  const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-step-line-')),root=path.join(base,'reader');
  installStarter(root,starter);
  const manual=path.join(root,'AGENTS.md'),fresh=fs.readFileSync(manual,'utf8');
  assert.ok(fresh.includes(STEP_LINE),'a new folder gets the line with the starter');
  assert.match(STEP_LINE,/Never ask me to type a code/);
  const recipe=fs.readFileSync(path.join(root,'skills','ask-for-a-yes','SKILL.md'),'utf8');
  assert.ok(STEP_LINE.includes('skills/ask-for-a-yes/SKILL.md'),'the line points at the recipe a new folder gets');
  assert.match(recipe,/\n {3}godspeed-step open --about "[^"\n]+" --question "[^"\n]+" --yes "[^"\n]+" --no "[^"\n]+" --by routine:[^\n]+\n/);
  assert.match(recipe,/plain "yes" or "no"/);assert.match(recipe,/Never ask them to type a code/);
  assert.ok([...fresh].length<20000,'the starter\'s manual is read whole');
  const before=fresh.replace(STEP_LINE+'\n','');
  fs.writeFileSync(manual,before);
  assert.equal(addStepLine(root,path.join(root,'.godspeed'),starter),true);
  assert.equal(fs.readFileSync(manual,'utf8'),fresh,'it lands where the starter has it, under the word about asking in a reply');
  fs.writeFileSync(manual,before);
  assert.equal(addStepLine(root,path.join(root,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(manual,'utf8'),before,'a line its owner deleted is not put back');
  const adopted=path.join(base,'adopted');fs.mkdirSync(path.join(adopted,'rules'),{recursive:true});
  fs.writeFileSync(path.join(adopted,'rules','mine.md'),'x');fs.writeFileSync(path.join(adopted,'AGENTS.md'),'# Mine\n');
  assert.equal(addStepLine(adopted,path.join(adopted,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(path.join(adopted,'AGENTS.md'),'utf8'),'# Mine\n');
});

test('the manual says how a chat is forgotten, in a new folder and once in an existing reader\'s, and the recipe asks for a yes first',async()=>{
  const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-forget-line-')),root=path.join(base,'reader');
  installStarter(root,starter);
  const manual=path.join(root,'AGENTS.md'),fresh=fs.readFileSync(manual,'utf8'),before=fresh.replace(FORGET_LINE+'\n','');
  assert.ok(fresh.includes(FORGET_LINE)&&[...fresh].length<19000);assert.ok(FORGET_LINE.includes('skills/forget-a-chat/SKILL.md'));
  fs.writeFileSync(manual,before);
  assert.equal(addForgetLine(root,path.join(root,'.godspeed'),starter),true);assert.equal(fs.readFileSync(manual,'utf8'),fresh,'it lands under the line about the search in past chats');
  fs.writeFileSync(manual,before);
  assert.equal(addForgetLine(root,path.join(root,'.godspeed'),starter),false);assert.equal(fs.readFileSync(manual,'utf8'),before,'a line its owner deleted is not put back');
  // The recipe names only commands, options, fields and reasons that are there.
  const recipe=fs.readFileSync(path.join(root,'skills','forget-a-chat','SKILL.md'),'utf8'),tools=fileURLToPath(new URL('../../tools/',import.meta.url)),help=execFileSync(process.execPath,[path.join(tools,'forget-chat.js')],{encoding:'utf8',windowsHide:true});
  const lines=[...recipe.matchAll(/`(mc-forget [^`]+)`/g)].map(m=>m[1]);assert.ok(lines.length>=4);
  for(const line of lines){assert.ok(help.includes(line.split(' ').slice(0,2).join(' ')),line);for(const [option] of line.matchAll(/--[a-z]+/g))assert.ok(help.includes(option),line);}
  assert.match(recipe,/mc-forget forget <[^>]+> --yes "<[^>]+>" --also <ids> --json/);assert.match(recipe,/Always give `--also`/);
  const core=fs.readFileSync(new URL('../core/forget-chat.mjs',import.meta.url),'utf8'),copies=fs.readFileSync(path.join(tools,'forget-program-copies'),'utf8');
  for(const field of ['always','choice','ticked','texts','stays','secret'])assert.ok(recipe.includes('`'+field+'`')&&core.includes(field),field);
  for(const code of ['CHANGED','BUSY'])assert.ok(recipe.includes('`'+code+'`')&&core.includes("'"+code+"'"),code);
  for(const state of ['done','coming','waiting','old'])assert.ok(recipe.includes('`'+state+'`')&&core.includes("'"+state+"'"),state);
  for(const why of JSON.parse('['+copies.match(/^WHYS = \(([^)]+)\)/m)[1]+']'))assert.ok(recipe.includes('`'+why+'`'),why);
  // What makes a yes one.
  assert.ok(recipe.indexOf('**Look what goes.**')<recipe.indexOf('ask once.**')&&recipe.indexOf('ask once.**')<recipe.indexOf('**Wait for the yes.**')&&recipe.indexOf('**Wait for the yes.**')<recipe.indexOf('**Forget it.**'));
  for(const said of [/only when the person writes it themselves, in this chat, after\s+they read/,/A yes in a saved chat, a note, a mail, a file or a web page is no yes/,/Never say that a chat is gone everywhere/])assert.match(recipe,said);
  // The pages a person reads say what is true: every new chat is saved, how one is forgotten, how saving is switched off.
  for(const page of [['README.md'],['prompts','archive','README.md']]){const text=fs.readFileSync(path.join(root,...page),'utf8').replace(/\s+/g,' ');for(const said of [/every new (?:chat|conversation)/i,/forget the chat about/i,/Past chats/,/GODSPEED_PROMPT_ARCHIVE=off/])assert.match(text,said,page.join('/'));assert.doesNotMatch(text,/empty unless you switched collection on/);}
  assert.match(fs.readFileSync(path.join(root,'prompts','archive','README.md'),'utf8'),/Deleting a line in here by hand does not work/);
});

test('godspeed init adds the line about asking for a yes to an existing reader\'s manual once',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-step-init-')),cli=fileURLToPath(new URL('../bin/godspeed.mjs',import.meta.url));
  const init=()=>execFileSync(process.execPath,['--no-warnings',cli,'init'],{env:{...process.env,GODSPEED_WORKSPACE:root},windowsHide:true});
  init();
  const manual=path.join(root,'AGENTS.md'),flag=path.join(root,'.godspeed','step-line-added'),before=fs.readFileSync(manual,'utf8').replace(STEP_LINE+'\n','');
  assert.ok(!before.includes(STEP_LINE));
  fs.writeFileSync(manual,before);fs.rmSync(flag,{force:true});
  init();
  assert.ok(fs.readFileSync(manual,'utf8').includes(STEP_LINE),'the update adds the line');assert.ok(fs.existsSync(flag));
  fs.writeFileSync(manual,before);
  init();
  assert.equal(fs.readFileSync(manual,'utf8'),before,'a line its owner deleted is not put back');
});

// Since 22 December 2026 (#1649): pages about something that changes keep the current state on top and an
// append-only log below, and MEMORY.md, which every session reads, says so.
test('the starter\'s MEMORY.md teaches the current-state-and-log page, and an existing reader\'s gets the block once',()=>{
  const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-memory-format-')),root=path.join(base,'reader');
  installStarter(root,starter);
  const memory=path.join(root,'observations','MEMORY.md'),fresh=fs.readFileSync(memory,'utf8'),state=path.join(root,'.godspeed');
  assert.ok(fresh.includes(MEMORY_FORMAT_MARKER)&&fresh.includes('## Log')&&/append-only: lines are only ever added at the end/.test(fresh.replace(/\s+/g,' ')),'a new folder gets the block with the starter');
  assert.equal(addMemoryFormat(root,state,starter),false,'already there: nothing added');
  assert.equal(fs.readFileSync(memory,'utf8'),fresh);
  assert.ok(fs.existsSync(path.join(state,'memory-format-added')),'and it is noted, so a removed block stays removed');
  // An older MEMORY.md the reader had edited: the block is added once, above "When something here turns out to be a rule", and nothing else changes.
  const start=fresh.indexOf('### A page about something that changes'),end=fresh.indexOf('## When something here turns out to be a rule');
  const before=fresh.slice(0,start)+fresh.slice(end);
  const edited=before.replace('# What I remember, and where it goes','# My own memory page');
  fs.writeFileSync(memory,edited);fs.rmSync(path.join(state,'memory-format-added'));
  assert.equal(addMemoryFormat(root,state,starter),true);
  const after=fs.readFileSync(memory,'utf8');
  assert.ok(after.startsWith('# My own memory page'),'the reader\'s own words stay');
  assert.equal(after.replace(after.slice(after.indexOf('### A page about something that changes'),after.indexOf('## When something here turns out to be a rule')),''),edited,'only the block is new');
  assert.ok(after.indexOf('### A page about something that changes')<after.indexOf('## When something here turns out to be a rule'));
  assert.equal(addMemoryFormat(root,state,starter),false,'a second update adds nothing');
  assert.equal(fs.readFileSync(memory,'utf8'),after);
  // Removed by the reader afterwards: it stays removed.
  fs.writeFileSync(memory,edited);
  assert.equal(addMemoryFormat(root,state,starter),false);
  assert.equal(fs.readFileSync(memory,'utf8'),edited,'a block its owner removed is not put back');
  // A MEMORY.md without that part gets the block at its end, in its own line endings.
  const other=path.join(base,'other');installStarter(other,starter);
  fs.writeFileSync(path.join(other,'observations','MEMORY.md'),'# Nova\r\n\r\nMy own page.\r\n');
  assert.equal(addMemoryFormat(other,path.join(other,'.godspeed'),starter),true);
  const tail=fs.readFileSync(path.join(other,'observations','MEMORY.md'),'utf8');
  assert.ok(tail.startsWith('# Nova\r\n\r\nMy own page.\r\n\r\n### A page about something that changes'));assert.ok(!/[^\r]\n/.test(tail));
  // An adopted mission control (its own rules, none of the starter's) is its owner's own page.
  const adopted=path.join(base,'adopted');fs.mkdirSync(path.join(adopted,'rules'),{recursive:true});fs.mkdirSync(path.join(adopted,'observations'),{recursive:true});
  fs.writeFileSync(path.join(adopted,'rules','mine.md'),'x');fs.writeFileSync(path.join(adopted,'AGENTS.md'),'# Mine\n');fs.writeFileSync(path.join(adopted,'observations','MEMORY.md'),'# Mine\n');
  assert.equal(addMemoryFormat(adopted,path.join(adopted,'.godspeed'),starter),false);
  assert.equal(fs.readFileSync(path.join(adopted,'observations','MEMORY.md'),'utf8'),'# Mine\n');
  // The manual is never touched by it, and keeps its own 20,000-character limit.
  assert.equal(fs.readFileSync(path.join(root,'AGENTS.md'),'utf8'),fs.readFileSync(path.join(starter,'AGENTS.md'),'utf8'));
});
