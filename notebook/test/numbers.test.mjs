import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {personalOperation} from '../core/personal-operations.mjs';
import {readNumber} from '../core/numbers.mjs';
import {entryData,schemaFor} from '../core/trackers.mjs';

test('both marks are read: thousands and decimals, with or without a unit word',()=>{
 for(const [text,want] of [['1.234,5',1234.5],['1,234.5',1234.5],['82,4',82.4],['82.4',82.4],['8,000 steps',8000],['10,250,000',10250000],['1.250.000',1250000],['1 234,5',1234.5],["1'234.5",1234.5],['-3,5',-3.5],['0,250',0.25],['12,5 kg',12.5]])
  assert.equal(readNumber(text),want,text);
 for(const bad of ['abc','1,2,3','1.234,5.6','','12 apples and 3'])assert.throws(()=>readNumber(bad),/Expected a number/,bad);
});

test('one mark and exactly three digits is decided by the range, the numbers already kept, then the language, else asked',()=>{
 assert.throws(()=>readNumber('10,250'),/Is "10,250" 10250 or 10\.25\? Write it as 10250 or as 10\.25\./);
 assert.equal(readNumber('10,250',{language:'en'}),10250);assert.equal(readNumber('10,250',{language:'de'}),10.25);
 assert.equal(readNumber('10.250',{language:'en'}),10.25);assert.equal(readNumber('10.250',{language:'de'}),10250);
 assert.equal(readNumber('10,250',{min:0,max:20}),10.25,'the range decides first');
 assert.equal(readNumber('10,250',{max:20,language:'en'}),10.25);
 assert.equal(readNumber('10,250',{earlier:[9800,10100,11000],language:'de'}),10250,'earlier values decide before the language');
 assert.equal(readNumber('82,500',{earlier:[82.1,82.4]}),82.5);
});

test('a tracker takes "10,250" steps as 10250 where earlier days were thousands, and a weight "82,4" as 82.4',()=>{
 const steps={name:'Steps',field_schema:schemaFor({unit:'steps'})};
 assert.deepEqual(entryData(steps,{value:'10,250'},{language:'en',earlier:{value:[8000,9000]}}),{value:10250});
 assert.deepEqual(entryData(steps,{value:'8,000 steps'}),{value:8000});
 assert.throws(()=>entryData(steps,{value:'10,250'}),/10250 or 10\.25/);
});

function setup(t,language){
 const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-numbers-'))),query=new QueryService(store);
 t.after(()=>fs.rmSync(store.root,{recursive:true,force:true}));
 store.save('settings',{id:'installation',owner:'local',timezone:'UTC',...(language?{language}:{})});
 return {store,query,operation:input=>personalOperation({store,query},input)};
}
test('a health CSV keeps "8,000" and names the rows it left out',t=>{
 const {store,operation}=setup(t,'en');
 const content='date,steps,weight_kg,mood\n2026-12-20,"8,000","82,4",fine\n2026-12-21,"10,250",81,\n2026-12-22,x,80.5,\n';
 const answer=operation({type:'health-import-csv',source:'Fictional CSV',content});
 const value=(day,metric)=>store.list('health_observations').find(o=>o.observed_on===day&&o.metric===metric)?.value;
 assert.equal(value('2026-12-20','steps'),8000);assert.equal(value('2026-12-20','weight_kg'),82.4);assert.equal(value('2026-12-21','steps'),10250);
 assert.equal(answer.imported,5);
 assert.deepEqual(answer.left_out.map(x=>[x.day,x.column,x.value]),[['2026-12-20','mood','fine'],['2026-12-22','steps','x']]);
 assert.equal(answer.left_out_count,2);assert.match(answer.note,/2026-12-22 steps "x"/);
});
test('a health CSV asks about an unclear value instead of guessing',t=>{
 const {store,operation}=setup(t);
 const answer=operation({type:'health-import-csv',source:'Fictional CSV',content:'date,steps\n2026-12-20,"10,250"\n2026-12-21,900\n'});
 assert.equal(answer.imported,1);assert.equal(answer.left_out.length,1);assert.equal(answer.left_out[0].value,'10,250');assert.match(answer.note,/unclear/);
});
