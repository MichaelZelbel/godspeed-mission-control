#!/usr/bin/env node
'use strict';
// test-managed-worktrees.js - where a working copy goes, and what cannot push it somewhere else.
// Every repository here is made from nothing in a throwaway folder, so no network is needed and
// no project of yours is read. Usage: node tools/test-managed-worktrees.js
require('./test-guard.cjs');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TOOL = path.join(__dirname, 'worktree.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'godspeed-worktrees-'));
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
// One project with one commit, at the path given. Two of these can carry the same folder name in
// different places, which is the case this whole file exists for.
function project(at) {
  fs.mkdirSync(at, { recursive: true });
  git(at, 'init', '-q', '-b', 'main');
  git(at, 'config', 'user.email', 'test@example.com');
  git(at, 'config', 'user.name', 'Test');
  fs.writeFileSync(path.join(at, 'readme.txt'), `the project at ${slash(at)}\n`);
  git(at, 'add', '-A');
  git(at, 'commit', '-qm', 'first');
  return at;
}

try {
  fs.mkdirSync(path.join(MC, 'rules'), { recursive: true });
  fs.mkdirSync(DEV, { recursive: true });
  const one = project(path.join(DEV, 'menerio'));
  const two = project(path.join(TMP, 'elsewhere', 'menerio'));

  // 1. Two projects of the same name, one managed copy each.
  const a = mc('new', '--repo', one, '--name', 'job-a', '--owner', 'session:tester');
  const b = mc('new', '--repo', two, '--name', 'job-a', '--owner', 'session:tester');
  assert.strictEqual(a.status, 0, a.err);
  assert.strictEqual(b.status, 0, b.err);
  const pathA = a.out.split('\n')[0].trim();
  const pathB = b.out.split('\n')[0].trim();
  assert.ok(fs.existsSync(pathA) && fs.existsSync(pathB), 'both copies are on the disk');
  assert.notStrictEqual(same(pathA), same(pathB));
  ok('two projects of the same name get two different places');

  const copies = path.join(MC, '.godspeed', 'worktrees');
  for (const p of [pathA, pathB]) {
    assert.ok(same(p).startsWith(same(copies) + '/'), `${p} is under ${copies}`);
    assert.ok(!same(p).startsWith(same(DEV) + '/'), `${p} is not in the projects folder`);
  }
  ok('both sit outside the projects folder, in one place of their own');

  // A new job adds nothing directly under the projects folder.
  assert.deepStrictEqual(fs.readdirSync(DEV).sort(), ['menerio'], 'the projects folder is as it was');
  ok('the projects folder gained no directory');

  // Git knows both, each from its own project.
  const listed = (repo) => git(repo, 'worktree', 'list', '--porcelain').split('\n')
    .filter(l => l.startsWith('worktree ')).map(l => same(l.slice(9)));
  assert.ok(listed(one).includes(same(fs.realpathSync(pathA))), 'the first copy is registered with Git');
  assert.ok(listed(two).includes(same(fs.realpathSync(pathB))), 'the second copy is registered with Git');
  assert.ok(!listed(one).includes(same(fs.realpathSync(pathB))), 'neither project claims the other project\'s copy');
  ok('Git has each copy registered against its own project');

  // 2. Found again after a restart: a second run of the program, reading only what was written down.
  const after = JSON.parse(mc('list', '--json').out);
  const found = after.filter(r => [same(pathA), same(pathB)].includes(same(r.path)));
  assert.strictEqual(found.length, 2, 'both records are there');
  for (const r of found) {
    assert.ok(r.registeredWithGit, 'the record still matches Git');
    assert.ok(fs.existsSync(r.repository), 'the record names the project it came from');
    assert.ok(r.gitCommonDir && r.owner === 'session:tester' && r.branch, 'the record names the Git folder, the owner and the branch');
  }
  assert.notStrictEqual(found[0].project, found[1].project, 'the two same-named projects group separately');
  ok('a later run finds both copies, their projects and their owners');

  // 3. A path that is already there is refused, and nothing about it changes.
  const before = fs.readFileSync(path.join(pathA, 'readme.txt'), 'utf8');
  const again = mc('new', '--repo', one, '--name', 'job-a', '--owner', 'session:tester');
  assert.notStrictEqual(again.status, 0);
  assert.match(again.err, /already there/);
  assert.strictEqual(fs.readFileSync(path.join(pathA, 'readme.txt'), 'utf8'), before);
  assert.strictEqual(listed(one).length, 2, 'Git still has the project and its one copy');
  ok('a copy that is already there is never written over');

  // 4. A second request for the same new copy, arriving while the first is still making it, is
  //    refused rather than being allowed to race it. The claim a run holds is a directory,
  //    because making a directory either happens or does not, on every system.
  const projectA = found.find(r => same(r.path) === same(pathA)).project;
  const claim = path.join(copies, projectA, 'job-b.claim');
  fs.mkdirSync(claim, { recursive: true });
  const raced = mc('new', '--repo', one, '--name', 'job-b', '--owner', 'session:tester');
  assert.notStrictEqual(raced.status, 0);
  assert.match(raced.err, /another request/);
  assert.ok(!fs.existsSync(path.join(copies, projectA, 'job-b')), 'nothing was made at the claimed path');
  fs.rmdirSync(claim);
  ok('two requests for the same copy cannot both make it');

  // 5. A destination that leads out of the allowed folder through a link is refused. On Windows a
  //    junction is the kind of link a program can make without being an administrator, and Node
  //    reports it as a link, which is what the check reads. The place a project's copies go is
  //    turned into such a link, so the next copy for it would be written outside the folder.
  const third = project(path.join(TMP, 'third', 'menerio'));
  const firstCopy = mc('new', '--repo', third, '--name', 'job-c', '--owner', 'session:tester');
  assert.strictEqual(firstCopy.status, 0, firstCopy.err);
  const keyHome = path.dirname(firstCopy.out.split('\n')[0].trim());
  git(third, 'worktree', 'remove', '--', firstCopy.out.split('\n')[0].trim());
  fs.rmSync(keyHome, { recursive: true, force: true });
  const outside = path.join(TMP, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  let linkMade = true;
  try { fs.symlinkSync(outside, keyHome, 'junction'); } catch (e) {
    try { fs.symlinkSync(outside, keyHome); } catch (e2) { linkMade = false; }
  }
  if (linkMade) {
    const belowLink = mc('new', '--repo', third, '--name', 'job-d', '--owner', 'session:tester');
    assert.notStrictEqual(belowLink.status, 0, 'a copy below a link is refused');
    assert.match(belowLink.err, /is a link/);
    assert.deepStrictEqual(fs.readdirSync(outside), [], 'nothing was written where the link led');
    ok('a copy is never written below a link that leaves the allowed folder');
  } else {
    ok('a copy below a link could not be tried here (this computer makes no links)');
  }

  // 6. What is the user's own stays the user's: the project checkout, and a worktree they made
  //    themselves, are not recorded and nothing here touches them.
  const theirs = path.join(DEV, 'their-own-copy');
  git(one, 'worktree', 'add', '-q', '-b', 'their-branch', '--', theirs);
  const records = JSON.parse(mc('list', '--json').out).map(r => same(r.path));
  assert.ok(!records.includes(same(theirs)), 'the copy the user made is not recorded as ours');
  assert.ok(!records.includes(same(one)), 'the project itself is not recorded as ours');
  assert.ok(fs.existsSync(path.join(theirs, 'readme.txt')), 'the copy the user made is untouched');
  ok('a project and a copy the user made are left out of the records');

  // 7. A name that is not a name is refused before Git is asked anything.
  for (const bad of ['../escape', 'with space', '']) {
    const r = mc('new', '--repo', one, '--name', bad, '--owner', 'session:tester');
    assert.notStrictEqual(r.status, 0, `"${bad}" is refused`);
    assert.match(r.err, /is not a name|nothing in it|usage/);
  }
  ok('a name that could climb out of the folder is refused');

  console.log(`\nmanaged worktrees: ${pass} passed`);
} finally {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* Windows keeps a handle now and then */ }
}
