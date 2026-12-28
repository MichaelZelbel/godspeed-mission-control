'use strict';
// Shared by the server half (relay.js, mcp.js, godspeed-computer) and the home half (helper.js)
// of "your computer lends its browser" (computer use layer 2, D-285). No dependencies.

const crypto = require('crypto');
const net = require('net');
const path = require('path');
const os = require('os');

const PROTOCOL = 1;
const VERSION = '1.0.0';
const DOOR_PORT = 7443;          // inside the container; the host publishes GODSPEED_COMPUTER_PORT
const CDP_PORT = 9223;           // the server's local stand-in for a Chrome, 127.0.0.1 only
const PAIR_CODE_MINUTES = 30;   // a fresh PC can spend a while installing Git and Node first
const WAIT_HOURS = 24;

// Timers can be shortened for tests; the defaults are the tested ones (5 s beat, 15 s silence).
const num = (v, d) => (v && /^\d+$/.test(v) ? Number(v) : d);
const HEARTBEAT_MS = num(process.env.GODSPEED_COMPUTER_HB_MS, 5000);
const SILENCE_MS = num(process.env.GODSPEED_COMPUTER_SILENCE_MS, 15000);

function log(...a) {
  console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), ...a);
}

// --- Home network --------------------------------------------------------------------------
// The server must never reach the router, a printer or a file server through the user's
// computer. These are the addresses that are not the public internet.

function v4ToInt(ip) {
  return ip.split('.').reduce((a, b) => (a << 8) + Number(b), 0) >>> 0;
}
const V4_HOME = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [v4ToInt(base), bits]);

// An IPv6 address as its 16 bytes, whatever way it is written (compressed, with an IPv4 tail,
// upper case, with a zone). Null when it is not an address.
function v6Bytes(text) {
  let t = String(text).split('%')[0].toLowerCase();
  if (net.isIP(t) !== 6) return null;
  const dotted = t.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const q = dotted[2].split('.').map(Number);
    t = dotted[1] + ((q[0] << 8) | q[1]).toString(16) + ':' + ((q[2] << 8) | q[3]).toString(16);
  }
  const halves = t.split('::');
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length > 1 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  if (groups.length !== 8) return null;
  const out = [];
  for (const g of groups) { const n = parseInt(g, 16); out.push(n >> 8, n & 255); }
  return out;
}

function isHomeNetworkIp(ip) {
  if (!ip) return true;
  ip = String(ip).replace(/^\[|\]$/g, '').toLowerCase();
  const kind = net.isIP(ip);
  if (kind === 4) {
    const n = v4ToInt(ip);
    return V4_HOME.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
  }
  if (kind === 6) {
    const b = v6Bytes(ip);
    if (!b) return true;
    const zeros = (from, to) => b.slice(from, to).every(x => x === 0);
    const v4At = at => b.slice(at, at + 4).join('.');
    if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return isHomeNetworkIp(v4At(12));   // ::ffff:0:0/96, IPv4-mapped
    if (zeros(0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return isHomeNetworkIp(v4At(12)); // ::ffff:0:0:0/96, translated
    if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(4, 12)) return isHomeNetworkIp(v4At(12)); // 64:ff9b::/96, NAT64
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0 && b[5] === 1) return true;      // 64:ff9b:1::/48, local NAT64
    if (zeros(0, 12)) return isHomeNetworkIp(v4At(12));                                          // ::/96, includes :: and ::1
    if (b[0] === 0x20 && b[1] === 0x02) return isHomeNetworkIp(v4At(2));                        // 2002::/16, 6to4
    if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return isHomeNetworkIp(b.slice(12, 16).map(x => x ^ 0xff).join('.')); // Teredo
    const first = (b[0] << 8) | b[1];
    if ((first & 0xfe00) === 0xfc00) return true;   // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true;   // fe80::/10 link local
    if ((first & 0xffc0) === 0xfec0) return true;   // fec0::/10 old site local
    if ((first & 0xff00) === 0xff00) return true;   // multicast
    return false;
  }
  return true; // not an address at all: treat as unsafe
}

