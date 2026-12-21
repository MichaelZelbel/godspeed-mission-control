// THE WORLD, IN THE PERSON'S AREAS (2.0.0-beta.44, ticket 12, #1460). The person names the areas they
// follow and what is at stake for them; Godspeed proposes where to look (one AI call), keeps a site only
// when Hermes's feed reader finds its feed and at most two search phrasings per language, and saves
// nothing until the person confirms. Feeds are read with Hermes's feed.py, searches with Hermes's own
// web search, at most 6 per area a day, 20 seconds apart, each query's answer kept for the day, and a
// refusal said, never quiet. Hermes's feed.py, its web search and the AI are stand-ins here; the clock
// is frozen and moves only when the program waits. Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {runChild} from '../core/child-process.mjs';
import {briefSources,readItems,readStatus,saveBriefSource} from '../core/brief-items.mjs';
import {collectAll} from '../scripts/brief-collect.mjs';
import {saveArea,removeArea,briefAreas,proposeSources,confirmSources,previewArea,worldForBrief,useWorldTools,feedReaderPath,searchSource,readFeed,
 RSS_FEEDS_SKILL,SEARCH_GAP_MS,TITLE_END,PROPOSAL_TOKENS} from '../core/brief-world.mjs';
import {CHECK_OUTPUT_TOKENS,worldView,checkContext,givenLinks} from '../core/brief-writing.mjs';
import {publisherPublication,publicationFreshness,readPublisherPublication} from '../core/brief-publication.mjs';
import {renderBrief} from '../core/brief-shape.mjs';
import {withoutReleaseTiming} from '../core/brief-language.mjs';
import {thinCheck} from '../core/briefing-news.mjs';
import {thinkingAi,THINKING} from './thinking-ai.mjs';

const NOW='2026-12-10T05:00:00Z',DAY_MS=86400000;
const later=(at,ms)=>new Date(Date.parse(at)+ms).toISOString();

const workspace=(t,language)=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-world-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin',...(language?{language}:{})});
 return {root,store,query:new QueryService(store)};
};

// Hermes as the program meets it: its feed reader (feed.py) and its web search (web-search.py), each a
// program that answers like the real one; the skill install; and a frozen clock that moves only when
// the program waits. feeds: address -> {url?, title, entries} or 'none' (a site without a feed).
// answers: query -> {results} | {refuse} | {own_key}.
function fakeHermes(t,root,{feeds={},answers={},installed=true,publisher=async()=>null}={}){
 const home=path.join(root,'fictional-hermes'),reader=feedReaderPath(home);
 const install=()=>{fs.mkdirSync(path.dirname(reader),{recursive:true});fs.writeFileSync(reader,'# stand-in for the rss-feeds skill\n');};
 if(installed)install();
 const clock={ms:Date.parse(NOW)},calls={install:[],feed:[],search:[]};
 const feedPy=args=>{
  calls.feed.push(args);
  const url=args[1],feed=feeds[url];
  if(feed==='none')return {code:1,stdout:'',stderr:'no feed found at '+url+'; tried 9 candidates\n'};
  if(!feed)return {code:2,stdout:'',stderr:'HTTP 404 for '+url+'\n'};
  return {code:0,stdout:JSON.stringify({format:'atom',title:feed.title||'A fictional feed',url:feed.url||url,entries:feed.entries||[]},null,2),stderr:''};
 };
 const webSearch=input=>{
  const {query,limit}=JSON.parse(input);calls.search.push({query,limit,at:clock.ms});
  const a=(typeof answers==='function'?answers(query):answers[query])||{};
  // A helper that died half way (nothing to read), or one that could not load Hermes's web search at all.
  if(a.fail)return {code:1,stdout:'',stderr:'Traceback (most recent call last): a fictional failure\n'};
  if(a.unloaded)return {code:3,stdout:JSON.stringify({ok:false,error:'Hermes\'s web search could not be loaded (ImportError).'})+'\n',stderr:''};
  const answer=a.refuse?{success:false,error:a.refuse}:{success:true,data:{web:(a.results||[]).map((r,i)=>({title:r.title,url:r.url,description:r.description||'',position:i+1}))}};
  return {code:0,stdout:'a log line of the fictional Hermes\n'+JSON.stringify({ok:true,backend:a.backend??null,own_key:a.own_key===true,answer})+'\n',stderr:''};
 };
 const run=async(executable,args,options={})=>{
  if(args[0]==='skills'){calls.install.push(args);install();return {code:0,stdout:'Installed: research/rss-feeds\n',stderr:''};}
  if(args[0]==='-I'&&String(args[1]).endsWith('brief-feed.py')&&args[2]===reader)return feedPy(args.slice(3));
  if(args[0]==='-I'&&String(args[1]).endsWith('web-search.py'))return webSearch(options.input);
  throw Error('an unexpected program: '+executable+' '+args.join(' '));
 };
 t.after(useWorldTools({hermes:()=>({executable:'hermes',home,python:'python',source:null}),run,publisher,now:()=>clock.ms,sleep:async ms=>{clock.ms+=ms;}}));
 return {home,reader,clock,calls};
}
const ai=answer=>{const provider=async input=>{provider.calls.push(input);return '```json\n'+JSON.stringify(answer)+'\n```';};provider.calls=[];return provider;};
const entry=(n,published,more={})=>({title:'Fictional robot news '+n,link:'https://maker.invalid/blog/'+n,published,published_at:published,author:null,summary:'What happened in fictional story '+n+'.',...more});
const today=()=>'2026-12-10';

test('a proposal keeps the site with a feed, drops a feedless site and a Google News address, keeps two of three phrasings, and saves nothing until confirmed',async t=>{
 const {root,store}=workspace(t);
 const fake=fakeHermes(t,root,{feeds:{
  'https://maker.invalid/blog':{url:'https://maker.invalid/blog/feed.xml',title:'Maker blog'},
  'https://quiet.invalid/':'none',
 }});
 const area=saveArea(store,{name:'Fictional Robots',stake:'I build a fictional robot kit and want to be heard on it.'});
 assert.deepEqual(area,{id:'fictional-robots',name:'Fictional Robots',stake:'I build a fictional robot kit and want to be heard on it.',languages:['en']});
 const provider=ai({sites:[
  {url:'https://maker.invalid/blog',name:'Maker blog',maker:true},
  {url:'https://quiet.invalid/',name:'A quiet site',maker:false},
  {url:'https://news.google.com/rss/search?q=fictional+robots',name:'Google News',maker:false},
 ],searches:[{lang:'en',query:'fictional robot kit'},{lang:'en',query:'home robot news'},{lang:'en',query:'robot kit release'}]});
 const proposal=await proposeSources(area.id,{provider,store,now:new Date(NOW)});
 assert.equal(provider.calls.length,1,'one AI call');
 assert.deepEqual(provider.calls[0].context.area,{name:'Fictional Robots',stake:'I build a fictional robot kit and want to be heard on it.',languages:[{code:'en',name:'English'}]},'the AI hears only the area');
 assert.deepEqual(proposal.sources.map(s=>[s.kind,s.url||s.query,s.maker??null]),[
  ['feed','https://maker.invalid/blog/feed.xml',true],['search','fictional robot kit',null],['search','home robot news',null]]);
 assert.equal(proposal.sources[0].site,'https://maker.invalid/blog');
 assert.deepEqual(proposal.dropped.map(d=>[d.url||d.query,d.reason]),[
  ['https://news.google.com/rss/search?q=fictional+robots','news-aggregator'],['https://quiet.invalid/','no-feed'],['robot kit release','too-many']]);
 assert.ok(!fake.calls.feed.some(args=>args.some(a=>String(a).includes('news.google.com'))),'a Google News address is never read');
 assert.deepEqual(fake.calls.feed.map(args=>args.slice(0,1).concat(args.slice(2))),[['read','--limit','1','--json'],['read','--limit','1','--json']]);
 assert.deepEqual(briefSources(store).map(s=>s.id),['watch'],'nothing is saved before the person confirms');
 const saved=confirmSources(store,area.id,proposal.sources);
 assert.deepEqual(saved.map(s=>s.id),proposal.sources.map(s=>s.id));
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id).map(s=>[s.kind,s.label]),[['feed','Maker blog'],['search','fictional robot kit'],['search','home robot news']]);
 assert.throws(()=>confirmSources(store,area.id,[{kind:'feed',url:'https://news.google.com/rss/search?q=robots'}]),/Google News and Bing News/);
 assert.throws(()=>confirmSources(store,area.id,[{kind:'feed',url:'https://www.bing.com/news/search?q=robots&format=rss'}]),/Google News and Bing News/);
 assert.throws(()=>confirmSources(store,'no-such-area',[]),/Save the area first/);
});

