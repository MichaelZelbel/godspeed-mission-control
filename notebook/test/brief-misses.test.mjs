// THE WEEKLY COUNT OF MISSED STORIES (2.0.0-beta.44, ticket 13, #1461). Once a week an AI searches the
// week's news in each area on its own, judges which stories touched the stake, and the program counts as
// missed every big story (or one a maker's own site carries) that matches nothing collected in those days,
// nothing a brief told and no earlier week's miss. The source that would have caught it is proposed (the
// outlet's feed, else the phrasing that found it) and, with --add, added; the next brief tells at most five.
// The AI, Hermes's web search and its feed reader are stand-ins; the clock is frozen and moves only when
// the program waits. Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefSources,removedSources,saveBriefSource,removeBriefSource,addItems} from '../core/brief-items.mjs';
import {saveArea,useWorldTools,feedReaderPath,SEARCH_GAP_MS} from '../core/brief-world.mjs';
import {saveStoryMemory,addressKey} from '../core/world-stories.mjs';
import {countMisses,missProvider,missesForBrief,missLine,markMissesTold,missesFile,weekOf,MISS_SEARCHES,MISS_READ_TOKENS,MISS_WRITE_TOKENS,PHRASING_TOKENS} from '../core/brief-misses.mjs';
import {callTokens,CHECK_OUTPUT_TOKENS,THINKING_TOKENS} from '../core/brief-writing.mjs';
import {NativeScheduler,missCountSchedule} from '../core/native-scheduler.mjs';
import {readNotebookRoutines,BRIEF_SCRIPT,BRIEF_MISSES_SCRIPT,BRIEF_MISSES_JOB} from '../core/notebook-routines.mjs';
import {routineFiles,writeRoutineFiles} from '../core/starting-routines.mjs';
import {briefing} from '../core/briefing.mjs';
import {runMisses,missArgs} from '../scripts/brief-misses.mjs';
import {sentNote} from './sent-brief.mjs';
import {thinkingAi,THINKING} from './thinking-ai.mjs';

// Sunday 13 December 2026, an hour after a brief at 08:00 Berlin time; ISO week 2026-50.
const NOW=new Date('2026-12-13T08:00:00Z'),WEEK='2026-50',DAY_MS=86400000;

function workspace(t,zone='Europe/Berlin'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-misses-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',timezone:zone});
 return {root,store,query:new QueryService(store)};
}

// Hermes as the program meets it: its feed reader (feed.py), its web search (web-search.py) and a frozen
// clock that moves only when the program waits. feeds: address -> {url, title}; answers(query) -> {results}.
function fakeHermes(t,root,{feeds={},answers=()=>({})}={}){
 const home=path.join(root,'fictional-hermes'),reader=feedReaderPath(home);
 fs.mkdirSync(path.dirname(reader),{recursive:true});fs.writeFileSync(reader,'# stand-in for the rss-feeds skill\n');
 const clock={ms:NOW.getTime()},calls={feed:[],search:[]};
 const run=async(executable,args,options={})=>{
  if(args[0]==='-I'&&String(args[1]).endsWith('brief-feed.py')&&args[2]===reader){
   const [,url]=args.slice(3);calls.feed.push(url);const feed=feeds[url];
   return feed?{code:0,stdout:JSON.stringify({format:'rss',title:feed.title,url:feed.url,entries:[]}),stderr:''}:{code:1,stdout:'',stderr:'no feed found at '+url+'; tried 9 candidates\n'};
  }
  if(args[0]==='-I'&&String(args[1]).endsWith('web-search.py')){
   const {query}=JSON.parse(options.input);calls.search.push({query,at:clock.ms});
   const a=answers(query)||{};
   const answer=a.refuse?{success:false,error:a.refuse}:{success:true,data:{web:(a.results||[]).map((r,i)=>({title:r.title,url:r.url,description:r.description||'',position:i+1}))}};
   return {code:0,stdout:JSON.stringify({ok:true,backend:'fictional-search',own_key:false,answer})+'\n',stderr:''};
  }
  throw Error('an unexpected program: '+executable+' '+args.join(' '));
 };
 t.after(useWorldTools({hermes:()=>({executable:'hermes',home,python:'python',source:null}),run,now:()=>clock.ms,sleep:async ms=>{clock.ms+=ms;}}));
 return {clock,calls};
}

// The AI stand-in: phrasings(area) answers the phrasing call, judge(results) the judgment. The judgment
// here names a story by the tag at the end of a result's description, "(robo4)"; "other" touches no stake.
function missAi({phrasings,judge=byTag,countTokens=null,by=null}){
 const provider=async input=>{
  provider.calls.push(input);
  const answer=input.kind==='brief-miss-phrasings'?'```json\n'+JSON.stringify({searches:phrasings(input.context.area)})+'\n```'
   :input.kind==='brief-miss-judgment'?JSON.stringify({stories:judge(input.context.results)}):null;
  if(answer===null)throw Error('an unexpected call: '+input.kind);
  provider.answers.push(answer);return answer;
 };
 provider.calls=[];provider.answers=[];
 if(countTokens)provider.countTokens=countTokens;
 if(by)provider.by=by;
 return provider;
}
function byTag(results){
 const stories=new Map();
 for(const r of results){const tag=/\((\w+)\)$/.exec(r.description)?.[1];if(!tag||tag==='other')continue;const key=r.area+'\n'+tag;if(!stories.has(key))stories.set(key,{area:r.area,title:tag,addresses:[]});stories.get(key).addresses.push(r.address);}
 return [...stories.values()];
}

