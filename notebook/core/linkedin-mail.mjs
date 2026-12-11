// LinkedIn in the brief, from LinkedIn's own notification emails (2.0.0-beta.44, ticket 03).
//
// LinkedIn forbids copying its site and offers no sign-in to Godspeed, but it emails its members
// from its own linkedin.com addresses, in the member's own language. This module recognises those
// emails and turns the ones worth a line in the morning brief into collected items.
//
// Pure: no network, no mailbox, no link is ever fetched or followed. The caller (the Gmail source
// of the brief) reads the raw message with tools/mc-mail-imap.js (parsePart, textOfPart), finds the
// links in the text and HTML parts (linksIn does that for a string) and hands over
//   {from, subject, text, links, date?}.
//
// The kind is decided by the sender address and by the email template named in the links
// (`lipi=urn:li:page:email_<template>;...` and `trk=eml-<template>-<card>-...`) and the link's
// path, never by words of the subject or the body, so the email's language does not matter.
// A linkedin.com email whose template is not known is `left-out`, never guessed.

// The senders LinkedIn's notification emails come from, so the Gmail source can ask for them by sender.
export const linkedinSenders = Object.freeze([
  'messages-noreply@linkedin.com',
  'notifications-noreply@linkedin.com',
  'messaging-digest-noreply@linkedin.com',
  'invitations@linkedin.com',
  'updates-noreply@linkedin.com',
  'jobalerts-noreply@linkedin.com',
  'jobs-noreply@linkedin.com',
  'editors-noreply@linkedin.com',
]);

const COMMENT_MAX = 600;

// ---- the sender ------------------------------------------------------------------------------

// "Jane Example via LinkedIn <messages-noreply@linkedin.com>" -> {name, address}
export function parseFrom(from) {
  const s = String(from ?? '').trim();
  const m = s.match(/^(.*?)<([^<>]+)>\s*$/s);
  const address = (m ? m[2] : s).trim().toLowerCase();
  let name = m ? m[1].trim().replace(/^"|"$/g, '').trim() : '';
  return {name, address};
}

export function isLinkedinAddress(address) {
  const m = String(address ?? '').toLowerCase().match(/^[^@\s]+@([^@\s]+)$/);
  if (!m) return false;
  const host = m[1];
  return host === 'linkedin.com' || host.endsWith('.linkedin.com');
}

// ---- the links -------------------------------------------------------------------------------

// Every http(s) link in a text or HTML string (HTML entities in the address undone).
export function linksIn(...strings) {
  const found = [];
  for (const s of strings) {
    for (const m of String(s ?? '').matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)) {
      found.push(m[0].replace(/&amp;/gi, '&').replace(/[.,;]+$/, ''));
    }
  }
  return [...new Set(found)];
}

function urlOf(link) {
  try { return new URL(String(link)); } catch { return null; }
}

function linkedinUrl(link) {
  const u = urlOf(link);
  if (!u || !/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  return host === 'linkedin.com' || host.endsWith('.linkedin.com') ? u : null;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return String(s); }
}

const normaliseTemplate = t => String(t).toLowerCase().replace(/^email_/, '');

// The templates (and digest cards) the links name: {templates:Set, cards:Set}.
function templatesOf(links) {
  const templates = new Set();
  const cards = new Set();
  for (const link of links) {
    const u = linkedinUrl(link);
    if (!u) continue;
    for (const lipi of u.searchParams.getAll('lipi')) {
      const m = safeDecode(lipi).match(/urn:li:page:(email_[a-z0-9_]+)/i);
      if (m) templates.add(normaliseTemplate(m[1]));
    }
    for (const trk of u.searchParams.getAll('trk')) {
      const m = safeDecode(trk).match(/^eml-([a-z0-9_]+)-([a-z0-9_]+)/i);
      if (m) { templates.add(normaliseTemplate(m[1])); cards.add(m[2].toUpperCase()); }
    }
  }
  return {templates, cards};
}

// The kind a template stands for, or 'left-out'. Exact names and name shapes seen in real emails;
// anything else is not guessed.
function kindOfTemplate(template, cards) {
  if (/(^|_)mention/.test(template)) return 'mention';
  if (/^notification_single_commented_on_your_/.test(template)) return 'comment';
  if (/^member_message(_v\d+)?$/.test(template)) return 'message';
  if (/^notification_digest_\d+$/.test(template)) return [...cards].some(c => c.endsWith('MY_NETWORK')) ? 'invitation' : 'left-out';
  if (/^invitation/.test(template)) return 'invitation';
  if (/^messaging_digest/.test(template)) return 'new-message';
  if (/^weekly_analytics_recap/.test(template)) return 'impressions';
  return 'left-out';
}

// ---- the kind --------------------------------------------------------------------------------

// 'comment' | 'mention' | 'message' | 'new-message' | 'invitation' | 'impressions' | 'left-out',
// or null when the sender is not a linkedin.com address.
export function linkedinKind(mail) {
  const {address} = parseFrom(mail?.from);
  if (!isLinkedinAddress(address)) return null;
  const links = Array.isArray(mail?.links) ? mail.links : [];
  const {templates, cards} = templatesOf(links);
  const kinds = new Set([...templates].map(t => kindOfTemplate(t, cards)));
  kinds.delete('left-out');
  // Links of two different known kinds in one email are not understood: leave it out.
  if (kinds.size !== 1) return 'left-out';
  return [...kinds][0];
}