// Ticket 31 (#1517): the proposal is asked for a short answer and may think on top of it, and its answer is read
// as the brief's checks read theirs. Until then it had no limit of its own and only a whole answer with its fence
// taken off was read. The AI here is the stand-in of thinking-ai.mjs behind the Settings connection.
test('a proposal from a model that thinks before it answers, with sentences around its JSON, is read, and saves nothing',async t=>{
 const {root,store}=workspace(t);
 fakeHermes(t,root,{feeds:{'https://maker.invalid/blog':{url:'https://maker.invalid/blog/feed.xml',title:'Maker blog'}}});
 const area=saveArea(store,{name:'Fictional Robots',stake:'I build a fictional robot kit and want to be heard on it.'});
 const said={sites:[{url:'https://maker.invalid/blog',name:'Maker blog',maker:true}],searches:[{lang:'en',query:'fictional robot kit'}]};
 const {calls,provider}=await thinkingAi(t,()=>'Here is where I would look for {area} news:\n\n```json\n'+JSON.stringify(said,null,2)+'\n```\n\nI kept to the {stake} and nothing else.');
 const proposal=await proposeSources(area.id,{provider,store,now:new Date(NOW)});
 assert.deepEqual(proposal.sources.map(s=>[s.kind,s.url||s.query,s.maker??null]),[['feed','https://maker.invalid/blog/feed.xml',true],['search','fictional robot kit',null]]);
 assert.deepEqual(proposal.dropped,[]);
 assert.equal(calls.length,1,'one AI call');
 assert.match(calls[0].input.contract,/ Answer in at most 1,000 tokens\.$/);
 assert.ok(calls[0].max_tokens>=CHECK_OUTPUT_TOKENS&&calls[0].max_tokens-THINKING>=PROPOSAL_TOKENS,'room to think and still answer in full: '+calls[0].max_tokens);
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id),[],'nothing is saved before the person confirms');
});

test('a proposal with no JSON in it fails as before, and the error says why',async t=>{
 const {root,store}=workspace(t);fakeHermes(t,root);
 const area=saveArea(store,{name:'Fictional Robots',stake:'I build a fictional robot kit.'});
 for(const [problem,answer] of [
  ['cut-off','```json\n{"sites":[{"url":"https://maker.invalid/blog","name":"Ma'],
  ['no-json','I would look at the fictional maker\'s blog first.'],
  ['empty',''],
  ['no-field','{"note":"Nothing to propose."}'],
 ]){
  await assert.rejects(proposeSources(area.id,{provider:async()=>answer,store,now:new Date(NOW)}),
   error=>error.kind==='unusable'&&error.answer_problem===problem&&error.message==='The AI\'s proposal could not be read, so nothing was proposed or saved.',problem);
 }
 assert.deepEqual(briefSources(store).filter(s=>s.area===area.id),[]);
});

test('an area is kept in the person\'s words, searched in the brief\'s language and English unless they say otherwise',t=>{
 const {store}=workspace(t,'ja');
 assert.deepEqual(saveArea(store,{name:'VR-Welt',stake:'Ich coache dort.'}).languages,['ja','en']);
 assert.deepEqual(saveArea(store,{name:'VR-Welt',stake:'Zweites Gebiet.',languages:['de','ja','de']}),{id:'vr-welt-2',name:'VR-Welt',stake:'Zweites Gebiet.',languages:['de','ja']});
 assert.throws(()=>saveArea(store,{name:'Elsewhere',languages:['xx']}),/cannot search in "xx"/);
 assert.throws(()=>saveArea(store,{stake:'no name'}),/needs a name/);
 assert.deepEqual(briefAreas(store).map(a=>a.id),['vr-welt','vr-welt-2']);
});

test('the feed collector keeps the 20 newest entries with their dates, and installs the feed reader once when it is missing',async t=>{
 const {root,store}=workspace(t);
 const entries=Array.from({length:25},(_,i)=>entry(i,later(NOW,-(i+1)*3600000)));
 const fake=fakeHermes(t,root,{installed:false,feeds:{
  'https://maker.invalid/blog/feed.xml':{title:'Maker blog',entries:[...entries].reverse()},
  'https://other.invalid/rss.xml':{title:'Other',entries:[entry('other',later(NOW,-7200000),{link:'https://other.invalid/a'})]},
 }});
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [maker,other]=confirmSources(store,area.id,[{kind:'feed',url:'https://maker.invalid/blog/feed.xml',site:'https://maker.invalid/blog',label:'Maker blog',maker:true},{kind:'feed',url:'https://other.invalid/rss.xml',label:'Other'}]);
 const {results}=await collectAll({root,store,now:new Date(NOW)});
 const status=readStatus(root);
 assert.deepEqual([status[maker.id].ok,status[maker.id].count,status[other.id].ok],[true,20,true]);
 assert.deepEqual(fake.calls.install,[['skills','install',RSS_FEEDS_SKILL,'--yes']],'installed once, for both feeds');
 assert.deepEqual(fake.calls.feed.find(args=>args[1]==='https://maker.invalid/blog/feed.xml'),['read','https://maker.invalid/blog/feed.xml','--since','2026-12-07','--limit','20','--json']);
 const items=readItems(root,{day:today(),sources:[maker.id]});
 assert.deepEqual(items.map(i=>i.at),entries.slice(0,20).map(e=>e.published),'the 20 newest, with their own dates');
 assert.deepEqual([items[0].kind,items[0].from,items[0].link,items[0].what],['feed','maker.invalid','https://maker.invalid/blog/0','Fictional robot news 0'+TITLE_END+'What happened in fictional story 0.']);
 assert.equal(results.length,3);
});

test('the search collector gives each result the time it was first seen, and keeps that time on the next day',async t=>{
 const {root,store}=workspace(t);
 const result=name=>({title:'Fictional robot story '+name,url:'https://outlet-'+name+'.invalid/story',description:'A description of '+name+'.'});
 let day=1;
 const fake=fakeHermes(t,root,{answers:()=>({results:day===1?[result('a'),result('b')]:[result('b'),result('c')]})});
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [search]=confirmSources(store,area.id,[{kind:'search',query:'fictional robot kit',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW)});
 const first=readItems(root,{day:'2026-12-10',sources:[search.id]});
 assert.deepEqual(first.map(i=>[i.link,i.at]).sort(),[['https://outlet-a.invalid/story',NOW.replace('Z','.000Z')],['https://outlet-b.invalid/story',NOW.replace('Z','.000Z')]]);
 const a=first.find(i=>i.link==='https://outlet-a.invalid/story');
 assert.deepEqual([a.kind,a.from,a.what],['search','outlet-a.invalid','Fictional robot story a'+TITLE_END+'A description of a.']);
 day=2;const tomorrow=later(NOW,DAY_MS);fake.clock.ms=Date.parse(tomorrow);
 await collectAll({root,store,now:new Date(tomorrow)});
 const second=readItems(root,{day:'2026-12-11',sources:[search.id]});
 assert.deepEqual(second.map(i=>[i.link,i.at]).sort(),[['https://outlet-b.invalid/story',NOW.replace('Z','.000Z')],['https://outlet-c.invalid/story',tomorrow]],'b keeps the time it was first seen');
 assert.equal(fake.calls.search.length,2,'one search a day');
 assert.equal(fake.calls.search[0].limit,20);
});

