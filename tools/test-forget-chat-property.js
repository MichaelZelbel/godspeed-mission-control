#!/usr/bin/env node
'use strict';
// A FORGOTTEN CHAT IS GONE, AND NOTHING ELSE IS (2.0.14, #1777). Three things, each with made-up data:
//
//   the list   what mc-prompt-archive (Python) and forgotten-chats.cjs (the notebook, Git) take for forgotten is
//              the same for every row and every request, damaged ones too;
//   the merge  two computers change one file of saved chats. Whoever merges gets the same file; every row that
//              is not on the list is in it once, as the side that changed it has it; no row of the list is;
//   the runs   chats grow, are copied and resumed, are collected at random moments, and some are forgotten.
//              Runs are killed in the middle, and an older version brings rows back. In the end the archive is,
//              byte for byte, the archive of a computer on which the forgotten chats never were.
//
// Every world is under one temporary folder, and the collector gets that as its home: this code removes chats.
//
// Usage: node tools/test-forget-chat-property.js [number of worlds] [first seed]
const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('./forgotten-chats.cjs');

const WORLDS = Number(process.argv[2] || 24), FIRST = Number(process.argv[3] || 1);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-forget-'));

// The collector, kept running. `die`: it is killed at its n-th replacing of a file, before or after, or while it
// writes one, as when the computer is switched off.
const WORKER = `
import contextlib, importlib.machinery, importlib.util, io, json, os, sys
loader = importlib.machinery.SourceFileLoader("collector", sys.argv[1])
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("collector", loader)); loader.exec_module(m)
replace, opened, left = os.replace, io.open, [0, ""]
def count(what):
    if left[1] == what:
        left[0] -= 1
        if left[0] == 0:
            os._exit(9)
def dying(a, b):
    count("before"); replace(a, b); count("after")
class Half(object):
    def __init__(self, f): self.f = f
    def __enter__(self): return self
    def __exit__(self, *a): self.f.close()
    def __iter__(self): return iter(self.f)
    def __getattr__(self, name): return getattr(self.f, name)
    def write(self, text):
        self.f.write(text[:len(text) // 2]); self.f.flush(); count("write"); self.f.write(text[len(text) // 2:])
def half(name, mode="r", *a, **k):
    f = opened(name, mode, *a, **k)
    return Half(f) if str(name).endswith((".jsonl", ".jsonl.tmp")) and mode[0] in "wa" else f
class Io(object):
    open = staticmethod(half)
    def __getattr__(self, name): return getattr(io, name)
os.replace = dying; m.open = half; m.io = Io()
for line in io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8"):
    ask, said, rc = json.loads(line), io.StringIO(), None
    try:
        os.environ.update(ask.get("env", {}))
        left[:] = ask.get("die", [0, ""])
        if "rows" in ask:
            gone = m.Forgotten(ask["mc"])
            rc = [[gone.row(r) for r in ask["rows"]], len(gone.damaged)]
        if "argv" in ask:
            with contextlib.redirect_stdout(said):
                rc = m.main(["mc-prompt-archive"] + ask["argv"])
    except Exception:
        import traceback
        rc = "crashed: " + traceback.format_exc()
    sys.__stdout__.buffer.write((json.dumps({"rc": rc, "out": said.getvalue()}) + "\\n").encode()); sys.__stdout__.buffer.flush()
`;
const PYTHON = [process.env.PYTHON, 'python3', 'python'].find((p) => p && spawnSync(p, ['-c', 'import sqlite3'], { windowsHide: true }).status === 0);
function collector() {
  const nowhere = path.join(WORK, 'nowhere'), env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GODSPEED_|HERMES_|XDG_|MC_|KB_)/.test(k)));
  let child = null, text = '', waiting = null;
  const start = () => {
    child = spawn(PYTHON, ['-c', WORKER, path.join(__dirname, 'mc-prompt-archive')], { env: { ...env, HOME: nowhere, USERPROFILE: nowhere, LOCALAPPDATA: nowhere, APPDATA: nowhere, GODSPEED_HOME: nowhere, GODSPEED_HERMES_HOME: nowhere,
      GODSPEED_HERMES_NO_SYSTEM: '1', GODSPEED_OPENCODE_DB: path.join(nowhere, 'o.db'), GODSPEED_TELEGRAM_TRANSCRIPT: path.join(nowhere, 't.jsonl'), GODSPEED_PROMPT_SOURCES: 'claude', GODSPEED_PROMPT_SINCE: '2026-01-01T00:00:00Z', GODSPEED_MACHINE: 'box',
      GODSPEED_NODE: process.execPath, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const me = child, answer = (v) => { const w = waiting; waiting = null; if (w) w(v); };
    me.stdout.on('data', (d) => { text += d; const end = text.indexOf('\n'); if (end >= 0) { const line = text.slice(0, end); text = text.slice(end + 1); answer(JSON.parse(line)); } });
    me.on('close', () => { if (child === me) { child = null; text = ''; answer({ killed: true }); } });
  };
  return { ask: (what) => new Promise((done) => { if (!child) start(); waiting = done; child.stdin.write(JSON.stringify(what) + '\n'); }), end: () => child && child.stdin.end() };
}

function rolls(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const upTo = (n) => Math.floor(next() * n);
  return { upTo, one: (list) => list[upTo(list.length)], often: (share) => next() < share };
}
const id = (...parts) => crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
const line = (row) => JSON.stringify(row).replace(/":/g, '": ').replace(/,"/g, ', "');
const SAID = ['yes', 'ok', 'go on', 'yes, please', 'müde', 'no'];
const time = (n) => new Date(Date.UTC(2026, 11, 1, 8) + n * 1000).toISOString().slice(0, 19);

// ---------------------------------------------------------------- the list
function request(r, rows) {
  const some = (list, n) => Array.from({ length: r.upTo(n) }, () => r.one(list)), ids = some(rows, 5).map((x) => x.id), ask = { version: 1, id: 'x', at: '2026-12-01T09:00:00Z', by: 'box', chats: some(['a', 'b', 'c', 'd'], 2).map((c) => 'claude-code:' + c), rows: ids, days: ['2026-12-01', '2026-12-01'], tools: [], machines: [] };
  if (r.often(0.6)) ask.times = Object.fromEntries(ids.filter(() => r.often(0.8)).map((i) => [i, some(rows, 3).map((x) => x.at)]));
  if (r.often(0.25)) ask[r.one(['version', 'chats', 'rows', 'times'])] = r.one([null, 0, '', 1, '1', true, {}, [], ['claude-code:a'], [1], [''], { [r.one(rows).id]: 'x' }, { constructor: [] }]);
  const text = JSON.stringify(ask);
  return r.often(0.05) ? text.slice(0, r.upTo(text.length)) : r.often(0.05) ? '\uFEFF' + text : r.often(0.02) ? r.one(['null', '[]', '7', '']) : text;
}
function someRows(r, n) {
  return Array.from({ length: n }, () => {
    const at = time(r.upTo(40)), text = r.one(SAID), tool = r.one(['claude-code', 'codex']), row = { id: r.often(0.5) ? id(tool, text) : id(tool, text, at), at, machine: 'box', tool, project: 'p', text };
    if (r.often(0.5)) row.chat = tool + ':' + r.one(['a', 'b', 'c', 'd']);
    if (r.often(0.03)) row[r.one(['id', 'at', 'chat', 'text', 'tool'])] = r.one([null, 5, '', ['a'], 'constructor']);
    return row;
  });
}
async function agree(real, seed) {
  const r = rolls(seed), mc = path.join(WORK, 'list-' + seed), dir = path.join(mc, 'prompts', 'forgotten'), rows = someRows(r, 120);
  fs.mkdirSync(path.join(dir, 'done'), { recursive: true });
  for (let n = r.upTo(5); n >= 0; n--) fs.writeFileSync(path.join(dir, n + '.json'), request(r, rows));
  fs.writeFileSync(path.join(dir, 'done', 'box.json'), JSON.stringify({ version: 1, chats: ['claude-code:a'], rows: [] }));
  const list = F.readForgotten(mc), { rc } = await real.ask({ mc, rows });
  assert.ok(Array.isArray(rc), rc);
  rows.forEach((row, i) => assert.strictEqual(F.isForgotten(row, list), rc[0][i], 'seed ' + seed + ': ' + JSON.stringify(row) + ' in ' + JSON.stringify(list.requests)));
  // The same file without them, lines that were cut off and written on included. Of what Python leaves, JavaScript
  // takes nothing more.
  const file = path.join(mc, 'prompts', 'archive', 'box-2026-12.jsonl'), good = rows.filter((x) => typeof x.id === 'string' && typeof x.at === 'string'), text = good.map((x) => { const l = r.often(0.5) ? line(x) : JSON.stringify(x); return r.often(0.2) ? l.slice(0, r.upTo(l.length)) + (r.often(0.5) ? '\n' : '') : l + r.one(['\n', '\n', '\n', '\r\n', '\n\n']); }).join('');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
  const ran = await real.ask({ argv: ['--godspeed', mc, 'obey'] }); assert.strictEqual(ran.rc, 0, ran.rc);
  const left = fs.readFileSync(file, 'utf8'), readable = (t) => t.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch (_) { return []; } });
  assert.strictEqual(F.withoutForgotten(text, list), left, 'seed ' + seed + ': not the same file is left');
  for (const x of readable(text)) if (!F.isForgotten(x, list)) assert.ok(readable(left).some((y) => line(y) === line(x)), 'seed ' + seed + ': a row was lost beside a damaged one: ' + line(x));
  for (const c of list.chats) assert.ok(!new RegExp('"chat": ?"' + c + '"').test(left), 'seed ' + seed + ': a part of a line is left that says it is of ' + c);
  assert.strictEqual(list.problems.length, rc[1], 'seed ' + seed + ': another number of damaged requests ' + JSON.stringify(list.problems));
  return rc[0].filter(Boolean).length;
}

// ---------------------------------------------------------------- the merge
function merged(seed) {
  const r = rolls(seed); let n = 0;
  const row = (side) => { const t = time(n += r.upTo(3)), text = r.often(0.5) ? r.one(SAID) : 'words ' + side + (n++), old = r.often(0.3), chat = r.one(['a', 'b', 'c', 'd']); return { id: old ? id('claude-code', text) : id('claude-code', text, t), at: t, machine: 'box', tool: 'claude-code', project: 'p', text, ...(r.often(0.7) ? { chat: 'claude-code:' + chat } : {}), ...(r.often(0.6) ? { answer: 'Answer ' + side + n } : {}) }; };
  const key = (x) => x.id + ' ' + x.at, unique = (rows) => [...new Map(rows.map((x) => [key(x), x])).values()], text = (rows) => rows.map((x) => (typeof x === 'string' ? x : line(x)) + '\n').join('');
  const base = unique(Array.from({ length: r.upTo(14) }, () => row('0'))), now = n;
  const list = () => F.forgottenIn(Array.from({ length: r.upTo(3) }, () => JSON.stringify({ version: 1, chats: r.often(0.6) ? ['claude-code:' + r.one(['a', 'b', 'c', 'd'])] : [], rows: base.length && r.often(0.5) ? [r.one(base)].map((x) => x.id) : [], ...(base.length && r.often(0.5) ? { times: Object.fromEntries(base.filter(() => r.often(0.3)).map((x) => [x.id, [x.at]])) } : {}) })));
  const side = (name, mine) => {
    n = r.often(0.5) ? now : r.upTo(now + 1); // computers save at the same time
    let rows = base.map((x) => { const y = { ...x }; if (r.often(0.2)) y.answer = (y.answer || '') + ' and more ' + name; if (!y.chat && r.often(0.3)) y.chat = 'claude-code:' + 'abcd'[parseInt(y.id[0], 16) % 4]; return y; });
    if (r.often(0.7)) rows = rows.filter((x) => !F.isForgotten(x, mine));
    rows = unique(rows.concat(Array.from({ length: r.upTo(7) }, () => row(name)))).sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
    if (r.often(0.1)) rows.splice(r.upTo(rows.length + 1), 0, 'this line is damaged ' + name);
    return rows;
  };
  const la = list(), lb = list(), a = side('A', la), b = side('B', lb), both = F.joinForgotten([la, lb]), [x, y, z] = [base, a, b].map(text), m = F.mergeRows(x, y, z, both), say = 'seed ' + seed + '\nbase\n' + x + 'A\n' + y + 'B\n' + z + 'merged\n' + m;
  assert.strictEqual(F.mergeRows(x, z, y, both), m, 'it depends on whose side it is: ' + say);
  assert.strictEqual(F.mergeRows(x, m, m, both), m, 'merged once more, it changes: ' + say);
  // And once more with a side that has not heard of it. Only a row whose chat that side does not know would come
  // back, and a real request names the rows as well as the chat.
  const there = new Set(m.split('\n'));
  for (const [s, rows] of [[y, a], [z, b]]) {
    if (!rows.every((e) => typeof e === 'string' || F.isForgotten(e, both) || [...there].some((l) => l.includes(`"${e.id}", "at": "${e.at}"`)))) continue;
    assert.strictEqual(F.mergeRows(s, m, s, both), m, 'a side that has not heard of the merge changes it: ' + say); assert.strictEqual(F.mergeRows(s, s, m, both), m, say);
  }
  const lines = m.split('\n').filter(Boolean), out = lines.map((l) => (l.startsWith('{') ? JSON.parse(l) : l));
  const want = new Map(); for (const e of [...a, ...b]) want.set(typeof e === 'string' ? e : key(e), 0);
  for (const e of out) { const k = typeof e === 'string' ? e : key(e); assert.ok(want.has(k), 'a row nobody had: ' + k + ' ' + say); want.set(k, want.get(k) + 1); assert.ok(!F.isForgotten(e, both), 'a forgotten row: ' + k + ' ' + say); }
  const at = (rows) => new Map(rows.filter((e) => typeof e !== 'string').map((e) => [key(e), e])), ma = at(a), mb = at(b), m0 = at(base);
  for (const [k, count] of want) {
    const p = ma.get(k), q = mb.get(k), w = m0.get(k);
    if (!p && !q) { assert.strictEqual(count, 1, 'a damaged line is gone: ' + say); continue; }
    // One side may have added the chat. Then the row goes when that one is forgotten, unless the other side has it
    // from another chat.
    const [fp, fq] = [p, q].map((e) => e && F.isForgotten(e, both)), rest = p && q && fp !== fq ? (fp ? q : p) : null, gone = rest ? !rest.chat : Boolean(fp || fq);
    assert.strictEqual(count, gone ? 0 : 1, (gone ? 'forgotten' : 'not forgotten') + ', and there ' + count + ' times: ' + k + ' ' + say);
    if (gone) continue;
    const as = (e) => e && line(e), one = rest || (!p || !q ? p || q : as(p) === as(q) ? p : w && as(w) === as(p) ? q : w && as(w) === as(q) ? p : null);
    if (one) assert.ok(lines.includes(as(one)), 'a row was changed: ' + k + ' ' + say);
  }
  // Within a side, rows keep their order.
  const place = new Map(out.map((e, i) => [typeof e === 'string' ? e : key(e), i]));
  const rowsOnly = out.filter((e) => typeof e !== 'string'); rowsOnly.reduce((t, e) => { assert.ok(e.at >= t, 'not in the order of time: ' + say); return e.at; }, '');
  for (const s of [a, b]) for (let i = 1; i < s.length; i++) { const [p, q] = [s[i - 1], s[i]]; if (typeof p === 'string' || typeof q === 'string' || p.at !== q.at || (ma.has(key(p)) && mb.has(key(p))) !== (ma.has(key(q)) && mb.has(key(q)))) continue; const [u, v] = [place.get(key(p)), place.get(key(q))]; if (u !== undefined && v !== undefined && !(ma.has(key(p)) && mb.has(key(p)))) assert.ok(u < v, 'two rows of one second changed places: ' + say); }
  // Without a list it is the same minus nothing, and the list can be applied before or after.
  assert.strictEqual(F.withoutForgotten(m, both), m, say);
  return lines.length;
}

// ---------------------------------------------------------------- the runs
const proj = (home) => path.join(home, '.claude', 'projects', 'p');
function print(mc) { const out = {}; for (const d of ['archive', 'machine-runs']) for (const f of fs.readdirSync(path.join(mc, 'prompts', d)).sort()) if (fs.statSync(path.join(mc, 'prompts', d, f)).isFile()) out[d + '/' + f] = fs.readFileSync(path.join(mc, 'prompts', d, f), 'utf8'); return out; }
async function live(real, seed) {
  const r = rolls(seed), place = path.join(WORK, 'world-' + seed), worlds = ['real', 'never'].map((w) => ({ home: path.join(place, w), mc: path.join(place, w, 'mc') })), [mine, never] = worlds;
  for (const w of worlds) { fs.mkdirSync(proj(w.home), { recursive: true }); for (const d of ['archive', 'machine-runs']) fs.mkdirSync(path.join(w.mc, 'prompts', d), { recursive: true }); }
  // Families of chats: a chat and its copies. Which ones will be forgotten is known from the start, and those are
  // never on the other computer.
  const families = Array.from({ length: 2 + r.upTo(3) }, (_, n) => ({ n, files: [], forget: n > 0 && r.often(0.6), done: false, frozen: false })); let now = Date.UTC(2026, 11, 1, 8), count = 0, kills = 0, asked = 0;
  const write = (fam, name, text) => { for (const w of fam.forget ? [mine] : worlds) fs.appendFileSync(path.join(proj(w.home), name + '.jsonl'), text); };
  const say = (fam, file) => {
    const at = new Date(now += 1000 + r.upTo(90000)).toISOString(), same = { sessionId: file.name }, words = r.often(0.4) ? r.one(SAID) : (fam.forget ? 'secret ' : 'plain ') + fam.n + ' ' + ++count;
    const lines = [{ type: 'user', uuid: 'u' + ++count, promptId: 'p' + count, timestamp: at, message: { content: words }, ...same }];
    if (r.often(0.85)) lines.push({ type: 'assistant', uuid: 'u' + ++count, timestamp: new Date(now += 500).toISOString(), message: { content: [{ type: 'text', text: (fam.forget ? 'A secret answer ' : 'An answer ') + count }] }, ...same });
    file.lines.push(...lines); write(fam, file.name, lines.map((l) => JSON.stringify(l) + '\n').join(''));
    return { at: at.slice(0, 19), words, answer: lines[1] && lines[1].message.content[0].text };
  };
  for (const fam of families) { const file = { name: 'f' + fam.n + '-' + id(seed, fam.n).slice(0, 6), lines: [] }; fam.files.push(file); }
  // Rows from before 2.0.13, in a file of this computer: an id of the words alone, and no chat.
  const old = families.flatMap((fam) => Array.from({ length: r.upTo(3) }, () => ({ fam, ...say(fam, fam.files[0]) })));
  for (const w of worlds) fs.writeFileSync(path.join(w.mc, 'prompts', 'archive', 'box-2026-12.jsonl'), old.filter((o) => w === mine || !o.fam.forget)
    .map((o) => line({ id: id('claude-code', o.words), at: o.at, machine: 'box', tool: 'claude-code', project: 'p', text: o.words, ...(o.answer ? { answer: o.answer } : {}) }) + '\n').join(''));
  // What is not the collector's own stays as well: another computer's rows, a program's, a line nobody can read.
  const other = [{ id: id('codex', 'yes'), at: '2026-12-01T07:00:00', machine: 'laptop', tool: 'codex', project: 'p', text: 'yes' }, { id: id('claude-code', 'yes'), at: '2026-12-01T06:00:00', machine: 'laptop', tool: 'claude-code', project: 'p', text: 'yes', answer: 'Of the laptop.' }].map((x) => JSON.stringify(x) + '\n').join('') + 'no row at all\n\n' + '{"id":"cut';
  for (const w of worlds) { fs.writeFileSync(path.join(w.mc, 'prompts', 'archive', 'laptop-2026-12.jsonl'), other); fs.writeFileSync(path.join(w.mc, 'prompts', 'machine-runs', 'box.jsonl'), JSON.stringify({ id: id('x'), at: '2026-12-01T07:00:00', text: 'a job' }) + '\n'); }
  const run = async (command = 'archive', die) => {
    for (const w of worlds) {
      const ask = { env: { GODSPEED_HOME: w.home, HOME: w.home, USERPROFILE: w.home }, argv: ['--godspeed', w.mc, command] };
      if (w === mine && die) {
        const before = print(mine.mc), got = await real.ask({ ...ask, die });
        if (got.killed) {
          kills++;
          // Whatever it was doing, every row that is not to be forgotten is still there.
          const after = Object.values(print(mine.mc)).join('\n'), list = F.readForgotten(mine.mc), keys = new Set(after.split('\n').map((l) => { try { const x = JSON.parse(l); return x.id + x.at; } catch (_) { return l; } }));
          for (const [name, text] of Object.entries(before)) for (const l of name.endsWith('.jsonl') ? text.split('\n') : []) { let x; try { x = JSON.parse(l); } catch (_) { assert.ok(keys.has(l), 'seed ' + seed + ': a damaged line was lost'); continue; } assert.ok(keys.has(x.id + x.at) || F.isForgotten(x, list), 'seed ' + seed + ': killed, and this row was lost: ' + l); }
          const lock = path.join(mine.mc, 'prompts', 'archive', '.harvest.lock'); if (fs.existsSync(lock)) fs.utimesSync(lock, new Date(Date.now() - 7.2e6), new Date(Date.now() - 7.2e6));
        } else { assert.strictEqual(got.rc, 0, got.rc + got.out); }
      }
      const got = await real.ask(ask); assert.strictEqual(got.rc, 0, String(got.rc) + got.out); assert.ok(!/NOT FORGOTTEN|already running/.test(got.out), got.out);
    }
  };
  const brought = [];
  const forget = async (fam) => {
    const byChat = r.often(0.7); if (!byChat) await run(); // rows alone say nothing of what is not saved yet, nor that the chat goes on
    const rows = Object.values(print(mine.mc)).join('\n').split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch (_) { return []; } }).filter((x) => x.machine === 'box' && fam.files.some((f) => f.lines.some((l) => l.type === 'user' && l.timestamp.slice(0, 19) === x.at)));
    fam.done = true; asked++;
    const names = [...new Set(rows.map((x) => x.chat).filter(Boolean))];
    if (names.length === 1 && byChat) F.writeForgotten(mine.mc, { chats: names });
    else if (rows.length && !byChat) { F.writeForgotten(mine.mc, { rows: r.often(0.5) ? rows : rows.map((x) => (x.id === id(x.tool, x.text) ? x : x.id)) }); fam.frozen = true; }
    else { fam.done = false; asked--; return; }
    // What an older version would bring back: the rows as it knows them.
    brought.push(...rows.map(({ chat, ...x }) => line(r.often(0.5) ? x : { ...x, id: id(x.tool, x.text, x.at) }) + '\n'));
    const shown = Object.values(print(mine.mc)).join('\n').split('\n').filter((l) => { try { return !F.isForgotten(JSON.parse(l), mine.mc); } catch (_) { return false; } });
    assert.ok(!shown.some((l) => l.includes('secret ' + fam.n + ' ')), 'seed ' + seed + ': a reader would still show a row of it ' + shown.join('\n'));
  };
  for (let step = 8 + r.upTo(10); step > 0; step--) {
    const live = families.filter((f) => !f.frozen), fam = r.one(live);
    if (r.often(0.55)) say(fam, r.one(fam.files));
    else if (r.often(0.35) && fam.files[0].lines.length) {
      // Copied (/branch says so), or resumed into a new file, which nothing says; then it goes on there.
      const from = r.one(fam.files), name = 'f' + fam.n + '-' + id(seed, fam.n, fam.files.length).slice(0, 6), said = r.often(0.5) ? { forkedFrom: { sessionId: from.name, messageUuid: 'x' } } : {};
      const file = { name, lines: from.lines.map((l) => ({ ...l, sessionId: name, ...said })) }; fam.files.push(file); write(fam, name, file.lines.map((l) => JSON.stringify(l) + '\n').join('')); if (r.often(0.7)) say(fam, file);
    } else if (r.often(0.3) && brought.length) { fs.appendFileSync(path.join(mine.mc, 'prompts', 'archive', 'box-2026-12.jsonl'), r.one(brought)); await run(); }
    else if (r.often(0.4)) { const due = families.filter((f) => f.forget && !f.done); if (due.length) await forget(r.one(due)); }
    else if (r.often(0.15)) for (const w of worlds) fs.rmSync(path.join(w.home, '.godspeed', 'prompt-archive-read.json'), { force: true });
    else await run(r.often(0.15) ? r.one(['backfill', 'rescrub', 'obey']) : 'archive', r.often(0.3) ? [1 + r.upTo(3), r.one(['before', 'after', 'write'])] : undefined);
  }
  await run(); for (const fam of families) if (fam.forget && !fam.done) await forget(fam);
  for (const fam of families) if (!fam.frozen && fam.files[0].lines.length) say(fam, r.one(fam.files)); // and every chat goes on
  await run('archive', r.often(0.5) ? [1 + r.upTo(3), r.one(['before', 'after', 'write'])] : undefined); await run();
  if (brought.length) { fs.writeFileSync(path.join(mine.mc, 'prompts', 'archive', 'desk-2026-12.jsonl'), brought.join('')); await run(); assert.strictEqual(fs.readFileSync(path.join(mine.mc, 'prompts', 'archive', 'desk-2026-12.jsonl'), 'utf8'), '', 'seed ' + seed + ': what an older version brought back stayed'); fs.rmSync(path.join(mine.mc, 'prompts', 'archive', 'desk-2026-12.jsonl')); }
  const [a, b] = worlds.map((w) => print(w.mc));
  // A run that was killed while it wrote leaves half a line, of a chat that is kept, and the row itself comes with
  // the next run.
  a['archive/box-2026-12.jsonl'] = a['archive/box-2026-12.jsonl'].split('\n').filter((l) => { try { return !l || JSON.parse(l); } catch (_) { assert.ok(kills && !l.includes('ecret '), 'seed ' + seed + ': ' + l); return false; } }).join('\n');
  assert.ok(!JSON.stringify(a).includes('ecret '), 'seed ' + seed + ': words of a forgotten chat are in the archive ' + JSON.stringify(a, null, 1));
  assert.deepStrictEqual(a, b, 'seed ' + seed + ': the archive is not the one of a computer that never had the chats');
  const end = print(mine.mc); await run(); assert.deepStrictEqual(print(mine.mc), end, 'seed ' + seed + ': one more run changed the archive');
  fs.rmSync(place, { recursive: true, force: true, maxRetries: 5 });
  return { rows: Object.values(a).join('').split('\n').length, kills, asked };
}

