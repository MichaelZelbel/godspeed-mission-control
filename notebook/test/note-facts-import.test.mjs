import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {CONFLICT_UNCHOSEN,FACT_CHANGED,NOTE_CHANGED,NOTE_GONE,NOTE_HIDDEN,PERSON_GONE,NEEDS_PREVIEW,QUOTE_GONE,TWO_VALUES,UNSUPPORTED_VALUE,citesNote,quoteSupports} from '../core/note-facts.mjs';
import {visibleRows} from '../core/visibility.mjs';

// "Import from a note" on a person's profile (core/note-facts.mjs): the owner picks one saved note,
// Godspeed reads only that note for facts it says about that one person, and nothing is written
// until they tick what to keep. A note already processed is read again on purpose, a value that
// disagrees with one they have is saved only as a replacement they chose, and a note or a profile
// that moved on since the preview saves nothing at all.

const NOTE = [
  'Coffee with Ada',
  '',
  'Ada Fictionalsson is a staff engineer at Fictional Labs now.',
  'Her mastodon is https://example.invalid/@adafictional and she says the best way to reach her is ada@example.invalid.',
  'Marco Fictionalini, who sat with us, runs the Thursday board games group.',
  'Ada mentioned the Fictional Harbour Choir; she is not in it.',
].join('\n');

const tmp = (t, prefix) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => fs.rmSync(root, {recursive: true, force: true})); return root; };

// One notebook, one person, one note already processed, and a stand-in model that answers whatever
// the test hands it and remembers what it was asked.
function notebook(t, {content = NOTE} = {}) {
  const root = tmp(t, 'godspeed-note-import-');
  const store = new Store(root, {device: 'local'}), query = new QueryService(store);
  const asked = [];
  let reply = {facts: []};
  const domains = new Domains(query, {provider: async request => { asked.push(request); return reply; }});
  store.save('settings', {id: 'installation', owner: 'local', timezone: 'UTC'});
  const person = store.save('contacts', {name: 'Ada Fictionalsson', aliases: ['Ada']});
  const other = store.save('contacts', {name: 'Marco Fictionalini'});
  const note = store.save('notes', {title: 'Coffee with Ada', content, processing_status: 'processed', processed_at: new Date().toISOString()});
  return {root, store, query, domains, person, other, note: () => store.get('notes', note.id), asked,
    answer: facts => { reply = {facts}; }, raw: value => { reply = value; },
    preview: input => domains.invoke('preview-note-facts', {contact_id: person.id, note_id: note.id, ...input}),
    save: input => domains.invoke('import-note-facts', {contact_id: person.id, note_id: note.id, ...input}),
    claims: () => query.rows('claims').filter(c => c.subject_type === 'contact' && c.subject_id === person.id && !c.removed_at),
  };
}
const quoting = text => { assert.ok(NOTE.includes(text), 'the fixture quotes the note: ' + text); return text; };
const EMPLOYER = quoting('Ada Fictionalsson is a staff engineer at Fictional Labs now.');
const HANDLE = quoting('Her mastodon is https://example.invalid/@adafictional');
const EMAIL = quoting('the best way to reach her is ada@example.invalid');
const employerFact = {label: 'Employer', value: 'Fictional Labs', attribute: 'employer', category_slug: 'professional', evidence_quote: EMPLOYER};
const handleFact = {label: 'Mastodon', value: 'https://example.invalid/@adafictional', attribute: 'social-handle', category_slug: 'communication', evidence_quote: HANDLE};
const emailFact = {label: 'Email', value: 'ada@example.invalid', attribute: 'email', category_slug: 'communication', evidence_quote: EMAIL};
const ticked = fact => ({key: fact.key, label: fact.label, value: fact.value, attribute: fact.attribute, category_slug: fact.category_slug, evidence_quote: fact.evidence_quote,
  replaces: fact.existing.map(e => ({claim_id: e.claim_id, claim_hash: e.claim_hash}))});

