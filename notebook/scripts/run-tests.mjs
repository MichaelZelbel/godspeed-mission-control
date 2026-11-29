#!/usr/bin/env node
// Runs the notebook's tests (node --test) with a temporary folder of their own.
//
// The tests make their workspaces with fs.mkdtemp in os.tmpdir(), and many never
// remove them: by 16 October 2026, 81,347 godspeed-* folders (about 21 GB) had
// built up since 2 October on the developer's PC and filled its C: drive. Instead of
// cleaning up after each of the 250 test files, every run gets one fresh folder,
// handed to the tests and everything they start as TMPDIR, TEMP and TMP (what
// os.tmpdir() reads, in Node and in Python), and the folder is removed when the
// run ends, also after a failure or Ctrl+C. A run killed outright cannot clean
// up; the next run removes its folder.
//
//   node scripts/run-tests.mjs [node --test options] [files or patterns]
//   GODSPEED_KEEP_TEST_TMP=1 keeps the folder for a look afterwards.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {run} from 'node:test';
import {spec, tap} from 'node:test/reporters';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export const RUN_PREFIX = 'godspeed-test-run-';
export const MARKER = '.godspeed-test-run.json';

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// Everything but the marker first, so a folder that could not be emptied (a file
// a stray process still holds open on Windows) is still recognised next time.
export function removeRun(dir) {
  let left = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (error) { return error.code === 'ENOENT'; }
  for (const name of names) {
    if (name === MARKER) continue;
    try { fs.rmSync(path.join(dir, name), {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); } catch { left++; }
  }
  if (left) return false;
  try { fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); return true; } catch { return false; }
}

// The folders of earlier runs whose runner is gone and that nobody asked to keep.
export function sweepRuns(outer) {
  let names = [];
  try { names = fs.readdirSync(outer).filter(name => name.startsWith(RUN_PREFIX)); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const dir = path.join(outer, name);
    let run;
    try { run = JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); } catch { continue; }
    if (run.keep || alive(run.pid)) continue;
    if (removeRun(dir)) removed++;
  }
  return removed;
}

const testDirectory = fileURLToPath(new URL('../test/', import.meta.url));
export const PROVIDER_TEST = 'stalled-provider.test.mjs';

function explicitArgs(argv) {
  const pattern = path.relative(process.cwd(), path.join(testDirectory, '*.test.mjs')).split(path.sep).join('/');
  return argv.some(arg => !arg.startsWith('-')) ? argv : [...argv, pattern];
}

async function* defaultEvents(signal, fail) {
  // The provider checks measure real HTTP deadlines and need the CPU and disk before the suite starts.
  const peers = fs.globSync('*.test.mjs', {cwd: testDirectory}).sort().filter(name => name !== PROVIDER_TEST);
  const counts = {tests: 0, suites: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0};
  const started = performance.now();
  let topLevel = 0;
  for (const names of [[PROVIDER_TEST], peers]) {
    if (signal.aborted || !names.length) break;
    const files = names.map(name => path.join(testDirectory, name));
    let summarizing = false;
    for await (const event of run({files, concurrency: true, signal})) {
      const {type, data} = event;
      if (type === 'test:summary' && data.file === undefined) {
        const {tests, suites, passed, failed, cancelled, skipped, todo} = data.counts;
        counts.tests += tests;
        counts.suites += suites;
        counts.pass += passed;
        counts.fail += failed;
        counts.cancelled += cancelled;
        counts.skipped += skipped;
        counts.todo += todo;
        if (!data.success) fail();
      } else if (data.nesting === 0 && (type === 'test:pass' || type === 'test:fail')) {
        yield {type, data: {...data, testNumber: ++topLevel}};
      } else if (type === 'test:plan' && data.nesting === 0) {
        // Node emits the run's counters between its root plan and root summary.
        summarizing = true;
      } else if (!(summarizing && type === 'test:diagnostic' && data.nesting === 0)) {
        yield event;
      }
    }
  }
  yield {type: 'test:plan', data: {nesting: 0, count: topLevel}};
  for (const [name, count] of Object.entries({...counts, duration_ms: performance.now() - started})) {
    yield {type: 'test:diagnostic', data: {nesting: 0, message: name + ' ' + count}};
  }
}

async function runDefault(env, signal) {
  const keys = ['TMPDIR', 'TEMP', 'TMP', 'GODSPEED_TEST_RUN_DIR', 'NODE_TEST_CONTEXT'];
  const saved = keys.map(key => process.env[key]);
  try {
    for (const key of keys) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    let status = 0;
    const events = Readable.from(defaultEvents(signal, () => { status = 1; }));
    await pipeline(events.compose(process.stdout.isTTY ? spec : tap), process.stdout, {end: false});
    return status;
  } finally {
    for (const [index, key] of keys.entries()) {
      if (saved[index] === undefined) delete process.env[key];
      else process.env[key] = saved[index];
    }
  }
}

export async function main(argv = process.argv.slice(2)) {
  const outer = os.tmpdir(), keep = /^(1|true|yes|on)$/i.test(process.env.GODSPEED_KEEP_TEST_TMP || '');
  sweepRuns(outer);
  const dir = fs.mkdtempSync(path.join(outer, RUN_PREFIX));
  fs.writeFileSync(path.join(dir, MARKER), JSON.stringify({pid: process.pid, started: new Date().toISOString(), keep}) + '\n');
  const env = {...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, GODSPEED_TEST_RUN_DIR: dir};
  // Started from inside a test, node --test would otherwise report to that test's runner.
  delete env.NODE_TEST_CONTEXT;

  let child, stoppedBy;
  const cancellation = new AbortController();
  // Ctrl+C can reach both the wrapper and its workers through the process group.
  // Node owns cancellation for the default run. Explicit runs forward the signal to the CLI child.
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => {
    const stop = () => {
      child?.kill(stoppedBy ? 'SIGKILL' : signal);
      stoppedBy ??= signal;
      cancellation.abort();
    };
    process.on(signal, stop);
    return [signal, stop];
  });
  try {
    if (!argv.length) {
      const status = await runDefault(env, cancellation.signal);
      return stoppedBy ? (stoppedBy === 'SIGINT' ? 130 : 1) : status;
    }
    const {code, signal} = await new Promise((resolve, reject) => {
      child = spawn(process.execPath, ['--test', ...explicitArgs(argv)], {stdio: 'inherit', env});
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({code, signal}));
    });
    if (stoppedBy) return stoppedBy === 'SIGINT' ? 130 : 1;
    if (signal) process.stderr.write(`The tests stopped on ${signal}.\n`);
    return code ?? 1;
  } catch (error) {
    process.stderr.write(`The tests could not start: ${error.message}\n`);
    return 1;
  } finally {
    for (const [signal, stop] of handlers) process.off(signal, stop);
    if (keep) process.stderr.write(`Test files kept in ${dir}\n`);
    else if (!removeRun(dir)) process.stderr.write(`Some test files in ${dir} were still in use and stay until the next test run removes them.\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
