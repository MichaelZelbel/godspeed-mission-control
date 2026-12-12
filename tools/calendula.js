/*
 * calendula.js - the calendar program the morning brief reads calendar files with, and the private
 * folder a calendar's secret link is kept in. A module, not a command.
 *
 * WHY (2.0.0-beta.44, ticket 11, #1459). The brief reads a calendar by its secret link: the address
 * Google Calendar (and most other calendars) offers that serves the whole calendar as one iCalendar
 * file to anyone who holds it. Turning that file into the day's events, with repeating events
 * expanded, moved and cancelled ones applied and every time in the person's own zone, is a calendar
 * program's job, so Godspeed uses one: Calendula 1.0.0 by the Pimalaya project (the makers of
 * Himalaya, which reads Gmail), pinned by archive and SHA-256 in calendula.json and fetched the way
 * mc-mail-imap.js fetches Himalaya. Calendula only reads the files Godspeed downloaded into a folder
 * (its "vdir" store); it never sees the link and never reaches a calendar.
 *
 * WHERE THINGS LIVE, all on THIS computer and never in the mission control folder or its Git history:
 *   ~/.godspeed/calendar/bin/              the pinned Calendula (and installed.json, what was checked)
 *   ~/.godspeed/calendar/<source id>.age   a calendar's secret link, locked with age to the key below
 *   ~/.godspeed/calendar/<source id>.owner the mission control folder the calendar belongs to
 *   ~/.godspeed/calendar/key.txt           that key
 *   ~/.godspeed/calendar/vdir/<source id>/ the last downloaded copy, one .ics file per event
 *   ~/.godspeed/calendar/calendula.toml    Calendula's settings, Godspeed's own (no secret in it)
 * The folder is readable by this account only (on Windows by its access list, not by a mode flag).
 * GODSPEED_CALENDAR_HOME moves the home folder these sit under (tests).
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const MANIFEST = require("./calendula.json");
const SOURCE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

// ============================================================ where things are
const home = () => process.env.GODSPEED_CALENDAR_HOME || os.homedir();
const base = () => path.join(home(), ".godspeed", "calendar");
const binDir = () => path.join(base(), "bin");
const platformKey = () => process.platform + "-" + process.arch;
const assetFor = key => MANIFEST.assets[key] || null;
const exeName = a => (a ? a.binary : process.platform === "win32" ? "calendula.exe" : "calendula");
const exePath = (key = platformKey()) => path.join(binDir(), exeName(assetFor(key)));
const linkFile = id => {
  if (!SOURCE_ID.test(String(id || ""))) throw new Error("Choose a calendar by its id");
  return path.join(base(), id + ".age");
};
const fail = (kind, message) => Object.assign(new Error(message), { kind });

// The folder is this account's alone. On Windows a mode flag means nothing, so the access list is
// set: inheritance off, full control for this account and for the system, nobody else (as
// mc-mail-imap.js does for the mail folder).
function ensureBase() {
  const d = base();
  const fresh = !fs.existsSync(d);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(d, 0o700); } catch (e) { /* Windows */ }
  if (process.platform === "win32" && (fresh || !fs.existsSync(path.join(d, ".acl")))) {
    // By full path: in Git Bash a bare "whoami" is a different program that knows no /user.
    const sys32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
    const who = spawnSync(path.join(sys32, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
    const sid = ((who.stdout || "").match(/"(S-1-[0-9-]+)"/) || [])[1];
    if (sid) {
      const r = spawnSync(path.join(sys32, "icacls.exe"), [d, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/grant:r", "*S-1-5-18:(OI)(CI)F"], { encoding: "utf8", windowsHide: true });
      if (r.status === 0) fs.writeFileSync(path.join(d, ".acl"), "owner-only " + sid + "\n");
    }
  }
  return d;
}

// ============================================================ the pinned program
// The installed program, or null when it is not installed (or is not the pinned one).
function installed(key = platformKey()) {
  const a = assetFor(key);
  if (!a) return null;
  try {
    const done = JSON.parse(fs.readFileSync(path.join(binDir(), "installed.json"), "utf8"));
    return done.version === MANIFEST.version && done.sha256 === a.sha256 && fs.existsSync(exePath(key)) ? exePath(key) : null;
  } catch (e) { return null; }
}

// Where the archive comes from: Pimalaya's release on GitHub, or, for the tests only, a stand-in on
// this computer.
function downloadBase() {
  const t = process.env.GODSPEED_CALENDULA_DOWNLOAD;
  if (!t) return MANIFEST.download;
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(t)) throw new Error("GODSPEED_CALENDULA_DOWNLOAD may only name a stand-in on 127.0.0.1");
  return t;
}

// Installs the pinned Calendula for this computer once and returns its path; a second call finds it
// and downloads nothing. Errors carry a kind: not-supported (no archive for this kind of computer, or
// the program does not start here), not-installed (it could not be downloaded), integrity (what was
// downloaded is not the pinned archive). Nothing is kept unless every check passed.
async function install({ say = () => {}, platform = platformKey() } = {}) {
  const a = assetFor(platform);
  if (!a || platform !== platformKey()) {
    throw fail("not-supported", `Godspeed's calendar reader has no version for this kind of computer (${platform}), so calendars cannot be read here yet.`);
  }
  const ready = installed(platform);
  if (ready) return ready;
  ensureBase();
  let tgz;
  if (process.env.GODSPEED_CALENDULA_ARCHIVE) {
    try { tgz = fs.readFileSync(process.env.GODSPEED_CALENDULA_ARCHIVE); }
    catch (e) { throw fail("not-installed", "The calendar reader's archive could not be read on this computer. Nothing was installed."); }
  } else {
    const from = downloadBase() + a.asset;
    say(`Fetching the calendar reader (Calendula ${MANIFEST.version}, about 7 MB) from its official release page. This happens once.`);
    let res;
    try { res = await fetch(from, { signal: AbortSignal.timeout(120000) }); }
    catch (e) { throw fail("not-installed", "The calendar reader could not be downloaded (" + (e.cause && e.cause.code || e.name || "no answer") + "). It is tried again next time. Nothing was installed."); }
    if (!res.ok) throw fail("not-installed", "The calendar reader could not be downloaded (its release page answered " + res.status + "). It is tried again next time. Nothing was installed.");
    tgz = Buffer.from(await res.arrayBuffer());
  }
  const sum = crypto.createHash("sha256").update(tgz).digest("hex");
  if (sum !== a.sha256) throw fail("integrity", `The downloaded calendar reader is not the pinned one (SHA-256 ${sum.slice(0, 16)}..., expected ${a.sha256.slice(0, 16)}...). Nothing was installed.`);
  // A .tgz is gzip around tar: the few lines age's fetcher already has (mc-mail-age.js).
  let files;
  try { files = require("./mc-mail-age.js").untar(tgz, [a.binary]); }
  catch (e) { throw fail("integrity", "The calendar reader's archive could not be unpacked. Nothing was installed."); }
  if (!files[a.binary]) throw fail("integrity", "The calendar reader's archive does not contain " + a.binary + ". Nothing was installed.");
  fs.mkdirSync(binDir(), { recursive: true, mode: 0o700 });
  const target = exePath(platform), tmp = target + "." + process.pid + ".new";
  fs.writeFileSync(tmp, files[a.binary], { mode: 0o700 });
  // It has to start here before it is kept: a copy that cannot run would only move the failure to
  // the morning.
  const v = spawnSync(tmp, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 20000 });
  if (v.status !== 0 || !(v.stdout || "").includes("v" + MANIFEST.version)) {
    try { fs.unlinkSync(tmp); } catch (e) { /* */ }
    throw fail("not-supported", "Godspeed's calendar reader does not start on this computer (" + ((v.stderr || v.error && v.error.code || "").trim().split(/\r?\n/)[0] || "no answer") + "). Nothing was installed.");
  }
  fs.renameSync(tmp, target);
  const record = path.join(binDir(), "installed.json");
  fs.writeFileSync(record + ".tmp", JSON.stringify({ version: MANIFEST.version, asset: a.asset, sha256: a.sha256, at: new Date().toISOString() }, null, 1));
  fs.renameSync(record + ".tmp", record);
  return target;
}

// ============================================================ the locked link
// age, which locks the link away: one the person installed, else the copy mc-mail fetched, else it
// is fetched now (mc-mail-age.js), the same program and key handling as the Gmail app password.
async function readyAge() {
  const G = require("./mc-mail-gmail.js");
  if (!G.findAge("age") || !G.findAge("age-keygen")) {
    try { await G.readyAge(); } catch (e) { throw fail("no-lock", "The small program called age, which locks the calendar's link away, is not on this computer and could not be fetched. Nothing was kept."); }
  }
  const age = G.findAge("age"), keygen = G.findAge("age-keygen");
  if (!age || !keygen) throw fail("no-lock", "The small program called age, which locks the calendar's link away, is not on this computer. Nothing was kept.");
  return { age, keygen };
}
function calendarKey(keygen) {
  const keyFile = path.join(base(), "key.txt");
  if (fs.existsSync(keyFile)) return keyFile;
  const r = spawnSync(keygen, ["-o", keyFile], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0 || !fs.existsSync(keyFile)) throw fail("no-lock", "Could not make a key for the calendar's link on this computer. Nothing was kept.");
  try { fs.chmodSync(keyFile, 0o600); } catch (e) { /* Windows: the folder's access list covers it */ }
  return keyFile;
}

// Keeps a calendar's secret link locked in <source id>.age. The link reaches age on its standard
// input, never in a command line.
async function lockLink(id, link) {
  const target = linkFile(id);
  const { age, keygen } = await readyAge();
  ensureBase();
  if (process.platform === "win32" && !fs.existsSync(path.join(base(), ".acl"))) throw fail("no-lock", "The calendar folder could not be made private to this Windows account, so the link was not kept.");
  const key = calendarKey(keygen);
  const pub = spawnSync(keygen, ["-y", key], { encoding: "utf8", windowsHide: true });
  const recipient = (pub.stdout || "").trim().split(/\r?\n/).pop();
  if (!/^age1/.test(recipient)) throw fail("no-lock", "Could not read the public half of the calendar key. Nothing was kept.");
  const tmp = target + "." + process.pid + ".tmp";
  const r = spawnSync(age, ["-e", "-r", recipient, "-o", tmp], { input: link, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) { try { fs.unlinkSync(tmp); } catch (e) { /* */ } throw fail("no-lock", "Could not lock the calendar's link. Nothing was kept."); }
  try { fs.chmodSync(tmp, 0o600); } catch (e) { /* */ }
  fs.renameSync(tmp, target);
  return target;
}
// The link, or null when it is not kept on this computer or cannot be opened here.
function unlockLink(id) {
  const source = linkFile(id), key = path.join(base(), "key.txt");
  if (!fs.existsSync(source) || !fs.existsSync(key)) return null;
  const age = require("./mc-mail-gmail.js").findAge("age");
  if (!age) return null;
  const r = spawnSync(age, ["-d", "-i", key, source], { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout.replace(/\r?\n$/, "") : null;
}
const hasLink = id => fs.existsSync(linkFile(id));
function forgetLink(id) { fs.rmSync(linkFile(id), { force: true }); }

module.exports = { MANIFEST, home, base, binDir, platformKey, assetFor, exePath, ensureBase, installed, install, lockLink, unlockLink, hasLink, forgetLink };
