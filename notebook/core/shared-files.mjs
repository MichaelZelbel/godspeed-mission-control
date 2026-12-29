import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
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
const SHARES_FILE_LIMIT = 1024 * 1024, ENTRIES_PER_ADDON = 1000, ADDONS_SCANNED = 200, ADDRESSES_KEPT = 5000, FLOOR_MS = 40, STALL_MS = 60000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/, HEX = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
const sha = value => createHash('sha256').update(value).digest();
const page = '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title><p>This link has ended or never existed.</p>\n';
const tooMany = '<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Too many tries</title><p>Too many wrong links from this address. Try again later.</p>\n';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sameDisk = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

const wellFormed = text => typeof text.toWellFormed === 'function' ? text.toWellFormed() : text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');

// One add-on's list, parsed once and kept while the file keeps its inode, size, mtime and ctime
// (a list near 1 MB took 11 ms to read, on every visit, also with wrong tokens).
const listCache = new Map(), CACHE_LISTS = 300;
function readShares(file) {
  // A broken, huge, linked or missing file only silences that one add-on.
  try {
    const link = fs.lstatSync(file, {bigint: true});
    if (!link.isFile() || link.size > BigInt(SHARES_FILE_LIMIT)) return [];
    const key = [link.dev, link.ino, link.size, link.mtimeNs, link.ctimeNs].join('|'), kept = listCache.get(file);
    if (kept?.key === key) return kept.items;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const items = (Array.isArray(data?.shares) ? data.shares.slice(0, ENTRIES_PER_ADDON) : []).map(entry).filter(Boolean);
    listCache.delete(file); listCache.set(file, {key, items});
    while (listCache.size > CACHE_LISTS) listCache.delete(listCache.keys().next().value);
    return items;
  } catch { listCache.delete(file); return []; }
}

// What does not depend on the time; whether the day is over is checked at every visit.
function entry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const {token_sha256: hash, path: file, name, sha256: content, expires_at: expires} = raw;
  if (typeof hash !== 'string' || !HEX.test(hash) || typeof content !== 'string' || !HEX.test(content)) return null;
  if (typeof file !== 'string' || file.length > 4096 || file.includes('\0') || !path.isAbsolute(file)) return null;
  if (typeof expires !== 'string' || !ISO.test(expires)) return null;
  const end = Date.parse(expires);
  if (!Number.isFinite(end)) return null;
  return {hash: Buffer.from(hash, 'hex'), content, file, name: cleanName(name), end};
}
const alive = (item, at) => item.end > at && item.end <= at + SHARE_MAX_DAYS * 86400000;

