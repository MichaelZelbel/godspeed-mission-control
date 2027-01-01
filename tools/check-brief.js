#!/usr/bin/env node
// tools/check-brief.js  (installed as mc-check-brief)
//
// Refuse a morning brief that sends the reader to a file instead of handing
// them the thing, that repeats what an earlier brief already told them, or
// that hands them a text to post without quotes a judge could find.
//
//   mc-check-brief <file>                a brief about to be written or sent ("-" = stdin)
//   mc-check-brief <file> --history DIR  the folder of earlier briefs (default: the file's
//                                        own folder when its name starts with a date, else brief/)
//
// Exit 1 and say exactly what to change when the text breaks one of the rules
// below. Exit 0, silent, when the brief is something a person on a phone can
// act on and has not read before.
//
// WHY. A brief that says "open skills/morning-brief/x.md and paste the text"
// reads fine on the computer where the file lives, and is a dead errand on a
// phone, in a chat app, or six months later on a machine the file never
// reached. The promise "no paths, the text rides inside the brief" was made
// in prose many times and broke every time, because prose is remembered by
// sessions and a script is not. This is the script.
//
// WHAT IT REFUSES:
//   path       anything that looks like a file location: lead/drafts/x.md,
//              /home/you/godspeed/..., C:\Users\you\godspeed\...  A "Sources:" line is the one
//              exemption: provenance is allowed to name its file, because nobody
//              is asked to open it.
//   no link    "read it", "open the draft", "skim the thread" with no https
//              address anywhere in the same brief. An instruction to read
//              something must carry the something.
//   repeat     a link, or a line to post, that a brief from the last 45 days
//              already carried (the dated files in brief/). The same story told
//              twice wastes the one minute the brief has.
//   old name   the product's former three-letter name (h-u-b), used for your mission control.
//   unquoted   a text to post or send ("send this as is", "post it") with no
//              quoted line: mc-judge-brief finds the lines it judges by their
//              quotes, so a text without them would reach you unjudged.
//   deadline   a line that talks about a still-open deadline or target anywhere but in
//              mc-due's own lines or under a Deadlines heading. mc-due today decides
//              what is said about those and on which morning (Chapter 30).
//
// WHY THE LAST ONE (2026-09-30). In the practice run for targets, the brief was told in
// its recipe, in plain words, that the deadline lines are the only place it speaks about
// a reminder. It still wrote "the fence is a week overdue" beside the helper's calm weekly line,
// carried over from an earlier brief: a target missed costs nothing and is never overdue,
// and a line in the prose every morning undoes the helper's once-a-week rhythm. Prose did
// not hold three runs in a row, so the check does. Only things still open are matched, so a
// brief may still say that yesterday you filed the tax return.
//
// WHY THE LAST THREE (2026-09-24). The author's own morning brief repeated the
// same two stories on two mornings, offered three LinkedIn lines his own AI
// called confusing the moment he asked, and called his system by its former
// name, after about ten fixes written as rules in prose. Rules in a recipe are
// one of forty things a writer juggles; a script reads every brief.
//
// Links are stripped before matching paths, because a link is the fix, not the
// fault. The script never rewrites anything; it refuses, and the writer
// (usually your assistant, running the brief recipe) fixes the text.
'use strict';
const fs = require('fs');
const path = require('path');