test('a seventh search of an area on one day is not made, unless Hermes searches with the person\'s own key',async t=>{
 const {root,store}=workspace(t);
 let ownKey=false;
 const fake=fakeHermes(t,root,{answers:query=>({own_key:ownKey,backend:ownKey?'tavily':null,results:[{title:'A story for '+query,url:'https://outlet.invalid/'+encodeURIComponent(query)}]})});
 const robots=saveArea(store,{name:'Fictional Robots',stake:'My kit.'}),garden=saveArea(store,{name:'Fictional Gardens',stake:'My garden.'});
 const seven=confirmSources(store,robots.id,['one','two','three','four','five','six','seven'].map(n=>({kind:'search',query:'robot '+n,lang:'en'})));
 const [flowers]=confirmSources(store,garden.id,[{kind:'search',query:'garden flowers',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW)});
 let status=readStatus(root);
 assert.equal(fake.calls.search.length,7,'six of the robots area and one of the garden');
 assert.deepEqual(seven.map(s=>status[s.id].ok?'ok':status[s.id].error_kind).sort(),['daily-limit','ok','ok','ok','ok','ok','ok']);
 assert.equal(status[flowers.id].ok,true,'another area has its own six');
 assert.match(seven.map(s=>status[s.id]).find(s=>!s.ok).error,/searched 6 times today/);
 // The next day Hermes searches with a service the person has their own key for: twenty a day.
 ownKey=true;const tomorrow=later(NOW,DAY_MS);fake.clock.ms=Date.parse(tomorrow);fake.calls.search.length=0;
 await collectAll({root,store,now:new Date(tomorrow)});
 status=readStatus(root);
 assert.equal(fake.calls.search.length,8);
 assert.ok(seven.every(s=>status[s.id].ok),'all seven searched');
});

test('two searches are at least 20 seconds apart on the frozen clock, also from one collection to the next',async t=>{
 const {root,store}=workspace(t);
 const fake=fakeHermes(t,root,{answers:query=>({results:[{title:'A story for '+query,url:'https://outlet.invalid/'+encodeURIComponent(query)}]})});
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [one,two]=confirmSources(store,area.id,[{kind:'search',query:'robot one',lang:'en'},{kind:'search',query:'robot two',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW),only:[one.id,two.id]});
 const [a,b]=fake.calls.search.map(c=>c.at);
 assert.equal(fake.calls.search.length,2);
 assert.ok(b-a>=SEARCH_GAP_MS,'the second waited '+(b-a)+' ms');
 const [three]=confirmSources(store,area.id,[{kind:'search',query:'robot three',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW),only:[three.id]});
 assert.ok(fake.calls.search[2].at-b>=SEARCH_GAP_MS,'a new collection waits for the last search too');
});

test('a pace stamp left in the future by a clock that ran ahead holds a search back by one gap at most',async t=>{
 const {root,store}=workspace(t);
 const fake=fakeHermes(t,root,{answers:{'robot kit':{results:[{title:'A fictional robot kit ships',url:'https://outlet.invalid/kit'}]}}});
 fs.mkdirSync(path.join(root,'.godspeed','brief-world'),{recursive:true});
 fs.writeFileSync(path.join(root,'.godspeed','brief-world','pace.json'),JSON.stringify({last_at:later(NOW,30*DAY_MS)}));
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [search]=confirmSources(store,area.id,[{kind:'search',query:'robot kit',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW),only:[search.id]});
 assert.equal(readStatus(root)[search.id].ok,true);
 assert.equal(fake.calls.search[0].at-Date.parse(NOW),SEARCH_GAP_MS);
});

test('a search that failed is tried again later the same day, and one that never left this computer is not counted',async t=>{
 const {root,store}=workspace(t);
 let mode='fail';
 const fake=fakeHermes(t,root,{answers:()=>mode==='fail'?{fail:true}:mode==='unloaded'?{unloaded:true}:{results:[{title:'A fictional robot kit ships',url:'https://outlet.invalid/kit'}]}});
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [search]=confirmSources(store,area.id,[{kind:'search',query:'robot kit',lang:'en'}]);
 const used=()=>JSON.parse(fs.readFileSync(path.join(root,'.godspeed','brief-world',today(),'searches.json'),'utf8')).areas[area.id];
 await collectAll({root,store,now:new Date(NOW),only:[search.id]});
 assert.deepEqual([readStatus(root)[search.id].ok,readStatus(root)[search.id].error_kind],[false,'no-search']);
 assert.equal(used(),1,'a failed search was made, so it counts');
 mode='ok';
 await collectAll({root,store,now:new Date(later(NOW,600000)),only:[search.id]});
 assert.deepEqual([readStatus(root)[search.id].ok,readStatus(root)[search.id].count],[true,1],'tried again the same day');
 assert.deepEqual([fake.calls.search.length,used()],[2,2]);
 const [other]=confirmSources(store,area.id,[{kind:'search',query:'robot news',lang:'en'}]);
 mode='unloaded';
 await collectAll({root,store,now:new Date(later(NOW,1200000)),only:[other.id]});
 assert.deepEqual([readStatus(root)[other.id].ok,readStatus(root)[other.id].error_kind],[false,'no-search']);
 assert.match(readStatus(root)[other.id].error,/could not be loaded/);
 assert.equal(used(),2,'nothing left this computer, so nothing is counted');
});

test('the same query twice in a day is searched once, for two areas and for a second collection',async t=>{
 const {root,store}=workspace(t);
 const fake=fakeHermes(t,root,{answers:{'robot kit':{results:[{title:'A fictional robot kit ships',url:'https://outlet.invalid/kit'}]}}});
 const robots=saveArea(store,{name:'Fictional Robots',stake:'My kit.'}),toys=saveArea(store,{name:'Fictional Toys',stake:'My shop.'});
 const [a]=confirmSources(store,robots.id,[{kind:'search',query:'robot kit',lang:'en'}]);
 const [b]=confirmSources(store,toys.id,[{kind:'search',query:'Robot Kit',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW)});
 await collectAll({root,store,now:new Date(later(NOW,3600000))});
 assert.equal(fake.calls.search.length,1);
 for(const id of [a.id,b.id])assert.deepEqual(readItems(root,{day:today(),sources:[id]}).map(i=>i.link),['https://outlet.invalid/kit']);
 const status=readStatus(root);
 assert.deepEqual([status[a.id].ok,status[b.id].ok,status[b.id].reused],[true,true,true]);
});

