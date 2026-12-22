// WHAT A DELIVERED BRIEF MAY NEVER SAY (20 December 2026: "don't throw error messages at me ... do your job"),
// in any language: the words of an error, and the start of any failure sentence (failure.*) or sentence
// about the AI (without-ai.*, retired as an opening on 21 December 2026, #1617) of the words table. The
// failure sentences stay for the dashboard and Settings, Routines, never for the brief or the chat; asking
// the person to fix the AI is the daily connection check's, once.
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
 for(const [key,row] of Object.entries(TABLE))if(/^(failure|without-ai)\./.test(key))for(const phrase of Object.values(row)){
  const start=phrase.split(/\{[a-z]+\}|:/).map(part=>part.trim()).sort((a,b)=>b.length-a.length)[0];
  if(start.length>=8)assert.ok(!said.includes(start),what+' carries '+key+': '+said);
 }
}
