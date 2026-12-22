#!/usr/bin/env node
/**
 * now-note.js  -  SessionStart hook (Claude Code and Codex)
 *
 * Purpose: every chat starts knowing what is going on right now. Each night Godspeed writes one short
 * "now" note (deadlines past their last day, what comes up this week, calendar titles, goals that need
 * a look, what the last days left open), and this puts it in front of the assistant at the start of a
 * session. The text the assistant reads every session (AGENTS.md, the profile) is written once by hand
 * and goes stale; this note is rebuilt every night.
 *
 * What it reads, and nothing else (both files stay on this computer; nothing is sent anywhere):
 *   notebook/_system/now_note/current.json   {text, built_at, day}   the part that syncs
 *   .godspeed/now-calendar.json              {text, built_at, day}   the calendar, this computer only
 * It says "older than a day" when the note was built more than 36 hours ago, leaves out a calendar part
 * that old, and prints at most MAX_CHARS characters.
 *
 * It finds the mission control the way no-new-top-folder.js does (the git repository the session works
 * in, with AGENTS.md at its root), and falls back to the nearest folder above the session's that holds
 * an AGENTS.md. On any error, or with no note, it exits 0 and prints nothing: it must never trap a
 * session. Turning it off is your call: delete its entries in .claude/settings.json and
 * .codex/hooks.json (an update does not put a deleted entry back).
 *
 * Output (Claude Code and Codex):
 *   {"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"[godspeed-now] ..."}}
 * Tests: tools/test-now-note-hook.js. See docs/harness-parity.md for which assistants run it.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const MARKER = "[godspeed-now]";
const MAX_CHARS = 1700;
const STALE_MS = 36 * 3600 * 1000;
const NOTE = ["notebook", "_system", "now_note", "current.json"];
const CALENDAR = [".godspeed", "now-calendar.json"];

function readStdin() { try { return fs.readFileSync(0, "utf8"); } catch (_) { return ""; } }
function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return v && typeof v === "object" && !Array.isArray(v) && !v.removed_at ? v : null;
  } catch (_) { return null; }
}

// The mission control the session works in: the git repository with AGENTS.md at its root, else the
// nearest folder above the starting one that holds an AGENTS.md.
function findRoot(p) {
  const start = path.resolve(process.env.CLAUDE_PROJECT_DIR || (typeof p.cwd === "string" && p.cwd) || process.cwd());
  try {
    const top = execFileSync("git", ["-C", start, "rev-parse", "--show-toplevel"],
      { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (top && fs.existsSync(path.join(top, "AGENTS.md"))) return path.resolve(top);
  } catch (_) { /* no git, or not a repository: look upwards */ }
  for (let dir = start, up = null; dir !== up; up = dir, dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "AGENTS.md"))) return dir;
  }
  return "";
}

const age = (part) => { const at = Date.parse(part && part.built_at); return Number.isFinite(at) ? Date.now() - at : Infinity; };
const words = (part) => (part && typeof part.text === "string" ? part.text.trim() : "");

// The text to give, or "" when there is nothing to say.
function build(root) {
  const note = readJson(path.join(root, ...NOTE));
  const calendar = readJson(path.join(root, ...CALENDAR));
  const main = words(note);
  const cal = age(calendar) <= STALE_MS ? words(calendar) : "";
  if (!main && !cal) return "";
  const old = main && age(note) > STALE_MS;
  let text = [main, cal].filter(Boolean).join("\n");
  if (text.length > MAX_CHARS) {
    text = text.slice(0, MAX_CHARS);
    const cut = text.lastIndexOf("\n");
    text = (cut > 0 ? text.slice(0, cut) : text).trimEnd();
  }
  return MARKER + " " + (old ? "This note is older than a day, so some of it may have changed since. " : "") + text;
}

function main() {
  const raw = readStdin().trim();
  const p = raw ? JSON.parse(raw) : {};
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  const ev = p.hook_event_name || p.hookEventName;
  if (ev && ev !== "SessionStart") return;
  const root = findRoot(p);
  if (!root) return;
  const context = build(root);
  if (!context) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
}

if (require.main === module) { try { main(); } catch (_) { /* never trap a session */ } process.exit(0); }
else module.exports = { build, findRoot, MARKER };
