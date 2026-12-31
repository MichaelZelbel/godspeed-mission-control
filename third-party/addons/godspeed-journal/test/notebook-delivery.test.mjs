import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deliverJournalQueue, journalConnection, journalDeliveryStatus, journalEntries, queueJournalEntry } from "../lib/delivery.mjs";
import { loadSettings, saveSettings } from "../lib/settings.mjs";
import { readEntries, serialize } from "../lib/store.mjs";

const bin = fileURLToPath(new URL("../bin/godspeed-journal.mjs", import.meta.url));
const exec = promisify(execFile);
const at = new Date("2026-09-22T21:40:00.000Z");
const snapshot = { days: 1, until: new Date("2026-09-22T21:55:00.000Z") };
const folderOf = (root) => path.join(root, ".godspeed", "journal-outbox");

function workspace(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "journal-notebook-"));
  t.after(() => {
    if (path.dirname(fs.realpathSync(root)) === parent) fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(root, "AGENTS.md"), "");
  saveSettings(root, { ...loadSettings(root), timezone: "Europe/Berlin", git_sync: "auto" });
  return root;
}

async function notebook(t, behavior) {
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const request = JSON.parse(text);
    const entry = request.params.arguments;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/mcp");
    assert.equal(request.method, "tools/call");
    assert.equal(request.params.name, "journal_ingest");
    assert.equal(request.id, entry.request_id);
    const file = `routines/journal/entries/${entry.date.replaceAll("-", "/")}/${entry.request_id}.md`;
    const action = behavior({ req, entry, file, request });
    if (action === "lost") return res.destroy();
    if (action === "offline") { res.writeHead(503); return res.end(); }
    const content = action === "refused" ? [{ type: "text", text: "Journal SDK is not available" }] :
      [{ type: "text", text: JSON.stringify({ ok: true, request_id: entry.request_id, file }) }];
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content, isError: action === "refused" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { GODSPEED_JOURNAL_NOTEBOOK_URL: `http://127.0.0.1:${server.address().port}/mcp`, GODSPEED_JOURNAL_NOTEBOOK_TOKEN: "test-token" };
}

async function command(root, transport, ...args) {
  const env = { ...process.env, ...transport, GODSPEED_NOW: at.toISOString() };
  delete env.GODSPEED_JOURNAL_NOTEBOOK_WRITER;
  delete env.GODSPEED_NOTEBOOK_URL;
  delete env.GODSPEED_NOTEBOOK_API_KEY;
  return exec(process.execPath, [bin, ...args, "--godspeed", root], { env, windowsHide: true, timeout: 10_000 });
}

function materialize(root, file, entry) {
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, serialize(entry));
}

test("the CLI acknowledges MCP saves and keeps them visible until the notebook mirror arrives", async (t) => {
  const root = workspace(t);
  let saved;
  const transport = await notebook(t, (received) => {
    assert.equal(received.req.headers.authorization, "Bearer test-token");
    saved = received;
  });
  const reply = JSON.parse((await command(root, transport, "start", "Write a note", "--json")).stdout);
  assert.equal(reply.delivery, "notebook");
  assert.equal(saved.entry.entry.kind, "start");
  assert.equal(saved.entry.date, "2026-09-22");
  assert.equal(saved.entry.entry.at, at.toISOString());
  assert.equal(saved.entry.entry.words, "Write a note");
  assert.equal(readEntries(root, loadSettings(root), snapshot).length, 0, "server-side readers exclude the queue");
  assert.equal(JSON.parse((await command(root, transport, "open", "--json")).stdout)[0].title, "Write a note");
  const filename = path.join(folderOf(root), `${saved.entry.request_id}.json`);
  assert.doesNotMatch(fs.readFileSync(filename, "utf8"), /test-token/);
  materialize(root, saved.file, { ...saved.entry.entry, words: "Edited in the notebook" });
  assert.deepEqual(journalEntries(root, loadSettings(root), snapshot, transport).map((entry) => entry.words), ["Edited in the notebook"]);
  assert.equal(fs.existsSync(filename), false, "the acknowledged queue copy retires when the same entry arrives in the mirror");
});

