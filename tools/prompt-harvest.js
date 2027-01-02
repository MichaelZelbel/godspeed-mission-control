#!/usr/bin/env node
/* prompt-harvest.js - the one thing that starts a prompt harvest, on any machine.
 *
 * This is the program the book means when it says "a program fills it". It runs once a day,
 * reads the conversation logs your AI tools keep on this computer, and writes the human turns
 * into prompts/archive/ inside your mission control. The installer puts it on this machine and schedules
 * it; you never run it by hand. What it writes and what it refuses to write: mc-prompt-archive
 * next to this file, and prompts/README.md in your mission control.
 *
 * WHY THIS FILE EXISTS. The harvester itself was fine and had been for a month. What was
 * broken was every way of starting it:
 *
 *   1. The only trigger was a Claude Code SessionEnd hook, and it ran `python`. There is no
 *      command called `python` on Debian, only `python3`. So on the server the hook ran, the
 *      command was not found, the hook reported nothing, and no prompt was ever harvested.
 *   2. A SessionEnd hook fires when a human ends a session in this folder. A laptop can go a
 *      fortnight without one while still writing session logs every day from other folders.
 *   3. Nothing pushed. A harvest on a machine nobody commits from stays on that machine, so
 *      the whole point (any AI, any machine, one searchable archive) never happened.
 *
 * So the trigger is not one mechanism, it is one PROGRAM with several callers: the daily
 * schedule the installer sets up on this computer, and a session-end hook as a bonus for long
 * sessions. They all land here, so there is one behaviour to fix and one place to fix it.
 *
 * Node, not Python, for one reason: node is already needed by the assistant this is installed
 * beside, and the interpreter this has to find on Windows is the very thing that was broken.
 * Finding python is now this program's job and it says so out loud when it cannot.
 *
 * Usage (the schedule does this for you; these are for proving something by hand):
 *   mc-prompt-harvest              harvest, commit, pull, push. Quiet unless something is wrong.
 *   mc-prompt-harvest --verbose    say what happened
 *   mc-prompt-harvest --no-push    harvest and commit only
 *   mc-prompt-harvest --once-a-day do nothing if it already ran today on this computer, when you
 *                                  type it yourself. A scheduled run (nobody at a terminal) ignores
 *                                  it and works every hour, and takes the flag out of the schedule
 *                                  an earlier installer wrote (see unhourlySchedule below).
 *   node prompt-harvest.js --collector <args>   run mc-prompt-archive with a Python that works
 *                                  here (what `mc-prompt-archive` and its .cmd do; see below)
 *   node prompt-harvest.js --unpack   unpack .zst files for mc-prompt-archive (see below)
 */

'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const unattended = require('./unattended-git.cjs');

const ARGS = process.argv.slice(2);

/* --unpack: Codex packs its older session files (.jsonl.zst), which Python opens from 3.14 on and
 * Node.js from 22.15 on. mc-prompt-archive sends one path a line and reads the length and then the
 * file's bytes, or -1 and why it could not be done. */
if (ARGS[0] === '--unpack') {
  const zlib = require('zlib');
  require('readline').createInterface({ input: process.stdin }).on('line', (file) => {
    try {
      if (!zlib.zstdDecompressSync) throw new Error('Node.js ' + process.version + ' is too old for it, 22.15 is not');
      const bytes = zlib.zstdDecompressSync(fs.readFileSync(file));
      process.stdout.write(bytes.length + '\n');
      process.stdout.write(bytes);
    } catch (e) { process.stdout.write('-1 ' + String(e.message || e).replace(/\s+/g, ' ') + '\n'); }
  });
  return;
}

/* --collector: RUN mc-prompt-archive, NOTHING ELSE (2026-10-12). `mc-prompt-archive search ...`
 * is the command a reader's assistant types when it cannot recall an earlier conversation, and
 * it is a Python program. A reader's Windows PC has no Python on its PATH (the setup brings Git,
 * Node and Hermes), so it could not be run there at all. Its first line hands it here, and so
 * does mc-prompt-archive.cmd; this finds a Python that works (Hermes' own included) and runs the
 * collector with the arguments unchanged. It returns before the device file below is loaded
 * into the environment: the collector reads that file itself, and a GODSPEED_DIR put into its
 * environment would outrank the folder the person is standing in. */
if (ARGS[0] === '--collector') {
  const collector = path.join(__dirname, 'mc-prompt-archive');
  const py = findPython(deviceEnvValue('GODSPEED_PYTHON'));
  if (!py) {
    process.stderr.write('mc-prompt-archive: no working Python on this computer (none on the PATH, '
      + 'and no Hermes with its own). Install Python 3, or set GODSPEED_PYTHON in ~/.godspeed/device.env.\n');
    process.exit(1);
  }
  const r = spawnSync(py.cmd, py.pre.concat([collector], ARGS.slice(1)), { stdio: 'inherit', windowsHide: true, env: withNode() });
  process.exit(r.status === null ? 1 : r.status);
}
const VERBOSE = ARGS.includes('--verbose') || ARGS.includes('-v');
const NO_PUSH = ARGS.includes('--no-push');
const ONCE_A_DAY_FLAG = ARGS.includes('--once-a-day');
/* GODSPEED_HARVEST_AS_SCHEDULED=1 or 0 says which it is, for the tests: a test has no terminal to give or withhold. */
const SCHEDULED_RUN = ONCE_A_DAY_FLAG && (process.env.GODSPEED_HARVEST_AS_SCHEDULED
  ? process.env.GODSPEED_HARVEST_AS_SCHEDULED === '1' : (!process.stdin.isTTY && !process.stdout.isTTY));