const URL_RE = /https?:\/\/\S+/g;
const PATHISH = [
  /\b[\w.@-]+(?:\/[\w.@-]+)+\.[a-zA-Z0-9]{1,6}\b/,            // lead/drafts/x.md
  /(?<![\w/])\/(?:home|Users|var|etc|root|srv|opt|tmp)\/\S+/, // /home/you/...
  /\b[A-Za-z]:[\\/][\w\\/.~-]+/,                              // C:\Users\you\... C:/Users/you/...
];
const READ_THIS = /\b(read|open|skim)\s+(it|the\s+(draft|script|piece|post|page|file|thread|link))\b/i;
// Never across a line break: with straight quotes, two short quotes in different paragraphs were
// paired and the prose between them taken for a line to post (found 2026-09-24).
const QUOTED = /["\u201c]([^"\u201c\u201d\n]{25,}?)["\u201d]/g;
const READY = /\b(?:as is|as-is|ready to send|ready to post|post (?:it|this|one|a line)|paste (?:it|this)|send (?:him|her|them|this)|copy (?:it|this))\b/i;
// The former name as it was used for the product: "your", "my" or "the" before the word. A
// coworking one, or somebody else's product that ends in the word, is not ours.
const FORMER = /\b(?:your|my|the)\s+[Hh][Uu][Bb]\b/gi;
const DATED = /^(\d{4}-\d{2}-\d{2})/;
// mc-due's own lines: its tag in capitals, then the thing (PLENTY OF TIME fills its column, so one
// space can be all there is). And its overload message.
const DUE_LINE = /^\s*(?:RUNNING OUT|SOON|ON THE WAY|PLENTY OF TIME|NOT YET|AIMING FOR|TARGET TODAY|WHEN YOU CAN|DONE|CALLED OFF|TICKED OFF)\s+\S/;
const DUE_OVERLOAD = /things run out of time this week|Pick the two you will really do|I could not check your chats for all of them|^\s*-\s.*\(last day \d{4}-\d{2}-\d{2}(?:[,;].*)?\)\s*$/;
const STOPWORDS = new Set(('the and for you your with from that this have what when will would like done ' +
  'day days need needs one our his her its are was not but all can get got out own new old now due ' +
  'jan feb mar apr may jun jul aug sep oct nov dec').split(' '));
const HISTORY_DAYS = 45;

function linksOf(text) { return text.match(URL_RE) || []; }
function identity(u) {
  u = u.replace(/[.,;)]+$/, '');
  try {
    const x = new URL(u);
    const q = [...x.searchParams.entries()].filter(([k]) => !/^utm_/i.test(k) && !/^(fbclid|gclid)$/i.test(k)).sort();
    return x.hostname.replace(/^www\./, '').toLowerCase() + x.pathname.replace(/\/+$/, '') +
      (q.length ? '?' + new URLSearchParams(q).toString() : '');
  } catch (e) { return u; }
}
function postLines(text) {
  const out = [];
  for (const m of text.matchAll(QUOTED)) if (m[1].trim().split(/\s+/).length >= 5) out.push(m[1].trim());
  return out;
}
function words(s) {
  return new Set(String(s).toLowerCase().replace(/[^a-z0-9\u00e4\u00f6\u00fc\u00df ]+/g, ' ').split(/\s+/).filter(w => w.length > 3));
}
function similar(a, b) {
  const wa = words(a), wb = words(b);
  if (!wa.size || !wb.size) return false;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / (wa.size + wb.size - both) >= 0.7;
}
function items(text) {
  return text.split(/\n\s*\n/).filter(p => /^\s*\d\.\s/.test(p));
}

// Every earlier brief in `dir` from the HISTORY_DAYS before `day`, oldest first.
function history(dir, day) {
  if (!dir || !fs.existsSync(dir)) return [];
  const start = new Date(Date.parse(day) - HISTORY_DAYS * 86400000).toISOString().slice(0, 10);
  return fs.readdirSync(dir).map(n => [n, (n.match(DATED) || [])[1]])
    .filter(([n, d]) => d && d < day && d >= start && /\.(md|txt)$/.test(n)).sort()
    .map(([n, d]) => ({ date: d, text: fs.readFileSync(path.join(dir, n), 'utf8') }));
}

// The one line mc-observed-state adds at the end of a brief carries the same link every
// morning on purpose (Observed State's credit), so it is never a repeat, in either direction.
const WORLD_LINE = /^The observed state of the world:/;
function withoutWorldLine(text) {
  return String(text).split('\n').filter(l => !WORLD_LINE.test(l.trim())).join('\n');
}

function repeats(text, earlier) {
  const faults = [];
  const seen = new Map();
  text = withoutWorldLine(text);
  for (const h of earlier) for (const u of linksOf(withoutWorldLine(h.text))) seen.set(identity(u), h.date);
  for (const u of linksOf(text)) {
    const d = seen.get(identity(u));
    if (d) {
      faults.push('REFUSED: the brief of ' + d + ' already carried this link:\n    ' + u.replace(/[.,;)]+$/, '') +
        '\n    Leave the story out, or tell what is new about it with a new source.');
    }
  }
  const old = [];
  for (const h of earlier) for (const l of postLines(h.text)) old.push([h.date, l]);
  for (const l of postLines(text)) {
    const hit = old.find(([, o]) => similar(l, o));
    if (hit) {
      faults.push('REFUSED: the brief of ' + hit[0] + ' already offered this line to post:\n    "' + l +
        '"\n    A line you did not post the first time is not better the second. Write a new one or none.');
    }
  }
  return faults;
}

