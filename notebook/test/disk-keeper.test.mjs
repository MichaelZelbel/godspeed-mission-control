import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';import {spawn,spawnSync} from 'node:child_process';
import {keepDisk,keeperLog,linuxOpenPaths,readDeclarations,readAccounts,tempFolders,SYSTEM_TEMP_FOLDERS,diskNotice,spacePlaces,biggestPlaces,freedSince,rememberRun,readKeeperRecord,readHostDisk,underTest,newestOf,KEEP_BELOW,TEMP_DAYS,VAR_TMP_DAYS,TEST_TEMP_MARK} from '../core/disk-keeper.mjs';

// THE DISK KEEPER (8 December 2026) on throwaway folders: a made-up temporary folder, mission
// control, assistant home and add-on. The disk's reading, the running programs and Docker are
// stand-ins, so nothing here ever looks at this computer's own temporary folder, processes or Docker.
// The made-up temporary folder carries the mark (TEST_TEMP_MARK) without which the keeper, under a
// test, refuses to sweep anything at all: the last test below proves that refusal.
const NOW=Date.parse('2026-12-08T02:45:00Z'),DAY=86400000;
const old=(days=TEMP_DAYS+1)=>new Date(NOW-days*DAY);
const age=(p,days)=>{const at=old(days);fs.utimesSync(p,at,at);return p;};
const file=(p,days,text='x'.repeat(1000))=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);return age(p,days);};
// A folder whose every file and folder was last written days ago, deepest first so the folders keep their age.
const oldTree=(p,days=TEMP_DAYS+1,files=['a.txt','sub/b.txt'])=>{for(const f of files)file(path.join(p,f),days);for(const f of files.map(f=>path.dirname(path.join(p,f))).sort((a,b)=>b.length-a.length))age(f,days);return age(p,days);};
const gone=p=>!fs.existsSync(p);
const there=p=>fs.existsSync(p);
const linuxOnly={skip:process.platform!=='linux'&&'needs Linux'};

function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-disk-keeper-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
 const dirs={base,root:path.join(base,'godspeed'),home:path.join(base,'hermes'),tmp:path.join(base,'tmp'),osHome:path.join(base,'person'),kit:path.join(base,'kit'),sys:path.join(base,'usr-local-lib')};
 for(const d of Object.values(dirs))fs.mkdirSync(d,{recursive:true});
 fs.writeFileSync(path.join(dirs.tmp,TEST_TEMP_MARK),'');
 return Object.fromEntries(Object.entries(dirs).map(([k,v])=>[k,fs.realpathSync(v)]));
}
// One run on the fixture. Defaults: a desktop, no program has anything open, the disk at 50%.
const run=(f,over={})=>keepDisk({root:f.root,home:f.home,kit:f.kit,tmpdir:f.tmp,osHome:f.osHome,systemAddons:f.sys,passwd:new Map(),systemTemp:[],now:NOW,platform:'linux',uid:undefined,openPaths:()=>new Set(),env:{PATH:''},percent:()=>50,run:()=>{throw Error('Docker must not run here');},times:s=>[s.mtimeMs],...over});
// `times` is a stand-in: a real file's change time is the real clock, which is later than the fixed
// NOW above, so the tests judge by modification time unless a test says otherwise.
// The paths a program has open, with every folder above each, as linuxOpenPaths answers.
// A stand-in for running programs that does what rm -rf does and notes who it ran as.
const rmAs=calls=>(program,args,options={})=>{if(program!=='rm')throw Error('only rm may run here');calls.push([program,args,options.uid]);fs.rmSync(args.at(-1),{recursive:true,force:true});return {status:0};};
const openAt=(...paths)=>()=>{const open=new Set();for(let p of paths)while(!open.has(p)){open.add(p);const up=path.dirname(p);if(up===p)break;p=up;}return open;};

test('temporary files: an entry nothing in for a week goes; one with anything newer inside, a new file and a new folder stay',t=>{
 const f=fixture(t);
 const stale=oldTree(path.join(f.tmp,'pr1135.abc')),staleFile=file(path.join(f.tmp,'tmp.xyz'),30);
 const freshInside=oldTree(path.join(f.tmp,'querino-gate.1'));file(path.join(freshInside,'sub','new.txt'),1);age(path.join(freshInside,'sub'),30);age(freshInside,30);
 const newFile=file(path.join(f.tmp,'today.txt'),0),sixDays=oldTree(path.join(f.tmp,'six-days'),TEMP_DAYS-1);
 const result=run(f);
 assert.ok(gone(stale),'a week-old checkout goes');assert.ok(gone(staleFile));
 for(const p of [freshInside,path.join(freshInside,'sub','new.txt'),newFile,sixDays])assert.ok(there(p),p);
 const step=result.steps.find(s=>s.step==='temp');
 assert.equal(step.entries,2);assert.ok(step.bytes>=3000);assert.equal(step.kept['written recently'],3);
 assert.match(keeperLog(result),/temporary files: freed .* in 2 entries; kept 3 written recently/);
});

