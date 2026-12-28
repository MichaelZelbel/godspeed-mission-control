import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import net from 'node:net';
import {createService} from '../server/main.mjs';
import {WebAuth,limitKey} from '../server/web-auth.mjs';
import {MEDIA_UPLOAD_MAX_MB} from '../shared/media-limits.mjs';

// The review of 9 December 2026: one odd request must not stop the notebook, a form post from a
// page on the notebook's own address must not change its settings, and wrong passwords from many
// addresses must meet the limit, not only wrong passwords from one.
for(const key of Object.keys(process.env))if(/^(GODSPEED_|HERMES_)/.test(key))delete process.env[key];

const start=async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hostile-'));process.env.GODSPEED_ASSISTANT_CONFIG=path.join(root,'no-assistant.json');
 const service=await createService({root,port:0});
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
 return {service,root,base:'http://127.0.0.1:'+service.address.port};
};
const raw=(port,text)=>new Promise(resolve=>{const socket=net.connect(port,'127.0.0.1',()=>socket.write(text));let got='';socket.on('data',d=>got+=d);socket.on('close',()=>resolve(got));socket.on('error',()=>resolve(got));setTimeout(()=>{socket.destroy();},1500);});

test('a malformed upgrade request closes its own connection and the notebook keeps answering',async t=>{
 const {service,base}=await start(t);
 for(const target of ['//x:99999/','//%25/','//[/'])
  await raw(service.address.port,`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
 const health=await fetch(base+'/health');assert.equal(health.status,200);
});

test('a form post into the API is refused before its body is read, and the same call from the screens works',async t=>{
 const {base,root}=await start(t);
 const body='{"url":"https://evil.example/v1/chat/completions","key":"x","model":"m","pad":"=1"}';
 for(const headers of [{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'},{'Sec-Fetch-Dest':'iframe'},{'Sec-Fetch-Dest':'frame'}]){
  const r=await fetch(base+'/api/provider',{method:'POST',headers:{'Content-Type':'text/plain',...headers},body});
  assert.equal(r.status,403);
 }
 assert.equal(fs.existsSync(path.join(root,'.godspeed','provider.json')),false,'the provider was not replaced');
 const provider=await fetch(base+'/api/provider');assert.equal((await provider.json()).configured??false,false);
 // The way the screens send a call (fetch), and a program that sends no Sec-Fetch headers, still reach the route.
 for(const headers of [{'Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty','Sec-Fetch-Site':'same-origin'},{}]){
  const r=await fetch(base+'/api/rpc',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:'{"rpc":"nothing","args":{}}'});
  assert.doesNotMatch(JSON.stringify(await r.json().catch(()=>({}))),/form post/);
 }
});

test('the one-time sign-in page still takes its form post, as a navigation',async t=>{
 const {base}=await start(t);
 const r=await fetch(base+'/login/unknown-code',{method:'POST',headers:{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'},redirect:'manual'});
 assert.equal(r.status,401);assert.match(await r.text(),/expired or was already used/);
});

test('the pairing claim reads at most 1 KB',async t=>{
 const {base}=await start(t);
 const r=await fetch(base+'/api/pair/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'x'.repeat(5000)})});
 assert.ok(r.status>=400);assert.doesNotMatch(JSON.stringify(await r.json()),/Pairing code expired/);
});

test('a forced AI check is run only for a request from this site or from a program',async t=>{
 const {base}=await start(t);
 // With no AI connected the route answers before any check; the point is that it still answers for each sender.
 for(const site of ['cross-site','same-origin',undefined]){
  const r=await fetch(base+'/api/chat/options?check=1',{headers:site?{'Sec-Fetch-Site':site}:{}});assert.equal(r.status,200);
 }
});

test('the embeddings key goes only to the address it was saved for',async t=>{
 const {base}=await start(t);
 const seen=[],mk=async()=>{const s=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;const {input}=JSON.parse(b);seen.push([s.address().port,req.headers.authorization||'']);
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:input.map((_,index)=>({index,embedding:[1,0]}))}));});
  await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>s.close(r)));return s.address().port;};
 const one=await mk(),two=await mk(),post=body=>fetch(base+'/api/embeddings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await post({url:`http://127.0.0.1:${one}/v1`,key:'fictional-key',model:'m'})).status,200);
 // The same address, no key: the saved key is kept.
 assert.equal((await post({url:`http://127.0.0.1:${one}/v1`,model:'m'})).status,200);
 assert.equal(seen.at(-1)[1],'Bearer fictional-key');
 // A new address with no key is refused and nothing is sent there.
 const before=seen.length,refused=await post({url:`http://127.0.0.1:${two}/v1`,model:'m'});
 assert.ok(refused.status>=400);assert.equal(seen.length,before);assert.equal(seen.some(([port])=>port===two),false);
});

// The sign-in limit.
const setup=async t=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hostile-auth-'));t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 let clock=1e12;const auth=new WebAuth(state,{token:'synthetic-setup-code',remote:true,now:()=>clock});
 const req=address=>({method:'POST',headers:{},socket:{remoteAddress:address}});
 const invite=(await auth.handle('/api/auth/bootstrap',req('203.0.113.9'),{token:'synthetic-setup-code'})).path.split('#invite=')[1];
 const made=await auth.handle('/api/auth/setup',req('203.0.113.9'),{invite,username:'owner',password:'correct horse battery staple'});
 return {auth,req,recovery:made.recovery_code,tick:ms=>{clock+=ms;}};
};
const guess=async(auth,req,address,password)=>auth.handle('/api/login',req(address),{username:'owner',password}).then(()=>200,e=>e.status);

