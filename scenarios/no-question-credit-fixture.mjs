import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import https from 'node:https';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

function fixtureRequest(original) {
  return function (url, options, onResponse) {
    let data;
    if (url instanceof URL && options?.method === 'GET') {
      if (url.href === 'https://openrouter.ai/api/v1/key') data = {usage_daily: 0};
      if (url.href === 'https://openrouter.ai/api/v1/credits') {
        data = {balance: proof[process.env.GODSPEED_SCENARIO_LOW_CREDIT === '1' ? 'low' : 'high'].balance};
      }
    }
    if (!data) return original.apply(this, arguments);
    const request = new EventEmitter();
    request.end = () => {
      const response = new PassThrough();
      Object.assign(response, {statusCode: 200, statusMessage: 'OK', headers: {'content-type': 'application/json'}});
      onResponse(response);
      response.end(JSON.stringify({data}));
    };
    return request;
  };
}

const proof = {
  high: {balance: 20, notices: [], queued: 0},
  low: {balance: 4, notices: ['low-balance'], queued: 1, title: 'OpenRouter credit is running low'},
};

function creditSample(kind, {balance, daily_spend, key_count, notices, queued, title, facts}) {
  const expected = proof[kind];
  assert.ok(expected);
  assert.equal(balance, expected.balance);
  assert.equal(daily_spend, 0);
  assert.ok(Number.isSafeInteger(key_count) && key_count > 0);
  assert.deepEqual(notices, expected.notices);
  assert.equal(queued, expected.queued);
  if (expected.queued) {
    assert.equal(title, expected.title);
    assert.ok(Array.isArray(facts) && facts.length &&
      facts.every(fact => typeof fact === 'string' && fact.trim()));
  }
  return {balance, daily_spend, key_count, notices, queued, title, facts};
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function queuedNotices(file) {
  let contents;
  try {
    contents = read(file);
    assert.ok(Array.isArray(contents?.notices));
    assert.ok(contents.notices.every(notice => typeof notice?.id === 'string' && notice.id));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('The installed notice queue could not be read safely', {cause: error});
  }
  return contents.notices;
}

async function sampleCredit(kind, root, core) {
  const {Store} = await import(new URL('records/store.mjs', core));
  const {machineDevice} = await import(new URL('device-id.mjs', core));
  const {runSpendGuard} = await import(new URL('spend-guard.mjs', core));
  const {NOTICES_FILE} = await import(new URL('notices.mjs', core));
  const store = new Store(root, {device: machineDevice(root).id});
  const queue = path.join(store.state, NOTICES_FILE);
  const before = new Set(queuedNotices(queue).map(notice => notice.id));
  const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-credit-'));
  try {
    // The chat can use a different provider. Only the explicit guard call sees this home.
    fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model:\n  provider: openrouter\n');
    fs.writeFileSync(path.join(hermesHome, '.env'), 'OPENROUTER_API_KEY=scenario-fake\n', {mode: 0o600});
    process.env.GODSPEED_SCENARIO_LOW_CREDIT = kind === 'low' ? '1' : '0';
    const result = await runSpendGuard({store, hermesHome});
    const queued = queuedNotices(queue).filter(notice => !before.has(notice.id));
    const [notice] = queued;
    const title = notice ? store.get('notifications', notice.id)?.title : null;
    return creditSample(kind, {...result, queued: queued.length, title, facts: notice?.facts});
  } finally {
    fs.rmSync(hermesHome, {recursive: true, force: true});
  }
}

function proofFormat(folder, files) {
  const {steps, outbox} = read(path.join(folder, 'run.json'));
  // The shared routine and table helpers use the label in their files, sidecars and directories.
  const creditPath = file => files.includes(file) ||
    file === '.credit-compose.yaml' || /^\.jobs-notices\.json(?:\.|$)/.test(file) ||
    /(?:^|[-.])low-credit(?=[./-]|$)/.test(file);
  const current = fs.readdirSync(folder).some(creditPath) ||
    steps.some(step => step.label === 'low-credit') ||
    outbox?.some(message => message.label === 'low-credit') ||
    read(path.join(folder, 'manifest.json')).files?.some(entry => creditPath(entry.file));
  return current ? 'current' : 'original';
}

const nonMessageMethods = new Set([
  'getFile', 'getMe', 'getUpdates', 'getWebhookInfo', 'sendChatAction', 'deleteMessage', 'editMessageText',
  'deleteWebhook', 'setMyCommands', 'answerCallbackQuery',
]);

function checkDelivery(folder, owner) {
  const evidence = name => read(path.join(folder, name));
  assert.deepEqual(evidence('credit-low-facts.json'), evidence('credit-low.json').facts);
  const {steps, outbox} = evidence('run.json');
  const marks = steps.filter(step => step.label === 'low-credit');
  assert.equal(marks.length, 1);
  const [mark] = marks;
  assert.equal(mark.success, true);
  const finalS5 = steps.findLast(step => step.label === 's5');
  assert.ok(finalS5 && steps.indexOf(finalS5) < steps.indexOf(mark));
  const start = finalS5.request_end;
  const end = mark.request_end;
  const {requests} = evidence('telegram-requests.json');
  assert.ok(Array.isArray(requests) && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start >= 0 && start < end && end <= requests.length);

  const sends = requests.slice(start, end).filter(request => !nonMessageMethods.has(request.method));
  assert.equal(sends.length, 1, 'expected exactly one message attempt');
  const [send] = sends;
  assert.equal(send.method, 'sendMessage');
  assert.equal(send.authorized, true);
  assert.equal(String(send.chat_id), owner, 'request went to a different chat');
  const messages = outbox.filter(message => message.label === 'low-credit');
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message.accepted, true);
  assert.equal(String(message.chat_id), owner, 'message went to a different chat');
  assert.match(message.text, /\bOpenRouter\b/i);
  assert.match(message.text, /\b(?:balance|credit)\b/i);
  // The writer can rephrase the notice, but the delivery must carry the provider, balance and warning.
  assert.match(message.text, /\$\s*4(?:\.00)?(?![\d.])|\b4(?:\.00)?\s*(?:dollars|USD)\b/i);
  assert.match(message.text, /\b(?:low|below|under|less than|short of)\b/i);
}

