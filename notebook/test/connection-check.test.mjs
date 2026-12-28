import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
import {Store} from '../core/records/store.mjs';import {installStarter} from '../core/starter-workspace.mjs';
import {readNotices} from '../core/notices.mjs';import {addonDeadlines} from '../core/addon-deadlines.mjs';
import {CONNECTION_NAMES} from '../core/connection-names.mjs';import {CONNECTIONS,defaultProbes,checkConnections,nextState,recoverPhoneConnection,telegramProbe,telegramAPI,githubProbe,mailProbe,agentmailProbe,aiProbe,phoneProbe,gitKind,aiKind,telegramKind,mailKind,connectionCheckWanted,checkDisk,RECORD_FILE,runDue,telegramSendProbe,EVENING_RECORD_FILE} from '../core/connection-check.mjs';
import {words} from '../core/brief-words.mjs';
import {acceptUpload,importFolder,pruneRaw,readRaw} from '../core/phone-health.mjs';
import {runConnectionCheck} from '../scripts/connection-check.mjs';
import {recordBriefAI} from '../core/brief-ai-state.mjs';
import {deadlineLive} from '../core/deadline-reminders.mjs';
import {telegramAPIEndpoints,rejectedTelegramAPIEndpoints} from './telegram-api-endpoints.mjs';

for(const key of Object.keys(process.env))if(/^(GODSPEED_|HERMES_)/.test(key))delete process.env[key];

// THE DAILY CONNECTION CHECK (#200, 4 November 2026). The connections are stubs; the notices, the
// deadlines (the real tools/due.js) and the records are real. Everything here is made up.
const TOKEN='123456789:AAHinventedtokeninventedtokeninvented';
const fixture=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-connection-check-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installStarter(root);return {root,store:new Store(root,{device:'pc'})};};
// One probe for every source the check really has, so a newly added source can never be missing from a fixture: all fine, except the phone, which is not set up.
const SOURCES=Object.keys(CONNECTIONS);
const probesFor=make=>Object.fromEntries(SOURCES.map(name=>[name,make(name)]));
const stubs=(over={})=>({...probesFor(name=>name==='phone'?async()=>({set_up:false}):async()=>({set_up:true,ok:true})),...over});
const refused=async()=>({set_up:true,ok:false,kind:'sign-in'}),down=async()=>({set_up:true,ok:false,kind:'other'});
const deadlines=store=>addonDeadlines(store,{addon:'connection-check',action:'list'}).deadlines;
const bell=(store,name)=>store.get('notifications','connection-'+name);
const D1='2026-11-04',D2='2026-11-05',D3='2026-11-06';

test('all connections working: nothing is said and no deadline is made',async t=>{
 const {store,root}=fixture(t);
 const record=await checkConnections({store,day:D1,probes:stubs()});
 assert.deepEqual(readNotices(store),[]);assert.deepEqual(deadlines(store),[]);
 assert.equal(bell(store,'telegram'),undefined);
 assert.deepEqual(Object.values(record.connections).map(c=>[c.set_up,c.ok]),[[true,true],[true,true],[true,true],[true,true],[true,true],[false,undefined]]);
 assert.ok(!fs.existsSync(path.join(root,'.godspeed','connection-check')),'no marker file on an ordinary day');
});

test('a connection that is not set up is not called and not mentioned',async t=>{
 const {store}=fixture(t);
 const record=await checkConnections({store,day:D1,probes:probesFor(()=>async()=>({set_up:false}))});
 assert.deepEqual(Object.values(record.connections),[{set_up:false},{set_up:false},{set_up:false},{set_up:false},{set_up:false},{set_up:false}]);
 assert.deepEqual(readNotices(store),[]);
});

test('phone health starts its connection after an accepted upload, then speaks once after 36 quiet hours and recovers on the next upload',async t=>{
 const {store,root}=fixture(t),home=path.join(root,'hermes-home'),none=()=>({status:()=>({state:'not connected'})}),legacy=()=>({credentials:()=>({})});fs.mkdirSync(home);
 const at=moment=>phoneProbe({store,now:()=>new Date(moment)});
 assert.deepEqual(await at('2026-11-04T10:00:00Z')(),{set_up:false});
 assert.equal(connectionCheckWanted(home,none,store,legacy),false,'an install with no upload has no phone connection to check');
 acceptUpload(store,{metrics:[]},{now:new Date('2026-11-04T10:00:00Z')});
 assert.equal(connectionCheckWanted(home,none,store,legacy),true,'the first accepted upload starts the daily check');
 await checkConnections({store,day:D1,probes:stubs({phone:at('2026-11-04T20:00:00Z')}),now:()=>new Date('2026-11-04T20:00:00Z')});
 assert.deepEqual(readNotices(store),[]);assert.deepEqual(deadlines(store),[],'an upload ten hours ago is working');
 assert.deepEqual(await at('2026-11-05T22:00:00Z')(),{set_up:true,ok:false,kind:'quiet'},'36 quiet hours need the owner');
 await checkConnections({store,day:D2,probes:stubs({phone:at('2026-11-05T23:00:00Z')}),now:()=>new Date('2026-11-05T23:00:00Z')});
 assert.equal(readNotices(store).length,1);assert.match(readNotices(store)[0].text,/phone has sent no health data since/i);assert.match(readNotices(store)[0].text,/Health Auto Export/);assert.match(readNotices(store)[0].text,/briefing's health numbers stop/i);
 assert.equal(deadlines(store).length,1);assert.equal(deadlines(store)[0].key,'phone:'+D2);assert.equal(deadlines(store)[0].state,'open');
 await checkConnections({store,day:D3,probes:stubs({phone:at('2026-11-06T10:00:00Z')}),now:()=>new Date('2026-11-06T10:00:00Z')});
 assert.equal(readNotices(store).length,1,'the quiet spell is said once');assert.equal(deadlines(store).length,1,'the quiet spell has one deadline');
 acceptUpload(store,{metrics:[]},{now:new Date('2026-11-06T11:00:00Z')});
 await recoverPhoneConnection({store,day:D3,now:()=>new Date('2026-11-06T11:00:00Z')});
 assert.equal(deadlines(store)[0].state,'closed','the accepted upload closes it without another daily check');
});

test('the phone remains a connection after its raw upload expires',async t=>{
 const {store,root}=fixture(t),home=path.join(root,'hermes-home'),none=()=>({status:()=>({state:'not connected'})}),legacy=()=>({credentials:()=>({})});fs.mkdirSync(home);
 acceptUpload(store,{metrics:[]},{now:new Date('2026-10-04T10:00:00Z')});
 pruneRaw(store.state,new Date('2026-11-05T10:00:00Z'));
 assert.deepEqual(readRaw(store.state,'0000-00-00'),[],'the health payload has left after its retention period');
 assert.equal(connectionCheckWanted(home,none,store,legacy),true,'its accepted receipt keeps the daily check running');
 const phone=phoneProbe({store,now:()=>new Date('2026-11-05T10:00:00Z')});
 await checkConnections({store,day:D2,probes:stubs({phone}),now:()=>new Date('2026-11-05T10:00:00Z')});
 assert.equal(readNotices(store).length,1);assert.equal(deadlines(store).length,1);
});

test('imported health data does not establish a phone connection',async t=>{
 const {store,root}=fixture(t),home=path.join(root,'hermes-home'),none=()=>({status:()=>({state:'not connected'})}),legacy=()=>({credentials:()=>({})}),folder=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-phone-import-'));fs.mkdirSync(home);t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
 fs.writeFileSync(path.join(folder,'old.jsonl'),JSON.stringify({received_at:'2026-11-04T10:00:00Z',data:{metrics:[]}})+'\n');
 importFolder(store,folder,{now:new Date('2026-11-05T10:00:00Z')});
 assert.deepEqual(await phoneProbe({store,now:()=>new Date('2026-11-06T10:00:00Z')})(),{set_up:false});
 assert.equal(connectionCheckWanted(home,none,store,legacy),false,'legacy raw data is not a receiver upload');
 const record=await checkConnections({store,day:D3,probes:stubs()});
 assert.deepEqual(record.connections.phone,{set_up:false});assert.deepEqual(readNotices(store),[]);assert.deepEqual(deadlines(store),[]);
});

test('a refused Telegram key: one message and one deadline, closed by the routine the day it works again',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({telegram:refused})});
 const notices=readNotices(store);assert.equal(notices.length,1);assert.match(notices[0].text,/Telegram refused your bot's key/);
 const open=deadlines(store);assert.equal(open.length,1);assert.equal(open[0].key,'telegram:'+D1);assert.equal(open[0].state,'open');
 assert.equal(bell(store,'telegram').status,'pending');
 await checkConnections({store,day:D1,probes:stubs({telegram:refused})});
 assert.equal(readNotices(store).length,1,'a second run the same day says nothing more');assert.equal(deadlines(store).length,1);
 await checkConnections({store,day:D2,probes:stubs({telegram:refused})});
 assert.equal(readNotices(store).length,1,'still refused the next day: one message for the whole stretch');assert.equal(deadlines(store).length,1);
 await checkConnections({store,day:D3,probes:stubs()});
 assert.equal(deadlines(store)[0].state,'closed');assert.equal(bell(store,'telegram').status,'resolved');
 assert.equal(readNotices(store).length,1);
 await checkConnections({store,day:'2026-11-07',probes:stubs()});
 assert.equal(deadlines(store).length,1,'working days after that touch nothing');
});