// ---- the item --------------------------------------------------------------------------------

// A link kept for the brief: scheme, host and path only (plus commentUrn for a comment), so no
// tracking token or sign-in token from the email reaches the brief or the notebook.
function cleanLink(link, keepComment) {
  const u = linkedinUrl(link);
  if (!u) return null;
  let out = `${u.protocol}//${u.host}${u.pathname}`;
  const urn = keepComment ? u.searchParams.get('commentUrn') : null;
  if (urn) out += `?commentUrn=${encodeURIComponent(urn)}`;
  return out;
}

function pathLink(links, prefixes, keepComment = false) {
  for (const prefix of prefixes) {
    for (const link of links) {
      const u = linkedinUrl(link);
      if (u && u.pathname.startsWith(prefix)) return cleanLink(link, keepComment);
    }
  }
  return null;
}

// The feed update link of a comment or mention, the one with the comment's own address first.
function commentLink(links) {
  const feed = links.filter(l => linkedinUrl(l)?.pathname.startsWith('/comm/feed/update/'));
  const pick = feed.find(l => linkedinUrl(l).searchParams.get('commentUrn')) ?? feed[0];
  return pick ? cleanLink(pick, true) : null;
}

// The person's name from the sender's display name ("Jane Example via LinkedIn"), else from the
// first line of the text.
function whoOf(mail) {
  const {name} = parseFrom(mail.from);
  const base = name.replace(/\s+via\s+LinkedIn\s*$/i, '').trim();
  if (base && !/^linkedin\b/i.test(base)) return base;
  // A greeting line ("Hi Alex,") is not a name.
  const first = String(mail.text ?? '').split(/\r?\n/).map(l => l.trim()).find(l => l && !/[,:\uff0c\u3001]$/.test(l)) ?? '';
  return first.slice(0, 80);
}

const QUOTE_PAIRS = [['"', '"'], ['“', '”'], ['„', '“'], ['„', '”'], ['「', '」'], ['『', '』'], ['«', '»'], ['»', '«'], ['‘', '’']];

// The whole comment: from the first opening quote to the first closing quote that ends the
// paragraph (a quote of the post below the comment is not part of it); with none, to the last.
function quotedComment(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  let best = null;
  for (const [open, close] of QUOTE_PAIRS) {
    const a = s.indexOf(open);
    if (a < 0) continue;
    let b = -1;
    for (let i = s.indexOf(close, a + 1); i >= 0; i = s.indexOf(close, i + 1)) {
      if (/^[ \t]*(\n[ \t]*\n|$)/.test(s.slice(i + 1))) { b = i; break; }
    }
    if (b < 0) b = s.lastIndexOf(close);
    if (b <= a) continue;
    if (!best || a < best.a) best = {a, b};
  }
  if (!best) return '';
  return s.slice(best.a + 1, best.b).replace(/[ \t]+\n/g, '\n').trim();
}

function cut(s, n) {
  const chars = [...s];
  return chars.length > n ? chars.slice(0, n).join('') : s;
}

function atOf(mail) {
  if (!mail.date) return null;
  const t = new Date(mail.date);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

const firstNumber = s => { const m = String(s ?? '').match(/\d[\d.,   ]*\d|\d/); return m ? m[0].replace(/[   ]/g, '') : null; };

// The collected item for a mail of that kind, or null (left-out, null, or nothing to say).
export function linkedinItem(mail, kind = linkedinKind(mail)) {
  if (!kind || kind === 'left-out') return null;
  const links = Array.isArray(mail.links) ? mail.links : [];
  const at = atOf(mail);
  const item = (from, what, link) => ({kind: 'linkedin', at, from, what, link: link ?? null});

  if (kind === 'comment' || kind === 'mention') {
    const comment = cut(quotedComment(mail.text), COMMENT_MAX);
    return item(whoOf(mail), comment, commentLink(links));
  }
  if (kind === 'message') {
    return item(whoOf(mail), '', pathLink(links, ['/comm/messaging/thread/', '/comm/messaging/']));
  }
  if (kind === 'new-message') {
    const n = firstNumber(mail.subject) ?? '1';
    return item('LinkedIn', `${n} new LinkedIn message${n === '1' ? '' : 's'}`, pathLink(links, ['/comm/messaging/']));
  }
  if (kind === 'invitation') {
    const n = firstNumber(mail.subject) ?? '1';
    return item('LinkedIn', `${n} new LinkedIn invitation${n === '1' ? '' : 's'}`, pathLink(links, ['/comm/mynetwork/']));
  }
  if (kind === 'impressions') {
    const n = firstNumber(mail.subject);
    if (n === null) return null;
    return item('LinkedIn', `${n} post impressions this week`, pathLink(links, ['/comm/analytics/', '/comm/feed/']));
  }
  return null;
}

// Both in one: {kind, item} for a mail, or null when it is not from LinkedIn.
export function readLinkedinMail(mail) {
  const kind = linkedinKind(mail);
  if (kind === null) return null;
  return {kind, item: linkedinItem(mail, kind)};
}
