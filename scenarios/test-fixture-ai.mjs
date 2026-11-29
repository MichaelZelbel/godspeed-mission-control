import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
  assert.equal((await (await fetch(fixture.url + '/models/' + config.model, { headers: fixture.headers })).json()).id, config.model);
  const origin = new URL(fixture.url).origin;
  const backendProbes = ['/api/v1/models', '/api/tags', '/v1/props', '/props', '/version'];
  for (const path of backendProbes) {
    assert.equal((await fetch(origin + path, { headers: fixture.headers })).status, 404);
  }
  assert.equal((await fetch(origin + '/api/show', { headers: fixture.headers, method: 'POST' })).status, 404);
  const request = [user('Reply with the single word Hello.')];
  assert.equal(await reply(await fixture.send(request)), 'Hello');
  assert.equal((await fixture.send(request, { model: 'another-model' })).status, 422);
  assert.equal((await fixture.send(request, {}, { Authorization: 'Bearer unexpected-key' })).status, 422);
  assert.equal((await fixture.send([user('private unmatched request')])).status, 422);
  assert.equal(await fixture.log(), ['models anonymous', 'models discovery', 'models detail',
    ...Array(backendProbes.length + 1).fill('models custom-provider-probe'), 'completion update-greeting', 'unmatched', 'unmatched', 'unmatched', ''].join('\n'));
  fixture.child.kill();
  await fixture.exited;
  await assert.rejects(() => fixture.send(request), /fetch failed/);
});

for (const scenario of ['briefing-breaks-a-rule', 'brief-asked-in-chat']) {
  test(scenario + ' drafts from eligible sources and verifies only that draft', async t => {
    const fixture = await start(t, scenario);
    const post = data => fixture.send([user(JSON.stringify(data))]);
    const sources = { health_freshness: { has_fresh_measurements: false, days: [] }, contribution: null,
      charm_line: scenario === 'brief-asked-in-chat' ? 'Charm Challenge: 2 days.' : null };
    const draft = await reply(await post({ kind: 'morning-brief', phase: 'write', context: sources }));
    assert.match(draft, /no recent health observations/);
    assert.equal(draft.includes('Charm Challenge: 2 days.'), Boolean(sources.charm_line));
    for (const check of ['source-facts', 'plain-words-and-delivery']) {
      assert.equal(JSON.parse(await reply(await post({ kind: 'brief-verification', check,
        context: { sources, draft } }))).passed, true);
    }
    assert.equal((await post({ kind: 'brief-verification', check: 'source-facts',
      context: { sources, draft: 'Another draft.' } })).status, 422);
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
    const response = await fixture.send([user('Translate this text into English:\n\n' + item.draft)]);
    if (item.source === 'cron') {
      assert.equal(response.status, 422);
      entries.push('unmatched');
    } else {
      assert.equal(await reply(response), item.translation);
      entries.push('completion translate-' + item.name);
    }
  }
  assert.equal(await fixture.log(), entries.join('\n') + '\n');
});
