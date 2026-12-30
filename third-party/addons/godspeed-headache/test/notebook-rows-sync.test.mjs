// #1429: a computer where the notebook does not run keeps headaches as notebook rows. The add-on's
// own sync commits and pushes exactly the files a command wrote, and nothing where the notebook
// syncs the folder itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TZ = "Europe/Berlin";
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "godspeed-headache.mjs");
const git = (cwd, ...a) => spawnSync("git", a, { cwd, encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A mission control folder cloned from a bare repository in a temporary folder, with the notebook's
// folder in it but no notebook running (no .godspeed/sync-config.json).
function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gh-rows-"));
  const remote = path.join(root, "remote.git"), dir = path.join(root, "mc");
  git(root, "init", "--bare", "-b", "main", remote);
  git(root, "clone", "-q", remote, dir);
  git(dir, "config", "user.email", "t@t"); git(dir, "config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# test\n");
  fs.mkdirSync(path.join(dir, "routines", "headache"), { recursive: true });
  fs.writeFileSync(path.join(dir, "routines", "headache", "settings.json"), JSON.stringify({ timezone: TZ }));
  fs.mkdirSync(path.join(dir, "notebook"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".godspeed"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".gitignore"), ".godspeed/\n");
  git(dir, "add", "."); git(dir, "commit", "-qm", "init"); git(dir, "push", "-q", "-u", "origin", "main");
  return { dir, remote };
}
const cli = (dir, now, ...args) => spawnSync(process.execPath, [BIN, ...args, "--godspeed", dir], { encoding: "utf8", env: { ...process.env, GODSPEED_NOW: now, GODSPEED_DEVICE: "", GODSPEED_HEADACHE_GIT_SYNC: "auto" } });
const remoteFiles = (remote) => git(remote, "ls-tree", "-r", "--name-only", "main").stdout.split(/\r?\n/).filter(Boolean);
const rowFiles = (list) => list.filter((f) => f.startsWith("notebook/Collections/Headaches"));
async function until(check, ms = 30000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = check(); if (v) return v; } return null; }

test("a row written with no notebook running is committed and pushed, and only the files the command wrote", async () => {
  const { dir, remote } = machine();
  // A page of the person's own in the same folder, not written by this command.
  fs.mkdirSync(path.join(dir, "notebook", "Notes"), { recursive: true });
  fs.writeFileSync(path.join(dir, "notebook", "Notes", "mine.md"), "half finished\n");
  const r = cli(dir, "2026-12-01T05:30:00Z", "start", "--at", "06:30", "--pain", "6");
  assert.equal(r.status, 0, r.stderr);
  const pushed = await until(() => rowFiles(remoteFiles(remote)).length >= 2 && remoteFiles(remote)); // the tracker and the row
  assert.ok(pushed, "the rows reached the remote repository");
  assert.ok(rowFiles(pushed).some((f) => f.endsWith(".md")), pushed.join("\n"));
  assert.ok(!pushed.includes("notebook/Notes/mine.md"), "a page the command did not write is never swept in");
  assert.equal(git(dir, "ls-files", "--others", "--exclude-standard", "--", "notebook/Collections").stdout.trim(), "", "nothing of the rows is left uncommitted");
  assert.equal(git(dir, "ls-files", "--others", "--exclude-standard", "--", "notebook/Notes").stdout.trim(), "notebook/Notes/mine.md", "the person's page stays untracked");

  // A removed row goes the same way.
  const before = rowFiles(pushed).filter((f) => !f.includes("/_system/"));
  const gone = cli(dir, "2026-12-01T05:35:00Z", "cancel");
  assert.equal(gone.status, 0, gone.stderr);
  const after = await until(() => { const l = remoteFiles(remote); return !before.every((f) => l.includes(f)) && l; });
  assert.ok(after, "the removal of the row reached the remote repository");
});

test("where the notebook syncs the folder itself the add-on commits nothing of the rows", async () => {
  const { dir, remote } = machine();
  fs.writeFileSync(path.join(dir, ".godspeed", "sync-config.json"), JSON.stringify({ enabled: true, repository: "folder", paths: ["*"] }));
  const head = git(dir, "rev-parse", "HEAD").stdout;
  const r = cli(dir, "2026-12-01T05:30:00Z", "start", "--at", "06:30");
  assert.equal(r.status, 0, r.stderr);
  await sleep(2500);
  assert.equal(git(dir, "rev-parse", "HEAD").stdout, head, "no commit");
  assert.deepEqual(rowFiles(remoteFiles(remote)), []);
  assert.ok(rowFiles(git(dir, "ls-files", "--others", "--exclude-standard").stdout.split("\n")).length > 0, "the rows are left for the notebook's own sync");
});

test("rows the person keeps out of git stay out of it, and no sync stays behind to try for ever", async () => {
  const { dir, remote } = machine();
  fs.writeFileSync(path.join(dir, ".gitignore"), ".godspeed/\nnotebook/\n");
  git(dir, "commit", "-qam", "my notebook stays here"); git(dir, "push", "-q");
  const head = git(dir, "rev-parse", "HEAD").stdout;
  const r = cli(dir, "2026-12-01T05:30:00Z", "start", "--at", "06:30");
  assert.equal(r.status, 0, r.stderr);
  const waiting = () => { try { return fs.readdirSync(path.join(dir, ".git", "godspeed-addons-sync")); } catch { return []; } };
  assert.ok(await until(() => waiting().length === 0), "its work item still waits: " + waiting().join(", "));
  assert.equal(git(dir, "rev-parse", "HEAD").stdout, head, "no commit");
  assert.deepEqual(rowFiles(remoteFiles(remote)), []);
});