test('a refused mail sign-in is pending in Settings and resolved on recovery, like Telegram',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({mail:refused})});
 assert.equal(bell(store,'mail').status,'pending');assert.equal(bell(store,'telegram'),undefined);
 await checkConnections({store,day:D2,probes:stubs()});
 assert.equal(bell(store,'mail').status,'resolved');
});

test('a network failure is said only on the second failure in a row',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({telegram:down})});
 await checkConnections({store,day:D1,probes:stubs({telegram:down})});
 assert.deepEqual(readNotices(store),[],'once, even run twice the same day');
 await checkConnections({store,day:D2,probes:stubs({telegram:down})});
 assert.equal(readNotices(store).length,1);assert.match(readNotices(store)[0].text,/could not reach Telegram yesterday or today/);assert.deepEqual(deadlines(store),[],'nothing needs a sign-in');
 await checkConnections({store,day:D3,probes:stubs({telegram:down})});
 assert.equal(readNotices(store).length,1,'then no more');
});

test('a working day in between starts the count again',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({github:down})});
 await checkConnections({store,day:D2,probes:stubs()});
 await checkConnections({store,day:D3,probes:stubs({github:down})});
 assert.deepEqual(readNotices(store),[]);
});

test('a probe that throws counts as a failure that needs no sign-in',async t=>{
 const {store}=fixture(t);
 const record=await checkConnections({store,day:D1,probes:stubs({mail:async()=>{throw Error('boom '+TOKEN);}})});
 assert.equal(record.connections.mail.kind,'other');assert.ok(!JSON.stringify(record).includes(TOKEN));
});

test('nextState keeps a deadline that is open while the failure changes kind',()=>{
 const first=nextState({},{set_up:true,ok:false,kind:'sign-in'},D1);
 assert.deepEqual(first.actions,[{do:'sign-in'},{do:'deadline'}]);
 const other=nextState({...first.entry,deadline:{slug:'x',key:'k'}},{set_up:true,ok:false,kind:'other'},D2);
 assert.deepEqual(other.entry.deadline,{slug:'x',key:'k'});assert.deepEqual(other.actions,[]);
});

test('no key, token or password reaches a record, a message, a deadline or a log',async t=>{
 const {store,root}=fixture(t),home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-connection-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN='+TOKEN+'\n');
 const seen=[];
 const rejected=telegramProbe({home,fetcher:async url=>{seen.push(String(url));return {ok:false,status:401,json:async()=>({ok:false,error_code:401,description:'Unauthorized '+TOKEN})};}});
 assert.deepEqual(await rejected(),{set_up:true,ok:false,kind:'sign-in'});
 assert.ok(seen[0].endsWith('/bot'+TOKEN+'/getMe'),'the one call is getMe');
 const unreachable=telegramProbe({home,fetcher:async url=>{throw Error('connect failed '+url);}});
 assert.deepEqual(await unreachable(),{set_up:true,ok:false,kind:'other'});
 const failing=githubProbe({store,run:()=>{throw Object.assign(Error('git failed https://x:'+TOKEN+'@github.com/a/b'),{stderr:Buffer.from("fatal: Authentication failed for 'https://x:"+TOKEN+"@github.com/a/b'")});}});
 fs.mkdirSync(store.state,{recursive:true});fs.writeFileSync(path.join(store.state,'sync-config.json'),JSON.stringify({enabled:true}));
 assert.deepEqual(await failing(),{set_up:true,ok:false,kind:'sign-in'});
 await checkConnections({store,day:D1,probes:stubs({telegram:rejected,github:failing})});
 const everything=[];const walk=dir=>{for(const name of fs.readdirSync(dir)){const p=path.join(dir,name);if(fs.statSync(p).isDirectory()){if(name!=='.git'&&name!=='node_modules')walk(p);}else everything.push(fs.readFileSync(p,'utf8'));}};
 walk(root);
 assert.ok(everything.length>0);
 assert.ok(!everything.join('\n').includes(TOKEN.split(':')[1])&&!everything.join('\n').includes(TOKEN),'no file of the mission control holds the key');
});

