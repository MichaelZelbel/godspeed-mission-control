import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {worldStories,markTold,loadStoryMemory,saveStoryMemory,addressKey,registeredDomain,countryOfHost} from '../core/world-stories.mjs';

const NOW='2026-12-10T06:00:00Z';
const areas=[{id:'ai',name:'Personal AI',stake:'Michael builds on Hermes'},{id:'law',name:'Privacy law',stake:'his kits store user data'}];
const sources=[
 {id:'s-en',name:'English search',area:'ai',lang:'en',country:'US',maker:false},
 {id:'s-gb',name:'British search',area:'ai',lang:'en',country:'GB',maker:false},
 {id:'s-de',name:'German search',area:'ai',lang:'de',country:'DE',maker:false},
 {id:'s-ja',name:'Japanese search',area:'ai',lang:'ja',country:'JP',maker:false},
 {id:'s-ko',name:'Korean search',area:'ai',lang:'ko',country:'KR',maker:false},
 {id:'s-maker',name:'Aurora blog',area:'ai',lang:'en',country:null,maker:true},
 {id:'s-law',name:'Law search',area:'law',lang:'en',country:'US',maker:false},
];
let n=0;
const item=(source,link,what,at='2026-12-09T08:00:00Z',kind='search')=>({id:'i'+(++n),source,kind,at,from:null,what,link});

test('tracking and AMP variants of an address are one address', () => {
 const base=addressKey('https://example.com/news/muse');
 for(const v of ['https://www.example.com/news/muse/?utm_source=x&fbclid=1&gclid=2&ref=t&oc=3','https://example.com/news/muse/amp/','https://example.com/news/muse?amp','https://example.com/news/muse.amp'])assert.equal(addressKey(v),base,v);
 assert.notEqual(addressKey('https://example.com/news/other'),base);
 const {areas:out}=worldStories({areas,sources,now:NOW,items:[
  item('s-en','https://example.com/news/muse','Aurora releases Muse model'),
  item('s-en','https://www.example.com/news/muse/?utm_source=x','Aurora releases Muse model'),
  item('s-en','https://example.com/news/muse/amp/','Aurora releases Muse model')]});
 const story=out[0].stories[0];
 assert.equal(out[0].stories.length,1);
 assert.equal(story.outlets,1);
 assert.equal(story.links.length,1);
});

test('registered domains and countries', () => {
 assert.equal(registeredDomain('news.example.co.uk'),'example.co.uk');
 for(const h of ['a.co.jp','a.co.kr','a.com.au','a.co.in','a.co.id','a.com.tr','a.com.mx','a.com.sa','a.co.za','a.com.br'])assert.equal(registeredDomain('www.x.'+h),h);
 assert.equal(registeredDomain('www.spiegel.de'),'spiegel.de');
 assert.equal(countryOfHost('x.co.uk'),'GB');
 assert.equal(countryOfHost('example.com'),null);
 assert.equal(countryOfHost('example.ai'),null);
});

test('rewrites in three languages become one story with outlets, countries and languages counted', () => {
 const {areas:out}=worldStories({areas,sources,now:NOW,items:[
  item('s-en','https://techdaily.com/a','Aurora launches Muse model for personal assistants'),
  item('s-gb','https://thewire.co.uk/a','Aurora launches new Muse model for personal assistants','2026-12-09T09:00:00Z'),
  item('s-en','https://gadgetnews.org/a','Muse model for personal assistants launched by Aurora','2026-12-09T10:00:00Z'),
  item('s-de','https://netzwelt.de/a','Aurora stellt Muse vor: neue Modelle für Assistenten','2026-12-10T01:00:00Z'),
  item('s-de','https://golem.de/a','Neue KI Muse von Aurora gestartet','2026-12-10T02:00:00Z'),
  item('s-ja','https://itmedia.co.jp/a','Auroraが新モデルMuseを発表','2026-12-10T03:00:00Z'),
  item('s-en','https://elsewhere.com/x','Unrelated floods hit the coast')]});
 const [story]=out[0].stories;
 assert.equal(out[0].stories.length,2);
 const muse=out[0].stories.find(s=>/Muse/.test(s.title));
 assert.equal(muse.outlets,6);
 assert.equal(muse.independent,6);
 assert.deepEqual(muse.countries,['DE','GB','JP','US']);
 assert.deepEqual(muse.languages,['de','en','ja']);
 assert.equal(muse.links.length,3);
 assert.ok(muse.links.every(l=>l.link&&l.what));
 assert.equal(muse.title,'Aurora launches Muse model for personal assistants');
 assert.ok(story);
});

