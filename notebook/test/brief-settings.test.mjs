// THE MORNING BRIEF'S SETTINGS (2.0.0-beta.44, ticket 18, #1466): the owner-only routes Settings >
// Morning brief calls (server/main.mjs, core/brief-settings.mjs). Each operation is asked of a running
// notebook through its signed-in web door, as the page asks it; without a sign-in every route is
// refused. Nothing here reaches a real mailbox, calendar, search or AI: Hermes is a stand-in that keeps
// its jobs in a file, Gmail a stand-in mailbox, the news searches and feeds stand-ins, the AI a function,
// and the calendar a local HTTPS stand-in with a certificate made for this run. Every name, address and
// mailbox is made up.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {installStarter} from '../core/starter-workspace.mjs';
import {runCommand} from '../core/child-process.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {useWorldTools,briefAreas} from '../core/brief-world.mjs';
import {briefSources,itemsFolder,addItems,readItems} from '../core/brief-items.mjs';
import {briefLanguage} from '../core/brief-language.mjs';
import {SETUP_TIMES_FILE} from '../core/brief-settings.mjs';
import {httpsStandIn} from './https-stand-in.mjs';

// The clock of these tests: Friday 11 December 2026, 08:00 UTC, 09:00 in Berlin.
const NOW='2026-12-11T08:00:00Z';
const SETUP_CODE='fictional-setup-code';
const ADDRESS='ada@invented.test';

// A Hermes stand-in that keeps its jobs the way Hermes does (cron/jobs.json) and records every command.
function fakeHermes(home){
 let serial=0;const calls=[],file=path.join(home,'cron','jobs.json'),read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).jobs:[],write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs}));};
 const run=async(exe,args,options={})=>{
  if(exe!=='hermes')return runCommand(exe,args,options);
  calls.push(args);const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];};
  const jobs=read();
  if(verb==='create'){jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:rest.includes('--no-agent'),deliver:flag('--deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),enabled:true,state:'scheduled'});write(jobs);}
  if(verb==='edit'){const job=jobs.find(j=>j.id===rest[0]);if(!job)throw Error('Job not found');if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});if(flag('--timezone'))job.timezone=flag('--timezone');write(jobs);}
  if(verb==='pause'||verb==='resume'){const job=jobs.find(j=>j.id===rest[0]);job.enabled=verb==='resume';write(jobs);}
  if(verb==='remove')write(jobs.filter(j=>j.id!==rest[0]));
  return {stdout:'',stderr:'',code:0};
 };
 return {run,calls,jobs:read};
}

// THE CALENDAR STAND-IN, one for the file: routes maps a path to what it answers.
const routes=new Map();let stand=null,calendarHome=null;
before(async()=>{
 stand=await httpsStandIn((request,response)=>{
  const route=routes.get(request.url.split('?')[0]);
  if(!route){response.writeHead(404);response.end();return;}
  response.writeHead(route.status||200,{'content-type':'text/calendar; charset=utf-8'});response.end(route.body||'');
 });
 calendarHome=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-settings-calendar-'));
 const ca=path.join(calendarHome,'stand-in-ca.pem');fs.writeFileSync(ca,stand.ca);
 process.env.GODSPEED_CALENDAR_HOME=calendarHome;process.env.GODSPEED_CALENDAR_TEST_CA=ca;
});
after(async()=>{await stand?.close();delete process.env.GODSPEED_CALENDAR_HOME;delete process.env.GODSPEED_CALENDAR_TEST_CA;fs.rmSync(calendarHome,{recursive:true,force:true,maxRetries:5});});
const CRLF=lines=>lines.join('\r\n')+'\r\n';
const CALENDAR=CRLF(['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Invented//Fictional//EN',
 'BEGIN:VEVENT','UID:fictional-standup@invented.test','DTSTAMP:20261101T000000Z','DTSTART:20261211T090000Z','DTEND:20261211T091500Z','SUMMARY:Fictional standup','END:VEVENT','END:VCALENDAR']);
// A secret address as calendars give one: the part after private- is the secret.
const secretCalendar=(answer={body:CALENDAR})=>{const secret='private-'+randomBytes(16).toString('hex'),at='/calendar/ical/fictional.invented.test/'+secret+'/basic.ics';routes.set(at,answer);return {at,secret,link:stand.origin+at};};

