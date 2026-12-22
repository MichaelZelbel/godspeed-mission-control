#!/usr/bin/env node
/**
 * history-is-append-only.js  -  PreToolUse + SessionStart + Stop hook (Claude Code and Codex)
 *
 * Purpose: a page in observations/ about something that changes (a project, a tool, a subscription)
 * keeps what is true now on top and its history below, in this form:
 *
 *     ## Current State
 *     - **Key** (YYYY-MM-DD): value
 *     ## Log
 *     - (YYYY-MM-DD) Key: what happened
 *
 * The date on a state line means "checked as of", not "touched". Log lines are only ever added at the
 * end. A correction is a new dated line, and the state line is rewritten with its new date. This hook
 * keeps the second half: an assistant that "tidies" such a page may not edit, delete or move a log line,
 * because that loses the record of what changed when.
 *
 * What it checks. Only a page that is already in this form: a .md file under observations/ (not
 * MEMORY.md) that has both headings. Every other file, every page without the form and everything
 * outside observations/ is never refused. A new page, a line added at the end of the log and a changed
 * state line are always allowed. The page's old "## Log" lines must stay an unchanged prefix of its new
 * ones (line endings and trailing spaces do not count, nor do blank lines).
 *
 *   PreToolUse   (Edit, Write, MultiEdit; Codex's apply_patch) works out the file's new text and refuses
 *                with exit 2 and the reason on stderr when a log line would change.
 *   SessionStart stores each such page's log lines in a temporary folder.
 *   Stop         compares again and blocks once. This catches what the editing tools do not show: sed or
 *                a script, a Codex patch in a shape this hook does not read, a moved or deleted page.
 *
 * It does nothing outside a mission control (a folder with AGENTS.md). On any error it lets the call
 * through: it must never trap a session. If you want an old log line changed, edit the file yourself, or
 * turn this off by deleting its entries in .claude/settings.json and .codex/hooks.json.
 *
 * Loaded with require() it exports its parser (parsePage), which the weekly check reads too.
 * Tests: tools/test-history-hook.js. See docs/harness-parity.md for which assistants run it.
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const MARKER = "[history-guard]";
const STATE_DIR = process.env.HISTORY_IS_APPEND_ONLY_STATE_DIR || path.join(os.tmpdir(), "godspeed-history-is-append-only");
const MAX_PAGES = 3000;
const MAX_BYTES = 2 * 1024 * 1024;

// ---------------------------------------------------------------- the page format (also read by the weekly check)
const STATE_HEADING = /^#{2}\s+Current State\s*$/i;
const LOG_HEADING = /^#{2}\s+Log\s*$/i;
const ANY_H2 = /^#{1,2}\s+\S/;
const STATE_LINE = /^\s*[-*]\s+\*\*(.+?)\*\*\s*\((\d{4}-\d{2}-\d{2})\)\s*:\s*(.*)$/;
const LOG_LINE = /^\s*[-*]\s+\((\d{4}-\d{2}-\d{2})\)\s+([^:]+?)\s*:\s*(.*)$/;

// Line endings, trailing spaces and a leading byte-order mark are not changes.
const normalize = (text) => String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n");

/**
 * The page as the guard and the weekly check read it.
 * {format, state: [{key, date, value, line}], log: [{date, key, text, line}], logLines: [string],
 * unreadable: [{section, line, text}] (list items in either section that are not in the form)}
 * `format` is true when the page has both headings. `line` counts from 1. `logLines` holds every
 * non-blank normalized line of the log section (up to the next heading), the unit the guard compares.
 */
