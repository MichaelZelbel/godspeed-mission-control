import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { localParts, now } from "./clock.mjs";
import { parse, prepareEntry, readEntries } from "./store.mjs";

const bin = fileURLToPath(new URL("../bin/godspeed-journal.mjs", import.meta.url));
const requestIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const retryInterval = 60_000;
const requestTimeout = 5_000;
const outbox = (root) => path.join(root, ".godspeed", "journal-outbox");
const loopback = (url) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
const entryFile = ({ date, request_id }) => `routines/journal/entries/${date.replaceAll("-", "/")}/${request_id}.md`;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return undefined; }
}

function endpoint(value) {
  const url = new URL(value);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url))) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTPS notebook address. HTTP is available only on this computer.");
  }
  if (url.pathname === "/") url.pathname = "/mcp";
  return url;
}

function localEndpoint(root, env) {
  const installed = readJson(path.join(root, ".godspeed", "journal-notebook.json"))?.url;
  if (installed) {
    const url = endpoint(installed);
    if (loopback(url)) return url;
  }
  return endpoint(`http://127.0.0.1:${env.GODSPEED_LOCAL_PORT || env.GODSPEED_PORT || 47831}/mcp`);
}

export function journalConnection(root, env = process.env) {
  const general = env.GODSPEED_NOTEBOOK_URL;
  const journal = env.GODSPEED_JOURNAL_NOTEBOOK_URL;
  const url = journal || general ? endpoint(journal || general) : localEndpoint(root, env);
  const generalMatches = general && (!journal || (env.GODSPEED_NOTEBOOK_API_KEY && endpoint(general).href === url.href));
  const token = (journal ? env.GODSPEED_JOURNAL_NOTEBOOK_TOKEN : undefined) ||
    (generalMatches ? env.GODSPEED_NOTEBOOK_API_KEY : undefined);
  return { target: url.href, token };
}

