#!/usr/bin/env node
// Keeps the server installer's copy of the city and country table equal to notebook/core/zone-words.json.
//
// server/install.sh is one file that runs by itself (curl | bash) before any notebook file is on the
// machine, so it cannot read the table. Between the BEGIN and END lines of server/install.sh it holds
// a generated copy: the accent folding and a case of every key. This script writes it; the test
// notebook/test/zone-words.test.mjs fails when it differs from the table.
//
//   node notebook/scripts/sync-zone-words.mjs          rewrites the block in server/install.sh
//   node notebook/scripts/sync-zone-words.mjs --check  exits 1 when the block is out of date
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {zoneKey} from '../core/context-setup.mjs';

export const BEGIN = '# BEGIN zone-words (generated from notebook/core/zone-words.json by notebook/scripts/sync-zone-words.mjs; do not edit by hand)';
export const END = '# END zone-words';
const TABLE = new URL('../core/zone-words.json', import.meta.url);
export const INSTALLER = new URL('../../server/install.sh', import.meta.url);

// Every accented Latin letter (Latin-1 Supplement and Latin Extended-A) that folds to plain letters,
// as "from:to" in the case it came in.
export function accentPairs() {
  const pairs = [];
  for (let code = 0xc0; code <= 0x17f; code++) {
    const c = String.fromCharCode(code);
    if (c.toLowerCase() === c.toUpperCase()) continue;
    const base = zoneKey(c.toLowerCase());
    if (!/^[a-z]+$/.test(base) || base === c.toLowerCase()) continue;
    pairs.push(`${c}:${c === c.toLowerCase() ? base : base.toUpperCase()}`);
  }
  pairs.push('ß:s');
  return pairs;
}

export function buildBlock(table = JSON.parse(fs.readFileSync(TABLE, 'utf8'))) {
  const byZone = new Map();
  for (const [key, zone] of Object.entries(table)) {
    if (!/^[a-z][a-z_]*$/.test(key) || !/^[A-Za-z]+(\/[A-Za-z_]+){1,2}$/.test(zone)) throw Error(`zone-words.json: cannot embed ${key} -> ${zone}`);
    if (!byZone.has(zone)) byZone.set(zone, []);
    byZone.get(zone).push(key);
  }
  const lines = [BEGIN,
    '# A word with its accents taken off, in the case it came in: Zürich is Zurich, Brasília is Brasilia.',
    'brief_unaccent() {',
    '  local t="$1" p',
    `  for p in ${accentPairs().map(p => `"${p}"`).join(' ')}; do`,
    '    t="${t//"${p%%:*}"/${p#*:}}"',
    '  done',
    '  printf \'%s\' "$t"',
    '}',
    '# The key a word has in the table: lower case, unaccented, spaces, dots, apostrophes and dashes as one underscore.',
    'brief_fold() {',
    '  local t sep=" ._\'-"',
    '  t="$(brief_unaccent "$1")"',
    '  t="${t,,}"',
    '  t="${t//[$sep]/_}"',
    '  while [[ "$t" == *__* ]]; do t="${t//__/_}"; done',
    '  t="${t#_}"; t="${t%_}"',
    '  printf \'%s\' "$t"',
    '}',
    '# The zone of a folded city or country word, or nothing.',
    'brief_zone_word() {',
    '  case "$1" in'];
  for (const [zone, keys] of [...byZone].sort(([a], [b]) => a < b ? -1 : 1)) {
    keys.sort();
    // Keep each line short enough to read: a few keys per line.
    const rows = [];
    for (let i = 0; i < keys.length; i += 8) rows.push(keys.slice(i, i + 8).join('|'));
    rows.forEach((row, i) => lines.push(`    ${row}${i < rows.length - 1 ? '|\\' : `) printf '%s' '${zone}'; return 0 ;;`}`));
  }
  lines.push('  esac', '  return 1', '}', END);
  return lines.join('\n');
}

export function syncedInstaller(text, block = buildBlock()) {
  const a = text.indexOf(BEGIN), b = text.indexOf(END);
  if (a < 0 || b < a) throw Error('server/install.sh has no zone-words block');
  return text.slice(0, a) + block + text.slice(b + END.length);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const file = fileURLToPath(INSTALLER), text = fs.readFileSync(file, 'utf8'), next = syncedInstaller(text);
  if (process.argv.includes('--check')) { if (next !== text) { console.error('server/install.sh zone-words block is out of date: run node notebook/scripts/sync-zone-words.mjs'); process.exit(1); } }
  else if (next !== text) { fs.writeFileSync(file, next); console.log('server/install.sh zone-words block rewritten'); }
}
