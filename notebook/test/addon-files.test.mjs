import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createService} from '../server/main.mjs';
import {MEDIA_UPLOAD_MAX_BYTES} from '../shared/media-limits.mjs';

const program=String.raw`
import fs from 'node:fs';
import path from 'node:path';

const [,,verb,id,flag]=process.argv;
const root=process.env.GODSPEED_WORKSPACE;
const own=fs.readFileSync(new URL('./owner.txt',import.meta.url),'utf8');
const read=(name,fallback)=>fs.existsSync(path.join(own,name))?JSON.parse(fs.readFileSync(path.join(own,name))):fallback;
const write=(name,value)=>{
  const file=path.join(own,name);
  const scratch=file+'.'+process.pid;
  fs.writeFileSync(scratch,JSON.stringify(value));
  fs.renameSync(scratch,file);
};
const response=value=>console.log(JSON.stringify(value));
const slot=()=>read('job.json',null);
async function claim(update){
  const lock=path.join(own,'lock');
  for(;;){
    try{fs.mkdirSync(lock);break;}
    catch(error){if(error.code!=='EEXIST')throw error;await new Promise(resolve=>setTimeout(resolve,10));}
  }
  try{return update();}finally{fs.rmdirSync(lock);}
}
if(verb==='pages'){
  if(read('pages-off.json',false))process.exit(2);
  const files=read('files.json',[]);
  response({format:1,pages:[{id:'photos',title:'Your photos',jobs:slot()?[{part:'suggest',job:slot().job}]:[],parts:[
    {kind:'files',id:'set',title:'Pictures',files,uploads:[{kind:'photo',title:'Add a photo',action:'receive'}],
      downloadAll:{title:'photos.zip',path:path.join(own,'photos.zip')}},
    {kind:'action',id:'suggest',action:'suggest',label:'Suggest',jobBacked:true},
  ]}]});
}else if(verb==='action'){
  const input=JSON.parse(fs.readFileSync(0,'utf8'));
  if(id==='receive'){
    write('handoff.json',input);
    if(input.name==='fail.png')response({state:'failed',message:'Could not keep this photo.'});
    else{
      const adopted=path.join(own,'adopted.png');
      fs.copyFileSync(input.path,adopted);
      const photos=read('files.json',[]);
      write('files.json',[...photos,{id:'adopted',title:'Adopted',state:'New',path:adopted,mediaType:'image/png'}]);
      response({state:'done',message:'Photo kept.'});
    }
  }else if(id==='suggest'){
    const result=await claim(()=>{
      const current=slot();
      if(current?.state==='working'||(current?.job??null)!==input.notebookJob.previous)return current;
      const next={job:'attempt-'+((current?.count??0)+1),count:(current?.count??0)+1,state:'working',message:'Looking at photos.'};
      write('job.json',next);
      return next;
    });
    if(input.loseReply)process.exit(2);
    response({job:result.job});
  }else response({state:'done',message:id+' '+input.file});
}else if(verb==='job'){
  if(read('jobs-off.json',false))process.exit(2);
  const result=await claim(()=>{
    const current=slot();
    if(current?.job!==id)process.exitCode=2;
    else if(flag==='--stop'&&current.state==='working'){
      Object.assign(current,{state:'failed',message:'Stopped.'});
      write('job.json',current);
    }
    return current;
  });
  response(result);
}
`;

