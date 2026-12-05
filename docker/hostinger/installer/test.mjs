import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import https from 'node:https';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { composeFor } from './compose.mjs';
import { createInstaller } from './server.mjs';
import { WebAuth } from '../../../notebook/server/web-auth.mjs';

async function fixture(bootstrap = () => {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-installer-test-'));
  let now = Date.now(), auth;
  const root = path.join(directory, 'jobs');
  let service;
  const fetcher = async (url, init) => {
    assert.equal(url, 'https://srv123456.hstgr.cloud/api/auth/bootstrap');
    assert.equal(init.redirect, 'error');
    const reply = bootstrap();
    if (reply !== undefined) return reply;
    try { return new Response(JSON.stringify(await auth.handle('/api/auth/bootstrap', { method: 'POST', headers: {} }, JSON.parse(init.body))), { status: 200 }); }
    catch (error) { return new Response('{}', { status: error.status || 400 }); }
  };
  const options = { directory: root, origin: 'http://127.0.0.1/godspeed-install', testing: true, now: () => now, fetcher };
  async function start() { service = createInstaller(options); await new Promise(r => service.server.listen(0, '127.0.0.1', r)); }
  await start();
  let base = () => 'http://127.0.0.1:' + service.server.address().port;
  // from: the client address Caddy names in X-Forwarded-For.
  async function request(route, { key, body, origin = 'http://127.0.0.1', method, from } = {}) {
    const response = await fetch(base() + '/godspeed-install' + route, { method: method || (body === undefined ? 'GET' : 'POST'), headers: { Origin: origin, ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(from ? { 'X-Forwarded-For': from } : {}), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = response.headers.get('content-type');
    return { status: response.status, data: type?.includes('json') ? await response.json() : await response.text(), headers: response.headers };
  }
  return {
    request, service: () => service, directory,
    setAuth(job) { const state = path.join(directory, 'auth'); fs.mkdirSync(state, { recursive: true }); auth = new WebAuth(state, { token: job.bootstrap, remote: true, now: () => now }); return auth; },
    advance(ms) { now += ms; },
    async restart() { await new Promise(r => service.server.close(r)); await start(); },
    async close() {
      await new Promise(r => service.server.close(r));
      // This is exclusively the mkdtemp test fixture, not any user's files.
      if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'godspeed-installer-test-')) throw Error('Unsafe fixture cleanup');
      fs.rmSync(directory, { recursive: true });
    },
  };
}

test('only the disposable Traefik deployment uses a local TLS issuer', () => {
  const job = { id: 'a'.repeat(64), callback: 'b'.repeat(64) };
  const origin = 'https://install.example/godspeed-install';
  const fixture = composeFor(job, { origin, testing: true });
  assert.match(fixture, /tls internal/);
  assert.doesNotMatch(fixture, /issuer acme/);
  const production = composeFor(job, { origin });
  assert.match(production, /issuer acme.*disable_http_challenge/);
  assert.doesNotMatch(production, /tls internal/);
});

test('private link prepares complete deployment without fields and opens real owner creation', async () => {
  let firstPoll = true;
  const f = await fixture(() => {
    if (!firstPoll) return;
    firstPoll = false;
    throw new Error('Temporary connection failure');
  });
  try {
    const started = await f.request('/api/start', { body: {} }); assert.equal(started.status, 201);
    const ticket = started.data, job = f.service().jobs.get(ticket.id);
    const checkout = new URL(ticket.checkout); assert.equal(checkout.searchParams.get('REFERRALCODE'), 'GHNMICHAEJC8');
    const configPath = new URL(checkout.searchParams.get('compose_url')).pathname.replace('/godspeed-install', '');
    const config = await f.request(configPath); assert.equal(config.status, 200);
    // The server makes its own setup code and hands it over with the authenticated callback;
    // the Compose file, which Hostinger fetches and keeps, carries none (6 October 2026).
    assert.equal(job.bootstrap, undefined); assert.equal(/GODSPEED_ACCESS_TOKEN:/.test(config.data), false); assert.match(config.data, /randomBytes\(32\)/);
    assert.ok(config.data.includes('/etc/hostname:/run/godspeed-vps-hostname:ro'));
    assert.equal(/\$\{GODSPEED_(HOST|SETUP_CODE)/.test(config.data), false);
    // Telegram is connected from the page after the account is made, so nothing here switches it off or asks for a bot.
    assert.equal(/GODSPEED_TELEGRAM|BOT_TOKEN/.test(config.data), false);
    assert.equal((await f.request('/api/status/' + ticket.id, { key: 'wrong' })).status, 401);
    assert.equal((await f.request('/api/ready/' + ticket.id, { key: 'wrong', body: { hostname: 'srv123456.hstgr.cloud' } })).status, 401);
    assert.equal((await f.request('/api/ready/' + ticket.id, { key: job.callback, body: { hostname: 'attacker.example' } })).status, 400);
    assert.equal((await f.request('/api/ready/' + ticket.id, { key: job.callback, body: { hostname: 'srv123456.hstgr.cloud' } })).status, 400);
    const setup = 'a'.repeat(64);
    assert.equal((await f.request('/api/ready/' + ticket.id, { key: job.callback, body: { hostname: 'srv123456.hstgr.cloud', setup } })).status, 202);
    // The first callback binds the setup code; a later one cannot replace it, and the Compose link is spent.
    assert.equal((await f.request('/api/ready/' + ticket.id, { key: job.callback, body: { hostname: 'srv123456.hstgr.cloud', setup: 'b'.repeat(64) } })).status, 202);
    assert.equal(job.bootstrap, setup); assert.equal((await f.request(configPath)).status, 404);
    const auth = f.setAuth(job);
    const failed = await f.request('/api/status/' + ticket.id, { key: ticket.key });
    assert.deepEqual(failed.data, { state: 'starting', bootstrapError: 'Bootstrap HTTPS request failed' });
    const ready = await f.request('/api/status/' + ticket.id, { key: ticket.key }); assert.equal(ready.data.state, 'ready');
    assert.match(ready.data.url, /^https:\/\/srv123456\.hstgr\.cloud\/setup#invite=[a-f0-9]{64}$/);
    const invite = new URL(ready.data.url).hash.slice('#invite='.length);
    const result = await auth.handle('/api/auth/setup', { method: 'POST', headers: {} }, { invite, username: 'synthetic-owner', password: 'synthetic-password-12', remember: true });
    assert.equal(result.ok, true); assert.match(result.cookie, /Max-Age=2592000/); assert.ok(result.recovery_code);
    await assert.rejects(auth.handle('/api/auth/setup', { method: 'POST', headers: {} }, { invite, username: 'other-owner', password: 'other-synthetic-password' }));
    await f.restart();
    const resumed = await f.request('/api/status/' + ticket.id, { key: ticket.key }); assert.equal(resumed.data.url, ready.data.url);
    const publicReply = JSON.stringify(resumed.data); for (const value of [job.bootstrap, job.callback, ticket.key]) assert.equal(publicReply.includes(value), false);
    assert.equal(fs.readFileSync(path.join(f.directory, 'jobs', job.id + '.json'), 'utf8').includes('127.0.0.1'), false);
  } finally { await f.close(); }
});

test('authenticated fixture polls report the current bootstrap failure without response details', async () => {
  const failures = [
    [() => { throw Object.assign(new Error('private data'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }); }, 'Bootstrap HTTPS request failed (ERR_TLS_CERT_ALTNAME_INVALID)'],
    [() => new Response('private data', { status: 503 }), 'Bootstrap returned HTTP 503'],
    [() => new Response('private data'), 'Bootstrap response was not valid JSON'],
    [() => Response.json({ path: '/private-data' }), 'Bootstrap returned an invalid invitation path'],
    [() => Response.json({ path: ['/setup#invite=' + 'a'.repeat(64)] }), 'Bootstrap returned an invalid invitation path'],
    [() => Response.json({ path: { toString: null } }), 'Bootstrap returned an invalid invitation path'],
  ];
  let attempt = 0;
  const f = await fixture(() => failures[attempt][0]());
  try {
    const ticket = (await f.request('/api/start', { body: {} })).data;
    const job = f.service().jobs.get(ticket.id);
    assert.equal((await f.request('/api/ready/' + job.id, {
      key: job.callback, body: { hostname: 'srv123456.hstgr.cloud', setup: 'a'.repeat(64) },
    })).status, 202);
    for (; attempt < failures.length; attempt++) {
      const result = await f.request('/api/status/' + ticket.id, { key: ticket.key });
      assert.deepEqual(result.data, { state: 'starting', bootstrapError: failures[attempt][1] });
    }
    const unauthorized = await f.request('/api/status/' + ticket.id, { key: 'wrong' });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.data.bootstrapError, undefined);
    const persisted = JSON.parse(fs.readFileSync(path.join(f.directory, 'jobs', job.id + '.json'), 'utf8'));
    assert.equal(persisted.bootstrapError, undefined);
  } finally { await f.close(); }
});

function automaticHarness(directory) {
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  for (const [command, script] of Object.entries({
    curl: `case "$*" in
      *"/health") printf '%s\\n' "\${!#}" > "$HEALTH_URL" ;;
      *"GET"*) echo '308 https://localhost/dashboard' ;;
      *"POST"*) echo '308 https://localhost/dashboard' ;;
    esac`,
    npm: `mkdir -p "$3/node_modules/.bin"
      printf '#!/bin/bash\\nexit 0\\n' > "$3/node_modules/.bin/playwright"
      chmod +x "$3/node_modules/.bin/playwright"`,
    seq: 'printf "1\\n2\\n"',
    sleep: 'exit 0',
    docker: `case "$1" in
      run) echo fixture-router ;;
      rm)
        test "$*" = "rm -f fixture-router" || exit 99
        echo "Removed fixture router" >> "$HARNESS_EVENTS"
        if [ "$REMOVE_ERROR" = yes ]; then echo "Cannot remove fixture router" >&2; exit 23; fi ;;
      compose) case "$4" in
        config) if [ "$5" = --variables ]; then echo '{}'; fi ;;
        ps) echo fixture-server ;;
        exec) cat "$FIXTURE_CA" ;;
        down)
          echo "Tore down fixture Compose project" >> "$HARNESS_EVENTS"
          if [ "$DOWN_ERROR" = yes ]; then echo "Cannot tear down fixture Compose project" >&2; exit 29; fi ;;
      esac ;;
    esac`,
    node: `case "$1" in
      -e) exec "$REAL_NODE" "$@" ;;
      */runner.mjs) printf '%s\\n' "$GODSPEED_TEST_INSTALL_CA" > "$CA_DESTINATION" ;;
      */prepare-test.mjs)
        if [ "$PREPARE_ERROR" = yes ]; then exit 31; fi
        touch "$GODSPEED_TEST_INSTALL_STATE/compose.yaml" ;;
      */verify-test.mjs)
        invitation="$GODSPEED_TEST_INSTALL_STATE/invitation.txt"
        if [ "$READY" = yes ]; then
          printf 'https://localhost/setup#invite=fixture' > "$invitation"
          exit 0
        fi
        if [ -e "$invitation" ]; then
          echo "ENOSPC writing invitation" >&2
        else
          printf 'https://local' > "$invitation"
          echo "First readiness failure" >&2
        fi
        exit 1 ;;
    esac`,
  })) {
    fs.writeFileSync(path.join(bin, command), '#!/bin/bash\n' + script, { mode: 0o755 });
  }
  // Run the real harness in scratch space so its evidence and state are isolated.
  const harness = fileURLToPath(new URL('../test-automatic.sh', import.meta.url));
  fs.mkdirSync(path.join(directory, 'docker'));
  fs.copyFileSync(new URL('../../playwright-package.txt', import.meta.url), path.join(directory, 'docker/playwright-package.txt'));
  return (ready, options = {}) => {
    const result = spawnSync('bash', [harness], {
      cwd: directory, encoding: 'utf8', timeout: 10000,
      env: {
        ...process.env, PATH: bin + path.delimiter + process.env.PATH, TMPDIR: directory,
        REAL_NODE: process.execPath, READY: ready, REMOVE_ERROR: 'yes', DOWN_ERROR: 'no', PREPARE_ERROR: 'no',
        FIXTURE_CA: path.join(directory, 'ca.pem'), CA_DESTINATION: path.join(directory, 'ca-destination'),
        HARNESS_EVENTS: path.join(directory, 'harness-events'), HEALTH_URL: path.join(directory, 'health-url'), ...options,
      },
    });
    assert.ifError(result.error);
    return result;
  };
}

test('automatic check reports the final failed poll and preserves the primary exit status during cleanup', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-automatic-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  fs.writeFileSync(path.join(directory, 'ca.pem'), 'fixture-ca');
  const run = automaticHarness(directory);
  const failed = run('no', { DOWN_ERROR: 'yes' });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /Last check said: ENOSPC writing invitation/);
  assert.doesNotMatch(failed.stderr, /First readiness failure/);
  assert.match(failed.stderr, /Cannot tear down fixture Compose project/);
  assert.match(failed.stderr, /Cannot remove fixture router/);
  const completed = run('yes');
  assert.equal(completed.status, 23, completed.stderr);
  assert.match(completed.stderr, /Cannot remove fixture router/);
  assert.match(completed.stdout, /persistence and logout verified/);
  const events = path.join(directory, 'harness-events');
  fs.writeFileSync(events, '');
  const teardownFailed = run('yes', { DOWN_ERROR: 'yes', REMOVE_ERROR: 'no' });
  assert.equal(teardownFailed.status, 29, teardownFailed.stderr);
  assert.match(teardownFailed.stderr, /Cannot tear down fixture Compose project/);
  assert.match(fs.readFileSync(events, 'utf8'), /Removed fixture router/);
  const bothFailed = run('yes', { DOWN_ERROR: 'yes' });
  assert.equal(bothFailed.status, 29, bothFailed.stderr);
  assert.match(bothFailed.stderr, /Cannot remove fixture router/);
  fs.writeFileSync(events, '');
  const prepareFailed = run('yes', { PREPARE_ERROR: 'yes' });
  assert.equal(prepareFailed.status, 31, prepareFailed.stderr);
  assert.equal(fs.readFileSync(events, 'utf8'), '');
});

test('the automatic runner and verifier use the harness CA and survive an invalid HTTPS response', { timeout: 20000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-automatic-tls-'));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  function certificate(name, hostname) {
    const key = path.join(directory, name + '.key');
    const cert = path.join(directory, name + '.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-days', '1', '-subj', '/CN=' + name, '-addext', 'subjectAltName=DNS:' + hostname,
      '-keyout', key, '-out', cert], { stdio: 'pipe', timeout: 5000 });
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  }
  const valid = certificate('trusted-localhost', 'localhost');
  const wrongName = certificate('trusted-other', 'other.test');
  const wrongSigner = certificate('untrusted-localhost', 'localhost');
  const ca = Buffer.concat([valid.cert, wrongName.cert]);
  fs.writeFileSync(path.join(directory, 'ca.pem'), ca);
  const published = automaticHarness(directory)('yes', { REMOVE_ERROR: 'no' });
  assert.equal(published.status, 0, published.stderr);
  const healthURL = new URL(fs.readFileSync(path.join(directory, 'health-url'), 'utf8').trim());
  assert.equal(healthURL.protocol, 'http:');
  assert.equal(healthURL.hostname, 'localhost');
  assert.equal(healthURL.pathname, '/godspeed-install/health');
  const caFile = fs.readFileSync(path.join(directory, 'ca-destination'), 'utf8').trim();
  assert.deepEqual(fs.readFileSync(caFile), ca);

  const invitation = '/setup#invite=' + 'a'.repeat(64);
  let upstreamStatus = 600;
  let loginAuth;
  const replies = [];
  let unfinishedSocket;
  const upstream = https.createServer(wrongName, async (req, res) => {
    if (loginAuth) {
      let body = '';
      for await (const chunk of req) body += chunk;
      try {
        const reply = await loginAuth.handle(req.url, req, JSON.parse(body));
        replies.push(200);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
      } catch (error) {
        const status = error.status || 500;
        replies.push(status);
        res.writeHead(status).end();
      }
      return;
    }
    replies.push(upstreamStatus);
    res.writeHead(upstreamStatus, { 'content-type': 'application/json' });
    if (upstreamStatus === 200) res.end(JSON.stringify({ path: invitation }));
    else if (upstreamStatus === 600) {
      unfinishedSocket = res.socket;
      res.flushHeaders();
    } else res.end();
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const ports = path.join(directory, 'ports.cjs');
  // Remap the fixture ports in the child processes so parallel jobs can use
  // ephemeral listeners while the real HTTPS request still verifies localhost.
  fs.writeFileSync(ports, `
    const assert = require('node:assert/strict');
    const https = require('node:https');
    const { Server } = require('node:net');
    const request = https.request;
    https.request = (url, options, callback) => request(url, { ...options, port: ${upstream.address().port} }, callback);
    const listen = Server.prototype.listen;
    Server.prototype.listen = function (port, host) {
      assert.equal(port, ${Number(healthURL.port)});
      assert.equal(host, '0.0.0.0');
      return listen.call(this, 0, '127.0.0.1', () => console.log(this.address().port));
    };
    const fetch = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input);
      assert.equal(url.origin, ${JSON.stringify(healthURL.origin)});
      if (options?.headers?.origin) assert.equal(options.headers.origin, url.origin);
      return fetch(new URL(url.pathname + url.search, process.env.FIXTURE_ORIGIN), options);
    };
  `);
  const env = {
    ...process.env, GITHUB_ACTIONS: 'true', GODSPEED_TEST_INSTALL_CA: caFile,
    GODSPEED_TEST_INSTALL_STATE: path.join(directory, 'runner-state'),
  };
  const script = name => fileURLToPath(new URL(name, import.meta.url));
  const runner = spawn(process.execPath, ['--require', ports, script('./runner.mjs')], {
    env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 18000,
  });
  const closed = once(runner, 'close');
  const exec = promisify(execFile);
  try {
    const [port] = await once(runner.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const origin = 'http://127.0.0.1:' + Number(port);
    const base = origin + '/godspeed-install';
    const run = name => exec(process.execPath, ['--require', ports, script(name)], {
      env: { ...env, FIXTURE_ORIGIN: origin }, timeout: 5000,
    });
    async function bind() {
      await run('./prepare-test.mjs');
      const state = env.GODSPEED_TEST_INSTALL_STATE;
      const ticket = JSON.parse(fs.readFileSync(path.join(state, 'ticket.json'), 'utf8'));
      const jobFile = path.join(state, 'jobs', ticket.id + '.json');
      const compose = fs.readFileSync(path.join(state, 'compose.yaml'), 'utf8');
      const app = compose.split('\n  https:\n')[0];
      const callbackToken = JSON.parse(app.match(/^      GODSPEED_INSTALL_CALLBACK: (.+)$/m)[1]);
      const command = JSON.parse(app.match(/^    command:\n      - (.+)$/m)[1]).replaceAll('$$', '$');
      // Run the generated shell setup and Node callback in the foreground with a scratch data volume.
      const [callbackCommand, entrypoint] = command.split(' & exec ');
      assert.equal(entrypoint, '/opt/godspeed/kit/docker/full-candidate/entrypoint.sh');
      const setupFile = path.join(directory, '.install-setup-code');
      const callbackHook = path.join(directory, 'callback.cjs');
      fs.writeFileSync(callbackHook, `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        const read = fs.readFileSync;
        fs.readFileSync = (file, ...args) =>
          file === '/run/godspeed-vps-hostname' ? 'localhost\\n' : read(file, ...args);
        const fetch = globalThis.fetch;
        globalThis.fetch = async (input, options) => {
          if (input === 'http://127.0.0.1:47831/health') return new Response(null);
          assert.equal(input, ${JSON.stringify('http://host.docker.internal:' + healthURL.port + '/godspeed-install/api/ready/' + ticket.id)});
          const url = new URL(input);
          const response = await fetch(new URL(url.pathname + url.search, ${JSON.stringify(origin)}), options);
          assert.equal(response.status, 202);
          console.log(response.status);
          return response;
        };
      `);
      const result = await exec('sh', ['-ec', callbackCommand.replaceAll(
        '/opt/data/full-candidate/.install-setup-code', '"$FIXTURE_SETUP_FILE"',
      )], {
        env: { ...env, GODSPEED_INSTALL_CALLBACK: callbackToken, FIXTURE_SETUP_FILE: setupFile,
          NODE_OPTIONS: '--require ' + callbackHook, PATH: path.dirname(process.execPath) + path.delimiter + env.PATH },
        timeout: 3500,
      });
      assert.equal(result.stdout.trim(), '202');
      const saved = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
      assert.equal(saved.hostname, 'localhost');
      assert.equal(saved.bootstrap, fs.readFileSync(setupFile, 'utf8'));
      return { ticket, jobFile };
    }
    async function expectFailure(reason) {
      await assert.rejects(run('./verify-test.mjs'), error => {
        assert.equal(error.code, 1, error.stderr);
        assert.match(error.stderr, reason);
        return true;
      });
    }
    await bind();
    await expectFailure(/Bootstrap HTTPS request failed \(ERR_TLS_CERT_ALTNAME_INVALID\)/);
    upstream.setSecureContext(wrongSigner);
    await expectFailure(/Bootstrap HTTPS request failed \(DEPTH_ZERO_SELF_SIGNED_CERT\)/);
    upstream.setSecureContext(valid);
    await expectFailure(/Error: Bootstrap HTTPS request failed\r?\n/);
    assert.deepEqual(replies, [600]);
    assert.ok(unfinishedSocket);
    if (!unfinishedSocket.destroyed) {
      await once(unfinishedSocket, 'close', { signal: AbortSignal.timeout(2000) });
    }
    const invitationFile = path.join(env.GODSPEED_TEST_INSTALL_STATE, 'invitation.txt');
    assert.equal(fs.existsSync(invitationFile), false);
    for (const suffix of [invitation, '/login']) {
      const isInvitation = suffix === invitation;
      upstreamStatus = 200;
      const { ticket, jobFile } = await bind();
      const poll = async () => {
        const response = await fetch(base + '/api/status/' + ticket.id, {
          headers: { authorization: 'Bearer ' + ticket.key },
        });
        assert.equal(response.status, 200);
        return response.json();
      };
      const saved = () => JSON.parse(fs.readFileSync(jobFile, 'utf8'));
      if (!isInvitation) {
        const authDirectory = path.join(directory, 'configured-auth');
        fs.mkdirSync(authDirectory);
        loginAuth = new WebAuth(authDirectory, { token: saved().bootstrap, remote: true });
        const { path: setupPath } = loginAuth.invite();
        await loginAuth.handle('/api/auth/setup', { method: 'POST', headers: {} }, {
          invite: new URL(setupPath, 'https://localhost').hash.slice('#invite='.length),
          username: 'synthetic-owner', password: 'synthetic-password-12',
        });
      }
      fs.mkdirSync(jobFile + '.tmp');
      if (isInvitation) {
        await expectFailure(/Could not save bootstrap readiness \(EISDIR\)/);
        assert.equal(fs.existsSync(invitationFile), false);
      } else {
        assert.deepEqual(await poll(), { state: 'starting', bootstrapError: 'Could not save bootstrap readiness (EISDIR)' });
      }
      assert.equal(saved().state, 'starting');
      assert.equal(saved().url, undefined);
      fs.rmdirSync(jobFile + '.tmp');
      const url = 'https://localhost' + suffix;
      if (isInvitation) {
        // Allow the temporary write and obstruct only replacement of the final record.
        const backup = jobFile + '.backup';
        fs.renameSync(jobFile, backup);
        fs.mkdirSync(jobFile);
        await expectFailure(/Could not save bootstrap readiness \(EISDIR\)/);
        assert.equal(fs.existsSync(invitationFile), false);
        assert.equal(JSON.parse(fs.readFileSync(jobFile + '.tmp', 'utf8')).url, url);
        assert.equal(JSON.parse(fs.readFileSync(backup, 'utf8')).state, 'starting');
        fs.rmdirSync(jobFile);
        fs.renameSync(backup, jobFile);
        await run('./verify-test.mjs');
        assert.equal(fs.readFileSync(invitationFile, 'utf8'), url);
      } else {
        assert.deepEqual(await poll(), { state: 'ready', url });
      }
      assert.equal(saved().state, 'ready');
      assert.equal(saved().url, url);
    }
    assert.deepEqual(replies, [600, 200, 200, 200, 409, 409]);
  } finally {
    runner.kill();
    upstream.close();
    upstream.closeAllConnections();
    await closed;
  }
});

test('wrong origin, guessed configuration, changed server and expired installation cannot claim ownership', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.request('/api/start', { origin: 'https://attacker.example', body: {} })).status, 403);
    const ticket = (await f.request('/api/start', { body: {} })).data, job = f.service().jobs.get(ticket.id);
    assert.equal((await f.request(`/compose/${job.id}/${'0'.repeat(64)}`)).status, 404);
    await f.request('/api/ready/' + job.id, { key: job.callback, body: { hostname: 'srv123456.hstgr.cloud', setup: 'c'.repeat(64) } });
    assert.equal((await f.request('/api/ready/' + job.id, { key: job.callback, body: { hostname: 'srv222222.hstgr.cloud', setup: 'c'.repeat(64) } })).status, 409);
    f.advance(24 * 3600000 + 1);
    assert.equal((await f.request('/api/status/' + job.id, { key: ticket.key })).status, 401);
    assert.equal((await f.request('/api/ready/' + job.id, { key: job.callback, body: { hostname: 'srv123456.hstgr.cloud', setup: 'c'.repeat(64) } })).status, 401);
  } finally { await f.close(); }
});

