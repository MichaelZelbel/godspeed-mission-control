// node --test scenarios/test-paid-ai-routing.mjs
// The paid test AI is used once per version: only a run whose `stage` is a candidate hands a job the key.
// Every other run gives the job no key and asks for the stand-in AI. A new AI scenario that takes the key
// without the candidate condition, or that has no stand-in and no candidate-only guard, fails here.
// The repository secret is GODSPEED_CANDIDATE_AI_KEY (a new name, so an old branch or a re-run of an old run,
// which reads its own old workflow file, finds no key under the name it knows); the variable inside a job
// keeps its name GODSPEED_SCENARIO_AI_KEY.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { workflowJobs } from './reuse-earlier-pass.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(`${root}/${path}`, 'utf8').replace(/\r\n/g, '\n');
const CANDIDATE = "startsWith(inputs.stage, 'candidate/')";
const SECRET = 'GODSPEED_CANDIDATE_AI_KEY';
const KEY = `GODSPEED_SCENARIO_AI_KEY: \${{ ${CANDIDATE} && secrets.${SECRET} || '' }}`;
const FIXTURE = `GODSPEED_SCENARIO_AI_FIXTURE: \${{ !${CANDIDATE} && '1' || '' }}`;
const files = [
  ...readdirSync(`${root}/.github/workflows`).filter((n) => /\.ya?ml$/i.test(n)).map((n) => `.github/workflows/${n}`),
  ...readdirSync(`${root}/.github/workflow-drafts`).filter((n) => /\.ya?ml$/i.test(n)).map((n) => `.github/workflow-drafts/${n}`),
];
const AI_SCENARIOS = ['update-keeps-everything', 'briefing-breaks-a-rule', 'brief-asked-in-chat', 'talk-prep-honest', 'telegram-language', 'telegram-stickers', 'plain-yes', 'what-was-that', 'first-day', 'no-question-he-cannot-judge', 'day-becomes-facts'];