const api='/api/addons/teston', page=api+'/pages/photos', files=page+'/files/set';
async function world(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'notebook-addon-files-')));
  const root=path.join(home,'notebook'),own=path.join(home,'owner');
  const copy=path.join(root,'.godspeed','addons','teston'),catalog=path.join(home,'catalog.json');
  fs.mkdirSync(own);fs.mkdirSync(copy,{recursive:true});
  fs.writeFileSync(path.join(copy,'teston.mjs'),program);
  fs.writeFileSync(path.join(copy,'owner.txt'),own);
  fs.writeFileSync(path.join(copy,'../added.json'),JSON.stringify({teston:{commit:'c1',checked_at:'2026-11-28T00:00:00Z'}}));
  fs.writeFileSync(catalog,JSON.stringify([{id:'teston',name:'Teston',repository:'acme/teston',description:'Test.',
    setup:['teston.mjs','setup'],check:['teston.mjs','check'],pages:['teston.mjs','pages']}]));
  const original=process.env.GODSPEED_ADDON_CATALOG;
  process.env.GODSPEED_ADDON_CATALOG=catalog;
  let service;
  t.after(async()=>{
    await service?.close();
    fs.rmSync(home,{recursive:true,force:true});
    if(original===undefined)delete process.env.GODSPEED_ADDON_CATALOG;
    else process.env.GODSPEED_ADDON_CATALOG=original;
  });
  const open=async()=>{service=await createService({root,port:0,webPort:0});};
  await open();
  const authBody={username:'addon-owner',password:'correct horse battery staple'};
  const origin=()=>'http://127.0.0.1:'+service.webAddress.port;
  const web=(route,{cookie,body,headers={}}={})=>fetch(origin()+route,{
    method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),
      ...(body===undefined?{}:{Origin:origin()}),...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'}),...headers},
    body:body===undefined||body instanceof FormData?body:JSON.stringify(body),
  });
  const loginLink=await fetch('http://127.0.0.1:'+service.address.port+'/api/login-link',{method:'POST'});
  const invite=(await loginLink.json()).path.split('=')[1];
  const setup=await web('/api/auth/setup',{body:{...authBody,invite}});
  assert.equal(setup.status,200,await setup.text());
  const cookieOf=res=>res.headers.get('set-cookie').split(';')[0];
  const cookie=cookieOf(setup);
  const login=async()=>{
    const res=await web('/api/login',{body:authBody});
    assert.equal(res.status,200,await res.text());
    return cookieOf(res);
  };
  return {
    root,own,copy,web,login,request:(route,options)=>web(route,{cookie,...options}),
    restart:async()=>{await service.close();await open();},
    read:name=>JSON.parse(fs.readFileSync(path.join(own,name))),
    write:(name,value)=>fs.writeFileSync(path.join(own,name),JSON.stringify(value)),
  };
}

test('only current listed files are served and selectors cannot dispatch obsolete actions',async t=>{
  const w=await world(t);
  const photo=path.join(w.own,'image.png');
  fs.writeFileSync(photo,'picture');fs.writeFileSync(path.join(w.own,'photos.zip'),'archive');
  const entry={id:'one',title:'On the beach',state:'Kept',path:photo,mediaType:'image/png',actions:[
    {id:'keep',title:'Keep',action:'save-photo'},{id:'drop',title:'Drop',action:'erase-photo'},
  ]};
  const link=path.join(w.own,'link.png');fs.symlinkSync(photo,link);
  w.write('files.json',[entry,{...entry,id:'ambiguous'},{...entry,id:'ambiguous'},{...entry,id:'link',path:link},
    {...entry,id:'svg',mediaType:'image/svg+xml'}]);
  assert.equal((await w.web(files+'/item/one')).status,401);
  assert.equal((await w.web(files+'/item/one',{headers:{'x-godspeed-pair-key':'unused'}})).status,401);
  const model=await (await w.request(page)).json(), listing=model.parts[0];
  assert.equal(listing.files[0].preview,files+'/item/one');
  assert.equal(listing.files.find(f=>f.id==='svg').preview,undefined);
  assert.ok(!JSON.stringify(model).includes(w.own));
  assert.ok(!JSON.stringify(model).includes('save-photo'));
  const image=await w.request(listing.files[0].preview);
  assert.equal(image.status,200);
  assert.equal(image.headers.get('content-type'),'image/png');
  assert.equal(image.headers.get('cache-control'),'no-store');
  assert.match(image.headers.get('content-security-policy'),/sandbox/);
  assert.equal(await image.text(),'picture');
  const range=await w.request(listing.files[0].download,{headers:{Range:'bytes=0-2'}});
  assert.equal(range.status,206);
  assert.match(range.headers.get('content-disposition'),/^attachment/);
  assert.equal(await range.text(),'pic');
  const archive=await w.request(listing.downloadAll.url);
  assert.equal(archive.headers.get('content-disposition'),'attachment; filename="photos.zip"');
  assert.equal(await archive.text(),'archive');
  for(const id of ['missing','ambiguous','link'])assert.equal((await w.request(files+'/item/'+id)).status,404);
  const act=(fileAction,confirmed)=>w.request(api+'/action',{body:{page:'photos',part:'set',file:'one',fileAction,confirmed}});
  assert.equal((await (await act('keep')).json()).message,'save-photo one');
  assert.equal((await act('drop')).status,400);
  assert.equal((await (await act('drop',true)).json()).message,'erase-photo one');
  w.write('files.json',[]);
  assert.equal((await w.request(listing.files[0].preview)).status,404);
  assert.equal((await act('keep')).status,404);
  fs.rmSync(w.copy,{recursive:true,force:true});
  assert.equal((await w.request(files+'/archive')).status,404);
});

