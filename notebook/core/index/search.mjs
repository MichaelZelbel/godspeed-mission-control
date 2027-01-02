import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {durableRoots,durableFiles,shared,recordsFolder,devicePrivate} from '../file-policy.mjs';
import {hash,decode,encode,readWithIdentity,identityNow,unchangedFile,sameFile} from '../records/store.mjs';
import {candidate} from '../records/layout.mjs';
import {mergeRanked} from './meaning.mjs';
import {MeaningWorker} from './meaning-worker-client.mjs';
import {STOPWORDS} from './stopwords.mjs';
import {readForgotten,isForgotten,withoutForgotten,isRowFile} from '../forgotten-chats.mjs';
import {PAST_CHATS,CHATS_FTS,ARCHIVE,isPastChat,archiveFile,chatsOf,textTables} from './past-chats.mjs';

export const isUnreadable = error => error?.code === 'EACCES' || error?.code === 'EPERM';

// The search index: one SQLite file beside the notebook, rebuilt from the
// notebook whenever it is missing or of an older form, so it never holds
// anything the files do not. Words are found with SQLite's full-text search
// (FTS5, BM25 ranking): every word of a query is looked for on its own, in
// any order, ignoring case and accents ("orthopade" finds "Orthopäde"), and
// a word may be the start of a longer one ("ortho" finds it too). A query
// whose words appear nowhere as words is looked for inside words as well, so
// "termin" still finds "Arzttermin".
const FORMAT = '2';
// How long the pass over the files may hold the server's thread before it answers in between, and how many
// identities it writes down in one step (#1734).
const HOLD_MS = 20, KEEP_ROWS = 1000;
// How often a long pass writes down what it has read so far.
const KEEP_EVERY_MS = 5000;
// Giving space back (issue 1719). Rows replaced or removed leave empty pages
// inside the file, and the write-ahead log keeps the size of its largest write.
// `auto_vacuum=INCREMENTAL` lets the server hand pages back in small steps; an
// index made without it needs one VACUUM, tried at a start when a lot of its
// file is empty, the disk has room for a second copy, and this is the server's
// own index. Anything that goes wrong skips the step: it is tried again at a
// later start and never stops the notebook from starting.
export const SPACE = {
  minBytes: 128 * 1024 * 1024,   // the one-time VACUUM only for at least this much empty space ...
  minShare: 0.3,                 // ... that is at least this share of the file
  maxLiveBytes: 2 * 1024 * 1024 * 1024, // the one-time VACUUM only when at most this much is really in the index: its time follows that, not the file's size
  trialLiveBytes: 512 * 1024 * 1024,   // the same, in the start that follows an update: that start must answer /health within 120 s or the update is put back
  reserveBytes: 16 * 1024 * 1024,// empty pages kept for rows about to be written; the steps give back only what is above this
  stepPages: 512,                // pages given back per step (2 MiB at 4 KiB pages)
  pauseMs: 25,                   // between two steps, so the thread answers in between
  walLimitBytes: 64 * 1024 * 1024,
  delayMs: 5000,                 // after a write, before the steps begin
};
// Bookkeeping nobody searches for: earlier versions of records, receipts,
// schedules, settings. Their words would only push the notes and people
// they belong to further down.
export const UNSEARCHED = new Set(['record_history','jobs','job_receipts','command_receipts','work_tool_receipts','import_mappings','settings','connector_status','embeddings','review_queue_bulk_jobs','note_ai_jobs','gdrive_imports','approvals','mcp_api_tokens','mcp_preferences','notification_preferences','user_roles','github_sync_log','event_corrections','supervisor_state','reminder_record']);
const SKIPPED_KEYS = new Set(['id','uid','type','format','revision','device','user_id','references','metadata','embedding','embeddings','structured_fields','_hash','share_token','token','request_hash']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The words of a record a person would search for: every text it holds,
// not its field names, identifiers, dates or bookkeeping.
export function searchText(record) {
  const parts = [];
  const visit = (value, depth) => {
    if (depth > 6 || value == null) return;
    if (typeof value === 'string') { if (value.trim() && !UUID.test(value)) parts.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    if (typeof value === 'object') for (const [key, next] of Object.entries(value)) { if (depth === 0 && (SKIPPED_KEYS.has(key) || /(_id|_uid|_at|_hash|_ids)$/.test(key))) continue; visit(next, depth + 1); }
  };
  visit(record, 0);
  return parts.join('\n');
}
export const SEARCH_ONLY_ROOTS = ['archives', 'brief', 'investigations', 'reviews', 'watch', 'video', 'routines'];
// The run logs of a routine are never searched, in whichever root they lie (a durable root such as
// routines/remember-what-you-said is read with `shared`, which does not know them).
// Nor is the list of chats to be forgotten, which holds ids only.
export const notRunLog = relative => !/^(routines\/[^/]+\/runs|prompts\/forgotten)(\/|$)/.test(relative);
export const searchOnly = relative => !relative.split('/').some(p => p.startsWith('.') || p === 'node_modules') && !/^routines\/(memory-bench|[^/]+\/runs)(\/|$)/.test(relative) && !devicePrivate(relative);
export function documentOf(record) {
  if (!record?.uid || !record.type || record.removed_at || UNSEARCHED.has(record.type)) return null;
  const title = record.title || record.name || (record.attribute ? record.attribute + ': ' + (record.value ?? '') : null) || record.id;
  return [record.uid, record.type, record.id, String(title), searchText(record), record._hash || hash(encode(record))];
}
// The words of a query, as FTS5 reads them: each one quoted, so a word like
// "and", "near" or a stray quote is just a word.
export function queryWords(query) {
  return [...String(query || '').normalize('NFC').matchAll(/[\p{L}\p{N}]+/gu)].map(m => m[0]).slice(0, 16);
}
// The terms of a query: what is separated by spaces. A term of several words
// ("excluded-marker", "v2.18", "jean-luc") is those words in that order.
// An English possessive or contraction is its word: "wife's" is "wife",
// "What's" is "What". Until 8 October 2026 "wife's" became the phrase
// "wife s", which almost nothing contains.
const CLITIC = /['’´`](s|re|ve|ll|d|m|t)?$/i;
export function queryTerms(query) {
  return String(query || '').split(/\s+/).map(term => term.replace(/[?!.,;:)\]}"”]+$/u, '').replace(CLITIC, '')).map(queryWords).filter(words => words.length).slice(0, 12);
}
function searchTerms(query) {
  const all = queryTerms(query), meaningful = all.filter(t => t.length > 1 || !STOPWORDS.has(t[0].toLowerCase()));
  return meaningful.length ? meaningful : all;
}
// The types a search covers, as SQL on the docs table `d`. Past chats are found
// only when their type is asked for (past-chats.mjs): a search without types
// lists every other kind, as before they were indexed. Their text is in a
// full-text table of its own (textTables), so a search that does not ask for
// them never reads it, and they do not change how anything else ranks.
export function typeClause(types) {
  return types?.length ? {sql: ' AND d.type IN (' + types.map(() => '?').join(',') + ')', args: types} : {sql: ' AND d.type <> ?', args: [PAST_CHATS]};
}

export class SearchIndex {
  constructor(store, { background = false, space = {}, diskFree = null, diskSpeed = null, diskProbe = {}, keepEvery = KEEP_EVERY_MS } = {}) {
    this.keepEvery = keepEvery;
    this.space = { ...SPACE, ...space }; this.diskFree = diskFree; this.diskSpeed = diskSpeed; this.diskProbe = diskProbe;
    this.store = store; this.file = path.join(store.state, 'search.sqlite'); this.background = background;
    // How long the rows of a missing archive file are kept (chatPass).
    this.chatGrace = 60 * 1000;
    // Sets that hear the uid of every row written or dropped here (meaning.mjs).
    this.listeners = new Set();
    const open = () => {
      const isNew = !fs.existsSync(this.file) || fs.statSync(this.file).size === 0;
      this.db = new DatabaseSync(this.file);
      // Only a file without a table yet takes this setting; every other index gets it through spaceBackOnce.
      if (isNew) this.db.exec('PRAGMA auto_vacuum=INCREMENTAL');
      // A command-line program waits up to 5 s for a step or a write of the server; the server's own thread never waits.
      if (!background) this.db.exec('PRAGMA busy_timeout=5000');
      this.db.exec(`PRAGMA journal_size_limit=${this.space.walLimitBytes}`);
      // What is removed is overwritten, not only marked as free: a chat the person asked to forget is not to
      // be read in the bytes of this file (forgetForGood). It costs nothing that could be measured.
      this.db.exec('PRAGMA secure_delete=ON');
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
      if (isNew) this.db.exec("INSERT OR IGNORE INTO meta VALUES('overwrites','1')"); // from its first row on
      const format = this.db.prepare("SELECT value FROM meta WHERE key='format'").get()?.value;
      if (format !== FORMAT) {
        // An index of an earlier form is rebuilt, never migrated: it holds
        // nothing the notebook does not.
        this.db.exec('DROP TABLE IF EXISTS documents; DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS docs_fts; DROP TABLE IF EXISTS chat_rows; DROP TABLE IF EXISTS chat_files; DROP TABLE IF EXISTS workspace_files; DROP TABLE IF EXISTS ' + CHATS_FTS + ';');
        this.db.exec(`CREATE TABLE docs (rowid INTEGER PRIMARY KEY, uid TEXT UNIQUE NOT NULL, type TEXT, id TEXT, title TEXT, digest TEXT);
          CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');`);
        this.db.prepare("INSERT OR REPLACE INTO meta VALUES('format',?)").run(FORMAT);
        this.fresh = true;
        if (format) try { this.db.exec('PRAGMA auto_vacuum=INCREMENTAL'); this.db.exec('VACUUM'); } catch {}
      }
      // Past chats (past-chats.mjs): their text, what each item shows besides
      // its words, the archive file it came from, and each file's size and time
      // when it was read (so an unchanged file is never read again) or since
      // when it is missing. And of each workspace file the identity it was read
      // with (`files`), so that a start asks for its attributes and opens none
      // that is as it was (#1734).
      this.db.exec(`CREATE TABLE IF NOT EXISTS chat_rows (uid TEXT PRIMARY KEY, file TEXT NOT NULL, at TEXT, machine TEXT, tool TEXT, project TEXT, question_length INTEGER, preview TEXT);
        CREATE TABLE IF NOT EXISTS chat_files (name TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, missing_since REAL);
        CREATE VIRTUAL TABLE IF NOT EXISTS ${CHATS_FTS} USING fts5(title, body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');`);
      if (!this.db.prepare('PRAGMA table_info(chat_files)').all().some(column => column.name === 'missing_since')) this.db.exec('ALTER TABLE chat_files ADD COLUMN missing_since REAL');
      // The exact-title check of every word search looks a title up instead of
      // reading every row: with an archive's past chats the table holds many
      // thousand rows more than the notebook.
      this.db.exec('CREATE INDEX IF NOT EXISTS docs_title ON docs(title COLLATE NOCASE)');
      if (background) this.spaceBackOnce();
    };
    // The index holds nothing the notebook does not, so one that cannot be
    // opened or read is set aside and built again. Until 7 October 2026 only
    // a file whose first page did not read was: one damaged further in opened,
    // then failed at the first read ("database disk image is malformed"), and
    // the server could not start, on every restart.
    const start = () => {
      open(); this.statements();
      // What the index holds, row by row: uid -> digest of what was indexed.
      this.indexed = new Map(this.db.prepare('SELECT uid, digest FROM docs').all().map(row => [row.uid, row.digest]));
      this.loadIdentities();
      // The server answers at once with what the index already holds; records
      // are brought up to date first (no file is read for them), then files.
      if (background) this.syncRecords();
    };
    try { start(); } catch {
      try { this.db?.close(); } catch {}
      const at = Date.now();
      for (const suffix of ['', '-wal', '-shm']) if (fs.existsSync(this.file + suffix)) fs.renameSync(this.file + suffix, this.file + '.corrupt-' + at + suffix);
      start(); this.recovered = true; this.fresh = true;
    }
    if (background) {
      this.initialPublication = this.rebuildBackground();
      this.ready = this.initialPublication.catch(() => false);
    }
    else this.rebuild();
  }
  // Pages that hold nothing, and the file's size, in bytes.
  spaceUsed() {
    const one = name => Object.values(this.db.prepare('PRAGMA ' + name).get())[0];
    const size = one('page_size'), pages = one('page_count'), free = one('freelist_count');
    return { size, pages, free, fileBytes: size * pages, freeBytes: size * free, mode: one('auto_vacuum') };
  }
  // Bytes per second the disk writes and syncs, from a file beside the index (64 MB in pieces of 4 MB) that is removed again, also when it fails.
  // It stops once it has taken 2 seconds: a disk that slow is slow, whatever the rest would have shown. 0 when it cannot be measured.
  measureDisk() {
    if (this.diskSpeed) return this.diskSpeed();
    const write = this.diskProbe.write || ((fd, piece) => { fs.writeSync(fd, piece); fs.fsyncSync(fd); }), now = this.diskProbe.now || (() => Number(process.hrtime.bigint()) / 1e6);
    const file = path.join(path.dirname(this.file), 'disk-speed-' + process.pid + '.tmp'), piece = Buffer.alloc(4 * 1024 * 1024, 1);
    let written = 0; const start = now();
    try {
      const fd = fs.openSync(file, 'w');
      try { while (written < 64 * 1024 * 1024 && now() - start < 2000) { write(fd, piece); written += piece.length; } } finally { fs.closeSync(fd); }
      return written / Math.max((now() - start) / 1000, 1e-3);
    } catch { return 0; } finally { try { fs.rmSync(file, {force: true}); } catch {} }
  }
  roomOnDisk() {
    try { return this.diskFree ? this.diskFree() : (s => s.bavail * s.bsize)(fs.statfsSync(path.dirname(this.file))); } catch { return 0; }
  }
  // The log goes back to its limit: after one large write it stays as large as
  // that write until something truncates it. A busy file (a reader holds the
  // log) is left for the next time.
  shrinkLog(force = false) {
    try { if (force || fs.statSync(this.file + '-wal').size > this.space.walLimitBytes) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
  }
  // The one-time step, in open(): an index made without auto_vacuum, with a
  // lot of its file empty, is written anew once and gives space back from then
  // on. Skipped (never an error) when a part is not met: little is empty, the
  // disk has less room than a VACUUM needs (a copy of what the index really
  // holds, and its log), or another process or thread has the file busy.
  spaceBackOnce() {
    try {
      const used = this.spaceUsed();
      if (used.mode !== 2 && used.freeBytes >= this.space.minBytes && used.freeBytes >= used.fileBytes * this.space.minShare) {
        // A VACUUM writes what the index really holds and nothing else, in one
        // step the notebook waits for. A larger one waits for a start after
        // its rows were dropped, when what it holds has become small.
        const trial = fs.existsSync(path.join(this.store.state, 'update', 'trial.json')), live = used.fileBytes - used.freeBytes;
        if (live > this.space.maxLiveBytes) this.skippedTooLarge = true;
        else if (this.roomOnDisk() < 2 * live) this.skippedForRoom = true;
        // In the start after an update, content over the lower bound is compacted only when this disk writes it about four times (copy, log, file) within 40 s.
        else if (trial && live > this.space.trialLiveBytes && !(4 * live / this.measureDisk() <= 40)) this.skippedTooLarge = true;
        else { this.db.exec('PRAGMA auto_vacuum=INCREMENTAL'); this.db.exec('VACUUM'); this.vacuumed = true; }
      }
    } catch { this.skippedBusy = true; }
    this.shrinkLog();
  }
  // Small steps from the background work: the pages above a reserve go back to
  // the disk a few at a time, with a pause between steps so searches and note
  // saves are answered in between. Only while a lot is empty, so the pages the
  // index is about to reuse are not given back and taken again all the time.
  async giveSpaceBack() {
    if (!this.background || this.closed || this.giving) return 0;
    this.giving = true; let freed = 0, steps = 0;
    try {
      while (!this.closed) {
        if (this.db.isTransaction) { await this.pause(); continue; }
        const used = this.spaceUsed();
        if (used.mode !== 2 || used.freeBytes <= this.space.reserveBytes + this.space.stepPages * used.size) break;
        this.db.exec('PRAGMA incremental_vacuum(' + this.space.stepPages + ')'); freed += this.space.stepPages;
        if (++steps % 16 === 0) this.shrinkLog();
        await this.pause();
      }
      if (!this.closed) this.shrinkLog(freed > 0); // the file itself gets smaller when the log is copied back
    } catch {} finally { this.giving = false; }
    return freed;
  }
  pause() { return new Promise(resolve => setTimeout(resolve, this.space.pauseMs).unref?.()); }
  // After a write: look at the space once the writing has paused.
  scheduleSpaceBack() {
    if (!this.background || this.closed || this.spaceTimer) return;
    this.spaceTimer = setTimeout(() => { this.spaceTimer = null; void this.giveSpaceBack(); }, this.space.delayMs);
    this.spaceTimer.unref?.();
  }
  statements() {
    this.find = this.db.prepare('SELECT rowid, type FROM docs WHERE uid=?');
    this.insertDoc = this.db.prepare('INSERT INTO docs(uid,type,id,title,digest) VALUES(?,?,?,?,?)');
    this.insertText = this.db.prepare('INSERT INTO docs_fts(rowid,title,body) VALUES(?,?,?)');
    this.deleteDoc = this.db.prepare('DELETE FROM docs WHERE rowid=?');
    this.deleteText = this.db.prepare('DELETE FROM docs_fts WHERE rowid=?');
    this.insertChatText = this.db.prepare(`INSERT INTO ${CHATS_FTS}(rowid,title,body) VALUES(?,?,?)`);
    this.deleteChatText = this.db.prepare(`DELETE FROM ${CHATS_FTS} WHERE rowid=?`);
    this.keepChat = this.db.prepare('INSERT OR REPLACE INTO chat_rows VALUES(?,?,?,?,?,?,?,?)');
    this.forgetChat = this.db.prepare('DELETE FROM chat_rows WHERE uid=?');
    this.keepFile = this.db.prepare('INSERT OR REPLACE INTO chat_files VALUES(?,?,?,?)');
    this.forgetFile = this.db.prepare('DELETE FROM chat_files WHERE name=?');
    this.foundFile = this.db.prepare('UPDATE chat_files SET missing_since=NULL WHERE name=?');
  }
  // One document in, replacing what the index held under its uid. A past
  // chat's text goes into its own full-text table.
  put(document) {
    const [uid, type, id, title, body, digest] = document;
    this.drop(uid);
    const { lastInsertRowid } = this.insertDoc.run(uid, type, id, title, digest);
    (type === PAST_CHATS ? this.insertChatText : this.insertText).run(lastInsertRowid, title, body);
    this.indexed.set(uid, digest); this.changed(uid);
  }
  drop(uid) {
    const row = this.find.get(uid);
    if (row) { (row.type === PAST_CHATS ? this.deleteChatText : this.deleteText).run(row.rowid); this.deleteDoc.run(row.rowid); }
    this.indexed.delete(uid); this.changed(uid);
  }
  changed(uid) { for (const names of this.listeners) names.add(uid); }
  // Records straight from the store's view: no file is read.
  recordDocuments() {
    this.store.scan(); const documents = [];
    for (const r of this.store.records.values()) { const d = documentOf(r); if (d) documents.push(d); }
    return documents;
  }
  // Bring the record rows up to date from the store's view, writing only
  // what differs. Workspace files are left as they are.
  syncRecords() {
    const documents = this.recordDocuments(), next = new Map(documents.map(d => [d[0], d]));
    const changed = documents.filter(d => this.indexed.get(d[0]) !== d[5]);
    const removed = [...this.indexed.keys()].filter(uid => !uid.startsWith('file-') && !isPastChat(uid) && !next.has(uid));
    this.write(changed, removed);
    return changed.length + removed.length;
  }
  write(changed, removed) {
    if (!changed.length && !removed.length) return 0;
    this.db.exec('BEGIN IMMEDIATE'); // takes the write lock at once, so busy_timeout can wait for it (a read that upgrades never waits)
    try { for (const uid of removed) this.drop(uid); for (const document of changed) this.put(document); this.db.exec('COMMIT'); }
    catch (error) { this.db.exec('ROLLBACK'); this.indexed = new Map(this.db.prepare('SELECT uid, digest FROM docs').all().map(row => [row.uid, row.digest])); throw error; }
    this.scheduleSpaceBack();
    return changed.length + removed.length;
  }
  // What the index knows of a file: its identity when it was read (store.mjs, readWithIdentity), so that an event
  // or the ten-minute pass for a file that only was read again costs one stat (#1720). It is written down beside
  // the rows (keepIdentities), so that this holds for the first pass after a start too: an edit made while the
  // notebook was off has another change time. Every start used to read every file again, on a busy Windows PC with
  // 45,000 of them for 13 minutes, and searches went without an answer meanwhile (#1734).
  get files() { return this.fileIdentity ||= new Map(); }
  // True when the file is the one the index last read or decided about.
  // `stat`: the file's stat (bigint), when the caller has it already.
  unchangedFile(relative, stat = null) {
    const absolute = path.join(this.store.root, ...relative.split('/')), id = this.files.get(relative)?.id || this.store.entries?.get(absolute)?.id;
    return !!id && (stat ? sameFile(id, stat) : unchangedFile(absolute, id));
  }
  readFile(relative, absolute) { this.files.delete(relative); const found = readWithIdentity(absolute); if (found.id) this.files.set(relative, { id: found.id, digest: hash(found.text) }); return found.text; }
  // A file a whole pass did not meet is gone, or not searched any more.
  forgetIdentities(seen) { for (const [name, kept] of [...this.files]) if (kept.digest !== null && !seen.has(name)) this.files.delete(name); }
  // The identities of the last time. They only save work, so whatever is wrong with this table costs one more read
  // of the files and never the index beside it (its rows, and the vectors a paid service may have made): it is made
  // anew, or left out when even that fails.
  loadIdentities() {
    this.fileIdentity = new Map(); this.keptIdentity = new Map(); this.keepsIdentities = false;
    const table = 'CREATE TABLE IF NOT EXISTS workspace_files (name TEXT PRIMARY KEY, ino TEXT, size TEXT, mtime TEXT, ctime TEXT, digest TEXT) WITHOUT ROWID';
    if (!this.changeTimeMoves()) return;
    try {
      this.db.exec(table);
      this.fileIdentity = new Map(this.db.prepare('SELECT name,ino,size,mtime,ctime,digest FROM workspace_files').all().map(row => [row.name, { id: { ino: BigInt(row.ino), size: BigInt(row.size), mtimeNs: BigInt(row.mtime), ctimeNs: BigInt(row.ctime) }, digest: row.digest }]));
      this.keptIdentity = new Map(this.fileIdentity);
    } catch { this.fileIdentity = new Map(); try { this.db.exec('DROP TABLE IF EXISTS workspace_files; ' + table); } catch { return; } }
    // Only the server writes them down. A command-line program uses them, and neither waits for the index nor
    // keeps it from the server for their sake.
    this.keepsIdentities = this.background;
  }
  // Whether this drive has a change time of its own. An edit made while the notebook was off that puts the old write
  // time back shows in the change time alone, and some drives (FAT and exFAT under Linux, sshfs) only repeat the
  // write time there. Tried with a small file once per start; where it does not move, every start reads the files.
  changeTimeMoves() {
    const file = path.join(this.store.state, 'change-time-' + process.pid + '-' + Math.random().toString(36).slice(2, 8) + '.tmp'), long = 1000000000n;
    try { fs.writeFileSync(file, ''); fs.utimesSync(file, Number(long), Number(long)); return fs.lstatSync(file, { bigint: true }).ctimeNs > (long + 86400n) * 1000000000n; }
    catch { return false; } finally { try { fs.rmSync(file, { force: true }); } catch {} }
  }
  // Writes down what changed in `files` since the last time, a thousand rows at a time; a generator, so that the
  // server answers between two steps. One that cannot be written (another program has the index busy) is left for
  // the next time: without it the file is read once more, nothing else.
  *keepIdentities() {
    if (!this.keepsIdentities) return;
    const rows = []; for (const [name, kept] of this.files) if (kept.digest !== null && this.keptIdentity.get(name) !== kept) rows.push([name, kept]);
    for (const name of this.keptIdentity.keys()) if (!(this.files.get(name)?.digest)) rows.push([name, null]);
    if (!rows.length) return;
    const keep = this.db.prepare('INSERT OR REPLACE INTO workspace_files VALUES(?,?,?,?,?,?)'), forget = this.db.prepare('DELETE FROM workspace_files WHERE name=?');
    for (let at = 0; at < rows.length; at += KEEP_ROWS) {
      if (at) yield;
      const step = rows.slice(at, at + KEEP_ROWS);
      this.db.exec('BEGIN IMMEDIATE');
      try { for (const [name, kept] of step) if (kept) keep.run(name, String(kept.id.ino), String(kept.id.size), String(kept.id.mtimeNs), String(kept.id.ctimeNs), kept.digest); else forget.run(name); this.db.exec('COMMIT'); }
      catch (error) { this.db.exec('ROLLBACK'); throw error; }
      for (const [name, kept] of step) if (kept) this.keptIdentity.set(name, kept); else this.keptIdentity.delete(name);
    }
  }
  keepIdentitiesNow() { try { if (!this.db.isTransaction) for (const _ of this.keepIdentities()); } catch {} }
  // The same during a long pass, every few seconds: a computer that is switched off before the first pass is through
  // goes on from there. A file whose new text has not reached its row yet is read again then: its row has another
  // digest (unreadDocument).
  async keepIdentitiesMeanwhile() {
    if (performance.now() - this.keptAt < this.keepEvery) return;
    try { for (const _ of this.keepIdentities()) { await new Promise(resolve => setImmediate(resolve)); if (this.closed) return; } } catch {}
    this.keptAt = performance.now();
  }
  // A file whose identity is the one the index last read (and whose row is still there) is not read again:
  // it only gets a placeholder that carries its row's uid and digest, so that replace() leaves the row as it
  // is. The ten-minute pass used to read every file, which on Windows also made the system report each as
  // changed (#1720). Null when the file must be read.
  unreadDocument(relative, stat) {
    const uid = 'file-' + hash(relative), kept = this.files.get(relative);
    return kept && kept.digest !== null && sameFile(kept.id, stat) && this.indexed.get(uid) === kept.digest ? [uid, 'workspace_file', relative, relative, '', kept.digest] : null;
  }
  fileDocument(relative, text) { if (isRowFile(relative)) text = withoutForgotten(text, readForgotten(this.store.root)); return ['file-' + hash(relative), 'workspace_file', relative, relative, text, hash(text)]; }
  // A folder the process may not read is skipped, so the folders it can read
  // are still indexed; `onUnreadable(entered, cleared)` hears each change of
  // state, not each rebuild.
  reportUnreadable(now) {
    const before = this.unreadable || new Set();
    this.unreadable = now;
    const entered = [...now].filter(name => !before.has(name)), cleared = [...before].filter(name => !now.has(name));
    if (entered.length || cleared.length) this.onUnreadable?.(entered, cleared);
  }
  rebuild() {
    this.generation = (this.generation || 0) + 1;
    const documents = this.recordDocuments(), seen = new Set();
    const unreadable = new Set();
    let top = '';
    const visit = (relative, allowed = shared, limit = 512 * 1024) => { try { const absolute = path.join(this.store.root, relative); if (!fs.existsSync(absolute)) return; const stat = fs.lstatSync(absolute, { bigint: true }); if (stat.isSymbolicLink()) return; if (stat.isDirectory()) { for (const name of fs.readdirSync(absolute)) if (allowed(relative + '/' + name) && notRunLog(relative + '/' + name)) visit(relative + '/' + name, allowed, limit); } else if (stat.size <= BigInt(limit) && /\.(md|json|jsonl|txt)$/.test(relative) && !seen.has(relative)) { seen.add(relative); documents.push(this.unreadDocument(relative, stat) || this.fileDocument(relative, this.readFile(relative, absolute))); } } catch (error) { if (!isUnreadable(error)) throw error; unreadable.add(top); } };
    for (const name of [...durableRoots.filter(r => r !== recordsFolder), ...durableFiles]) { top = name; visit(name); }
    // An owner's own pages in the notebook folder are searched like any file.
    for (const file of this.store.documents || []) { const relative = path.relative(this.store.root, file).split(path.sep).join('/'); top = relative.split('/')[0]; visit(relative); }
    // Mission Control's other folders are searched too, as Menerio searched its
    // copies of them (6 October 2026), up to Menerio's 300 KB a file. Never
    // the routines' run logs or the memory benchmark's own questions.
    for (const name of SEARCH_ONLY_ROOTS) { top = name; visit(name, searchOnly, 300 * 1024); }
    this.reportUnreadable(unreadable); this.forgetIdentities(seen);
    const written = this.replace(documents);
    // The server's index (background) leaves the archive to the background
    // pass, so a rebuild there (after an import) never reads it on the thread
    // that answers the browser. Anywhere else past chats are brought in now.
    if (this.background) void this.refreshPastChats().catch(() => {}); else this.syncPastChats();
    return written;
  }
  // Compare what was read with what the index holds and write only the rows
  // that differ. Returns the number of rows written. Rows in `kept` were
  // written while the read went on and are newer than what it read. Past chats
  // are kept up to date on their own (chatPass).
  replace(documents, kept = null) {
    const next = new Map(documents.filter(document => !kept?.has(document[0])).map(document => [document[0], document]));
    const changed = [...next.values()].filter(document => this.indexed.get(document[0]) !== (document[5] ?? hash(document[4])));
    for (const document of changed) if (document[5] === undefined) document[5] = hash(document[4]);
    const removed = [...this.indexed.keys()].filter(uid => !next.has(uid) && !kept?.has(uid) && !isPastChat(uid));
    this.lastRebuild = new Date().toISOString();
    return this.write(changed, removed);
  }
  rebuildBackground() {
    if (this.closed) return Promise.resolve(false);
    if (this.pending) { this.again = true; return this.pending; }
    this.pending = (async () => {
      let changed = false;
      do {
        this.again = false;
        // A row written while file reads yield is newer than what they read
        // and is kept as written; only a full foreground rebuild starts the
        // read over. Until 6 October 2026 every write started it over, even a
        // run receipt that is never searched, so with a routine writing more
        // often than one read takes the refresh never finished.
        this.touched = new Set();
        const generation = this.generation, documents = await this.readBackground();
        if (this.closed) break;
        if (generation !== this.generation) { this.again = true; continue; }
        changed = this.replace(documents, this.touched) > 0 || changed;
      } while (this.again && !this.closed);
      try { for (const _ of this.closed ? [] : this.keepIdentities()) { await new Promise(resolve => setImmediate(resolve)); if (this.closed) break; } } catch {}
      // Past chats follow on their own, after the rest is published: a large
      // archive never delays the first answers.
      if (!this.closed) void this.refreshPastChats().catch(() => {});
      return changed;
    })().finally(() => { this.pending = null; this.touched = null; });
    return this.pending;
  }
  // Put the records a write just changed straight into the index, so a search
  // run immediately afterwards finds them.
  update(records) {
    const changed = [], removed = [];
    for (const record of records) {
      if (!record?.uid || !record?.type) continue;
      const document = documentOf(record);
      if (document) { if (this.indexed.get(document[0]) !== document[5]) changed.push(document); }
      else if (this.indexed.has(record.uid)) removed.push(record.uid);
    }
    this.write(changed, removed);this.touch(changed, removed);
    this.lastRebuild = new Date().toISOString();
    // One that is gone for good, or lost words of a forgotten chat, leaves them in the bytes of this file (forgetForGood).
    if (this.background && records.some(r => r?.purged || r?.forgotten_at)) void this.refreshPastChats().catch(() => {});
  }
  // What a running background refresh must not overwrite.
  touch(changed, removed) { if (this.touched) { for (const document of changed) this.touched.add(document[0]); for (const uid of removed) this.touched.add(uid); } }
  // What the store reports as gone (a removed or renamed record).
  forget(records) {
    const store = this.store, removed = records.filter(r => r?.uid && this.indexed.has(r.uid) && !(store.keyOfUid?.has(r.uid) && !store.records.get(store.keyOfUid.get(r.uid))?.removed_at)).map(r => r.uid);
    this.write([], removed);this.touch([], removed);
  }
  // Workspace files named by a watcher, read again on their own.
  refreshFiles(names) {
    const changed = [], removed = [];
    for (const relative of names) {
      const uid = 'file-' + hash(relative), absolute = path.join(this.store.root, ...relative.split('/'));
      let stat = null; try { stat = fs.lstatSync(absolute, { bigint: true }); } catch {}
      // In the notebook folder only an owner's own page is a file; records
      // reach the index through the store.
      const page = !relative.startsWith(recordsFolder + '/') || this.store.documents?.has(absolute);
      if (stat?.isFile() && page && shared(relative) && notRunLog(relative) && stat.size <= 512n * 1024n && /\.(md|json|jsonl|txt)$/.test(relative)) {
        // One file the notebook may not read must not lose its neighbours.
        let text = null; try { text = this.readFile(relative, absolute); } catch {}
        if (text === null) { this.files.delete(relative); if (this.indexed.has(uid)) removed.push(uid); continue; }
        const document = this.fileDocument(relative, text);
        if (this.indexed.get(uid) !== document[5]) changed.push(document);
      } else {
        // Decided about from its name and size alone: remembered by identity, so that a read of it by a
        // backup or a scanner costs one stat.
        const id = stat?.isFile() || stat?.isDirectory() ? identityNow(stat) : null;
        if (id) this.files.set(relative, { id, digest: null }); else this.files.delete(relative);
        if (this.indexed.has(uid)) removed.push(uid);
      }
    }
    this.touch(changed, removed);
    // A changed archive file brings its new and changed past chats in, in the background, and a request to
    // forget one takes it out.
    if (names.some(name => archiveFile(name) || name.startsWith('prompts/forgotten/'))) void this.refreshPastChats().catch(() => {});
    return this.write(changed, removed);
  }
  // Every file is read in one step that cannot be interrupted, and the loop
  // then hands the event loop back. A read that spans an await keeps the file
  // open, and on Windows an open record file makes the atomic rename behind a
  // note save fail. Pausing between files is what keeps the server answering.
  // By time, not by number: until 30 December 2026 it was after every 25 files, and the records of a store that is
  // not watched are read with nothing else between them, so where opening one takes 20 to 80 ms (a virus scanner, a
  // cold disk) nothing else was done for up to 2 s at a time.
  async breathe() {
    if (performance.now() - this.breathed < HOLD_MS) return;
    await new Promise(resolve => setImmediate(resolve));
    this.breathed = performance.now();
  }
  readText(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async readBackground() {
    const documents = [], io = fs.promises;
    this.breathed = this.keptAt = performance.now();
    const unreadable = new Set();
    let top = recordsFolder;
    const entries = async folder => { try { return await io.readdir(folder, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; if (isUnreadable(error)) { unreadable.add(top); return []; } throw error; } };
    let pages = [];
    if (this.store.watching) {
      // The store already holds every record and is told about every change.
      documents.push(...this.recordDocuments());
      pages = [...(this.store.documents || [])].map(file => path.relative(this.store.root, file).split(path.sep).join('/'));
    } else {
      // The same files Store.scan reads: every record file under notebook/.
      const records = new Map(), walk = async relative => {
        for (const entry of await entries(path.join(this.store.recordsRoot, ...relative.split('/').filter(Boolean)))) {
          if (this.closed) return;
          if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
          const name = relative ? relative + '/' + entry.name : entry.name;
          if (entry.isDirectory()) { await walk(name); continue; }
          if (!entry.isFile() || !candidate(name)) continue;
          const file = path.join(this.store.recordsRoot, ...name.split('/'));
          await this.breathe();
          try { const text = this.readText(file); if (text === null) continue; const record = decode(text, file); record._hash = hash(encode(record)); records.set(record.type + '/' + record.id, record); }
          catch (error) { if (error.code === 'NOT_RECORD') pages.push(path.relative(this.store.root, file).split(path.sep).join('/')); /* Invalid records are excluded just as in Store.scan. */ }
        }
      };
      await walk('');
      if (this.closed) return [];
      for (const r of records.values()) { const d = documentOf(r); if (d) documents.push(d); }
    }
    const seen = new Set();
    const visit = async (relative, allowed = shared, limit = 512 * 1024) => {
      if (this.closed) return;
      const absolute = path.join(this.store.root, relative); let stat;
      try { stat = await io.lstat(absolute, { bigint: true }); } catch (error) { if (error.code === 'ENOENT') return; if (isUnreadable(error)) { unreadable.add(top); return; } throw error; }
      if (stat.isSymbolicLink()) return;
      if (stat.isDirectory()) { for (const entry of await entries(absolute)) if (allowed(relative + '/' + entry.name) && notRunLog(relative + '/' + entry.name)) await visit(relative + '/' + entry.name, allowed, limit); }
      else if (stat.size <= BigInt(limit) && /\.(md|json|jsonl|txt)$/.test(relative) && !seen.has(relative)) {
        seen.add(relative);
        const unread = this.unreadDocument(relative, stat); if (unread) { documents.push(unread); return; }
        await this.breathe();
        let text; try { text = this.readFile(relative, absolute); } catch (error) { if (error.code === 'ENOENT') return; if (!isUnreadable(error)) throw error; unreadable.add(top); return; }
        documents.push(this.fileDocument(relative, text));
        await this.keepIdentitiesMeanwhile();
      }
    };
    for (const name of [...durableRoots.filter(r => r !== recordsFolder), ...durableFiles]) { top = name; await visit(name); }
    for (const name of pages) { top = name; await visit(name); }
    for (const name of SEARCH_ONLY_ROOTS) { top = name; await visit(name, searchOnly, 300 * 1024); }
    if (!this.closed) { this.reportUnreadable(unreadable); this.forgetIdentities(seen); }
    return documents;
  }
  // Past chats (past-chats.mjs). An archive file is read again only when its
  // size or time changed, and of its rows only those whose digest changed are
  // written, so a new row is indexed, and embedded, on its own. A row never
  // leaves the index while it may still be in the archive: a meaning round
  // (meaning.mjs) drops the vectors of whatever left, and they would be made
  // again. So a row that moved to another file keeps its text and vectors, and
  // the rows of a missing file stay until it has been missing for chatGrace and
  // a later pass still finds it missing: a renamed file, or a folder deleted and
  // put back, costs nothing. A generator: the foreground rebuild runs it
  // straight through, the background refresh pauses wherever it yields. It
  // returns the number of rows written.
  *chatPass() {
    const list = readForgotten(this.store.root), asked = this.passFor = this.askedToForget(list), news = this.forgetMark() !== asked;
    const folder = path.join(this.store.root, ...ARCHIVE.split('/'));
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') entries = []; else if (isUnreadable(error)) return 0; else throw error; }
    // Never a link: a file under the archive is the archive.
    const names = entries.filter(entry => entry.isFile()).map(entry => ARCHIVE + '/' + entry.name).filter(name => archiveFile(name) && shared(name)).sort(), present = new Set(names);
    const owner = new Map(this.db.prepare('SELECT uid, file FROM chat_rows').all().map(row => [row.uid, row.file]));
    let indexed = 0; for (const uid of this.indexed.keys()) if (isPastChat(uid)) indexed++;
    // Rows dropped another way (an older version of the notebook kept only what
    // it knew): every file is read again, and only what is missing is written.
    if (indexed !== owner.size) {
      this.db.exec('DELETE FROM chat_files');
      this.db.prepare(`DELETE FROM ${CHATS_FTS} WHERE rowid NOT IN (SELECT rowid FROM docs WHERE type=?)`).run(PAST_CHATS);
    }
    const known = new Map(this.db.prepare('SELECT name, size, mtime, missing_since FROM chat_files').all().map(row => [row.name, row]));
    // Before the rows of a file that stayed missing go, every file is read
    // again, so one that holds the same rows (a copy made before the file was
    // deleted) keeps them.
    const now = Date.now(), expired = new Set([...known].filter(([name, row]) => !present.has(name) && row.missing_since != null && now - row.missing_since >= this.chatGrace).map(([name]) => name));
    // dropped: rows a file read in this pass no longer holds (uid -> file).
    // claims: rows a file holds while another file keeps them (uid -> item).
    const read = [], dropped = new Map(), claims = new Map();
    let written = 0;
    for (const name of names) {
      const file = path.join(this.store.root, ...name.split('/'));
      let stat; try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT' || isUnreadable(error)) continue; throw error; }
      if (!stat.isFile()) continue;
      const before = known.get(name);
      if (!news && !expired.size && before && before.size === stat.size && before.mtime === stat.mtimeMs) { if (before.missing_since != null) this.foundFile.run(name); continue; }
      // An archive file the notebook may not read keeps what was found in it.
      let content; try { content = this.readArchive(file); } catch (error) { if (isUnreadable(error)) continue; throw error; }
      if (!content) continue;
      yield;
      const chats = new Map();
      yield* chatsOf(content.text, chats, row => isForgotten(row, list));
      content.text = null;
      const put = [], own = [], fresh = new Set();
      for (const chat of chats.values()) {
        chat.file = name;
        const held = owner.get(chat.uid);
        // The same exchange in two files (two machines archived it before they
        // synced), or moved from one file to another: the file that holds it
        // keeps it, unless that file was read in this pass and no longer has it.
        if (held && held !== name && present.has(held)) {
          if (dropped.get(chat.uid) !== held) { if (!claims.has(chat.uid)) claims.set(chat.uid, chat); continue; }
          dropped.delete(chat.uid);
        }
        fresh.add(chat.uid);
        if (this.indexed.get(chat.uid) !== chat.digest) put.push(chat); else if (held !== name) own.push(chat);
      }
      for (const [uid, held] of owner) if (held === name && !fresh.has(uid)) dropped.set(uid, name);
      // A row that only moved keeps its text: only its file is written down.
      if (own.length) { this.writeChats({ own }); for (const chat of own) owner.set(chat.uid, name); }
      // A large first build goes in parts, so the server keeps answering.
      for (let i = 0; i < put.length;) {
        const batch = [];
        for (let size = 0; i < put.length && batch.length < 100 && size < 256 * 1024; i++) { batch.push(put[i]); size += put[i].body.length; }
        written += this.writeChats({ put: batch });
        for (const chat of batch) owner.set(chat.uid, name);
        yield;
      }
      read.push({ name, size: content.size, mtime: content.mtime });
    }
    // What a file read in this pass no longer holds is taken over by another
    // file read in this pass that holds it; the rest goes.
    const take = [], remove = new Set();
    for (const uid of dropped.keys()) { const claim = claims.get(uid); if (claim) { take.push(claim); owner.set(uid, claim.file); } else { remove.add(uid); owner.delete(uid); } }
    const files = [...read], forget = [], missing = new Map();
    for (const [uid, file] of owner) if (!present.has(file)) { if (!missing.has(file)) missing.set(file, []); missing.get(file).push(uid); }
    for (const name of known.keys()) if (!present.has(name) && !missing.has(name)) forget.push(name);
    for (const [name, uids] of missing) {
      const before = known.get(name), since = before?.missing_since;
      if (since == null) files.push({ name, size: before?.size ?? -1, mtime: before?.mtime ?? -1, missing_since: now });
      else if (expired.has(name)) { forget.push(name); for (const uid of uids) { remove.add(uid); owner.delete(uid); } }
    }
    for (const uid of this.indexed.keys()) if (isPastChat(uid) && !owner.has(uid)) remove.add(uid);
    // The files read count as read only now, with what they no longer hold, so
    // a pass cut short reads them again.
    written += this.writeChats({ put: take.filter(chat => this.indexed.get(chat.uid) !== chat.digest), own: take.filter(chat => this.indexed.get(chat.uid) === chat.digest), remove: [...remove], files, forget });
    if (news) yield* this.forgetForGood(list, [...remove], asked);
    return written;
  }
  // The requests to forget a chat, with how many records were purged or lost words of such a chat, and when last
  // (forget-chat.mjs), as one short text that is the same as long as they are: those words are in this file too.
  askedToForget(list) {
    if (!list.requests.length) return '';
    if (this.lastLossFor !== this.store.records) {
      let last = '', lost = 0;
      for (const r of this.store.records?.values() || []) { const at = r.purged ? r.removed_at : r.forgotten_at; if (at) { lost++; if (at > last) last = at; } }
      this.lastLossFor = this.store.records; this.lastLoss = last + lost;
    }
    return hash(JSON.stringify(list.requests) + this.lastLoss);
  }
  // Which of that this index has carried out.
  forgetMark() { return this.db.prepare("SELECT value FROM meta WHERE key='forgotten'").get()?.value || ''; }
  // After the pass that took forgotten chats out: nothing of their words is left in the bytes of this file
  // or its log. A row that is deleted leaves its words in three places. The full-text tables only note that it
  // is gone, until their parts are merged into one. The pages it was on are overwritten, but not those emptied
  // before this index overwrote anything (2.0.14), so such a file is written anew once. And the log holds the
  // pages as they were, until it is emptied. Only when all of that is done does the request count as carried
  // out here, and until then it is tried again.
  *forgetForGood(list, uids, asked) {
    const db = this.db, one = (sql, ...args) => Object.values(db.prepare(sql).get(...args) || {})[0];
    // The archive's own files are found as files too. Their text is made again without these chats.
    const names = one("SELECT group_concat(id, char(10)) FROM docs WHERE type='workspace_file' AND id GLOB 'prompts/*.jsonl'");
    const files = (names || '').split('\n').filter(isRowFile).map(name => { try { return this.fileDocument(name, this.readFile(name, path.join(this.store.root, ...name.split('/')))); } catch { return null; } })
      .filter(document => document && this.indexed.get(document[0]) !== document[5]);
    this.touch(files, []); this.write(files, []);
    if (this.meaning?.vectors) this.meaning.vectors.remove(uids);
    else if (uids.length && one("SELECT 1 FROM sqlite_master WHERE name='vectors'")) { const gone = db.prepare('DELETE FROM vectors WHERE uid=?'); for (const uid of uids) gone.run(uid); }
    yield;
    let done = false;
    try {
      if (list.requests.length) {
        for (const table of ['docs_fts', CHATS_FTS]) {
          // In steps, as SQLite describes it: the first puts all parts on one level, the rest merge them a piece at a time.
          const merge = db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES('merge', ?)`), step = pages => { const before = one('SELECT total_changes()'); merge.run(pages); return one('SELECT total_changes()') - before; };
          step(-256); yield;
          while (step(256) >= 2) yield;
        }
        if (one("SELECT value FROM meta WHERE key='overwrites'") !== '1') {
          const used = this.spaceUsed();
          if (fs.existsSync(path.join(this.store.state, 'update', 'trial.json')) || this.roomOnDisk() < 2 * (used.fileBytes - used.freeBytes)) throw new Error('no time or room to write the index anew');
          db.exec('VACUUM'); db.exec("INSERT OR REPLACE INTO meta VALUES('overwrites','1')");
        }
        // An index that was set aside as damaged is a copy of all of it.
        for (const name of fs.readdirSync(this.store.state)) if (name.startsWith('search.sqlite.corrupt-')) fs.rmSync(path.join(this.store.state, name), { force: true });
      }
      db.prepare("INSERT OR REPLACE INTO meta VALUES('forgotten',?)").run('');
      for (let i = 0; i < 100 && !done; i++) { done = one('PRAGMA wal_checkpoint(TRUNCATE)') === 0; if (!done) yield; }
      if (done) db.prepare("INSERT OR REPLACE INTO meta VALUES('forgotten',?)").run(asked);
    } catch (error) { if (this.closed) return; done = false; this.forgetError = error.message; }
    if (done) { this.forgetError = null; this.forgetTries = 0; return; }
    clearTimeout(this.forgetTimer);
    if (this.background && !this.closed) { this.forgetTimer = setTimeout(() => void this.refreshPastChats().catch(() => {}), Math.min(30 * 2 ** (this.forgetTries = (this.forgetTries || 0) + 1), 600) * 1000); this.forgetTimer.unref?.(); }
  }
  // Between a request to forget a chat and the pass that carries it out, its rows are left out of every answer.
  // The files of the archive, which are found as files too, are left out whole for that time.
  visible(rows) {
    if (!rows.length) return rows;
    const list = readForgotten(this.store.root);
    const asked = this.askedToForget(list);
    if (asked === this.carriedOut) return rows;
    if (this.forgetMark() === asked) { this.carriedOut = asked; return rows; }
    if (this.background && this.passFor !== asked) void this.refreshPastChats().catch(() => {});
    if (this.stillThere?.list !== list) this.stillThere = { list, files: new Map(), fileOf: this.db.prepare('SELECT file FROM chat_rows WHERE uid=?') };
    const { files, fileOf } = this.stillThere, kept = name => {
      if (files.has(name)) return files.get(name);
      const ids = new Set();
      try { for (const line of fs.readFileSync(path.join(this.store.root, ...name.split('/')), 'utf8').split('\n')) { let row; try { row = JSON.parse(line); } catch { continue; } if (row && !isForgotten(row, list)) ids.add(row.id); } } catch {}
      files.set(name, ids); return ids;
    };
    return rows.filter(row => row.type === PAST_CHATS ? kept(fileOf.get(row.uid)?.file || '').has(row.id) : row.type !== 'workspace_file' || !isRowFile(row.id));
  }
  // The archive file in one step, with the size and time of what was read.
  readArchive(file) {
    let fd; try { fd = fs.openSync(file, 'r'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try { const stat = fs.fstatSync(fd); return { text: fs.readFileSync(fd, 'utf8'), size: stat.size, mtime: stat.mtimeMs }; }
    finally { fs.closeSync(fd); }
  }
  // Past chats in and out in one transaction: `put` written with their text,
  // `own` only with their file (their text is unchanged), `remove` by uid;
  // `files` are archive files read (or found missing), `forget` files no longer
  // looked at. Returns the number of rows whose text was written or removed.
  writeChats({ put = [], own = [], remove = [], files = [], forget = [] } = {}) {
    if (!put.length && !own.length && !remove.length && !files.length && !forget.length) return 0;
    const keep = chat => this.keepChat.run(chat.uid, chat.file, chat.at, chat.machine, chat.tool, chat.project, chat.question_length, chat.preview);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const uid of remove) { this.drop(uid); this.forgetChat.run(uid); }
      for (const chat of put) { this.put([chat.uid, PAST_CHATS, chat.id, chat.title, chat.body, chat.digest]); keep(chat); }
      for (const chat of own) keep(chat);
      for (const file of files) this.keepFile.run(file.name, file.size, file.mtime, file.missing_since ?? null);
      for (const name of forget) this.forgetFile.run(name);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.indexed = new Map(this.db.prepare('SELECT uid, digest FROM docs').all().map(row => [row.uid, row.digest])); throw error; }
    this.scheduleSpaceBack();
    return put.length + remove.length;
  }
  // The foreground pass: every changed archive file, read and written now.
  syncPastChats() {
    this.chatPasses = (this.chatPasses || 0) + 1;
    const steps = this.chatPass();
    for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
  }
  // The background pass, one at a time: a call while one runs asks for one
  // more after it. A foreground pass in between makes it start over, so it
  // never writes what it read before that pass.
  refreshPastChats() {
    if (this.closed) return Promise.resolve(0);
    if (this.chatsPending) { this.chatsAgain = true; return this.chatsPending; }
    const pause = () => new Promise(resolve => setImmediate(resolve));
    this.chatsPending = (async () => {
      let written = 0;
      do {
        this.chatsAgain = false;
        await pause();
        if (this.closed) break;
        const pass = this.chatPasses = (this.chatPasses || 0) + 1, steps = this.chatPass();
        for (;;) {
          const step = steps.next();
          if (step.done) { written += step.value; break; }
          await pause();
          if (this.closed) return written;
          if (pass !== this.chatPasses) { this.chatsAgain = true; break; }
        }
      } while (this.chatsAgain && !this.closed);
      return written;
    })().finally(() => { this.chatsPending = null; });
    return this.chatsPending;
  }
  // What a past chat shows besides its title: when, on which machine, with
  // which tool and in which project, and a snippet even when only its meaning
  // matched.
  pastChatFields(rows) {
    if (!rows.some(row => row.type === PAST_CHATS)) return rows;
    const get = this.db.prepare('SELECT at, machine, tool, project, preview FROM chat_rows WHERE uid=?');
    return rows.map(row => {
      if (row.type !== PAST_CHATS) return row;
      const fields = get.get(row.uid);
      return { ...row, snippet: row.snippet || fields?.preview || '', at: fields?.at || null, machine: fields?.machine || null, tool: fields?.tool || null, project: fields?.project || null };
    });
  }
  // Ranked word search. Every word must appear; a word may be the start of
  // a longer one. When that finds little, words are also looked for inside
  // longer words, and failing all of that, any of the words will do.
  // any: a document holding any of the words, those with the rarest first
  // (bm25), instead of one holding all of them; for short facts.
  search(query, { limit = 200, types = null, any = false, insideWords = true } = {}) {
    // Common words go, unless the query is nothing but common words.
    const terms = searchTerms(query), words = terms.flat();
    if (!words.length) return [];
    const { sql: typeFilter, args: typeArgs } = typeClause(types), tables = textTables(types);
    // Each full-text table is ranked on its own; past chats asked for beside
    // other kinds are put together with them by rank.
    const ranked = lists => lists.length === 1 ? lists[0] : lists.flat().sort((a, b) => a.rank - b.rank).slice(0, limit);
    const run = match => ranked(tables.map(table => this.db.prepare(`SELECT d.uid, d.type, d.id, d.title, snippet(${table}, 1, '[', ']', '…', 14) AS snippet, bm25(${table}, 4.0, 1.0) AS rank
      FROM ${table} JOIN docs d ON d.rowid = ${table}.rowid WHERE ${table} MATCH ?${typeFilter} ORDER BY rank LIMIT ?`).all(match, ...typeArgs, limit)));
    const quote = w => '"' + w.replaceAll('"', '""') + '"';
    const quoted = terms.map(t => t.length === 1 ? quote(t[0]) + '*' : quote(t.join(' ')));
    let rows = run(quoted.join(any ? ' OR ' : ' AND '));
    // A complete title must remain findable even when a long note's BM25
    // score trails hundreds of short body matches. Rank title candidates
    // before applying the result limit, not after the browser receives it.
    const exact = this.db.prepare(`SELECT uid, type, id, title, 0 AS rank FROM docs d WHERE title=? COLLATE NOCASE${typeFilter} LIMIT ?`).all(String(query).trim(), ...typeArgs, limit);
    const titles = run('title : (' + quoted.join(any ? ' OR ' : ' AND ') + ')');
    const titleSeen = new Set(); rows = [...exact, ...titles, ...rows].filter(row => !titleSeen.has(row.uid) && titleSeen.add(row.uid)).slice(0, limit);
    if (insideWords && rows.length < Math.min(limit, 20) && terms.every(t => t.length === 1) && words.every(w => w.length >= 3)) {
      // Inside longer words (German compounds): slower, so only when needed.
      const seen = new Set(rows.map(r => r.uid)), like = table => words.map(() => `(${table}.title || ' ' || ${table}.body) LIKE ? ESCAPE '\\'`).join(' AND ');
      const extra = tables.flatMap(table => this.db.prepare(`SELECT d.uid, d.type, d.id, d.title, NULL AS snippet, 0 AS rank FROM ${table} JOIN docs d ON d.rowid = ${table}.rowid WHERE ${like(table)}${typeFilter} LIMIT ?`)
        .all(...words.map(w => '%' + w.replace(/[\\%_]/g, '\\$&') + '%'), ...typeArgs, limit));
      rows = [...rows, ...extra.filter(r => !seen.has(r.uid))].slice(0, limit);
    }
    let loose = false;
    if (!rows.length && terms.length > 1) { rows = run(quoted.join(' OR ')); loose = true; }
    return this.visible(rows).map(({ uid, type, id, title, snippet, rank }) => ({ uid, type, id, title, ...(snippet ? { snippet } : {}), rank, ...(loose ? { loose: true } : {}) }));
  }
  // Any of these words, best matches first: how a note's related notes are
  // found (related.mjs). Each word is quoted, so none is read as syntax.
  searchAny(words, { types = null, limit = 20 } = {}) {
    const terms = words.flatMap(w => queryWords(w)).slice(0, 24);
    if (!terms.length) return [];
    const { sql: typeFilter, args: typeArgs } = typeClause(types), match = terms.map(t => '"' + t.replaceAll('"', '""') + '"').join(' OR ');
    const lists = textTables(types).map(table => this.db.prepare(`SELECT d.uid, d.type, d.id, d.title, snippet(${table}, 1, '[', ']', '…', 14) AS snippet, bm25(${table}, 4.0, 1.0) AS rank
      FROM ${table} JOIN docs d ON d.rowid = ${table}.rowid WHERE ${table} MATCH ?${typeFilter} ORDER BY rank LIMIT ?`).all(match, ...typeArgs, limit));
    return this.visible(lists.length === 1 ? lists[0] : lists.flat().sort((a, b) => a.rank - b.rank).slice(0, limit));
  }
  // Words and, when a meaning service is connected (this.meaning, meaning.mjs),
  // meaning: one ranked list. Says which it used.
  async searchHybrid(query, { limit = 50, types = null, any = false, wordsOnly = false, expandWords = false, signal } = {}) {
    // The immediate browser pass uses FTS only. Compound-word expansion is
    // retained in the later full pass, whose body scan can be much slower.
    let words = this.search(query, { limit: Math.max(limit, 100), types, any, insideWords: false });
    const terms = searchTerms(query), pieces = terms.flat(); let expansionNote = null;
    if ((!wordsOnly || expandWords) && (words.length < Math.min(limit, 20) || words[0]?.loose) && terms.length && terms.every(term => term.length === 1) && pieces.every(word => word.length >= 3)) {
      this.expansionWorker ||= new MeaningWorker(this.file);
      try {
        const extra = this.visible(await this.expansionWorker.request({kind: 'inside', words: pieces, types, limit: Math.max(limit, 100)}, {signal}));
        if (extra.length) {
          const seen = new Set(); words = [...(words[0]?.loose ? [] : words), ...extra].filter(row => !seen.has(row.uid) && seen.add(row.uid));
        }
      } catch (error) {if (signal?.aborted) throw error; expansionNote = 'Some additional word matches are unavailable right now; the indexed matches are shown.';}
    }
    if (wordsOnly) return {rows: this.pastChatFields(words.slice(0, limit)), mode: 'words', ...(expansionNote ? {note: expansionNote} : {})};
    if (!this.meaning?.ready) return { rows: this.pastChatFields(words.slice(0, limit)), mode: 'words', note: expansionNote || 'Searching by words only: no meaning service is connected.' };
    let meanings = [];
    try { meanings = await this.meaning.search(query, { limit: Math.max(limit, 100), types, signal }); }
    catch (error) { if (signal?.aborted) throw error; return { rows: this.pastChatFields(words.slice(0, limit)), mode: 'words', note: 'Meaning search is unavailable right now (' + error.message + '); these are word matches.' }; }
    const known = new Map(words.map(r => [r.uid, r])), missing = meanings.filter(m => !known.has(m.uid)).map(m => m.uid);
    if (missing.length) {
      const rows = this.visible(this.db.prepare(`SELECT uid, type, id, title FROM docs WHERE uid IN (${missing.map(() => '?').join(',')})`).all(...missing));
      for (const r of rows) known.set(r.uid, { uid: r.uid, type: r.type, id: r.id, title: r.title });
    }
    // A search without types never lists past chats, whichever way they matched.
    const asked = m => types?.length || known.get(m.uid).type !== PAST_CHATS;
    const rows = mergeRanked(words, meanings.filter(m => known.has(m.uid) && asked(m)).map(m => ({ ...known.get(m.uid), similarity: m.similarity })), { limit });
    return { rows: this.pastChatFields(rows), mode: 'words and meaning', ...(expansionNote ? {note: expansionNote} : {}) };
  }
  // A passage read out of a note's PDF (note_chunks) is found as its note: the
  // hit becomes the note, once, at the passage's place in the list.
  passagesAsNotes(rows) {
    const out = [], seen = new Set();
    for (const r of rows) {
      let row = r;
      if (r.type === 'note_chunks') {
        const noteId = this.store.get('note_chunks', r.id)?.note_id, note = noteId && this.store.get('notes', noteId);
        if (!note) continue;
        row = { ...r, uid: note.uid, type: 'notes', id: note.id, title: note.title || note.id, via: 'passage' };
      }
      if (!seen.has(row.uid)) { seen.add(row.uid); out.push(row); }
    }
    return out;
  }
  close() { if (this.closed) return this.closing; this.keepIdentitiesNow(); this.closed = true; clearTimeout(this.spaceTimer); clearTimeout(this.forgetTimer); const current = this.meaning?.close(), closing = [...(this.meaningWorkers || [])].map(worker => worker.close()); this.meaningWorkers?.clear(); this.db.close(); return this.closing = Promise.all([current, this.expansionWorker?.close(), ...closing]); }
}