test('temporary files: an entry a running program has open stays, and nothing goes when /proc cannot be read',t=>{
 const f=fixture(t);
 const used=oldTree(path.join(f.tmp,'in-use')),cwd=oldTree(path.join(f.tmp,'a-working-folder')),free=oldTree(path.join(f.tmp,'nobody'));
 run(f,{openPaths:openAt(path.join(used,'sub','b.txt'),cwd)});
 assert.ok(there(used),'a file open inside keeps the entry');assert.ok(there(cwd),'a working folder stays');assert.ok(gone(free));
 const kept=oldTree(path.join(f.tmp,'unknown'));
 const result=run(f,{openPaths:()=>null});
 assert.ok(there(kept),'without /proc nothing that might be in use is removed');
 assert.equal(result.steps.find(s=>s.step==='temp').kept['in use'],3);
});

test('temporary files on Windows: a folder a running program works in cannot be claimed, so it stays whole',{skip:process.platform!=='win32'&&'needs Windows'},async t=>{
 const f=fixture(t),busy=oldTree(path.join(f.tmp,'_MEI1234')),free=oldTree(path.join(f.tmp,'nobody'));
 const child=spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{cwd:path.join(busy,'sub')});
 await new Promise(resolve=>child.once('spawn',resolve));
 const result=run(f,{platform:'win32'});
 const ended=new Promise(resolve=>child.once('exit',resolve));child.kill();await ended;
 assert.ok(there(path.join(busy,'a.txt')),'nothing in it was removed');assert.ok(gone(free));
 assert.equal(result.steps.find(s=>s.step==='temp').kept['in use'],1);
});

test('reading /proc: working folders, programs, open files and mapped libraries, and every folder above them',{skip:process.platform==='win32'&&'Linux paths in a made-up /proc'},t=>{
 const f=fixture(t),proc=path.join(f.base,'proc');
 const pid=path.join(proc,'4242');fs.mkdirSync(path.join(pid,'fd'),{recursive:true});
 fs.symlinkSync('/tmp/build.1/src',path.join(pid,'cwd'));fs.symlinkSync('/usr/bin/node',path.join(pid,'exe'));
 fs.symlinkSync('/tmp/cache.2/data.bin (deleted)',path.join(pid,'fd','3'));fs.symlinkSync('socket:[1234]',path.join(pid,'fd','4'));
 fs.writeFileSync(path.join(pid,'maps'),'7f00-7f01 r-xp 00000000 08:01 1234   /tmp/_MEI99/lib.so\n7f02-7f03 rw-p 00000000 00:00 0 \n');
 fs.mkdirSync(path.join(proc,'self-not-a-pid'));
 const open=linuxOpenPaths(proc);
 for(const p of ['/tmp/build.1','/tmp/build.1/src','/tmp/cache.2','/tmp/cache.2/data.bin','/tmp/_MEI99','/usr/bin/node','/tmp','/'])assert.ok(open.has(p),p);
 assert.ok(![...open].some(p=>p.includes('socket')));
 assert.equal(linuxOpenPaths(path.join(f.base,'no-proc')),null);
});

test('temporary files: the system\'s own entries, links, sockets and pipes stay, and so does a folder holding one',t=>{
 const f=fixture(t);
 const system=['systemd-private-abc-chrony.service-x','snap-private-tmp','.X11-unix','.ICE-unix','tmux-1000','ssh-XXXXabc','.X0-lock','krb5cc_1000'].map(name=>name.includes('lock')||name.startsWith('krb5')?file(path.join(f.tmp,name),30):oldTree(path.join(f.tmp,name),30));
 const outside=file(path.join(f.base,'outside','precious.txt'),30);
 let linked=null;try{fs.symlinkSync(path.dirname(outside),path.join(f.tmp,'link-to-outside'),'junction');linked=path.join(f.tmp,'link-to-outside');}catch{}
 const result=run(f);
 for(const p of system)assert.ok(there(p),p);
 assert.ok(there(outside),'a link is never followed');if(linked)assert.ok(fs.lstatSync(linked),'the link itself stays');
 assert.equal(result.steps.find(s=>s.step==='temp').kept['the system\'s own'],system.length);
});

test('temporary files: a socket or a pipe, alone or inside a folder, keeps its entry',linuxOnly,async t=>{
 const f=fixture(t);
 const holder=oldTree(path.join(f.tmp,'emacs1000'));const server=net.createServer();
 await new Promise(resolve=>server.listen(path.join(holder,'server'),resolve));t.after(()=>server.close());
 age(holder,30);
 const pipe=path.join(f.tmp,'a-pipe');assert.equal(spawnSync('mkfifo',[pipe]).status,0);age(pipe,30);
 const free=oldTree(path.join(f.tmp,'nobody'));
 run(f);
 assert.ok(there(path.join(holder,'server')),'the socket stays');assert.ok(there(holder),'and the folder that holds it');
 assert.ok(there(pipe));assert.ok(gone(free));
});

test('temporary files on Linux: a real program working in a week-old folder keeps it, read from the real /proc',linuxOnly,async t=>{
 const f=fixture(t),busy=oldTree(path.join(f.tmp,'pr1135.busy')),free=oldTree(path.join(f.tmp,'pr1135.done'));
 const child=spawn('sleep',['30'],{cwd:path.join(busy,'sub')});
 await new Promise(resolve=>child.once('spawn',resolve));
 run(f,{openPaths:linuxOpenPaths});
 const ended=new Promise(resolve=>child.once('exit',resolve));child.kill();await ended;
 assert.ok(there(path.join(busy,'sub','b.txt')),'the folder a program works in stays whole');assert.ok(gone(free));
});

