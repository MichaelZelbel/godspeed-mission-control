#!/usr/bin/env node
'use strict';
// EVERY WORD OF A CHAT IS KEPT (2.0.13). Made-up chats are written in the real form of Claude Code, Codex,
// Hermes and OpenCode, with everything a program puts between the person's words: finished tasks, hooks, open
// files, pasted texts, slash commands, summaries; with the same words again, conversations continued as a
// copy, packed files, lines that are only half written, and rows from before 2.0.13. The collector
// (mc-prompt-archive) runs at random moments while they grow. In the end the archive must hold exactly what was
// said: every text shown and every word typed in one row, with its time, and nothing a program wrote as the
// person's. And a collector that runs only once, at the end, must come to the same, and one more run must change
// nothing.
//
// WHY. Until 2.0.13 half of what Claude Code had said in one December never reached the archive, in seven
// different ways, and the checks in test-prompt-archive.sh were all green. CAUSES puts each of them back
// into a copy of the collector, and the made-up chats must find it.
//
// Usage: node tools/test-prompt-archive-property.js [number of worlds] [first seed]
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const WORLDS = Number(process.argv[2] || 25), FIRST = Number(process.argv[3] || 1);
const PACKS = Boolean(zlib.zstdCompressSync);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-every-word-'));
const PROGRAM_SAYS = 'a program wrote this'; // stands in every text that is not the person's