test('a refused search records refused with a short reason and no key, and the other sources still collect',async t=>{
 const {root,store}=workspace(t);
 const refusal='Keyless Exa search failed: HTTP 429: too many requests at https://api.search.invalid/v1/search?api_key=fictional-key-0123456789abcdef&q=robots (all keyless vendors unavailable: exa, parallel, firecrawl, keenable)';
 const fake=fakeHermes(t,root,{
  feeds:{'https://maker.invalid/blog/feed.xml':{entries:[entry(1,later(NOW,-3600000))]}},
  answers:{'robot refused':{refuse:refusal},'robot fine':{results:[{title:'A fictional robot story',url:'https://outlet.invalid/fine'}]}},
 });
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [refused,fine,feed]=confirmSources(store,area.id,[{kind:'search',query:'robot refused',lang:'en'},{kind:'search',query:'robot fine',lang:'en'},{kind:'feed',url:'https://maker.invalid/blog/feed.xml',maker:true}]);
 await collectAll({root,store,now:new Date(NOW)});
 const status=readStatus(root);
 assert.deepEqual([status[refused.id].ok,status[refused.id].error_kind],[false,'refused']);
 const reason=status[refused.id].error;
 assert.match(reason,/^Keyless Exa search failed: HTTP 429/);
 assert.ok(!reason.includes('fictional-key')&&!reason.includes('api_key')&&!reason.includes('?'),'no key and no address with a key: '+reason);
 assert.ok(reason.length<=200);
 assert.deepEqual([status[fine.id].ok,status[fine.id].count,status[feed.id].ok,status[feed.id].count],[true,1,true,1]);
 // Collected again the same day: not searched again, and still said, never quiet.
 await collectAll({root,store,now:new Date(later(NOW,600000)),only:[refused.id]});
 assert.equal(fake.calls.search.filter(c=>c.query==='robot refused').length,1);
 assert.equal(readStatus(root)[refused.id].error_kind,'refused');
});

test('previewArea collects the day before once and returns the area\'s stories as they would be ranked, keeping nothing',async t=>{
 const {root,store}=workspace(t);
 const yesterday=later(NOW,-20*3600000);
 const fake=fakeHermes(t,root,{
  feeds:{'https://maker.invalid/blog':{url:'https://maker.invalid/blog/feed.xml',title:'Maker blog'},
   'https://maker.invalid/blog/feed.xml':{entries:[entry('launch',yesterday,{title:'Fictional Maker launches Robo 2 kit',link:'https://maker.invalid/blog/robo-2'})]}},
  answers:{
   'robot kit':{results:[
    {title:'Fictional Maker launches Robo 2 kit for homes',url:'https://outlet-one.invalid/robo-2',description:'Reported widely.'},
    {title:'Robo 2 kit from Fictional Maker arrives',url:'https://outlet-two.invalid/robo-2'},
    {title:'A fictional garden robot wins a prize',url:'https://outlet-three.invalid/garden'}]},
   'robot news':{results:[{title:'Fictional Maker Robo 2 kit reviewed',url:'https://outlet-four.invalid/robo-2-review'}]},
  },
 });
 const area=saveArea(store,{name:'Fictional Robots',stake:'I build a fictional robot kit.'});
 const proposal=await proposeSources(area.id,{store,now:new Date(NOW),provider:ai({sites:[{url:'https://maker.invalid/blog',name:'Maker blog',maker:true}],searches:[{lang:'en',query:'robot kit'},{lang:'en',query:'robot news'}]})});
 const preview=await previewArea(area.id,proposal.sources,{store,now:new Date(NOW)});
 assert.equal(preview.day,'2026-12-09');
 assert.deepEqual(fake.calls.feed.find(args=>args[1]==='https://maker.invalid/blog/feed.xml').slice(2,4),['--since','2026-12-09'],'the feed is read from the day before');
 assert.deepEqual(preview.stories.map(s=>[s.title,s.primary,s.outlets]),[
  ['Fictional Maker launches Robo 2 kit',true,1]],'the maker\'s dated story is kept and undated results cannot count as coverage');
 assert.equal(preview.stories[0].links[0].link,'https://maker.invalid/blog/robo-2');
 assert.ok(!preview.stories.some(s=>s.title.includes(TITLE_END.trim())),'stories are grouped by title, without the summary');
 assert.deepEqual([preview.coverage,preview.quiet,preview.errors],['ok',false,[]],'the undated results are left out, never a gap to tell (#1630)');
 assert.deepEqual(briefSources(store).map(s=>s.id),['watch'],'a preview saves no source');
 assert.deepEqual(readItems(root,{day:today()}),[],'and keeps no item in the brief');
 // The morning's collection reuses what the preview searched today.
 confirmSources(store,area.id,proposal.sources);
 await collectAll({root,store,now:new Date(later(NOW,600000))});
 assert.equal(fake.calls.search.length,2);
});

test('a search-only preview checks original dates in one bounded batch without keeping items',async t=>{
 const {root,store}=workspace(t),checked=[];
 const urls=Array.from({length:8},(_,i)=>'https://publisher.invalid/story-'+i);
 fakeHermes(t,root,{answers:{'fictional releases':{results:urls.map((url,i)=>({url,title:'Fictional subject '+i}))}},
  publisher:async url=>{checked.push(url);return url===urls[0]?'2025-11-09T18:57:37Z':url===urls[1]?later(NOW,-3600000):null;}});
 const area=saveArea(store,{name:'Fictional releases'});
 const preview=await previewArea(area.id,[{kind:'search',lang:'en',query:'fictional releases'}],{store,now:new Date(NOW)});
 assert.deepEqual(checked,urls.slice(0,5));
 assert.deepEqual(preview.stories.map(story=>story.links[0].link),[urls[1]]);
 assert.deepEqual([preview.coverage,preview.quiet,preview.unverified_sources.length],['ok',false,1],'the undated results are left out, never a gap to tell (#1630), and Settings\' preview names their source');
 assert.deepEqual(readItems(root,{day:today()}),[]);
});

test('removing an area removes its sources and forgets their items, and leaves the other areas alone',async t=>{
 const {root,store}=workspace(t);
 fakeHermes(t,root,{feeds:{'https://maker.invalid/blog/feed.xml':{entries:[entry(1,later(NOW,-3600000))]}},
  answers:query=>({results:[{title:'A story for '+query,url:'https://outlet.invalid/'+encodeURIComponent(query)}]})});
 const robots=saveArea(store,{name:'Fictional Robots',stake:'My kit.'}),garden=saveArea(store,{name:'Fictional Gardens',stake:'My garden.'});
 const gone=confirmSources(store,robots.id,[{kind:'feed',url:'https://maker.invalid/blog/feed.xml'},{kind:'search',query:'robot kit',lang:'en'}]);
 const [kept]=confirmSources(store,garden.id,[{kind:'search',query:'garden news',lang:'en'}]);
 await collectAll({root,store,now:new Date(NOW)});
 assert.equal(readItems(root,{day:today(),sources:gone.map(s=>s.id)}).length,2);
 assert.deepEqual(removeArea(store,robots.id),{area:robots.id,sources:gone.map(s=>s.id)});
 assert.deepEqual(briefAreas(store).map(a=>a.id),[garden.id]);
 assert.deepEqual(briefSources(store).map(s=>s.id),['watch',kept.id]);
 assert.deepEqual(readItems(root,{day:today(),sources:gone.map(s=>s.id)}),[]);
 for(const source of gone)assert.ok(!fs.existsSync(path.join(root,'.godspeed','brief-items',source.id)),'its items are deleted at once');
 const status=readStatus(root);
 assert.ok(gone.every(s=>!(s.id in status))&&status[kept.id].ok);
 assert.equal(readItems(root,{day:today(),sources:[kept.id]}).length,1);
});

test('worldForBrief hands the collected items to the stories per area, and a refused source makes the area partly read',async t=>{
 const {root,store,query}=workspace(t);
 fakeHermes(t,root,{answers:{'robot kit':{results:[{title:'Fictional Maker ships Robo 3',url:'https://outlet.invalid/robo-3',description:'More words.'}]},'robot refused':{refuse:'Keyless search failed: HTTP 402: payment required'}},publisher:async()=>later(NOW,-3600000)});
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [, refused]=confirmSources(store,area.id,[{kind:'search',query:'robot kit',lang:'en'},{kind:'search',query:'robot refused',lang:'en'}]);
 const {briefCollection}=await import('../scripts/brief-collect.mjs');
 const collection=await briefCollection({store,query,now:new Date(NOW)});
 const world=worldForBrief({store,items:collection.items,status:collection.sources,now:new Date(NOW)});
 assert.equal(world.areas.length,1);
 const robots=world.areas[0];
 assert.deepEqual([robots.area,robots.stake,robots.coverage,robots.failed_sources],[area.id,'My kit.','partial',[refused.label]]);
 assert.deepEqual(robots.stories.map(s=>s.title),['Fictional Maker ships Robo 3']);
 assert.deepEqual(world.memory.pending.map(p=>p.key),robots.stories.map(s=>s.key),'the brief marks what it told after it is sent');
});