const ONCE_A_DAY = ONCE_A_DAY_FLAG && !SCHEDULED_RUN;
const STAMP = path.join(os.homedir(), '.godspeed', 'prompt-harvest-last');

/* Per-device non-secret overrides, the same file scripts/secrets.{sh,ps1} read. Loaded here
 * because cron and a session-end hook get almost no environment, and the one variable that
 * matters is GODSPEED_MACHINE: without it a rented server files its prompts under its hosting
 * name, which tells you nothing when you go looking for where a prompt came from. */
(function loadDeviceEnv() {
  const p = path.join(os.homedir(), '.godspeed', 'device.env');
  let txt = '';
  try { txt = fs.readFileSync(p, 'utf8'); } catch (_) { return; }
  for (const line of txt.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.replace(/^\s*export\s+/, ''));
    if (!m || /^\s*#/.test(line)) continue;
    if (!process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
})();

/* WHERE IS THE GODSPEED? This program is INSTALLED on the computer, like your assistant is, rather
 * than kept inside the folder it writes to. That is deliberate: your mission control is meant to be a
 * folder of text files you can read, and a Node program sitting in it would be the first thing
 * in there that is not one. It also means this cannot simply look one folder up to find the
 * godspeed, so it asks, in order:
 *
 *   1. GODSPEED_DIR, which the installer writes into ~/.godspeed/device.env when it wires this machine.
 *      This is the answer in every normal case, and it is why nothing here has to guess.
 *   2. The usual places, for a mission control that was moved or made by hand.
 *   3. The folder above this file, which is the right answer only when the program IS living
 *      inside a mission control. Kept so an older setup keeps working after an update.
 *
 * If none of them holds a mission control, that is said out loud rather than harvesting into thin air. */
/* WHAT MAKES A FOLDER A GODSPEED, and why this is not one folder name.
 *
 * Until 2026-08-29 this asked one question: does it contain `memory/`. On 2026-08-21 the mission control
 * renamed that folder to `observations/` and deleted the old name, and every machine stopped
 * harvesting the same day: the work PC, the server and the laptop all went quiet within a day
 * of each other and nothing said so, because the only place this failure is written down is a
 * warning on the standard error of a session-end hook nobody reads. It was found eight days
 * later, by hand.
 *
 * Two things made that possible and both are fixed here. The first is that a single hardcoded
 * folder name is a dependency on a layout the mission control is allowed to change, so the question is now
 * asked of several names, plus the file where a mission control declares its own folders. The second is
 * worse: the starter godspeed this kit INSTALLS ships `observations/` and no `memory/`, so the
 * harvester could not find the mission control the kit itself had just created. It was broken for every new
 * reader on day one, and the suite could not see it because the fixture built a `memory/` of its
 * own. test-prompt-archive.sh now builds the layout the kit really ships.
 *
 * An explicitly set GODSPEED_DIR is now believed rather than second-guessed. One work PC had
 * GODSPEED_DIR=C:\Users\you\godspeed set correctly in ~/.godspeed/device.env throughout, and this function overruled it
 * on the strength of a missing folder. If someone has said where their godspeed is, that is the
 * answer; guessing is only for when nobody has said. */
const GODSPEED_MARKERS = ['observations', 'profile', 'rules', 'prompts', 'memory'];
function looksLikeGodspeed(p) {
  try {
    if (!p) return false;
    if (fs.existsSync(path.join(p, 'scripts', 'config', 'mc-layout.json'))) return true;
    return GODSPEED_MARKERS.some(function (d) {
      try { return fs.statSync(path.join(p, d)).isDirectory(); } catch (_) { return false; }
    });
  } catch (_) { return false; }
}
function findGodspeed() {
  /* Said out loud beats inferred. Only the shape of the answer is checked: a GODSPEED_DIR that
   * names something which is not a directory at all is a typo worth reporting, not obeyed. */
  const told = process.env.GODSPEED_DIR || process.env.GODSPEED_WORKSPACE;
  if (told) {
    try { if (fs.statSync(told).isDirectory()) return path.resolve(told); } catch (_) {}
    warn('GODSPEED_DIR is set to "' + told + '", which is not a folder I can open. Fix it in '
       + '~/.godspeed/device.env, or unset it and I will look in the usual places.');
  }
  const cands = [path.join(os.homedir(), 'godspeed'), path.join(os.homedir(), 'godspeed-v2'),
                 '/root/godspeed', 'C:\\godspeed'];
  for (const c of cands) if (looksLikeGodspeed(c)) return path.resolve(c);
  const up = path.resolve(__dirname, '..');
  return looksLikeGodspeed(up) ? up : null;
}
const GODSPEED = findGodspeed();

/* The collector is the other half of this pair and travels with it, so look next to this file
 * first. The two fallbacks are for a mission control that still carries its own copy from before this
 * program was installed rather than kept in the folder. */
function findCollector() {
  const names = [path.join(__dirname, 'mc-prompt-archive')];
  if (GODSPEED) {
    names.push(path.join(GODSPEED, 'agents', 'mc-cli', 'mc-prompt-archive'));
    names.push(path.join(GODSPEED, 'bin', 'mc-prompt-archive'));
  }
  for (const n of names) { try { if (fs.statSync(n).isFile()) return n; } catch (_) {} }
  return null;
}

function say(msg) { if (VERBOSE) process.stdout.write(msg + '\n'); }
function warn(msg) { process.stderr.write('prompt-harvest: ' + msg + '\n'); }

let signInFailed = false;
function git(args, opts) {
  const r = spawnSync(...unattended.quietGit(args, Object.assign({ cwd: GODSPEED, encoding: 'utf8', timeout: 15 * 60 * 1000 }, opts || {})));
  if (r.status !== 0 && unattended.signInMissing(r.stderr)) signInFailed = true;
  return r;
}

function run(cmd, args, opts) {
  return spawnSync(cmd, args, Object.assign({ cwd: GODSPEED, encoding: 'utf8', timeout: 15 * 60 * 1000, windowsHide: true }, opts || {}));
}

/* A python that exists AND runs. `py` on Windows and `python3` on Linux are the usual
 * answers, but Windows also ships a fake `python` that only opens the Microsoft Store, so
 * "the command resolved" is not the same as "the command works". Each candidate is asked to
 * print its version before it is trusted. (A function declaration, and it runs nothing that
 * needs the folder, because --collector calls it before anything below is set up.) */
function findPython(told) {
  const cands = [[process.env.GODSPEED_PYTHON || told, []], ['python3', []], ['python', []], ['py', ['-3']]]
    .concat(hermesPythons().map((p) => [p, []]));
  for (const [cmd, pre] of cands) {
    if (!cmd) continue;
    const r = spawnSync(cmd, pre.concat(['-c', 'import sqlite3; print(1)']),
      { encoding: 'utf8', timeout: 30000, windowsHide: true });
    if (r && r.status === 0 && String(r.stdout || '').trim() === '1') return { cmd, pre };
  }
  return null;
}

/* HERMES BRINGS ITS OWN PYTHON (2026-10-12). Every reader has Hermes, and Hermes runs in a Python
 * of its own that is not on the PATH. On a reader's Windows PC it is the only Python there is,
 * so it is the last place looked: where the assistant's settings say Hermes was installed
 * (assistant.json, which the Windows setup and the server write), then where Hermes installs
 * itself on each system. */
/* The found mission control, or null; findPython can run (--collector) before GODSPEED is set. */
function foundGodspeed() { try { return GODSPEED; } catch (_) { return null; } }
function hermesPythons() {
  const roots = [];
  const local = process.env.LOCALAPPDATA;
  // The Windows setup's state folder is not guessed by name: the running notebook records it in its
  // mission control (.godspeed/running-notebook.json), moved or waiting to be moved alike.
  const gods = [process.env.GODSPEED_DIR, process.env.GODSPEED_WORKSPACE, deviceEnvValue('GODSPEED_DIR'), foundGodspeed()].filter(Boolean);
  const states = [];
  const configs = [process.env.GODSPEED_ASSISTANT_CONFIG];
  for (const g of gods) {
    configs.push(path.join(g, '.godspeed', 'assistant.json'));
    try {
      const r = JSON.parse(fs.readFileSync(path.join(g, '.godspeed', 'running-notebook.json'), 'utf8').replace(/^\uFEFF/, ''));
      if (r.workspace && path.resolve(r.workspace).toLowerCase() !== path.resolve(g).toLowerCase()) continue;
      if (r.assistantConfig) configs.push(r.assistantConfig);
      if (r.stateFolder) states.push(r.stateFolder);
    } catch (_) {}
  }
  for (const c of configs) {
    if (!c) continue;
    try {
      const a = JSON.parse(fs.readFileSync(c, 'utf8').replace(/^\uFEFF/, ''));
      if (a.sourceRoot) roots.push(a.sourceRoot);
      if (a.executable) roots.push(path.join(path.dirname(path.dirname(a.executable)), 'hermes-agent'));
    } catch (_) {}
  }
  for (const s of states) roots.push(path.join(s, 'hermes-runtime', 'hermes-agent'));
  if (local) roots.push(path.join(local, 'hermes', 'hermes-agent'));
  roots.push(path.join(os.homedir(), '.hermes', 'hermes-agent'));
  const out = [];
  for (const r of roots) {
    out.push(path.join(r, 'venv', 'Scripts', 'python.exe'), path.join(r, '.venv', 'Scripts', 'python.exe'),
             path.join(r, 'venv', 'bin', 'python3'), path.join(r, '.venv', 'bin', 'python3'));
  }
  out.push('/opt/hermes/.venv/bin/python3');
  return out.filter((p, i) => out.indexOf(p) === i && fs.existsSync(p));
}

/* One value from ~/.godspeed/device.env, read without putting the file into the environment. */
function deviceEnvValue(name) {
  let txt = '';
  try { txt = fs.readFileSync(path.join(os.homedir(), '.godspeed', 'device.env'), 'utf8'); } catch (_) { return null; }
  let v = null;
  for (const line of txt.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m && m[1] === name && !/^\s*#/.test(line)) v = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return v;
}

/* The collector's environment: it asks this same Node.js to unpack (--unpack). */
function withNode() { return Object.assign({}, process.env, { GODSPEED_NODE: process.execPath }); }

function today() { return new Date().toISOString().slice(0, 10); }

/* CHATS REACH THE MISSION CONTROL EVERY HOUR (2.0.13).
 * The schedule the installers wrote starts this program every hour, but with --once-a-day, so
 * a chat typed after the day's first run waited up to a day for the other machines, and a
 * reminder finished that evening was still open on the server the next morning. The installers
 * are a separate program from the one that runs here, so an update of this file is what reaches
 * a schedule that already exists: a run that nobody started at a terminal (the schedule) no
 * longer honours --once-a-day and takes the flag out of its own schedule entry. Typed by hand
 * at a terminal, --once-a-day still does what it says. A run with nothing new still commits at
 * most one receipt a day (receiptOnlyAndSavedToday). An entry the person changed (another time,
 * another command) does not have the installer's shape and is left alone. */
const SCHEDULED_TASK_NAME = process.env.GODSPEED_HARVEST_TASK || 'Godspeed prompt archive';
/* Takes the flag out of one crontab line, only when it is the installer's own line:
 * `17 * * * * <this program, quoted or not> --once-a-day [>> log 2>&1]`. Returns null when the
 * line is not that. */
function unhourlyCronLine(line) {
  const m = /^(\d+ \* \* \* \* .*prompt-harvest(?:\.js)?"?) --once-a-day((?: >>.*)?)\s*$/.exec(line);
  return m ? m[1] + m[2] : null;
}
function unhourlySchedule() {
  const changed = [];
  try {
    if (process.platform === 'win32' && !process.env.GODSPEED_HARVEST_FORCE_CRON) {
      const ps = "$t=Get-ScheduledTask -TaskName $env:GH_TASK -ErrorAction SilentlyContinue;"
        + "if($t -and $t.Actions[0].Arguments -match 'prompt-harvest\\.js\"?\\s+--once-a-day\\s*$'){"
        + "$a=$t.Actions[0];$a.Arguments=($a.Arguments -replace '\\s+--once-a-day\\s*$','');"
        + "Set-ScheduledTask -TaskName $env:GH_TASK -Action $a | Out-Null; 'changed' }";
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
        { encoding: 'utf8', windowsHide: true, timeout: 30000, env: Object.assign({}, process.env, { GH_TASK: SCHEDULED_TASK_NAME }) });
      if (r.status === 0 && /changed/.test(r.stdout || '')) changed.push('scheduled task');
    } else {
      const cron = process.env.KB_CRONTAB || 'crontab';
      const sh = /\.cmd$/i.test(cron);   // the tests' stand-in on Windows
      const cur = spawnSync(cron, ['-l'], { encoding: 'utf8', timeout: 15000, shell: sh });
      if (cur.status !== 0 || !cur.stdout) return changed;
      let any = false;
      const out = cur.stdout.split('\n').map((l) => { const n = unhourlyCronLine(l); if (n !== null) { any = true; return n; } return l; });
      if (any) {
        const w = spawnSync(cron, ['-'], { input: out.join('\n'), encoding: 'utf8', timeout: 15000, shell: sh });
        if (w.status === 0) changed.push('crontab');
      }
    }
  } catch (_) { /* a schedule we cannot rewrite is still a schedule; this run just works every time */ }
  return changed;
}

function alreadyRanToday() {
  try { return fs.readFileSync(STAMP, 'utf8').trim().slice(0, 10) === today(); } catch (_) { return false; }
}
/* What came from a forgotten chat and is on this computer only, or was broken off here, goes as well (2.0.14,
 * forget-chat.js). It has its own list of what is done, and whatever becomes of it, the chats are saved. */
function forgetHere() {
  const tool = path.join(__dirname, 'forget-chat.js');
  let asked = [];
  try { asked = fs.readdirSync(path.join(GODSPEED, 'prompts', 'forgotten')).filter((n) => n.endsWith('.json')); } catch { return; }
  if (!asked.length || !fs.existsSync(tool)) return;
  const r = run(process.execPath, [tool, 'clean', '--godspeed', GODSPEED]);
  if (!r || r.status !== 0) warn('what came from a forgotten chat could not be taken out here: ' + String((r && r.stderr) || 'no answer').trim().slice(0, 200));
}

function stampNow() {
  try {
    fs.mkdirSync(path.dirname(STAMP), { recursive: true });
    fs.writeFileSync(STAMP, new Date().toISOString() + '\n');
  } catch (_) { /* a stamp we cannot write only means we harvest more often than needed */ }
}

/* THE RECEIPT: every run says, in your mission control, whether it worked.
 *
 * WHY. Until 2026-08-29 the only thing a harvest put into the mission control was archived prompts, and
 * prompts are legitimately absent when there is nothing new to archive. So "ran and found
 * nothing" and "could not run at all" were the same thing to anyone looking, and the only
 * place a failure was written down was the standard error of a scheduled job, on the machine
 * it happened on. When this program went blind on 2026-08-21 it printed a correct and
 * specific sentence ninety times, into logs on three machines, and reached nobody. It took
 * eight days and a person to find.
 *
 * A machine writes only its own file, like its own month file next door, so two machines
 * harvesting at once still cannot collide. It goes inside prompts/archive/ so it rides the
 * commit rule this program already has and nothing else needs to change. One object rather
 * than an append-only log, because `git log` is the history and it is free.
 *
 * IT IS WRITTEN ON EVERY PATH OUT, INCLUDING THE FAILURES. That is the entire point.
 */
const MACHINE = (process.env.GODSPEED_MACHINE || os.hostname()).toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/* The last godspeed that worked, remembered on this machine. If mc-finding breaks tomorrow there
 * is no repository to write a receipt into, which is exactly when one is worth having, so a
 * failing run files its receipt in the mission control it used last. Used for the receipt only, never to
 * decide where to harvest: a remembered path is evidence about the past, not an instruction. */
const LAST_GODSPEED = path.join(os.homedir(), '.godspeed', 'prompt-harvest-godspeed');

function toolVersion() {
  /* Which copy of this pair is this machine running? These programs are INSTALLED, and an
   * installed program does not update itself, so "envy is still on the old harvester" has to
   * be readable from another machine or nobody will ever notice it. */
  try {
    const crypto = require('crypto'), h = crypto.createHash('sha256');
    h.update(fs.readFileSync(__filename));
    const c = findCollector();
    if (c) h.update(fs.readFileSync(c));
    return h.digest('hex').slice(0, 12);
  } catch (_) { return null; }
}

function receipt(fields) {
  let godspeed = GODSPEED;
  if (!godspeed) {
    /* The remembered godspeed has to STILL BE THERE. A path that has been moved or deleted is a
     * memory, not a place, and writing into it would quietly recreate a folder somebody got
     * rid of - mkdir -p is happy to build a whole tree out of a stale note to self. */
    try {
      const remembered = fs.readFileSync(LAST_GODSPEED, 'utf8').trim();
      if (remembered && fs.statSync(remembered).isDirectory()) godspeed = remembered;
    } catch (_) {}
  }
  if (!godspeed) return;                     // nowhere to file it. The stale receipt is the signal.
  const dir = path.join(godspeed, 'prompts', 'archive', 'status');
  const body = Object.assign({
    at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    machine: MACHINE,
    ok: false,
    godspeed: GODSPEED,
    added: 0,
    sources: null,
    error: null,
    tool_version: toolVersion()
  }, fields);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, MACHINE + '.json'),
                     JSON.stringify(body, null, 2) + '\n');
  } catch (e) { warn('could not write the run receipt: ' + String(e.message || e)); }
  if (GODSPEED) { try { fs.writeFileSync(LAST_GODSPEED, GODSPEED + '\n'); } catch (_) {} }
}

