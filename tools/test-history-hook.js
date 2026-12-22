#!/usr/bin/env node
/*
 * test-history-hook.js - proof that starter-godspeed/.claude/hooks/history-is-append-only.js lets a page in
 * observations/ that keeps "## Current State" on top and an append-only "## Log" below change its state and
 * grow its log, and refuses (or, at the end of the turn, sends back once) an edit that changes, moves or
 * removes an old log line. Pages without that form, MEMORY.md and everything outside observations/ are
 * never touched.
 *
 * Every case runs the hook as Claude Code and Codex run it: a payload on stdin, in a throwaway mission
 * control (a git repository with AGENTS.md at its root). All pages are invented.
 *
 * Run: node tools/test-history-hook.js
 */
"use strict";
require("./test-guard.cjs"); // never a real mission control (test-guard.bash says why)
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const KIT = path.dirname(__dirname);
const STARTER = path.join(KIT, "starter-godspeed");
const HOOK = path.join(STARTER, ".claude", "hooks", "history-is-append-only.js");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "kit-history-"));
const STATE = path.join(TMP, "state");

let failures = 0;
const check = (name, cond, detail) => {
  console.log((cond ? "PASS  " : "FAIL  ") + name + (cond ? "" : "  (" + String(detail || "").slice(0, 400) + ")"));
  if (!cond) failures++;
};

const PAGE = [
  "# Fictional garden project",
  "",
  "## Current State",
  "- **Fence** (2026-12-01): half painted",
  "- **Budget** (2026-12-01): 400 left",
  "## Log",
  "- (2026-11-02) Fence: bought paint",
  "- (2026-11-20) Budget: raised to 600",
  "- (2026-12-01) Fence: painted the north side",
].join("\n") + "\n";
const LOG1 = "- (2026-11-02) Fence: bought paint";
const LAST = "- (2026-12-01) Fence: painted the north side";

let n = 0;
function godspeed() {
  const root = path.join(TMP, "mc-" + (++n));
  fs.mkdirSync(path.join(root, "observations", "sub"), { recursive: true });
  const g = (...a) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "ignore" });
  g("init", "-q");
  fs.writeFileSync(path.join(root, "AGENTS.md"), "# operating manual\n");
  fs.writeFileSync(path.join(root, "observations", "garden.md"), PAGE);
  fs.writeFileSync(path.join(root, "observations", "sub", "deep.md"), PAGE.replace("garden project", "deep project"));
  g("add", "."); g("commit", "-qm", "start");
  return root;
}
const page = (root, name = "garden.md") => path.join(root, "observations", name);

function run(payload, opts = {}) {
  const env = Object.assign({}, process.env, { HISTORY_IS_APPEND_ONLY_STATE_DIR: opts.state || STATE });
  delete env.CLAUDE_PROJECT_DIR;
  if (opts.projectDir) env.CLAUDE_PROJECT_DIR = opts.projectDir;
  const r = spawnSync(process.execPath, [HOOK], {
    input: opts.raw !== undefined ? opts.raw : JSON.stringify(payload), encoding: "utf8", env, cwd: opts.cwd || TMP,
  });
  let out = null;
  try { out = r.stdout ? JSON.parse(r.stdout) : null; } catch (_) { out = "unparsable: " + r.stdout; }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out, blocked: !!(out && out.decision === "block"), reason: out && out.reason ? out.reason : "" };
}
const refused = (r) => r.code === 2 && /history-guard/.test(r.stderr) && r.stdout === "";
const allowed = (r) => r.code === 0 && r.stdout === "" && r.stderr === "";

