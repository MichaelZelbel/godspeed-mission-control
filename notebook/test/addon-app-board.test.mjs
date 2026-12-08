import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {validatePages} from '../core/addon-notebook.mjs';
import {publicPartFiles} from '../server/addon-files.mjs';

const photo=path.resolve('fictional-private-photo.jpg');

test('the add-on app board is bounded, sanitised and defaults every supplied photo to selected',()=>{
  const raw={format:1,menu:{title:'Wingman'},pages:[{id:'apps',title:'My apps',parts:[{
    kind:'app-board',id:'apps',instruction:'Drag apps to arrange them.',assistantName:'Wingman',
    sections:[{id:'in-use',title:'In use',apps:[{id:'feeld',name:'Feeld',url:'https://feeld.co',source:'Suggested by Wingman',
      assessment:{why:'It fits.',watch:'Smaller pool.',checked:true,source:'feeld.co'},
      fields:[{id:'about',label:'About',input:'textarea',value:'Hello\nthere',language:'English',proposal:'Hallo',conversation:[{role:'assistant',text:'Try German.'}]}],
      formatAdvice:'Square crop suggested.'}]}],
    files:[{id:'photo-one',title:'Photo one',path:photo,mediaType:'image/jpeg'}],uploads:[{kind:'photo',title:'Add photo',action:'app-photo-upload'}],
    actions:{add:'app-add',move:'app-move',savePatch:'app-save-patch',remove:'app-remove',restore:'app-restore',talk:'app-talk',useText:'app-use-text'},
  }]}]};
  const part=validatePages(raw).pages[0].parts[0];
  assert.equal(part.kind,'app-board');
  assert.deepEqual(part.sections[0].apps[0].photoIds,['photo-one']);
  assert.equal(part.sections[0].apps[0].fields[0].value,'Hello\nthere');
  assert.equal(part.sections[0].apps[0].fields[0].input,'textarea');
  assert.equal(part.sections[0].apps[0].url,'https://feeld.co');
  assert.equal(part.files[0].path,photo);
  assert.equal(part.actions.talk,'app-talk');
  const browser={...part,...publicPartFiles(part,'/api/addons/wingman/pages/apps/files/apps')};
  assert.equal(browser.files[0].preview,'/api/addons/wingman/pages/apps/files/apps/item/photo-one');
  assert.equal(JSON.stringify(browser).includes(photo),false);
});

test('the app board drops unsafe links, duplicate app ids, undeclared commands and the full-profile Save',()=>{
  const model=validatePages({format:1,pages:[{id:'apps',title:'Apps',parts:[{
    kind:'app-board',id:'apps',sections:[
      {id:'one',title:'One',apps:[{id:'same',name:'First',url:'javascript:alert(1)'}]},
      {id:'two',title:'Two',apps:[{id:'same',name:'Second'}]},
    ],actions:{add:'app-add',save:'app-save',other:'not-allowed'},
  }]}]});
  const part=model.pages[0].parts[0];
  assert.equal(part.sections[0].apps[0].url,'');
  assert.equal(part.sections[1].apps.length,0);
  assert.deepEqual(part.actions,{add:'app-add'});
});