test('temporary files: on a desktop only the person\'s own entries, on a server run by root everybody\'s',linuxOnly,t=>{
 const f=fixture(t),mine=oldTree(path.join(f.tmp,'mine')),theirs=oldTree(path.join(f.tmp,'theirs'));
 const real=fs.lstatSync;
 t.mock.method(fs,'lstatSync',(p,...rest)=>{const s=real(p,...rest);return String(p)===theirs?Object.create(s,{uid:{value:s.uid+1}}):s;});
 run(f,{uid:process.getuid()});
 assert.ok(gone(mine));assert.ok(there(theirs),'another user\'s entry stays on a desktop');
 const calls=[];
 run(f,{uid:0,server:true,run:rmAs(calls)});
 assert.ok(gone(theirs),'root on a server clears it too');
 assert.deepEqual(calls,[['rm',['-rf','--',theirs],fs.lstatSync(f.tmp).uid+1]],'as the account that owns it, never walking it as root');
});

test('root never walks a tree another account can change: it removes it as that account, or leaves it',linuxOnly,t=>{
 const f=fixture(t),theirs=oldTree(path.join(f.tmp,'theirs')),shared=oldTree(path.join(f.tmp,'root-shared')),closed=oldTree(path.join(f.tmp,'root-closed'));
 const real=fs.lstatSync,other=4242,inside=(p,dir)=>p===dir||p.startsWith(dir+path.sep);
 // Everything reads as root's own and closed to others, except the tree of another account and one root
 // owns but anybody may write in. Who runs the test does not matter: in the image's test run it is root.
 t.mock.method(fs,'lstatSync',(p,...rest)=>{
  const s=real(p,...rest),q=String(p);
  const mode=inside(q,shared)&&s.isDirectory()?s.mode|0o777:s.mode&~0o022;
  return Object.create(s,{uid:{value:inside(q,theirs)?other:0},mode:{value:mode}});
 });
 const calls=[],result=run(f,{uid:0,server:true,run:rmAs(calls)});
 assert.deepEqual(calls,[['rm',['-rf','--',theirs],other]],'another account\'s tree goes by rm run as that account');
 assert.ok(gone(theirs));assert.ok(gone(closed),'root\'s own closed tree is removed in place');
 assert.ok(there(shared),'a tree root owns but others may change stays');
 assert.equal(result.steps.find(s=>s.step==='temp').kept['others can change it'],1);
});

test('the temporary folders: the person\'s own everywhere, and on a Linux server /tmp and /var/tmp too',t=>{
 const f=fixture(t),tmp=path.join(f.base,'srv-tmp'),varTmp=path.join(f.base,'srv-var-tmp');fs.mkdirSync(tmp);fs.mkdirSync(varTmp);
 assert.deepEqual(SYSTEM_TEMP_FOLDERS,['/tmp','/var/tmp']);
 assert.deepEqual(tempFolders({server:true,platform:'linux',tmpdir:f.tmp,systemTemp:[tmp,varTmp,tmp]}),[f.tmp,tmp,varTmp]);
 assert.deepEqual(tempFolders({server:false,platform:'linux',tmpdir:f.tmp,systemTemp:[tmp,varTmp]}),[f.tmp],'a desktop sweeps only the person\'s own');
 assert.deepEqual(tempFolders({server:true,platform:'win32',tmpdir:f.tmp,systemTemp:[tmp]}),[f.tmp]);
});

