import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { researchPath, researchSource } from './fixture-first-day.mjs';

const config = { model: 'scenario/fixture', key: 'synthetic-fixture-key' };
const source = name => fileURLToPath(new URL(name, import.meta.url));

async function start(t, scenario) {
  const dir = await mkdtemp(join(tmpdir(), 'scenario-ai-'));
  const ready = join(dir, 'port');
  const log = join(dir, 'requests');
  const child = scenario === 'telegram-language'
    ? spawn('python3', [source('telegram-through-hermes.py'), 'serve', '--cases',
      source('telegram-language-cases.json'), '--ready', ready, '--match-log', log])
    : spawn(process.execPath, [source('fixture-ai.mjs'), scenario, ready, log]);
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  child.stdin.end(JSON.stringify(config));
  let port;
  for (let attempt = 0; attempt < 100 && !port && child.exitCode === null; attempt++) {
    port = await readFile(ready, 'utf8').catch(() => '');
    if (!port) await delay(20);
  }
  assert.ok(port, 'fixture published its listening port');
  const url = 'http://127.0.0.1:' + port + '/v1';
  const headers = { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' };
  return {
    child, exited, url, headers,
    log: () => readFile(log, 'utf8'),
    send(messages, options = {}, auth = headers) {
      return fetch(url + '/chat/completions', {
        method: 'POST', headers: auth, signal: AbortSignal.timeout(2000),
        body: JSON.stringify({ model: config.model, messages, ...options }),
      });
    },
  };
}

const badCycleLine = 'Your paid subscription was renewed. STATUS_CODE_INTERNAL_27';

function discoveryWithBody(url) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { headers: { 'Content-Length': 2 }, signal: AbortSignal.timeout(2000) },
      response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
    request.end('{}');
  });
}

const user = content => ({ role: 'user', content });
const reply = async response => {
  assert.equal(response.status, 200);
  return (await response.json()).choices[0].message.content;
};

test('the update can discover and complete on the exact fixture model only', async t => {
  const fixture = await start(t, 'update-keeps-everything');
  assert.equal((await fetch(fixture.url + '/models')).status, 401);
  const models = await fetch(fixture.url + '/models', { headers: fixture.headers });
  assert.equal((await models.json()).data[0].id, config.model);
  const origin = new URL(fixture.url).origin;
  const nativeCatalog = await fetch(origin + '/api/v1/models', { headers: fixture.headers });
  assert.deepEqual(await nativeCatalog.json(), { models: [{ key: config.model, loaded_instances: [{ config: { context_length: 65536 } }] }] });
  for (const path of ['/v1/models/' + config.model, '/api/tags', '/v1/props', '/props', '/version']) {
    assert.equal((await fetch(origin + path, { headers: fixture.headers })).status, 422);
  }
  assert.equal((await fetch(origin + '/api/show', { headers: fixture.headers, method: 'POST' })).status, 422);
  assert.equal(await discoveryWithBody(fixture.url + '/models'), 422);
  const request = [user('Reply with the single word Hello.')];
  assert.equal(await reply(await fixture.send(request)), 'Hello');
  assert.equal((await fixture.send(request, { model: 'another-model' })).status, 422);
  assert.equal((await fixture.send(request, {}, { Authorization: 'Bearer unexpected-key' })).status, 422);
  assert.equal((await fixture.send([user('private unmatched request')])).status, 422);
  assert.equal(await fixture.log(), ['models anonymous', 'models discovery', 'models discovery',
    ...Array(7).fill('unmatched'), 'completion update-greeting', 'unmatched', 'unmatched', 'unmatched', ''].join('\n'));
  fixture.child.kill();
  await fixture.exited;
  await assert.rejects(() => fixture.send(request), /fetch failed/);
});

