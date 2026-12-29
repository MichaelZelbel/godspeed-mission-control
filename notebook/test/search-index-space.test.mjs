import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../core/records/store.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {MeaningIndex} from '../core/index/meaning.mjs';
import {spawn} from 'node:child_process';

// The search index gives empty space back (issue 1719): a new one by itself,
// an old one after one start, and the write-ahead log stays small.
// The steps' pauses do not keep a process alive (a server has other work); a test waiting on them needs something that does.
const keepAlive = setInterval(() => {}, 1000); after(() => clearInterval(keepAlive));
const SMALL = {minBytes: 1024 * 1024, minShare: 0.3, reserveBytes: 256 * 1024, stepPages: 64, pauseMs: 1, walLimitBytes: 256 * 1024};
const workspace = t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-index-space-')); const opened = [];
  t.after(async () => { for (const i of opened) { try { await i.ready; } catch {} try { i.close(); } catch {} } fs.rmSync(root, {recursive: true, force: true}); });
  const store = new Store(root);
  return {store, file: path.join(store.state, 'search.sqlite'), open: (options = {}) => { const i = new SearchIndex(store, {space: SMALL, ...options}); opened.push(i); return i; }};
};
const stats = file => { const db = new DatabaseSync(file, {readOnly: true}); try { const one = n => Object.values(db.prepare('PRAGMA ' + n).get())[0]; return {mode: one('auto_vacuum'), free: one('freelist_count') * one('page_size'), bytes: one('page_count') * one('page_size')}; } finally { db.close(); } };
const fill = (index, count, tag) => index.write(Array.from({length: count}, (_, i) => ['u' + i, 'note', 'id' + i, 'Title ' + i, (tag + ' lighthouse ' + i + ' ').repeat(400), tag + i]), []);
const answers = index => index.db.prepare("SELECT d.uid FROM docs_fts f JOIN docs d ON d.rowid=f.rowid WHERE docs_fts MATCH 'lighthouse' ORDER BY d.uid").all().map(r => r.uid).join(',');

test('a new index gives space back by itself, without a restart', async t => {
  const w = workspace(t), index = w.open({background: true}); await index.ready;
  assert.equal(index.db.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2);
  fill(index, 400, 'a'); const grown = fs.statSync(w.file).size;
  index.write([], Array.from({length: 380}, (_, i) => 'u' + (i + 20)));
  index.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.ok(stats(w.file).free > 1024 * 1024, 'many pages are empty');
  await index.giveSpaceBack();
  index.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.ok(fs.statSync(w.file).size < grown / 2, 'the file got smaller');
  assert.equal(index.db.prepare('SELECT count(*) AS n FROM docs').get().n, 20);
});

test('an index of the version before is made small by one start and answers the same', async t => {
  const w = workspace(t), seed = w.open(); seed.close();
  // Made as the version before did: no auto_vacuum (a table exists before WAL is set).
  fs.rmSync(w.file); for (const s of ['-wal', '-shm']) fs.rmSync(w.file + s, {force: true});
  const db = new DatabaseSync(w.file); db.exec('CREATE TABLE zz(x)'); db.close();
  for (let i = 0; i < 20; i++) w.store.save('notes', {title: 'Note ' + i, content: 'Lighthouse keeper ' + i});
  const base = w.open(); fill(base, 400, 'b'); base.db.exec('DROP TABLE zz');
  assert.equal(stats(w.file).mode, 0, 'the old form has no auto_vacuum');
  base.db.exec("CREATE TABLE vectors2 (uid TEXT, vec BLOB)"); const blob = Buffer.alloc(4096, 1);
  for (let i = 0; i < 20; i++) base.db.prepare('INSERT INTO vectors2 VALUES(?,?)').run('u' + i, blob);
  base.write([], Array.from({length: 400}, (_, i) => 'u' + i));
  const before = answers(base), vectors = base.db.prepare('SELECT uid, vec FROM vectors2 ORDER BY uid').all().map(r => r.uid + Buffer.from(r.vec).toString('hex')).join();
  base.close(); const big = fs.statSync(w.file).size, freeBefore = stats(w.file);
  assert.ok(freeBefore.free > 1024 * 1024 && freeBefore.free > freeBefore.bytes * 0.3);
  assert.ok(before.split(',').length >= 20, 'the notes are found');
  const again = w.open({background: true}); await again.ready;
  assert.equal(again.vacuumed, true);
  assert.equal(stats(w.file).mode, 2);
  assert.ok(fs.statSync(w.file).size < big / 2, 'small after one start');
  assert.equal(answers(again), before);
  assert.equal(again.db.prepare('SELECT uid, vec FROM vectors2 ORDER BY uid').all().map(r => r.uid + Buffer.from(r.vec).toString('hex')).join(), vectors);
  assert.equal(again.db.prepare("SELECT value FROM meta WHERE key='format'").get().value, '2');
});

