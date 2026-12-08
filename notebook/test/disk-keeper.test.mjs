import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';import {spawn,spawnSync} from 'node:child_process';
import {keepDisk,keeperLog,linuxOpenPaths,readDeclarations,diskNotice,spacePlaces,biggestPlaces,freedSince,rememberRun,readKeeperRecord,KEEP_BELOW,TEMP_DAYS} from '../core/disk-keeper.mjs';

// THE DISK KEEPER (8 December 2026) on throwaway folders: a made-up temporary folder, mission
// control, assistant home and add-on. The disk's reading, the running programs and Docker are
// stand-ins, so nothing here ever looks at this computer's own temporary folder, processes or Docker.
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
 const dirs={base,root:path.join(base,'godspeed'),home:path.join(base,'hermes'),tmp:path.join(base,'tmp'),osHome:path.join(base,'person'),kit:path.join(base,'kit')};
 for(const d of Object.values(dirs))fs.mkdirSync(d,{recursive:true});
 return Object.fromEntries(Object.entries(dirs).map(([k,v])=>[k,fs.realpathSync(v)]));
}
// One run on the fixture. Defaults: a desktop, no program has anything open, the disk at 50%.
const run=(f,over={})=>keepDisk({root:f.root,home:f.home,kit:f.kit,tmpdir:f.tmp,osHome:f.osHome,now:NOW,platform:'linux',uid:undefined,openPaths:()=>new Set(),env:{PATH:''},percent:()=>50,run:()=>{throw Error('Docker must not run here');},...over});
// The paths a program has open, with every folder above each, as linuxOpenPaths answers.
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
 run(f,{uid:0,server:true});
 assert.ok(gone(theirs),'root on a server clears it too');
});

test('a temporary folder that holds the mission control, a home or the program is never swept',t=>{
 const f=fixture(t);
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

test('add-on declared space: only entries of the declared folder that match, past the add-on\'s own age rule',t=>{
 const f=fixture(t),work=path.join(f.base,'forge','.archon','workspaces');
 fs.mkdirSync(path.join(f.root,'.godspeed','rebuildable'),{recursive:true});
 fs.writeFileSync(path.join(f.root,'.godspeed','rebuildable','forge.json'),JSON.stringify({format:1,folders:[{path:work,entries:'*/*/worktrees/*',older_than_days:5,what:'the Forge\'s work copies of your projects'}]}));
 const oldWorktree=oldTree(path.join(work,'owner','repo','worktrees','pr-1'),6),youngWorktree=oldTree(path.join(work,'owner','repo','worktrees','pr-2'),4);
 const source=oldTree(path.join(work,'owner','repo','source'),60),outside=oldTree(path.join(f.base,'forge','.archon','config'),60);
 const result=run(f);
 assert.ok(gone(oldWorktree),'a work copy past five days goes');assert.ok(there(youngWorktree),'a younger one stays');
 assert.ok(there(source),'what does not match the entries stays');assert.ok(there(outside),'nothing outside the declared folder is touched');
 assert.match(keeperLog(result),/the Forge's work copies of your projects \(forge\): freed .* in 1 entry/);
});

test('add-on declared space: a shipped declaration reads paths from its own folder and may not reach the mission control',t=>{
 const f=fixture(t),addon=path.join(f.root,'.godspeed','addons','video');
 fs.mkdirSync(addon,{recursive:true});
 fs.writeFileSync(path.join(addon,'rebuildable.json'),JSON.stringify({format:1,folders:[{path:'cache',older_than_days:2,what:'the video add-on\'s renders'},{path:'../../../notebook',older_than_days:1,what:'a mistake'},{path:'.',older_than_days:1,what:'its own program'}]}));
 const render=oldTree(path.join(addon,'cache','render-1'),3),note=file(path.join(f.root,'notebook','Notes','n.md'),400),program=file(path.join(addon,'bin','video.mjs'),30);
 fs.mkdirSync(path.join(f.root,'.godspeed','rebuildable'),{recursive:true});
 for(const [name,body] of Object.entries({
  'root.json':{format:1,folders:[{path:path.parse(f.base).root,older_than_days:1}]},
  'above.json':{format:1,folders:[{path:f.base,older_than_days:1}]},
  'relative.json':{format:1,folders:[{path:'cache',older_than_days:1}]},
  'no-age.json':{format:1,folders:[{path:path.join(f.base,'x')}]},
  'escape.json':{format:1,folders:[{path:path.join(f.base,'x'),entries:'../*',older_than_days:1}]},
  'Bad Name.json':{format:1,folders:[{path:path.join(f.base,'x'),older_than_days:1}]},
 }))fs.writeFileSync(path.join(f.root,'.godspeed','rebuildable',name),JSON.stringify(body));
 const stale=oldTree(path.join(f.base,'x','old'),30);
 const result=run(f);
 assert.ok(gone(render),'the add-on\'s own old render goes');assert.ok(there(note),'the notebook is never reached');assert.ok(there(stale));
 const log=keeperLog(result);
 assert.match(log,/video: .*notebook was left alone: it is inside your mission control/);
 assert.ok(there(program),'an add-on cannot declare its own program folder');assert.match(log,/video: .*video was left alone: it is inside your mission control/);
 assert.match(log,/root: .* was left alone: it is the top of a disk/);
 assert.match(log,/above: .* was left alone: it holds Godspeed's own files or your home/);
 assert.match(log,/relative: cache is not a full path/);assert.match(log,/no-age: .* has no age rule/);assert.match(log,/escape: .* has entries Godspeed cannot read/);
 assert.equal(readDeclarations(f.root).folders.filter(d=>d.addon==='Bad Name').length,0);
});

test('add-on declared space: a link in the declared folder is never followed',t=>{
 const f=fixture(t),work=path.join(f.base,'cache');fs.mkdirSync(work);
 fs.mkdirSync(path.join(f.root,'.godspeed','rebuildable'),{recursive:true});
 fs.writeFileSync(path.join(f.root,'.godspeed','rebuildable','cachey.json'),JSON.stringify({format:1,folders:[{path:work,entries:'*/*',older_than_days:1}]}));
 const precious=oldTree(path.join(f.base,'precious','keep'),30);
 try{fs.symlinkSync(path.join(f.base,'precious'),path.join(work,'link'),'junction');}catch{return t.skip('no links here');}
 run(f);
 assert.ok(there(precious));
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
 const declared=[{path:path.join(f.base,'forge'),what:'the Forge\'s work copies of your projects'}];file(path.join(f.base,'forge','w'),1,'x'.repeat(7000));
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