/* How many rows the collector added, and which sources it could read, taken from its own
 * output rather than counted again here - two counters disagreeing is a bug you only meet on
 * the machine you are not sitting at. It prints "archived N prompts" and, when a source was
 * skipped, "not read, by your choice: <names>" (since 2026-10-12: "chats from before <day> not
 * brought in, by your choice: <names> (new ones are saved)"; the bracket is not a name), and
 * "NOT READ: <chats>" when it could not read a chat that changed lately, and "NOT FORGOTTEN: <files>"
 * when a request to forget a chat could not be read or carried out. */
function readHarvestOutput(out) {
  const s = String(out || '');
  const n = /archived\s+(\d+)\s+prompt[^\n]*?(?:, and (\d+) answer|$)/im.exec(s);
  const unread = /^\s*NOT READ: (.+)$/m.exec(s);
  const forget = /^\s*NOT FORGOTTEN: (.+)$/m.exec(s);
  const skipped = /(?:not read|not brought in), by your choice:\s*([^(\n]+)/i.exec(s);
  return {
    added: n ? Number(n[1]) + Number(n[2] || 0) : 0,
    unread: unread ? unread[1].trim() : '',
    notForgotten: forget ? forget[1].trim() : '',
    skipped: skipped ? skipped[1].trim().split(/[,\s]+/).filter(Boolean) : []
  };
}

function main() {
  /* `--where` answers the one question this program used to get wrong in silence: which folder
   * do you think my mission control is? It writes nothing and changes nothing, so it is safe to run at any
   * time, it is what the suite uses to test mc-finding without starting a real harvest, and it
   * is the first thing to run when prompts stop appearing in the archive. */
  if (ARGS.includes('--where')) {
    if (GODSPEED) { process.stdout.write(GODSPEED + '\n'); return 0; }
    warn('I could not find your mission control folder. Set GODSPEED_DIR in ~/.godspeed/device.env to the folder '
       + 'your mission control is in, or run the installer again.');
    return 1;
  }

  /* A day this already ran is not a day nothing happened: the earlier run filed the receipt
   * and it still stands. Leaving it alone keeps `at` meaning "when this machine last did the
   * work", which is what the check on the other side reads. */
  if (SCHEDULED_RUN) {
    const done = unhourlySchedule();
    if (done.length) say('the schedule no longer says --once-a-day (' + done.join(', ') + '): chats are filed every hour');
  }
  if (ONCE_A_DAY && alreadyRanToday()) { say('already harvested today'); return 0; }

  /* A scheduled run that needs the folder to stay at one commit (the morning brief) sets
   * GODSPEED_HOLD_REPO for everything it starts. Found 2026-09-25: each assistant session the
   * brief started ended with this program, which pulled mid-run. Nothing is lost by skipping:
   * the logs stay where they are and the daily run archives them. */
  if (process.env.GODSPEED_HOLD_REPO) { say('the mission control folder is held by a running job; skipped'); return 0; }

  /* A session a scheduled job started (GODSPEED_MACHINE_RUN, set by mc-run since 2026-09-29) typed
   * nothing a person typed, so its ending is no reason to harvest. The collector skips those
   * sessions' turns on its own (their transcripts say print mode); this only saves the pull. */
  if (process.env.GODSPEED_MACHINE_RUN) { say('a scheduled job, not a person, ran this session; skipped'); return 0; }

  if (!GODSPEED) {
    const msg = 'I could not find your mission control folder, so there is nowhere to file what you have '
      + 'typed. Set GODSPEED_DIR in ~/.godspeed/device.env to the folder your mission control is in, or run the '
      + 'installer again.';
    warn(msg);
    receipt({ error: msg });        // into the mission control this machine used last, if there was one
    return 1;
  }
  const collector = findCollector();
  if (!collector) {
    const msg = 'the collector (mc-prompt-archive) is not beside this program or in your '
      + 'godspeed, so nothing can be archived. Run the installer again to put it back.';
    warn(msg);
    receipt({ error: msg });
    return 1;
  }

  const py = findPython();
  if (!py) {
    // Loud, because this is not a quiet skip: this machine's prompts are being lost.
    const msg = 'no working python on this machine, so its prompts CANNOT be archived. '
      + 'Install Python 3 or set GODSPEED_PYTHON.';
    warn(msg);
    receipt({ error: msg });
    return 1;
  }

  /* Pull first. The harvester skips a prompt whose exact text is already in ANY machine's
   * file, so a current clone is what stops two machines archiving the same thing twice. */
  if (unattended.gitBusy(GODSPEED)) {
    say('a rebase, merge or cherry-pick is going on in this folder; leaving it alone, the next run archives');
    return 0;
  }
  const pulled = pullOrUndo();
  if (!pulled || pulled.status !== 0) say('pull failed (offline is fine): ' + String((pulled && pulled.stderr) || '').slice(0, 200));

  /* The AI programs on this computer drop their own copies of the chats to be forgotten (2.0.14), before
   * the collector reads what they have. Whatever goes wrong there, this run goes on. */
  const forgetter = path.join(__dirname, 'forget-program-copies');
  if (fs.existsSync(forgetter)) {
    const f = run(py.cmd, py.pre.concat([forgetter, '--godspeed', GODSPEED, '--machine', MACHINE]), { env: withNode() });
    const said = String((f && [f.stdout, f.stderr].join('\n')) || '').trim();
    if (!f || f.status !== 0) warn('the AI programs\' own copies of forgotten chats: ' + (said || 'no output').slice(-400));
    else if (said) say(said);
  }

  const h = run(py.cmd, py.pre.concat([collector, '--godspeed', GODSPEED, 'archive']), { env: withNode() });
  if (!h || h.status !== 0) {
    const msg = 'the harvester failed: '
      + String((h && (h.stderr || h.stdout)) || 'no output').slice(0, 400);
    warn(msg);
    receipt({ error: msg });
    return 1;
  }
  say(String(h.stdout || '').trim());
  stampNow();
  forgetHere();

  /* The run worked. Say so IN THE GODSPEED, before the commit, so the receipt is part of the same
   * commit as whatever was archived - and so a day with nothing to archive still commits the
   * one line that says this machine is alive and looking. A quiet day and a dead harvester
   * used to be the same picture from anywhere else. */
  const seen = readHarvestOutput(h.stdout);
  /* A chat it could not read is a chat whose words are missing everywhere, and nobody would know:
   * the receipt says the run was not in order, and the reminders then tell that this computer's
   * chats are incomplete (silentMachines in notebook/core/prompt-archive.mjs). What was read is
   * saved all the same. */
  const unread = seen.unread && 'could not read: ' + seen.unread;
  if (unread) warn(unread);
  if (seen.notForgotten) warn('could not forget: ' + seen.notForgotten);
  receipt({ ok: !unread, error: unread || null, added: seen.added, sources: { skipped: seen.skipped },
            not_forgotten: seen.notForgotten || undefined });

  /* Commit ONLY what the harvest writes. `git commit -- <path>` ignores whatever else is staged, so
   * a harvest that fires while you are mid-edit can never carry your unfinished work into a
   * commit you did not write. The receipt lives inside this path on purpose. Since 2.0.14 that is also the
   * list of chats to be forgotten, which has to reach the other computers within the hour, and
   * machine-runs, out of which their rows are taken too. */
  /* A FRESH MISSION CONTROL HAS NOTHING TO COMMIT TO YET (2026-10-12). A new reader's folder is
   * a git folder with no first commit and, on a new computer, no git name: its backup is set up
   * later in the book, and that first commit is the backup's. Until then every hourly run here
   * failed with "Author identity unknown". What was archived is complete and searchable in the
   * folder already; it is saved with everything else by the backup's first commit. So the run
   * stops here, successfully, and touches nothing in git. */
  const head = git(['rev-parse', '--verify', '-q', 'HEAD']);
  if (!head || head.status !== 0) {
    say('archived here; this mission control has no backup yet, so it is saved with the backup\'s first commit');
    return 0;
  }
  const c = commitSaved('Archive the prompts typed on ' + MACHINE);
  if (!c) return 0;
  if (c.status !== 0) { warn('commit failed: ' + String(c.stderr || c.stdout || '').slice(0, 200)); return 1; }
  say('committed');

  if (NO_PUSH) return 0;
  const origin = git(['remote', 'get-url', 'origin']);
  if (!origin || origin.status !== 0) { say('no backup to send it to yet; the commit is kept here'); return 0; }
  // HEAD:main rather than main: a folder whose first commit the notebook made on a branch git
  // called master still sends to the backup's main, which is where the notebook sends too.
  let p = git(['push', 'origin', 'HEAD:main']);
  if ((!p || p.status !== 0) && !signInFailed) {
    // Somebody else pushed while we worked. Rebase onto them and try once more; a second
    // failure is left alone, because the next run picks the commit up anyway.
    pullOrUndo();
    // What they pushed can hold new rows of a chat this computer was asked to forget, or a request.
    if (fs.existsSync(path.join(GODSPEED, 'prompts', 'forgotten'))) {
      const o = run(py.cmd, py.pre.concat([collector, '--godspeed', GODSPEED, 'obey']), { env: withNode() });
      if (o && o.status === 0) commitSaved('Take out the chats to be forgotten on ' + MACHINE);
    }
    p = git(['push', 'origin', 'HEAD:main']);
  }
  if (signInFailed) { say('this computer is not signed in to GitHub; the commit is kept here, and a notice says how to sign in'); return 0; }
  if (!p || p.status !== 0) { say('push did not go through; the commit is local and the next run will carry it'); return 0; }
  say('pushed');
  return 0;
}

/* Commits what changed in the folders the harvest writes. Returns null when that is nothing worth a commit. */
function commitSaved(message) {
  const folders = ['archive', 'forgotten', 'machine-runs'].map((d) => 'prompts/' + d).filter((d) => fs.existsSync(path.join(GODSPEED, d)));
  for (const d of folders) git(['add', '--', d]);
  const dirty = git(['status', '--porcelain', '--'].concat(folders)), lines = String((dirty && dirty.stdout) || '');
  if (!lines.trim()) { say('nothing new to commit'); return null; }
  if (receiptOnlyAndSavedToday('prompts/archive', lines)) { say('nothing new to commit (this machine\'s receipt is already saved today)'); return null; }
  return git(['commit', '-m', message, '--'].concat(folders.filter((d) => lines.includes(d + '/'))), { env: commitEnv() }) || { status: 1 };
}

/* A RUN THAT FOUND NOTHING COMMITS NOTHING, once the day's receipt is saved (2026-10-11).
 * The server's harvest went from once a day to every hour so a Telegram exchange is searchable
 * from the other machines within the hour. Each run rewrites the receipt's time, so every empty
 * run made a commit of its own: 24 "Archive the prompts typed on vps" a day that archived
 * nothing. The receipt is still committed once per day, which is all the check on the other side
 * reads (it counts in days), and always when anything else in the archive changed or the run's
 * outcome differs from the saved one. Otherwise the change is put back and nothing is committed. */
function receiptOnlyAndSavedToday(rel, porcelain) {
  const lines = String(porcelain || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const mine = path.posix.join(rel.split(path.sep).join('/'), 'status', MACHINE + '.json');
  if (lines.length !== 1 || !lines[0].endsWith(mine)) return false;
  const before = git(['show', 'HEAD:' + mine]);
  if (!before || before.status !== 0) return false;
  let was, now;
  try {
    was = JSON.parse(before.stdout);
    now = JSON.parse(fs.readFileSync(path.join(GODSPEED, mine), 'utf8'));
  } catch (_) { return false; }
  const day = (r) => String((r && r.at) || '').slice(0, 10);
  const same = day(was) === day(now) && was.ok === now.ok && (was.error || null) === (now.error || null)
    && Number(now.added || 0) === 0 && was.tool_version === now.tool_version
    && was.godspeed === now.godspeed && (was.not_forgotten || null) === (now.not_forgotten || null);
  if (!same) return false;
  git(['reset', '-q', '--', mine]);
  git(['checkout', '--', mine]);
  return true;
}

/* A pull whose rebase stops on a conflict is undone at once. Left in place, it kept the folder
 * mid-rebase with conflict markers in a notebook file, so the notebook could neither read that
 * note nor sync until a person finished the rebase (6 October 2026, envy). */
/* The name a commit is made under. The person's own when git has one; otherwise the name the
 * notebook signs its own commits with (notebook/core/sync/git.mjs), because a reader's new
 * computer has no git name and a commit without one fails. */
function commitEnv() {
  const name = git(['config', 'user.name']), email = git(['config', 'user.email']);
  const has = (r) => r && r.status === 0 && String(r.stdout || '').trim();
  if (has(name) && has(email)) return process.env;
  return Object.assign({}, process.env, {
    GIT_AUTHOR_NAME: 'Godspeed Mission Control', GIT_AUTHOR_EMAIL: 'godspeed@localhost',
    GIT_COMMITTER_NAME: 'Godspeed Mission Control', GIT_COMMITTER_EMAIL: 'godspeed@localhost'
  });
}

/* FILES OF SAVED CHATS ARE MERGED BY THEIR ROWS (2.0.14). Git merges by lines, so a file this computer took
 * a chat out of and another one added to was a conflict, and the pull was undone every hour from then on.
 * Git is told which files these are in its own notes of this folder (.git/info/attributes), and for this pull
 * which program merges them: forgotten-chats.cjs beside this file. Where the program is not named, as in a
 * pull typed by hand, Git merges them as any other text.
 * Two computers of one name also write one receipt, which stopped the same pull: the one that is there stays,
 * and every run writes its own anew. */
const ROW_FILES = ['prompts/archive/*.jsonl merge=godspeed-rows', 'prompts/machine-runs/*.jsonl merge=godspeed-rows', 'prompts/archive/status/*.json merge=godspeed-receipt'];
function mergeByRows() {
  const program = path.join(__dirname, 'forgotten-chats.cjs');
  const at = git(['rev-parse', '--git-path', 'info/attributes']);
  if (!fs.existsSync(program) || !at || at.status !== 0) return [];
  const notes = path.resolve(GODSPEED, String(at.stdout || '').trim());
  try {
    let text = '';
    try { text = fs.readFileSync(notes, 'utf8'); } catch (_) {}
    const lacking = ROW_FILES.filter((l) => !text.split(/\r?\n/).includes(l));
    if (lacking.length) {
      fs.mkdirSync(path.dirname(notes), { recursive: true });
      fs.writeFileSync(notes, text + (text && !text.endsWith('\n') ? '\n' : '') + lacking.join('\n') + '\n');
    }
  } catch (e) { say('the files of saved chats are merged as text: ' + String(e.message || e)); return []; }
  const word = (p) => "'" + (process.platform === 'win32' ? p.replace(/\\/g, '/') : p).replace(/%/g, '%%').replace(/'/g, "'\\''") + "'";
  return ['-c', 'merge.godspeed-rows.name=saved chats, by rows', '-c', 'merge.godspeed-rows.driver=' + word(process.execPath) + ' ' + word(program) + ' --merge %O %A %B', '-c', 'merge.godspeed-receipt.driver=true'];
}

function pullOrUndo() {
  // A rebase, merge or cherry-pick the person is in the middle of is theirs: do not pull into it
  // and never abort it. Only a rebase this very pull started is undone.
  if (unattended.gitBusy(GODSPEED)) return null;
  const pulled = git(mergeByRows().concat(['pull', '--rebase', '--autostash', 'origin', 'main']), { env: commitEnv() });
  if (pulled && pulled.status !== 0 && unattended.gitBusy(GODSPEED)) git(['rebase', '--abort']);
  return pulled;
}

const code = main();
if (signInFailed && GODSPEED) unattended.tellSignInMissing(GODSPEED).catch(() => false).then(() => process.exit(code));
else process.exit(code);
