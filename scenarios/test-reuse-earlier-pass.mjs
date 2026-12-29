// node --test scenarios/test-reuse-earlier-pass.mjs
// reuse-earlier-pass.mjs: which picked AI scenarios a pull request does not run again. The git cases
// build a real repository: main, a pull request branch, and a push that only merges main in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { decide, decideCandidate, ownChangePaths, patchId, workflowJobs } from './reuse-earlier-pass.mjs';

const SCRIPT = fileURLToPath(new URL('./reuse-earlier-pass.mjs', import.meta.url));
const WORKFLOW = fileURLToPath(new URL('../.github/workflows/scenarios.yml', import.meta.url));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
function repo() {
  const dir = mkdtempSync(`${tmpdir()}/reuse-`).replaceAll('\\', '/');
  git(dir, 'init', '-q', '-b', 'main');
  mkdirSync(`${dir}/scenarios`);
  const write = (file, text) => { writeFileSync(`${dir}/${file}`, text); };
  write('scenarios/plain-yes.sh', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n');
  write('README.md', 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return { dir, write };
}

test('same own diff after a merge of main has the same patch id, and a changed own diff differs', () => {
  const { dir, write } = repo();
  const read = () => readFileSync(`${dir}/scenarios/plain-yes.sh`, 'utf8');
  git(dir, 'checkout', '-q', '-b', 'pr');
  write('scenarios/plain-yes.sh', read().replace('line 20', 'line 20 changed'));
  git(dir, 'commit', '-q', '-am', 'own change');
  const oldHead = git(dir, 'rev-parse', 'HEAD');
  const oldBase = git(dir, 'merge-base', 'main', oldHead);
  // main moves on, also in the same file above the change (shifting its line numbers), and is merged in
  git(dir, 'checkout', '-q', 'main');
  write('scenarios/plain-yes.sh', 'new first line\n' + read());
  write('README.md', 'two\n');
  git(dir, 'commit', '-q', '-am', 'main moves');
  git(dir, 'checkout', '-q', 'pr');
  git(dir, 'merge', '-q', '--no-edit', 'main');
  const merged = git(dir, 'rev-parse', 'HEAD');
  const mergedBase = git(dir, 'merge-base', 'main', merged);
  const files = ['scenarios/plain-yes.sh'];
  assert.equal(patchId(dir, mergedBase, merged, files), patchId(dir, oldBase, oldHead, files), 'a merge of main made the own change look different');
  // the pull request's own change then really changes
  write('scenarios/plain-yes.sh', read().replace('line 5', 'line 5 changed'));
  git(dir, 'commit', '-q', '-am', 'own change 2');
  const changed = git(dir, 'rev-parse', 'HEAD');
  assert.notEqual(patchId(dir, mergedBase, changed, files), patchId(dir, oldBase, oldHead, files));
});

const ai = new Set(['plain-yes', 'first-day']);
const files = (job) => [`scenarios/${job}.sh`];
const ids = (table) => (sha, list) => {
  const v = table[`${sha}|${list}`];
  if (!v) throw new Error('unknown');
  return v;
};

test('decide: same own change and an earlier pass is reused, and says on which commit', () => {
  const r = decide({ picked: ',plain-yes,', ai, files, passes: () => ['aaa1111'], ownId: ids({ 'head|scenarios/plain-yes.sh': 'X', 'aaa1111|scenarios/plain-yes.sh': 'X' }) });
  assert.deepEqual(r, { picked: ',', reused: [{ job: 'plain-yes', sha: 'aaa1111' }], runs: [] });
});
test('decide: a changed own change runs', () => {
  const r = decide({ picked: ',plain-yes,', ai, files, passes: () => ['aaa1111'], ownId: ids({ 'head|scenarios/plain-yes.sh': 'Y', 'aaa1111|scenarios/plain-yes.sh': 'X' }) });
  assert.equal(r.picked, ',plain-yes,');
  assert.equal(r.reused.length, 0);
});
test('decide: no earlier pass runs (a failed or missing earlier run is never in the list)', () => {
  const r = decide({ picked: ',plain-yes,', ai, files, passes: () => [], ownId: ids({}) });
  assert.equal(r.picked, ',plain-yes,');
});
test('decide: an older pass with the same change counts when the newest earlier pass differs', () => {
  const r = decide({ picked: ',plain-yes,', ai, files, passes: () => ['new', 'old'], ownId: ids({ 'head|scenarios/plain-yes.sh': 'X', 'new|scenarios/plain-yes.sh': 'Z', 'old|scenarios/plain-yes.sh': 'X' }) });
  assert.deepEqual(r.reused, [{ job: 'plain-yes', sha: 'old' }]);
});
test('decide: an earlier commit that cannot be read, or a head that cannot, runs the scenario', () => {
  assert.equal(decide({ picked: ',plain-yes,', ai, files, passes: () => ['gone'], ownId: ids({ 'head|scenarios/plain-yes.sh': 'X' }) }).picked, ',plain-yes,');
  assert.equal(decide({ picked: ',plain-yes,', ai, files, passes: () => ['a'], ownId: ids({}) }).picked, ',plain-yes,');
});
test('decide: a scenario without the AI key is never touched, and each job is judged on its own', () => {
  const r = decide({ picked: ',charm-challenge,plain-yes,first-day,', ai, files, passes: (j) => (j === 'plain-yes' ? ['a'] : []), ownId: ids({ 'head|scenarios/plain-yes.sh': 'X', 'a|scenarios/plain-yes.sh': 'X' }) });
  assert.equal(r.picked, ',charm-challenge,first-day,');
  assert.deepEqual(r.reused.map((x) => x.job), ['plain-yes']);
});

test('the comparison covers the whole own diff, so a shared helper or product code counts', () => {
  assert.deepEqual(ownChangePaths(), []);
});

test('the workflow: the AI scenarios are found, and stage hands on what the reuse step leaves', () => {
  const text = readFileSync(WORKFLOW, 'utf8').replace(/\r\n/g, '\n');
  const byId = Object.fromEntries(workflowJobs(text).map((j) => [j.id, j]));
  assert.equal(byId['plain-yes'].usesAi, true);
  assert.equal(byId['plain-yes'].name, 'a plain yes or a button answers the right waiting step');
  assert.equal(byId['linux-install'].usesAi, false);
  assert.match(text, /^ {6}picked: \$\{\{ steps\.reuse\.outputs\.picked \|\| steps\.pick\.outputs\.picked \}\}$/m, 'an empty reuse output must fall back to the pick, never skip every scenario');
  assert.match(text, /id: reuse\n {8}if: github\.event_name == 'pull_request' \|\| startsWith\(inputs\.stage, 'candidate\/'\)\n {8}shell: bash\n/);
  assert.match(text, /^ {6}actions: read$/m);
});

test('non-pull-request events keep picked as it is, with no GitHub call', () => {
  for (const [event, picked] of [['schedule', 'all'], ['workflow_dispatch', ',plain-yes,'], ['workflow_dispatch', 'all']]) {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent', GITHUB_EVENT_NAME: event, PICKED: picked } });
    assert.equal(r.stdout, `picked=${picked}\n`, `${event} ${picked}`);
  }
});
test('a pull request that hits an error runs everything that was picked, and says so on stderr only', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request', PICKED: ',plain-yes,', WORKFLOW_FILE: '/nonexistent/scenarios.yml' } });
  assert.equal(r.stdout, 'picked=,plain-yes,\n');
  assert.match(r.stderr, /every picked scenario runs/);
});

// The step end to end with a stand-in `gh` over a real repository: earlier runs of the pull request,
// their jobs, and the compare endpoint for the merge base.
function standIn({ jobConclusion }) {
  const { dir, write } = repo();
  const read = () => readFileSync(`${dir}/scenarios/plain-yes.sh`, 'utf8');
  git(dir, 'checkout', '-q', '-b', 'pr');
  write('scenarios/plain-yes.sh', read().replace('line 20', 'line 20 changed'));
  git(dir, 'commit', '-q', '-am', 'own change');
  const oldHead = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', 'main');
  write('README.md', 'two\n');
  git(dir, 'commit', '-q', '-am', 'main moves');
  git(dir, 'checkout', '-q', 'pr');
  git(dir, 'merge', '-q', '--no-edit', 'main');
  const head = git(dir, 'rev-parse', 'HEAD');
  mkdirSync(`${dir}/.github/workflows`, { recursive: true });
  writeFileSync(`${dir}/.github/workflows/scenarios.yml`, readFileSync(WORKFLOW, 'utf8'));
  const runs = { workflow_runs: [
    { id: 7, path: '.github/workflows/scenarios.yml', head_sha: oldHead, created_at: '2026-11-12T10:00:00Z', pull_requests: [{ number: 42 }] },
    { id: 8, path: '.github/workflows/scenarios.yml', head_sha: 'f'.repeat(40), created_at: '2026-11-12T11:00:00Z', pull_requests: [{ number: 99 }] },
  ] };
  const jobs = { jobs: [{ name: 'a plain yes or a button answers the right waiting step', conclusion: jobConclusion }] };
  writeFileSync(`${dir}/gh-stub.mjs`, [
    "import { execFileSync } from 'node:child_process';",
    'const a = process.argv.slice(2).join(" ");',
    `if (a.includes('repos/me/repo/actions/runs/7/jobs')) console.log(${JSON.stringify(JSON.stringify(jobs))});`,
    `else if (a.includes('repos/me/repo/actions/workflows/scenarios.yml/runs')) console.log(${JSON.stringify(JSON.stringify(runs))});`,
    "else if (a.includes('repos/me/repo/compare/main...')) { const sha = a.split('compare/main...')[1].split(' ')[0]; console.log(execFileSync('git', ['merge-base', 'main', sha], { encoding: 'utf8' }).trim()); }",
    'else { console.error("unexpected: " + a); process.exit(9); }',
    '',
  ].join('\n'));
  writeFileSync(`${dir}/changed`, 'scenarios/plain-yes.sh\n');
  return { dir, head, env: { ...process.env, REUSE_GH_STUB: `${dir}/gh-stub.mjs`, GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: 'me/repo', PR: '42', HEAD_REF: 'pr', PROOF_SHA: head, GITHUB_RUN_ID: '9', GITHUB_WORKSPACE: dir, WORKFLOW_FILE: `${dir}/.github/workflows/scenarios.yml`, PICKED: ',plain-yes,', GITHUB_STEP_SUMMARY: `${dir}/summary` } };
}

test('end to end: a push that only merged main in reuses the earlier pass and says so in the summary', () => {
  const { dir, env } = standIn({ jobConclusion: 'success' });
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'picked=,\n', r.stderr);
  assert.match(readFileSync(`${dir}/summary`, 'utf8'), /plain-yes: passed on [0-9a-f]{7}, own change unchanged since/);
});
for (const conclusion of ['failure', 'skipped', 'cancelled']) {
  test(`end to end: an earlier run that ended ${conclusion} is never reused`, () => {
    const { dir, env } = standIn({ jobConclusion: conclusion });
    const r = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8', env });
    assert.equal(r.stdout, 'picked=,plain-yes,\n', r.stderr);
  });
}
test('end to end: a changed own diff runs although an earlier pass exists', () => {
  const { dir, env } = standIn({ jobConclusion: 'success' });
  writeFileSync(`${dir}/scenarios/plain-yes.sh`, readFileSync(`${dir}/scenarios/plain-yes.sh`, 'utf8').replace('line 5', 'line 5 changed'));
  git(dir, 'commit', '-q', '-am', 'own change 2');
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8', env: { ...env, PROOF_SHA: git(dir, 'rev-parse', 'HEAD') } });
  assert.equal(r.stdout, 'picked=,plain-yes,\n', r.stderr);
});

