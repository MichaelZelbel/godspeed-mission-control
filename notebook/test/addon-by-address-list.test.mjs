import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import net from 'node:net';
import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {createService} from '../server/main.mjs';
import {Addons,listAddons} from '../core/addons-install.mjs';
import {plainTitle} from '../shared/plain-title.mjs';
// #1735: an add-on added by its address (owner/repository) and bringing a page is named by /api/addons and
// `godspeed addon list`, with its page's title, so the menu has an entry that opens /addons/<id>/.
// The add-on repositories are local folders: nothing reaches GitHub.
const git=(cwd,...args)=>execFileSync('git',['-c','user.email=t@t','-c','user.name=t',...args],{cwd,stdio:'pipe'});
const bin=fileURLToPath(new URL('../bin/godspeed.mjs',import.meta.url));
const freePort=()=>new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port));});});
const SLEEP=['-e','setInterval(()=>{},1e6)'];
async function remote(base,owner,name,page){
  const dir=path.join(base,'remotes',owner,name+'.git');fs.mkdirSync(path.join(dir,'bin'),{recursive:true});
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name,bin:{[name]:'bin/'+name+'.mjs'}}));
  fs.writeFileSync(path.join(dir,'bin',name+'.mjs'),"const v=process.argv[2];process.exit(v==='setup'||v==='check'?0:1);");
  if(page)fs.writeFileSync(path.join(dir,'page.json'),JSON.stringify({command:[process.execPath,...SLEEP],port:await freePort(),title:page}));
  git(dir,'init','-q');git(dir,'add','-A');git(dir,'commit','-qm','one');
}
async function world(){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'addon-address-')),root=path.join(base,'mission');fs.mkdirSync(root);
  await remote(base,'someone','shop','Shop of Someone');
  await remote(base,'acme','demo','The Demo page');
  const catalog=path.join(base,'catalog.json');
  fs.writeFileSync(catalog,JSON.stringify([{id:'demo',name:'the Demo',aliases:['the demo'],repository:'acme/demo',description:'A test add-on.'}]));
  return {base,root,catalog,url:'file://'+path.join(base,'remotes')+'/',folder:id=>path.join(root,'.godspeed','addons',id)};
}
const cli=(w,...args)=>JSON.parse(execFileSync(process.execPath,[bin,...args],{env:{...process.env,GODSPEED_WORKSPACE:w.root,GODSPEED_ADDON_CATALOG:w.catalog},encoding:'utf8'}));
const forget=(w,id)=>{fs.rmSync(w.folder(id),{recursive:true,force:true});const file=path.join(w.root,'.godspeed','addons','added.json'),added=JSON.parse(fs.readFileSync(file,'utf8'));delete added[id];fs.writeFileSync(file,JSON.stringify(added));};