test('the daily routine sends Telegram probes to its configured API without retaining the token',async t=>{
 const seen=[];const server=http.createServer((req,res)=>{seen.push(req.url);const refused=req.url.includes('refused');res.writeHead(refused?401:200,{'Content-Type':'application/json'});res.end(JSON.stringify(refused?{ok:false,error_code:401}:{ok:true,result:{id:42}}));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 const api='http://127.0.0.1:'+server.address().port;
 for(const [token,expected] of [[TOKEN,true],['refused-token',false]]){
  const {root,store}=fixture(t),home=path.join(root,'hermes-home');fs.mkdirSync(home);fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN='+token+'\n');
  const record=await runConnectionCheck({root,home,env:{GODSPEED_TODAY:D1,GODSPEED_TELEGRAM_API:api}});
  assert.equal(record.connections.telegram.ok,expected);
  assert.ok(!JSON.stringify(record).includes(token));
  assert.ok(!fs.readFileSync(path.join(store.state,RECORD_FILE),'utf8').includes(token));
 }
 assert.deepEqual(seen,[`/bot${TOKEN}/getMe`,'/botrefused-token/getMe']);
});

test('a Telegram probe sends its token only to HTTPS or a loopback stand-in',async t=>{
 const {root}=fixture(t),home=path.join(root,'hermes-home');fs.mkdirSync(home);fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN='+TOKEN+'\n');
 for(const {input,output} of telegramAPIEndpoints.accepted)assert.equal(telegramAPI(input),output,input);
 let request;
 assert.deepEqual(await telegramProbe({home,api:'https://api.example.test/telegram/',fetcher:async url=>{request=url;return {ok:true,json:async()=>({ok:true})};}})(),{set_up:true,ok:true});
 assert.equal(request,`https://api.example.test/telegram/bot${TOKEN}/getMe`);
 for(const api of rejectedTelegramAPIEndpoints){
  let called=false;
  assert.deepEqual(await telegramProbe({home,api,fetcher:async()=>{called=true;throw Error('called');}})(),{set_up:true,ok:false,kind:'other'},api);
  assert.equal(called,false,api+' never receives the token');
 }
});

test('the classifiers sort sign-in failures from the rest',()=>{
 assert.equal(gitKind("fatal: Authentication failed for 'https://github.com/a/b'"),'sign-in');
 assert.equal(gitKind('fatal: could not read Username for https://github.com: terminal prompts disabled'),'sign-in');
 assert.equal(gitKind('fatal: unable to access: Could not resolve host: github.com'),'other');
 assert.equal(aiKind({reason:'sign-in'}),'sign-in');assert.equal(aiKind({reason:'limit'}),'other');assert.equal(aiKind(Error('timeout')),'other');
 assert.equal(telegramKind(401,{}),'sign-in');assert.equal(telegramKind(404,{}),'sign-in');assert.equal(telegramKind(200,{error_code:401}),'sign-in');assert.equal(telegramKind(502,{}),'other');
 assert.equal(mailKind('disconnected'),'sign-in');assert.equal(mailKind('degraded'),'other');
});

test('each probe is set up only when its connection is, and asks only once',async t=>{
 const {store,root}=fixture(t),home=path.join(root,'hermes-home');fs.mkdirSync(home);
 assert.deepEqual(await telegramProbe({home,fetcher:async()=>{throw Error('called');}})(),{set_up:false});
 assert.deepEqual(await githubProbe({store,run:()=>{throw Error('called');}})(),{set_up:false});
 const noLegacy=()=>({credentials:()=>({}),status:async()=>{throw Error('called');}});
 assert.deepEqual(await mailProbe({imap:()=>({status:()=>({state:'not connected'}),check:async()=>{throw Error('called');}}),legacy:noLegacy})(),{set_up:false});
 store.save('collections',{id:'gm',name:'Gm',field_schema:[],tracker:{names:['Gm'],cadence:'any',talks:[],specialist:null,mail:{senders:['shop.example.invalid'],subjects:['order'],mailbox:'gmail'}}});
 assert.deepEqual(await mailProbe({imap:()=>({status:()=>({state:'not connected'})}),legacy:noLegacy,store})(),{set_up:true,ok:false,kind:'sign-in'},'a saved Gmail rule with nothing connected is a sign-in');
 // Gmail connected the older way is checked when the app-password one is not there.
 const notImap=()=>({status:()=>({state:'not connected'})}),older=state=>()=>({credentials:()=>({GMAIL_REFRESH_TOKEN:'x'}),status:async()=>({state})});
 assert.deepEqual(await mailProbe({imap:notImap,legacy:older('connected')})(),{set_up:true,ok:true});
 assert.deepEqual(await mailProbe({imap:notImap,legacy:older('reconnect needed')})(),{set_up:true,ok:false,kind:'sign-in'});
 assert.deepEqual(await mailProbe({imap:notImap,legacy:older('unreachable')})(),{set_up:true,ok:false,kind:'other'});
 // The mission control's own mailbox is probed only while a mail rule names it.
 const godspeed=state=>async()=>({state});
 assert.deepEqual(await agentmailProbe({store,godspeed:godspeed('connected')})(),{set_up:false},'no rule names it');
 store.save('collections',{id:'shop',name:'Shop',field_schema:[],tracker:{names:['Shop'],cadence:'any',talks:[],specialist:null,mail:{senders:['shop.example.invalid'],subjects:['order'],mailbox:'godspeed'}}});
 assert.deepEqual(await agentmailProbe({store,godspeed:godspeed('connected')})(),{set_up:true,ok:true});
 assert.deepEqual(await agentmailProbe({store,godspeed:godspeed('reconnect needed')})(),{set_up:true,ok:false,kind:'sign-in'});
 assert.deepEqual(await agentmailProbe({store,godspeed:godspeed('not connected')})(),{set_up:true,ok:false,kind:'sign-in'});
 assert.deepEqual(await agentmailProbe({store,godspeed:godspeed('unreachable')})(),{set_up:true,ok:false,kind:'other'});
 // Neither route has an AI: the person is asked to connect one (told once by checkConnections). An AI connected for the notebook only is not asked about.
 const missing=await aiProbe({store,home,hermes:'hermes',ask:async()=>{throw Error('called');}})();
 assert.deepEqual([missing.set_up,missing.ok,missing.kind],[true,false,'sign-in']);assert.match(missing.words,/No AI is connected.*Settings.*Your AI/);
 fs.mkdirSync(path.join(store.state),{recursive:true});fs.writeFileSync(path.join(store.state,'provider.json'),JSON.stringify({url:'http://127.0.0.1:1/v1',key:'made-up-key',model:'made-up/model'}));
 assert.deepEqual(await aiProbe({store,home,hermes:'hermes',ask:async()=>{throw Error('called');}})(),{set_up:true,ok:true},'an AI connected for the notebook only is not a missing AI');
 fs.rmSync(path.join(store.state,'provider.json'));
 const imap=state=>()=>({status:()=>({state:'connected'}),check:async()=>({state})});
 assert.deepEqual(await mailProbe({imap:imap('connected')})(),{set_up:true,ok:true});
 assert.deepEqual(await mailProbe({imap:imap('disconnected')})(),{set_up:true,ok:false,kind:'sign-in'});
 assert.deepEqual(await mailProbe({imap:imap('degraded')})(),{set_up:true,ok:false,kind:'other'});
 // The shapes mc-mail-imap's check() really returns when Gmail was asked and failed: a refused password
 // leaves the state disconnected, any other trouble leaves it connected beside an error.
 const failed=(state,error)=>()=>({status:()=>({state:'connected'}),check:async()=>({state,checked:'failed just now',error})});
 assert.deepEqual(await mailProbe({imap:failed('disconnected','Gmail did not accept the app password.')})(),{set_up:true,ok:false,kind:'sign-in'});
 assert.deepEqual(await mailProbe({imap:failed('connected','Gmail does not have the folder')})(),{set_up:true,ok:false,kind:'other'});
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n  default: x\n');
 assert.deepEqual(await aiProbe({store,home,hermes:'hermes',ask:async()=>{throw Error('called');}})(),{set_up:false},'a configured route with no Hermes path cannot be asked');
 const noCredit=await aiProbe({store,home,hermes:'/bin/hermes',ask:async()=>{throw Object.assign(Error('x'),{reason:'no-credit'});}})();
 assert.deepEqual([noCredit.set_up,noCredit.ok,noCredit.kind],[true,false,'sign-in']);assert.match(noCredit.words,/no credit left.*add credit.*Settings under Your AI/i);
 let asked=0;
 assert.deepEqual(await aiProbe({store,home,hermes:process.execPath.replace(/[^/\\]+$/,'hermes'),ask:async o=>{asked++;assert.equal(o.route,'main');}})(),{set_up:true,ok:true});
 assert.equal(asked,1);
 const refusedAI=await aiProbe({store,home,hermes:'/bin/hermes',ask:async()=>{throw Object.assign(Error('x'),{reason:'sign-in'});}})();
 assert.deepEqual([refusedAI.set_up,refusedAI.ok,refusedAI.kind,refusedAI.cause],[true,false,'sign-in','refused']);
});

// THE AI, ASKED FOR ONCE (#1617). Each test names what the person sees.
const askOk=async()=>{};
const settingsAI=store=>fs.writeFileSync(path.join(store.state,'provider.json'),JSON.stringify({url:'http://127.0.0.1:1/v1',key:'made-up-key',model:'made-up/model'}));
const aiNotices=store=>readNotices(store).filter(n=>n.id.startsWith('connection-notice-ai'));
const openAIDeadlines=store=>deadlines(store).filter(d=>d.state==='open'&&/^connection-ai-/.test(d.slug));
const day=n=>'2026-11-'+String(n).padStart(2,'0');
const aiOnly=(store,probe)=>stubs({ai:probe});
const homeOf=(t,root)=>{const home=path.join(root,'hermes-home');fs.mkdirSync(home,{recursive:true});fs.mkdirSync(store0(root),{recursive:true});return home;};
const store0=root=>path.join(root,'.godspeed');

test('ten mornings with a refused key: one message and one bell, and the deadline never shows in a brief or a reminder',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n  default: x\n');
 const probe=aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Object.assign(Error('x'),{reason:'sign-in'});}});
 for(let n=1;n<=10;n++){
  await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
  const state=JSON.parse(runDue(store,day(n),['state','--json']).out||'[]');
  const mine=state.filter(r=>/^connection-ai-/.test(r.slug));
  assert.equal(mine.length,1,'its one deadline stays in the list');
  assert.equal(mine[0].attention,false,'but it never needs a mention: day '+n);
 }
 assert.equal(aiNotices(store).length,1);assert.match(aiNotices(store)[0].text,/did not accept its sign-in or key/);assert.doesNotMatch(aiNotices(store)[0].text,/cannot think/);
 assert.equal(openAIDeadlines(store).length,1);
 assert.equal(bell(store,'ai').status,'pending');assert.equal(bell(store,'ai').title,'Your AI needs a new sign-in');
 assert.equal(deadlineLive({native_slug:'connection-ai-2026-11-01',status:'open',due_at:'2026-11-04'}),false,'the notebook does not list it either');
 assert.equal(deadlineLive({native_slug:'connection-telegram-2026-11-01',status:'open'}),true);
});

