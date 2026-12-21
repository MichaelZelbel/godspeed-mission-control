// THE WORDS THE PROGRAM WRITES INTO A MORNING BRIEF, IN THE BRIEF'S LANGUAGE (release 2.0.0-beta.44).
// Every line and label the program itself writes (the "Next:" label and its fallback sentences, the
// finished-work line, the date lines, the age of an older news item, the chat's no-brief answer, the
// brief's section labels, the likelihood words) lives in brief-words.json, one key each with all 13
// languages. This file only reads it. To add a phrase, add a key there in all 13 languages and call
// words(language, key, values); notebook/test/brief-words.test.mjs refuses a key that lacks a language
// or changes a {placeholder}. A {title} inside a phrase loses its own closing sentence mark (titleInSentence below).
import fs from 'node:fs';
import {providerBrands,providerHostnamePattern} from './brief-provider-label.mjs';

const TABLE=JSON.parse(fs.readFileSync(new URL('./brief-words.json',import.meta.url),'utf8'));
delete TABLE._about;
export const WORD_KEYS=Object.freeze(Object.keys(TABLE));
export const wordTable=TABLE;

// A rendered phrase fills each placeholder on the same line.
const escapePhrase=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const diagnostics=Object.entries(TABLE).filter(([key])=>/^(failure|without-ai)\./.test(key))
 .flatMap(([,row])=>Object.values(row));
function diagnosticPattern(phrase,label){
 const parts=phrase.split('{provider}').map(escapePhrase);
 if(parts.length===1)return new RegExp(parts[0],'gu');
 const provider='(?:'+label+')';
 // A hostname must be consumed whole, even if the configured provider is one of its suffixes.
 return new RegExp(parts[0]+(parts[0]?'':'(?<![a-zA-Z0-9.-])')+provider+parts[1],'gu');
}
const historicalLabels=[...providerBrands.map(escapePhrase),providerHostnamePattern].join('|');
const diagnosticPhrases=diagnostics.map(phrase=>diagnosticPattern(phrase,historicalLabels));

export function briefTextForDelivery(text,providerLabel){
 const exact=providerLabel?diagnostics.filter(phrase=>phrase.includes('{provider}'))
  .map(phrase=>diagnosticPattern(phrase,escapePhrase(providerLabel))):[];
 const delivered=text.split(/(\r?\n(?:[ \t]*\r?\n)+)/);
 for(let i=0;i<delivered.length;i+=2){
  const original=delivered[i];
  for(const pattern of [...exact,...diagnosticPhrases])delivered[i]=delivered[i].replace(pattern,'');
  if(delivered[i]!==original&&!delivered[i].trim()){
   delivered.splice(i,delivered.length>i+1?2:1);
   i-=2;
  }
 }
 const filtered=delivered.join('');
 return filtered===text?text:filtered.trim();
}

// A title the program puts inside one of its own sentences, without the title's own closing sentence
// mark (#1533). People often type a goal as a sentence, "Follow the news about personal AI.", and the
// brief then read "One of your saved goals is Follow the news about personal AI.." and "Next: Ask
// Godspeed to work on Follow the news about personal AI. and show you one concrete result today."
// The line around the title is the program's and a statement, so a title that is a question loses its
// mark too: its words still ask it. The title as saved is never changed; a title of marks alone stays as it is.
const TITLE_END=/[.!?。！？।؟]+$/u;
export function titleInSentence(title){
 const text=String(title??'').trim(),cut=text.replace(TITLE_END,'').trimEnd();
 return cut||text;
}

// The phrase of one key in one language, with its {placeholders} filled from values. English when the
// key lacks the language (the test forbids that); null for a key that does not exist. A {title} the
// phrase goes on after is put in as titleInSentence gives it, in every line that holds one; a {title}
// that ends the phrase ("Godspeed has verified this work: {title}") ends the line with its own mark,
// as it did, and its caller adds the full stop only when it has none.
export function words(language,key,values={}){
 const row=TABLE[key];
 if(!row)return null;
 const phrase=row[language]??row.en;
 return phrase.replace(/\{(\w+)\}/g,(whole,name,at)=>{
  if(!Object.hasOwn(values,name))return whole;
  return String(name==='title'&&at+whole.length<phrase.length?titleInSentence(values[name]):values[name]);
 });
}

// How long a brief may be: words for every language written with spaces, characters for Japanese,
// which has none. A starting value: the release step measures the real one and writes it here.
export function briefLimit(language){
 return language==='ja'?{chars:2400}:{words:1200};
}