const AREA={name:'Fictional Robots',stake:'I build a fictional robot kit and want to be heard on it.',languages:['en','ja']};
const EN_QUERY='fictional robot kit news',JA_QUERY='架空ロボット ニュース';
const result=(url,title,tag)=>({url,title,description:'Fictional coverage ('+tag+')'});
// Three stories reported by six outlets in two languages (big), a small one on a fan's blog, a small one on the
// maker's own site, and one that touches no stake.
const EN=[
 result('https://a-robonews.invalid/zentrix-robo-4','Zentrix Robo 4 gets a solar arm','robo4'),
 result('https://kitweekly.invalid/robo-4-solar','Zentrix shows Robo 4 with a solar arm','robo4'),
 result('https://makerdaily.invalid/hands-on-robo-4','Hands on with the Zentrix Robo 4','robo4'),
 result('https://a-robonews.invalid/zentrix-lyon','Zentrix opens a Lyon workshop','lyon'),
 result('https://kitweekly.invalid/lyon-workshop','Zentrix picks Lyon for its first workshop','lyon'),
 result('https://makerdaily.invalid/lyon','Inside the Zentrix workshop in Lyon','lyon'),
 result('https://a-robonews.invalid/kitbox-recall','Zentrix Kitbox recall reaches Osaka','osaka'),
 result('https://kitweekly.invalid/kitbox-osaka','Kitbox recall: Zentrix calls back an Osaka batch','osaka'),
 result('https://makerdaily.invalid/osaka-kitbox','Zentrix Kitbox owners in Osaka get refunds','osaka'),
 result('https://fanblog.invalid/robot-cat','A Zentrix fan builds a robot cat','cat'),
 result('https://zentrix.invalid/news/robo-4-firmware','Robo 4 firmware 2.1 is out','firmware'),
 result('https://valley.invalid/weather','Weather in the fictional valley','other'),
];
const JA=[
 result('https://jp-robo.invalid/robo4','Zentrix Robo 4 発表 ソーラーアーム搭載','robo4'),
 result('https://robo-jp.invalid/news/robo4','ZentrixのRobo 4、ソーラーアームを搭載','robo4'),
 result('https://gadget-jp.invalid/robo4-review','Zentrix Robo 4 レビュー','robo4'),
 result('https://jp-robo.invalid/lyon','Zentrix、Lyonに工房を開設','lyon'),
 result('https://robo-jp.invalid/news/lyon','ZentrixのLyon工房が始動','lyon'),
 result('https://gadget-jp.invalid/lyon','Zentrix Lyon 工房 オープン','lyon'),
 result('https://jp-robo.invalid/kitbox','Zentrix Kitbox リコール Osaka','osaka'),
 result('https://robo-jp.invalid/news/kitbox','ZentrixのKitbox、Osakaで回収','osaka'),
 result('https://gadget-jp.invalid/kitbox','Kitbox 回収 Zentrix Osaka','osaka'),
];
const MAKER_FEED={id:'fictional-robots-feed-maker',kind:'feed',label:'Zentrix news',area:'fictional-robots',url:'https://zentrix.invalid/feed.xml',site:'https://zentrix.invalid',maker:true};
const phrasingsOf=()=>[{lang:'en',query:EN_QUERY},{lang:'ja',query:JA_QUERY}];
const answersOf=query=>query===EN_QUERY?{results:EN}:query===JA_QUERY?{results:JA}:{};
const ROBO_NEWS={'https://a-robonews.invalid/':{url:'https://a-robonews.invalid/feed.xml',title:'Robo News'}};

// The area, the maker's feed, what was collected this week (Lyon, by an address with tracking added, and a
// mail and a note no count may see) and a story a brief told (Osaka).
function robotWorld(t,env){
 const {store,root}=env;
 saveArea(store,AREA);saveBriefSource(store,MAKER_FEED);
 addItems(root,{source:{id:MAKER_FEED.id,kind:'feed'},day:'2026-12-11',items:[{ref:'c-1',what:'Zentrix picks Lyon ¶ The fictional workshop.',link:'https://www.kitweekly.invalid/lyon-workshop?utm_source=feed',at:'2026-12-11T06:00:00Z'}],now:new Date('2026-12-11T06:00:00Z')});
 addItems(root,{source:{id:'gmail',kind:'mail'},day:'2026-12-12',items:[{ref:'m-1',what:'Fictional Anna: the secret garden plan is ready',from:'Fictional Anna',at:'2026-12-12T07:00:00Z'}],now:new Date('2026-12-12T07:00:00Z')});
 store.save('notes',{title:'Private fictional diary',content:'The secret garden plan.'});
 saveStoryMemory(root,{version:1,told:[{key:'st-told-osaka',area:'fictional-robots',links:[addressKey('https://jp-robo.invalid/kitbox')],signature:{titles:[],names:[]},first_seen:'2026-12-09T05:00:00.000Z',told_independent:3,told_primary:false,told_on:'2026-12-09'}],pending:[]});
}