test('no workflow or draft hands the key out except as the candidate-only line, whatever the case', () => {
  assert.ok(files.includes('.github/workflows/scenarios.yml') && files.length >= 5);
  for (const path of files) {
    const text = read(path);
    assert.doesNotMatch(text, /secrets\s*:\s*inherit/i, `${path} passes every secret on (secrets: inherit)`);
    assert.doesNotMatch(text, /tojson\s*\(\s*secrets\s*\)/i, `${path} dumps every secret (toJSON(secrets))`);
    assert.doesNotMatch(text, /secrets\.GODSPEED_SCENARIO_AI_KEY|secrets\[\s*['"]GODSPEED_SCENARIO_AI_KEY/i, `${path} still reads the old secret name`);
    assert.doesNotMatch(text, /GODSPEED_SCENARIO_AI_FREE_MODEL|free-first/i, `${path} still tries a free model`);
    // every place the new secret is read is the one candidate-only line
    const reads = text.split('\n').filter((line) => /secrets\s*(\.|\[)\s*['"]?godspeed_candidate_ai_key/i.test(line));
    for (const line of reads) assert.equal(line.trim(), KEY, `${path}: the key is handed out without the candidate condition: ${line.trim()}`);
    const named = text.split('\n').filter((line) => /GODSPEED_SCENARIO_AI_KEY/i.test(line) && !/^\s*#/.test(line));
    for (const line of named) assert.equal(line.trim(), KEY, `${path}: a line names the key without the candidate condition: ${line.trim()}`);
  }
  assert.ok(read('.github/workflows/scenarios.yml').includes(KEY));
});

test('the workflow: a job that holds the key asks for the stand-in everywhere but on a candidate, or runs on a candidate only', () => {
  const text = read('.github/workflows/scenarios.yml');
  const holding = workflowJobs(text).filter((job) => job.usesAi);
  assert.ok(holding.length >= 12, `only ${holding.length} jobs hold the key`);
  const from = text.indexOf('\njobs:\n');
  const headers = [...text.slice(from).matchAll(/^ {2}([a-z0-9-]+):\n/gm)];
  const body = (id) => { const at = headers.findIndex((h) => h[1] === id); return text.slice(from + headers[at].index, headers[at + 1] ? from + headers[at + 1].index : undefined); };
  for (const job of holding) {
    const own = body(job.id);
    const candidateOnly = own.includes(`    if: \${{ ${CANDIDATE} && (`);
    if (candidateOnly) assert.ok(!own.includes('GODSPEED_SCENARIO_AI_FIXTURE'), `${job.id} runs on a candidate only and needs no stand-in flag`);
    else assert.ok(own.includes(`      ${FIXTURE}\n`), `${job.id} neither asks for the stand-in off a candidate nor runs on a candidate only`);
    if (!candidateOnly) {
      const script = own.match(/bash scenarios\/([a-z0-9-]+)\.sh "\$STAGE_REF"/)?.[1];
      assert.ok(script, `${job.id} runs no scenario script`);
      assert.match(read(`scenarios/${script}.sh`), /fixture_ai_requested/, `${script}.sh cannot run on the stand-in AI`);
    }
  }
});

// GitHub's `a && b || c` is JavaScript's with '' false. The expressions are read out of the workflow itself.
const evaluate = (expression, stage, secret) => {
  const js = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(new RegExp(`secrets\\.${SECRET}`, 'g'), 'secret').replace(/inputs\.stage/g, 'stage')
    .replace(/startsWith\(/g, 'starts(');
  return new Function('stage', 'secret', 'starts', `return ${js};`)(stage, secret, (value, prefix) => String(value).toLowerCase().startsWith(prefix.toLowerCase()));
};
test("the workflow's own two expressions give a candidate the key and no stand-in, and every other run the stand-in and no key", () => {
  const text = read('.github/workflows/scenarios.yml');
  const key = text.match(/GODSPEED_SCENARIO_AI_KEY: (\$\{\{.*\}\})/)[1];
  const flag = text.match(/GODSPEED_SCENARIO_AI_FIXTURE: (\$\{\{.*\}\})/)[1];
  assert.equal(evaluate(key, 'candidate/2.0.5', 'sk-x'), 'sk-x');
  assert.equal(evaluate(flag, 'candidate/2.0.5', 'sk-x'), '');
  for (const stage of ['', 'beta', 'main', 'candidates/x']) {
    assert.equal(evaluate(key, stage, 'sk-x'), '', `key for stage ${JSON.stringify(stage)}`);
    assert.equal(evaluate(flag, stage, 'sk-x'), '1', `flag for stage ${JSON.stringify(stage)}`);
  }
});

test('without a key and without the flag, each AI scenario fails: none starts a stand-in of its own', () => {
  for (const name of AI_SCENARIOS) {
    const source = read(`scenarios/${name}.sh`);
    assert.doesNotMatch(source, /GITHUB_EVENT_NAME.*pull_request/, `${name}.sh reads the event`);
    assert.match(source, /fixture_ai_clear_inputs/, `${name}.sh keeps a key when the stand-in is asked for`);
    assert.doesNotMatch(source, /brief-ai-fixture\.mjs|key=stand-in|GODSPEED_SCENARIO_AI_KEY=stand-in|\[ -z "\$\{GODSPEED_SCENARIO_AI_KEY:-\}" \]/, `${name}.sh starts a stand-in when there is no key`);
    // the AI is reached only through the stand-in flag or after need_the_ai_key (which fails without a key)
    assert.match(source, /need_the_ai_key|server_telegram_setup|server_connects_the_model|connect_original_brief_ai/, `${name}.sh never asks for the key`);
  }
  for (const name of ['brief-asked-in-chat', 'telegram-language', 'telegram-stickers']) {
    assert.match(read(`scenarios/${name}.sh`), /need_the_ai_key/, `${name}.sh must call need_the_ai_key`);
  }
  // the helpers that connect a model fail without a key
  assert.match(read('scenarios/scenario-lib.sh'), /need_the_ai_key\(\) \{[^\n]*\n\s+check_the_ai_settings\n\s+\[ -n "\$\{GODSPEED_SCENARIO_AI_KEY:-\}" \] \|\|\n\s+fail /);
  assert.match(read('scenarios/server-lib.sh'), /server_connects_the_model\(\) \{\n\s+need_the_ai_key/);
});