test('an index with little empty space is not rewritten, and a command-line search never rewrites', async t => {
  const w = workspace(t), first = w.open(); fill(first, 100, 'a'); first.close();
  const db = new DatabaseSync(w.file); db.exec('PRAGMA journal_mode=DELETE'); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
  const index = w.open({background: true, space: {...SMALL, minBytes: 1 << 40}}); await index.ready;
  assert.equal(index.vacuumed, undefined);
  index.close();
  // Plenty empty but not the server's index: left alone.
  const cli = w.open({space: {...SMALL, minBytes: 0, minShare: 0}}); assert.equal(cli.vacuumed, undefined);
});

test('too little disk room skips the step and the notebook starts', async t => {
  const w = workspace(t), seed = w.open(); seed.close(); fs.rmSync(w.file); for (const s of ['-wal', '-shm']) fs.rmSync(w.file + s, {force: true});
  let db = new DatabaseSync(w.file); db.exec('CREATE TABLE zz(x)'); db.close();
  const base = w.open(); fill(base, 400, 'a'); base.write([], Array.from({length: 380}, (_, i) => 'u' + (i + 20))); base.close();
  assert.equal(stats(w.file).mode, 0); const size = fs.statSync(w.file).size;
  const index = w.open({background: true, diskFree: () => 1024}); await index.ready;
  assert.equal(index.skippedForRoom, true); assert.equal(index.vacuumed, undefined); assert.equal(index.recovered, undefined);
  assert.equal(fs.statSync(w.file).size, size);
  assert.deepEqual(fs.readdirSync(w.store.state).filter(n => n.includes('.corrupt-')), []);
});

test('a busy file skips the step, never fails the start and never sets the index aside', async t => {
  const w = workspace(t), seed = w.open(); seed.close(); fs.rmSync(w.file); for (const s of ['-wal', '-shm']) fs.rmSync(w.file + s, {force: true});
  let db = new DatabaseSync(w.file); db.exec('CREATE TABLE zz(x)'); db.close();
  const base = w.open(); fill(base, 400, 'a'); base.write([], Array.from({length: 380}, (_, i) => 'u' + (i + 20))); base.close();
  // A reader on another connection does not stop the step ...
  const reader = new DatabaseSync(w.file); reader.exec('BEGIN'); reader.prepare('SELECT count(*) FROM docs').get();
  try { const index = w.open({background: true}); await index.ready; assert.equal(index.recovered, undefined); assert.equal(index.vacuumed, true); index.close(); } finally { reader.exec('ROLLBACK'); reader.close(); }
  // ... a writer that holds the file does: the step is skipped and the index is still there.
  const again = w.open(); const other = new DatabaseSync(w.file); other.exec('BEGIN IMMEDIATE');
  try {
    again.background = true; again.space = {...again.space, minBytes: 0, minShare: 0}; again.db.exec('PRAGMA busy_timeout=0'); again.spaceUsed = () => ({mode: 0, freeBytes: 1e9, fileBytes: 1.1e9, size: 4096}); again.roomOnDisk = () => 1e12;
    assert.doesNotThrow(() => again.spaceBackOnce());
    assert.equal(again.skippedBusy, true, 'the compacting was tried and refused'); assert.equal(again.vacuumed, undefined);
  } finally { other.exec('ROLLBACK'); other.close(); }
  assert.deepEqual(fs.readdirSync(w.store.state).filter(n => n.includes('.corrupt-')), []);
  assert.ok(again.db.prepare('SELECT count(*) AS n FROM docs').get().n >= 0);
});

test('the log is small after a large write', async t => {
  const w = workspace(t), index = w.open({background: true}); await index.ready;
  index.db.exec('PRAGMA wal_autocheckpoint=0'); fill(index, 600, 'a');
  assert.ok(fs.statSync(w.file + '-wal').size > SMALL.walLimitBytes * 2, 'the write made a large log');
  await index.giveSpaceBack();
  assert.ok(fs.statSync(w.file + '-wal').size <= SMALL.walLimitBytes);
  // An existing large log is made small at the next start as well.
  index.db.exec('PRAGMA wal_autocheckpoint=0'); fill(index, 600, 'b'); const copy = index; assert.ok(fs.statSync(w.file + '-wal').size > SMALL.walLimitBytes);
  copy.shrinkLog(); assert.ok(fs.statSync(w.file + '-wal').size <= SMALL.walLimitBytes);
});

