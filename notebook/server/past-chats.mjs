// PAST CHATS (2.0.14, #1780): the page on which a person looks at the chats Godspeed saved and has one forgotten.
//
// Nothing is decided here. What a chat left, and what goes, is notebook/core/forget-chat.mjs, and everything that
// reads all the saved chats runs as a program of its own, tools/forget-chat.js (mc-forget): with a large notebook that
// takes seconds, and in here it would hold up every other page.
//
//   GET  /api/past-chats?q=<words>&limit=20  -> {data:[{chat, guessed?, first, last, day, computers, app, app_name, messages, starts, found}], more}
//   GET  /api/past-chats/status              -> {data:[{id, at, days, tools, apps, computers:[{computer, state, why?}]}]}
//   POST /api/past-chats/preview {chat}      -> what goes, what the person can choose, and what stays
//   POST /api/past-chats/forget {preview, also:[id], yes}
//     -> {done:true, ...}, or {later:true, ...} when the yes is saved and the rest goes with the next hourly run
//
// WHO MAY. Forgetting is for good, so it takes more than a visit that is signed in: a request which a page of this
// notebook sent, with a preview that was shown, the exact choice and a yes. A key for the media or for an assistant, a
// form, another site and a link in an address never get that far.
//
// What is asked and answered here holds the person's words. None of it goes into the log, nor behind a command, where
// every other program on the computer can read it.
import {fileURLToPath} from 'node:url';
import {runChild} from '../core/child-process.mjs';
import {appName,status} from '../core/forget-chat.mjs';
import {PAST_CHATS} from '../core/index/past-chats.mjs';

const TOOL=fileURLToPath(new URL('../../tools/forget-chat.js',import.meta.url));
// A look may be given up. What removes gets the time it needs, because it also waits for its turn.
const LIMITS={find:60000,preview:120000,forget:600000,means:8000};
const MOST=500;
const SAYS={
 find:'Your saved chats could not be read. Try again in a moment.',
 preview:'Godspeed could not find out what this chat left behind. Nothing was removed. Try again in a moment.',
 forget:'This did not work, and nothing was removed. Try again in a moment.',
 busy:'Mission Control is busy with something else. Nothing was removed. Try again in a minute.',
 slow:'This took too long, so it was stopped. Nothing was removed. Try again in a few minutes, when your computer has less to do.',
};
const fail=(status,message,code)=>{throw Object.assign(new Error(message),{status,...(code?{code}:{})});};
const named=chat=>({...chat,app_name:appName(chat.app)});

export class PastChats{
 constructor({store,index,tool=TOOL,limits={},log=console.error}){Object.assign(this,{store,index,tool,log,limits:{...LIMITS,...limits}});}

 // Why this request is not one from a page of the notebook itself, or null. Origin is sent with every POST a browser
 // makes; Sec-Fetch-Site is missing only where the address is neither https nor this computer.
 refused(req,{removes=false}={}){
  const site=req.headers['sec-fetch-site'];
  if(site&&site!=='same-origin')return 'Open this page in your notebook.';
  if(!removes)return null;
  let from=null;try{from=new URL(req.headers.origin).host;}catch{}
  return from&&from===req.headers.host?null:'A chat is forgotten on the page Past chats in your notebook, or by asking your assistant.';
 }

