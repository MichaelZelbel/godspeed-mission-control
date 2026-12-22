import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {installStarter,addStarterHooks,STARTER_HOOKS} from '../core/starter-workspace.mjs';

// A reader who installed before the hook existed has settings files without its entry. An update adds the
// entry once, never over a deleted one, never into broken JSON and never into an adopted mission control.
const starter=fileURLToPath(new URL('../../starter-godspeed/',import.meta.url));
const mention=(file,hook)=>JSON.stringify(JSON.parse(fs.readFileSync(file,'utf8'))).includes('hooks/'+hook);
const without=(file,hook)=>{
 const config=JSON.parse(fs.readFileSync(file,'utf8'));
 for(const [event,groups] of Object.entries(config.hooks))config.hooks[event]=groups.filter(g=>!(g.hooks||[]).some(h=>String(h.command).includes('hooks/'+hook)));
 fs.writeFileSync(file,JSON.stringify(config,null,2)+'\n');
};
const reader=name=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-starter-hooks-')),root=path.join(base,name);
 installStarter(root,starter);
 return {base,root,state:path.join(root,'.godspeed'),claude:path.join(root,'.claude','settings.json'),codex:path.join(root,'.codex','hooks.json')};
};

test('the starter itself registers the now hook for Claude Code and Codex',()=>{
 assert.deepEqual(STARTER_HOOKS,['now-note.js','history-is-append-only.js']);
 assert.ok(mention(path.join(starter,'.claude','settings.json'),'now-note.js'));
 assert.ok(mention(path.join(starter,'.codex','hooks.json'),'now-note.js'));
 assert.ok(fs.existsSync(path.join(starter,'.claude','hooks','now-note.js')));
});

test('a settings file from before the hook gets its entry once, in both files, beside what the reader had',()=>{
 const r=reader('old');
 without(r.claude,'now-note.js');without(r.codex,'now-note.js');
 const config=JSON.parse(fs.readFileSync(r.claude,'utf8'));
 config.hooks.Stop.push({hooks:[{type:'command',command:'echo my own hook'}]});fs.writeFileSync(r.claude,JSON.stringify(config,null,2)+'\n');
 assert.ok(!mention(r.claude,'now-note.js'));
 const added=addStarterHooks(r.root,r.state,starter);
 assert.equal(added.length,2);
 for(const file of [r.claude,r.codex]){
  const events=JSON.parse(fs.readFileSync(file,'utf8')).hooks;
  assert.equal(events.SessionStart.filter(g=>g.hooks.some(h=>h.command.includes('hooks/now-note.js'))).length,1);
  assert.ok(events.SessionStart.some(g=>g.hooks.some(h=>h.command.includes('no-new-top-folder.js'))),'what was there stays');
 }
 assert.ok(JSON.parse(fs.readFileSync(r.claude,'utf8')).hooks.Stop.some(g=>g.hooks.some(h=>h.command==='echo my own hook')),'the reader\'s own hook stays');
 // Run again: nothing added twice.
 assert.deepEqual(addStarterHooks(r.root,r.state,starter),[]);
 assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(r.claude,'utf8'))).split('hooks/now-note.js').length-1,1);
});

test('an entry the reader deleted after it was added stays deleted',()=>{
 const r=reader('deleted');
 without(r.claude,'now-note.js');without(r.codex,'now-note.js');
 addStarterHooks(r.root,r.state,starter);
 assert.ok(mention(r.claude,'now-note.js'));
 without(r.claude,'now-note.js');
 assert.deepEqual(addStarterHooks(r.root,r.state,starter),[]);
 assert.ok(!mention(r.claude,'now-note.js'),'not put back');
 assert.ok(mention(r.codex,'now-note.js'),'the other file is the reader\'s to decide separately');
});

test('an entry deleted from a fresh install is never added, because the note says it was there from the start',()=>{
 const r=reader('fresh');
 assert.deepEqual(addStarterHooks(r.root,r.state,starter),[]);
 without(r.claude,'now-note.js');
 assert.deepEqual(addStarterHooks(r.root,r.state,starter),[]);
 assert.ok(!mention(r.claude,'now-note.js'));
});

test('a settings file that is not valid JSON is left exactly as it is, and tried again next time',()=>{
 const r=reader('broken');
 fs.writeFileSync(r.claude,'{ "hooks": { not json');without(r.codex,'now-note.js');
 const added=addStarterHooks(r.root,r.state,starter);
 assert.equal(added.length,1,'the good file is still handled');
 assert.equal(fs.readFileSync(r.claude,'utf8'),'{ "hooks": { not json');
 assert.ok(!fs.existsSync(path.join(r.state,'hook-added-now-note.js-settings')));
 // Fixed by hand later, the next update adds it.
 fs.writeFileSync(r.claude,JSON.stringify({hooks:{}},null,2)+'\n');
 assert.equal(addStarterHooks(r.root,r.state,starter,['now-note.js']).length,1);
 assert.ok(mention(r.claude,'now-note.js'));
});