function setEnv(t,values){
 for(const [name,value] of Object.entries(values)){const was=process.env[name];process.env[name]=value;t.after(()=>{if(was===undefined)delete process.env[name];else process.env[name]=was;});}
}
// What the notebook said on its console while a test ran.
function captureConsole(t){
 const said=[],kept={error:console.error,log:console.log,warn:console.warn};
 for(const name of Object.keys(kept))console[name]=(...line)=>said.push(line.map(String).join(' '));
 t.after(()=>Object.assign(console,kept));
 return said;
}

// A running notebook with the original runtime, a Hermes stand-in, this computer running the routines,
// and its morning brief at 07:00 Berlin time.
async function notebook(t,{provider=async()=>'{}',owner='pc'}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-settings-'));
 installStarter(root);
 const home=path.join(root,'.hermes-home');fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  default: x\n');
 const assistant=path.join(root,'assistant-test.json');fs.writeFileSync(assistant,JSON.stringify({verified:true,executable:'hermes',home}));
 setEnv(t,{GODSPEED_ORIGINAL_RUNTIME:'on',GODSPEED_ASSISTANT_CONFIG:assistant,GODSPEED_NOW:NOW});
 const {createService}=await import('../server/main.mjs');
 const service=await createService({root,port:0,webPort:0,token:SETUP_CODE,device:'pc',provider});
 // Closed before its folder goes: on Windows an open search index cannot be deleted.
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});});
 const hermes=fakeHermes(home);service.scheduler.run=hermes.run;
 service.store.save('settings',{id:'installation',owner:'pc',timezone:'Europe/Berlin',delivery:'notebook'});
 const briefId=await service.scheduler.makeBrief('0 7 * * *');
 assert.ok(briefId,'the brief\'s routine is made');
 if(owner!=='pc')service.store.save('settings',{id:'installation',owner});
 const base='http://127.0.0.1:'+service.webAddress.port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:SETUP_CODE})});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const ask=async(route,{body,signedIn=true}={})=>{
  const answer=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(signedIn?{cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const text=await answer.text();let json=null;try{json=JSON.parse(text);}catch{}
  return {status:answer.status,text,json};
 };
 const brief=body=>ask('/api/brief/settings',{body});
 return {root,home,service,store:service.store,hermes,briefId,ask,brief,settings:async()=>(await ask('/api/brief/settings')).json};
}

// A stand-in mailbox: connected or not, LinkedIn's mails by their date, and the window that connects Gmail.
function mailbox(t,{connected=true,linkedin=[]}={}){
 const box={calls:[],
  gmailState:()=>({connected,kind:connected?'imap':'',address:connected?ADDRESS:''}),
  async headerSearch({senders,after}){box.calls.push(['headerSearch',after,senders.length]);return {messages:linkedin.map((date,i)=>({message_id:'m'+i,date,from:'LinkedIn <messages-noreply@linkedin.com>',subject:'Fictional notice '+i}))};},
  async briefSearch(){box.calls.push(['briefSearch']);return {messages:[],next_page_token:null};},
  async briefRead(){box.calls.push(['briefRead']);throw Error('no mail is opened here');},
  async startConnect(){box.calls.push(['startConnect']);return {started:true};},
 };
 t.after(useMailApi(box));
 return box;
}

test('without a sign-in every route of the brief\'s settings is refused, and nothing changes',async t=>{
 const {ask,store}=await notebook(t);
 assert.equal((await ask('/api/brief/settings',{signedIn:false})).status,401);
 assert.equal((await ask('/api/brief/settings/linkedin',{signedIn:false})).status,401);
 for(const body of [{op:'language',language:'de'},{op:'area-save',area:{name:'Fictional robots'}},{op:'send-now'},{op:'calendar-add',label:'Fictional',url:'https://calendar.invented.test/x.ics'}])
  assert.equal((await ask('/api/brief/settings',{body,signedIn:false})).status,401,body.op);
 assert.equal(briefLanguage(store),'en');
 assert.deepEqual(briefAreas(store),[]);
});

test('the settings say the brief\'s hour, zone and language, where it goes, and the setup times from their file',async t=>{
 const {settings,briefId}=await notebook(t);
 const view=await settings();
 assert.equal(view.available,true);assert.equal(view.here,true);assert.equal(view.owner,null);
 assert.deepEqual(view.when,{routine:{id:briefId,time:'07:00',times:['07:00'],weekdays:[0,1,2,3,4,5,6],paused:false,delivery:'notebook'},zone:'Europe/Berlin'});
 assert.equal(view.language,'en');
 assert.deepEqual(view.setup_times,JSON.parse(fs.readFileSync(SETUP_TIMES_FILE,'utf8')),'the setup times are the file\'s');
 assert.deepEqual(Object.keys(view.setup_times).sort(),['calendar_link_minutes','gmail_app_password_minutes','telegram_qr_minutes']);
 assert.deepEqual(view.sources.map(s=>s.id),['watch']);
 assert.equal(view.gmail.connected,false);
});

test('each operation for the owner: the language, an area, its proposed sources, the preview, confirming them, and every source\'s sentence, switch and removal',async t=>{
 const asked=[];
 const provider=async input=>{asked.push(input);if(input?.kind!=='brief-world-proposal')return '{}';
  return JSON.stringify({sites:[{url:'https://maker.invented.test/',name:'Fictional maker',maker:true},{url:'https://quiet.invented.test/',name:'Fictional quiet site'},{url:'https://news.google.com/rss/search?q=robots',name:'A news aggregator'}],
   searches:[{lang:'en',query:'fictional robots'},{lang:'de',query:'fiktive Roboter'}]});};
 const {brief,store,settings}=await notebook(t,{provider});
 const searched=[],feedRead=[];
 t.after(useWorldTools({now:()=>Date.parse(NOW),sleep:async()=>{},
  feed:async args=>{feedRead.push(args);const url=args[1];
   if(url.startsWith('https://maker.invented.test'))return {code:0,stdout:JSON.stringify({title:'Fictional maker news',url:'https://maker.invented.test/feed.xml',entries:args.includes('--since')?[{title:'A fictional robot ships',link:'https://maker.invented.test/news/1',published:'2026-12-10T10:00:00Z',summary:'It ships.'}]:[]}),stderr:''};
   return {code:1,stdout:'',stderr:'no feed found at '+url+'\n'};},
  search:async query=>{searched.push(query);return {backend:null,own_key:false,answer:{success:true,data:{web:[{title:'Fictional robots in the news',url:'https://paper.invented.test/robots',description:'A fictional story.'}]}}};},
 }));
 // The language: one of the 13, saved for the brief; another is refused.
 assert.deepEqual((await brief({op:'language',language:'de'})).json,{language:'de'});
 assert.equal(briefLanguage(store),'de');
 const wrong=await brief({op:'language',language:'xx'});
 assert.equal(wrong.status,400);assert.match(wrong.json.error,/cannot be written in "xx"/);
 assert.equal(briefLanguage(store),'de');
 // An area, in the person's words, on any day.
 const saved=await brief({op:'area-save',area:{name:'Fictional robots',stake:'I build a fictional robot and want to be heard on it.'}});
 assert.equal(saved.status,200);
 const area=saved.json.area;
 assert.deepEqual(area,{id:'fictional-robots',name:'Fictional robots',stake:'I build a fictional robot and want to be heard on it.',languages:['de','en']});
 assert.deepEqual((await settings()).areas,[area]);
 // Find where to look: one AI call, the site with a feed kept, nothing saved yet.
 const proposed=await brief({op:'propose',area:area.id});
 assert.equal(proposed.status,200,proposed.text);
 assert.equal(asked.filter(a=>a?.kind==='brief-world-proposal').length,1);
 const feeds=proposed.json.sources.filter(s=>s.kind==='feed'),searches=proposed.json.sources.filter(s=>s.kind==='search');
 assert.deepEqual(feeds.map(s=>[s.url,s.maker]),[['https://maker.invented.test/feed.xml',true]]);
 assert.deepEqual(searches.map(s=>[s.lang,s.query]).sort(),[['de','fiktive Roboter'],['en','fictional robots']]);
 assert.deepEqual(proposed.json.dropped.map(d=>d.reason).sort(),['news-aggregator','no-feed']);
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id),[],'nothing is saved before the person confirms');
 // What it would have found yesterday, from the ticked sources only.
 const ticked=[feeds[0],searches.find(s=>s.lang==='en')];
 const preview=await brief({op:'preview',area:area.id,sources:ticked});
 assert.equal(preview.status,200,preview.text);
 assert.equal(preview.json.preview.day,'2026-12-10');
 assert.deepEqual(preview.json.preview.stories.map(s=>s.title).sort(),['A fictional robot ships','Fictional robots in the news']);
 assert.deepEqual(searched,['fictional robots'],'only the ticked search was made');
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id),[],'a preview saves nothing');
 // Use these: saved as the brief's sources of the area.
 const confirmed=await brief({op:'confirm',area:area.id,sources:ticked});
 assert.equal(confirmed.status,200,confirmed.text);
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id).map(s=>s.kind).sort(),['feed','search']);
 const view=await settings(),feed=view.sources.find(s=>s.kind==='feed');
 assert.deepEqual([feed.label,feed.site,feed.maker,feed.area],['Fictional maker','maker.invented.test',true,area.id]);
 assert.equal(feed.url,undefined,'the settings show a site by its name, never its address');
 // A source's sentence, on and off, and removing it deletes what was collected from it.
 assert.equal((await brief({op:'source-note',id:feed.id,note:'Only what the maker ships.'})).status,200);
 assert.equal(briefSources(store).find(s=>s.id===feed.id).note,'Only what the maker ships.');
 assert.equal(briefSources(store).find(s=>s.id===feed.id).url,'https://maker.invented.test/feed.xml','the rest of the source stays');
 assert.equal((await brief({op:'source-switch',id:feed.id,enabled:false})).status,200);
 assert.equal(briefSources(store).find(s=>s.id===feed.id).enabled,false);
 assert.equal((await brief({op:'source-switch',id:feed.id,enabled:'no'})).status,400);
 assert.equal((await brief({op:'source-note',id:'watch',note:'Only the fictional shop page.'})).status,200);
 assert.equal(briefSources(store).find(s=>s.id==='watch').note,'Only the fictional shop page.');
 assert.equal((await brief({op:'source-remove',id:'watch'})).status,400,'the watch topics are switched off, never removed');
 addItems(store.root,{source:briefSources(store).find(s=>s.id===feed.id),day:'2026-12-11',items:[{ref:'one',kind:'feed',at:NOW,from:'maker.invented.test',what:'A fictional item',link:null}],now:new Date(NOW)});
 assert.equal(readItems(store.root,{day:'2026-12-11',sources:[feed.id]}).length,1);
 assert.deepEqual((await brief({op:'source-remove',id:feed.id})).json,{removed:feed.id});
 assert.equal(briefSources(store).some(s=>s.id===feed.id),false);
 assert.equal(fs.existsSync(path.join(itemsFolder(store.root),feed.id)),false,'what was collected from it is deleted');
 assert.equal((await brief({op:'source-remove',id:'no-such-source'})).status,400);
 // Removing the area takes its other sources along.
 assert.equal((await brief({op:'area-remove',area:area.id})).status,200);
 assert.deepEqual(briefAreas(store),[]);
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id),[]);
 // An operation Settings does not know is refused in words.
 assert.match((await brief({op:'nothing-like-this'})).json.error,/cannot change "nothing-like-this"/);
});

