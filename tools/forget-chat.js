#!/usr/bin/env node
'use strict';
// forget-chat.js (command: mc-forget) - forget a chat, and what came from it (2.0.14, #1779).
//
// All of it is done by notebook/core/forget-chat.mjs, where every answer is described field by field. This is the
// command over it: for an assistant that was asked in a chat (--json), for a person in a terminal, and for the hourly
// run (clean, called by prompt-harvest.js). It decides nothing by itself and asks no AI.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { godspeedRoot, say } = require('./mc-cards.js');
const { notebookCore } = require('./notebook-core.js');

const HELP = `mc-forget: forget a chat, and what came from it

  mc-forget find [words] [--limit 5]   which chats there are, newest first
  mc-forget preview <chat>             what goes, and what you can choose. It removes nothing
  mc-forget forget <preview> --yes "<words>" [--also <id,id> | --also none]
                                       removes exactly what that preview showed
  mc-forget status                     how far each of your computers is
  mc-forget clean                      what this computer still has to do. The hourly run calls it

  <chat> is what find or an AI program calls it, like claude-code:1f0c... A chat of which nothing is
  saved yet can be forgotten too: then nothing said in it is saved. this: the chat you ask in, where
  the AI program tells its name (Claude Code, Codex and Hermes do).
  <preview> is the id that preview gave. When the chat or something that came from it changed since,
  nothing is removed, and you look again.
  --yes    the words the person said yes with. Without them nothing is removed.
  --also   the ids of what you chose in the preview. Left out: what is ticked there. none: nothing of it.
  --json   the answer for a program instead of sentences
  --stdin  a program gives the words, the chat, the preview, the yes and the choice as JSON on the input,
           because everybody on the computer can read what stands behind a command
  --godspeed <folder>   another mission control than this one`;

// What each AI program puts into the surroundings of a command it starts: the name of the chat. OpenCode only says that
// it is OpenCode.
const HERE = { 'claude-code': 'CLAUDE_CODE_SESSION_ID', codex: 'CODEX_THREAD_ID', hermes: 'HERMES_SESSION_ID', opencode: 'OPENCODE' };
// A program that was started out of another one has the names of both, and the wrong chat must not be the one that goes.
function thisChat(env = process.env) {
  const here = Object.entries(HERE).filter(([, name]) => env[name]).map(([app, name]) => app === 'opencode' ? app : `${app}:${env[name]}`);
  if (here.length > 1) throw new Error(`More than one AI program could be meant by "this": ${here.join(', ')}. Name the chat of the one you are.`);
  if (!here.length || here[0] === 'opencode') throw new Error('This AI program does not tell which chat this is. About an hour after its last message the chat is saved, and then mc-forget find finds it by its words.');
  return here[0];
}

let appName = (app) => app;
const day = (chat) => [chat.day, chat.computers.join(', '), appName(chat.app)].filter(Boolean).join(', ');
const WHY = { from: 'came from this chat', during: 'saved while you talked', repeats: 'repeats its words', named: 'first named in this chat', unsure: 'this or another chat' };
// Why a computer could not do it yet (forget-program-copies writes that down there).
const WAITS = { 'in-use': 'the chat was used there a short while ago', locked: 'the program is using its files', 'not-supported': 'the program has to let go of it first. A chat that is shared on the internet has to be unshared there', failed: 'it did not work' };
const STATE = { done: 'done', coming: 'not yet, it will when it is next on', waiting: 'not yet, it tries again every hour', old: 'not possible, Godspeed is too old there and needs an update' };

const TEXT = {
  find: (chats) => chats.length ? chats.map((c) => `${day(c)}: "${c.starts}" (${c.messages} ${c.messages === 1 ? 'message' : 'messages'})\n  ${c.chat}`) : ['No saved chat fits these words.'],
  preview: (p) => [
    p.chat.unsaved ? 'Nothing of this chat is saved yet. Forget it, and nothing said in it will be.' : `${day(p.chat)}: "${p.chat.starts}"`,
    ...(p.always.length ? ['', 'This always goes:', ...p.always.map((a) => `- ${['line in the day log', 'words at a reminder'].includes(a.kind) ? `${a.kind} "${a.title}"` : a.title}${a.words ? `: "${a.words}"` : ''}`)] : []),
    ...(p.choice.length ? ['', 'This is your choice:', ...p.choice.map((c) => `- [${c.ticked ? 'x' : ' '}] ${c.kind} "${c.title}", ${WHY[c.why]}${c.words ? `: "${c.words}"` : ''}\n  ${c.id}`)] : []),
    ...(p.texts.length ? ['', 'These pages repeat it, and only you can change them:', ...p.texts.map((t) => `- ${t}`)] : []),
    '', 'This stays:', ...p.stays.map((s) => `- ${s.sentence}`),
    ...(p.secret ? ['', 'Something in this chat looks like a password or a key. Change it in any case.'] : []),
    '', `Nothing is removed yet. To forget it: mc-forget forget ${p.id} --yes "<your yes>"`],
  forget: (r) => r.sentences,
  status: (all) => all.length ? all.flatMap((r) => [`Asked on ${r.at.slice(0, 10)}, a chat of ${[...new Set(r.days)].join(' to ') || 'an unknown day'}:`, ...r.computers.map((c) => `- ${c.computer}: ${STATE[c.state]}${WAITS[c.why] ? ` (${WAITS[c.why]})` : ''}`)]) : ['You have not asked to forget a chat.'],
  clean: (r) => r.ledger || r.notebook ? ['What came from forgotten chats is taken out here.'] : [],
};

