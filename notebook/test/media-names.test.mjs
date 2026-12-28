import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {createService} from '../server/main.mjs';
import {mediaObjectName,mediaFileName} from '../core/media-names.mjs';
import {MediaSync} from '../core/sync/media.mjs';
import {Review} from '../core/review.mjs';
import {Store} from '../core/records/store.mjs';

for(const key of Object.keys(process.env))if(/^(GODSPEED_|HERMES_)/.test(key))delete process.env[key];
const sha=value=>createHash('sha256').update(value).digest('hex');
async function start(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gm-'));const mediaRoot=path.join(root,'m');
 process.env.GODSPEED_ASSISTANT_CONFIG=path.join(root,'no-assistant.json');
 const service=await createService({root,mediaRoot,port:0}),base='http://127.0.0.1:'+service.address.port;
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
 const upload=async(name,text)=>{const form=new FormData();form.set('file',new Blob([text],{type:'text/plain'}),name);form.set('path','chat/22222222-2222-4222-8222-222222222222/'+name);const r=await fetch(base+'/api/media/upload',{method:'POST',body:form});return {status:r.status,data:await r.json()};};
 return {root,mediaRoot,service,base,upload};
}

test('media names: one short sanitized name for every stored file',()=>{
 const digest='a'.repeat(64);
 for(const original of ['Ärztebrief.txt','notes..v2.txt','chat/x/'+'A'.repeat(140)+'.txt','.hidden','../../etc/passwd','Straße und Größe.pdf','---','']){
  const name=mediaObjectName(digest,original);
  assert.match(name,/^a{64}-[a-zA-Z0-9][a-zA-Z0-9_.-]*$/,original);assert.ok(name.length<=64+1+60,original);assert.ok(!name.includes('..'),original);
  assert.equal(mediaFileName(name),name);
 }
 assert.equal(mediaObjectName(digest,'Ärztebrief.txt'),digest+'-Aerztebrief.txt');
 assert.match(mediaObjectName(digest,'B'.repeat(200)+'.jpeg'),/\.jpeg$/);
 // Names written before 6 October 2026 (up to 64+1+181 characters) are still read.
 assert.equal(mediaFileName(digest+'-'+'A'.repeat(126)+'.txt'),digest+'-'+'A'.repeat(126)+'.txt');
 for(const bad of ['../x','a/b','a\\b','.','..','',null,'x'.repeat(300)])assert.throws(()=>mediaFileName(bad));
});

test('uploads with German, doubled-dot and long names save and read back, and the server keeps running',async t=>{
 const {base,upload}=await start(t);
 for(const name of ['Ärztebrief.txt','notes..v2.txt','A'.repeat(130)+'.txt']){
  const saved=await upload(name,'hello '+name);assert.equal(saved.status,200,name+': '+JSON.stringify(saved.data));
  const r=await fetch(base+'/api/media/file/'+encodeURIComponent(saved.data.data.path));assert.equal(r.status,200,name);assert.equal(await r.text(),'hello '+name);
 }
 assert.equal((await fetch(base+'/health')).status,200);
});

test('an old long name, a missing file and a missing blob answer 404 instead of stopping the server',async t=>{
 const {base,mediaRoot}=await start(t);
 const data='hello',name='A'.repeat(126)+'.txt',original='chat/22222222-2222-4222-8222-222222222222/'+name,file=sha(data)+'-'+name;
 fs.writeFileSync(path.join(mediaRoot,sha(original)+'.mapping.json'),JSON.stringify({path:original,file,sha256:sha(data),size:data.length,contentType:'text/plain'}));
 let r=await fetch(base+'/api/media/file/'+encodeURIComponent(original));assert.equal(r.status,404);await r.text();
 // The same old name with its file present is read.
 fs.writeFileSync(path.join(mediaRoot,file),data);
 r=await fetch(base+'/api/media/file/'+encodeURIComponent(original));assert.equal(r.status,200);assert.equal(await r.text(),data);
 const blob=sha('x')+'-photo.jpg';
 fs.writeFileSync(path.join(mediaRoot,sha('chat/x/photo.jpg')+'.mapping.json'),JSON.stringify({path:'chat/x/photo.jpg',file:blob,sha256:sha('x'),size:1,contentType:'image/jpeg'}));
 r=await fetch(base+'/api/media/blob/'+encodeURIComponent(blob));assert.equal(r.status,404);await r.text();
 r=await fetch(base+'/api/media/file/'+encodeURIComponent('chat/never-uploaded.png'));assert.equal(r.status,404);await r.text();
 assert.equal((await fetch(base+'/health')).status,200);
});

