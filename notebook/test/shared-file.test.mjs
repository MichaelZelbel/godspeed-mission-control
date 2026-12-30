import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {randomBytes, createHash} from 'node:crypto';
import {createService} from '../server/main.mjs';

for(const key of Object.keys(process.env))if(/^(GODSPEED_|HERMES_)/.test(key))delete process.env[key];

function request(port,route,{method='GET',host,headers={}}={}){
  return new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port,path:route,method,headers:{...(host?{Host:host}:{}),...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));});
    req.on('error',reject);req.end();
  });
}
const sha=data=>createHash('sha256').update(data).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const fingerprint=value=>createHash('sha256').update(value).digest('hex');
const iso=ms=>new Date(Date.now()+ms).toISOString();
const DAY=86400000;

async function start(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-shared-file-')),files=path.join(root,'out');fs.mkdirSync(files);
  process.env.GODSPEED_ASSISTANT_CONFIG=path.join(root,'no-assistant.json');
  const logged=[],was=console.error;console.error=(...args)=>logged.push(args.join(' '));
  const service=await createService({root,port:0,webPort:0,localPort:0}).finally(()=>{console.error=was;});
  t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
  const shares=(id,list)=>{const dir=path.join(root,'.godspeed','addons',id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'shares.json'),typeof list==='string'?list:JSON.stringify({shares:list}));};
  const put=(name,data)=>{const file=path.join(files,name);fs.writeFileSync(file,data);return file;};
  const offer=(file,data,extra={})=>{const secret=token();return {secret,entry:{token_sha256:fingerprint(secret),path:file,name:path.basename(file),sha256:sha(data),expires_at:iso(DAY),...extra}};};
  return {root,service,web:service.webAddress.port,local:service.localAddress.port,shares,put,offer,logged};
}
const FOREIGN='files.example.org';

test('a file offered by an add-on downloads without a sign-in, on both doors, with its own name',async t=>{
  const s=await start(t),data=Buffer.from('the monthly package, 0123456789'),file=s.put('package ü.zip',data),a=s.offer(file,data);
  s.shares('books',[a.entry]);
  const web=await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN});
  assert.equal(web.status,200);assert.deepEqual(web.body,data);
  assert.equal(web.headers['content-type'],'application/zip');
  assert.match(web.headers['content-disposition'],/^attachment; filename="package _\.zip"; filename\*=UTF-8''package%20%C3%BC\.zip$/);
  assert.equal(web.headers['cache-control'],'no-store');assert.equal(web.headers['x-content-type-options'],'nosniff');
  assert.match(web.headers['x-robots-tag'],/noindex/);assert.equal(web.headers['referrer-policy'],'no-referrer');
  assert.equal(web.headers['accept-ranges'],'bytes');
  const local=await request(s.local,'/shared-file/'+a.secret,{host:'127.0.0.1:'+s.local});
  assert.equal(local.status,200);assert.deepEqual(local.body,data);
  assert.equal((await request(s.local,'/shared-file/'+a.secret,{host:'rebind.example'})).status,403,'a foreign host name on the local door stays refused');
  const head=await request(s.web,'/shared-file/'+a.secret,{method:'HEAD',host:FOREIGN});
  assert.equal(head.status,200);assert.equal(head.headers['content-length'],String(data.length));assert.equal(head.body.length,0);
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{method:'POST',host:FOREIGN})).status,405);
  // the content type is a zip or a pdf by name, anything else is plain bytes
  const pdf=s.put('a.pdf',data),b=s.offer(pdf,data),other=s.put('a.html',data),c=s.offer(other,data);
  s.shares('books',[a.entry,b.entry,c.entry]);
  assert.equal((await request(s.web,'/shared-file/'+b.secret,{host:FOREIGN})).headers['content-type'],'application/pdf');
  assert.equal((await request(s.web,'/shared-file/'+c.secret,{host:FOREIGN})).headers['content-type'],'application/octet-stream');
  // the token and the path are never in a log
  const text=s.logged.join('\n');assert.ok(!text.includes(a.secret)&&!text.includes(file));
});

test('a byte range works, odd ranges do no harm',async t=>{
  const s=await start(t),data=Buffer.from('0123456789abcdefghij'),a=s.offer(s.put('r.bin',data),data);s.shares('x',[a.entry]);
  const get=(range,method='GET')=>request(s.web,'/shared-file/'+a.secret,{host:FOREIGN,method,headers:{Range:range}});
  let r=await get('bytes=5-9');assert.equal(r.status,206);assert.equal(r.body.toString(),'56789');assert.equal(r.headers['content-range'],'bytes 5-9/20');
  r=await get('bytes=15-');assert.equal(r.body.toString(),'fghij');
  r=await get('bytes=-3');assert.equal(r.body.toString(),'hij');
  r=await get('bytes=0-99999999999999999999999');assert.equal(r.status,206);assert.equal(r.body.length,20);
  r=await get('bytes=99999999999999999999999-');assert.equal(r.status,416);
  r=await get('bytes=20-30');assert.equal(r.status,416);
  r=await get('bytes=0-1,5-6');assert.equal(r.status,200);assert.equal(r.body.length,20);
  r=await get('bytes=9-2');assert.equal(r.status,200);
  r=await get('bytes=5-9','HEAD');assert.equal(r.status,206);assert.equal(r.body.length,0);
});

