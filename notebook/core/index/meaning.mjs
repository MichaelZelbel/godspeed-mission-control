import fs from 'node:fs';
import path from 'node:path';
import {hash} from '../records/store.mjs';
import {QueryService} from '../query.mjs';
import {visibleRowsOf} from '../visibility.mjs';
import {UNSEARCHED} from './search.mjs';
import {MeaningWorker} from './meaning-worker-client.mjs';
import {PAST_CHATS,PAST_CHAT_PREFIX,CHATS_FTS,meaningText} from './past-chats.mjs';

// Search by meaning, as an optional plug. Any service that answers the
// OpenAI-style POST <address>/embeddings works: OpenRouter, OpenAI, a local
// Ollama, any cloud service. The model never runs inside the notebook. The
// vectors are a derived part of the search index (search.sqlite), rebuilt from
// the notes whenever the model changes, so they never hold anything the
// notebook does not. Without a connection, search stays word-only and says so.

// What is embedded: the things a person asks about. The owner's past chats
// (past-chats.mjs) are embedded too, as items of their own; they are no records,
// so no record visibility applies to them.
export const MEANING_TYPES = new Set(['notes', 'contacts', 'moments', 'entities', 'claims', 'collection_items', 'media_analysis', 'note_chunks', 'contact_topics']);
const CHUNK = 1500, OVERLAP = 200, MAX_CHUNKS = 40, BATCH = 64;
// What a round knows of a document: what it is, whether it has vectors (MADE),
// and whether these are missing or older than its text (WAITS). Mission
// Control's own files are covered too, never the verbatim prompt archive or the
// assistant's state as whole files: the archive's exchanges come one by one, as
// past chats.
const RECORD = 1, FILE = 2, CHAT = 4, MADE = 8, WAITS = 16;
const APART = /^(prompts|assistant-state)\//i;
function markOf(doc, made) {
  const kind = !doc ? 0 : MEANING_TYPES.has(doc.type) ? RECORD : doc.type === PAST_CHATS ? CHAT : doc.type === 'workspace_file' && !APART.test(doc.id) ? FILE : 0;
  return kind | (made === undefined ? 0 : MADE) | (kind && made !== doc.digest ? WAITS : 0);
}
// Among the names of changed rows: any row may have changed.
const ALL = '*';
// The records that decide what may be sent: every kind but the bookkeeping no
// visibility rule reads, so a kind of a later version counts too. Whether
// sensitive things are hidden, and a correction that hides a moment, are filed
// under bookkeeping and count.
export const decides = type => !UNSEARCHED.has(type) || type === 'mcp_preferences' || type === 'event_corrections';
function sameDeciders(before, after) {
  let more = 0;
  for (const [key, record] of after) {
    if (!decides(record.type)) continue;
    const old = before.get(key); more++;
    if (old !== record && old?._hash !== record._hash) return false;
  }
  for (const record of before.values()) if (decides(record.type)) more--;
  return more === 0;
}

export function embeddingConfig(state) {
  const file = path.join(state, 'embeddings.json');
  let saved = null; try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const env = process.env.GODSPEED_EMBEDDINGS_URL ? {url: process.env.GODSPEED_EMBEDDINGS_URL, key: process.env.GODSPEED_EMBEDDINGS_KEY || '', model: process.env.GODSPEED_EMBEDDINGS_MODEL, dimensions: Number(process.env.GODSPEED_EMBEDDINGS_DIMENSIONS) || null} : null;
  const config = saved || env;
  return config?.url && config?.model ? config : null;
}
export function saveEmbeddingConfig(state, config) {
  const file = path.join(state, 'embeddings.json');
  if (!config) { fs.rmSync(file, {force: true}); return; }
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config), {mode: 0o600}); fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}
// The address of the embeddings endpoint, whether the owner gave the base
// ("https://openrouter.ai/api/v1") or the full path.
export function embeddingsUrl(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost', '::1'].includes(u.hostname) && !/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(u.hostname) && !u.hostname.endsWith('.internal')) throw new Error('Use an https address, or a service on this computer or network');
  return u.pathname.replace(/\/+$/, '').endsWith('/embeddings') ? u.href : u.href.replace(/\/+$/, '') + '/embeddings';
}
// One call to the service: a list of texts in, a list of unit-length vectors out.
export function embedder(config, {fetchImpl = fetch} = {}) {
  const url = embeddingsUrl(config.url);
  return async (texts, {signal} = {}) => {
    const response = await fetchImpl(url, {method: 'POST', headers: {'Content-Type': 'application/json', ...(config.key ? {Authorization: 'Bearer ' + config.key} : {})},
      body: JSON.stringify({model: config.model, input: texts, ...(config.dimensions ? {dimensions: config.dimensions} : {})}), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000)});
    if (!response.ok) { let reason = ''; try { const body = await response.json(); reason = String(body?.error?.message || body?.message || '').slice(0, 200); } catch {} throw Object.assign(new Error('The embeddings service answered ' + response.status + (reason ? ': ' + reason : '')), {upstreamStatus: response.status}); }
    const body = await response.json(), data = Array.isArray(body?.data) ? [...body.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : null;
    if (!data || data.length !== texts.length || data.some(d => !Array.isArray(d.embedding) || !d.embedding.length)) throw new Error('The embeddings service gave no vector for every text');
    return {vectors: data.map(d => unit(Float32Array.from(d.embedding))), tokens: body.usage?.total_tokens || body.usage?.prompt_tokens || null};
  };
}
function unit(v) { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n; return v; }