test('an area\'s name and stake change in place: its sources, what they collected and its languages stay, and a name already followed is not added twice',async t=>{
 const {brief,store}=await notebook(t);
 const area=(await brief({op:'area-save',area:{name:'Fictional robots',stake:'I sell a fictional robot.',languages:['de','en']}})).json.area;
 assert.equal((await brief({op:'confirm',area:area.id,sources:[{kind:'feed',url:'https://robots.invented.test/feed.xml',site:'https://robots.invented.test/',label:'Fictional robot news',maker:false}]})).status,200);
 const feed=briefSources(store).find(s=>s.area===area.id);
 addItems(store.root,{source:feed,day:'2026-12-11',items:[{ref:'one',kind:'feed',at:NOW,from:'robots.invented.test',what:'A fictional robot',link:null}],now:new Date(NOW)});
 const changed=await brief({op:'area-save',area:{id:area.id,name:'Fictional robotics',stake:'I want to be asked about fictional robots.'}});
 assert.equal(changed.status,200);
 assert.deepEqual(briefAreas(store),[{id:area.id,name:'Fictional robotics',stake:'I want to be asked about fictional robots.',languages:['de','en']}]);
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id).map(s=>s.id),[feed.id],'its sources stay');
 assert.equal(readItems(store.root,{day:'2026-12-11',sources:[feed.id]}).length,1,'what they collected stays');
 const twice=await brief({op:'area-save',area:{name:'fictional ROBOTICS ',stake:'Again.'}});
 assert.equal(twice.status,400);assert.match(twice.json.error,/You already follow Fictional robotics/);
 assert.equal((await brief({op:'area-save',area:{id:'no-such-area',name:'Fictional drones'}})).status,400);
 assert.equal(briefAreas(store).length,1);
});

