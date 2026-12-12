// Ticket 10 of 2.0.0-beta.44 (#1458): the person's Gmail in the morning brief. The mailbox is a stand-in `box` holding invented
// mails (invented names and addresses only): it has the four calls tools/mc-mail.js gives the brief and nothing else, so a
// mail cannot be sent, moved, labelled or marked read through it, and a real mailbox is never touched. The clock is moved
// inside each test (`now`), never read from the machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {saveBriefSource,removeBriefSource,briefSources,readStatus,readItems,itemsFolder} from '../core/brief-items.mjs';
import {collectAll} from '../scripts/brief-collect.mjs';
import {useMailApi,mailApi,linkedinReaches,prepareMailSources,windowStart,mailProblem} from '../core/brief-mail.mjs';
import {linkedinSenders,linksIn} from '../core/linkedin-mail.mjs';
import {mailLink} from '../core/brief-collectors/mail.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const require=createRequire(import.meta.url);
const {parsePart,textOfPart,decodeWords}=require('../../tools/mc-mail-imap.js');

const NOW=new Date('2026-12-09T06:00:00Z');
const HOUR=3600000,DAY=86400000;
const ME='me@mail.example.invalid';
const BODY_MARKER='BODY-MARKER-4f1e';

const workspace=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-gmail-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 return {root,store};
};

// A linkedin fixture mail (ticket 03's invented emails), as the reader hands it over.
function fixture(name){
 const p=parsePart(fs.readFileSync(path.join(here,'fixtures','linkedin',name+'.eml'),'utf8'));
 const bodies=(part,out=[])=>{if(part.parts.length){part.parts.forEach(x=>bodies(x,out));return out;}if(part.type==='text/plain'||part.type==='text/html')out.push(part.cte==='base64'?Buffer.from(part.body.replace(/[^A-Za-z0-9+/=]/g,''),'base64').toString('utf8'):part.body);return out;};
 return {from:decodeWords(p.get('from')),to:decodeWords(p.get('to')),date:p.get('date'),subject:decodeWords(p.get('subject')),text:textOfPart(p),links:linksIn(...bodies(p)),rfc822_id:name+'.invented@linkedin.example.invalid'};
}

// The stand-in mailbox. inbox: mails of the person's inbox; linkedin: LinkedIn's. Every call is written down.
function makeBox({address=ME,connected=true,inbox=[],linkedin=[],fail=null,failRead=null}={}){
 const calls=[],reads=[],all=[...inbox,...linkedin].map((m,i)=>({...m,ref:'box:'+i,unread:true}));
 const byRef=new Map(all.map(m=>[m.ref,m]));
 const inInbox=new Set(inbox.map(m=>m.rfc822_id));
 const box={
  calls,reads,all,
  gmailState:()=>({connected,kind:'imap',address:connected?address:''}),
  async briefSearch({after,limit,page_token}){
   calls.push('briefSearch');if(fail)throw fail;
   const day=Date.parse(after+'T00:00:00Z'),found=all.filter(m=>inInbox.has(m.rfc822_id)&&Date.parse(m.date)>=day).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
   const offset=Number(page_token||0),page=found.slice(offset,offset+limit);
   return {messages:page.map(m=>({message_id:m.ref,date:m.date,from:m.from,subject:m.subject})),next_page_token:offset+limit<found.length?String(offset+limit):null};
  },
  async headerSearch({senders,after,refs}){
   calls.push('headerSearch');if(fail)throw fail;
   const day=Date.parse(after+'T00:00:00Z');
   const messages=all.filter(m=>!inInbox.has(m.rfc822_id)&&Date.parse(m.date)>=day&&senders.some(s=>m.from.toLowerCase().includes('<'+s+'>'))).map(m=>({message_id:m.rfc822_id,sender:(m.from.match(/<([^>]+)>/)||[])[1],subject:m.subject,date:m.date,...(refs?{ref:m.ref}:{})}));
   return {account:'gmail',messages};
  },
  async briefRead({message_id}){
   calls.push('briefRead');reads.push(message_id);if(failRead&&failRead(message_id))throw failRead(message_id);
   const m=byRef.get(message_id);if(!m)throw Error('That message is not in the mailbox any more.');
   return {message_id,rfc822_id:m.rfc822_id,from:m.from,to:m.to||ME,date:m.date,subject:m.subject,text:m.text??'',links:m.links||[]};
  },
 };
 return box;
}
let counter=0;
const mailFrom=(from,hoursAgo,extra={})=>{const n=++counter;return {rfc822_id:'m'+n+'.invented@mail.example.invalid',from,to:ME,date:new Date(NOW.getTime()-hoursAgo*HOUR).toUTCString(),subject:'Invented subject '+n,text:BODY_MARKER+' hello number '+n+'. '+'Words. '.repeat(200),links:[],...extra};};
const withBox=(t,box)=>{const undo=useMailApi(box);t.after(undo);return box;};
const gmailSource=store=>{saveBriefSource(store,{id:'gmail',kind:'mail',label:'Gmail'});};
const linkedinSource=store=>{saveBriefSource(store,{id:'linkedin',kind:'linkedin',label:'LinkedIn',account:'gmail'});};

