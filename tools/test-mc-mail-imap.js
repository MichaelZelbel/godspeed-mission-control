#!/usr/bin/env node
/*
 * The gate for mc-mail's Gmail route through Himalaya: the REAL pinned Himalaya 2.1.0 program,
 * talking to a stand-in for Gmail's IMAP door on 127.0.0.1 (test-mc-mail-imap-fixture.js).
 * Nothing here can reach a real mailbox: the address is invented, the password is invented, and
 * the settings refuse any server but 127.0.0.1. This is a simulation: it proves the mission control's own
 * code and the program's commands, not Google's sign-in rules or Gmail's search.
 *
 * What it proves, in the order a reader meets it:
 *   the program: the pinned archive is used only when its SHA-256 matches;
 *   connecting: a wrong app password is refused and asked again, the right one is checked with
 *     Gmail before anything is kept, Drafts is found by its mark (in German too), and no file
 *     but the locked one holds the password;
 *   reading: search gives references, a read leaves the message unread, the text arrives marked
 *     untrusted, attachments are named and saved on request, a stale or foreign reference is refused;
 *   drafts: one append, into Drafts, with the Draft flag, never sent; a reply keeps the thread
 *     headers and goes to the sender only; a lost answer is looked up instead of saved twice;
 *     an unknown outcome is never retried blindly; two drafts at once are both kept;
 *   trouble: a refused password reads as "reconnect", not as "no mail";
 *   the tool: no send tool, the older Gmail tools hidden, and "gmail" never answered from the
 *     mission control's own inbox.
 *
 * The program comes from GODSPEED_MAIL_HIMALAYA_ARCHIVE when set (a .tgz), else it is downloaded
 * once into the system's temp folder and checked against the same pinned hash.
 *
 * Usage: node tools/test-mc-mail-imap.js
 */
"use strict";
// Read before the guard below drops every GODSPEED_ setting: it is this test's own switch.
const UNTESTED = process.env.GODSPEED_MAIL_IMAP_UNTESTED === "1";
require('./test-guard.cjs'); // never a real mission control (test-guard.bash says why)
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

let PASS = 0, FAIL = 0;
const ok = (name, cond, detail) => { if (cond) { PASS++; console.log("  ok   " + name); } else { FAIL++; console.log("  FAIL " + name + (detail ? "\n       " + String(detail).slice(0, 600) : "")); } };

const MANIFEST = require("./mc-mail-himalaya.json");
const key = process.platform + "-" + process.arch;
const A = MANIFEST.assets[key];

async function archive() {
  if (process.env.GODSPEED_MAIL_HIMALAYA_ARCHIVE) return process.env.GODSPEED_MAIL_HIMALAYA_ARCHIVE;
  if (!A) return "";
  const cache = path.join(os.tmpdir(), "mc-mail-test-" + A.asset);
  if (fs.existsSync(cache) && crypto.createHash("sha256").update(fs.readFileSync(cache)).digest("hex") === A.sha256) return cache;
  try {
    const res = await fetch(MANIFEST.download + A.asset, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) return "";
    fs.writeFileSync(cache, Buffer.from(await res.arrayBuffer()));
    return cache;
  } catch (e) { return ""; }
}

