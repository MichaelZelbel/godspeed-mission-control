// WHAT A DELIVERED BRIEF MAY NEVER SAY (20 December 2026: "don't throw error messages at me ... do your job"),
// in any language: the words of an error, and the start of any failure sentence of the words table. The
// failure sentences stay for the dashboard and Settings, Routines, never for the brief.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const TABLE=JSON.parse(fs.readFileSync(path.join(here,'..','core','brief-words.json'),'utf8'));
export const ERROR_WORDS=['could not be written','checks','refused','repair item'];

export function assertNoErrorSentence(text,what='the brief'){
 const said=String(text??'');
 for(const words of ERROR_WORDS)assert.ok(!said.toLowerCase().includes(words),what+' says "'+words+'": '+said);
 for(const [key,row] of Object.entries(TABLE))if(key.startsWith('failure.'))for(const phrase of Object.values(row)){
  const start=phrase.split(/[{:]/)[0].trim();
  if(start.length>12)assert.ok(!said.includes(start),what+' carries '+key+': '+said);
 }
}
