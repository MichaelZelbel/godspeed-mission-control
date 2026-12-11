// CALENDARS BY THEIR SECRET LINK (2.0.0-beta.44, ticket 11, #1459). The brief read no calendar; now a
// calendar's secret link is checked, kept locked with age on this computer, downloaded over HTTPS
// before the brief and read with the pinned Calendula, so today's and tomorrow's events reach the brief
// with repeating events expanded, a cancelled one left out and every time in the person's own zone.
//
// Nothing here reaches a real calendar: a local HTTPS stand-in serves invented .ics files, with a
// certificate made for this run (https-stand-in.mjs). Calendula itself is the real pinned program
// (GODSPEED_CALENDULA_ARCHIVE, else its official archive fetched once for this run and checked against
// tools/calendula.json); where there is none for this kind of computer, or it cannot be fetched, the
// tests that need it are skipped and say so, and the rest still run. Every name, place and address is
// made up.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {saveBriefSource,readStatus,readItems,addItems,itemsFolder} from '../core/brief-items.mjs';
import {addCalendarLink,removeCalendarLink,checkCalendarLink,splitCalendar,sweepCalendars,SWEEP_GRACE_MS} from '../core/brief-calendar.mjs';
import {removeBriefSource} from '../core/brief-items.mjs';
import {collectAll} from '../scripts/brief-collect.mjs';
import {httpsStandIn} from './https-stand-in.mjs';

const require=createRequire(import.meta.url);
const MANIFEST=require('../../tools/calendula.json');
const SCRIPT=fileURLToPath(new URL('../scripts/brief-calendar.mjs',import.meta.url));

// THE INVENTED CALENDAR. The clock of these tests is Thursday 10 December 2026, 20:00 UTC: Thursday
// evening in Berlin (today the 10th, tomorrow the 11th), already Friday morning in Tokyo (today the
// 11th, tomorrow the 12th).
const NOW=new Date('2026-12-10T20:00:00Z');
const CRLF=lines=>lines.join('\r\n')+'\r\n';
const CALENDAR=CRLF([
 'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Invented//Fictional Calendar//EN','CALSCALE:GREGORIAN','METHOD:PUBLISH','X-WR-CALNAME:Fictional work','X-WR-TIMEZONE:Europe/Berlin',
 'BEGIN:VTIMEZONE','TZID:Europe/Berlin',
 'BEGIN:DAYLIGHT','TZOFFSETFROM:+0100','TZOFFSETTO:+0200','TZNAME:CEST','DTSTART:19700329T020000','RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU','END:DAYLIGHT',
 'BEGIN:STANDARD','TZOFFSETFROM:+0200','TZOFFSETTO:+0100','TZNAME:CET','DTSTART:19701025T030000','RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU','END:STANDARD',
 'END:VTIMEZONE',
 // A weekly meeting on Thursdays, Fridays and Saturdays at 10:00 Berlin time, with Friday the 11th cancelled.
 'BEGIN:VEVENT','UID:fictional-team-sync@invented.test','DTSTAMP:20261101T000000Z','DTSTART;TZID=Europe/Berlin:20261105T100000','DTEND;TZID=Europe/Berlin:20261105T103000',
 'RRULE:FREQ=WEEKLY;BYDAY=TH,FR,SA','SUMMARY:Fictional team sync','LOCATION:Room Lindenblatt','ORGANIZER;CN=Ada Example:mailto:ada@invented.test',
 'ATTENDEE;CN=Bo Sample;PARTSTAT=ACCEPTED:mailto:bo@invented.test','ATTENDEE;CN=Cy Person;PARTSTAT=NEEDS-ACTION:mailto:cy@invented.test',
 'X-GOOGLE-CONFERENCE:https://meet.invented.test/abc-defg-hij','BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:Reminder','TRIGGER:-PT10M','END:VALARM','END:VEVENT',
 'BEGIN:VEVENT','UID:fictional-team-sync@invented.test','DTSTAMP:20261101T000000Z','RECURRENCE-ID;TZID=Europe/Berlin:20261211T100000','DTSTART;TZID=Europe/Berlin:20261211T100000','DTEND;TZID=Europe/Berlin:20261211T103000',
 'STATUS:CANCELLED','SUMMARY:Fictional team sync','END:VEVENT',
 // A whole day, Friday the 11th.
 'BEGIN:VEVENT','UID:fictional-office-closed@invented.test','DTSTAMP:20261101T000000Z','DTSTART;VALUE=DATE:20261211','DTEND;VALUE=DATE:20261212','SUMMARY:Fictional office closed','END:VEVENT',
 // An event in another zone: 19:00 in New York on the 10th is 01:00 in Berlin and 09:00 in Tokyo on the 11th.
 'BEGIN:VEVENT','UID:fictional-new-york@invented.test','DTSTAMP:20261101T000000Z','DTSTART;TZID=America/New_York:20261210T190000','DTEND;TZID=America/New_York:20261210T200000',
 'SUMMARY:Fictional call with the New York office','DESCRIPTION:A long fictional agenda that the brief does not need.','END:VEVENT',
 // Long past: never in the brief.
 'BEGIN:VEVENT','UID:fictional-dentist@invented.test','DTSTAMP:20261101T000000Z','DTSTART:20261120T080000Z','DTEND:20261120T090000Z','SUMMARY:Fictional dentist','END:VEVENT',
 'END:VCALENDAR',
]);
const EMPTY=CRLF(['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Invented//Empty//EN','END:VCALENDAR']);
const HTML='<!doctype html><html><head><title>Fictional sign-in</title></head><body>Please sign in.</body></html>';