test('the notebook\'s AI has no credit while Hermes\' AI is fine: the person is asked once, in the place to fix it',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n  default: x\n');
 settingsAI(store);recordBriefAI(store.state,{cause:'no-credit',day:day(1)});
 const probe=aiProbe({store,home,hermes:process.execPath,ask:askOk});
 for(let n=1;n<=3;n++)await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
 assert.equal(aiNotices(store).length,1);
 assert.match(aiNotices(store)[0].text,/no credit left.*Settings.*Your AI/);assert.match(aiNotices(store)[0].text,/the AI your morning brief uses/);
 assert.equal(bell(store,'ai').title,'Your AI has no credit left');assert.deepEqual(openAIDeadlines(store),[],'no credit opens no deadline');
});

test('only the notebook\'s AI is connected, its key is refused and then works again: asked once, closed when a brief gets an answer',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 settingsAI(store);recordBriefAI(store.state,{cause:'refused',day:day(1)});
 const probe=aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Error('called');}});
 for(let n=1;n<=4;n++)await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
 assert.equal(aiNotices(store).length,1);assert.equal(bell(store,'ai').status,'pending');assert.equal(openAIDeadlines(store).length,1);
 recordBriefAI(store.state,{cause:'worked',day:day(5)});
 await checkConnections({store,day:day(5),probes:aiOnly(store,probe)});
 assert.equal(bell(store,'ai').status,'resolved');assert.deepEqual(openAIDeadlines(store),[]);
 await checkConnections({store,day:day(6),probes:aiOnly(store,probe)});assert.equal(aiNotices(store).length,1,'nothing more is said');
});

test('one broken AI is one request, even when the brief and Hermes both see it',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n  default: x\n');
 recordBriefAI(store.state,{cause:'refused',day:day(1)});
 const probe=aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Object.assign(Error('x'),{reason:'sign-in'});}});
 for(let n=1;n<=3;n++)await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
 assert.equal(aiNotices(store).length,1);assert.equal(openAIDeadlines(store).length,1);
});

test('a refused key and then no credit: the new instruction is said once and the old request closes',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n  default: x\n');
 let reason='sign-in';
 const probe=aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Object.assign(Error('x'),{reason});}});
 await checkConnections({store,day:day(1),probes:aiOnly(store,probe)});await checkConnections({store,day:day(2),probes:aiOnly(store,probe)});
 reason='no-credit';
 for(let n=3;n<=5;n++)await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
 assert.deepEqual(aiNotices(store).map(n=>/no credit/.test(n.text)),[false,true],'each instruction once');
 assert.deepEqual(openAIDeadlines(store),[],'the refused key\'s deadline is closed');
 assert.equal(bell(store,'ai').title,'Your AI has no credit left');assert.equal(bell(store,'ai').status,'pending');
});

test('no AI for ten days, then one connected for the notebook only: said once with no deadline, closed when any AI is there',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 const probe=aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Error('called');}});
 for(let n=1;n<=10;n++)await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
 assert.equal(aiNotices(store).length,1);assert.match(aiNotices(store)[0].text,/^No AI is connected yet\. Your routines and your chat need one/);
 assert.deepEqual(deadlines(store),[],'nobody is given a deadline for having no AI');
 assert.equal(bell(store,'ai').title,'No AI is connected yet');
 settingsAI(store);
 await checkConnections({store,day:day(11),probes:aiOnly(store,probe)});
 assert.equal(bell(store,'ai').status,'resolved');assert.equal(aiNotices(store).length,1);
});