test('a temporary folder that holds the mission control, a home or the program is never swept',t=>{
 const f=fixture(t);
 // Marked as the test's own, so what stops the keeper here is its own refusal, not the test guard.
 for(const folder of [f.base,f.root])fs.writeFileSync(path.join(folder,TEST_TEMP_MARK),'');
 const stale=oldTree(path.join(f.base,'week-old'));
 const result=run(f,{tmpdir:f.base});
 assert.ok(there(stale),'the folder above the mission control is no temporary folder');
 assert.ok(there(f.root));assert.ok(there(f.home));
 assert.match(keeperLog(result),/was left alone: it holds Godspeed's own files or your home/);
 const inside=oldTree(path.join(f.root,'old-stuff'));
 run(f,{tmpdir:f.root});assert.ok(there(inside),'the mission control itself is never swept');
});

test('Godspeed\'s own leftovers: old rehearsal copies and update copies beyond the newest three go; the rest stays',t=>{
 const f=fixture(t);
 const rehearsals=path.join(f.root,'.godspeed','brief-rehearsals');
 const oldCopy=oldTree(path.join(rehearsals,'0b1c-old')),newCopy=oldTree(path.join(rehearsals,'9f2e-new'),2);
 const backups=path.join(f.root,'.godspeed','integrated-runtime','backups');
 const copy=name=>{file(path.join(backups,name,'backup.json'),40,'{}');file(path.join(backups,name,'data.bin'),40);return path.join(backups,name);};
 const copies=['20261101-010000-abcdef1','20261102-010000-abcdef2','20261103-010000-abcdef3','20261104-010000-abcdef4','20261105-010000-abcdef5'].map(copy);
 const partial=file(path.join(backups,'.partial-20261106-010000-abcdef6','x'),40),nightly=file(path.join(backups,'nightly-2026-11-01.tar'),40);
 const note=file(path.join(f.root,'notebook','Notes','old.md'),400),db=file(path.join(f.root,'.godspeed','state.db'),400),env=file(path.join(f.home,'.env'),400);
 const result=run(f);
 assert.ok(gone(oldCopy));assert.ok(there(newCopy));
 assert.deepEqual(copies.map(there),[false,false,true,true,true]);
 for(const p of [partial,nightly,note,db,env])assert.ok(there(p),p);
 assert.match(keeperLog(result),/morning brief rehearsal copies: freed .* in 1 copy[\s\S]*beyond the newest 3: freed .* in 2/);
});

// The Forge's disk-keeper.json as it ships (godspeed-forge, disk-keeper.json), its settings file moved into the fixture.
const forgeFile=settings=>({format:1,addon:'godspeed-forge',about:'The folders the Forge can make again.',
 account:{settings,key:'server.factory_user'},
 rebuildable:[
  {path:'~/.archon/workspaces/*/*/worktrees/*',older_than_days:3,what:'factory work copies: one folder per lap of the factory; the project\'s own clone (source), its logs and its state are not in this list',never_while:'a process has it as its working folder or has a file open in it, or a run of the factory is running, waiting or paused on it'},
  {path:'~/.archon/temp/*',older_than_days:3,what:'scratch folders the factory\'s tools make while they work'},
  {path:'~/factory-driver/candidates/*',older_than_days:1,what:'the temporary copy of a release candidate that the checks run in; the step removes it itself when the checks end'},
 ]});
const writeJson=(p,data)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(data));return p;};