// ONE STAND-IN AND ONE CALENDAR FOLDER FOR THE FILE. routes maps a path to what it answers; a test
// sets its own. Each test has its own mission control folder.
const routes=new Map();let stand=null,calendarHome=null,caFile=null,archive=null;
const secretPath=name=>'/calendar/ical/fictional.invented.test/private-'+randomBytes(16).toString('hex')+'/'+name;
async function readerArchive(){
 if(process.env.GODSPEED_CALENDULA_ARCHIVE)return process.env.GODSPEED_CALENDULA_ARCHIVE;
 const asset=MANIFEST.assets[process.platform+'-'+process.arch];if(!asset)return null;
 const file=path.join(os.tmpdir(),'calendula-test-'+asset.asset),sum=bytes=>createHash('sha256').update(bytes).digest('hex');
 if(fs.existsSync(file)&&sum(fs.readFileSync(file))===asset.sha256)return file;
 try{
  const response=await fetch(MANIFEST.download+asset.asset,{signal:AbortSignal.timeout(120000)});if(!response.ok)return null;
  const bytes=Buffer.from(await response.arrayBuffer());if(sum(bytes)!==asset.sha256)return null;
  fs.writeFileSync(file,bytes);return file;
 }catch{return null;}
}
before(async()=>{
 stand=await httpsStandIn((request,response)=>{
  const route=routes.get(request.url.split('?')[0]);
  if(!route){response.writeHead(404);response.end();return;}
  if(route.hang)return;
  if(route.redirect){response.writeHead(302,{location:route.redirect});response.end();return;}
  response.writeHead(route.status||200,{'content-type':route.type||'text/calendar; charset=utf-8'});response.end(route.body||'');
 });
 calendarHome=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-calendar-home-'));
 caFile=path.join(calendarHome,'stand-in-ca.pem');fs.writeFileSync(caFile,stand.ca);
 process.env.GODSPEED_CALENDAR_HOME=calendarHome;process.env.GODSPEED_CALENDAR_TEST_CA=caFile;
 archive=await readerArchive();
 if(archive)process.env.GODSPEED_CALENDULA_ARCHIVE=archive;
});
after(async()=>{await stand?.close();fs.rmSync(calendarHome,{recursive:true,force:true,maxRetries:5});});
const NO_READER='Calendula has no archive for this kind of computer, or it could not be fetched';

const workspace=(t,settings={})=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-calendar-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin',...settings});
 return {root,store};
};
const serve=(body,extra={})=>{const at=secretPath('basic.ics');routes.set(at,{body,...extra});return {at,link:stand.origin+at};};
const calendarFolder=()=>path.join(calendarHome,'.godspeed','calendar');
const lockedFile=id=>path.join(calendarFolder(),id+'.age');
const copyFolder=id=>path.join(calendarFolder(),'vdir',id);
const savedSources=store=>store.get('settings','brief')?.sources||[];
// Every file under a folder, as text, for looking for a link that must not be there.
function everyFile(dir){
 const out=[];
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const at=path.join(dir,entry.name);if(entry.isDirectory())out.push(...everyFile(at));else if(entry.isFile())out.push(at);}
 return out;
}
const kindOf=async promise=>{try{await promise;return 'no error';}catch(error){return error.kind||error.message;}};
function unlock(id){
 const age=require('../../tools/mc-mail-gmail.js').findAge('age');
 const r=spawnSync(age,['-d','-i',path.join(calendarFolder(),'key.txt'),lockedFile(id)],{encoding:'utf8'});
 assert.equal(r.status,0,'the locked link opens with the key beside it');return r.stdout.trim();
}
const items=(root,day,id)=>readItems(root,{day,sources:[id]}).sort((a,b)=>a.at.localeCompare(b.at)).map(i=>[i.what,i.link,i.at,i.from,i.kind]);

