#!/usr/bin/env node
/*
 * The gate for the brief's calendar reader: the REAL pinned Calendula 1.0.0 archive (tools/calendula.json),
 * served by a stand-in for its release page on 127.0.0.1, installed by tools/calendula.js.
 *
 * What it proves:
 *   a download whose SHA-256 is not the pinned one is refused and nothing is kept;
 *   the right one is installed once, starts, and is reused without a second download;
 *   a Calendula the person installed themselves is never touched;
 *   a kind of computer with no archive is told "not-supported";
 *   the download address can be moved only to a stand-in on 127.0.0.1;
 *   the manifest pins the five archives of Pimalaya's own v1.0.0 release.
 *
 * The archive comes from GODSPEED_CALENDULA_ARCHIVE when set (a .tgz), else it is downloaded once from
 * Pimalaya's release into the system's temp folder and checked against the same pinned hash.
 *
 * Usage: node tools/test-calendula-install.js
 */
"use strict";
// Read before the guard below drops every GODSPEED_ setting: it is this test's own input.
const GIVEN = process.env.GODSPEED_CALENDULA_ARCHIVE || "";
require("./test-guard.cjs"); // never a real mission control (test-guard.bash says why)
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

let PASS = 0, FAIL = 0;
const ok = (name, cond, detail) => { if (cond) { PASS++; console.log("  ok   " + name); } else { FAIL++; console.log("  FAIL " + name + (detail ? "\n       " + String(detail).slice(0, 600) : "")); } };
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

const MANIFEST = require("./calendula.json");
const key = process.platform + "-" + process.arch;
const A = MANIFEST.assets[key];

async function archive() {
  if (GIVEN) return GIVEN;
  const cache = path.join(os.tmpdir(), "calendula-test-" + A.asset);
  if (fs.existsSync(cache) && sha(fs.readFileSync(cache)) === A.sha256) return cache;
  try {
    const res = await fetch(MANIFEST.download + A.asset, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) return "";
    fs.writeFileSync(cache, Buffer.from(await res.arrayBuffer()));
    return cache;
  } catch (e) { return ""; }
}

