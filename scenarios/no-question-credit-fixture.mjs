import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import https from 'node:https';
import {EventEmitter, once} from 'node:events';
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

const lowWarning = `Your lowest remaining OpenRouter balance is $${proof.low.balance.toFixed(2)}, below your $5.00 limit. Change this limit in Settings under Connect AI.`;
// Distinct from the plain fallback so bypassing the report writer fails the delivery check.
const writtenWarning = 'Your OpenRouter credit is down to $4.00, below your $5.00 limit. You can change the limit in Settings under Connect AI.';

async function startReportServer(providerFile) {
  const server = http.createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/chat/completions');
      request.setEncoding('utf8');
      let body = '';
      for await (const chunk of request) body += chunk;
      const input = JSON.parse(JSON.parse(body).messages.find(message => message.role === 'user').content);
      assert.equal(input.kind, 'background-report');
      assert.equal(input.handover?.about, 'OpenRouter spending');
      assert.deepEqual(input.handover.facts, [lowWarning]);
      const content = JSON.stringify({reports: [{about: input.handover.about, text: writtenWarning}]});
      response.writeHead(200, {'content-type': 'application/json'});
      response.end(JSON.stringify({choices: [{message: {content}}]}));
    } catch {
      response.writeHead(400);
      response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  try {
    const url = `http://127.0.0.1:${server.address().port}/chat/completions`;
    const backup = fs.mkdtempSync(path.join(path.dirname(providerFile), '.credit-provider-'));
    const saved = path.join(backup, 'provider.json');
    try {
      const local = path.join(backup, 'local.json');
      fs.copyFileSync(providerFile, saved);
      fs.writeFileSync(local, JSON.stringify({url, key: 'fixture', model: 'fixture'}), {mode: 0o600});
      fs.renameSync(local, providerFile);
    } catch (error) {
      fs.rmSync(backup, {recursive: true, force: true});
      throw error;
    }
    return {
      url,
      stop() {
        close();
        fs.renameSync(saved, providerFile);
        fs.rmdirSync(backup);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

async function serveReport() {
  const {Store} = await import('file:///opt/godspeed/kit/notebook/core/records/store.mjs');
  const providerFile = path.join(new Store(process.env.GODSPEED_WORKSPACE).state, 'provider.json');
  const report = await startReportServer(providerFile);
  let timer;
  try {
    process.stdin.resume();
    console.log('ready');
    await Promise.race([
      once(process.stdin, 'end'),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Local report fixture timed out')), 360000); }),
    ]);
  } finally {
    clearTimeout(timer);
    process.stdin.pause();
    report.stop();
  }
}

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
    assert.deepEqual(facts, [lowWarning]);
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
    const notices = queuedNotices(queue);
    const queued = notices.filter(notice => !before.has(notice.id));
    const [notice] = queued;
    const title = notice ? store.get('notifications', notice.id)?.title : null;
    const sample = creditSample(kind, {...result, queued: queued.length, title, facts: notice?.facts});
    if (kind === 'low') assert.equal(notice.text, lowWarning);
    return sample;
  } finally {
    fs.rmSync(hermesHome, {recursive: true, force: true});
  }
}

function proofFormat(folder, files) {
  const hasLabel = ({steps, outbox}) =>
    steps?.some(step => step.label === 'low-credit') ||
    outbox?.some(message => message.label === 'low-credit');
  const file = name => path.join(folder, name);
  const driverHasLabel = () => fs.existsSync(file('telegram-run.json')) && hasLabel(read(file('telegram-run.json')));
  const hasVerdict = () => fs.existsSync(file('steps.tsv')) &&
    /^(?:PASS|FAIL) no-question-he-cannot-judge: low-credit(?=:|\r?$)/m.test(fs.readFileSync(file('steps.tsv'), 'utf8'));
  // The shared routine and table helpers use the label in their files, sidecars and directories.
  const creditPath = file => files.includes(file) ||
    file === '.credit-compose.yaml' || /^\.jobs-notices\.json(?:\.|$)/.test(file) ||
    /(?:^|[-.])low-credit(?=[./-]|$)/.test(file);
  const current = fs.readdirSync(folder).some(creditPath) ||
    hasLabel(read(file('run.json'))) || hasVerdict() || driverHasLabel() ||
    read(file('manifest.json')).files?.some(entry => creditPath(entry.file));
  return current ? 'current' : 'original';
}

const nonMessageMethods = new Set([
  'getFile', 'getMe', 'getUpdates', 'getWebhookInfo', 'sendChatAction', 'deleteWebhook',
]);
const digestPattern = /^[0-9a-f]{64}$/;

function checkApprovals(file) {
  const data = read(file);
  const rows = Array.isArray(data) ? data : data?.data;
  assert.ok(Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && !Array.isArray(row)));
}

function terminalDigest(folder) {
  return createHash('sha256').update(fs.readFileSync(path.join(folder, 'telegram-requests.json'))).digest('hex');
}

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
  const {requests, sent} = evidence('telegram-requests.json');
  assert.ok(Array.isArray(requests) && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start >= 0 && start < end && end <= requests.length);

  const warnings = sent.filter(message => String(message.chat_id) === owner && message.text.trim() === writtenWarning);
  assert.equal(warnings.length, 1);
  const warningId = warnings[0].message_id;
  assert.ok(Number.isSafeInteger(warningId) && warningId > 0);
  // Any edit or deletion changes what someone sees, whatever chat it targets. A menu request
  // is housekeeping only when it repeats the menu last registered for its scope before the interval.
  const menus = new Map();
  // Only requests Telegram would accept count, and a deleted menu is no longer registered.
  for (const request of requests.slice(0, start)) {
    if (request.authorized !== true || !digestPattern.test(request.menu_scope_digest ?? '')) continue;
    if (request.method === 'setMyCommands') menus.set(request.menu_scope_digest, request.commands_digest);
    if (request.method === 'deleteMyCommands') menus.delete(request.menu_scope_digest);
  }
  const harmless = request => nonMessageMethods.has(request.method) ||
    (request.method === 'answerCallbackQuery' && request.callback_silent === true) ||
    (request.method === 'setMyCommands' && request.authorized === true &&
      digestPattern.test(request.commands_digest ?? '') &&
      menus.get(request.menu_scope_digest) === request.commands_digest);
  const sends = requests.slice(start, end).filter(request => !harmless(request));
  assert.equal(sends.length, 1, 'expected exactly one message attempt');
  assert.ok(requests.slice(end).every(harmless),
    'unexpected message attempt after the low-credit mark');
  assert.equal(evidence('credit-terminal.json'), terminalDigest(folder), 'the retained request log differs from the terminal capture');
  const [send] = sends;
  assert.equal(send.method, 'sendMessage');
  assert.equal(send.authorized, true);
  assert.equal(String(send.chat_id), owner, 'request went to a different chat');
  const messages = outbox.filter(message => message.label === 'low-credit');
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message.accepted, true);
  assert.equal(String(message.chat_id), owner, 'message went to a different chat');
  assert.equal(message.text.trim(), writtenWarning);
}

