import test from 'node:test';
import assert from 'node:assert/strict';
import {readSection,writeSection} from '../core/addon-fields.mjs';

// A field bound to a heading that itself ends in "#" (## Level #): Markdown reads a closing "#" as
// decoration, so the bound name "Level #" used to find nothing: it saved, read back blank, and a second
// heading was added each time.
const note='# Page\n\n## Level #\n\nold level\n\n## Other\n\nkeep me\n';

test('a section whose heading ends in # reads back by the name the add-on bound',()=>{
 assert.equal(readSection(note,'Level #'),'old level');
 assert.equal(readSection(note,'level #'),'old level');
 assert.equal(readSection(note,'Other'),'keep me');
});

test('writing it replaces the section instead of adding a second heading, and reads back',()=>{
 const written=writeSection(note,'Level #','new level');
 assert.equal((written.match(/^## Level/gm)||[]).length,1);
 assert.equal(readSection(written,'Level #'),'new level');
 assert.equal(readSection(written,'Other'),'keep me');
 const again=writeSection(written,'Level #','newer level');
 assert.equal((again.match(/^## Level/gm)||[]).length,1);
 assert.equal(readSection(again,'Level #'),'newer level');
});

test('a section that is not there yet is added once with the heading as bound',()=>{
 const written=writeSection('# Page\n','Level #','first');
 assert.equal(readSection(written,'Level #'),'first');
 assert.equal((writeSection(written,'Level #','second').match(/^## Level/gm)||[]).length,1);
});

test('a plain heading with a closing #-sequence still answers to its plain name',()=>{
 assert.equal(readSection('## Goals ##\n\ntext\n','Goals'),'text');
});