function parsePage(text) {
  const lines = normalize(text).split("\n");
  const out = { format: false, state: [], log: [], logLines: [], unreadable: [] };
  let section = "";
  let sawState = false, sawLog = false, fenced = false;
  lines.forEach((raw, i) => {
    // A page that quotes the format inside a code fence is not in the form: the fence is skipped whole.
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; return; }
    if (fenced) return;
    if (STATE_HEADING.test(raw)) { section = "state"; sawState = true; return; }
    if (LOG_HEADING.test(raw)) { section = "log"; sawLog = true; return; }
    if (ANY_H2.test(raw) && !/^#{3,}/.test(raw)) { section = ""; return; }
    if (section === "state") {
      const m = STATE_LINE.exec(raw);
      if (m) out.state.push({ key: m[1].trim(), date: m[2], value: m[3].trim(), line: i + 1 });
      else if (/^\s*[-*]\s/.test(raw)) out.unreadable.push({ section: "state", line: i + 1, text: raw.trim() });
    } else if (section === "log") {
      if (!raw.trim()) return;
      out.logLines.push(raw);
      const m = LOG_LINE.exec(raw);
      if (m) out.log.push({ date: m[1], key: m[2].trim(), text: m[3].trim(), line: i + 1 });
      else if (/^\s*[-*]\s/.test(raw)) out.unreadable.push({ section: "log", line: i + 1, text: raw.trim() });
    }
  });
  out.format = sawState && sawLog;
  return out;
}

// The first log line that is no longer there, unchanged, at its place; or null when the old lines are an unchanged prefix.
function firstBrokenLine(oldLines, newLines) {
  for (let i = 0; i < oldLines.length; i++) if (newLines[i] !== oldLines[i]) return { index: i, line: oldLines[i] };
  return null;
}

// ---------------------------------------------------------------- finding the page
function git(dir, args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
}
// The mission control the session works in: the git repository with AGENTS.md at its root, else the
// nearest folder above the starting one that holds an AGENTS.md.
function findRoot(p) {
  const start = path.resolve(process.env.CLAUDE_PROJECT_DIR || (typeof p.cwd === "string" && p.cwd) || process.cwd());
  try {
    const top = git(start, ["rev-parse", "--show-toplevel"]).trim();
    if (top && fs.existsSync(path.join(top, "AGENTS.md"))) return path.resolve(top);
  } catch (_) { /* no git here: look upwards */ }
  for (let dir = start, up = null; dir !== up; up = dir, dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "AGENTS.md"))) return dir;
  }
  return "";
}

// "observations/foo.md" when the file is a page this guard may look at, else "".
function pageOf(root, file, cwd) {
  if (typeof file !== "string" || !file) return "";
  const abs = path.resolve(cwd || root, file);
  const rel = path.relative(root, abs).split(path.sep).join("/");
  if (!rel || rel.startsWith("../") || path.isAbsolute(rel)) return "";
  const first = process.platform === "win32" || process.platform === "darwin" ? rel.toLowerCase() : rel;
  if (!first.startsWith("observations/") || !first.endsWith(".md")) return "";
  // MEMORY.md is the index, not a page in the form, on every system whatever its case.
  if (rel.toLowerCase() === "observations/memory.md") return "";
  return rel;
}

function readText(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    return fs.readFileSync(file, "utf8");
  } catch (_) { return null; }
}

// ---------------------------------------------------------------- what an edit would make of a file
function applyEdit(text, oldString, newString, all) {
  if (typeof oldString !== "string" || typeof newString !== "string" || oldString === "") return null;
  if (!text.includes(oldString)) {
    // Windows files with CRLF, edited with an old_string written with LF.
    const crlf = text.includes("\r\n");
    if (crlf && text.includes(oldString.replace(/\n/g, "\r\n"))) return applyEdit(text, oldString.replace(/\n/g, "\r\n"), newString.replace(/\r?\n/g, "\r\n"), all);
    return null; // the tool will refuse this edit itself
  }
  return all ? text.split(oldString).join(newString) : text.replace(oldString, () => newString);
}