test('thirty invented mails: the 20 newest are kept, the person\'s own and LinkedIn\'s are left out, each links by its Message-ID and none is marked read',async t=>{
 const {root,store}=workspace(t);
 const others=Array.from({length:22},(_,i)=>mailFrom('Person '+i+' <person'+i+'@mail.example.invalid>',2+i));
 const old=[mailFrom('Old One <old1@mail.example.invalid>',4*24),mailFrom('Old Two <old2@mail.example.invalid>',5*24)];
 const own=[mailFrom('Me <'+ME.toUpperCase()+'>',1),mailFrom(ME,3)];
 const inLinkedin=['messages-noreply@linkedin.com','notifications-noreply@linkedin.com'].map((a,i)=>mailFrom('LinkedIn <'+a+'>',1+i));
 const fromLinkedin=[fixture('comment-en'),fixture('message-en')];
 const box=withBox(t,makeBox({inbox:[...others,...old,...own,...inLinkedin],linkedin:fromLinkedin}));
 assert.equal(box.all.length-fromLinkedin.length,28);
 gmailSource(store);
 const {results}=await collectAll({root,store,now:NOW,only:['gmail']});
 assert.equal(results.length,1);
 assert.deepEqual([results[0].ok,results[0].error_kind,results[0].count],[true,null,20]);
 assert.deepEqual([results[0].read,results[0].unreadable],[20,0]);
 const items=readItems(root,{day:'2026-12-09',sources:['gmail']});
 assert.equal(items.length,20);
 // The 20 newest of the 22 others (the oldest two are 22 and 23 hours old), by Message-ID.
 const newest=others.slice(0,20);
 assert.deepEqual(new Set(items.map(i=>i.link)),new Set(newest.map(m=>mailLink(m.rfc822_id))));
 for(const item of items){
  assert.equal(item.kind,'mail');
  assert.match(item.link,/^https:\/\/mail\.google\.com\/mail\/u\/0\/#search\/rfc822msgid:m\d+\.invented@mail\.example\.invalid$/);
  assert.ok(item.what.startsWith('Invented subject'),'the subject comes first');
  assert.ok(item.what.includes(BODY_MARKER),'then the start of the text');
  assert.ok([...item.what].length<=600);
  assert.match(item.from,/^Person \d+ </);
 }
 // Left out: own address (any case), LinkedIn's senders, mail older than three days, and the two mails past 20.
 const told=new Set(items.map(i=>i.link));
 for(const m of [...own,...inLinkedin,...old,...others.slice(20)])assert.ok(!told.has(mailLink(m.rfc822_id)),m.from+' is not told');
 // 20 reads and no other kind of call.
 assert.equal(box.reads.length,20);
 assert.deepEqual([...new Set(box.calls)].sort(),['briefRead','briefSearch']);
 assert.ok(box.all.every(m=>m.unread===true),'no mail was marked read');
 assert.deepEqual(Object.keys(box).filter(k=>typeof box[k]==='function').sort(),['briefRead','briefSearch','gmailState','headerSearch']);
 // The status names counts and kinds only: nothing a mail said.
 const text=fs.readFileSync(path.join(itemsFolder(root),'status.json'),'utf8');
 assert.ok(!text.includes(BODY_MARKER)&&!text.includes('Invented subject')&&!text.includes('example.invalid'));
});

test('LinkedIn\'s mails become LinkedIn items and nothing else; an unknown template is left out and counted; none is told as mail too',async t=>{
 const {root,store}=workspace(t);
 const names=['comment-en','message-en','invitation-en','unknown-template-en','mention-en','impressions-en'];
 const mails=names.map(fixture);
 const normal=mailFrom('Colleague <colleague@mail.example.invalid>',3);
 // LinkedIn's own mail is in the inbox too, as a real mailbox has it: the mail source must not tell it.
 const box=withBox(t,makeBox({inbox:[normal,...mails.slice(0,2).map(m=>({...m}))],linkedin:mails.slice(2)}));
 // Mails 0 and 1 are listed by both: the stand-in puts them in `inbox` (for the mail source) only; the LinkedIn source asks by sender.
 const inboxIds=new Set([normal.rfc822_id,mails[0].rfc822_id,mails[1].rfc822_id]);
 const linkedinAll=box.all.filter(m=>!inboxIds.has(m.rfc822_id));
 assert.equal(linkedinAll.length,4);
 gmailSource(store);linkedinSource(store);
 const {results}=await collectAll({root,store,now:NOW});
 const byId=Object.fromEntries(results.map(r=>[r.source,r]));
 assert.deepEqual([byId.gmail.ok,byId.linkedin.ok],[true,true]);
 // As mail: only the colleague's. As LinkedIn: what the recogniser makes of the four it was asked for.
 const mailItems=readItems(root,{day:'2026-12-09',sources:['gmail']});
 assert.deepEqual(mailItems.map(i=>i.link),[mailLink(normal.rfc822_id)]);
 const linkedinItems=readItems(root,{day:'2026-12-09',sources:['linkedin']});
 assert.ok(linkedinItems.every(i=>i.kind==='linkedin'&&i.source==='linkedin'));
 // invitation (07:00) and mention (10:00) are told; the unknown template (17:00) is left out and counted; the impressions mail
 // of 7 December is older than the window.
 assert.deepEqual(linkedinItems.map(i=>i.from).sort(),['LinkedIn','Sam Sample']);
 assert.equal(linkedinItems.find(i=>i.from==='LinkedIn').what,'3 new LinkedIn invitations');
 assert.equal(byId.linkedin.left_out,1);
 assert.equal(readStatus(root).linkedin.left_out,1);
 // The mails read for LinkedIn were opened by their references, and none was marked read.
 assert.ok(box.all.every(m=>m.unread===true));
});

test('a LinkedIn message from a person has no text of LinkedIn\'s, so the item says that one came',async t=>{
 const {root,store}=workspace(t);
 const mail=fixture('message-en');
 withBox(t,makeBox({linkedin:[mail]}));
 linkedinSource(store);
 await collectAll({root,store,now:NOW});
 const [item]=readItems(root,{day:'2026-12-09',sources:['linkedin']});
 assert.equal(item.from,'Jane Example');
 assert.equal(item.what,'Sent you a message on LinkedIn.');
 assert.match(item.link,/^https:\/\/www\.linkedin\.com\/comm\/messaging\/thread\//);
});

test('a refused sign-in, an unreachable mailbox and a mailbox that is not connected are named, with no item',async t=>{
 const cases=[
  ['refused',Object.assign(Error('gmail: Gmail did not accept the app password. Reconnect.'),{kind:'auth'}),{}],
  ['unreachable',Object.assign(Error('Gmail could not be reached from this computer (dns error)'),{kind:'network'}),{}],
  ['unreachable',Object.assign(Error('Gmail not reached'),{}),{}],
  ['refused',Object.assign(Error('Gmail answered 401'),{status:401}),{}],
  ['not-connected',null,{connected:false}],
 ];
 for(const [kind,fail,options] of cases){
  const {root,store}=workspace(t);
  const undo=useMailApi(makeBox({inbox:[mailFrom('Person <p@mail.example.invalid>',2)],fail,...options}));
  try{
   gmailSource(store);linkedinSource(store);
   const {results}=await collectAll({root,store,now:NOW});
   for(const id of ['gmail','linkedin']){
    const entry=results.find(r=>r.source===id);
    assert.deepEqual([entry.ok,entry.error_kind,entry.count],[false,kind,0],id+' '+kind);
    assert.equal(readItems(root,{day:'2026-12-09',sources:[id]}).length,0);
   }
   assert.equal(readStatus(root).gmail.error_kind,kind);
  }finally{undo();}
 }
});

test('one mail that cannot be read keeps its subject and sender; a mailbox that refuses on the first read fails the source',async t=>{
 const {root,store}=workspace(t);
 const good=mailFrom('Good <good@mail.example.invalid>',2),bad=mailFrom('Bad <bad@mail.example.invalid>',1,{subject:'Invented broken one'});
 const box=withBox(t,makeBox({inbox:[good,bad],failRead:id=>id===box.all[1].ref?Object.assign(Error('That message is not in inbox any more (moved or deleted).'),{}):null}));
 gmailSource(store);
 const {results}=await collectAll({root,store,now:NOW});
 const entry=results.find(r=>r.source==='gmail');
 assert.deepEqual([entry.ok,entry.read,entry.unreadable],[true,1,1]);
 const items=readItems(root,{day:'2026-12-09',sources:['gmail']});
 const broken=items.find(i=>i.what.startsWith('Invented broken one'));
 assert.equal(broken.what,'Invented broken one: the text of this mail could not be read.');
 assert.match(broken.from,/^Bad </);
 assert.equal(broken.link,null);
 // The password refused while reading: the source fails with that name.
 const refusing=makeBox({inbox:[good],failRead:()=>Object.assign(Error('Gmail did not accept the app password'),{kind:'auth'})});
 const undo=useMailApi(refusing);t.after(undo);
 const second=workspace(t);gmailSource(second.store);
 const again=await collectAll({root:second.root,store:second.store,now:NOW});
 const failed=again.results.find(r=>r.source==='gmail');
 assert.deepEqual([failed.ok,failed.error_kind],[false,'refused']);
});

test('the window reaches back to the last good collection, at least 24 hours and at most three days',()=>{
 const hoursBack=(since)=>(NOW.getTime()-windowStart({since,now:NOW}).getTime())/HOUR;
 assert.equal(hoursBack(new Date(NOW.getTime()-2*HOUR)),24);
 assert.equal(hoursBack(new Date(NOW.getTime()-30*HOUR)),30);
 assert.equal(hoursBack(new Date(NOW.getTime()-10*DAY)),72);
 assert.equal(hoursBack(undefined),24);
});

test('a mail 30 hours old is read when the last good collection was 31 hours ago, and not when it was 2 hours ago',async t=>{
 const {root,store}=workspace(t);
 const m=mailFrom('Late <late@mail.example.invalid>',30);
 withBox(t,makeBox({inbox:[m]}));
 gmailSource(store);
 const {writeStatus}=await import('../core/brief-items.mjs');
 writeStatus(root,{gmail:{source:'gmail',ok:true,collected_at:new Date(NOW.getTime()-2*HOUR).toISOString(),count:0}});
 let run=await collectAll({root,store,now:NOW,only:['gmail']});
 assert.equal(run.results[0].count,0,'24 hours is the least it reads');
 writeStatus(root,{gmail:{source:'gmail',ok:true,collected_at:new Date(NOW.getTime()-31*HOUR).toISOString(),count:0}});
 run=await collectAll({root,store,now:NOW,only:['gmail']});
 assert.equal(run.results[0].count,1);
});

test('a computer with Gmail connected gets the two sources once, and not again after the person removed one',async t=>{
 const {root,store}=workspace(t);
 withBox(t,makeBox());
 assert.deepEqual(prepareMailSources(store).added,['gmail','linkedin']);
 assert.deepEqual(briefSources(store).map(s=>s.id).sort(),['gmail','linkedin','watch']);
 assert.deepEqual(briefSources(store).find(s=>s.id==='linkedin'),{id:'linkedin',kind:'linkedin',label:'LinkedIn',note:null,enabled:true,account:'gmail'});
 assert.deepEqual(prepareMailSources(store).added,[],'once');
 // Through a collection too, and still once.
 await collectAll({root,store,now:NOW});
 assert.equal(briefSources(store).filter(s=>s.kind==='mail').length,1);
 removeBriefSource(store,'gmail');
 await collectAll({root,store,now:NOW});
 assert.deepEqual(briefSources(store).map(s=>s.id).sort(),['linkedin','watch'],'a removed source stays removed');
 // Setting it up again by hand clears the removal.
 gmailSource(store);removeBriefSource(store,'linkedin');
 assert.deepEqual(briefSources(store).map(s=>s.id).sort(),['gmail','watch']);
 gmailSource(store);linkedinSource(store);
 assert.deepEqual(prepareMailSources(store).added,[]);
});

test('a computer without Gmail adds no source, and deletes what a Gmail of an earlier time brought',async t=>{
 const {root,store}=workspace(t);
 const connected=withBox(t,makeBox({inbox:[mailFrom('Person <p@mail.example.invalid>',2)],linkedin:[fixture('invitation-en')]}));
 gmailSource(store);linkedinSource(store);
 await collectAll({root,store,now:NOW});
 assert.equal(readItems(root,{day:'2026-12-09',sources:['gmail','linkedin']}).length,2);
 // Gmail is disconnected (here, or by a computer's own command): the next run deletes the items, whatever order they come in.
 const undo=useMailApi(makeBox({connected:false}));t.after(undo);
 const {results}=await collectAll({root,store,now:NOW});
 assert.equal(readItems(root,{day:'2026-12-09',sources:['gmail','linkedin']}).length,0);
 assert.deepEqual(results.filter(r=>r.source!=='watch').map(r=>[r.source,r.ok,r.error_kind]).sort(),[['gmail',false,'not-connected'],['linkedin',false,'not-connected']]);
 // And a computer that never had Gmail gets no source.
 const other=workspace(t);
 assert.deepEqual(prepareMailSources(other.store).added,[]);
 assert.deepEqual(briefSources(other.store).map(s=>s.id),['watch']);
 assert.ok(connected);
});

test('--forget gmail --forget linkedin deletes both sources\' items and status, and leaves the others',async t=>{
 const {root,store}=workspace(t);
 withBox(t,makeBox({inbox:[mailFrom('Person <p@mail.example.invalid>',2)],linkedin:[fixture('invitation-en')]}));
 gmailSource(store);linkedinSource(store);
 saveBriefSource(store,{id:'other',kind:'mail',label:'Another'});
 await collectAll({root,store,now:NOW,only:['gmail','linkedin']});
 const {addItems,writeStatus}=await import('../core/brief-items.mjs');
 addItems(root,{source:{id:'other',kind:'mail'},day:'2026-12-09',items:[{what:'Invented item that stays.'}]});
 writeStatus(root,{...readStatus(root),other:{source:'other',ok:true,collected_at:NOW.toISOString(),count:1}});
 assert.equal(readItems(root,{day:'2026-12-09',sources:['gmail','linkedin']}).length,2);
 const script=fileURLToPath(new URL('../scripts/brief-collect.mjs',import.meta.url));
 const run=spawnSync(process.execPath,[script,'--forget','gmail','--forget','linkedin','--godspeed',root],{encoding:'utf8',env:{...process.env,NODE_NO_WARNINGS:'1'}});
 assert.equal(run.status,0,run.stderr);
 assert.equal(run.stdout+run.stderr,'');
 assert.equal(fs.existsSync(path.join(itemsFolder(root),'gmail')),false);
 assert.equal(fs.existsSync(path.join(itemsFolder(root),'linkedin')),false);
 const status=readStatus(root);
 assert.deepEqual(Object.keys(status).sort(),['other']);
 assert.equal(readItems(root,{day:'2026-12-09',sources:['other']}).length,1);
});

test('mc-mail disconnect gmail deletes what the brief collected from Gmail, for a computer that knows its mission control folder',async t=>{
 const {root,store}=workspace(t);
 fs.writeFileSync(path.join(root,'AGENTS.md'),'# invented\n');
 withBox(t,makeBox({inbox:[mailFrom('Person <p@mail.example.invalid>',2)],linkedin:[fixture('invitation-en')]}));
 gmailSource(store);linkedinSource(store);
 await collectAll({root,store,now:NOW});
 assert.equal(readItems(root,{day:'2026-12-09',sources:['gmail','linkedin']}).length,2);
 // An invented computer with an app-password Gmail connection (only its state file: disconnecting reads nothing from Google).
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-gmail-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 fs.mkdirSync(path.join(home,'.godspeed','mail','imap'),{recursive:true});
 fs.writeFileSync(path.join(home,'.godspeed','mail','imap','state.json'),JSON.stringify({address:ME,state:'ready',generation:'abc123'}));
 const tool=fileURLToPath(new URL('../../tools/mc-mail.js',import.meta.url));
 const env={...process.env,GODSPEED_MAIL_HOME:home,GODSPEED_ROOT:root,HOME:home,USERPROFILE:home};
 const run=spawnSync(process.execPath,[tool,'disconnect','gmail'],{encoding:'utf8',env});
 assert.equal(run.status,0,run.stderr);
 assert.match(run.stdout,/disconnected from me@mail\.example\.invalid/);
 assert.match(run.stdout,/The mail the morning brief had collected from Gmail is deleted\./);
 assert.equal(readItems(root,{day:'2026-12-09',sources:['gmail','linkedin']}).length,0);
 assert.deepEqual(Object.keys(readStatus(root)).filter(id=>id!=='watch'),[]);
 // Gmail no longer connected: nothing more to forget.
 const again=spawnSync(process.execPath,[tool,'disconnect','gmail'],{encoding:'utf8',env});
 assert.match(again.stdout,/Gmail was not connected on this computer/);
});

test('linkedinReaches counts LinkedIn\'s mails of the last 21 days by header only',async t=>{
 const recent=['comment-en','message-en','invitation-en'].map(fixture);
 const older={...fixture('impressions-en'),date:new Date(NOW.getTime()-22*DAY).toUTCString(),rfc822_id:'old.invented@linkedin.example.invalid'};
 const box=makeBox({linkedin:[...recent,older]});
 assert.equal(await linkedinReaches('gmail',{now:NOW,api:box}),3);
 assert.deepEqual(box.calls,['headerSearch'],'no mail was opened and the inbox was not searched');
 withBox(t,makeBox({linkedin:[]}));
 assert.equal(await linkedinReaches('gmail',{now:NOW}),0);
});

test('a test never reaches the real mailbox of the computer',()=>{
 assert.equal(mailApi().gmailState().connected,false);
});

test('error names: what a reader says is mapped to not-connected, refused or unreachable, and anything else is left as it is',()=>{
 const named=(error)=>mailProblem(error).kind;
 assert.equal(named(Object.assign(Error('x'),{kind:'not_configured'})),'not-connected');
 assert.equal(named(Error('gmail: not connected on this computer. When the person wants it...')),'not-connected');
 assert.equal(named(Object.assign(Error('x'),{kind:'auth'})),'refused');
 assert.equal(named(Object.assign(Error('x'),{reconnect:true})),'refused');
 assert.equal(named(Object.assign(Error('x'),{kind:'timeout'})),'unreachable');
 assert.equal(named(Object.assign(Error('Gmail answered 503'),{})),'unreachable');
 const other=Error('Something else broke.');
 assert.equal(mailProblem(other),other);
 assert.equal(linkedinSenders.length<=10,true);
});
