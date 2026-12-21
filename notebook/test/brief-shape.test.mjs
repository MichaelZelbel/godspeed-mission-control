// The brief's shape (2.0.0-beta.44, ticket 06): the writer's answer is checked and rendered by the
// program, which owns every option number and every link. Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkDraft, renderBrief, ENGLISH_LABELS} from '../core/brief-shape.mjs';

const labels = ENGLISH_LABELS;
const likelihoods = ['almost certain', 'likely', 'even chance', 'unlikely', 'remote'];
const item = (id, o = {}) => ({id, source: 'rss', kind: 'news', at: '2026-12-10T05:00:00Z', from: 'Outlet ' + id, what: 'Story ' + id, link: 'https://example.test/' + id, ...o});
const items = [item('n1'), item('n2'), item('m1', {source: 'gmail', kind: 'mail', from: 'Anna', link: ''}), item('w1'), item('w2'), item('d1'), item('d2', {from: 'Calendar'}), item('d3')];
const opt = (text, cost = 'two hours', risk = 'low') => ({text, cost, risk});
const sample = () => ({
  main: [
    {headline: 'A rival launched a kit', happened: {text: 'A rival shipped a kit like yours.', cites: ['n1', 'm1']}, means: {text: 'Your launch loses its edge.', likelihood: 'likely'},
     options: [opt('Launch this week'), opt('Wait for the video'), opt('Drop the price')], recommend: {option: 1, why: 'Speed beats polish here.', when: 'Decide by Friday.'}},
    {headline: 'Your landlord wrote', happened: {text: 'The lease ends in March.', cites: ['m1', 'n1', 'n2']}, means: {text: 'You must answer soon.', likelihood: 'almost certain'},
     options: [opt('Renew'), opt('Leave')], recommend: {option: 2, why: 'Rent is rising.', when: 'This month.'}}
  ],
  world: [{area: 'Personal AI', quiet: false, stake: false, text: 'A new model came out.', cites: ['w1']}, {area: 'VRChat', quiet: true, stake: false, text: 'Only a patch note.', cites: ['w2']}],
  day: [{text: 'Call at 10:00.', cites: ['d2'], stake: false}, {text: 'Pay the invoice.', cites: ['d1'], stake: false}, {text: 'Dentist at 16:00.', cites: [], stake: false}],
  more: 0
});
const render = (draft, limit) => renderBrief(draft, {items, labels, limit});
const check = (draft, extra = {}) => checkDraft(draft, {items, labels, limit: {words: 1200}, likelihoods, ...extra});

test('the sample renders in order with options 1 to 5 and links by first citation', () => {
  assert.deepEqual(check(sample()), []);
  const r = render(sample());
  const t = r.text;
  const at = s => { const i = t.indexOf(s); assert.ok(i >= 0, 'missing: ' + s); return i; };
  const order = ['A rival launched a kit', 'What happened. A rival shipped a kit like yours. [1] (Anna)', 'What it means (judgment, likely). Your launch loses its edge.', 'Options', '1. Launch this week',
    '3. Drop the price', 'Recommendation: option 1. Speed beats polish here. Decide by Friday.', 'Your landlord wrote', '4. Renew', '5. Leave', 'Recommendation: option 5. Rent is rising. This month.',
    'Personal AI: A new model came out. [3]', 'VRChat: Quiet. Only a patch note. [4]', 'Call at 10:00. [5]', 'Pay the invoice. [6]', 'Dentist at 16:00.', 'Sources:', 'Answer an option by its number.'].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.deepEqual(r.options.map(o => o.n), [1, 2, 3, 4, 5]);
  assert.deepEqual(r.options.map(o => o.main), [1, 1, 1, 2, 2]);
  assert.equal(r.options[3].headline, 'Your landlord wrote');
  assert.match(t, /1\. Launch this week\. Cost: two hours\. Risk: low\./);
  assert.equal(r.dropped, 0);
  assert.equal(new Set(t.match(/^\d+\. /gm)).size, 5);
});

