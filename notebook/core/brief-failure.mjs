// A BRIEF THAT FAILS, OR DOES NOT ARRIVE, SAYS SO (release 2.0.0-beta.44, ticket 17, #1465).
//
// Until this release a brief that could not be written ended the routine with one English sentence on
// stderr and exit 1. Hermes sent a job failure only to the computer (--failure-deliver local), so the
// person heard nothing, and when the AI was out of credit there was no AI to explain it either. A brief
// Telegram refused was written into Hermes's jobs.json, which nobody reads.
//
// Now:
//   failureKind(error)        what went wrong, read from the error's status, cause and words
//   failureSentence(kind)     the one sentence that says so, with its one fix, in the brief's language
//                             (brief-words.json, keys failure.<kind>); no AI writes it
//   recordFailedBrief(...)    keeps that sentence as the day's brief (brief-sent.mjs, failed: true), so
//                             the dashboard shows it at the top and the chat tells it once
//   checkDelivery(...)        the "Brief delivery check" routine: when Hermes recorded that the day's
//                             brief was not delivered, it sends it again, once at least 10 minutes and
//                             once at least 30 minutes after the run, never a third time, never after
//                             Telegram confirmed it
//
// Nothing here calls an AI, and no sentence carries the error's own words: a provider's answer can hold
// an address with a key in it.
import fs from 'node:fs';
import path from 'node:path';
import {words} from './brief-words.mjs';
import {saveSentBrief,sentBrief,updateSentBrief,isDay} from './brief-sent.mjs';
import {readStatus,briefSources,collectedOn} from './brief-items.mjs';
import {briefLanguage} from './brief-language.mjs';
import {BRIEF_SCRIPT,BRIEF_DELIVERY_MINUTES,isManagedBriefScript,preferredBriefScript,readNotebookRoutines} from './notebook-routines.mjs';
import {dayOf} from './trackers.mjs';

export const FAILURE_KINDS=Object.freeze(['ai-credit','ai-key','ai-unreachable','timeout','no-sources','failed']);
const NAMES_PROVIDER=new Set(['ai-credit','ai-key','ai-unreachable']);

const CREDIT=/insufficient[ _-]?(?:credits?|quota|funds|balance)|\bno credits?\b|out of credits?|credit balance|quota|billing|payment required|\b402\b/i;
const KEY=/\b40[13]\b|unauthori[sz]ed|forbidden|invalid[ _-]?api[ _-]?key|incorrect api key|authentication|api key (?:is )?(?:missing|invalid|not valid)/i;
const TIMEOUT=/TimeoutError|ETIMEDOUT|\btimed? ?out\b|did not finish within|exceeded (?:five|ten|\d+) minutes|took too long|did not answer within/i;
const NETWORK=/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|fetch failed|could not be reached|stopped answering|socket hang up|\b50[0-9]\b|service unavailable|bad gateway|connection refused/i;

// Every message an error carries, its causes' too, as one text to read (never to show).
function textOf(error){
 const parts=[];
 for(let e=error,depth=0;e!=null&&depth<5;e=e?.cause,depth++){
  if(typeof e==='string'){parts.push(e);break;}
  parts.push(String(e?.message??''),String(e?.code??''),String(e?.name??''));
 }
 return parts.join('\n');
}

// What went wrong, one of FAILURE_KINDS. The status first (402 no credit, 401 and 403 a refused key,
// 5xx no answer), then the cause the AI's boundary set (ai-outcome.mjs), then the words. nothingRead:
// none of the brief's sources could be read today, the kind when the error itself says nothing more.
export function failureKind(error,{nothingRead=false}={}){
 const status=Number(error?.aiStatus??error?.status);
 if(status===402)return 'ai-credit';
 if(status===401||status===403)return 'ai-key';
 if(status>=500&&status<600)return 'ai-unreachable';
 const cause=error?.aiCause,text=textOf(error);
 if(cause==='no-credit')return 'ai-credit';
 if(cause==='refused')return 'ai-key';
 if(cause==='stalled')return 'timeout';
 if(cause==='unavailable'||cause==='busy')return TIMEOUT.test(text)?'timeout':'ai-unreachable';
 if(CREDIT.test(text))return 'ai-credit';
 if(KEY.test(text))return 'ai-key';
 if(TIMEOUT.test(text))return 'timeout';
 if(NETWORK.test(text))return 'ai-unreachable';
 return nothingRead?'no-sources':'failed';
}

// The one sentence for a kind, in the language given. provider: the AI service's name, said where the
// sentence names it; without one the sentence says "your AI".
export function failureSentence(kind,language='en',{provider=null}={}){
 const known=FAILURE_KINDS.includes(kind)?kind:'failed';
 if(NAMES_PROVIDER.has(known))return provider?words(language,'failure.'+known,{provider}):words(language,'failure.'+known+'-unnamed');
 return words(language,'failure.'+known);
}