test('a big story that touched the stake and reached no brief is missed with its outlet\'s feed; one collected or told is not; a small one counts only on a maker\'s own site; a dry run adds nothing',async t=>{
 const env=workspace(t),{store,root}=env;robotWorld(t,env);
 const fake=fakeHermes(t,root,{feeds:ROBO_NEWS,answers:answersOf});
 const provider=missAi({phrasings:phrasingsOf});
 const before=briefSources(store);
 const dry=await countMisses({store,now:NOW,provider});
 assert.equal(dry.dry_run,true);assert.equal(dry.week,WEEK);
 assert.deepEqual(dry.misses.map(m=>[m.title,m.outlet,m.primary,m.big,m.source.kind,m.source.added]),[
  ['Robo 4 firmware 2.1 is out','zentrix.invalid',true,false,'search',false],
  ['Zentrix Robo 4 gets a solar arm','a-robonews.invalid',false,true,'feed',false]]);
 assert.equal(dry.misses[1].independent,6);assert.deepEqual(dry.misses[1].languages,['en','ja']);
 assert.deepEqual(dry.misses[1].source,{id:dry.misses[1].source.id,kind:'feed',label:'Robo News',url:'https://a-robonews.invalid/feed.xml',site:'https://a-robonews.invalid',added:false},'its outlet\'s own feed');
 assert.deepEqual([dry.misses[0].source.query,dry.misses[0].source.lang],[EN_QUERY,'en'],'the maker\'s site already has its feed: the phrasing that found it');
 assert.equal(dry.caught,2,'Lyon was collected, Osaka was told');
 assert.equal(dry.not_big,1,'the robot cat is small and not on a maker\'s site');
 assert.ok(fake.calls.feed.includes('https://a-robonews.invalid/'),'Hermes\'s feed reader looked for the outlet\'s feed');
 // A dry run adds nothing and is never told; it keeps its own file.
 assert.deepEqual(briefSources(store),before,'a dry run adds no source');
 assert.ok(fs.existsSync(missesFile(root,WEEK,{dryRun:true})));assert.equal(fs.existsSync(missesFile(root,WEEK)),false);
 assert.deepEqual(missesForBrief(root,NOW,{store}),[]);
 // The AI saw only the area and its own search results, never the mail or the notebook.
 for(const call of provider.calls)assert.doesNotMatch(JSON.stringify(call),/secret garden|Fictional Anna|Zentrix news/);
 assert.deepEqual(Object.keys(provider.calls[0].context.area).sort(),['languages','name','stake']);
 assert.equal(dry.made_by,'main');assert.match(dry.note,/main AI made this count/);

 // With --add both sources are added at once, marked, and the next brief tells both.
 const added=await countMisses({store,now:NOW,provider,add:true});
 assert.equal(added.dry_run,false);assert.deepEqual(added.misses.map(m=>m.source.added),[true,true]);
 const fresh=briefSources(store).filter(s=>s.added_by==='miss-count');
 assert.deepEqual(fresh.map(s=>[s.kind,s.area,s.added_for]).sort(),[
  ['feed','fictional-robots','https://a-robonews.invalid/zentrix-robo-4'],
  ['search','fictional-robots','https://zentrix.invalid/news/robo-4-firmware']]);
 assert.equal(fresh.find(s=>s.kind==='feed').url,'https://a-robonews.invalid/feed.xml');
 const told=missesForBrief(root,NOW,{store});
 assert.deepEqual(told.map(m=>missLine(m,'en')),[
  'Missed this week: Robo 4 firmware 2.1 is out (zentrix.invalid). Added "fictional robot kit news" so it is caught next time.',
  'Missed this week: Zentrix Robo 4 gets a solar arm (a-robonews.invalid). Added Robo News so it is caught next time.']);
 assert.match(missLine(told[1],'de'),/^Diese Woche verpasst: Zentrix Robo 4 gets a solar arm \(a-robonews\.invalid\)\. Neu dazu: Robo News/);
 assert.equal(markMissesTold(root,[told[0]],'2026-12-14'),1);
 assert.deepEqual(missesForBrief(root,NOW,{store}).map(m=>m.title),['Zentrix Robo 4 gets a solar arm'],'a told miss is not told again');

 // Next week the same two stories come up again: they were found last week and are not missed twice.
 addItems(root,{source:{id:MAKER_FEED.id,kind:'feed'},day:'2026-12-18',items:[{ref:'c-2',what:'Zentrix picks Lyon',link:'https://kitweekly.invalid/lyon-workshop',at:'2026-12-18T06:00:00Z'}],now:new Date('2026-12-18T06:00:00Z')});
 const next=await countMisses({store,now:new Date(NOW.getTime()+7*DAY_MS),provider,add:true});
 assert.equal(next.week,'2026-51');assert.deepEqual(next.misses,[]);assert.equal(next.known,2);
});