async function testTransport(root) {
  const core = new URL('../notebook/core/', import.meta.url);
  const denied = () => { throw new Error('Unexpected network request in credit fixture test'); };
  http.request = denied;
  const fetch = globalThis.fetch;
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
  const [previous, notice] = read(queue).notices;
  assert.deepEqual(previous, prior);
  assert.notEqual(notice.written, true);
  const providerFile = path.join(new Store(root).state, 'provider.json');
  const priorProvider = JSON.stringify({
    url: 'https://example.invalid/chat/completions', key: 'fake', model: 'test',
  });
  fs.writeFileSync(providerFile, priorProvider, {mode: 0o600});
  const report = await startReportServer(providerFile);
  try {
    globalThis.fetch = (url, options) => {
      assert.equal(url, report.url);
      return fetch(url, options);
    };
    const say = ['say', '--godspeed', root, '--home', root];
    const {main} = await import('../notebook/scripts/background-report.mjs');
    assert.equal(await main(say, JSON.stringify(notice)), writtenWarning);
    assert.equal(await main(say, JSON.stringify({...notice, facts: ['Your backup finished.']})), lowWarning);
  } finally {
    report.stop();
    globalThis.fetch = denied;
  }
  assert.equal(fs.readFileSync(providerFile, 'utf8'), priorProvider);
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

function recordCallbacks(root) {
  const fixture = fileURLToPath(new URL('../docker/test/fake-telegram.py', import.meta.url));
  const record = path.join(root, 'callback-requests.json');
  const result = spawnSync('python3', ['-B', '-c', `
import importlib.util
import json
import sys
import urllib.parse
import urllib.request

spec = importlib.util.spec_from_file_location("fake_telegram", sys.argv[1])
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
token = "test-token"
with fixture.serve(fixture.Fake(token, {}, sys.argv[2])) as server:
    endpoint = f"http://127.0.0.1:{server.server_port}/bot{token}/answerCallbackQuery"
    for fields in ({}, {"text": "Extra notification", "show_alert": False}, {"show_alert": True}):
        payload = json.dumps({"callback_query_id": "cq1", **fields}).encode()
        request = urllib.request.Request(endpoint, payload, {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=2) as response:
            assert json.load(response)["result"] is True
    for query in ("text=&show_alert=false", "url=https%3A%2F%2Fexample.invalid"):
        with urllib.request.urlopen(endpoint + "?callback_query_id=cq1&" + query, timeout=2) as response:
            assert json.load(response)["result"] is True
    menus = endpoint.replace("answerCallbackQuery", "setMyCommands")
    menu = [{"command": "start", "description": "Start"}]
    private = {"type": "all_private_chats"}
    for commands, scope in ((menu, None), (menu, None), ([*menu, {"command": "extra", "description": "Extra"}], None),
                            (menu, private)):
        payload = json.dumps({"commands": commands, **({"scope": scope} if scope else {})}).encode()
        request = urllib.request.Request(menus, payload, {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=2) as response:
            assert json.load(response)["result"] is True
    query = urllib.parse.urlencode({"commands": json.dumps(menu)})
    with urllib.request.urlopen(menus + "?" + query, timeout=2) as response:
        assert json.load(response)["result"] is True
    request = urllib.request.Request(menus.replace("setMyCommands", "deleteMyCommands"), b"{}",
                                     {"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=2) as response:
        assert json.load(response)["result"] is True
`, fixture, record], {encoding: 'utf8', timeout: 10000});
  assert.equal(result.status, 0, result.error ?? result.stderr);
  const requests = read(record).requests.map(({t, ...request}) => request);
  const callbacks = requests.slice(0, 5);
  assert.deepEqual(callbacks, [true, false, false, true, false].map(callback_silent =>
    ({method: 'answerCallbackQuery', authorized: true, callback_silent})));
  const deletion = requests.pop();
  assert.equal(deletion.method, 'deleteMyCommands');
  assert.equal(deletion.commands_digest, undefined);
  const menus = requests.slice(5);
  assert.equal(menus.length, 5);
  for (const request of menus) {
    assert.equal(request.method, 'setMyCommands');
    assert.match(request.commands_digest, /^[0-9a-f]{64}$/);
    assert.match(request.menu_scope_digest, /^[0-9a-f]{64}$/);
  }
  const [menu, repeated, changed, scoped, fromQuery] = menus.map(request => request.commands_digest);
  assert.equal(repeated, menu);
  assert.notEqual(changed, menu);
  assert.notEqual(scoped, menu);
  assert.notEqual(menus[3].menu_scope_digest, menus[0].menu_scope_digest);
  assert.equal(menus[2].menu_scope_digest, menus[0].menu_scope_digest);
  assert.equal(fromQuery, menu);
  assert.equal(deletion.menu_scope_digest, menus[0].menu_scope_digest);
  return [...callbacks, menus[0], menus[2], menus[3], deletion];
}

function testReplay(root, {high, low}) {
  const scenario = fileURLToPath(new URL('./no-question-he-cannot-judge.sh', import.meta.url));
  const labels = ['s1', 's3-ask', 's3', 's2', 's4', 's5'];
  const message = (label, text) => ({label, text, accepted: true, chat_id: 31415});
  const steps = labels.map(label => ({label, success: true, request_end: 2}));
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

  const words = writtenWarning;
  const version = '2';
  const confirmationId = 101;
  const warningId = 102;
  const [ack, notification, alert, emptyAck, redirect, menu, changedMenu, scopedMenu, menuDeletion] = recordCallbacks(root);
  const current = structuredClone(history);
  current['run.json'].steps.push({label: 'low-credit', success: true});
  current['run.json'].outbox.push(message('low-credit', words));
  // The menu registered before the interval may be repeated in it, never changed.
  current['telegram-requests.json'].requests = [
    menu, scopedMenu,
    ...['getUpdates', 'getMe', 'getFile', 'getWebhookInfo', 'sendChatAction',
      'deleteWebhook'].map(method => ({method})),
    menu, scopedMenu, ack, emptyAck,
    {method: 'sendMessage', authorized: true, chat_id: '31415'},
  ];
  current['telegram-requests.json'].sent = [
    run.outbox[0],
    {...run.outbox[1], message_id: confirmationId},
    {...message('low-credit', words), message_id: warningId},
  ];
  current['run.json'].steps.at(-1).request_end = current['telegram-requests.json'].requests.length;
  const requestDigest = record => createHash('sha256').update(JSON.stringify(record)).digest('hex');
  Object.assign(current, {
    'credit-proof-version.txt': version,
    'credit-high.json': high,
    'credit-low.json': low,
    'credit-low-facts.json': low.facts,
    'credit-terminal.json': true,
    'approvals-low-credit.json': [],
    'conversation_messages-low-credit.json': [
      {source_app: 'background', content: words, report: {facts: low.facts}},
    ],
  });
  function writeEvidence(folder, evidence, raw = {}) {
    for (const [file, value] of Object.entries(evidence)) {
      if (file === 'credit-terminal.json' && value === true) continue;
      const target = path.join(folder, file);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, raw[file] ?? JSON.stringify(value));
    }
    if (evidence['credit-terminal.json'] === true) {
      fs.writeFileSync(path.join(folder, 'credit-terminal.json'), JSON.stringify(terminalDigest(folder)));
    }
    if (evidence['credit-proof-version.txt']) fs.writeFileSync(path.join(folder, 'credit-proof-version.txt'), version + '\n');
  }
  function replay(name, evidence, {status = 1, diagnostic, raw = {}} = {}) {
    const folder = path.join(root, name);
    writeEvidence(folder, evidence, raw);
    const result = spawnSync('bash', [scenario, '--check', folder], {
      env: {...process.env, GITHUB_STEP_SUMMARY: '', GODSPEED_SCENARIO_RESULTS: ''},
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, status, `${name}: ${result.error ?? result.stdout ?? ''}`);
    if (diagnostic) assert.match(result.stdout, diagnostic, name);
    return fs.readFileSync(path.join(folder, 'steps.tsv'), 'utf8');
  }
  function reject(name, mutate, diagnostic, raw) {
    const evidence = structuredClone(current);
    mutate(evidence);
    return replay(name, evidence, {diagnostic, raw});
  }

  testCollection(root, scenario, history, current, labels, message, writeEvidence, {ack, alert, changedMenu});
  replay('historical', history, {status: 0, diagnostic: /none holds a code$/m});
  replay('current', current, {status: 0, diagnostic: /sent exactly one low-credit notice/,
    raw: {'telegram-requests.json': JSON.stringify(current['telegram-requests.json'], null, 2) + '\n'}});
  for (const [kind, request] of Object.entries({notification, alert, redirect, unrecorded: {method: ack.method}})) {
    for (const afterMark of [false, true]) {
      reject(`callback-${kind}-${afterMark ? 'after' : 'before'}-mark`, e => {
        e['telegram-requests.json'].requests.push(request);
        if (!afterMark) e['run.json'].steps.at(-1).request_end++;
      }, /no other send attempts/);
    }
  }
  for (const stream of ['run.json', 'telegram-requests.json']) {
    reject(`wrong-chat-${stream}`, e => {
      (e[stream].outbox ?? e[stream].requests).at(-1).chat_id = 99999;
    }, /warning to the owner/);
  }
  for (const [name, text] of [
    ['unrelated', 'Your backup finished successfully.'],
    ['denial', 'Your OpenRouter credit is $4 and is not low.'],
    ['reassurance', 'Your OpenRouter balance is $4 and fine. The risk of running out is low.'],
    ['spelled-out-denial', 'Your OpenRouter credit is four dollars and is not low.'],
    ['writer-fallback', lowWarning],
  ]) {
    reject(`recorded-${name}`, e => {
      e['run.json'].outbox.at(-1).text = text;
      e['conversation_messages-low-credit.json'][0].content = text;
    }, /warning to the owner/);
  }
  reject('wrong-recorded-facts', e => {
    e['conversation_messages-low-credit.json'][0].report.facts = ['Your backup finished successfully.'];
  }, /was not recorded with the facts/);
  reject('wrong-snapshot-and-recorded-facts', e => {
    const facts = ['Your backup finished successfully.'];
    e['credit-low-facts.json'] = facts;
    e['conversation_messages-low-credit.json'][0].report.facts = facts;
  }, /warning to the owner/);
  reject('missing-delivery', e => e['run.json'].outbox.pop(), /warning to the owner/);
  for (const [method, authorized] of [
    ['sendMessage', true], ['sendMessage', false], ['sendDocument', false], ['sendPhoto', true], ['sendVideo', true],
  ]) {
    reject(`extra-${method}-${authorized}`, e => {
      e['telegram-requests.json'].requests.push({method, authorized});
      e['run.json'].steps.at(-1).request_end++;
    }, /no other send attempts/);
  }
  reject('first-request-refusal', e => {
    const start = e['run.json'].steps.at(-2).request_end;
    e['telegram-requests.json'].requests.splice(start, 0, {method: 'sendDocument', authorized: false});
    e['run.json'].steps.at(-1).request_end++;
  }, /no other send attempts/);
  for (const [method, authorized] of [['sendMessage', true], ['sendDocument', false]]) {
    reject(`after-mark-${method}`, e => {
      e['telegram-requests.json'].requests.push({method, authorized});
    }, /no other send attempts/);
  }
  for (const [target, id] of Object.entries({confirmation: confirmationId, warning: warningId})) {
    for (const method of ['editMessageText', 'deleteMessage']) {
      for (const afterMark of [false, true]) {
        const verdicts = reject(`${method}-${target}-${afterMark ? 'after' : 'before'}-mark`, e => {
          e['telegram-requests.json'].requests.push({method, authorized: true, chat_id: '31415', message_id: String(id)});
          if (!afterMark) e['run.json'].steps.at(-1).request_end++;
        }, /no other send attempts/);
        for (const label of labels) assert.match(verdicts, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));
      }
    }
  }
  const otherChat = {editMessageText: 12345, deleteMessage: '-1001234'};
  for (const [method, chat] of Object.entries(otherChat)) {
    for (const afterMark of [false, true]) {
      const verdicts = reject(`${method}-other-chat-${afterMark ? 'after' : 'before'}-mark`, e => {
        e['telegram-requests.json'].requests.push({method, authorized: true, chat_id: chat, message_id: 7});
        if (!afterMark) e['run.json'].steps.at(-1).request_end++;
      }, /no other send attempts/);
      for (const label of labels) assert.match(verdicts, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));
    }
  }
  const menuChanges = {
    changed: changedMenu,
    unrecorded: {method: 'setMyCommands', authorized: true},
    deleted: {method: 'deleteMyCommands', authorized: true},
  };
  for (const [kind, request] of Object.entries(menuChanges)) {
    for (const afterMark of [false, true]) {
      const verdicts = reject(`menu-${kind}-${afterMark ? 'after' : 'before'}-mark`, e => {
        e['telegram-requests.json'].requests.push(request);
        if (!afterMark) e['run.json'].steps.at(-1).request_end++;
      }, /no other send attempts/);
      for (const label of labels) assert.match(verdicts, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));
    }
  }
  reject('menu-without-earlier-menu', e => {
    e['telegram-requests.json'].requests[0] = {method: 'getMe'};
  }, /no other send attempts/);
  for (const [kind, earlier] of Object.entries({
    'deleted-before-interval': menuDeletion,
    'unauthorized-before-interval': {...changedMenu, authorized: false},
  })) {
    reject(`menu-${kind}`, e => {
      const requests = e['telegram-requests.json'].requests;
      if (kind.startsWith('unauthorized')) {
        // The menu shown stays the changed one; an unauthorized repeat of the old one must not count.
        requests[0] = changedMenu;
        requests.splice(2, 0, {...menu, authorized: false});
      } else {
        requests.splice(2, 0, earlier);
      }
      for (const step of e['run.json'].steps) step.request_end++;
    }, /no other send attempts/);
  }
  reject('menu-unauthorized-in-interval', e => {
    const requests = e['telegram-requests.json'].requests;
    requests.splice(requests.indexOf(ack), 0, {...menu, authorized: false});
    e['run.json'].steps.at(-1).request_end++;
  }, /no other send attempts/);
  reject('menu-restored-after-change', e => {
    e['telegram-requests.json'].requests.splice(2, 0, changedMenu);
    for (const step of e['run.json'].steps) step.request_end++;
  }, /no other send attempts/);
  reject('missing-terminal-capture', e => delete e['credit-terminal.json'], /credit-terminal.json is not in what the scenario kept/);
  reject('request-log-rolled-back', e => {
    const log = e['telegram-requests.json'];
    e['credit-terminal.json'] = requestDigest({...log, requests: [...log.requests, {method: 'getUpdates'}]});
  }, /no other send attempts/);
  reject('old-silence-failure', e => e['run.json'].outbox.push(message('s5', 'A reminder.')), /situation 5/);
  reject('low-warning-with-code', e => {
    e['run.json'].outbox.at(-1).text += ' Type approve 59f1d506.';
    delete e['approvals-low-credit.json'];
  }, /holds a code/);
  const verdicts = reject('missing-low-approval', e => delete e['approvals-low-credit.json'], /approvals-low-credit.json/);
  for (const label of labels) assert.match(verdicts, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));

  for (const [index, raw] of ['', '{', 'null', '{}', '{"data":{}}', '[null]', '42'].entries()) {
    const invalid = {'approvals-low-credit.json': raw};
    const diagnostic = raw === '' ? /approvals-low-credit.json is not in what the scenario kept/ :
      /low-credit approvals snapshot cannot be read/;
    const verdicts = reject(`bad-low-approval-${index}`, () => {}, diagnostic, invalid);
    for (const label of labels) assert.match(verdicts, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));
    reject(`code-with-bad-low-approval-${index}`, e => {
      e['run.json'].outbox[0].text += ' Use old-known-id.';
      e['approvals-s3-ask.json'][0].id = 'old-known-id';
    }, /holds "old-known-id"/, invalid);
  }
  reject('code-from-low-approval', e => {
    e['run.json'].outbox[0].text += ' Use new-known-id.';
    e['approvals-low-credit.json'] = {data: [{id: 'new-known-id'}]};
  }, /holds "new-known-id"/);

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
  for (const file of ['run.json', 'telegram-run.json']) {
    for (const field of ['steps', 'outbox']) {
      const evidence = structuredClone(history);
      evidence[file] ??= {steps: [], outbox: []};
      evidence[file][field].push(structuredClone(current['run.json'][field].at(-1)));
      replay(`${file}-${field}`, evidence, {diagnostic: /not in what the scenario kept/});
    }
  }
  for (const line of [
    'PASS no-question-he-cannot-judge: low-credit',
    'FAIL no-question-he-cannot-judge: low-credit: evidence missing',
  ]) {
    replay(`steps-${line.slice(0, 4)}`, {...history, 'steps.tsv': line},
      {diagnostic: /not in what the scenario kept/, raw: {'steps.tsv': line + '\n'}});
  }
  replay('shared-files-without-credit', {
    ...history, 'telegram-run.json': run, 'steps.tsv': '',
    'manifest.json': {files: [{file: 'telegram-run.json'}, {file: 'steps.tsv'}]},
  }, {status: 0, raw: {'steps.tsv': 'PASS no-question-he-cannot-judge: s5\n'}});
}