test('today\'s and tomorrow\'s events: a weekly meeting on each day it falls on, a cancelled one left out, a whole day and another zone, in Berlin and in Tokyo',async t=>{
 if(!archive)return t.skip(NO_READER);
 const meet='https://meet.invented.test/abc-defg-hij';
 // Berlin, in English: today Thursday the 10th, tomorrow Friday the 11th (whose meeting is cancelled).
 {
  const {root,store}=workspace(t,{timezone:'Europe/Berlin',language:'en'});const {link}=serve(CALENDAR);
  const added=await addCalendarLink(store,{label:'Fictional work',url:link,note:'Fictional note: work meetings only.'});
  assert.equal(added.events,4,'four events by their UID: the weekly one with its cancelled day counts once');
  const {results}=await collectAll({root,store,now:NOW,only:[added.id]});
  assert.equal(results.length,1);assert.equal(results[0].ok,true,results[0].error);
  assert.deepEqual(items(root,'2026-12-10',added.id),[
   ['2026-12-10 10:00-10:30, Fictional team sync, place: Room Lindenblatt, organizer: Ada Example, attendees: 2',meet,'2026-12-10T09:00:00.000Z','Fictional work','calendar'],
   ['2026-12-11 all day, Fictional office closed',null,'2026-12-10T23:00:00.000Z','Fictional work','calendar'],
   ['2026-12-11 01:00-02:00, Fictional call with the New York office',null,'2026-12-11T00:00:00.000Z','Fictional work','calendar'],
  ]);
  const status=readStatus(root)[added.id];
  assert.deepEqual([status.ok,status.kind,status.count,status.events,status.unreadable],[true,'calendar',3,3,0]);
  assert.equal(readItems(root,{day:'2026-12-10',sources:[added.id]})[0].note,'Fictional note: work meetings only.');
 }
 // Tokyo, in Japanese: today Friday the 11th (the meeting cancelled), tomorrow Saturday the 12th.
 {
  const {root,store}=workspace(t,{timezone:'Asia/Tokyo',language:'ja'});const {link}=serve(CALENDAR);
  const added=await addCalendarLink(store,{label:'Fictional work',url:link});
  await collectAll({root,store,now:NOW,only:[added.id]});
  assert.deepEqual(items(root,'2026-12-11',added.id),[
   ['2026-12-11 終日, Fictional office closed',null,'2026-12-10T15:00:00.000Z','Fictional work','calendar'],
   ['2026-12-11 09:00-10:00, Fictional call with the New York office',null,'2026-12-11T00:00:00.000Z','Fictional work','calendar'],
   ['2026-12-12 18:00-18:30, Fictional team sync, 場所: Room Lindenblatt, 主催者: Ada Example, 参加者: 2',meet,'2026-12-12T09:00:00.000Z','Fictional work','calendar'],
  ]);
 }
 // The copy Calendula read: one file per event UID, each with the calendar's time zone.
 const files=fs.readdirSync(path.join(calendarFolder(),'vdir')).filter(name=>name.startsWith('calendar-'));
 assert.ok(files.length>=2);
 const copy=copyFolder(files[0]),each=fs.readdirSync(copy);
 assert.equal(each.length,4);
 for(const name of each){const text=fs.readFileSync(path.join(copy,name),'utf8');assert.match(text,/^BEGIN:VCALENDAR\r\n/);assert.match(text,/BEGIN:VTIMEZONE\r\nTZID:Europe\/Berlin/);assert.doesNotMatch(text,/^METHOD:/m);}
});

