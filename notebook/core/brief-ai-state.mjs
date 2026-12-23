import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {atomic} from './records/store.mjs';

// WHAT THE BRIEF LEARNED ABOUT ITS AI (#1617). The morning brief uses the AI saved in Settings first
// (provider.json), the daily connection check asks Hermes' own AI; when they differ, a brief that had to do
// without its AI would tell nobody. So the brief keeps, in this machine's state, the cause it met when only the
// person can fix it (a refused key or sign-in, no credit) and which AI it was; the connection check asks the
// person from that record, once (core/connection-check.mjs, aiProbe), and a later brief whose AI answered
// replaces it with "worked". No call is made for this, and nothing is said in the brief itself. "Worked" is what lets
// the check close a request, and tell the next failure as new, when it cannot ask the AI itself (provider "auto").
// A record counts only while the AI it was made with is unchanged: a one-way fingerprint of what matters (provider,
// model, address and key, never the key itself) must still fit, and a record about the assistant's AI is dropped
// once Settings has an AI of its own for the brief.
export const BRIEF_AI_FILE='brief-ai.json';
export const BRIEF_AI_CAUSES=['refused','no-credit','worked'];
const file=state=>path.join(state,BRIEF_AI_FILE);
const readJson=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));}catch{return null;}};

// The notebook's own AI as Settings saved it, or null.
export function savedNotebookAI(state){
 const saved=readJson(path.join(state,'provider.json'));
 return saved?.url&&saved?.key&&saved?.model?saved:null;
}
const hash=parts=>createHash('sha256').update(parts.join('\n')).digest('hex').slice(0,16);
const fingerprint=saved=>saved?hash([saved.url,saved.model,saved.key]):null;
// The assistant's AI (Hermes' home, named by assistant.json): its key lines, its sign-in file and the lines of
// config.yaml that choose a provider, model or address.
const readText=f=>{try{return fs.readFileSync(f,'utf8');}catch{return '';}};
function assistantFingerprint(state){
 const descriptor=readJson(process.env.GODSPEED_ASSISTANT_CONFIG||path.join(state,'assistant.json'));
 if(!descriptor?.home)return null;
 const home=path.resolve(descriptor.home),lines=(text,pattern)=>text.split(/\r?\n/).filter(line=>pattern.test(line)).map(line=>line.trim());
 return hash([...lines(readText(path.join(home,'.env')),/API_KEY\s*=/),readText(path.join(home,'auth.json')).replace(/\s+/g,''),
  ...lines(readText(path.join(home,'config.yaml')),/^\s*(?:default|model|provider|base_url|api_key)\s*:/)]);
}

export function recordBriefAI(state,{cause,day}){
 if(!BRIEF_AI_CAUSES.includes(cause))return;
 const saved=savedNotebookAI(state);
 atomic(file(state),JSON.stringify({cause,ai:saved?'notebook':'assistant',fingerprint:saved?fingerprint(saved):assistantFingerprint(state),day,at:new Date().toISOString()},null,2)+'\n');
}
// The record while it still describes the AI the brief would use now, else null.
export function readBriefAI(state){
 const record=readJson(file(state));
 if(!record||!BRIEF_AI_CAUSES.includes(record.cause))return null;
 const saved=savedNotebookAI(state);
 if(record.ai==='notebook')return record.fingerprint===fingerprint(saved)?record:null;
 return !saved&&record.fingerprint===assistantFingerprint(state)?record:null;
}
