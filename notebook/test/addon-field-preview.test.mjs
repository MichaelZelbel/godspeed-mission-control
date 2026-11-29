import test from 'node:test';
import assert from 'node:assert/strict';
import {previewFields} from '../core/addon-field-preview.mjs';

function page(content){
  const note={uid:'profile',content};
  const parts=[
    ['about','text','About','Profile.md'],
    ['alias','text','About','./Profile.md'],
    ['likes','list','Likes','Profile.md'],
    ['other','text','Other','Profile.md'],
  ];
  return new Map(parts.map(([id,kind,section,path])=>[
    id,{part:{id,kind,bind:{note:path,section}},note}
  ]));
}

const original='## About\r\n\r\nOld words.\r\n\r\n### Likes\r\n\r\n* tea  \r\n2. jam\r\n\r\n## Other\r\n\r\nKeep this.\r\n';

test('a nested list edit previews the enclosing text and its alias with the original Markdown style',()=>{
  const preview=previewFields(page(original),new Map([['likes',['tea','honey']]]));
  assert.deepEqual([...preview.affected.keys()],['about','alias','likes']);
  assert.deepEqual(preview.affected.get('likes').value,['tea','honey']);
  assert.equal(preview.affected.get('about').value,'Old words.\n\n### Likes\n\n* tea  \n2. honey');
  assert.equal(preview.affected.get('alias').value,preview.affected.get('about').value);
  assert.deepEqual([...preview.bodies],[['profile',original.replace('2. jam','2. honey')]]);
});

test('linked fields include a removed heading and distinguish it from an empty section',()=>{
  const preview=previewFields(page(original),new Map([['about','New words.']]));
  const likes=preview.affected.get('likes');
  assert.deepEqual([...preview.affected.keys()],['about','alias','likes']);
  assert.equal(likes.previous.heading,'### Likes\r');
  assert.equal(likes.next.heading,null);
  assert.deepEqual(likes.value,[]);
  assert.equal(preview.bodies.get('profile'),'## About\r\n\r\nNew words.\r\n\r\n## Other\r\n\r\nKeep this.\r\n');
});

test('overlapping explicit edits must all survive regardless of model order',()=>{
  const about='New words.\n\n### Likes\n\n- coffee';
  const requested=new Map([['likes',['coffee']],['about',about],['alias',about]]);
  const preview=previewFields(page(original),requested);
  assert.deepEqual([...preview.affected.values()].map(field=>field.explicit),[true,true,true]);
  assert.equal(preview.affected.get('about').value,about);
  requested.set('likes',['tea']);
  assert.throws(()=>previewFields(page(original),requested),/cannot be saved together/);
});

test('independent edits leave other fields alone and tolerate moved line offsets',()=>{
  const changes=new Map([['other','New elsewhere.']]);
  const preview=previewFields(page(original),changes);
  const latest='New introduction.\r\n\r\n'+original.replace('Old words.','Independent edit.');
  const current=previewFields(page(latest),changes);
  assert.deepEqual([...preview.affected.keys()],['other']);
  assert.deepEqual(current.affected,preview.affected);
  assert.equal(current.bodies.get('profile'),latest.replace('Keep this.','New elsewhere.'));
});

test('a newly created empty linked section changes the footprint even with no list items',()=>{
  const withoutLikes=original.replace(/### Likes[\s\S]+?(?=## Other)/,'');
  const preview=previewFields(page(withoutLikes),new Map([['about','New words.\n\n### Likes']]));
  const likes=preview.affected.get('likes');
  assert.equal(likes.previous.heading,null);
  assert.equal(likes.next.heading,'### Likes\r');
  assert.deepEqual(likes.value,[]);
});

test('an equal section under a different enclosing heading has a different footprint',()=>{
  const changes=new Map([['other','New elsewhere.']]);
  const preview=previewFields(page('# Profile\r\n'+original),changes);
  const current=previewFields(page('# Journal\r\n'+original),changes);
  assert.notDeepEqual(current.affected.get('other').previous,preview.affected.get('other').previous);
});