test('the observed state of the world is off until switched on, credited and linked, takes no sentence, and keeps the other sources',async t=>{
 const {brief,settings,store}=await notebook(t);
 const off=await settings();
 assert.deepEqual(off.observed_state,{on:false,site:'Observed State',author:'Angel Cabrera',link:'https://observedstate.com/en/'});
 assert.equal(off.sources.some(s=>s.kind==='observed-state'),false);
 assert.equal((await brief({op:'source-note',id:'watch',note:'Only the fictional shop page.'})).status,200);
 assert.equal((await brief({op:'observed-state',on:'yes'})).status,400);
 assert.deepEqual((await brief({op:'observed-state',on:true})).json,{observed_state:true});
 const on=await settings();
 assert.equal(on.observed_state.on,true);
 assert.deepEqual(on.sources.map(s=>s.id),['watch','observed-state'],'a source of the brief while it is on');
 assert.equal(briefSources(store).find(s=>s.id==='watch').note,'Only the fictional shop page.','the other sources stay as they were');
 assert.equal((await brief({op:'source-note',id:'observed-state',note:'Only earthquakes.'})).status,400,'it is printed as its site builds it');
 assert.deepEqual((await brief({op:'source-switch',id:'observed-state',enabled:false})).json.source.enabled,false);
 assert.equal((await settings()).observed_state.on,false);
 assert.equal((await brief({op:'observed-state',on:true})).status,200);
 assert.deepEqual((await brief({op:'source-remove',id:'observed-state'})).json,{removed:'observed-state'});
 assert.equal((await settings()).observed_state.on,false);
 // Switching it never took a source the person had saved.
 assert.equal(briefSources(store).find(s=>s.id==='watch').note,'Only the fictional shop page.');
});