test('a file-system failure is logged, and the browser gets a plain message without server paths',async t=>{
 const {base,root}=await start(t);const logged=[],error=console.error;console.error=(...args)=>logged.push(args.join(' '));t.after(()=>{console.error=error;});
 const r=await fetch(base+'/api/conflicts/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'00000000-0000-4000-8000-000000000000',choice:'current'})});
 const text=await r.text();assert.equal(r.status,400);
 for(const secret of [root,root.replaceAll('\\','/'),root.replaceAll('\\','\\\\'),'ENOENT'])assert.ok(!text.includes(secret),text);
 assert.ok(logged.some(line=>line.includes('ENOENT')||line.includes('no such file')),logged.join('\n'));
 // An ordinary refusal still reads as written.
 const plain=await fetch(base+'/api/restore-copy',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({backup_id:'x'})});
 assert.equal((await plain.json()).error,'Choose one saved backup');
});

// One picture as the media folder keeps it: its mapping, and its bytes unless they are lost.
function keep(folder,name,{file,lost=false,bytes='the bytes of '+name}={}){
 const digest=sha(bytes),mapping={path:'chat/22222222-2222-4222-8222-222222222222/'+name,file:file?.(digest)||digest+'-'+name,sha256:digest,size:bytes.length,contentType:'image/png'};
 fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,sha(mapping.path)+'.mapping.json'),JSON.stringify(mapping));
 if(!lost)fs.writeFileSync(path.join(folder,mapping.file),bytes);
 return mapping;
}
const has=(folder,mapping)=>fs.existsSync(path.join(folder,mapping.file))&&sha(fs.readFileSync(path.join(folder,mapping.file)))===mapping.sha256;

test('one picture that cannot be copied is named, and every other one still travels both ways',async t=>{
 const side=async device=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'gm-')),media=path.join(root,'m'),service=await createService({root,mediaRoot:media,device,port:0});t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});return {media,service,base:'http://127.0.0.1:'+service.address.port};};
 const vps=await side('vps'),local=await side('local');
 const post=(route,body)=>fetch(vps.base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());
 await local.service.mediaSync.pair(vps.base,(await post('/api/pair/create',{})).code);
 // Eight good ones on each side, so some come after every bad one whatever the order of the folder.
 const down=Array.from({length:8},(_,i)=>keep(vps.media,'server-'+i+'.png')),up=Array.from({length:8},(_,i)=>keep(local.media,'here-'+i+'.png'));
 // A name from before 6 October 2026, longer than the record rule allows.
 const long=digest=>digest+'-'+'a'.repeat(116)+'.png',longDown=keep(vps.media,'long-there.png',{file:long}),longUp=keep(local.media,'long-here.png',{file:long});
 const lostThere=keep(vps.media,'lost-there.png',{lost:true}),lostHere=keep(local.media,'lost-here.png',{lost:true});
 const changed=keep(vps.media,'changed.png');fs.writeFileSync(path.join(local.media,changed.file),'not the same any more');
 const badName=keep(vps.media,'bad-name.png',{file:()=>'../outside.png',lost:true});
 for(const round of [1,2]){
  const status=await local.service.mediaSync.reconcile();
  assert.ok([...down,longDown].every(m=>has(local.media,m)),'round '+round+': everything the server has came here');
  assert.ok([...up,longUp].every(m=>has(vps.media,m)),'round '+round+': everything this computer has went there');
  assert.equal(status.state,'pending');
  assert.deepEqual(status.failed.map(f=>f.path).sort(),[lostThere,lostHere,changed,badName].map(m=>m.path).sort());
  assert.match(status.error,/^4 pictures or files could not be copied: /);
  for(const words of ['lost-there.png (it is missing on the server)','lost-here.png (it is missing on this computer)','changed.png (the file on this computer does not match its record','bad-name.png (its stored name cannot be used)'])assert.ok(status.error.includes(words),words+' in: '+status.error);
  assert.ok(!status.error.includes('22222222'),'the sentence names the file, not the folders it is kept in');
 }
 assert.ok(!fs.existsSync(path.join(local.media,'..','outside.png')));
 // Once they are put right, the next round copies them and the sentence is gone.
 for(const m of [lostThere,lostHere])fs.writeFileSync(path.join(m===lostHere?local.media:vps.media,m.file),'the bytes of '+m.path.split('/').pop());
 fs.rmSync(path.join(local.media,changed.file));fs.rmSync(path.join(vps.media,sha(badName.path)+'.mapping.json'));
 const mended=await local.service.mediaSync.reconcile();
 assert.equal(mended.state,'synced',JSON.stringify(mended));assert.equal(mended.error,undefined);assert.equal(mended.failed,undefined);
 assert.ok(has(local.media,lostThere)&&has(vps.media,lostHere)&&has(local.media,changed));
});