test('a note already processed is read again on request, and its social links are offered under Contact & Communication', async t => {
  const nb = notebook(t);
  nb.answer([employerFact, handleFact, emailFact]);
  const preview = await nb.preview();
  assert.equal(nb.asked.length, 1, 'the chosen note is read once');
  assert.equal(nb.asked[0].note.id, nb.note().id, 'only the chosen note is sent');
  assert.equal(nb.asked[0].person.name, 'Ada Fictionalsson');
  assert.deepEqual(preview.facts.map(f => [f.attribute, f.value, f.category_slug]), [
    ['employer', 'Fictional Labs', 'professional'],
    ['social-handle', 'https://example.invalid/@adafictional', 'communication'],
    ['email', 'ada@example.invalid', 'communication'],
  ]);
  // The note's own words travel with each proposal, and nothing is saved by looking.
  assert.deepEqual(preview.facts.map(f => f.evidence_quote), [EMPLOYER, HANDLE, EMAIL]);
  for (const fact of preview.facts) assert.equal(citesNote(nb.note(), fact.evidence_quote), true);
  assert.equal(preview.facts.every(f => f.conflict === false), true);
  assert.equal(nb.claims().length, 0, 'a preview writes nothing');
  assert.equal(nb.note().processing_status, 'processed', 'and changes nothing about the note');
});

test('only the ticked facts are saved, each with the note as its source', async t => {
  const nb = notebook(t);
  nb.answer([employerFact, handleFact, emailFact]);
  const preview = await nb.preview();
  const result = await nb.save({note_fingerprint: preview.note.fingerprint, facts: [ticked(preview.facts[0]), ticked(preview.facts[1])]});
  assert.equal(result.saved, 2);
  assert.equal(result.replaced, 0);
  const saved = nb.claims();
  assert.deepEqual(saved.map(c => c.attribute).sort(), ['employer', 'social-handle']);
  assert.equal(saved.some(c => c.attribute === 'email'), false, 'the fact left unticked was not saved');
  for (const claim of saved) {
    assert.equal(claim.source_type, 'note');
    assert.equal(claim.source_id, nb.note().id, 'the profile can open the note it came from');
    assert.equal(citesNote(nb.note(), claim.evidence_quote), true, 'with the note\'s own words beside it');
    assert.equal(claim.valid_to ?? null, null);
  }
  // The sections are the profile's own: a handle is filed under Contact & Communication.
  const slots = nb.query.rows('fact_slots').filter(s => s.subject_type === 'contact' && s.subject_id === nb.person.id);
  assert.equal(slots.find(s => s.attribute === 'social-handle').category_slug, 'communication');
  assert.equal(nb.asked.length, 1, 'saving asks no AI');
});

test('a fact the note gives someone else, or a group they only mentioned, is never offered', async t => {
  const nb = notebook(t);
  nb.answer([
    {label: 'Runs', value: 'Thursday board games group', attribute: 'runs', subject: 'Marco Fictionalini',
      evidence_quote: quoting('Marco Fictionalini, who sat with us, runs the Thursday board games group.')},
    {label: 'Employer', value: 'Fictional Labs', attribute: 'employer', subject: nb.other.id, evidence_quote: EMPLOYER},
    employerFact,
  ]);
  const preview = await nb.preview();
  assert.deepEqual(preview.facts.map(f => f.value), ['Fictional Labs']);
  assert.equal(preview.facts[0].attribute, 'employer');
});

test('a fact whose quote is not in the note is dropped, and an answer that quotes nothing of it is refused', async t => {
  const nb = notebook(t);
  nb.answer([{label: 'Hobby', value: 'Free climbing', attribute: 'hobbies', evidence_quote: 'Ada climbs every weekend.'}, employerFact]);
  assert.deepEqual((await nb.preview()).facts.map(f => f.value), ['Fictional Labs']);
  nb.answer([{label: 'Hobby', value: 'Free climbing', attribute: 'hobbies', evidence_quote: 'Ada climbs every weekend.'}]);
  await assert.rejects(nb.preview(), /cites text absent/);
  assert.equal(nb.claims().length, 0);
});