test('a second citation of the same item reuses its number; an item without a link shows its sender', () => {
  const r = render(sample());
  assert.match(r.text, /The lease ends in March\. \(Anna\) \[1\]\[2\]/);
  assert.deepEqual(r.links.map(l => [l.n, l.id, l.url]), [[1, 'n1', 'https://example.test/n1'], [2, 'n2', 'https://example.test/n2'], [3, 'w1', 'https://example.test/w1'], [4, 'w2', 'https://example.test/w2'], [5, 'd2', 'https://example.test/d2'], [6, 'd1', 'https://example.test/d1']]);
  const sources = r.text.split('Sources:\n')[1];
  assert.match(sources, /\[1\] Outlet n1, https:\/\/example\.test\/n1/);
  assert.match(sources, /\[5\] Calendar, https:\/\/example\.test\/d2/);
  assert.ok(!/Anna, /.test(sources));
  assert.ok(!/\[\d+\] Anna/.test(r.text));
});

test('one item cited twice in a line is marked once', () => {
  const d = sample();
  d.day[0].cites = ['n1', 'n2', 'n1'];
  assert.match(render(d).text, /Call at 10:00\. \[1\]\[2\]\n/);
});

test('the result lists the options and the cited ids', () => {
  const r = render(sample());
  assert.deepEqual(r.cited, ['n1', 'm1', 'n2', 'w1', 'w2', 'd2', 'd1']);
  assert.equal(r.options[0].text, 'Launch this week');
  assert.equal(r.options[0].cost, 'two hours');
  assert.ok(r.size.words > 50 && r.size.chars > r.size.words);
});

test('the same draft and items give the same text; no address but the Sources list; plain text only', () => {
  assert.equal(render(sample()).text, render(sample()).text);
  const t = render(sample()).text, body = t.split('Sources:')[0];
  assert.ok(!/https?:|www\./.test(body));
  assert.ok(!t.includes('\u2014') && !/^#|\|/m.test(t));
});

test('each refusal comes back for its own bad draft', () => {
  const bad = fn => { const d = sample(); fn(d); return check(d); };
  const one = (errors, re) => { assert.equal(errors.length, 1, errors.join(' | ')); assert.match(errors[0], re); };
  one(bad(d => d.main.push({...d.main[1]}, {...d.main[1]})), /at most 3 main items/);
  one(bad(d => d.main[0].options = [opt('Only one')]), /at least 2 options/);
  one(bad(d => d.main[0].options[1].cost = ''), /both a cost and a risk/);
  one(bad(d => d.main[0].options[1].risk = '  '), /both a cost and a risk/);
  one(bad(d => d.main[0].recommend.option = 4), /one of its own options, 1 to 3/);
  one(bad(d => d.main[1].recommend.option = 0), /one of its own options, 1 to 2/);
  one(bad(d => d.main[0].means.likelihood = 'probably'), /likelihood "probably" is not allowed/);
  one(bad(d => d.main[0].happened.cites = []), /must cite at least one/);
  one(bad(d => d.main[0].happened.cites = ['nope']), /cites "nope"/);
  one(bad(d => d.world[0].cites = ['ghost']), /World line 1 cites "ghost"/);
  one(bad(d => d.main[0].happened.text = 'See https://x.test now.'), /no web address/);
  one(bad(d => d.day[0].text = 'Visit www.x.test'), /no web address/);
  one(bad(d => d.world[1].text = 'Quiet \u2014 mostly.'), /no em dash/);
  assert.ok(bad(d => d.main[0].means.likelihood = 'likely, see https://x.test').some(e => /no web address/.test(e)));
  one(checkDraft((() => { const d = sample(); d.main[0].means.likelihood = 'likely www.x.test'; return d; })(), {items, labels}), /no web address/);
  assert.match(check(null)[0], /JSON object/);
});

test('coverage notices are refused in fields that receive labels or citations', () => {
  const fields = [
    d => [d.main[0], 'headline'],
    d => [d.main[0].happened, 'text'],
    d => [d.main[0].means, 'text'],
    d => [d.main[0].means, 'likelihood'],
    ...['text', 'cost', 'risk'].map(key => d => [d.main[0].options[0], key]),
    ...['why', 'when'].map(key => d => [d.main[0].recommend, key]),
    d => [d.world[0], 'area'],
    d => [d.world[1], 'text'],
    d => [d.day[0], 'text'],
  ];
  for (const field of fields) {
    const draft = sample();
    const [row, key] = field(draft);
    row[key] = 'Your promises could not be checked today.';
    assert.ok(check(draft).includes('Leave check coverage notices to the program.'), key);
  }
});

test('main items alone over the limit are refused', () => {
  const d = sample();
  d.main[0].happened.text = 'word '.repeat(1300);
  const errors = check(d);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /main items alone are \d+ words, over the limit of 1200/);
});