test('a calendar is added by its secret address, which no answer, setting or log ever holds; http:// is refused',async t=>{
 const said=captureConsole(t);
 const {brief,ask,store,settings}=await notebook(t);
 const answers=[];const asked=async body=>{const r=await brief(body);answers.push(r.text);return r;};
 // An http:// address is refused before anything is fetched or kept.
 const plain=secretCalendar();
 const refusedHttp=await asked({op:'calendar-add',label:'Fictional plain',url:plain.link.replace('https://','http://')});
 assert.equal(refusedHttp.status,400);assert.equal(refusedHttp.json.error_kind,'not-https');assert.match(refusedHttp.json.error,/http:\/\/ would carry your calendar unprotected/);
 assert.equal(briefSources(store).some(s=>s.kind==='calendar'),false);
 // A good one: checked, locked on this computer, and a source with its name only.
 const good=secretCalendar();
 const added=await asked({op:'calendar-add',label:'Fictional team',url:good.link,note:'Only meetings with people.'});
 assert.equal(added.status,200,added.text);
 assert.deepEqual(Object.keys(added.json.calendar).sort(),['events','id','label','note']);
 assert.equal(added.json.calendar.label,'Fictional team');assert.equal(added.json.calendar.events,1);
 const id=added.json.calendar.id;
 const view=await ask('/api/brief/settings');answers.push(view.text);
 const shown=view.json.sources.find(s=>s.id===id);
 assert.deepEqual([shown.kind,shown.label,shown.note,shown.link_here,shown.last],['calendar','Fictional team','Only meetings with people.',true,null]);
 assert.ok(fs.existsSync(path.join(calendarHome,'.godspeed','calendar',id+'.age')),'the link is locked on this computer');
 // A calendar that is not in the brief, and one whose address stopped answering, are said in plain words.
 const unknown=await asked({op:'calendar-check',id:'calendar-00000000'});
 assert.deepEqual([unknown.json.ok,unknown.json.error_kind],[false,'not-a-source']);
 routes.set(good.at,{status:404});
 const checked=await asked({op:'calendar-check',id});
 assert.deepEqual([checked.json.ok,checked.json.error_kind],[false,'refused']);
 assert.match(checked.json.words,/refused its secret address/);
 // A refusal while adding says the kind, never the address.
 const gone=secretCalendar({status:401});
 const refused=await asked({op:'calendar-add',label:'Fictional gone',url:gone.link});
 assert.deepEqual([refused.status,refused.json.error_kind],[400,'refused']);
 // Removing it deletes the locked link and the source.
 const removed=await asked({op:'calendar-remove',id});
 assert.deepEqual(removed.json,{removed:id});
 assert.equal(briefSources(store).some(s=>s.id===id),false);
 assert.equal(fs.existsSync(path.join(calendarHome,'.godspeed','calendar',id+'.age')),false);
 assert.equal((await asked({op:'calendar-remove',id})).status,400);
 // Not in any answer, the settings record or the console.
 const record=JSON.stringify(store.get('settings','brief'));
 for(const calendar of [plain,good,gone])for(const where of [...answers,record,...said]){
  assert.ok(!where.includes(calendar.secret),'a secret address part showed up: '+where.slice(0,200));
  assert.ok(!where.includes(calendar.at));
 }
});

