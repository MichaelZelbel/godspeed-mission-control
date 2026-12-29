import fs from 'node:fs';
import path from 'node:path';
import {createHash, timingSafeEqual} from 'node:crypto';
import {addonIdPattern} from '../shared/addon-routes.mjs';

// A file an add-on offers to somebody outside, under a link that ends
// (GET and HEAD /shared-file/<token>, no sign-in). The add-on writes
// .godspeed/addons/<id>/shares.json; the server reads it on every visit, so
// taking an entry out ends the link at once. Only the token's fingerprint is
// written down. The link is the only key: whoever has it can download the file.
//
// Every refusal is the same plain 404, whatever the reason (never offered,
// ended, malformed, file missing, file changed, link in the way), so nobody
// learns which of them it was. Neither the token nor the path is ever written
// to a log or an answer.
export const SHARE_MAX_BYTES = 100 * 1024 * 1024;
export const SHARE_MAX_DAYS = 90;
export const WRONG_LIMIT = 30;
export const WRONG_WINDOW_MS = 10 * 60 * 1000;
const SHARES_FILE_LIMIT = 1024 * 1024, ENTRIES_PER_ADDON = 1000, ADDONS_SCANNED = 200, ADDRESSES_KEPT = 5000, FLOOR_MS = 40;
const TOKEN = /^[A-Za-z0-9_-]{43}$/, HEX = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const sha = value => createHash('sha256').update(value).digest();
const page = '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title><p>This link has ended or never existed.</p>\n';
const tooMany = '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Too many tries</title><p>Too many wrong links from this address. Try again later.</p>\n';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sameDisk = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function readShares(file) {
  // A broken, huge, linked or missing file only silences that one add-on.
  try {
    const link = fs.lstatSync(file);
    if (!link.isFile() || link.size > SHARES_FILE_LIMIT) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data?.shares) ? data.shares.slice(0, ENTRIES_PER_ADDON) : [];
  } catch { return []; }
}

function entry(raw, now) {
  if (!raw || typeof raw !== 'object') return null;
  const {token_sha256: hash, path: file, name, sha256: content, expires_at: expires} = raw;
  if (typeof hash !== 'string' || !HEX.test(hash) || typeof content !== 'string' || !HEX.test(content)) return null;
  if (typeof file !== 'string' || file.length > 4096 || file.includes('\0') || !path.isAbsolute(file)) return null;
  if (typeof expires !== 'string' || !ISO.test(expires)) return null;
  const end = Date.parse(expires);
  if (!Number.isFinite(end) || end <= now || end > now + SHARE_MAX_DAYS * 86400000) return null;
  // The name only ever reaches a header, so anything that could break one is replaced.
  const clean = String(typeof name === 'string' ? name : '').replace(/[\x00-\x1f\x7f"\\/:*?<>|]/g, '_').trim().slice(0, 150);
  return {hash: Buffer.from(hash, 'hex'), content, file, name: clean || 'download', end};
}

function contentType(name) {
  const extension = path.extname(name).toLowerCase();
  return extension === '.zip' ? 'application/zip' : extension === '.pdf' ? 'application/pdf' : 'application/octet-stream';
}
function disposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/%/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`;
}

export class SharedFiles {
  constructor({root, sendFile, address, now = () => Date.now()}) {
    this.root = root; this.sendFile = sendFile; this.address = address; this.now = now;
    this.wrong = new Map(); this.verified = new Map();
  }

  find(token) {
    const wanted = sha(token), at = this.now();
    let dirs = [];
    try { dirs = fs.readdirSync(path.join(this.root, '.godspeed', 'addons'), {withFileTypes: true}).filter(e => e.isDirectory() && addonIdPattern.test(e.name)).map(e => e.name).sort().slice(0, ADDONS_SCANNED); } catch {}
    let found = null;
    // Every entry is compared, so the time does not tell where a match sat.
    for (const id of dirs) for (const raw of readShares(path.join(this.root, '.godspeed', 'addons', id, 'shares.json'))) {
      const item = entry(raw, at);
      if (item && timingSafeEqual(item.hash, wanted) && !found) found = item;
    }
    return found;
  }

  // The file must be exactly the one the add-on described: a regular file (no link in the path,
  // none to the file), small enough, and with the fingerprint the add-on wrote. The handle that
  // was checked is the handle that is sent, so a swap after the check changes nothing.
  async open(item) {
    let handle;
    try {
      const real = await fs.promises.realpath(item.file);
      if (!sameDisk(real, path.resolve(item.file))) return null;
      const before = await fs.promises.lstat(item.file, {bigint: true});
      if (!before.isFile() || before.isSymbolicLink() || before.size > BigInt(SHARE_MAX_BYTES)) return null;
      handle = await fs.promises.open(item.file, 'r');
      const stat = await handle.stat({bigint: true});
      if (!stat.isFile() || stat.size > BigInt(SHARE_MAX_BYTES) || stat.ino !== before.ino || stat.dev !== before.dev || stat.size !== before.size) { await handle.close(); return null; }
      const key = [item.file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, item.content].join('|');
      if (!this.verified.has(key)) {
        const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1 << 20), size = Number(stat.size);
        for (let position = 0; position < size;) {
          const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position);
          if (!bytesRead) break;
          hash.update(buffer.subarray(0, bytesRead)); position += bytesRead;
        }
        if (hash.digest('hex') !== item.content) { await handle.close(); return null; }
        if (this.verified.size > 200) this.verified.clear();
        this.verified.set(key, true);
      }
      return {handle, size: Number(stat.size)};
    } catch { try { await handle?.close(); } catch {} return null; }
  }

  blocked(key, at) {
    const list = (this.wrong.get(key) || []).filter(t => at - t < WRONG_WINDOW_MS);
    if (list.length) this.wrong.set(key, list); else this.wrong.delete(key);
    return list.length >= WRONG_LIMIT;
  }
  fail(key, at) {
    const list = (this.wrong.get(key) || []).filter(t => at - t < WRONG_WINDOW_MS);
    list.push(at); this.wrong.delete(key); this.wrong.set(key, list);
    while (this.wrong.size > ADDRESSES_KEPT) this.wrong.delete(this.wrong.keys().next().value);
  }

  async serve(req, res, route) {
    const started = this.now(), key = this.address(req);
    const answer = (status, body, extra = {}) => {
      res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Length': Buffer.byteLength(body), ...extra});
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return answer(405, page, {Allow: 'GET, HEAD'});
    if (this.blocked(key, started)) return answer(429, tooMany, {'Retry-After': String(WRONG_WINDOW_MS / 1000)});
    const refuse = async () => {
      this.fail(key, started);
      // A refusal for any reason takes about the same time.
      const wait = FLOOR_MS - (this.now() - started); if (wait > 0) await sleep(wait);
      answer(404, page);
    };
    const rest = route.slice('/shared-file/'.length);
    if (!TOKEN.test(rest)) return refuse();
    let item = null;
    try { item = this.find(rest); } catch { item = null; }
    if (!item) return refuse();
    const file = await this.open(item);
    if (!file) return refuse();
    const headers = {'Content-Type': contentType(item.name), 'Content-Disposition': disposition(item.name), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; sandbox"};
    // The link may end while the file is being opened; checked once more just before the first byte.
    return this.sendFile(res, req, file.handle, headers, () => answer(404, page), () => this.now() < item.end);
  }
}