// A document's text as passages: about 1,500 characters each, overlapping a
// little, cut at paragraph or sentence ends where there is one.
export function passages(title, body) {
  const text = String(body || '').replace(/\r\n?/g, '\n').trim(), head = String(title || '').trim();
  if (!text) return head ? [head] : [];
  const out = [];
  for (let start = 0; start < text.length && out.length < MAX_CHUNKS;) {
    let end = Math.min(text.length, start + CHUNK);
    if (end < text.length) { const cut = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('. ', end)); if (cut > start + CHUNK / 2) end = cut + 1; }
    out.push((head ? head + '\n' : '') + text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - OVERLAP, start + 1);
  }
  return out;
}

// The space a vector lives in: the model, the size it was asked for and the
// service that made it. Vectors of one space cannot be compared with another's.
// Until 6 October 2026 the model's name alone stood for all three, so the same
// model at another size kept every old vector (see MeaningIndex).
export function vectorSpace(config){
  if(!config)return null;let url=config.url;try{url=embeddingsUrl(config.url);}catch{}
  return [config.model,config.dimensions||'',url].join(' | ');
}
// The vectors, in the search index's own SQLite file. Small on purpose: one
// place to swap the store if another is ever wanted (none is built now).
// The model column holds the vector space (vectorSpace).
export class VectorStore {
  constructor(db) {
    this.db = db;
    // vectors_digests answers digests() from the index alone: without it every
    // round walked every stored vector, 34,000 rows of 6 KB on the developer's
    // laptop, to read 9,000 digests (7 October 2026).
    db.exec(`CREATE TABLE IF NOT EXISTS vectors (uid TEXT NOT NULL, chunk INTEGER NOT NULL, model TEXT NOT NULL, digest TEXT NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (uid, chunk));
      CREATE INDEX IF NOT EXISTS vectors_model ON vectors(model);
      CREATE INDEX IF NOT EXISTS vectors_digests ON vectors(model, uid, digest) WHERE chunk=0;
      CREATE INDEX IF NOT EXISTS vectors_model_uids ON vectors(model, uid);`);
    this.cache = null;
  }
  // uid -> digest the stored vectors were made from, for one model.
  digests(model) { const found = new Map(); for (const r of this.db.prepare('SELECT uid, digest FROM vectors WHERE model=? AND chunk=0').iterate(model)) found.set(r.uid, r.digest); return found; }
  // How many numbers each stored vector of the space has (0 when none is stored).
  size(model) { const row = this.db.prepare('SELECT length(vec) AS bytes FROM vectors WHERE model=? LIMIT 1').get(model); return row ? row.bytes / 4 : 0; }
  clear(model) { if (this.db.prepare('DELETE FROM vectors WHERE model=?').run(model).changes) this.cache = null; this.changed?.add(ALL); this.worker?.notify({kind: 'clear', space: model}); this.afterWrite?.(); }
  put(uid, digest, model, vectors) {
    const size = this.size(model);
    if (vectors.some(v => v.length !== (size || vectors[0].length))) throw new Error('Vectors of different sizes cannot be kept together');
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM vectors WHERE uid=?').run(uid);
      const insert = this.db.prepare('INSERT INTO vectors VALUES(?,?,?,?,?)');
      vectors.forEach((v, i) => insert.run(uid, i, model, digest, Buffer.from(v.buffer, v.byteOffset, v.byteLength)));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    this.cache = null; this.changed?.add(uid);
    this.worker?.notify({kind: 'put', uid, space: model, vectors}); this.afterWrite?.();
  }
  remove(uids) { if (!uids.length) return; const del = this.db.prepare('DELETE FROM vectors WHERE uid=?'); this.db.exec('BEGIN'); try { for (const uid of uids) del.run(uid); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; } this.cache = null; for (const uid of uids) this.changed?.add(uid); this.worker?.notify({kind: 'remove', uids}); this.afterWrite?.(); }
  dropOtherModels(model) { const n = this.db.prepare('DELETE FROM vectors WHERE model<>?').run(model).changes; if (n) this.cache = null; this.changed?.add(ALL); this.worker?.notify({kind: 'keep', space: model}); this.afterWrite?.(); return n; }
  count(model) { return this.db.prepare('SELECT COUNT(DISTINCT uid) n, COUNT(*) c FROM vectors WHERE model=?').get(model); }
  // Every vector of the model in one block of memory, read once and kept
  // until something changes: a scan of 30,000 is a fraction of a second.
  load(model) {
    if (this.cache?.model === model) return this.cache;
    // Only vectors of one size go into the block: a stray one of another size
    // made it fail with "Invalid typed array length".
    const all = this.db.prepare('SELECT uid, vec FROM vectors WHERE model=?').all(model), dim = all[0] ? all[0].vec.byteLength / 4 : 0, rows = all.filter(r => r.vec.byteLength === dim * 4);
    const matrix = new Float32Array(rows.length * dim), uids = new Array(rows.length);
    rows.forEach((r, i) => { matrix.set(new Float32Array(r.vec.buffer, r.vec.byteOffset, dim), i * dim); uids[i] = r.uid; });
    return this.cache = {model, dim, matrix, uids};
  }
  // The documents whose passages are nearest to the query, best passage per document.
  search(model, query, {limit = 50, uids = null, skip = null} = {}) {
    const {dim, matrix, uids: owners} = this.load(model);
    if (!dim || query.length !== dim) return [];
    const best = new Map();
    for (let i = 0; i < owners.length; i++) {
      if (uids && !uids.has(owners[i]) || skip && owners[i].startsWith(skip)) continue;
      let s = 0; const o = i * dim; for (let d = 0; d < dim; d++) s += matrix[o + d] * query[d];
      if (!(best.get(owners[i]) >= s)) best.set(owners[i], s);
    }
    return [...best].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([uid, similarity]) => ({uid, similarity}));
  }
}

