import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {installStarter} from '../core/starter-workspace.mjs';
import {parse} from '../core/records/yaml.mjs';
import {atomic} from '../core/records/store.mjs';
import {parseDocument} from '../vendor/yaml/index.mjs';
import {readConfigValue,configList} from '../core/hermes-config.mjs';

// Issue #140: Godspeed's one outgoing step (the godspeed-reply plugin) is installed and enabled by the
// assistant wiring, and a second plugin that registers its own transform_llm_output is named in one line.
const wireScript=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
const temporary=(t,name)=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-'+name+'-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const wire=(root,home,nodeArgs=[])=>spawnSync(process.execPath,[...nodeArgs,wireScript,home],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41991',GODSPEED_DEVICE:'local',GODSPEED_ORIGINAL_RUNTIME:'on'},windowsHide:true});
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
 if(process.platform!=='win32')fs.chmodSync(path.join(home,'config.yaml'),0o644);
 const again=wire(root,home);assert.equal(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),text);assert.deepEqual(lines(again),[]);
 if(process.platform!=='win32')assert.equal(fs.statSync(path.join(home,'config.yaml')).mode&0o777,0o600);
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

test('duplicate plugin selections left by an assistant update become one list',t=>{
 const {root,home}=setup(t);
 fs.writeFileSync(path.join(home,'config.yaml'),'plugins:\n  clone_timeout_seconds: 300\n  enabled: []\n  enabled:\n    - "my-own"\n    - "godspeed-coach"\n  disabled: []\nmodel:\n  provider: auto\n');
 const first=wire(root,home);assert.equal(first.status,0,first.stderr);
 const text=fs.readFileSync(path.join(home,'config.yaml'),'utf8'),block=text.match(/^plugins:[^\n]*\n(?:[ \t]+[^\n]*\n|\n)*/m)?.[0]||'';
 assert.equal((block.match(/^  enabled:/gm)||[]).length,1,block);
 assert.match(block,/^  disabled: \[\]$/m);
 const enabled=configList(readConfigValue(text,['plugins','enabled']));
 assert.ok(enabled.includes('my-own'),'the user plugin stays enabled');
 assert.ok(enabled.includes('godspeed-reply'),'Godspeed plugins are enabled');
 const again=wire(root,home);assert.equal(again.status,0,again.stderr);
 assert.equal(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),text,'a later wiring remains unchanged');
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

for(const [keyQuote,otherQuote] of [["'",'"'],['"',"'"]]){
 test('wiring and recovery decode '+keyQuote+' quoted plugin keys and whole YAML lists',t=>{
  const {root,home}=setup(t),file=path.join(home,'config.yaml');
  const disabled='    disabled:\n    - godspeed-headache # opted out\n';
  const neighbor='model:\n  provider: owner-choice\n';
  const fixture=String.raw`${keyQuote}plugins${keyQuote}:
    ${otherQuote}enabled${otherQuote}: ["own\u002Dname", # first
      'comma,name', "hash # name"]
# separator
    ${keyQuote}enabled${keyQuote}:
    - "own-name"
    - 'owner''s plugin'
`+disabled+neighbor;
  const names=['own-name','comma,name','hash # name',"owner's plugin"];
  for(const repair of [true,false]){
   fs.writeFileSync(file,fixture);
   const result=repair?spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url)),home],{encoding:'utf8'}):wire(root,home);
   assert.equal(result.status,0,result.stderr);
   const text=fs.readFileSync(file,'utf8'),doc=parse(text);
   assert.deepEqual(doc.plugins.enabled.slice(0,names.length),names);
   assert.equal(doc.plugins.enabled.includes('godspeed-headache'),false);
   assert.deepEqual(doc.plugins.disabled,['godspeed-headache']);
   assert.ok(text.includes(disabled));
   assert.ok(text.includes(neighbor));
   assert.ok(text.includes('# first'));
   assert.ok(text.includes('# separator'));
   if(repair)assert.deepEqual(doc.plugins.enabled,names);
   else assert.ok(doc.plugins.enabled.includes('godspeed-reply'));
  }
 });
}