test('a search discovery is fresh only when the original publisher confirms a current date',async t=>{
 const {root,store}=workspace(t),calls=[];
 const original='https://publisher.invalid/',old=original+'old',fresh=original+'fresh',unknown=original+'unknown';
 const feedUrl='https://maker.invalid/feed.xml',matched='https://maker.invalid/story';
 const release='https://github.com/Fiction/Tool/releases/tag/v2.4',releaseApi='https://api.github.com/repos/fiction/tool/releases/tags/v2.4';
 const updated='2026-12-10T02:00:00Z',oldDate='2025-11-09T18:57:37+00:00';
 const fake=fakeHermes(t,root,{
  answers:{'fictional releases':{results:[
   {title:'Fresh! Old interview',url:old,description:'Published today.'},
   {title:'Fictional report on an earlier product rollout',url:fresh,description:'The product rolled out last week.'},{title:'Latest rumor',url:unknown},
   {title:'Alternate copy of confirmed report',url:matched+'?utm_source=query'},
   {title:'Astral firmware version 2.4',url:release},
  ]}},
  feeds:{[feedUrl]:{entries:[
   entry('confirmed',later(NOW,-5400000),{link:matched}),
   entry('undated',updated,{published_at:null}),
  ]}},
  publisher:url=>readPublisherPublication(url,{read:async input=>{
   calls.push(input);
   if(input===releaseApi)return {url:input,content:JSON.stringify({html_url:release,draft:false,published_at:updated})};
   const published=input===old?oldDate:input===fresh?updated:null;
   return {url:input,content:'<head><meta property="article:modified_time" content="'+updated+'">'+(published?'<meta content="'+published+'" property="article:published_time">':'')+'</head>'};
  }}),
 });
 const area=saveArea(store,{name:'Fictional releases',stake:'My kit.'});
 confirmSources(store,area.id,[{kind:'search',query:'fictional releases',lang:'en'},{kind:'feed',url:feedUrl}]);
 const now=new Date(NOW);
 await collectAll({root,store,now});
 const items=readItems(root,{day:today()});
 const world=worldForBrief({store,items,now,since:'2026-12-09'}),view=worldView(world,items);
 assert.ok(items.some(i=>i.kind==='search'&&i.link===old&&i.at===now.toISOString()),'the old link stays available as discovery');
 assert.deepEqual(view.items.map(i=>i.link).sort(),[matched,fresh,release].sort());
 const story=view.items.find(i=>i.link===fresh);
 assert.deepEqual([story.at,story.published_at,story.found_at,story.publication_source],
  ['2026-12-10T02:00:00.000Z','2026-12-10T02:00:00.000Z',now.toISOString(),'publisher-page']);
 const official=view.items.find(i=>i.link===release);
 assert.equal(story.event_at,null,'recent reporting only proves its own publication date');
 assert.match(story.what,/rolled out last week/);
 assert.equal(official.event_at,story.published_at,'the release went live at the same instant the article about an older rollout came out');
 const checked=checkContext({draft:'A fictional product came out. Astral firmware 2.4 shipped.',items:view.items,cited:[story.id,official.id],world:view.areas});
 assert.equal(checked.items[0].published_at,story.published_at);
 assert.equal(checked.items[0].found_at,story.found_at);
 assert.equal(checked.items[0].event_at,null);
 assert.equal(checked.items[1].event_at,official.event_at);
 assert.equal(checked.world[0].stake,'My kit.');
 assert.equal(view.items.find(i=>i.link===matched).publication_source,'publisher-feed');
 assert.equal(world.areas[0].coverage,'ok','an article without a publication date is left out, never a gap to tell (#1630)');
 assert.deepEqual(calls.sort(),[fresh,old,unknown,releaseApi,'https://maker.invalid/blog/undated'].sort());
 await collectAll({root,store,now});
 assert.equal(calls.length,5,'each publisher was checked once on this day');
 assert.equal(fake.calls.search.length,1);
});

test('configured maker release feeds share a bounded priority ahead of ordinary publisher checks',async t=>{
 for(const [feedCount,expected] of [[2,[0,1,0,1]],[4,[0,1,2,3,0,1]]]){
  await t.test(feedCount+' configured makers',async t=>{
   const {root,store}=workspace(t),calls=[],feeds={},definitions=[];
   const release=(i,tag)=>'https://github.com/Fictional/project-'+i+'/releases/tag/'+tag;
   const datedAt=offset=>later(NOW,-offset*60000);
   for(let i=0;i<feedCount;i++){
    const url='https://github.com/fictional/Project-'+i+'/releases.atom';
    feeds[url]={entries:[0,1,2,3].map(tag=>entry(tag,datedAt(tag+5),{link:release(i,tag),published_at:null}))};
    definitions.push({kind:'feed',url,maker:true});
   }
   feeds[definitions[0].url].entries.unshift(entry(99,datedAt(1),{link:release('unrelated',99),published_at:null}));
   const nonMaker='https://github.com/fictional/project-other/releases.atom';
   feeds[nonMaker]={entries:[entry(0,datedAt(1),{link:release('other',0),published_at:null})]};
   definitions.push({kind:'feed',url:nonMaker,maker:false});
   const searchLink=(query,i)=>'https://search-'+query+'.invalid/story-'+i;
   const answers={};
   for(let query=0;query<4;query++){
    const phrase='fictional results '+query;
    definitions.push({kind:'search',query:phrase,lang:'en'});
    answers[phrase]={results:Array.from({length:18},(_,i)=>({title:'Fictional search story '+i,url:searchLink(query,i)}))};
   }
   fakeHermes(t,root,{feeds,answers,publisher:async url=>{
    calls.push(url);
    if(url===release(0,0))throw Error('Fictional publisher refused');
    return datedAt(15);
   }});
   const area=saveArea(store,{name:'Fictional releases'});
   confirmSources(store,area.id,definitions);
   await collectAll({root,store,now:new Date(NOW)});
   const priority=expected.map((source,i)=>release(source,i<feedCount?0:1));
   assert.deepEqual(calls.slice(0,priority.length),priority);
   assert.equal(calls.length,15);
   const ranked=readItems(root,{day:today()}).filter(item=>item.kind==='search').sort((a,b)=>a.search_rank-b.search_rank);
   assert.deepEqual(calls.slice(priority.length),ranked.slice(0,15-priority.length).map(item=>item.link));
   assert.equal(new Set(calls).size,15);

   await collectAll({root,store,now:new Date(NOW)});
   assert.equal(calls.length,15,'the same-day attempts, including a failed lookup, still fill the budget');
   const tomorrow=new Date(later(NOW,DAY_MS));
   await collectAll({root,store,now:tomorrow});
   assert.equal(calls.length,30,'a new local day gets its own budget');
   assert.deepEqual(calls.slice(15,15+priority.length),priority);
  });
 }
});

test('publisher dates ignore modified metadata, body prose, fake comments and dates for a different article',()=>{
 const url='https://publisher.invalid/article';
 const modified='<meta property=article:modified_time content="2026-12-10T02:00:00Z">';
 const json=entry=>'<script type="application/ld+json">'+JSON.stringify(entry)+'</script>';
 const article=(url,datePublished)=>({'@type':'Article',url,datePublished,dateModified:'2026-12-10T02:00:00Z'});
 const stale='2025-11-09T18:57:37+00:00';
 assert.equal(publisherPublication('<head>'+modified+'<!--<meta property=article:published_time content="2026-12-10">-->'+json(article(url+'/other',stale))+'</head><body>Published today</body>',url),null);
 assert.equal(publisherPublication('<head>'+modified+json({'@graph':[article(url+'/other','2026-12-10'),article(url,stale)]})+'</head>',url),'2025-11-09T18:57:37.000Z');
});

