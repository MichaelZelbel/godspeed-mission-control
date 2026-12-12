// THE WORDS THE PROGRAM WRITES INTO A MORNING BRIEF, IN THE BRIEF'S LANGUAGE (release 2.0.0-beta.44).
// Every line and label the program itself writes (the "Next:" label and its fallback sentences, the
// finished-work line, the date lines, the age of an older news item, the chat's no-brief answer, the
// brief's section labels, the likelihood words) lives in brief-words.json, one key each with all 13
// languages. This file only reads it. To add a phrase, add a key there in all 13 languages and call
// words(language, key, values); notebook/test/brief-words.test.mjs refuses a key that lacks a language
// or changes a {placeholder}.
import fs from 'node:fs';

const TABLE=JSON.parse(fs.readFileSync(new URL('./brief-words.json',import.meta.url),'utf8'));
delete TABLE._about;
export const WORD_KEYS=Object.freeze(Object.keys(TABLE));
export const wordTable=TABLE;

// The phrase of one key in one language, with its {placeholders} filled from values. English when the
// key lacks the language (the test forbids that); null for a key that does not exist.
export function words(language,key,values={}){
 const row=TABLE[key];
 if(!row)return null;
 const phrase=row[language]??row.en;
 return phrase.replace(/\{(\w+)\}/g,(whole,name)=>Object.hasOwn(values,name)?String(values[name]):whole);
}

// How long a brief may be: words for every language written with spaces, characters for Japanese,
// which has none. A starting value: the release step measures the real one and writes it here.
export function briefLimit(language){
 return language==='ja'?{chars:2400}:{words:1200};
}