// Codex's apply_patch: "*** Begin Patch / *** Update File: x / @@ / -old / +new / *** End Patch".
function parsePatch(patch) {
  const files = [];
  let cur = null, hunk = null;
  for (const raw of String(patch).replace(/\r\n?/g, "\n").split("\n")) {
    let m;
    if ((m = /^\*\*\* (Update|Add|Delete) File:\s*(.+?)\s*$/.exec(raw))) { cur = { op: m[1], file: m[2], hunks: [], moveTo: "" }; files.push(cur); hunk = null; continue; }
    if (!cur) continue;
    if ((m = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(raw))) { cur.moveTo = m[1]; continue; }
    if (raw.startsWith("*** End")) { cur = null; hunk = null; continue; }
    if (raw.startsWith("@@")) { hunk = { old: [], neu: [] }; cur.hunks.push(hunk); continue; }
    if (cur.op === "Update") {
      if (!hunk) { hunk = { old: [], neu: [] }; cur.hunks.push(hunk); }
      const tag = raw[0], rest = raw.slice(1);
      if (tag === " ") { hunk.old.push(rest); hunk.neu.push(rest); }
      else if (tag === "-") hunk.old.push(rest);
      else if (tag === "+") hunk.neu.push(rest);
    }
  }
  return files;
}
function applyHunks(text, hunks) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let from = 0;
  for (const h of hunks) {
    let at = -1;
    for (let i = from; i + h.old.length <= lines.length; i++) {
      if (h.old.every((l, j) => lines[i + j] === l)) { at = i; break; }
    }
    if (at < 0) return null;
    lines.splice(at, h.old.length, ...h.neu);
    from = at + h.neu.length;
  }
  return lines.join(eol);
}

// [{file, before, after}] for each page the tool call would write, where it can be told; [] otherwise.
function changesOf(p, root) {
  const tool = String(p.tool_name || p.toolName || "");
  const input = p.tool_input || p.toolInput || {};
  if (!input || typeof input !== "object") return [];
  const cwd = typeof p.cwd === "string" ? p.cwd : root;
  const out = [];
  const one = (file, make) => {
    const rel = pageOf(root, file, cwd);
    if (!rel) return;
    const before = readText(path.join(root, ...rel.split("/")));
    if (before === null) return; // a new page, or one that cannot be read: nothing to protect
    const after = make(before);
    if (typeof after === "string") out.push({ file: rel, before, after });
  };
  if (tool === "Write") {
    one(input.file_path || input.path, () => (typeof input.content === "string" ? input.content : null));
  } else if (tool === "Edit") {
    one(input.file_path || input.path, (t) => applyEdit(t, input.old_string, input.new_string, input.replace_all === true));
  } else if (tool === "MultiEdit") {
    one(input.file_path || input.path, (t) => {
      let cur = t;
      for (const e of Array.isArray(input.edits) ? input.edits : []) {
        cur = applyEdit(cur, e && e.old_string, e && e.new_string, !!(e && e.replace_all));
        if (cur === null) return null;
      }
      return cur;
    });
  } else {
    const patch = [input.command, input.input, input.patch].find((v) => typeof v === "string" && v.includes("*** Begin Patch"));
    if (patch) {
      for (const f of parsePatch(patch)) {
        // Deleting or moving a whole page loses no line of a page that stays: it is allowed.
        if (f.op === "Update" && !f.moveTo) one(f.file, (t) => applyHunks(t, f.hunks));
      }
    }
  }
  return out;
}

// The reason a refused edit is given, which names the line, the format and the way out.
function reason(file, broken) {
  const shown = broken.line.length > 160 ? broken.line.slice(0, 157) + "..." : broken.line;
  return MARKER + " This page keeps its history append-only: " + file + " would lose or change the log line \"" + shown + "\" (log line " + (broken.index + 1) + "). " +
    "Add a new dated line at the end of \"## Log\" instead, and rewrite the state line under \"## Current State\" with its new date. " +
    "A correction is a new line, never an edit of an old one. The page looks like this:\n" +
    "## Current State\n- **Key** (YYYY-MM-DD): value\n## Log\n- (YYYY-MM-DD) Key: what happened\n" +
    "If the person really wants an old log line changed, they can edit the file themselves.";
}