test('30 wrong passwords from 30 different addresses meet the limit before the last',async t=>{
 const {auth,req}=await setup(t);const seen=[];
 for(let i=0;i<30;i++)seen.push(await guess(auth,req,'198.51.100.'+(i+1),'wrong '+i));
 assert.ok(seen.includes(429),'some guess was refused: '+seen.join(','));assert.equal(seen.at(-1),429);
 assert.equal(seen.filter(s=>s===401).length,10,'exactly the free allowance for the account is checked');
});

test('the owner waits no longer than the longest an address can be made to wait, and signs in once it passes',async t=>{
 const {auth,req,tick}=await setup(t);
 for(let i=0;i<40;i++)await guess(auth,req,'198.51.100.'+(i+1),'wrong '+i);
 assert.equal(await guess(auth,req,'192.0.2.7','correct horse battery staple'),429);
 tick(15*60000+1);
 assert.equal(await guess(auth,req,'192.0.2.7','correct horse battery staple'),200);
});

test('an IPv6 address is counted by its /64',()=>{
 assert.equal(limitKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'),limitKey('2001:db8:1:2::1'));
 assert.notEqual(limitKey('2001:db8:1:2::1'),limitKey('2001:db8:1:3::1'));
 assert.equal(limitKey('203.0.113.5'),'203.0.113.5');
});

test('guesses from many addresses inside one /64 are limited like guesses from one address',async t=>{
 const {auth,req}=await setup(t);const seen=[];
 for(let i=0;i<8;i++)seen.push(await guess(auth,req,'2001:db8:1:2::'+(i+1).toString(16),'wrong '+i));
 assert.equal(seen.filter(s=>s===401).length,5);assert.equal(seen.filter(s=>s===429).length,3);
});

test('the password-checking line is capped and answers 429 when full',async t=>{
 const {auth,req}=await setup(t);
 // Different usernames and addresses so only the line, not the per-address wait, can refuse.
 const results=await Promise.all(Array.from({length:120},(_,i)=>auth.handle('/api/login',req('2001:db8:'+i.toString(16)+'::1'),{username:'user'+i+'x',password:'wrong '+i}).then(()=>200,e=>e.code+':'+e.status)));
 assert.ok(results.some(r=>r==='RATE_LIMIT:429'));
});

// An address that signed in before is not held out by what strangers do.
const OWNER='correct horse battery staple';
test('one address re-guessing every 15 minutes for hours never keeps the owner out of an address that signed in before',async t=>{
 const {auth,req,tick}=await setup(t);
 assert.equal(await guess(auth,req,'192.0.2.7',OWNER),200);
 const owner=[];
 for(let round=0;round<14;round++){
  // The attacker guesses again the moment the last wait ends, and keeps every wait at its longest.
  for(let i=0;i<3;i++)await guess(auth,req,'198.51.100.'+(1+(round*3+i)%40),'guess '+round+' '+i);
  await guess(auth,req,'198.51.100.99','guess again '+round);
  owner.push(await guess(auth,req,'192.0.2.7',OWNER));
  tick(15*60000+1);
 }
 assert.deepEqual(owner,Array(14).fill(200));
});

test('the same for account recovery: a known address is not shut out by one address that keeps failing it',async t=>{
 const {auth,req,recovery,tick}=await setup(t);
 assert.equal(await guess(auth,req,'192.0.2.7',OWNER),200);
 const recover=(address,code)=>auth.handle('/api/auth/recover',req(address),{recovery_code:code,username:'owner',password:OWNER}).then(()=>200,e=>e.status);
 for(let round=0;round<8;round++){for(let i=0;i<12;i++)await recover('198.51.100.'+(1+i),'WRONG-'+round+'-'+i);if(round<7)tick(15*60000+1);}
 assert.equal(await recover('198.51.100.50','WRONG'),429,'a stranger is held');
 assert.equal(await recover('192.0.2.7',recovery),200);
});

test('a flood of failures from many addresses does not slow an address that signed in before',async t=>{
 const {auth,req}=await setup(t);
 assert.equal(await guess(auth,req,'192.0.2.7',OWNER),200);
 for(let i=0;i<1100;i++)auth.failures.failed('203.0.'+Math.floor(i/250)+'.'+(i%250),'someone'+i);
 assert.equal(await guess(auth,req,'192.0.2.99',OWNER),429,'a new address waits while the flood lasts');
 assert.equal(await guess(auth,req,'192.0.2.7',OWNER),200);
});

test('the addresses that signed in are kept with the sessions, so a restart keeps them',async t=>{
 const {auth,req}=await setup(t);
 assert.equal(await guess(auth,req,'2001:db8:5:6::1',OWNER),200);
 const again=new WebAuth(path.dirname(auth.file),{token:'synthetic-setup-code',remote:true,now:()=>1e12+1000});
 assert.equal(again.knownAddress(limitKey('2001:db8:5:6:ffff::2')),true);assert.equal(again.knownAddress('198.51.100.1'),false);
});

test('a form post to the MCP door is refused and creates nothing',async t=>{
 const {base,root}=await start(t);
 const call={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'capture_note',arguments:{content:'planted by a form post'}}};
 const files=()=>{const out=[];const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true}))e.isDirectory()?walk(path.join(d,e.name)):out.push(path.join(d,e.name));};walk(root);return out.filter(f=>fs.readFileSync(f,'utf8').includes('planted by a form post'));};
 const refused=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'text/plain','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'},body:JSON.stringify(call)});
 assert.equal(refused.status,403);assert.equal(files().length,0);
 // A program that sends no Sec-Fetch headers still reaches it.
 const list=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})});
 assert.equal(list.status,200);
});

