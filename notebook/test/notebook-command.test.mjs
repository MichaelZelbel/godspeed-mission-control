import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';
import {installStarter} from '../core/starter-workspace.mjs';
import {installCommand,commandText,COMMAND_NAME} from '../core/notebook-command.mjs';

// #1745: one command, godspeed-notebook, that works from any folder, with Godspeed's own Node and
// the version that is switched in now.
const kit=fileURLToPath(new URL('../../',import.meta.url));
const wire=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
const OLD_NODE='/opt/node-v20.19.5-linux-x64/bin';
const posixOnly={skip:process.platform==='win32'?'a shell command file; the Windows form has its own test':false};
const sh=(file,args,{cwd,path:searchPath=OLD_NODE,env={}}={})=>spawnSync('/bin/sh',[file,...args],{cwd,encoding:'utf8',env:{PATH:fs.existsSync(OLD_NODE)?searchPath+':/usr/bin:/bin':'/usr/bin:/bin',HOME:os.tmpdir(),...env}});

// An installation as the installer leaves it: versions beside each other, the one in use named in
// `version`, and the Node Godspeed brought (a link to the Node running this test, named as the installer names it).
function installation(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-notebook-command-')),root=path.join(base,'my workspace');t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 installStarter(root);
 const state=path.join(root,'.godspeed','integrated-runtime'),node=path.join(state,'runtime','node-v'+process.versions.node+'-linux-x64','bin');
 fs.mkdirSync(node,{recursive:true});fs.symlinkSync(process.execPath,path.join(node,'node'));
 const folder=path.join(base,'bin'),elsewhere=path.join(base,'elsewhere');fs.mkdirSync(elsewhere);
 const version=(name,body)=>{const dir=path.join(state,'versions',name,'notebook','bin');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'godspeed.mjs'),body);};
 const use=name=>fs.writeFileSync(path.join(state,'version'),name+'\n');
 return {base,root,state,folder,elsewhere,version,use,file:path.join(folder,COMMAND_NAME)};
}
const stub=label=>`console.log(JSON.stringify({label:${JSON.stringify(label)},node:process.version,workspace:process.env.GODSPEED_WORKSPACE,cwd:process.cwd(),args:process.argv.slice(2)}));process.exit(Number(process.env.WANT_EXIT||0));`;

test('from another folder, with a system Node that is too old, it gets to the add-on list',posixOnly,t=>{
 const i=installation(t);
 i.version('v1','');fs.rmSync(path.join(i.state,'versions','v1'),{recursive:true});
 fs.symlinkSync(kit,path.join(i.state,'versions','v1'));i.use('v1');
 assert.equal(installCommand({folder:i.folder,root:i.root,kit,node:process.execPath}).state,'written');
 if(fs.existsSync(OLD_NODE+'/node'))assert.match(spawnSync(OLD_NODE+'/node',['--version'],{encoding:'utf8'}).stdout,/^v20\./,'precondition: the Node first on the PATH is the old one');
 const r=sh(i.file,['addon','list'],{cwd:i.elsewhere});
 assert.equal(r.status,0,r.stderr);
 assert.match(r.stdout,/wingman/i,'the add-on list is printed');
});

test('it passes arguments with spaces and quotes, the workspace and the exit code through',posixOnly,t=>{
 const i=installation(t);i.version('v1',stub('one'));i.use('v1');
 installCommand({folder:i.folder,root:i.root,kit,node:process.execPath});
 const r=sh(i.file,['a b','it\'s','"q"','$HOME'],{cwd:i.elsewhere,env:{WANT_EXIT:'7'}}),out=JSON.parse(r.stdout);
 assert.equal(r.status,7);assert.deepEqual(out.args,['a b','it\'s','"q"','$HOME']);
 assert.equal(out.workspace,i.root,'set to this installation when it was not set');assert.equal(fs.realpathSync(out.cwd),fs.realpathSync(i.elsewhere));
 assert.equal(JSON.parse(sh(i.file,[],{cwd:i.elsewhere,env:{GODSPEED_WORKSPACE:'/somewhere/else'}}).stdout).workspace,'/somewhere/else','one that was set is kept');
});