test('wiring accepts document markers, anchors, escaped continuations and alternate plugin mappings',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 const repair=fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url));
 for(const [section,expected] of [
  ['plugins:\n  enabled: ["my-\\\n    own"]\n',['my-own']],
  ['plugins: {enabled: [my-own], disabled: [godspeed-headache]}\n',['my-own']],
  ['plugins:\n  {} # detached\n',[]],
  ['plugins:\n  null # detached\n',[]],
  ['plugins:\n  ~\n',[]],
 ]){
  const neighbors='model: &chosen {provider: owner-choice}\nowner_model: *chosen\n';
  const original='---\n'+neighbors+section+'...\n';
  fs.writeFileSync(file,original);
  const healthy=spawnSync(process.execPath,[repair,home],{encoding:'utf8'});
  assert.equal(healthy.status,0,healthy.stderr);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  const result=wire(root,home);
  assert.equal(result.status,0,result.stderr);
  const text=fs.readFileSync(file,'utf8');
  assert.ok(text.includes(neighbors));
  assert.ok(text.endsWith('...\n'));
  const doc=parseDocument(text);
  assert.deepEqual(doc.errors,[]);
  assert.deepEqual(doc.toJS().plugins.enabled.slice(0,expected.length),expected);
  assert.ok(doc.toJS().plugins.enabled.includes('godspeed-reply'));
  if(section.includes('disabled:'))assert.deepEqual(doc.toJS().plugins.disabled,['godspeed-headache']);
  if(section.includes('# detached'))assert.ok(text.includes('# detached'));
 }
});

test('repair and wiring preserve the original values of aliases to rewritten plugin lists',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 const repair=fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url));
 for(const selection of [
  'plugins:\n  enabled: &first [owner-one]\n  enabled: &second\n    - owner-two\n  disabled: [godspeed-headache]\n',
  'plugins: {enabled: &first [owner-one], enabled: &second [owner-two], disabled: [godspeed-headache]}\n',
  'plugins: {enabled: &first [owner-one], disabled: [godspeed-headache]}\n',
 ]){
  const duplicate=selection.includes('&second');
  const original=selection+'previous_plugins: *first\nother_previous_plugins: *first\n'+
   (duplicate?'second_selection: *second\n':'');
  for(const run of [()=>spawnSync(process.execPath,[repair,home],{encoding:'utf8'}),()=>wire(root,home)]){
   fs.writeFileSync(file,original);
   const result=run();
   assert.equal(result.status,0,result.stderr);
   const doc=parseDocument(fs.readFileSync(file,'utf8'));
   assert.deepEqual(doc.errors,[]);
   const config=doc.toJS();
   const owners=duplicate?['owner-one','owner-two']:['owner-one'];
   assert.deepEqual(config.plugins.enabled.slice(0,owners.length),owners);
   assert.deepEqual(config.plugins.disabled,['godspeed-headache']);
   assert.deepEqual(config.previous_plugins,['owner-one']);
   assert.strictEqual(config.previous_plugins,config.other_previous_plugins);
   if(duplicate)assert.deepEqual(config.second_selection,['owner-two']);
  }
 }
});

test('the private publisher stages bytes privately and checks again after a Windows sharing error',t=>{
 const dir=temporary(t,'hermes-publication'),file=path.join(dir,'config.yaml');
 const original=Buffer.from('old'),newer=Buffer.from('owner save');
 fs.writeFileSync(file,original);
 const platform=process.platform,umask=process.umask(0o022);
 const sync=fs.fsyncSync,rename=fs.renameSync;
 let inspected=false,attempts=0;
 try{
  fs.fsyncSync=fd=>{
   if(platform!=='win32'){
    assert.equal(fs.fstatSync(fd).mode&0o777,0o600);
    assert.equal(fs.fstatSync(fd).size,'private staged data'.length);
    inspected=true;
   }
   return sync(fd);
  };
  atomic(file,'private staged data',{mode:0o600,expected:original,sync:false});
  if(platform!=='win32'){
   assert.ok(inspected);
   assert.equal(fs.statSync(file).mode&0o777,0o600);
  }
  fs.fsyncSync=sync;
  fs.writeFileSync(file,original);
  Object.defineProperty(process,'platform',{value:'win32'});
  fs.renameSync=()=>{
   attempts++;
   if(attempts!==1)assert.fail('renamed over the newer config');
   fs.writeFileSync(file,newer);
   throw Object.assign(Error('sharing violation'),{code:'EBUSY'});
  };
  assert.throws(()=>atomic(file,'old proposed change',{mode:0o600,expected:original}),/changed while preparing/);
  assert.equal(attempts,1);
  assert.deepEqual(fs.readFileSync(file),newer);
 }finally{
  fs.fsyncSync=sync;
  fs.renameSync=rename;
  Object.defineProperty(process,'platform',{value:platform});
  process.umask(umask);
 }
});

