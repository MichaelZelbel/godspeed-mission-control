import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {RUN_PREFIX, MARKER, PROVIDER_TEST} from '../scripts/run-tests.mjs';

// The tests run with one temporary folder per run (scripts/run-tests.mjs), which
// goes when the run ends. Until 16 October 2026 they wrote straight into the
// computer's temp folder, and 81,347 leftover folders filled the developer's C: drive.
const runner = fileURLToPath(new URL('../scripts/run-tests.mjs', import.meta.url));

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'run-folder-'));
  t.after(() => fs.rmSync(base, {recursive: true, force: true}));
  const outer = path.join(base, 'temp'), files = path.join(base, 'files');
  fs.mkdirSync(outer); fs.mkdirSync(files);
  return {outer, files, report: path.join(files, 'report.json')};
}
// A test that leaves a folder behind, and asks a program it starts where its temp folder is.
const leaky = (extra = '') => `import test from 'node:test';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
test('leaves a folder',()=>{const made=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-leak-'));fs.writeFileSync(path.join(made,'file.txt'),'kept by nobody');
const child=spawnSync(process.execPath,['-e','process.stdout.write(require("os").tmpdir())'],{encoding:'utf8'}).stdout;
fs.writeFileSync(process.env.REPORT,JSON.stringify({tmp:os.tmpdir(),child,made,run:process.env.GODSPEED_TEST_RUN_DIR}));${extra}});\n`;
const envFor = (box, more = {}) => {
  const env = {...process.env, TMPDIR: box.outer, TEMP: box.outer, TMP: box.outer, REPORT: box.report, ...more};
  if (!('GODSPEED_KEEP_TEST_TMP' in more)) delete env.GODSPEED_KEEP_TEST_TMP;
  return env;
};
const run = (box, file, more) => spawnSync(process.execPath, [runner, file], {env: envFor(box, more), encoding: 'utf8', timeout: 120000});

test('the tests and the programs they start get the run folder as their temp folder, and nothing is left afterwards', t => {
  const box = sandbox(t), file = path.join(box.files, 'leaky.test.mjs');
  fs.writeFileSync(file, leaky());
  const result = run(box, file);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const seen = JSON.parse(fs.readFileSync(box.report, 'utf8'));
  assert.equal(path.dirname(seen.tmp), box.outer, 'the temp folder is one folder inside the computer\'s');
  assert.ok(path.basename(seen.tmp).startsWith(RUN_PREFIX));
  assert.equal(seen.child, seen.tmp, 'a program the test starts uses the same folder');
  assert.equal(seen.run, seen.tmp);
  assert.ok(seen.made.startsWith(seen.tmp + path.sep), 'what the test made is inside it');
  assert.deepEqual(fs.readdirSync(box.outer), [], 'the run leaves nothing in the computer\'s temp folder');
});

test('a failing run is cleaned up too, and still fails', t => {
  const box = sandbox(t), file = path.join(box.files, 'failing.test.mjs');
  fs.writeFileSync(file, leaky("throw new Error('this test fails on purpose');"));
  const result = run(box, file);
  assert.notEqual(result.status, 0);
  assert.deepEqual(fs.readdirSync(box.outer), []);
});

function defaultSandbox(t) {
  const box = sandbox(t);
  const scripts = path.join(box.files, 'scripts'), tests = path.join(box.files, 'test');
  fs.mkdirSync(scripts);
  fs.mkdirSync(tests);
  const copiedRunner = path.join(scripts, 'run-tests.mjs');
  fs.copyFileSync(runner, copiedRunner);
  assert.ok(fs.statSync(new URL('../test/' + PROVIDER_TEST, import.meta.url)).isFile());
  return {...box, copiedRunner, tests, provider: path.join(tests, PROVIDER_TEST), peer: path.join(tests, '-peer.test.mjs')};
}

function runDefault(box, more = {}, cwd = box.files) {
  return spawnSync(process.execPath, [box.copiedRunner], {
    cwd, env: envFor(box, more), encoding: 'utf8', timeout: 15000,
  });
}