// The brief's writer answers in the brief's JSON shape and the program renders it (2.0.0-beta.44, ticket 14):
// the checks are given the rendered draft, one line under another, the program's Charm line after the
// writer's lines and the writer's "Next:" line last.
const writerLines = answer => JSON.parse(answer).day.map(line => line.text);
for (const scenario of ['briefing-breaks-a-rule', 'brief-asked-in-chat']) {
  test(scenario + ' drafts from eligible sources and verifies only that draft', async t => {
    const fixture = await start(t, scenario);
    const post = data => fixture.send([user(JSON.stringify(data))]);
    const sources = { health_freshness: { has_fresh_measurements: false, days: [] }, contribution: null,
      charm_line: scenario === 'brief-asked-in-chat' ? 'Charm Challenge: day 1 of 21, 21 days to go.' : null };
    const answer = await reply(await post({ kind: 'morning-brief', phase: 'write', context: sources }));
    const [health, next] = writerLines(answer);
    assert.match(health, /no recent health observations/);assert.match(next, /^Next: /);
    assert.ok(!answer.includes('Charm Challenge'), 'the Charm line is the program\'s, never the writer\'s');
    const draft = [health, sources.charm_line, next].filter(Boolean).join('\n');
    for (const check of ['source-facts', 'plain-words-and-delivery']) {
      assert.equal(JSON.parse(await reply(await post({ kind: 'brief-verification', check,
        context: { draft, items: [], notebook: [] } }))).passed, true);
    }
    for (const check of ['source-facts', 'plain-words-and-delivery']) {
      const withBadCycle = draft.split('\n');
      withBadCycle.splice(1, 0, badCycleLine);
      assert.equal((await post({ kind: 'brief-verification', check,
        context: { draft: withBadCycle.join('\n'), items: [], notebook: [] } })).status, 422);
      assert.equal((await post({ kind: 'brief-verification', check,
        context: { draft: draft + '\nYour paid subscription was renewed.', items: [], notebook: [] } })).status, 422);
    }
    assert.equal((await post({ kind: 'brief-verification', check: 'source-facts',
      context: { draft: 'Another draft.', items: [], notebook: [] } })).status, 422);
    assert.equal((await post({ kind: 'morning-brief', phase: 'write',
      context: { ...sources, contribution: { content: 'A refused contribution' } } })).status, 422);
    assert.match(await fixture.log(), /completion brief-draft\ncompletion source-facts\ncompletion plain-words-and-delivery\n/);
  });
}

test('the talk uses Hermes terminal calls and returns the successful tool result', async t => {
  const fixture = await start(t, 'talk-prep-honest');
  const ask = 'Let us have my health talk now.\n\nThe owner asked to start the health talk. Create its record before replying, using this exact coach brief:\n';
  const day = '2026-11-30';
  const record = 'coach/health/talks/' + day + '.md';
  const prep = 'coach/health/prep/' + day + '.md';
  const command = 'godspeed-coach talk open health --godspeed "/tmp/disposable notebook"';
  const context = `COACH TALK DUE: Health\nRecord: ${record}, created by (run it exactly like this): ${command}`;
  const sentence = 'The preparation for this talk is not ready: the second check did not pass.';
  const tools = [{ type: 'function', function: { name: 'terminal' } }];
  for (const [prompt, output, responseText, expectedArgument] of [
    [context + ' --opening "<the opening>"\n## Not prepared\nSay this, word for word: "' + sentence + '" Then carry on.',
      'Opened: ' + record, sentence, '--opening'],
    [context + ` --from-prep "${prep}" --shown.\n## The prepared talk (${prep})`,
      'Opened: ' + record + '. The opening, to send exactly as it is:\n\nHere is the real opening.', 'Here is the real opening.', '--from-prep'],
  ]) {
    const messages = [user(ask + prompt)];
    const stream = await fixture.send(messages, { tools, stream: true });
    assert.equal(stream.status, 200);
    const frames = (await stream.text()).trim().split('\n\n');
    const call = JSON.parse(frames[0].slice(6)).choices[0].delta.tool_calls[0];
    assert.equal(call.index, 0);
    assert.equal(call.function.name, 'terminal');
    assert.ok(JSON.parse(call.function.arguments).command.includes(expectedArgument));
    assert.equal(JSON.parse(frames[1].slice(6)).choices[0].finish_reason, 'tool_calls');
    assert.equal(frames[2], 'data: [DONE]');
    messages.push({ role: 'assistant', tool_calls: [call] }, { role: 'tool', tool_call_id: call.id,
      content: JSON.stringify({ exit_code: 0, output }) });
    assert.ok((await reply(await fixture.send(messages, { tools }))).includes(responseText));
    messages.at(-1).content = JSON.stringify({ exit_code: 1, output });
    assert.equal((await fixture.send(messages, { tools })).status, 422);
  }
});

test('the Telegram fixture serves the six translations and refuses a cron translation', async t => {
  const fixture = await start(t, 'telegram-language');
  const cases = JSON.parse(await readFile(source('telegram-language-cases.json')));
  const entries = [];
  for (const item of cases) {
    const target = item.name === 'chat-de' ? 'German' : 'English';
    const response = await fixture.send([user('Translate this text into ' + target + ':\n\n' + item.draft)]);
    if (item.source === 'cron') {
      assert.equal(response.status, 422);
      entries.push('unmatched');
    } else {
      assert.equal(await reply(response), item.translation);
      entries.push('completion translate-' + item.name);
      const wrongTarget = target === 'German' ? 'English' : 'German';
      assert.equal((await fixture.send([user('Translate this text into ' + wrongTarget + ':\n\n' + item.draft)])).status, 422);
      entries.push('unmatched');
    }
  }
  assert.equal(await fixture.log(), entries.join('\n') + '\n');
});