// Removing a source the count added is how the person declines it: the count never adds it again, nor any other they removed.
test('a source the person removed is never proposed or added again, and its removal is kept',async t=>{
 const env=workspace(t),{store,root}=env;robotWorld(t,env);fakeHermes(t,root,{feeds:ROBO_NEWS,answers:answersOf});
 const provider=missAi({phrasings:phrasingsOf});
 const first=await countMisses({store,now:NOW,provider,add:true});
 const feed=first.misses.find(m=>m.source.kind==='feed').source.id,search=first.misses.find(m=>m.source.kind==='search').source.id;
 removeBriefSource(store,feed);
 // A week later the same story is missed again (nothing caught it): the phrasing that found it is proposed instead of the removed feed.
 fs.rmSync(missesFile(root,WEEK));
 const again=await countMisses({store,now:new Date(NOW.getTime()+7*DAY_MS),provider,add:true});
 const robo=again.misses.find(m=>m.title==='Zentrix Robo 4 gets a solar arm');
 assert.equal(robo.source.kind,'search');assert.notEqual(robo.source.id,feed);
 assert.ok(!briefSources(store).some(s=>s.id===feed),'the removed feed stays removed');assert.ok(removedSources(store).includes(feed),'and its removal is kept');
 // With both of its sources removed nothing is added, and the count says why.
 removeBriefSource(store,robo.source.id);removeBriefSource(store,search);
 fs.rmSync(missesFile(root,'2026-51'));
 const third=await countMisses({store,now:new Date(NOW.getTime()+14*DAY_MS),provider,add:true});
 const none=third.misses.find(m=>m.title==='Zentrix Robo 4 gets a solar arm');
 assert.equal(none.source,null);assert.match(none.no_source,/one you removed/);
 for(const id of [feed,search,robo.source.id])assert.ok(!briefSources(store).some(s=>s.id===id)&&removedSources(store).includes(id),id);
});

test('the backup AI makes the count when provider-backup.json exists; without it the main AI does, and its file says so',async t=>{
 const env=workspace(t),{store,root}=env;robotWorld(t,env);fakeHermes(t,root,{feeds:ROBO_NEWS,answers:answersOf});
 const main=missAi({phrasings:phrasingsOf}),backup=missAi({phrasings:phrasingsOf});
 fs.mkdirSync(store.state,{recursive:true});
 fs.writeFileSync(path.join(store.state,'provider-backup.json'),JSON.stringify({url:'https://backup.invalid/v1/chat/completions',key:'fictional-backup-key',model:'fictional-model'}));
 let given=null;
 const provider=missProvider(store,{main,backup:endpoint=>{given=endpoint;return backup;}});
 assert.equal(provider.by,'backup');assert.deepEqual(given,{url:'https://backup.invalid/v1/chat/completions',key:'fictional-backup-key',model:'fictional-model'});
 const count=await countMisses({store,now:NOW,provider});
 assert.equal(count.made_by,'backup');assert.equal(count.note,undefined);
 assert.equal(main.calls.length,0,'the main AI is not asked');assert.equal(backup.calls.length,2,'one phrasing call for the one area, one judgment');
 assert.equal(missProvider(store,{main}).by,'backup','the default reaches the backup through the notebook\'s own AI connection');
 fs.rmSync(path.join(store.state,'provider-backup.json'));
 const fallback=missProvider(store,{main,backup:()=>{throw Error('no backup is connected');}});
 assert.equal(fallback.by,'main');
 const second=await countMisses({store,now:NOW,provider:fallback});
 assert.equal(second.made_by,'main');assert.equal(second.note,'No backup AI is connected, so the main AI made this count, not a second one.');
 assert.equal(missProvider(store,{main:null}),null,'no AI, no count');
});

test('at most 36 searches a week, 20 seconds apart on the frozen clock, in turns over areas and languages, never using an area\'s daily searches',async t=>{
 const {store,root}=workspace(t);
 for(const name of ['Fictional Robots','Fictional Gardens','Fictional Boats'])saveArea(store,{name,stake:'I write about '+name.toLowerCase()+'.',languages:['en','ja','de']});
 const fake=fakeHermes(t,root,{answers:query=>({results:[result('https://news.invalid/'+encodeURIComponent(query),'Fictional result for '+query,'other')]})});
 // Seven phrasings per language: the seventh is never kept.
 const provider=missAi({phrasings:area=>area.languages.flatMap(({code})=>Array.from({length:7},(_,i)=>({lang:code,query:area.name+' '+code+' '+(i+1)})))});
 const count=await countMisses({store,now:NOW,provider});
 assert.equal(fake.calls.search.length,MISS_SEARCHES);assert.equal(count.searches.made,36);assert.equal(count.searches.made_this_week,36);
 assert.equal(count.searches.left_out,3*3*6-36,'54 phrasings, 18 not searched');
 for(let i=1;i<fake.calls.search.length;i++)assert.ok(fake.calls.search[i].at-fake.calls.search[i-1].at>=SEARCH_GAP_MS,'search '+i+' waited 20 seconds');
 assert.deepEqual(count.areas.map(a=>[a.id,a.phrasings,a.searched]),[['fictional-robots',18,12],['fictional-gardens',18,12],['fictional-boats',18,12]]);
 // Every language of every area had its first phrasings searched before any had a fifth.
 assert.deepEqual(fake.calls.search.slice(0,9).map(c=>c.query.split(' ').slice(-2).join(' ')).sort(),['de 1','de 1','de 1','en 1','en 1','en 1','ja 1','ja 1','ja 1']);
 assert.ok(!fake.calls.search.some(c=>/ (5|6|7)$/.test(c.query)));
 // The areas' own searches of the day are untouched.
 const day=path.join(root,'.godspeed','brief-world','2026-12-13');
 assert.equal(fs.existsSync(path.join(day,'searches.json')),false,'the count used none of the day\'s searches');
 // A second count the same week makes none; the next week has 36 again.
 const again=await countMisses({store,now:new Date(NOW.getTime()+3600000),provider});
 assert.equal(again.searches.made,0);assert.equal(again.searches.left_out,54);assert.equal(fake.calls.search.length,36);
 const nextWeek=await countMisses({store,now:new Date(NOW.getTime()+7*DAY_MS),provider});
 assert.equal(nextWeek.searches.made,36);
 // Dry runs have a weekly 36 of their own: the routine's count in the same week still has all of its.
 const real=await countMisses({store,now:new Date(NOW.getTime()+7*DAY_MS+3600000),provider,add:true});
 assert.equal(real.searches.made,36);assert.equal(real.searches.made_this_week,36);
});

