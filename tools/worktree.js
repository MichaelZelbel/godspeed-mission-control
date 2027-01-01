#!/usr/bin/env node
'use strict';
//
// worktree.js - the working copies your mission control makes for itself, kept out of the folder
// where your own projects live. Type it as `mc-worktree`.
//
// WHY THIS EXISTS. An assistant that works on a project makes a second copy of it, so your own
// copy keeps whatever you had open. Git calls that a worktree, and until now each one was made
// next to the project, inside `dev/`. On 31 December 2026 that folder held 160 of them, 11 with
// unsaved changes in them, mixed in with the projects themselves, with media and with scratch
// folders. Nobody could tell by looking which directory was a project and which was left over
// from a job that finished in August.
//
// So every copy this program makes goes in one place outside `dev/`, grouped by project:
//
//   <mission control>/.godspeed/worktrees/<project>-<id>/<name>    the copies
//   <mission control>/.godspeed/worktree-records/<id>.json         who owns each one, and how to get its work back
//
// That folder is ignored by Git and is not copied to your notebook, so a record is local to this
// computer, which is where the ownership of a running job belongs.
//
// WHAT IT WILL NEVER DO. It removes a copy only when every one of these is true, checked again in
// the second before the removal:
//   - this program made the copy and the record names that exact registered path
//   - the job that owns it is finished: a work item that is verified, or an interactive session
//     that said so itself
//   - Git has no operation in flight there, no lock, and no lock flag on the worktree
//   - there is no file change of any kind, untracked and ignored files included (an installed
//     dependency folder is ignored by Git and is still a day of somebody's bandwidth)
//   - the exact commit the copy is on can be fetched back: it is on a remote ref read in this
//     same run, or in a bundle outside the copy that `git bundle verify` accepted
// Anything else keeps its files, and the answer says where the copy is and what stopped it.
// Removal is `git worktree remove` without `--force`, and the branch stays.
//
// Commands:
//   new --repo <dir> --name <name> [--branch <b>] [--owner work:<ID>|session:<who>]
//   list [--json]
//   done <path|id> [--remote <name>] [--bundle <file>]
//   reconcile [--remote <name>] [--bundle <file>]
//   preview [--dev <dir>] [--json]        what is in your projects folder now, read only
//   plan <path> [<path>...] [--backup <dir>]   write down an approval for exactly these copies
//   move --plan <id>                      carry out an approved move
//   backup <path> --to <dir>              a local copy of a copy, and proof that it is readable

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const L = require(path.join(__dirname, 'mc-cards.js'));
const UG = require(path.join(__dirname, 'unattended-git.cjs'));

const { die, say, oneLine } = L;
const GODSPEED = L.godspeedRoot(__filename);
const STATE = path.join(GODSPEED, '.godspeed');
const COPIES = path.join(STATE, 'worktrees');
const RECORDS = path.join(STATE, 'worktree-records');
const PLANS = path.join(STATE, 'worktree-plans');
const now = () => process.env.GODSPEED_NOW || new Date().toISOString();

// ---------------------------------------------------------------- git