// #1630: a publisher whose clock runs ahead, or that writes its local time and calls it GMT, dates its article up to a
// day after the brief's own clock. That article was published now: fresh, and today. A date further ahead is no date,
// and an article without a date is not news, so its area is as quiet as one with nothing new. NOW is 06:00 in Berlin.
const oneStory=(t,published_at,{feed='https://maker.invalid/feed.xml',site=null,link='https://maker.invalid/blog/atlas',since}={})=>{
 const {store}=workspace(t);
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 const [source]=confirmSources(store,area.id,[{kind:'feed',url:feed,...(site?{site}:{})}]);
 const items=[{id:'atlas',source:source.id,kind:'feed',at:published_at,published_at,from:'maker.invalid',what:'Atlas ships the fictional robot kit early',link}];
 const world=worldForBrief({store,items,status:[{source:source.id,ok:true}],now:new Date(NOW),...(since?{since}:{})});
 return {area:world.areas[0],story:worldView(world,items).items[0]||null};
};

test('a publication date up to a day ahead of the brief\'s clock counts as published now; one further ahead is left out',t=>{
 for(const ahead of [1000,30*60000,23*3600000,DAY_MS]){
  const {area,story}=oneStory(t,later(NOW,ahead));
  assert.deepEqual([story?.published_at,story?.publication_day,story?.freshness,story?.publication_source],
   [new Date(NOW).toISOString(),'2026-12-10','fresh','publisher-feed'],ahead+' ms ahead');
  assert.equal(area.coverage,'ok');
 }
 const {area,story}=oneStory(t,later(NOW,DAY_MS+60000));
 assert.equal(story,null,'a date more than a day ahead is no date');
 assert.deepEqual([area.coverage,area.quiet,area.stories.length],['ok',true,0],'and the area is as quiet as one with no news');
 // A calendar date: the next day can be the publisher's own today, the day after cannot.
 const tomorrow=oneStory(t,'2026-12-11').story;
 assert.deepEqual([tomorrow?.published_at,tomorrow?.publication_day,tomorrow?.freshness],['2026-12-10','2026-12-10','background']);
 assert.equal(oneStory(t,'2026-12-12').story,null);
 // A date in the past stays as it is.
 assert.deepEqual([oneStory(t,later(NOW,-3600000)).story?.published_at,oneStory(t,'2026-12-09').story?.published_at],[later(NOW,-3600000),'2026-12-09']);
});

test('a feed dates the articles of its own site, also from an rss. or feeds. address, never another site\'s, and a year-old article stays old',t=>{
 // ITmedia's feed is at rss.itmedia.co.jp, its articles at www.itmedia.co.jp and atmarkit.itmedia.co.jp; etnews' at rss.etnews.com and www.etnews.com.
 const hourAgo=later(NOW,-3600000);
 for(const [feed,link] of [
  ['https://rss.maker.invalid/feed.xml','https://www.maker.invalid/blog/atlas'],
  ['https://rss.maker.invalid/feed.xml','https://news.maker.invalid/atlas'],
  ['https://feeds.maker.invalid/all','https://maker.invalid/atlas'],
  ['https://rss.maker.co.jp/rss/2.0/all.xml','https://atmarkit.maker.co.jp/atlas'],
  ['https://maker.invalid/feed.xml','https://blog.maker.invalid/atlas'],
 ])assert.equal(oneStory(t,hourAgo,{feed,link}).story?.publication_source,'publisher-feed',feed+' dates '+link);
 assert.equal(oneStory(t,hourAgo,{feed:'https://feeds.example.invalid/x',site:'https://maker.invalid/',link:'https://maker.invalid/atlas'}).story?.publication_source,'publisher-feed','the site the person confirmed for the feed');
 // A feed that lists another site's article is a list, not its publisher: without the publisher's own date the article is not news.
 for(const [feed,link] of [
  ['https://rss.aggregator.invalid/feed.xml','https://maker.invalid/atlas'],
  ['http://127.0.0.1:47952/maker.xml','https://maker.invalid/atlas'],
  ['https://rss.co.uk/feed.xml','https://maker.co.uk/atlas'],
 ]){
  const {area,story}=oneStory(t,hourAgo,{feed,link});
  assert.equal(story,null,feed+' does not date '+link);
  assert.deepEqual([area.coverage,area.quiet],['ok',true]);
 }
 // Ticket 05 of 2.0.0-beta.48.5.1: an article published a year ago and found today is dated background, never fresh.
 const old=oneStory(t,'2025-12-10T05:00:00Z',{since:'2025-01-01'}).story;
 assert.deepEqual([old?.published_at,old?.freshness],['2025-12-10T05:00:00.000Z','background']);
 assert.equal(oneStory(t,'2025-12-10T05:00:00Z').story,null,'and outside the days the brief looks back it is not news at all');
});

test('a publisher page dated a little ahead counts as published now, and a modified time still never stands in for publication',async t=>{
 const {root,store}=workspace(t);
 const ahead='https://publisher.invalid/ahead',modified='https://publisher.invalid/modified',soon=later(NOW,1800000);
 fakeHermes(t,root,{answers:{'fictional robots':{results:[{title:'Atlas ships the fictional kit early',url:ahead},{title:'River cuts the price of its fictional kit',url:modified}]}},
  publisher:url=>readPublisherPublication(url,{read:async input=>({url:input,content:'<head><meta property="article:modified_time" content="'+soon+'">'+
   (input===ahead?'<meta property="article:published_time" content="'+soon+'">':'')+'</head>'})})});
 const area=saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 confirmSources(store,area.id,[{kind:'search',query:'fictional robots',lang:'en'}]);
 const now=new Date(NOW);
 await collectAll({root,store,now});
 const items=readItems(root,{day:today()});
 const world=worldForBrief({store,items,now});
 assert.deepEqual(worldView(world,items).items.map(i=>[i.link,i.published_at,i.publication_day,i.freshness,i.publication_source]),
  [[ahead,now.toISOString(),'2026-12-10','fresh','publisher-page']]);
 assert.deepEqual([world.areas[0].coverage,world.areas[0].unverified_sources],['ok',['fictional robots']],'the page known only by its modified time is left out, and named only for Settings\' preview');
});

test('publication freshness uses exact elapsed hours, the local Monday allowance and a known time',()=>{
 const sunday=new Date('2026-12-20T08:30:00Z'),monday=new Date('2026-12-21T08:30:00Z');
 assert.equal(publicationFreshness('2026-12-19T08:30:00.000Z',sunday,'2026-12-20'),'fresh');
 assert.equal(publicationFreshness('2026-12-19T08:29:59.999Z',sunday,'2026-12-20'),'background');
 assert.equal(publicationFreshness('2026-12-19T20:30:00.000Z',monday,'2026-12-21'),'fresh');
 assert.equal(publicationFreshness('2026-12-19T20:29:59.999Z',monday,'2026-12-21'),'background');
 assert.equal(publicationFreshness('2026-12-20',sunday,'2026-12-20'),'background');
});