test('a settings file with other shapes is not damaged, and a missing one is not created',()=>{
 const r=reader('odd');
 fs.writeFileSync(r.claude,'[1,2]');fs.rmSync(r.codex);
 assert.deepEqual(addStarterHooks(r.root,r.state,starter),[]);
 assert.equal(fs.readFileSync(r.claude,'utf8'),'[1,2]');
 assert.ok(!fs.existsSync(r.codex));
 fs.writeFileSync(r.claude,JSON.stringify({model:'x'}));
 assert.equal(addStarterHooks(r.root,r.state,starter,['now-note.js']).length,1);
 const config=JSON.parse(fs.readFileSync(r.claude,'utf8'));
 assert.equal(config.model,'x');assert.equal(config.hooks.SessionStart.length,1);
});

test('line endings of the reader\'s file are kept',()=>{
 const r=reader('crlf');
 without(r.claude,'now-note.js');
 fs.writeFileSync(r.claude,fs.readFileSync(r.claude,'utf8').replace(/\n/g,'\r\n'));
 addStarterHooks(r.root,r.state,starter);
 const text=fs.readFileSync(r.claude,'utf8');
 assert.ok(text.includes('\r\n')&&!/[^\r]\n/.test(text));
 assert.ok(mention(r.claude,'now-note.js'));
});

test('an adopted mission control (its own rules, none of the starter\'s) is not touched',()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-starter-hooks-adopted-')),root=path.join(base,'adopted');
 fs.mkdirSync(path.join(root,'rules'),{recursive:true});fs.mkdirSync(path.join(root,'.claude'),{recursive:true});
 fs.writeFileSync(path.join(root,'rules','mine.md'),'x');fs.writeFileSync(path.join(root,'AGENTS.md'),'# Mine\n');
 const own=JSON.stringify({hooks:{SessionStart:[{hooks:[{type:'command',command:'echo mine'}]}]}});
 fs.writeFileSync(path.join(root,'.claude','settings.json'),own);
 assert.deepEqual(addStarterHooks(root,path.join(root,'.godspeed'),starter),[]);
 assert.equal(fs.readFileSync(path.join(root,'.claude','settings.json'),'utf8'),own);
 assert.ok(!fs.existsSync(path.join(root,'.godspeed')));
});

test('godspeed init brings the hook file and, once, its entry to an install from before',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-starter-hooks-init-')),cli=fileURLToPath(new URL('../bin/godspeed.mjs',import.meta.url));
 const init=()=>execFileSync(process.execPath,['--no-warnings',cli,'init'],{env:{...process.env,GODSPEED_WORKSPACE:root},windowsHide:true});
 init();
 const claude=path.join(root,'.claude','settings.json'),hook=path.join(root,'.claude','hooks','now-note.js'),flag=path.join(root,'.godspeed','hook-added-now-note.js-settings');
 assert.ok(fs.existsSync(hook));assert.ok(mention(claude,'now-note.js'));
 // An install from before: no file, no entry, no note.
 fs.rmSync(hook);without(claude,'now-note.js');fs.rmSync(flag,{force:true});fs.rmSync(path.join(root,'.godspeed','hook-added-now-note.js-codex'),{force:true});
 init();
 assert.ok(fs.existsSync(hook),'the update copies the hook file');
 assert.ok(mention(claude,'now-note.js'),'and adds its entry');
 without(claude,'now-note.js');
 init();
 assert.ok(!mention(claude,'now-note.js'),'a second update does not put a deleted entry back');
});

// The history guard (#1649) is a second hook through the same function: three events, one entry each.
test('the history guard comes to an install from before on all three of its events, once',()=>{
 const r=reader('history');
 without(r.claude,'history-is-append-only.js');without(r.codex,'history-is-append-only.js');
 fs.rmSync(path.join(r.state,'hook-added-history-is-append-only.js-settings'),{force:true});fs.rmSync(path.join(r.state,'hook-added-history-is-append-only.js-codex'),{force:true});
 assert.ok(!mention(r.claude,'history-is-append-only.js'));
 assert.equal(addStarterHooks(r.root,r.state,starter).length,2);
 for(const file of [r.claude,r.codex]){
  const events=JSON.parse(fs.readFileSync(file,'utf8')).hooks;
  for(const event of ['PreToolUse','SessionStart','Stop'])assert.equal(events[event].filter(g=>g.hooks.some(h=>h.command.includes('hooks/history-is-append-only.js'))).length,1,file+' '+event);
  assert.match(events.PreToolUse.find(g=>g.hooks.some(h=>h.command.includes('history-is-append-only.js'))).matcher,/Edit\|Write\|MultiEdit/);
 }
 assert.deepEqual(addStarterHooks(r.root,r.state,starter),[]);
 assert.ok(fs.existsSync(path.join(r.root,'.claude','hooks','history-is-append-only.js')));
});
