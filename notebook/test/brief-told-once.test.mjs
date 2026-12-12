// A BRIEF NEVER TELLS A MAIL TWICE (2.0.0-beta.44, ticket 38, #1527). The mail window reaches back to the last
// good collection and at least 24 hours, so two collections less than a day apart bring a mail twice, and until
// this ticket the next brief told it again (scenario 22 met it on its third morning). Now the writer is not given
// what a brief of the last seven days told (what it cites and every mail it sorted), a calendar event only when
// today's brief told it, and the "Brief collection" routine reads the brief's clock (GODSPEED_NOW).
// The mailbox is a stand-in holding invented mails, the AI a stand-in that records what the writer was given, and
// the clock is set by each test. Everything here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {registerCollector} from '../core/brief-collectors.mjs';
import {saveBriefSource,readItems,readStatus,itemsFolder,itemId} from '../core/brief-items.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {readOptions} from '../core/brief-options.mjs';
import {saveSentBrief,sentBrief} from '../core/brief-sent.mjs';
import {briefCollection} from '../scripts/brief-collect.mjs';

const HEALTH='There are no fresh fictional health observations to report.';
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const ME='me@mail.example.invalid';

const workspace=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-told-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 return {root,store,query:new QueryService(store)};
};
const collector=(t,kind,module)=>{const undo=registerCollector(kind,module);t.after(undo);};

// The stand-in mailbox: the inbox is whatever `mails` holds when it is asked, so a test adds the next day's mail.
function mailbox(t,mails){
 const box={
  gmailState:()=>({connected:true,kind:'imap',address:ME}),
  async briefSearch({after}){const day=Date.parse(after+'T00:00:00Z');return {messages:mails.filter(m=>Date.parse(m.date)>=day).map(m=>({message_id:'box:'+m.rfc822_id,date:m.date,from:m.from,subject:m.subject})),next_page_token:null};},
  async headerSearch(){return {account:'gmail',messages:[]};},
  async briefRead({message_id}){const m=mails.find(x=>'box:'+x.rfc822_id===message_id);if(!m)throw Error('That message is not in the mailbox any more.');return {message_id,rfc822_id:m.rfc822_id,from:m.from,to:ME,date:m.date,subject:m.subject,text:m.text,links:[]};},
 };
 const undo=useMailApi(box);t.after(undo);
 return box;
}
const mail=(marker,date)=>({rfc822_id:marker.toLowerCase()+'.invented@mail.example.invalid',from:'Fictional Sender <sender@mail.example.invalid>',date:new Date(date).toUTCString(),subject:marker+' about the fictional garden plan',text:'Please have a look at the fictional garden plan.'});

// The writer: one main item with two options for every mail and LinkedIn item it is given (each sorted in
// its triage), a day line for every other item `cite` names, and the health line. Every call is kept.
const isMail=item=>['mail','linkedin'].includes(item.kind);
function writer({cite=()=>true,check=()=>pass}={}){
 const writes=[];
 const provider=async input=>{
  if(input.kind==='brief-verification'||input.kind==='brief-delivery-verification')return check(input);
  if(input.kind!=='morning-brief')return HEALTH;
  writes.push(input);
  const items=input.context.items||[],mails=items.filter(isMail);
  const main=mails.map(item=>{const headline=String(item.what).split(' about ')[0];return {headline,happened:{text:headline+' came in.',cites:[item.id]},means:{text:'It needs a choice this week.',likelihood:'likely'},
   options:[1,2].map(k=>({text:'Fictional choice '+k+' for '+headline+'.',cost:'Fictional cost '+k+'.',risk:'Fictional risk '+k+'.'})),recommend:{option:1,why:'It is the smallest step.',when:'Today.'}};});
  const day=[...items.filter(item=>!isMail(item)&&item.source!=='world'&&cite(item)).map(item=>({text:'Fictional: '+item.what,cites:[item.id]})),{text:HEALTH,cites:['health']}];
  return JSON.stringify({main,world:[],day,triage:mails.map(item=>({id:item.id,disposition:'action without reply',reason:'A fictional plan to look at.'})),more:0});
 };
 return {provider,writes};
}
const brief=async(env,now,ai)=>{
 const before=ai.writes.length;
 const result=await briefing({kind:'morning-brief',id:'brief-1527-'+now.toISOString()},{store:env.store,query:env.query,provider:ai.provider,now});
 const given=ai.writes[before]?.context.items||[];
 return {result,given,text:result.brief_day?sentBrief(env.root,result.brief_day)?.text||'':''};
};
const mailsGiven=given=>given.filter(isMail).map(item=>String(item.what).split(' about ')[0]);