test('dated background stays visible as context and does not satisfy the fresh-news count',()=>{
 const fresh={id:'fresh',kind:'story',link:'https://publisher.invalid/current',event_at:'2026-12-20T01:00:00Z',freshness:'fresh',publication_day:'2026-12-20'};
 const older={id:'older',kind:'story',link:'https://publisher.invalid/older',event_at:'2026-12-19T00:00:00Z',freshness:'background',publication_day:'2026-12-19'};
 const {text,verifiedDevelopments}=renderBrief({world:[
  {area:'Fictional releases',text:'A useful earlier item.',cites:['older']},
  {area:'Fictional releases',text:'A new item.',cites:['fresh']},
 ]},{items:[fresh,older]});
 assert.match(text,/earlier item\. \[2\] \(Background from 2026-12-19\. Released 2026-12-19 00:00 UTC\)/);
 assert.doesNotMatch(text,/new item\. \[1\] \(Background/);
 assert.equal(thinCheck(text,{world_items:[fresh,older],verified_development_ids:verifiedDevelopments,watch_findings:[{link:older.link}]}).fresh_news,1);
});

test('recent reporting remains useful but its citation cannot count as a verified new development',()=>{
 const publication_day='2026-12-20',freshness='fresh';
 const item=(id,event_at=null)=>({id,kind:'story',link:'https://publisher.invalid/'+id,event_at,publication_day,freshness});
 const official=item('official','2026-12-20T01:00:00Z'),report1=item('rollout'),report2=item('analysis');
 const items=[official,report1,report2];
 const make=(text,cites)=>({area:'Fictional releases',text,cites});
 const standalone=make('The official release went live today.',[official.id]);
 const promoted=make('A limited rollout has just begun.',[report1.id]);
 const analysis=make('This coverage helps explain who has access.',[report2.id]);
 const doc=renderBrief({world:[promoted,standalone,analysis]},{items});
 assert.match(doc.text,/went live\. \[1\] \(Released 2026-12-20 01:00 UTC\)\n\n[^\n]*has just begun\. \[2\] \(Published 2026-12-20\. Event timing unverified\.\)/);
 assert.deepEqual(doc.verifiedDevelopments,[official.id]);
 const check=thinCheck(doc.text,{world_items:items,verified_development_ids:doc.verifiedDevelopments});
 assert.deepEqual([check.fresh_news,check.usable_news,check.thin],[1,3,false]);

 const mixed=renderBrief({world:[make('The new rollout is part of the firmware release.',[official.id,report1.id]),analysis]},{items});
 assert.deepEqual(mixed.verifiedDevelopments,[]);
 assert.match(mixed.text,/Published 2026-12-20\. Event timing unverified/);
 const rewritten=mixed.text.replaceAll(' (Published 2026-12-20. Event timing unverified.)','');
 assert.equal(givenLinks(rewritten,mixed.links,'Sources',[],{...mixed.reportingLabels,...mixed.releaseLabels}).text,mixed.text);
 const useful=thinCheck(mixed.text,{world_items:items,verified_development_ids:mixed.verifiedDevelopments});
 assert.deepEqual([useful.fresh_news,useful.usable_news,useful.thin],[0,3,false]);
});

test('public GitHub release dates come from the matching published release, never its tag or page',async()=>{
 const url='https://github.com/Fiction/Tool/releases/tag/v2026-12-20%2Fbeta';
 const expected='https://api.github.com/repos/fiction/tool/releases/tags/v2026-12-20%2Fbeta';
 const record={html_url:url,draft:false,published_at:'2025-11-09T18:57:37Z',created_at:'2025-11-01T10:00:00Z'};
 const read=async(raw,{timeoutMs,maxBytes})=>{
  assert.equal(raw,expected);assert.equal(timeoutMs,5000);assert.equal(maxBytes,1024*1024);
  return {url:raw,content:JSON.stringify(record)};
 };
 assert.equal(await readPublisherPublication(url,{read}),'2025-11-09T18:57:37.000Z');
 record.draft=true;
 assert.equal(await readPublisherPublication(url,{read}),null);
 record.draft=false;record.html_url='https://github.com/Fiction/Other/releases/tag/v2026-12-20%2Fbeta';
 assert.equal(await readPublisherPublication(url,{read}),null);
 record.html_url=url;record.published_at=null;
 assert.equal(await readPublisherPublication(url,{read}),null);
});

test('the official release body supplies changes after a long download table to the writer and its checks',async t=>{
 const {root,store}=workspace(t),calls=[];
 const feed='https://github.com/Fiction/Tool/releases.atom',release='https://github.com/Fiction/Tool/releases/tag/v2.4';
 const published=later(NOW,-3600000),change='Queued jobs now stagger their starts to avoid opening every connection at once.';
 const scope='A broad update covers the fictional desktop and command line.';
 const downloads='| Platform | Installer |\n'+('| Fictional desktop | [Download this installer](https://downloads.invalid/package-v24) |\n'.repeat(13));
 const body=['# Fictional Tool v2.4','**Release Date:** December 9, 2026','This patch rolls up 416 merged PRs across the command line and desktop.',
  '## Desktop downloads',downloads,'## About this release','Measured at commit abc123, the previous release added 2,058 commits.',
  '## Highlights',scope,'## Fixed',change].join('\n\n');
 fakeHermes(t,root,{
  feeds:{[feed]:{entries:[entry('release',published,{title:'Fictional Tool v2.4',link:release,published_at:null,summary:body})]}},
  publisher:(url,options)=>readPublisherPublication(url,{...options,read:async input=>{
   calls.push(input);
   return {url:input,content:JSON.stringify({html_url:release,draft:false,published_at:published,body})};
  }}),
 });
 const area=saveArea(store,{name:'Fictional releases',stake:'My scheduled jobs.'});
 confirmSources(store,area.id,[{kind:'feed',url:feed,maker:true}]);
 const now=new Date(NOW);
 await collectAll({root,store,now});
 const items=readItems(root,{day:today()}),raw=items.find(i=>i.link===release);
 assert.match(raw.what,/Download this installer/);
 assert.doesNotMatch(raw.what,/stagger their starts/);
 const world=worldForBrief({store,items,now,since:'2026-12-09'}),view=worldView(world,items);
 const official=view.items.find(item=>item.link===release);
 assert.equal(official.what,'Fictional Tool v2.4 ¶ '+scope+' '+change);
 assert.equal(official.event_at,published);
 const checked=checkContext({draft:'Queued jobs start separately.',items:view.items,cited:[official.id],world:view.areas});
 assert.equal(checked.items[0].what,official.what);
 assert.equal(checked.items[0].link,release);
 await collectAll({root,store,now});
 assert.deepEqual(calls,['https://api.github.com/repos/fiction/tool/releases/tags/v2.4']);
});

test('a dated Techmeme roundup stays in discovery without going to the writer as source news',async t=>{
 const {root,store}=workspace(t),link='https://www.techmeme.com/261210/p5#a261210p5';
 fakeHermes(t,root,{feeds:{'https://www.techmeme.com/feed.xml':{entries:[entry('roundup',later(NOW,-3600000),{link})]}}});
 const area=saveArea(store,{name:'Fictional releases',stake:'My kit.'});
 confirmSources(store,area.id,[{kind:'feed',url:'https://www.techmeme.com/feed.xml'}]);
 await collectAll({root,store,now:new Date(NOW)});
 const items=readItems(root,{day:today()}),world=worldForBrief({store,items,now:new Date(NOW)});
 assert.ok(items.some(item=>item.link===link));
 assert.deepEqual(worldView(world,items).items,[]);
 assert.deepEqual([world.areas[0].coverage,world.areas[0].quiet],['ok',true],'and its area is as quiet as one with nothing new (#1630)');
});

test('a Google News or Bing News address is never read or kept, as a feed saved by hand or as a search result',async t=>{
 const {root,store}=workspace(t);
 const fake=fakeHermes(t,root,{answers:{'robot kit':{results:[
  {title:'A fictional robot kit ships',url:'https://news.google.com/rss/articles/CBMiFictional?oc=5'},
  {title:'A fictional robot kit ships, again',url:'https://www.bing.com/news/apiclick.aspx?url=fictional'},
  {title:'A fictional robot kit ships at last',url:'https://outlet.invalid/kit'}]}}});
 saveArea(store,{name:'Fictional Robots',stake:'My kit.'});
 saveBriefSource(store,{id:'by-hand',kind:'feed',area:'fictional-robots',url:'https://news.google.com/rss/search?q=robots'});
 await assert.rejects(readFeed(briefSources(store).find(s=>s.id==='by-hand'),{store,now:new Date(NOW)}),e=>e.kind==='not-allowed');
 assert.deepEqual(fake.calls.feed,[]);
 const {items}=await searchSource({id:'s',kind:'search',area:'fictional-robots',query:'robot kit',lang:'en'},{store,now:new Date(NOW)});
 assert.deepEqual(items.map(i=>i.link),['https://outlet.invalid/kit']);
});

test('a search carries only the source\'s phrasing',async t=>{
 const {root,store}=workspace(t);
 const fake=fakeHermes(t,root,{answers:{}});
 await searchSource({id:'s',kind:'search',area:'a',query:'fictional robot kit',lang:'en',note:'Private note about my fictional client.'},{store,now:new Date(NOW)});
 assert.deepEqual(fake.calls.search.map(c=>[c.query,c.limit]),[['fictional robot kit',20]]);
});

// THE HELPER ITSELF, with a stand-in for Hermes's tools/web_tools.py, run by the real Python.
const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;

test('the feed helper matches publication dates by link when the reader reverses its output',{skip:!havePython},t=>{
 const {root}=workspace(t),reader=path.join(root,'feed.py');
 fs.writeFileSync(reader,[
  'import json, sys',
  'def parse_feed(data, content_type=""):',
  '    rows = json.loads(data)["items"]',
  '    return {"format": "jsonfeed", "entries": [{"link": row.get("url")} for row in reversed(rows)]}',
  'def parse_date(value): return value',
  'def main(args): print(json.dumps(parse_feed(sys.stdin.read())))',
 ].join('\n'));
 const helper=fileURLToPath(new URL('../assistant-files/brief-feed.py',import.meta.url));
 const input={items:[
  {url:'https://publisher.invalid/first',date_published:'2026-12-09'},
  {url:'https://publisher.invalid/second',date_modified:'2026-12-10'},
  {url:'https://publisher.invalid/third',date_published:'2026-12-10'},
 ]};
 const run=spawnSync(python,['-I',helper,reader],{input:JSON.stringify(input),encoding:'utf8',timeout:10000});
 assert.equal(run.status,0,run.stderr);
 assert.deepEqual(JSON.parse(run.stdout).entries.map(row=>[row.link,row.published_at]),[
  [input.items[2].url,'2026-12-10'],[input.items[1].url,null],[input.items[0].url,'2026-12-09'],
 ]);
});
const helper=fileURLToPath(new URL('../assistant-files/web-search.py',import.meta.url));
// A Hermes folder of its own, with its own hermes_bootstrap.py as a real one has: Hermes's real bootstrap
// puts its own folder first on Python's path (harden_import_path), so on a computer whose Python can
// import the real Hermes (the server image) a folder without one would load the real Hermes's tools.
function fakeHermesSource(root,{broken=false}={}){
 const source=path.join(root,broken?'broken-hermes-source':'fictional-hermes-source');
 fs.mkdirSync(path.join(source,'tools'),{recursive:true});
 fs.writeFileSync(path.join(source,'hermes_bootstrap.py'),'# stand-in for Hermes\'s bootstrap\n');
 fs.writeFileSync(path.join(source,'tools','__init__.py'),'');
 if(broken){fs.writeFileSync(path.join(source,'tools','web_tools.py'),'raise ImportError("a fictional Hermes without its web search")\n');return source;}
 fs.writeFileSync(path.join(source,'tools','web_tools.py'),[
  'import json, os',
  'def _configured_backend(key="backend"):',
  '    return os.environ.get("FICTIONAL_SEARCH_BACKEND", "") if key == "search_backend" else ""',
  'def _has_env(name):',
  '    return bool(os.environ.get(name))',
  'def web_search_tool(query, limit=5):',
  '    print("a log line of the fictional Hermes")',
  '    if query == "refuse me":',
  '        return json.dumps({"success": False, "error": "Keyless search failed: HTTP 429"}, indent=2)',
  '    return json.dumps({"success": True, "data": {"web": [{"title": "Story about " + query, "url": "https://outlet.invalid/" + str(limit), "description": "Gefunden: Grüße", "position": 1}]}}, indent=2, ensure_ascii=False)',
  ''].join('\n'));
 return source;
}

test('web-search.py runs Hermes\'s web_search_tool for one query and says whether the person\'s own key is set',{skip:!havePython&&'no Python here'},async t=>{
 const {root}=workspace(t);
 const source=fakeHermesSource(root);
 const ask=(query,env={})=>{const run=spawnSync(python,['-I',helper,source],{input:JSON.stringify({query,limit:20}),encoding:'utf8',env:{...process.env,...env},timeout:60000});return JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));};
 assert.deepEqual(ask('fictional robots'),{ok:true,backend:null,own_key:false,answer:{success:true,data:{web:[{title:'Story about fictional robots',url:'https://outlet.invalid/20',description:'Gefunden: Grüße',position:1}]}}});
 assert.deepEqual(ask('refuse me').answer,{success:false,error:'Keyless search failed: HTTP 429'});
 const keyed=ask('fictional robots',{FICTIONAL_SEARCH_BACKEND:'tavily',TAVILY_API_KEY:'fictional-key'});
 assert.deepEqual([keyed.backend,keyed.own_key],['tavily',true]);
 assert.equal(JSON.stringify(keyed).includes('fictional-key'),false,'the key itself is never said');
 assert.equal(ask('fictional robots',{FICTIONAL_SEARCH_BACKEND:'tavily'}).own_key,false,'named, but no key');
 const missing=spawnSync(python,['-I',helper,fakeHermesSource(root,{broken:true})],{input:'{"query":"x"}',encoding:'utf8',timeout:60000});
 assert.deepEqual(JSON.parse(missing.stdout.trim()),{ok:false,error:'Hermes\'s web search could not be loaded (ImportError).'});
 // The search source through the real helper, the real child runner and the stand-in Hermes.
 const store=new Store(root);
 t.after(useWorldTools({hermes:()=>({executable:'hermes',home:path.join(root,'home'),python,source}),run:runChild,now:()=>Date.parse(NOW),sleep:async()=>{}}));
 const {items,status}=await searchSource({id:'s',kind:'search',area:'a',query:'fictional robots',lang:'en'},{store,now:new Date(NOW)});
 assert.deepEqual(items.map(i=>[i.kind,i.from,i.link,i.what]),[['search','outlet.invalid','https://outlet.invalid/20','Story about fictional robots'+TITLE_END+'Gefunden: Grüße']]);
 assert.deepEqual(status,{service:null,reused:false});
});

test('a date inside a release sentence leaves only the date, never the sentence',()=>{
 const official={id:'official',kind:'story',link:'https://publisher.invalid/release',event_at:'2026-12-19T10:00:00Z',freshness:'fresh',publication_day:'2026-12-19'};
 const said=text=>renderBrief({world:[{area:'Tooling',text,cites:['official']}]},{items:[official]}).text;
 for(const [text,kept] of [
  ['Version 2.3 landed 12 December with new TLS defaults.','Version 2.3 landed with new TLS defaults.'],
  ['Grafana 11.4 was released yesterday and adds a new alerting rule view.','Grafana 11.4 was released and adds a new alerting rule view.'],
  ['The update, published 12 December 2026, removes the legacy exporter.','The update removes the legacy exporter.'],
  ['The 12 December release changes TLS defaults.','The release changes TLS defaults.'],
 ]){
  assert.equal(withoutReleaseTiming(text),kept);
  assert.ok(said(text).includes(kept+' [1] (Released 2026-12-19 10:00 UTC)'),said(text));
 }
});