test('deployment project, volumes and secrets are unique and bounded', async () => {
  const f = await fixture();
  try {
    const first = (await f.request('/api/start', { body: {} })).data, second = (await f.request('/api/start', { body: {} })).data;
    assert.notEqual(first.id, second.id); assert.notEqual(first.key, second.key);
    const a = f.service().jobs.get(first.id), b = f.service().jobs.get(second.id);
    assert.notEqual(a.callback, b.callback);
    // One address holds at most five installations nobody has deployed yet.
    for (let i = 0; i < 3; i++) assert.equal((await f.request('/api/start', { body: {} })).status, 201);
    assert.equal((await f.request('/api/start', { body: {} })).status, 429);
    // A script on many addresses meets the overall rate, which waits a minute.
    let created = 0; for (let i = 0; i < 40; i++) if ((await f.request('/api/start', { body: {}, from: '203.0.113.' + i })).status === 201) created++;
    assert.equal(created, 25);
    f.advance(60001); assert.equal((await f.request('/api/start', { body: {}, from: '198.51.100.1' })).status, 201);
  } finally { await f.close(); }
});

test('installations nobody deploys expire within the hour, so a script cannot keep real buyers out', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 5; i++) assert.equal((await f.request('/api/start', { body: {}, from: '203.0.113.9' })).status, 201);
    assert.equal((await f.request('/api/start', { body: {}, from: '203.0.113.9' })).status, 429);
    assert.equal((await f.request('/api/start', { body: {}, from: '198.51.100.7' })).status, 201);
    const waiting = [...f.service().jobs.keys()];
    // One whose Compose file Hostinger fetched is kept for its day; the others go after an hour.
    const deployed = (await f.request('/api/start', { body: {}, from: '192.0.2.1' })).data;
    const composePath = new URL(new URL(deployed.checkout).searchParams.get('compose_url')).pathname.replace('/godspeed-install', '');
    assert.equal((await f.request(composePath)).status, 200);
    f.advance(61 * 60000);
    assert.equal((await f.request('/api/start', { body: {}, from: '203.0.113.9' })).status, 201);
    for (const id of waiting) assert.equal(f.service().jobs.has(id), false);
    assert.equal(f.service().jobs.has(deployed.id), true);
    // Only the job files; the per-address limits ledger (limits.json) also lives here now.
    assert.equal(fs.readdirSync(path.join(f.directory, 'jobs')).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).length, 2);
  } finally { await f.close(); }
});