test('a mail a brief told yesterday and collected again today is not given again, a new one is, and a morning with only told mail is as quiet as one without mail',async t=>{
 const env=workspace(t),mails=[],ai=writer();
 mailbox(t,mails);
 // Morning 1, 06:00 in Berlin: mail A came an hour before.
 mails.push(mail('TOLDMAILA','2026-12-09T04:00:00Z'));
 const one=await brief(env,new Date('2026-12-09T05:00:00Z'),ai);
 assert.equal(one.result.brief_day,'2026-12-09');
 assert.deepEqual(mailsGiven(one.given),['TOLDMAILA']);
 assert.ok(one.text.includes('TOLDMAILA'),'morning 1 tells mail A');
 // Morning 2, at 01:30 in Berlin, less than a day after morning 1: the window reaches back 24 hours, so mail A is collected again, beside the new mail B.
 mails.push(mail('NEWMAILB','2026-12-10T00:00:00Z'));
 const two=await brief(env,new Date('2026-12-10T00:30:00Z'),ai);
 assert.equal(two.result.brief_day,'2026-12-10');
 assert.deepEqual(readItems(env.root,{day:'2026-12-10',sources:['gmail']}).map(i=>i.what.split(' about ')[0]).sort(),['NEWMAILB','TOLDMAILA'],'both are collected and kept, as before');
 assert.equal(readStatus(env.root).gmail.count,2);
 assert.deepEqual(mailsGiven(two.given),['NEWMAILB'],'the writer is given the new mail only');
 assert.ok(two.text.includes('NEWMAILB'));assert.ok(!two.text.includes('TOLDMAILA'),'mail A is not told again');
 // The options kept for the answer (the keyboard) are morning 2's own, none of them about mail A.
 const options=readOptions(env.root,'2026-12-10')?.options||[];
 assert.ok(options.length>=2);
 assert.ok(options.every(option=>/NEWMAILB/.test(option.headline)&&!/TOLDMAILA/.test(JSON.stringify(option))),JSON.stringify(options));
 // Morning 3, half past midnight in Berlin: only mail B is in the window, and morning 2 told it.
 const three=await brief(env,new Date('2026-12-10T23:30:00Z'),ai);
 assert.equal(three.result.brief_day,'2026-12-11');
 assert.deepEqual(readItems(env.root,{day:'2026-12-11',sources:['gmail']}).map(i=>i.what.split(' about ')[0]),['NEWMAILB']);
 assert.deepEqual(mailsGiven(three.given),[],'no mail is given, as on a morning without new mail');
 assert.ok(!/NEWMAILB|TOLDMAILA/.test(three.text),'neither mail is told again');
 assert.equal(readOptions(env.root,'2026-12-11'),null,'and no option is kept for a mail');
});

test('a told mail is forgotten after seven days, with its day file',async t=>{
 const env=workspace(t),ai=writer();
 const said='SEVENDAYS about a fictional parcel that waits at the post office.';
 collector(t,'test-mail',{collect:()=>[{ref:'mail:sevendays.invented@mail.example.invalid',kind:'mail',from:'Fictional Post <post@mail.example.invalid>',what:said,link:'https://mail.example.invalid/sevendays'}]});
 saveBriefSource(env.store,{id:'post',kind:'test-mail',label:'Fictional post'});
 const one=await brief(env,new Date('2026-12-01T06:00:00Z'),ai);
 assert.deepEqual(mailsGiven(one.given),['SEVENDAYS']);
 const given=async at=>{const now=new Date(at);return mailsGiven((await briefCollection({store:env.store,query:env.query,now})).items);};
 // Seven days later it is collected again and still left out.
 assert.deepEqual(await given('2026-12-08T06:00:00Z'),[]);
 assert.ok(fs.existsSync(path.join(itemsFolder(env.root),'post','2026-12-01.jsonl')),'its day file is kept seven days');
 // The eighth day its day file is gone, and so is the memory that it was told.
 assert.deepEqual(await given('2026-12-09T06:00:00Z'),['SEVENDAYS']);
 assert.ok(!fs.existsSync(path.join(itemsFolder(env.root),'post','2026-12-01.jsonl')));
});