function formerName(text) {
  const faults = [];
  text.split('\n').forEach((line, i) => {
    const bare = line.replace(URL_RE, '');
    for (const m of bare.matchAll(FORMER)) {
      faults.push('REFUSED, line ' + (i + 1) + ': "' + m[0] + '" was the former name of your mission control:\n    ' +
        line.trim() + '\n    Call it Mission Control.');
      return;
    }
  });
  return faults;
}

function unquoted(text) {
  return items(text).filter(p => READY.test(p.replace(URL_RE, '')) && !postLines(p).length).map(p =>
    'REFUSED: this item hands over a text to post or send without quotes:\n    ' + p.trim().split('\n')[0] +
    '\n    Put every text to post, comment or send in double quotes, each option on its own line,\n' +
    '    so mc-judge-brief can find and judge it.');
}

// ONE STORY PER SUBJECT, AND A SUBJECT YOU KEEP HEARING ABOUT RESTS (2026-09-25, the same rule as the
// author's server, scripts/briefing/note.py subject_errors). His brief of that morning carried two
// stories about the same new AI assistant, the second one making an argument the two days before had
// already made, with every link new. The subject of a story is the named things it is about.
const SUBJECT_STOP = new Set(('The A An And But So Since Your You My I It In On At For That This These Those AI Worth ' +
  'Meanwhile Also Today Yesterday Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March ' +
  'April May June July August September October November December Mission Control Two Three One Both If When What ' +
  'Why How Its Their Not Nothing Everything Here There Only New Now Personal Good Big News Read Open').split(' '));
const BIG_NAMES = new Set(('Meta Google Apple Microsoft Amazon OpenAI Anthropic xAI Nvidia SAP Claude LinkedIn GitHub ' +
  'Hacker Verge TechCrunch Ars Technica Wired Reuters Bloomberg').split(' '));