// Every Git call here runs with no sign-in window, because most of them run while nobody is
// watching (tools/unattended-git.cjs says why). Every call also carries `--no-optional-locks`:
// Git's own name for "no side effect nobody asked for", such as rewriting the index just to
// record that it looked at a file's mtime. It changes nothing a command needs to do its own job
// (a commit, a push, a worktree move all still write what they must), so it is always on, not
// only during a look that is meant to be read-only.
function git(args, opts = {}) {
  const r = spawnSync(...UG.quietGit(['--no-optional-locks', ...args], Object.assign({ encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, opts)));
  return {
    status: r.error ? 127 : (r.status === null ? 1 : r.status),
    out: String(r.stdout || ''),
    err: r.error ? String(r.error.message) : String(r.stderr || ''),
  };
}
const gitIn = (dir, args, opts) => git(['-C', dir, ...args], opts);
const gitSay = (dir, args) => { const r = gitIn(dir, args); return r.status === 0 ? r.out.trim() : ''; };

// `git worktree list --porcelain -z` as objects. A field is NUL-terminated and a record starts at
// each `worktree` field, so an empty field between records needs no handling of its own.
function worktrees(dir) {
  const r = gitIn(dir, ['worktree', 'list', '--porcelain', '-z']);
  if (r.status !== 0) return { error: oneLine(r.err) || 'Git could not list the worktrees', list: [] };
  const list = [];
  let at = null;
  for (const field of r.out.split('\0')) {
    if (!field) continue;
    const sp = field.indexOf(' ');
    const key = sp === -1 ? field : field.slice(0, sp);
    const value = sp === -1 ? '' : field.slice(sp + 1);
    if (key === 'worktree') { at = { path: value, flags: [] }; list.push(at); continue; }
    if (!at) continue;
    if (key === 'HEAD') at.head = value;
    else if (key === 'branch') at.branch = value;
    else { at.flags.push(key); at[key] = value || true; }
  }
  return { error: null, list };
}

// Every file change of any kind, including the ones Git is told to ignore. `-uall` names each
// untracked file rather than its folder, so nothing hides inside a directory name.
function fileChanges(dir) {
  const r = gitIn(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=traditional']);
  if (r.status !== 0) return { error: oneLine(r.err) || 'Git could not read the status', entries: [] };
  const fields = r.out.split('\0');
  const entries = [];
  for (let i = 0; i < fields.length; i++) {
    const e = fields[i];
    if (!e) continue;
    entries.push(e);
    if (/^[RC]/.test(e)) i++; // a rename carries the old name in the next field
  }
  return { error: null, entries };
}

// Is Git in the middle of something here, or holding a lock? `--git-path` answers for a linked
// worktree too, which is what every copy this program makes is.
function gitStopper(dir) {
  if (UG.gitBusy(dir)) return 'Git has a rebase, merge, cherry-pick or revert in flight there';
  for (const name of ['index.lock', 'HEAD.lock', 'config.lock']) {
    const p = gitSay(dir, ['rev-parse', '--git-path', name]);
    if (p && fs.existsSync(path.resolve(dir, p))) return `Git is holding ${name} there`;
  }
  return null;
}

// ---------------------------------------------------------------- paths

const slash = (p) => String(p || '').split(path.sep).join('/');
const sameName = (p) => (process.platform === 'win32' ? slash(p).toLowerCase() : slash(p));
// A Buffer is hashed as the bytes it is. A string passed here is always a short label (a path, a
// tree sha), never file content, so it is hashed as UTF-8 text. File content must always arrive
// as a Buffer: `String(buffer)` decodes it as UTF-8 first, and two different binary files that
// decode to the same mangled text (any non-UTF-8 byte becomes the same replacement character)
// would then wrongly hash equal, which is exactly the byte-for-byte proof this exists to give.
const digest = (data) => crypto.createHash('sha256').update(Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')).digest('hex');
function realOrNull(p) { try { return fs.realpathSync(p); } catch (e) { return null; } }

// Is this path at or below that root? Compared as text, because `path.relative` on Windows
// treats letter case inconsistently, and this answer decides whether a removal may happen.
function inside(root, p) {
  const a = sameName(path.resolve(root)).replace(/\/+$/, '');
  const b = sameName(path.resolve(p)).replace(/\/+$/, '');
  return b === a || b.startsWith(a + '/');
}

// The real path of a folder, or of the deepest part of it that does exist, so two paths are
// always compared after their links have been followed, even before the folder is made.
function realish(p) {
  const tail = [];
  let at = path.resolve(p);
  for (;;) {
    const r = realOrNull(at);
    if (r) return path.join(r, ...tail.reverse());
    const up = path.dirname(at);
    if (up === at) return path.resolve(p);
    tail.push(path.basename(at));
    at = up;
  }
}
const copiesRoot = () => realish(COPIES);

// A link anywhere on the way to a destination can put a write outside the allowed root, however
// well the destination itself reads, so nothing is created below one.
function linkOnTheWay(root, dest) {
  const steps = [];
  let at = dest;
  while (at !== root && inside(root, at)) { steps.push(at); const up = path.dirname(at); if (up === at) break; at = up; }
  for (const p of steps.reverse()) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { continue; }
    if (st.isSymbolicLink()) return p;
  }
  return null;
}

// The same question with no fixed root at all: a backup can go to any folder the person names, so
// this walks from the destination itself up to the filesystem root, checking every level that
// exists (whether the destination itself, or an ancestor it would be made under) for being a
// link. Used before a byte of a backup is written, because a link partway up a path a person
// typed sends the files somewhere nobody chose.
function linkAnywhere(dest) {
  let at = path.resolve(dest);
  for (;;) {
    let st;
    try { st = fs.lstatSync(at); } catch (e) { st = null; }
    if (st && st.isSymbolicLink()) return at;
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
}

// Two projects can carry the same folder name, so the name of the place a copy goes carries a
// short piece of the repository's own Git folder as well. Same name, different project, different
// place, on every computer and after any restart.
function projectKey(commonDir, repoRoot) {
  const plain = path.basename(repoRoot).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'project';
  return `${plain}-${digest(sameName(commonDir)).slice(0, 8)}`;
}

function safeName(name) {
  const s = String(name || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(s)) {
    die(`"${s}" is not a name for a copy (letters, digits, dot, dash, underscore, up to 81 characters)`);
  }
  return s;
}

// ---------------------------------------------------------------- the records

const recordId = (p) => digest(sameName(p)).slice(0, 12);

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file); // one rename, so a reader never sees half a record
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
const recordFile = (id) => path.join(RECORDS, `${id}.json`);
function allRecords() {
  if (!fs.existsSync(RECORDS)) return [];
  return fs.readdirSync(RECORDS).filter(f => f.endsWith('.json')).sort()
    .map(f => readJson(path.join(RECORDS, f))).filter(r => r && r.path && r.id);
}
function findRecord(what) {
  const direct = readJson(recordFile(String(what || '').replace(/[^a-f0-9]/g, '')));
  if (direct) return direct;
  const real = realOrNull(what) || path.resolve(String(what || ''));
  const byPath = readJson(recordFile(recordId(real)));
  if (byPath) return byPath;
  return allRecords().find(r => sameName(r.path) === sameName(real)) || null;
}

// ---------------------------------------------------------------- the owning job

// The one durable answer about a managed run is its work card: `verified` means a check that was
// not the runner passed (tools/work.js says why that is the only status that closes anything).
// A copy an interactive session owns has no such record, so it is released only when that session
// says in so many words that it is finished, and never by the reconciliation.
function ownerStopper(rec) {
  const owner = String(rec.owner || '');
  if (owner.startsWith('work:')) {
    const id = owner.slice(5);
    const card = path.join(GODSPEED, 'work', `${id}.md`);
    if (!fs.existsSync(card)) return `its work item ${id} is not on the register any more, so nothing proves the job ended`;
    const c = L.parseCard(L.readText(card));
    if (c.f.STATUS !== 'verified') return `its work item ${id} is ${c.f.STATUS || 'unreadable'}, not verified`;
    const lease = (c.f.LEASE || '').match(/^(\S+) until (\S+)$/);
    if (lease && lease[2] > now()) return `a runner holds ${id} until ${lease[2]}`;
    return null;
  }
  if (owner.startsWith('session:')) {
    if (!rec.finished) return 'an interactive session owns it and has not said that its task is done';
    return null;
  }
  return `its owner is written "${owner || '(none)'}", which names no job`;
}

// ---------------------------------------------------------------- getting the work back

// How long a read of a remote may take before it counts as having failed. A hung network call
// must end the question, not the program: a read that times out answers "not recoverable", the
// same as any other failure to reach the remote, and the copy it was asked about is kept. A test
// can make this short with GODSPEED_WORKTREE_REMOTE_TIMEOUT_MS; nothing else should.
const REMOTE_READ_TIMEOUT_MS = Number(process.env.GODSPEED_WORKTREE_REMOTE_TIMEOUT_MS) || 20000;

// Does this bundle carry a complete history, needing nothing the receiver does not already have
// in it? `git bundle verify` run from a repository that already holds every object proves nothing
// about the bundle on its own: that repository satisfies any prerequisite trivially, complete
// bundle or not. The one honest signal from a self-contained run of it is the sentence Git prints
// for a bundle with no prerequisites at all.
function bundleIsComplete(dir, file) {
  const r = gitIn(dir, ['bundle', 'verify', file]);
  if (r.status !== 0) return { ok: false, why: `Git did not accept the bundle: ${oneLine(r.err) || oneLine(r.out)}` };
  if (!/complete history/i.test(r.out)) return { ok: false, why: 'the bundle is not a complete history on its own, so a receiver with nothing of this project yet would still be missing objects it needs' };
  return { ok: true };
}

// A bundle unpacked into a brand new, empty repository that shares no object store with the copy
// it came from: the one way to prove the bundle itself holds what it claims, rather than trusting
// a question asked of the very place that already has every object. The repository is always
// removed again; call the returned `close()` when done with it, success or failure alike.
function freshRepoFromBundle(file) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-bundle-check-'));
  const close = () => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* best effort */ } };
  const dest = path.join(tmp, 'check.git');
  const r = gitIn(tmp, ['clone', '--quiet', '--bare', '--', file, dest]);
  if (r.status !== 0) return { ok: false, why: `Git could not unpack the bundle into an empty repository: ${oneLine(r.err) || oneLine(r.out)}`, close };
  return { ok: true, repo: dest, close };
}

