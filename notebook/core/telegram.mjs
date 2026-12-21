import fs from 'node:fs';
import path from 'node:path';
import {atomic,hash} from './records/store.mjs';
import {habitProgressPng,habitProgressText} from './habit-progress-image.mjs';
import {stampReply,saveReached} from './waiting-steps.mjs';
import {sentBrief} from './brief-sent.mjs';
import {briefLanguage} from './brief-language.mjs';
import {providerLabel} from './brief-failure.mjs';
import {words,briefTextForDelivery} from './brief-words.mjs';
const isDefiniteRejection=(response,data)=>
  (response.status>=400&&response.status<500)||(data?.ok===false&&Number(data.error_code)>=400&&Number(data.error_code)<500);
export class Telegram {
  constructor({store,domains,token,owner,origin='https://api.telegram.org',transport=fetch,loginLink,renderProgress=habitProgressPng}){this.store=store;this.domains=domains;this.token=token;this.owner=String(owner);this.origin=origin;this.transport=transport;this.loginLink=loginLink;this.renderProgress=renderProgress;this.file=path.join(store.state,'telegram-offset.json');this.running=false;}
  async replyWithProgress(reply,result,locale='en'){
    const habits=[result?.habit,...(result?.operation_results||[]).map(value=>value?.habit)].filter(h=>h?.progress?.version===1);
    const habit=habits.at(-1);let bytes;
    if(habit)try{bytes=await this.renderProgress(habit,{locale});}catch{}
    const text=String(reply),parts=[];for(let start=0;start<text.length;start+=4000)parts.push(text.slice(start,start+4000));if(!parts.length)parts.push('');
    const sendText=async()=>{let sent,sentParts=0;for(const part of parts)try{sent=await this.call('sendMessage',{chat_id:this.owner,text:part});sentParts++;}catch(error){if(sentParts&&error.code==='TELEGRAM_REJECTED')error.code='TELEGRAM_PARTIAL_REJECTION';throw error;}return sent;};
    if(!bytes)return {...await sendText(),dispatched:text};
    // One picture is the reply, with its text as the caption. Long answers keep their text reply.
    let message;if(text.length>1024)message=await sendText();
    const form=new FormData();form.set('chat_id',this.owner);form.set('caption',text.length<=1024?text:habitProgressText(habit,{locale}).split('\n').slice(0,4).join('\n'));
    form.set('photo',new Blob([bytes],{type:'image/png'}),'habit-progress.png');
    // An ambiguous network failure is not followed by a second send. A definite API rejection
    // means no photo was delivered, so the already-saved answer can safely fall back to text.
    const response=await this.transport(this.origin+'/bot'+this.token+'/sendPhoto',{method:'POST',body:form,signal:AbortSignal.timeout(35000)});
    let data;try{data=await response.json();}catch(error){if(isDefiniteRejection(response))return message?{...message,dispatched:text}:{...await this.call('sendMessage',{chat_id:this.owner,text}),dispatched:text};throw error;}
    if(response.ok&&data.ok)return {...data.result,dispatched:text};
    if(isDefiniteRejection(response,data))return message?{...message,dispatched:text}:{...await this.call('sendMessage',{chat_id:this.owner,text}),dispatched:text};
    throw Error('Telegram picture delivery is uncertain');
  }
  // A message carrying a link goes without a preview: Telegram's servers fetch
  // a previewed link first, and a one-time sign-in link was used up by them
  // before the owner could tap it (until 6 October 2026).
  async call(method,input){
    if(method==='sendMessage'&&/https?:\/\//i.test(String(input.text||'')))input={...input,link_preview_options:{is_disabled:true}};
    const response=await this.transport(this.origin+'/bot'+this.token+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(35000)});
    let data;try{data=await response.json();}catch(error){if(isDefiniteRejection(response))throw Object.assign(new Error('Candidate Telegram request was rejected'),{code:'TELEGRAM_REJECTED'});throw error;}
    if(response.ok&&data.ok)return data.result;
    const error=new Error('Candidate Telegram request failed');
    if(isDefiniteRejection(response,data))error.code='TELEGRAM_REJECTED';
    throw error;
  }
  async failureNotice(id,text){
    const receiptId=id+'-failure-notice';
    if(this.store.get('command_receipts',receiptId))return;
    // Record the send before contacting Telegram. An uncertain send is never replayed.
    await this.store.saveAsync('command_receipts',{id:receiptId,source:'telegram',state:'attempted'});
    try{const sent=await this.call('sendMessage',{chat_id:this.owner,text});await this.store.saveAsync('command_receipts',{id:receiptId,state:'verified',message_id:sent.message_id});await saveReached(this.store,{role:'assistant',content:text,source_app:'telegram',message_id:sent.message_id,conversation_id:'telegram-owner'});}
    catch{await this.store.saveAsync('command_receipts',{id:receiptId,state:'needs_review'});}
  }
  async deliver(id,result){
    // The morning brief is kept on this computer, not as a record (core/brief-sent.mjs): it is sent from there,
    // and the receipts and the conversation keep a hash and one line saying it was sent, never its text.
    const sent_brief=!result.record_id&&result.brief_day?sentBrief(this.store.root,result.brief_day):null;
    const record=sent_brief?{type:'brief',id:'brief-'+sent_brief.day,content:sent_brief.text}:[...this.store.records.values()].find(r=>r.id===result.record_id);if(!record?.content)throw new Error('No saved message exists for delivery');
    // One saved message is sent once, whichever run hands it over: until
    // 6 October 2026 the key was the run's slot, so a retried or resumed run
    // sent the same message again. The slot's own receipt still counts.
    const receiptId='delivery-'+hash([record.type,record.id,String(record.content)]).slice(0,40),old=this.store.get('command_receipts',receiptId)||this.store.get('command_receipts','delivery-'+id);if(old?.state==='verified')return old;if(old)throw Object.assign(new Error('A previous delivery needs review before another send'),{code:'OUTWARD_UNCERTAIN'});
    const text=sent_brief?briefTextForDelivery(record.content,providerLabel(this.store.root)):String(record.content);if(text.length>4000)throw new Error('Prepare a shorter delivery before sending this saved result');
    await this.store.saveAsync('command_receipts',{id:receiptId,source:'telegram-delivery',state:'attempted',record_id:record.id,...(sent_brief?{content_hash:hash(text)}:{content:text})});
    try{const sent=await this.call('sendMessage',{chat_id:this.owner,text});await saveReached(this.store,{role:'assistant',content:sent_brief?words(briefLanguage(this.store),'chat.brief-shown'):text,talk_id:result.talk_id||record.talk_id||null,habit_ids:record.habit_ids||[],observation_day:record.observation_day||null,source_app:'telegram',message_id:sent.message_id,conversation_id:'telegram-owner'});return await this.store.saveAsync('command_receipts',{id:receiptId,state:'verified',message_id:sent.message_id});}catch{await this.store.saveAsync('command_receipts',{id:receiptId,state:'needs_review'});throw Object.assign(new Error('Telegram delivery is uncertain and will not be replayed'),{code:'OUTWARD_UNCERTAIN'});}
  }
  async tick(){
    if(this.running)return;this.running=true;
    try{
      const offset=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')).offset:0;
      const updates=await this.call('getUpdates',{offset,timeout:0,allowed_updates:['message']});
      for(const update of updates){
        const message=update.message,text=message?.text||'';
        if(String(message?.chat?.id)!==this.owner||String(message?.from?.id)!==this.owner||message?.from?.is_bot||message?.chat?.type!=='private'){atomic(this.file,JSON.stringify({offset:update.update_id+1}));continue;}
        const id='telegram-'+update.update_id,prior=this.store.get('command_receipts',id);
        if(prior){if(prior.state==='attempted'){await this.store.saveAsync('command_receipts',{id,state:'needs_review',error:'Interrupted Telegram request; actions were not repeated.'});await this.failureNotice(id,'Your previous message did not finish. I have not repeated any actions. Please send it again.');}atomic(this.file,JSON.stringify({offset:update.update_id+1}));continue;}
        await this.store.saveAsync('command_receipts',{id,source:'telegram',state:'attempted',request:text});
        let reply,answerResult,answered=false,sendAttempted=false,unregistered=false,turnStart;
        try{
          if(['/notebook','/chat'].includes(text)&&this.loginLink)reply='Open your '+(text==='/chat'?'chat':'notebook')+': '+this.loginLink(text==='/chat'?'/chat':'/');
          else if(text.startsWith('/capture ')){const note=await this.store.saveAsync('notes',{id:'telegram-note-'+update.update_id,title:'Telegram capture',content:text.slice(9),source_app:'telegram'});reply='Saved your note: '+note.title;}
          else if(text==='/status'){const jobs=this.store.list('jobs');reply='Your mission control has '+this.store.records.size+' records and '+jobs.filter(j=>!j.paused).length+' enabled routines.';}
          else {await this.store.saveAsync('conversation_messages',{role:'user',content:text,source_app:'telegram',conversation_id:'telegram-owner'});turnStart=new Date().toISOString();const result=await this.domains.invoke('conversation-chat',{message:text,conversation_id:'telegram-owner',request_id:id});answerResult=result;reply=result.reply;answered=true;}
          sendAttempted=true;
          const delivered=await this.replyWithProgress(reply,answerResult,message.from?.language_code||'en');
          if(answered)try{stampReply(this.store,{words:delivered.dispatched,since:turnStart,messageId:delivered.message_id});}
          catch{unregistered=true;}
          await this.store.saveAsync('command_receipts',{id,state:'verified',message_id:delivered.message_id,result:reply});
          if(!answered)await saveReached(this.store,{role:'assistant',content:reply,source_app:'telegram',message_id:delivered.message_id,conversation_id:'telegram-owner'});
          if(unregistered)throw Error('A question was sent but could not be registered');
        }catch(error){await this.store.saveAsync('command_receipts',{id,state:'needs_review',error:'Telegram request did not finish. It will not be replayed automatically.'});if(!sendAttempted)await this.failureNotice(id,'I could not finish your message. I have not repeated any actions. Please try again.');else if(error.code==='TELEGRAM_PARTIAL_REJECTION')await this.failureNotice(id,'Your reply was only partly delivered. Please send your message again.');else if(unregistered)await this.failureNotice(id,'I asked you a question but could not register it, so a plain yes or no will not answer it. Please ask me again.');}
        atomic(this.file,JSON.stringify({offset:update.update_id+1}));
      }
    }finally{this.running=false;}
  }
}