test('Japanese, Korean text without spaces: titles alike by character pairs', () => {
 const {areas:out}=worldStories({areas,sources,now:NOW,items:[
  item('s-ja','https://a.co.jp/1','政府がプライバシー法の改正案を発表した'),
  item('s-ja','https://b.co.jp/2','政府はプライバシー法の改正案を公表'),
  item('s-ko','https://c.co.kr/3','정부 개인정보보호법 개정안 발표'),
  item('s-ko','https://d.co.kr/4','정부, 개인정보보호법 개정안 공개')]});
 assert.equal(out[0].stories.length,2);
});

test('a reprint on a second domain counts once as independent', () => {
 const {areas:out}=worldStories({areas,sources,now:NOW,items:[
  item('s-en','https://one.com/a','Aurora ships Muse today'),
  item('s-en','https://two.com/a','Aurora ships Muse today','2026-12-09T09:00:00Z'),
  item('s-en','https://three.com/a','Why Aurora Muse matters, an analysis','2026-12-09T10:00:00Z')]});
 const [story]=out[0].stories;
 assert.equal(out[0].stories.length,1);
 assert.equal(story.outlets,3);
 assert.equal(story.independent,2);
});

const spread=(count,countries)=>Array.from({length:count},(_,i)=>item(countries[i%countries.length],`https://outlet${i}.${i%2?'de':'com'}/muse`,`Outlet ${i} reports Aurora Muse release number ${i}`,'2026-12-09T08:00:00Z'));

test('ten outlets in two countries make a big story, four do not', () => {
 const big=worldStories({areas,sources,now:NOW,items:spread(10,['s-en','s-de'])}).areas[0].stories[0];
 assert.equal(big.big,true);
 assert.ok(big.countries.length>=2);
 const small=worldStories({areas,sources,now:NOW,items:spread(4,['s-en','s-de'])}).areas[0].stories[0];
 assert.equal(small.big,false);
 assert.equal(small.independent,4);
});

test('five independent outlets in one country and one language are not big', () => {
 const items=Array.from({length:6},(_,i)=>item('s-en',`https://o${i}.com/a`,`Aurora Muse arrives at site ${i}`));
 assert.equal(worldStories({areas,sources,now:NOW,items}).areas[0].stories[0].big,false);
});

test('a maker feed item ranks first, then big, then wider, then newer', () => {
 const items=[
  ...spread(6,['s-en','s-de']).map(i=>({...i,what:i.what.replace('Aurora Muse','Borealis Lynx')})),
  item('s-maker','https://aurora.example/blog/post','Hermes release notes version 1.2.3 arrive','2026-12-10T05:00:00Z','feed'),
  item('s-en','https://x.com/q','Quarterly funding round for Kestrel Labs closes')];
 const out=worldStories({areas,sources,now:NOW,items}).areas[0];
 assert.equal(out.stories[0].primary,true);
 assert.equal(out.stories[1].big,true);
 assert.equal(out.stories[2].big,false);
});

test('top five, the rest counted as more, at most three links', () => {
 const words=['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot','Golf'];
 const items=words.flatMap((w,i)=>[1,2,3,4].map(k=>item('s-en',`https://o${i}${k}.com/a`,`${w} Zulu${i} report ${k}`,'2026-12-09T08:00:00Z')));
 const out=worldStories({areas,sources,now:NOW,items}).areas[0];
 assert.equal(out.stories.length,5);
 assert.equal(out.more,2);
 assert.ok(out.stories.every(s=>s.links.length<=3&&s.links.length>=1&&s.stake==='Michael builds on Hermes'));
});

const bigItems=(count,when='2026-12-09T08:00:00Z')=>Array.from({length:count},(_,i)=>item(i%2?'s-de':'s-en',`https://r${i}.${i%2?'de':'com'}/m`,`Report ${i} on Aurora Muse and Hermes`,when));