test('the native CLI owns inherited selection and reporter options', t => {
  const box = defaultSandbox(t), sink = path.join(box.files, 'report with spaces.tap');
  fs.writeFileSync(box.provider, "import test from 'node:test'; test.only('marked provider', () => {});");
  fs.writeFileSync(box.peer, "import test from 'node:test'; test('ordinary peer', () => {});");

  for (const [shard, included, excluded] of [['1/2', 'ordinary peer', 'marked provider'], ['2/2', 'marked provider', 'ordinary peer']]) {
    const result = runDefault(box, {NODE_OPTIONS: `--test-shard=${shard}`});
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(included), result.stdout);
    assert.ok(!result.stdout.includes(excluded), result.stdout);
  }
  for (const shard of ['invalid', '3/2']) {
    const invalid = runDefault(box, {NODE_OPTIONS: `--test-shard=${shard}`});
    assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
    assert.match(invalid.stderr, /shard/);
  }
  const only = runDefault(box, {NODE_OPTIONS: '--test-only'});
  assert.equal(only.status, 0, only.stderr);
  assert.match(only.stdout, /^ok \d+ - marked provider$/m);
  assert.doesNotMatch(only.stdout, /ordinary peer/);

  const dot = runDefault(box, {NODE_OPTIONS: '--test-reporter=dot'});
  assert.equal(dot.status, 0, dot.stderr);
  assert.equal(dot.stdout.trim(), '..');
  const report = runDefault(box, {NODE_OPTIONS: `--test-reporter=tap --test-reporter-destination="${sink}"`});
  assert.equal(report.status, 0, report.stderr);
  assert.equal(report.stdout, '');
  assert.match(fs.readFileSync(sink, 'utf8'), /^# tests 2$/m);
  const destinationOnly = runDefault(box, {NODE_OPTIONS: '--test-reporter-destination=stdout'});
  assert.equal(destinationOnly.status, 1, destinationOnly.stdout + destinationOnly.stderr);
  assert.match(destinationOnly.stderr, /must match/);
  assert.deepEqual(fs.readdirSync(box.outer), []);
});

test('default discovery distinguishes a provider-only suite from failed enumeration', t => {
  const box = defaultSandbox(t);
  fs.writeFileSync(box.provider, "import test from 'node:test'; test('only file', () => {});");
  fs.writeFileSync(path.join(box.tests, '.ignored.test.mjs'), "throw Error('hidden file ran');");
  const single = runDefault(box);
  assert.equal(single.status, 0, single.stdout + single.stderr);
  assert.match(single.stdout, /^# tests 1$/m);
  fs.writeFileSync(box.peer, "throw Error('peer ran');");

  // Root can list an execute-only directory, so inject the same filesystem error there.
  const preload = path.join(box.files, 'unreadable.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
const read = fs.readdirSync;
fs.readdirSync = (dir, ...args) => {
  if (dir === ${JSON.stringify(box.tests + path.sep)}) throw Error('EACCES: cannot list test directory');
  return read(dir, ...args);
};`);
  fs.chmodSync(box.tests, 0o111);
  try {
    const more = !process.getuid?.() ? {NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`} : {};
    const unavailable = runDefault(box, more);
    assert.equal(unavailable.status, 1, unavailable.stdout + unavailable.stderr);
    assert.equal(unavailable.stdout, '');
    assert.match(unavailable.stderr, /The tests could not start: .*EACCES/);
    assert.deepEqual(fs.readdirSync(box.outer), []);
  } finally {
    fs.chmodSync(box.tests, 0o755);
  }
});

