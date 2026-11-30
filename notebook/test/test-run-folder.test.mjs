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

function sandbox(t, directory = 'files') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'run-folder-'));
  t.after(() => fs.rmSync(base, {recursive: true, force: true}));
  const outer = path.join(base, 'temp'), files = path.join(base, directory);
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

function defaultSandbox(t, directory) {
  const box = sandbox(t, directory);
  const scripts = path.join(box.files, 'scripts'), tests = path.join(box.files, 'test');
  fs.mkdirSync(scripts);
  fs.mkdirSync(tests);
  const copiedRunner = path.join(scripts, 'run-tests.mjs');
  fs.copyFileSync(runner, copiedRunner);
  fs.copyFileSync(new URL('../scripts/run-notebook-suite.mjs', import.meta.url), path.join(scripts, 'run-notebook-suite.mjs'));
  assert.ok(fs.statSync(new URL('../test/' + PROVIDER_TEST, import.meta.url)).isFile());
  return {...box, copiedRunner, tests, provider: path.join(tests, PROVIDER_TEST), peer: path.join(tests, '-peer.test.mjs')};
}

function runDefault(box, more = {}, cwd = box.files) {
  return spawnSync(process.execPath, [box.copiedRunner], {
    cwd, env: envFor(box, more), encoding: 'utf8', timeout: 15000,
  });
}

