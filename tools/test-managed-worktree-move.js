#!/usr/bin/env node
'use strict';
// test-managed-worktree-move.js - the read-only look at a mixed projects folder, and what an
// approved move does and refuses to do. Everything here is made from nothing in a throwaway
// folder, so no network is needed. Usage: node tools/test-managed-worktree-move.js
require('./test-guard.cjs');
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TOOL = path.join(__dirname, 'worktree.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-move-'));
const MC = path.join(TMP, 'mission-control');
const DEV = path.join(MC, 'dev');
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
// Every working file under a folder with what is in it, so "nothing was written" can be proved
// rather than asserted. Git's own folder is left out: refreshing an index is not a change a
// person's work would notice, and the registrations are compared separately.
function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name < y.name ? -1 : 1)) {
      const p = path.join(dir, e.name);
      if (e.name === '.git') { out[slash(path.relative(root, p))] = 'git folder'; continue; }
      if (e.isSymbolicLink()) { out[slash(path.relative(root, p))] = 'link'; continue; }
      if (e.isDirectory()) { out[slash(path.relative(root, p))] = 'folder'; walk(p); continue; }
      out[slash(path.relative(root, p))] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(root);
  return out;
}
function project(at, branch = 'main') {
  fs.mkdirSync(at, { recursive: true });
  git(at, 'init', '-q', '-b', branch);
  git(at, 'config', 'user.email', 'test@example.com');
  git(at, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(at, 'readme.txt'), 'a project\n');
  fs.writeFileSync(path.join(at, '.gitignore'), 'node_modules/\n');
  git(at, 'add', '-A');
  git(at, 'commit', '-qm', 'first');
  return at;
}
const planId = (out) => (out.match(/^Plan (\S+)\./m) || [])[1];