test('what the count may read cuts the results before sending and says how many it left out; what it may write bounds every call',async t=>{
 const {store,root}=workspace(t);saveArea(store,{name:'Fictional Robots',stake:'My fictional robot kit.',languages:['en']});
 const long='A long fictional description of the week. '.repeat(14);
 fakeHermes(t,root,{answers:query=>({results:Array.from({length:20},(_,i)=>({url:'https://news'+i+'.invalid/'+encodeURIComponent(query),title:'Fictional story '+i+' for '+query+', '+'told at fictional length '.repeat(9),description:long+'(other)'}))})});
 // One token per character: 120 results of about 1,100 characters are far more than 100,000 tokens.
 const provider=missAi({phrasings:()=>Array.from({length:6},(_,i)=>({lang:'en',query:'fictional robots '+(i+1)})),countTokens:text=>text.length});
 const count=await countMisses({store,now:NOW,provider});
 assert.equal(count.results.found,120);assert.ok(count.results.read>0&&count.results.read<120,'cut: '+count.results.read);
 assert.equal(count.results.left_out,120-count.results.read);
 assert.equal(count.results.note,count.results.left_out+' of 120 search results were left out, so that the count reads at most 100,000 tokens.');
 const judgment=provider.calls.find(c=>c.kind==='brief-miss-judgment');
 assert.equal(judgment.context.results.length,count.results.read,'only what fits was sent');
 // What it read is what it sent, and less than two results' worth was left unread.
 const sent=provider.calls.reduce((sum,call)=>sum+callTokens(call,provider),0);
 assert.equal(count.tokens.read,sent);assert.ok(count.tokens.read<=MISS_READ_TOKENS);
 assert.ok(MISS_READ_TOKENS-count.tokens.read<2*JSON.stringify(judgment.context.results[0]).length,'the longest list that fits: '+count.tokens.read);
 const phrasing=provider.calls[0];
 // Writing: each call is asked for what is left, the phrasings at most 300, so the count's answers never pass
 // 3,000; each call may write a check's room for thinking more, and never less than a check (ticket 31).
 const asked=MISS_WRITE_TOKENS-provider.answers[0].length;
 assert.match(phrasing.contract,/ Answer in at most 300 tokens\.$/);assert.equal(phrasing.max_tokens,CHECK_OUTPUT_TOKENS);
 assert.ok(phrasing.max_tokens>=PHRASING_TOKENS+THINKING_TOKENS);
 assert.match(judgment.contract,new RegExp(' Answer in at most '+asked.toLocaleString('en')+' tokens\\.$'));
 assert.equal(judgment.max_tokens,asked+THINKING_TOKENS);
 assert.equal(count.tokens.written,provider.answers.reduce((sum,answer)=>sum+answer.length,0));assert.ok(count.tokens.written<=MISS_WRITE_TOKENS);
 assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(missesFile(root,WEEK,{dryRun:true}),'utf8')).tokens),['read','written','read_limit','written_limit'],'its file says what it cost');
});