const HOME_SUFFIXES = ['localhost', 'local', 'lan', 'home', 'internal', 'intranet', 'corp', 'home.arpa', 'fritz.box', 'localdomain'];

function allowedForTests(host) {
  const list = (process.env.GODSPEED_COMPUTER_ALLOW_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(String(host).toLowerCase());
}

// A name or an address that belongs to the home network (by its spelling; the proxy also
// checks what a name resolves to).
function isHomeNetworkHost(host) {
  if (!host) return true;
  host = String(host).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (allowedForTests(host)) return false;
  if (net.isIP(host)) return isHomeNetworkIp(host);
  if (!host.includes('.')) return true; // "router", "nas", "printer"
  return HOME_SUFFIXES.some(s => host === s || host.endsWith('.' + s));
}

// Why a URL may not be opened through the user's computer, or null when it may.
function refuseUrl(url) {
  if (url === undefined || url === null || url === '' || url === 'about:blank') return null;
  let u;
  try { u = new URL(url); } catch { return 'not a web address'; }
  if (u.protocol === 'data:') return null;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'only web pages may be opened, not ' + u.protocol.replace(':', '') + ' addresses';
  if (isHomeNetworkHost(u.hostname)) return 'home-network addresses are not allowed';
  return null;
}

// The address a browser command asks to open, or null: Page.navigate and Target.createTarget, and
// the way the computer tools open a page (they ask the page itself to go there, see mcp.js openPage).
const NAV_EVAL = /location(?:\.href)?\s*=\s*("(?:[^"\\]|\\.)*")|location\.(?:assign|replace)\(\s*("(?:[^"\\]|\\.)*")/;
function navTarget(msg) {
  if (!msg || !msg.params) return null;
  if (msg.method === 'Page.navigate' || msg.method === 'Target.createTarget') return msg.params.url === undefined ? null : msg.params.url;
  if (msg.method === 'Runtime.evaluate' && typeof msg.params.expression === 'string') {
    const m = msg.params.expression.match(NAV_EVAL);
    if (m) { try { return JSON.parse(m[1] || m[2]); } catch { return 'invalid'; } }
  }
  return null;
}

// --- The connection code ---------------------------------------------------------------------
// One line the assistant sends in Telegram and the installer asks for. It carries where the
// server is, the server's own key (so the helper never talks to anyone else) and a one-time code.

const LINE_PREFIX = 'godspeed1.';

function encodePairLine({ host, port, fingerprint, code }) {
  const body = Buffer.from(JSON.stringify({ h: host, p: port, f: fingerprint, c: code })).toString('base64url');
  return LINE_PREFIX + body;
}

function decodePairLine(text) {
  const m = String(text || '').replace(/\s+/g, '').match(/godspeed1\.([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    if (!o.h || !o.p || !o.f || !o.c) return null;
    const port = Number(o.p);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host: String(o.h), port, fingerprint: normFingerprint(o.f), code: String(o.c) };
  } catch {
    return null;
  }
}

function normFingerprint(f) {
  return String(f || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

function fingerprintOfPem(pem) {
  return normFingerprint(new crypto.X509Certificate(pem).fingerprint256);
}

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function sameSecret(a, b) {
  const x = Buffer.from(sha256(a)), y = Buffer.from(sha256(b));
  return crypto.timingSafeEqual(x, y);
}

function randomCode(bytes) {
  return crypto.randomBytes(bytes).toString('base64url');
}

// Where the home half keeps its files, per system.
function homeDir() {
  if (process.env.GODSPEED_COMPUTER_HOME) return process.env.GODSPEED_COMPUTER_HOME;
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Godspeed', 'computer');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Godspeed', 'computer');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'godspeed', 'computer');
}

// Where the server half keeps its files (the container's volume).
function serverDir() {
  return process.env.GODSPEED_COMPUTER_DIR || path.join(process.env.HOME || os.homedir(), '.godspeed', 'computer');
}

// A command must be a JSON object that JavaScript can read. Chrome's own reader is looser (it takes
// raw control characters inside strings), so a message JavaScript cannot read could hide a command
// from every check; such a message is refused, never passed on. Null when it is not acceptable.
// Everything else the two halves and the browser say to each other is read with it too.
function parseCommand(text) {
  try {
    const m = JSON.parse(text);
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch { return null; }
}

// An address on Godspeed Chrome's own control port, from a path the server asks for. Until 28 December
// 2026 the path was written straight behind the port, so "@192.168.1.1/x" led to another device in the
// home network. The path must begin with "/", and what comes out must still be this computer and this
// port ("//192.168.1.1/x" is not); anything else throws.
function browserAddress(scheme, port, pathName) {
  const own = new URL(`${scheme}://127.0.0.1:${port}`);
  let u = null;
  try { if (typeof pathName === 'string' && pathName.startsWith('/')) u = new URL(pathName, own); } catch { /* refused below */ }
  if (!u || u.protocol !== own.protocol || u.host !== own.host || u.username || u.password) throw new Error('that is not an address of Godspeed Chrome');
  return u.href;
}

// Browser commands the server may never send through the home computer, beyond the plain list.
// Returns the method name to report when the command is refused, or null.
function refusedCdpCommand(p) {
  if (!p || typeof p.method !== 'string') return null;
  const params = p.params || {};
  // Wrapping a command in a string would hide it from every check here.
  if (p.method === 'Target.sendMessageToTarget') return p.method;
  // Paused requests carry the raw cookie headers; the browser tools only use this for network routing, which they do not offer.
  if (p.method === 'Fetch.enable') return p.method;
  // In a windowed Chrome these can hand local files to a page.
  if (p.method === 'PWA.install' || p.method === 'PWA.launchFilesInApp') return p.method;
  // Only the flat form is used by the browser tools; the other form tunnels commands the same way.
  if (p.method === 'Target.attachToTarget' && params.flatten !== true) return p.method;
  // Dropping a file from the computer into a page.
  if (p.method === 'Input.dispatchDragEvent' && params.data && Array.isArray(params.data.files) && params.data.files.length) return p.method;
  return null;
}

// What the browser tells back must not carry the logins. The "extra info" events hold the raw
// cookie headers (including httpOnly ones); the others may list a cookie header too.
function cleanBrowserEvent(text) {
  let m;
  try { m = JSON.parse(text); } catch { return text; }
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') return text;   // not an event
  if (m.method === 'Network.requestWillBeSentExtraInfo' || m.method === 'Network.responseReceivedExtraInfo') return null;
  let changed = false;
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (Array.isArray(v) && /headers|headerEntries/i.test(k)) {
        const kept = v.filter(e => !(e && typeof e === 'object' && /^(set-)?cookie2?$/i.test(String(e.name))));
        if (kept.length !== v.length) { o[k] = kept; changed = true; }
        walk(o[k]);
      } else if (/^(headers|requestHeaders|responseHeaders)$/i.test(k) && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const h of Object.keys(v)) if (/^(set-)?cookie2?$/i.test(h)) { delete v[h]; changed = true; }
      } else if (/^(headersText|requestHeadersText)$/i.test(k) && typeof v === 'string') {
        const kept = v.split(/\r?\n/).filter(line => !/^(set-)?cookie2?\s*:/i.test(line)).join('\r\n');
        if (kept !== v) { o[k] = kept; changed = true; }
      } else if (/^(associatedCookies|blockedCookies|cookies)$/i.test(k)) {
        delete o[k]; changed = true;
      } else walk(v);
    }
  };
  walk(m.params);
  return changed ? JSON.stringify(m) : text;
}

module.exports = {
  PROTOCOL, VERSION, DOOR_PORT, CDP_PORT, PAIR_CODE_MINUTES, WAIT_HOURS, HEARTBEAT_MS, SILENCE_MS,
  log, parseCommand, browserAddress, refusedCdpCommand, cleanBrowserEvent, isHomeNetworkIp, isHomeNetworkHost, refuseUrl, navTarget, encodePairLine, decodePairLine,
  normFingerprint, fingerprintOfPem, sha256, sameSecret, randomCode, homeDir, serverDir,
};