test('healthy merge keys keep inherited opt-ins and opt-outs through repair and wiring',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 const repair=fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url));
 const original='choices: &choices {enabled: [owner-plugin], disabled: [godspeed-headache, owner-opt-out]}\n'+
  'plugins:\n  <<: *choices\nmodel:\n  provider: owner-provider\n';
 fs.writeFileSync(file,original);
 const recovered=spawnSync(process.execPath,[repair,home],{encoding:'utf8'});
 assert.equal(recovered.status,0,recovered.stderr);
 assert.equal(fs.readFileSync(file,'utf8'),original);
 const wired=wire(root,home);
 assert.equal(wired.status,0,wired.stderr);
 const config=parseDocument(fs.readFileSync(file,'utf8'),{merge:true}).toJS();
 assert.equal(config.plugins.enabled[0],'owner-plugin');
 assert.ok(config.plugins.enabled.includes('godspeed-reply'));
 assert.ok(!config.plugins.enabled.includes('godspeed-headache'));
 assert.deepEqual(config.plugins.disabled,['godspeed-headache','owner-opt-out']);
 assert.deepEqual(config.choices.enabled,['owner-plugin']);
 assert.equal(config.model.provider,'owner-provider');
});

test('repair preserves an aliased plugin mapping and wiring overrides only its enabled list',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 const repair=fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url));
 const original=`defaults: &defaults
  enabled: [owner-first, owner-second]
  disabled: [godspeed-headache, owner-opt-out]
owner_plugin_settings: &owner_plugin_settings
  <<: *defaults
  clone_timeout_seconds: 300
plugins: *owner_plugin_settings # owner selection
other_plugin_settings: *owner_plugin_settings
`;
 fs.writeFileSync(file,original);
 const recovered=spawnSync(process.execPath,[repair,home],{encoding:'utf8'});
 assert.equal(recovered.status,0,recovered.stderr);
 assert.equal(fs.readFileSync(file,'utf8'),original);
 const wired=wire(root,home);
 assert.equal(wired.status,0,wired.stderr);
 const text=fs.readFileSync(file,'utf8'),config=parseDocument(text,{merge:true}).toJS();
 assert.match(text,/# owner selection/);
 assert.deepEqual(config.plugins.enabled.slice(0,2),['owner-first','owner-second']);
 assert.ok(config.plugins.enabled.includes('godspeed-reply'));
 assert.ok(!config.plugins.enabled.includes('godspeed-headache'));
 assert.deepEqual(config.plugins.disabled,['godspeed-headache','owner-opt-out']);
 assert.equal(config.plugins.clone_timeout_seconds,300);
 assert.deepEqual(config.other_plugin_settings.enabled,['owner-first','owner-second']);
 assert.strictEqual(config.other_plugin_settings,config.owner_plugin_settings);
 const rewired=wire(root,home);
 assert.equal(rewired.status,0,rewired.stderr);
 assert.equal(fs.readFileSync(file,'utf8'),text);
});