test('Hermes\' provider "auto" with a key or a sign-in is not a missing AI, and nothing is said when it cannot be told',async t=>{
 const ask=async()=>{throw Error('called');};
 for(const [what,put] of [['a key in .env',home=>fs.writeFileSync(path.join(home,'.env'),'OPENROUTER_API_KEY=made-up-key\n')],['a sign-in',home=>fs.writeFileSync(path.join(home,'auth.json'),'{"providers":{"x":{"token":"made-up"}}}')],['a provider named but no model',home=>fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n')]]){
  const {store,root}=fixture(t),home=homeOf(t,root);
  fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: auto\n');put(home);
  assert.deepEqual(await aiProbe({store,home,hermes:process.execPath,ask})(),{set_up:false},what);
  await checkConnections({store,day:day(1),probes:aiOnly(store,aiProbe({store,home,hermes:process.execPath,ask}))});
  assert.deepEqual(aiNotices(store),[],what);
 }
 const {store,root}=fixture(t),home=homeOf(t,root);fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: auto\n');
 assert.equal((await aiProbe({store,home,hermes:process.execPath,ask})()).cause,'missing','auto with no key and no sign-in is no AI');
});

// Hermes' own starter config.yaml of the pinned version (v1.0.0, copied as it is): provider "auto" and OpenRouter's address.
const STARTER=fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/,'$1')),'fixtures','hermes-1.0.0-cli-config.yaml.example'),'utf8');
test('a fresh Hermes install (its own starter files) has no AI: it is said once; a key or another address is one',async t=>{
 const ask=async()=>{throw Error('called');};
 const tell=async(files)=>{
  const {store,root}=fixture(t),home=homeOf(t,root);
  for(const [name,text] of Object.entries(files))fs.writeFileSync(path.join(home,name),text);
  return (await aiProbe({store,home,hermes:process.execPath,ask})()).cause;
 };
 assert.match(STARTER,/provider:\s*"auto"/);assert.match(STARTER,/base_url:\s*"https:\/\/openrouter\.ai\/api\/v1"/);
 assert.equal(await tell({'config.yaml':STARTER}),'missing','the starter files alone');
 assert.equal(await tell({'config.yaml':STARTER.replace('"https://openrouter.ai/api/v1"','"HTTPS://OpenRouter.ai/api/v1/"')}),'missing','the address in other letters and with a slash');
 assert.equal(await tell({'config.yaml':STARTER,'.env':'OPENROUTER_API_KEY=\nHERMES_X=1\n'}),'missing','an empty key line is not a key, though another line follows');
 assert.equal(await tell({'config.yaml':STARTER,'.env':'# OPENROUTER_API_KEY=made-up-key\n'}),'missing','a commented key');
 assert.equal(await tell({'config.yaml':STARTER,'.env':'OPENROUTER_API_KEY=""\n'}),'missing','a quoted empty key');
 assert.equal(await tell({'config.yaml':STARTER.replace('"https://openrouter.ai/api/v1"','"https://made-up.example/v1"')}),undefined,'another address is a connection');
 assert.equal(await tell({'config.yaml':STARTER,'.env':'OPENROUTER_API_KEY=made-up-key\n'}),undefined,'a key');
});

test('a key refused, put right in .env, and the brief works again: closed; a month later refused again, told once',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: auto\n');
 fs.writeFileSync(path.join(store.state,'assistant.json'),JSON.stringify({home}));
 const env=key=>fs.writeFileSync(path.join(home,'.env'),'OPENROUTER_API_KEY='+key+'\n');
 const probe=aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Error('called');}});
 env('made-up-old');recordBriefAI(store.state,{cause:'refused',day:day(1)});
 for(let n=1;n<=3;n++)await checkConnections({store,day:day(n),probes:aiOnly(store,probe)});
 assert.equal(aiNotices(store).length,1);assert.equal(openAIDeadlines(store).length,1);
 env('made-up-new');
 await checkConnections({store,day:day(4),probes:aiOnly(store,probe)});
 assert.equal(bell(store,'ai').status,'pending','a new key alone is not yet an answer');
 recordBriefAI(store.state,{cause:'worked',day:day(5)});
 await checkConnections({store,day:day(5),probes:aiOnly(store,probe)});
 assert.equal(bell(store,'ai').status,'resolved');assert.deepEqual(openAIDeadlines(store),[]);
 env('made-up-newer');recordBriefAI(store.state,{cause:'refused',day:'2026-12-10'});
 for(const d of ['2026-12-10','2026-12-11','2026-12-12'])await checkConnections({store,day:d,probes:aiOnly(store,probe)});
 assert.equal(aiNotices(store).length,2,'the new failure is told, once');assert.equal(openAIDeadlines(store).length,1);assert.equal(bell(store,'ai').status,'pending');
});

test('no credit at the brief, then a working AI connected in Settings before the next check: nothing is said',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: auto\n');
 fs.writeFileSync(path.join(store.state,'assistant.json'),JSON.stringify({home}));fs.writeFileSync(path.join(home,'.env'),'OPENROUTER_API_KEY=made-up\n');
 recordBriefAI(store.state,{cause:'no-credit',day:day(1)});settingsAI(store);
 await checkConnections({store,day:day(2),probes:aiOnly(store,aiProbe({store,home,hermes:process.execPath,ask:askOk}))});
 assert.deepEqual(aiNotices(store),[]);assert.equal(bell(store,'ai'),undefined);
});

test('after no credit, a day of network trouble does not make a deadline; the cause survives a day that cannot be told',async t=>{
 const {store}=fixture(t);
 const noCredit=async()=>({set_up:true,ok:false,kind:'sign-in',cause:'no-credit',words:'x',title:'t',plain:true});
 await checkConnections({store,day:day(1),probes:stubs({ai:noCredit})});
 await checkConnections({store,day:day(2),probes:stubs({ai:async()=>({set_up:false})})});
 await checkConnections({store,day:day(3),probes:stubs({ai:down})});
 assert.deepEqual(openAIDeadlines(store),[]);
 assert.equal(JSON.parse(fs.readFileSync(path.join(store.state,RECORD_FILE),'utf8')).connections.ai.cause,'no-credit');
});

test('while Hermes fails for another reason, a refused key the brief met is still told',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openrouter\n  default: x\n');
 settingsAI(store);recordBriefAI(store.state,{cause:'refused',day:day(1)});
 const result=await aiProbe({store,home,hermes:process.execPath,ask:async()=>{throw Error('network down');}})();
 assert.equal(result.cause,'refused');
});

test('a record of the brief about a key that was changed in Settings since is not asked about',async t=>{
 const {store,root}=fixture(t),home=homeOf(t,root);
 settingsAI(store);recordBriefAI(store.state,{cause:'refused',day:day(1)});
 fs.writeFileSync(path.join(store.state,'provider.json'),JSON.stringify({url:'http://127.0.0.1:1/v1',key:'another-made-up-key',model:'made-up/model'}));
 assert.deepEqual(await aiProbe({store,home,hermes:process.execPath,ask:askOk})(),{set_up:true,ok:true});
});

test('the check is wanted when Telegram or Gmail is connected, and on a server',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-connection-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const none=()=>({status:()=>({state:'not connected'})}),mail=()=>({status:()=>({state:'connected'})});
 assert.equal(connectionCheckWanted(home,none),false);assert.equal(connectionCheckWanted(home,mail),true);
 assert.equal(connectionCheckWanted(home,none,undefined,undefined,()=>true),true);
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN='+TOKEN+'\n');
 assert.equal(connectionCheckWanted(home,none),true);
 assert.equal(connectionCheckWanted(home,()=>{throw Error('no mail tool');}),true);
 assert.ok(RECORD_FILE);
});

test('a connection reported unset between a refusal and its recovery still closes its deadline',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({telegram:refused})});
 await checkConnections({store,day:D2,probes:stubs({telegram:async()=>({set_up:false})})});
 await checkConnections({store,day:D3,probes:stubs()});
 assert.equal(deadlines(store)[0].state,'closed');assert.equal(bell(store,'telegram').status,'resolved');
});

test('a missed day breaks a network-failure streak',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({github:down})});
 await checkConnections({store,day:'2026-11-07',probes:stubs({github:down})});
 assert.deepEqual(readNotices(store),[]);
});