test('the link is kept locked with age on this computer, and stands in no setting, status, item, copy or log',async t=>{
 const {root,store}=workspace(t);const {at,link}=serve(CALENDAR);
 const secret=at.split('/').find(part=>part.startsWith('private-'));
 const said=[];const keep={log:console.log,error:console.error,warn:console.warn};
 for(const name of Object.keys(keep))console[name]=(...args)=>{said.push(args.join(' '));keep[name](...args);};
 let added;
 try{
  added=await addCalendarLink(store,{label:'Fictional work',url:link});
  await collectAll({root,store,now:NOW,only:[added.id]});
  await checkCalendarLink(store,added.id,{now:NOW});
 }finally{Object.assign(console,keep);}
 assert.equal(unlock(added.id),link,'the locked file holds the link');
 assert.ok(!fs.readFileSync(lockedFile(added.id)).includes(secret),'and only locked');
 // The settings record holds the source and nothing of the link.
 assert.deepEqual(savedSources(store),[{id:added.id,kind:'calendar',label:'Fictional work',note:null,enabled:true}]);
 // No file of the mission control (settings, items, status, the record history) and no file of the
 // calendar folder but the locked one holds the link's secret part, or its host and path.
 const files=[...everyFile(root),...everyFile(calendarFolder())];
 assert.ok(files.some(file=>file.endsWith(path.join('.godspeed','brief-items','status.json'))),'the status was written');
 for(const file of files){const text=fs.readFileSync(file,'latin1');assert.ok(!text.includes(secret),file+' holds the link');}
 assert.ok(!said.join('\n').includes(secret),'nothing printed holds the link');
 assert.ok(!JSON.stringify(readStatus(root)).includes('127.0.0.1'),'the status does not name the calendar\'s address');
 if(process.platform!=='win32')assert.equal(fs.statSync(calendarFolder()).mode&0o077,0,'the calendar folder is this account\'s only');
 else assert.ok(fs.existsSync(path.join(calendarFolder(),'.acl')),'the calendar folder\'s access list is this account\'s only');
});

test('an http:// link is refused and nothing is kept; a webcal:// link is read over https',async t=>{
 const {store}=workspace(t);const {at,link}=serve(CALENDAR);
 const asked=stand.requests.length;
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional plain',url:'http://127.0.0.1:'+stand.port+at})),'not-https');
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional other',url:'ftp://127.0.0.1/'+at})),'not-a-link');
 assert.equal(stand.requests.length,asked,'nothing was fetched for them');
 assert.deepEqual(savedSources(store),[]);
 const added=await addCalendarLink(store,{label:'Fictional webcal',url:link.replace(/^https:/,'webcal:')});
 assert.equal(stand.requests.length,asked+1,'the stand-in, which speaks only https, was asked once');
 assert.equal(unlock(added.id),link,'kept as the https address it is');
 assert.deepEqual(savedSources(store).map(s=>[s.kind,s.label]),[['calendar','Fictional webcal']]);
});

test('a link answering 401, one that never answers and an HTML page give refused, unreachable and not-a-calendar, when added and when collected',async t=>{
 const {root,store}=workspace(t);
 const refused=serve('',{status:401}).link,hanging=serve('',{hang:true}).link,page=serve(HTML,{type:'text/html'}).link;
 const before=fs.existsSync(calendarFolder())?fs.readdirSync(calendarFolder()).filter(n=>n.endsWith('.age')).length:0;
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional refused',url:refused})),'refused');
 const started=Date.now();
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional silent',url:hanging},{timeoutMs:400})),'unreachable');
 assert.ok(Date.now()-started<10000,'stopped at its time limit');
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional page',url:page})),'not-a-calendar');
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional nowhere',url:'https://127.0.0.1:1/fictional.ics'})),'unreachable');
 // Followed at most three times, and only to https.
 const target=serve(EMPTY).link;let hop=target;
 for(let i=0;i<4;i++){const at=secretPath('hop-'+i+'.ics');routes.set(at,{redirect:hop});hop=stand.origin+at;}
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional far',url:hop})),'unreachable','four redirects are one too many');
 const near=secretPath('near.ics');routes.set(near,{redirect:target});
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional near',url:stand.origin+near})),'no error','one redirect is followed');
 const down=secretPath('down.ics');routes.set(down,{redirect:'http://127.0.0.1:'+stand.port+'/plain.ics'});
 assert.equal(await kindOf(addCalendarLink(store,{label:'Fictional down',url:stand.origin+down})),'unreachable','never to http');
 assert.deepEqual(savedSources(store).map(s=>s.label),['Fictional near'],'only the calendar that worked was kept');
 assert.equal(fs.readdirSync(calendarFolder()).filter(n=>n.endsWith('.age')).length,before+1);
 // Once added, a link that is reset or turns into a page fails its source alone, by kind.
 const {at,link}=serve(CALENDAR);
 const added=await addCalendarLink(store,{label:'Fictional work',url:link});
 routes.set(at,{status:403});
 await collectAll({root,store,now:NOW});
 let status=readStatus(root)[added.id];
 assert.deepEqual([status.ok,status.error_kind],[false,'refused']);assert.match(status.error,/reset/);
 assert.equal(readStatus(root).watch.ok,true,'the other sources still collected');
 routes.set(at,{body:HTML,type:'text/html'});
 await collectAll({root,store,now:NOW,only:[added.id]});
 status=readStatus(root)[added.id];
 assert.deepEqual([status.ok,status.error_kind],[false,'not-a-calendar']);
 assert.deepEqual(await checkCalendarLink(store,added.id,{now:NOW}),{ok:false,events_today:null,error_kind:'not-a-calendar'});
});

