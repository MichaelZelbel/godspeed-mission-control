import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {installStarter} from '../core/starter-workspace.mjs';
import {readConfigValue,configList} from '../core/hermes-config.mjs';

// Issue #140: Godspeed's one outgoing step (the godspeed-reply plugin) is installed and enabled by the
// assistant wiring, and a second plugin that registers its own transform_llm_output is named in one line.
const wireScript=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
const temporary=(t,name)=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-'+name+'-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const wire=(root,home)=>spawnSync(process.execPath,[wireScript,home],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41991',GODSPEED_DEVICE:'local',GODSPEED_ORIGINAL_RUNTIME:'on'},windowsHide:true});
const lines=result=>result.stderr.split('\n').filter(l=>/transform_llm_output/.test(l));
const setup=t=>{const base=temporary(t,'wire-reply'),root=path.join(base,'workspace'),home=path.join(base,'assistant');installStarter(root);fs.mkdirSync(home,{recursive:true});return {root,home};};

test('the reply plugin is installed beside the context plugin, enabled, and knows its mission control and the model command',t=>{
 const {root,home}=setup(t);
 const first=wire(root,home);assert.equal(first.status,0,first.stderr);
 const plugin=path.join(home,'plugins','godspeed-reply');
 assert.match(fs.readFileSync(path.join(plugin,'__init__.py'),'utf8'),/transform_llm_output/);
 assert.match(fs.readFileSync(path.join(plugin,'plugin.yaml'),'utf8'),/^name: godspeed-reply/m);
 assert.equal(fs.readFileSync(path.join(plugin,'mission-control.txt'),'utf8'),root+'\n');
 const command=fs.readFileSync(path.join(plugin,'model-command.txt'),'utf8').trim();
 assert.equal(command,path.join(home,'bin','godspeed-model'));assert.ok(fs.existsSync(command));
 const text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');
 assert.ok(configList(readConfigValue(text,['plugins','enabled'])).includes('godspeed-reply'));
 assert.ok(fs.existsSync(path.join(home,'plugins','godspeed-buttons','buttons.py')),'the shared buttons are installed beside the plugins');
 assert.ok(!configList(readConfigValue(text,['plugins','enabled'])).includes('godspeed-buttons'),'a library, not an enabled plugin');
 assert.deepEqual(lines(first),[],'the add-ons that hand their reply to the steps are not named');
 const again=wire(root,home);assert.equal(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),text);assert.deepEqual(lines(again),[]);
});

test('a mission control without .mcp.json gets one and its plugins (issue #530)',t=>{
 const {root,home}=setup(t);fs.rmSync(path.join(root,'.mcp.json'),{force:true});
 const result=wire(root,home);assert.equal(result.status,0,result.stderr);
 assert.ok(fs.existsSync(path.join(home,'plugins','godspeed-reply','__init__.py')),'the plugins are installed');
 assert.ok(configList(readConfigValue(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),['plugins','enabled'])).includes('godspeed-reply'));
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'.mcp.json'),'utf8')).mcpServers.notebook,{type:'http',url:'${GODSPEED_NOTEBOOK_URL:-http://127.0.0.1:47831/mcp}'});
});

test('an already enabled list gains the reply plugin',t=>{
 const {root,home}=setup(t);
 fs.writeFileSync(path.join(home,'config.yaml'),'plugins:\n  enabled: ["godspeed-coach", "my-own"]\n');
 assert.equal(wire(root,home).status,0);
 assert.ok(configList(readConfigValue(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),['plugins','enabled'])).includes('godspeed-reply'));
});

const banner='# Model Configuration';
const disabled='  disabled: ["godspeed-headache", "my-disabled"]';
const nextSection='model:\n  provider: auto\n  enabled: true\n';
for(const [label,selection,ownerNames] of [
 ['one list after a banner',`${banner}\n  enabled:\n  - my-own`,['my-own']],
 ['two lists across a banner',`  enabled: ["first", "my-own"] # owner choices\n${banner}\n  enabled:\n    # catalog selection\n    - my-own\n    - last # keep this comment`,['first','my-own','last']],
 ['two adjacent lists','  enabled: []\n  enabled:\n    - "my-own"\n    - "godspeed-coach"',['my-own','godspeed-coach']],
]){
 test('wiring preserves '+label,t=>{
  const {root,home}=setup(t),file=path.join(home,'config.yaml');
  fs.writeFileSync(file,`plugins:\n  clone_timeout_seconds: 300\n${selection}\n${disabled}\n${nextSection}`);
  const first=wire(root,home);assert.equal(first.status,0,first.stderr);
  const text=fs.readFileSync(file,'utf8'),block=text.slice(text.indexOf('plugins:'),text.indexOf('model:'));
  assert.equal([...block.matchAll(/^  enabled:/gm)].length,1,block);
  const enabled=configList(readConfigValue(text,['plugins','enabled']));
  assert.deepEqual(enabled.slice(0,ownerNames.length),ownerNames);
  assert.ok(enabled.includes('godspeed-reply'));
  assert.ok(!enabled.includes('godspeed-headache'));
  assert.ok(block.includes(disabled+'\n'));
  assert.ok(block.includes('  clone_timeout_seconds: 300\n'));
  for(const comment of selection.match(/#.*$/gm)||[])assert.ok(block.includes(comment),block);
  assert.ok(text.includes(nextSection));
  const again=wire(root,home);assert.equal(again.status,0,again.stderr);
  assert.equal(fs.readFileSync(file,'utf8'),text);
 });
}

test('one line names a second enabled plugin that registers transform_llm_output, and only that one',t=>{
 const {root,home}=setup(t);
 const own=(name,body)=>{const dir=path.join(home,'plugins',name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'__init__.py'),body);};
 own('my-voice','def register(ctx):\n    ctx.register_hook("transform_llm_output", lambda **k: None)\n');
 own('quiet-one','def register(ctx):\n    ctx.register_hook("pre_llm_call", lambda **k: None)\n');
 own('not-enabled','def register(ctx):\n    ctx.register_hook("transform_llm_output", lambda **k: None)\n');
 fs.writeFileSync(path.join(home,'config.yaml'),'plugins:\n  enabled: ["my-voice", "quiet-one"]\n');
 const result=wire(root,home);assert.equal(result.status,0,result.stderr);
 const found=lines(result);assert.equal(found.length,1,result.stderr);
 assert.match(found[0],/my-voice/);assert.doesNotMatch(found[0],/quiet-one|not-enabled|godspeed-charm|godspeed-coach/);
});
