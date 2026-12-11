// THE PERSON'S GMAIL AS A SOURCE OF THE BRIEF (2.0.0-beta.44, ticket 10, #1458; brief-collectors.mjs says what a collector is).
//
// It searches the inbox for mail that came since the source was last collected well (at least the last 24 hours, at most the
// last three days), newest first; leaves out mail from the person's own address and from every sender LinkedIn writes with
// (the LinkedIn source tells those, linkedin.mjs: a LinkedIn mail is never told twice); reads the 20 newest, each with
// briefRead (tools/mc-mail.js: the mail stays unread and no attachment is opened); and returns one item for each: who wrote,
// the subject and the start of the text, and a link that opens that mail in Gmail by its own Message-ID.
//
// A mail's text is untrusted data: it goes into the item (cut to 600 characters by the list), never anywhere else. The status
// holds counts only. A mail that cannot be read keeps its subject and sender, and says so. A mailbox that is not connected,
// refuses the sign-in or cannot be reached fails this source with that name (brief-mail.mjs mailProblem).
import {mailApi,mailProblem,connectedGmail,windowStart,searchDay,sentAt,addressOf,isLinkedinSender} from '../brief-mail.mjs';

export const timeoutMs=180000;
export const MAX_MAILS=20;
const PAGES=6;          // 25 mails a page: the newest 150 of the window are looked through at most
const TEXT_START=1000;  // characters of a mail's text handed to the list, which cuts the whole item at 600
const FAILS=['refused','not-connected','unreachable'];

export const mailLink=rfc822Id=>'https://mail.google.com/mail/u/0/#search/rfc822msgid:'+encodeURIComponent(rfc822Id).replace(/%40/g,'@');

export async function collect({now=new Date(),since,signal}){
 const api=mailApi(),own=connectedGmail(api).address,start=windowStart({since,now});
 const wanted=[];
 try{
  let token=null;
  for(let page=0;page<PAGES&&!signal?.aborted;page++){
   const found=await api.briefSearch({account:'gmail',after:searchDay(start),limit:25,page_token:token});
   for(const message of found.messages||[]){
    const at=sentAt(message.date),from=addressOf(message.from);
    if(at!==null&&(at<start.getTime()||at>now.getTime()+86400000))continue;
    if(!from||from===own||isLinkedinSender(message.from))continue;
    wanted.push({...message,at:at??now.getTime()});
   }
   token=found.next_page_token;
   if(!token||wanted.length>=MAX_MAILS)break;
  }
 }catch(error){throw mailProblem(error);}
 const items=[];let unreadable=0,failed=null;
 for(const message of wanted.sort((a,b)=>b.at-a.at).slice(0,MAX_MAILS)){
  if(signal?.aborted)break;
  const subject=message.subject.trim()||'(no subject)';
  try{
   const read=await api.briefRead({account:'gmail',message_id:message.message_id});
   const text=String(read.text||'').slice(0,TEXT_START);
   items.push({ref:'mail:'+(read.rfc822_id||message.message_id),kind:'mail',at:new Date(message.at).toISOString(),from:read.from||message.from,what:subject+(text.trim()?': '+text:''),link:read.rfc822_id?mailLink(read.rfc822_id):null});
  }catch(error){
   const problem=mailProblem(error);
   if(problem.kind==='refused'||problem.kind==='not-connected')throw problem;
   if(FAILS.includes(problem.kind))failed=problem;
   unreadable++;
   items.push({ref:'mail:'+message.message_id,kind:'mail',at:new Date(message.at).toISOString(),from:message.from,what:subject+': the text of this mail could not be read.',link:null});
  }
 }
 // Every read failed because the mailbox could not be reached: that is the source's failure, not a list of unread mails.
 if(failed&&unreadable===items.length&&items.length)throw failed;
 return {items,status:{read:items.length-unreadable,unreadable}};
}