test('an add-on added by its address is listed by the notebook and by the command, with its page title, and goes when it goes',async t=>{
  const w=await world(),previous={base:process.env.GODSPEED_ADDON_BASE,catalog:process.env.GODSPEED_ADDON_CATALOG};
  process.env.GODSPEED_ADDON_BASE=w.url;process.env.GODSPEED_ADDON_CATALOG=w.catalog;
  const service=await createService({root:w.root,port:0}),base='http://127.0.0.1:'+service.address.port;
  t.after(async()=>{await service.close();for(const [key,value] of Object.entries({GODSPEED_ADDON_BASE:previous.base,GODSPEED_ADDON_CATALOG:previous.catalog}))if(value===undefined)delete process.env[key];else process.env[key]=value;fs.rmSync(w.base,{recursive:true,force:true});});
  const add=async addon=>(await fetch(base+'/api/addons/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({addon,confirmed:true})})).json();
  const listed=async()=>(await (await fetch(base+'/api/addons')).json()).addons;
  assert.equal((await add('someone/shop')).state,'added');
  // The built-in add-on is added by its address too (acme/demo is the list's own repository).
  assert.equal((await add('acme/demo')).state,'added');

  const entries=await listed(),ids=entries.map(e=>e.id).sort();
  assert.deepEqual(ids,['demo','someone--shop']);
  const shop=entries.find(e=>e.id==='someone--shop');
  assert.equal(shop.name,'Shop of Someone');assert.equal(shop.installed,true);assert.equal(shop.byAddress,true);
  assert.deepEqual(shop.page,{title:'Shop of Someone',path:'/addons/someone--shop/'});
  // The built-in one keeps its entry as it was: once, under the list's name, not marked as added by address.
  const demo=entries.find(e=>e.id==='demo');
  assert.equal(demo.name,'the Demo');assert.equal(demo.byAddress,undefined);assert.equal(demo.page.path,'/addons/demo/');

  const command=cli(w,'addon','list');
  assert.deepEqual(command.map(e=>e.id).sort(),['demo','someone--shop']);
  assert.equal(command.find(e=>e.id==='someone--shop').name,'Shop of Someone');
  assert.equal(command.find(e=>e.id==='someone--shop').page.path,'/addons/someone--shop/');

  forget(w,'someone--shop');
  assert.deepEqual((await listed()).map(e=>e.id),['demo']);
  assert.deepEqual(cli(w,'addon','list').map(e=>e.id),['demo']);
});

test('a title another party wrote is plain text, bounded, and the entry leads only to its own /addons/<id>/',()=>{
  const hostile=[
    '<img src=x onerror=alert(1)>Shop<script>x</script>',
    'Safe\u202Etxt.exe\u2066hidden\u2069\u200Bzero\u0000nul\u0007bell',
    'a'.repeat(500),
    '   \n\t  ',
  ];
  for(const title of hostile){
    const plain=plainTitle(title,'fallback');
    assert.doesNotMatch(plain,/[<>]/);assert.doesNotMatch(plain,/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f]/u);
    assert.ok([...plain].length<=80,plain.length+' characters');assert.ok(plain.length>0);
  }
  assert.equal(plainTitle('   \n\t  ','fallback'),'fallback');
  assert.equal(plainTitle(42,'fallback'),'fallback');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'addon-hostile-'));
  const pages={'acme--evil':{title:hostile[0],path:'https://evil.example/steal'},'acme--long':{title:hostile[2],path:'//evil.example'}};
  fs.mkdirSync(path.join(root,'.godspeed','addons'),{recursive:true});
  fs.writeFileSync(path.join(root,'.godspeed','addons','added.json'),JSON.stringify({'acme--evil':{repository:'javascript:alert(1)',checked_at:'x'},'acme--long':{repository:'acme/long'},'Not Valid':{repository:'a/b'}}));
  const list=listAddons(root,{catalog:[],pages:{...pages,'Not Valid':{title:'x',path:'/x'}}});
  assert.deepEqual(list.map(e=>e.id),['acme--evil','acme--long']);
  for(const entry of list){
    assert.equal(entry.page.path,'/addons/'+entry.id+'/');assert.doesNotMatch(entry.name,/[<>]/);assert.ok([...entry.name].length<=80);
    assert.doesNotMatch(entry.description,/javascript|evil/);
  }
});

test('a damaged page.json or a damaged record leaves out only itself',async()=>{
  const w=await world(),{pageLinks}=await import('../core/addon-pages.mjs');
  const folder=id=>{fs.mkdirSync(w.folder(id),{recursive:true});return path.join(w.folder(id),'page.json');};
  const good={command:[process.execPath,...SLEEP],port:40001};
  fs.writeFileSync(folder('acme--fine'),JSON.stringify({...good,title:'Fine'}));
  fs.writeFileSync(folder('acme--broken'),'{not json');
  fs.writeFileSync(folder('acme--numbered'),JSON.stringify({...good,port:40002,title:42}));
  fs.writeFileSync(folder('acme--noport'),JSON.stringify({command:['x']}));
  const links=pageLinks(w.root);
  assert.deepEqual(Object.keys(links),['acme--fine']);
  const record=path.join(w.root,'.godspeed','addons','added.json');
  fs.writeFileSync(record,JSON.stringify({'acme--fine':{repository:'acme/fine',checked_at:'x'},'acme--broken':{},'acme--numbered':null,'acme--noport':'oops'}));
  assert.deepEqual(new Addons({root:w.root,catalog:[]}).list(links).map(e=>e.id),['acme--fine']);
  // A record that cannot be read does not take the list down either.
  for(const damaged of ['{broken','null','[1]','"text"']){
    fs.writeFileSync(record,damaged);
    assert.deepEqual(new Addons({root:w.root,catalog:[{id:'demo',name:'the Demo',repository:'acme/demo',description:'d'}]}).list(links).map(e=>e.id),['demo']);
  }
});