test('a value the profile already holds is left out, under any of its kind\'s names', async t => {
  const nb = notebook(t);
  // Filed earlier under another name of the same kind (core/fields.mjs): "works-at" is "employer".
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Works at', attribute: 'works-at', value: 'Fictional Labs'});
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Work email', attribute: 'work-email', value: 'ADA@example.invalid'});
  nb.answer([employerFact, emailFact, handleFact]);
  const preview = await nb.preview();
  assert.deepEqual(preview.facts.map(f => f.value), ['https://example.invalid/@adafictional']);
  assert.equal(preview.left_out, 2, 'the two it already has are counted, not offered');
});

test('a disagreement starts as a conflict with the value on the profile, and is saved only as a chosen replacement', async t => {
  const nb = notebook(t);
  const old = nb.domains.writeFact({contact_id: nb.person.id, label: 'Employer', attribute: 'employer', value: 'Fictional Ferries'});
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Hobby', attribute: 'hobbies', value: 'Sailing'});
  nb.answer([employerFact]);
  const preview = await nb.preview();
  assert.equal(preview.facts.length, 1);
  assert.equal(preview.facts[0].conflict, true);
  assert.deepEqual(preview.facts[0].existing.map(e => e.value), ['Fictional Ferries']);
  assert.equal(preview.facts[0].existing[0].claim_id, old.facts[0].claimId);
  // Ticked without choosing to replace, it is refused and nothing is written.
  await assert.rejects(nb.save({note_fingerprint: preview.note.fingerprint, facts: [{...ticked(preview.facts[0]), replaces: []}]}),
    error => error.message === CONFLICT_UNCHOSEN && error.code === 'CONFLICT');
  assert.deepEqual(nb.claims().filter(c => c.attribute === 'employer').map(c => c.value), ['Fictional Ferries']);
  // Chosen, the new value is current and the old one is kept as history, dated, not deleted.
  const result = await nb.save({note_fingerprint: preview.note.fingerprint, facts: [ticked(preview.facts[0])]});
  assert.equal(result.saved, 1);assert.equal(result.replaced, 1);
  const employers = nb.claims().filter(c => c.attribute === 'employer');
  assert.deepEqual(employers.filter(c => !c.valid_to).map(c => c.value), ['Fictional Labs']);
  const history = employers.find(c => c.valid_to);
  assert.equal(history.value, 'Fictional Ferries');
  assert.equal(history.removed_at ?? null, null, 'the previous value is history, not gone');
  assert.equal(history.closure_evidence.source_id, nb.note().id, 'and says what ended it');
  // An unrelated entry of the owner's own is untouched.
  assert.deepEqual(nb.claims().filter(c => c.attribute === 'hobbies').map(c => [c.value, c.valid_to ?? null]), [['Sailing', null]]);
});

test('a note or a profile that moved on since the preview saves nothing', async t => {
  const nb = notebook(t);
  nb.answer([employerFact, handleFact]);
  const preview = await nb.preview();
  const chosen = [ticked(preview.facts[0]), ticked(preview.facts[1])];
  await assert.rejects(nb.save({facts: chosen}), error => error.message === NEEDS_PREVIEW && error.code === 'CONFLICT');
  await assert.rejects(nb.save({note_fingerprint: 'not-the-fingerprint', facts: chosen}),
    error => error.message === NOTE_CHANGED && error.code === 'CONFLICT');
  // The note is edited after the preview: its words may no longer say this.
  nb.store.save('notes', {id: nb.note().id, content: NOTE.replace('staff engineer at Fictional Labs', 'on sabbatical')}, nb.note()._hash);
  await assert.rejects(nb.save({note_fingerprint: preview.note.fingerprint, facts: chosen}),
    error => error.message === NOTE_CHANGED && error.code === 'CONFLICT');
  assert.equal(nb.claims().length, 0, 'not one of the ticked facts was written');
  // A quote that left the note is refused even when the fingerprint is the one of the note now.
  const now = (await nb.domains.invoke('preview-note-facts', {contact_id: nb.person.id, note_id: nb.note().id})).note.fingerprint;
  await assert.rejects(nb.save({note_fingerprint: now, facts: [ticked(preview.facts[0])]}),
    error => error.message === QUOTE_GONE && error.code === 'CONFLICT');
  assert.equal(nb.claims().length, 0);
});

