#!/usr/bin/env node
/*
 * test-now-note-hook.js - proof that starter-godspeed/.claude/hooks/now-note.js puts the "now" note in
 * front of the assistant at the start of a session, and never gets in the way.
 *
 * Every case runs the hook as Claude Code and Codex run it: a payload on stdin, in a throwaway mission
 * control (a real git repository with AGENTS.md at its root). The two wiring cases run the very command
 * that .claude/settings.json and .codex/hooks.json hold, through a shell. All notes are invented.
 *
 * Run: node tools/test-now-note-hook.js
 */
"use strict";
require("./test-guard.cjs"); // never a real mission control (test-guard.bash says why)
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const KIT = path.dirname(__dirname);
const STARTER = path.join(KIT, "starter-godspeed");
const HOOK = path.join(STARTER, ".claude", "hooks", "now-note.js");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "kit-now-note-"));

let failures = 0;
const check = (name, cond, detail) => {
  console.log((cond ? "PASS  " : "FAIL  ") + name + (cond ? "" : "  (" + String(detail || "").slice(0, 400) + ")"));
  if (!cond) failures++;
};

let n = 0;
function godspeed(opts = {}) {
  const root = path.join(TMP, "mc-" + (++n));
  fs.mkdirSync(root);
  const g = (...a) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "ignore" });
  g("init", "-q");
  if (opts.agents !== false) fs.writeFileSync(path.join(root, "AGENTS.md"), "# operating manual\n");
  g("add", "."); g("commit", "-qm", "start", "--allow-empty");
  return root;
}
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
function writeNote(root, text, built = hoursAgo(1)) {
  const file = path.join(root, "notebook", "_system", "now_note", "current.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id: "current", type: "now_note", text, built_at: built, day: built.slice(0, 10) }));
}
function writeCalendar(root, text, built = hoursAgo(1)) {
  const file = path.join(root, ".godspeed", "now-calendar.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ text, built_at: built, day: built.slice(0, 10) }));
}

function run(payload, opts = {}) {
  const env = Object.assign({}, process.env);
  delete env.CLAUDE_PROJECT_DIR;
  if (opts.projectDir) env.CLAUDE_PROJECT_DIR = opts.projectDir;
  const r = spawnSync(process.execPath, [HOOK], {
    input: opts.raw !== undefined ? opts.raw : JSON.stringify(payload),
    encoding: "utf8", env, cwd: opts.cwd || TMP,
  });
  let out = null;
  try { out = r.stdout ? JSON.parse(r.stdout) : null; } catch (_) { out = "unparsable: " + r.stdout; }
  const context = out && out.hookSpecificOutput ? out.hookSpecificOutput.additionalContext : "";
  return { code: r.status, out, context, stdout: r.stdout, stderr: r.stderr };
}
const silent = (r) => r.code === 0 && r.stdout === "";
const start = (root, extra) => Object.assign({ hook_event_name: "SessionStart", session_id: "s-" + (++n), cwd: root, source: "startup" }, extra);

// ---------- the output shape ----------
{
  const root = godspeed();
  writeNote(root, "Now, as of 2026-12-22.\nOpen and past their last day: Fictional lease reply (last day 2026-12-10)");
  writeCalendar(root, "Calendar, next 7 days: 2026-12-23 10:00 Fictional dentist visit");
  const r = run(start(root), { projectDir: root });
  check("claude: SessionStart gives additionalContext in the hook output shape",
    r.code === 0 && r.out && r.out.hookSpecificOutput && r.out.hookSpecificOutput.hookEventName === "SessionStart" && typeof r.context === "string", JSON.stringify(r));
  check("the context starts with the [godspeed-now] marker and holds the note", /^\[godspeed-now\] Now, as of 2026-12-22\./.test(r.context) && /Fictional lease reply/.test(r.context), r.context);
  check("the calendar part of this computer follows the note", /Fictional lease reply[^]*\nCalendar, next 7 days: .*Fictional dentist visit/.test(r.context), r.context);
  check("a fresh note says nothing about being old", !/older than a day/.test(r.context), r.context);
  check("nothing but the one JSON object is printed", Object.keys(r.out).join() === "hookSpecificOutput", r.stdout);
}
{
  // Codex sends its working folder in cwd and no CLAUDE_PROJECT_DIR.
  const root = godspeed();
  writeNote(root, "Now, as of 2026-12-22.\nLeft open in the recent day logs: Fictional call the plumber back");
  const r = run(start(root, { cwd: path.join(root, "work") }), { cwd: root });
  check("codex: found from its working folder, without the project variable", /Fictional call the plumber back/.test(r.context), JSON.stringify(r));
  const sub = path.join(root, "deep", "er"); fs.mkdirSync(sub, { recursive: true });
  const r2 = run(start(root, { cwd: sub }), { cwd: sub });
  check("a session started in a sub folder still finds the mission control", /Fictional call the plumber back/.test(r2.context), JSON.stringify(r2));
}
{
  const root = godspeed({ agents: false });
  fs.mkdirSync(path.join(root, "up", "here"), { recursive: true });
  fs.writeFileSync(path.join(root, "up", "AGENTS.md"), "# manual\n");
  writeNote(path.join(root, "up"), "Now, as of 2026-12-22.\nFictional note without git at the top");
  const r = run(start(path.join(root, "up", "here")), { cwd: path.join(root, "up", "here") });
  check("a folder that holds an AGENTS.md is found without a git repository there", /Fictional note without git at the top/.test(r.context), JSON.stringify(r));
}

// ---------- old, long, only one of the two ----------
{
  const root = godspeed();
  writeNote(root, "Now, as of 2026-12-20.\nFictional old line", hoursAgo(40));
  writeCalendar(root, "Calendar, next 7 days: Fictional stale calendar entry", hoursAgo(40));
  const r = run(start(root), { projectDir: root });
  check("stale: a note built more than 36 hours ago says it is older than a day", /^\[godspeed-now\] This note is older than a day/.test(r.context) && /Fictional old line/.test(r.context), r.context);
  check("stale: a calendar part that old is left out", !/stale calendar entry/.test(r.context), r.context);
  const root2 = godspeed();
  writeNote(root2, "Now, as of 2026-12-22.\nFictional fresh line", hoursAgo(35));
  check("a note built 35 hours ago is still taken as current", !/older than a day/.test(run(start(root2), { projectDir: root2 }).context), "");
  const root3 = godspeed();
  writeNote(root3, "Now, as of 2026-12-22.\nFictional line", "not a date");
  check("a note with no readable time says it may be old", /older than a day/.test(run(start(root3), { projectDir: root3 }).context), "");
}
{
  const root = godspeed();
  writeCalendar(root, "Calendar, next 7 days: 2026-12-23 10:00 Fictional only calendar");
  const r = run(start(root), { projectDir: root });
  check("a calendar part alone is given when the shared note is missing", /Fictional only calendar/.test(r.context) && !/older than a day/.test(r.context), JSON.stringify(r));
}
{
  const root = godspeed();
  writeNote(root, "Now, as of 2026-12-22.\n" + "Fictional long line number x\n".repeat(200));
  const r = run(start(root), { projectDir: root });
  check("the text is capped", r.context.length > 100 && r.context.length <= 1800 && !/\.\.\.$/.test(r.context) && r.context.endsWith("x"), String(r.context.length));
}

// ---------- silence ----------
{
  const root = godspeed();
  check("no note yet: silent, exit 0", silent(run(start(root), { projectDir: root })), "");
  fs.mkdirSync(path.join(root, "notebook", "_system", "now_note"), { recursive: true });
  fs.writeFileSync(path.join(root, "notebook", "_system", "now_note", "current.json"), "{ this is not json");
  check("a broken note: silent, exit 0", silent(run(start(root), { projectDir: root })), "");
  writeNote(root, "   ");
  check("an empty note: silent, exit 0", silent(run(start(root), { projectDir: root })), "");
  fs.writeFileSync(path.join(root, "notebook", "_system", "now_note", "current.json"), JSON.stringify({ text: 42, built_at: hoursAgo(1) }));
  check("a note whose text is not text: silent, exit 0", silent(run(start(root), { projectDir: root })), "");
  fs.writeFileSync(path.join(root, "notebook", "_system", "now_note", "current.json"), "[1,2]");
  check("a note that is not an object: silent, exit 0", silent(run(start(root), { projectDir: root })), "");
  writeNote(root, "Now, as of 2026-12-22.\nFictional line");
  const fresh = JSON.parse(fs.readFileSync(path.join(root, "notebook", "_system", "now_note", "current.json"), "utf8"));
  fs.writeFileSync(path.join(root, "notebook", "_system", "now_note", "current.json"), JSON.stringify(Object.assign(fresh, { removed_at: hoursAgo(2) })));
  check("a removed note: silent, exit 0", silent(run(start(root), { projectDir: root })), "");
}
{
  const root = godspeed();
  writeNote(root, "Now, as of 2026-12-22.\nFictional line");
  check("not a SessionStart event: silent", silent(run(Object.assign(start(root), { hook_event_name: "Stop" }), { projectDir: root })), "");
  check("malformed input: silent, exit 0", silent(run(null, { projectDir: root, raw: "{ nope" })), "");
  check("empty input still reads the note (a start with no payload)", /Fictional line/.test(run(null, { projectDir: root, raw: "" }).context), "");
  check("a payload that is not an object: silent", silent(run(null, { projectDir: root, raw: "[1]" })), "");
  const nowhere = path.join(TMP, "no-mission-control"); fs.mkdirSync(nowhere);
  check("outside a mission control: silent", silent(run(start(nowhere), { cwd: nowhere })), "");
}

// ---------- the hook runs from the settings that register it ----------
function shell(command, root, env) {
  return spawnSync("bash", ["-c", command], { cwd: root, encoding: "utf8", env: Object.assign({}, process.env, env || {}),
    input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "w-" + (++n), cwd: root }) });
}
for (const [label, rel, env] of [["Claude Code", ".claude/settings.json", (root) => ({ CLAUDE_PROJECT_DIR: root })], ["Codex", ".codex/hooks.json", () => ({ CLAUDE_PROJECT_DIR: "" })]]) {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(path.join(STARTER, rel), "utf8")); } catch (_) {}
  const groups = (cfg && cfg.hooks && cfg.hooks.SessionStart) || [];
  const entry = groups.flatMap((g) => g.hooks || []).find((h) => /now-note\.js/.test(h.command || ""));
  check(label + ": " + rel + " registers the hook on SessionStart", !!entry && entry.type === "command", JSON.stringify(groups));
  if (!entry) continue;
  const root = godspeed();
  fs.mkdirSync(path.join(root, ".claude", "hooks"), { recursive: true });
  fs.copyFileSync(HOOK, path.join(root, ".claude", "hooks", "now-note.js"));
  writeNote(root, "Now, as of 2026-12-22.\nFictional wired line");
  const r = shell(entry.command, root, env(root));
  let out = null; try { out = JSON.parse(r.stdout); } catch (_) {}
  check(label + ": the registered command, run in a shell, gives the note",
    r.status === 0 && out && /\[godspeed-now\] Now, as of 2026-12-22\.[^]*Fictional wired line/.test(out.hookSpecificOutput.additionalContext), JSON.stringify({ status: r.status, out: r.stdout, err: r.stderr }));
  check(label + ": the entry stays alongside the top-folder hook on SessionStart", groups.some((g) => (g.hooks || []).some((h) => /no-new-top-folder\.js/.test(h.command || ""))), "");
}
{
  const parity = fs.readFileSync(path.join(KIT, "docs", "harness-parity.md"), "utf8");
  check("the parity document has a row for this hook, with Codex's /hooks trust step", /now-note\.js/.test(parity) && /\/hooks/.test(parity.slice(parity.indexOf("now-note.js"))), "");
}

// ---------- Generalised ----------
{
  const texts = [fs.readFileSync(HOOK, "utf8"), fs.readFileSync(__filename, "utf8")].join("\n");
  const banned = new RegExp(["mich" + "ael", "zel" + "bel", "C:\\\\\\\\godspeed", "work" + "/plans/"].join("|"), "i");
  check("no owner name, personal path or private plan in the hook or its tests", !banned.test(texts), (texts.match(banned) || [])[0]);
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