test('a body that is not JSON is refused without being quoted or logged',async t=>{
 const said=captureConsole(t);
 const {service}=await notebook(t);
 const base='http://127.0.0.1:'+service.webAddress.port;
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:SETUP_CODE})});
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const secret='private-'+randomBytes(16).toString('hex');
 const answer=await fetch(base+'/api/brief/settings',{method:'POST',headers:{'Content-Type':'application/json',cookie},body:'{"op":"calendar-add","url":"https://calendar.invented.test/'+secret+'/basic.ics"'});
 const text=await answer.text();
 assert.equal(answer.status,400);assert.match(text,/not valid JSON/);
 assert.ok(!text.includes(secret));assert.ok(!said.some(line=>line.includes(secret)));
});

test('Send me a brief now runs the brief\'s routine once and says where it goes',async t=>{
 const {brief,hermes,briefId}=await notebook(t);
 const sent=await brief({op:'send-now'});
 assert.equal(sent.status,200,sent.text);
 assert.deepEqual(sent.json,{started:true,id:briefId,delivery:'notebook'});
 const runs=()=>hermes.calls.filter(c=>c[0]==='cron'&&c[1]==='run');
 for(let i=0;i<200&&!runs().length;i++)await new Promise(resolve=>setTimeout(resolve,25));
 assert.deepEqual(runs(),[['cron','run',briefId]]);
});

test('Gmail: the address, its two sources at once, LinkedIn\'s emails of 21 days by header only, and Connect Gmail',async t=>{
 const day=n=>new Date(Date.parse(NOW)-n*86400000).toUTCString();
 const box=mailbox(t,{linkedin:[day(1),day(5),day(20),day(30)]});
 const {brief,ask,store,settings}=await notebook(t);
 const view=await settings();
 assert.deepEqual(view.gmail,{connected:true,address:ADDRESS,window:process.platform==='win32'});
 assert.deepEqual(view.sources.map(s=>s.id).sort(),['gmail','linkedin','watch'],'connected Gmail brings its sources at once');
 const counted=(await ask('/api/brief/settings/linkedin')).json;
 assert.deepEqual(counted,{connected:true,count:3,days:21,error:null});
 assert.deepEqual(box.calls.map(c=>c[0]),['headerSearch'],'no mail was opened and the inbox was not searched');
 // Removing Gmail from the brief deletes what was collected and is not undone by the next look.
 assert.equal((await brief({op:'source-remove',id:'gmail'})).status,200);
 assert.deepEqual((await settings()).sources.map(s=>s.id).sort(),['linkedin','watch']);
 assert.equal(briefSources(store).some(s=>s.id==='gmail'),false);
 // Connect Gmail opens the chat recipe's window where there is a screen, else says to ask the assistant.
 const connect=await brief({op:'gmail-connect'});
 assert.equal(connect.status,200);
 if(process.platform==='win32'){assert.equal(connect.json.started,true);assert.equal(box.calls.filter(c=>c[0]==='startConnect').length,1);assert.match(connect.json.words,/A window opened on this computer/);}
 else{assert.equal(connect.json.started,false);assert.equal(box.calls.some(c=>c[0]==='startConnect'),false);assert.match(connect.json.words,/Connect Gmail for me/);}
});

test('on a computer that does not write the brief, the settings say where it is written and refuse a calendar and a brief now',async t=>{
 const {brief,settings,store}=await notebook(t,{owner:'fictional-server'});
 const view=await settings();
 assert.deepEqual([view.here,view.owner,view.when.routine],[false,'fictional-server',null]);
 const calendar=secretCalendar();
 const refused=await brief({op:'calendar-add',label:'Fictional elsewhere',url:calendar.link});
 assert.deepEqual([refused.status,refused.json.error_kind],[400,'elsewhere']);
 assert.match(refused.json.error,/written on the computer named "fictional-server"/);
 assert.ok(!refused.text.includes(calendar.secret));
 assert.equal(briefSources(store).some(s=>s.kind==='calendar'),false);
 const sent=await brief({op:'send-now'});
 assert.equal(sent.status,400);assert.match(sent.json.error,/Send it from Settings on that computer/);
});