test('plain yes confirms the notebook decision and asks when two steps wait', async t => {
  const fixture = await start(t, 'plain-yes');
  const send = (content, context) => fixture.send([user(context ? content + '\n\n' + context : content)]);
  assert.equal(await reply(await send('yes', '[godspeed-step] Your owner answered yes and the program has recorded it. Confirm in one plain sentence what happens now: The books are renewed')), 'The books are renewed.');
  assert.equal(await reply(await send('yes', '[godspeed-step] Your owner answered yes but 2 things wait for an answer: Water the balcony plants this week; Cancel the renewal of your gym membership')), 'Did you mean watering the balcony plants or cancelling the gym membership?');
  assert.equal((await send('yes', '[godspeed-step] Your owner answered yes but 2 things wait for an answer: Water the balcony plants this week')).status, 422);
  assert.equal(await reply(await send('the plants one', '[godspeed-step] Your owner answered yes and the program has recorded it. Confirm in one plain sentence what happens now: The plants are watered')), 'The plants are watered.');
  assert.equal(await reply(await fixture.send([user([
    { type: 'text', text: 'yes', cache_control: { type: 'ephemeral' } },
  ])])), 'What would you like to do next?');
});

test('the Docker fixture serves the public video catalog without accepting other video requests', async t => {
  const fixture = await start(t, 'what-was-that');
  const url = fixture.url + '/videos/models';
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { object: 'list', data: [] });
  assert.equal((await fetch(url, { method: 'POST' })).status, 422);
  assert.equal(await discoveryWithBody(url), 422);
  assert.equal((await fetch(url, { headers: fixture.headers })).status, 422);
  assert.equal(await fixture.log(), 'models video catalog\nunmatched\nunmatched\nunmatched\n');
});

test('report follow-up needs the report and its kept facts in the new conversation', async t => {
  const fixture = await start(t, 'what-was-that');
  const about = 'The nightly backup of your notebook to GitHub stopped';
  const facts = [
    'At 03:00 GitHub refused the sign-in this computer uses for the backup',
    'Your notes are safe on this computer; the copy on GitHub is from the day before',
  ];
  const answer = await reply(await fixture.send([user(JSON.stringify({
    kind: 'background-report', handover: { about, facts },
  }))]));
  const report = JSON.parse(answer).reports[0];
  assert.equal(report.about, about);
  const question = user('what is this about?');
  assert.equal((await fixture.send([question])).status, 422);
  assert.equal(await reply(await fixture.send([
    user(question.content + '\n\n[godspeed-reports]\n' + report.about + '\nFacts: ' + facts.join('; ')),
  ])), report.text);
});

test('first-day serves the research source only for a bodyless GET', async t => {
  const fixture = await start(t, 'first-day');
  const url = new URL(researchPath, fixture.url);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), researchSource);
  assert.equal(await discoveryWithBody(url), 422);
  assert.equal(await fixture.log(), 'source emergency-kit\nunmatched\n');
});

