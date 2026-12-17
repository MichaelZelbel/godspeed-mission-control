import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {installStarter} from '../core/starter-workspace.mjs';
import {readConfigValue,configList} from '../core/hermes-config.mjs';
import {PLUGIN,STICKER_SETS,stickerChoice,withStickerChoice,stickerStatus,saveStickers} from '../core/sticker-settings.mjs';

// STICKERS IN SETTINGS (2.0.0-beta.45.3, ticket 03). Four choices: Speedy (the default), Bit, Mochi and
// Off, written into the sticker plugin's own settings in Hermes' config.yaml. Off keeps the plugin
// enabled and sets its platforms setting to none (it then sends nowhere, for replies and for send_tag
// alike); a set picked again brings back the platforms the owner had before. A hand install's settings
// are shown as the current choice and stay until another is picked; a second wiring changes nothing.
const settingsAt=(text,name)=>readConfigValue(text,['plugins','entries',PLUGIN,'settings',name]);
const product=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const carried=path.join(product,'third-party/addons',PLUGIN,'hermes-plugin');
const wireScript=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;
const temporary=(t,name)=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-'+name+'-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const wire=(root,home)=>spawnSync(process.execPath,[wireScript,home],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41991',GODSPEED_DEVICE:'local',GODSPEED_ORIGINAL_RUNTIME:'on'},windowsHide:true});
const setup=t=>{const base=temporary(t,'stickers-settings'),root=path.join(base,'workspace'),home=path.join(base,'assistant'),state=path.join(root,'.godspeed');installStarter(root);fs.mkdirSync(home,{recursive:true});fs.mkdirSync(state,{recursive:true});return {root,home,state};};
const config=home=>fs.readFileSync(path.join(home,'config.yaml'),'utf8');
const enabled=home=>configList(readConfigValue(config(home),['plugins','enabled']));
const withToken=home=>fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:fictional\n');

test('the four choices are Speedy, Bit, Mochi and Off, each in plain words, Speedy first',()=>{
 assert.deepEqual(STICKER_SETS.map(s=>s.id),['speedy','bit','mochi','off']);
 for(const set of STICKER_SETS)assert.match(set.words,/^[A-Z].*\.$/,set.id);
});

test('with nothing set the choice is Speedy, the plugin\'s own default',()=>{
 assert.deepEqual(stickerChoice(''),{choice:'speedy',set:'speedy'});
 assert.deepEqual(stickerChoice('plugins:\n  enabled: ["a"]\n'),{choice:'speedy',set:'speedy'});
});

test('each set is written as the plugin\'s own set setting, and nothing else of the owner\'s file changes',()=>{
 const owner='terminal:\n  cwd: "/x"\nplugins:\n  enabled: ["hermes-telegram-stickers", "my-own"]\n# the owner\'s note\n';
 for(const id of ['speedy','bit','mochi']){
  const {text}=withStickerChoice(owner,id);
  assert.equal(settingsAt(text,'set'),JSON.stringify(id));
  assert.equal(settingsAt(text,'platforms'),null,'platforms stays as it was: not set');
  assert.deepEqual(configList(readConfigValue(text,['plugins','enabled'])),['hermes-telegram-stickers','my-own']);
  assert.equal(readConfigValue(text,['terminal','cwd']),'"/x"');assert.match(text,/# the owner's note\n$/);
  assert.equal(stickerChoice(text).choice,id);
 }
});

test('Off keeps the plugin enabled and sets platforms to none, and the set the owner had stays',()=>{
 const start=withStickerChoice('plugins:\n  enabled: ["hermes-telegram-stickers"]\n','mochi').text;
 const {text,before}=withStickerChoice(start,'off');
 assert.equal(settingsAt(text,'platforms'),'"none"');assert.equal(settingsAt(text,'set'),'"mochi"');
 assert.deepEqual(configList(readConfigValue(text,['plugins','enabled'])),['hermes-telegram-stickers'],'the plugin stays enabled: tags are still removed');
 assert.equal(before,null,'there was no platforms setting to remember');
 assert.equal(stickerChoice(text).choice,'off');
 assert.equal(withStickerChoice(text,'off').text,text,'Off twice changes nothing');
});

test('a set picked again brings back the platforms the owner had before, in the form they wrote them',()=>{
 for(const [written,restored] of [['[telegram, cron]','[telegram, cron]'],['telegram,cron','telegram,cron'],['"telegram"','"telegram"']]){
  const owner=`plugins:\n  entries:\n    ${PLUGIN}:\n      settings:\n        set: bit\n        platforms: ${written}\n`;
  const off=withStickerChoice(owner,'off');
  assert.equal(settingsAt(off.text,'platforms'),'"none"');assert.equal(off.before,restored);
  const back=withStickerChoice(off.text,'bit',{before:off.before});
  assert.equal(settingsAt(back.text,'platforms'),restored);assert.equal(back.text,owner.replace('set: bit','set: bit'),'the file is as the owner had it');
 }
 // Block-list form.
 const owner=`plugins:\n  entries:\n    ${PLUGIN}:\n      settings:\n        platforms:\n          - telegram\n          - cron\n`;
 const off=withStickerChoice(owner,'off'),back=withStickerChoice(off.text,'speedy',{before:off.before});
 assert.deepEqual(configList(settingsAt(back.text,'platforms')),['telegram','cron']);
 // Where there was none, the default (telegram) is back, by taking the setting out again.
 const fresh=withStickerChoice(withStickerChoice('','speedy').text,'off');
 assert.equal(settingsAt(withStickerChoice(fresh.text,'bit',{before:fresh.before}).text,'platforms'),null);
 // An owner who set none by hand and picks a set gets the default platforms.
 const hand=`plugins:\n  entries:\n    ${PLUGIN}:\n      settings:\n        platforms: none\n`;
 assert.equal(stickerChoice(hand).choice,'off');assert.equal(settingsAt(withStickerChoice(hand,'bit').text,'platforms'),null);
});

test('settings from a hand install are the current choice and stay until another is picked',()=>{
 const own=`plugins:\n  entries:\n    ${PLUGIN}:\n      settings:\n        set: my_own_set_by_somebody\n        tags: "yay=🎉"\n        platforms: [telegram, cron]\n`;
 assert.deepEqual(stickerChoice(own),{choice:'own',set:'my_own_set_by_somebody'});
 assert.equal(stickerChoice(own.replace('my_own_set_by_somebody','MOCHI')).choice,'mochi','the plugin reads the name in any case');
 const picked=withStickerChoice(own,'bit').text;
 assert.equal(settingsAt(picked,'set'),'"bit"');assert.equal(settingsAt(picked,'tags'),'"yay=🎉"','their own tags stay');
 assert.equal(settingsAt(picked,'platforms'),'[telegram, cron]');
});

test('the status says whether Telegram is connected, and only then are stickers shown',t=>{
 const {home,state}=setup(t);
 assert.deepEqual(stickerStatus({home,state}),{available:false});
 withToken(home);
 assert.deepEqual(stickerStatus({home,state}),{available:true,choice:'speedy',set:'speedy',sets:STICKER_SETS});
 assert.deepEqual(stickerStatus({home,state,telegram:false}),{available:false},'a connection the caller knows is not there');
 assert.equal(stickerStatus({home:path.join(home,'none'),state}).available,false);
});

test('saving writes at once, keeps the owner\'s file otherwise, and Off then a set restores the platforms',t=>{
 const {home,state}=setup(t);withToken(home);
 fs.writeFileSync(path.join(home,'config.yaml'),`plugins:\n  enabled: ["${PLUGIN}"]\n  entries:\n    ${PLUGIN}:\n      settings:\n        platforms: [telegram, cron]\n`);
 assert.equal(saveStickers({home,state,choice:'mochi'}).choice,'mochi');
 assert.equal(settingsAt(config(home),'set'),'"mochi"');
 assert.equal(saveStickers({home,state,choice:'off'}).choice,'off');
 assert.equal(settingsAt(config(home),'platforms'),'"none"');
 assert.deepEqual(enabled(home),[PLUGIN]);
 assert.equal(saveStickers({home,state,choice:'bit'}).choice,'bit');
 assert.equal(settingsAt(config(home),'platforms'),'[telegram, cron]');assert.equal(settingsAt(config(home),'set'),'"bit"');
 assert.throws(()=>saveStickers({home,state,choice:'party'}),/Speedy, Bit, Mochi or Off/);
 assert.equal(settingsAt(config(home),'set'),'"bit"','a choice that is none of them changes nothing');
});

test('the choice survives the wiring running again, and the plugin stays enabled with Off',t=>{
 const {root,home,state}=setup(t);withToken(home);
 const first=wire(root,home);assert.equal(first.status,0,first.stderr);
 saveStickers({home,state,choice:'bit'});
 const afterBit=config(home);
 assert.equal(wire(root,home).status,0);
 assert.equal(config(home),afterBit,'a second wiring changes nothing');
 saveStickers({home,state,choice:'off'});
 const afterOff=config(home);
 const second=wire(root,home);assert.equal(second.status,0,second.stderr);
 assert.equal(config(home),afterOff);
 assert.equal(stickerStatus({home,state}).choice,'off');
 assert.ok(enabled(home).includes(PLUGIN),'Off keeps the plugin enabled');
 assert.equal(settingsAt(config(home),'set'),'"bit"');
 assert.equal(fs.readFileSync(path.join(home,'plugins',PLUGIN,'__init__.py'),'utf8'),fs.readFileSync(path.join(carried,'__init__.py'),'utf8'));
});

// The plugin itself reads what was written: Off sends nowhere, for a reply's tag and for send_tag alike,
// and a set picked again sends again. The plugin is run with config.yaml's values handed to it as Hermes' ctx.get_config would.
const PLUGIN_CHECK=`
import importlib.util,json,sys,types
sys.dont_write_bytecode=True
directory,values=sys.argv[1],json.loads(sys.argv[2])
spec=importlib.util.spec_from_file_location("sticker_plugin",directory+"/__init__.py",submodule_search_locations=[directory])
module=importlib.util.module_from_spec(spec);sys.modules["sticker_plugin"]=module;spec.loader.exec_module(module)
module.sender.use_config(lambda key,default="":values.get(key,default))
print(json.dumps({"send_tag":module.send_tag("done",platform="telegram",chat_id="1"),"reply":module._platform_allowed("telegram"),"set":module.sticker_set()}))
`;
const plugin=(t,text)=>{
 // What Hermes' ctx.get_config would hand over for these two keys, from the file as written.
 const value=name=>{const raw=settingsAt(text,name);if(raw===null)return '';const items=Array.isArray(raw)?raw:/^\[/.test(raw)?configList(raw):[String(raw).replace(/^["']|["']$/g,'')];return items.join(',');};
 const r=spawnSync(python,['-I','-c',PLUGIN_CHECK,carried,JSON.stringify({set:value('set'),platforms:value('platforms')})],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',PYTHONIOENCODING:'utf-8'}});
 assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
};
test('with Off the plugin sends nowhere, and with a set picked again it sends again',{skip:!havePython&&'no Python here'},t=>{
 const off=withStickerChoice('','off');
 assert.deepEqual(plugin(t,off.text),{send_tag:'off: platforms setting',reply:false,set:'speedy_by_GodspeedStickersBot'});
 const back=plugin(t,withStickerChoice(off.text,'mochi',{before:off.before}).text);
 assert.equal(back.reply,true);assert.equal(back.set,'mochi_by_GodspeedStickersBot');assert.notEqual(back.send_tag,'off: platforms setting');
 const kept=plugin(t,withStickerChoice(withStickerChoice(`plugins:\n  entries:\n    ${PLUGIN}:\n      settings:\n        platforms: [telegram, cron]\n`,'off').text,'bit',{before:'[telegram, cron]'}).text);
 assert.equal(kept.reply,true);
});