test('a deadline that could not be made or closed fails the routine and is retried',async t=>{
 const {store}=fixture(t);
 const failing=()=>({status:1,out:''});
 await assert.rejects(checkConnections({store,day:D1,probes:stubs({telegram:refused}),due:failing}),/deadline/);
 assert.deepEqual(deadlines(store),[]);assert.equal(readNotices(store).length,0,'nothing is queued until its deadline exists');
 await checkConnections({store,day:D1,probes:stubs({telegram:refused})});
 assert.equal(deadlines(store).length,1);assert.equal(readNotices(store).length,1,'the message is not repeated');
 await assert.rejects(checkConnections({store,day:D2,probes:stubs(),due:failing}),/deadline/);
 assert.equal(bell(store,'telegram').status,'pending');
 await checkConnections({store,day:D2,probes:stubs()});
 assert.equal(deadlines(store)[0].state,'closed');assert.equal(bell(store,'telegram').status,'resolved');
});

test('every connection owns its probe, and mail reaches its own check',async()=>{
 assert.deepEqual(Object.keys(defaultProbes({store:{},home:'x',server:true})),Object.keys(CONNECTIONS));
 let checks=0;
 const imap=()=>({status:()=>({state:'connected'}),check:async()=>{checks++;return {state:'disconnected'};}});
 assert.deepEqual(await defaultProbes({store:{},home:'x',imap}).mail(),{set_up:true,ok:false,kind:'sign-in'});
 assert.equal(checks,1);
});

test('a refusal whose deadline failed, then an unset day, is neither repeated nor forgotten',async t=>{
 const failing=()=>({status:1,out:''}),unset=async()=>({set_up:false});
 for(const [third,closed] of [[refused,false],[undefined,true]]){
  const {store}=fixture(t);
  await assert.rejects(checkConnections({store,day:D1,probes:stubs({telegram:refused}),due:failing}),/deadline/);
  await checkConnections({store,day:D2,probes:stubs({telegram:unset})});
  await checkConnections({store,day:D3,probes:stubs(third&&{telegram:third})});
  assert.equal(readNotices(store).length,closed?0:1,closed?'recovered before any deadline: the sign-in notice is taken back':'one message for the whole stretch');
  if(closed){assert.equal(bell(store,'telegram').status,'resolved');}
  else assert.equal(deadlines(store).length,1,'the deadline is made on the first day it can be');
 }
});

test('a refusal whose deadline failed survives an unset day and then network trouble until a working call',async t=>{
 const {store}=fixture(t);
 await assert.rejects(checkConnections({store,day:D1,probes:stubs({telegram:refused}),due:()=>({status:1,out:''})}),/deadline/);
 await checkConnections({store,day:D2,probes:stubs({telegram:async()=>({set_up:false})})});
 await checkConnections({store,day:D3,probes:stubs({telegram:async()=>({set_up:true,ok:false,kind:'other'})})});
 assert.equal(deadlines(store).length,1,'its deadline is made while the connection is still down');
 await checkConnections({store,day:D3,probes:stubs()});
 assert.equal(bell(store,'telegram').status,'resolved');
 assert.equal(readNotices(store).length,1);
});

test('a recovery leaves an unrelated repeating deadline that is overdue exactly as it was',async t=>{
 const {store,root}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({telegram:refused})});
 const added=runDue(store,D1,['add','weekly','--title','Weekly','--to',D1,'--done-when','x','--cost','y','--repeats','weekly']);assert.equal(added.status,0,added.out);
 const dir=path.join(root,'notebook','Deadlines'),snapshot=()=>JSON.stringify(fs.readdirSync(dir).filter(f=>/weekly/i.test(f)).map(f=>[f,fs.readFileSync(path.join(dir,f),'utf8')]));
 const before=snapshot();assert.ok(before.length>4);
 await checkConnections({store,day:D2,probes:stubs()});
 assert.equal(addonDeadlines(store,{addon:'connection-check',action:'list'}).deadlines[0].state,'closed');
 assert.equal(snapshot(),before,'no window of the unrelated deadline was grown');
});

test('the GitHub probe only reads the remote',async t=>{
 const {store}=fixture(t),calls=[];
 fs.mkdirSync(store.state,{recursive:true});fs.writeFileSync(path.join(store.state,'sync-config.json'),JSON.stringify({enabled:true}));
 assert.deepEqual(await githubProbe({store,run:args=>{calls.push(args);}})(),{set_up:true,ok:true});
 assert.deepEqual(calls,[['ls-remote','--heads','origin','main']]);
});

test('the probes cover exactly the connections Settings names, in the same order; the disk is no probe',()=>{
 const connections=Object.keys(CONNECTION_NAMES).filter(name=>name!=='disk');
 assert.deepEqual(Object.keys(CONNECTIONS),connections);
 assert.deepEqual(Object.keys(defaultProbes({store:{},home:'x',server:true})),connections,'on a server the disk is checkDisk\'s, never a probe that opens a deadline');
});

test('a recovery closes only its own connection\'s deadline, never another that closes itself',async t=>{
 const {store,root}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({telegram:refused})});
 const marker=path.join(root,'other.marker');
 assert.equal(runDue(store,D1,['add','unrelated','--title','Unrelated','--target',D1,'--to','2026-12-01','--done-when','x','--cost','y','--self-check','file-newer','--self-check-arg','other.marker']).status,0);
 fs.writeFileSync(marker,'');
 await checkConnections({store,day:D2,probes:stubs()});
 const state=addonDeadlines(store,{addon:'connection-check',action:'list'}).deadlines;
 assert.equal(state[0].state,'closed');
 const closing=fs.readFileSync(path.join(root,JSON.parse(runDue(store,D2,['state','--json']).out).find(r=>r.slug===state[0].slug).closedBy),'utf8');assert.match(closing,/self check/i);assert.doesNotMatch(closing,/you said so/i,'the closing is the self-check\'s, not the owner\'s word');
 assert.match(runDue(store,D2,['state']).out,/unrelated[^\n]*open|open[^\n]*unrelated/i,'the unrelated deadline stays open');
});

test('a damaged record fails the check instead of restarting the outage count',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({github:down})});
 for(const bad of ['{not json}','{"connections":[]}','null']){
  fs.writeFileSync(path.join(store.state,RECORD_FILE),bad);
  await assert.rejects(checkConnections({store,day:D2,probes:stubs({github:down})}));
 }
 assert.deepEqual(readNotices(store),[]);
});

test('a damaged entry for one connection fails the check instead of restarting its outage count',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({github:down})});
 const file=path.join(store.state,RECORD_FILE),good=fs.readFileSync(file,'utf8');
 for(const bad of [1,'x',[],{},{set_up:true,kind:'other'},{set_up:true},{set_up:false,deadline:{slug:'other',key:'other:deadline'}},{set_up:false,kind:'sign-in',told:true,failing_since:D1,deadline:{slug:'other',key:'other:deadline'}}]){
  const record=JSON.parse(good);record.connections.github=bad;fs.writeFileSync(file,JSON.stringify(record));
  await assert.rejects(checkConnections({store,day:D2,probes:stubs({github:down})}));
 }
 assert.deepEqual(readNotices(store),[]);
});

test('a sign-in notice that cannot be stored keeps its deadline, so a recovery still closes it',async t=>{
 const {store,root}=fixture(t);
 const file=path.join(store.state,'notices.json');
 fs.rmSync(file,{force:true});fs.mkdirSync(file);
 await assert.rejects(checkConnections({store,day:D1,probes:stubs({telegram:refused})}));
 fs.rmSync(file,{recursive:true});
 await checkConnections({store,day:D2,probes:stubs()});
 assert.equal(deadlines(store).find(d=>/telegram/.test(d.key)).state,'closed');
});