// Keeps the vectors level with the notebook, in the background, a batch at a
// time. Started by the server when a service is connected; a failure is
// remembered and shown, and retried later, never thrown at a reader.
export class MeaningIndex {
  constructor(index, {config, embed = config ? embedder(config) : null} = {}) {
    this.index = index; this.config = config; this.embed = embed; this.vectors = new VectorStore(index.db); this.space = vectorSpace(config);
    this.worker = new MeaningWorker(index.file); this.vectors.worker = this.worker;
    (index.meaningWorkers ||= new Set()).add(this.worker);
    this.abort = new AbortController(); this.closed = false;
    // The rows of the index changed since the last round.
    this.changed = this.vectors.changed = new Set(); this.vectors.afterWrite = () => index.scheduleSpaceBack?.(); if (embed) index.listeners.add(this.changed);
    this.status = {configured: !!config, model: config?.model || null, dimensions: config?.dimensions || null, indexed: 0, pending: 0, last_error: null, last_run: null};
    // Another model, size or service: what was embedded before cannot be compared, and is made again.
    if (config) this.vectors.dropOtherModels(this.space);
    this.queryCache = new Map();
    // Preparing the cache is background work, including after a restart.
    // HTTP readiness and the first word matches never wait for this promise.
    if (embed) void this.worker.request({kind: 'warm', space: this.space}).catch(error => {if (!this.closed) this.status.last_error = error.message;});
  }
  get ready() { return !!this.embed; }
  // The records whose text may go to the embeddings service: what may reach
  // a model (visibleRows), worked out again only when a record that decides
  // about it changed: a run receipt, written every few minutes, is none.
  // Until 7 October 2026 every record the word index holds was sent, notes
  // hidden from assistants, sensitive ones and private facts included. Word
  // search, which stays on this machine, still holds them all.
  shared() {
    const store = this.index.store; store.scan();
    if (this.sharedFor === store.records) return this.sharedUids;
    if (!this.sharedFor || !sameDeciders(this.sharedFor, store.records)) this.sharedUids = new Set(Object.values(visibleRowsOf(new QueryService(store), [...MEANING_TYPES])).flatMap(rows => rows.map(r => r.uid)));
    this.sharedFor = store.records; return this.sharedUids;
  }
  // The marks (markOf) of every document and vector of the index, level with
  // the file. It is read whole once, and again only when another program wrote
  // to it, which SQLite's data_version tells; what this program changed is read
  // row by row. Held in memory only and for one model and service, so a new
  // start, an index built again and a changed setting read everything.
  // Until 28 December 2026 every round read every document and every digest,
  // twice, also when nothing had changed: gigabytes of memory an hour, and
  // about a second every 20 in which no page was answered. (Until 7 October
  // 2026 it read every text too: text(doc) reads one when it is embedded.)
  look() {
    const db = this.index.db, {data_version: version} = db.prepare('PRAGMA data_version').get();
    // After a large import one read of everything costs less than thousands of single ones.
    if (!this.marks || version !== this.version || this.changed.has(ALL) || this.changed.size * 4 > this.marks.size) {
      const marks = new Map(), made = this.vectors.digests(this.space);
      for (const doc of db.prepare('SELECT uid, type, id, digest FROM docs').iterate()) { const mark = markOf(doc, made.get(doc.uid)); if (mark) marks.set(doc.uid, mark); made.delete(doc.uid); }
      for (const uid of made.keys()) marks.set(uid, MADE);
      this.marks = marks; this.version = version; this.changed.clear(); return marks;
    }
    if (!this.changed.size) return this.marks;
    const find = db.prepare('SELECT type, id, digest FROM docs WHERE uid=?'), made = db.prepare('SELECT digest FROM vectors WHERE model=? AND uid=? AND chunk=0');
    for (const uid of this.changed) {
      const mark = markOf(find.get(uid), made.get(this.space, uid)?.digest);
      if (mark) this.marks.set(uid, mark); else this.marks.delete(uid);
      this.changed.delete(uid);
    }
    return this.marks;
  }
  text(doc) {
    const text = this.index.db.prepare(`SELECT title, body FROM ${doc.type === PAST_CHATS ? CHATS_FTS : 'docs_fts'} WHERE rowid=?`).get(doc.rowid) || {};
    if (doc.type !== PAST_CHATS || !text.body) return text;
    const row = this.index.db.prepare('SELECT question_length FROM chat_rows WHERE uid=?').get(doc.uid);
    return {title: text.title, body: meaningText(text.body, row?.question_length)};
  }
  // The documents without vectors of their present text (how many, and the first
  // `limit` of them), and the vectors whose document is gone or may not be sent.
  // The store is asked first: what it finds changed reaches the index with it.
  pending(limit) {
    const shared = this.shared(), fresh = [], chats = [], stale = []; let total = 0, waiting = 0;
    this.look().forEach((mark, uid) => {
      if (mark & RECORD ? !shared.has(uid) : !(mark & (FILE | CHAT))) { if (mark & MADE) stale.push(uid); return; }
      total++; if (!(mark & WAITS)) return;
      waiting++; const list = mark & CHAT ? chats : fresh; if (list.length < limit) list.push(uid);
    });
    // A new note is embedded before the backlog of past chats a first connection brings.
    return {todo: [...fresh, ...chats].slice(0, limit), stale, total, waiting};
  }
  // One round: remove vectors of documents gone, embed up to `budget` passages.
  async step({budget = 512, signal} = {}) {
    if (!this.embed || this.running || this.closed) return 0;
    this.running = true;
    try {
      const {todo, stale} = this.pending(budget), find = this.index.db.prepare('SELECT rowid, uid, type, digest FROM docs WHERE uid=?');
      this.vectors.remove(stale);
      let used = 0, done = 0;
      for (let i = 0; i < todo.length && used < budget;) {
        // Asked again for every batch: what was hidden while the service answered is not sent.
        const batch = [], owners = [], shared = this.shared();
        for (; i < todo.length && batch.length < BATCH && used < budget; i++) {
          // As it is now: it may have changed while the service answered.
          const doc = find.get(todo[i]); if (!doc || MEANING_TYPES.has(doc.type) && !shared.has(doc.uid)) continue;
          const {title, body} = this.text(doc), parts = passages(title, body);
          // Without text it waits for nothing until it changes.
          if (!parts.length) { this.marks.set(doc.uid, this.marks.get(doc.uid) & ~WAITS); continue; }
          owners.push({doc, from: batch.length, count: parts.length}); batch.push(...parts); used += parts.length;
        }
        if (!batch.length) continue;
        const {vectors} = await this.embed(batch, {signal: signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal});
        if (this.closed) return 0;
        this.checkSize(vectors);
        for (const o of owners) { this.vectors.put(o.doc.uid, o.doc.digest, this.space, vectors.slice(o.from, o.from + o.count)); done++; }
      }
      const {total, waiting} = this.pending(0);
      Object.assign(this.status, {indexed: total - waiting, pending: waiting, last_error: null, last_run: new Date().toISOString()});
      return done;
    } catch (error) {
      Object.assign(this.status, {last_error: error.message, last_run: new Date().toISOString()});
      throw error;
    } finally { this.running = false; }
  }
  // A service that answers at another size than asked is refused; one whose
  // size changed although none was asked has its old vectors made again.
  checkSize(vectors) {
    const asked = this.config.dimensions, stored = this.vectors.size(this.space), wrong = vectors.find(v => v.length !== (asked || stored || vectors[0].length));
    if (!wrong) return;
    if (asked) throw new Error('The embeddings service answered with ' + wrong.length + ' numbers per text; the setting asks for ' + asked + '. Change the setting or the service.');
    this.vectors.clear(this.space); this.queryCache.clear();
    throw new Error('The embeddings service changed the size of its answers; meaning search is being built again');
  }
  async queryVector(text, {signal} = {}) {
    const key = hash(this.space + '\0' + text);
    if (this.queryCache.has(key)) return this.queryCache.get(key);
    const {vectors} = await this.embed([text], {signal: signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal});
    if (this.closed) throw new Error('Meaning search has closed');
    if (this.queryCache.size > 200) this.queryCache.delete(this.queryCache.keys().next().value);
    this.queryCache.set(key, vectors[0]);
    return vectors[0];
  }
  async search(text, {limit = 50, types = null, signal} = {}) {
    if (!this.embed || !String(text || '').trim()) return [];
    const vector = await this.queryVector(String(text).slice(0, 2000), {signal});
    this.checkSize([vector]);
    // Past chats are found only when their type is asked for.
    return this.worker.search(this.space, vector, types?.length ? {limit, types, signal} : {limit, skip: PAST_CHAT_PREFIX, signal});
  }
  close() {this.closed = true; this.abort.abort(); this.index.listeners.delete(this.changed); this.index.meaningWorkers?.delete(this.worker); return this.worker.close();}
}

