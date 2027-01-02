// No import of the record store: the meaning worker reads this file too.
import {createHash} from 'node:crypto';

// The owner's past chats with AIs, as search items of their own. A mission
// control keeps every exchange in prompts/archive/<machine>-<yyyy-mm>.jsonl,
// one JSON row per exchange (the question in `text`, the reply in `answer`),
// written by tools/mc-prompt-archive. Each row becomes one item of the type
// below, keyed by the row's own id. The archive files stay the truth: the items
// are derived from them and rebuilt from them, like every other index row.
// They are found only when this type is asked for (types=past_chats); the
// default search never lists them.
export const PAST_CHATS = 'past_chats';
// Their text has a full-text table of its own in the search file, beside the
// one every other kind shares (search.mjs).
export const CHATS_FTS = 'chats_fts';
export const ARCHIVE = 'prompts/archive';
export const PAST_CHAT_PREFIX = 'chat-';
export const isPastChat = uid => typeof uid === 'string' && uid.startsWith(PAST_CHAT_PREFIX);
export const pastChatUid = id => PAST_CHAT_PREFIX + id;
export const archiveFile = relative => /^prompts\/archive\/[^/.][^/]*\.jsonl$/.test(String(relative || ''));
// A pasted log can make one question hundreds of kilobytes long. Words find
// up to this much of the question and of the answer.
const WORD_LIMIT = 256 * 1024;
// Meaning reads the start of the question and the whole answer: what was asked
// and what was recommended, not every line of a pasted log.
export const MEANING_QUESTION = 3000;
const ID = /^[\w-]{1,64}$/;

const oneLine = text => text.replace(/\s+/g, ' ').trim();
const cut = (text, length) => text.length > length ? text.slice(0, length).trimEnd() + '…' : text;
const field = value => typeof value === 'string' ? value : '';
// The full-text tables a search reads: past chats' own only when they are asked for.
export function textTables(types) {
  if (!types?.length || !types.includes(PAST_CHATS)) return ['docs_fts'];
  return types.every(type => type === PAST_CHATS) ? [CHATS_FTS] : ['docs_fts', CHATS_FTS];
}
// Rows that are not the owner's own chats stay out: the memory benchmark's
// questions, and a row with neither a question nor an answer.
export const benchmark = project => /memory-bench/i.test(field(project));

// One archive row as a search item, or null when it is not one.
export function chatOf(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !ID.test(row.id)) return null;
  if (benchmark(row.project)) return null;
  const question = field(row.text).slice(0, WORD_LIMIT), answer = field(row.answer).slice(0, WORD_LIMIT);
  if (!question.trim() && !answer.trim()) return null;
  const at = field(row.at).slice(0, 19), date = /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : '';
  // Only the start is looked at: a question can be a pasted log.
  const start = cut(oneLine(question.slice(0, 400)) || oneLine(answer.slice(0, 400)), 80), title = date ? date + ': ' + start : start;
  const body = answer ? question + '\n\n' + answer : question;
  const chat = {uid: pastChatUid(row.id), id: row.id, title, body, at, machine: field(row.machine), tool: field(row.tool), project: field(row.project), question_length: question.length, preview: cut(oneLine((answer || question).slice(0, 2000)), 240)};
  const digest = createHash('sha256');
  for (const part of [chat.title, chat.at, chat.machine, chat.tool, chat.project]) digest.update(part).update('\0');
  chat.digest = digest.update(chat.body).digest('hex');
  return chat;
}

// The rows of one archive file, by uid. A damaged line is skipped; the rest of
// the file is still read. A generator, so a background reader can pause
// between parts of a large file (it yields after about a megabyte of lines).
// `skip` says of a row that it is to be forgotten (forgotten-chats.mjs).
export function* chatsOf(text, into = new Map(), skip = () => false) {
  let since = 0;
  // A file saved with a byte order mark keeps its first row.
  for (const line of String(text).replace(/^\uFEFF/, '').split('\n')) {
    since += line.length;
    if (since > 1024 * 1024) { since = 0; yield; }
    if (!line.trim()) continue;
    let row; try { row = JSON.parse(line); } catch { continue; }
    if (skip(row)) continue;
    const chat = chatOf(row);
    // The same id twice in one file: the later line is the newer one.
    if (chat) { into.delete(chat.uid); into.set(chat.uid, chat); }
  }
  return into;
}

// What the meaning index embeds for a past chat: the start of the question and
// the whole answer. `body` is the indexed text, `questionLength` how much of it
// is the question.
export function meaningText(body, questionLength) {
  const text = String(body || ''), length = Number(questionLength);
  if (!Number.isInteger(length) || length <= MEANING_QUESTION || length > text.length) return text;
  return text.slice(0, MEANING_QUESTION) + '…' + text.slice(length);
}