for(const timing of ['before the first comparison','before a rename retry']){
 test('repair and wiring preserve an independent save '+timing,t=>{
  const {root,home}=setup(t),file=path.join(home,'config.yaml'),hook=path.join(home,'save.mjs');
  const repair=fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url));
  const latest='plugins:\n  enabled: [owner-new]\n  disabled: [owner-opt-out]\nmodel:\n  provider: owner-new\n  default: new-model\n';
  const retry=timing.endsWith('retry');
  fs.writeFileSync(hook,`
   import fs from 'node:fs';
   import {execFileSync} from 'node:child_process';
   const file=${JSON.stringify(file)}, latest=${JSON.stringify(latest)}, retry=${retry};
   const rename=fs.renameSync,open=fs.openSync,sync=fs.fsyncSync;
   const save=()=>execFileSync(process.execPath,['-e',\`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    const [file,latest]=process.argv.slice(1);
    fs.writeFileSync(file+'.owner',latest);
    fs.renameSync(file+'.owner',file);
    assert.equal(fs.readFileSync(file,'utf8'),latest);
   \`,file,latest]);
   if(retry){
    Object.defineProperty(process,'platform',{value:'win32'});
    fs.renameSync=(from,to)=>{
     if(to!==file)return rename(from,to);
     save();
     throw Object.assign(Error('sharing violation'),{code:'EBUSY'});
    };
   }else{
    let staged;
    fs.openSync=(name,...options)=>{
     const fd=open(name,...options);
     if(typeof name==='string'&&name.startsWith(file+'.')&&name.endsWith('.tmp'))staged=fd;
     return fd;
    };
    fs.fsyncSync=fd=>{sync(fd);if(fd===staged)save();};
   }
  `);
  for(const run of [
   ()=>spawnSync(process.execPath,['--import',hook,repair,home],{encoding:'utf8'}),
   ()=>wire(root,home,['--import',hook]),
  ]){
   fs.writeFileSync(file,'plugins:\n  enabled: [first]\n  enabled: [second]\n');
   const result=run();
   assert.equal(result.status,1,result.stderr);
   assert.match(result.stderr,/changed while preparing its replacement/);
   assert.equal(fs.readFileSync(file,'utf8'),latest);
   assert.ok(!fs.readdirSync(home).some(name=>name.startsWith('config.yaml.')));
  }
 });
}

test('unsupported plugin selections stay intact',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 const repair=fileURLToPath(new URL('../scripts/repair-hermes-plugin-selection.mjs',import.meta.url));
 for(const original of [
  'plugins:\n  enabled: [safe]\n  enabled: [{unexpected: value}]\n',
  'plugins:\n  enabled: [safe]\n  enabled: [*unresolved]\n',
  'plugins:\n  enabled: [safe]\n  enabled: [next]\n  disabled: [false]\n',
  'plugins:\n  enabled: [safe]\n  enabled: [next]\nmodel:\n  provider: first\n  provider: second\n',
 ]){
  fs.writeFileSync(file,original);
  for(const result of [spawnSync(process.execPath,[repair,home],{encoding:'utf8'}),wire(root,home)]){
   assert.equal(result.status,1,result.stderr);
   assert.match(result.stderr,/Could not safely read|must be a YAML list/);
   assert.equal(fs.readFileSync(file,'utf8'),original);
  }
 }
});

test('wiring keeps a newer config save and does not recreate a removed config',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml'),hook=path.join(home,'save.mjs');
 const old='plugins:\n  enabled: [owner-old]\n';
 const latest='plugins:\n  enabled: [owner-new]\n';
 for(const [before,after] of [[old,latest],[null,latest],[old,null]]){
  if(before===null)fs.rmSync(file,{force:true});
  else fs.writeFileSync(file,before);
  fs.writeFileSync(hook,`
   import fs from 'node:fs';
   const file=${JSON.stringify(file)}, current=${JSON.stringify(after)};
   const open=fs.openSync,sync=fs.fsyncSync;
   let staged;
   fs.openSync=(name,...options)=>{
    const fd=open(name,...options);
    if(typeof name==='string'&&name.startsWith(file+'.')&&name.endsWith('.tmp'))staged=fd;
    return fd;
   };
   fs.fsyncSync=fd=>{
    sync(fd);
    if(fd!==staged)return;
    fs.fsyncSync=sync;
    if(current===null)fs.unlinkSync(file);
    else{
     fs.writeFileSync(file+'.owner',current);
     fs.renameSync(file+'.owner',file);
    }
   };
  `);
  const result=wire(root,home,['--import',hook]);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/changed while preparing its replacement/);
  if(after===null)assert.equal(fs.existsSync(file),false);
  else assert.equal(fs.readFileSync(file,'utf8'),after);
 }
});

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