// Claude Code payloads
const pre = (root, tool, input) => ({ hook_event_name: "PreToolUse", session_id: "s-" + (++n), cwd: root, tool_name: tool, tool_input: input });
const edit = (root, file, o, nw, all) => pre(root, "Edit", { file_path: file, old_string: o, new_string: nw, replace_all: !!all });
const write = (root, file, content) => pre(root, "Write", { file_path: file, content });
const multi = (root, file, edits) => pre(root, "MultiEdit", { file_path: file, edits });
// Codex payloads: its working folder in cwd, apply_patch carrying the patch text
const patch = (root, text) => ({ hook_event_name: "PreToolUse", session_id: "x-" + (++n), cwd: root, tool_name: "apply_patch", tool_input: { command: text } });
const o = (root) => ({ projectDir: root });

// ---------- refused: an old log line changed, removed, moved ----------
{
  const root = godspeed(), f = page(root);
  let r = run(edit(root, f, LOG1, "- (2026-11-02) Fence: bought green paint"), o(root));
  check("claude Edit: changing a log line is refused", refused(r), JSON.stringify(r));
  check("the reason names the line, the format and the way out", /bought paint/.test(r.stderr) && /## Current State/.test(r.stderr) && /## Log/.test(r.stderr) && /edit the file themselves/.test(r.stderr), r.stderr);
  r = run(edit(root, f, LOG1 + "\n", ""), o(root));
  check("claude Edit: removing a log line is refused", refused(r), JSON.stringify(r));
  r = run(edit(root, f, "bought paint", "bought stain", true), o(root));
  check("claude Edit with replace_all inside a log line is refused", refused(r), JSON.stringify(r));
  r = run(edit(root, f, LOG1 + "\n- (2026-11-20) Budget: raised to 600\n", "- (2026-11-20) Budget: raised to 600\n" + LOG1 + "\n"), o(root));
  check("claude Edit: moving a log line is refused", refused(r), JSON.stringify(r));
  r = run(edit(root, f, "- (2026-11-20) Budget: raised to 600\n", "- (2026-11-20) Budget: raised to 600\n- (2026-11-25) Budget: checked\n"), o(root));
  check("claude Edit: a new line in the middle of the log is refused (the log only grows at its end)", refused(r), JSON.stringify(r));
  r = run(write(root, f, PAGE.replace("raised to 600", "raised to 650")), o(root));
  check("claude Write: a whole page with one log line changed is refused", refused(r), JSON.stringify(r));
  r = run(write(root, f, PAGE.split("## Log")[0]), o(root));
  check("claude Write: a page rewritten without its log is refused", refused(r), JSON.stringify(r));
  r = run(write(root, f, PAGE.replace("## Log", "## History")), o(root));
  check("claude Write: renaming the log heading (which hides the log) is refused", refused(r), JSON.stringify(r));
  r = run(multi(root, f, [{ old_string: "Fence: bought paint", new_string: "Fence: bought paint and a brush" }]), o(root));
  check("claude MultiEdit: changing a log line is refused", refused(r), JSON.stringify(r));
  r = run(multi(root, f, [{ old_string: "half painted", new_string: "two thirds painted" }, { old_string: "raised to 600", new_string: "raised to 500" }]), o(root));
  check("claude MultiEdit: a good first edit does not excuse a bad second one", refused(r), JSON.stringify(r));
  r = run(edit(root, page(root, "sub/deep.md"), LOG1, "- (2026-11-02) Fence: x"), o(root));
  check("a page in a sub folder of observations/ is guarded too", refused(r), JSON.stringify(r));
  r = run(edit(root, "observations/garden.md", LOG1, "- (2026-11-02) Fence: x"), Object.assign(o(root), { cwd: root }));
  check("a relative path is resolved against the working folder", refused(r), JSON.stringify(r));
}

// ---------- allowed ----------
{
  const root = godspeed(), f = page(root);
  let r = run(edit(root, f, LAST, LAST + "\n- (2026-12-05) Fence: second coat"), o(root));
  check("claude Edit: a line added at the end of the log is allowed", allowed(r), JSON.stringify(r));
  r = run(edit(root, f, "- **Fence** (2026-12-01): half painted", "- **Fence** (2026-12-05): finished"), o(root));
  check("claude Edit: a changed state line is allowed", allowed(r), JSON.stringify(r));
  r = run(write(root, f, PAGE.replace("- **Fence** (2026-12-01): half painted", "- **Fence** (2026-12-05): finished") + "- (2026-12-05) Fence: second coat\n"), o(root));
  check("claude Write: a new state line and one more log line, everything else the same, is allowed", allowed(r), JSON.stringify(r));
  r = run(write(root, page(root, "new-page.md"), "# A new page\n## Current State\n## Log\n- (2026-12-05) Start: made\n"), o(root));
  check("claude Write: a new page is allowed", allowed(r), JSON.stringify(r));
  r = run(write(root, page(root, "garden.md"), PAGE + "\n## Notes\nSomething new below the log.\n"), o(root));
  check("a new section after the log is allowed", allowed(r), JSON.stringify(r));
  r = run(edit(root, f, "# Fictional garden project", "# Fictional garden project (2027)"), o(root));
  check("claude Edit: the title above the state is allowed", allowed(r), JSON.stringify(r));
  r = run(multi(root, f, [{ old_string: "400 left", new_string: "350 left" }, { old_string: LAST, new_string: LAST + "\n- (2026-12-06) Budget: 350 left" }]), o(root));
  check("claude MultiEdit: a state change plus an added log line is allowed", allowed(r), JSON.stringify(r));
}
{
  const root = godspeed();
  fs.writeFileSync(page(root, "old-style.md"), "# Old style\n\nJust a paragraph. - (2026-11-02) not a log\n");
  fs.writeFileSync(page(root, "only-state.md"), "# Half\n## Current State\n- **A** (2026-12-01): x\n");
  fs.writeFileSync(page(root, "MEMORY.md"), "# Memory\n```markdown\n## Current State\n- **Key** (YYYY-MM-DD): value\n## Log\n- (YYYY-MM-DD) Key: what happened\n```\n");
  fs.mkdirSync(path.join(root, "goals"), { recursive: true });
  fs.writeFileSync(path.join(root, "goals", "g.md"), PAGE);
  let r = run(write(root, page(root, "old-style.md"), "# Rewritten whole\n"), o(root));
  check("a page without the form is never refused", allowed(r), JSON.stringify(r));
  r = run(write(root, page(root, "only-state.md"), "# Half, with the state gone\n"), o(root));
  check("a page with only one of the two headings is never refused", allowed(r), JSON.stringify(r));
  r = run(edit(root, page(root, "MEMORY.md"), "what happened", "what changed"), o(root));
  check("MEMORY.md is never refused, though it shows the form", allowed(r), JSON.stringify(r));
  r = run(edit(root, path.join(root, "goals", "g.md"), LOG1, "- (2026-11-02) Fence: x"), o(root));
  check("a page outside observations/ is never refused", allowed(r), JSON.stringify(r));
  r = run(edit(root, path.join(root, "goals", "g.md"), LOG1, "- (2026-11-02) Fence: x"), { projectDir: root, cwd: root });
  check("same, with the working folder the mission control's", allowed(r), JSON.stringify(r));
  r = run(edit(root, path.join(os.tmpdir(), "elsewhere.md"), "a", "b"), o(root));
  check("a file outside the mission control is never refused", allowed(r), JSON.stringify(r));
  r = run(edit(root, page(root, "not-there.md"), "a", "b"), o(root));
  check("an edit of a page that does not exist is left to the tool", allowed(r), JSON.stringify(r));
  r = run(edit(root, page(root), "text that is not in the page", "x"), o(root));
  check("an edit whose old text is not in the page is left to the tool", allowed(r), JSON.stringify(r));
  r = run(pre(root, "Bash", { command: "sed -i 's/bought paint/x/' observations/garden.md" }), o(root));
  check("a shell command is not judged before it runs (the end-of-turn check catches it)", allowed(r), JSON.stringify(r));
  r = run(pre(root, "Read", { file_path: page(root) }), o(root));
  check("reading a page is never refused", allowed(r), JSON.stringify(r));
}

// ---------- line endings ----------
{
  const root = godspeed(), f = page(root);
  fs.writeFileSync(f, PAGE.replace(/\n/g, "\r\n"));
  let r = run(edit(root, f, LAST, LAST + "\n- (2026-12-05) Fence: second coat"), o(root));
  check("a CRLF page edited with LF text: an added line is allowed", allowed(r), JSON.stringify(r));
  r = run(edit(root, f, LOG1, "- (2026-11-02) Fence: x"), o(root));
  check("a CRLF page edited with LF text: a changed line is still refused", refused(r), JSON.stringify(r));
  r = run(write(root, f, PAGE), o(root));
  check("line endings changed from CRLF to LF alone are allowed", allowed(r), JSON.stringify(r));
  fs.writeFileSync(f, PAGE);
  r = run(write(root, f, PAGE.replace(/\n/g, "  \n")), o(root));
  check("trailing spaces added to every line are allowed", allowed(r), JSON.stringify(r));
  r = run(write(root, f, PAGE.replace("## Log\n", "## Log\n\n").replace(LAST, "\n" + LAST + "\n")), o(root));
  check("blank lines added around log lines are allowed", allowed(r), JSON.stringify(r));
  r = run(write(root, f, "\uFEFF" + PAGE), o(root));
  check("a byte-order mark is allowed", allowed(r), JSON.stringify(r));
}

// ---------- Codex ----------
{
  const root = godspeed();
  const update = (hunk) => "*** Begin Patch\n*** Update File: observations/garden.md\n@@\n" + hunk + "\n*** End Patch\n";
  let r = run(patch(root, update(" ## Log\n-" + LOG1 + "\n+- (2026-11-02) Fence: x\n " + "- (2026-11-20) Budget: raised to 600")), { cwd: root });
  check("codex apply_patch: changing a log line is refused", refused(r), JSON.stringify(r));
  r = run(patch(root, update(" " + LAST + "\n+- (2026-12-05) Fence: second coat")), { cwd: root });
  check("codex apply_patch: adding a line at the end of the log is allowed", allowed(r), JSON.stringify(r));
  r = run(patch(root, update("-- **Fence** (2026-12-01): half painted\n+- **Fence** (2026-12-05): finished")), { cwd: root });
  check("codex apply_patch: changing a state line is allowed", allowed(r), JSON.stringify(r));
  r = run(patch(root, "*** Begin Patch\n*** Delete File: observations/garden.md\n*** End Patch\n"), { cwd: root });
  check("codex apply_patch: deleting a whole page is allowed", allowed(r), JSON.stringify(r));
  r = run(patch(root, "*** Begin Patch\n*** Update File: observations/garden.md\n*** Move to: archives/garden.md\n@@\n-# Fictional garden project\n+# Fictional garden project, archived\n*** End Patch\n"), { cwd: root });
  check("codex apply_patch: moving a whole page is allowed", allowed(r), JSON.stringify(r));
  r = run(patch(root, "*** Begin Patch\n*** Add File: observations/fresh.md\n+# Fresh\n+## Current State\n+## Log\n*** End Patch\n"), { cwd: root });
  check("codex apply_patch: a new page is allowed", allowed(r), JSON.stringify(r));
  r = run(patch(root, "*** Begin Patch\n*** Update File: observations/garden.md\n@@\n-this text is nowhere in the page\n+x\n*** End Patch\n"), { cwd: root });
  check("codex apply_patch: a patch that does not fit is left to the tool", allowed(r), JSON.stringify(r));
  r = run(patch(root, "*** Begin Patch\n*** Update File: goals/other.md\n@@\n-a\n+b\n*** End Patch\n"), { cwd: root });
  check("codex apply_patch: a file outside observations/ is never refused", allowed(r), JSON.stringify(r));
  r = run({ hook_event_name: "PreToolUse", session_id: "x", cwd: root, tool_name: "apply_patch", tool_input: { weird: true } }, { cwd: root });
  check("codex: a patch in a shape this hook cannot read is allowed", allowed(r), JSON.stringify(r));
}

// ---------- malformed input ----------
{
  const root = godspeed();
  check("empty input is allowed", allowed(run(null, { raw: "", projectDir: root })), "");
  check("input that is not JSON is allowed", allowed(run(null, { raw: "{ nope", projectDir: root })), "");
  check("JSON that is not an object is allowed", allowed(run(null, { raw: "[1,2]", projectDir: root })), "");
  check("a payload with no event is allowed", allowed(run({ tool_name: "Edit" }, o(root))), "");
  check("a payload with a tool input that is not an object is allowed", allowed(run({ hook_event_name: "PreToolUse", cwd: root, tool_name: "Edit", tool_input: "x" }, o(root))), "");
  check("an Edit with no strings is allowed", allowed(run(pre(root, "Edit", { file_path: page(root) }), o(root))), "");
  const nowhere = path.join(TMP, "no-mission-control"); fs.mkdirSync(nowhere);
  fs.mkdirSync(path.join(nowhere, "observations")); fs.writeFileSync(path.join(nowhere, "observations", "g.md"), PAGE);
  check("outside a mission control (no AGENTS.md) it does nothing",
    allowed(run(edit(nowhere, path.join(nowhere, "observations", "g.md"), LOG1, "x"), { cwd: nowhere })), "");
}

// ---------- the end-of-turn check ----------
const session = (root, id) => ({ hook_event_name: "SessionStart", session_id: id, cwd: root, source: "startup" });
const stop = (root, id, extra) => Object.assign({ hook_event_name: "Stop", session_id: id, cwd: root, stop_hook_active: false, last_assistant_message: "Done." }, extra || {});
{
  const root = godspeed(), id = "st-1", oo = o(root);
  check("session start answers nothing", allowed(run(session(root, id), oo)), "");
  fs.appendFileSync(page(root), "- (2026-12-05) Fence: second coat\n");
  fs.writeFileSync(page(root), fs.readFileSync(page(root), "utf8").replace("half painted", "nearly done"));
  check("stop: lines added and a state line changed pass", allowed(run(stop(root, id), oo)), "");
  // What sed does, outside the editing tools:
  fs.writeFileSync(page(root), fs.readFileSync(page(root), "utf8").replace("bought paint", "bought stain"));
  const first = run(stop(root, id), oo);
  check("stop: a log line changed outside the editing tools sends the assistant back once", first.blocked && first.code === 0 && /bought paint/.test(first.reason) && /garden\.md/.test(first.reason), JSON.stringify(first));
  check("stop: the same change is not raised twice in a session", allowed(run(stop(root, id), oo)), "");
}
{
  const root = godspeed(), id = "st-2", oo = o(root);
  run(session(root, id), oo);
  fs.writeFileSync(page(root), fs.readFileSync(page(root), "utf8").replace(LAST + "\n", ""));
  const r = run(stop(root, id, { stop_hook_active: true }), oo);
  check("stop: when a stop hook already fired, it lets the session end", allowed(r), JSON.stringify(r));
  check("stop: ...and the page it saw is not raised again", allowed(run(stop(root, id), oo)), "");
}
{
  const root = godspeed(), id = "st-3", oo = o(root);
  run(session(root, id), oo);
  fs.rmSync(page(root, "sub/deep.md"));
  const r = run(stop(root, id), oo);
  check("stop: a page deleted or moved away as a whole is no loss", allowed(r), JSON.stringify(r));

}
{
  const root = godspeed(), id = "st-4", oo = o(root);
  run(session(root, id), oo);
  fs.writeFileSync(page(root, "new-one.md"), "# New\n## Current State\n## Log\n- (2026-12-05) Start: made\n");
  fs.writeFileSync(page(root, "old-style.md"), "# Plain page\n");
  check("stop: a page created in the session, and a plain page, are never raised", allowed(run(stop(root, id), oo)), "");
}
{
  const root = godspeed(), id = "st-5", oo = o(root);
  fs.writeFileSync(page(root), fs.readFileSync(page(root), "utf8").replace("bought paint", "bought stain"));
  check("stop: with no record of the session start it only takes the page as it is", allowed(run(stop(root, id), oo)), "");
  check("stop: ...and the next stop sees the record it made", allowed(run(stop(root, id), oo)), "");
}
{
  const root = godspeed(), id = "st-6", oo = o(root);
  run(session(root, id), oo);
  fs.writeFileSync(page(root), fs.readFileSync(page(root), "utf8").replace("bought paint", "bought stain"));
  const env = run(stop(root, id), Object.assign({}, oo));
  check("codex-shaped Stop (working folder in cwd, no project variable) raises it too", run(session(root, "cx-1"), { cwd: root }).code === 0 && (() => {
    fs.writeFileSync(page(root), fs.readFileSync(page(root), "utf8").replace("bought stain", "bought tape"));
    return run(stop(root, "cx-1"), { cwd: root }).blocked;
  })(), JSON.stringify(env));
  const scheduled = godspeed(); run(session(scheduled, "m-1"), o(scheduled));
  fs.writeFileSync(page(scheduled), fs.readFileSync(page(scheduled), "utf8").replace("bought paint", "bought stain"));
  const prev = process.env.GODSPEED_MACHINE_RUN; process.env.GODSPEED_MACHINE_RUN = "1";
  const r = run(stop(scheduled, "m-1"), o(scheduled));
  if (prev === undefined) delete process.env.GODSPEED_MACHINE_RUN; else process.env.GODSPEED_MACHINE_RUN = prev;
  check("stop: a scheduled job has nobody to ask and is let through", allowed(r), JSON.stringify(r));
}

// ---------- the parser, as the weekly check loads it ----------
{
  const { parsePage, firstBrokenLine } = require(HOOK);
  const p = parsePage(PAGE);
  check("the parser is exported when the file is loaded with require", typeof parsePage === "function" && typeof firstBrokenLine === "function", "");
  check("the parser reads the state lines", p.format && p.state.length === 2 && p.state[0].key === "Fence" && p.state[0].date === "2026-12-01" && p.state[0].value === "half painted" && p.state[0].line === 4, JSON.stringify(p.state));
  check("the parser reads the log lines with their day, key and line number", p.log.length === 3 && p.log[2].date === "2026-12-01" && p.log[2].key === "Fence" && p.log[2].text === "painted the north side" && p.log[2].line === 9, JSON.stringify(p.log));
  check("a page without the form says so", parsePage("# Plain\n\nJust text.\n").format === false && parsePage("## Current State\n- **A** (2026-01-01): x\n").format === false, "");
  check("CRLF is read like LF", parsePage(PAGE.replace(/\n/g, "\r\n")).log.length === 3, "");
}

// ---------- the hook runs from the settings that register it ----------
function shell(command, root, env, payload) {
  return spawnSync("bash", ["-c", command], { cwd: root, encoding: "utf8", env: Object.assign({}, process.env, { HISTORY_IS_APPEND_ONLY_STATE_DIR: STATE }, env || {}), input: JSON.stringify(payload) });
}
for (const [label, rel, env] of [["Claude Code", ".claude/settings.json", (root) => ({ CLAUDE_PROJECT_DIR: root })], ["Codex", ".codex/hooks.json", () => ({ CLAUDE_PROJECT_DIR: "" })]]) {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(path.join(STARTER, rel), "utf8")); } catch (_) {}
  const events = (cfg && cfg.hooks) || {};
  const groups = (ev) => (events[ev] || []).filter((g) => (g.hooks || []).some((h) => /history-is-append-only\.js/.test(h.command || "")));
  for (const ev of ["PreToolUse", "SessionStart", "Stop"]) check(label + ": " + rel + " registers the hook for " + ev, groups(ev).length === 1, JSON.stringify(Object.keys(events)));
  const pg = groups("PreToolUse")[0];
  const matcher = (pg && pg.matcher) || "";
  check(label + ": its PreToolUse matcher covers Edit, Write and MultiEdit" + (label === "Codex" ? " and apply_patch" : ""),
    ["Edit", "Write", "MultiEdit"].concat(label === "Codex" ? ["apply_patch"] : []).every((t) => new RegExp("^(?:" + matcher + ")$").test(t)), matcher);
  const entry = pg && pg.hooks.find((h) => /history-is-append-only\.js/.test(h.command));
  if (!entry) continue;
  const root = godspeed();
  fs.mkdirSync(path.join(root, ".claude", "hooks"), { recursive: true });
  fs.copyFileSync(HOOK, path.join(root, ".claude", "hooks", "history-is-append-only.js"));
  const bad = shell(entry.command, root, env(root), edit(root, page(root), LOG1, "- (2026-11-02) Fence: x"));
  check(label + ": the registered command, run in a shell, refuses a changed log line (exit 2)", bad.status === 2 && /history-guard/.test(bad.stderr), JSON.stringify({ s: bad.status, e: bad.stderr, o: bad.stdout }));
  const good = shell(entry.command, root, env(root), edit(root, page(root), LAST, LAST + "\n- (2026-12-06) Fence: done"));
  check(label + ": ...and allows an added one", good.status === 0 && good.stdout === "", JSON.stringify({ s: good.status, e: good.stderr }));
}
{
  const parity = fs.readFileSync(path.join(KIT, "docs", "harness-parity.md"), "utf8");
  check("the parity document has a row for this hook", /history-is-append-only\.js/.test(parity), "");
  const memory = fs.readFileSync(path.join(STARTER, "observations", "MEMORY.md"), "utf8");
  check("the starter's MEMORY.md teaches the form", /## Current State/.test(memory) && /## Log/.test(memory) && /append/i.test(memory), "");
}

// ---------- Linux path case, and the form quoted inside a code fence ----------
{
  const hook = require(HOOK);
  const root = godspeed();
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    check("linux: observations/MEMORY.md is not a page in the form", hook.pageOf(root, path.join(root, "observations", "MEMORY.md"), root) === "", "");
    check("linux: a page that is not MEMORY.md still counts", hook.pageOf(root, page(root), root) === "observations/garden.md", "");
  } finally { Object.defineProperty(process, "platform", real); }
  const quoted = "# Notes\n\n```markdown\n## Current State\n- **Key** (YYYY-MM-DD): value\n## Log\n- (YYYY-MM-DD) Key: what happened\n```\n\nSome prose after the fence.\n";
  const parsed = hook.parsePage(quoted);
  check("a page that only quotes the form inside a fence is not in the form", parsed.format === false && parsed.logLines.length === 0, JSON.stringify(parsed));
  const mixed = hook.parsePage(PAGE + "\n```\n## Log\n- (2026-01-01) X: y\n```\n");
  check("lines inside a fence are not read as log lines", mixed.format && mixed.logLines.length === 3, JSON.stringify(mixed.logLines));
  const odd = hook.parsePage(PAGE.replace("## Log\n", "## Log\n- no date here\n"));
  check("a list item that is not in the form is reported as unreadable", odd.unreadable.length === 1 && odd.unreadable[0].section === "log" && odd.unreadable[0].line === 7, JSON.stringify(odd.unreadable));
  fs.writeFileSync(page(root, "quoted.md"), quoted);
  const r = run(write(root, page(root, "quoted.md"), "# Rewritten\n"), o(root));
  check("a page that only quotes the form is never refused", allowed(r), JSON.stringify(r));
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