async function main() {
  // The manifest itself: the five archives of the v1.0.0 release, from Pimalaya's own GitHub project.
  const pinned = {
    "win32-x64": ["calendula.x86_64-windows.tgz", "e11976c48fd61071e7d7b7f10d1b0e387e7bbd1b240ba67e7ced5781916066ea"],
    "linux-x64": ["calendula.x86_64-linux.tgz", "e54d1b909e5100d8ab074c84f30a9252c22e69ce06af85def9ef8f5c076e0472"],
    "linux-arm64": ["calendula.aarch64-linux.tgz", "5066e58e6cfb557a1449bc68f651bed9e225995423b70c672d670cbdb8fc89ec"],
    "darwin-arm64": ["calendula.aarch64-darwin.tgz", "0d7ea2ee5432f811d5d2a35d41e3f02df3607013ecc69c2aaebf4c0dfa2f0867"],
    "darwin-x64": ["calendula.x86_64-darwin.tgz", "7a721ac35ef88de847248b2d4ebc046d425e53b0bdf2f01fde3bad0c9a22e9b3"],
  };
  ok("the manifest pins version 1.0.0 from Pimalaya's own release", MANIFEST.version === "1.0.0" && MANIFEST.release === "https://github.com/pimalaya/calendula/releases/tag/v1.0.0" && MANIFEST.download === "https://github.com/pimalaya/calendula/releases/download/v1.0.0/");
  ok("the manifest pins the five archives and their SHA-256", JSON.stringify(Object.fromEntries(Object.entries(MANIFEST.assets).map(([k, a]) => [k, [a.asset, a.sha256]]))) === JSON.stringify(pinned));
  ok("the licence texts are in the kit", ["LICENSE-APACHE", "LICENSE-MIT"].every(n => fs.existsSync(path.join(__dirname, "..", "third-party", "calendula", n))));

  if (!A) { console.log(`SKIP: there is no pinned Calendula for ${key}`); console.log(`\n${PASS} passed, ${FAIL} failed`); process.exit(FAIL ? 1 : 0); }
  const tgz = await archive();
  if (!tgz) { console.log("SKIP: the pinned Calendula archive could not be fetched (offline?)"); process.exit(1); }

  const W = fs.mkdtempSync(path.join(os.tmpdir(), "godspeed calendula "));   // a space, on purpose
  process.env.GODSPEED_CALENDAR_HOME = path.join(W, "home");
  // A stand-in for the release page: it serves whatever `serving` holds, and counts what it was asked.
  let serving = null;
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    if (!serving) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": "application/octet-stream" }); res.end(serving);
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  process.env.GODSPEED_CALENDULA_DOWNLOAD = "http://127.0.0.1:" + server.address().port + "/";
  const C = require("./calendula.js");
  const bin = C.binDir();
  const leftIn = () => (fs.existsSync(bin) ? fs.readdirSync(bin) : []);

  // A Calendula the person installed themselves, first on their PATH.
  const own = path.join(W, "own bin"), ownExe = path.join(own, process.platform === "win32" ? "calendula.exe" : "calendula");
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(ownExe, "the person's own calendar program\n");
  process.env.PATH = own + path.delimiter + process.env.PATH;

  try {
    // 1. Not the pinned archive: refused, nothing kept.
    serving = Buffer.concat([fs.readFileSync(tgz).subarray(0, 4096), crypto.randomBytes(64)]);
    let error = null;
    try { await C.install(); } catch (e) { error = e; }
    ok("a download whose SHA-256 is not the pinned one is refused", error && error.kind === "integrity", error && error.message);
    ok("the refusal says nothing was installed", error && /Nothing was installed/.test(error.message));
    ok("and nothing is kept", leftIn().length === 0 && C.installed() === null, leftIn().join(", "));
    ok("it was asked for the pinned archive by its name", asked[0] === "/" + A.asset, asked[0]);

    // 2. The pinned archive: installed, and it starts.
    serving = fs.readFileSync(tgz);
    const placed = await C.install();
    ok("the pinned archive is installed into the calendar folder", placed === C.exePath() && fs.existsSync(placed) && path.dirname(placed) === bin, placed);
    const v = spawnSync(placed, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 20000 });
    ok("the installed program is Calendula 1.0.0 and starts here", v.status === 0 && /^calendula v1\.0\.0\b/.test(v.stdout), (v.stdout || "") + (v.stderr || ""));
    const record = JSON.parse(fs.readFileSync(path.join(bin, "installed.json"), "utf8"));
    ok("what was installed is written down", record.version === "1.0.0" && record.sha256 === A.sha256 && record.asset === A.asset);
    ok("no half-written file is left", leftIn().every(n => !/\.new$|\.tmp$/.test(n)), leftIn().join(", "));
    ok("downloaded once", asked.length === 2, asked.join(" "));

    // 3. Installed once, reused: no second download, even with the stand-in gone quiet.
    serving = null;
    const again = await C.install();
    ok("a second install finds it and reuses it", again === placed);
    ok("without downloading it again", asked.length === 2, asked.join(" "));
    ok("it is never upgraded by itself: the record still names the pinned version", JSON.parse(fs.readFileSync(path.join(bin, "installed.json"), "utf8")).version === "1.0.0");

    // 4. The person's own Calendula is not touched or used.
    ok("a Calendula the person installed is left as it was", fs.readFileSync(ownExe, "utf8") === "the person's own calendar program\n");
    ok("and Godspeed's own is a different file", path.resolve(placed) !== path.resolve(ownExe));

    // 5. No archive for this kind of computer.
    error = null;
    try { await C.install({ platform: "plan9-mips" }); } catch (e) { error = e; }
    ok("a kind of computer with no archive is told not-supported", error && error.kind === "not-supported", error && error.message);

    // 6. The download address moves only to a stand-in on this computer.
    process.env.GODSPEED_CALENDAR_HOME = path.join(W, "second home");
    process.env.GODSPEED_CALENDULA_DOWNLOAD = "http://calendula.invalid/";
    error = null;
    try { await C.install(); } catch (e) { error = e; }
    ok("the download address can be moved only to 127.0.0.1", error && /only name a stand-in on 127\.0\.0\.1/.test(error.message), error && error.message);
  } finally {
    server.close();
    try { fs.rmSync(W, { recursive: true, force: true }); } catch (e) { /* Windows may hold the program a moment longer */ }
  }
  console.log(`\n${PASS} passed, ${FAIL} failed`);
  process.exit(FAIL ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
