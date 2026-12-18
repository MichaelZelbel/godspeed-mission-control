import {readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';

const discordOrigin = 'https://discord.com';
const snowflake = /^[0-9]{16,22}$/;
const messageLimit = 12;
const textLimit = 800;
const activeReads = new Set();

function bridgeSettings(env) {
  const {GODSPEED_DISCORD_BRIDGE_URL: url, GODSPEED_DISCORD_DM_THREADS_FILE: file} = env;
  if (!url || !file || !isAbsolute(file)) return null;
  try {
    const bridge = new URL(url);
    if (!['http:', 'https:'].includes(bridge.protocol) || bridge.username || bridge.password ||
        bridge.pathname !== '/' || bridge.search || bridge.hash) return null;
    return {origin: bridge.origin, file, token: env.GODSPEED_DISCORD_BRIDGE_TOKEN};
  } catch {
    return null;
  }
}

export function discordSourceConfigured({env = process.env} = {}) {
  return bridgeSettings(env) !== null;
}

// Chrome Agent Bridge evaluates this function in the rendered page. Keep all
// selectors bound to the exact DM, even if another bridge client navigates.
async function readRenderedMessages({origin, pathname, channelId, ownUserId, contactUserId, messageLimit, textLimit}) {
  const onThread = () => location.origin === origin && location.pathname === pathname;
  const rows = () => document.querySelectorAll(`li[id^="chat-messages-${channelId}-"]`);
  for (let attempt = 0; attempt < 30 && onThread() && !rows().length; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  if (!onThread()) return null;
  const chatRows = rows();
  if (!chatRows.length) return {url: `${origin}${pathname}`, messages: null};

  const messages = [];
  let speaker;
  for (const row of chatRows) {
    const rowType = row.firstElementChild?.getAttribute('class') ?? '';
    if (/\bsystemMessage_/.test(rowType)) {
      speaker = undefined;
      continue;
    }
    const heading = row.querySelector('h3:has([id^="message-username-"])');
    if (heading) {
      const avatar = Array.from(heading.parentElement.children).find(child => child.tagName === 'IMG');
      const src = avatar?.getAttribute('src');
      const url = src && new URL(src, location.origin);
      const userId = url && ['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)
        ? url.pathname.match(/^\/avatars\/([0-9]+)\//)?.[1]
        : undefined;
      speaker = userId === ownUserId ? 'self' : userId === contactUserId ? 'contact' : undefined;
    } else if (/\bgroupStart_/.test(rowType)) {
      speaker = undefined;
    }
    if (!speaker) continue;

    const id = row.id.slice(`chat-messages-${channelId}-`.length);
    if (!/^[0-9]+$/.test(id)) continue;
    const content = row.querySelector(`#message-content-${id}`);
    const text = content?.innerText.trim().slice(0, textLimit);
    if (!text) continue;
    const timestamp = row.querySelector('time[datetime]')?.getAttribute('datetime');
    messages.push({speaker, text, timestamp});
  }
  return {url: `${origin}${pathname}`, messages: messages.slice(-messageLimit)};
}

async function postBridge(fetchImpl, settings, path, body, signal) {
  const headers = {'Content-Type': 'application/json'};
  if (settings.token) headers.Authorization = `Bearer ${settings.token}`;
  return fetchImpl(`${settings.origin}${path}`, {
    method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal,
  });
}

async function readBridgePage(fetchImpl, settings, input, signal) {
  const js = `(${readRenderedMessages.toString()})(${JSON.stringify(input)})`;
  const response = await postBridge(fetchImpl, settings, '/eval', {js}, signal);
  if (response.ok) return (await response.json()).result;
  await response.body?.cancel();
  // With no active page, or a stale one after a crash, /goto can recover.
  if (response.status === 409 || response.status === 500) return null;
  throw new Error('Cannot read the Discord browser');
}

export async function readDiscordConversation(contactId, {env = process.env, fetchImpl = fetch, signal} = {}) {
  const settings = bridgeSettings(env);
  if (!settings) return {status: 'disabled'};
  if (typeof contactId !== 'string' || !contactId) return {status: 'unlinked'};
  const deadline = AbortSignal.timeout(40_000);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

  try {
    const bindings = JSON.parse(await readFile(settings.file, {encoding: 'utf8', signal: requestSignal}));
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return {status: 'unavailable'};
    if (!Object.hasOwn(bindings, contactId)) return {status: 'unlinked'};
    const {channelId, ownUserId, contactUserId} = bindings[contactId] ?? {};
    if (![channelId, ownUserId, contactUserId].every(id => typeof id === 'string' && snowflake.test(id)) ||
        ownUserId === contactUserId || activeReads.has(settings.origin)) return {status: 'unavailable'};

    activeReads.add(settings.origin);
    try {
      const pathname = `/channels/@me/${channelId}`;
      const url = `${discordOrigin}${pathname}`;
      const input = {origin: discordOrigin, pathname, channelId, ownUserId, contactUserId, messageLimit, textLimit};
      let result = await readBridgePage(fetchImpl, settings, input, requestSignal);
      if (!result) {
        const navigation = await postBridge(fetchImpl, settings, '/goto', {url}, requestSignal);
        await navigation.body?.cancel();
        // The bridge can time out waiting for DOMContentLoaded even when the thread opens.
        if (!navigation.ok && navigation.status !== 500) return {status: 'unavailable'};
        result = await readBridgePage(fetchImpl, settings, input, requestSignal);
      }
      if (result?.url !== url || !Array.isArray(result.messages)) return {status: 'unavailable'};
      const messages = result.messages.slice(-messageLimit).flatMap(message => {
        if (!['self', 'contact'].includes(message?.speaker) || typeof message.text !== 'string' ||
            !message.text.trim()) return [];
        const timestamp = typeof message.timestamp === 'string' && message.timestamp.length <= 35 &&
          Number.isFinite(Date.parse(message.timestamp)) ? message.timestamp : undefined;
        return [{speaker: message.speaker, text: message.text.trim().slice(0, textLimit), timestamp}];
      });
      return {status: 'ok', url, messages};
    } finally {
      activeReads.delete(settings.origin);
    }
  } catch {
    return {status: 'unavailable'};
  }
}