// The name only ever reaches a header, so anything that could break one is replaced. A long name
// is cut by whole characters and keeps its ending.
function cleanName(name) {
  const text = wellFormed(String(typeof name === 'string' ? name : '')).replace(/[\x00-\x1f\x7f"\\/:*?<>|]/g, '_').trim();
  const chars = Array.from(text);
  if (chars.length > 150) {
    const extension = Array.from(path.extname(text)).slice(0, 20), keep = 150 - extension.length;
    return wellFormed(chars.slice(0, keep).join('') + extension.join('')).trim() || 'download';
  }
  return text || 'download';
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
  constructor({root, address, now = () => Date.now(), stallMs = STALL_MS}) {
    this.root = root; this.stallMs = stallMs; this.address = address; this.now = now;
    this.wrong = new Map(); this.verified = new Map();
  }

  find(token) {
    const wanted = sha(token), at = this.now();
    let dirs = [];
    try { dirs = fs.readdirSync(path.join(this.root, '.godspeed', 'addons'), {withFileTypes: true}).filter(e => e.isDirectory() && addonIdPattern.test(e.name)).map(e => e.name).sort().slice(0, ADDONS_SCANNED); } catch {}
    let found = null;
    // Every entry is compared, so the time does not tell where a match sat.
    for (const id of dirs) for (const item of readShares(path.join(this.root, '.godspeed', 'addons', id, 'shares.json'))) {
      if (timingSafeEqual(item.hash, wanted) && alive(item, at) && !found) found = item;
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
        const after = await handle.stat({bigint: true});
        if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) { await handle.close(); return null; }
        if (this.verified.size > 200) this.verified.clear();
        this.verified.set(key, true);
      }
      return {handle, size: Number(stat.size), stat};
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

  // The file goes out in pieces. Before a piece leaves, the open file must still be the one that was
  // checked (size, mtime, ctime) and the link must still be offered and not over; otherwise the
  // connection is cut, so a download that waits cannot end up delivering something else. A reader
  // that makes no progress for a minute is cut too.
  async stream(res, req, item, file, headers, etag) {
    const size = file.size, want = file.stat;
    let start = 0, end = size - 1, ranged = false;
    const asked = /^\s*bytes=(\d*)-(\d*)\s*$/.exec(String(req.headers.range || ''));
    const ifRange = req.headers['if-range'];
    if (asked && size > 0 && (ifRange === undefined || ifRange === etag)) {
      const a = asked[1], b = asked[2];
      if (a === '' && b !== '') { if (Number(b) > 0) { start = Math.max(0, size - Number(b)); ranged = true; } else return 416;
      } else if (a !== '' && (b === '' || Number(b) >= Number(a))) {
        if (Number(a) < size) { start = Number(a); end = b === '' ? size - 1 : Math.min(Number(b), size - 1); ranged = true; } else return 416;
      }
    } else if (asked && size === 0 && ifRange === undefined) return 416;
    const length = size === 0 ? 0 : end - start + 1;
    res.writeHead(ranged ? 206 : 200, {...headers, ...(ranged ? {'Content-Range': `bytes ${start}-${end}/${size}`} : {}), 'Content-Length': length, 'Accept-Ranges': 'bytes'});
    if (req.method === 'HEAD' || length === 0) { res.end(); return 0; }
    let gone = false, checkedAt = 0;
    res.once('close', () => { gone = true; });
    const intact = async () => {
      const at = this.now();
      if (at >= item.end) return false;
      const now = await file.handle.stat({bigint: true});
      if (now.size !== want.size || now.mtimeNs !== want.mtimeNs || now.ctimeNs !== want.ctimeNs) return false;
      if (at - checkedAt > 200) { checkedAt = at; const again = this.find(item.token); if (!again || again.file !== item.file || again.content !== item.content) return false; }
      return true;
    };
    const buffer = Buffer.allocUnsafe(256 * 1024);
    try {
      for (let position = start; position <= end && !gone;) {
        const {bytesRead} = await file.handle.read(buffer, 0, Math.min(buffer.length, end - position + 1), position);
        // Looked at after the read and before the write, so what was read from a file changed in between never leaves.
        if (!bytesRead || !await intact()) { res.destroy(); return 0; }
        position += bytesRead;
        if (!res.write(Buffer.from(buffer.subarray(0, bytesRead)))) {
          const drained = await new Promise(resolve => {
            const timer = setTimeout(() => { done(false); }, this.stallMs);
            const done = ok => { clearTimeout(timer); res.off('drain', onDrain); res.off('close', onClose); resolve(ok); };
            const onDrain = () => done(true), onClose = () => done(false);
            res.once('drain', onDrain); res.once('close', onClose);
          });
          if (!drained) { res.destroy(); return 0; }
        }
      }
      if (!gone) res.end();
    } catch { res.destroy(); }
    return 0;
  }

  async serve(req, res, route) {
    const started = this.now(), key = this.address(req);
    const answer = (status, body, extra = {}) => {
      res.writeHead(status, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Length': Buffer.byteLength(body), ...extra});
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return answer(405, page, {Allow: 'GET, HEAD'});
    const refuse = async () => {
      // Only a token that was not found is held back: a right token always works, however many
      // wrong ones came from the same address (behind some proxies every visitor has one).
      if (this.blocked(key, started)) return answer(429, tooMany, {'Retry-After': String(WRONG_WINDOW_MS / 1000)});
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
    item = {...item, token: rest};
    // Headers first: a name that cannot be a header never opens the file.
    let headers;
    try {
      headers = {'Content-Type': contentType(item.name), 'Content-Disposition': disposition(item.name), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; sandbox", ETag: '"' + item.content + '"'};
      for (const [name, value] of Object.entries(headers)) http.validateHeaderValue(name, value);
    } catch { return refuse(); }
    const file = await this.open(item);
    if (!file) return refuse();
    try {
      const status = await this.stream(res, req, item, file, headers, headers.ETag);
      if (status === 416) { res.writeHead(416, {'Content-Range': 'bytes */' + file.size, 'Content-Length': 0, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes'}); res.end(); }
    } finally { await file.handle.close().catch(() => {}); }
  }
}