// Can the exact commit the copy is on be fetched again, independently of the copy itself? Two
// honest answers: a remote ref read in this same run that is that commit or descends from it, or
// a bundle outside the copy that is a complete, prerequisite-free history and that Git has just
// verified carries the commit. Anything else is a guess, and a guess is not a backup.
function tipIsRecoverable(dir, tip, opts) {
  const remote = opts.remote || 'origin';
  const bundle = opts.bundle || '';
  if (bundle) {
    const file = realOrNull(bundle);
    if (!file) return { ok: false, why: `the bundle ${bundle} is not on this computer` };
    if (inside(realOrNull(dir) || dir, file)) return { ok: false, why: 'the bundle is inside the copy it is meant to save, so removing the copy removes it too' };
    const complete = bundleIsComplete(dir, file);
    if (!complete.ok) return complete;
    const heads = gitIn(dir, ['bundle', 'list-heads', file]);
    const carries = heads.status === 0 && heads.out.split('\n').some(l => l.trim().split(/\s+/)[0] === tip);
    if (!carries) return { ok: false, why: `the verified bundle does not carry ${tip.slice(0, 12)}` };
    return { ok: true, why: `the bundle ${slash(file)} is a complete history carrying ${tip.slice(0, 12)} and Git verified it` };
  }
  if (!gitSay(dir, ['remote', 'get-url', remote])) return { ok: false, why: `there is no remote called ${remote} and no bundle was named, so the commit is only on this computer` };
  const ls = gitIn(dir, ['ls-remote', '--heads', '--tags', remote], { timeout: REMOTE_READ_TIMEOUT_MS });
  if (ls.status !== 0) {
    const why = /ETIMEDOUT/.test(ls.err) ? `no answer within ${REMOTE_READ_TIMEOUT_MS / 1000}s` : (oneLine(ls.err) || 'no answer');
    return { ok: false, why: `the remote ${remote} could not be read just now: ${why}` };
  }
  const shas = ls.out.split('\n').map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
  if (shas.includes(tip)) return { ok: true, why: `${remote} has ${tip.slice(0, 12)} itself, read in this run` };
  for (const sha of shas) {
    if (gitIn(dir, ['cat-file', '-e', `${sha}^{commit}`]).status !== 0) continue;
    if (gitIn(dir, ['merge-base', '--is-ancestor', tip, sha]).status === 0) {
      return { ok: true, why: `${remote} has ${sha.slice(0, 12)}, which carries ${tip.slice(0, 12)}, read in this run` };
    }
  }
  return { ok: false, why: `no ref on ${remote} carries ${tip.slice(0, 12)}, so removing the copy would lose that commit` };
}

// ---------------------------------------------------------------- is this copy releasable

// Everything local that must be true before a copy is removed, with no network and no bundle
// read: ownership, Git's own registration and lock state, and every file change of any kind. It
// returns the reasons it is not, so the answer can name them, and it is cheap enough to run twice
// in the same release, once before the one network or bundle read and once right after, so that
// something which changed underneath that read is still caught.
function localReleaseStoppers(rec) {
  const out = [];
  if (rec.released) return { out, real: null, tip: null };
  if (rec.migrated) return { out: ['it was moved here from your projects folder, and a copy that was moved is never released by itself'], real: null, tip: null };
  const real = realOrNull(rec.path);
  if (!real) return { out: [`there is nothing at ${slash(rec.path)} any more`], real: null, tip: null };
  if (sameName(real) !== sameName(rec.path)) out.push(`${slash(rec.path)} now leads to ${slash(real)}, which is not the path the record names`);
  if (!inside(copiesRoot(), real)) out.push(`${slash(real)} is outside ${slash(COPIES)}, so this program does not own it`);

  const ownerWhy = ownerStopper(rec);
  if (ownerWhy) out.push(ownerWhy);

  const repo = rec.repository && fs.existsSync(rec.repository) ? rec.repository : real;
  const wt = worktrees(repo);
  if (wt.error) out.push(wt.error);
  const mine = wt.list.find(w => sameName(realOrNull(w.path) || w.path) === sameName(real));
  if (!wt.error && !mine) out.push(`Git does not have ${slash(real)} on its list of worktrees any more`);
  if (mine && mine.locked) out.push(`Git has that worktree locked${typeof mine.locked === 'string' ? `: ${mine.locked}` : ''}`);
  if (mine && mine.prunable) out.push('Git calls that worktree prunable, so its registration no longer matches what is there');

  const stopper = gitStopper(real);
  if (stopper) out.push(stopper);

  const changes = fileChanges(real);
  if (changes.error) out.push(changes.error);
  if (changes.entries.length) {
    const some = changes.entries.slice(0, 3).map(e => e.replace(/\s+/g, ' ').trim()).join(', ');
    out.push(`it holds ${changes.entries.length} file change${changes.entries.length === 1 ? '' : 's'} (${some}${changes.entries.length > 3 ? ', and more' : ''})`);
  }

  const tip = gitSay(real, ['rev-parse', 'HEAD']);
  if (!tip) out.push('the commit the copy is on could not be read');
  if (rec.tip && tip && rec.tip !== tip) out.push(`the copy moved from ${rec.tip.slice(0, 12)} to ${tip.slice(0, 12)} since it was marked finished`);
  return { out, real, tip };
}

// Removal itself. Three steps, in this order on purpose: the local checks, which are fast; the one
// network or bundle read, which is the only slow or flaky part and is never repeated; and the
// local checks again, immediately before `git worktree remove`. That last, cheap recheck exists
// because the slow step in the middle is a window: a file can be added, or an ignored dependency
// installed, while this program is waiting on a remote, and the status read before that wait
// started would otherwise wave it through. Removal is without `--force`, and the branch and its
// commits stay where they are.
function release(rec, opts) {
  const before = localReleaseStoppers(rec);
  if (before.out.length || !before.real) return { released: false, reasons: before.out.length ? before.out : ['there is nothing at that path any more'] };
  const back = tipIsRecoverable(before.real, before.tip, opts);
  if (!back.ok) return { released: false, reasons: [back.why] };
  const after = localReleaseStoppers(Object.assign({}, rec, { tip: rec.tip || before.tip }));
  if (after.out.length || !after.real) return { released: false, reasons: after.out.length ? after.out : ['there is nothing at that path any more'] };
  const real = after.real, tip = after.tip;
  const repo = rec.repository && fs.existsSync(rec.repository) ? rec.repository : real;
  const r = gitIn(repo, ['worktree', 'remove', '--', real]);
  if (r.status !== 0) return { released: false, reasons: [`Git would not remove it: ${oneLine(r.err) || oneLine(r.out)}`] };
  rec.released = now();
  rec.releasedTip = tip;
  rec.recoverable = back.why || '';
  writeJson(recordFile(rec.id), rec);
  return { released: true, reasons: [], tip };
}