test('told once: left out next day, back as wider when doubled and big, as maker when a maker holds it', () => {
 const day1=worldStories({areas,sources,now:NOW,items:bigItems(2)});
 assert.equal(day1.areas[0].stories.length,1);
 const key=day1.areas[0].stories[0].key;
 const told=markTold(day1.memory,[key],'2026-12-09');
 // the same story the next morning: left out
 const tomorrow=worldStories({areas,sources,memory:told,now:'2026-12-10T06:00:00Z',items:bigItems(2)});
 assert.equal(tomorrow.areas[0].stories.length,0);
 assert.equal(tomorrow.areas[0].quiet,true);
 // now widely reported
 const wider=worldStories({areas,sources,memory:told,now:'2026-12-10T06:00:00Z',items:bigItems(6)});
 assert.equal(wider.areas[0].stories.length,1);
 assert.equal(wider.areas[0].stories[0].changed,'wider');
 // doubled but not big: still left out
 const notBig=worldStories({areas,sources,memory:told,now:NOW,items:[...bigItems(2),item('s-en','https://r9.com/x','Report 9 on Aurora Muse and Hermes'),item('s-en','https://r8.com/x','Report 8 on Aurora Muse and Hermes'),]});
 assert.equal(notBig.areas[0].stories.length,0);
 // a maker feed holds it
 const maker=worldStories({areas,sources,memory:told,now:NOW,items:[...bigItems(2),item('s-maker','https://aurora.example/p','Aurora Muse and Hermes announced','2026-12-10T04:00:00Z','feed')]});
 assert.equal(maker.areas[0].stories[0].changed,'maker');
 // told again as a maker story, it is not told a third time
 const again=markTold(maker.memory,[maker.areas[0].stories[0].key],'2026-12-10');
 const third=worldStories({areas,sources,memory:again,now:'2026-12-11T06:00:00Z',items:[...bigItems(2),item('s-maker','https://aurora.example/p','Aurora Muse and Hermes announced','2026-12-10T04:00:00Z','feed')]});
 assert.equal(third.areas[0].stories.length,0);
});

test('a story that was shown but not told is not remembered', () => {
 const day1=worldStories({areas,sources,now:NOW,items:bigItems(2)});
 const again=worldStories({areas,sources,memory:day1.memory,now:NOW,items:bigItems(2)});
 assert.equal(again.areas[0].stories.length,1);
});

test('distinct official releases stay separate even when related coverage could bridge the tags',()=>{
 const title='Hermes Agent release notes';
 const stable='https://github.com/example/hermes/releases/tag/v1.0.8';
 const older='https://github.com/example/hermes/releases/tag/v1.0.7';
 const canary='https://github.com/example/hermes/releases/tag/canary';
 const items=[
  item('s-en',older,title,'2026-12-08T23:00:00Z'),
  item('s-en',canary,title,'2026-12-10T02:00:00Z'),
  item('s-en',stable,title,'2026-12-10T05:00:00Z'),
  item('s-en','https://github.com/Example/Hermes/releases/tag/%761.0.8?utm_medium=news',title,'2026-12-10T05:00:00Z'),
  item('s-gb','https://one.example/releases',title),
  item('s-de','https://two.example/releases',title),
 ];
 const {areas:out,memory}=worldStories({areas,sources,now:NOW,items});
 assert.equal(out[0].stories.length,3);
 assert.deepEqual(memory.pending.map(story=>story.links.filter(link=>link.startsWith('github.com/')).length),[1,1,1]);
 assert.deepEqual(new Set(out[0].stories.map(story=>story.links.find(link=>link.outlet==='github.com')?.link)),new Set([stable,older,canary]));
 assert.equal(memory.pending.reduce((count,story)=>count+story.links.length,0),5);
});

test('the next digest remembers the exact official tag and does not suppress a new one',()=>{
 const title='Hermes Agent release notes';
 const old='https://github.com/example/hermes/releases/tag/v1.0.7';
 const next='https://github.com/example/hermes/releases/tag/v1.0.8';
 const day1=worldStories({areas,sources,now:NOW,items:[item('s-en',old,title)]});
 const told=markTold(day1.memory,[day1.areas[0].stories[0].key],'2026-12-09');
 const rollover='2026-12-11T06:00:00Z';
 const day2=worldStories({areas,sources,memory:told,now:rollover,items:[
  item('s-en','https://github.com/Example/Hermes/releases/tag/%761.0.7?utm_source=feed',title),
  item('s-en',next,title,'2026-12-11T05:00:00Z'),
 ]});
 assert.deepEqual(day2.areas[0].stories.map(story=>story.links[0].link),[next]);
 const stored=markTold(day2.memory,[day2.areas[0].stories[0].key],'2026-12-11');
 assert.equal(stored.told.length,2);
 assert.equal(worldStories({areas,sources,memory:stored,now:rollover,items:[item('s-en',next,title)]}).areas[0].stories.length,0);

 // A pre-upgrade record listed both clustered release URLs even if the body showed just one.
 const legacy={...told,told:told.told.map(story=>({...story,links:[...story.links,addressKey(next)]}))};
 assert.deepEqual(worldStories({areas,sources,memory:legacy,now:rollover,items:[
  item('s-en',next,title,'2026-12-11T05:00:00Z'),
 ]}).areas[0].stories.map(story=>story.links[0].link),[next]);
});