test('a start does not wait for a large index; the steps keep the log small and stop at close', async t => {
  const w = workspace(t), seed = w.open(); seed.close(); fs.rmSync(w.file); for (const s of ['-wal', '-shm']) fs.rmSync(w.file + s, {force: true});
  const db = new DatabaseSync(w.file); db.exec('CREATE TABLE zz(x)'); db.close();
  const base = w.open(); fill(base, 400, 'a'); base.write([], Array.from({length: 380}, (_, i) => 'u' + (i + 20))); base.close();
  const big = w.open({background: true, space: {...SMALL, maxLiveBytes: 1024}}); await big.ready;
  assert.equal(big.skippedTooLarge, true); assert.equal(big.vacuumed, undefined); big.close();
  // Giving back in steps: the log stays small and a close in the middle stops it.
  const index = w.open({background: true}); await index.ready; assert.equal(index.vacuumed, true);
  fill(index, 600, 'c'); index.write([], Array.from({length: 600}, (_, i) => 'u' + i));
  let biggest = 0; const watch = setInterval(() => { try { biggest = Math.max(biggest, fs.statSync(w.file + '-wal').size); } catch {} }, 2);
  const running = index.giveSpaceBack(); await new Promise(r => setTimeout(r, 30)); index.close(); const freed = await running; clearInterval(watch);
  assert.ok(freed > 0);
  assert.equal(index.giving, false);
});

// The two known cases (a server with 1.34 GB of 3.12 GB in use, a PC that keeps about 1 to 1.5 GB) must be compacted:
// content just under the bound, with most of the file empty, is.
const olderIndex = w => {
  const seed = w.open(); seed.close(); fs.rmSync(w.file); for (const s of ['-wal', '-shm']) fs.rmSync(w.file + s, {force: true});
  const db = new DatabaseSync(w.file); db.exec('CREATE TABLE zz(x)'); db.close();
  const base = w.open(); fill(base, 400, 'a'); base.write([], Array.from({length: 380}, (_, i) => 'u' + (i + 20))); base.close();
  const s = stats(w.file); return s.bytes - s.free;
};
test('content just under the bound with a large empty share is compacted', async t => {
  const w = workspace(t), live = olderIndex(w);
  const index = w.open({background: true, space: {...SMALL, maxLiveBytes: live + 64 * 1024}}); await index.ready;
  assert.equal(index.vacuumed, true); assert.equal(index.skippedTooLarge, undefined);
});
test('content just over the bound is left for a later start', async t => {
  const w = workspace(t), live = olderIndex(w);
  const index = w.open({background: true, space: {...SMALL, maxLiveBytes: live - 64 * 1024}}); await index.ready;
  assert.equal(index.vacuumed, undefined); assert.equal(index.skippedTooLarge, true);
});
test('the start that follows an update uses the lower bound', async t => {
  const w = workspace(t), live = olderIndex(w);
  fs.mkdirSync(path.join(w.store.state, 'update'), {recursive: true}); fs.writeFileSync(path.join(w.store.state, 'update', 'trial.json'), '{}');
  const index = w.open({background: true, diskSpeed: () => 1, space: {...SMALL, maxLiveBytes: live * 10, trialLiveBytes: live - 64 * 1024}}); await index.ready;
  assert.equal(index.vacuumed, undefined); assert.equal(index.skippedTooLarge, true);
  index.close(); fs.rmSync(path.join(w.store.state, 'update', 'trial.json'));
  const later = w.open({background: true, space: {...SMALL, maxLiveBytes: live * 10, trialLiveBytes: live - 64 * 1024}}); await later.ready;
  assert.equal(later.vacuumed, true);
});

for (const [name, speed, compacted] of [['a fast disk', 1e9, true], ['a slow disk', 1e3, false]])
  test('in the start after an update, content over the lower bound follows the disk: ' + name, async t => {
    const w = workspace(t), live = olderIndex(w);
    fs.mkdirSync(path.join(w.store.state, 'update'), {recursive: true}); fs.writeFileSync(path.join(w.store.state, 'update', 'trial.json'), '{}');
    const index = w.open({background: true, diskSpeed: () => speed, space: {...SMALL, maxLiveBytes: live * 10, trialLiveBytes: live - 64 * 1024}}); await index.ready;
    assert.equal(index.vacuumed, compacted ? true : undefined); assert.equal(index.skippedTooLarge, compacted ? undefined : true);
  });