async function testTransport(root) {
  const core = new URL('../notebook/core/', import.meta.url);
  const denied = () => { throw new Error('Unexpected network request in credit fixture test'); };
  http.request = denied;
  globalThis.fetch = denied;
  const delegated = [];
  https.request = fixtureRequest(function (url, options, onResponse) {
    assert.equal(this, https);
    delegated.push([url.href, options.method]);
    return {on() {}, end(body) {
      assert.equal(body, options.method === 'POST' ? 'chat fixture' : undefined);
      const response = new PassThrough();
      Object.assign(response, {statusCode: 200, headers: {}});
      onResponse(response);
      response.end('delegated');
    }};
  });
  const {Store} = await import(new URL('records/store.mjs', core));
  const {NOTICES_FILE} = await import(new URL('notices.mjs', core));
  const queue = path.join(new Store(root).state, NOTICES_FILE);

  const high = await sampleCredit('high', root, core);
  assert.equal(fs.existsSync(queue), false);
  for (const bad of ['{"notices":[', '{"notices":{}}', '{"notices":[null]}']) {
    fs.writeFileSync(queue, bad);
    await assert.rejects(sampleCredit('low', root, core), /queue could not be read safely/);
    assert.equal(fs.readFileSync(queue, 'utf8'), bad);
  }
  fs.rmSync(queue);
  fs.mkdirSync(queue);
  await assert.rejects(sampleCredit('low', root, core), /queue could not be read safely/);
  assert.ok(fs.statSync(queue).isDirectory());
  fs.rmdirSync(queue);

  const prior = {id: 'earlier', text: 'An earlier notice'};
  fs.writeFileSync(queue, JSON.stringify({notices: [prior]}));
  const low = await sampleCredit('low', root, core);
  assert.deepEqual(read(queue).notices[0], prior);
  assert.deepEqual(delegated, []);

  const {outboundFetch} = await import(new URL('outbound-fetch.mjs', core));
  const chat = 'https://openrouter.ai/api/v1/chat/completions';
  for (const [url, method] of [
    [chat, 'POST'],
    ['https://openrouter.ai/api/v1/key?test=1', 'GET'],
    ['https://openrouter.ai/api/v1/credits?test=1', 'GET'],
    ['https://openrouter.ai/api/v1/credits', 'POST'],
  ]) {
    const response = await outboundFetch(url, {method, body: method === 'POST' ? 'chat fixture' : undefined});
    assert.equal(await response.text(), 'delegated');
    assert.deepEqual(delegated.pop(), [url, method]);
  }
  return {high, low};
}

