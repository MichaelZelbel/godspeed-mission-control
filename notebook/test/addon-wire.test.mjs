import {readAddonPage} from '../shared/addon-page.mts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readActionReply,readChoices,readDiscussions,readPublicFileAction} from '../shared/addon-wire.mjs';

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

test('an observed question belongs to a valid job and a notebook phase',()=>{
  const question={state:'ask',message:'Choose',job:'attempt-1',phase:'9be9daa9-45dd-4662-afe7-f2fc9bab0646',choices:[{id:'keep',title:'Keep'}]};
  assert.equal(readActionReply(question,{observation:true}),question);
  for(const invalid of [{phase:undefined},{phase:'from-the-addon'},{job:undefined},{job:'..'},{choices:[{id:'keep'}]}]){
    assert.throws(()=>readActionReply({...question,...invalid},{observation:true}));
  }
  assert.throws(()=>readActionReply(question,{terminal:true}));
});

test('an app board keeps literal app data and only authenticated file URLs',()=>{
  const file={id:'photo-one',title:'Photo one',state:'',download:'/api/addons/wingman/pages/apps/files/apps/item/photo-one?download=1',preview:'/api/addons/wingman/pages/apps/files/apps/item/photo-one',actions:[]};
  const part={kind:'app-board',id:'apps',title:'',instruction:'Drag apps to arrange them.',assistantName:'Wingman',
    sections:[{id:'in-use',title:'In use',empty:'No apps here.',apps:[{id:'feeld',name:'Feeld',url:'https://feeld.co',source:'Suggested by Wingman',
      assessment:{why:'It fits.',watch:'Smaller pool.',checked:true,source:'feeld.co'},
      fields:[{id:'about',label:'About',value:'Hello',hint:'',language:'English',proposal:'Hallo',conversation:[{role:'assistant',text:'Try German.'}]}],
      photoIds:['photo-one'],formatAdvice:'Square crop suggested.'}]}],files:[file],uploads:[{kind:'photo',title:'Add photo',url:'/api/addons/wingman/pages/apps/files/apps/upload/photo'}],
    actions:{add:'app-add',move:'app-move',savePatch:'app-save-patch',remove:'app-remove',restore:'app-restore',talk:'app-talk',useText:'app-use-text'}};
  const page={id:'apps',title:'My apps',parts:[part]};
  assert.equal(readAddonPage(page),page);
  assert.throws(()=>readAddonPage({...page,parts:[{...part,actions:{savePatch:'has spaces'}}]}));
  assert.throws(()=>readAddonPage({...page,parts:[{...part,sections:[{...part.sections[0],apps:[{...part.sections[0].apps[0],photoIds:['not-listed']}]}]}]}));
  assert.throws(()=>readAddonPage({...page,parts:[{...part,actions:{...part.actions,save:'app-save'}}]}));
});

test('projected people rows validate discussions and optional presentation',()=>{
  const row={id:'contact-id',name:'Ada',note:'<b>Arrive early</b>',app:'feeld',open_tab:'profile',discussions:[{id:'prepare',title:'Prepare',prompt:'Think together.'}]};
  const page={id:'dates',title:'Dates',parts:[{kind:'people',people:[row,{id:'another-contact',name:'Bea'}]}]};
  assert.equal(readAddonPage(page),page);
  for (const fields of [
    {note:{}}, {note:null}, {app:{}}, {app:'<b>feeld</b>'},
    {open_tab:{}}, {open_tab:'timeline'},
  ]) assert.throws(()=>readAddonPage({...page,parts:[{kind:'people',people:[{...row,...fields}]}]}));
});

test('a public file action accepts the remove icon and nothing else',()=>{
  const action={id:'drop',title:'Remove',confirm:true};
  assert.deepEqual(readPublicFileAction({...action,icon:'remove'}),{...action,icon:'remove'});
  assert.deepEqual(readPublicFileAction(action),action);
  for(const icon of ['sparkle','',null,1])assert.throws(()=>readPublicFileAction({...action,icon}));
});