test('a sign-in still refused after its notice could not be stored queues the notice once, deadline kept',async t=>{
 const {store}=fixture(t);
 const file=path.join(store.state,'notices.json');
 fs.rmSync(file,{force:true});fs.mkdirSync(file);
 await assert.rejects(checkConnections({store,day:D1,probes:stubs({telegram:refused})}));
 fs.rmSync(file,{recursive:true});
 await checkConnections({store,day:D2,probes:stubs({telegram:refused})});
 await checkConnections({store,day:D2,probes:stubs({telegram:refused})});
 assert.equal(readNotices(store).filter(n=>/telegram/.test(n.id)).length,1);
 assert.equal(deadlines(store).find(d=>/telegram/.test(d.key)).state,'open');
});

test('a notice that cannot be stored does not stop the connections after it, and is retried',async t=>{
 const {store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({ai:down,telegram:refused})}).catch(()=>{});
 const file=path.join(store.state,'notices.json');
 fs.rmSync(file,{force:true});fs.mkdirSync(file);
 const called=[],spy=name=>async()=>{called.push(name);return {set_up:true,ok:true};};
 await assert.rejects(checkConnections({store,day:D2,probes:{...probesFor(spy),ai:async()=>{called.push('ai');return {set_up:true,ok:false,kind:'other'};}}}));
 assert.deepEqual(called,SOURCES);
 fs.rmSync(file,{recursive:true});
 await checkConnections({store,day:D2,probes:stubs({ai:down,telegram:refused})});
 assert.equal(readNotices(store).filter(n=>/ai-other/.test(n.id)).length,1);
});

test('a recovery marker that cannot be written does not stop the connections after it, and the routine fails',async t=>{
 const {store,root}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({ai:refused})});
 fs.writeFileSync(path.join(root,'.godspeed','connection-check'),'');
 const called=[],spy=name=>async()=>{called.push(name);return {set_up:true,ok:true};};
 await assert.rejects(checkConnections({store,day:D2,probes:probesFor(spy)}),/ai/);
 assert.deepEqual(called,SOURCES);
 fs.rmSync(path.join(root,'.godspeed','connection-check'));
 await checkConnections({store,day:D3,probes:stubs()});
 assert.equal(deadlines(store).find(d=>/^ai:/.test(d.key)).state,'closed','the deadline is still pending after the failed day, so the next working day closes it');
});