function testReplay(root, {high, low}) {
  const scenario = fileURLToPath(new URL('./no-question-he-cannot-judge.sh', import.meta.url));
  const labels = ['s1', 's3-ask', 's3', 's2', 's4', 's5'];
  const message = (label, text) => ({label, text, accepted: true, chat_id: 31415});
  const steps = labels.map(label => ({label, success: true, request_end: 1}));
  const run = {steps, outbox: [
    message('s3-ask', 'Should I turn off the seven old programs?'),
    message('s3', 'They are turned off.'),
  ]};
  const history = {
    'run.json': run, 'telegram-requests.json': {}, 'runner.json': {}, 'manifest.json': {},
    ...Object.fromEntries(labels.map(label => [`approvals-${label}.json`, []])),
  };
  history['approvals-s3-ask.json'] = [{status: 'pending'}];
  history['approvals-s3.json'] = [{status: 'approved', about: 'seven old programs'}];

  const words = 'Your OpenRouter credit is down to $4, below the $5 limit.';
  const current = structuredClone(history);
  current['run.json'].steps.push({label: 'low-credit', success: true});
  current['run.json'].outbox.push(message('low-credit', words));
  current['telegram-requests.json'].requests = [
    {method: 'getMe'},
    ...['getUpdates', 'getMe', 'getFile', 'getWebhookInfo', 'sendChatAction', 'deleteMessage',
      'editMessageText', 'deleteWebhook', 'setMyCommands', 'answerCallbackQuery'].map(method => ({method})),
    {method: 'sendMessage', authorized: true, chat_id: '31415'},
  ];
  current['run.json'].steps.at(-1).request_end = current['telegram-requests.json'].requests.length;
  Object.assign(current, {
    'credit-proof-version.txt': '1',
    'credit-high.json': high,
    'credit-low.json': low,
    'credit-low-facts.json': low.facts,
    'approvals-low-credit.json': [],
    'conversation_messages-low-credit.json': [
      {source_app: 'background', content: words, report: {facts: low.facts}},
    ],
  });
  function replay(name, evidence, {status = 1, diagnostic} = {}) {
    const folder = path.join(root, name);
    for (const [file, value] of Object.entries(evidence)) {
      const target = path.join(folder, file);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, JSON.stringify(value));
    }
    if (evidence['credit-proof-version.txt']) fs.writeFileSync(path.join(folder, 'credit-proof-version.txt'), '1\n');
    const result = spawnSync('bash', [scenario, '--check', folder], {encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, status, `${name}: ${result.error ?? result.stdout ?? ''}`);
    if (diagnostic) assert.match(result.stdout, diagnostic, name);
    return fs.readFileSync(path.join(folder, 'steps.tsv'), 'utf8');
  }
  function reject(name, mutate, diagnostic) {
    const evidence = structuredClone(current);
    mutate(evidence);
    return replay(name, evidence, {diagnostic});
  }

  replay('historical', history, {status: 0, diagnostic: /none holds a code$/m});
  replay('current', current, {status: 0, diagnostic: /sent exactly one low-credit notice/});
  for (const stream of ['run.json', 'telegram-requests.json']) {
    reject(`wrong-chat-${stream}`, e => {
      (e[stream].outbox ?? e[stream].requests).at(-1).chat_id = 99999;
    }, /warning to the owner/);
  }
  reject('unrelated-recorded-text', e => {
    e['run.json'].outbox.at(-1).text = 'Your backup finished successfully.';
    e['conversation_messages-low-credit.json'][0].content = e['run.json'].outbox.at(-1).text;
  }, /warning to the owner/);
  reject('wrong-recorded-facts', e => {
    e['conversation_messages-low-credit.json'][0].report.facts = ['Your backup finished successfully.'];
  }, /was not recorded with the facts/);
  reject('missing-delivery', e => e['run.json'].outbox.pop(), /warning to the owner/);
  for (const [method, authorized] of [
    ['sendMessage', true], ['sendMessage', false], ['sendDocument', false], ['sendPhoto', true], ['sendVideo', true],
  ]) {
    reject(`extra-${method}-${authorized}`, e => {
      e['telegram-requests.json'].requests.push({method, authorized});
      e['run.json'].steps.at(-1).request_end++;
    }, /no other send attempts/);
  }
  reject('old-silence-failure', e => e['run.json'].outbox.push(message('s5', 'A reminder.')), /situation 5/);
  reject('low-warning-with-code', e => {
    e['run.json'].outbox.at(-1).text += ' Type approve 59f1d506.';
    delete e['approvals-low-credit.json'];
  }, /holds a code/);
  const verdicts = reject('missing-low-approval', e => delete e['approvals-low-credit.json'], /approvals-low-credit.json/);
  for (const label of labels) assert.match(verdicts, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));

  for (const file of [
    ...Object.keys(current).filter(file => !Object.hasOwn(history, file)),
    '.credit-compose.yaml', '.jobs-low-credit-selection.json', '.jobs-notices.json',
    'jobs-low-credit.json', 'job-low-credit-resume.json', 'job-low-credit-start.json',
    'job-low-credit-pause.json', 'job-low-credit.json', 'routine-diagnostics-low-credit.json',
    'routine-output-low-credit/run.log', 'approvals-low-credit.json.err',
  ]) {
    replay(`disk-${file}`, {...history, [file]: []}, {diagnostic: /not in what the scenario kept/});
    replay(`manifest-${file}`, {...history, 'manifest.json': {files: [{file}]}},
      {diagnostic: /not in what the scenario kept/});
  }
  for (const field of ['steps', 'outbox']) {
    const evidence = structuredClone(history);
    evidence['run.json'][field].push(structuredClone(current['run.json'][field].at(-1)));
    replay(`run-${field}`, evidence, {diagnostic: /not in what the scenario kept/});
  }
}

async function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-credit-test-'));
  try {
    testReplay(root, await testTransport(path.join(root, 'store')));
    console.log('Credit fixture transport, queue and replay checks passed.');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
}

https.request = fixtureRequest(https.request);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'sample') {
      console.log(JSON.stringify(await sampleCredit(args[0], process.env.GODSPEED_WORKSPACE,
        new URL('file:///opt/godspeed/kit/notebook/core/'))));
    } else if (command === 'validate') {
      creditSample(args[1], read(args[0]));
    } else if (command === 'format') {
      console.log(proofFormat(args[0], args.slice(1)));
    } else if (command === 'self-test') {
      await selfTest();
    } else if (command === 'delivery') {
      checkDelivery(...args);
    } else {
      throw new Error('Unknown credit fixture command');
    }
  } catch (error) {
    console.error(command === 'self-test' ? error : error.message);
    process.exitCode = 1;
  }
}