test('a lost connection or a refused sign-in ends the media round at once',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gm-')),store=new Store(root),media=path.join(root,'m'),there=path.join(root,'there');fs.mkdirSync(media);
 const mappings=['one.png','two.png','three.png'].map(name=>keep(there,name));let answer,asked=0;
 const server=http.createServer((req,res)=>{if(req.url==='/api/media/manifest')return res.end(JSON.stringify({data:mappings}));asked++;answer(req,res);});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 t.after(()=>{server.closeAllConnections();server.close();fs.rmSync(root,{recursive:true,force:true});});
 fs.writeFileSync(path.join(store.state,'pair.json'),JSON.stringify({origin:'http://127.0.0.1:'+server.address().port,key:'k',offline:'all'}));
 const round=async what=>{answer=what;asked=0;return new MediaSync(store,media).reconcile();};
 const status=code=>(req,res)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end('{}');};
 for(const [name,what,words] of [['cut before the answer',(req,res)=>res.destroy(),/connection to your server/],['cut in the middle of the file',(req,res)=>{res.writeHead(200,{'Content-Length':'1000'});res.write('part');setTimeout(()=>res.destroy(),50);},/connection to your server/],['signed out',status(401),/Pair it again/],['refused',status(403),/Pair it again/],['server down behind its door',status(503),/HTTP 503/]]){
  const result=await round(what);assert.equal(asked,1,name+': nothing more was asked for');assert.equal(result.state,'pending',name);assert.match(result.error,words,name);assert.equal(result.failed,undefined,name);
 }
 const each=await round(status(500));assert.equal(asked,3,'a fault with one file goes on to the next');assert.equal(each.failed.length,3);
});

test('both versions of a picture with an old long name can be kept',async t=>{
 const {service,mediaRoot}=await start(t),long=digest=>digest+'-'+'a'.repeat(116)+'.png';
 const local=keep(mediaRoot,'photo.png',{file:long}),newer='a newer picture',remote={...local,file:long(sha(newer)),sha256:sha(newer),size:newer.length};
 fs.writeFileSync(path.join(mediaRoot,remote.file),newer);
 new Review(service.domains).apply(service.store.save('review_queue',{suggestion_type:'media_conflict',title:'Keep both',payload:{local,remote},status:'pending_review'}));
 assert.equal(JSON.parse(fs.readFileSync(path.join(mediaRoot,sha(local.path)+'.mapping.json'),'utf8')).sha256,sha(newer));
});
