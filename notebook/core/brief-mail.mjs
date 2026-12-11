// THE PERSON'S GMAIL IN THE MORNING BRIEF (2.0.0-beta.44, ticket 10, #1458). What the two collectors that read mail
// (brief-collectors/mail.mjs, brief-collectors/linkedin.mjs) share: the way to the mailbox, what a failure of it is
// called, the two sources a connected Gmail brings, and what a disconnected Gmail takes along.
//
// The mailbox is tools/mc-mail.js (it picks the app-password reader or the Gmail API connection, whichever the person
// connected). Mail is untrusted data: its text only ever goes into the collected-items list (brief-items.mjs), never
// into a log, a synced record or the status file, and nothing here sends, moves, labels, deletes or marks a mail read.
import {createRequire} from 'node:module';
import {underTest} from './disk-keeper.mjs';
import {briefSources,saveBriefSource,removedSources,forgetSource} from './brief-items.mjs';
import {linkedinSenders} from './linkedin-mail.mjs';

// The two sources a person who connected Gmail gets without a step.
export const GMAIL_SOURCES=Object.freeze([
 Object.freeze({id:'gmail',kind:'mail',label:'Gmail'}),
 Object.freeze({id:'linkedin',kind:'linkedin',label:'LinkedIn',account:'gmail'}),
]);
export const MAIL_KINDS=['mail','linkedin'];
export const LINKEDIN_REACH_DAYS=21;
const DAY=86400000;

// THE WAY TO THE MAILBOX: {gmailState(), briefSearch({account,after,limit,page_token}), headerSearch({account,senders,after,refs}),
// briefRead({account,message_id})}, the same four calls tools/mc-mail.js exports. A test puts a stand-in mailbox here
// (useMailApi); under a test with none, there is no mailbox at all, so a test never reaches the real one of the computer.
const injected=[];
export function useMailApi(api){injected.push(api);return ()=>{const at=injected.lastIndexOf(api);if(at>=0)injected.splice(at,1);};}
const NO_MAILBOX={gmailState:()=>({connected:false,kind:'',address:''})};
export function mailApi(){
 if(injected.length)return injected.at(-1);
 if(underTest())return NO_MAILBOX;
 try{return createRequire(import.meta.url)('../../tools/mc-mail.js');}catch{return NO_MAILBOX;}
}

// The failure of a mailbox, named: not-connected, refused (Gmail did not accept the sign-in), unreachable. error.kind is
// what the collection records (scripts/brief-collect.mjs); the sentence carries nothing of any mail.
const SENTENCES={
 'not-connected':'Gmail is not connected on this computer.',
 refused:'Gmail did not accept the sign-in, so the mail could not be read. Connect Gmail again.',
 unreachable:'Gmail could not be reached from this computer.',
};
export function mailProblem(error){
 const kind=String(error?.kind||''),text=String(error?.message||'');
 let named=null;
 if(['not-connected','refused','unreachable'].includes(kind))named=kind;
 else if(kind==='not_configured'||/not connected on this computer/i.test(text))named='not-connected';
 else if(kind==='auth'||error?.reconnect||[401,403].includes(error?.status)||/did not accept the app password|reconnect/i.test(text))named='refused';
 else if(['network','timeout'].includes(kind)||/not reached|answered (429|5\d\d)|could not be reached|did not answer/i.test(text)||['ECONNREFUSED','ENOTFOUND','ETIMEDOUT','ECONNRESET'].includes(error?.code))named='unreachable';
 return named?Object.assign(Error(SENTENCES[named]),{kind:named}):error;
}

// The connected Gmail of this computer, or a not-connected error. Local files only.
export function connectedGmail(api=mailApi()){
 const state=api.gmailState?.()||{connected:false};
 if(!state.connected)throw Object.assign(Error(SENTENCES['not-connected']),{kind:'not-connected'});
 return {address:String(state.address||'').toLowerCase()};
}

// How far back a collection reads: from the last good collection (at least the last 24 hours, at most the last three days).
export function windowStart({since,now}){
 const age=Math.min(3*DAY,Math.max(DAY,now.getTime()-(since instanceof Date&&Number.isFinite(since.getTime())?since.getTime():now.getTime()-DAY)));
 return new Date(now.getTime()-age);
}
// The day a search asks from: the day before the window starts, because a mailbox's "after" is a whole day in its own zone;
// the time of each mail decides.
export const searchDay=start=>new Date(start.getTime()-DAY).toISOString().slice(0,10);
export const sentAt=date=>{const at=Date.parse(date);return Number.isFinite(at)?at:null;};

// The address in a "Name <name@host>" header, lowercase.
export const addressOf=from=>{const m=String(from||'').match(/[^\s<>"',;()]+@[^\s<>"',;()]+/);return m?m[0].toLowerCase():'';};
export const isLinkedinSender=from=>linkedinSenders.includes(addressOf(from));

// How many of LinkedIn's mails the last 21 days hold in a mailbox, by header only (no mail is opened): for setup to say
// when LinkedIn does not write to the connected mailbox.
export async function linkedinReaches(account='gmail',{now=new Date(),api=mailApi()}={}){
 const from=new Date(now.getTime()-LINKEDIN_REACH_DAYS*DAY);
 const found=await api.headerSearch({account,senders:[...linkedinSenders],after:searchDay(from)});
 return found.messages.filter(m=>{const at=sentAt(m.date);return at!==null&&at>=from.getTime()&&at<=now.getTime()+DAY;}).length;
}

// THE SOURCES WITHOUT A STEP. A computer with Gmail connected and no source of the kind gets it, unless the person removed it
// (brief-items.mjs removeBriefSource); a computer without Gmail has what was collected from it deleted, since a person who
// disconnected Gmail (here or by `mc-mail disconnect gmail`) keeps nothing of it. The definitions stay: the record is
// synced, and another computer may have Gmail. A source defined without Gmail names its failure instead: not-connected.
export function prepareMailSources(store,{api=mailApi()}={}){
 let connected=false;
 try{connected=!!api.gmailState?.()?.connected;}catch{}
 if(!connected){
  for(const source of briefSources(store))if(MAIL_KINDS.includes(source.kind))forgetSource(store.root,source.id);
  return {connected,added:[]};
 }
 const has=new Set(briefSources(store).map(s=>s.kind)),removed=new Set(removedSources(store)),added=[];
 for(const source of GMAIL_SOURCES){
  if(has.has(source.kind)||removed.has(source.id))continue;
  saveBriefSource(store,{...source});added.push(source.id);
 }
 return {connected,added};
}