function subjects(para) {
  // The first sentence, where the news is: the rest says why it matters and names the reader's own context.
  const body = para.replace(URL_RE, ' ').split(/\s+/).join(' ').trim();
  const first = body.split(/(?<=[.!?])\s+(?=[A-Z"“])/)[0];
  const out = new Set();
  for (const m of first.matchAll(/\b([A-Z][A-Za-z0-9]+(?:\.[0-9]+)?)(?:['’]s)?\b/g)) {
    if (!SUBJECT_STOP.has(m[1]) && m[1].length > 2) out.add(m[1]);
  }
  return out;
}
function sameSubject(a, b) {
  const shared = [...a].filter(x => b.has(x));
  return shared.length >= 2 || shared.some(x => !BIG_NAMES.has(x));
}
function newsUnits(text) {
  const out = [];
  for (const p of text.split(/\n\s*\n/)) {
    if (/^\s*\d\.\s/.test(p)) continue;
    let cur = [], seenLink = false;
    const flush = () => { if (cur.length && linksOf(cur.join('\n')).length) out.push(cur.join('\n')); cur = []; seenLink = false; };
    for (const line of p.split('\n')) {
      if (/^\s*https?:\/\/\S+\s*$/.test(line)) { cur.push(line); seenLink = true; continue; }
      if (seenLink) flush();
      cur.push(line);
    }
    flush();
  }
  return out;
}
function subjectFaults(text, earlier, day) {
  const faults = [], seen = [];
  const since = new Date(Date.parse(day) - 4 * 86400000).toISOString().slice(0, 10);
  const recent = earlier.filter(h => h.date >= since && h.date < day).map(h => [h.date, newsUnits(h.text).map(subjects)]);
  for (const u of newsUnits(text)) {
    const mine = subjects(u);
    if (!mine.size) continue;
    const link = linksOf(u)[0].replace(/[.,;)]+$/, '');
    const twin = seen.find(s => sameSubject(mine, s));
    const told = recent.filter(([, subs]) => subs.some(s => sameSubject(mine, s))).map(([d]) => d);
    if (twin) {
      faults.push('REFUSED: a second story on the same subject in one brief:\n    ' + link +
        '\n    Keep the stronger of the two; one story per subject.');
    } else if (told.length >= 2) {
      faults.push('REFUSED: this subject was in the news of the briefs of ' + told.join(' and ') + ':\n    ' + link +
        '\n    Let it rest today; a subject heard three mornings running is not news.');
    }
    seen.push(mine);
  }
  return faults;
}

// The opening says what today is; it never counts or previews the items, and a paragraph never points
// at another by number or place (2026-09-25). A check may cut an item or a story after the brief is
// written, and "two small things today" or "the page in item 1" is then wrong.
const PREVIEW = /\b(?:(?:one|two|three|four|a single|a few|several|no)\s+(?:small\s+|quick\s+|big\s+|short\s+|live\s+)?(?:things?|decisions?|items?|asks?|tasks?|moves?)|decisions? for you|short list|your list|on your plate|to do today|only you)\b/i;
const POINTER = /\b(?:in item \d|item \d\b|items? (?:one|two|three)\b|(?:page|link|post|item)s? (?:above|below)|see (?:above|below)|(?:the )?(?:one|item) above)/i;
function shapeFaults(text) {
  const faults = [];
  const paras = text.split(/\n\s*\n/).filter(p => p.trim());
  if (paras.length && !/^\s*\d\.\s/.test(paras[0]) && !/^#/.test(paras[0].trim())) {
    const m = paras[0].replace(URL_RE, ' ').match(PREVIEW);
    if (m) faults.push('REFUSED: the opening counts or previews the items ("' + m[0] + '").\n    Say what today is; ' +
      'let the items speak for themselves.');
  }
  for (const p of paras) {
    const m = p.replace(URL_RE, ' ').match(POINTER);
    if (m) faults.push('REFUSED: a paragraph points at another one ("' + m[0] + '").\n    Give its own link, or say it in place.');
  }
  return faults;
}

// The mission control a brief belongs to: the nearest folder above it with an AGENTS.md and one of
// the folders every mission control has, which is how mc-due itself finds one (tools/due.js,
// looksLikeGodspeed). Until 30 October 2026 it looked for a due/ folder, and a mission control
// installed after that date has none: its reminders are pages in its notebook, so the rule below
// would have gone quiet on every new install.
// None (a brief checked from stdin, far from any) means this check has nothing to read.
const MARKS = ['notebook', 'profile', 'rules', 'observations'];
function missionControlOf(start) {
  let d = path.resolve(start || '.');
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(d, 'AGENTS.md')) && MARKS.some(n => fs.existsSync(path.join(d, n)))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}
// The titles of what is still open, asked of mc-due itself (it sits next to this file), so
// "open" means exactly what it means everywhere else: no moment on the notebook's timeline
// closed it. Asking the program, rather than reading its records, is what keeps this check true
// however the reminders are kept.
// Asked for the brief's own day, and "open" includes what has not opened yet: neither is for the
// prose to bring up.
function openTitles(root, day) {
  const due = path.join(__dirname, 'due.js');
  if (!root || !fs.existsSync(due)) return [];
  const env = Object.assign({}, process.env, day ? { GODSPEED_TODAY: day } : {});
  const r = require('child_process').spawnSync(process.execPath, [due, '--godspeed', root, 'state', '--json'], { encoding: 'utf8', env });
  try { return JSON.parse(r.stdout).filter(x => x.state !== 'closed' && x.state !== 'dropped').map(x => x.title); } catch (e) { return []; }
}
function keywords(s) {
  return [...new Set(String(s).toLowerCase().replace(/[^a-z0-9\u00e0-\u024f]+/g, ' ').split(/\s+/)
    .filter(w => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w)))];
}
// A line names a title when it carries at least half of the title's words and at least two of them,
// or one of its words of four letters or more AND talks about timing. The second half is what a
// brief actually writes: "the fence: pick a new target date or drop it" names the fence once (found
// in the practice run for targets, where the two-word rule let exactly that line through). Timing
// words are what make it a mention of the thing's day rather than of a fence in general.
const TIMING = /\b(?:target|deadline|overdue|late|due|aimed|unanswered|drop|dropped|new date|as soon as|last day|days left|days ago|tomorrow|still open|remains open|is open)\b/i;
function names(line, title) {
  const tw = keywords(title);
  if (!tw.length) return false;
  const lw = new Set(keywords(line));
  const hits = tw.filter(w => lw.has(w));
  if (hits.length >= 2 && hits.length * 2 >= tw.length) return true;
  if (tw.length === 1 && hits.length === 1 && tw[0].length >= 5) return true;
  return hits.some(w => w.length >= 4) && TIMING.test(line);
}
function deadlineFaults(text, root, day) {
  const titles = openTitles(root, day);
  if (!titles.length) return [];
  const faults = [];
  let underDeadlines = false;
  text.split('\n').forEach((line, i) => {
    const h = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) { underDeadlines = /deadline/i.test(h[1]); return; }
    if (underDeadlines || DUE_LINE.test(line) || DUE_OVERLOAD.test(line)) return;
    if (line.trim().replace(/^\*+/, '').toLowerCase().startsWith('sources:')) return;
    const t = titles.find(x => names(line, x));
    if (t) {
      faults.push('REFUSED, line ' + (i + 1) + ': this talks about "' + t + '" outside the deadline lines:\n' +
        '    ' + line.trim() + '\n' +
        '    Only mc-due today says what to mention about a deadline or a target, and on which\n' +
        '    morning. Take this mention out; the Deadlines section carries what is due today.');
    }
  });
  return faults;
}

function check(text, earlier, day, root) {
  const faults = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const bare = line.replace(URL_RE, '');
    if (bare.trim().replace(/^\*+/, '').toLowerCase().startsWith('sources:')) return;
    for (const re of PATHISH) {
      const m = bare.match(re);
      if (m) {
        faults.push(
          'REFUSED, line ' + (i + 1) + ': this sends the reader to a file on a machine:\n' +
          '    ' + line.trim() + '\n' +
          '    Put the full text to act on inside the brief itself. Where a file must\n' +
          '    exist, publish it and carry the address. A path is not something a phone\n' +
          '    can open.');
        return;
      }
    }
  });
  if (READ_THIS.test(text) && !/https?:\/\/\S+/.test(text)) {
    faults.push(
      'REFUSED: the brief says "' + text.match(READ_THIS)[0] + '" and carries nothing to ' +
      'read.\n    An instruction to read something must carry the thing or a link to it.');
  }
  return faults.concat(repeats(text, earlier || []), formerName(text), unquoted(text),
    subjectFaults(text, earlier || [], day || new Date().toISOString().slice(0, 10)), shapeFaults(text),
    deadlineFaults(text, root, day));
}