test('add-on declared space: the Forge\'s own file empties only its account\'s old work copies, scratch and candidates',t=>{
 const f=fixture(t),forgeHome=path.join(f.base,'srv','godspeed-forge'),owner=fs.lstatSync(f.base).uid;
 const settings=writeJson(path.join(f.base,'etc','godspeed-forge','driver.json'),{server:{factory_user:'godspeed-forge'}});
 writeJson(path.join(f.sys,'godspeed-forge','disk-keeper.json'),forgeFile(settings));
 const accounts=new Map([['godspeed-forge',{name:'godspeed-forge',uid:owner,home:forgeHome}]]);
 const repo=path.join(forgeHome,'.archon','workspaces','owner','repo');
 const lap1=oldTree(path.join(repo,'worktrees','lap-1'),4),lap2=oldTree(path.join(repo,'worktrees','lap-2'),2),lap3=oldTree(path.join(repo,'worktrees','lap-3'),10);
 const source=oldTree(path.join(repo,'source'),60),logs=oldTree(path.join(repo,'logs'),60);
 const scratchOld=oldTree(path.join(forgeHome,'.archon','temp','scratch-1'),5),scratchNew=oldTree(path.join(forgeHome,'.archon','temp','scratch-2'),1);
 const candidate=oldTree(path.join(forgeHome,'factory-driver','candidates','c-1'),2);
 const someoneElse=oldTree(path.join(f.osHome,'.archon','workspaces','o','r','worktrees','w'),30);
 const result=run(f,{passwd:accounts,openPaths:openAt(path.join(lap3,'a.txt'))});
 assert.ok(gone(lap1),'a work copy past three days goes');assert.ok(there(lap2),'a younger one stays');
 assert.ok(there(lap3),'one a program has open stays, whatever never_while says');
 assert.ok(there(source)&&there(logs),'the project\'s own clone and its logs are not in the list');
 assert.ok(gone(scratchOld)&&there(scratchNew));assert.ok(gone(candidate),'a candidate copy past one day goes');
 assert.ok(there(someoneElse),'~/ is the Forge\'s account, never another account\'s home');
 const log=keeperLog(result);
 assert.match(log,/factory work copies \(godspeed-forge, ~\/\.archon\/workspaces\/\*\/\*\/worktrees\/\*\): freed .* in 1 entry/);
 assert.match(log,/the temporary copy of a release candidate that the checks run in \(godspeed-forge/);
 const declared=readDeclarations(f.root,{osHome:f.osHome,platform:'linux',uid:undefined,passwd:accounts,systemAddons:f.sys});
 assert.deepEqual(declared.problems,[]);
 assert.deepEqual(declared.folders.map(d=>[d.base,d.parts.join('/'),d.days,d.name]),[
  [path.join(forgeHome,'.archon','workspaces'),'*/*/worktrees/*',3,'factory work copies'],
  [path.join(forgeHome,'.archon','temp'),'*',3,'scratch folders the factory\'s tools make while they work'],
  [path.join(forgeHome,'factory-driver','candidates'),'*',1,'the temporary copy of a release candidate that the checks run in'],
 ]);
});

test('add-on declared space: ~/ is the keeper\'s own home without an account, or when the account\'s settings file is not there',t=>{
 const f=fixture(t);
 writeJson(path.join(f.osHome,'.godspeed','addons','cachey','disk-keeper.json'),{format:1,addon:'cachey',rebuildable:[{path:'~/.cache/cachey/*',older_than_days:2,what:'cachey\'s downloads'}]});
 writeJson(path.join(f.root,'.godspeed','addons','missing','disk-keeper.json'),{format:1,addon:'missing',account:{settings:path.join(f.base,'no','such.json'),key:'server.factory_user'},rebuildable:[{path:'~/.cache/missing/*',older_than_days:2}]});
 writeJson(path.join(f.root,'.godspeed','rebuildable','ghost.json'),{format:1,addon:'ghost',account:'nobody-here',rebuildable:[{path:'~/.cache/ghost/*',older_than_days:2}]});
 const cacheyOld=oldTree(path.join(f.osHome,'.cache','cachey','a'),3),cacheyNew=oldTree(path.join(f.osHome,'.cache','cachey','b'),1);
 const missingOld=oldTree(path.join(f.osHome,'.cache','missing','a'),3),ghost=oldTree(path.join(f.osHome,'.cache','ghost','a'),30);
 const log=keeperLog(run(f,{passwd:new Map()}));
 assert.ok(gone(cacheyOld)&&there(cacheyNew));assert.ok(gone(missingOld));
 assert.ok(there(ghost));assert.match(log,/ghost: ~\/\.cache\/ghost\/\* was left alone: there is no account nobody-here on this computer/);
});

test('add-on declared space: what a file may not reach, and files Godspeed cannot use',t=>{
 const f=fixture(t),addon=path.join(f.root,'.godspeed','addons','video');
 writeJson(path.join(addon,'disk-keeper.json'),{format:1,addon:'video',rebuildable:[{path:'cache/*',older_than_days:2,what:'the video add-on\'s renders'},{path:'*',older_than_days:1,what:'its own program'},{path:'../../../notebook/*',older_than_days:1}]});
 const render=oldTree(path.join(addon,'cache','render-1'),3),note=file(path.join(f.root,'notebook','Notes','n.md'),400),program=file(path.join(addon,'bin','video.mjs'),30);
 const stale=oldTree(path.join(f.base,'x','old'),30);
 const written=path.join(f.root,'.godspeed','rebuildable');
 for(const [name,body] of Object.entries({
  'sneaky.json':{format:1,addon:'sneaky',rebuildable:[{path:f.root.replace(/\\/g,'/')+'/notebook/*',older_than_days:1}]},
  'above.json':{format:1,addon:'above',rebuildable:[{path:f.base.replace(/\\/g,'/')+'/*',older_than_days:1}]},
  'relative.json':{format:1,addon:'relative',rebuildable:[{path:'cache/*',older_than_days:1}]},
  'no-age.json':{format:1,addon:'no-age',rebuildable:[{path:f.base.replace(/\\/g,'/')+'/x/*'}]},
  'escape.json':{format:1,addon:'escape',rebuildable:[{path:f.base.replace(/\\/g,'/')+'/x/../*',older_than_days:1}]},
  'no-star.json':{format:1,addon:'no-star',rebuildable:[{path:f.base.replace(/\\/g,'/')+'/x/old',older_than_days:1}]},
  'named.json':{format:1,addon:'someone-else',rebuildable:[{path:f.base.replace(/\\/g,'/')+'/x/*',older_than_days:1}]},
  'old-shape.json':{format:1,folders:[{path:f.base.replace(/\\/g,'/')+'/x',entries:'*',older_than_days:1}]},
  'Bad Name.json':{format:1,addon:'Bad Name',rebuildable:[{path:f.base.replace(/\\/g,'/')+'/x/*',older_than_days:1}]},
 }))writeJson(path.join(written,name),body);
 const result=run(f,{platform:process.platform==='win32'?'win32':'linux'});
 assert.ok(gone(render),'the add-on\'s own old render goes');assert.ok(there(note),'the notebook is never reached');assert.ok(there(stale),'nothing in x was ever allowed');
 assert.ok(there(program),'an add-on cannot declare its own folder\'s top');
 const log=keeperLog(result);
 assert.match(log,/video: \* needs a fixed folder and then a \*/);assert.match(log,/video: \.\.\/\.\.\/\.\.\/notebook\/\* has a part Godspeed cannot read/);
 assert.match(log,/sneaky: .*notebook was left alone: it is inside your mission control/);
 assert.match(log,/above: .* was left alone: it holds Godspeed's own files or your home/);
 assert.match(log,/relative: cache\/\* is not a full path/);assert.match(log,/no-age: .* has no age rule/);
 assert.match(log,/escape: .* has a part Godspeed cannot read/);assert.match(log,/no-star: .* needs a fixed folder and then a \*/);
 assert.match(log,/named: .* names the add-on "someone-else", not named/);assert.match(log,/old-shape: .* is not format 1 with a rebuildable list/);
 assert.doesNotMatch(log,/Bad Name/);
});

test('add-on declared space: a link in the declared folder is never followed',t=>{
 const f=fixture(t),work=path.join(f.base,'cache');fs.mkdirSync(work);
 writeJson(path.join(f.root,'.godspeed','rebuildable','cachey.json'),{format:1,addon:'cachey',rebuildable:[{path:work.replace(/\\/g,'/')+'/*/*',older_than_days:1}]});
 const precious=oldTree(path.join(f.base,'precious','keep'),30);
 try{fs.symlinkSync(path.join(f.base,'precious'),path.join(work,'link'),'junction');}catch{return t.skip('no links here');}
 run(f,{platform:process.platform==='win32'?'win32':'linux'});
 assert.ok(there(precious));
});

test('add-on declared space: a file others may change is not used, and only root cleans another account\'s home',linuxOnly,t=>{
 const f=fixture(t),uid=process.getuid();
 const open=writeJson(path.join(f.root,'.godspeed','rebuildable','open.json'),{format:1,addon:'open',rebuildable:[{path:f.base+'/x/*',older_than_days:1}]});
 fs.chmodSync(open,0o666);
 const x=oldTree(path.join(f.base,'x','old'),30);
 const otherHome=path.join(f.base,'other');
 writeJson(path.join(f.root,'.godspeed','rebuildable','other.json'),{format:1,addon:'other',account:'other-account',rebuildable:[{path:'~/work/*',older_than_days:1}]});
 const theirs=oldTree(path.join(otherHome,'work','w'),30);
 const accounts=new Map([['other-account',{name:'other-account',uid:uid+1,home:otherHome}]]);
 const log=keeperLog(run(f,{uid,passwd:accounts}));
 assert.ok(there(x));assert.match(log,/open: .* may be changed by other accounts, so it was not used/);
 if(uid!==0){assert.ok(there(theirs));assert.match(log,/other: ~\/work\/\* belongs to the account other-account, which only root may clean/);}
});

test('the accounts are read from /etc/passwd as Linux writes it',()=>{
 const p=path.join(os.tmpdir(),`passwd-${process.pid}`);
 fs.writeFileSync(p,'root:x:0:0:root:/root:/bin/bash\ngodspeed-forge:x:998:998::/var/lib/godspeed-forge:/usr/sbin/nologin\nbroken line\nnohome:x:5:5::/:/bin/sh\n');
 try{
  const accounts=readAccounts(p);
  assert.deepEqual([...accounts.keys()],['root','godspeed-forge']);
  assert.deepEqual(accounts.get('godspeed-forge'),{name:'godspeed-forge',uid:998,home:'/var/lib/godspeed-forge'});
 }finally{fs.rmSync(p,{force:true});}
 assert.equal(readAccounts(p).size,0,'no file, no accounts');
});

test('Docker and the package caches: only on a server, only while the disk is still 80% full, and only what Docker can make again',t=>{
 const f=fixture(t),bin=path.join(f.base,'bin');fs.mkdirSync(bin);
 const docker=path.join(bin,'docker');fs.writeFileSync(docker,'');fs.chmodSync(docker,0o755);
 const npm=oldTree(path.join(f.osHome,'.npm','_cacache'),0),bun=oldTree(path.join(f.osHome,'.bun','install','cache'),0);
 const calls=[],dockerRun=(program,args)=>{calls.push([program,...args]);return {status:0,stdout:'Deleted build cache objects:\nabc\nTotal:\t1.5GB\n'};};
 run(f,{server:false,percent:()=>95,env:{PATH:bin},run:dockerRun});
 assert.deepEqual(calls,[],'a desktop never runs Docker');assert.ok(there(npm)&&there(bun),'nor clears the package caches');
 run(f,{server:true,percent:()=>70,env:{PATH:bin},run:dockerRun});
 assert.deepEqual(calls,[],'a server below 80% does not either');assert.ok(there(npm));
 const result=run(f,{server:true,percent:()=>90,env:{PATH:bin},run:dockerRun});
 assert.deepEqual(calls,[[docker,'builder','prune','-f','--filter','until=168h'],[docker,'image','prune','-f']],'the build cache older than a week and unnamed images, never a volume, a container or a named image');
 assert.ok(gone(npm)&&gone(bun),'the package caches go at 80%');
 assert.match(keeperLog(result),/docker builder prune: Total:\s+1\.5GB/);
 calls.length=0;
 const none=run(f,{server:true,percent:()=>90,env:{PATH:path.join(f.base,'nothing')},run:dockerRun});
 assert.deepEqual(calls,[]);assert.match(keeperLog(none),/no Docker on this computer/);
 const npmAgain=oldTree(path.join(f.osHome,'.npm','_cacache'),0);
 const unknown=run(f,{server:true,percent:()=>{throw Error('statfs');},env:{PATH:bin},run:dockerRun});
 assert.deepEqual(calls,[],'a disk that cannot be measured is no reason to empty Docker');assert.ok(there(npmAgain),'nor the caches');
 assert.match(keeperLog(unknown),/the disk could not be measured, so Docker were left alone/);
});

test('a server whose disk falls below 80% after the first steps leaves Docker alone',t=>{
 const f=fixture(t),bin=path.join(f.base,'bin');fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'docker'),'');
 oldTree(path.join(f.tmp,'big'));
 let reading=86;const calls=[];
 const result=run(f,{server:true,percent:()=>{const r=reading;reading=78;return r;},env:{PATH:bin},run:(...a)=>{calls.push(a);return {status:0};}});
 assert.deepEqual(calls,[]);assert.equal(result.before,86);assert.equal(result.after,78);
 assert.deepEqual(result.steps.map(s=>s.step),['temp','own','addons']);
});

