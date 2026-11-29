import {randomUUID} from 'node:crypto';
import {channel} from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {run} from 'node:test';
import {PassThrough, Readable} from 'node:stream';
import {finished, pipeline} from 'node:stream/promises';
import {PROVIDER_TEST, testDirectory, testPattern} from './run-tests.mjs';

async function* suiteEvents(phases, options, setStatus) {
  // The provider checks measure real HTTP deadlines and need the CPU and disk before the suite starts.
  const counts = {tests: 0, suites: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0};
  let success = true;
  const started = performance.now();
  let topLevel = 0;
  for (const files of phases) {
    if (options.signal.aborted) break;
    let summarizing = false;
    for await (const event of run({...options, files, concurrency: true})) {
      const {type, data} = event;
      if (type === 'test:summary' && data.file === undefined) {
        for (const key of Object.keys(counts)) counts[key] += data.counts[key];
        success &&= data.success;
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
  const {tests, suites, passed, failed, cancelled, skipped, todo} = counts;
  const duration = performance.now() - started;
  const diagnostics = {tests, suites, pass: passed, fail: failed, cancelled, skipped, todo, duration_ms: duration};
  for (const [name, count] of Object.entries(diagnostics)) {
    yield {type: 'test:diagnostic', data: {nesting: 0, message: name + ' ' + count, level: 'info'}};
  }
  yield {type: 'test:summary', data: {counts: {...counts, topLevel}, duration_ms: duration, success,
    file: undefined}};
  setStatus(success ? 0 : 1);
}

function suiteOptions() {
  // On Node 22 the public run() API cannot read CLI shard or reporter settings.
  // Reuse Node's parsed options and its reporter setup, including custom reporters.
  const require = createRequire(import.meta.url);
  const {getOptionValue} = require('internal/options');
  const {validateInteger} = require('internal/validators');
  const {parseCommandLine, reporterScope} = require('internal/test_runner/utils');
  const options = parseCommandLine();
  // In process isolation, the child uses the inherited filters. Applying them in
  // the parent as well filters synthetic file tests by their path.
  Object.assign(options, {testNamePatterns: null, testSkipPatterns: null, only: false});
  const value = getOptionValue('--test-shard');
  let shard;
  if (value) {
    if (!/^\d+\/\d+$/.test(value)) throw Error('--test-shard must be in the form of <index>/<total>');
    const [index, total] = value.split('/').map(Number);
    validateInteger(total, 'options.shard.total', 1);
    validateInteger(index, 'options.shard.index', 1, total);
    if (total > 1) shard = {index, total};
  }
  return {shard, setup: options.setup, reporterScope};
}

async function main() {
  // Keep the private option reader confined to this coordinator.
  process.execArgv = process.execArgv.filter(arg => arg !== '--expose-internals');
  const {shard, setup, reporterScope} = suiteOptions();
  const names = fs.readdirSync(testDirectory).filter(name => path.matchesGlob(name, testPattern)).sort();
  const runFiles = names => names.map(name => path.join(testDirectory, name));
  const phases = shard ? [runFiles(names)] : [
    runFiles([PROVIDER_TEST]),
    runFiles(names.filter(name => name !== PROVIDER_TEST)),
  ].filter(files => files.length);

  const cancellation = new AbortController();
  const workers = new Map();
  const workerSpawns = channel('child_process');
  // Only node:test receives this per-run argument when it launches a worker.
  const marker = '--import=data:text/javascript,//' + randomUUID();
  const trackWorker = ({process: worker}) => {
    // Node publishes the handle before setting its executable and arguments.
    queueMicrotask(() => {
      if (!worker.spawnargs.includes(marker)) return;
      workers.set(worker, new Promise(resolve => worker.once('close', () => {
        workers.delete(worker);
        resolve();
      })));
    });
  };
  let stoppedBy;
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => {
    const stop = () => {
      if (stoppedBy) for (const worker of workers.keys()) worker.kill('SIGKILL');
      stoppedBy ??= signal;
      cancellation.abort();
    };
    process.on(signal, stop);
    return [signal, stop];
  });
  workerSpawns.subscribe(trackWorker);
  try {
    const output = new PassThrough({objectMode: true});
    await setup(output);
    // Node attaches its file sinks downstream of the input stream.
    const fileReports = Array.from(reporterScope.reporters)
      .map(({destination}) => destination)
      .filter(destination => destination !== process.stdout && destination !== process.stderr)
      .map(destination => finished(destination, {cleanup: true}));
    let status = 0;
    const options = {shard, signal: cancellation.signal, execArgv: [marker]};
    await Promise.all([
      pipeline(Readable.from(suiteEvents(phases, options, code => { status = code; })), output),
      ...fileReports,
    ]);
    return stoppedBy ? (stoppedBy === 'SIGINT' ? 130 : 1) : status;
  } finally {
    // Node can finish reporting cancellation before its workers exit.
    cancellation.abort();
    await Promise.all(workers.values());
    workerSpawns.unsubscribe(trackWorker);
    for (const [signal, stop] of handlers) process.off(signal, stop);
  }
}

try {
  const status = await main();
  if (status) process.exitCode = status;
} catch (error) {
  process.stderr.write(`The tests could not start: ${error.message}\n`);
  process.exitCode = 1;
}