// Word and meaning results as one list: reciprocal rank fusion, so a note
// near the top of either list rises, and one on both rises most.
export function mergeRanked(words, meanings, {limit = 50} = {}) {
  // Close meaning matches take turns with the word matches: word, meaning, word, meaning.
  // A score that adds both lists up let every document holding one of the words outrank the
  // best match by meaning, so "knee doctor" put "Orthopäde Termin" twelfth (6 October 2026).
  // A meaning match is close when it is near the best one; the rest follow the word matches.
  // When no document held every word (loose matches), meaning goes first.
  const top = meanings[0]?.similarity ?? 0, floor = Math.max(0.3, top * 0.8);
  const close = meanings.filter(m => (m.similarity ?? 0) >= floor), weak = meanings.filter(m => (m.similarity ?? 0) < floor);
  const out = [], seen = new Map();
  const add = (r, how) => {
    const old = seen.get(r.uid);
    if (old) { if (old.matched !== how) old.matched = 'words and meaning'; if (r.similarity !== undefined) old.similarity = r.similarity; return; }
    const row = {...r, matched: how}; seen.set(r.uid, row); out.push(row);
  };
  const wordsFirst = words.length > 0 && !words[0].loose;
  for (let i = 0; i < Math.max(words.length, close.length); i++) {
    const pair = wordsFirst ? [[words[i], 'words'], [close[i], 'meaning']] : [[close[i], 'meaning'], [words[i], 'words']];
    for (const [r, how] of pair) if (r) add(r, how);
  }
  for (const r of weak) add(r, 'meaning');
  // Every word match is also listed under meaning when the meaning list holds it.
  for (const r of meanings) if (seen.has(r.uid)) { const row = seen.get(r.uid); if (row.matched === 'words') { row.matched = 'words and meaning'; row.similarity = r.similarity; } }
  return out.slice(0, limit);
}