// Hermes 1.0 installs its default plugins by itself ("default plugins arrive on their own", on install and on every
// update) and records each in plugins.enabled and a top-level _default_plugins_installed marker. The wiring must
// neither lose a name Hermes added nor leave a second `enabled:` key (the 7 December 2026 fault) beside its own.
const hermesDefaults=['platforms/telegram','platforms/discord','memory/honcho'];
const hermesMarker='_default_plugins_installed:\n- platforms/telegram\n- platforms/discord\n- memory/honcho\n';
const pluginsBlock=text=>text.match(/^plugins:\r?\n(?:[ \t]+[^\n]*\n|\r?\n)*/m)?.[0]||'';
const assertOneList=(text,expected)=>{
 assert.equal((pluginsBlock(text).match(/^  enabled:/gm)||[]).length,1,pluginsBlock(text));
 const names=configList(readConfigValue(text,['plugins','enabled']));
 assert.equal(new Set(names).size,names.length,'no name twice: '+names);
 for(const name of expected)assert.ok(names.includes(name),name+' is kept or added');
 return names;
};

test('plugins Hermes 1.0 enabled by itself before the wiring stay, and the wiring adds its own once',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 // The shape Hermes writes: an unindented block list, plugin settings and the marker beside it.
 fs.writeFileSync(file,'plugins:\n  enabled:\n  - '+hermesDefaults.join('\n  - ')+'\n  entries:\n    platforms/telegram:\n      llm:\n        allow_task_override: false\n  disabled: [godspeed-headache]\n'+hermesMarker+'model:\n  provider: auto\n');
 const first=wire(root,home);assert.equal(first.status,0,first.stderr);
 const text=fs.readFileSync(file,'utf8');
 const names=assertOneList(text,[...hermesDefaults,'godspeed-reply','godspeed-coach']);
 assert.deepEqual(names.slice(0,hermesDefaults.length),hermesDefaults,'Hermes names keep their place');
 assert.ok(!names.includes('godspeed-headache'),'a plugin the owner switched off stays off');
 assert.match(text,/^_default_plugins_installed:\n- platforms\/telegram\n- platforms\/discord\n- memory\/honcho\n/m,'the marker Hermes keeps is untouched');
 assert.match(text,/^  entries:\n    platforms\/telegram:\n      llm:\n        allow_task_override: false\n/m,'Hermes plugin settings are untouched');
 assert.equal(wire(root,home).status,0);assert.equal(fs.readFileSync(file,'utf8'),text,'a later wiring changes nothing');
});

test('plugins Hermes 1.0 adds after the wiring are neither duplicated nor removed by the next wiring',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 assert.equal(wire(root,home).status,0);
 const wired=configList(readConfigValue(fs.readFileSync(file,'utf8'),['plugins','enabled']));
 // Hermes' own writer rewrites the list: its default plugins arrive, Godspeed's names stay in it.
 const afterHermes=fs.readFileSync(file,'utf8').replace(/^(plugins:\n(?:[ \t]+[^\n]*\n)*?)[ \t]+enabled:[^\n]*(?:\n[ \t]+-[^\n]*)*\n/m,(_,head)=>head+'  enabled:\n  - '+[...wired,...hermesDefaults].join('\n  - ')+'\n')+hermesMarker;
 fs.writeFileSync(file,afterHermes);
 assertOneList(afterHermes,[...wired,...hermesDefaults]);
 assert.equal(wire(root,home).status,0);
 const text=fs.readFileSync(file,'utf8');
 assertOneList(text,[...wired,...hermesDefaults]);
 assert.equal(text,afterHermes,'nothing to add, so the file is not rewritten');
});

test('a second enabled key written by Hermes 1.0 beside the wiring list becomes one list with every name',t=>{
 const {root,home}=setup(t),file=path.join(home,'config.yaml');
 assert.equal(wire(root,home).status,0);
 const wired=configList(readConfigValue(fs.readFileSync(file,'utf8'),['plugins','enabled']));
 const text=fs.readFileSync(file,'utf8').replace(/^plugins:\n/m,'plugins:\n  enabled:\n  - '+hermesDefaults.join('\n  - ')+'\n');
 fs.writeFileSync(file,text);
 assert.equal((pluginsBlock(text).match(/^  enabled:/gm)||[]).length,2,'the fixture has the second key');
 const result=wire(root,home);assert.equal(result.status,0,result.stderr);
 assertOneList(fs.readFileSync(file,'utf8'),[...wired,...hermesDefaults]);
});