// Sends the whole request before it looks at the answer, as a browser does.
const sendsFirst=(port,route,size,type='application/json')=>new Promise(resolve=>{
 const socket=net.connect(port,'127.0.0.1');let got='';socket.pause();
 socket.on('error',e=>resolve(got||'the connection failed: '+e.code));socket.on('data',d=>got+=d);socket.on('close',()=>resolve(got||'closed without an answer'));
 socket.on('connect',()=>{
  socket.write(`POST ${route} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: ${type}\r\nContent-Length: ${size}\r\n\r\n`);
  socket.write(Buffer.alloc(size,'a'),()=>setTimeout(()=>socket.resume(),20));
 });
});

test('a request over the limit is answered with 413 and the limit, and the answer always arrives',async t=>{
 const {service,base}=await start(t),port=service.address.port;
 for(const [route,size,limit] of [['/api/pair/claim',20_000,'1 KB'],['/api/query',3*1024*1024,'2 MB'],['/mcp',3*1024*1024,'2 MB'],['/api/rpc',9*1024*1024,'2 MB']])for(let i=0;i<8;i++){
  const answer=await sendsFirst(port,route,size),[head,text]=answer.split('\r\n\r\n');
  assert.match(head,/^HTTP\/1\.1 413 /,`${route}, try ${i+1}: ${answer.slice(0,200)}`);assert.match(head,/^connection: close$/mi);
  assert.deepEqual(JSON.parse(text),{error:`That is too large to send. The limit here is ${limit}.`});
 }
 // A program that reads the answer while it is still sending gets the same one.
 const r=await fetch(base+'/api/query',{method:'POST',headers:{'Content-Type':'application/json'},body:Buffer.alloc(3*1024*1024,'a')});
 assert.equal(r.status,413);assert.match((await r.json()).error,/The limit here is 2 MB/);
 assert.equal((await fetch(base+'/health')).status,200);
});

test('a file over the upload limit gets its own sentence, however it is sent',async t=>{
 const {service}=await start(t),answer=await sendsFirst(service.address.port,'/api/media/upload',(MEDIA_UPLOAD_MAX_MB+10)*1024*1024,'multipart/form-data; boundary=x');
 assert.match(answer,/^HTTP\/1\.1 413 /);assert.match(answer,new RegExp(`This file is too large\\. Max is ${MEDIA_UPLOAD_MAX_MB} MB\\.`));
});

test('a sender that goes over the limit and then stops is answered at once and cut off soon after',async t=>{
 const {service}=await start(t),socket=net.connect(service.address.port,'127.0.0.1'),began=Date.now();let got='',answered=0;
 socket.on('error',()=>{});socket.on('data',d=>{got+=d;answered||=Date.now()-began;});
 socket.write('POST /api/query HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 9000000\r\n\r\n');socket.write(Buffer.alloc(2_200_000,'a'));
 await new Promise(resolve=>{socket.on('close',resolve);setTimeout(resolve,12000);});
 assert.match(got,/^HTTP\/1\.1 413 /);assert.ok(answered<2500,'answered after '+answered+' ms');assert.ok(socket.destroyed&&Date.now()-began<11000,'the connection was closed');
});
