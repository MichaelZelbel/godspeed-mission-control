import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {installStarter} from '../core/starter-workspace.mjs';
import {readConfigValue,configList} from '../core/hermes-config.mjs';
import {GODSPEED_PLUGINS,enabledGodspeedPlugins} from '../core/godspeed-plugins.mjs';

// The Telegram stickers come with every install: the hermes-telegram-stickers plugin, carried under
// third-party/addons at the commit sources.json pins, is copied into the assistant's plugins and
// enabled by the assistant wiring, like the other Godspeed plugins.
const NAME='hermes-telegram-stickers';
const product=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const carried=path.join(product,'third-party/addons',NAME,'hermes-plugin');
const wireScript=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
const temporary=(t,name)=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-'+name+'-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const wire=(root,home)=>spawnSync(process.execPath,[wireScript,home],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41991',GODSPEED_DEVICE:'local',GODSPEED_ORIGINAL_RUNTIME:'on'},windowsHide:true});
const setup=t=>{const base=temporary(t,'wire-stickers'),root=path.join(base,'workspace'),home=path.join(base,'assistant');installStarter(root);fs.mkdirSync(home,{recursive:true});return {root,home};};
const enabled=home=>configList(readConfigValue(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),['plugins','enabled']));
const listing=dir=>fs.readdirSync(dir).sort();

test('the sticker plugin is one of the Godspeed plugins, and an owner\'s disabled entry removes it from the list',()=>{
 assert.ok(GODSPEED_PLUGINS.includes(NAME));
 assert.ok(enabledGodspeedPlugins([]).includes(NAME));
 assert.ok(!enabledGodspeedPlugins([NAME]).includes(NAME));
});

test('a fresh home gets the plugin copied without __pycache__ and enabled, and no second-transformer warning names it',t=>{
 const {root,home}=setup(t);
 const first=wire(root,home);assert.equal(first.status,0,first.stderr);
 const plugin=path.join(home,'plugins',NAME);
 assert.deepEqual(listing(plugin),listing(carried).filter(f=>f!=='__pycache__'));
 for(const file of listing(plugin))assert.equal(fs.readFileSync(path.join(plugin,file),'utf8'),fs.readFileSync(path.join(carried,file),'utf8'),file);
 assert.match(fs.readFileSync(path.join(plugin,'plugin.yaml'),'utf8'),/^name: hermes-telegram-stickers/m);
 assert.ok(enabled(home).includes(NAME));
 assert.ok(!/transform_llm_output/.test(first.stderr)&&!first.stderr.includes(NAME),'it composes through godspeed-reply, so it is not named: '+first.stderr);
 const text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');
 assert.equal(wire(root,home).status,0);assert.equal(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),text,'a second wiring changes nothing');
});

test('an owner who disabled the plugin keeps it off',t=>{
 const {root,home}=setup(t);
 fs.writeFileSync(path.join(home,'config.yaml'),`plugins:\n  disabled: ["${NAME}"]\n`);
 const result=wire(root,home);assert.equal(result.status,0,result.stderr);
 assert.ok(!enabled(home).includes(NAME));
 assert.ok(enabled(home).includes('godspeed-reply'),'the others are enabled as before');
});

test('a copy the owner installed by hand is replaced by the carried one, and their settings stay',t=>{
 const {root,home}=setup(t);
 const old=path.join(home,'plugins',NAME);fs.mkdirSync(path.join(old,'__pycache__'),{recursive:true});
 fs.writeFileSync(path.join(old,'__init__.py'),'# an older hand-installed version\n');
 fs.writeFileSync(path.join(old,'left-over.py'),'# a file the new version does not have\n');
 fs.writeFileSync(path.join(old,'__pycache__','__init__.cpython-312.pyc'),'x');
 const settings=`plugins:\n  enabled: ["${NAME}", "my-own"]\n  entries:\n    ${NAME}:\n      settings:\n        set: mochi\n        tags: "yay=🎉"\n        platforms: telegram,cron\n`;
 fs.writeFileSync(path.join(home,'config.yaml'),settings);
 const result=wire(root,home);assert.equal(result.status,0,result.stderr);
 assert.equal(fs.readFileSync(path.join(old,'__init__.py'),'utf8'),fs.readFileSync(path.join(carried,'__init__.py'),'utf8'));
 assert.deepEqual(listing(old),listing(carried).filter(f=>f!=='__pycache__'),'nothing of the old copy is left beside the new files');
 const text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');
 for(const kept of ['      settings:\n','        set: mochi\n','        tags: "yay=🎉"\n','        platforms: telegram,cron\n'])assert.ok(text.includes(kept),'the owner\'s setting stays: '+kept);
 assert.deepEqual(enabled(home).filter(n=>n===NAME||n==='my-own'),[NAME,'my-own'],'the plugin is enabled once, their own stays');
});

test('another enabled plugin with its own transform_llm_output is still named, and this one is not',t=>{
 const {root,home}=setup(t);
 const other=path.join(home,'plugins','my-transformer');fs.mkdirSync(other,{recursive:true});
 fs.writeFileSync(path.join(other,'__init__.py'),'def register(ctx):\n    ctx.register_hook("transform_llm_output", lambda **k: None)\n');
 fs.writeFileSync(path.join(home,'config.yaml'),'plugins:\n  enabled: ["my-transformer"]\n');
 const result=wire(root,home);assert.equal(result.status,0,result.stderr);
 const line=result.stderr.split('\n').find(l=>/transform_llm_output/.test(l))||'';
 assert.ok(line.includes('my-transformer'),result.stderr);
 assert.ok(!line.includes(NAME),line);
});

test('the plugin is put in place from a finished copy, and no half-made copy is left beside it',t=>{
 const {root,home}=setup(t);
 assert.equal(wire(root,home).status,0);
 const left=fs.readdirSync(path.join(home,'plugins')).filter(n=>n.startsWith(NAME));
 assert.deepEqual(left,[NAME],'only the plugin folder is there');
 assert.ok(fs.existsSync(path.join(home,'plugins',NAME,'__init__.py')));
 assert.match(fs.readFileSync(wireScript,'utf8'),/renameSync\(fresh,stickers\)/,'it is renamed into place');
});