test('every refusal is the same plain 404',async t=>{
  const s=await start(t),data=Buffer.from('content'),mk=(name,extra)=>{const a=s.offer(s.put(name,data),data,extra);return a;};
  const good=mk('good.bin'),ended=mk('ended.bin',{expires_at:iso(-1000)}),far=mk('far.bin',{expires_at:iso(91*DAY)}),
    nodate=mk('nodate.bin',{expires_at:'tomorrow'}),missing=mk('missing.bin'),changed=mk('changed.bin'),badhash=mk('badhash.bin',{sha256:'zz'}),
    relative=mk('rel.bin',{path:'out/rel.bin'}),dir=mk('dir.bin',{path:path.join(s.root,'out')}),
    huge=mk('huge.bin');
  fs.rmSync(path.join(s.root,'out','missing.bin'));fs.writeFileSync(path.join(s.root,'out','changed.bin'),'content!');
  fs.truncateSync(path.join(s.root,'out','huge.bin'),100*1024*1024+1);huge.entry.sha256=sha(fs.readFileSync(path.join(s.root,'out','huge.bin')));
  s.shares('x',[good.entry,ended.entry,far.entry,nodate.entry,missing.entry,changed.entry,badhash.entry,relative.entry,dir.entry,huge.entry]);
  const refused=[ended,far,nodate,missing,changed,badhash,relative,dir,huge,{secret:token()},{secret:'short'},{secret:'..%2F..%2Fetc%2Fpasswd'},{secret:good.secret+'%2F'},{secret:good.secret+'/x'},{secret:good.secret+'%00'},{secret:good.secret.toUpperCase()==good.secret?'A':good.secret.toUpperCase()}];
  let first;
  for(const item of refused){
    const r=await request(s.web,'/shared-file/'+item.secret,{host:FOREIGN});
    assert.equal(r.status,404,item.secret);assert.match(r.headers['content-type'],/text\/html/);
    first??=r;assert.deepEqual(r.body,first.body);assert.equal(r.headers['content-length'],first.headers['content-length']);
  }
  assert.match(first.body.toString(),/^<!doctype html>/);assert.ok(!/[\u2013\u2014]/.test(first.body.toString()));
  assert.equal((await request(s.web,'/shared-file/'+good.secret,{host:FOREIGN})).status,200);
  assert.equal((await request(s.web,'/shared-file',{host:FOREIGN})).status,404);
  assert.equal((await request(s.web,'/shared-file/',{host:FOREIGN})).status,404);
  assert.equal((await request(s.web,'/shared-file/'+ended.secret,{host:FOREIGN,method:'HEAD'})).body.length,0);
});

test('a link ends the moment its entry is taken out or its day passes',async t=>{
  const s=await start(t),data=Buffer.from('x'),a=s.offer(s.put('a.bin',data),data,{expires_at:iso(1500)}),b=s.offer(s.put('b.bin',data),data);
  s.shares('x',[a.entry,b.entry]);
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,200);
  assert.equal((await request(s.web,'/shared-file/'+b.secret,{host:FOREIGN})).status,200);
  s.shares('x',[a.entry]);
  assert.equal((await request(s.web,'/shared-file/'+b.secret,{host:FOREIGN})).status,404,'taken out');
  await new Promise(r=>setTimeout(r,1700));
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,404,'day passed');
  fs.rmSync(path.join(s.root,'.godspeed','addons','x','shares.json'));
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,404,'list gone');
});