(async () => {
  let failed = 0; const began = Date.now(), real = collector();
  const check = async (text, work) => { try { console.log('  ok   ' + text(await work())); } catch (e) { failed++; console.log('  FAIL ' + String(e && e.message || e).slice(0, 4000)); } };
  await check((n) => 'Python and JavaScript take the same rows for forgotten, damaged requests included (' + n + ' forgotten rows in 300 lists)', async () => { let n = 0; for (let s = FIRST; s < FIRST + 300; s++) n += await agree(real, s); assert.ok(n > 1000, 'the lists forget nothing'); return n; });
  await check((n) => '4000 merges of two sides, ' + n + ' rows: the same from both sides, none lost, none changed, none brought back', () => { let n = 0; for (let s = FIRST; s < FIRST + 4000; s++) n += merged(s); return n; });
  await check((t) => WORLDS + ' worlds, ' + t.rows + ' rows, ' + t.asked + ' chats forgotten, ' + t.kills + ' runs killed: the archive is the one of a computer that never had them', async () => { const t = { rows: 0, kills: 0, asked: 0 }; for (let s = FIRST; s < FIRST + WORLDS; s++) { const one = await live(real, s); for (const k in t) t[k] += one[k]; } if (WORLDS >= 20) assert.ok(t.asked > 10 && t.kills > 5, 'too little happened: ' + JSON.stringify(t)); return t; });
  real.end();
  fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5 });
  console.log('\n  ' + (failed ? failed + ' failed' : 'all passed') + ' in ' + Math.round((Date.now() - began) / 1000) + ' s');
  process.exit(failed ? 1 : 0);
})();