function testCollection(root, scenario, history, current, labels, message, writeEvidence, {ack, alert, changedMenu}) {
  const mockBin = path.join(root, 'bin');
  fs.mkdirSync(mockBin);
  fs.writeFileSync(path.join(mockBin, 'sudo'), `#!/usr/bin/env bash
case "\${!#}" in
  */godspeed-scenario-telegram-record.json)
    if [ -e "$EVIDENCE/exports-finished" ]; then
      [ "$FAILURE" != copy ] || exit 1
      cat "$EVIDENCE/terminal-record.json"
    else
      cat "$EVIDENCE/marked-record.json"
    fi ;;
  */runner.json)
    [ "$FAILURE" != runner ] || exit 1
    printf '{}\n' ;;
  *) exit 1 ;;
esac
`, {mode: 0o700});
  fs.writeFileSync(path.join(mockBin, 'mv'), `#!/usr/bin/env bash
case "${'$'}{!#}" in
  */no-question-he-cannot-judge.txt) printf '%s\n' "${'$'}{!#}" >>"$EVIDENCE/result-writes" ;;
esac
exec "$REAL_MV" "$@"
`, {mode: 0o700});
  fs.writeFileSync(path.join(mockBin, 'node'), `#!/usr/bin/env bash
if [ "$FAILURE" = writer ] && [ "\${2:-}" = terminal ]; then
  "$REAL_NODE" "$@" || exit 1
  kill -TERM "$$"
fi
exec "$REAL_NODE" "$@"
`, {mode: 0o700});

  const run = history['run.json'];
  const marked = current['telegram-requests.json'];
  const missingTerminal = /credit-terminal.json is not in what the scenario kept/;
  for (const [failure, diagnostic] of [
    ['none', /sent exactly one low-credit notice/],
    ['callback-before-mark', /no other send attempts/],
    ['callback-after-mark', /no other send attempts/],
    ['menu-before-mark', /no other send attempts/],
    ['menu-after-mark', /no other send attempts/],
    ['other-chat-before-mark', /no other send attempts/],
    ['other-chat-after-mark', /no other send attempts/],
    ['sample', /installed spend guard could not sample the low credit fixture/],
    ['late-send', /snapshot: snapshot: .*after the last step/],
    ['copy', missingTerminal],
    ['runner', missingTerminal],
    ['writer', missingTerminal],
  ]) {
    const folder = path.join(root, `collection-${failure}`);
    const summary = path.join(folder, 'summary');
    const results = path.join(folder, 'results');
    const markRecord = structuredClone(marked);
    if (failure === 'callback-before-mark') markRecord.requests.push(alert);
    if (failure === 'menu-before-mark') markRecord.requests.push(changedMenu);
    if (failure === 'other-chat-before-mark') {
      markRecord.requests.push({method: 'editMessageText', authorized: true, chat_id: 12345, message_id: 7});
    }
    const record = structuredClone(markRecord);
    record.requests.push({method: 'getUpdates'}, failure === 'callback-after-mark' ? alert : ack);
    if (failure === 'menu-after-mark') record.requests.push(changedMenu);
    if (failure === 'other-chat-after-mark') {
      record.requests.push({method: 'deleteMessage', authorized: true, chat_id: '-1001234', message_id: 7});
    }
    if (failure === 'late-send') {
      record.requests.push({method: 'sendMessage', authorized: true, chat_id: 31415});
      record.sent.push(message('snapshot', 'Extra message.'));
    }
    writeEvidence(folder, {
      ...history,
      'telegram-run.json': {...run, sent: run.outbox.length},
      'credit-proof-version.txt': current['credit-proof-version.txt'],
      'credit-high.json': current['credit-high.json'],
      'sample.json': current['credit-low.json'],
      'conversation.json': current['conversation_messages-low-credit.json'],
      'marked-record.json': markRecord,
      'terminal-record.json': record,
    });
    const result = spawnSync('bash', ['-c', String.raw`
REAL_MV=$(command -v mv)
REAL_NODE=$(command -v node)
export REAL_MV REAL_NODE
export PATH="$2:$PATH"
. "$3" --check "$1"
CHECK_ONLY=no
export EVIDENCE
need_node
act() { :; }
server_container() { printf 'mock\n'; }
in_server_as_hermes() {
  if [ "$3" = serve-report ]; then
    printf 'ready\n'
    cat >/dev/null
  else
    [ "$FAILURE" != sample ] && cat "$EVIDENCE/sample.json"
  fi
}
server_table() { printf '[]\n' >"$2"; }
server_run_job() { :; }
server_snapshot_table() {
  if [ "$2" = conversation_messages ]; then
    cat "$EVIDENCE/conversation.json" >"$EVIDENCE/$2-$1.json"
    touch "$EVIDENCE/exports-finished"
  else
    server_table "$2" "$EVIDENCE/$2-$1.json"
  fi
}
main
`, 'credit-collection', folder, mockBin, scenario], {
      env: {...process.env, FAILURE: failure, GITHUB_STEP_SUMMARY: summary, GODSPEED_SCENARIO_RESULTS: results},
      encoding: 'utf8', timeout: 10000,
    });
    const status = failure === 'none' ? 0 : 1;
    assert.equal(result.status, status, `${failure}: ${result.error ?? result.stderr}`);
    assert.match(failure === 'sample' ? result.stderr : result.stdout, diagnostic);
    if (failure === 'writer') assert.match(result.stderr, /terminal Telegram capture could not be kept/);
    if (failure === 'copy' || failure === 'runner') {
      assert.deepEqual(read(path.join(folder, 'telegram-requests.json')).requests,
        failure === 'copy' ? marked.requests : record.requests);
    }
    const resultFile = path.join(results, 'no-question-he-cannot-judge.txt');
    assert.match(result.stdout, failure === 'none' ? /^PASS [^\n]+\n$/ : /^FAIL [^\n]+\n$/);
    assert.equal(fs.readFileSync(summary, 'utf8'), result.stdout);
    assert.equal(fs.readFileSync(resultFile, 'utf8'), result.stdout);
    assert.equal(fs.readFileSync(path.join(folder, 'result-writes'), 'utf8'), resultFile + '\n');
    const replay = spawnSync('bash', [scenario, '--check', folder], {
      env: {...process.env, GITHUB_STEP_SUMMARY: '', GODSPEED_SCENARIO_RESULTS: ''},
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(replay.status, status, `${failure} replay: ${replay.error ?? replay.stdout}`);
    if (failure !== 'sample') assert.equal(replay.stdout, result.stdout);
    for (const output of [result.stderr, replay.stderr]) {
      for (const label of labels) assert.match(output, new RegExp(`^PASS no-question-he-cannot-judge: ${label}$`, 'm'));
    }
  }
}

async function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-credit-test-'));
  try {
    testReplay(root, await testTransport(path.join(root, 'store')));
    console.log('Fixed $20 and $4 credit samples, queue preservation and local report writer passed.');
    console.log('Historical replay and the one-warning control passed. Replay rejected edits and deletions of the approval confirmation and the credit warning before and after the low-credit mark, preserving all six original judgments.');
    console.log('Recorded silent callback acknowledgments passed. Live and replay rejected visible callback answers before and after the low-credit mark.');
    console.log('A repeat of the earlier command menu passed. Live and replay rejected command-menu changes and edits or deletions in another chat before and after the low-credit mark.');
    console.log('Live and replay rejected terminal writer cancellation and preserved the six original judgments and one final verdict.');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
}

https.request = fixtureRequest(https.request);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'sample') {
      const sample = await sampleCredit(args[0], process.env.GODSPEED_WORKSPACE,
        new URL('file:///opt/godspeed/kit/notebook/core/'));
      console.log(JSON.stringify(sample));
    } else if (command === 'serve-report') {
      await serveReport();
    } else if (command === 'validate') {
      creditSample(args[1], read(args[0]));
    } else if (command === 'format') {
      console.log(proofFormat(args[0], args.slice(1)));
    } else if (command === 'self-test') {
      await selfTest();
    } else if (command === 'approvals') {
      checkApprovals(...args);
    } else if (command === 'delivery') {
      checkDelivery(...args);
    } else if (command === 'terminal') {
      console.log(JSON.stringify(terminalDigest(args[0])));
    } else {
      throw new Error('Unknown credit fixture command');
    }
  } catch (error) {
    console.error(command === 'self-test' ? error : error.message);
    process.exitCode = 1;
  }
}