test('a value chosen for replacement that changed since the preview saves nothing', async t => {
  const nb = notebook(t);
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Employer', attribute: 'employer', value: 'Fictional Ferries'});
  nb.answer([employerFact, handleFact]);
  const preview = await nb.preview();
  const chosen = [ticked(preview.facts[0]), ticked(preview.facts[1])];
  // The owner changed that value on the profile in the meantime.
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Employer', attribute: 'employer', value: 'Fictional Harbour Authority'});
  await assert.rejects(nb.save({note_fingerprint: preview.note.fingerprint, facts: chosen}),
    error => error.message === FACT_CHANGED && error.code === 'CONFLICT');
  assert.deepEqual(nb.claims().filter(c => !c.valid_to).map(c => c.value).sort(), ['Fictional Harbour Authority'],
    'the handle it would also have saved was not written either');
});

test('the same save sent twice records each fact once', async t => {
  const nb = notebook(t);
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Employer', attribute: 'employer', value: 'Fictional Ferries'});
  nb.answer([employerFact, handleFact]);
  const preview = await nb.preview();
  const chosen = [ticked(preview.facts[0]), ticked(preview.facts[1])];
  const first = await nb.save({note_fingerprint: preview.note.fingerprint, facts: chosen});
  assert.equal(first.saved, 2);
  // The retry carries the same selection, including the value it replaced, which is now history.
  const again = await nb.save({note_fingerprint: preview.note.fingerprint, facts: chosen});
  assert.equal(again.saved, 0);
  assert.equal(again.already_recorded, 2);
  assert.deepEqual(nb.claims().filter(c => !c.valid_to).map(c => c.value).sort(), ['Fictional Labs', 'https://example.invalid/@adafictional']);
  assert.equal(nb.claims().filter(c => c.attribute === 'employer').length, 2, 'one current value and one history row');
});

test('two values of one at-a-time fact cannot both be ticked', async t => {
  const nb = notebook(t);
  nb.answer([employerFact, {...employerFact, value: 'Fictional Ferries', evidence_quote: EMPLOYER}]);
  const preview = await nb.preview();
  assert.equal(preview.facts.length, 2);
  await assert.rejects(nb.save({note_fingerprint: preview.note.fingerprint, facts: preview.facts.map(ticked)}), new RegExp(TWO_VALUES));
  assert.equal(nb.claims().length, 0);
});

test('a note hidden from assistants, a trashed one, and a person who is gone are not imported from', async t => {
  const nb = notebook(t);
  nb.answer([employerFact]);
  const id = nb.note().id;
  nb.store.save('notes', {id, ai_visibility: 'hidden'}, nb.note()._hash);
  await assert.rejects(nb.preview(), error => error.message === NOTE_HIDDEN);
  nb.store.save('notes', {id, ai_visibility: 'visible', is_trashed: true}, nb.note()._hash);
  await assert.rejects(nb.preview(), error => error.message === NOTE_GONE);
  nb.store.save('notes', {id, is_trashed: false}, nb.note()._hash);
  await assert.rejects(nb.domains.invoke('preview-note-facts', {contact_id: 'nobody', note_id: id}), error => error.message === PERSON_GONE);
  assert.equal(nb.asked.length, 0, 'no hidden or missing source is ever read to a model');
});

test('an answer that is not a fact list says the AI could not be used, and writes nothing', async t => {
  const nb = notebook(t);
  nb.raw({suggestions: []});
  await assert.rejects(nb.preview(), /AI/);
  assert.equal(nb.claims().length, 0);
});