// Which saved messages mean the same as the words, from the notebook that runs on this computer. Without one, or
// without search by meaning, the words alone decide.
function meaning(root) {
  if (!fs.existsSync(path.join(root, '.godspeed', 'sync-config.json'))) return undefined;
  const base = (process.env.GODSPEED_NOTEBOOK_URL || 'http://127.0.0.1:47831/mcp').replace(/\/mcp\/?$/, '');
  return async (words) => {
    const answer = await fetch(`${base}/api/search?types=past_chats&limit=20&q=${encodeURIComponent(words)}`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    const { data, mode } = await answer.json();
    return answer.ok && mode === 'words and meaning' && Array.isArray(data) ? data.map((r) => r.id) : [];
  };
}

// An option that needs words and got none is left out, so a bare --yes is no yes.
function options(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const name = (argv[i].match(/^--(json|help|stdin|limit|yes|also|godspeed)$/) || [])[1];
    if (!name) { if (argv[i].startsWith('--')) throw new Error(`There is no ${argv[i]}. Nothing was done.`); o._.push(argv[i]); continue; }
    o[name] = ['json', 'help', 'stdin'].includes(name) || (i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[++i] : undefined);
  }
  return o;
}

// {words, limit, means} for find (means: the ids of saved messages that mean the same), {chat} for preview, and
// {preview, yes, also} for forget.
async function given() {
  let text = '';
  for await (const part of process.stdin.setEncoding('utf8')) text += part;
  const g = JSON.parse(text), strings = (list) => Array.isArray(list) && list.every((x) => typeof x === 'string');
  if (['words', 'chat', 'preview', 'yes'].some((k) => k in g && typeof g[k] !== 'string') || ['means', 'also'].some((k) => k in g && !strings(g[k]))) throw new Error('This input is not what --stdin needs. Nothing was done.');
  return g;
}

async function main(argv) {
  const o = options(argv), [what, ...rest] = o._;
  if (!what || what === 'help' || o.help) { say(HELP); return 0; }
  if (!Object.hasOwn(TEXT, what)) throw new Error(`There is no "mc-forget ${what}". Type mc-forget to see what there is.`);
  const root = path.resolve(o.godspeed || godspeedRoot(__filename));
  const core = notebookCore(root, 'forget-chat.mjs');
  if (!core && what === 'clean') return 0; // no notebook, so there is nothing in it
  if (!core) throw new Error('The notebook of this Godspeed is missing or too old to forget a chat. Update Godspeed on this computer.');
  const load = (name) => import(pathToFileURL(path.join(core, name)).href);
  const chats = await load('forget-chat.mjs').catch((error) => { if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error; return null; });
  if (!chats) {
    // The Node that starts the hourly run can be older than the notebook's own. What is on this computer only goes all the same.
    if (what === 'clean') { await (await load('reminder-record.mjs')).forgetInLedger(root); return 0; }
    throw new Error(`This needs Node 22.19 or a later 22, like the notebook. ${process.version} is what runs here.`);
  }
  appName = chats.appName;
  const store = async () => {
    const [{ Store, NIGHTLY_LOCK_WAIT_MS }, { machineDevice }] = await Promise.all([load('records/store.mjs'), load('device-id.mjs')]);
    return new Store(root, { device: machineDevice(root).id, waitMs: NIGHTLY_LOCK_WAIT_MS });
  };
  const g = o.stdin ? await given() : { words: rest.join(' '), limit: o.limit, chat: rest[0], preview: rest[0], yes: o.yes };
  let out;
  if (what === 'find') out = await chats.find({ root, ask: g.means ? async () => g.means : meaning(root) }, g.words, { limit: Number(g.limit) > 0 ? Math.floor(Number(g.limit)) : 5 });
  else if (what === 'status') out = chats.status({ root });
  else if (what === 'clean') out = await chats.clean({ root, open: store });
  else if (!g[what === 'preview' ? 'chat' : 'preview']) throw new Error(what === 'preview' ? 'Which chat? mc-forget find shows them.' : 'Which preview? mc-forget preview <chat> gives its id.');
  else if (what === 'preview') out = chats.preview({ root, store: await store() }, g.chat === 'this' ? thisChat() : g.chat);
  else {
    if ('also' in o && !o.also) throw new Error('Nothing was removed. After --also come the ids you chose, or none.');
    const also = o.stdin ? g.also : o.also && (o.also === 'none' ? [] : o.also.split(',').map((id) => id.trim()).filter(Boolean));
    out = await chats.forget({ root, store: await store() }, g.preview, { yes: g.yes, also });
  }
  // A quote is data: it cannot start a line of its own here.
  const flat = (x) => typeof x === 'string' ? x.replace(/[\s\p{C}]+/gu, ' ') : Array.isArray(x) ? x.map(flat) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, flat(v)])) : x;
  if (o.json) say(JSON.stringify(out, null, 2)); else for (const line of TEXT[what](flat(out))) say(line);
  return 0;
}

// SQLite in Node says on every start that it is an experiment. That is nothing for the person who reads this.
const warn = process.emitWarning;
process.emitWarning = (text, ...more) => /SQLite/.test(String(text)) ? undefined : warn.call(process, text, ...more);
main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
  const plain = String((error && error.message) || error).split('\n')[0];
  if (process.argv.includes('--json')) say(JSON.stringify({ error: { code: (error && error.code) || 'FAILED', message: plain } }));
  else process.stderr.write(plain + '\n');
  process.exitCode = 1;
});