// ---------------------------------------------------------------- new

function cmdNew(a) {
  const repoArg = a.repo || a._[0] || die('usage: mc-worktree new --repo <project folder> --name <name>');
  const repoReal = realOrNull(repoArg) || die(`there is no folder at ${repoArg}`);
  if (gitIn(repoReal, ['rev-parse', '--is-inside-work-tree']).out.trim() !== 'true') die(`${slash(repoReal)} is not a Git project`);
  const top = gitSay(repoReal, ['rev-parse', '--show-toplevel']);
  const repoRoot = realOrNull(top) || repoReal;
  const commonDir = realOrNull(gitSay(repoReal, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) || repoRoot;
  // An empty --name is a name a script worked out and got wrong. Falling back to the project's own
  // name would make a copy under a name nobody asked for, so it is refused instead.
  if (a.name !== undefined && !String(a.name).trim()) die('--name was given with nothing in it');
  const name = safeName(a.name || a._[1] || path.basename(repoRoot));
  const owner = oneLine(a.owner || `session:${process.env.USER || process.env.USERNAME || 'someone'}`);
  if (!/^(work:[A-Za-z0-9._-]+|session:[A-Za-z0-9._@-]+)$/.test(owner)) die('--owner is work:<ID> or session:<who>');

  const home = path.join(COPIES, projectKey(commonDir, repoRoot));
  const dest = path.join(home, name);
  if (!inside(copiesRoot(), dest)) die(`${slash(dest)} would be outside ${slash(COPIES)}`);
  fs.mkdirSync(home, { recursive: true });
  const link = linkOnTheWay(copiesRoot(), dest);
  if (link) die(`${slash(link)} is a link, and a copy is never written below one`);
  if (fs.existsSync(dest)) die(`${slash(dest)} is already there. Nothing was changed. Pick another name, or use the copy that is there.`);

  // Two requests in the same second must not both start a worktree at this path. A directory is
  // made or it is not; there is no half of one, on Windows or anywhere else.
  const claim = `${dest}.claim`;
  try { fs.mkdirSync(claim); } catch (e) {
    die(`another request is making ${slash(dest)} right now. Nothing was changed.`);
  }
  let added;
  try {
    const branch = oneLine(a.branch || '');
    const args = ['worktree', 'add'];
    if (branch) args.push('-b', branch);
    args.push('--', dest);
    if (a.commit) args.push(oneLine(a.commit));
    added = gitIn(repoRoot, args);
  } finally {
    try { fs.rmdirSync(claim); } catch (e) { /* the claim is a courtesy, not a promise */ }
  }
  if (added.status !== 0) die(`Git would not make the copy: ${oneLine(added.err) || oneLine(added.out)}`);

  const real = realOrNull(dest) || dest;
  const rec = {
    id: recordId(real),
    path: slash(real),
    repository: slash(repoRoot),
    gitCommonDir: slash(commonDir),
    project: projectKey(commonDir, repoRoot),
    branch: gitSay(real, ['rev-parse', '--abbrev-ref', 'HEAD']),
    tip: gitSay(real, ['rev-parse', 'HEAD']),
    owner,
    created: now(),
    finished: null,
    released: null,
  };
  try {
    writeJson(recordFile(rec.id), rec);
  } catch (e) {
    // A job that cannot write its own record still has its copy, and the copy is kept. The one
    // thing that must not happen is a copy nobody can find again.
    say(`${slash(real)}`);
    say(`The copy is there and is being kept, but its record could not be written (${oneLine(e.message)}), so nothing will release it by itself.`);
    process.exit(0);
  }
  say(slash(real));
  if (!a.quiet) say(`Made for ${owner}, on branch ${rec.branch}, from ${slash(repoRoot)}.`);
}

// ---------------------------------------------------------------- list

function cmdList(a) {
  const rows = allRecords().map(rec => {
    const real = realOrNull(rec.path);
    const wt = rec.repository && fs.existsSync(rec.repository) ? worktrees(rec.repository) : { list: [] };
    const known = wt.list.some(w => sameName(realOrNull(w.path) || w.path) === sameName(real || rec.path));
    return Object.assign({}, rec, { there: !!real, registeredWithGit: known });
  });
  if (a.json) { say(JSON.stringify(rows, null, 2)); return; }
  const open = rows.filter(r => !r.released);
  if (!open.length) { say('No working copies of your own are open.'); return; }
  for (const r of open) {
    const state = !r.there ? 'gone from the disk' : r.registeredWithGit ? 'registered with Git' : 'not on Git\'s list';
    say(`${r.id}  ${r.path}`);
    say(`        branch ${r.branch || '(none)'}, for ${r.owner}, ${state}${r.finished ? ', marked finished' : ''}${r.migrated ? ', moved here from your projects folder' : ''}`);
  }
}

// ---------------------------------------------------------------- done and reconcile

function cmdDone(a) {
  const rec = findRecord(a._[0] || die('usage: mc-worktree done <path or id>')) || die('no working copy of this program is recorded there');
  if (rec.released) { say(`${slash(rec.path)} was already released on ${rec.released}. Nothing to do.`); return; }
  if (!rec.finished) {
    rec.finished = now();
    rec.tip = gitSay(realOrNull(rec.path) || rec.path, ['rev-parse', 'HEAD']) || rec.tip;
    writeJson(recordFile(rec.id), rec);
  }
  const r = release(rec, { remote: a.remote, bundle: a.bundle });
  if (r.released) { say(`Released ${slash(rec.path)}. The branch ${rec.branch || ''} and its commits are untouched${rec.recoverable ? ` (${rec.recoverable})` : ''}.`); return; }
  say(`Kept ${slash(rec.path)}:`);
  for (const why of r.reasons) say(`  - ${why}`);
  process.exitCode = 3;
}

function cmdReconcile(a) {
  const records = allRecords().filter(r => !r.released);
  let released = 0, kept = 0;
  for (const rec of records) {
    // A job that ended while nobody was looking is finished the moment its work card says so.
    if (!rec.finished && String(rec.owner || '').startsWith('work:') && !ownerStopper(rec)) {
      rec.finished = now();
      rec.tip = gitSay(realOrNull(rec.path) || rec.path, ['rev-parse', 'HEAD']) || rec.tip;
      writeJson(recordFile(rec.id), rec);
    }
    // Every copy that is not released is named with the reason, the job still running included.
    // A copy nobody mentions is a copy nobody can find.
    const r = release(rec, { remote: a.remote, bundle: a.bundle });
    if (r.released) { released++; say(`Released ${slash(rec.path)}.`); continue; }
    kept++;
    say(`Kept ${slash(rec.path)}:`);
    for (const why of r.reasons) say(`  - ${why}`);
  }
  if (!records.length) say('There are no working copies of your own open.');
  else say(`${released} released, ${kept} kept.`);
}

// ---------------------------------------------------------------- preview

// What a copy looks like from outside: where it is, what it is on, and the two things that decide
// whether it can be moved at all. Reads only.
function look(wt, repo) {
  const real = realOrNull(wt.path);
  const out = {
    path: slash(wt.path), real: real ? slash(real) : null, branch: wt.branch ? wt.branch.replace('refs/heads/', '') : '',
    head: wt.head || '', main: false, flags: wt.flags.slice(), changes: [], notes: [], movable: false,
  };
  if (!real) { out.notes.push('there is nothing at that path now'); return out; }
  // `repo` is the project itself, which Git lists first. Everything else is a copy of it.
  out.main = sameName(repo) === sameName(real);
  if (out.main) { out.notes.push('this is the project itself, not a copy, so it stays where it is'); return out; }
  if (wt.locked) out.notes.push('Git has it locked');
  if (wt.prunable) out.notes.push('Git calls it prunable');
  const stopper = gitStopper(real);
  if (stopper) out.notes.push(stopper);
  const changes = fileChanges(real);
  if (changes.error) out.notes.push(changes.error);
  out.changes = changes.entries.map(e => e.replace(/\s+/g, ' ').trim());
  if (out.changes.length) out.notes.push(`${out.changes.length} file change${out.changes.length === 1 ? '' : 's'}, untracked and ignored files included, which need a backup before anything moves`);
  // This is a cached, offline signal, read with no network: whether this computer's own last
  // look at the remote (whenever that was) recorded a ref for this branch. It can say "known" for
  // a remote that has since moved, and it can say "not known" for a remote that has the commit but
  // that this computer has never fetched from. Approving a move checks the remote itself instead.
  const remote = gitSay(real, ['remote', 'get-url', 'origin']);
  const upstream = out.branch ? gitSay(real, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${out.branch}`]) : '';
  if (!remote) out.notes.push('it has no remote, so its commits may be on this computer only (approving a move will check for certain)');
  else if (!upstream) out.notes.push(`this computer's last offline record of origin/${out.branch} is empty, so its commits may be on this computer only (approving a move will check the remote itself)`);
  else out.notes.push(`as of this computer's last offline record, origin/${out.branch} had this commit or a later one (not a live check; approving a move checks the remote itself)`);
  out.movable = !stopper && !wt.locked && !wt.prunable;
  return out;
}

// What Git itself says about one exact path, named directly rather than found by scanning a
// folder. `plan` and `move` both use this instead of re-running the whole directory walk and
// matching the result back to a path by string equality: the path is already known, and asking
// Git about it directly, from itself, is the one way to avoid guessing which repository or which
// projects-folder root it belongs under, for a worktree a level deep or ten levels deep alike.
function identify(real) {
  const top = gitSay(real, ['rev-parse', '--show-toplevel']);
  if (!top) return { error: `${slash(real)} is not a Git working tree` };
  const commonDir = realOrNull(gitSay(real, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (!commonDir) return { error: `${slash(real)}'s Git folder could not be read` };
  const wt = worktrees(real);
  if (wt.error) return { error: wt.error };
  const repo = wt.list.length ? (realOrNull(wt.list[0].path) || wt.list[0].path) : null;
  if (!repo) return { error: 'Git has no worktree registered for it' };
  const mine = wt.list.find(w => sameName(realOrNull(w.path) || w.path) === sameName(real));
  if (!mine) return { error: `${slash(real)} is a Git working tree, but is not on the list Git itself gives for its own project` };
  const row = look(mine, repo);
  row.repository = slash(repo);
  row.gitCommonDir = slash(commonDir);
  row.managed = !!findRecord(real);
  return { row };
}

function devRoots(a) {
  const dev = a.dev ? [realOrNull(a.dev) || path.resolve(a.dev)] : [path.join(GODSPEED, 'dev')];
  return dev.filter(d => d && fs.existsSync(d));
}

// Every Git repository in or under the projects folder, and for each one the worktrees Git has
// registered for it. A standalone clone with no extra worktree is simply a project with one entry,
// which the report then leaves alone. The walk does not step inside a Git working tree it already
// found: a project's own folders are its own business, never a place to go looking for more.
function registeredUnder(dev) {
  const seen = new Map();
  const consider = (dir) => {
    const top = gitSay(dir, ['rev-parse', '--show-toplevel']);
    if (!top) return false;
    const common = realOrNull(gitSay(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
    if (!common) return false;
    if (seen.has(sameName(common))) return true;
    const wt = worktrees(dir);
    // Git lists the project itself first, whichever of its copies the question was asked from.
    // Asking the copy where its own top folder is would name the copy, and then a copy of
    // "menerio" filed under the name of another copy, which is exactly the confusion this is for.
    const main = wt.list.length ? realOrNull(wt.list[0].path) : null;
    seen.set(sameName(common), { repo: main || realOrNull(top) || top, commonDir: common, error: wt.error, list: wt.list });
    return true;
  };
  const walk = (at) => {
    let names;
    try { names = fs.readdirSync(at).sort(); } catch (e) { return; }
    for (const name of names) {
      if (name === 'node_modules') continue; // never worth a scan, and never where a worktree lives
      const p = path.join(at, name);
      let st; try { st = fs.lstatSync(p); } catch (e) { continue; }
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      if (consider(p)) continue; // a Git working tree of its own: registered, and not walked into
      walk(p);
    }
  };
  walk(dev);
  return [...seen.values()];
}

function previewRows(a) {
  const rows = [];
  for (const dev of devRoots(a)) {
    for (const repo of registeredUnder(dev)) {
      // A repository whose Git records are damaged is reported and never written to. This is the
      // reason the preview reads and nothing else: the answer for a broken repository is a
      // sentence, not a repair nobody asked for.
      if (repo.error) { rows.push({ path: slash(repo.repo), real: slash(repo.repo), dev: slash(dev), notes: [repo.error], changes: [], movable: false, main: true, flags: [] }); continue; }
      for (const wt of repo.list) {
        const real = realOrNull(wt.path);
        if (!real || !inside(dev, real)) continue; // only what sits in or under the projects folder
        const row = look(wt, repo.repo);
        row.repository = slash(repo.repo);
        row.gitCommonDir = slash(repo.commonDir);
        row.dev = slash(dev);
        row.managed = !!findRecord(real);
        rows.push(row);
      }
    }
  }
  return rows;
}

function cmdPreview(a) {
  const rows = previewRows(a);
  if (a.json) { say(JSON.stringify(rows, null, 2)); return; }
  if (!rows.length) { say('There are no registered Git worktrees in your projects folder.'); return; }
  const move = rows.filter(r => !r.main && r.movable && !r.changes.length);
  const care = rows.filter(r => !r.main && (!r.movable || r.changes.length));
  const own = rows.filter(r => r.main);
  say(`${rows.length} registered worktree${rows.length === 1 ? '' : 's'} in your projects folder. Nothing was changed.`);
  if (own.length) {
    say('');
    say(`${own.length} of them ${own.length === 1 ? 'is a project' : 'are projects'} of yours and ${own.length === 1 ? 'stays' : 'stay'} where ${own.length === 1 ? 'it is' : 'they are'}:`);
    for (const r of own) say(`  ${r.real}${r.notes.length ? `  ${r.notes.join('; ')}` : ''}`);
  }
  if (move.length) {
    say('');
    say('These can be moved as they are:');
    for (const r of move) say(`  ${r.real}  (branch ${r.branch || 'none'})${r.notes.length ? `  ${r.notes.join('; ')}` : ''}`);
  }
  if (care.length) {
    say('');
    say('These hold something of yours and are kept where they are until you say otherwise:');
    for (const r of care) {
      say(`  ${r.real}  (branch ${r.branch || 'none'})`);
      for (const n of r.notes) say(`      ${n}`);
      for (const c of r.changes.slice(0, 5)) say(`      change: ${c}`);
      if (r.changes.length > 5) say(`      and ${r.changes.length - 5} more changes`);
    }
  }
  say('');
  say('To move some of them, name them: mc-worktree plan <path> [<path>...]');
}

// ---------------------------------------------------------------- the backup

// A local copy of a copy, and honest proof that it can be read back, independently of the copy it
// came from. The bundle carries every ref and, when there is unsaved work, one commit that holds
// both the staged and the working files (`git stash create` writes that commit and changes nothing
// in the copy). The directory copy carries the untracked and ignored files, which no bundle ever
// holds. `backup.json` beside them is the recovery manifest: the full object ids and file hashes a
// later reader, or `move`, checks this backup against, rather than retyping the byte-for-byte work
// each time.
function makeBackup(real, into) {
  const notes = [];
  const name = path.basename(real);
  // A backup inside the very worktree it is meant to save is not a backup: releasing or moving
  // that worktree would take the backup with it. A link anywhere on the way to the destination,
  // named or not yet made, is refused the same way a link on the way to a managed copy is: it
  // would send these bytes somewhere nobody chose.
  if (inside(real, into)) return { ok: false, why: `${slash(into)} is inside ${slash(real)}, so a backup there would be lost with the worktree it is meant to save`, notes };
  const link = linkAnywhere(into);
  if (link) return { ok: false, why: `${slash(link)} is a link, and a backup is never written below one`, notes };
  const dir = path.join(into, `${name}-${digest(sameName(real)).slice(0, 8)}`);
  if (inside(real, dir)) return { ok: false, why: `${slash(dir)} is inside ${slash(real)}, so a backup there would be lost with the worktree it is meant to save`, notes };
  if (fs.existsSync(dir)) return { ok: false, why: `${slash(dir)} is already there, so nothing was written`, notes };
  fs.mkdirSync(dir, { recursive: true });
  const bundle = path.join(dir, 'history.bundle');
  const stash = gitSay(real, ['stash', 'create', 'godspeed backup of unsaved work']);
  // A commit with no ref pointing at it is packed into a bundle and then unreachable, so the
  // unsaved work gets a ref of its own first. It is an addition and touches no branch, and it
  // leaves the work reachable in the project as well as in the bundle.
  let savedRef = '';
  if (stash) {
    savedRef = `refs/godspeed-backup/${path.basename(real)}-${stash.slice(0, 8)}`;
    const put = gitIn(real, ['update-ref', savedRef, stash]);
    if (put.status !== 0) return { ok: false, why: `Git could not note the unsaved work: ${oneLine(put.err) || oneLine(put.out)}`, notes };
  }
  const made = gitIn(real, ['bundle', 'create', '--', bundle, '--all']);
  if (made.status !== 0) return { ok: false, why: `Git could not write the history: ${oneLine(made.err) || oneLine(made.out)}`, notes };
  const complete = bundleIsComplete(real, bundle);
  if (!complete.ok) return { ok: false, why: complete.why, notes };
  const headsOut = gitIn(real, ['bundle', 'list-heads', bundle]);
  const bundleHeads = headsOut.status === 0
    ? headsOut.out.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const sp = l.indexOf(' '); return { sha: l.slice(0, sp), ref: l.slice(sp + 1) }; })
    : [];
  if (stash && !bundleHeads.some(h => h.sha === stash)) return { ok: false, why: 'the unsaved work did not land in the saved history', notes };
  if (stash) notes.push(`the staged and working files are in the history as commit ${stash}, on ${savedRef}`);

  // The files themselves, every one of them, with a refusal rather than a guess where this
  // computer cannot copy one faithfully. A file this cannot read closes the backup rather than
  // silently leaving it out: a backup that is missing a file and says nothing is worse than none.
  const files = path.join(dir, 'files');
  const copied = [];
  const walk = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, e.name), dst = path.join(to, e.name);
      if (e.isSymbolicLink()) throw new Error(`${slash(src)} is a link, and this computer cannot copy a link into a backup and prove it is the same`);
      if (e.isDirectory()) {
        if (e.name === '.git') continue; // the history is in the bundle, verified
        if (fs.existsSync(path.join(src, '.git'))) throw new Error(`${slash(src)} is a project of its own inside this one, which Git cannot move, so nothing was moved`);
        walk(src, dst); continue;
      }
      if (!e.isFile()) throw new Error(`${slash(src)} is not an ordinary file, so this computer cannot prove a copy of it is the same`);
      let bytes;
      try { bytes = fs.readFileSync(src); } catch (err) { throw new Error(`${slash(src)} could not be read (${oneLine(err.message)}), so nothing was moved`); }
      fs.copyFileSync(src, dst);
      copied.push({ src, dst, rel: slash(path.relative(real, src)), sha256: digest(bytes) });
    }
  };
  try { walk(real, files); } catch (e) { return { ok: false, why: oneLine(e.message), notes }; }
  for (const f of copied) {
    let back;
    try { back = digest(fs.readFileSync(f.dst)); } catch (err) { return { ok: false, why: `the backup of ${slash(f.src)} could not be read back (${oneLine(err.message)})`, notes }; }
    if (back !== f.sha256) return { ok: false, why: `the backup of ${slash(f.src)} does not read the same as the file`, notes };
  }
  notes.push(`${copied.length} file${copied.length === 1 ? '' : 's'} copied and compared byte for byte`);

  // Independence: the bundle is unpacked into a brand new, empty repository, sharing no object
  // store with the worktree it was made from, and only THAT repository is asked whether it has
  // the unsaved-work commit and every branch head. Asking the worktree itself would prove nothing,
  // since it already holds everything a bundle could possibly need.
  const fresh = freshRepoFromBundle(bundle);
  try {
    if (!fresh.ok) return { ok: false, why: fresh.why, notes };
    for (const h of bundleHeads) {
      if (gitIn(fresh.repo, ['cat-file', '-e', `${h.sha}^{commit}`]).status !== 0) {
        return { ok: false, why: `an independent copy of the backup does not have ${h.ref} (${h.sha.slice(0, 12)})`, notes };
      }
    }
    notes.push(`an independent copy made from the bundle alone has every head it claims, ${bundleHeads.length} in all${stash ? ', the unsaved-work commit included' : ''}`);
  } finally { fresh.close(); }

  const manifest = {
    from: slash(real), made: now(), stash: stash || null, savedRef: savedRef || null,
    bundleHeads, files: copied.map(f => ({ path: f.rel, sha256: f.sha256 })), verifiedIndependently: true,
  };
  writeJson(path.join(dir, 'backup.json'), manifest);
  return { ok: true, dir: slash(dir), bundle: slash(bundle), manifest: slash(path.join(dir, 'backup.json')), notes };
}

// Re-reads a backup `plan` or `move` is relying on and says whether it still stands: the folder
// and its manifest are still there, every file it recorded still hashes the same, and its bundle
// still independently carries everything the manifest claims. Nothing here trusts the worktree the
// backup was made from; a backup is worth nothing if it only reads back correctly next to the
// thing it was meant to replace.
function backupStillValid(backup) {
  if (!backup) return { ok: true };
  const dir = backup.dir && realOrNull(backup.dir);
  if (!dir) return { ok: false, why: `the backup at ${backup.dir || '(unknown)'} is no longer there` };
  const manifestPath = path.join(dir, 'backup.json');
  const manifest = readJson(manifestPath);
  if (!manifest) return { ok: false, why: `the backup's own record at ${slash(manifestPath)} is missing or unreadable` };
  for (const f of manifest.files || []) {
    const at = path.join(dir, 'files', f.path);
    let bytes;
    try { bytes = fs.readFileSync(at); } catch (e) { return { ok: false, why: `the backup's copy of ${f.path} could not be read (${oneLine(e.message)})` }; }
    if (digest(bytes) !== f.sha256) return { ok: false, why: `the backup's copy of ${f.path} no longer matches what it recorded` };
  }
  const bundle = path.join(dir, 'history.bundle');
  if (!fs.existsSync(bundle)) return { ok: false, why: `the backup's history at ${slash(bundle)} is missing` };
  const fresh = freshRepoFromBundle(bundle);
  try {
    if (!fresh.ok) return { ok: false, why: fresh.why };
    for (const h of manifest.bundleHeads || []) {
      if (gitIn(fresh.repo, ['cat-file', '-e', `${h.sha}^{commit}`]).status !== 0) {
        return { ok: false, why: `the backup's history no longer independently carries ${h.ref}` };
      }
    }
  } finally { fresh.close(); }
  return { ok: true };
}

function cmdBackup(a) {
  const target = a._[0] || die('usage: mc-worktree backup <path> --to <folder>');
  const real = realOrNull(target) || die(`there is no folder at ${target}`);
  const into = a.to || die('--to <folder> says where the backup goes');
  const r = makeBackup(real, realOrNull(into) || path.resolve(into));
  if (!r.ok) { say(`No backup was made of ${slash(real)}: ${r.why}`); process.exitCode = 3; return; }
  say(`Backed up ${slash(real)} to ${r.dir}.`);
  for (const n of r.notes) say(`  - ${n}`);
}

// ---------------------------------------------------------------- plan and move

// What the approval is compared against later. The status letters alone are not enough: a file
// can be edited again with its letters unchanged, so the saved state carries a digest of the
// content of every changed file as well.
function stateOf(real) {
  const changes = fileChanges(real);
  const parts = [];
  for (const e of changes.entries) {
    const rel = e.slice(3);
    let body = '';
    try { body = digest(fs.readFileSync(path.join(real, rel))); } catch (err) { body = 'unreadable'; }
    parts.push(`${e.slice(0, 2)} ${rel} ${body}`);
  }
  return {
    head: gitSay(real, ['rev-parse', 'HEAD']),
    branch: gitSay(real, ['rev-parse', '--abbrev-ref', 'HEAD']),
    index: digest(gitSay(real, ['write-tree']) || 'no index'),
    changes: changes.entries.length,
    fingerprint: digest(parts.sort().join('\n')),
    error: changes.error || null,
  };
}

function cmdPlan(a) {
  const wanted = a._.length ? a._ : die('usage: mc-worktree plan <path> [<path>...] [--backup <folder>] [--remote <name>]');
  const items = [];
  for (const want of wanted) {
    const real = realOrNull(want);
    if (!real) die(`there is no folder at ${want}. Nothing was written.`);
    const found = identify(real);
    if (found.error) die(`${slash(real)}: ${found.error}. Nothing was written.`);
    const row = found.row;
    if (row.main) die(`${slash(real)} is the project itself, not a copy of it. Nothing was written.`);
    if (!row.movable) die(`${slash(real)} cannot be moved now: ${row.notes.join('; ')}. Nothing was written.`);
    const dest = path.join(COPIES, projectKey(row.gitCommonDir, row.repository), path.basename(real));
    if (!inside(copiesRoot(), dest)) die(`${slash(dest)} would be outside ${slash(COPIES)}. Nothing was written.`);
    if (fs.existsSync(dest)) die(`${slash(dest)} is already there, so ${slash(real)} stays where it is. Nothing was written.`);
    const link = linkOnTheWay(copiesRoot(), dest);
    if (link) die(`${slash(link)} is a link, and nothing is moved below one. Nothing was written.`);
    const state = stateOf(real);
    // Backup is required, and must be verified, for either reason a move could lose work: file
    // changes of any kind, or a tip this computer cannot prove exists anywhere else right now. The
    // remote read here is live, not the offline record `preview` showed: a branch the preview
    // flagged as unknown can turn out to be on the remote after all, and the reverse.
    const recovered = tipIsRecoverable(real, state.head, { remote: a.remote });
    let backup = null;
    if (state.changes || !recovered.ok) {
      const why = state.changes
        ? `holds ${state.changes} file change${state.changes === 1 ? '' : 's'}`
        : `has commits this computer cannot prove exist anywhere else right now (${recovered.why})`;
      if (!a.backup) die(`${slash(real)} ${why}, so it needs --backup <folder> first. Nothing was written.`);
      const made = makeBackup(real, realOrNull(a.backup) || path.resolve(a.backup));
      if (!made.ok) die(`${slash(real)} could not be backed up (${made.why}), so it stays where it is. Nothing was written.`);
      backup = made;
    }
    items.push({
      from: slash(real), to: slash(dest), repository: row.repository, gitCommonDir: row.gitCommonDir,
      branch: row.branch, state, backup, recoverable: recovered.ok ? recovered.why : null,
    });
  }
  const id = `${(process.env.GODSPEED_TODAY || now().slice(0, 10)).replace(/-/g, '')}-${digest(items.map(i => i.from).join('|') + now()).slice(0, 8)}`;
  writeJson(path.join(PLANS, `${id}.json`), { id, made: now(), items });
  say(`Plan ${id}. Nothing has moved yet.`);
  for (const i of items) {
    say(`  ${i.from}`);
    say(`    would become ${i.to}`);
    if (i.backup) for (const n of i.backup.notes) say(`    backed up: ${n}`);
    else say(`    recoverable without a backup: ${i.recoverable}`);
  }
  say('');
  say(`To carry it out: mc-worktree move --plan ${id}`);
}

function cmdMove(a) {
  const id = String(a.plan || '').replace(/[^0-9a-z-]/gi, '');
  const plan = id ? readJson(path.join(PLANS, `${id}.json`)) : null;
  if (!plan) die('usage: mc-worktree move --plan <id>, with an id from mc-worktree plan');
  let moved = 0;
  for (const item of plan.items) {
    const real = realOrNull(item.from);
    if (!real || sameName(real) !== sameName(item.from)) { say(`Left alone: ${item.from} is not where the plan said it was.`); continue; }
    // Exact Git identity, asked of the path itself, not re-found by scanning a projects folder
    // and matching the answer back to a string. A path under a project nested ten levels deep in
    // the projects folder, or sitting directly in it, is asked the same way either way.
    const found = identify(real);
    if (found.error) { say(`Left alone: ${item.from} ${found.error}.`); continue; }
    const row = found.row;
    if (row.main || !row.movable) { say(`Left alone: ${item.from} ${row.notes.join('; ')}.`); continue; }
    if (sameName(row.repository) !== sameName(item.repository) || sameName(row.gitCommonDir) !== sameName(item.gitCommonDir)) {
      say(`Left alone: ${item.from} is now registered under a different project than when it was approved.`);
      continue;
    }
    const state = stateOf(real);
    if (state.head !== item.state.head || state.branch !== item.state.branch || state.fingerprint !== item.state.fingerprint || state.index !== item.state.index) {
      say(`Left alone: ${item.from} has changed since the plan was written, so the approval no longer covers it.`);
      continue;
    }
    // A backup this plan relied on must still stand, re-read and re-verified now, not trusted on
    // the strength of having been true once at plan time.
    const stillGood = backupStillValid(item.backup);
    if (!stillGood.ok) { say(`Left alone: ${item.from} needed its backup, and ${stillGood.why}.`); continue; }
    if (fs.existsSync(item.to)) { say(`Left alone: ${item.to} is already there.`); continue; }
    const link = linkOnTheWay(copiesRoot(), item.to);
    if (link) { say(`Left alone: ${link} is a link, and nothing is moved below one.`); continue; }
    fs.mkdirSync(path.dirname(item.to), { recursive: true });
    const r = gitIn(item.repository, ['worktree', 'move', '--', real, item.to]);
    if (r.status !== 0) { say(`Left alone: Git would not move ${item.from} (${oneLine(r.err) || oneLine(r.out)}).`); continue; }
    moved++;
    const newReal = realOrNull(item.to) || item.to;
    const rec = {
      id: recordId(newReal), path: slash(newReal), repository: item.repository, gitCommonDir: item.gitCommonDir,
      branch: item.branch, tip: item.state.head, owner: 'session:moved', created: now(),
      finished: null, released: null, migrated: true, movedFrom: item.from, plan: plan.id,
      backup: item.backup ? item.backup.dir : null,
    };
    writeJson(recordFile(rec.id), rec);
    say(`Moved ${item.from}`);
    say(`   to ${slash(newReal)}`);
    say(`   branch ${item.branch || '(none)'} at ${item.state.head.slice(0, 12)}, index and files kept.`);
    say(`   To put it back: git -C ${item.repository} worktree move -- "${slash(newReal)}" "${item.from}"`);
  }
  say('');
  say(`${moved} of ${plan.items.length} moved. A copy that was moved is never released by itself.`);
  if (moved !== plan.items.length) process.exitCode = 3;
}

// ---------------------------------------------------------------- help

function cmdHelp() {
  say('mc-worktree - the working copies your mission control makes for itself.');
  say('');
  say('  new --repo <project> --name <name> [--branch <b>] [--owner work:<ID>|session:<who>]');
  say('  list [--json]                      the copies this program owns');
  say('  done <path|id> [--remote <name>] [--bundle <file>]   this job is finished, release if safe');
  say('  reconcile [--remote <name>]        release every copy whose job is provably finished');
  say('  preview [--dev <folder>] [--json]  the worktrees in your projects folder, read only');
  say('  plan <path> [<path>...] [--backup <folder>]          write down an approval');
  say('  move --plan <id>                   carry out an approved move');
  say('  backup <path> --to <folder>        a verified local copy of a copy');
  say('');
  say(`Copies go in ${slash(COPIES)}, one folder per project.`);
}

const cmds = { new: cmdNew, list: cmdList, done: cmdDone, reconcile: cmdReconcile, preview: cmdPreview, plan: cmdPlan, move: cmdMove, backup: cmdBackup, help: cmdHelp };
const a = L.parseArgs(process.argv.slice(2));
const cmd = a._.shift() || 'help';
if (!cmds[cmd]) die(`"${cmd}" is not a command. Run mc-worktree help.`);
cmds[cmd](a);
