// Ticket 03 of 2.0.0-beta.44: LinkedIn's own notification emails, read in any language.
// The fixtures in fixtures/linkedin/ are invented emails shaped like real ones, read the way the
// Gmail reader reads a message (tools/mc-mail-imap.js: parsePart, textOfPart).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {linkedinKind, linkedinItem, linkedinSenders, linksIn, readLinkedinMail} from '../core/linkedin-mail.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {parsePart, textOfPart, decodeWords} = require('../../tools/mc-mail-imap.js');

// Every text and HTML body of a parsed message, decoded, to find its links in.
function bodiesOf(p, out = []) {
  if (p.parts.length) { for (const x of p.parts) bodiesOf(x, out); return out; }
  if (p.type !== 'text/plain' && p.type !== 'text/html') return out;
  const text = p.cte === 'base64' ? Buffer.from(p.body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64').toString('utf8') : p.body;
  out.push(text);
  return out;
}

function mailOf(name) {
  const raw = fs.readFileSync(path.join(here, 'fixtures', 'linkedin', `${name}.eml`), 'utf8');
  const p = parsePart(raw);
  return {
    from: decodeWords(p.get('from')),
    subject: decodeWords(p.get('subject')),
    date: p.get('date'),
    text: textOfPart(p),
    links: linksIn(...bodiesOf(p)),
  };
}

const COMMENTS = {
  en: 'Great point about onboarding checklists, we use the same idea.',
  de: 'Guter Punkt zu Onboarding-Checklisten, wir nutzen dieselbe Idee.',
  ja: 'オンボーディングのチェックリストについての良い指摘ですね。私たちも同じ考えです。',
  ko: '온보딩 체크리스트에 대한 좋은 지적이네요. 저희도 같은 방식을 씁니다.',
};
const LANGS = ['en', 'de', 'ja', 'ko'];
const SECRETS = ['trk', 'lipi', 'midToken', 'otpToken', 'midSig', 'eid', 'trkEmail', 'example-eid', 'OTP-example', 'AQEexampletoken'];

for (const l of LANGS) {
  test(`comment in ${l}: kind, whole comment, clean feed link`, () => {
    const mail = mailOf(`comment-${l}`);
    assert.equal(linkedinKind(mail), 'comment');
    const item = linkedinItem(mail, 'comment');
    assert.equal(item.kind, 'linkedin');
    assert.equal(item.from, 'Jane Example');
    assert.equal(item.what, COMMENTS[l]);
    assert.equal(item.at, '2026-12-08T08:14:00.000Z');
    const u = new URL(item.link);
    assert.equal(u.origin + u.pathname, 'https://www.linkedin.com/comm/feed/update/urn:li:activity:7000000000000000001');
    assert.deepEqual([...u.searchParams.keys()], ['commentUrn']);
    for (const s of SECRETS) assert.ok(!item.link.includes(s), `link keeps ${s}`);
  });

  test(`message in ${l}: sender and conversation link, no text`, () => {
    const mail = mailOf(`message-${l}`);
    assert.equal(linkedinKind(mail), 'message');
    const item = linkedinItem(mail, 'message');
    assert.deepEqual(item, {kind: 'linkedin', at: '2026-12-08T09:30:00.000Z', from: 'Jane Example', what: '', link: 'https://www.linkedin.com/comm/messaging/thread/2-EXAMPLEthreadid0000==/'});
  });

  test(`invitation in ${l}: count and link`, () => {
    const mail = mailOf(`invitation-${l}`);
    assert.equal(linkedinKind(mail), 'invitation');
    assert.deepEqual(linkedinItem(mail, 'invitation'), {kind: 'linkedin', at: '2026-12-08T07:00:00.000Z', from: 'LinkedIn', what: '3 new LinkedIn invitations', link: 'https://www.linkedin.com/comm/mynetwork/'});
  });

  test(`impressions in ${l}: the weekly number`, () => {
    const mail = mailOf(`impressions-${l}`);
    assert.equal(linkedinKind(mail), 'impressions');
    const item = linkedinItem(mail, 'impressions');
    assert.equal(item.kind, 'linkedin');
    assert.match(item.what, /^1[.,]284 post impressions this week$/);
    assert.equal(item.link, 'https://www.linkedin.com/comm/analytics/post-summary/');
  });
}

test('the four languages give the same kind and the same item apart from the words', () => {
  for (const kind of ['message', 'invitation']) {
    const items = LANGS.map(l => linkedinItem(mailOf(`${kind}-${l}`)));
    for (const it of items) assert.deepEqual(it, items[0]);
  }
  const impressions = LANGS.map(l => linkedinItem(mailOf(`impressions-${l}`)));
  for (const it of impressions) assert.equal(it.link, impressions[0].link);
});

test('a mention is a mention, with the whole quoted comment', () => {
  const mail = mailOf('mention-en');
  assert.equal(linkedinKind(mail), 'mention');
  const item = linkedinItem(mail);
  assert.equal(item.from, 'Sam Sample');
  assert.equal(item.what, 'Alex Example has written about this, worth a look.');
  for (const s of SECRETS) assert.ok(!item.link.includes(s));
});

test('a digest of unread messages is a new-message item with the count', () => {
  const mail = mailOf('new-message-en');
  assert.equal(linkedinKind(mail), 'new-message');
  assert.deepEqual(linkedinItem(mail), {kind: 'linkedin', at: '2026-12-08T11:00:00.000Z', from: 'LinkedIn', what: '2 new LinkedIn messages', link: 'https://www.linkedin.com/comm/messaging/'});
});

test('Premium advertising, job alerts, "just posted", reactions, hiring, newsletters, profile views and unknown templates are left out', () => {
  for (const name of ['premium-ad-en', 'job-alert-en', 'just-posted-en', 'reacted-en', 'hiring-en', 'newsletter-en', 'profile-views-en', 'unknown-template-en']) {
    const mail = mailOf(name);
    assert.equal(linkedinKind(mail), 'left-out', name);
    assert.equal(linkedinItem(mail), null, name);
  }
});

test('a mail from another domain is null, also a look-alike one', () => {
  for (const name of ['other-domain-en', 'lookalike-domain-en']) {
    const mail = mailOf(name);
    assert.equal(linkedinKind(mail), null, name);
    assert.equal(linkedinItem(mail), null, name);
    assert.equal(readLinkedinMail(mail), null, name);
  }
});

test('the kind never comes from the words: a comment-sounding subject with no template is left out, and words are ignored with a template', () => {
  const links = ['https://www.linkedin.com/comm/feed/update/urn:li:activity:1?commentUrn=x&trk=eml-email_member_message_v2-hero-0-view'];
  const sounding = {from: 'LinkedIn <messages-noreply@linkedin.com>', subject: 'Someone commented on your post', text: '"hello"', links: []};
  assert.equal(linkedinKind(sounding), 'left-out');
  assert.equal(linkedinKind({...sounding, subject: 'Anything at all', links}), 'message');
});

test('a long comment is cut to 600 characters', () => {
  const mail = mailOf('comment-en');
  mail.text = `Jane Example commented on your post.\n\n“${'x'.repeat(900)}”`;
  assert.equal(linkedinItem(mail, 'comment').what.length, 600);
});

test('the link of a comment email is kept without any tracking token even when only the plain trk is given', () => {
  const mail = {from: 'Jane Example via LinkedIn <messages-noreply@linkedin.com>', subject: 's', text: 'Jane\n\n"Hi there"',
    links: ['https://www.linkedin.com/comm/feed/update/urn:li:activity:5?commentUrn=urn%3Ali%3Acomment%3A%281%2C2%29&trk=eml-email_notification_single_commented_on_your_update_01-hero-0&midToken=SECRET&otpToken=SECRET2']};
  const item = linkedinItem(mail);
  assert.equal(item.what, 'Hi there');
  assert.ok(!/SECRET|trk|midToken|otpToken|lipi/.test(item.link));
});

test('linkedinSenders lists the eight sender addresses', () => {
  assert.equal(linkedinSenders.length, 8);
  assert.ok(linkedinSenders.includes('messages-noreply@linkedin.com'));
  assert.ok(linkedinSenders.every(a => a.endsWith('@linkedin.com')));
});

test('a comment email that also quotes the post below the comment keeps only the comment', () => {
  const mail = mailOf('comment-de');
  mail.text = 'Hallo Alex,\n\nJane Example hat deinen Beitrag kommentiert.\n\n„Erster Satz. Zweiter Satz.“\n\nDein Beitrag: „Ein Auszug aus dem Beitrag.“';
  assert.equal(linkedinItem(mail, 'comment').what, 'Erster Satz. Zweiter Satz.');
});

test('a bare LinkedIn display name falls back to a name line, not the greeting', () => {
  const mail = {from: 'LinkedIn <messages-noreply@linkedin.com>', subject: 's', text: 'Hi Alex,\n\nJane Example\n\n"Hi"',
    links: ['https://www.linkedin.com/comm/feed/update/urn:li:activity:5?trk=eml-email_notification_single_commented_on_your_update_01-hero-0']};
  assert.equal(linkedinItem(mail).from, 'Jane Example');
});
