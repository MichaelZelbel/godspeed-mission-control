#!/usr/bin/env node
/* forgotten-chats.cjs - the list of chats the person asked to forget, and how a file of saved chats
 * is merged without losing a row or bringing a forgotten one back.
 *
 * THE LIST. One file per request, prompts/forgotten/<id>.json, written once and never changed:
 *
 *   { version: 1, id, at, by: <computer>, chats: [chat ids], rows: [row ids], times: { <row id>: [times] },
 *     days: [first, last], tools: [...], machines: [...] }
 *
 * It names rows and conversations and holds none of their words. It travels with prompts/ to every
 * computer, and every program that reads or writes saved chats goes by it: mc-prompt-archive (which has
 * the same reading in Python, class Forgotten), the notebook (notebook/core/forgotten-chats.mjs is this
 * file) and prompt-harvest.js. prompts/forgotten/done/ is not part of the list: each computer writes
 * there how far it is.
 *
 * WHY `times`. An id made since 2.0.13 holds the time of its message. One from before is made of the
 * app and the words alone, so a "yes" in one chat and a "yes" in every other chat have the same id. For
 * such a row the list says when it was said, or forgetting one chat would take the "yes" out of others.
 * A list without it still counts: then the id alone decides.
 *
 * THE MERGE. Two computers change the same month file all the time: one appends, one completes an
 * answer, one removes a forgotten chat. Merged line by line, rows that were removed come back, rows that
 * were completed stand there twice, and now and then it is a conflict for the person. So it is merged by
 * rows: all rows of both sides, less the forgotten ones, each once, in the order of their time.
 *
 * This file is installed beside prompt-harvest.js, on computers without the notebook too, and runs with
 * Node.js alone. Git calls it as its merge program for these files (prompt-harvest.js sets that up):
 *   node forgotten-chats.cjs --merge <base> <ours> <theirs>     the result goes into <ours>
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const at19 = (row) => (typeof row.at === 'string' ? row.at : '').slice(0, 19);
const shortId = (...parts) => crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
const words = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s);

/* What is wrong with a request, or null. A damaged one is left out whole: half of it could name less
 * than was asked for, and it must never name more. */
function damage(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'it is not a request';
  if (r.version !== 1) return 'its version is not known here';
  if (!words(r.chats ?? []) || !words(r.rows ?? [])) return 'its chats or rows are not a list of names';
  if (r.times !== undefined && (!r.times || typeof r.times !== 'object' || Array.isArray(r.times) || !Object.values(r.times).every(words))) return 'its times are not a list of times';
  return null;
}

/* One list out of requests: { rows, chats, requests, problems, when }. `when` holds, for each row id, the times
 * the requests name for it, and `alone` when one of them goes by the id without a time. */
function listOf(requests, problems = []) {
  const list = { rows: new Set(), chats: new Set(), requests, problems, when: new Map() };
  for (const r of requests) {
    for (const c of r.chats || []) list.chats.add(c);
    for (const id of r.rows || []) {
      if (!list.rows.has(id)) { list.rows.add(id); list.when.set(id, { alone: false, times: new Set() }); }
      const when = list.when.get(id);
      if (r.times && Object.prototype.hasOwnProperty.call(r.times, id)) for (const t of r.times[id]) when.times.add(t.slice(0, 19));
      else when.alone = true;
    }
  }
  return list;
}

const folderOf = (root) => path.join(root, 'prompts', 'forgotten');
function requestFiles(root) {
  const dir = folderOf(root), out = [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort(); } catch (_) {}
  for (const name of names) {
    try { const s = fs.statSync(path.join(dir, name)); if (s.isFile()) out.push([name, `${name}|${s.ino}|${s.size}|${s.mtimeMs}`]); } catch (_) {}
  }
  return out;
}