test('a replacement in a private section keeps that section, its name and its privacy', async t => {
  const nb = notebook(t);
  // The owner keeps where Ada works in a section of their own, marked private.
  nb.store.save('profile_categories', {slug: 'work-in-confidence', name: 'Work, in confidence', contact_id: nb.person.id, visibility_scope: 'private'});
  const old = nb.domains.writeFact({contact_id: nb.person.id, label: 'Where she works', attribute: 'employer', value: 'Fictional Ferries', category_slug: 'work-in-confidence'});
  const before = nb.query.rows('fact_slots').find(s => s.attribute === 'employer');
  assert.equal(before.category_slug, 'work-in-confidence');
  assert.equal(visibleRows(nb.query, 'claims').some(c => c.id === old.facts[0].claimId), false, 'a private section is not given to assistants');
  // The model proposes the new employer into a section of its own choosing.
  nb.answer([employerFact]);
  const preview = await nb.preview();
  assert.equal(preview.facts[0].conflict, true);
  assert.equal(preview.facts[0].category_slug, 'work-in-confidence', 'the preview shows where it will really go');
  assert.equal(preview.facts[0].label, 'Where she works', 'under the name the owner gave it');
  await nb.save({note_fingerprint: preview.note.fingerprint, facts: [ticked(preview.facts[0])]});
  const after = nb.query.rows('fact_slots').find(s => s.attribute === 'employer');
  assert.equal(after.category_slug, 'work-in-confidence', "the section stays the owner's");
  assert.equal(after.label, 'Where she works');
  const saved = nb.claims().find(c => c.value === 'Fictional Labs');
  assert.equal(visibleRows(nb.query, 'claims').some(c => c.id === saved.id), false, 'and the new value is as private as the one it replaced');
});

test('a kind kept under another name keeps that section, its name and "show to assistants" when its fixed name takes over', async t => {
  const nb = notebook(t);
  nb.store.save('profile_categories', {slug: 'work-in-confidence', name: 'Work, in confidence', contact_id: nb.person.id, visibility_scope: 'private'});
  // An imported fact, filed under one of the kind's other names before the notebook had one fixed
  // name per kind, in the owner's private section and off the list assistants are read unasked.
  nb.store.save('fact_slots', {subject_type: 'contact', subject_id: nb.person.id, contact_id: nb.person.id,
    attribute: 'works-at', label: 'Works at', category_slug: 'work-in-confidence', cardinality: 'one', show_to_agent: false});
  nb.store.save('claims', {subject_type: 'contact', subject_id: nb.person.id, attribute: 'works-at',
    value: 'Fictional Ferries', valid_from: null, valid_to: null, cardinality: 'one', origin: 'menerio_import'});
  assert.equal(nb.query.rows('profile_facts').find(f => f.attribute === 'works-at').label, 'Works at');
  nb.answer([employerFact]);
  const preview = await nb.preview();
  assert.equal(preview.facts[0].category_slug, 'work-in-confidence');
  assert.equal(preview.facts[0].label, 'Works at', 'the preview shows the name the owner gave it');
  await nb.save({note_fingerprint: preview.note.fingerprint, facts: [ticked(preview.facts[0])]});
  // The first value under the fixed name carries all three over, the deliberate "no" included.
  const canonical = nb.query.rows('fact_slots').find(s => s.attribute === 'employer');
  assert.equal(canonical.category_slug, 'work-in-confidence');
  assert.equal(canonical.label, 'Works at');
  assert.equal(canonical.show_to_agent, false, 'and stays off the list it is read unasked from');
});

test('a fact with its own setting row keeps its own "show to assistants", whatever the import says', async t => {
  const nb = notebook(t);
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Where she works', attribute: 'employer', value: 'Fictional Ferries', category_slug: 'professional'});
  const own = nb.query.rows('fact_slots').find(s => s.attribute === 'employer');
  nb.store.save('fact_slots', {id: own.id, show_to_agent: false}, own._hash);
  nb.answer([employerFact]);
  const preview = await nb.preview();
  await nb.save({note_fingerprint: preview.note.fingerprint, facts: [ticked(preview.facts[0])]});
  const after = nb.query.rows('fact_slots').find(s => s.attribute === 'employer');
  assert.equal(after.show_to_agent, false, 'the canonical row decides, as it did before');
  assert.equal(after.label, 'Where she works');
});

