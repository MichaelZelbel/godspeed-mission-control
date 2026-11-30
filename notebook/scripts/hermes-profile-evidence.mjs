import fs from 'node:fs';
import {GODSPEED_PLUGINS} from '../core/godspeed-plugins.mjs';
import {parseDocument} from '../vendor/yaml/index.mjs';

const [phase, file] = process.argv.slice(2);
const phases = ['before-repair', 'before-speech', 'after-speech', 'after-wiring'];
const publicNames = new Set([...GODSPEED_PLUGINS, 'proof-owner-first', 'proof-owner-second', 'proof-owner-opt-out']);

try {
 if (!phases.includes(phase)) throw Error();
 const doc = parseDocument(fs.readFileSync(file, 'utf8'), {merge: true});
 if (doc.errors.length) throw Error();
 const plugins = doc.toJS()?.plugins;
 const selection = {};
 for (const key of ['enabled', 'disabled']) {
  const names = plugins?.[key];
  if (names === undefined) continue;
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) throw Error();
  // Keep the order and number of selections without disclosing private names.
  selection[key] = names.map(name => publicNames.has(name) ? name : 'redacted');
 }
 console.log('Hermes profile snapshot '+phase+' '+JSON.stringify({plugins: selection}));
} catch {
 // Parser errors can contain profile text. The native scenario checks the private original.
 console.error('Could not project the Hermes profile snapshot.');
 process.exitCode = 1;
}