// A MODEL THAT THINKS BEFORE IT ANSWERS (ticket 31, #1517). Until then the phrasings had 300 tokens a call, and
// a model that spends part of the limit thinking left nothing to search; both answers were read only when the
// whole answer was JSON. The AI here is the stand-in of thinking-ai.mjs behind the Settings connection.
test('a model that thinks before it answers still gives the count its phrasings and its judgment, each read with sentences around its JSON',async t=>{
 const env=workspace(t),{store,root}=env;robotWorld(t,env);
 const fake=fakeHermes(t,root,{feeds:ROBO_NEWS,answers:answersOf});
 const {calls,provider}=await thinkingAi(t,input=>input.kind==='brief-miss-phrasings'
  ?'These are the searches I would make this week:\n```json\n'+JSON.stringify({searches:phrasingsOf()},null,2)+'\n```\nEach is a few words, as asked.'
  :'I read every {result} against its stake. '+JSON.stringify({stories:byTag(input.context.results)})+' The rest touch no stake.');
 const count=await countMisses({store,now:NOW,provider});
 assert.deepEqual(count.areas.map(a=>[a.id,a.phrasings,a.error,a.answer_problem]),[['fictional-robots',2,undefined,undefined]]);
 assert.equal(fake.calls.search.length,2,'both phrasings were searched');
 assert.equal(count.judgment.error,undefined);assert.ok(count.judgment.stories>0);
 assert.deepEqual(count.misses.map(m=>m.title),['Robo 4 firmware 2.1 is out','Zentrix Robo 4 gets a solar arm'],'the same misses as from a model that answers at once');
 const [phrasing,judgment]=calls;
 assert.deepEqual(calls.map(c=>c.kind),['brief-miss-phrasings','brief-miss-judgment']);
 // Each call leaves room for the thinking and the answer it is asked for.
 assert.match(phrasing.input.contract,/ Answer in at most 300 tokens\.$/);assert.ok(phrasing.max_tokens-THINKING>=PHRASING_TOKENS,'phrasings: '+phrasing.max_tokens);
 const asked=Number(/ Answer in at most ([\d,]+) tokens\.$/.exec(judgment.input.contract)[1].replace(/,/g,''));
 assert.ok(asked>0&&judgment.max_tokens-THINKING>=asked,'judgment: '+judgment.max_tokens+' for '+asked);
 assert.ok(count.tokens.written<=MISS_WRITE_TOKENS,'the answers still keep to what the count may write');
});

test('an answer with no JSON in it leaves that step without, as before, and the count keeps why',async t=>{
 const {store,root}=workspace(t);
 for(const name of ['Fictional Robots','Fictional Gardens','Fictional Boats'])saveArea(store,{name,stake:'I write about '+name.toLowerCase()+'.',languages:['en']});
 fakeHermes(t,root,{answers:query=>query===EN_QUERY?{results:EN}:{}});
 const said={'fictional-robots':JSON.stringify({searches:[{lang:'en',query:EN_QUERY}]}),'fictional-gardens':'','fictional-boats':'```json\n{"searches":[{"lang":"en","query":"fictional bo'};
 const provider=async input=>input.kind==='brief-miss-phrasings'?said[input.context.area.name.toLowerCase().replace(' ','-')]:'The fictional results touch no stake this week.';
 const count=await countMisses({store,now:NOW,provider});
 assert.deepEqual(count.areas.map(a=>[a.id,a.phrasings,a.error??null,a.answer_problem??null]),[
  ['fictional-robots',1,null,null],
  ['fictional-gardens',0,'The AI gave no search phrasings that could be used.','empty'],
  ['fictional-boats',0,'The AI gave no search phrasings that could be used.','cut-off']]);
 assert.deepEqual(count.judgment,{stories:0,error:'The AI\'s judgment could not be used: Its answer could not be read.',answer_problem:'no-json'});
 assert.deepEqual(count.misses,[]);
 // Phrasings in other languages only are no answer problem: the answer was read, and none could be used.
 const other=await countMisses({store,areas:['fictional-gardens'],now:new Date(NOW.getTime()+7*DAY_MS),provider:async input=>input.kind==='brief-miss-phrasings'?JSON.stringify({searches:[{lang:'xx',query:'fictional'}]}):'{"stories":[]}'});
 assert.deepEqual(other.areas.map(a=>[a.error,a.answer_problem]),[['The AI gave no search phrasings that could be used.',undefined]]);
});