test('removing a calendar deletes its locked link, its downloaded copy, its source and its items at once',async t=>{
 const {root,store}=workspace(t);const {link}=serve(CALENDAR);
 const added=await addCalendarLink(store,{label:'Fictional work',url:link});
 const other=await addCalendarLink(store,{label:'Fictional family',url:serve(EMPTY).link});
 saveBriefSource(store,{id:'fictional-feed',kind:'feed',label:'Fictional feed'});
 addItems(root,{source:{id:added.id,kind:'calendar',label:'Fictional work'},day:'2026-12-10',items:[{ref:'r1',what:'2026-12-10 10:00-10:30, Fictional team sync'}]});
 assert.ok(fs.existsSync(lockedFile(added.id)));assert.ok(fs.existsSync(copyFolder(added.id)));assert.ok(fs.existsSync(path.join(itemsFolder(root),added.id)));
 assert.throws(()=>removeCalendarLink(store,'fictional-feed'),/not a calendar/);
 assert.deepEqual(removeCalendarLink(store,added.id),{removed:true});
 assert.ok(!fs.existsSync(lockedFile(added.id)),'the locked link is gone');
 assert.ok(!fs.existsSync(copyFolder(added.id)),'the downloaded copy is gone');
 assert.ok(!fs.existsSync(path.join(itemsFolder(root),added.id)),'its items are gone');
 assert.ok(!(added.id in readStatus(root)),'its status is gone');
 assert.deepEqual(savedSources(store).map(s=>s.id).sort(),[other.id,'fictional-feed'].sort(),'only its source went');
 assert.ok(fs.existsSync(lockedFile(other.id)),'the other calendar stays');
 assert.deepEqual(removeCalendarLink(store,added.id),{removed:false},'removing twice is harmless');
});

