import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {atomic} from './records/store.mjs';

// WHAT THE BRIEF LEARNED ABOUT ITS AI (#1617). The morning brief uses the AI saved in Settings first
// (provider.json), the daily connection check asks Hermes' own AI; when they differ, a brief that had to do
// without its AI would tell nobody. So the brief keeps, in this machine's state, the cause it met when only the
// person can fix it (a refused key or sign-in, no credit) and which AI it was; the connection check asks the
// person from that record, once (core/connection-check.mjs, aiProbe), and a later brief whose AI answered
// clears it. No call is made for this, and nothing is said in the brief itself.
export const BRIEF_AI_FILE='brief-ai.json';
export const BRIEF_AI_CAUSES=['refused','no-credit'];
const file=state=>path.join(state,BRIEF_AI_FILE);
const readJson=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));}catch{return null;}};

// The notebook's own AI as Settings saved it, or null.
export function savedNotebookAI(state){
 const saved=readJson(path.join(state,'provider.json'));
 return saved?.url&&saved?.key&&saved?.model?saved:null;
}
// Which settings the record belongs to: a new key, address or model in Settings makes it stale.
const fingerprint=saved=>saved?createHash('sha256').update([saved.url,saved.model,saved.key].join('\n')).digest('hex').slice(0,16):null;

export function recordBriefAI(state,{cause,day}){
 if(!BRIEF_AI_CAUSES.includes(cause))return;
 const saved=savedNotebookAI(state);
 atomic(file(state),JSON.stringify({cause,ai:saved?'notebook':'assistant',fingerprint:fingerprint(saved),day,at:new Date().toISOString()},null,2)+'\n');
}
export function clearBriefAI(state){try{fs.rmSync(file(state),{force:true});}catch{}}
// The record while it still describes the AI the brief would use now, else null.
export function readBriefAI(state){
 const record=readJson(file(state));
 if(!record||!BRIEF_AI_CAUSES.includes(record.cause))return null;
 if(record.ai==='notebook'&&record.fingerprint!==fingerprint(savedNotebookAI(state)))return null;
 return record;
}
