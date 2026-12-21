import assert from 'node:assert/strict';
import {wordTable} from '../core/brief-words.mjs';

export const ERROR_WORDS=['could not be written','checks','refused','repair item'];
const literal=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const prohibited=Object.entries(wordTable).filter(([key])=>/^(failure|without-ai)\./.test(key))
 .flatMap(([key,row])=>Object.values(row).map(phrase=>[key,new RegExp(phrase.split(/\{\w+\}/).map(literal).join('[^\\r\\n]+?'),'u')]));

export function assertNoErrorSentence(text,what='the brief'){
 const said=String(text??'');
 for(const [key,pattern] of prohibited)assert.doesNotMatch(said,pattern,what+' carries '+key+': '+said);
 for(const words of ERROR_WORDS)assert.ok(!said.toLowerCase().includes(words),what+' says "'+words+'": '+said);
}