test('links in the path, a swapped file and broken lists give nothing',async t=>{
  const s=await start(t),data=Buffer.from('secret-ish'),real=s.put('real.bin',data),a=s.offer(real,data);
  // a link to a file, and a folder reached through a link or junction
  const fileLink=path.join(s.root,'out','link.bin'),dirLink=path.join(s.root,'linkdir');
  fs.mkdirSync(path.join(s.root,'inner'));fs.writeFileSync(path.join(s.root,'inner','f.bin'),data);
  const entries=[a.entry];let linked=0;
  try{fs.symlinkSync(real,fileLink,'file');const b=s.offer(fileLink,data);entries.push(b.entry);linked++;t.b=b;}catch{}
  try{fs.symlinkSync(path.join(s.root,'inner'),dirLink,'junction');const c=s.offer(path.join(dirLink,'f.bin'),data);entries.push(c.entry);linked++;t.c=c;}catch{}
  s.shares('good',entries);
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,200);
  if(t.b)assert.equal((await request(s.web,'/shared-file/'+t.b.secret,{host:FOREIGN})).status,404,'a link to the file');
  if(t.c)assert.equal((await request(s.web,'/shared-file/'+t.c.secret,{host:FOREIGN})).status,404,'a link in the folder path');
  assert.ok(t.c||t.b,'no link could be made here');
  // a file swapped after it was offered
  fs.writeFileSync(real,'something else');
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,404);
  // a broken or hostile list silences only its own add-on
  fs.writeFileSync(real,data);
  s.shares('broken','{not json');s.shares('array','[1,2]');s.shares('nulls',[null,5,'x',{token_sha256:1}]);
  s.shares('big',JSON.stringify({shares:[],pad:'x'.repeat(2*1024*1024)}));
  fs.mkdirSync(path.join(s.root,'.godspeed','addons','shares-dir','shares.json'),{recursive:true});
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,200);
});

test('more than 30 wrong tokens in 10 minutes from one address get 429, other addresses and right tokens are not slowed',async t=>{
  const s=await start(t),data=Buffer.from('x'),a=s.offer(s.put('a.bin',data),data);s.shares('x',[a.entry]);
  const from=ip=>({host:FOREIGN,headers:{'X-Forwarded-For':ip}});
  for(let i=0;i<30;i++)assert.equal((await request(s.web,'/shared-file/'+token(),from('198.51.100.9'))).status,404);
  assert.equal((await request(s.web,'/shared-file/'+token(),from('198.51.100.9'))).status,429);
  assert.equal((await request(s.web,'/shared-file/'+a.secret,from('198.51.100.9'))).status,200,'a right token always works, so a stranger cannot switch the links off for everybody behind one address');
  assert.equal((await request(s.web,'/shared-file/'+a.secret,from('203.0.113.5'))).status,200,'another address is not slowed');
  assert.equal((await request(s.web,'/shared-file/'+token(),from('2001:db8:1:2::7'))).status,404);
  // an address a visitor makes up is not believed: a visitor from outside the trusted proxy, or one that sends a made-up list, counts as the last hop
  assert.equal((await request(s.web,'/shared-file/'+token(),from('6.6.6.6, 198.51.100.9'))).status,429,'the made-up first entry does not hide the real one');
  // right tokens never count
  for(let i=0;i<40;i++)assert.equal((await request(s.web,'/shared-file/'+a.secret,from('192.0.2.77'))).status,200);
});

test('signed-in pages, add-on pages and the API stay closed',async t=>{
  const s=await start(t),data=Buffer.from('x'),a=s.offer(s.put('a.bin',data),data);s.shares('x',[a.entry]);
  assert.equal((await request(s.web,'/addons/x/',{host:FOREIGN})).status,303);
  assert.equal((await request(s.web,'/addons/x/shares.json',{host:FOREIGN})).status,303);
  assert.equal((await request(s.web,'/api/notes',{host:FOREIGN})).status,401);
  assert.equal((await request(s.web,'/shared-file/../addons/x/shares.json',{host:FOREIGN})).status,303,'a dotted path is the add-on path, which asks for a sign-in');
  assert.equal((await request(s.web,'/shared-file/'+a.secret+'/../../api/notes',{host:FOREIGN})).status,401);
});

function slowGet(port,route,{host=FOREIGN,headers={}}={}){
  return new Promise((resolve,reject)=>{
    const req=http.request({host:'127.0.0.1',port,path:route,headers:{Host:host,...headers}},res=>resolve({res,req}));
    req.on('error',reject);req.end();
  });
}
const BIG=40*1024*1024;
const settle=ms=>new Promise(r=>setTimeout(r,ms));
function drain(res){return new Promise(resolve=>{let n=0,old=false;res.on('data',c=>{n+=c.length;if(c.includes('NEWNEWNEW'))old=true;});const done=()=>resolve({n,sawNew:old});res.on('end',done);res.on('close',done);res.on('error',done);});}

test('a download that waits is cut when the file changes, the entry goes or the day passes',async t=>{
  for(const how of ['replaced','removed']){
    const s=await start(t),old=Buffer.alloc(BIG,'o'),file=s.put('big.bin',old),a=s.offer(file,old);s.shares('x',[a.entry]);
    const {res}=await slowGet(s.web,'/shared-file/'+a.secret);
    assert.equal(res.statusCode,200);res.pause();
    await settle(300);
    if(how==='replaced'){fs.writeFileSync(file,Buffer.alloc(BIG,'NEWNEWNEW'));}else s.shares('x',[]);
    await settle(300);res.resume();
    const got=await drain(res);
    assert.ok(got.n<BIG,how+': the download was cut ('+got.n+')');assert.ok(!got.sawNew,how+': nothing of the new file arrived');
  }
});

