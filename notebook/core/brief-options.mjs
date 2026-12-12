// THE OPTIONS OF A MORNING BRIEF, ANSWERED FROM GODSPEED'S OWN RECORD (2.0.0-beta.44, issue #1455).
//
// The new brief ends its main items with numbered options. The person answers with one tap or one
// number. Two obvious ways to make that work are wrong: Hermes can write each delivered brief into
// the chat AI's conversation (cron.mirror_delivery), and handing the chat AI the whole brief to
// resolve "2" does the same. A brief that quotes mail would then sit in the AI's conversation as if the
// person had written it, where a sentence in a stranger's mail is read as the person's instruction.
//
// So the options are saved here, apart from the brief, and an answer is matched here: the chat AI
// gets only the chosen option in Godspeed's own words, never the brief and never a collected item's
// text. The answer itself is a record of Godspeed's (brief_answers), so the next brief and every
// device know what was chosen.
//
// This module stands alone on purpose. The step that writes the brief calls saveOptions with what the
// renderer produced; the chat, the Telegram add-on and the notebook call matchAnswer and recordAnswer.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {words as brief_words, wordTable} from './brief-words.mjs';

export const FOLDER = 'brief-options';
export const KEEP_DAYS = 30;
export const BUTTON_MAX = 40;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

// The words the person sees and types, per language of the brief: the 13 brief languages, all read from
// the words table (brief-words.json, keys options.*), so no language is missing.
//   hint     the one short message the buttons come with
//   option   the words that name an option when it is typed ("option 2"; "opción 2", "オプション2")
//   choose   the message the chat AI gets; which is "this morning's brief" or "yesterday's brief"
const wordsOf = language => ({
  hint: brief_words(language, 'options.hint'),
  // English is understood in every language too: a person may type "option 2" whatever the brief's language.
  option: [...new Set([...brief_words(language, 'options.typed-word').split('|'), ...brief_words('en', 'options.typed-word').split('|')])],
  thisMorning: brief_words(language, 'options.this-morning'), yesterday: brief_words(language, 'options.yesterday'),
  choose: (n, which, text) => brief_words(language, 'options.choose', {n, which, text})
});
export const WORDS = Object.freeze(Object.fromEntries(Object.keys(wordTable['options.hint']).map(language => [language, Object.freeze(wordsOf(language))])));
const wordsFor = language => WORDS[language] || WORDS.en;

const folderOf = root => path.join(root, '.godspeed', FOLDER);
const plain = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const normal = text => plain(String(text ?? '').normalize('NFKC'));
// The day of a moment in a time zone, as 2026-12-10; the machine's own zone when none is given.
export const dayIn = (now, zone) => new Intl.DateTimeFormat('en-CA', {year: 'numeric', month: '2-digit', day: '2-digit', ...(zone ? {timeZone: zone} : {})}).format(now);
const shiftDay = (day, days) => new Date(Date.parse(day + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

// The text of a keyboard button: "2: Reply to Anna", at most BUTTON_MAX characters, cut between words.
export function buttonText(n, text) {
  const head = n + ': ', words = plain(text).split(' ').filter(Boolean);
  let out = '';
  for (const word of words) {
    const next = out ? out + ' ' + word : word;
    if ((head + next).length > BUTTON_MAX) break;
    out = next;
  }
  // A first word longer than the room is cut, so a button is never empty.
  if (!out && words[0]) out = [...words[0]].slice(0, BUTTON_MAX - head.length).join('');
  return head + out;
}

function writePrivate(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const temporary = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
  try { fs.renameSync(temporary, file); } catch (error) { try { fs.rmSync(temporary, {force: true}); } catch {} throw error; }
}

// Saves a brief's options in <root>/.godspeed/brief-options/<day>.json (this computer only).
// `options` is the renderer's result: [{n, main, headline, text}], the numbers running through the
// whole brief so that one number names one option. Files older than 30 days are deleted.
export function saveOptions(root, {day, language, options}, {now = new Date()} = {}) {
  if (!root) throw Error('Say which mission control folder.');
  if (!DAY.test(String(day))) throw Error('A brief\'s options need the brief\'s day, like 2026-12-10.');
  if (!Array.isArray(options) || !options.length) throw Error('A brief\'s options need at least one option.');
  const seen = new Set();
  const clean = options.map(option => {
    const n = Number(option?.n);
    if (!Number.isInteger(n) || n < 1 || seen.has(n)) throw Error('Each option needs its own whole number n, from 1.');
    seen.add(n);
    const text = plain(option.text);
    if (!text) throw Error('Option ' + n + ' has no text.');
    return {n, main: option.main ?? null, headline: plain(option.headline), text, button: buttonText(n, text)};
  });
  const language_ = Object.hasOwn(WORDS, language) ? language : 'en';
  const saved = {day, language: language_, created_at: now.toISOString(), sent_at: null, hint: wordsFor(language_).hint, options: clean};
  const folder = folderOf(root);
  writePrivate(path.join(folder, day + '.json'), saved);
  // A brief nobody can still answer is not kept.
  const oldest = shiftDay(dayIn(now), -KEEP_DAYS);
  for (const name of fs.readdirSync(folder)) {
    const match = FILE.exec(name);
    if (match && match[1] < oldest) { try { fs.rmSync(path.join(folder, name), {force: true}); } catch {} }
  }
  return saved;
}

export function readOptions(root, day) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(folderOf(root), day + '.json'), 'utf8'));
    return saved && typeof saved === 'object' && Array.isArray(saved.options) ? saved : null;
  } catch { return null; }
}

