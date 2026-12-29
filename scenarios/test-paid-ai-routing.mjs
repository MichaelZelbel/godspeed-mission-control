// node --test scenarios/test-paid-ai-routing.mjs
// The paid test AI is used once per version: only a run whose `stage` is a candidate hands a job the key.
// Every other run gives the job no key and asks for the stand-in AI. A new AI scenario that takes the key
// without the candidate condition, or that has no stand-in and no candidate-only guard, fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workflowJobs } from './reuse-earlier-pass.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const CANDIDATE = "startsWith(inputs.stage, 'candidate/')";
const KEY = `GODSPEED_SCENARIO_AI_KEY: \${{ ${CANDIDATE} && secrets.GODSPEED_SCENARIO_AI_KEY || '' }}`;
const FIXTURE = `GODSPEED_SCENARIO_AI_FIXTURE: \${{ !${CANDIDATE} && '1' || '' }}`;

for (const [label, path] of [['the workflow', '../.github/workflows/scenarios.yml'], ['the protected draft', '../.github/workflow-drafts/scenarios.yml']]) {
  test(`${label}: every line that hands out the paid key has the candidate condition, and the key is named nowhere else`, () => {
    const text = read(path);
    const keyLines = text.split('\n').filter((line) => /GODSPEED_SCENARIO_AI_KEY/.test(line) && !/^\s*#/.test(line));
    assert.ok(keyLines.length > 0, 'no job holds the key');
    for (const line of keyLines) assert.equal(line.trim(), KEY, `this line hands the paid key out without the candidate condition: ${line.trim()}`);
    assert.equal((text.match(/secrets\.GODSPEED_SCENARIO_AI_KEY/g) || []).length, keyLines.length, 'the secret is named outside a key line');
    assert.doesNotMatch(text, /GODSPEED_SCENARIO_AI_FREE_MODEL|free-first/, 'the free-model attempt is gone');
  });
}

test('the workflow: a job that holds the key asks for the stand-in everywhere but on a candidate, or runs on a candidate only', () => {
  const text = read('../.github/workflows/scenarios.yml');
  const jobs = workflowJobs(text);
  const holding = jobs.filter((job) => job.usesAi);
  assert.ok(holding.length >= 12, `only ${holding.length} jobs hold the key`);
  const headers = [...text.slice(text.indexOf('\njobs:\n')).matchAll(/^ {2}([a-z0-9-]+):\n/gm)];
  const body = (id) => { const at = headers.findIndex((h) => h[1] === id); const from = text.indexOf('\njobs:\n'); return text.slice(from + headers[at].index, headers[at + 1] ? from + headers[at + 1].index : undefined); };
  for (const job of holding) {
    const own = body(job.id);
    const candidateOnly = new RegExp(`^ {4}if: \\$\\{\\{ ${CANDIDATE.replace(/[()]/g, '\\$&')} && `, 'm').test(own);
    assert.ok(own.includes(`      ${FIXTURE}\n`) || candidateOnly, `${job.id} neither asks for the stand-in off a candidate nor runs on a candidate only`);
    assert.ok(!/free-first|FREE_MODEL/.test(own), `${job.id} still tries a free model`);
    if (!candidateOnly) {
      const script = own.match(/bash scenarios\/([a-z0-9-]+)\.sh "\$STAGE_REF"/)?.[1];
      assert.ok(script, `${job.id} runs no scenario script`);
      const source = read(`./${script}.sh`);
      assert.match(source, /fixture_ai_requested/, `${script}.sh cannot run on the stand-in AI`);
      assert.match(source, /fixture_ai_clear_inputs/, `${script}.sh keeps a key when the stand-in is asked for`);
    }
  }
});

test('the two expressions give a candidate the key and no stand-in, and every other run the stand-in and no key', () => {
  // GitHub's `a && b || c` is JavaScript's, with '' false: the same operators evaluate the same way.
  const run = (stage, secret) => {
    const startsWith = (value, prefix) => String(value).toLowerCase().startsWith(prefix.toLowerCase());
    return { key: (startsWith(stage, 'candidate/') && secret) || '', fixture: (!startsWith(stage, 'candidate/') && '1') || '' };
  };
  assert.deepEqual(run('candidate/2.0.5', 'sk-x'), { key: 'sk-x', fixture: '' });
  for (const stage of ['', 'beta', 'main', 'candidates/x']) assert.deepEqual(run(stage, 'sk-x'), { key: '', fixture: '1' }, `stage ${JSON.stringify(stage)}`);
});

test('no scenario script picks the stand-in from the event that started the run', () => {
  const files = ['update-keeps-everything', 'briefing-breaks-a-rule', 'brief-asked-in-chat', 'talk-prep-honest', 'telegram-language', 'telegram-stickers', 'plain-yes', 'what-was-that', 'first-day', 'no-question-he-cannot-judge', 'day-becomes-facts'];
  for (const name of files) assert.doesNotMatch(read(`./${name}.sh`), /GITHUB_EVENT_NAME.*pull_request/, `${name}.sh reads the event`);
});
