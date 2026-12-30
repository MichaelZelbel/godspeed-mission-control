import {readAddonPage} from '../shared/addon-page.mts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileHeaders} from '../server/addon-files.mjs';
import {createService} from '../server/main.mjs';
import {readActionReply} from '../shared/addon-wire.mjs';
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
const listing=read('job-listing.json','listed');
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
  const files=read('files.json',[]), hasArchive=!read('no-archive.json',false);
  if(read('hold-next.json',false)){
    fs.unlinkSync(path.join(own,'hold-next.json'));
    write('listing-held.json',true);
    for(let i=0;i<500&&!read('release-listing.json',false);i++)await new Promise(resolve=>setTimeout(resolve,10));
  }
  const jobs=listing==='other'?[{part:'other',job:'other-attempt'}]:listing==='listed'&&slot()?[{...slot().scope,job:slot().job}]:[];
  response({format:1,pages:[{id:'photos',title:'Your photos',...(listing==='omitted'?{}:{jobs}),parts:[
    {kind:read('board.json',false)?'app-board':'files',id:'set',title:'Pictures',files,uploads:[{kind:'photo',title:'Add a photo',action:'receive'}],
      ...(hasArchive?{downloadAll:{title:'photos.zip',path:path.join(own,'photos.zip')}}:{})},
    {kind:'action',id:'suggest',action:'suggest',label:'Suggest',continuable:read('continuable.json',false)},
    {kind:'action',id:'other',action:'other',label:'Other action'},
    {kind:'steps',id:'way',steps:[{title:'Choose',state:'done'},{title:'Make',state:'current',action:'make',sub:'  Next up  '},
      {title:'Bad',state:'todo',action:'bad id'}]},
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
  }else if(input.notebookJob?.attempt||input.notebookJob?.resume){
    const envelope=input.notebookJob;
    if(!envelope.resume&&read('reject-start.json',false)) {
      write('start.json',input);
      process.exit(2);
    }
    const result=await claim(()=>{
      const current=slot();
      const {part,file,fileAction}=envelope;
      if(envelope.resume){
        const {job,operation}=envelope.resume;
        if(current?.job!==job||JSON.stringify(current.scope)!==JSON.stringify({part,file,fileAction}))return null;
        write('resume-calls.json',read('resume-calls.json',0)+1);
        if(current.operations?.includes(operation))return current;
        if(current.state!=='ask')return null;
        const next={...current,operations:[...(current.operations??[]),operation],state:'working',message:'Resumed.'};
        delete next.choices;
        write('resume.json',input);
        write('answers.json',read('answers.json',0)+1);
        write('job.json',next);
        return next;
      }
      write('start.json',input);
      if(current?.job===envelope.attempt)return current;
      if((current?.job??null)!==envelope.previous||['working','ask'].includes(current?.state))return current;
      const next={scope:{part,file,fileAction},job:envelope.attempt,count:(current?.count??0)+1,state:'working',message:'Looking.'};
      write('job.json',next);
      return next;
    });
    if(!result||read(envelope.resume?'lose-resume.json':'lose-start.json',false))process.exit(2);
    response(result);
  }else if(id==='suggest'||id==='analyze'){
    if(read('hold-action.json',false)){
      const count=read('action-calls.json',0)+1;
      write('action-calls.json',count);
      for(let i=0;i<500&&!read('release-action.json',false);i++)await new Promise(resolve=>setTimeout(resolve,10));
      response({job:'held-'+count});
      process.exit(0);
    }
    if(input.failBeforeClaim)process.exit(2);
    const result=await claim(()=>{
      const current=slot();
      if(current?.state==='working'||listing==='listed'&&(current?.job??null)!==input.notebookJob.previous)return current;
      const {part,file,fileAction}=input.notebookJob;
      const next={scope:{part,file,fileAction},job:'attempt-'+((current?.count??0)+1),count:(current?.count??0)+1,state:'working',message:'Looking at photos.'};
      write('job.json',next);
      return next;
    });
    if(input.loseReply)process.exit(2);
    response(id==='suggest'?{job:result.job}:{state:'working',job:result.job});
  }else if(id==='other'&&typeof input.answer==='string'){
    if(input.answer==='Apricot'){
      write('quick-held.json',true);
      for(let i=0;i<500&&!read('release-quick.json',false);i++)await new Promise(resolve=>setTimeout(resolve,10));
    }
    write('quick-'+input.answer+'.json',input.answer);
    response({state:'done',message:input.answer});
  }else if(id==='save-photo'){
    response(input.answer?{state:'done',message:'Kept '+input.file+': '+input.answer}:{state:'ask',message:'Why keep '+input.file+'?'});
  }else response({state:'done',message:id+' '+input.file});
}else if(verb==='job'){
  if(read('jobs-off.json',false))process.exit(2);
  const result=await claim(()=>{
    const current=slot();
    if(current?.job!==id)process.exitCode=2;
    else if(flag==='--stop'&&current.job.startsWith('notebook-')){
      const {operation}=JSON.parse(fs.readFileSync(0,'utf8'));
      if(!operation)process.exit(2);
      if(!current.operations?.includes(operation)&&['working','ask'].includes(current.state)){
        write('stops.json',read('stops.json',0)+1);
        delete current.choices;
        Object.assign(current,{operations:[...(current.operations??[]),operation],state:read('keep-stopping.json',false)?'working':'failed',message:'Stopped.'});
        write('job.json',current);
      }
    }else if(flag==='--stop'&&current.state==='working'){
      Object.assign(current,{state:'failed',message:'Stopped.'});
      write('job.json',current);
    }
    return current;
  });
  response(result);
}
`;

const api='/api/addons/teston', page=api+'/pages/photos', files=page+'/files/set';
async function world(t,{localOnly=false}={}){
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
  const open=async()=>{service=await createService({root,port:0,webPort:localOnly?undefined:0});};
  await open();
  const local=route=>fetch('http://127.0.0.1:'+service.address.port+route);
  const write=(name,value)=>fs.writeFileSync(path.join(own,name),JSON.stringify(value));
  if(localOnly)return {own,local,write};
  const authBody={username:'addon-owner',password:'correct horse battery staple'};
  const origin=()=>'http://127.0.0.1:'+service.webAddress.port;
  const web=(route,{cookie,body,headers={},signal}={})=>fetch(origin()+route,{
    signal,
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
    root,own,copy,web,login,cookie,request:(route,options)=>web(route,{cookie,...options}),
    restart:async()=>{await service.close();await open();},
    read:name=>JSON.parse(fs.readFileSync(path.join(own,name))),
    write,
  };
}

test('the local notebook opens listed photos and archives without a web cookie',async t=>{
  const w=await world(t,{localOnly:true});
  const photo=path.join(w.own,'image.png');
  fs.writeFileSync(photo,'picture');
  fs.writeFileSync(path.join(w.own,'photos.zip'),'archive');
  w.write('files.json',[{id:'one',title:'On the beach',path:photo,mediaType:'image/png'}]);

  const health=await (await w.local('/health')).json();
  assert.equal(health.ok,true);
  const status=await (await w.local('/api/auth/status')).json();
  assert.equal(status.local,true);
  assert.equal(status.signed_in,true);
  const response=await w.local(page);
  assert.equal(response.status,200);
  const listing=readAddonPage(await response.json()).parts[0];
  const [picture]=listing.files;
  const links=[[picture.preview,'picture'],[picture.download,'picture'],[listing.downloadAll.url,'archive']];
  for(const [url,bytes] of links){
    const file=await w.local(url);
    assert.equal(file.status,200,url);
    assert.equal(await file.text(),bytes);
  }

  w.write('files.json',[]);
  w.write('no-archive.json',true);
  for(const [url] of links)assert.equal((await w.local(url)).status,404,url);
});

test('only current listed files are served and selectors cannot dispatch obsolete actions',async t=>{
  const w=await world(t);
  const photo=path.join(w.own,'image.png');
  fs.writeFileSync(photo,'picture');fs.writeFileSync(path.join(w.own,'photos.zip'),'archive');
  const entry={id:'one',title:'On the beach',state:'Kept',path:photo,mediaType:'image/png',actions:[
    {id:'keep',title:'Keep',action:'save-photo',confirm:true},{id:'drop',title:'Drop',action:'erase-photo'},
  ]};
  const link=path.join(w.own,'link.png');fs.symlinkSync(photo,link);
  w.write('files.json',[entry,{...entry,id:'ambiguous'},{...entry,id:'ambiguous'},{...entry,id:'link',path:link},
    {...entry,id:'svg',mediaType:'image/svg+xml'}]);
  for(const suffix of ['/item/one','/item/one?download=1','/archive']){
    assert.equal((await w.web(files+suffix)).status,401);
  }
  assert.equal((await w.web(files+'/item/one',{headers:{'x-godspeed-pair-key':'unused'}})).status,401);
  const model=readAddonPage(await (await w.request(page)).json()), listing=model.parts[0];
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
  const act=(fileAction,confirmed,input)=>w.request(api+'/action',{body:{page:'photos',part:'set',file:'one',fileAction,confirmed,input,previous:null}});
  assert.equal(listing.files[0].actions.find(action=>action.id==='keep').confirm,true);
  assert.equal((await act('keep')).status,400);
  assert.equal((await (await act('keep',true)).json()).state,'ask');
  assert.equal((await (await act('keep',true,{answer:'Good light'})).json()).message,'Kept one: Good light');
  assert.equal((await act('drop')).status,400);
  assert.equal((await (await act('drop',true)).json()).message,'erase-photo one');
  for(const [url,withdraw] of [[listing.files[0].preview,()=>w.write('files.json',[])],[listing.downloadAll.url,()=>w.write('no-archive.json',true)]]){
    w.write('hold-next.json',true);
    w.write('listing-held.json',false);
    w.write('release-listing.json',false);
    const oldDownload=w.request(url);
    for(let i=0;i<3000&&!w.read('listing-held.json');i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(w.read('listing-held.json'),true);
    withdraw();
    assert.equal((await w.request(url)).status,404);
    w.write('release-listing.json',true);
    assert.equal((await oldDownload).status,404);
  }
  assert.equal((await act('keep')).status,404);
  fs.rmSync(w.copy,{recursive:true,force:true});
  assert.equal((await w.request(files+'/archive')).status,404);
});

test('bounded upload hands off a private local file, preserves adopted bytes and always cleans staging',async t=>{
  const w=await world(t);
  const upload=(await (await w.request(page)).json()).parts[0].uploads[0].url;
  const form=(name,data)=>{const form=new FormData();form.set('file',new Blob([data],{type:'image/png'}),name);return form;};
  assert.equal((await w.web(upload,{body:form('unsigned.png','x')})).status,401);
  assert.equal((await w.request(upload,{body:{}})).status,400);
  assert.equal((await w.request(upload,{body:new FormData()})).status,400);
  assert.equal((await w.request(files+'/upload/obsolete',{body:form('old.png','x')})).status,404);
  w.write('pages-off.json',true);
  assert.equal((await w.request(upload,{body:form('old.png','x')})).status,503);
  w.write('pages-off.json',false);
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
  const successForm=form('photo.png','user photo');
  successForm.set('app','feeld');
  const success=readActionReply(await (await w.request(upload,{body:successForm})).json(),{terminal:true});
  assert.equal(success.state,'done');
  const handed=w.read('handoff.json');
  assert.equal(handed.kind,'photo');assert.equal(handed.name,'photo.png');assert.equal(handed.mediaType,'image/png');assert.equal(handed.app,undefined);
  assert.ok(!handed.path.startsWith(w.root+path.sep));
  assert.ok(!fs.existsSync(path.dirname(handed.path)));
  assert.deepEqual(mappings(),before);
  assert.equal(await (await w.request(files+'/item/adopted')).text(),'user photo');
});

test('an app board upload forwards bounded app context and cleans staging',async t=>{
  const w=await world(t);
  w.write('board.json',true);
  const upload=(await (await w.request(page)).json()).parts[0].uploads[0].url;
  const form=new FormData();
  form.set('file',new Blob(['app photo'],{type:'image/png'}),'app.png');
  form.set('app','x'.repeat(1001));
  assert.equal((await w.request(upload,{body:form})).status,400);
  assert.ok(!fs.existsSync(path.join(w.own,'handoff.json')));
  form.set('app','feeld');
  const response=await w.request(upload,{body:form});
  assert.equal(response.status,200);
  assert.equal(readActionReply(await response.json(),{terminal:true}).state,'done');
  const handed=w.read('handoff.json');
  assert.equal(handed.app,'feeld');
  assert.ok(!fs.existsSync(path.dirname(handed.path)));
  assert.equal(await (await w.request(files+'/item/adopted')).text(),'app photo');
});

test('a restart and two signed-in clients observe one job, and stop and retry target its exact attempt',async t=>{
  const w=await world(t);
  const start=(previous,input)=>w.request(api+'/action',{body:{page:'photos',part:'suggest',previous,input}});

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
  w.write('jobs-off.json',true);
  assert.equal((await w.web(job+scope,{cookie:first})).status,503);
  w.write('jobs-off.json',false);
  w.write('job.json',{...w.read('job.json'),state:'done',message:'Suggestions ready.'});
  assert.equal((await observe(first)).message,'Suggestions ready.');
  assert.equal((await observe(second)).state,'done');
  assert.equal((await (await start(null)).json()).job,'attempt-1');
  assert.equal(w.read('job.json').count,1);
  assert.equal((await start('attempt-1',{failBeforeClaim:true})).status,503);
  assert.equal(w.read('job.json').count,1);
  const next=await (await start('attempt-1',{loseReply:true,notebookJob:{previous:null}})).json();
  assert.equal(next.job,'attempt-2');
  const stop=(cookie,url,part='suggest')=>w.web(url+'/stop',{cookie,body:{page:'photos',part}});
  assert.equal((await stop(first,job)).status,404);
  assert.equal((await w.web(job+scope,{cookie:first})).status,404);
  const nextJob=api+'/job/attempt-2';
  assert.equal((await observe(first,nextJob)).state,'working');
  w.write('pages-off.json',true);
  assert.equal((await observe(first,nextJob)).state,'working');
  assert.equal((await stop(first,nextJob)).status,503);
  w.write('pages-off.json',false);
  assert.equal((await stop(first,nextJob,'set')).status,404);
  assert.equal((await stop(undefined,nextJob)).status,401);
  assert.equal((await (await stop(second,nextJob)).json()).message,'Stopped.');
  assert.equal((await (await stop(first,nextJob)).json()).state,'failed');
  assert.equal((await observe(first,nextJob)).message,'Stopped.');
  assert.equal((await (await start('attempt-2')).json()).job,'attempt-3');
  assert.equal(w.read('job.json').count,3);
});

test('a recovered continuation reserves the original request and applies only the phase winner',async t=>{
  const w=await world(t);
  const dir=path.join(w.root,'.godspeed','addon-continuations');
  const jobScope={page:'photos',part:'suggest'};
  const start=(input,previous=null)=>w.request(api+'/action',{body:{...jobScope,previous,input}});
  const json=async(p,status=200)=>{
    const response=await p, data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data;
  };
  w.write('continuable.json',true);
  w.write('reject-start.json',true);
  await json(start({query:'Original',answer:'Form value',notebookJob:{attempt:'fake'},confirmed:true}),503);
  assert.equal(w.read('start.json').answer,'Form value');
  const [record]=fs.readdirSync(dir);
  const job=w.read('start.json').notebookJob.attempt;
  assert.ok(job);
  if(process.platform!=='win32')assert.equal(fs.statSync(path.join(dir,record)).mode&0o777,0o600);
  await w.restart();
  w.write('reject-start.json',false);
  w.write('lose-start.json',true);
  assert.equal((await json(start({query:'Replacement'}))).job,job);
  assert.equal(w.read('start.json').query,'Original');
  assert.equal(w.read('start.json').answer,'Form value');
  const route=api+'/job/'+job;
  const first=await w.login(), second=await w.login();
  const observe=(cookie,id=job)=>w.web(api+'/job/'+id+'?'+new URLSearchParams(jobScope),{cookie});
  const mutate=(cookie,operation,fields={},id=job)=>w.web(api+'/job/'+id+'/'+operation,{cookie,body:{...jobScope,...fields}});
  const working=await json(observe(first));
  assert.equal(working.state,'working');
  const wait=(choices)=>w.write('job.json',{...w.read('job.json'),state:'ask',message:'What next?',...(choices?{choices}:{})});
  wait([{id:'keep',title:'Keep <this>'},{id:'skip',title:'Skip'}]);
  await w.restart();
  const waiting=await json(observe(second));
  assert.equal(waiting.state,'ask');
  assert.equal(waiting.phase,working.phase);
  readActionReply(waiting,{observation:true});
  w.write('pages-off.json',true);
  await w.restart();
  assert.equal((await w.request(page)).status,503);
  assert.equal((await observe(second)).status,503);
  w.write('pages-off.json',false);
  assert.equal((await w.request(page)).status,200);
  await json(mutate(second,'answer',{phase:waiting.phase,answer:'fake'}),400);
  await json(mutate(second,'answer',{phase:waiting.phase,answer:'keep',input:{query:'Injected'}}),400);
  await json(mutate(second,'answer',{phase:waiting.phase,answer:'keep',part:'other'}),404);
  await json(mutate(second,'stop'),409);
  w.write('lose-resume.json',true);
  // Both commands can start at the same phase, including after the winning reply is lost.
  const [a,b]=await Promise.all([
    mutate(second,'answer',{phase:waiting.phase,answer:'keep'}),
    mutate(first,'answer',{phase:waiting.phase,answer:'skip'}),
  ]);
  assert.deepEqual([a.status,b.status].sort(),[409,503]);
  const applied=w.read('resume.json');
  assert.deepEqual(applied,{query:'Original',confirmed:false,answer:a.status===503?'keep':'skip',
    notebookJob:{...jobScope,resume:{job,operation:applied.notebookJob.resume.operation}}});
  await json(mutate(first,'stop',{phase:waiting.phase}),409);
  await w.restart();
  w.write('lose-resume.json',false);
  const resumed=await json(observe(first));
  assert.equal(resumed.state,'working');
  assert.notEqual(resumed.phase,waiting.phase);
  assert.equal(w.read('answers.json'),1);
  assert.equal(w.read('resume-calls.json'),2);
  await json(mutate(second,'answer',{phase:waiting.phase,answer:applied.answer}));
  await json(mutate(second,'stop',{phase:waiting.phase}),409);
  const stopped=await json(mutate(second,'stop',{phase:resumed.phase}));
  assert.equal(stopped.state,'failed');
  assert.equal(w.read('job.json').operations.length,2);
  assert.deepEqual(fs.readdirSync(dir),[]);
  assert.equal((await json(mutate(first,'answer',{phase:waiting.phase,answer:applied.answer}))).state,'failed');

  const successor=(await json(start({query:'Successor'},job))).job;
  assert.notEqual(successor,job);
  assert.equal(w.read('job.json').count,2);
  wait();
  const next=await json(observe(first,successor));
  await json(mutate(first,'answer',{phase:next.phase,answer:'   '},successor),400);
  w.write('keep-stopping.json',true);
  assert.equal((await json(mutate(first,'stop',{phase:next.phase},successor))).state,'working');
  await json(mutate(second,'answer',{phase:next.phase,answer:'A free-text answer'},successor),409);
  assert.equal(w.read('answers.json'),1);
  assert.equal(w.read('stops.json'),2);
  w.write('job.json',{...w.read('job.json'),state:'failed'});
  await json(observe(second,successor));
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('a recovered file action uses its notebook-verified confirmation and exact file selectors',async t=>{
  const w=await world(t);
  const photo=path.join(w.own,'photo.png');
  fs.writeFileSync(photo,'photo');
  w.write('files.json',[{id:'one',title:'One',path:photo,actions:[{id:'drop',action:'drop',continuable:true}]}]);
  const scope={page:'photos',part:'set',file:'one',fileAction:'drop'};
  const start=confirmed=>w.request(api+'/action',{body:{...scope,previous:null,confirmed,input:{file:'other'}}});
  assert.equal((await start(false)).status,400);
  assert.equal((await (await w.request(page)).json()).parts[0].files[0].actions[0].continuable,true);
  const started=await start(true);
  assert.equal(started.status,200);
  const {job,phase}=await started.json();
  w.write('job.json',{...w.read('job.json'),state:'ask'});
  await w.restart();
  const cookie=await w.login();
  const answer=body=>w.web(api+'/job/'+job+'/answer',{cookie,body});
  assert.equal((await answer({...scope,file:'other',phase,answer:'Yes'})).status,404);
  assert.equal((await answer({...scope,phase,answer:'Yes',confirmed:true})).status,400);
  assert.equal((await answer({...scope,phase,answer:'Yes'})).status,200);
  const input=w.read('resume.json');
  assert.deepEqual(input,{file:'one',confirmed:true,answer:'Yes',notebookJob:{...scope,resume:{job,operation:input.notebookJob.resume.operation}}});
});

test('a listed legacy UUID job can still be observed and stopped after opt-in',async t=>{
  const w=await world(t);
  const job='da6a779c-d160-4c26-8c23-b74112948c9c';
  const scope={page:'photos',part:'suggest'};
  w.write('job.json',{job,scope:{part:scope.part},state:'working',message:'Working.'});
  w.write('continuable.json',true);
  await w.restart();
  assert.equal((await w.request(page)).status,200);
  const route=api+'/job/'+job;
  const observed=await w.request(route+'?'+new URLSearchParams(scope));
  assert.equal(observed.status,200);
  assert.equal((await observed.json()).phase,undefined);
  const stopped=await w.request(route+'/stop',{body:scope});
  assert.equal(stopped.status,200);
  assert.equal((await stopped.json()).message,'Stopped.');
});

test('a malformed continuation leaves startup and unrelated work available',async t=>{
  const w=await world(t);
  const scope={page:'photos',part:'suggest'};
  w.write('continuable.json',true);
  const response=await w.request(api+'/action',{body:{...scope,previous:null}});
  assert.equal(response.status,200);
  const {job}=await response.json();
  const dir=path.join(w.root,'.godspeed','addon-continuations');
  const [record]=fs.readdirSync(dir);
  fs.writeFileSync(path.join(dir,record),'{invalid');
  assert.equal((await w.request(page)).status,200);
  await w.restart();
  assert.equal((await w.request('/health')).status,200);
  assert.equal((await w.request(page)).status,200);
  const affected=await w.request(api+'/job/'+job+'?'+new URLSearchParams(scope));
  assert.equal(affected.status,503);
  assert.match((await affected.json()).error,/could not confirm this job/);
});

test('withdrawing a file action retires confirmation even if the action is restored',async t=>{
  const w=await world(t);
  const photo=path.join(w.own,'photo.png');
  fs.writeFileSync(photo,'photo');
  const file={id:'one',title:'One',path:photo,actions:[{id:'drop',action:'drop',continuable:true}]};
  w.write('files.json',[file]);
  const scope={page:'photos',part:'set',file:'one',fileAction:'drop'};
  const start=await w.request(api+'/action',{body:{...scope,previous:null,confirmed:true}});
  assert.equal(start.status,200);
  const {job,phase}=await start.json();
  w.write('job.json',{...w.read('job.json'),state:'ask'});
  w.write('files.json',[{...file,actions:[]}]);
  assert.equal((await w.request(page)).status,200);
  assert.deepEqual(fs.readdirSync(path.join(w.root,'.godspeed','addon-continuations')),[]);
  w.write('files.json',[file]);
  const answer=await w.request(api+'/job/'+job+'/answer',{body:{...scope,phase,answer:'Yes'}});
  assert.equal(answer.status,503);
  assert.throws(()=>w.read('resume.json'),{code:'ENOENT'});
});

test('a job observed after restart returns its result during a listing outage',async t=>{
  const w=await world(t);
  const started=await w.request(api+'/action',{body:{page:'photos',part:'suggest',previous:null}});
  assert.equal(started.status,200);
  const {job}=await started.json();
  const jobUrl=api+'/job/'+job, status=jobUrl+'?page=photos&part=suggest';

  await w.restart();
  assert.equal((await w.request(status)).status,200);
  assert.equal((await w.request(page)).status,200);
  const working=await w.request(status);
  assert.equal(working.status,200);
  assert.equal((await working.json()).message,'Looking at photos.');

  w.write('pages-off.json',true);
  const unavailable=await w.request(page);
  assert.equal(unavailable.status,503);
  assert.equal((await unavailable.json()).pageRemoved,undefined);
  w.write('job.json',{...w.read('job.json'),state:'done',message:'Suggestions ready.'});
  const result=await w.request(status);
  assert.equal(result.status,200);
  assert.equal((await result.json()).message,'Suggestions ready.');
  assert.equal((await w.web(status)).status,401);
  const stop=()=>w.request(jobUrl+'/stop',{body:{page:'photos',part:'suggest'}});
  assert.equal((await stop()).status,503);

  w.write('pages-off.json',false);
  w.write('job.json',{...w.read('job.json'),scope:{part:'other'}});
  assert.equal((await stop()).status,404);
  assert.equal(w.read('job.json').count,1);
  fs.writeFileSync(path.join(w.copy,'../added.json'),'{}');
  assert.equal((await w.request(status)).status,404);
});

for(const listing of ['failed','stalled']){
  test(`an acknowledged job reports its result when the page listing has ${listing}`,async t=>{
    const w=await world(t);
    w.write('job-listing.json','omitted');
    const start=async previous=>{
      const response=await w.request(api+'/action',{body:{page:'photos',part:'suggest',previous}});
      assert.equal(response.status,200);
      return response.json();
    };
    const {job}=await start(null);
    assert.equal((await start(null)).job,job);
    assert.equal(w.read('job.json').count,1);
    const jobUrl=api+'/job/'+job, status=jobUrl+'?page=photos&part=suggest';
    w.write('job.json',{...w.read('job.json'),state:'done',message:'Suggestions ready.'});
    const outage=listing==='failed'?'pages-off.json':'hold-next.json';
    w.write(outage,true);
    try{
      const result=await w.request(status,{signal:AbortSignal.timeout(3500)});
      assert.equal(result.status,200);
      assert.equal((await result.json()).message,'Suggestions ready.');
      if(listing==='stalled')assert.ok(!fs.existsSync(path.join(w.own,'listing-held.json')));
    }finally{
      w.write('release-listing.json',true);
    }
    if(listing==='stalled')w.write('pages-off.json',true);
    assert.equal((await w.web(status)).status,401);
    assert.equal((await w.request(jobUrl+'/stop',{body:{page:'photos',part:'suggest'}})).status,503);

    // A separately accepted listing can identify a different scope for this job.
    w.write('pages-off.json',false);
    w.write('job-listing.json','listed');
    w.write('job.json',{...w.read('job.json'),scope:{part:'other'}});
    assert.equal((await w.request(page)).status,200);
    assert.equal((await w.request(status)).status,404);
    assert.equal((await w.request(jobUrl+'/stop',{body:{page:'photos',part:'suggest'}})).status,404);
  });
}

test('an unanswered unlisted job reports failure and accepts a retry',async t=>{
  const w=await world(t);
  w.write('job-listing.json','omitted');
  const start=async previous=>{
    const response=await w.request(api+'/action',{body:{page:'photos',part:'suggest',previous}});
    assert.equal(response.status,200);
    return response.json();
  };
  const {job}=await start(null);
  assert.equal(job,'attempt-1');
  const status=api+'/job/'+job+'?page=photos&part=suggest';
  assert.equal((await (await w.request(status)).json()).state,'working');
  assert.equal((await start(null)).job,job);
  assert.equal(w.read('job.json').count,1);

  w.write('jobs-off.json',true);
  w.write('job.json',{...w.read('job.json'),state:'failed'});
  const failed=await w.request(status);
  assert.equal(failed.status,200);
  assert.deepEqual(await failed.json(),{state:'failed',message:'The add-on did not answer.',refresh:false});
  assert.equal((await start(job)).job,'attempt-2');
  assert.equal(w.read('job.json').count,2);
});

test('an open client can start again after a restart loses its unlisted acknowledgement',async t=>{
  const w=await world(t);
  w.write('job-listing.json','omitted');
  const start=()=>w.request(api+'/action',{body:{page:'photos',part:'suggest',previous:null}});
  const initial=await start();
  assert.equal(initial.status,200);
  const {job}=await initial.json();
  assert.equal(job,'attempt-1');
  const status=api+'/job/'+job+'?page=photos&part=suggest';
  assert.equal((await w.request(status)).status,200);

  // The add-on finishes while the notebook is down. The original session stays open.
  w.write('job.json',{...w.read('job.json'),state:'done'});
  w.write('jobs-off.json',true);
  await w.restart();
  assert.equal((await w.request(status)).status,404);
  const listing=await w.request(page);
  assert.equal(listing.status,200);
  const model=await listing.json();
  assert.equal(model.jobs,undefined);
  assert.ok(model.parts.some(part=>part.id==='suggest'));

  const retry=await start();
  assert.equal(retry.status,200);
  assert.equal((await retry.json()).job,'attempt-2');
  assert.equal(w.read('job.json').count,2);
});

test('a reload and start again before acknowledgement invokes an unlisted action once',async t=>{
  const w=await world(t);
  w.write('job-listing.json','omitted');
  w.write('hold-action.json',true);
  w.write('action-calls.json',0);
  const start=()=>w.request(api+'/action',{body:{page:'photos',part:'suggest',previous:null}});
  const first=start();
  let second;
  try{
    for(let i=0;i<200&&!w.read('action-calls.json');i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(w.read('action-calls.json'),1);
    assert.equal((await (await w.request(page)).json()).jobs,undefined);
    second=start();
    // Wait for the next page command to finish so the duplicate reaches the start guard.
    const other=await w.request(api+'/action',{body:{page:'photos',part:'other',previous:null}});
    assert.equal((await other.json()).state,'done');
  }finally{
    w.write('release-action.json',true);
  }
  const replies=await Promise.all([first,second].map(async request=>(await request).json()));
  assert.equal(w.read('action-calls.json'),1);
  assert.deepEqual(replies.map(reply=>reply.job),['held-1','held-1']);
});

test('a second quick submission from the same button finishes while the first reply is held',async t=>{
  const w=await world(t);
  w.write('quick-held.json',false);
  const submit=answer=>w.request(api+'/action',{body:{page:'photos',part:'other',previous:null,input:{answer}}});
  const first=submit('Apricot');
  let deadline;
  try{
    for(let i=0;i<200&&!w.read('quick-held.json');i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(w.read('quick-held.json'),true);
    const second=submit('Blueberry').then(async reply=>[reply.status,(await reply.json()).message]);
    const timeout=new Promise((_,reject)=>{
      deadline=setTimeout(()=>reject(new Error('Blueberry did not finish while Apricot was held')),2000);
    });
    assert.deepEqual(await Promise.race([second,timeout]),[200,'Blueberry']);
    assert.equal(w.read('quick-Blueberry.json'),'Blueberry');
    assert.equal(fs.existsSync(path.join(w.own,'quick-Apricot.json')),false);
  }finally{
    clearTimeout(deadline);
    w.write('release-quick.json',true);
    const reply=await first;
    assert.equal(reply.status,200);
    assert.equal((await reply.json()).message,'Apricot');
  }
  assert.equal(w.read('quick-Apricot.json'),'Apricot');
});

for(const listing of ['omitted','empty','other']){
  test(`an acknowledged job reports progress and can retry with an ${listing} job listing`,async t=>{
    const w=await world(t);
    w.write('job-listing.json',listing);
    const start=previous=>w.request(api+'/action',{body:{page:'photos',part:'suggest',previous}});
    const initial=await start(null);
    assert.equal(initial.status,200);
    assert.equal((await initial.json()).job,'attempt-1');
    const jobs=await (await w.request(page)).json();
    assert.deepEqual(jobs.jobs,{omitted:undefined,empty:[],other:[{part:'other',job:'other-attempt'}]}[listing]);
    const job=api+'/job/attempt-1',scope='?page=photos&part=suggest';
    const observed=await w.request(job+scope);
    assert.equal(observed.status,200);
    assert.equal(readActionReply(await observed.json(),{observation:true}).message,'Looking at photos.');
    assert.equal((await w.request(job+'?page=photos&part=other')).status,404);
    assert.equal((await w.web(job+scope)).status,401);
    assert.equal((await w.request(job+'/stop',{body:{page:'photos',part:'suggest'}})).status,404);
    w.write('job.json',{...w.read('job.json'),state:'failed',message:'Could not suggest photos.'});
    assert.equal((await (await w.request(job+scope)).json()).message,'Could not suggest photos.');
    assert.equal((await start('unknown-attempt')).status,409);
    const retried=await start('attempt-1');
    assert.equal(retried.status,200);
    assert.equal((await retried.json()).job,'attempt-2');
    assert.equal((await w.request(job+scope)).status,404);
    w.write('job.json',{...w.read('job.json'),state:'done',message:'Suggestions ready.'});
    const result=await w.request(api+'/job/attempt-2'+scope);
    assert.equal(result.status,200);
    assert.equal((await result.json()).message,'Suggestions ready.');
    assert.equal(w.read('job.json').count,2);
  });
}

test('a per-file job recovers and stops only under its original file and action',async t=>{
  const w=await world(t);
  const file=path.join(w.own,'image.png');fs.writeFileSync(file,'picture');
  const entry={id:'one',title:'Picture',path:file,actions:[{id:'scan',action:'analyze'}]};
  w.write('files.json',[entry,{...entry,id:'two'}]);
  const scope={part:'set',file:'one',fileAction:'scan'};
  const start=()=>w.request(api+'/action',{body:{page:'photos',...scope,previous:null}});
  const replies=await Promise.all([start(),start()].map(async res=>(await res).json()));
  assert.deepEqual(replies.map(reply=>reply.job),['attempt-1','attempt-1']);
  await w.restart();
  const cookie=await w.login();
  const model=readAddonPage(await (await w.web(page,{cookie})).json());
  assert.deepEqual(model.jobs,[{...scope,job:'attempt-1'}]);
  const route=api+'/job/attempt-1';
  const stop=selection=>w.web(route+'/stop',{cookie,body:{page:'photos',...selection}});
  assert.equal((await stop({...scope,file:'two'})).status,404);
  assert.equal((await (await w.web(route+'?'+new URLSearchParams({page:'photos',...scope}),{cookie})).json()).state,'working');
  assert.equal(readActionReply(await (await stop(scope)).json(),{observation:true}).message,'Stopped.');
  assert.equal(w.read('job.json').count,1);
});

test('an upload that settled keeps its result if temporary cleanup fails',async t=>{
  const w=await world(t);
  const rm=fs.promises.rm;
  const staging=[];
  const cleanup=t.mock.method(fs.promises,'rm',async(file,...args)=>{
    if(!path.basename(file).startsWith('godspeed-addon-upload-'))return rm(file,...args);
    staging.push(file);
    throw Object.assign(new Error('Staging cleanup failed.'),{code:'EIO'});
  });
  try{
    for(const [name,state] of [['fail.png','failed'],['photo.png','done']]){
      const form=new FormData();form.set('file',new Blob(['picture']),name);
      const response=await w.request(files+'/upload/photo',{body:form});
      assert.equal(response.status,200);
      assert.equal((await response.json()).state,state);
    }
    assert.equal(staging.length,2);
    assert.equal(await (await w.request(files+'/item/adopted')).text(),'picture');
  }finally{
    cleanup.mock.restore();
    await Promise.all(staging.map(dir=>rm(dir,{recursive:true,force:true})));
  }
});

test('a stat failure after opening a listed file ends the request and leaves the service running',async t=>{
  const w=await world(t);
  const archive=path.join(w.own,'photos.zip');
  fs.writeFileSync(archive,'archive');
  const open=fs.promises.open;
  const opened=t.mock.method(fs.promises,'open',async(file,...args)=>{
    const handle=await open(file,...args);
    if(file===archive){
      const stat=handle.stat.bind(handle);
      let calls=0;
      handle.stat=()=>{
        if(++calls===1)return stat();
        throw Object.assign(new Error('Cannot stat file.'),{code:'EIO'});
      };
    }
    return handle;
  });
  try{
    const response=await w.request(files+'/archive');
    assert.equal(response.status,400);
    await response.json();
  }finally{
    opened.mock.restore();
  }
  assert.equal(await (await w.request(files+'/archive')).text(),'archive');
});

test('a step that carries an action runs that action, and no other action through the steps part',async t=>{
  const w=await world(t);
  const listing=await (await w.request(page)).json();
  assert.deepEqual(listing.parts.find(part=>part.id==='way').steps,[
    {title:'Choose',state:'done'},{title:'Make',state:'current',action:'make',sub:'Next up'},{title:'Bad',state:'todo'},
  ]);
  const run=body=>w.request(api+'/action',{body:{page:'photos',part:'way',previous:null,input:{},...body}});
  const reply=await run({action:'make'});
  assert.equal(reply.status,200);
  assert.equal((await reply.json()).message,'make undefined');
  assert.equal((await run({action:'suggest'})).status,404);
  assert.equal((await run({})).status,404);
});

test('a file action icon is carried only when it is remove',async t=>{
  const w=await world(t);
  const photo=path.join(w.own,'photo.png');
  fs.writeFileSync(photo,'photo');
  w.write('files.json',[{id:'one',title:'One',path:photo,actions:[
    {id:'drop',action:'drop',icon:'remove'},{id:'keep',action:'keep',icon:'sparkle'},{id:'plain',action:'plain'},
  ]}]);
  const body=await (await w.request(page)).json();
  const actions=body.parts[0].files[0].actions;
  assert.deepEqual(actions.map(action=>[action.id,action.icon]),[['drop','remove'],['keep',undefined],['plain',undefined]]);
  readAddonPage(body);
});

test('a download keeps the ending of the file on disk without doubling it',()=>{
  const disposition=(title,file)=>fileHeaders({title,path:file,mediaType:'image/jpeg'},true)['Content-Disposition'];
  assert.equal(disposition('1. First photo','/data/a.jpg'),'attachment; filename="1. First photo.jpg"');
  assert.equal(disposition('Download all photos','/data/photos.zip'),'attachment; filename="Download all photos.zip"');
  assert.equal(disposition('beach.JPG','/data/a.jpg'),'attachment; filename="beach.JPG"');
  assert.equal(disposition('Notes','/data/notes'),'attachment; filename="Notes"');
  assert.equal(disposition('Strand \u00fcber','/data/a.jpg'),'attachment; filename="Strand _ber.jpg"; filename*=UTF-8\'\'Strand%20%C3%BCber.jpg');
});

test('served downloads of a single photo and the archive carry the file ending',async t=>{
  const w=await world(t);
  const photo=path.join(w.own,'raw.jpg');
  fs.writeFileSync(photo,'picture');fs.writeFileSync(path.join(w.own,'photos.zip'),'archive');
  w.write('files.json',[{id:'one',title:'1. First photo',path:photo,mediaType:'image/jpeg'}]);
  const listing=(await (await w.request(page)).json()).parts[0];
  assert.equal((await w.request(listing.files[0].download)).headers.get('content-disposition'),'attachment; filename="1. First photo.jpg"');
  assert.equal((await w.request(listing.downloadAll.url)).headers.get('content-disposition'),'attachment; filename="photos.zip"');
});