test('a later change to a shared helper, to product code, or to one space, makes the own change differ', () => {
  const { dir, write } = repo();
  const paths = ownChangePaths();
  git(dir, 'checkout', '-q', '-b', 'pr');
  write('scenarios/plain-yes.sh', readFileSync(`${dir}/scenarios/plain-yes.sh`, 'utf8').replace('line 20', 'line 20 changed'));
  git(dir, 'commit', '-q', '-am', 'own change');
  const base = git(dir, 'merge-base', 'main', 'HEAD');
  const first = git(dir, 'rev-parse', 'HEAD');
  write('scenarios/scenario-lib.sh', 'helper\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'helper');
  const helper = git(dir, 'rev-parse', 'HEAD');
  assert.notEqual(patchId(dir, base, helper, paths), patchId(dir, base, first, paths), 'a new helper did not count as a change');
  write('notebook.js', 'product\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'product');
  const product = git(dir, 'rev-parse', 'HEAD');
  assert.notEqual(patchId(dir, base, product, paths), patchId(dir, base, helper, paths), 'product code did not count as a change');
  write('scenarios/plain-yes.sh', readFileSync(`${dir}/scenarios/plain-yes.sh`, 'utf8').replace('line 20 changed', 'line 20  changed'));
  git(dir, 'commit', '-q', '-am', 'space');
  assert.notEqual(patchId(dir, base, git(dir, 'rev-parse', 'HEAD'), paths), patchId(dir, base, product, paths), 'one space did not count as a change');
});

// The step body in the workflow, run through bash: a missing script, a crash and an odd line all leave
// the pick as it is, and a good line is passed on. Never an empty `picked`.
function reuseStepBody() {
  const text = readFileSync(WORKFLOW, 'utf8').replace(/\r\n/g, '\n');
  const at = text.indexOf('\n        run: |\n', text.indexOf('        id: reuse\n'));
  const to = text.indexOf('      - name: Read and check it', at);
  assert.ok(at > 0 && to > at, 'the reuse step was not found');
  return text.slice(at + '\n        run: |\n'.length, to).replace(/^ {10}/gm, '');
}
function runStep(scriptBody) {
  const dir = mkdtempSync(`${tmpdir()}/step-`).replaceAll('\\', '/');
  mkdirSync(`${dir}/scenarios`);
  if (scriptBody !== null) writeFileSync(`${dir}/scenarios/reuse-earlier-pass.mjs`, scriptBody);
  writeFileSync(`${dir}/out`, '');
  const r = spawnSync('bash', ['-eo', 'pipefail', '-c', reuseStepBody()], { cwd: dir, encoding: 'utf8', env: { ...process.env, PICKED: ',plain-yes,', GITHUB_OUTPUT: `${dir}/out` } });
  return { status: r.status, out: readFileSync(`${dir}/out`, 'utf8') };
}
test('the step body: a missing script, a crash or an odd line keep the pick; a good line is used', () => {
  assert.deepEqual(runStep(null), { status: 0, out: 'picked=,plain-yes,\n' });
  assert.deepEqual(runStep('process.exit(3);'), { status: 0, out: 'picked=,plain-yes,\n' });
  assert.deepEqual(runStep('console.log("picked=all");'), { status: 0, out: 'picked=,plain-yes,\n' });
  assert.deepEqual(runStep('console.log("picked=,plain-yes");'), { status: 0, out: 'picked=,plain-yes,\n' });
  assert.deepEqual(runStep('console.log("picked=,");'), { status: 0, out: 'picked=,\n' });
  assert.deepEqual(runStep('console.log("picked=,first-day,");'), { status: 0, out: 'picked=,first-day,\n' });
});

// ---- a candidate's run: the paid AI is used once per version
const universe = ['linux-install', 'plain-yes', 'first-day', 'voice'];
test('candidate: an AI scenario that passed on this tag and commit is left out, and says where', () => {
  const r = decideCandidate({ picked: ',linux-install,plain-yes,first-day,', universe, ai, passedIn: (j) => (j === 'plain-yes' ? 'https://example.test/run/7' : null) });
  assert.deepEqual(r, { picked: ',linux-install,first-day,', reused: [{ job: 'plain-yes', where: 'https://example.test/run/7' }], runs: [{ job: 'first-day', why: 'it has not passed on this tag and commit yet' }] });
});
test('candidate: a job without the AI key is never left out, even when it passed before', () => {
  const r = decideCandidate({ picked: ',linux-install,voice,', universe, ai, passedIn: () => 'x' });
  assert.equal(r.picked, ',linux-install,voice,');
  assert.deepEqual(r.reused, []);
});
test('candidate: "all" does not bypass it, and what is left is named one by one', () => {
  const r = decideCandidate({ picked: 'all', universe, ai, passedIn: (j) => (j === 'first-day' ? 'r' : null) });
  assert.equal(r.picked, ',linux-install,plain-yes,voice,');
  assert.deepEqual(r.reused.map((x) => x.job), ['first-day']);
});
test('candidate: nothing passed before, so "all" stays "all" and a list stays as it was', () => {
  assert.equal(decideCandidate({ picked: 'all', universe, ai, passedIn: () => null }).picked, 'all');
  assert.equal(decideCandidate({ picked: ',plain-yes,', universe, ai, passedIn: () => null }).picked, ',plain-yes,');
});
test('candidate: when every scenario asked for already passed, nothing is left to run', () => {
  assert.equal(decideCandidate({ picked: ',plain-yes,first-day,', universe, ai, passedIn: () => 'r' }).picked, ',');
});
test('candidate: a lookup that throws keeps the job in', () => {
  const r = decideCandidate({ picked: ',plain-yes,', universe, ai, passedIn: () => { throw new Error('boom'); } });
  assert.equal(r.picked, ',plain-yes,');
});

// The step end to end with a stand-in `gh`: earlier runs on the candidate's tag and their jobs.
const TAG = 'candidate/2.0.9';
const HEAD = 'a'.repeat(40);
const PLAIN = 'a plain yes or a button answers the right waiting step';
function candidateStandIn({ run = {}, jobs = [{ name: PLAIN, conclusion: 'success' }], env = {}, readError = false }) {
  const dir = mkdtempSync(`${tmpdir()}/cand-`).replaceAll('\\', '/');
  const runs = { workflow_runs: [{ id: 7, path: '.github/workflows/scenarios.yml', display_title: `scenarios ${TAG}`, head_branch: TAG, head_sha: HEAD, created_at: '2026-12-30T10:00:00Z', html_url: 'https://example.test/runs/7', ...run }] };
  writeFileSync(`${dir}/gh-stub.mjs`, [
    'const a = process.argv.slice(2).join(" ");',
    readError ? "if (a.includes('actions/runs/7/jobs')) { console.error('HTTP 502'); process.exit(1); }" : `if (a.includes('actions/runs/7/jobs')) console.log(${JSON.stringify(JSON.stringify({ jobs }))});`,
    `else if (a.includes('repos/me/repo/actions/workflows/scenarios.yml/runs')) console.log(${JSON.stringify(JSON.stringify(runs))});`,
    'else { console.error("unexpected: " + a); process.exit(9); }',
    '',
  ].join('\n'));
  return { dir, env: { ...process.env, REUSE_GH_STUB: `${dir}/gh-stub.mjs`, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'me/repo', GITHUB_REF_NAME: TAG, GITHUB_SHA: HEAD, STAGE_INPUT: TAG, GITHUB_RUN_ID: '9', WORKFLOW_FILE: WORKFLOW, PICKED: ',plain-yes,linux-install,', GITHUB_STEP_SUMMARY: `${dir}/summary`, ...env } };
}
const runCandidate = (opts) => { const s = candidateStandIn(opts); const r = spawnSync(process.execPath, [SCRIPT], { cwd: s.dir, encoding: 'utf8', env: s.env }); return { r, summary: (() => { try { return readFileSync(`${s.dir}/summary`, 'utf8'); } catch { return ''; } })() }; };

test('candidate end to end: a job that passed on this tag and commit is left out, and the summary names the run', () => {
  const { r, summary } = runCandidate({});
  assert.equal(r.stdout, 'picked=,linux-install,\n', r.stderr);
  assert.match(summary, /plain-yes: passed already on this tag and commit \(https:\/\/example\.test\/runs\/7\), not run again/);
});
test('candidate end to end: "only" and "all" do not bypass it', () => {
  assert.equal(runCandidate({ env: { PICKED: ',plain-yes,' } }).r.stdout, 'picked=,\n');
  const all = runCandidate({ env: { PICKED: 'all' } }).r.stdout;
  assert.match(all, /^picked=,[a-z0-9,-]+,\n$/);
  assert.ok(!all.includes(',plain-yes,') && all.includes(',first-day,') && all.includes(',linux-install,'));
  assert.ok(!all.includes(',mac-install,') && !all.includes(',stage,') && !all.includes(',verdict,'), 'the Mac job needs mac=true and the stage and verdict are no scenarios');
});
test('candidate end to end: nothing left to run says so', () => {
  const { r, summary } = runCandidate({ env: { PICKED: ',plain-yes,' } });
  assert.equal(r.stdout, 'picked=,\n');
  assert.match(summary, /Nothing is left to run/);
});
for (const conclusion of ['failure', 'cancelled', 'skipped', null]) {
  test(`candidate end to end: a job that ended ${conclusion} runs again`, () => {
    assert.equal(runCandidate({ jobs: [{ name: PLAIN, conclusion }] }).r.stdout, 'picked=,plain-yes,linux-install,\n');
  });
}
test('candidate end to end: another commit, another tag, another title, another run name all keep the job in', () => {
  for (const run of [{ head_sha: 'b'.repeat(40) }, { head_branch: 'candidate/2.0.8' }, { display_title: 'scenarios' }, { display_title: 'scenarios candidate/2.0.8' }, { path: '.github/workflows/other.yml' }]) {
    assert.equal(runCandidate({ run }).r.stdout, 'picked=,plain-yes,linux-install,\n', JSON.stringify(run));
  }
});
test('candidate end to end: a run not started on the tag, a stage that is no candidate, and an unreadable answer keep everything', () => {
  assert.equal(runCandidate({ env: { GITHUB_REF_NAME: 'main' } }).r.stdout, 'picked=,plain-yes,linux-install,\n');
  assert.equal(runCandidate({ env: { STAGE_INPUT: 'beta' } }).r.stdout, 'picked=,plain-yes,linux-install,\n');
  assert.equal(runCandidate({ env: { GITHUB_SHA: 'not-a-sha' } }).r.stdout, 'picked=,plain-yes,linux-install,\n');
  assert.equal(runCandidate({ readError: true }).r.stdout, 'picked=,plain-yes,linux-install,\n');
  assert.equal(runCandidate({ env: { WORKFLOW_FILE: '/nonexistent/scenarios.yml' } }).r.stdout, 'picked=,plain-yes,linux-install,\n');
});
