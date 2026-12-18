import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {discordSourceConfigured, readDiscordConversation} from '../core/discord-source.mjs';

const contact = 'example-contact';
const channelId = '123456789012345678';
const ownUserId = '223456789012345678';
const contactUserId = '323456789012345678';
const unknownUserId = '423456789012345678';
const origin = 'https://discord.com';
const pathname = `/channels/@me/${channelId}`;
const url = `${origin}${pathname}`;

async function sourceEnv(t, binding = {channelId, ownUserId, contactUserId}) {
  const dir = await mkdtemp(join(tmpdir(), 'godspeed-discord-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = join(dir, 'threads.json');
  await writeFile(file, JSON.stringify({[contact]: binding}));
  return {GODSPEED_DISCORD_BRIDGE_URL: 'https://bridge.example/', GODSPEED_DISCORD_DM_THREADS_FILE: file};
}

function renderedRow(number, {author, text, rowType = '', replyBy = contactUserId}) {
  const id = String(number);
  const avatar = user => ({
    tagName: 'IMG',
    getAttribute: name => name === 'src' ? `https://cdn.discordapp.com/avatars/${user}/image.webp` : null,
  });
  const heading = author ? {parentElement: {children: [avatar(author), {tagName: 'H3'}]}} : null;
  return {
    id: `chat-messages-${channelId}-${id}`,
    firstElementChild: {getAttribute: name => name === 'class' ? rowType : null},
    querySelector(selector) {
      switch (selector) {
        case 'h3:has([id^="message-username-"])': return heading;
        case `#message-content-${id}`: return {innerText: text};
        case 'time[datetime]': return {getAttribute: () => '2026-01-02T03:04:05.000Z'};
        case 'img': return avatar(replyBy);
        default: throw new Error(`Unexpected selector ${selector}`);
      }
    },
  };
}

test('requires explicit operator settings and a valid contact binding before using the bridge', async t => {
  const fetchImpl = () => assert.fail('Unexpected bridge access');
  assert.equal(discordSourceConfigured({env: {}}), false);
  assert.deepEqual(await readDiscordConversation(contact, {env: {}, fetchImpl}), {status: 'disabled'});
  const env = await sourceEnv(t, {channelId: 'https://discord.com', ownUserId, contactUserId});
  assert.equal(discordSourceConfigured({env}), true);
  assert.deepEqual(await readDiscordConversation('someone-else', {env, fetchImpl}), {status: 'unlinked'});
  assert.deepEqual(await readDiscordConversation(contact, {env, fetchImpl}), {status: 'unavailable'});
});

test('reads only the configured DM and uses verified authors for grouped messages', async t => {
  const env = await sourceEnv(t);
  const rows = [
    renderedRow(1, {text: 'Unknown opening group'}),
    renderedRow(2, {author: ownUserId, text: 'My message with a reply preview'}),
    renderedRow(3, {text: 'My follow-up'}),
    renderedRow(4, {text: 'A new group without a verified author', rowType: 'message_a groupStart_a'}),
    renderedRow(5, {text: 'An unattributed continuation'}),
    renderedRow(6, {author: contactUserId, text: 'Peer reply'}),
    renderedRow(7, {author: unknownUserId, text: 'Unexpected author'}),
    renderedRow(8, {text: 'Unexpected continuation'}),
    renderedRow(9, {author: ownUserId, text: 'Another message'}),
    renderedRow(10, {text: 'System row', rowType: 'message_a systemMessage_a'}),
    renderedRow(11, {text: 'Continuation after a system row'}),
  ];
  const calls = [];
  const fetchImpl = async (target, options) => {
    calls.push(target);
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    if (target.endsWith('/goto')) {
      assert.deepEqual(body, {url});
      return Response.json({url});
    }
    const document = {querySelectorAll(selector) {
      assert.equal(selector, `li[id^="chat-messages-${channelId}-"]`);
      return rows;
    }};
    const result = await runInNewContext(body.js, {location: {origin, pathname}, URL, document});
    return Response.json({result});
  };
  const result = await readDiscordConversation(contact, {env, fetchImpl});
  assert.deepEqual(calls, ['https://bridge.example/eval']);
  assert.equal(result.status, 'ok');
  assert.equal(result.url, url);
  assert.deepEqual(result.messages.map(({speaker, text}) => [speaker, text]), [
    ['self', 'My message with a reply preview'],
    ['self', 'My follow-up'],
    ['contact', 'Peer reply'],
    ['self', 'Another message'],
  ]);
});

test('returns unavailable instead of using a redirected or replaced active page', async t => {
  const env = await sourceEnv(t);
  const fetchImpl = async (target, options) => {
    if (target.endsWith('/goto')) return Response.json({error: 'Navigation timed out'}, {status: 500});
    const location = {origin, pathname: `/channels/@me/${unknownUserId}`};
    const document = {querySelectorAll: () => assert.fail('Read the wrong DM')};
    const result = await runInNewContext(JSON.parse(options.body).js, {location, document});
    return Response.json({result});
  };
  assert.deepEqual(await readDiscordConversation(contact, {env, fetchImpl}), {status: 'unavailable'});
});

test('opens a different active tab only at the exact DM and reads after a navigation timeout', async t => {
  const env = await sourceEnv(t);
  const paths = [];
  const fetchImpl = async (target, options) => {
    paths.push(new URL(target).pathname);
    if (paths.length === 1) return Response.json({result: null});
    if (paths.length === 2) {
      assert.deepEqual(JSON.parse(options.body), {url});
      return Response.json({error: 'Navigation timed out'}, {status: 500});
    }
    return Response.json({result: {url, messages: [{speaker: 'contact', text: 'Ready'}]}});
  };
  const result = await readDiscordConversation(contact, {env, fetchImpl});
  assert.deepEqual(paths, ['/eval', '/goto', '/eval']);
  assert.equal(result.status, 'ok');
  assert.equal(result.messages.length, 1);
});

test('a concurrent request cannot take over the shared bridge page', async t => {
  const env = await sourceEnv(t);
  const {promise: requested, resolve: readRequested} = Promise.withResolvers();
  const {promise: release, resolve: finishRead} = Promise.withResolvers();
  const fetchImpl = async target => {
    assert.ok(target.endsWith('/eval'));
    readRequested();
    await release;
    return Response.json({result: {url, messages: []}});
  };
  const first = readDiscordConversation(contact, {env, fetchImpl});
  try {
    await requested;
    const second = await readDiscordConversation(contact, {
      env, fetchImpl: () => assert.fail('Overlapping bridge request'),
    });
    assert.deepEqual(second, {status: 'unavailable'});
  } finally {
    finishRead();
  }
  assert.deepEqual(await first, {status: 'ok', url, messages: []});
});

test('bounds the messages delivered by the bridge', async t => {
  const env = await sourceEnv(t);
  const rows = Array.from({length: 17}, (_, i) => ({speaker: 'contact', text: `${i}${'x'.repeat(1400)}`}));
  const fetchImpl = async target => target.endsWith('/goto') ? Response.json({url}) : Response.json({
    result: {url, messages: rows},
  });
  const result = await readDiscordConversation(contact, {env, fetchImpl});
  assert.equal(result.status, 'ok');
  assert.equal(result.messages.length, 12);
  assert.ok(result.messages[0].text.startsWith('5x'));
  assert.ok(result.messages.every(message => message.text.length === 800));
});