// THE AI'S NAME, as the person knows it: from the address connected in Settings (.godspeed/provider.json),
// else from the assistant's own settings (Hermes config.yaml, model.provider). Only a host name or a
// known service name, never a path or a key. null when neither says.
const BRANDS={'openrouter.ai':'OpenRouter','api.openai.com':'OpenAI','api.anthropic.com':'Anthropic','generativelanguage.googleapis.com':'Google AI Studio',
 'api.mistral.ai':'Mistral','api.groq.com':'Groq','api.deepseek.com':'DeepSeek','api.together.xyz':'Together AI','api.x.ai':'xAI','api.fireworks.ai':'Fireworks',
 'inference-api.nousresearch.com':'Nous Portal'};
const SERVICES={openrouter:'OpenRouter',openai:'OpenAI','openai-codex':'OpenAI',anthropic:'Anthropic',gemini:'Google AI Studio',google:'Google AI Studio',mistral:'Mistral',
 groq:'Groq',deepseek:'DeepSeek',together:'Together AI',xai:'xAI',nous:'Nous Portal',fireworks:'Fireworks',copilot:'GitHub Copilot'};
const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,''));}catch{return null;}};
export function providerOfUrl(url){
 let host;try{host=new URL(String(url||'').trim()).hostname.toLowerCase();}catch{return null;}
 if(!host)return null;
 for(const [known,name] of Object.entries(BRANDS))if(host===known||host.endsWith('.'+known))return name;
 return /^[a-z0-9.-]{1,80}$/.test(host)?host:null;
}
export function providerOfHermes(home){
 if(!home)return null;
 let text;try{text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');}catch{return null;}
 const block=/^model:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(text)?.[1]||'';
 const name=/^[ \t]+provider:[ \t]*["']?([A-Za-z0-9_.-]+)/m.exec(block)?.[1]?.toLowerCase();
 return name&&Object.hasOwn(SERVICES,name)?SERVICES[name]:null;
}
export function providerLabel(root,env=process.env){
 const saved=readJson(path.join(root,'.godspeed','provider.json'));
 if(saved?.url&&saved?.key&&saved?.model)return providerOfUrl(saved.url);
 const descriptor=readJson(env.GODSPEED_ASSISTANT_CONFIG||path.join(root,'.godspeed','assistant.json'));
 return providerOfHermes(descriptor?.home||env.HERMES_HOME);
}

// Whether every source the brief reads from outside (mail, calendars, feeds, searches) failed today
// and at least one was tried: then "none of its sources could be read" is what went wrong.
export function nothingReadToday(store,today,zone){
 let sources;try{sources=briefSources(store).filter(s=>s.enabled!==false&&!['watch','observed-state'].includes(s.kind));}catch{return false;}
 const status=readStatus(store.root),tried=sources.map(s=>status[s.id]).filter(entry=>collectedOn(entry,today,zone));
 return tried.length>0&&tried.length===sources.length&&tried.every(entry=>entry.ok===false);
}

const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';

// Keeps the failure as the day's brief and returns {kind, text, day}. A day that already holds a written
// brief keeps it: only a failed day is written over. kind: given, or read from the error.
export function recordFailedBrief({store,error=null,kind=null,now=new Date(),env=process.env}){
 const zone=zoneOf(store),day=dayOf(now,zone),language=briefLanguage(store);
 const found=FAILURE_KINDS.includes(kind)?kind:failureKind(error,{nothingRead:nothingReadToday(store,day,zone)});
 const text=failureSentence(found,language,{provider:providerLabel(store.root,env)});
 const existing=sentBrief(store.root,day);
 if(existing&&!existing.failed)return {kind:found,text:existing.text,day,kept:true};
 // The same failure again (a second run, a catch-up) keeps the day as it is: the chat told it, the delivery check counted its tries.
 if(existing?.failed&&existing.text===text)return {kind:found,text,day,kept:false};
 // Another failure the same day changes the sentence and its kind only: the delivery check's tries, and
 // that the chat told it, stay with the day, so a day is never sent more than twice again.
 const {delivery_failed,not_delivered,resends,chat_shown_at}=existing?.failed?existing:{};
 saveSentBrief(store.root,{day,text,created_at:now.toISOString(),delivery:'notebook',failed:true,failure:{kind:found},delivery_failed,not_delivered,resends,chat_shown_at});
 return {kind:found,text,day,kept:false};
}

// THE BRIEF DELIVERY CHECK.
//
// Hermes's record of a run (cron/jobs.py, _record_run_outcome, v1.0.0): last_run_at, and last_status
// "ok", "error", "delivery_failed" (the send failed; last_delivery_error holds why, sanitised) or
// "delivery_queued" (handed to the gateway, settled later to "ok" or "delivery_failed"; a send that
// timed out or whose sender died is settled as failed). Only "delivery_failed" is a brief that did not
// arrive. "ok" is a brief Telegram confirmed: it is never sent again.
export const RESEND_AFTER_MINUTES=Object.freeze([10,30]);
export const WATCH_MINUTES=BRIEF_DELIVERY_MINUTES;
const sameRoot=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a)===path.resolve(b);

// The brief job of this mission control in Hermes's list.
export function briefJob(jobs,root,routines={jobs:[]}){
 const mine=(jobs||[]).filter(j=>j&&j.script===BRIEF_SCRIPT);
 const remembered=new Set(routines.jobs.filter(job=>job.key==='morning-brief').map(job=>job.id));
 const managed=mine.filter(job=>isManagedBriefScript(job,sameRoot(job.workdir,root),remembered.has(job.id)));
 const here=mine.filter(job=>sameRoot(job.workdir,root));
 return preferredBriefScript(managed,routines.briefSenderId)||(here.length===1?here[0]:mine.length===1&&!mine[0].workdir?mine[0]:null);
}

// Where the brief is delivered (Hermes's deliver: "telegram", "telegram:<chat>", or a list), the first
// target that is not this computer; null when it is delivered only here.
export function deliveryTarget(job){
 const raw=job?.deliver,parts=(Array.isArray(raw)?raw:String(raw??'').split(',')).map(p=>String(p).trim()).filter(Boolean);
 return parts.find(p=>!['local','origin','notebook'].includes(p.toLowerCase()))||null;
}

// A send Telegram took whose only problem was the notebook's mark (an older godspeed-cron-provider.py said
// so as its delivery error, "Delivered, but ...") is delivered: on 19 December 2026 the failure sentence
// went out twice for it.
export const deliveryFailed=job=>job?.last_status==='delivery_failed'&&!/^\s*Delivered, but\b/.test(String(job?.last_delivery_error??''));

// One look, every 10 minutes for two hours after the brief. send({target, text}) sends and resolves to
// true when the message went out. Returns what it did: {action, day?, tries?}.
export async function checkDelivery({store,jobs,now=new Date(),send}){
 const job=briefJob(jobs,store.root,readNotebookRoutines(store));
 if(!job)return {action:'no-brief-job'};
 const ran=Date.parse(job.last_run_at||'');
 if(!Number.isFinite(ran))return {action:'not-run'};
 const minutes=(now.getTime()-ran)/60000;
 if(minutes<0||minutes>WATCH_MINUTES)return {action:'outside-window'};
 const day=dayOf(new Date(ran),zoneOf(store));
 if(!isDay(day))return {action:'no-day'};
 let record=sentBrief(store.root,day);
 if(!record)return {action:'nothing-saved',day};
 const tries=Array.isArray(record.resends)?record.resends:[];
 if(tries.some(t=>t.ok))return {action:'delivered',day,tries:tries.length};
 if(!deliveryFailed(job))return {action:['ok','delivery_failed'].includes(job.last_status)?'delivered':'waiting',day,tries:tries.length};
 const target=deliveryTarget(job);
 if(!target)return {action:'no-target',day};
 // The dashboard and the chat say it at once; a resend that goes out takes it back.
 if(!record.not_delivered)record=updateSentBrief(store.root,day,{delivery_failed:now.toISOString(),not_delivered:words(briefLanguage(store),'failure.not-delivered')});
 if(tries.length>=RESEND_AFTER_MINUTES.length)return {action:'gave-up',day,tries:tries.length};
 if(minutes<RESEND_AFTER_MINUTES[tries.length])return {action:'waiting',day,tries:tries.length};
 // The try is written before the send, so a check that dies while sending never sends a third.
 const attempt={at:now.toISOString(),ok:false};
 updateSentBrief(store.root,day,{resends:[...tries,attempt]});
 let ok=false;
 try{ok=(await send({target,text:record.text}))===true;}catch{ok=false;}
 if(ok)updateSentBrief(store.root,day,{resends:[...tries,{...attempt,ok:true}]});
 return {action:ok?'resent':'resend-failed',day,tries:tries.length+1};
}

// The line the dashboard and the chat show for a day: the failure sentence of a failed brief, or the
// not-delivered sentence of a brief no resend got through; null when there is nothing to say.
export function briefNotice(record){
 if(!record)return null;
 if(record.failed)return record.text;
 if(record.not_delivered&&!(record.resends||[]).some(t=>t.ok))return record.not_delivered;
 return null;
}