test('bounded upload hands off a private local file, preserves adopted bytes and always cleans staging',async t=>{
  const w=await world(t);
  const upload=files+'/upload/photo';
  const form=(name,data)=>{const form=new FormData();form.set('file',new Blob([data],{type:'image/png'}),name);return form;};
  assert.equal((await w.web(upload,{body:form('unsigned.png','x')})).status,401);
  assert.equal((await w.request(upload,{body:{}})).status,400);
  assert.equal((await w.request(upload,{body:new FormData()})).status,400);
  assert.equal((await w.request(files+'/upload/obsolete',{body:form('old.png','x')})).status,404);
  const tooBig=await w.request(upload,{body:form('big.png',new Uint8Array(MEDIA_UPLOAD_MAX_BYTES+1))});
  assert.equal(tooBig.status,413);
  assert.ok(!fs.existsSync(path.join(w.own,'handoff.json')));
  const failed=await (await w.request(upload,{body:form('fail.png','x')})).json();
  assert.equal(failed.state,'failed');
  assert.equal(failed.message,'Could not keep this photo.');
  assert.ok(!fs.existsSync(path.dirname(w.read('handoff.json').path)));
  function mappings(){
    return fs.readdirSync(w.root,{recursive:true}).filter(name=>name.endsWith('.mapping.json'));
  }
  const before=mappings();
  const success=await (await w.request(upload,{body:form('photo.png','user photo')})).json();
  assert.equal(success.state,'done');
  const handed=w.read('handoff.json');
  assert.equal(handed.kind,'photo');assert.equal(handed.name,'photo.png');assert.equal(handed.mediaType,'image/png');
  assert.ok(!handed.path.startsWith(w.root+path.sep));
  assert.ok(!fs.existsSync(path.dirname(handed.path)));
  assert.deepEqual(mappings(),before);
  assert.equal(await (await w.request(files+'/item/adopted')).text(),'user photo');
});

test('a restart and two signed-in clients observe one job, and stop and retry target its exact attempt',async t=>{
  const w=await world(t);
  const start=(previous,input)=>w.request(api+'/action',{body:{page:'photos',part:'suggest',previous,input}});
  assert.equal((await start(undefined)).status,400);
  const replies=await Promise.all([start(null),start(null)].map(async p=>(await p).json()));
  assert.deepEqual(replies.map(r=>r.job),['attempt-1','attempt-1']);
  await w.restart();
  const first=await w.login(),second=await w.login();
  const list=async cookie=>(await (await w.web(page,{cookie})).json()).jobs;
  const scope='?page=photos&part=suggest';
  const job=api+'/job/attempt-1',observe=async(cookie,url=job)=>(await (await w.web(url+scope,{cookie})).json());
  assert.deepEqual(await list(first),[{part:'suggest',job:'attempt-1'}]);
  assert.deepEqual(await list(second),await list(first));
  assert.equal((await observe(second)).message,'Looking at photos.');
  assert.equal((await w.web(job+'?page=photos&part=set',{cookie:first})).status,404);
  w.write('pages-off.json',true);
  assert.equal((await w.web(job+scope,{cookie:first})).status,503);
  w.write('pages-off.json',false);
  w.write('jobs-off.json',true);
  assert.equal((await w.web(job+scope,{cookie:first})).status,503);
  w.write('jobs-off.json',false);
  w.write('job.json',{...w.read('job.json'),state:'done',message:'Suggestions ready.'});
  assert.equal((await observe(first)).message,'Suggestions ready.');
  assert.equal((await observe(second)).state,'done');
  assert.equal((await (await start(null)).json()).job,'attempt-1');
  assert.equal(w.read('job.json').count,1);
  const next=await (await start('attempt-1',{loseReply:true,notebookJob:{previous:null}})).json();
  assert.equal(next.job,'attempt-2');
  const stop=(cookie,url,part='suggest')=>w.web(url+'/stop',{cookie,body:{page:'photos',part}});
  assert.equal((await stop(first,job)).status,404);
  const nextJob=api+'/job/attempt-2';
  assert.equal((await stop(first,nextJob,'set')).status,404);
  assert.equal((await stop(undefined,nextJob)).status,401);
  assert.equal((await (await stop(second,nextJob)).json()).message,'Stopped.');
  assert.equal((await (await stop(first,nextJob)).json()).state,'failed');
  assert.equal((await observe(first,nextJob)).message,'Stopped.');
  assert.equal((await (await start('attempt-2')).json()).job,'attempt-3');
  assert.equal(w.read('job.json').count,3);
});