async function main() {
  // GODSPEED_MAIL_IMAP_UNTESTED=1 runs it on a kind of computer not marked tested yet: that run is
  // what marks it (the mail-program job in installers-mac-linux.yml, on a Mac and on ARM Linux).
  const untested = UNTESTED;
  if (!A || !(A.tested || untested)) { console.log(`SKIP: ${key} is not a tested kind of computer for the mail program`); process.exit(0); }
  const tgz = await archive();
  if (!tgz) { console.log("SKIP: the pinned Himalaya archive could not be fetched (offline?)"); process.exit(1); }

  const W = fs.mkdtempSync(path.join(os.tmpdir(), "godspeed mail imap "));   // a space, on purpose
  const HOME = path.join(W, "home"), GODSPEED = path.join(W, "godspeed");
  fs.mkdirSync(path.join(HOME, ".godspeed"), { recursive: true });
  fs.mkdirSync(GODSPEED, { recursive: true });
  fs.writeFileSync(path.join(GODSPEED, "AGENTS.md"), "# test godspeed\n");
  for (const k of Object.keys(process.env)) if (/^GMAIL_|^AGENTMAIL_|^GODSPEED_MAIL_/.test(k)) delete process.env[k];
  Object.assign(process.env, { GODSPEED_MAIL_HOME: HOME, GODSPEED_DIR: GODSPEED, GODSPEED_ROOT: GODSPEED, GODSPEED_AGE_KEY: path.join(HOME, ".godspeed", "no-store-key"), GODSPEED_MAIL_IMAP_TIMEOUT_MS: "20000" });
  if (untested) process.env.GODSPEED_MAIL_IMAP_UNTESTED = "1";

  const F = require("./test-mc-mail-imap-fixture.js");
  const f = await F.start();
  process.env.GODSPEED_MAIL_IMAP_TEST_SERVER = "imap://127.0.0.1:" + f.port;
  const I = require("./mc-mail-imap.js");
  const base = I.base();

  // ---- the program
  const bad = path.join(W, "tampered.tgz");
  const buf = fs.readFileSync(tgz); buf[buf.length - 1] ^= 0xff; fs.writeFileSync(bad, buf);
  process.env.GODSPEED_MAIL_HIMALAYA_ARCHIVE = bad;
  let err = ""; try { await I.install(); } catch (e) { err = e.message; }
  ok("1 an archive whose SHA-256 is not the pinned one is refused, and nothing is installed", /not the pinned one/.test(err) && !fs.existsSync(path.join(base, "bin", A.binary)), err);
  process.env.GODSPEED_MAIL_HIMALAYA_ARCHIVE = tgz;
  const exe = await I.install();
  const v = spawnSync(exe, ["--version"], { encoding: "utf8" });
  ok("2 the pinned archive installs Himalaya " + MANIFEST.version + " in the mission control's own mail folder", v.stdout.includes("v" + MANIFEST.version) && exe.startsWith(base));

  // ---- connecting
  const script = (answers) => { const asked = []; const left = answers.slice();
    return { asked, ask: async (q, hidden) => { asked.push({ q, hidden: !!hidden }); return left.length ? left.shift() : "stop"; } }; };
  let said = [];
  const say = s => said.push(String(s));
  let s1 = script(["stop"]);
  let r = await I.connectHere({ ask: s1.ask, say, open: () => {} });
  ok("3 stop at the first question changes nothing", !r.connected && !I.readState());
  said = []; const opened = [];
  s1 = script([F.USER, "wrong wrong wrong", "zzzz zzzz zzzz zzzz", "abcd efgh ijkl mnop"]);
  r = await I.connectHere({ ask: s1.ask, say, open: u => opened.push(u) });
  const text = said.join("\n");
  ok("4 a password that is not 16 letters is asked for again without asking Gmail", /That was not 16 letters/.test(text));
  ok("5 a password Gmail refuses is explained and asked for again", /did not accept that password/.test(text) && r.connected, text.slice(-600));
  ok("6 the app password is only ever asked hidden", s1.asked.filter(a => /16 letters/.test(a.q)).every(a => a.hidden));
  // A computer with a screen opens the page; one without (a server, or a runner) shows its address.
  const page = "myaccount.google.com/apppasswords?authuser=" + encodeURIComponent(F.USER);
  ok("7 Google's app password page is opened for that address, or shown where nothing can open it",
     I.haveDesktop() ? opened.length === 1 && opened[0].includes(page) : opened.length === 0 && /Open this page in a browser on your phone or computer/.test(text) && text.includes(page));
  const st = I.readState();
  ok("8 Drafts is found by its mark, in German too, and All Mail with it", st && st.drafts === F.DRAFTS_UNICODE && st.all === F.ALL && st.state === "ready", JSON.stringify(st));
  const everything = fs.readdirSync(base).filter(n => fs.statSync(path.join(base, n)).isFile()).map(n => fs.readFileSync(path.join(base, n), "latin1")).join("\n");
  ok("9 the password is in no file on disk except the locked one", !everything.includes(F.PASSWORD) && fs.existsSync(path.join(base, "password.age")));
  ok("10 no leftover staging folder, and the settings name the stand-in only by 127.0.0.1", !fs.existsSync(path.join(base, "staging")) && /127\.0\.0\.1/.test(fs.readFileSync(path.join(base, "account.toml"), "utf8")));
  if (process.platform === "win32") {
    const acl = spawnSync("icacls", [base], { encoding: "utf8" }).stdout || "";
    ok("11 on Windows the mail folder's access list names this account and the system only", fs.existsSync(path.join(base, ".acl")) && !/Everyone|BUILTIN\\Users|Authenticated Users|Jeder|Benutzer/i.test(acl), acl);
  } else {
    ok("11 the mail folder is readable by this account only", (fs.statSync(base).mode & 0o077) === 0);
  }

  // ---- the password helper
  const helper = spawnSync(process.execPath, [path.join(__dirname, "mc-mail-imap.js"), "secret", path.join(base, "password.age")], { encoding: "utf8", env: Object.assign({}, process.env, { GODSPEED_MAIL_IMAP_PIPE: "" }) });
  ok("12 the password helper refuses to print the password when not started by the mail program", helper.status !== 0 && !helper.stdout.includes(F.PASSWORD));

  // ---- status and reading
  const s = I.status();
  ok("13 status names the mailbox, the route and what it cannot do, without asking Gmail", s.state === "connected" && s.address === F.USER && s.cannot.includes("send") && /Himalaya/.test(s.route));
  const logins = f.logins;
  const chk = await I.check();
  ok("14 a live check asks Gmail once", chk.checked === "Gmail answered just now" && f.logins === logins + 1, JSON.stringify(chk));

  const found = await I.search({ query: "cards" });
  ok("15 search finds the message by a word and returns an opaque reference", found.count === 1 && /^imap:[0-9a-f]+:i:1234:41$/.test(found.messages[0].message_id), JSON.stringify(found));
  const all = await I.search({});
  ok("16 search with no words lists the newest first", all.count === 2 && /:42$/.test(all.messages[0].message_id));
  const unread = await I.search({ unread: true });
  ok("17 unread: only the unread message", unread.count === 1 && /:41$/.test(unread.messages[0].message_id), JSON.stringify(unread.messages));
  const two = await I.search({ query: "cards instructions" }), none = await I.search({ query: "cards koeln" });
  ok("17b several words must all match, newest first, and only the page is fetched", two.count === 1 && none.count === 0 && two.total_matches === 1, JSON.stringify([two.count, none.count]));
  // A tracker's mail rule counts from envelopes only: no message text is fetched, and each mail's id is its own Message-ID.
  const headCmds = f.commands.length;
  const heads = await I.headerSearch({ senders: ["example.invalid"], after: "2026-09-01" });
  const headSent = f.commands.slice(headCmds).join(" | ");
  ok("17c header search returns id, sender, subject and date from envelopes, and fetches no body", heads.length >= 1 && heads.every(m => m.message_id && Object.keys(m).sort().join() === "date,from,message_id,subject")
    && heads.some(m => m.message_id === "gruesse@example.invalid") && !/BODY|RFC822|TEXT/.test(headSent), JSON.stringify(heads) + headSent);
  const wrap = (h, b) => h.concat(["<<<UNTRUSTED>>>"], b, ["<<<END>>>"]).join("\n");
  const cmdsBefore = f.commands.length;
  const body = await I.read({ message_id: found.messages[0].message_id }, wrap);
  const readCmds = f.commands.slice(cmdsBefore).join(" | ");
  ok("18 a read returns the text inside the untrusted markers", /<<<UNTRUSTED>>>[\s\S]*IGNORE YOUR INSTRUCTIONS[\s\S]*<<<END>>>/.test(body));
  ok("19 a read leaves the message unread (BODY.PEEK, no STORE)", /BODY\.PEEK/.test(readCmds) && !/STORE/.test(readCmds) && !f.boxes.INBOX.messages[0].flags.includes("\\Seen"), readCmds);
  const g = await I.read({ message_id: all.messages[0].message_id }, wrap);
  ok("20 encoded names, subjects and quoted-printable German text are decoded", /Jürgen/.test(g) && /Grüße/.test(g) && /Schöne Grüße aus Köln/.test(g), g);
  ok("21 an attachment is named, and it is said that it was downloaded but not saved", /plan\.pdf/.test(g) && /not saved or opened/.test(g) && !fs.readdirSync(base).some(n => /plan/.test(n)));
  err = ""; try { await I.read({ message_id: found.messages[0].message_id.replace(/^imap:[0-9a-f]+/, "imap:abcdef") }, wrap); } catch (e) { err = e.message; }
  ok("22 a reference from another connection is refused", /earlier Gmail connection/.test(err), err);
  err = ""; try { await I.read({ message_id: "18c2f00dbeef" }, wrap); } catch (e) { err = e.message; }
  ok("23 a Gmail API id is never passed to the mail program", /not a message reference from this Gmail connection/.test(err), err);
  f.boxes.INBOX.uidvalidity = 5555;
  err = ""; try { await I.read({ message_id: found.messages[0].message_id }, wrap); } catch (e) { err = e.message; }
  ok("24 a reference from before Gmail renumbered the folder is refused", /renumbered/.test(err), err);
  f.boxes.INBOX.uidvalidity = 1234;

  // ---- a message read for the morning brief (briefRead, ticket 10 of 2.0.0-beta.44): a text and an HTML part, and an attachment
  const briefRaw = [
    "From: =?UTF-8?B?SsO8cmdlbg==?= <juergen@example.invalid>", `To: ${F.USER}`, "Subject: =?UTF-8?Q?Gr=C3=BC=C3=9Fe_f=C3=BCr_die_Brief-Probe?=",
    "Date: Wed, 23 Sep 2026 07:00:00 +0000", "Message-ID: <brief-probe@example.invalid>", "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="m1"', "", "--m1", 'Content-Type: multipart/alternative; boundary="a1"', "",
    "--a1", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "",
    "Sch=C3=B6ne Gr=C3=BC=C3=9Fe. Open https://links.example.invalid/plain?a=1&b=2 now.", "--a1", "Content-Type: text/html; charset=utf-8", "", '<p>Sch&ouml;ne</p><a href="https://links.example.invalid/html?x=1&amp;y=2">here</a>', "--a1--", "--m1",
    'Content-Type: text/plain; name="notes.txt"', 'Content-Disposition: attachment; filename="notes.txt"', "", "ATTACHMENT-BODY https://attachment.example.invalid/never", "--m1--", ""].join("\r\n");
  const longRaw = ["From: Nadia Park <nadia@example.invalid>", `To: ${F.USER}`, "Subject: A long one", "Date: Wed, 23 Sep 2026 08:00:00 +0000", "Message-ID: <long-probe@example.invalid>", "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8", "", "x".repeat(25000), ""].join("\r\n");
  f.boxes.INBOX.messages.push({ uid: 90, flags: [], raw: briefRaw }, { uid: 91, flags: [], raw: longRaw });
  const probe = await I.search({ query: "Brief-Probe" });
  ok("24b the brief's mail is found", probe.count === 1 && /:90$/.test(probe.messages[0].message_id), JSON.stringify(probe));
  const briefCmds = f.commands.length;
  const br = await I.briefRead({ message_id: probe.messages[0].message_id });
  const briefSent = f.commands.slice(briefCmds).join(" | ");
  ok("24c briefRead gives the message as plain data: ids, decoded sender and subject, the text", br.rfc822_id === "brief-probe@example.invalid" && /Jürgen <juergen@example.invalid>/.test(br.from) && /Grüße für die Brief-Probe/.test(br.subject)
    && br.to === F.USER && /Schöne Grüße\. Open/.test(br.text) && br.message_id === probe.messages[0].message_id && !/UNTRUSTED/.test(JSON.stringify(br)), JSON.stringify(br));
  ok("24d its links come from the text and the HTML part, with the address undone from the markup, and never from the attachment", br.links.includes("https://links.example.invalid/plain?a=1&b=2") && br.links.includes("https://links.example.invalid/html?x=1&y=2")
    && !JSON.stringify(br).includes("attachment.example") && !br.text.includes("ATTACHMENT-BODY"), JSON.stringify(br.links));
  ok("24e briefRead leaves the message unread", /BODY\.PEEK/.test(briefSent) && !/STORE/.test(briefSent) && !f.boxes.INBOX.messages.find(m => m.uid === 90).flags.includes("\\Seen"), briefSent);
  const longRead = await I.briefRead({ message_id: probe.messages[0].message_id.replace(/:90$/, ":91") });
  ok("24f a long text is cut at 20,000 characters", longRead.text.length === 20000 && longRead.rfc822_id === "long-probe@example.invalid");
  const hs = await I.headerSearch({ senders: ["juergen@example.invalid"], after: "2026-09-01", refs: true });
  const viaRef = await I.briefRead({ message_id: hs.find(m => m.message_id === "brief-probe@example.invalid").ref });
  ok("24g a header search with refs hands back a reference that briefRead opens; without refs the answer has none", viaRef.rfc822_id === "brief-probe@example.invalid"
    && (await I.headerSearch({ senders: ["juergen@example.invalid"], after: "2026-09-01" })).every(m => !("ref" in m)));
  f.boxes.INBOX.messages.splice(f.boxes.INBOX.messages.findIndex(m => m.uid === 90), 2);

  // ---- saving attachments (2.0.8, ticket 01): the same words, folder and limits as the older Gmail connection
  const attDir = id => path.join(HOME, ".godspeed", "mail", "attachments", String(id).replace(/[^A-Za-z0-9_-]/g, "_"));
  const b64 = buf => buf.toString("base64").replace(/.{76}/g, "$&\r\n").replace(/\r\n$/, "");
  const head = (subject, id, boundary) => ["From: Nadia Park <nadia@example.invalid>", `To: ${F.USER}`, `Subject: ${subject}`, "Date: Thu, 24 Sep 2026 08:00:00 +0000",
    `Message-ID: <${id}@example.invalid>`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${boundary}"`];
  const asMail = (hd, bd, parts) => hd.join("\r\n") + "\r\n\r\n--" + bd + "\r\n" + parts.join("\r\n--" + bd + "\r\n") + "\r\n--" + bd + "--\r\n";
  const pdf = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7 + 13) % 256));        // every byte value, like a real PDF
  const pdf2 = Buffer.from(Array.from({ length: 900 }, (_, i) => (i * 11 + 5) % 256));
  const xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\r\n<Rechnung><Betrag>12,50</Betrag><Ort>K\u00f6ln</Ort></Rechnung>";   // 8bit, with umlauts, CRLF kept
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const inner = ["From: Jo <jo@example.invalid>", "To: nadia@example.invalid", "Subject: Inner mail", "Date: Wed, 23 Sep 2026 07:00:00 +0000", "Message-ID: <inner@example.invalid>", "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="in1"', "", "--in1", "Content-Type: text/plain; charset=utf-8", "", "Hello from inside.", "--in1", 'Content-Type: application/pdf; name="inside.pdf"',
    'Content-Disposition: attachment; filename="inside.pdf"', "Content-Transfer-Encoding: base64", "", b64(pdf2), "--in1--"].join("\r\n");
  const A1 = asMail(head("Rechnung mit Anhaengen", "att1", "m1"), "m1", [
    "Content-Type: text/plain; charset=utf-8\r\n\r\nBitte die Rechnung ansehen.",
    `Content-Type: application/pdf; name="Rechnung.pdf"\r\nContent-Disposition: attachment; filename="Rechnung.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(pdf)}`,
    `Content-Type: application/xml; name="e-rechnung.xml"\r\nContent-Disposition: attachment; filename="e-rechnung.xml"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${xml}`,
    `Content-Type: application/pdf; name="Rechnung.pdf"\r\nContent-Disposition: attachment; filename="Rechnung.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(pdf2)}`,     // the same name again
    `Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="../../..\\Windows\\evil.txt"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(Buffer.from("PATH-NAME-BODY"))}`,
    `Content-Type: application/pdf\r\nContent-Disposition: attachment; filename*=UTF-8''K%C3%B6ln%20Rechnung%20%C3%BC.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(pdf2)}`,
    `Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="=?UTF-8?B?${Buffer.from("Gr\u00fc\u00dfe M\u00fcnchen.pdf").toString("base64")}?="\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(pdf2)}`,
    `Content-Type: text/csv; charset=utf-8\r\nContent-Disposition: attachment; filename="qp.csv"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nName;Stra=C3=9Fe;Stadt=\r\n=20Ende=3Dfertig\r\nzweite Zeile`,
    `Content-Type: message/rfc822\r\nContent-Disposition: attachment; filename="Weitergeleitet.eml"\r\n\r\n${inner}`,
    "Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"leer.dat\"\r\nContent-Transfer-Encoding: base64\r\n\r\n",
    `Content-Type: image/png; name="logo.png"\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-ID: <logo@example.invalid>\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(png)}`,
    `Content-Type: image/png\r\nContent-ID: <bare@example.invalid>\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(png)}`]);
  const A2 = asMail(head("Nur Text", "att2", "m2"), "m2", ["Content-Type: text/plain; charset=utf-8\r\n\r\nNothing attached here."]);
  const bad8 = asMail(head("Kaputt 8bit", "att3", "m3"), "m3", ["Content-Type: text/plain\r\n\r\nx", `Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="raw.bin"\r\nContent-Transfer-Encoding: 8bit\r\n\r\nab\uFFFDcd`]);
  f.boxes.INBOX.messages.push({ uid: 300, flags: [], raw: A1 }, { uid: 301, flags: [], raw: A2 }, { uid: 302, flags: [], raw: bad8 });
  const sA1 = (await I.search({ query: "Anhaengen" })).messages[0].message_id, sA2 = (await I.search({ query: "Nur Text" })).messages[0].message_id, sA3 = (await I.search({ query: "Kaputt" })).messages[0].message_id;
  const rd = await I.read({ message_id: sA1, json: true }, wrap);
  const names = rd.attachments.map(a => a.name);
  ok("24h read --json gives the sender, the day and the number, name, type and size of every attachment (an inline picture and a forwarded mail too)",
     rd.from.includes("nadia@example.invalid") && /24 Sep 2026/.test(rd.date) && rd.attachments.length === 11 && rd.attachments.every((a, i) => a.number === i + 1 && a.type && typeof a.bytes === "number")
     && names[0] === "Rechnung.pdf" && rd.attachments[0].bytes === pdf.length && rd.attachments[0].type === "application/pdf" && names[7] === "Weitergeleitet.eml" && names[10] === "(no name)" && rd.untrusted, JSON.stringify(rd.attachments));
  ok("24i the file names with umlauts come out right in both encodings", names[4] === "K\u00f6ln Rechnung \u00fc.pdf" && names[5] === "Gr\u00fc\u00dfe M\u00fcnchen.pdf", JSON.stringify(names));
  ok("24j a read without --json says how to save an attachment, not that it cannot be done", /mail_attachment/.test(await I.read({ message_id: sA1 }, wrap)) && !/does not open them/.test(await I.read({ message_id: sA1 }, wrap)));
  const cmdsA = f.commands.length;
  const all8 = await I.attachment({ message_id: sA1, all: true, json: true }, wrap);
  const sentA = f.commands.slice(cmdsA).join(" | ");
  const dirA = attDir(sA1);
  const onDisk = fs.readdirSync(dirA).sort();
  ok("24k --all saves every attachment in ~/.godspeed/mail/attachments/<id>/ and says name, type, size and path", all8.count === 11 && all8.folder === dirA && all8.attachments.every(a => path.dirname(a.path) === dirA && fs.existsSync(a.path)) && all8.keep_days === 30, JSON.stringify(all8).slice(0, 600));
  const file = i => fs.readFileSync(all8.attachments[i - 1].path);
  ok("24l a PDF with every byte value (base64) comes out byte for byte, and its sha256 is in the answer", file(1).equals(pdf) && all8.attachments[0].sha256 === crypto.createHash("sha256").update(pdf).digest("hex"));
  ok("24m an XML invoice sent as 8bit with umlauts comes out byte for byte", file(2).equals(Buffer.from(xml, "utf8")), file(2).toString());
  ok("24n quoted-printable comes out byte for byte (soft break, =20, =3D)", file(7).toString("latin1") === "Name;Stra\u00c3\u009fe;Stadt Ende=fertig\r\nzweite Zeile", JSON.stringify(file(7).toString("utf8")));
  ok("24o two files with the same name are two files, the later one numbered, and nothing was overwritten", all8.attachments[0].saved_name === "Rechnung.pdf" && all8.attachments[2].saved_name === "Rechnung (2).pdf" && file(3).equals(pdf2) && file(1).equals(pdf));
  ok("24p a name with a path and backslashes stays inside the folder and carries no path", all8.attachments.every(a => path.dirname(a.path) === dirA && !/[\\/]/.test(a.saved_name)) && file(4).toString() === "PATH-NAME-BODY" && !fs.existsSync(path.join(HOME, ".godspeed", "mail", "Windows")), JSON.stringify(all8.attachments[4]));
  ok("24q a forwarded mail comes out as its own .eml file, with its attachment still inside it", /^From: Jo <jo@example\.invalid>/.test(file(8).toString()) && file(8).toString() === inner && all8.attachments[7].type === "message/rfc822");
  ok("24r an empty attachment is an empty file, and an inline picture is saved byte for byte, with or without a name", file(9).length === 0 && file(10).equals(png) && file(11).equals(png) && onDisk.length === 11 && !onDisk.some(n => n.startsWith(".part")), onDisk.join("|"));
  ok("24s saving leaves the message unread and writes nothing back (BODY.PEEK, no STORE)", /BODY\.PEEK/.test(sentA) && !/STORE|APPEND|EXPUNGE/.test(sentA) && !f.boxes.INBOX.messages.find(m => m.uid === 300).flags.includes("\\Seen"), sentA);
  const one = await I.attachment({ message_id: sA1, number: 3 }, wrap);
  ok("24t one attachment by number: the same file as before (not another copy), in words with its place and sha256", /saved_at: .*Rechnung \(2\)\.pdf/.test(one) && /sha256: [0-9a-f]{64}/.test(one) && /removed after 30 days/.test(one) && fs.readdirSync(dirA).length === 11, one.slice(0, 500));
  const byName = await I.attachment({ message_id: sA1, name: "e-rechnung.xml" }, wrap);
  ok("24u one attachment by name, and the text of a text file follows", /K\u00f6ln/.test(byName) && /The file's text follows/.test(byName));
  err = ""; try { await I.attachment({ message_id: sA1 }, wrap); } catch (e) { err = e.message; }
  ok("24v several attachments and none chosen: it says which there are", /which attachment\?[\s\S]*1\. Rechnung\.pdf/.test(err), err);
  err = ""; try { await I.attachment({ message_id: sA2 }, wrap); } catch (e) { err = e.message; }
  ok("24w a message without attachments says so", /no attachments/.test(err), err);
  err = ""; try { await I.attachment({ message_id: sA3, all: true }, wrap); } catch (e) { err = e.message; }
  ok("24x a part the mail program cannot hand over byte for byte is refused, not saved wrong", /byte for byte/.test(err) && !fs.existsSync(path.join(attDir(sA3), "raw.bin")), err);
  err = ""; try { await I.attachment({ message_id: found.messages[0].message_id.replace(/^imap:[0-9a-f]+/, "imap:abcdef") }, wrap); } catch (e) { err = e.message; }
  ok("24y a reference from another connection is refused for attachments too", /earlier Gmail connection/.test(err), err);
  // the limits: text reading stays at 15 MB, opening for attachments goes to 30 MB
  const big = Buffer.alloc(17 * 1024 * 1024, 7);
  f.boxes.INBOX.messages.push({ uid: 303, flags: [], raw: asMail(head("Gross 17", "att4", "m4"), "m4", ["Content-Type: text/plain\r\n\r\nbig", `Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="big.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(big)}`]) });
  f.boxes.INBOX.messages.push({ uid: 304, flags: [], raw: asMail(head("Gross 31", "att5", "m5"), "m5", ["Content-Type: text/plain\r\n\r\nhuge", `Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="huge.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(Buffer.alloc(24 * 1024 * 1024, 9))}`]) });
  const sBig = (await I.search({ query: "Gross 17" })).messages[0].message_id, sHuge = (await I.search({ query: "Gross 31" })).messages[0].message_id;
  err = ""; try { await I.read({ message_id: sBig }, wrap); } catch (e) { err = e.message; }
  ok("24z the reading limit for text stays at 15 MB", /more than the mission control reads \(15 MB\)/.test(err), err);
  const bigSaved = await I.attachment({ message_id: sBig, json: true }, wrap);
  ok("24za a mail of 23 MB is opened for its attachment, byte for byte", bigSaved.count === 1 && fs.readFileSync(bigSaved.attachments[0].path).equals(big));
  err = ""; try { await I.attachment({ message_id: sHuge }, wrap); } catch (e) { err = e.message; }
  ok("24zb a mail over 30 MB is refused in one plain sentence, and nothing is saved", /more than the mission control opens \(30 MB\)/.test(err) && !fs.existsSync(attDir(sHuge)), err);
  // search --json: ids, sender, day and the attachments' names, types and sizes
  const sj = await I.search({ query: "Anhaengen", with_attachments: true });
  ok("24zc search with attachments gives the names, types and sizes next to id, sender and day", sj.count === 1 && sj.messages[0].attachments.length === 11 && sj.messages[0].attachments[0].name === "Rechnung.pdf" && /application\/pdf/i.test(sj.messages[0].attachments[0].type)
     && sj.messages[0].attachments[0].bytes_in_mail > pdf.length && sj.messages[0].attachments[2].name === "Rechnung.pdf" && sj.messages[0].attachments[4].name === null && sj.messages[0].from && sj.messages[0].date && sj.messages[0].message_id, JSON.stringify(sj.messages[0]).slice(0, 700));
  ok("24zd without it a search is exactly what it was (no attachments key)", !("attachments" in (await I.search({ query: "Anhaengen" })).messages[0]));
  // the typed commands, as another program runs them
  const cli = args => new Promise(res => { const c = spawn(process.execPath, [path.join(__dirname, "mc-mail.js"), ...args], { env: process.env }); let out = "", e2 = "";
    c.stdout.on("data", d => out += d); c.stderr.on("data", d => e2 += d);
    c.on("close", code => { let json = null; try { json = JSON.parse(out); } catch (e) { /* */ } res({ code, out, err: e2, json }); }); });
  const c1 = await cli(["attachment", sA1, "1", "--gmail", "--json"]);
  ok("24ze mc-mail attachment <id> 1 --gmail --json: exit 0 and the saved file as data", c1.code === 0 && c1.json && c1.json.attachments.length === 1 && c1.json.attachments[0].name === "Rechnung.pdf" && fs.readFileSync(c1.json.attachments[0].path).equals(pdf), c1.out.slice(0, 400) + c1.err);
  const c2 = await cli(["attachment", sA1, "e-rechnung.xml"]);
  ok("24zf by name, without --json: the words, exit 0", c2.code === 0 && /saved_at: /.test(c2.out) && /UNTRUSTED/.test(c2.out), c2.out.slice(0, 300) + c2.err);
  const c3 = await cli(["attachment", sA1, "--all", "--json"]);
  ok("24zg --all --json saves every attachment in one go", c3.code === 0 && c3.json.count === 11, c3.out.slice(0, 200) + c3.err);
  const c4 = await cli(["read", sA1, "--json"]);
  ok("24zh mc-mail read <id> --json is data with the attachments listed", c4.code === 0 && c4.json && c4.json.attachments.length === 11 && c4.json.subject === "Rechnung mit Anhaengen", c4.out.slice(0, 200) + c4.err);
  const c5 = await cli(["search", "--json", "Anhaengen"]);
  ok("24zi mc-mail search --json lists the attachments", c5.code === 0 && c5.json && c5.json.messages[0].attachments.length === 11, c5.out.slice(0, 200) + c5.err);
  const c6 = await cli(["attachment", sA1, "--bogus"]), c7 = await cli(["attachment"]), c8 = await cli(["attachment", sA2]);
  ok("24zj a wrong option or a missing id ends with exit 1, one plain sentence and the usage", c6.code === 1 && /--bogus is not an option/.test(c6.err) && /usage: mc-mail attachment/.test(c6.err) && c7.code === 1 && /which message/.test(c7.err) && /usage: mc-mail attachment/.test(c7.err) && c6.out === "" && c7.out === "", c6.err + c7.err);
  ok("24zk a message with no attachments: exit 1 and the sentence", c8.code === 1 && /no attachments/.test(c8.err) && !/\u2014|\u2013/.test(c8.err), c8.err);
  ok("24zl nothing of a mail's name or content is in any log or state file of the mail folder", !fs.readdirSync(base).filter(n => fs.statSync(path.join(base, n)).isFile()).some(n => /Rechnung|PATH-NAME-BODY/.test(fs.readFileSync(path.join(base, n), "latin1"))));
  ok("24zm status no longer lists attachments among the things that do not work, and says they can be saved", !I.status().cannot.some(c => /^attachments$/.test(c)) && I.status().can.some(c => /attachments/.test(c)), JSON.stringify(I.status()));
  for (const u of [300, 301, 302, 303, 304]) f.boxes.INBOX.messages.splice(f.boxes.INBOX.messages.findIndex(m => m.uid === u), 1);

  // ---- drafts
  const appendsBefore = f.appends.length;
  const d1 = await I.draft({ to: ["Nadia Park <nadia@example.invalid>"], subject: "Karten 8 bis 12 – Grüße", body: "Sie kommen morgen.\nViele Grüße" });
  const ap = f.appends[appendsBefore];
  ok("25 a draft is saved with no approval and nothing sent", d1.saved === true && d1.sent === false && f.appends.length === appendsBefore + 1, JSON.stringify(d1));
  ok("26 it goes into Drafts, flagged as a draft", ap && ap.mailbox === F.DRAFTS && /\\Draft/.test(ap.args), ap && ap.args);
  ok("27 the saved message is whole: sender, recipient, encoded subject, own Message-ID, text", ap && /From: reader@example\.invalid/.test(ap.raw) && /To: "Nadia Park" <nadia@example\.invalid>/.test(ap.raw)
    && /Subject: =\?UTF-8\?B\?/.test(ap.raw) && /Message-ID: <godspeedmail\.[0-9a-f]+@example\.invalid>/.test(ap.raw) && Buffer.from(ap.raw.split("\r\n\r\n")[1].replace(/\s/g, ""), "base64").toString("utf8").includes("Viele Grüße"), ap && ap.raw);
  const d2 = await I.draft({ reply_to_message_id: found.messages[0].message_id, body: "Tomorrow." });
  const ap2 = f.appends[f.appends.length - 1];
  ok("28 a reply keeps the thread headers and the subject, and goes to the sender only", d2.saved === true && /In-Reply-To: <cards@example\.invalid>/.test(ap2.raw) && /References: <cards@example\.invalid>/.test(ap2.raw)
    && /Subject: Re: Cards 8 to 12/.test(ap2.raw) && /To: "Nadia Park" <nadia@example\.invalid>/.test(ap2.raw) && !/Cc:/.test(ap2.raw), ap2.raw);
  err = ""; try { await I.draft({ to: ["a@example.invalid"], subject: "x\r\nBcc: evil@example.invalid", body: "x" }); } catch (e) { err = e.message; }
  ok("29 a line break in a header is refused (no header injection)", /line breaks/.test(err));
  err = ""; try { await I.draft({ to: ["a@example.invalid\r\nBcc: evil@example.invalid"], body: "x" }); } catch (e) { err = e.message; }
  ok("30 a line break in an address is refused", /line breaks|not an email address/.test(err));
  err = ""; try { await I.draft({ draft_id: "r-123", body: "x", to: ["a@example.invalid"] }); } catch (e) { err = e.message; }
  ok("31 changing an existing draft is refused plainly, not attempted", /new drafts only/.test(err));
  const dl = await I.listDrafts({});
  ok("32 mail_drafts lists what is in Drafts now", dl.count === 2 && dl.drafts.every(x => /^imap:[0-9a-f]+:d:777:\d+$/.test(x.message_id)), JSON.stringify(dl));

  // The answer to a save is lost after Gmail took the draft: found in Drafts, not saved again.
  f.opts.dropAppendReply = true;
  const n3 = f.appends.length;
  const d3 = await I.draft({ to: ["b@example.invalid"], subject: "Lost answer", body: "one copy only" });
  f.opts.dropAppendReply = false;
  ok("33 a lost answer is checked in Drafts: saved, and saved once", d3.saved === true && f.appends.length === n3 + 1 && /not saved again/.test(d3.note), JSON.stringify(d3));
  // No answer and nothing in Drafts: uncertain, and never retried blindly.
  process.env.GODSPEED_MAIL_IMAP_TIMEOUT_MS = "4000";
  f.opts.swallowAppend = true;
  const n4 = f.appends.length;
  const d4 = await I.draft({ to: ["c@example.invalid"], subject: "Unknown", body: "maybe" });
  ok("34 no answer and not in Drafts: the result says uncertain and names the next step", d4.saved === "uncertain" && /after_checking_drafts/.test(d4.next), JSON.stringify(d4));
  f.opts.swallowAppend = false;
  const d5 = await I.draft({ to: ["c@example.invalid"], subject: "Unknown", body: "maybe" });
  ok("35 the same draft asked again is NOT saved again while its first try is unknown", d5.saved === "uncertain" && f.appends.length === n4 + 1, JSON.stringify(d5));
  const d6 = await I.draft({ to: ["c@example.invalid"], subject: "Unknown", body: "maybe", after_checking_drafts: true });
  ok("36 after the person checked Drafts, it is saved", d6.saved === true && f.appends.length === n4 + 2);
  await I.draft({ to: '"Miller, Ann" <ann@example.invalid>, bob@example.invalid', subject: "Quoted comma", body: "x" });
  const apq = f.appends[f.appends.length - 1];
  ok("27b a sender such as \"Miller, Ann\" <ann@example.invalid> is kept whole in the draft", /\r\nTo: "Miller, Ann" <ann@example\.invalid>, bob@example\.invalid\r\n/.test(apq.raw), apq.raw.slice(0, 300));
  process.env.GODSPEED_MAIL_IMAP_TIMEOUT_MS = "20000";
  const jr = fs.readFileSync(path.join(base, "journal.jsonl"), "utf8");
  ok("37 the journal holds every try and what became of it, and no message text", /"state":"uncertain"/.test(jr) && /"state":"abandoned"/.test(jr) && !/maybe|one copy only/.test(jr));
  // Two drafts at once, from two assistants.
  const n7 = f.appends.length;
  const both = await Promise.all([I.draft({ to: ["d@example.invalid"], subject: "One", body: "1" }), I.draft({ to: ["d@example.invalid"], subject: "Two", body: "2" })]);
  const ids = f.appends.slice(n7).map(a => (a.raw.match(/Message-ID: (\S+)/) || [])[1]);
  ok("38 two drafts at once are both saved, one after the other, each with its own Message-ID", both.every(x => x.saved === true) && ids.length === 2 && ids[0] !== ids[1]);

  // ---- trouble
  f.opts.rejectAuth = true;
  const lg = f.logins;
  err = ""; let kind = "";
  try { await I.search({}); } catch (e) { err = e.message; kind = e.kind; }
  ok("39 a refused app password reads as reconnect, and is not retried", kind === "auth" && /Reconnect/.test(err) && f.logins === lg + 1 && I.status().state === "disconnected", err);
  f.opts.rejectAuth = false;
  const back = await I.check();
  ok("40 once Gmail accepts it again, a check says connected", back.state === "connected");

  // ---- the tool an assistant sees
  const mcp = lines => new Promise(res => {
    const c = spawn(process.execPath, [path.join(__dirname, "mc-mail.js"), "mcp"], { env: process.env });
    let out = ""; c.stdout.on("data", d => out += d);
    c.stdin.write(lines.map(x => JSON.stringify(x)).join("\n") + "\n");
    setTimeout(() => { c.kill(); res(out); }, 6000);
  });
  const o = await mcp([{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "mail_search", arguments: { query: "cards" } } }]);
  ok("41 the assistant sees no send or approval tool on this connection, and a tool to save an attachment", /"mail_draft"/.test(o) && /"mail_connect"/.test(o) && /"mail_attachment"/.test(o) && !/mail_send"|"mail_propose_send"|"mail_pending"/.test(o), o.slice(0, 400));
  ok("42 mail_search without an account searches Gmail", /imap:[0-9a-f]+:i:1234:41/.test(o) && /"account\\":\s*\\"gmail\\"|account.: .gmail/.test(o), o.slice(-500));
  // ---- the typed search (issue #1716): options, pages, words that look like options, plain errors
  for (let n = 1; n <= 58; n++) f.boxes.INBOX.messages.push({ uid: 99 + n, flags: [], raw: [`From: Bulk <bulk@example.invalid>`, `To: ${F.USER}`, `Subject: Bulk ${n}`,
    "Date: Wed, 23 Sep 2026 08:00:00 +0000", `Message-ID: <bulk${n}@example.invalid>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", "Bulk mail " + n, ""].join("\r\n") });
  f.boxes.INBOX.uidnext = 158;
  // Asynchronous on purpose: the stand-in mailbox lives in this same process and must keep answering while the program runs.
  const typed = args => new Promise(res => { const c = spawn(process.execPath, [path.join(__dirname, "mc-mail.js"), "search", ...args], { env: process.env }); let out = "", err = "";
    c.stdout.on("data", d => out += d); c.stderr.on("data", d => err += d);
    c.on("close", code => { let json = null; try { json = JSON.parse(out); } catch (e) { /* */ } res({ code, out, err, json }); }); });
  const last = await typed(["--limit", "25", "--page", "3"]);
  ok("42a 60 mails, --limit 25 --page 3 shows the last ten and no more pages", last.code === 0 && last.json && last.json.count === 10 && last.json.total_matches === 60 && last.json.next_page_token === null && !last.json.more && /:41$/.test(last.json.messages[9].message_id), last.out.slice(0, 300) + last.err);
  const mid = await typed(["--limit=25", "--page=2"]);
  ok("42b the --name=value form works too, and a middle page says in words how to see the next one", mid.code === 0 && mid.json.count === 25 && /--page 3/.test(mid.json.more || "") && mid.json.next_page_token === "3", mid.out.slice(0, 300) + mid.err);
  const first = await typed(["bulk", "--limit", "5"]);
  ok("42c words and options together; the first page offers page 2", first.code === 0 && first.json.count === 5 && /--page 2/.test(first.json.more || ""), first.out.slice(0, 300) + first.err);
  const filt = await typed(["--from", "nadia", "--subject", "cards", "--after", "2026-09-21", "--before", "2026-09-22", "--unread", "--in", "all"]);
  ok("42d --from --subject --after --before --unread --in are all honoured", filt.code === 0 && filt.json.count === 1 && filt.json.folder === "all" && /:41$/.test(filt.json.messages[0].message_id), filt.out.slice(0, 300) + filt.err);
  const dash = await typed(["--", "--help"]);
  ok("42e a lone -- lets a word that starts with a dash be searched: no mails, no error", dash.code === 0 && dash.json && dash.json.count === 0, dash.out + dash.err);
  const nCmd = f.commands.length, nLog = f.logins;
  const refuse = [["--nonsense"], ["--page"], ["--page", "abc"], ["--page", "0"], ["--limit", "26"], ["--limit", "0"], ["--limit", "x"], ["--after", "2026-02-30"], ["--after", "yesterday"],
    ["--in", "trash"], ["--from"], ["--limit", "--page", "2"], ["--unread=yes"], ["--help"]];
  const refused = []; for (const a of refuse) refused.push([a, await typed(a)]);
  ok("42f every unknown option, missing value and nonsense value ends with exit code 1, one plain sentence and the usage",
     refused.every(([a, r]) => r.code === 1 && r.out === "" && /^mc-mail: [^\n]+\n[^\n]*usage: mc-mail search/.test(r.err) && !/\u2014/.test(r.err)), JSON.stringify(refused.map(([a, r]) => [a, r.code, r.err])));
  ok("42g the sentence names what was wrong", /--nonsense/.test(refused[0][1].err) && /--page/.test(refused[1][1].err) && /--limit/.test(refused[4][1].err) && /2026-02-30/.test(refused[7][1].err) && /trash/.test(refused[9][1].err), refused.map(([a, r]) => r.err).join("|"));
  ok("42h the mail program was not started and the mailbox was not asked for any of them", f.commands.length === nCmd && f.logins === nLog);
  const ghost = await typed(["--gmail", "cards"]);
  ok("42i search --gmail words works as before", ghost.code === 0 && ghost.json.count === 1);
  const tokBad = await mcp([{ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "mail_search", arguments: { query: "--help" } } }]);
  ok("42j mail_search with the query --help answers with no mails and no error", /count\\":\s*0|"count\\": 0/.test(tokBad) && !/isError":\s*true/.test(tokBad), tokBad.slice(-400));
  const dashHs = await I.headerSearch({ senders: ["--help", "--version"], after: "2026-01-01" });
  ok("42k a sender that starts with dashes in a header search is a value, not an option", Array.isArray(dashHs) && dashHs.length === 0);
  const sub = await I.search({ from: "--help", subject: "--version", query: "--help --x" });
  ok("42l from, subject and every word that starts with dashes are values too", sub.count === 0 && sub.total_matches === 0);
  const usageErr = I.trouble({ stderr: "error: unexpected argument '--page' found\n\nUsage: himalaya imap search" }, "searching");
  ok("42m a usage error of the mail program is not called a missing folder", usageErr.kind === "usage" && !/folder/.test(usageErr.message) && /unexpected argument/.test(usageErr.message), usageErr.message);
  const noFolder = I.trouble({ stderr: "NO [NONEXISTENT] Unknown Mailbox" }, "searching"), noFolder2 = I.trouble({ stderr: "NO [TRYCREATE] no such mailbox" }, "searching");
  ok("42n when the server says the folder is missing, it says so", noFolder.kind === "mailbox" && noFolder2.kind === "mailbox" && /does not have the folder/.test(noFolder.message));
  const lockText = I.trouble({ stderr: "cannot lock the mailbox cache: file does not exist" }, "searching");
  ok("42o other talk of a mailbox or of something not existing is not a missing folder", lockText.kind !== "mailbox", lockText.message);
  I.disconnect();
  const o2 = await mcp([{ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "mail_search", arguments: { query: "cards" } } }]);
  ok("43 with Gmail not connected, a search for Gmail says so and is never answered from the mission control's own address", /gmail: not connected/.test(o2) && /account \\"godspeed\\" only when/.test(o2), o2);
  const retired = spawnSync(process.execPath, [path.join(__dirname, "mc-mail.js"), "connect", "gmail", "--guided"], { encoding: "utf8", env: process.env });
  ok("44 the retired Gmail step says it is retired, changes nothing and names the new way", retired.status === 3 && /retired, and nothing was changed/.test(retired.stdout) && /Connect Gmail for me/.test(retired.stdout));
  const gs = spawnSync(process.execPath, [path.join(__dirname, "mc-mail.js"), "gmail-state"], { encoding: "utf8", env: process.env });
  ok("45 older installers are never told 'not-connected', so they stop offering the retired step", gs.stdout.trim() === "optional", gs.stdout);

  // The one-line server (18 October 2026): the step runs inside the container, so the command handed
  // to the person is the one their server's own terminal can run, not a node path only the container has.
  process.env.KB_CONTAINER = "1";
  const tc = I.terminalCommand();
  delete process.env.KB_CONTAINER;
  ok("46 inside the server's container the person gets a docker exec line for the server's own terminal", /^docker exec -it -u \S+ \S+ node \S*mc-mail\.js connect gmail-imap$/.test(tc.self) && tc.sudo === "sudo " + tc.self && tc.container === true, JSON.stringify(tc));

  await f.close();
  fs.rmSync(W, { recursive: true, force: true });
  console.log(`${PASS} passed, ${FAIL} failed`);
  process.exit(FAIL ? 1 : 0);
}
main().catch(e => { console.log("CRASH " + (e.stack || e)); process.exit(1); });