test('a claimed server flooding the callback reply cannot grow the coordinator memory', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-installer-bodycap-'));
  const MB = 1024 * 1024; let calls = 0;
  // Stands in for an attacker's own srvN.hstgr.cloud sending 8 MB where a one-line
  // invitation belongs. No outbound network: the stream is generated here.
  const fetcher = async () => {
    calls++;
    let sent = 0; const chunk = new Uint8Array(MB).fill(32);
    return new Response(new ReadableStream({ pull(c) { if (sent >= 8 * MB) return c.close(); sent += MB; c.enqueue(chunk); } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const service = createInstaller({ directory, origin: 'http://127.0.0.1/godspeed-install', testing: true, fetcher });
  try {
    await new Promise(r => service.server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + service.server.address().port + '/godspeed-install';
    const h = { Origin: 'http://127.0.0.1', 'content-type': 'application/json' };
    const ticket = await (await fetch(base + '/api/start', { method: 'POST', headers: h, body: '{}' })).json();
    const job = service.jobs.get(ticket.id);
    const bound = await fetch(base + '/api/ready/' + ticket.id, { method: 'POST', headers: { ...h, authorization: 'Bearer ' + job.callback }, body: JSON.stringify({ hostname: 'localhost', setup: 'a'.repeat(64) }) });
    assert.equal(bound.status, 202);
    const status = await fetch(base + '/api/status/' + ticket.id, { headers: { authorization: 'Bearer ' + ticket.key } });
    assert.equal(status.status, 200);
    // The oversized reply is rejected, so no owner URL is adopted; the next poll just retries.
    assert.deepEqual(await status.json(), { state: 'starting', bootstrapError: 'Could not read the bootstrap response within the size limit' });
    assert.ok(calls >= 1);
    // The coordinator is still answering after the flood, i.e. it did not run out of memory.
    assert.equal((await fetch(base + '/health')).status, 200);
  } finally {
    await new Promise(r => service.server.close(r));
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'godspeed-installer-bodycap-')) throw Error('Unsafe fixture cleanup');
    fs.rmSync(directory, { recursive: true });
  }
});

test('per-address limits survive a restart, and fetching your own compose does not clear the cap', async () => {
  const f = await fixture();
  try {
    const made = [];
    for (let i = 0; i < 5; i++) { const r = await f.request('/api/start', { body: {}, from: '203.0.113.50' }); assert.equal(r.status, 201); made.push(r.data); }
    // Self-fetching every Compose link used to exempt the jobs from the undeployed cap.
    for (const t of made) { const p = new URL(new URL(t.checkout).searchParams.get('compose_url')).pathname.replace('/godspeed-install', ''); assert.equal((await f.request(p)).status, 200); }
    assert.equal((await f.request('/api/start', { body: {}, from: '203.0.113.50' })).status, 429);
    // The limits are persisted to the volume, not held only in memory.
    const ledger = JSON.parse(fs.readFileSync(path.join(f.directory, 'jobs', 'limits.json'), 'utf8'));
    assert.equal(ledger.starts.length, 5); assert.equal(typeof ledger.salt, 'string');
    // A restart (the old way to reset the counters) still finds the address at its cap.
    await f.restart();
    assert.equal((await f.request('/api/start', { body: {}, from: '203.0.113.50' })).status, 429);
    // A different address is unaffected.
    assert.equal((await f.request('/api/start', { body: {}, from: '198.51.100.9' })).status, 201);
  } finally { await f.close(); }
});

test('many IPv6 addresses from one /64 count as one client', async () => {
  const f = await fixture();
  try {
    let created = 0;
    for (let i = 1; i <= 8; i++) if ((await f.request('/api/start', { body: {}, from: '2001:db8:1:2::' + i.toString(16) })).status === 201) created++;
    assert.equal(created, 5);   // the whole /64 is one client: five undeployed, then blocked
    assert.equal((await f.request('/api/start', { body: {}, from: '2001:db8:1:2:ffff::9' })).status, 429);
    // A different /64, and an IPv4 address, are their own clients.
    assert.equal((await f.request('/api/start', { body: {}, from: '2001:db8:9:9::1' })).status, 201);
    assert.equal((await f.request('/api/start', { body: {}, from: '203.0.113.77' })).status, 201);
  } finally { await f.close(); }
});

test('a callback is only accepted from an address the claimed hostname resolves to', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-installer-dns-'));
  // The hostname srv123456.hstgr.cloud "resolves" to 203.0.113.9 only; everything else is NXDOMAIN.
  const resolveHost = async hostname => { if (hostname === 'srv123456.hstgr.cloud') return ['203.0.113.9']; if (hostname === 'srv777777.hstgr.cloud') throw new Error('temporary DNS failure'); return []; };
  const service = createInstaller({ directory, origin: 'http://127.0.0.1/godspeed-install', testing: true, verifyCallbackHost: true, resolveHost, fetcher: async () => { throw Error('offline'); } });
  try {
    await new Promise(r => service.server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + service.server.address().port + '/godspeed-install';
    const h = { Origin: 'http://127.0.0.1', 'content-type': 'application/json' };
    const ready = async (from, hostname) => {
      const ticket = await (await fetch(base + '/api/start', { method: 'POST', headers: h, body: '{}' })).json();
      const job = service.jobs.get(ticket.id);
      return (await fetch(base + '/api/ready/' + ticket.id, { method: 'POST', headers: { ...h, authorization: 'Bearer ' + job.callback, 'X-Forwarded-For': from }, body: JSON.stringify({ hostname, setup: 'a'.repeat(64) }) })).status;
    };
    // A stranger who scraped the secret, calling from an address the hostname does not point to.
    assert.equal(await ready('198.51.100.7', 'srv123456.hstgr.cloud'), 403);
    // The real server, calling from its own address.
    assert.equal(await ready('203.0.113.9', 'srv123456.hstgr.cloud'), 202);
    // A hostname that resolves to nothing cannot be claimed from anywhere.
    assert.equal(await ready('203.0.113.9', 'srv888888.hstgr.cloud'), 403);
    // A transient DNS failure does not block a genuine deploy (the server retries anyway).
    assert.equal(await ready('203.0.113.9', 'srv777777.hstgr.cloud'), 202);
  } finally {
    await new Promise(r => service.server.close(r));
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'godspeed-installer-dns-')) throw Error('Unsafe fixture cleanup');
    fs.rmSync(directory, { recursive: true });
  }
});