test('a calendar removed elsewhere, or without removeCalendarLink, loses its link and copy at the next collection, and another mission control\'s calendars are never touched',async t=>{
 const here=workspace(t),there=workspace(t);
 const gone=await addCalendarLink(here.store,{label:'Fictional gone',url:serve(EMPTY).link});
 const stays=await addCalendarLink(here.store,{label:'Fictional stays',url:serve(EMPTY).link});
 const theirs=await addCalendarLink(there.store,{label:'Fictional theirs',url:serve(EMPTY).link});
 // The source went the way a removal on another computer arrives: through the synced settings only.
 removeBriefSource(here.store,gone.id);
 // A download of the calendar that stays died between its two moves.
 const left=copyFolder(stays.id)+'.new-0badf00d';fs.mkdirSync(left);fs.writeFileSync(path.join(left,'e-fictional.ics'),'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
 // Within ten minutes nothing goes: a calendar being added this minute is never taken.
 await collectAll({root:here.root,store:here.store,only:['watch']});
 assert.ok(fs.existsSync(lockedFile(gone.id))&&fs.existsSync(left));
 // Eleven minutes on, by this test's clock.
 const later=new Date(Date.now()+SWEEP_GRACE_MS+60000);
 await collectAll({root:here.root,store:here.store,now:later,only:['watch']});
 assert.ok(!fs.existsSync(lockedFile(gone.id)),'the removed calendar\'s locked link is gone');
 assert.ok(!fs.existsSync(copyFolder(gone.id)),'and its copy of the events');
 assert.ok(!fs.existsSync(left),'a half-written copy is gone');
 assert.ok(fs.existsSync(lockedFile(stays.id))&&fs.existsSync(copyFolder(stays.id)),'the calendar still connected stays');
 assert.ok(fs.existsSync(lockedFile(theirs.id))&&fs.existsSync(copyFolder(theirs.id)),'another mission control\'s calendar in the same folder stays');
 assert.deepEqual(sweepCalendars(there.store,{now:later.getTime()}),[],'and its own sweep finds nothing to remove');
});

test('the command adds a calendar whose link it reads from standard input only, checks and removes it, and never prints the link',async t=>{
 const {root,store}=workspace(t);const {at,link}=serve(CALENDAR);
 const secret=at.split('/').find(part=>part.startsWith('private-'));
 const run=(args,input='')=>new Promise(resolve=>{
  const child=spawn(process.execPath,[SCRIPT,...args,'--godspeed',root],{env:{...process.env},stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
  child.on('close',code=>resolve({code,stdout,stderr,json:(()=>{try{return JSON.parse(stdout);}catch{return null;}})()}));
  child.stdin.end(input);
 });
 const added=await run(['add','Fictional family','-','--note','Fictional: only the school runs.'],link+'\n');
 assert.equal(added.code,0,added.stderr);
 assert.equal(added.json.ok,true);assert.match(added.json.id,/^calendar-[0-9a-f]{8}$/);assert.equal(added.json.events,4);
 assert.ok(!(added.stdout+added.stderr).includes(secret),'the link is not printed');
 assert.deepEqual(new Store(root).get('settings','brief').sources,[{id:added.json.id,kind:'calendar',label:'Fictional family',note:'Fictional: only the school runs.',enabled:true}]);
 assert.equal(unlock(added.json.id),link);
 const inline=await run(['add','Fictional inline',link]);
 assert.equal(inline.code,2,'a link in the command line is refused');
 assert.deepEqual([inline.json.ok,inline.json.error_kind],[false,'link-in-command-line']);
 assert.ok(!(inline.stdout+inline.stderr).includes(secret));
 assert.equal(new Store(root).get('settings','brief').sources.length,1,'and nothing was kept for it');
 const refused=await run(['add','Fictional plain','-'],'http://127.0.0.1:'+stand.port+at+'\n');
 assert.equal(refused.code,1);assert.deepEqual([refused.json.ok,refused.json.error_kind],[false,'not-https']);
 assert.ok(!(refused.stdout+refused.stderr).includes(secret),'not in an error either');
 if(archive){
  const checked=await run(['check',added.json.id]);
  assert.equal(checked.code,0,checked.stderr);
  assert.deepEqual(Object.keys(checked.json),['ok','events_today','error_kind']);
  assert.equal(checked.json.ok,true);assert.equal(typeof checked.json.events_today,'number');assert.equal(checked.json.error_kind,null);
 }
 const removed=await run(['remove',added.json.id]);
 assert.deepEqual(removed.json,{ok:true,removed:true});
 assert.ok(!fs.existsSync(lockedFile(added.json.id)));assert.deepEqual(new Store(root).get('settings','brief').sources,[]);
 assert.equal((await run(['check',added.json.id])).json.error_kind,'not-a-source');
 assert.equal((await run(['add','only-a-label'])).code,2,'a wrong use says how to use it');
 void store;
});

test('splitting a calendar keeps each event\'s moved and cancelled days with it, and refuses what is not a calendar',()=>{
 const split=splitCalendar(CALENDAR);
 assert.equal(split.ok,true);assert.equal(split.events,4);
 const weekly=split.files.map(([,text])=>text).find(text=>text.includes('UID:fictional-team-sync'));
 assert.equal(weekly.match(/BEGIN:VEVENT/g).length,2,'the series and its cancelled day in one file');
 assert.match(weekly,/BEGIN:VALARM[\s\S]*END:VALARM\r\nEND:VEVENT/,'a block inside an event stays inside it');
 assert.match(weekly,/X-WR-TIMEZONE:Europe\/Berlin/);
 assert.deepEqual(splitCalendar(EMPTY),{ok:true,events:0,files:[]},'an empty calendar is a calendar');
 assert.equal(splitCalendar(HTML).ok,false);
 assert.equal(splitCalendar(CRLF(['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VTODO','UID:t1','SUMMARY:Fictional task','END:VTODO','END:VCALENDAR'])).ok,false,'a task list is not a calendar of events');
 // A long UID folded over two lines is one UID.
 const folded=splitCalendar(CRLF(['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:fictional-long-identifier',' -continued@invented.test','DTSTART:20261210T100000Z','SUMMARY:A','END:VEVENT','BEGIN:VEVENT','UID:fictional-long-identifier-continued@invented.test','RECURRENCE-ID:20261210T100000Z','DTSTART:20261210T110000Z','SUMMARY:B','END:VEVENT','END:VCALENDAR']));
 assert.equal(folded.events,1);
});