// The newest brief's options, or null. An unreadable newest file is null, never an older brief: it may
// be the one that replaced the others.
export function newestOptions(root) {
  let names = [];
  try { names = fs.readdirSync(folderOf(root)).filter(name => FILE.test(name)).sort(); } catch { return null; }
  return names.length ? readOptions(root, FILE.exec(names.at(-1))[1]) : null;
}

// Digits typed in Arabic-Indic, Persian or Devanagari script are the same numbers.
const latinDigits = text => text.replace(/[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F]/g, c => String([0x660, 0x6F0, 0x966].map(start => c.codePointAt(0) - start).find(d => d >= 0 && d < 10)));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whether a message is an answer to the newest brief's options: only a number of one of them (2, 2.,
// (2), #2, a full-width ２, "option 2" in the brief's language) or a keyboard button's exact text.
// The brief must be today's or yesterday's. Anything else is null and the message goes on unchanged.
// Returns {day, option, via, words}; `words` is the message the chat AI gets instead.
export function matchAnswer(text, {root, now = new Date(), zone, anyDay = false} = {}) {
  const brief = root ? newestOptions(root) : null;
  if (!brief || !DAY.test(String(brief.day))) return null;
  const today = dayIn(now, zone);
  // anyDay: a cheap first look that needs no time zone; the real match still checks the day.
  if (!anyDay && brief.day !== today && brief.day !== shiftDay(today, -1)) return null;
  const message = normal(text);
  if (!message || message.length > 80) return null;
  const language = Object.hasOwn(WORDS, brief.language) ? brief.language : 'en';
  const words = wordsFor(language);
  let found = brief.options.find(option => normal(option.button || buttonText(option.n, option.text)) === message), via = 'button';
  if (!found) {
    via = 'number';
    const typed = new RegExp('^(?:#|\\()?(\\d{1,2})[.)]?$|^(?:' + words.option.map(escape).join('|') + ')\\s*#?\\s*(\\d{1,2})[.!]?$', 'i').exec(latinDigits(message));
    const n = typed ? Number(typed[1] ?? typed[2]) : null;
    found = n === null ? null : brief.options.find(option => option.n === n);
  }
  if (!found) return null;
  const which = anyDay || brief.day === today ? words.thisMorning : words.yesterday;
  const said = plain(found.text), ended = /[.!?]$/.test(said) ? said : said + '.';
  return {day: brief.day, option: found.n, via, words: words.choose(found.n, which, ended)};
}

// Writes the answer as a record of Godspeed's (brief_answers), which syncs like the others. A later
// answer for the same main item replaces the earlier one; the record keeps what it replaced.
// headline and option_text are the brief's own words from the saved options, never a source's text.
export function recordAnswer(store, {day, option, via}, {now = new Date()} = {}) {
  if (!['button', 'number'].includes(via)) throw Error('An answer comes by button or number.');
  const brief = readOptions(store.root, day), chosen = brief?.options.find(item => item.n === option);
  if (!chosen) throw Error('That brief has no option ' + option + '.');
  const id = 'brief-answer-' + day + '-' + String(chosen.main ?? 'option-' + chosen.n).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60);
  return store.withLock(() => {
    const before = store.get('brief_answers', id);
    const answered_at = now.toISOString();
    const replaced = [...(Array.isArray(before?.replaced) ? before.replaced : []), ...(before ? [{option: before.option, answered_at: before.answered_at, via: before.via}] : [])];
    return store.saveUnderLock('brief_answers', {id, day, option: chosen.n, main: chosen.main ?? null, headline: chosen.headline, option_text: chosen.text, answered_at, via, replaced});
  });
}