// ---------------------------------------------------------------- the collector, kept running
// Python starts once for each variant, so a world of thirty runs takes a second and not ten.
const WORKER = `
import contextlib, importlib.machinery, importlib.util, io, json, os, sqlite3, sys
loader = importlib.machinery.SourceFileLoader("collector", sys.argv[1])
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("collector", loader)); loader.exec_module(m)
for line in io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8"):
    ask, said, rc = json.loads(line), io.StringIO(), None
    try:
        os.environ.update(ask.get("env", {}))
        if "sql" in ask:
            con = sqlite3.connect(ask["db"])
            for sql, values in ask["sql"]:
                con.execute(sql, values)
            con.commit(); con.close()
        if "words" in ask:
            rc = [m.persons_words(t) for t in ask["words"]]
        if "argv" in ask:
            with contextlib.redirect_stdout(said):
                rc = m.main(["mc-prompt-archive"] + ask["argv"])
    except Exception as e:
        import traceback
        rc = "crashed: " + traceback.format_exc()
    sys.__stdout__.buffer.write((json.dumps({"rc": rc, "out": said.getvalue()}) + "\\n").encode()); sys.__stdout__.buffer.flush()
`;
const PYTHON = [process.env.PYTHON, 'python3', 'python'].find((p) => p && spawnSync(p, ['-c', 'import sqlite3'], { windowsHide: true }).status === 0);
function collector(file) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GODSPEED_|HERMES_|XDG_)/.test(k)));
  const child = spawn(PYTHON, ['-c', WORKER, file], { env: { ...env, GODSPEED_NODE: process.execPath, PYTHONIOENCODING: 'utf-8' }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let text = '', waiting = null;
  child.stdout.on('data', (d) => { text += d; const end = text.indexOf('\n'); if (end >= 0 && waiting) { const line = text.slice(0, end); text = text.slice(end + 1); const w = waiting; waiting = null; w(JSON.parse(line)); } });
  return { ask: (what) => new Promise((done) => { waiting = done; child.stdin.write(JSON.stringify(what) + '\n'); }), end: () => child.stdin.end() };
}

// ---------------------------------------------------------------- one made-up world
function rolls(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const upTo = (n) => Math.floor(next() * n);
  return { upTo, one: (list) => list[upTo(list.length)], often: (share) => next() < share };
}
const WORDS = 'lamp river slow green kettle window seven bridge paper garden müde ladder stone whisper orange cellar ticket violin pepper harbour'.split(' ');
const HOME = '@home@'; // stands in a chat for the folder it is written to
const SECRET = 'Xq7ZmP2vLd8RtY4wNb1' + 'CfH6jGk3sVe9AuQ5oIrTzB0xM', REMOVED = '[message removed: it still looked like a credential]';

// `turns` is what the archive must hold in the end. A chat is a list of writes, lines or database rows, and
// speaks through four doors: says (the person), program, shows (the assistant), noise.
function world(seed) {
  const r = rolls(seed), turns = [], chats = [], files = [];
  let now = Date.UTC(2026, 11, 1, 8), count = 0;
  const words = (n = 3 + r.upTo(9)) => Array.from({ length: n }, () => r.one(WORDS)).join(' ') + ' ' + (++count);
  const typed = () => r.often(0.35) ? r.one(['Yes, please do that.', 'ok', 'Go on, and tell me\n\nwhen it is done.']) : r.often(0.05) ? '[TODO] ' + words() : words();
  const shown = () => r.often(0.1) ? 'Done.' : r.often(0.02) ? words(3600) + ' and now it is done' : r.often(0.3) ? words() + '\n\n- ' + words() : words();
  // Two things the person says are never in one second: then the same words would be one message.
  const tick = (ms = r.often(0.3) ? 1 + r.upTo(900) : 1000 + r.upTo(120000)) => { now += ms; return new Date(now).toISOString(); };
  const secret = () => 'use ' + SECRET + ' ' + words();

  // What was said, as the archive must have it, for one conversation.
  function talk(tool, from) {
    const t = { tool, now: from ? from.now : null, person: from ? from.person : null };
    // unseen: no collector before 2.0.13 knew these words, and filed what was said to them with the turn before.
    const begins = (turn) => { if (t.now && turn.unseen) (t.now.unseen_next = t.now.unseen_next || []).push(turn); turns.push(turn); return turn; };
    // wrote: the text as it stands in the chat. Where it is the words and nothing else, a collector from before
    // 2.0.13 has kept it too, under an id of its own.
    t.says = (at, text, wrote, unseen) => { t.now = t.person = begins({ tool, at, text: text.includes(SECRET) ? REMOVED : text.trim(), answers: [], after: null, kept_before: wrote === text && !text.includes(SECRET), unseen }); };
    t.program = (at) => { t.now = begins({ tool, at, text: '', answers: [], after: t.person }); };
    t.shows = (at, text) => { if (!t.now) t.program(at); t.now.answers.push([at, text]); };
    return t;
  }
  const machine = (tag, attributes = '') => '<' + tag + attributes + '>\n' + PROGRAM_SAYS + '\n</' + tag + '>';
  const pasted = (text) => '<pasted_content id="' + count + '">' + text + '</pasted_content id="' + count + '">';

  // ---- Claude Code: one file of lines for each conversation
  function claude(from) {
    const t = talk('claude-code', from), writes = from ? from.writes.slice() : [];
    let prompt = 'p' + (++count);
    const line = (at, what) => writes.push(JSON.stringify({ isSidechain: false, entrypoint: 'claude-vscode', ...what, uuid: 'u' + (++count), timestamp: at }) + '\n');
    const user = (at, content, more = {}) => line(at, { type: 'user', promptId: prompt, ...more, message: { role: 'user', content } });
    const block = (text) => ({ type: 'text', text });
    let begun = false; // the assistant can only be working, or asking, after a first message
    const begin = () => { prompt = 'p' + (++count); begun = true; };
    const acts = {
      says() {
        begin(); const at = tick(1000 + r.upTo(9000)), say = r.often(0.03) ? secret() : typed();
        const [content, text] = r.one([
          () => [say, say],
          () => [[block(machine('ide_opened_file')), block(say)], say],
          () => [[block(machine('ide_selection')), block(machine('system-reminder')), block(say)], say],
          () => [machine('system-reminder') + '\n' + say, say],
          () => ['<artifact-content-authored-by-others/>\n' + say, say],
          () => [pasted(say), say],
          () => ['Look at this: ' + pasted(say) + ' What is it?', 'Look at this: ' + say + ' What is it?'],
          () => [[{ type: 'image', source: {} }, block(say)], say],
          () => ['<command-message>plan</command-message>\n<command-name>/plan</command-name>\n<command-args>' + say + '</command-args>', '/plan ' + say],
          () => ['<strange_tag>' + say + '</strange_tag>', '<strange_tag>' + say + '</strange_tag>'],
        ])();
        user(at, content, r.often(0.5) ? { origin: { kind: 'human' } } : {}); t.says(at, text, content);
        if (r.often(0.1)) user(tick(1), [block('[Image: ' + PROGRAM_SAYS + ']')], { isMeta: true });
      },
      // Typed while the assistant was still working.
      queued() { if (!begun) return acts.says(); const at = tick(1000 + r.upTo(9000)), say = typed(); line(at, { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: say } }); t.says(at, say, null, true); },
      interrupts() { begin(); const at = tick(); user(at, [block('[Request interrupted by user for tool use]')]); t.program(at); },
      program() {
        begin(); const at = tick();
        r.one([
          () => user(at, machine('task-notification'), { origin: { kind: 'task-notification' } }),
          () => user(at, machine('task-notification')),
          () => user(at, [block('Stop hook feedback:\n' + PROGRAM_SAYS)], { isMeta: true }),
          () => user(at, 'This session is being continued from a previous conversation. ' + PROGRAM_SAYS, { isCompactSummary: true }),
          () => user(at, [block(machine('system-reminder'))]),
        ])();
        t.program(at);
      },
      asks() {
        if (!begun) return acts.says();
        const at = tick(), question = words() + '?', say = typed();
        line(at, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question, options: [{ label: 'left' }, { label: 'right' }] }] } }] } });
        t.shows(at, question + '\n- left\n- right');
        const then = tick(1000 + r.upTo(9000)), refused = r.often(0.3);
        user(then, [refused ? { type: 'tool_result', is_error: true, content: 'The user does not want this. To tell you how to proceed, the user said:\n' + say } : { type: 'tool_result', content: PROGRAM_SAYS }], refused ? {} : { toolUseResult: { answers: { [question]: say } } });
        t.says(then, say, null, true);
      },
      shows() { const at = tick(), text = shown(); line(at, { type: 'assistant', message: { role: 'assistant', content: [block(text)] } }); t.shows(at, text); },
      noise() {
        const at = tick();
        r.one([
          () => line(at, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: PROGRAM_SAYS }] } }),
          () => line(at, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: PROGRAM_SAYS } }] } }),
          () => line(at, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions: [PROGRAM_SAYS] } }] } }),
          () => user(at, [{ type: 'tool_result', content: PROGRAM_SAYS }]),
          () => user(at, PROGRAM_SAYS, { isSidechain: true }),
          () => line(at, { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [block(PROGRAM_SAYS)] } }),
          () => line(at, { type: 'system', subtype: 'hook', content: PROGRAM_SAYS }),
          () => { user(at, [block('Base directory for this skill: /skills/plan\n' + PROGRAM_SAYS)], { isMeta: true }); if (!t.now) t.program(at); },
        ])();
      },
    };
    return { kind: 'lines', file: path.join('.claude', 'projects', r.one(['home', 'work']), 'c' + (++count) + '.jsonl'), talk: t, writes, acts, copy: () => claude({ ...t, writes }) };
  }
  // A scheduled job's own session. Nothing of it is the person's.
  function printed() {
    const writes = [['user', 'write the note'], ['assistant', 'here it is']].map(([role, text]) => JSON.stringify({ type: role, entrypoint: 'sdk-cli', timestamp: tick(), message: { role, content: [{ type: 'text', text: PROGRAM_SAYS + ' ' + text }] } }) + '\n');
    return { kind: 'lines', file: path.join('.claude', 'projects', 'home', 'c' + (++count) + '.jsonl'), writes };
  }

  // ---- Codex: one file of lines, packed when it is old
  function codex(from, own = true) {
    const id = 'id-' + (++count), t = talk('codex', from), began = tick(), writes = [];
    const line = (at, type, payload) => writes.push(JSON.stringify({ timestamp: at, type, payload }) + '\n');
    line(began, 'session_meta', { id, source: own ? 'vscode' : r.one(['exec', { subagent: { other: 'guardian' } }]), originator: own ? 'Codex Desktop' : 'codex_exec', ...(from ? { forked_from_id: from.id } : {}) });
    const message = (at, role, parts, more = {}) => line(at, 'response_item', { type: 'message', role, content: parts.map((text) => ({ type: 'input_text', text })), ...more });
    // The copy begins with what was said before, under new times.
    for (const [role, text] of from ? from.said : []) message(new Date(now += 2).toISOString(), role, [text]);
    now += from ? 11000 : 0;
    const said = from ? from.said.slice() : [];
    let turn = 't' + (++count), told = false; // told: whether the last message says which turn it belongs to
    const kinds = (...list) => ({ internal_chat_message_metadata_passthrough: { turn_id: turn, content_item_kinds: list } });
    const acts = {
      says() {
        turn = 't' + (++count); const at = tick(1000 + r.upTo(9000)), say = typed();
        const [parts, more, text] = r.one([
          () => [[say], kinds('user.text'), say],
          () => [[say], {}, say],
          () => [[machine('environment_context'), say], kinds('environments.environment_context', 'user.text'), say],
          () => [['# AGENTS.md instructions for home\n\n<INSTRUCTIONS>\n' + PROGRAM_SAYS + '\n</INSTRUCTIONS>\n' + machine('environment_context') + '\n' + say], {}, say],
          () => [[machine('in-app-browser-context', ' page="1"') + '\n\n## My request for Codex:\n' + say], {}, say],
          () => [['# Files mentioned by the user:\n\n## a.png: ' + PROGRAM_SAYS + '\n\n## My request for Codex:\n' + say], {}, say],
          () => {
            const gone = r.often(0.3), list = words(), name = HOME + '/.codex/attachments/' + (++count) + '/pasted-text.txt';
            if (!gone) files.push([name, list]);
            return [['# Files pasted by the user:\n\n## "' + PROGRAM_SAYS + ': so it begins": ' + name + '\n\n## My request:\n' + say], {}, say.trim() + '\n\n' + (gone ? '[a text was pasted here, and the file it was put into could not be read]' : list)];
          },
          () => [['<send_user_message_question_reply>\n' + JSON.stringify([{ questionItemId: 'q', question: PROGRAM_SAYS, answer: say }]) + '\n</send_user_message_question_reply>'], {}, say],
        ])();
        message(at, 'user', parts, more); t.says(at, text, parts.join(' ')); said.push(['user', text]); told = Boolean(more.internal_chat_message_metadata_passthrough);
        if (r.often(0.3)) line(tick(1), 'event_msg', { type: 'user_message', message: text });
      },
      program() {
        const at = tick(), same = told && r.often(0.4);
        if (!same) turn = 't' + (++count);
        message(at, 'user', [r.one([machine('hook_prompt', ' id="1"'), machine('environment_context'), machine('user_action'), machine('external_codex_apps_open_page'), machine('turn_aborted')])], kinds('unknown')); told = true;
        if (!same) t.program(at);
      },
      shows() { const at = tick(), text = shown(); message(at, 'assistant', [text]); t.shows(at, text); said.push(['assistant', text]); },
      noise() {
        if (writes.length < 2) return acts.says(); // somebody has spoken before the assistant takes notes
        const at = tick();
        r.one([
          () => message(at, 'assistant', ['[external_agent_tool_call: ' + PROGRAM_SAYS + ']']),
          () => message(at, 'developer', [PROGRAM_SAYS]),
          () => line(at, 'event_msg', { type: 'agent_message', message: PROGRAM_SAYS }),
          () => line(at, 'response_item', { type: 'function_call', name: 'shell', arguments: PROGRAM_SAYS }),
        ])();
      },
    };
    const chat = { kind: 'lines', file: path.join('.codex', 'sessions', '2026', '12', 'rollout-' + id + '.jsonl'), talk: own ? t : null, writes, acts, packs: PACKS };
    if (own && !from) chat.copy = () => Object.assign(codex({ id, said }), { needs: [chat, writes.length] });
    if (!own) { for (let i = 0; i < 3; i++) message(tick(), i % 2 ? 'assistant' : 'user', [PROGRAM_SAYS]); }
    return chat;
  }

  // ---- Hermes: a database for each bot, with every messenger a person can connect
  function hermes(from, own = true) {
    const t = talk('hermes', from), writes = [], session = 's' + (++count), store = r.one(['a', 'b']);
    const source = own ? r.one(['telegram', 'whatsapp', 'discord', 'signal', 'slack', 'desktop', 'cli', 'local']) : r.one(['cron', 'webhook', 'api_server', 'oneshot', 'subagent', 'tool']);
    const rows = from ? from.rows.slice() : [];
    const put = ([role, text, at, more]) => writes.push(['INSERT INTO messages (session_id, role, content, timestamp, tool_name, display_kind) VALUES (?,?,?,?,?,?)', [session, role, text, Date.parse(at) / 1000, more.tool || null, more.kind || null]]);
    const row = (role, text, at, more = {}) => { rows.push([role, text, at, more]); put(rows.at(-1)); };
    writes.push(['INSERT INTO sessions (id, source) VALUES (?,?)', [session, source]]); rows.forEach(put);
    const acts = {
      says() {
        const at = tick(1000 + r.upTo(9000)), say = typed();
        const [text, more] = r.one([() => [say, {}], () => ['[Sam] ' + say, {}], () => ['[System note: ' + PROGRAM_SAYS + ']\n\n' + say, {}], () => [say, { kind: 'steer' }],
          () => ['[The user sent an image~ Here\'s what I can see:\n' + PROGRAM_SAYS + ']\n[If you need a closer look, use vision_analyze with image_url: /a.png ~]\n\n' + say, {}],
          () => [say + '\n\n[Image attached at: /a.png]\n[screenshot]\n[godspeed-step] ' + PROGRAM_SAYS, {}]])();
        row('user', text, at, more); t.says(at, say, text);
      },
      program() {
        const at = tick();
        r.one([
          () => row('user', '[ASYNC DELEGATION BATCH COMPLETE] ' + PROGRAM_SAYS, at),
          () => row('user', '[CONTEXT COMPACTION - REFERENCE ONLY] ' + PROGRAM_SAYS, at),
          () => row('user', '[Cron delivery: coach] ' + PROGRAM_SAYS, at),
          () => row('user', PROGRAM_SAYS, at, { kind: 'async_delegation_complete' }),
        ])();
        t.program(at);
      },
      asks() {
        const at = tick(1000 + r.upTo(9000)), question = words() + '?', say = typed(), none = r.often(0.3);
        row('tool', JSON.stringify({ responses: [{ question, choices_offered: ['left', 'right'], user_response: none ? 'The user did not provide a response within the time limit.' : say }] }), at, { tool: 'clarify' });
        t.shows(at, question + '\n- left\n- right'); if (!none) t.says(at, say, null, true);
      },
      shows() { const at = tick(), text = shown(); row('assistant', text, at); t.shows(at, text); },
      noise() { r.one([() => row('tool', PROGRAM_SAYS, tick(), { tool: 'terminal' }), () => row('tool', JSON.stringify([PROGRAM_SAYS]), tick(), { tool: 'clarify' })])(); },
    };
    const chat = { kind: 'rows', db: path.join('hermes', 'profiles', store, 'state.db'), talk: own ? t : null, writes, acts };
    if (own) chat.copy = () => hermes({ ...t, rows });
    else for (const role of ['user', 'assistant']) row(role, PROGRAM_SAYS, tick());
    return chat;
  }

  // The notebook asks the chat every hour whether it answers.
  function check() {
    const rows = [['user', PROGRAM_SAYS], ['assistant', PROGRAM_SAYS + ': OK']].map(([role, text]) => ['INSERT INTO messages (session_id, role, content, timestamp) VALUES (?,?,?,?)', ['check', role, text, Date.parse(tick()) / 1000]]);
    return { kind: 'rows', db: path.join('hermes', 'profiles', 'a', 'state.db'), writes: [['INSERT INTO sessions (id, source, title) VALUES (?,?,?)', ['check', 'local', 'godspeed-chat-check-2026-12-01']], ...rows] };
  }

  // ---- OpenCode: one database
  function opencode(own = true) {
    const t = talk('opencode'), writes = [], session = 'o' + (++count);
    writes.push(['INSERT INTO session VALUES (?,?,?)', [session, own ? null : 'parent', '/home/work']]);
    const message = (at, role, parts) => {
      const id = 'm' + String(++count).padStart(6, '0'), ms = Date.parse(at);
      writes.push(['INSERT INTO message VALUES (?,?,?,?)', [id, session, ms, JSON.stringify({ role })]]);
      // A message and its parts are written together here: a part that comes later is a later write of the same turn.
      for (const part of parts) writes.push(['INSERT INTO part VALUES (?,?,?,?)', ['p' + String(++count).padStart(6, '0'), id, ms, JSON.stringify(part)]]);
    };
    const text = (value, more = {}) => ({ type: 'text', text: value, ...more });
    const acts = {
      says() { const at = tick(1000 + r.upTo(9000)), say = typed(); message(at, 'user', r.one([() => [text(say)], () => [text(machine('system-reminder')), text(say)], () => [text(say), text(PROGRAM_SAYS, { synthetic: true })]])()); t.says(at, say); },
      program() { const at = tick(); message(at, 'user', [text(machine('task-notification'))]); t.program(at); },
      shows() { const at = tick(), say = shown(); message(at, 'assistant', [{ type: 'reasoning', text: PROGRAM_SAYS }, [PROGRAM_SAYS], text(say)]); t.shows(at, say); },
    };
    if (!own) for (const role of ['user', 'assistant']) message(tick(), role, [text(PROGRAM_SAYS)]);
    return { kind: 'rows', whole: true, db: 'opencode.db', talk: own ? t : null, writes, acts };
  }

  const go = (chat, steps) => {
    for (let i = 0; i < steps; i++) chat.acts[r.one(Object.keys(chat.acts).flatMap((act) => act === 'shows' ? [act, act, act] : act === 'says' ? [act, act] : [act]))]();
    chats.push(chat); return chat;
  };
  for (const make of [claude, claude, codex, codex, hermes, hermes, opencode]) {
    const chat = make(); if (r.often(0.9)) chat.acts.says(); go(chat, 4 + r.upTo(22));
    if (chat.copy && r.often(0.5)) { const copy = chat.copy(); copy.needs = copy.needs || [chat, chat.writes.length]; copy.acts.says(); go(copy, 2 + r.upTo(10)); if (r.often(0.5)) chat.acts.says(), go({ ...chat, acts: chat.acts }, 3), chats.pop(); }
  }
  chats.push(printed(), codex(null, false), hermes(null, false), check(), opencode(false));
  return { r, turns, chats, files };
}