// THE NEXT BRIEF. A count of the past week as the routine leaves it, with seven misses whose sources were
// added and one whose source the person removed since.
const HEALTH='There are no fresh health observations to report.';
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
test('the next brief tells at most five misses, each as one line of its own after its other lines, and marks them told once it is sent',async t=>{
 const env=workspace(t,'UTC'),{store,root}=env;
 const titles=['Zentrix Robo 4 gets a solar arm','Zentrix Robo 4 発表 ソーラーアーム搭載','Kitbox recall reaches Osaka','A fictional robot fair opens in Lyon','Fictional servo prices fall','Fictional kit makers merge','A fictional robot league starts','A fictional source that was removed'];
 const misses=titles.map((title,i)=>({key:'st-miss-'+i,area:'fictional-robots',title,outlet:'outlet'+i+'.invalid',link:'https://outlet'+i+'.invalid/story',addresses:['outlet'+i+'.invalid/story'],signature:{titles:[],names:[]},big:true,primary:false,independent:6,countries:[],languages:['en','ja'],found_by:[],
  source:{id:'fictional-robots-feed-'+i,kind:'feed',label:'Outlet '+i,url:'https://outlet'+i+'.invalid/feed.xml',site:'https://outlet'+i+'.invalid',added:true}}));
 // Switched off here, so the brief's collection does not try to read them.
 for(const miss of misses.slice(0,7))saveBriefSource(store,{id:miss.source.id,kind:'feed',label:miss.source.label,enabled:false,area:'fictional-robots',url:miss.source.url,site:miss.source.site,added_by:'miss-count',added_for:miss.link});
 fs.mkdirSync(path.dirname(missesFile(root,WEEK)),{recursive:true});
 fs.writeFileSync(missesFile(root,WEEK),JSON.stringify({version:1,week:WEEK,counted_at:NOW.toISOString(),days:7,dry_run:false,made_by:'backup',misses:[misses[7],...misses.slice(0,7)],told:[]}));
 const now=new Date('2026-12-14T07:00:00Z'),calls=[];
 const provider=async input=>{calls.push(input);if(input.kind==='brief-verification')return pass;return JSON.stringify({main:[],world:[],day:[{text:'Your fictional robot kit sold two more boxes.',cites:[]},{text:HEALTH,cites:['health']}],triage:[],more:0});};
 const result=await briefing({id:'brief-misses'},{store,query:env.query,provider,now});
 const note=sentNote(store,result),lines=note.content.split('\n');
 const said=lines.filter(line=>line.startsWith('Missed this week: '));
 assert.deepEqual(said,misses.slice(0,5).map(m=>missLine(m,'en')),'five, in the count\'s order, word for word:\n'+note.content);
 assert.ok(said.includes('Missed this week: Zentrix Robo 4 発表 ソーラーアーム搭載 (outlet1.invalid). Added Outlet 1 so it is caught next time.'),'a title in another language stays');
 assert.ok(lines.indexOf(said[0])>lines.indexOf(HEALTH),'after the writer\'s own lines');
 assert.equal(calls.filter(c=>c.kind==='morning-brief').length,1);
 assert.ok(!JSON.stringify(calls.find(c=>c.kind==='morning-brief').context).includes('Missed this week'),'the writer is not given them to write again');
 assert.ok(calls.filter(c=>c.kind==='brief-verification').every(c=>c.contract.includes('The lines that begin with "Missed this week:" are written by the program from the weekly count of missed stories')&&!c.contract.includes('Zentrix')),'the check is told which lines are the program\'s, with no title from the web in its instructions');
 // Told once the brief was sent: the next brief has the two left.
 assert.deepEqual(JSON.parse(fs.readFileSync(missesFile(root,WEEK),'utf8')).told.map(t=>[t.key,t.told_on]),misses.slice(0,5).map(m=>[m.key,'2026-12-14']));
 assert.deepEqual(missesForBrief(root,now,{store}).map(m=>m.key),['st-miss-5','st-miss-6']);
 // A count older than two weeks is no longer told.
 assert.deepEqual(missesForBrief(root,new Date(NOW.getTime()+15*DAY_MS),{store}),[]);
});

// THE ROUTINE: "Brief miss count", Sundays one hour after the brief, made, moved, paused and removed with it.
function fakeScheduler(home){
 let serial=0;const calls=[],file=path.join(home,'cron','jobs.json'),read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).jobs:[],write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs}));};
 const run=async(exe,args)=>{
  calls.push(args);const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];},jobs=read();
  if(verb==='create')jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:rest.includes('--no-agent'),deliver:flag('--deliver'),failure_deliver:flag('--failure-deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),catch_up:flag('--catch-up')==='on',enabled:true,state:'scheduled'});
  if(verb==='edit'){const job=jobs.find(j=>j.id===rest[0]);if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});if(flag('--timezone'))job.timezone=flag('--timezone');}
  if(verb==='pause'||verb==='resume')jobs.find(j=>j.id===rest[0]).enabled=verb==='resume';
  write(verb==='remove'?jobs.filter(j=>j.id!==rest[0]):jobs);
  return {stdout:''};
 };
 return {run,calls,jobs:read};
}
test('the Brief miss count routine runs on Sundays an hour after the brief, in its zone, and moves, pauses and goes with it',async t=>{
 const {root,store}=workspace(t,'Asia/Tokyo'),home=path.join(root,'.hermes-home');
 fs.mkdirSync(path.join(root,'skills','morning-brief'),{recursive:true});fs.writeFileSync(path.join(root,'skills','morning-brief','SKILL.md'),'# Morning brief\n');
 const hermes=fakeScheduler(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});
 const brief=()=>hermes.jobs().find(j=>j.script===BRIEF_SCRIPT),count=()=>hermes.jobs().find(j=>j.script===BRIEF_MISSES_SCRIPT);
 await scheduler.setNotifications({daily:{enabled:true,time:'06:45'}});
 const made=count();
 assert.deepEqual([made.name,made.schedule.expr,made.no_agent,made.deliver,made.failure_deliver,made.workdir,made.timezone,made.catch_up,made.enabled],[BRIEF_MISSES_JOB,'45 7 * * 0',true,'local','local',root,'Asia/Tokyo',true,true]);
 assert.deepEqual(readNotebookRoutines(store).jobs.find(e=>e.key==='brief-misses')?.id,made.id,'recorded with the notebook\'s routines');
 assert.match(fs.readFileSync(path.join(home,'scripts',BRIEF_MISSES_SCRIPT),'utf8'),/main\("brief-misses"\)/);
 const config=JSON.parse(fs.readFileSync(path.join(home,'scripts','godspeed-routines.json'),'utf8'));
 assert.ok(fs.existsSync(config.brief_misses)&&/brief-misses\.mjs$/.test(config.brief_misses),'its script runs the count: '+config.brief_misses);
 // Moved, paused and resumed with the brief, never made twice.
 await scheduler.setNotifications({daily:{enabled:true,time:'23:30'}});
 assert.equal(count().schedule.expr,'30 0 * * 1','a brief at 23:30 has its count on Monday just after midnight');
 assert.equal(hermes.jobs().filter(j=>j.script===BRIEF_MISSES_SCRIPT).length,1);
 await scheduler.control({id:brief().id,paused:true});assert.equal(count().enabled,false);
 await scheduler.control({id:brief().id,paused:false});assert.equal(count().enabled,true);
 // It keeps the brief's zone when the zone changes.
 store.save('settings',{...store.get('settings','installation'),timezone:'Europe/Berlin'});
 assert.ok((await scheduler.followBriefZone()).includes(count().id));assert.equal(count().timezone,'Europe/Berlin');
 // The brief goes: so does it, and its record.
 await hermes.run('hermes',['cron','remove',brief().id]);
 await scheduler.followCollectionQuietly();
 assert.equal(count(),undefined);assert.equal(readNotebookRoutines(store).jobs.some(e=>e.key==='brief-misses'),false);
 // The rule itself.
 assert.equal(missCountSchedule('0 9 * * *'),'0 10 * * 0');
 assert.equal(missCountSchedule('30 9 * * 1,2,3,4,5'),'30 10 * * 0','Sundays whatever the brief\'s days');
 assert.equal(missCountSchedule('0 7,18 * * *'),'0 8 * * 0','an hour after its first time of the day');
 assert.equal(missCountSchedule('1440m'),null,'a brief without a time of day has none');
});

