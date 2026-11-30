import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./ai-provider-prerequisite.mjs', import.meta.url));
const base = 'https://openrouter.ai/api/v1';
const model = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const key = 'synthetic-secret';
const sentinel = 'upstream-body-sentinel';
const endpoint = { tag: 'nvidia', pricing: { prompt: '0', completion: '0', discount: 0 } };
const account = { data: { data: { label: sentinel } } };
const catalog = { data: { data: { id: model, endpoints: [endpoint] } } };
const answer = { model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hello' } }], usage: { cost: 0 } };
const success = { data: answer };

function run(t, responses, env = {}, expectedFailure) {
  const folder = mkdtempSync(join(tmpdir(), 'ai-provider-probe-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const summary = join(folder, 'summary');
  const requests = join(folder, 'requests');
  const stub = `
    import { appendFileSync } from 'node:fs';
    const responses = ${JSON.stringify(responses)};
    globalThis.fetch = async (url, options) => {
      appendFileSync(${JSON.stringify(requests)}, JSON.stringify({
        url, ...options, timed: options.signal instanceof AbortSignal
      }) + '\\n');
      const response = responses.shift();
      if (!response || response.networkError) throw new Error(${JSON.stringify(sentinel)});
      if (response.large) return new Response('x'.repeat(1024 * 1024 + 1));
      return new Response(JSON.stringify(response.data), { status: response.status ?? 200 });
    };
  `;
  const result = spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(stub), script,
  ], {
    env: {
      GODSPEED_SCENARIO_AI_URL: base + '/',
      GODSPEED_SCENARIO_AI_KEY: key,
      GODSPEED_SCENARIO_AI_FREE_MODEL: model,
      GITHUB_STEP_SUMMARY: summary,
      ...env,
    },
    encoding: 'utf8',
    timeout: 5_000,
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  assert.equal(result.status, expectedFailure ? 1 : 0);
  const line = expectedFailure
    ? `FAIL ai-provider-prerequisite: ${expectedFailure}\n`
    : 'PASS ai-provider-prerequisite: the designated free model returned a completion\n';
  assert.equal(result.stdout, line);
  assert.equal(readFileSync(summary, 'utf8'), line);
  const calls = responses.length ? readFileSync(requests, 'utf8').trim().split('\n').map(JSON.parse) : [];
  if (!responses.length) assert.throws(() => readFileSync(requests), { code: 'ENOENT' });
  assert.deepEqual(calls.map(({ url }) => url), [
    base + '/key', base + '/models/' + model + '/endpoints', base + '/chat/completions',
  ].slice(0, responses.length));
  for (const call of calls) {
    assert.equal(call.redirect, 'manual');
    assert.equal(call.timed, true);
  }
  return calls;
}

test('one completion on the exact model and verified provider with zero-price caps', (t) => {
  const [keyCheck, priceCheck, completion] = run(t, [account, catalog, success]);
  assert.deepEqual(keyCheck.headers, { Authorization: 'Bearer ' + key });
  assert.equal(priceCheck.headers, undefined);
  assert.equal(completion.method, 'POST');
  assert.deepEqual(completion.headers, { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(completion.body), {
    model,
    messages: [{ role: 'user', content: 'Reply with Hello.' }],
    max_tokens: 32,
    stream: false,
    provider: { only: ['nvidia'], allow_fallbacks: false, max_price: { prompt: 0, completion: 0, request: 0 } },
  });
});

for (const name of ['URL', 'KEY', 'FREE_MODEL']) {
  test(`missing ${name} sends no requests`, (t) => {
    run(t, [], { ['GODSPEED_SCENARIO_AI_' + name]: '' }, 'missing provider configuration');
  });
}
test('untrusted URL sends no requests', (t) => {
  run(t, [], { GODSPEED_SCENARIO_AI_URL: base + '@example.test' }, 'unsupported provider route');
});
test('model aliases send no requests', (t) => {
  run(t, [], { GODSPEED_SCENARIO_AI_FREE_MODEL: 'openrouter/free' }, 'a concrete OpenRouter free model is required');
});

for (const [name, status, result] of [
  ['invalid key', 401, 'key or account rejected'],
  ['forbidden account', 403, 'key or account rejected'],
  ['redirect', 302, 'key or account lookup failed'],
  ['provider error', 500, 'key or account lookup failed'],
]) {
  test(name, (t) => run(t, [{ status, data: sentinel }], {}, `${result} (HTTP ${status})`));
}

test('account data must be an object', (t) => {
  run(t, [{ data: { data: [] } }], {}, 'key or account lookup failed');
});
test('catalog HTTP failure stays in the lookup phase', (t) => {
  run(t, [account, { status: 404, data: sentinel }], {}, 'free model lookup failed (HTTP 404)');
});
test('catalog response size is bounded', (t) => {
  run(t, [account, { large: true }], {}, 'free model lookup failed');
});
for (const [name, data] of [
  ['wrong model', { id: model + '-other', endpoints: [endpoint] }],
  ['missing pricing', { id: model, endpoints: [{ tag: 'nvidia' }] }],
  ['paid request', { id: model, endpoints: [{ ...endpoint, pricing: { ...endpoint.pricing, request: '1' } }] }],
  ['paid provider variant', { id: model, endpoints: [
    endpoint,
    { tag: 'nvidia/fast', pricing: { prompt: '0.1', completion: '0' } },
  ] }],
]) {
  test(name, (t) => run(t, [account, { data: { data } }], {}, 'no verified zero-cost endpoint for the free model'));
}

for (const [name, response, result] of [
  ['unavailable route', { status: 503, data: sentinel }, 'free route unavailable (HTTP 503)'],
  ['completion redirect', { status: 307, data: sentinel }, 'free completion failed (HTTP 307)'],
  ['completion HTTP error', { status: 400, data: sentinel }, 'free completion failed (HTTP 400)'],
  ['network failure', { networkError: true }, 'free completion failed'],
  ['embedded error', { data: { ...answer, error: { message: sentinel } } }, 'free completion failed'],
  ['choice error', { data: { ...answer, choices: [{ ...answer.choices[0], error: sentinel }] } }, 'free completion failed'],
  ['wrong completion model', { data: { ...answer, model: 'other/model' } }, 'free completion failed'],
  ['positive cost', { data: { ...answer, usage: { cost: 0.01 } } }, 'free completion failed'],
  ['indexed choices object', { data: { ...answer, choices: { 0: answer.choices[0] } } }, 'free completion failed'],
  ['missing finish reason', { data: { ...answer, choices: [{ message: answer.choices[0].message }] } }, 'free completion failed'],
  ['truncated completion', { data: { ...answer, choices: [{ ...answer.choices[0], finish_reason: 'length' }] } }, 'free completion failed'],
  ['empty response', { data: { ...answer, choices: [] } }, 'free completion failed'],
]) {
  test(name, (t) => run(t, [account, catalog, response], {}, result));
}