function persist(file, item) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(item) + "\n", { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function queueJournalEntry(root, settings, entry, at = now(), env = process.env) {
  const complete = prepareEntry(root, settings, entry, at);
  const request = { request_id: randomUUID(), date: localParts(at, settings.timezone).date, entry: complete };
  const { target } = journalConnection(root, env);
  const folder = outbox(root);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  persist(path.join(folder, `${request.request_id}.json`), { target, ...request });
  return { entry: complete, request_id: request.request_id };
}

function queued(root, target) {
  const folder = outbox(root);
  let names;
  try { names = fs.readdirSync(folder); } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.flatMap((name) => {
    if (!name.endsWith(".json") || !requestIdPattern.test(name.slice(0, -5))) return [];
    const file = path.join(folder, name);
    const item = readJson(file);
    return item?.target === target && `${item.request_id}.json` === name && dayPattern.test(item.date) && item.entry?.at ? [{ file, item }] : [];
  });
}

export function journalEntries(root, settings, options = {}, env = process.env) {
  const { target } = journalConnection(root, env);
  const entries = [];
  for (const {file, item} of queued(root, target)) {
    // Delivery and the local Git mirror are separate. Keep reading the queued
    // entry until this checkout actually has the acknowledged Markdown.
    let mirrored = false;
    if (item.delivered) {
      try {
        const entry = parse(fs.readFileSync(path.join(root, entryFile(item)), "utf8"));
        mirrored = Boolean(entry?.kind && Number.isFinite(Date.parse(entry.at)));
      }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    if (mirrored) fs.rmSync(file, { force: true });
    else entries.push(item);
  }
  return readEntries(root, settings, { ...options, queued: entries });
}

export function journalDeliveryStatus(root, requests, env = process.env) {
  const { target } = journalConnection(root, env);
  const pending = waiting(root, target).filter(({item}) => !requests || requests.has(item.request_id));
  return { pending: pending.length, rejected: pending.filter(({item}) => item.rejected).length };
}

async function deliver(connection, { request_id, date, entry }, fetcher, stop) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (connection.token) headers.Authorization = `Bearer ${connection.token}`;
  const timeout = AbortSignal.timeout(requestTimeout);
  const response = await fetcher(connection.target, {
    method: "POST", headers, redirect: "error", signal: stop ? AbortSignal.any([stop, timeout]) : timeout,
    body: JSON.stringify({ jsonrpc: "2.0", id: request_id, method: "tools/call",
      params: { name: "journal_ingest", arguments: { request_id, date, entry } } }),
  });
  if (!response.ok) return response.status === 400 || response.status === 413 ? "rejected" : "waiting";
  const reply = await response.json();
  if (reply.id !== request_id) return "waiting";
  if (reply.result?.isError || reply.error) return "rejected";
  const result = JSON.parse(reply.result?.content?.find((part) => part.type === "text")?.text ?? "null");
  return result?.ok === true && result.request_id === request_id && result.file === entryFile({ date, request_id }) ? "delivered" : "waiting";
}

// One worker handles an endpoint's queue at a time. An ambiguous request stays
// on disk and may be sent again, with the same receipt ID, by the next worker.
function deliveryLease(root, target) {
  const name = createHash("sha256").update(target).digest("hex");
  const file = path.join(outbox(root), `${name}.worker`);
  const marker = `${process.pid}:${randomUUID()}`;
  const create = () => fs.writeFileSync(file, marker, { mode: 0o600, flag: "wx" });
  const ours = () => {
    try { return fs.readFileSync(file, "utf8") === marker; } catch { return false; }
  };
  try { create(); } catch (error) {
    if (error.code === "ENOENT") return undefined;
    if (error.code !== "EEXIST") throw error;
    let previous;
    let age;
    try { previous = fs.readFileSync(file, "utf8"); age = Date.now() - fs.statSync(file).mtimeMs; }
    catch (readError) { if (readError.code === "ENOENT") return undefined; throw readError; }
    const pid = Number(previous.split(":")[0]);
    if (age < retryInterval * 3 && Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); return undefined; }
      catch (processError) { if (processError.code !== "ESRCH") return undefined; }
    } else if (age < requestTimeout) return undefined;
    try {
      if (fs.readFileSync(file, "utf8") !== previous) return undefined;
      fs.unlinkSync(file);
      create();
    } catch (claimError) {
      if (["ENOENT", "EEXIST"].includes(claimError.code)) return undefined;
      throw claimError;
    }
  }
  return {
    refresh() {
      if (!ours()) return false;
      const time = new Date();
      fs.utimesSync(file, time, time);
      return true;
    },
    release() { if (ours()) fs.rmSync(file, { force: true }); },
  };
}

const waiting = (root, target) => queued(root, target).filter(({item}) => !item.delivered);

export async function deliverJournalQueue(root, { env = process.env, fetcher = fetch, retry = false, stop } = {}) {
  const connection = journalConnection(root, env);
  let wait = 500;
  if (!waiting(root, connection.target).length) return;
  const lease = deliveryLease(root, connection.target);
  if (!lease) return;
  try {
    for (;;) {
      const items = waiting(root, connection.target);
      if (!items.length) break;
      for (const {file, item} of items) {
        if (stop?.aborted || !lease.refresh()) return;
        let result = "waiting";
        try { result = await deliver(connection, item, fetcher, stop); } catch { /* Leave uncertain delivery queued. */ }
        if (result === "waiting") break;
        if (!lease.refresh()) return;
        if (result === "delivered") persist(file, { ...item, delivered: true, rejected: false });
        else if (!item.rejected) persist(file, { ...item, rejected: true });
      }
      if (!retry || stop?.aborted || !waiting(root, connection.target).length || !lease.refresh()) break;
      await sleep(wait);
      wait = Math.min(wait * 2, retryInterval);
    }
  } finally {
    lease.release();
  }
  // A command may have queued an entry as this worker was giving up its slot.
  if (retry && !stop?.aborted && waiting(root, connection.target).length) startJournalDelivery(root, { env });
}

export function startJournalDelivery(root, { env = process.env } = {}) {
  const { target } = journalConnection(root, env);
  if (!waiting(root, target).length) return;
  const worker = spawn(process.execPath, [bin, "_sync", "--godspeed", path.resolve(root)], {
    cwd: os.homedir(), env, detached: true, stdio: "ignore", windowsHide: true,
  });
  worker.on("error", () => { /* The next notebook start or journal tick retries the durable queue. */ });
  worker.unref();
}