const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;
test('the routine\'s script runs the count with --add and says nothing',{skip:!havePython&&'no Python here'},t=>{
 const {root}=workspace(t),home=path.join(root,'.hermes-home');
 const files=routineFiles({root,home,state:path.join(root,'.godspeed'),timezone:'Europe/Berlin'}),stand=path.join(root,'stand-in-brief-misses.mjs'),seen=path.join(root,'seen.json');
 fs.writeFileSync(stand,"import fs from 'node:fs';fs.writeFileSync("+JSON.stringify(seen)+",JSON.stringify({argv:process.argv.slice(2),workspace:process.env.GODSPEED_WORKSPACE||null}));console.log('a line of its own log');");
 files['godspeed-routines.json']=JSON.stringify({...JSON.parse(files['godspeed-routines.json']),brief_misses:stand});
 writeRoutineFiles(home,files);
 const run=spawnSync(python,[path.join(home,'scripts',BRIEF_MISSES_SCRIPT)],{cwd:path.join(home,'scripts'),encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'},timeout:120000});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'','it sends nothing');
 assert.deepEqual(JSON.parse(fs.readFileSync(seen,'utf8')).argv,['--add']);
});

test('the command is a dry run unless --add, prints the count with --json, and does nothing before an area is named',async t=>{
 assert.deepEqual(missArgs(['--days','7','--area','personal-ai','--languages','en,de,ja','--json']),{days:7,area:'personal-ai',languages:['en','de','ja'],json:true,add:false});
 assert.equal(missArgs(['--add']).add,true);assert.equal(missArgs(['--add','--dry-run']).add,false);
 assert.throws(()=>missArgs(['--everything']),/Unknown word --everything/);assert.throws(()=>missArgs(['--days']),/--days needs a value/);
 {
  const {root}=workspace(t);
  const {count,text}=await runMisses({root,argv:[],now:NOW});
  assert.equal(count,null);assert.match(text,/No areas to count yet/);assert.equal(fs.existsSync(path.join(root,'.godspeed','brief-world','misses')),false);
 }
 const env=workspace(t),{store,root}=env;robotWorld(t,env);fakeHermes(t,root,{feeds:ROBO_NEWS,answers:answersOf});
 const before=briefSources(store);
 const {text}=await runMisses({root,argv:['--days','7','--languages','en,ja','--json'],now:NOW,provider:missAi({phrasings:phrasingsOf,by:'backup'})});
 const printed=JSON.parse(text);
 assert.equal(printed.dry_run,true);assert.equal(printed.made_by,'backup');assert.equal(printed.misses.length,2);
 assert.deepEqual(briefSources(new Store(root,{device:'pc'})),before,'nothing added by the command\'s default');
 const plain=(await runMisses({root,argv:['--add'],now:NOW,provider:missAi({phrasings:phrasingsOf})})).text;
 assert.match(plain,/^Missed stories: 2\.$/m);assert.match(plain,/^- Zentrix Robo 4 gets a solar arm \(a-robonews\.invalid, fictional-robots\): the feed https:\/\/a-robonews\.invalid\/feed\.xml, added\.$/m);
 assert.match(plain,/^Searches: 2 made, 2 of 36 this week\.$/m,'the dry run before it used none of the routine\'s searches');
 assert.match(plain,/^Tokens: [\d,]+ of 100,000 read, [\d,]+ of 3,000 written\.$/m);
 assert.match(plain,/^No backup AI is connected, so the main AI made this count, not a second one\.$/m);assert.doesNotMatch(plain,/Made by/,'said once');
 assert.equal(weekOf('2026-12-13'),WEEK);assert.equal(weekOf('2027-01-01'),'2026-53');
});