/* A request as text, read: { request } or { why }. */
function requestOf(text) {
  let r;
  try { r = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { return { why: 'it is not readable' }; }
  const why = damage(r);
  return why ? { why } : { request: r };
}

const SEEN = new Map();
/* The list of a mission control: { rows: Set, chats: Set, requests: [...], problems: [{file, why}], stamp }.
 * The very same object comes back while no request was added, so a reader can hold on to what it made of
 * it. `stamp` says the same as text. */
function readForgotten(root) {
  const files = requestFiles(root), stamp = files.map((f) => f[1]).join('\n'), key = path.resolve(root), was = SEEN.get(key);
  if (was && was.stamp === stamp) return was;
  const requests = [], problems = [];
  let unread = false;
  for (const [name] of files) {
    let got;
    try { got = requestOf(fs.readFileSync(path.join(folderOf(root), name), 'utf8')); } catch (e) { got = { why: `it could not be opened (${e.code || e.message})` }; unread = true; }
    if (got.request) requests.push(got.request); else problems.push({ file: `prompts/forgotten/${name}`, why: got.why });
  }
  const list = Object.assign(listOf(requests, problems), { stamp: unread ? `${stamp}\n${Date.now()} ${Math.random()}` : stamp });
  if (unread) SEEN.delete(key); else SEEN.set(key, list);
  return list;
}

/* Several lists as one, for a merge in which each side may have requests of its own. */
function joinForgotten(lists) {
  const requests = new Map();
  for (const l of lists) for (const r of l.requests) requests.set(JSON.stringify(r), r);
  return listOf([...requests.values()], lists.flatMap((l) => l.problems));
}

/* Whether this saved row is on the list. `list` is what readForgotten gave, or the folder of the mission
 * control. */
function isForgotten(row, list) {
  if (typeof list === 'string') list = readForgotten(list);
  if (!row || !list || (!list.rows.size && !list.chats.size)) return false;
  if (row.chat && list.chats.has(row.chat)) return true;
  const when = list.when.get(row.id);
  if (when) return when.alone || when.times.has(at19(row));
  // A version older than 2.0.14 on another computer saves a removed row again, under an id of today's kind.
  return typeof row.text === 'string' && typeof row.tool === 'string' && !!row.text && !!list.when.get(shortId(row.tool, row.text))?.times.has(at19(row));
}

/* A line that is no row: one that was cut off while it was written, and now and then what was written behind it
 * later. Each part is still known by its id, and a part that is to be forgotten goes. The line comes back as
 * it is when it has none. */
function withoutParts(line, list) {
  const parts = line.split(/(?=\{"id": ?")/), kept = parts.filter((part) => {
    let row = null;
    try { row = JSON.parse(part); } catch (_) {
      const head = /^\{"id": ?"([^"]+)", ?"at": ?"([^"]*)"/.exec(part), chat = /, ?"chat": ?"([^"]+)"/.exec(part);
      if (head) row = { id: head[1], at: head[2], chat: chat ? chat[1] : undefined };
    }
    return !isForgotten(row, list);
  });
  if (kept.length === parts.length) return line;
  const rest = kept.join('');
  return rest && line.endsWith('\n') && !rest.endsWith('\n') ? rest + '\n' : rest;
}

const thisComputer = () => (process.env.GODSPEED_MACHINE || os.hostname()).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* Writes one request and returns it. `rows` are row ids, or the saved rows themselves, which is better:
 * then a row from before 2.0.13 is told from others with the same words. Every saved row of the chats is
 * added. days, tools, machines and times are taken from the saved rows when they are not given. With `dry` it is
 * only returned: what the list would say. */
function writeForgotten(root, { chats = [], rows = [], id, at, by, days, tools, machines, dry = false } = {}) {
  const given = new Map(), names = new Set(chats);
  for (const r of rows) typeof r === 'string' ? given.set(r, null) : given.set(r.id, [...(given.get(r.id) || []), r]);
  const saved = [];
  for (const name of rowFiles(path.join(root, 'prompts', 'archive'))) {
    for (const e of entries(fs.readFileSync(path.join(root, 'prompts', 'archive', name), 'utf8'))) if (e.row) saved.push(e.row);
  }
  const mine = new Map(), add = (r) => mine.set(r.id, [...(mine.get(r.id) || []), r]);
  for (const r of saved) if (r.chat && names.has(r.chat)) add(r);
  for (const [rowId, them] of given) {
    if (them) { them.forEach(add); continue; }
    if (mine.has(rowId)) continue;
    const same = saved.filter((r) => r.id === rowId), loose = same.filter((r) => !r.chat);
    (loose.length ? loose : same).forEach(add);
    if (!same.length) mine.set(rowId, []);
  }
  if (!names.size && !mine.size) throw new Error('a request to forget needs a chat or saved rows');
  const all = [...mine.values()].flat(), sorted = (v) => [...new Set(v.filter(Boolean))].sort(), times = {};
  for (const [rowId, them] of mine) {
    // An id that holds its time says enough by itself. So does that of a row without words, which are all of that kind.
    const loose = them.filter((r) => r.text !== '' && r.id !== shortId(r.tool || '', r.text || '', at19(r)));
    if (loose.length) times[rowId] = sorted(them.map(at19));
    if (loose.length && !times[rowId].length) delete times[rowId];
  }
  const span = sorted(all.map((r) => at19(r).slice(0, 10)));
  const now = at || new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const request = {
    version: 1, id: id || `${now.replace(/[^0-9]/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}`, at: now, by: by || thisComputer(),
    chats: [...names].sort(), rows: [...mine.keys()].sort(), ...(Object.keys(times).length ? { times } : {}),
    days: days || (span.length ? [span[0], span[span.length - 1]] : []),
    tools: tools || sorted([...all.map((r) => r.tool), ...[...names].map((c) => c.split(':')[0])]), machines: machines || sorted(all.map((r) => r.machine)),
  };
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(request.id)) throw new Error('the id of a request is letters, digits, - and _');
  const why = damage(request);
  if (why) throw new Error(`this request cannot be written: ${why}`);
  if (dry) return request;
  const dir = folderOf(root), file = path.join(dir, `${request.id}.json`), tmp = path.join(dir, `.${request.id}.tmp`);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file)) throw new Error(`the request ${request.id} is there already, and a request is never changed`);
  fs.writeFileSync(tmp, JSON.stringify(request, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return request;
}

// ------------------------------------------------------------------ the merge

/* The files that hold saved rows, as paths inside a mission control. */
const isRowFile = (name) => /^prompts\/(?:archive|machine-runs)\/[^/]+\.jsonl$/.test(String(name).replace(/\\/g, '/'));
function rowFiles(dir) { try { return fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl') && !n.startsWith('.')).sort(); } catch (_) { return []; } }

/* The lines of a file: { line, row, key, time }. A line that is no row is known by its text, and goes with
 * the row above it. */
function entries(text, list) {
  const out = [], read = (line) => { try { return JSON.parse(line); } catch (_) { return null; } };
  let time = '';
  for (let line of String(text || '').split('\n')) {
    line = line.replace(/\r$/, '');
    let row = read(line);
    if (!row && list && line) row = read(line = withoutParts(line, list));
    if (!line.trim()) continue;
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) row = null;
    if (row && at19(row)) time = at19(row);
    out.push({ line, row, time, key: row ? `${row.id} ${at19(row)}` : line });
  }
  return out;
}

const removals = (v) => (typeof v === 'string' ? (v.match(/removed\b[^\]]*\]/g) || []).length : 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/* Which of two versions of a field stays when both sides changed it: the one in which more was taken out (a
 * name, a key), then the longer one (an answer that was completed), and never by which side it is from. */
function better(a, b) {
  if (a === undefined || b === undefined) return a === undefined ? b : a;
  const x = JSON.stringify(a), y = JSON.stringify(b);
  return (removals(a) - removals(b) || x.length - y.length || (x < y ? -1 : 1)) >= 0 ? a : b;
}
/* One row out of two versions of it. */
function oneRow(was, a, b) {
  if (a.line === b.line || !a.row || !b.row) return a;
  if (was && was.row) { if (same(was.row, a.row)) return b; if (same(was.row, b.row)) return a; }
  const first = a.line.length - b.line.length || (a.line < b.line ? -1 : 1), [x, y] = first >= 0 ? [a, b] : [b, a], row = {};
  for (const f of new Set([...Object.keys(x.row), ...Object.keys(y.row)])) {
    const old = was && was.row ? was.row[f] : undefined, p = x.row[f], q = y.row[f];
    const v = same(p, q) ? p : was && was.row && same(old, p) ? q : was && was.row && same(old, q) ? p : better(p, q);
    if (v !== undefined) row[f] = v;
  }
  return { ...x, row, line: same(row, x.row) ? x.line : pythonJson(row) };
}
/* As the collector writes it, so a row looks the same whoever wrote it. */
function pythonJson(v) {
  if (Array.isArray(v)) return `[${v.map(pythonJson).join(', ')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${pythonJson(x)}`).join(', ')}}`;
  return JSON.stringify(v);
}

function keyed(text, list) {
  const map = new Map();
  for (const e of entries(text, list)) map.set(e.key, map.has(e.key) ? { ...oneRow(null, map.get(e.key), e), time: map.get(e.key).time } : e);
  return map;
}

/* The merged text of a file of rows. base is what both sides had ('' when that is not known). */
function mergeRows(base, ours, theirs, list = null) {
  const was = keyed(base, list), a = keyed(ours, list), b = keyed(theirs, list), rows = new Map(), gone = (e) => !!(e.row && list && isForgotten(e.row, list));
  for (const [side, other] of [[a, b], [b, a]]) {
    for (const [key, e] of side) {
      if (rows.has(key)) continue;
      const o = other.get(key);
      if (o && gone(e) !== gone(o)) {
        // One side knows that it is of a forgotten chat. It stays only if the other knows it from another chat,
        // in which the same was said in the same second.
        const stays = gone(e) ? o : e;
        if (stays.row && stays.row.chat) rows.set(key, stays);
        continue;
      }
      const one = o ? { ...oneRow(was.get(key), e, o), time: e.time < o.time ? e.time : o.time } : e;
      if (!gone(one)) rows.set(key, one);
    }
  }
  // Rows of one second keep the order they had. Where the sides have them in another order, the side that changed
  // it is followed. Between two rows that both sides have, what only one side has comes as a block, and which
  // block is first does not depend on whose side it is.
  const shared = (map) => [...map.keys()].filter((k) => a.has(k) && b.has(k)), [inA, inB, before] = [a, b, was].map((m) => shared(m).join('\n'));
  const [lead, next] = inA !== inB && (inA === before || (inB !== before && inB < inA)) ? [b, a] : [a, b];
  const blocks = (map, other) => { const out = new Map([['', []]]); let after = ''; for (const k of map.keys()) { if (other.has(k)) out.set(after = k, []); else out.get(after).push(k); } return out; };
  const order = [], mine = blocks(lead, next), others = blocks(next, lead);
  for (const [after, block] of mine) {
    if (after) order.push(after);
    order.push(...[block, others.get(after)].filter((x) => x.length).sort((x, y) => (x[0] < y[0] ? -1 : 1)).flat());
  }
  const out = order.filter((k) => rows.has(k)).map((k) => rows.get(k)).map((e, i) => [e, i]);
  out.sort((x, y) => (x[0].time < y[0].time ? -1 : x[0].time > y[0].time ? 1 : x[1] - y[1]));
  return out.map(([e]) => e.line + '\n').join('');
}

/* The text of a file of rows without those that are to be forgotten. */
function withoutForgotten(text, list) {
  if (!list.rows.size && !list.chats.size) return text;
  return (String(text).match(/[^\n]*\n|[^\n]+$/g) || []).map((line) => {
    let row;
    try { row = JSON.parse(line); } catch (_) { return withoutParts(line, list); }
    return isForgotten(row, list) ? '' : line;
  }).join('');
}

module.exports = { readForgotten, isForgotten, writeForgotten, withoutForgotten, joinForgotten, forgottenIn: (texts) => listOf(texts.map(requestOf).map((g) => g.request).filter(Boolean)), isRowFile, mergeRows };

if (require.main === module) {
  const [what, base, ours, theirs] = process.argv.slice(2);
  if (what !== '--merge' || !theirs) { process.stderr.write('usage: node forgotten-chats.cjs --merge <base> <ours> <theirs>\n'); process.exit(2); }
  const read = (f) => fs.readFileSync(f, 'utf8');
  fs.writeFileSync(ours, mergeRows(read(base), read(ours), read(theirs), readForgotten(process.cwd())));
}