// ---------------------------------------------------------------- the record of a session
function statePath(root, sid) {
  const key = crypto.createHash("sha1").update(root + "\n" + String(sid)).digest("hex").slice(0, 16);
  return path.join(STATE_DIR, key + ".json");
}
function saveState(file, st) { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(file, JSON.stringify(st)); }
function loadState(file) {
  if (!fs.existsSync(file)) return null;
  const st = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!st || typeof st.pages !== "object" || Array.isArray(st.pages)) throw new Error("bad state");
  return st;
}
function walk(dir, found) {
  let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of names) {
    if (found.length >= MAX_PAGES) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".")) walk(full, found);
    else if (e.isFile() && e.name.endsWith(".md")) found.push(full);
  }
}
// {relative page: its log lines} for every page in the form under observations/.
function snapshot(root) {
  const files = [], pages = {};
  walk(path.join(root, "observations"), files);
  for (const f of files) {
    const rel = pageOf(root, f, root);
    if (!rel) continue;
    const text = readText(f);
    if (text === null) continue;
    const page = parsePage(text);
    if (page.format && page.logLines.length) pages[rel] = page.logLines;
  }
  return pages;
}

function readStdin() { try { return fs.readFileSync(0, "utf8"); } catch (_) { return ""; } }
function allow() { process.exit(0); }

function main() {
  const raw = readStdin().trim();
  const p = raw ? JSON.parse(raw) : null;
  if (!p || typeof p !== "object" || Array.isArray(p)) return allow();
  const ev = p.hook_event_name || p.hookEventName;
  if (!ev) return allow();
  const root = findRoot(p);
  if (!root) return allow();
  const sid = p.session_id || p.sessionId;

  if (ev === "PreToolUse") {
    for (const c of changesOf(p, root)) {
      const before = parsePage(c.before);
      if (!before.format || !before.logLines.length) continue;
      const broken = firstBrokenLine(before.logLines, parsePage(c.after).logLines);
      if (broken) { process.stderr.write(reason(c.file, broken) + "\n"); process.exit(2); }
    }
    return allow();
  }
  if (!sid) return allow();
  const file = statePath(root, sid);

  if (ev === "SessionStart") {
    if (!fs.existsSync(file)) saveState(file, { pages: snapshot(root) });
    return allow();
  }
  if (ev !== "Stop") return allow();
  // A scheduled job has nobody to ask, and its last message is its output.
  if (process.env.GODSPEED_MACHINE_RUN === "1") return allow();
  const st = loadState(file);
  if (!st) { saveState(file, { pages: snapshot(root) }); return allow(); }

  const hurt = [];
  for (const [rel, old] of Object.entries(st.pages)) {
    const text = readText(path.join(root, ...rel.split("/")));
    const now = text === null ? [] : parsePage(text).logLines;
    const broken = firstBrokenLine(old, now);
    if (text === null) { delete st.pages[rel]; continue; } // deleted or moved away as a whole page: no loss
    if (broken) hurt.push({ file: rel, broken, gone: false });
  }
  if (!hurt.length) { saveState(file, st); return allow(); }
  // Whatever is raised joins the record as it is now, so the same page is never raised twice.
  for (const h of hurt) {
    const text = readText(path.join(root, ...h.file.split("/")));
    const page = text === null ? null : parsePage(text);
    if (page && page.format && page.logLines.length) st.pages[h.file] = page.logLines; else delete st.pages[h.file];
  }
  saveState(file, st);
  if (p.stop_hook_active === true || p.stopHookActive === true) return allow();
  const list = hurt.map((h) => h.file + (h.gone ? " (gone or emptied)" : "") + ", log line " + (h.broken.index + 1) + ": \"" + (h.broken.line.length > 100 ? h.broken.line.slice(0, 97) + "..." : h.broken.line) + "\"").join("; ");
  process.stdout.write(JSON.stringify({ decision: "block", reason: MARKER + " A log line of a page that keeps its history append-only was changed or removed in this session: " + list + ". " +
    "Put the old line back exactly as it was, and say what changed in a new dated line at the end of \"## Log\" (and rewrite the state line with its new date). " +
    "Only if the person asked for the old line to change, say so and leave it. Then end the turn." }));
  process.exit(0);
}

if (require.main === module) { try { main(); } catch (_) { process.exit(0); } }
else module.exports = { parsePage, firstBrokenLine, normalize, pageOf, changesOf, snapshot, MARKER };