test('a download that nobody reads is cut after its limit without progress',async t=>{
  process.env.GODSPEED_SHARED_FILE_STALL_MS='400';t.after(()=>{delete process.env.GODSPEED_SHARED_FILE_STALL_MS;});
  const s=await start(t),data=Buffer.alloc(BIG,'o'),a=s.offer(s.put('big.bin',data),data);s.shares('x',[a.entry]);
  const {res}=await slowGet(s.web,'/shared-file/'+a.secret);res.pause();
  await settle(1500);res.resume();
  const got=await drain(res);assert.ok(got.n<BIG,'cut at '+got.n);
});

test('a broken download goes on only for the same file (ETag and If-Range)',async t=>{
  const s=await start(t),data=Buffer.from('0123456789abcdefghij'),a=s.offer(s.put('r.bin',data),data);s.shares('x',[a.entry]);
  const first=await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN});
  assert.equal(first.headers.etag,'"'+sha(data)+'"');
  const ranged=ifRange=>request(s.web,'/shared-file/'+a.secret,{host:FOREIGN,headers:{Range:'bytes=5-9','If-Range':ifRange}});
  let r=await ranged(first.headers.etag);assert.equal(r.status,206);assert.equal(r.body.toString(),'56789');
  r=await ranged('"somethingelse"');assert.equal(r.status,200);assert.equal(r.body.length,20);
  r=await ranged('Wed, 21 Oct 2015 07:28:00 GMT');assert.equal(r.status,200);
});

test('odd file names keep a valid link valid and the file is closed again',async t=>{
  const s=await start(t),data=Buffer.from('x'),emoji=String.fromCodePoint(0x1F600);
  const names=['a'.repeat(149)+emoji+'.zip','a'.repeat(300)+'.pdf','\ud83d.zip','x'.repeat(10)+'\ude00'+'y'.repeat(200),emoji.repeat(100)+'.tar.gz','   '];
  const offers=names.map((name,i)=>{const o=s.offer(s.put('f'+i+'.bin',data),data,{name});return o;});
  s.shares('x',offers.map(o=>o.entry));
  for(const [i,o] of offers.entries()){
    const r=await request(s.web,'/shared-file/'+o.secret,{host:FOREIGN});
    assert.equal(r.status,200,names[i].slice(0,20));assert.deepEqual(r.body,data);
    const name=decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(r.headers['content-disposition'])[1]);
    assert.ok(Array.from(name).length<=150);assert.equal(name,name.toWellFormed());
  }
  assert.match(decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec((await request(s.web,'/shared-file/'+offers[1].secret,{host:FOREIGN})).headers['content-disposition'])[1]),/\.pdf$/);
  assert.match(decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec((await request(s.web,'/shared-file/'+offers[0].secret,{host:FOREIGN})).headers['content-disposition'])[1]),/\.zip$/);
  // the files are not held open: they can be deleted
  for(let i=0;i<names.length;i++)fs.rmSync(path.join(s.root,'out','f'+i+'.bin'));
});

test('a changed list is read again, a big one is not read again and again, an empty file ends at once',async t=>{
  const s=await start(t),data=Buffer.from('x'),a=s.offer(s.put('a.bin',data),data),b=s.offer(s.put('b.bin',data),data);
  const filler=Array.from({length:700},()=>({token_sha256:fingerprint(token()),path:path.join(s.root,'out','nothing.bin'),name:'n',sha256:sha('n'),expires_at:iso(DAY)}));
  s.shares('x',[...filler,a.entry]);
  assert.ok(fs.statSync(path.join(s.root,'.godspeed','addons','x','shares.json')).size>100000);
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,200);
  const begun=performance.now();for(let i=0;i<30;i++)await request(s.web,'/shared-file/'+token(),{host:FOREIGN,headers:{'X-Forwarded-For':'203.0.113.'+i}});
  assert.ok(performance.now()-begun<30*40+2500,'30 visits');
  s.shares('x',[...filler,b.entry]);
  assert.equal((await request(s.web,'/shared-file/'+a.secret,{host:FOREIGN})).status,404);
  assert.equal((await request(s.web,'/shared-file/'+b.secret,{host:FOREIGN})).status,200);
  const empty=Buffer.alloc(0),z=s.offer(s.put('z.bin',empty),empty);s.shares('y',[z.entry]);
  const r=await request(s.web,'/shared-file/'+z.secret,{host:FOREIGN});assert.equal(r.status,200);assert.equal(r.body.length,0);assert.equal(r.headers['content-length'],'0');
});