test('memory entries older than 30 days are dropped', () => {
 const day1=worldStories({areas,sources,now:NOW,items:bigItems(2)});
 const told=markTold(day1.memory,[day1.areas[0].stories[0].key],'2026-12-09');
 const old={...told,told:[...told.told,{...told.told[0],key:'st-old',told_on:'2026-10-01'}]};
 const kept=worldStories({areas,sources,memory:old,now:NOW,items:[]}).memory;
 assert.deepEqual(kept.told.map(e=>e.key),[told.told[0].key]);
 assert.equal(markTold(old,[],'2026-12-10').told.some(e=>e.key==='st-old'),false);
});

test('an area with a failed source is partial, never quiet', () => {
 const out=worldStories({areas,sources,now:NOW,failed:['s-de'],items:[item('s-law','https://law.com/a','Court rules on cookie banners')]});
 const ai=out.areas.find(a=>a.area==='ai'),law=out.areas.find(a=>a.area==='law');
 assert.equal(ai.coverage,'partial');
 assert.deepEqual(ai.failed_sources,['German search']);
 assert.equal(ai.quiet,false);
 assert.equal(law.coverage,'ok');
 const calm=worldStories({areas,sources,now:NOW,items:[]}).areas[0];
 assert.equal(calm.quiet,true);
});

test('the same input twice gives the same output', () => {
 const items=[...spread(10,['s-en','s-de']),...bigItems(3),item('s-law','https://law.com/a','Court rules on cookie banners')];
 const a=worldStories({areas,sources,now:NOW,items,memory:null}),b=worldStories({areas,sources,now:NOW,items:[...items].reverse(),memory:null});
 assert.deepEqual(a,worldStories({areas,sources,now:NOW,items,memory:null}));
 assert.deepEqual(a.areas.map(x=>x.stories.map(s=>s.key)),b.areas.map(x=>x.stories.map(s=>s.key)));
});

test('several remembered entries are folded before deciding, and a bad date does not wipe memory', () => {
 const day1=worldStories({areas,sources,now:NOW,items:[item('s-maker','https://aurora.example/p','Aurora Muse and Hermes announced','2026-12-09T04:00:00Z','feed')]});
 const told=markTold(day1.memory,[day1.areas[0].stories[0].key],'2026-12-09');
 const other={...told.told[0],key:'st-other',told_primary:false,links:['elsewhere.com/z'],signature:{titles:[],names:[]}};
 const mem={...told,told:[...told.told,other]};
 const out=worldStories({areas,sources,memory:mem,now:NOW,items:[item('s-maker','https://aurora.example/p','Aurora Muse and Hermes announced','2026-12-09T04:00:00Z','feed'),item('s-en','https://elsewhere.com/z','Aurora Muse and Hermes announced','2026-12-09T05:00:00Z')]});
 assert.equal(out.areas[0].stories.length,0);
 assert.throws(()=>worldStories({areas,sources,memory:told,now:'not a date',items:[]}));
 assert.throws(()=>markTold(told,[],'nonsense'));
});

test('only a leading or trailing amp segment is dropped from an address', () => {
 assert.notEqual(addressKey('https://x.com/tags/amp/news'),addressKey('https://x.com/tags/news'));
 assert.equal(addressKey('https://x.com/a/amp'),addressKey('https://x.com/a'));
});

test('memory is loaded and saved under .godspeed/brief-stories.json', () => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-stories-'));
 assert.deepEqual(loadStoryMemory(root).told,[]);
 const day1=worldStories({areas,sources,now:NOW,items:bigItems(2)});
 const told=markTold(day1.memory,[day1.areas[0].stories[0].key],'2026-12-09');
 saveStoryMemory(root,told);
 assert.ok(fs.existsSync(path.join(root,'.godspeed','brief-stories.json')));
 assert.deepEqual(loadStoryMemory(root),told);
});