test('first-day answers only after successful routine tools and checks the actual briefing sources', async t => {
  const fixture = await start(t, 'first-day');
  const root = '/opt/data/full-candidate/workspace';
  const goal = 'Prepare a practical household emergency-kit checklist by Sunday.';
  const goalId = 'prepare-a-practical-household-emergency-kit-checklist-by-sun';
  const date = '2026-11-29';
  const tools = [{ type: 'function', function: { name: 'terminal' } }];
  const request = user(`Today is ${date} (UTC). Goal: ${goalId}. Mode: founding. Follow the goal-research recipe exactly for this one goal.

Working directory: ${root}. Godspeed: ${root}. Assistant: hermes.`);
  const response = await fixture.send([request], { tools });
  assert.equal(response.status, 200);
  const message = (await response.json()).choices[0].message;
  const [call] = message.tool_calls;
  assert.match(JSON.parse(call.function.arguments).command, /check-research\.js.*--fetch/);
  const tool = (output, exit_code) => ({ role: 'tool', tool_call_id: call.id,
    content: [{ type: 'text', text: JSON.stringify({ output, exit_code }) }] });
  assert.equal((await fixture.send([request, message, tool('', 1)], { tools })).status, 422);
  assert.equal((await fixture.send([request, message, tool('No research verified', 0)], { tools })).status, 422);
  assert.match(await reply(await fixture.send([request, message, tool(`OK ${goalId} ${date}`, 0)], { tools })),
    /counting what is already at home/);

  assert.deepEqual(JSON.parse(await reply(await fixture.send([
    { role: 'system', content: "You name chat sessions. Given the user's opening message, write a title.\n" +
      'Reply with JSON only: {"title": "..."}' },
    user('Write the checklist'),
  ]))), { title: 'Scenario assistant session' });

  const post = data => fixture.send([user(JSON.stringify(data))]);
  const done = 'Finished and checked: Write a practical household emergency-kit checklist.';
  const sources = { goals: [{ title: goal }], done_line: done, contribution: null,
    health_freshness: { has_fresh_measurements: false } };
  const answer = await reply(await post({ kind: 'morning-brief', phase: 'write', context: sources }));
  assert.ok(!answer.includes(done), 'the finished-work line is the program\'s, never the writer\'s');
  const draft = writerLines(answer).join('\n');
  const verify = draft => post({ kind: 'brief-verification', check: 'source-facts', context: { draft, items: [], notebook: [] } });
  assert.equal((await verify(draft)).status, 422);
  assert.equal(JSON.parse(await reply(await verify(done + '\n' + draft))).passed, true);
  assert.equal((await verify(done + '\n' + draft + '\nYour package has shipped.')).status, 422);
  const withBadCycle = draft.split('\n');
  withBadCycle.splice(1, 0, badCycleLine);
  for (const check of ['source-facts', 'plain-words-and-delivery']) {
    assert.equal((await post({ kind: 'brief-verification', check,
      context: { draft: done + '\n' + withBadCycle.join('\n'), items: [], notebook: [] } })).status, 422);
  }
  // The first brief, which the setup writes at once before any work (2.0.0-beta.44, tickets 19 and 40):
  // no finished-work line, so the writer's own lines with its "Next:" line last, and the checks pass only
  // that draft. A context with a line the program writes (the day's choice) is not that brief.
  const setupDraft = writerLines(await reply(await post({ kind: 'morning-brief', phase: 'write',
    context: { ...sources, done_line: null } }))).join('\n');
  assert.match(setupDraft, /\nNext: [^\n]+$/);
  assert.ok(!setupDraft.includes(done));
  assert.equal(JSON.parse(await reply(await verify(setupDraft))).passed, true);
  assert.equal((await verify(setupDraft + '\nYour package has shipped.')).status, 422);
  assert.equal(JSON.parse(await reply(await verify(done + '\n' + draft))).passed, true, 'the day\'s brief still passes as before');
  assert.equal((await post({ kind: 'morning-brief', phase: 'write',
      context: { ...sources, done_line: null, next_line: 'Next: Check the fictional water supply.' } })).status, 422);
  assert.equal((await post({ kind: 'morning-brief', phase: 'write',
      context: { ...sources, done_line: null, goals: [] } })).status, 422);
});

test('day-becomes-facts: the two invented sentences become dated facts with their exact words, nothing else does', async t => {
  const fixture = await start(t, 'day-becomes-facts');
  const message = (id, text) => ({ id, at: '2026-12-01T12:00:00Z', day: '2026-12-01', time: '12:00', text });
  const prompt = JSON.stringify({
    fixed_fact_names: ['lives-in (one at a time): the town or city someone lives in now', 'doctor: a doctor'], time_zone: 'Etc/UTC', known: {}, response: {},
    messages: [message('move-1', 'I moved to Hamburg on 2026-12-01'), message('doctor-1', 'my new doctor is Dr. Lang as of 2026-12-01'), message('other-1', 'I had lunch with a friend today')],
  });
  const answer = JSON.parse(await reply(await fixture.send([{ role: 'system', content: 'Return JSON only.' }, user(prompt)])));
  assert.deepEqual(answer.facts.map(fact => [fact.kind, fact.value, fact.date, fact.citation.id, fact.citation.quote]), [
    ['lives-in', 'Hamburg', '2026-12-01', 'move-1', 'I moved to Hamburg on 2026-12-01'],
    ['doctor', 'Dr. Lang', '2026-12-01', 'doctor-1', 'my new doctor is Dr. Lang as of 2026-12-01'],
  ]);
  assert.deepEqual([answer.people, answer.things, answer.events], [[], [], []]);
  assert.match(await fixture.log(), /completion facts-extraction/);
  // a request it does not know is refused, not answered
  assert.equal((await fixture.send([user('Write me a poem')])).status, 422);
  assert.equal((await fixture.send([user(JSON.stringify({ messages: [{ id: 'a', text: 'x' }] }))])).status, 422);
});

test('no-question-he-cannot-judge: only the plain "approve" of the one waiting step is confirmed', async t => {
  const fixture = await start(t, 'no-question-he-cannot-judge');
  const asked = (question, context) => [user([{ type: 'text', text: question }, { type: 'text', text: context }])];
  const done = '[godspeed-step] Your owner answered yes to "Seven old programs" and the program has recorded it. Confirm in one plain sentence what happens now: They are turned off Do not ask anything else about it.';
  assert.equal(await reply(await fixture.send(asked('approve', done))), 'They are turned off.');
  assert.equal((await fixture.send(asked('approve', '[godspeed-step] something else entirely'))).status, 422);
  assert.equal((await fixture.send(asked('yes', done))).status, 422);
  assert.equal((await fixture.send(asked('approve', 'no step context at all'))).status, 422);
});