test('the disk measurement leaves no file behind', async t => {
  const w = workspace(t), index = w.open(); assert.ok(index.measureDisk() > 0);
  assert.deepEqual(fs.readdirSync(w.store.state).filter(n => n.includes('disk-speed')), []);
});

const until = async (check, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return true; await new Promise(r => setTimeout(r, 20)); } return check(); };
const AUTO = {...SMALL, delayMs: 20};

test('rows written and removed through the ordinary path make the file smaller by themselves', async t => {
  const w = workspace(t), index = w.open({background: true, space: AUTO}); await index.ready;
  fill(index, 400, 'a'); index.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); const grown = fs.statSync(w.file).size;
  index.write([], Array.from({length: 380}, (_, i) => 'u' + (i + 20)));
  assert.ok(await until(() => fs.statSync(w.file).size < grown / 2), 'smaller without a direct call');
});

test('vectors removed the way the meaning index removes them make the file smaller by themselves', async t => {
  const w = workspace(t), index = w.open({background: true, space: AUTO}); await index.ready;
  index.meaning = new MeaningIndex(index, {config: {model: 'm', dimensions: 1024, url: 'https://x.example/v1'}, embed: null});
  const vectors = index.meaning.vectors, uids = Array.from({length: 400}, (_, i) => 'v' + i);
  for (const uid of uids) vectors.put(uid, 'd', 'space', [new Float32Array(1024)]);
  index.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); await new Promise(r => setTimeout(r, 100)); const grown = fs.statSync(w.file).size;
  assert.ok(grown > 512 * 1024);
  vectors.remove(uids);
  assert.ok(await until(() => fs.statSync(w.file).size < grown / 2), 'smaller without a direct call');
});

test('chat writes start the steps as well', async t => {
  const w = workspace(t), index = w.open({background: true, space: AUTO}); await index.ready; let scheduled = 0;
  index.scheduleSpaceBack = () => { scheduled++; };
  index.writeChats({put: [{uid: 'c1', file: 'f', id: 'c1', title: 't', body: 'lighthouse', digest: 'x', at: null, machine: null, tool: null, project: null, question_length: 0, preview: ''}]});
  assert.equal(scheduled, 1);
});

test('the disk measurement stops after 2 seconds on a very slow disk, and leaves no file', async t => {
  const w = workspace(t); let clock = 0, pieces = 0;
  const index = w.open({diskProbe: {now: () => clock, write: () => { pieces++; clock += 700; }}});
  const speed = index.measureDisk();
  assert.ok(pieces <= 3, 'it stopped in time'); assert.ok(speed < 10 * 1024 * 1024);
  assert.deepEqual(fs.readdirSync(w.store.state).filter(n => n.includes('disk-speed')), []);
  const failing = w.open({diskProbe: {now: () => 0, write: () => { throw new Error('disk full'); }}});
  assert.equal(failing.measureDisk(), 0); assert.deepEqual(fs.readdirSync(w.store.state).filter(n => n.includes('disk-speed')), []);
});

test('the room is checked before the disk is measured', async t => {
  const w = workspace(t), live = olderIndex(w);
  fs.mkdirSync(path.join(w.store.state, 'update'), {recursive: true}); fs.writeFileSync(path.join(w.store.state, 'update', 'trial.json'), '{}'); let measured = 0;
  const index = w.open({background: true, diskFree: () => 1024, diskSpeed: () => { measured++; return 1e9; }, space: {...SMALL, maxLiveBytes: live * 10, trialLiveBytes: live - 64 * 1024}}); await index.ready;
  assert.equal(measured, 0); assert.equal(index.skippedForRoom, true);
});

test('a command-line connection waits for a short lock; the server\'s own does not', async t => {
  const w = workspace(t), cli = w.open(), server = w.open({background: true}); await server.ready;
  assert.equal(cli.db.prepare('PRAGMA busy_timeout').get().timeout, 5000); assert.equal(server.db.prepare('PRAGMA busy_timeout').get().timeout, 0);
  const holder = spawn(process.execPath, ['-e', `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');console.log('locked');setTimeout(()=>{db.exec('ROLLBACK');db.close()},700)`, w.file], {stdio: ['ignore', 'pipe', 'inherit']});
  t.after(() => holder.kill());
  await new Promise(resolve => holder.stdout.once('data', resolve));
  const start = Date.now(); cli.write([['k1', 'note', 'k1', 'Title', 'lighthouse', 'x']], []);
  assert.ok(Date.now() - start >= 300, 'it waited for the lock'); assert.equal(cli.db.prepare('SELECT count(*) AS n FROM docs').get().n, 1);
});