const USAGE =
  'mc-check-brief - is this morning brief something a person on a phone can act on?\n' +
  '  mc-check-brief <file>                a brief about to be written or sent ("-" reads it from stdin)\n' +
  '  mc-check-brief <file> --history DIR  the folder of earlier briefs (default: the file\'s own folder\n' +
  '                                       when its name starts with a date, else brief/)\n' +
  'Silent with exit 0 when the brief passes; exit 1 and what to change when it does not.\n';

function main(argv) {
  const args = argv.slice(2);
  // Until 9 October 2026 --help was read as the name of the brief, and the answer was "no such file".
  if (args.includes('--help') || args.includes('-h')) { process.stdout.write(USAGE); return 0; }
  const hi = args.indexOf('--history');
  let dir = null;
  if (hi >= 0) { dir = args[hi + 1]; args.splice(hi, 2); }
  const arg = args[0];
  if (!arg) {
    process.stderr.write('usage: mc-check-brief <file> [--history DIR]   ("-" reads stdin)\n');
    return 2;
  }
  const text = arg === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(arg, 'utf8');
  const named = arg === '-' ? null : (path.basename(arg).match(DATED) || [])[1];
  const day = named || new Date().toISOString().slice(0, 10);
  if (!dir) dir = named ? path.dirname(arg) : 'brief';
  const faults = check(text, history(dir, day), day, missionControlOf(arg === '-' ? process.cwd() : path.dirname(arg)));
  if (!faults.length) return 0;
  process.stdout.write(faults.join('\n\n') + '\n');
  return 1;
}

if (require.main === module) process.exit(main(process.argv));
module.exports = { check, history, postLines, identity, similar, items, linksOf, subjects, subjectFaults, shapeFaults, names, deadlineFaults };
