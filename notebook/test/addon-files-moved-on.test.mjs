import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createService} from '../server/main.mjs';
// #1203, #1270: an add-on is the files that were fetched when the person said yes. When the files in its
// folder are moved to another version (a pull, a sync, a hand edit of the checkout) without the person adding
// the add-on again, its pages command, which would run the new code and show its new page titles, does not run.
const OLD='a'.repeat(40),NEW='b'.repeat(40);
const program=`import fs from 'node:fs';const w=process.env.GODSPEED_WORKSPACE,[,,verb]=process.argv;
if(verb==='pages'){fs.appendFileSync(w+'/pages-runs.txt','x');process.stdout.write(fs.readFileSync(new URL('./model.json',import.meta.url),'utf8'));}
else if(verb==='check')process.exit(3);`;
const model=title=>({format:1,menu:{title:'Menu '+title,icon:'heart'},pages:[{id:'profile',title:'Page '+title,parts:[{kind:'action',id:'go',title:'Go',action:'refresh',label:'Go'}]}]});
test('an add-on whose files moved to another version than the one added shows nothing and runs nothing until it is added again',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-addon-moved-')),copy=path.join(root,'.godspeed','addons','teston'),catalog=path.join(root,'catalog.json');
  fs.mkdirSync(path.join(copy,'.git','refs','heads'),{recursive:true});
  fs.writeFileSync(path.join(copy,'.git','HEAD'),'ref: refs/heads/main\n');fs.writeFileSync(path.join(copy,'.git','refs','heads','main'),OLD+'\n');
  fs.writeFileSync(path.join(copy,'teston.mjs'),program);fs.writeFileSync(path.join(copy,'model.json'),JSON.stringify(model('One')));
  fs.writeFileSync(path.join(root,'.godspeed','addons','added.json'),JSON.stringify({teston:{commit:OLD,checked_at:'2026-11-28T00:00:00Z'}}));
  fs.writeFileSync(catalog,JSON.stringify([{id:'teston',name:'the Teston',repository:'acme/teston',description:'Test.',setup:['teston.mjs','setup'],check:['teston.mjs','check'],remove:['teston.mjs','remove'],pages:['teston.mjs','pages']}]));
  const previous=process.env.GODSPEED_ADDON_CATALOG;process.env.GODSPEED_ADDON_CATALOG=catalog;
  const service=await createService({root,port:0,token:'fixture-token'}),base='http://127.0.0.1:'+service.address.port;
  const get=async route=>{const r=await fetch(base+route);return {status:r.status,body:await r.json().catch(()=>null)};};
  const runs=()=>fs.existsSync(path.join(root,'pages-runs.txt'))?fs.readFileSync(path.join(root,'pages-runs.txt'),'utf8').length:0;
  const menu=async()=>(await get('/api/addons')).body.addons.find(a=>a.id==='teston');
  try{
    assert.equal((await menu()).pages.title,'Menu One','the version that was added shows');
    assert.equal((await get('/api/addons/teston/pages/profile')).body.title,'Page One');
    // The files move on: a new version with new titles, and its HEAD is not the commit that was added.
    fs.writeFileSync(path.join(copy,'model.json'),JSON.stringify(model('Two')));fs.writeFileSync(path.join(copy,'.git','refs','heads','main'),NEW+'\n');
    const before=runs();
    const page=await get('/api/addons/teston/pages/profile');
    assert.notEqual(page.body?.title,'Page Two','the new version\'s page is not shown');
    assert.ok(!(await menu()).pages,'nor its menu entry');
    assert.equal(runs(),before,'and its pages command did not run');
    // Added again: the record names the new commit, and the new version shows.
    fs.writeFileSync(path.join(root,'.godspeed','addons','added.json'),JSON.stringify({teston:{commit:NEW,checked_at:'2026-12-30T00:00:00Z'}}));
    assert.equal((await get('/api/addons/teston/pages/profile')).body.title,'Page Two');
  }finally{await service.close();fs.rmSync(root,{recursive:true,force:true});if(previous===undefined)delete process.env.GODSPEED_ADDON_CATALOG;else process.env.GODSPEED_ADDON_CATALOG=previous;}
});
