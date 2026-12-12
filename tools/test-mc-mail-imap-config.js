#!/usr/bin/env node
/*
 * The mail tool's settings file (account.toml) when a caller was not told about a test's mailbox stand-in.
 * Hermes hands the assistant's own tool process a short list of settings, so a call from it used to turn the
 * stand-in's settings back into Gmail's while the brief's collection was reading them. No Himalaya is run.
 * Usage: node tools/test-mc-mail-imap-config.js
 */
"use strict";
require('./test-guard.cjs');
const fs = require("fs");
const os = require("os");
const path = require("path");
const I = require("./mc-mail-imap.js");

let PASS = 0, FAIL = 0;
const ok = (name, cond) => { if (cond) { PASS++; console.log("  ok   " + name); } else { FAIL++; console.log("  FAIL " + name); } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-mail-config-"));
const st = { address: "reader@example.invalid", drafts: "Drafts", all: "All" };
const server = () => (fs.readFileSync(path.join(dir, "account.toml"), "utf8").match(/^imap\.server = "(.*)"$/m) || [])[1];
const told = "imap://127.0.0.1:47862";

process.env.GODSPEED_MAIL_IMAP_TEST_SERVER = told;
I.writeConfig(dir, st, "pw.age");
ok("a call told about the stand-in names it", server() === told);
delete process.env.GODSPEED_MAIL_IMAP_TEST_SERVER;
I.writeConfig(dir, st, "pw.age", { keepStandIn: true });
ok("a reading call that was not told keeps the stand-in", server() === told);
I.writeConfig(dir, st, "pw.age");
ok("connecting always writes Gmail", server() === "imap://imap.gmail.com:993" || /gmail/.test(server()));
I.writeConfig(dir, st, "pw.age", { keepStandIn: true });
ok("a person's Gmail settings stay Gmail's", /gmail/.test(server()));
fs.rmSync(dir, { recursive: true, force: true });
console.log(`${PASS} passed, ${FAIL} failed`);
process.exit(FAIL ? 1 : 0);