// An area's pages all carry its name and its search words (invented events, invented outlets).
const searchArea=[{id:'pa',name:'Personal AI',stake:'a made-up stake'}];
const searchSource=[{id:'s-pa',name:'Search',area:'pa',lang:'en',country:null,maker:false}];
const EVENTS=[
 {core:['zephyr','orion','planner','launch'],fillers:['today','early','fast','small','wide','calm']},
 {core:['harbor','quill','leak','fined'],fillers:['court','audit','large','late','firm','quiet']},
 {core:['maple','lisbon','research','lab'],fillers:['opens','team','hires','grand','north','proud']},
 {core:['granite','silicon','chip','faster'],fillers:['bench','tests','local','cool','rival','slim']},
 {core:['council','delta','transparency','rule'],fillers:['vote','draft','panel','broad','final','brief']}];
const cap=w=>w[0].toUpperCase()+w.slice(1);
function searchPages(){
 const out=[];
 EVENTS.forEach((event,e)=>event.fillers.forEach((filler,p)=>{
  const k=e*6+p,core=event.core.filter((_,i)=>i!==p%4);          // three of the four core words, a different three each time
  out.push({e,k,title:`Personal AI agent assistant news: ${core.map(cap).join(' ')} ${filler}`,
   link:`https://outlet${String(k%14+1).padStart(2,"0")}.net/p/${k}`,at:`2026-12-09T${String(8+(k%10)).padStart(2,'0')}:00:00Z`});
 }));
 return out;
}
const run=pages=>worldStories({areas:searchArea,sources:searchSource,now:NOW,items:pages.map(p=>item('s-pa',p.link,p.title,p.at))});

test('30 pages of one area, all carrying its name and search words, become five stories, not one',()=>{
 const pages=searchPages();
 assert.equal(pages.length,30);
 assert.equal(new Set(pages.map(p=>new URL(p.link).host)).size,14);
 const {areas:out}=run(pages);
 const stories=out[0].stories;
 assert.equal(stories.length+out[0].more,5);
 assert.equal(stories.length,5);
 for(const story of stories){
  assert.equal(story.outlets,6,story.title);
  const events=new Set(story.links.map(l=>pages.find(p=>p.link===l.link).e));
  assert.equal(events.size,1,'one story is one event: '+story.title);
 }
});

test('three outlets rewriting one event stay one story, also next to a dozen unrelated pages', () => {
 const pages=searchPages().filter(p=>p.e<4||p.k===24||p.k===25||p.k===26);
 const {areas:out}=run(pages);
 const council=out[0].stories.filter(s=>s.links.some(l=>pages.find(p=>p.link===l.link).e===4));
 assert.equal(council.length,1);
 assert.equal(council[0].outlets,3);
});

test('one event reported by most of an area stays one story, not one per outlet', () => {
 const rewrites=['Zephyr launches Orion planner today','Orion planner launched by Zephyr','Zephyr Orion planner launch arrives','New Orion planner from Zephyr arrives today','Zephyr unveils Orion planner everyone','Everyone gets Orion planner as Zephyr launches','Zephyr Orion planner launched today','Orion planner: Zephyr launches it'];
 const others=['Harbor fined over Quill leak','Maple opens Lisbon lab','Granite chip tests faster','Council passes Delta rule'];
 const pages=[...rewrites,...others].map((title,i)=>item('s-pa','https://outlet'+String(i+1).padStart(2,'0')+'.net/d/'+i,'Personal AI agent assistant: '+title,'2026-12-09T0'+(i%9)+':00:00Z'));
 const {areas:out}=worldStories({areas:searchArea,sources:searchSource,now:NOW,items:pages});
 const biggest=Math.max(...out[0].stories.map(s=>s.outlets));
 assert.equal(biggest,8);
 assert.equal(out[0].stories.filter(s=>s.outlets>1).length,1);
});

test('a chain of pages A like B, B like C does not put A and C, about different events, in one story', () => {
 const a='https://alpha.net/a',b='https://beta.net/b',c='https://gamma.net/c';
 const {areas:out}=worldStories({areas,sources,now:NOW,items:[
  item('s-en',a,'Kestrel Basalt unveil Marlin Ridge'),
  item('s-en',b,'Marlin Ridge needs Velvet Quarry'),
  item('s-en',c,'Velvet Quarry meets Tundra Opal')]});
 const stories=out[0].stories;
 const holding=link=>stories.find(s=>s.links.some(l=>l.link===link));
 assert.notEqual(holding(a),holding(c),'A and C are never one story');
 assert.equal(stories.reduce((n,s)=>n+s.links.length,0),3);
 assert.ok(stories.length>=2);
});