// THE DISK ON A SERVER (#238; the disk keeper since 8 December 2026). The disk's reading, the keeper and the
// measuring are stand-ins; the notices, the deadlines (the real tools/due.js) and the records are real.
const GB=1024**3;
const diskStandIns=state=>{
 const runs=[];
 return {runs,disk:{
  percent:()=>state.reading,
  keep:({root,home,server})=>{runs.push({root,home,server});return {at:new Date().toISOString(),before:state.reading,after:state.after,freed:state.freed,steps:[]};},
  places:()=>({places:[],areas:[]}),
  measure:()=>[{what:'the Forge\'s work copies of your projects',bytes:103*GB},{what:'Docker\'s programs and their data',bytes:49*GB},{what:'your notebook',bytes:2*GB}],
  used:()=>null,
 }};
};
const diskNotices=store=>readNotices(store).filter(n=>n.id.startsWith('connection-notice-disk-'));
test('the disk: below 80% nothing runs; from 80% Godspeed frees space itself; still 85% full after that, one notice a week and never a deadline',async t=>{
 const {store}=fixture(t),state={reading:70,after:70,freed:0},{runs,disk}=diskStandIns(state);
 let result=await checkDisk({store,home:'/srv/hermes',day:D1,...disk});
 assert.deepEqual(runs,[],'below 80% the keeper waits for the night');assert.deepEqual(result,{percent:70,ran:false,told:false});
 const diskEntry=()=>JSON.parse(fs.readFileSync(path.join(store.state,RECORD_FILE),'utf8')).connections.disk;
 assert.deepEqual(diskEntry(),{set_up:true,ok:true,percent:70},'a reminder waiting for the disk finds it working');
 Object.assign(state,{reading:82,after:79,freed:3*GB});
 result=await checkDisk({store,home:'/srv/hermes',day:D1,...disk});
 assert.deepEqual(runs,[{root:store.root,home:'/srv/hermes',server:true}],'at 82% the keeper runs at once');
 assert.deepEqual(result,{percent:79,ran:true,told:false});assert.deepEqual(diskNotices(store),[],'space came back, so nothing is said');
 Object.assign(state,{reading:90,after:88,freed:9*GB});
 result=await checkDisk({store,home:'/srv/hermes',day:D2,...disk});
 assert.equal(result.told,true);assert.equal(diskEntry().ok,false,'and not working while it stays full');
 const [notice]=diskNotices(store);
 assert.equal(diskNotices(store).length,1);
 assert.match(notice.text,/disk is 88% full/);assert.match(notice.text,/already removed 12 GB/,'what both runs freed this week');
 assert.match(notice.text,/the Forge's work copies of your projects \(103 GB\)/);assert.match(notice.text,/a bigger disk for this server/);
 assert.doesNotMatch(notice.text,/remove what you no longer need|make room/i);
 assert.deepEqual(deadlines(store),[],'no deadline: the owner has nothing to clear out');assert.equal(bell(store,'disk'),undefined);
 await checkDisk({store,home:'/srv/hermes',day:D3,...disk});
 await checkDisk({store,home:'/srv/hermes',day:'2026-11-11',...disk});
 assert.equal(diskNotices(store).length,1,'at most once a week while it lasts');
 await checkDisk({store,home:'/srv/hermes',day:'2026-11-12',...disk});
 assert.equal(diskNotices(store).length,2,'a week later it is said once more');assert.deepEqual(deadlines(store),[]);
 assert.equal(runs.length,5);
});
test('a "Make room on your server" deadline an earlier version opened is closed on the first run, and its bell with it',async t=>{
 const {store}=fixture(t);
 const made=runDue(store,D1,['add','connection-disk-'+D1,'--title','Make room on your server','--target',D1,'--to','2026-11-07','--done-when','The daily check finds the disk below 80% full; it closes this itself.',
  '--cost','Until then your notebook, your backups and your assistant will stop.','--self-check','file-newer','--self-check-arg','.godspeed/connection-check/disk.worked','--addon','connection-check','--addon-key','disk:'+D1]);
 assert.equal(made.status,0,made.out);
 await store.saveAsync('notifications',{id:'connection-disk',status:'pending',title:'Your server\'s disk is nearly full',body:'Make room.',link:'/dashboard/settings'});
 assert.equal(deadlines(store)[0].state,'open');
 const {disk}=diskStandIns({reading:90,after:88,freed:0});
 await checkDisk({store,home:'/srv/hermes',day:D2,...disk});
 assert.equal(deadlines(store)[0].state,'closed','the person loses the old homework on upgrade');
 assert.equal(bell(store,'disk').status,'resolved');
 assert.equal(diskNotices(store).length,1,'in its place the one notice');
});
test('the disk check goes on when a part fails, and says nothing it could not remember saying',async t=>{
 const {store}=fixture(t),{runs,disk}=diskStandIns({reading:90,after:88,freed:0});
 await assert.rejects(checkDisk({store,home:'/srv/hermes',day:D1,...disk,percent:()=>{throw new Error('statfs');}}),/could not finish: the disk's reading/);
 assert.deepEqual(runs,[],'a disk that cannot be read is no reason to remove anything');assert.equal(diskNotices(store).length,0);
 await assert.rejects(checkDisk({store,home:'/srv/hermes',day:D1,...disk,keep:()=>{throw new Error('boom');}}),/could not finish: freeing space/);
 assert.equal(diskNotices(store).length,1,'the owner still hears about a full disk');
 const other=fixture(t).store;
 fs.mkdirSync(path.join(other.root,'.godspeed','disk-keeper.json'),{recursive:true});
 for(const day of [D1,D2])await assert.rejects(checkDisk({store:other,home:'/srv/hermes',day,...disk}),/the keeper's record/);
 assert.equal(diskNotices(other).length,0,'without a record of having told, it never tells every day');
});
test('in a container, the server around it counts: its fuller disk, what its keeper freed and what holds the space there',async t=>{
 const {store}=fixture(t),{runs,disk}=diskStandIns({reading:60,after:60,freed:0});
 const at=Date.parse(D2+'T05:00:00Z'),clock=()=>at,file=path.join(store.root,'.godspeed','host-disk.json');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify({format:1,at:new Date(at-2*3600000).toISOString(),percent:91,freed_week:5*GB,
  places:[{what:'the server\'s temporary files that are in use or less than a week old',bytes:200*GB},{what:'Docker\'s build cache',bytes:GB}]}));
 const result=await checkDisk({store,home:'/srv/hermes',day:D2,clock,...disk});
 assert.equal(runs.length,1,'the server\'s disk at 91% runs the keeper in here too');
 assert.deepEqual(result,{percent:91,ran:true,told:true});
 const [notice]=diskNotices(store);
 assert.match(notice.text,/disk is 91% full/);assert.match(notice.text,/already removed 5\.0 GB/,'what the server\'s keeper freed this week');
 assert.match(notice.text,/the server's temporary files that are in use or less than a week old \(200 GB\), the Forge's work copies of your projects \(103 GB\) and Docker's programs and their data \(49 GB\)/);
 // A day and a half later without a new figure, the server's old one no longer speaks for the disk.
 const stale=fixture(t).store;fs.mkdirSync(path.join(stale.root,'.godspeed'),{recursive:true});fs.copyFileSync(file,path.join(stale.root,'.godspeed','host-disk.json'));
 assert.deepEqual(await checkDisk({store:stale,home:'/srv/hermes',day:D3,clock:()=>at+40*3600000,...disk}),{percent:60,ran:false,told:false});
 assert.equal(runs.length,1);
});
test('the routine entry point checks the disk only on a server install',async t=>{
 const {root}=fixture(t);const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-connection-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const read=[],disk={percent:()=>{read.push(1);return 50;},keep:()=>{throw Error('no keeper below 80%');}};
 const desktop=await runConnectionCheck({root,home,env:{GODSPEED_TODAY:D1},disk});
 assert.equal(desktop.disk,undefined);assert.equal(desktop.connections.disk,undefined);assert.equal(read.length,0);
 const server=await runConnectionCheck({root,home,env:{GODSPEED_TODAY:D2,GODSPEED_WEB_ADDRESS:'https://godspeed.example'},disk});
 assert.deepEqual(server.disk,{percent:50,ran:false,told:false});assert.equal(read.length,1);assert.equal(server.connections.disk,undefined);
});

// THE EVENING RUN (2.0.0-beta.44, ticket 17, #1465): at 20:00 the check looks only at what tomorrow's brief
// reads, and tells one that would break it that evening, in the brief's language, once while it lasts.
test('the evening run checks only what tomorrow\'s brief reads, and tells a refused Gmail sign-in once, in the brief\'s language',async t=>{
 const {root,store}=fixture(t);store.save('settings',{id:'installation',timezone:'Europe/Berlin',language:'de'});
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-connection-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const morning=[];
 const evening=day=>runConnectionCheck({root,home,env:{GODSPEED_TODAY:day},evening:true,sourceProbes:{gmail:refused,telegram:down},probes:probesFor(name=>async()=>{morning.push(name);return {set_up:true,ok:true};}),disk:{percent:()=>{morning.push('disk');return 50;}}});
 const first=await evening(D1);
 assert.deepEqual(first.told,['gmail'],'a network failure is not told: it may be gone by morning');
 assert.deepEqual(morning,[],'the morning probes do not run in the evening');
 assert.equal(fs.existsSync(path.join(store.state,RECORD_FILE)),false,'the morning record is not touched');
 assert.ok(fs.existsSync(path.join(store.state,EVENING_RECORD_FILE)));
 const said=readNotices(store).filter(n=>n.id.includes('evening-gmail'));
 assert.equal(said.length,1);assert.equal(said[0].text,words('de','evening.gmail'));
 assert.equal(store.get('notifications','brief-evening-gmail')?.status,'pending','a bell on the dashboard');
 assert.deepEqual((await evening(D2)).told,[],'once while it lasts');
 const fixed=await runConnectionCheck({root,home,env:{GODSPEED_TODAY:D3},evening:true,sourceProbes:{gmail:async()=>({set_up:true,ok:true})}});
 assert.deepEqual(fixed.failing,{});assert.equal(store.get('notifications','brief-evening-gmail')?.status,'resolved');
});

test('the evening run does not tell again what the morning check told and still waits for the owner',async t=>{
 const {root,store}=fixture(t);
 await checkConnections({store,day:D1,probes:stubs({mail:refused}),due:()=>({status:0,out:''})});
 const before=readNotices(store).length;
 const {told,failing}=await runConnectionCheck({root,home:root,env:{GODSPEED_TODAY:D1},evening:true,sourceProbes:{gmail:refused}});
 assert.deepEqual(told,[]);assert.ok(failing.gmail,'still known as failing');
 assert.equal(readNotices(store).length,before);
});

test('Telegram may write to the owner: one typing signal to the owner\'s chat, a refusal is a sign-in',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-connection-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 assert.deepEqual(await telegramSendProbe({home,env:{},fetcher:async()=>{throw Error('not asked');}})(),{set_up:false},'no bot, nothing to check');
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN='+TOKEN+'\nTELEGRAM_HOME_CHANNEL=271828\n');
 const asked=[];
 const answer=(status,body)=>async(url,init)=>{asked.push({url:String(url),body:JSON.parse(init.body)});return {ok:status===200,status,json:async()=>body};};
 assert.deepEqual(await telegramSendProbe({home,env:{},fetcher:answer(200,{ok:true,result:true})})(),{set_up:true,ok:true});
 assert.match(asked[0].url,/\/sendChatAction$/);assert.deepEqual(asked[0].body,{chat_id:'271828',action:'typing'});
 assert.deepEqual(await telegramSendProbe({home,env:{},fetcher:answer(403,{ok:false,error_code:403,description:'Forbidden: bot was blocked by the user'})})(),{set_up:true,ok:false,kind:'sign-in'});
 assert.deepEqual(await telegramSendProbe({home,env:{},fetcher:answer(502,{ok:false})})(),{set_up:true,ok:false,kind:'other'});
});