test('the default run preserves inherited selection and reporter options', t => {
  const box = defaultSandbox(t), sink = path.join(box.files, 'report with spaces.tap');
  fs.writeFileSync(box.provider, "import test from 'node:test'; test.only('marked provider', () => {});");
  fs.writeFileSync(box.peer, "import test from 'node:test'; test('ordinary peer', () => {});");

  for (const [shard, included, excluded] of [['1/2', 'ordinary peer', 'marked provider'], ['2/2', 'marked provider', 'ordinary peer']]) {
    const result = runDefault(box, {NODE_OPTIONS: `--test-shard=${shard}`});
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(included), result.stdout);
    assert.ok(!result.stdout.includes(excluded), result.stdout);
  }
  for (const shard of ['invalid', '0/2', '3/2', '1/0', '1/9007199254740992', '9007199254740992/2']) {
    fs.writeFileSync(sink, 'saved report');
    const invalid = runDefault(box, {NODE_OPTIONS: `--test-shard=${shard} --test-reporter=tap --test-reporter-destination="${sink}"`});
    assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
    assert.match(invalid.stderr, /shard/);
    assert.equal(fs.readFileSync(sink, 'utf8'), 'saved report', shard);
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

test('reporters receive native footer diagnostics and preserve errors and exit status', t => {
  const box = defaultSandbox(t);
  fs.writeFileSync(box.provider, '');
  fs.writeFileSync(box.peer, '');
  const reporter = path.join(box.files, 'reporter.mjs');
  fs.writeFileSync(reporter, `import fs from 'node:fs';
export default async function* (events) {
  const footer = [];
  let probe = process.env.REPORT_PROBE;
  for await (const {type, data} of events) {
    if (probe) {
      try { fs.writeFileSync(probe, 'report opened'); }
      catch (error) { process.stderr.write(error.message); process.exitCode = 7; }
      probe = undefined;
    }
    if (type === 'test:diagnostic' && data.level === 'info' && data.nesting === 0) {
      footer.push({...data, message: data.message.replace(/^duration_ms .+$/, 'duration_ms <elapsed>')});
    }
  }
  fs.writeFileSync(process.env.REPORT, JSON.stringify(footer));
}`);
  const NODE_OPTIONS = `--test-reporter=${pathToFileURL(reporter).href}`;
  const env = envFor(box, {NODE_OPTIONS});
  delete env.NODE_TEST_CONTEXT;
  const native = spawnSync(process.execPath, ['--test', box.provider, box.peer], {
    env, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(native.status, 0, native.stderr);
  const expected = JSON.parse(fs.readFileSync(box.report, 'utf8'));
  assert.equal(expected.length, 8);
  const phased = runDefault(box, {NODE_OPTIONS});
  assert.equal(phased.status, 0, phased.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(box.report, 'utf8')), expected);
  const missing = path.join(box.files, 'missing', 'report.tap');
  for (const [destination, code] of [[missing, 'ENOENT'], [box.tests, 'EISDIR']]) {
    const failed = runDefault(box, {NODE_OPTIONS: `--test-reporter=tap --test-reporter-destination="${destination}"`});
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stderr, new RegExp(code));
    assert.ok(failed.stderr.includes(destination), failed.stderr);
  }
  const failed = runDefault(box, {NODE_OPTIONS, REPORT_PROBE: missing});
  assert.equal(failed.status, 7, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /ENOENT/);
  assert.deepEqual(fs.readdirSync(box.outer), []);
});

test('inherited filters apply inside files and quoted option names use Node syntax', t => {
  const box = defaultSandbox(t);
  fs.writeFileSync(box.provider, "import test from 'node:test'; test.only('provider visible', () => {});");
  fs.writeFileSync(box.peer, "import test from 'node:test'; test('peer visible', () => {}); test('peer hidden', () => {});");
  const cases = [
    ['--test-sh"ar"d=1/2', 0, /peer visible/, /provider visible/],
    ['--test-sh"ar"d=invalid', 1, /shard/, /# tests/],
    ['--test-o"nl"y', 0, /^ok \d+ - provider visible$/m, /peer visible/],
    ['--test-re"port"er=dot', 0, /^\.\.\.\s*$/, /TAP version/],
    ['--test-reporter=tap --test-reporter-desti"nation"=stderr', 0, /TAP version/, /TAP version/],
    ['--test-name-pattern="peer visible"', 0, /^ok \d+ - peer visible$/m, /^ok \d+ - peer hidden$/m],
    ['--test-skip-pattern="peer visible"', 0, /^ok \d+ - peer hidden$/m, /^ok \d+ - peer visible$/m],
  ];
  for (const [option, status, included, excluded] of cases) {
    const result = runDefault(box, {NODE_OPTIONS: option});
    const output = status || option.endsWith('=stderr') ? result.stderr : result.stdout;
    assert.equal(result.status, status, option + '\n' + result.stdout + result.stderr);
    assert.match(output, included, option);
    assert.doesNotMatch(option.endsWith('=stderr') ? result.stdout : output, excluded, option);
  }
  assert.deepEqual(fs.readdirSync(box.outer), []);
});

test('report settings retain provider-first order and literal checkout paths', t => {
  const box = defaultSandbox(t, 'bracket[s]');
  const sibling = path.join(path.dirname(box.files), 'brackets', 'test');
  fs.mkdirSync(sibling, {recursive: true});
  fs.writeFileSync(path.join(sibling, 'wrong.test.mjs'), "throw Error('wrong checkout');");
  const fixture = (name, code) => `import test from 'node:test'; import fs from 'node:fs';
test('${name}', async () => { ${code} });`;
  fs.writeFileSync(box.provider, fixture('provider', `await new Promise(r => setTimeout(r, 100));
    fs.writeFileSync(process.env.REPORT, 'ready');`));
  fs.writeFileSync(box.peer, fixture('peer', `if (!fs.existsSync(process.env.REPORT)) throw Error('provider still running');
    throw Error('intended failure');`));
  for (const options of ['', '--test-reporter=tap', '--test-reporter=tap --test-reporter-destination=stderr',
    '--test-shard=1/2']) {
    fs.rmSync(box.report, {force: true});
    if (options.includes('shard')) fs.writeFileSync(box.report, 'ready');
    const result = runDefault(box, {NODE_OPTIONS: options}, path.dirname(box.files));
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 1, options + '\n' + output);
    assert.match(output, /intended failure/);
    assert.doesNotMatch(output, /wrong checkout|provider still running/);
  }
  for (const optionLikeValue of ['--test-shard', '--test-only', '--test-reporter', '--test-reporter-destination']) {
    const name = 'preload ' + optionLikeValue;
    fs.writeFileSync(path.join(box.files, name), '');
    fs.rmSync(box.report, {force: true});
    const result = runDefault(box, {NODE_OPTIONS: `--require "./${name}"`});
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /intended failure/);
    assert.doesNotMatch(result.stdout, /provider still running/);
  }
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
  const summary = output => {
    const lines = output.trimEnd().split(/\r?\n/);
    const plan = lines.findIndex(line => /^1\.\.\d+$/.test(line));
    assert.ok(plan >= 0, output);
    return lines.slice(plan + 1).map(line => line.replace(/^# duration_ms \d+(?:\.\d+)?$/, '# duration_ms <elapsed>'));
  };
  for (const failure of ['', 'provider', 'peer']) {
    const env = {FAIL_PHASE: failure};
    const phased = runDefault(box, env);
    const native = spawnSync(process.execPath, ['--test', box.provider, box.peer], {
      env: envFor(box, {...env, NODE_TEST_CONTEXT: undefined}), encoding: 'utf8', timeout: 15000,
    });
    assert.equal(native.status, failure ? 1 : 0, native.stdout + native.stderr);
    assert.equal(phased.status, native.status, phased.stdout + phased.stderr);
    assert.deepEqual(summary(phased.stdout), summary(native.stdout));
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

  for (const [failure, cwd, NODE_OPTIONS = ''] of [
    ['', box.tests], ['', box.files, '--test-shard=01/01'], ['provider', box.outer], ['peer', box.files],
  ]) {
    fs.writeFileSync(box.report, '');
    const result = spawnSync(process.execPath, [box.copiedRunner], {
      cwd, env: envFor(box, {FAIL_PHASE: failure, NODE_OPTIONS}), encoding: 'utf8', timeout: 120000,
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

function startRunner(t, box, args = [], more = {}) {
  const child = spawn(process.execPath, [box.copiedRunner, ...args], {env: envFor(box, more), stdio: 'ignore'});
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

function trackFixture(t, report) {
  const pid = Number(fs.readFileSync(report, 'utf8'));
  let exited = false;
  t.after(() => {
    if (exited) return;
    try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  });
  return {pid, finished: () => { exited = true; }};
}

const delayedWorker = suffix => `import fs from 'node:fs';
const {REPORT, GODSPEED_TEST_RUN_DIR} = process.env;
const base = REPORT + ${JSON.stringify(suffix)};
process.on('SIGTERM', () => {
  fs.writeFileSync(base + '.stopping', 'received');
  const timer = setInterval(() => {
    if (!fs.existsSync(base + '.release')) return;
    clearInterval(timer);
    fs.writeFileSync(GODSPEED_TEST_RUN_DIR + '/teardown' + ${JSON.stringify(suffix)}, 'written');
    fs.writeFileSync(base + '.done', 'finished');
    process.exit(0);
  }, 20);
});
fs.writeFileSync(base, String(process.pid));
setInterval(() => {}, 1000);`;

test('terminal Ctrl+C keeps the run folder until the provider worker tears down', {
  skip: process.platform !== 'linux' || spawnSync('script', ['--version'], {timeout: 3000}).status !== 0,
}, async t => {
  const box = defaultSandbox(t);
  fs.writeFileSync(box.provider, delayedWorker(''));
  const terminal = spawn('script', ['-qefc', 'exec "$FIXTURE_NODE" "$FIXTURE_RUNNER"', '/dev/null'], {
    env: envFor(box, {FIXTURE_NODE: process.execPath, FIXTURE_RUNNER: box.copiedRunner, NODE_OPTIONS: ''}),
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  t.after(() => { if (terminal.exitCode === null && terminal.signalCode === null) terminal.kill('SIGTERM'); });
  const ended = once(terminal, 'exit', {signal: AbortSignal.timeout(15000)});
  ended.catch(() => {});
  await waitForFile(box.report);
  const fixture = trackFixture(t, box.report);
  terminal.stdin.write('\x03');
  await waitForFile(box.report + '.stopping');
  assert.equal(await Promise.race([ended, delay(70, 'waiting')]), 'waiting');
  assert.equal(fs.readdirSync(box.outer).length, 1);
  fs.writeFileSync(box.report + '.release', '');
  assert.deepEqual(await ended, [130, null]);
  assert.equal(fs.readFileSync(box.report + '.done', 'utf8'), 'finished');
  await waitForWorkerExit(fixture.pid);
  fixture.finished();
  assert.deepEqual(fs.readdirSync(box.outer), []);
});

for (const phase of ['provider', 'peer']) {
  const configurations = [
    '', '--test-only', '--test-reporter=tap', '--test-reporter=tap --test-reporter-destination=stderr',
    '--test-shard=' + (phase === 'provider' ? '2/2' : '1/2'),
  ];
  for (const NODE_OPTIONS of configurations) {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGINT twice']) {
      test(`${signal} waits for the ${phase} worker with ${NODE_OPTIONS || 'default options'}`,
        {skip: process.platform === 'win32'}, async t => {
          const box = defaultSandbox(t), other = phase === 'provider' ? box.peer : box.provider;
          const stopping = box.report + '.stopping', release = box.report + '.release', done = box.report + '.done';
          fs.writeFileSync(other, "import fs from 'node:fs'; fs.writeFileSync(process.env.REPORT + '.other', 'ran');");
          fs.writeFileSync(box[phase], delayedWorker(''));
          const {child, ended} = startRunner(t, box, [], {NODE_OPTIONS});
          await waitForFile(box.report);
          const fixture = trackFixture(t, box.report);
          const first = signal === 'SIGINT twice' ? 'SIGINT' : signal;
          assert.ok(child.kill(first));
          await waitForFile(stopping);
          assert.equal(await Promise.race([ended, delay(70, 'waiting')]), 'waiting');
          assert.equal(fs.readdirSync(box.outer).length, 1);
          if (signal === 'SIGINT twice') assert.ok(child.kill('SIGINT'));
          else fs.writeFileSync(release, '');
          assert.deepEqual(await ended, [first === 'SIGINT' ? 130 : 1, null]);
          assert.throws(() => process.kill(fixture.pid, 0), {code: 'ESRCH'});
          fixture.finished();
          assert.equal(fs.existsSync(done), signal !== 'SIGINT twice');
          assert.equal(fs.existsSync(box.report + '.other'), phase === 'peer' && !NODE_OPTIONS.includes('shard'));
          assert.deepEqual(fs.readdirSync(box.outer), []);
        });
    }
  }

  test(`the ${phase} phase ignores a preload child with the worker's file argument`, {skip: process.platform === 'win32'}, async t => {
    const box = defaultSandbox(t);
    const preload = path.join(box.files, 'observer.mjs');
    fs.writeFileSync(preload, `import fs from 'node:fs';
import {spawn} from 'node:child_process';
const {REPORT, WATCHED_FILE} = process.env;
if (process.argv[1]?.endsWith('/run-notebook-suite.mjs')) {
  const timer = setInterval(() => {
    if (!fs.existsSync(REPORT + '.ready')) return;
    clearInterval(timer);
    const observer = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)', WATCHED_FILE], {stdio: 'ignore'});
    observer.unref();
    fs.writeFileSync(REPORT + '.observer', String(observer.pid));
  }, 20);
  timer.unref();
}`);
    fs.writeFileSync(phase === 'provider' ? box.peer : box.provider, '');
    fs.writeFileSync(box[phase], `import fs from 'node:fs';
const {REPORT} = process.env;
fs.writeFileSync(REPORT + '.ready', '');
const deadline = Date.now() + 5000;
while (!fs.existsSync(REPORT + '.observer') && Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, 20));
}
if (!fs.existsSync(REPORT + '.observer')) throw Error('observer did not start');`);
    const {ended} = startRunner(t, box, [], {
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, WATCHED_FILE: box[phase],
    });
    await waitForFile(box.report + '.observer');
    const observer = trackFixture(t, box.report + '.observer');
    assert.deepEqual(await ended, [0, null]);
    assert.doesNotThrow(() => process.kill(observer.pid, 0));
    assert.deepEqual(fs.readdirSync(box.outer), []);
  });
}

async function waitForWorkerExit(pid) {
  const deadline = performance.now() + 5000;
  while (true) {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === 'ESRCH') return; throw error; }
    assert.ok(performance.now() < deadline, 'worker did not exit');
    await delay(20);
  }
}

for (const escalate of [false, true]) {
  for (const suffixes of [['.first', '.second'], ['.second', '.first']]) {
    test(`cancellation ${escalate ? 'escalates' : 'waits for both peers'} when ${suffixes[0]} is released first`, {
      skip: process.platform === 'win32' || os.availableParallelism() < 3,
    }, async t => {
      const box = defaultSandbox(t);
      fs.writeFileSync(box.provider, '');
      fs.writeFileSync(box.peer, delayedWorker('.first'));
      fs.writeFileSync(path.join(box.tests, 'second.test.mjs'), delayedWorker('.second'));
      const reports = suffixes.map(suffix => box.report + suffix);
      const {child, ended} = startRunner(t, box, [], {NODE_OPTIONS: '--test-reporter=tap'});
      const [first, second] = await Promise.all(reports.map(async report => {
        await waitForFile(report);
        return trackFixture(t, report);
      }));
      assert.ok(child.kill('SIGINT'));
      await Promise.all(reports.map(report => waitForFile(report + '.stopping')));
      assert.equal(await Promise.race([ended, delay(100, 'waiting')]), 'waiting');
      fs.writeFileSync(reports[0] + '.release', '');
      await waitForFile(reports[0] + '.done');
      await waitForWorkerExit(first.pid);
      first.finished();
      assert.equal(await Promise.race([ended, delay(100, 'waiting')]), 'waiting');
      assert.equal(fs.readdirSync(box.outer).length, 1);

      if (escalate) assert.ok(child.kill('SIGINT'));
      else fs.writeFileSync(reports[1] + '.release', '');
      assert.deepEqual(await ended, [130, null]);
      assert.throws(() => process.kill(second.pid, 0), {code: 'ESRCH'});
      second.finished();
      assert.equal(fs.existsSync(reports[1] + '.done'), !escalate);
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
    const fixture = trackFixture(t, box.report);
    assert.ok(child.kill('SIGINT'));
    assert.deepEqual(await ended, [130, null]);
    await waitForFile(box.report + '.stopped');
    fixture.finished();
    assert.deepEqual(fs.readdirSync(box.outer), []);
  });
}