test('after an update it starts the new version, and after a way back the earlier one, with no new file',posixOnly,t=>{
 const i=installation(t);i.version('v1',stub('one'));i.version('v2',stub('two'));i.use('v1');
 installCommand({folder:i.folder,root:i.root,kit,node:process.execPath});
 const before=fs.readFileSync(i.file,'utf8');
 const label=()=>JSON.parse(sh(i.file,[],{cwd:i.elsewhere}).stdout).label;
 assert.equal(label(),'one');i.use('v2');assert.equal(label(),'two','the update switched the version in');i.use('v1');assert.equal(label(),'one','and a way back');
 assert.equal(fs.readFileSync(i.file,'utf8'),before,'the file never changed');
 assert.doesNotMatch(before,/versions\/v[12]/,'no version is written into it');
 // The newest Node Godspeed brought is taken, whatever order the folders sort in.
 const newer=path.join(i.state,'runtime','node-v99.0.0-linux-x64','bin');fs.mkdirSync(newer,{recursive:true});
 fs.writeFileSync(path.join(newer,'node'),'#!/bin/sh\nif [ "$1" = --version ]; then echo v99.0.0; exit 0; fi\necho newest-node\n',{mode:0o755});
 assert.equal(sh(i.file,[],{cwd:i.elsewhere}).stdout.trim(),'newest-node');
});

test('a file of that name that is not Godspeed\'s stays, and so does another installation\'s',t=>{
 const i=installation(t);fs.mkdirSync(i.folder,{recursive:true});
 fs.writeFileSync(i.file,'#!/bin/sh\necho the owner\'s own tool\n',{mode:0o755});
 const result=installCommand({folder:i.folder,root:i.root,kit,node:process.execPath});
 assert.equal(result.state,'kept');assert.equal(fs.readFileSync(i.file,'utf8'),'#!/bin/sh\necho the owner\'s own tool\n');
 fs.writeFileSync(i.file,commandText({root:path.join(i.base,'other installation'),kit,node:process.execPath}));
 const other=fs.readFileSync(i.file,'utf8');
 assert.equal(installCommand({folder:i.folder,root:i.root,kit,node:process.execPath}).state,'kept');assert.equal(fs.readFileSync(i.file,'utf8'),other);
 // Its own is brought up to date.
 fs.writeFileSync(i.file,commandText({root:i.root,kit:path.join(i.base,'old kit'),node:'/old/node'}));
 assert.equal(installCommand({folder:i.folder,root:i.root,kit,node:process.execPath}).state,'written');assert.match(fs.readFileSync(i.file,'utf8'),new RegExp(kit.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
});

test('the assistant wiring writes it into the assistant\'s bin, where an install without the installer\'s folders still finds the program',posixOnly,t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-notebook-command-wire-')),root=path.join(base,'workspace'),home=path.join(base,'assistant'),elsewhere=path.join(base,'elsewhere');t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 installStarter(root);fs.mkdirSync(elsewhere);
 const r=spawnSync(process.execPath,[wire,home],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41991',GODSPEED_DEVICE:'local',GODSPEED_COMPUTER:'off'}});
 assert.equal(r.status,0,r.stderr);
 const file=path.join(home,'bin',COMMAND_NAME);assert.ok(fs.existsSync(file));
 const run=sh(file,['addon','list'],{cwd:elsewhere});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/wingman/i);
});

test('the Windows command file runs the program from any folder and passes arguments and the exit code through',{skip:process.platform==='win32'?false:'Windows only'},async t=>{
 const {commandFile}=await import('../scripts/windows-command-file.mjs'),{windowsText}=await import('../core/notebook-command.mjs');
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-notebook-command-win-')),root=path.join(base,'my workspace');t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const kitCopy=path.join(base,'kit'),bin=path.join(kitCopy,'notebook','bin'),folder=path.join(base,'bin'),elsewhere=path.join(base,'elsewhere');
 for(const dir of [bin,folder,elsewhere,root])fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(bin,'godspeed.mjs'),stub('win'));
 const file=path.join(folder,COMMAND_NAME+'.cmd');fs.writeFileSync(file,commandFile(at=>windowsText(at,{root,kit:kitCopy,node:process.execPath}),{folder}));
 const run=(env={})=>spawnSync('cmd.exe',['/d','/c',file,'a b','x'],{cwd:elsewhere,encoding:'utf8',windowsHide:true,env:{...process.env,GODSPEED_WORKSPACE:'',...env}});
 const r=run({WANT_EXIT:'5'}),out=JSON.parse(r.stdout);
 assert.equal(r.status,5);assert.deepEqual(out.args,['a b','x']);assert.equal(out.workspace,root);
});