test('a fact keeps "both are true" from its own setting row after every value of it was deleted', async t => {
  const nb = notebook(t);
  const first = nb.domains.writeFact({contact_id: nb.person.id, label: 'Favourite cafe', attribute: 'favourite_cafe', value: 'The Fictional Bean', cardinality: 'many'});
  assert.equal(nb.query.rows('fact_slots').find(s => s.attribute === 'favourite_cafe').cardinality, 'many');
  // Every value of it is gone ("Was wrong"), but the owner's "both are true" setting row stays.
  const written = nb.store.get('claims', first.facts[0].claimId);
  nb.store.save('claims', {id: written.id, removed_at: new Date().toISOString()}, written._hash);
  assert.equal(nb.claims().filter(c => c.attribute === 'favourite_cafe').length, 0);
  nb.domains.writeFact({contact_id: nb.person.id, label: 'Favourite cafe', attribute: 'favourite_cafe', value: 'Harbour Fictional'});
  nb.answer([{label: 'Favourite cafe', value: 'The Fictional Bean', attribute: 'favourite_cafe', evidence_quote: EMPLOYER}]);
  const preview = await nb.preview();
  assert.equal(preview.facts[0].conflict, false, 'a kind that keeps every value never competes with itself');
  await nb.save({note_fingerprint: preview.note.fingerprint, facts: [ticked(preview.facts[0])]});
  assert.deepEqual(nb.claims().filter(c => c.attribute === 'favourite_cafe' && !c.valid_to).map(c => c.value).sort(),
    ['Harbour Fictional', 'The Fictional Bean'], 'both are kept, as the setting row says');
});

test('a link the quote does not hold is dropped, and refused if a request asks for it anyway', async t => {
  const nb = notebook(t);
  // The sentence is the note's own, but the profile it names is not: the path differs from what the
  // note says, and another path is another account.
  const invented = {label: 'Mastodon', value: 'https://example.invalid/@AdaFictional', attribute: 'social-handle', category_slug: 'communication', evidence_quote: HANDLE};
  nb.answer([invented, handleFact]);
  const preview = await nb.preview();
  assert.deepEqual(preview.facts.map(f => f.value), ['https://example.invalid/@adafictional'],
    'the invented link is left out; the one the note really holds stays');
  // The scheme and host may be written in any case; the path may not.
  assert.equal(quoteSupports('HTTPS://Example.Invalid/@adafictional', HANDLE), true);
  assert.equal(quoteSupports('https://example.invalid/@adafictional', HANDLE), true);
  assert.equal(quoteSupports('https://example.invalid/@adafictional2', HANDLE), false);
  assert.equal(quoteSupports('ada@example.invalid', EMAIL), true);
  assert.equal(quoteSupports('ada.other@example.invalid', EMAIL), false);
  // A date the note writes another way is still supported by it: nothing exact is claimed there.
  assert.equal(quoteSupports('2026-06-03', 'She starts on 3 June 2026.'), true);
  await assert.rejects(nb.save({note_fingerprint: preview.note.fingerprint,
    facts: [{label: 'Mastodon', value: 'https://example.invalid/@AdaFictional', attribute: 'social-handle', evidence_quote: HANDLE, replaces: []}]}),
    new RegExp(UNSUPPORTED_VALUE));
  assert.equal(nb.claims().length, 0);
});

test('a note longer than what the model is given says so with its proposals', async t => {
  const long = NOTE + '\n' + 'Filler about the harbour. '.repeat(1200);
  assert.ok(long.length > 20000);
  const nb = notebook(t, {content: long});
  nb.answer([employerFact]);
  const preview = await nb.preview();
  assert.equal(preview.note.truncated, true);
  assert.equal(nb.asked[0].note.text.length, 20000, 'only the first 20,000 characters are read');
  const short = notebook(t);
  short.answer([employerFact]);
  assert.equal((await short.preview()).note.truncated, false);
});