test('what takes the space is measured once per place and named by what it is',t=>{
 const f=fixture(t);
 file(path.join(f.root,'notebook','big.bin'),1,'x'.repeat(5000));file(path.join(f.home,'sessions','s.json'),1,'x'.repeat(3000));
 file(path.join(f.home,'scenario-big-1','blob'),1,'x'.repeat(9000));file(path.join(f.tmp,'young','y'),1,'x'.repeat(100));
 const declared=[{base:path.join(f.base,'forge'),parts:['worktrees','*'],name:'the Forge\'s work copies of your projects'}];
 file(path.join(f.base,'forge','worktrees','w','blob'),1,'x'.repeat(7000));file(path.join(f.base,'forge','source','clone'),1,'x'.repeat(8000));
 const top=biggestPlaces(spacePlaces({root:f.root,home:f.home,server:false,tmpdir:f.tmp,declared}));
 assert.deepEqual(top.map(p=>[p.what,p.bytes]),[['the scenario-big-1 folder of your assistant',9000],['the Forge\'s work copies of your projects',7000],['your notebook',5000]]);
});

test('the notice says what was freed, what holds the space and the one decision, never homework',()=>{
 const places=[{what:'the Forge\'s work copies of your projects',bytes:103*1024**3},{what:'Docker\'s programs and their data',bytes:49*1024**3},{what:'your notebook',bytes:2*1024**3}];
 const {text,facts,about}=diskNotice({percent:88,freed:92*1024**3,places,used:390*1024**3});
 assert.match(text,/^Your server's disk is 88% full\./);
 assert.match(text,/already removed 92 GB of old temporary files/);
 assert.match(text,/the Forge's work copies of your projects \(103 GB\), Docker's programs and their data \(49 GB\) and your notebook \(2\.0 GB\)/);
 assert.match(text,/a bigger disk for this server/);assert.match(text,/in a week/);
 assert.doesNotMatch(text,/remove what you no longer need|make room|delete|clean up/i,'nothing for the person to clear out');
 assert.doesNotMatch(text,/—/,'no em dash');
 assert.equal(about,'your server\'s disk');assert.ok(facts.length>=4);
 assert.match(diskNotice({percent:90,freed:0,places:[],used:100}).text,/right now none are left to remove/);
 assert.match(diskNotice({percent:90,freed:0,places:[{what:'your notebook',bytes:10}],used:1000}).text,/outside Godspeed/);
});

test('the keeper\'s record adds up what this week freed',()=>{
 let record=readKeeperRecord(path.join(os.tmpdir(),'no-such-godspeed-'+process.pid));
 assert.deepEqual(record,{runs:[]});
 record=rememberRun(record,{at:new Date(NOW-9*DAY).toISOString(),freed:5,before:90,after:88},'night');
 record=rememberRun(record,{at:new Date(NOW-2*DAY).toISOString(),freed:7,before:90,after:88},'night');
 record=rememberRun(record,{at:new Date(NOW).toISOString(),freed:11,before:88,after:86},'check');
 assert.equal(freedSince(record,NOW-7*DAY),18);
 assert.equal(KEEP_BELOW,80);
});

test('under a test the keeper sweeps only a temporary folder the test made and marked, never this computer\'s own',t=>{
 const f=fixture(t),unmarked=path.join(f.base,'unmarked');fs.mkdirSync(unmarked);
 const mine=oldTree(path.join(f.tmp,'week-old')),theirs=oldTree(path.join(unmarked,'week-old'));
 assert.ok(underTest(),'this file runs as a test');
 assert.ok(underTest({NODE_TEST_CONTEXT:'child-v8'},[])&&underTest({GODSPEED_TEST_RUN_DIR:'/x'},[])&&underTest({},['node','/x/disk-keeper.test.mjs']));
 assert.ok(!underTest({},['node','/srv/kit/notebook/scripts/nightly-cleanup.mjs']),'the nightly routine itself is no test');
 // Each call below could not remove a thing even if the refusal failed: at a time before every file
 // here was written, nothing is a week old.
 const safe={now:0};
 assert.throws(()=>run(f,{...safe,tmpdir:unmarked}),/only temporary folders the test made and marked with \.godspeed-test-temp, and it was given .*unmarked/);
 assert.throws(()=>run(f,{...safe,server:true,systemTemp:[unmarked]}),/unmarked/,'a server\'s /tmp stands-in too');
 assert.throws(()=>keepDisk({root:f.root,home:f.home,kit:f.kit,osHome:f.osHome,systemAddons:f.sys,passwd:new Map(),platform:'linux',openPaths:()=>null,env:{PATH:''},percent:()=>50,...safe}),
  /only temporary folders the test made/,'this computer\'s own temporary folder, left at its default');
 assert.ok(there(theirs)&&there(mine),'nothing ran at all');
 // Not even the steps that do not sweep a temporary folder.
 const rehearsal=oldTree(path.join(f.root,'.godspeed','brief-rehearsals','old'));
 assert.throws(()=>run(f,{tmpdir:unmarked}));assert.ok(there(rehearsal));
 run(f);assert.ok(gone(mine),'the marked folder is swept');assert.ok(there(path.join(f.tmp,TEST_TEMP_MARK)),'and keeps its mark');
});

test('the server around the container: its keeper\'s figures count while they are fresh',t=>{
 const f=fixture(t),file=path.join(f.root,'.godspeed','host-disk.json');fs.mkdirSync(path.dirname(file),{recursive:true});
 const write=data=>fs.writeFileSync(file,JSON.stringify(data));
 assert.equal(readHostDisk(f.root,NOW),null,'none written');
 write({format:1,at:new Date(NOW-3600000).toISOString(),percent:91,freed_week:4096,places:[{what:'the programs Docker keeps on this server',bytes:2.5e9},{what:'',bytes:9},{what:'x',bytes:-1},{bytes:7}]});
 assert.deepEqual(readHostDisk(f.root,NOW),{at:new Date(NOW-3600000).toISOString(),percent:91,freed:4096,places:[{path:null,what:'the programs Docker keeps on this server',bytes:2.5e9}]});
 write({format:1,at:new Date(NOW-40*3600000).toISOString(),percent:91,freed_week:0,places:[]});
 assert.equal(readHostDisk(f.root,NOW),null,'a day and a half old: the keeper there may have stopped');
 write({format:1,at:new Date(NOW+2*3600000).toISOString(),percent:91});
 assert.equal(readHostDisk(f.root,NOW),null,'from the future');
 write({format:2,at:new Date(NOW).toISOString(),percent:91});assert.equal(readHostDisk(f.root,NOW),null,'a shape it does not know');
 write({format:1,at:new Date(NOW).toISOString(),percent:'91',freed_week:'lots'});
 assert.deepEqual(readHostDisk(f.root,NOW),{at:new Date(NOW).toISOString(),percent:null,freed:0,places:[]});
 fs.writeFileSync(file,'{not json');assert.equal(readHostDisk(f.root,NOW),null);
});

// THE THREE TIMES (9 December 2026). A file `tar x` makes keeps its old modification time but has a
// new change time; one that was only read has a new access time. Neither is old.
test('temporary files: an entry changed or read lately stays even when its modification time is old; one with all three old goes',t=>{
 const f=fixture(t);
 // utimes sets access and modification time; the change time is the real clock, as after tar x.
 const extracted=oldTree(path.join(f.tmp,'extracted.tar'),TEMP_DAYS+3);
 const all=run(f,{now:Date.now(),times:newestOf});
 assert.ok(there(extracted),'a tree whose change time is new stays');
 assert.equal(all.steps.find(s=>s.step==='temp').kept['written recently'],1);
 // Only the access time is new.
 const read=oldTree(path.join(f.tmp,'read-lately'),TEMP_DAYS+3);
 const at=(p,atime,mtime)=>fs.utimesSync(p,atime,mtime);
 // the clock is NOW; the change time is stood in for, so only the access time can keep it
 const times=s=>[s.atimeMs,s.mtimeMs,NOW-30*DAY];
 for(const p of [read,path.join(read,'a.txt')])at(p,old(1),old(TEMP_DAYS+3));
 run(f,{times});
 assert.ok(there(read),'a tree that was read lately stays');
 // All three 8 days old: the change time is a stand-in too, as it cannot be set.
 const stale=oldTree(path.join(f.tmp,'all-old'),8),staleFile=file(path.join(f.tmp,'all-old.txt'),8);
 run(f,{times:s=>[s.atimeMs,s.mtimeMs,NOW-8*DAY]});
 assert.ok(gone(stale)&&gone(staleFile),'old in all three, so it goes');
});

test('temporary files: only the access time of its folders being new does not keep an entry, as the keeper own listing sets it',t=>{
 const f=fixture(t),tree=oldTree(path.join(f.tmp,'listed-only'),TEMP_DAYS+3);
 const walk=p=>[p,...(fs.statSync(p).isDirectory()?fs.readdirSync(p).flatMap(n=>walk(path.join(p,n))):[])];
 for(const p of walk(tree))if(fs.statSync(p).isDirectory())fs.utimesSync(p,old(1),old(TEMP_DAYS+3));
 run(f,{times:s=>newestOf(Object.create(s,{ctimeMs:{value:NOW-30*DAY}}))});
 assert.ok(gone(tree),'old but for the access time of its folders, so it goes');
});

test('temporary files: /var/tmp keeps an entry 30 days, /tmp a week',t=>{
 const f=fixture(t);
 const varTmp=path.join(f.base,'var','tmp');fs.mkdirSync(varTmp,{recursive:true});fs.writeFileSync(path.join(varTmp,TEST_TEMP_MARK),'');
 const real=fs.realpathSync(varTmp);
 const tenDays=oldTree(path.join(real,'ten-days'),10),thirtyOne=oldTree(path.join(real,'thirty-one'),VAR_TMP_DAYS+1);
 const tmpTen=oldTree(path.join(f.tmp,'ten-days'),10);
 const result=run(f,{server:true,systemTemp:[real]});
 assert.ok(there(tenDays),'a 10-day-old /var/tmp entry stays');
 assert.ok(gone(thirtyOne),'one older than 30 days goes');
 assert.ok(gone(tmpTen),'the same age in /tmp goes');
 assert.equal(result.steps.find(s=>s.step==='temp').entries,2);
});