test("a separate process retries a durable entry after the server saves it but drops the acknowledgement", async (t) => {
  const root = workspace(t);
  const requests = [];
  const saved = new Map();
  const transport = await notebook(t, ({entry}) => {
    requests.push(entry.request_id);
    const first = !saved.has(entry.request_id);
    saved.set(entry.request_id, entry);
    if (first) return "lost";
  });
  const settings = { ...loadSettings(root), save_as_moments: false };
  saveSettings(root, settings);
  const entry = queueJournalEntry(root, settings, { kind: "done", words: "Finished offline" }, at, transport);
  assert.equal(journalDeliveryStatus(root, null, transport).pending, 1);
  assert.deepEqual(requests, []);
  await command(root, transport, "_sync");
  assert.deepEqual(requests, [entry.request_id, entry.request_id]);
  assert.equal(saved.size, 1);
  assert.equal(saved.get(entry.request_id).entry.moment, "no");
  assert.equal(journalDeliveryStatus(root, null, transport).pending, 0);
});

test("an offline CLI save is visible locally and its background delivery resumes when reachable", async (t) => {
  const root = workspace(t);
  let offline = true;
  const attempts = [];
  const transport = await notebook(t, ({entry}) => {
    attempts.push(entry.request_id);
    if (offline) return "offline";
  });
  const reply = JSON.parse((await command(root, transport, "start", "Offline work", "--json")).stdout);
  assert.equal(reply.delivery, "queued");
  assert.equal(JSON.parse((await command(root, transport, "open", "--json")).stdout)[0].title, "Offline work");
  assert.ok(attempts.length > 0);
  offline = false;
  for (let tries = 0; tries < 75 && journalDeliveryStatus(root, null, transport).pending; tries++) await sleep(100);
  assert.equal(journalDeliveryStatus(root, null, transport).pending, 0);
  assert.equal(new Set(attempts).size, 1);
});

test("a rejected entry remains retryable and does not hold up the next entry", async (t) => {
  const root = workspace(t);
  let refused = true;
  const transport = await notebook(t, ({entry}) => {
    if (refused && entry.entry.words === "Was rejected") return "refused";
  });
  const settings = loadSettings(root);
  queueJournalEntry(root, settings, { kind: "note", words: "Was rejected" }, at, transport);
  queueJournalEntry(root, settings, { kind: "note", words: "Accepted" }, at, transport);
  await deliverJournalQueue(root, { env: transport });
  assert.deepEqual(journalDeliveryStatus(root, null, transport), { pending: 1, rejected: 1 });
  refused = false;
  await deliverJournalQueue(root, { env: transport });
  assert.deepEqual(journalDeliveryStatus(root, null, transport), { pending: 0, rejected: 0 });
});

test("a configured server's pending records and credentials never fall through to a different notebook", async (t) => {
  const root = workspace(t);
  const server = { GODSPEED_JOURNAL_NOTEBOOK_URL: "https://server.example/mcp", GODSPEED_JOURNAL_NOTEBOOK_TOKEN: "keep-private" };
  const settings = loadSettings(root);
  queueJournalEntry(root, settings, { kind: "note", words: "Server only" }, at, server);
  const generic = { GODSPEED_NOTEBOOK_URL: "https://different.example/mcp", GODSPEED_JOURNAL_NOTEBOOK_TOKEN: server.GODSPEED_JOURNAL_NOTEBOOK_TOKEN };
  assert.equal(journalConnection(root, generic).token, undefined);
  let attempted = false;
  await deliverJournalQueue(root, { env: generic, fetcher: () => { attempted = true; } });
  assert.equal(attempted, false);
  assert.equal(journalDeliveryStatus(root, null, server).pending, 1);
  saveSettings(root, { ...settings, capture_enabled: false });
  assert.throws(() => queueJournalEntry(root, settings, { kind: "note", words: "Paused" }, at, server), /capture is paused/);
  assert.equal(journalDeliveryStatus(root, null, server).pending, 1);
});
