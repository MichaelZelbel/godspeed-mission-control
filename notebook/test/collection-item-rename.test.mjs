import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';

// A renamed collection item shows its new name when opened again, also after two quick renames and a reload.
const schema=[{key:'name',label:'Name',type:'text',primary:true},{key:'note',label:'Note',type:'text'}];
const open=root=>{const store=new Store(root,{device:'pc'});return {store,query:new QueryService(store)};};
const item=(query,id)=>query.rows('collection_items').find(r=>r.id===id);
const rename=(query,name,extra={})=>query.executeAsync({table:'collection_items',operation:'update',values:{data:{name,...extra}},filters:[['eq','id','i1']]});

test('a renamed item shows the new name in its data and title, after quick double renames and a reload',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-item-rename-'));
  let {store,query}=open(root);
  store.save('collections',{id:'c1',name:'Things',field_schema:schema});
  store.save('collection_items',{id:'i1',collection_id:'c1',data:{name:'Old name',note:'keep'}});
  await rename(query,'New name',{note:'keep'});
  assert.deepEqual([item(query,'i1').title,item(query,'i1').data],['New name',{name:'New name',note:'keep'}]);
  await Promise.all([rename(query,'First',{note:'keep'}),rename(query,'Second',{note:'keep'})]);
  assert.deepEqual([item(query,'i1').title,item(query,'i1').data],['Second',{name:'Second',note:'keep'}]);
  ({store,query}=open(root));
  assert.deepEqual([item(query,'i1').title,item(query,'i1').data],['Second',{name:'Second',note:'keep'}]);
});