test('over the limit, unmarked day lines go first, then world lines; stake lines and main items stay', () => {
  const d = sample();
  d.main[0].happened.text = 'word '.repeat(300);
  d.day = [{text: 'Day keep. ' + 'x '.repeat(20), cites: [], stake: true}, {text: 'Day one. ' + 'x '.repeat(20), cites: ['d1']}, {text: 'Day two. ' + 'x '.repeat(20), cites: ['d3']}];
  d.world[0].stake = true;
  const full = render(d), all = full.size.words;
  // room for everything but the last unmarked day line
  let r = render(d, {words: all - 1});
  assert.equal(r.dropped, 1);
  assert.ok(!r.text.includes('Day two.') && r.text.includes('Day one.') && r.text.includes('Day keep.'));
  assert.match(r.text, /Not shown here: 1 more from today; ask me and I'll tell you\./);
  assert.ok(!r.links.some(l => l.id === 'd3'), 'a dropped line leaves no link behind');
  // both unmarked day lines, then the unmarked world line
  r = render(d, {words: 330});
  assert.ok(!r.text.includes('Day one.') && !r.text.includes('Day two.') && !r.text.includes('VRChat'));
  assert.ok(r.text.includes('Day keep.') && r.text.includes('Personal AI') && r.text.includes('Your landlord wrote') && r.text.includes('A rival launched a kit'));
  assert.match(r.text, /Not shown here: 3 more from today; ask me and I'll tell you\./);
  assert.equal(r.dropped, 3);
  // too small for anything: still never a main item or a stake line
  r = render(d, {words: 10});
  assert.ok(r.text.includes('Day keep.') && r.text.includes('Personal AI') && r.text.includes('Your landlord wrote'));
  assert.equal(r.options.length, 5);
  assert.equal(r.dropped, 3);
});

test('the writer\'s own "more" count is added to the dropped count', () => {
  const d = sample();
  d.more = 4;
  assert.match(render(d).text, /Not shown here: 4 more from today; ask me and I'll tell you\./);
  d.day.forEach(x => { x.text += ' ' + 'pad '.repeat(700); });
  const r = render(d, {words: 1200});
  assert.equal(r.dropped, 2);
  assert.match(r.text, /Not shown here: 6 more from today; ask me and I'll tell you\./);
});

test('a {chars: 2400} limit counts characters', () => {
  const d = sample();
  d.day = Array.from({length: 12}, (_, i) => ({text: 'Line ' + i + ' ' + 'y'.repeat(180), cites: [], stake: false}));
  const r = render(d, {chars: 2400});
  assert.ok(r.dropped > 0 && r.dropped < 12);
  assert.ok(r.size.chars <= 2400, 'body is ' + r.size.chars);
  assert.ok(r.size.words < 1200, 'words would not have dropped anything');
  assert.equal(render(d, {words: 1200}).dropped, 0);
  const alone = checkDraft({...d, main: [{...d.main[0], happened: {...d.main[0].happened, text: 'y'.repeat(2600)}}], day: []}, {items, labels, limit: {chars: 2400}, likelihoods});
  assert.match(alone.join(' '), /characters, over the limit of 2400/);
});

test('a brief without options carries no reply hint and no Sources when nothing is cited', () => {
  const r = render({main: [], world: [], day: [{text: 'Quiet day.', cites: []}], more: 0});
  assert.equal(r.text, 'Quiet day.');
  assert.deepEqual(r.options, []);
});

// A quiet area's line carries the label once. A writer that began its own text with the label too made
// "Personal AI: Quiet. Quiet: no material new development" on a real install (13 December 2026).
test('a quiet world line says its label once, even when the writer starts with it', () => {
  const line = text => render({main: [], world: [{area: 'VRChat', quiet: true, stake: false, text, cites: []}], day: [], more: 0}).text;
  assert.equal(line('Quiet: no material new development.'), 'VRChat: Quiet. No material new development.');
  assert.equal(line('quiet. Only a patch note.'), 'VRChat: Quiet. Only a patch note.');
  assert.equal(line('Quiet.'), 'VRChat: Quiet.');
  assert.equal(line('Quietly, a patch note.'), 'VRChat: Quiet. Quietly, a patch note.', 'a word that only starts like the label stays');
  assert.equal(render({main: [], world: [{area: 'VRChat', quiet: true, stake: false, text: 'Ruhig: nichts Neues.', cites: []}], day: [], more: 0}, undefined).text,
    'VRChat: Quiet. Ruhig: nichts Neues.', 'only this brief\'s own label is taken off');
});
