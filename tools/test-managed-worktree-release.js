#!/usr/bin/env node
'use strict';
// test-managed-worktree-release.js - what lets a finished copy go, and the nine things that keep
// one. The remote here is a bare repository in the same throwaway folder, so `git ls-remote` is a
// real fresh read and no network is needed. Usage: node tools/test-managed-worktree-release.js
require('./test-guard.cjs');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TOOL = path.join(__dirname, 'worktree.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-release-'));
const MC = path.join(TMP, 'mission-control');
const DEV = path.join(MC, 'dev');
const REMOTE = path.join(TMP, 'remote.git');
const PROJECT = path.join(DEV, 'project');
const slash = (p) => String(p).split(path.sep).join('/');
const same = (p) => (process.platform === 'win32' ? slash(p).toLowerCase() : slash(p));

let pass = 0;
const ok = (what) => { pass++; console.log(`  ok   ${what}`); };

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${r.stderr || r.stdout}`);
  return String(r.stdout || '').trim();
}
function mc(...args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    encoding: 'utf8', windowsHide: true,
    env: Object.assign({}, process.env, { GODSPEED_ROOT: MC }),
  });
  return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}
// A work item the way tools/work.js keeps one: a block of KEY: value lines and a log.
function workItem(id, fields) {
  fs.mkdirSync(path.join(MC, 'work'), { recursive: true });
  const head = Object.entries(Object.assign({ ID: id, KIND: 'do', OWNER: 'godspeed' }, fields))
    .map(([k, v]) => `${k}: ${v}`).join('\n');
  fs.writeFileSync(path.join(MC, 'work', `${id}.md`), `${head}\n\n## Log\n- 2026-12-31 FILED\n`, 'utf8');
  return id;
}
// A managed copy on a branch of its own, with its commit pushed, so the only thing left to decide
// is whatever the test itself puts in the way.
let made = 0;
function copyFor(owner, { push = true } = {}) {
  const name = `job-${++made}`;
  const r = mc('new', '--repo', PROJECT, '--name', name, '--branch', name, '--owner', owner);
  assert.strictEqual(r.status, 0, r.err);
  const at = r.out.split('\n')[0].trim();
  if (push) git(at, 'push', '-q', 'origin', `HEAD:refs/heads/${name}`);
  return at;
}
const kept = (out, at) => out.includes('Kept') && out.includes(slash(fs.realpathSync(at)));

