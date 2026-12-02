import test from 'node:test';
import assert from 'node:assert/strict';
import {readAddonPage,readActionReply,readChoices,readDiscussions} from '../shared/addon-wire.mjs';

for(const [name,read,extra] of [
  ['choices',readChoices,{}],
  ['discussions',readDiscussions,{prompt:'Prepare for the date.'}],
]){
  test(`reads bounded ${name} as literal data`,()=>{
    const row={id:'first',title:'<b>First</b>',...extra};
    const five=Array.from({length:5},(_,i)=>({...row,id:'option-'+i}));
    assert.deepEqual(read(five),five);
    assert.deepEqual(read([]),[]);
    for(const invalid of [
      null,{},[null],[{title:row.title,...extra}],[{id:row.id,...extra}],
      [{...row,id:'has spaces'}],[{...row,title:' '}],[{...row,title:'x'.repeat(121)}],
      [{...row,html:'<b>First</b>'}],[row,row],[...five,row],
      ...(name==='discussions'?[[{id:row.id,title:row.title}],[{...row,prompt:' '}],[{...row,prompt:'x'.repeat(501)}]]:[]),
    ]) assert.throws(()=>read(invalid));
  });
}

test('only questions can carry choices and terminal readers reject questions',()=>{
  const reply={state:'ask',message:'Which?',choices:[{id:'first',title:'First'}]};
  assert.equal(readActionReply(reply),reply);
  assert.throws(()=>readActionReply({...reply,state:'done'}));
  assert.throws(()=>readActionReply(reply,{terminal:true}));
  assert.throws(()=>readActionReply({...reply,choices:[{title:'First'}]}));
});

test('projected people rows validate declared discussions',()=>{
  const row={id:'contact-id',name:'Ada',discussions:[{id:'prepare',title:'Prepare',prompt:'Think together.'}]};
  const page={id:'dates',title:'Dates',parts:[{kind:'people',people:[row,{id:'another-contact',name:'Bea'}]}]};
  assert.equal(readAddonPage(page),page);
  assert.throws(()=>readAddonPage({...page,parts:[{kind:'people',people:[{...row,discussions:[{id:'prepare'}]}]}]}));
});

test('photo progress metadata and fixed action input cross the public page wire',()=>{
  const progress={kind:'steps',id:'photo-progress',steps:[
    {id:'lead',fileId:'generation-2-lead',title:'First photo: Ready',status:'done',state:'done'},
    {id:'dressed-up',title:'Dressed up: Could not make',status:'failed',failure:'checks',reason:'The face did not match.',state:'todo'},
  ]};
  const retry={kind:'action',id:'photos-redo-dressed-up',title:'Retry',action:'photos-redo-dressed-up',input:{scene:'dressed-up',app:''}};
  const page={id:'photos',title:'Photos',parts:[progress,retry]};
  assert.equal(readAddonPage(page),page);
  for(const invalid of [
    {...progress,steps:[{...progress.steps[0],id:'bad id'}]},
    {...progress,steps:[{...progress.steps[0],fileId:'bad id'}]},
    {...progress,steps:[{...progress.steps[0],status:'checking'}]},
    {...progress,steps:[{...progress.steps[0],reason:{html:'no'}}]},
    {...retry,input:{scene:'dressed-up',attempt:2}},
  ]) assert.throws(()=>readAddonPage({...page,parts:[invalid]}));
});

test('an observed question belongs to a valid job and a notebook phase',()=>{
  const question={state:'ask',message:'Choose',job:'attempt-1',phase:'9be9daa9-45dd-4662-afe7-f2fc9bab0646',choices:[{id:'keep',title:'Keep'}]};
  assert.equal(readActionReply(question,{observation:true}),question);
  for(const invalid of [{phase:undefined},{phase:'from-the-addon'},{job:undefined},{job:'..'},{choices:[{id:'keep'}]}]){
    assert.throws(()=>readActionReply({...question,...invalid},{observation:true}));
  }
  assert.throws(()=>readActionReply(question,{terminal:true}));
});
