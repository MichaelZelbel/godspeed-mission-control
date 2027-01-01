import fs from 'node:fs';
import path from 'node:path';
import {outboundFetch} from './outbound-fetch.mjs';
import {baseAddress} from './routine-ai.mjs';
import {BACKUP_FILE,fallbackEntries} from './backup-ai.mjs';
import {readConfigValue} from './hermes-config.mjs';
import {queueNotice} from './notices.mjs';

export const SPEND_GUARD_DEFAULTS={enabled:true,daily_limit:2,low_balance:5};
const WINDOW=6*60*60*1000,UNREAD_LIMIT=24*60*60*1000;
const unquote=value=>String(value||'').trim().replace(/^["']|["']$/g,'');
const read=file=>{try{return fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');}catch{return '';}};
const json=file=>{try{return JSON.parse(read(file));}catch{return null;}};
const envValue=(text,name)=>{const found=new RegExp('^\\s*(?:export\\s+)?'+name+'\\s*=\\s*(.*)$','m').exec(text);return found?unquote(found[1]):'';};
const openRouter=config=>config&&typeof config==='object'&&baseAddress(config.url)==='https://openrouter.ai/api/v1'&&typeof config.key==='string'&&config.key;

export function spendGuardKeys({state,hermesHome}={}){
 const keys=[];
 for(const file of ['provider.json',BACKUP_FILE]){const config=json(path.join(state,file)),key=openRouter(config);if(key)keys.push(key);}
 if(hermesHome){
  const config=read(path.join(hermesHome,'config.yaml')),env=read(path.join(hermesHome,'.env'));
  if(unquote(readConfigValue(config,['model','provider']))==='openrouter'){
   const key=envValue(env,'OPENROUTER_API_KEY')||unquote(readConfigValue(config,['model','api_key']));if(key)keys.push(key);
  }
  for(const entry of fallbackEntries(config).filter(entry=>entry.provider==='openrouter')){
   // Hermes' own order (resolve_entry_api_key): the entry's key, then the variable it names if that holds a value,
   // then the standard OPENROUTER_API_KEY. An entry may name no key at all (the Telegram route can write one).
   const key=entry.api_key||(entry.key_env&&envValue(env,entry.key_env))||envValue(env,'OPENROUTER_API_KEY');if(key)keys.push(key);
  }
 }
 return [...new Set(keys)];
}

export function spendGuardSettings(store){const saved=store.get('settings','spend-guard')||{};return {enabled:saved.enabled??true,daily_limit:saved.daily_limit??2,low_balance:saved.low_balance??5};}
export function saveSpendGuardSettings(store,input){
 const old=spendGuardSettings(store),next={enabled:input.enabled??old.enabled,daily_limit:input.daily_limit??old.daily_limit,low_balance:input.low_balance??old.low_balance};
 if(typeof next.enabled!=='boolean'||![next.daily_limit,next.low_balance].every(value=>typeof value==='number'&&Number.isFinite(value)&&value>=0))throw Error('Choose an on or off setting and non-negative dollar amounts');
 store.save('settings',{id:'spend-guard',...next});return next;
}
export function spendGuardStatus(store,options={}){const count=spendGuardKeys({state:store.state,...options}).length,settings=spendGuardSettings(store);return {...settings,openrouter_connected:count>0,provider_message:!settings.enabled?'Spending checks are off.':count?'OpenRouter spending is checked hourly.'+(store.get('spend_guard_runs','latest')?.balance_hidden?' Your key may not see the credit balance, so a low balance is not noticed here.':''):'Spending is not checked for the connected provider yet. The check starts automatically when an OpenRouter key is connected.'};}

// Spending and credit are read apart, key by key: one refused request or one odd answer no longer hides the rest
// (until 28 December 2026 a balance below zero, or a key that could not read credits, threw away a spend of $40).
// A balance below zero is a real balance. A part that could not be read is null, with the reason. An OpenRouter
// organization's key may be refused the balance for good (HTTP 403): that is how the key is, not a failure.
async function sample(key,fetcher){
 const headers={Authorization:'Bearer '+key};
 const get=async route=>{try{const response=await outboundFetch('https://openrouter.ai/api/v1/'+route,{method:'GET',headers},{allowHosts:['openrouter.ai'],maxRedirects:0,maxBytes:65536,timeoutMs:15000,fetcher});if(!response.ok)return {failure:'request-failed',refused:response.status===403};return {body:await response.json()};}catch{return {failure:'request-failed'};}};
 const [usage,credits]=await Promise.all([get('key'),get('credits')]);
 const hidden=!!usage.body&&credits.refused===true;
 let daily=null,balance=null,failure=usage.failure||(hidden?null:credits.failure)||null;
 if(usage.body){const value=usage.body?.data?.usage_daily??usage.body?.usage_daily;if(typeof value==='number'&&Number.isFinite(value)&&value>=0)daily=value;else failure=failure||'invalid-response';}
 if(credits.body){const data=credits.body?.data??credits.body,total=data?.total_credits,used=data?.total_usage,direct=data?.balance;const value=typeof direct==='number'?direct:typeof total==='number'&&typeof used==='number'?total-used:NaN;if(Number.isFinite(value))balance=value;else failure=failure||'invalid-response';}
 return {daily,balance,hidden,failure};
}

export async function runSpendGuard({store,hermesHome,fetcher,now=Date.now}={}){
 const settings=spendGuardSettings(store);if(!settings.enabled)return {verified:true,silent:true,reason:'Spending check is off'};
 const keys=spendGuardKeys({state:store.state,hermesHome});if(!keys.length)return {verified:true,silent:true,reason:'No OpenRouter key'};
 const samples=await Promise.all(keys.map(key=>sample(key,fetcher))),checked=now();
 const dailies=samples.map(item=>item.daily).filter(value=>value!==null),balances=samples.map(item=>item.balance).filter(value=>value!==null);
 const failure=samples.map(item=>item.failure).find(Boolean)||null;
 const daily_spend=dailies.length?dailies.reduce((sum,value)=>sum+value,0):null,balance=balances.length?Math.min(...balances):null;
 // Since when the spending of a day could not be read in full. One hiccup is nobody's business; a whole day of it is,
 // and it is said once until the spending can be read again.
 const before=store.get('spend_guard_runs','latest'),unread_since=dailies.length===keys.length?null:before?.unread_since||new Date(checked).toISOString();
 const money=n=>(n<0?'-$':'$')+Math.abs(n).toFixed(2);
 const due=[daily_spend!==null&&daily_spend>settings.daily_limit&&['daily-spend',`OpenRouter has spent ${money(daily_spend)} today, above your ${money(settings.daily_limit)} daily limit. Change this limit in Settings under Connect AI.`],balance!==null&&balance<settings.low_balance&&['low-balance',`Your lowest remaining OpenRouter balance is ${money(balance)}, below your ${money(settings.low_balance)} limit. Change this limit in Settings under Connect AI.`],unread_since!==null&&checked-Date.parse(unread_since)>=UNREAD_LIMIT&&['check-failed',`Godspeed has not been able to read what OpenRouter spends since ${unread_since.slice(0,10)}, so it cannot warn you when a day costs too much. If you changed or deleted your OpenRouter key, save the new one in Settings under Connect AI.`]].filter(Boolean);
 // The latest reading of today's spending is kept with its own time, so a failed check later does not erase it.
 store.save('spend_guard_runs',{id:'latest',status:failure&&!dailies.length&&!balances.length?'failed':'ok',failure,checked_at:new Date(checked).toISOString(),unread_since,balance_hidden:samples.some(item=>item.hidden),...(dailies.length?{daily_spend,reading_at:new Date(checked).toISOString()}:{}),...(balances.length?{balance}:{}),key_count:keys.length});
 const queued=[];
 for(const [kind,text] of due){
  let reserved=false,id;
  store.withLock(()=>{const state=store.get('spend_guard_runs','latest'),last=Date.parse(state?.last_notified?.[kind]||'');if(Number.isFinite(last)&&(kind==='check-failed'?last>=Date.parse(unread_since):checked-last<WINDOW))return;id='spend-guard-'+kind+'-'+checked;store.commit([store.prepare('spend_guard_runs',{id:'latest',last_notified:{...(state?.last_notified||{}),[kind]:new Date(checked).toISOString()}},state),store.prepare('notifications',{id,status:'pending',kind:'spend-guard',title:kind==='daily-spend'?'OpenRouter daily spending is over your limit':kind==='check-failed'?'OpenRouter spending cannot be checked':'OpenRouter credit is running low',body:text,link:'/dashboard/settings#spend-guard'})]);reserved=true;});
  if(reserved){queueNotice(store,{id,text,about:'OpenRouter spending'});queued.push(kind);}
 }
 return {verified:true,silent:queued.length===0,daily_spend,balance,key_count:keys.length,notices:queued,...(failure&&!dailies.length&&!balances.length?{reason:'OpenRouter could not be read'}:{})};
}