 async run(what,input,signal){
  let result;
  try{
   result=await runChild(process.execPath,[this.tool,what,'--json','--stdin','--godspeed',this.store.root],{cwd:this.store.root,env:process.env,input:JSON.stringify(input),timeoutMs:this.limits[what],maxBytes:32*1024*1024,signal});
  }catch(error){
   if(error.code==='ABORTED')throw error;
   this.log('Godspeed Mission Control: mc-forget '+what+' did not finish: '+error.code);
   fail(error.code==='TIMEOUT'?504:500,error.code==='TIMEOUT'?SAYS.slow:SAYS[what]);
  }
  let said=null;try{said=JSON.parse(result.stdout);}catch{}
  if(result.code===0&&said&&!said.error)return said;
  const {code='NO_ANSWER',message=''}=said?.error||{};
  // These say their own sentence (core/forget-chat.mjs).
  if(code==='CHANGED')fail(409,message,code);
  if(code==='YES'||code==='UNKNOWN')fail(400,message,code);
  if(code==='BUSY'||code==='WRITER_BUSY')fail(503,SAYS.busy,'BUSY');
  this.log('Godspeed Mission Control: mc-forget '+what+' failed: '+code+' '+String(message).replace(/["'`\u201C][^]*["'`\u201D]/g,'"..."').slice(0,200));
  fail(500,SAYS[what]);
 }

 // The saved messages that mean the same as the words. Without search by meaning, or when it is slow, the words decide.
 async means(words,signal){
  if(!words.trim())return [];
  const late=new AbortController(),timer=setTimeout(()=>late.abort(),this.limits.means);
  try{
   const {rows,mode}=await this.index.searchHybrid(words,{types:[PAST_CHATS],limit:20,signal:AbortSignal.any([late.signal,...(signal?[signal]:[])])});
   return mode==='words and meaning'?rows.map(r=>r.id):[];
  }catch{return [];}finally{clearTimeout(timer);}
 }
 async find({words='',limit=20,signal}={}){
  const most=Math.min(Math.max(Math.floor(Number(limit))||20,1),MOST),asked=String(words).slice(0,500);
  const chats=await this.run('find',{words:asked,limit:most+1,means:await this.means(asked,signal)},signal);
  return {data:chats.slice(0,most).map(named),more:chats.length>most&&most<MOST};
 }
 async preview({chat},signal){
  if(typeof chat!=='string'||!chat||chat.length>500)fail(400,'Choose a chat first.');
  const seen=await this.run('preview',{chat},signal);return {...seen,chat:named(seen.chat)};
 }
 status(){return {data:status({root:this.store.root}).map(({by:_,...r})=>({...r,apps:r.tools.map(appName)}))};}

 // Goes on when the page is closed: what was begun after a yes is finished.
 async forget({preview,also,yes}){
  if(typeof preview!=='string'||!preview||typeof yes!=='string'||!Array.isArray(also)||!also.every(id=>typeof id==='string'))fail(400,'Nothing was removed. Look at the chat again, and press the button there.');
  let done;
  try{done=await this.run('forget',{preview,also,yes});}
  catch(error){
   // Once the request is on the list it is carried out, here or by the hourly run, whatever went wrong since.
   const asked=this.status().data.find(r=>r.id===preview.split('.')[1]);
   if(!asked)throw error;
   done={later:true,id:asked.id,computers:asked.computers};
  }
  // The running notebook hears of both by itself. This is for the page that comes next.
  try{this.store.scan();}catch{}
  void this.index.refreshPastChats?.()?.catch?.(()=>{});
  return done;
 }

 // Every address under /api/past-chats. `signedIn`: whether this visit is the owner's own.
 async route(req,res,url,{signedIn,send,body}){
  const route=url.pathname,action=req.method+' '+(route.slice('/api/past-chats'.length)||'/'),removes=action==='POST /forget';
  if(!signedIn)return send(res,403,{error:'Sign in as the owner to see your past chats.'});
  const refused=this.refused(req,{removes});if(refused)return send(res,403,{error:refused});
  if(action==='GET /status')return send(res,200,this.status());
  if(removes)return send(res,200,await this.forget(JSON.parse(await body(req,256*1024))||{}));
  if(action!=='GET /'&&action!=='POST /preview')return send(res,404,{error:'Unknown operation'});
  // Nobody waits for the answer any more: then it is not worked out either.
  const left=new AbortController(),leave=()=>{if(!res.writableEnded)left.abort();};res.once('close',leave);
  try{return send(res,200,action==='GET /'?await this.find({words:url.searchParams.get('q')||'',limit:url.searchParams.get('limit')||undefined,signal:left.signal}):await this.preview(JSON.parse(await body(req,4096))||{},left.signal));}
  catch(error){if(left.signal.aborted)return;throw error;}
  finally{res.off('close',leave);}
 }
}
