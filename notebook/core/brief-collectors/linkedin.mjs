// LINKEDIN AS A SOURCE OF THE BRIEF, FROM LINKEDIN'S OWN EMAILS (2.0.0-beta.44, ticket 10, #1458; linkedin-mail.mjs, ticket 03,
// says which mails are told and how). LinkedIn forbids copying its site and offers no sign-in, but it writes to the member's
// mailbox, so this collector asks the connected Gmail for the mail of LinkedIn's own senders since the source was last collected
// well, reads each with briefRead (the mail stays unread, no link is followed) and keeps what linkedin-mail.mjs makes of it:
// comments, mentions, messages, invitations and the weekly impressions, at most 20 a day. A mail of a template it does not
// know is left out, never guessed, and counted in the status (left_out).
//
// A mail's text is untrusted data and goes only into the item; the status holds counts only.
import {readLinkedinMail,linkedinSenders} from '../linkedin-mail.mjs';
import {mailApi,mailProblem,connectedGmail,windowStart,searchDay,sentAt} from '../brief-mail.mjs';

export const timeoutMs=180000;
export const MAX_LINKEDIN=20;

export async function collect({source,now=new Date(),since,signal}){
 const api=mailApi(),start=windowStart({since,now}),account='gmail';
 connectedGmail(api);
 let found;
 try{found=await api.headerSearch({account,senders:[...linkedinSenders],after:searchDay(start),refs:true});}
 catch(error){throw mailProblem(error);}
 const mails=(found.messages||[]).map(m=>({...m,at:sentAt(m.date)})).filter(m=>m.at===null||(m.at>=start.getTime()&&m.at<=now.getTime()+86400000)).sort((a,b)=>(b.at??0)-(a.at??0));
 const items=[];let leftOut=0,unread=0;
 for(const mail of mails){
  if(signal?.aborted||items.length>=MAX_LINKEDIN)break;
  let read;
  try{read=await api.briefRead({account,message_id:mail.ref||mail.message_id});}
  catch(error){
   const problem=mailProblem(error);
   if(['refused','not-connected'].includes(problem.kind))throw problem;
   unread++;continue;
  }
  const told=readLinkedinMail({from:read.from||mail.sender,subject:read.subject||mail.subject,text:read.text,links:read.links,date:read.date||mail.date});
  if(!told||!told.item){leftOut++;continue;}
  // A message from a person carries no text of LinkedIn's (its mail has none), so it says that one came.
  items.push({...told.item,ref:'linkedin:'+mail.message_id,what:told.kind==='message'?(told.item.what||'Sent you a message on LinkedIn.'):told.item.what});
 }
 return {items,status:{left_out:leftOut,unreadable:unread}};
}