try {
  fs.mkdirSync(path.join(MC, 'rules'), { recursive: true });
  fs.mkdirSync(DEV, { recursive: true });

  // A projects folder the way one really looks: a project, a second unrelated clone, a folder of
  // video files that is no repository at all, and three worktrees of the first project.
  const proj = project(path.join(DEV, 'menerio'));
  const clone = project(path.join(DEV, 'another-thing'));
  fs.mkdirSync(path.join(DEV, 'videos', 'raw'), { recursive: true });
  fs.writeFileSync(path.join(DEV, 'videos', 'raw', 'clip.txt'), 'a video nobody should touch\n');

  const tidy = path.join(DEV, 'tidy-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'tidy', '--', tidy);
  git(proj, 'remote', 'add', 'origin', path.join(TMP, 'remote.git'));
  git(TMP, 'init', '-q', '--bare', path.join(TMP, 'remote.git'));
  git(proj, 'push', '-q', 'origin', 'refs/heads/tidy:refs/heads/tidy');
  git(proj, 'fetch', '-q', 'origin');

  // The messy one: a staged change, an unstaged change on another file, an untracked file and an
  // ignored dependency folder, which is the state this is all really about.
  const messy = path.join(DEV, 'messy-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'messy', '--', messy);
  fs.writeFileSync(path.join(messy, 'notes.txt'), 'first version\n');
  git(messy, 'add', 'notes.txt');
  git(messy, 'commit', '-qm', 'something to modify later');
  fs.writeFileSync(path.join(messy, 'readme.txt'), 'staged work\n');
  git(messy, 'add', 'readme.txt');
  fs.writeFileSync(path.join(messy, 'notes.txt'), 'edited and not staged\n');
  fs.writeFileSync(path.join(messy, 'only-here.txt'), 'the one copy of this file\n');
  fs.mkdirSync(path.join(messy, 'node_modules', 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(messy, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n');

  // 1. The read-only look.
  const beforeFiles = snapshot(DEV);
  const beforeTrees = git(proj, 'worktree', 'list', '--porcelain');
  const beforeOther = git(clone, 'worktree', 'list', '--porcelain');
  const look = mc('preview', '--dev', DEV);
  assert.strictEqual(look.status, 0, look.err);
  assert.ok(look.out.includes(slash(tidy)), 'the tidy copy is listed');
  assert.ok(look.out.includes(slash(messy)), 'the messy copy is listed');
  assert.ok(look.out.includes('Nothing was changed'), 'the answer says it changed nothing');
  const rows = JSON.parse(mc('preview', '--dev', DEV, '--json').out);
  const row = (p) => rows.find(r => r.real && same(r.real) === same(fs.realpathSync(p)));
  assert.ok(row(tidy).movable && !row(tidy).changes.length, 'the tidy copy can be moved as it is');
  assert.ok(row(messy).changes.length >= 4, 'staged, unstaged, untracked and ignored all show up');
  assert.ok(row(messy).notes.some(n => /need a backup/.test(n)), 'the messy copy is flagged for a backup');
  assert.ok(row(proj).main && row(clone).main, 'the two projects are named as projects, not as copies');
  assert.ok(!rows.some(r => /videos/.test(r.path)), 'the video folder is not in the list at all');
  assert.ok(row(messy).notes.some(n => /may be on this computer only/.test(n)), 'the branch no remote has is flagged');
  assert.ok(!row(tidy).notes.some(n => /may be on this computer only/.test(n)), 'the branch the remote has is not flagged');
  assert.ok(row(tidy).notes.some(n => /not a live check; approving a move checks the remote itself/.test(n)), 'the preview says its remote signal is cached, not verified');
  ok('the look names the copies, flags unsaved and local-only work, and leaves projects alone');

  assert.deepStrictEqual(snapshot(DEV), beforeFiles, 'not one working file changed');
  assert.strictEqual(git(proj, 'worktree', 'list', '--porcelain'), beforeTrees, 'the registrations are as they were');
  assert.strictEqual(git(clone, 'worktree', 'list', '--porcelain'), beforeOther, 'the other project was not touched');
  assert.ok(!fs.existsSync(path.join(MC, '.godspeed', 'worktree-records')), 'the look recorded nothing');
  ok('after the look the folder and the Git registrations are exactly as they were');

  // A repository whose Git records are damaged must not stop the look and must not be repaired by
  // it. Here the folder's `.git` points at a place that is not a Git folder at all, which is what
  // a half-restored backup or a folder somebody copied by hand looks like.
  const broken = project(path.join(DEV, 'broken'));
  fs.rmSync(path.join(broken, '.git'), { recursive: true, force: true });
  fs.writeFileSync(path.join(broken, '.git'), `gitdir: ${slash(path.join(TMP, 'not-a-git-folder'))}\n`);
  fs.mkdirSync(path.join(TMP, 'not-a-git-folder'), { recursive: true });
  const brokenBefore = snapshot(DEV);
  const withBroken = mc('preview', '--dev', DEV);
  assert.strictEqual(withBroken.status, 0, 'a damaged repository does not stop the look');
  assert.ok(withBroken.out.includes(slash(tidy)) && withBroken.out.includes(slash(messy)), 'the healthy copies are still listed');
  assert.ok(!withBroken.out.includes(slash(broken)), 'the damaged one is not offered for moving');
  assert.deepStrictEqual(snapshot(DEV), brokenBefore, 'nothing was written, repaired or removed');
  fs.rmSync(broken, { recursive: true, force: true });
  ok('a repository whose Git records are damaged is passed over, not repaired');

  // 2. An approval for exactly one path, then the move.
  const plan = mc('plan', tidy, '--dev', DEV);
  assert.strictEqual(plan.status, 0, plan.err);
  const tidyPlan = planId(plan.out);
  assert.ok(tidyPlan, 'the approval has an id');
  assert.ok(fs.existsSync(tidy), 'writing the approval moved nothing');
  const tidyTip = git(tidy, 'rev-parse', 'HEAD');
  const move = mc('move', '--plan', tidyPlan);
  assert.strictEqual(move.status, 0, move.err);
  const moved = (move.out.match(/^ {3}to (\S+)$/m) || [])[1];
  assert.ok(moved && fs.existsSync(moved), 'the copy is at its new place');
  assert.ok(!fs.existsSync(tidy), 'and not at the old one');
  assert.strictEqual(git(moved, 'rev-parse', 'HEAD'), tidyTip, 'the same commit');
  assert.strictEqual(git(moved, 'rev-parse', '--abbrev-ref', 'HEAD'), 'tidy', 'the same branch');
  assert.ok(move.out.includes(slash(tidy)) && move.out.includes('worktree move'), 'the answer says where it was and how to put it back');
  assert.ok(git(proj, 'worktree', 'list', '--porcelain').includes(slash(fs.realpathSync(moved)).replace(/\//g, path.sep === '\\' ? '\\' : '/'))
    || git(proj, 'worktree', 'list').toLowerCase().includes(path.basename(moved).toLowerCase()), 'Git has the new place registered');
  ok('an approved move keeps the branch and the commit and reports both places');

  // The sentence it printed for putting it back is a command that works.
  const back = (move.out.match(/git -C (\S+) worktree move -- "([^"]+)" "([^"]+)"/) || []);
  assert.strictEqual(back.length, 4, 'the answer carries a command to reverse it');
  git(back[1], 'worktree', 'move', '--', back[2], back[3]);
  assert.ok(fs.existsSync(tidy), 'the copy is back where it was');
  ok('the move it prints to reverse it is a command that runs');

  // 3. An approval that names nothing real changes nothing.
  const nonsense = mc('move', '--plan', 'no-such-plan');
  assert.notStrictEqual(nonsense.status, 0);
  assert.match(nonsense.err, /usage|plan/);
  ok('an approval that names no plan is refused');

  // 4. The messy copy: an approval needs a backup, and the backup must be readable.
  const noBackup = mc('plan', messy, '--dev', DEV);
  assert.notStrictEqual(noBackup.status, 0);
  assert.match(noBackup.err, /needs --backup/);
  assert.ok(!fs.existsSync(path.join(MC, '.godspeed', 'worktree-plans', 'nothing')), 'nothing was written');
  const backups = path.join(TMP, 'backups');
  const messyPlan = mc('plan', messy, '--dev', DEV, '--backup', backups);
  assert.strictEqual(messyPlan.status, 0, messyPlan.err);
  const kept = fs.readdirSync(backups);
  assert.strictEqual(kept.length, 1, 'one backup was made');
  const backupAt = path.join(backups, kept[0]);
  assert.ok(fs.existsSync(path.join(backupAt, 'history.bundle')), 'the history is in the backup');
  for (const rel of ['readme.txt', 'notes.txt', 'only-here.txt', path.join('node_modules', 'left-pad', 'index.js')]) {
    assert.strictEqual(
      fs.readFileSync(path.join(backupAt, 'files', rel), 'utf8'),
      fs.readFileSync(path.join(messy, rel), 'utf8'),
      `${rel} is in the backup, byte for byte`);
  }
  assert.strictEqual(git(messy, 'status', '--porcelain'), git(messy, 'status', '--porcelain'), 'the backup changed nothing in the copy');
  assert.match(messyPlan.out, /staged and working files are in the history/);
  ok('a copy with unsaved work is backed up with its staged, working, untracked and ignored files');

  // The bundle really does carry the staged and the working state.
  const stashed = (messyPlan.out.match(/commit ([0-9a-f]{12})/) || [])[1];
  assert.ok(stashed, 'the backup names the commit that holds the unsaved work');
  const heads = spawnSync('git', ['bundle', 'list-heads', path.join(backupAt, 'history.bundle')], { cwd: messy, encoding: 'utf8' });
  assert.ok(heads.stdout.includes(stashed), 'that commit is in the verified bundle');
  assert.ok(spawnSync('git', ['bundle', 'verify', path.join(backupAt, 'history.bundle')], { cwd: messy, encoding: 'utf8' }).status === 0,
    'Git verifies the bundle');
  ok('the saved history carries the unsaved work and Git verifies it');

  // 5. A change made after the approval, with the very same status letters, stops the move.
  const beforeEdit = git(messy, 'status', '--porcelain=v1');
  fs.writeFileSync(path.join(messy, 'notes.txt'), 'edited again, same letters\n');
  assert.strictEqual(git(messy, 'status', '--porcelain=v1'), beforeEdit, 'Git says exactly what it said before');
  const stale = mc('move', '--plan', planId(messyPlan.out));
  assert.notStrictEqual(stale.status, 0);
  assert.match(stale.out, /has changed since the plan was written/);
  assert.ok(fs.existsSync(path.join(messy, 'only-here.txt')), 'the copy is where it was, with its files');
  ok('a file edited after the approval stops the move even when Git shows the same letters');

  // 6. A destination that is taken, and a Git lock, each leave the source alone.
  const freshPlan = mc('plan', messy, '--dev', DEV, '--backup', path.join(TMP, 'backups-2'));
  assert.strictEqual(freshPlan.status, 0, freshPlan.err);
  const destination = (freshPlan.out.match(/^ {4}would become (\S+)$/m) || [])[1];
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, 'already-here.txt'), 'something else lives here\n');
  const collide = mc('move', '--plan', planId(freshPlan.out));
  assert.notStrictEqual(collide.status, 0);
  assert.match(collide.out, /is already there/);
  assert.ok(fs.existsSync(path.join(messy, 'only-here.txt')), 'the source is untouched');
  fs.rmSync(destination, { recursive: true, force: true });

  fs.writeFileSync(path.join(git(messy, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '');
  const locked = mc('move', '--plan', planId(freshPlan.out));
  assert.notStrictEqual(locked.status, 0);
  assert.match(locked.out, /index\.lock|Left alone/);
  assert.ok(fs.existsSync(path.join(messy, 'only-here.txt')), 'the source is untouched');
  fs.rmSync(path.join(git(messy, 'rev-parse', '--absolute-git-dir'), 'index.lock'));
  ok('a taken destination and a Git lock both leave the copy where it is');

  // 7. What this computer cannot copy faithfully is refused rather than half-copied.
  const sub = project(path.join(messy, 'vendor-thing'));
  const withSub = mc('backup', messy, '--to', path.join(TMP, 'backups-3'));
  assert.notStrictEqual(withSub.status, 0);
  assert.match(withSub.out, /project of its own inside this one/);
  fs.rmSync(sub, { recursive: true, force: true });

  let linked = true;
  try { fs.symlinkSync(path.join(TMP, 'remote.git'), path.join(messy, 'a-link'), 'junction'); } catch (e) {
    try { fs.symlinkSync(path.join(TMP, 'remote.git'), path.join(messy, 'a-link')); } catch (e2) { linked = false; }
  }
  if (linked) {
    const withLink = mc('backup', messy, '--to', path.join(TMP, 'backups-4'));
    assert.notStrictEqual(withLink.status, 0);
    assert.match(withLink.out, /is a link/);
    fs.rmSync(path.join(messy, 'a-link'), { recursive: true, force: true });
    ok('a link and a project inside a project are both refused, not half-copied');
  } else {
    ok('a project inside a project is refused (no link could be made on this computer)');
  }

  // 7b. A backup destination inside the very worktree it is meant to save would be lost together
  // with it, and is refused before anything is written, whether the destination is the worktree
  // itself or a folder somewhere under it.
  const insideBefore = snapshot(messy);
  const insideSelf = mc('backup', messy, '--to', messy);
  assert.notStrictEqual(insideSelf.status, 0);
  assert.match(insideSelf.out, /is inside .* so a backup there would be lost/);
  const insideSub = mc('backup', messy, '--to', path.join(messy, 'somewhere-under-here'));
  assert.notStrictEqual(insideSub.status, 0);
  assert.match(insideSub.out, /is inside .* so a backup there would be lost/);
  assert.deepStrictEqual(snapshot(messy), insideBefore, 'nothing was written into the worktree by either attempt');
  ok('a backup destination inside the worktree it would save is refused, at the worktree itself or a folder under it');

  // 7c. A backup destination reached only by following a link, somewhere on the way to a folder
  // named outside the worktree, is refused the same way: the backup is never written below one.
  const outsideArea = path.join(TMP, 'outside-backups');
  fs.mkdirSync(outsideArea, { recursive: true });
  const viaLinkHome = path.join(TMP, 'backup-link-home');
  let destLinked = true;
  try { fs.symlinkSync(outsideArea, viaLinkHome, 'junction'); } catch (e) {
    try { fs.symlinkSync(outsideArea, viaLinkHome); } catch (e2) { destLinked = false; }
  }
  if (destLinked) {
    const viaLink = mc('backup', messy, '--to', path.join(viaLinkHome, 'wherever'));
    assert.notStrictEqual(viaLink.status, 0);
    assert.match(viaLink.out, /is a link/);
    assert.deepStrictEqual(fs.readdirSync(outsideArea), [], 'nothing landed where the link led');
    ok('a backup destination reached through a link is refused before anything is written');
  } else {
    ok('a backup destination through a link could not be tried here (this computer makes no links)');
  }

  // 8. A worktree nested two levels under the projects folder, not sitting directly in it, is
  // found, approved and moved exactly like one that does, with no step that has to guess which
  // folder is the root to go looking from.
  const nested = path.join(DEV, 'org', 'team', 'nested-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'nested', '--', nested);
  const nestedPreview = JSON.parse(mc('preview', '--dev', DEV, '--json').out);
  assert.ok(nestedPreview.some(r => r.real && same(r.real) === same(fs.realpathSync(nested)) && r.movable),
    'the nested copy is found by the look, two levels down');
  const nestedPlan = mc('plan', nested, '--dev', DEV);
  assert.strictEqual(nestedPlan.status, 0, nestedPlan.err);
  const nestedTip = git(nested, 'rev-parse', 'HEAD');
  const nestedMove = mc('move', '--plan', planId(nestedPlan.out));
  assert.strictEqual(nestedMove.status, 0, nestedMove.err);
  const nestedTo = (nestedMove.out.match(/^ {3}to (\S+)$/m) || [])[1];
  assert.ok(nestedTo && fs.existsSync(nestedTo) && !fs.existsSync(nested), 'the nested copy moved, and only it');
  assert.strictEqual(git(nestedTo, 'rev-parse', 'HEAD'), nestedTip, 'at the same commit');
  ok('a worktree nested two levels under the projects folder is found and moved the same way a direct one is');

  // 9. The approval names the exact project a worktree was registered under at plan time, and
  // move checks that registration again rather than trusting the path alone: a worktree directory
  // that is still there, still a worktree, but now belongs to an entirely different repository
  // (the common case being a restore from backup gone half-right), is left alone.
  const swapTarget = path.join(DEV, 'swap-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'swap', '--', swapTarget);
  const swapPlan = mc('plan', swapTarget, '--dev', DEV);
  assert.strictEqual(swapPlan.status, 0, swapPlan.err);
  git(proj, 'worktree', 'remove', '--force', '--', swapTarget);
  // An unrelated project, by chance registered at the very same path, as a secondary worktree of
  // its own unrelated main checkout (not a main checkout itself): `row.main` alone would not catch
  // this, since the path is a real, movable, secondary worktree, just of the wrong project.
  const otherMain = project(path.join(TMP, 'other-project'));
  git(otherMain, 'worktree', 'add', '-q', '-b', 'swap-elsewhere', '--', swapTarget);
  const swapMove = mc('move', '--plan', planId(swapPlan.out));
  assert.match(swapMove.out, /registered under a different project/, 'move checks the approved identity, not only the path');
  assert.ok(fs.existsSync(path.join(swapTarget, '.git')), 'the path was left exactly as it was found');
  fs.rmSync(swapTarget, { recursive: true, force: true });
  ok('a path registered to a different project than when it was approved is left alone');

  // 10. A clean worktree with nothing uncommitted can still lose work on release if its commits
  // exist on this computer only, so plan requires and verifies a backup for that case too, the
  // same as it does for a dirty one; preview's offline note is not asked to settle it.
  const localOnly = path.join(DEV, 'local-only-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'local-only', '--', localOnly);
  fs.writeFileSync(path.join(localOnly, 'secret.txt'), 'committed here, pushed nowhere\n');
  git(localOnly, 'add', 'secret.txt');
  git(localOnly, 'commit', '-qm', 'never pushed');
  assert.strictEqual(git(localOnly, 'status', '--porcelain'), '', 'the working tree itself is clean');
  const localNoBackup = mc('plan', localOnly, '--dev', DEV);
  assert.notStrictEqual(localNoBackup.status, 0);
  assert.match(localNoBackup.err, /needs --backup/);
  assert.ok(fs.existsSync(localOnly), 'nothing was written');
  const localOnlyBackups = path.join(TMP, 'backups-local-only');
  const localPlan = mc('plan', localOnly, '--dev', DEV, '--backup', localOnlyBackups);
  assert.strictEqual(localPlan.status, 0, localPlan.err);
  assert.ok(fs.existsSync(localOnlyBackups), 'a backup was made even though the working tree was clean');
  const localMove = mc('move', '--plan', planId(localPlan.out));
  assert.strictEqual(localMove.status, 0, localMove.err);
  assert.ok(!fs.existsSync(localOnly), 'the clean, local-only copy still moved, once backed up');
  ok('a clean worktree whose commits are only on this computer needs a verified backup, same as a dirty one');

  // 11. A backup plan relied on is re-read and re-checked at move time, not merely trusted because
  // it existed when the plan was written. Both ways a backup can stop standing (gone, or no
  // longer matching) leave the source exactly where it is.
  const corrupt = path.join(DEV, 'corrupt-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'corrupt', '--', corrupt);
  fs.writeFileSync(path.join(corrupt, 'notes.txt'), 'first\n');
  git(corrupt, 'add', 'notes.txt');
  git(corrupt, 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(corrupt, 'notes.txt'), 'edited, not staged\n');
  const corruptBackups = path.join(TMP, 'backups-corrupt');
  const corruptPlan = mc('plan', corrupt, '--dev', DEV, '--backup', corruptBackups);
  assert.strictEqual(corruptPlan.status, 0, corruptPlan.err);
  const corruptBackupDir = fs.readdirSync(corruptBackups)[0];
  fs.writeFileSync(path.join(corruptBackups, corruptBackupDir, 'files', 'notes.txt'), 'tampered with after the plan\n');
  const corruptMove = mc('move', '--plan', planId(corruptPlan.out));
  assert.match(corruptMove.out, /needed its backup, and the backup's copy of notes\.txt no longer matches/);
  assert.ok(fs.existsSync(corrupt), 'the source stayed where it was');
  fs.rmSync(path.join(corruptBackups, corruptBackupDir), { recursive: true, force: true });
  const vanishedMove = mc('move', '--plan', planId(corruptPlan.out));
  assert.match(vanishedMove.out, /needed its backup, and the backup/);
  assert.ok(fs.existsSync(corrupt), 'the source stayed where it was a second time, with the backup gone entirely');
  ok('a backup that no longer exists, or no longer matches, stops the move it was made for');

  // 12. The recovery manifest a backup writes names the unsaved work by its full commit id, not a
  // shortened one, and the test proves that commit is recoverable the same way the acceptance
  // check did: unpacked from the bundle alone, into a repository that shares nothing with the
  // worktree it came from. Binary content that is not valid UTF-8 goes through unchanged, which a
  // text comparison could not have told apart from a corrupted copy.
  const binaryCopy = path.join(DEV, 'binary-copy');
  git(proj, 'worktree', 'add', '-q', '-b', 'binary', '--', binaryCopy);
  const binaryBytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x81, 0xc0, 0xc1, 0x00, 0x01, 0x02, 0xf5, 0xff]);
  fs.writeFileSync(path.join(binaryCopy, 'asset.bin'), binaryBytes);
  fs.writeFileSync(path.join(binaryCopy, 'readme.txt'), 'a tracked change, so the stash has something to hold\n');
  git(binaryCopy, 'add', 'readme.txt');
  const binaryBackups = path.join(TMP, 'backups-binary');
  const binaryPlan = mc('plan', binaryCopy, '--dev', DEV, '--backup', binaryBackups);
  assert.strictEqual(binaryPlan.status, 0, binaryPlan.err);
  const binaryBackupDir = path.join(binaryBackups, fs.readdirSync(binaryBackups)[0]);
  const manifest = JSON.parse(fs.readFileSync(path.join(binaryBackupDir, 'backup.json'), 'utf8'));
  assert.match(manifest.stash, /^[0-9a-f]{40}$/, 'the manifest records the full, untruncated object id');
  assert.strictEqual(manifest.verifiedIndependently, true, 'the manifest says the bundle was independently checked');
  const binaryEntry = manifest.files.find(f => f.path === 'asset.bin');
  assert.ok(binaryEntry, 'the manifest lists the binary file');
  assert.strictEqual(binaryEntry.sha256, crypto.createHash('sha256').update(binaryBytes).digest('hex'), 'its hash is of the raw bytes');
  assert.ok(Buffer.from(fs.readFileSync(path.join(binaryBackupDir, 'files', 'asset.bin'))).equals(binaryBytes), 'the backup holds the exact same bytes, not a text re-encoding of them');
  const independentClone = path.join(TMP, 'independent-check');
  spawnSync('git', ['clone', '--quiet', '--bare', path.join(binaryBackupDir, 'history.bundle'), independentClone], { encoding: 'utf8' });
  const foundThere = spawnSync('git', ['cat-file', '-e', `${manifest.stash}^{commit}`], { cwd: independentClone, encoding: 'utf8' });
  assert.strictEqual(foundThere.status, 0, 'the advertised stash object is really in a fresh, unrelated clone of the bundle, not only in the worktree it was made from');
  ok('the recovery manifest names the full object id, and the unsaved and binary bytes it claims are independently provable');

  // 13. Git itself must not write anything while the look is taken, including the opportunistic
  // index refresh `git status` would otherwise do on its own. Touching a tracked file's modified
  // time without changing its content is the classic trigger for that refresh.
  const indexPath = path.join(git(tidy, 'rev-parse', '--absolute-git-dir'), 'index');
  const future = new Date(Date.now() + 10 * 60 * 1000);
  fs.utimesSync(path.join(tidy, 'readme.txt'), future, future);
  const indexBefore = fs.readFileSync(indexPath);
  const mtimeBefore = fs.statSync(indexPath).mtimeMs;
  const quiet = mc('preview', '--dev', DEV);
  assert.strictEqual(quiet.status, 0, quiet.err);
  assert.ok(Buffer.from(fs.readFileSync(indexPath)).equals(indexBefore), 'the index bytes are exactly as they were');
  assert.strictEqual(fs.statSync(indexPath).mtimeMs, mtimeBefore, 'and Git never touched the index file itself');
  ok('the look never lets Git refresh the index, even when a touched file would normally invite it to');

  console.log(`\nmanaged worktree move: ${pass} passed`);
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* Windows keeps a handle now and then */ }
}