test('a calendar event is left out only when today\'s brief told it; told yesterday as tomorrow\'s, it is given today',async t=>{
 const env=workspace(t);
 const event={ref:'event:dentist-1\n',kind:'calendar',at:'2026-12-10T09:00:00Z',from:'Fictional family calendar',what:'2026-12-10 10:00 Fictional dentist'};
 const letter={ref:'mail:letter.invented@mail.example.invalid',kind:'mail',from:'Fictional School <school@mail.example.invalid>',what:'A fictional letter about the school trip.'};
 collector(t,'test-calendar',{collect:()=>[event]});collector(t,'test-letters',{collect:()=>[letter]});
 saveBriefSource(env.store,{id:'family',kind:'test-calendar'});saveBriefSource(env.store,{id:'letters',kind:'test-letters'});
 const eventId=itemId('family','ref:'+event.ref),letterId=itemId('letters','ref:'+letter.ref);
 // Yesterday's brief told both: the event as tomorrow's, and the letter.
 saveSentBrief(env.root,{day:'2026-12-09',text:'Fictional brief of yesterday.',cited:[{id:eventId,source:'family'},{id:letterId,source:'letters'}],told:[{id:eventId,source:'family'},{id:letterId,source:'letters'}]});
 const now=new Date('2026-12-10T05:00:00Z');
 let ids=(await briefCollection({store:env.store,query:env.query,now})).items.map(i=>i.id);
 assert.ok(ids.includes(eventId),'the event on today\'s calendar is told today');
 assert.ok(!ids.includes(letterId),'the letter is not told again');
 // A brief of today that already told the event: not again the same day.
 saveSentBrief(env.root,{day:'2026-12-10',text:'Fictional brief of today.',cited:[{id:eventId,source:'family'}],told:[{id:eventId,source:'family'}]});
 ids=(await briefCollection({store:env.store,query:env.query,now})).items.map(i=>i.id);
 assert.ok(!ids.includes(eventId));
});

test('what a brief was given and did not tell is given again: a page it did not cite, and the mail of a brief that could only send its short fallback',async t=>{
 const env=workspace(t);
 collector(t,'test-pages',{collect:()=>[{ref:'page-1',what:'PAGEONE fictional release notes.',link:'https://pages.example.invalid/1'},{ref:'page-2',what:'PAGETWO fictional opening hours.',link:'https://pages.example.invalid/2'}]});
 saveBriefSource(env.store,{id:'pages',kind:'test-pages',label:'Fictional pages'});
 const ai=writer({cite:item=>item.what.startsWith('PAGEONE')});
 const pagesGiven=given=>given.filter(i=>i.source==='pages').map(i=>i.what.split(' ')[0]).sort();
 const one=await brief(env,new Date('2026-12-09T06:00:00Z'),ai);
 assert.deepEqual(pagesGiven(one.given),['PAGEONE','PAGETWO']);
 assert.ok(one.text.includes('PAGEONE')&&!one.text.includes('PAGETWO'));
 const two=await brief(env,new Date('2026-12-10T06:00:00Z'),ai);
 assert.deepEqual(pagesGiven(two.given),['PAGETWO'],'the page told is left out, the one not told is given again');

 // Every check refuses: the brief sends its short fallback, which tells no collected item.
 const other=workspace(t);
 collector(t,'test-notes',{collect:()=>[{ref:'mail:fallback.invented@mail.example.invalid',kind:'mail',from:'Fictional Club <club@mail.example.invalid>',what:'FALLBACKMAIL about a fictional club evening.',link:'https://mail.example.invalid/fallback'}]});
 saveBriefSource(other.store,{id:'club',kind:'test-notes'});
 const refused=writer({check:()=>({passed:false,reason:'Fictional: every sentence is refused.',rejection_scope:'non-source',rejected_source_ids:[]})});
 const first=await brief(other,new Date('2026-12-09T06:00:00Z'),refused);
 assert.equal(first.result.fallback,true,'only the short fallback went out');
 const next=await brief(other,new Date('2026-12-10T06:00:00Z'),writer());
 assert.deepEqual(mailsGiven(next.given),['FALLBACKMAIL'],'the mail the fallback did not tell is given the next morning');
});

test('the Brief collection routine collects with the brief\'s clock: GODSPEED_NOW when it is set, else the real time',async t=>{
 const {root}=workspace(t);
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-told-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:5}));
 const script=fileURLToPath(new URL('../scripts/brief-collect.mjs',import.meta.url));
 // A home of its own, so the routine cannot find a mailbox or an assistant of this computer.
 const env={...process.env,GODSPEED_WORKSPACE:root,HOME:home,USERPROFILE:home,GODSPEED_MAIL_HOME:home};delete env.GODSPEED_NOW;
 const frozen='2026-12-20T05:00:00.000Z';
 let run=spawnSync(process.execPath,[script],{encoding:'utf8',env:{...env,GODSPEED_NOW:frozen},timeout:120000});
 assert.equal(run.status,0,run.stderr);
 assert.equal(readStatus(root).watch.collected_at,frozen,'the moment the brief reads');
 const started=Date.now();
 run=spawnSync(process.execPath,[script],{encoding:'utf8',env,timeout:120000});
 assert.equal(run.status,0,run.stderr);
 const at=Date.parse(readStatus(root).watch.collected_at);
 assert.ok(at>=started-1000&&at<=Date.now()+1000,'without it, the real time, as before');
});