test('the combined report preserves nested failures and the native CLI summary fields', t => {
  const box = defaultSandbox(t);
  const fixture = phase => `import {test, describe, it} from 'node:test';
describe('${phase} suite', () => {
  it('${phase} leaf', () => { if (process.env.FAIL_PHASE === '${phase}') throw Error('${phase} sentinel'); });
  if (process.env.FAIL_PHASE) {
    it('known gap', {todo: true}, () => {});
    it('disabled', {skip: true}, () => {});
  }
});
test('${phase} parent', () => {
  if (process.env.FAIL_PHASE === '${phase}') test('unawaited child', () => new Promise(() => {}));
});`;
  fs.writeFileSync(box.provider, fixture('provider'));
  fs.writeFileSync(box.peer, fixture('peer'));
  const summary = output => output.split(/\r?\n/).filter(line =>
    /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line))
    .map(line => line.replace(/^# duration_ms \d+(?:\.\d+)?$/, '# duration_ms <elapsed>'));
  for (const failure of ['', 'provider', 'peer']) {
    const env = {FAIL_PHASE: failure};
    const phased = runDefault(box, env);
    const native = spawnSync(process.execPath, ['--test', box.provider, box.peer], {
      env: envFor(box, {...env, NODE_TEST_CONTEXT: undefined}), encoding: 'utf8', timeout: 15000,
    });
    assert.equal(native.status, failure ? 1 : 0, native.stdout + native.stderr);
    assert.equal(phased.status, native.status, phased.stdout + phased.stderr);
    assert.deepEqual(summary(phased.stdout), summary(native.stdout));
    assert.equal(summary(phased.stdout).length, 8);
    assert.equal(summary(phased.stdout).at(-1), '# duration_ms <elapsed>');
    if (failure) {
      assert.match(phased.stdout, new RegExp(`^ +not ok \\d+ - ${failure} leaf$`, 'm'));
      assert.match(phased.stdout, new RegExp(`^ +error: '${failure} sentinel'$`, 'm'));
      assert.match(phased.stdout, /^# cancelled [1-9]/m);
    }
  }
});

test('the default run finishes the provider phase before the other tests, even on failure', t => {
  const box = defaultSandbox(t);
  const worker = (name, action = '') => `import test from 'node:test';
import fs from 'node:fs';
test('${name}', async t => {
  ${action}
  t.diagnostic('tests 99 from ${name}');
  const folders = ['TMPDIR', 'TEMP', 'TMP', 'GODSPEED_TEST_RUN_DIR'].map(key => process.env[key]);
  fs.appendFileSync(process.env.REPORT, JSON.stringify({name: '${name}', folders}) + '\\n');
  if (process.env.FAIL_PHASE === '${name}') throw Error('intentional failure');
});
`;
  fs.writeFileSync(box.provider, worker('provider', 'await new Promise(resolve => setTimeout(resolve, 100));'));
  fs.writeFileSync(box.peer, worker('peer'));

  for (const [failure, cwd] of [['', box.tests], ['provider', box.outer], ['peer', box.files]]) {
    fs.writeFileSync(box.report, '');
    const result = spawnSync(process.execPath, [box.copiedRunner], {
      cwd, env: envFor(box, {FAIL_PHASE: failure}), encoding: 'utf8', timeout: 120000,
    });
    assert.equal(result.status, failure ? 1 : 0, result.stdout + result.stderr);
    const entries = fs.readFileSync(box.report, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(entries.map(entry => entry.name), ['provider', 'peer']);
    const [runFolder] = entries[0].folders;
    assert.equal(path.dirname(runFolder), box.outer);
    for (const entry of entries) assert.deepEqual(entry.folders, Array(4).fill(runFolder));
    assert.deepEqual(fs.readdirSync(box.outer), []);
    const tap = result.stdout.split(/\r?\n/);
    assert.deepEqual(tap.filter(line => /^(TAP version|(?:not )?ok |1\.\.|# (?:tests|pass|fail) \d+$)/.test(line)), [
      'TAP version 13', `${failure === 'provider' ? 'not ok' : 'ok'} 1 - provider`,
      `${failure === 'peer' ? 'not ok' : 'ok'} 2 - peer`, '1..2', '# tests 2',
      `# pass ${failure ? 1 : 2}`, `# fail ${failure ? 1 : 0}`,
    ]);
    assert.match(result.stdout, /^ *# tests 99 from provider\r?$/m);
    assert.match(result.stdout, /^ *# tests 99 from peer\r?$/m);
    if (failure) assert.match(result.stdout, /intentional failure/);
  }

  fs.writeFileSync(box.report, '');
  const selected = spawnSync(process.execPath, [box.copiedRunner, 'test/-peer.test.mjs'], {
    cwd: box.files, env: envFor(box), encoding: 'utf8', timeout: 120000,
  });
  assert.equal(selected.status, 0, selected.stdout + selected.stderr);
  const {name, folders} = JSON.parse(fs.readFileSync(box.report, 'utf8'));
  assert.equal(name, 'peer');
  assert.equal(path.dirname(folders[0]), box.outer);
  assert.deepEqual(folders, Array(4).fill(folders[0]));
  assert.deepEqual(fs.readdirSync(box.outer), []);
});

test('a terminated worker fails the run and the other worker still runs', {skip: process.platform === 'win32'}, t => {
  const box = defaultSandbox(t);
  for (const [terminated, other] of [[box.provider, box.peer], [box.peer, box.provider]]) {
    fs.rmSync(box.report, {force: true});
    fs.writeFileSync(terminated, "process.kill(process.pid, 'SIGKILL');");
    fs.writeFileSync(other, "import fs from 'node:fs'; fs.writeFileSync(process.env.REPORT, 'other worker ran');");
    const result = spawnSync(process.execPath, [box.copiedRunner], {
      env: envFor(box), encoding: 'utf8', timeout: 120000,
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /signal: 'SIGKILL'/);
    assert.equal(fs.readFileSync(box.report, 'utf8'), 'other worker ran');
    assert.deepEqual(fs.readdirSync(box.outer), []);
  }
});

test('GODSPEED_KEEP_TEST_TMP keeps the folder and says where it is', t => {
  const box = sandbox(t), file = path.join(box.files, 'leaky.test.mjs');
  fs.writeFileSync(file, leaky());
  const result = run(box, file, {GODSPEED_KEEP_TEST_TMP: '1'});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const kept = fs.readdirSync(box.outer);
  assert.equal(kept.length, 1);assert.ok(kept[0].startsWith(RUN_PREFIX));
  assert.match(result.stderr, new RegExp('Test files kept in .*' + kept[0]));
  const seen = JSON.parse(fs.readFileSync(box.report, 'utf8'));
  assert.ok(fs.existsSync(path.join(seen.made, 'file.txt')));
  // A kept folder is not swept away by the next run either.
  assert.equal(run(box, file).status, 0);
  assert.deepEqual(fs.readdirSync(box.outer), kept);
});

test('a run that was killed outright is cleaned up by the next one; a run still going and folders of others stay', t => {
  const box = sandbox(t), file = path.join(box.files, 'leaky.test.mjs');
  fs.writeFileSync(file, leaky());
  const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {encoding: 'utf8'}).stdout;
  const folder = (name, marker) => { const dir = path.join(box.outer, name); fs.mkdirSync(path.join(dir, 'godspeed-leftover-abc'), {recursive: true}); fs.writeFileSync(path.join(dir, 'godspeed-leftover-abc', 'x'), 'x'); if (marker) fs.writeFileSync(path.join(dir, MARKER), JSON.stringify(marker)); return name; };
  folder(RUN_PREFIX + 'killed', {pid: Number(gone), started: '2026-10-16T00:00:00Z', keep: false});
  const running = folder(RUN_PREFIX + 'running', {pid: process.pid, started: new Date().toISOString(), keep: false});
  const foreign = folder(RUN_PREFIX + 'foreign', null);
  const other = folder('somebody-else', null);
  assert.equal(run(box, file).status, 0);
  assert.deepEqual(fs.readdirSync(box.outer).sort(), [foreign, running, other].sort());
});

function startRunner(t, box, args = []) {
  const child = spawn(process.execPath, [box.copiedRunner, ...args], {env: envFor(box), stdio: 'ignore'});
  const ended = once(child, 'exit', {signal: AbortSignal.timeout(15000)});
  ended.catch(() => {});
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  return {child, ended};
}

async function waitForFile(file) {
  const deadline = performance.now() + 5000;
  while (!fs.existsSync(file)) {
    assert.ok(performance.now() < deadline, `Timed out waiting for ${file}`);
    await delay(20);
  }
}

function trackFixture(t, box) {
  const pid = Number(fs.readFileSync(box.report, 'utf8'));
  let exited = false;
  t.after(() => {
    if (exited) return;
    try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  });
  return {pid, finished: () => { exited = true; }};
}

for (const phase of ['provider', 'peer']) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGINT twice']) {
    test(`${signal} waits for the ${phase} worker before cleaning its run folder`, {skip: process.platform === 'win32'}, async t => {
      const box = defaultSandbox(t), other = phase === 'provider' ? box.peer : box.provider;
      const stopping = box.report + '.stopping', release = box.report + '.release', done = box.report + '.done';
      fs.writeFileSync(other, "import fs from 'node:fs'; fs.writeFileSync(process.env.REPORT + '.other', 'ran');");
      fs.writeFileSync(box[phase], `import fs from 'node:fs';
const {REPORT, GODSPEED_TEST_RUN_DIR} = process.env;
process.on('SIGTERM', () => {
  fs.writeFileSync(REPORT + '.stopping', 'received');
  const timer = setInterval(() => {
    if (!fs.existsSync(REPORT + '.release')) return;
    clearInterval(timer);
    fs.writeFileSync(GODSPEED_TEST_RUN_DIR + '/teardown', 'written');
    fs.writeFileSync(REPORT + '.done', 'finished');
    process.exit(0);
  }, 20);
});
fs.writeFileSync(REPORT, String(process.pid));
setInterval(() => {}, 1000);`);
      const {child, ended} = startRunner(t, box);
      await waitForFile(box.report);
      const fixture = trackFixture(t, box);
      const first = signal === 'SIGINT twice' ? 'SIGINT' : signal;
      assert.ok(child.kill(first));
      await waitForFile(stopping);
      assert.equal(await Promise.race([ended, delay(100, 'waiting')]), 'waiting');
      assert.equal(fs.readdirSync(box.outer).length, 1);
      if (signal === 'SIGINT twice') assert.ok(child.kill('SIGINT'));
      else fs.writeFileSync(release, '');
      assert.deepEqual(await ended, [first === 'SIGINT' ? 130 : 1, null]);
      assert.throws(() => process.kill(fixture.pid, 0), {code: 'ESRCH'});
      fixture.finished();
      assert.equal(fs.existsSync(done), signal !== 'SIGINT twice');
      assert.equal(fs.existsSync(box.report + '.other'), phase === 'peer');
      assert.deepEqual(fs.readdirSync(box.outer), []);
    });
  }
}

for (const selection of ['file', 'flags only']) {
  test(`wrapper-only Ctrl+C stops a live CLI test selected by ${selection}`, {skip: process.platform === 'win32'}, async t => {
    const box = defaultSandbox(t);
    fs.writeFileSync(box.peer, `import fs from 'node:fs';
const {REPORT} = process.env;
process.on('SIGTERM', () => {
  fs.writeFileSync(REPORT + '.stopped', '');
  process.exit(0);
});
fs.writeFileSync(REPORT, String(process.pid));
setInterval(() => {}, 1000);`);
    const args = selection === 'file' ? [box.peer] : ['--test-concurrency=1'];
    const {child, ended} = startRunner(t, box, args);
    await waitForFile(box.report);
    const fixture = trackFixture(t, box);
    assert.ok(child.kill('SIGINT'));
    assert.deepEqual(await ended, [130, null]);
    await waitForFile(box.report + '.stopped');
    fixture.finished();
    assert.deepEqual(fs.readdirSync(box.outer), []);
  });
}