try {
  fs.mkdirSync(path.join(MC, 'rules'), { recursive: true });
  fs.mkdirSync(DEV, { recursive: true });
  git(TMP, 'init', '-q', '--bare', REMOTE);
  fs.mkdirSync(PROJECT, { recursive: true });
  git(PROJECT, 'init', '-q', '-b', 'main');
  git(PROJECT, 'config', 'user.email', 'test@example.com');
  git(PROJECT, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(PROJECT, 'readme.txt'), 'a project\n');
  fs.writeFileSync(path.join(PROJECT, '.gitignore'), 'node_modules/\n');
  git(PROJECT, 'add', '-A');
  git(PROJECT, 'commit', '-qm', 'first');
  git(PROJECT, 'remote', 'add', 'origin', REMOTE);
  git(PROJECT, 'push', '-q', 'origin', 'HEAD:refs/heads/main');

  // 1. A verified job, a clean copy, a commit the remote has: released, and the work survives.
  const doneItem = workItem('W-20261231-01', { STATUS: 'verified', WHAT: 'a job that finished' });
  const clean = copyFor(`work:${doneItem}`);
  const cleanTip = git(clean, 'rev-parse', 'HEAD');
  const cleanBranch = git(clean, 'rev-parse', '--abbrev-ref', 'HEAD');
  const released = mc('reconcile');
  assert.strictEqual(released.status, 0, released.err);
  assert.match(released.out, /Released/);
  assert.ok(!fs.existsSync(clean), 'the copy is gone');
  assert.strictEqual(git(PROJECT, 'rev-parse', cleanBranch), cleanTip, 'the branch is still there, at the same commit');
  assert.strictEqual(git(PROJECT, 'cat-file', '-t', cleanTip), 'commit', 'the commit is still in the project');
  ok('a verified job with a clean, recoverable copy releases it and keeps branch and commits');

  // 2. A second run sees the work is done, says so, and touches nothing else.
  const other = copyFor('session:someone');
  const twice = mc('reconcile');
  assert.strictEqual(twice.status, 0, 'a repeat is not an error');
  assert.ok(!twice.out.includes('Released'), 'nothing was released a second time');
  assert.ok(fs.existsSync(other), 'the copy of another job was not touched');
  ok('running the reconciliation again is quiet and leaves other copies alone');

  // 3. An interruption between the job finishing and the removal is safe to pick up again. The
  //    record carries the finish, so the next run finishes the job rather than starting over.
  const crashItem = workItem('W-20261231-02', { STATUS: 'verified', WHAT: 'a job that was interrupted' });
  const crashed = copyFor(`work:${crashItem}`);
  const recordOf = (at) => {
    const dir = path.join(MC, '.godspeed', 'worktree-records');
    for (const f of fs.readdirSync(dir)) {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (same(r.path) === same(fs.realpathSync(at))) return { file: path.join(dir, f), value: r };
    }
    throw new Error(`no record for ${at}`);
  };
  const rec = recordOf(crashed);
  rec.value.finished = '2026-12-31T00:00:00.000Z';
  rec.value.tip = git(crashed, 'rev-parse', 'HEAD');
  fs.writeFileSync(rec.file, JSON.stringify(rec.value, null, 2));
  const resumed = mc('reconcile');
  assert.match(resumed.out, /Released/);
  assert.ok(!fs.existsSync(crashed), 'the interrupted removal finished on the retry');
  assert.strictEqual(JSON.parse(fs.readFileSync(rec.file, 'utf8')).released !== null, true, 'the record says it is released');
  ok('an interruption between finishing and removing is safe to retry');

  // 4. The nine ways a copy is kept. Each one names the path and says why.
  const trouble = [];

  const busyItem = workItem('W-20261231-03', { STATUS: 'attempted', WHAT: 'a job still being done' });
  trouble.push(['a job that is not verified yet', copyFor(`work:${busyItem}`), /is attempted, not verified/]);

  const leased = workItem('W-20261231-04', { STATUS: 'verified', LEASE: 'runner-7 until 2099-01-01T00:00:00.000Z' });
  trouble.push(['a runner still holding the item', copyFor(`work:${leased}`), /holds .* until 2099/]);

  const goneItem = `work:W-20261231-99`;
  trouble.push(['a work item that is no longer on the register', copyFor(goneItem), /is not on the register/]);

  trouble.push(['an interactive session that has not said it is finished', copyFor('session:someone-else'), /has not said/]);

  const lockItem = workItem('W-20261231-05', { STATUS: 'verified' });
  const locked = copyFor(`work:${lockItem}`);
  fs.writeFileSync(path.join(git(locked, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');
  trouble.push(['a Git lock in the copy', locked, /holding index\.lock/]);

  const stagedItem = workItem('W-20261231-06', { STATUS: 'verified' });
  const staged = copyFor(`work:${stagedItem}`);
  fs.writeFileSync(path.join(staged, 'readme.txt'), 'changed and staged\n');
  git(staged, 'add', 'readme.txt');
  trouble.push(['a staged change', staged, /file change/]);

  const untrackedItem = workItem('W-20261231-07', { STATUS: 'verified' });
  const untracked = copyFor(`work:${untrackedItem}`);
  fs.writeFileSync(path.join(untracked, 'notes-to-self.txt'), 'the only copy of this\n');
  trouble.push(['an untracked file nobody else has', untracked, /file change/]);

  const ignoredItem = workItem('W-20261231-08', { STATUS: 'verified' });
  const ignoredAt = copyFor(`work:${ignoredItem}`);
  fs.mkdirSync(path.join(ignoredAt, 'node_modules', 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(ignoredAt, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n');
  trouble.push(['installed dependencies, which Git ignores and nobody else holds', ignoredAt, /file change/]);

  const localItem = workItem('W-20261231-09', { STATUS: 'verified' });
  const localOnly = copyFor(`work:${localItem}`, { push: false });
  fs.writeFileSync(path.join(localOnly, 'readme.txt'), 'work that was committed and never pushed\n');
  git(localOnly, 'commit', '-qam', 'a commit no remote has');
  trouble.push(['a commit that is on this computer only', localOnly, /no ref on origin carries/]);

  const lockedTreeItem = workItem('W-20261231-10', { STATUS: 'verified' });
  const lockedTree = copyFor(`work:${lockedTreeItem}`);
  git(PROJECT, 'worktree', 'lock', '--reason', 'the user locked it', '--', lockedTree);
  trouble.push(['a worktree the user locked', lockedTree, /locked/]);

  const run = mc('reconcile');
  assert.strictEqual(run.status, 0, run.err);
  for (const [what, at, why] of trouble) {
    assert.ok(fs.existsSync(at), `${what}: the files are still there`);
    assert.ok(kept(run.out, at), `${what}: the answer names ${slash(at)}`);
    assert.match(run.out, why, `${what}: the answer says why`);
  }
  assert.ok(!run.out.includes('Released'), 'none of them was released');
  ok(`${trouble.length} kinds of unfinished or unsaved work are kept, each with its path and its reason`);

  // 5. A change that arrives after the job was marked finished stops the removal.
  const raceItem = workItem('W-20261231-11', { STATUS: 'verified' });
  const racing = copyFor(`work:${raceItem}`);
  const marked = mc('done', racing, '--bundle', 'nothing-here');
  assert.notStrictEqual(marked.status, 0, 'a bundle that is not there is not proof of anything');
  fs.writeFileSync(path.join(racing, 'readme.txt'), 'changed after the job said it was done\n');
  git(racing, 'commit', '-qam', 'a commit nobody expected');
  const raced = mc('done', racing);
  assert.ok(kept(raced.out, racing));
  assert.match(raced.out, /moved from .* to /);
  assert.ok(fs.existsSync(racing), 'the copy with the surprise commit is still there');
  ok('a copy that moved on after being marked finished is kept');

  // 6. A copy that was moved in from the projects folder is never released by itself.
  const movedRec = recordOf(other);
  movedRec.value.migrated = true;
  movedRec.value.finished = '2026-12-31T00:00:00.000Z';
  fs.writeFileSync(movedRec.file, JSON.stringify(movedRec.value, null, 2));
  const migrated = mc('reconcile');
  assert.ok(kept(migrated.out, other));
  assert.match(migrated.out, /was moved here/);
  assert.ok(fs.existsSync(other), 'the moved copy is still there');
  ok('a copy that was moved here is never released by itself');

  // 7. The removal itself is never forced. Git's own refusal is the last line of defence, so the
  //    program must not be able to talk it out of one.
  const source = fs.readFileSync(TOOL, 'utf8');
  const removal = source.split('\n').filter(l => l.includes("'worktree', 'remove'"));
  assert.strictEqual(removal.length, 1, 'there is one place that removes a worktree');
  assert.ok(!removal[0].includes('force'), 'and it passes no force flag');
  ok('the one removal in the program is Git removal without force');

  // 8. A remote read that never answers ends the question, not the run, and keeps the copy. The
  // timeout is set absurdly short here (a real read of a local bare repository always takes
  // longer than a millisecond) so the test proves the wiring without ever waiting out a real hang.
  const slowItem = workItem('W-20261231-12', { STATUS: 'verified' });
  const slow = copyFor(`work:${slowItem}`, { push: false });
  const t0 = Date.now();
  const slowRun = (() => {
    const r = spawnSync(process.execPath, [TOOL, 'done', slow], {
      encoding: 'utf8', windowsHide: true,
      env: Object.assign({}, process.env, { GODSPEED_ROOT: MC, GODSPEED_WORKTREE_REMOTE_TIMEOUT_MS: '1' }),
    });
    return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
  })();
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 10000, `a timed-out remote read ends quickly (took ${elapsed}ms)`);
  assert.ok(kept(slowRun.out, slow), 'a remote read that times out keeps the copy');
  assert.match(slowRun.out, /no answer within/, 'and says it was a timeout, not some other failure');
  assert.ok(fs.existsSync(slow), 'the copy is still there');
  ok('a remote read given no time to answer keeps the copy and ends quickly, not by hanging');

  // 9. A bundle with a prerequisite is not a backup a receiver with nothing could recover from: it
  // still needs an object the sender already had. `--bundle` for release must refuse one.
  const thinItem = workItem('W-20261231-13', { STATUS: 'verified' });
  const thin = copyFor(`work:${thinItem}`, { push: false });
  fs.writeFileSync(path.join(thin, 'readme.txt'), 'a second commit, so the bundle below can be thin\n');
  git(thin, 'commit', '-qam', 'second');
  const thinBundle = path.join(TMP, 'thin.bundle');
  git(thin, 'bundle', 'create', thinBundle, 'HEAD~1..HEAD'); // a range: needs the parent, a prerequisite
  const thinRun = mc('done', thin, '--bundle', thinBundle);
  assert.ok(kept(thinRun.out, thin), 'a bundle with a prerequisite does not release the copy');
  assert.match(thinRun.out, /not a complete history/, 'and says the bundle is not self-contained');
  assert.ok(fs.existsSync(thin), 'the copy is still there');
  ok('a bundle that still needs an object it does not carry is refused, even once Git accepts it');

  // 10. The local check that decides the removal runs again after the network or bundle read, not
  // only before it: the same two-sided check that already caught an ignored file mid-trouble (case
  // 4) only works because the status read used for the final decision is the one taken right
  // before `git worktree remove`, not the one taken before the slow step. That ordering is load
  // bearing, so it is pinned here in the source as well as proven in behaviour.
  const order = source.indexOf('function release(rec, opts)');
  const beforeCheck = source.indexOf('localReleaseStoppers(rec)', order);
  const recoveryCheck = source.indexOf('tipIsRecoverable(before.real, before.tip, opts)', order);
  const afterCheck = source.indexOf('localReleaseStoppers(Object.assign', order);
  const removeCall = source.indexOf("'worktree', 'remove'", order);
  assert.ok(order > -1 && beforeCheck > order && recoveryCheck > beforeCheck && afterCheck > recoveryCheck && removeCall > afterCheck,
    'release() reads local state, then the network or bundle, then local state again, right before the removal');
  ok('the local check that decides removal is the one taken after the network or bundle read, not before it');

  console.log(`\nmanaged worktree release: ${pass} passed`);
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* Windows keeps a handle now and then */ }
}