// ---------------------------------------------------------------- what the archive must hold, and what it does
// Rows from before 2.0.13: the id is made of the tool and the words, and the answer can have been saved half way,
// or go on with what was said after the next message, when that was one the collector did not see. Or it has a
// "Done." that is in no chat any more.
function keptBefore({ r, turns }) {
  const chain = (t) => (t.unseen_next || []).flatMap((n) => [n, ...chain(n)]); // one unseen message behind the other
  const known = new Set(), rows = [];
  for (const t of turns) {
    const id = crypto.createHash('sha256').update(t.tool + '|' + t.text).digest('hex').slice(0, 16);
    if (!t.kept_before || known.has(id) || !r.often(0.3)) continue;
    known.add(id); const all = t.answers.length, behind = chain(t).flatMap((n) => n.answers), had = behind.length && r.often(0.7) ? all : r.upTo(all + 1), pieces = t.answers.slice(0, had).map((a) => a[1]);
    if (had === all) pieces.push(...behind.map((a) => a[1]));
    if (pieces.length && r.often(0.3) && ![...t.answers.slice(had), ...behind].some((a) => a[1] === 'Done.')) { pieces.push('Done.'); t.only_stored = had; }
    const answer = pieces.join('\n\n');
    rows.push({ id, at: second(t.at), machine: 'old', tool: t.tool, project: '', text: t.text, ...(answer ? { answer } : {}) });
  }
  return rows;
}
const second = (at) => at.slice(0, 19), nameOf = (t) => t ? [t.tool, second(t.at), t.text].join('|') : '';
function expected(turns) { // only_stored: behind how many pieces the archive has a "Done." that no chat has
  return turns.filter((t) => t.text || t.answers.length)
    .map((t) => ({ row: nameOf(t), answer: [...t.answers].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map((a) => a[1]).toSpliced(t.only_stored || 0, 0, ...(t.only_stored === undefined ? [] : ['Done.'])).join('\n\n'), continues: nameOf(t.after) }));
}
const sorted = (rows) => rows.map((r) => JSON.stringify(r)).sort();
function archived(mc) {
  const folder = path.join(mc, 'prompts', 'archive'), rows = fs.readdirSync(folder).filter((f) => f.endsWith('.jsonl')).sort().flatMap((f) => fs.readFileSync(path.join(folder, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.strictEqual(byId.size, rows.length, 'an id stands twice');
  return { rows, said: rows.map((r) => ({ row: nameOf(r), answer: r.answer || '', continues: r.continues ? nameOf(byId.get(r.continues) || { tool: 'a row that is not there', at: '', text: r.continues }) : '' })) };
}
function same(got, want, when) {
  const a = sorted(got), b = sorted(want), extra = a.filter((x) => !b.includes(x)), missing = b.filter((x) => !a.includes(x));
  const cut = (x) => x ? x.slice(0, 600) : 'none';
  assert.ok(!extra.length && !missing.length && a.length === b.length, when + ': ' + missing.length + ' missing and ' + extra.length + ' that should not be there, of ' + b.length + '\n  missing: ' + cut(missing[0]) + '\n  there:   ' + cut(extra[0]));
}

// ---------------------------------------------------------------- the chats grow, and the collector runs
let places = 0;
async function live(program, seed) {
  const made = world(seed), { r, turns, chats, files } = made, place = path.join(WORK, 'w' + (++places)), home = path.join(place, 'home'), mc = path.join(place, 'mc');
  const env = { GODSPEED_HOME: home, GODSPEED_PROMPT_SOURCES: 'claude,codex,hermes,opencode', GODSPEED_PROMPT_SINCE: '2026-01-01T00:00:00Z', GODSPEED_HERMES_HOME: path.join(home, 'hermes'), GODSPEED_OPENCODE_DB: path.join(home, 'opencode.db'), GODSPEED_TELEGRAM_TRANSCRIPT: path.join(home, 'none'), GODSPEED_MACHINE: 'box' };
  const run = async (where) => {
    const a = await program.ask({ env, argv: ['--godspeed', where, 'archive'] });
    assert.strictEqual(a.rc, 0, String(a.rc)); assert.doesNotMatch(a.out.replace(/^.*a text pasted into the chat.*$/gm, ''), /NOTE: could not|NOT READ/, a.out);
  };
  for (const folder of [mc, home]) fs.mkdirSync(folder, { recursive: true });
  const old = r.often(0.5) ? keptBefore(made) : [], once = path.join(place, 'once');
  for (const where of [mc, once]) { fs.mkdirSync(path.join(where, 'prompts', 'archive'), { recursive: true }); fs.writeFileSync(path.join(where, 'prompts', 'archive', 'old-2026-12.jsonl'), old.map((x) => JSON.stringify(x) + '\n').join('')); }
  const hermesTables = (title) => [['CREATE TABLE sessions (id TEXT, source TEXT' + title + ')', []], ['CREATE TABLE messages (session_id TEXT, role TEXT, content TEXT, timestamp REAL, tool_name TEXT, display_kind TEXT)', []]];
  for (const store of ['a', 'b']) { fs.mkdirSync(path.join(home, 'hermes', 'profiles', store), { recursive: true }); await program.ask({ db: path.join(home, 'hermes', 'profiles', store, 'state.db'), sql: hermesTables(store === 'a' ? ', title TEXT' : '') }); }
  for (const [name, text] of files) { const file = name.replace(HOME, home); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
  await program.ask({ db: env.GODSPEED_OPENCODE_DB, sql: [['CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT)', []], ['CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)', []], ['CREATE TABLE part (id TEXT, message_id TEXT, time_created INTEGER, data TEXT)', []]] });
  // `done`: how many writes are there, `bytes`: how much of the file, which can end in the middle of a line.
  for (const c of chats) { c.done = 0; c.bytes = 0; c.whole_text = c.kind === 'lines' ? Buffer.from(c.writes.join('').replaceAll(HOME, home.replaceAll('\\', '/'))) : null; }
  const ends = (c) => c.kind === 'lines' ? c.bytes >= c.whole_text.length : c.done >= c.writes.length;
  const ready = (c) => !ends(c) && (!c.needs || (c.needs[0].kind === 'lines' ? c.needs[0].bytes >= Buffer.byteLength(c.needs[0].writes.slice(0, c.needs[1]).join('').replaceAll(HOME, home.replaceAll('\\', '/'))) : c.needs[0].done >= c.needs[1]));
  while (chats.some((c) => !ends(c))) {
    const c = r.one(chats.filter(ready));
    if (c.kind === 'lines') {
      // Often a new chat is read when its first line is there and the second one only half.
      const file = path.join(home, c.file), half = !c.bytes && r.often(0.3) && c.whole_text.indexOf('\n') + 1;
      const next = Math.min(c.whole_text.length, half ? half + 85 + r.upTo(20) : c.bytes + 1 + r.upTo(r.often(0.3) ? c.whole_text.length : 4000));
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, c.whole_text.subarray(c.bytes, next)); c.bytes = next; c.half = Boolean(half);
      if (ends(c) && c.packs && r.often(0.6)) { if (r.often(0.5)) await run(mc); const { atime, mtime } = fs.statSync(file); fs.writeFileSync(file + '.zst', zlib.zstdCompressSync(fs.readFileSync(file))); fs.utimesSync(file + '.zst', atime, mtime); fs.rmSync(file); }
    } else {
      const next = c.whole ? c.writes.length : Math.min(c.writes.length, c.done + 1 + r.upTo(12));
      await program.ask({ db: path.join(home, c.db), sql: c.writes.slice(c.done, next) }); c.done = next;
    }
    if (c.half || r.often(0.3)) await run(mc);
  }
  await run(mc);
  const grown = archived(mc); same(grown.said, expected(turns), 'seed ' + seed + ', collected while the chats grew');
  assert.ok(!JSON.stringify(grown.rows).includes(PROGRAM_SAYS), 'a program\'s text is in the archive');
  const print = () => fs.readdirSync(path.join(mc, 'prompts', 'archive')).map((f) => fs.readFileSync(path.join(mc, 'prompts', 'archive', f), 'utf8')).join('\0');
  const before = print(); await run(mc); assert.strictEqual(print(), before, 'seed ' + seed + ': one more run changed the archive');
  for (const row of old) assert.ok(grown.rows.some((x) => x.id === row.id), 'a row from before lost its id');
  await run(once);
  const whole = archived(once); same(whole.said, grown.said, 'seed ' + seed + ', collected once at the end');
  assert.deepStrictEqual(whole.rows.map((x) => x.id).sort(), grown.rows.map((x) => x.id).sort(), 'seed ' + seed + ': other ids when it is collected once');
  fs.rmSync(place, { recursive: true, force: true, maxRetries: 5 });
  return grown.rows.length;
}

// ---------------------------------------------------------------- each way it went wrong, put back
// [what was wrong, the text in the collector, what stood there or would do the same]
const CAUSES = [
  ['what is said after a program\'s message is thrown away', 'self.now = self._turn(at, "", raw, self.person)', 'self.now = {"answers": [], "text": "", "after": None}'],
  ['a message that begins with < is a program\'s', '    rest = text or ""\n', '    rest = text or ""\n    if rest.lstrip().startswith("<"):\n        return ""\n'],
  ['the same words again are the same message', '    mine = short_id(turn["tool"], words, at if words else turn["at"]), at\n', '    mine = short_id(turn["tool"], turn["text"] or turn["at"])\n    mine = next((k for k in stored if k[0] == mine), (mine, at))\n'],
  ['an answer that was saved half way stays cut', '                if key in found:\n', '                if key in found and not r.get("answer"):\n'],
  ['a message that is removed takes its answer with it', '        if clean is None:\n            dropped += 1\n', '        if clean is None:\n            dropped += 1\n            continue\n'],
  ['what was said to the next message stays in the answer before it', '["moved"].update(_moved_on(t, answers))', '["moved"].update({})'],
  ['a paragraph leaves its answer because another chat has the same one', '["moved"].update(_moved_on(t, answers))', '["moved"].update(answers)'],
  ['the product\'s own check of the chat is the person\'s words', 'HERMES_CHECK_TITLE if titled', 'HERMES_CHECK_TITLE if False'],
  ['a pasted text whose file is gone is passed over', 'out.append(PASTE_GONE)', 'pass'],
  ['packed files are not read', 'f.endswith((".jsonl", ".jsonl.zst"))', 'f.endswith(".jsonl")', PACKS],
  ['only three ways to reach Hermes are read', 'WHERE COALESCE(s.source, \'\') NOT IN (%s)', 'WHERE s.source IN (\'telegram\', \'desktop\', \'cli\') AND s.source NOT IN (%s)'],
  ['the end of a long answer is cut off', '    return join_answer([p for p in (scrub_answer(p, terms) for p in pieces) if p])\n', '    return join_answer([p for p in (scrub_answer(p, terms) for p in pieces) if p])[:20000]\n'],
  ['what was typed while the assistant worked is not seen', 'if queued.get("commandMode") != "prompt" or', 'if True or'],
  ['a line that is half written is a form nobody knows', 'if not line.endswith(b"\\n"):', 'if False:'],
  ['a file that grew is taken for read', 'was[:2] == [stat.st_size, stat.st_mtime]', 'was[2]'],
  ['the history in a copied Codex chat is said once more', 'copy = bool(copied) and', 'copy = False and'],
];

(async () => {
  let failed = 0;
  const ok = (text) => console.log('  ok   ' + text), bad = (text, e) => { failed++; console.log('  FAIL ' + text + '\n       ' + String(e && e.message || e).slice(0, 2500)); };
  const began = Date.now(), real = collector(path.join(__dirname, 'mc-prompt-archive'));
  if (!PACKS) console.log('  --   packed files are left out: this Node.js cannot pack them');

  // The notebook reads the same rule (prompt-machine-openers.mjs). Both walk it alike, whatever is glued together.
  const { PROGRAM_OPENERS, PROGRAM_TAGS, personsWords } = await import(pathToFileURL(path.join(__dirname, 'prompt-machine-openers.mjs')));
  const r = rolls(FIRST), bits = [...PROGRAM_OPENERS.flatMap((o) => [o.begins, ...(o.then_after || []), ...(o.then_after_last ? [o.then_after_last] : []), ...(o.until ? [o.until] : [])]),
    ...PROGRAM_TAGS.flatMap((t) => [t.replace('\\w+', 'page')]).flatMap((t) => ['<' + t + '>', '<' + t + ' a="1">', '</' + t + '>']), '<command-args>', '</command-args>', '</command-name>', '<pasted_content id="1">', '</pasted_content id="1">', '\nUser instruction: ', '[{"answer": "one"}]', '["one", null, {"answer": ["two", 3]}]', '{"answer": "one"}', '\n\n[Image attached at: /a.png]', '\n[screenshot]', '\n[godspeed-step] ', '</send_user_message_question_reply>', '[', ']', '>', ' ', '\n', '"', 'some words', 'words, and more'];
  const texts = Array.from({ length: 6000 }, () => Array.from({ length: 1 + r.upTo(7) }, () => r.one(bits)).join(r.often(0.5) ? '' : ' '));
  try { assert.deepStrictEqual((await real.ask({ words: texts })).rc, texts.map(personsWords)); ok('the collector and the notebook find the same words in ' + texts.length + ' glued texts'); } catch (e) { bad('the collector and the notebook do not agree whose words are whose', e); }

  let rows = 0;
  try { for (let seed = FIRST; seed < FIRST + WORLDS; seed++) rows += await live(real, seed); ok(WORLDS + ' worlds, ' + rows + ' rows: everything said is there once, whenever the collector ran'); } catch (e) { bad('something that was said is missing, doubled or a program\'s', e); }
  // A chat in a form nobody knows is named, and one whose first message is only half there is not.
  try {
    const home = path.join(WORK, 'forms'), mc = path.join(home, 'mc'), meta = '{"type":"session_meta","payload":{"id":"x","source":"vscode","originator":"Codex Desktop"}}\n';
    const put = (file, text) => { const f = path.join(home, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
    for (const [name, line] of [['strange', '{"kind":"message","who":"user"}\n'], ['whole', '{"kind":"message","who":"user"}'], ['half', '{"payload":{"type":"message","ro'], ['halfway', '{"message":{"role":"us']]) { put('.codex/sessions/2026/12/rollout-' + name + '.jsonl', meta + line); put('.claude/projects/home/' + name + '.jsonl', line); }
    fs.mkdirSync(path.join(mc, 'prompts', 'archive'), { recursive: true });
    const { out } = await real.ask({ env: { GODSPEED_HOME: home, GODSPEED_PROMPT_SOURCES: 'claude,codex', GODSPEED_PROMPT_SINCE: '2026-01-01T00:00:00Z', GODSPEED_MACHINE: 'box' }, argv: ['--godspeed', mc, 'archive'] });
    assert.deepStrictEqual(out.match(/(?<=NOTE: could not read the chat file )\S+/g).sort(), ['rollout-strange.jsonl', 'rollout-whole.jsonl', 'strange.jsonl', 'whole.jsonl'], out); ok('a chat in a form nobody knows is named, and one that is being written is not');
  } catch (e) { bad('a chat in a form nobody knows, or one that is being written', e); }
  real.end();

  const source = fs.readFileSync(path.join(__dirname, 'mc-prompt-archive'), 'utf8');
  for (const [what, here, before, can = true] of CAUSES) {
    if (!can) continue;
    if (source.split(here).length !== 2) { bad('the text that guards against "' + what + '" is not in the collector any more', here); continue; }
    const folder = fs.mkdtempSync(path.join(WORK, 'cause-'));
    for (const file of ['prompt-machine-openers.json', 'prompt-harvest.js', 'unattended-git.cjs']) fs.copyFileSync(path.join(__dirname, file), path.join(folder, file));
    fs.writeFileSync(path.join(folder, 'mc-prompt-archive'), source.replace(here, () => before));
    const broken = collector(path.join(folder, 'mc-prompt-archive')); let found = null;
    for (let seed = FIRST; seed < FIRST + WORLDS && !found; seed++) await live(broken, seed).catch((e) => { found = e; });
    broken.end();
    if (found && !/crashed/.test(found.message)) ok('found when it is put back: ' + what); else bad('not found when it is put back: ' + what, found || 'every world passed');
  }
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  console.log('\n  ' + (failed ? failed + ' failed' : 'all passed') + ' in ' + Math.round((Date.now() - began) / 1000) + ' s');
  process.exit(failed ? 1 : 0);
})();
