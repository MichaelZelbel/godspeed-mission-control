// THE WORLD, IN THE PERSON'S AREAS (2.0.0-beta.44, ticket 12, #1460).
//
// Until this release the brief knew nothing of the world beyond the pages a watch topic names. Now the
// person names the areas they follow and what is at stake for them there, in their own words
// ("Personal AI: I build Godspeed and want to be heard on the subject."), and the brief reads those
// areas from the makers' own announcements and from news searches in the person's languages. A plain
// search is not enough: "VRChat" in English found 8 articles in a week, the same search in Japanese 61.
//
//   Areas      settings record `brief`, field areas: [{id, name, stake, languages}] (saveArea, removeArea).
//   Proposal   one AI call, made only when the person asks (proposeSources): the makers' sites and a few
//              named sites, and at most two search phrasings per language. The program checks each site
//              with Hermes's feed reader and keeps only those with a feed; nothing is saved until the
//              person confirms (confirmSources). previewArea shows what it would have found yesterday.
//   Sources    `feed` {url, site, maker} and `search` {query, lang}, both with the area's id, saved as
//              the brief's sources (brief-items.mjs) and collected before the brief like every other
//              source (brief-collectors/feed.mjs and search.mjs). No AI is called while collecting.
//   Reading    feeds with Hermes's own feed reader, the optional skill rss-feeds (its scripts/feed.py,
//              installed once when missing); searches with Hermes's own web_search_tool, which is
//              keyless by default and rotates over the free tiers of several search services
//              (assistant-files/web-search.py). At most 6 searches per area a day (20 when Hermes searches
//              with a service the person has their own key for), at least 20 seconds apart, and each
//              query's answer kept for the day and reused instead of searching again. A refusal is the
//              source's error_kind 'refused' with the service's own short reason, never quiet.
//   The brief  worldForBrief hands the collected feed and search items, their sources and the areas to
//              world-stories.mjs, which groups, measures and ranks them per area.
//
// Kept on this computer only, never synced (.godspeed is never synced or indexed, file-policy.mjs):
//
//   <mission control>/.godspeed/brief-world/seen.json          when each address was first seen, 14 days
//   <mission control>/.godspeed/brief-world/pace.json          when the last search ended
//   <mission control>/.godspeed/brief-world/<day>/searches.json  the day's searches per area
//   <mission control>/.godspeed/brief-world/<day>/q-<hash>.json  one query's answer, kept for the day
//
// Google News and Bing News feeds are never used: their terms allow them only in personal feed readers.
// A search carries only the area's phrasing, never anything of the person's mail, calendar or notebook.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {atomic} from './records/store.mjs';
import {dayOf} from './trackers.mjs';
import {briefSources,saveBriefSource,forgetSource,makeItem,plainText,readItems,readStatus,collectedOn} from './brief-items.mjs';
import {worldStories,addressKey,loadStoryMemory} from './world-stories.mjs';
import {briefLanguage,LANGUAGES} from './brief-language.mjs';
import {readAnswer,callLimit} from './brief-writing.mjs';
import {hermesPython,scrubCredentials} from './runtime.mjs';
import {assistantEnvironment} from './assistant-files.mjs';
import {runChild} from './child-process.mjs';
import {publicationTime,publicationFreshness,readPublisherPublication,PUBLISHER_TIMEOUT_MS,RELEASE_EXCERPT_LIMIT} from './brief-publication.mjs';
import {githubReleaseIdentity,githubReleaseFeedRepository} from './github-release.mjs';

export const WORLD_FOLDER='brief-world';
export const WORLD_KINDS=Object.freeze(['feed','search']);
export const SEARCHES_PER_AREA=6;
export const SEARCHES_PER_AREA_OWN_KEY=20;
export const SEARCH_GAP_MS=20000;
export const SEARCH_RESULTS=20;
export const PUBLISHER_CHECKS_PER_DAY=15;
const PUBLISHER_BATCH=5;
export const PUBLISHER_COLLECT_TIMEOUT_MS=Math.ceil(PUBLISHER_CHECKS_PER_DAY/PUBLISHER_BATCH)*PUBLISHER_TIMEOUT_MS;
const RELEASE_CHECKS_PER_FEED=2;
const RELEASE_PRIORITY_LIMIT=6;
export const FEED_DAYS=3;
export const FEED_ENTRIES=20;
export const SEEN_DAYS=14;
export const PHRASINGS_PER_LANGUAGE=2;
export const MAX_SITES=12;
// What the proposal is asked for: twelve sites and two phrasings for each of six languages fit well under it.
export const PROPOSAL_TOKENS=1000;
export const MAX_LANGUAGES=6;
export const RSS_FEEDS_SKILL='official/research/rss-feeds';
// An item's text is its title, this mark, then the feed's summary or the search's description; the
// stories are grouped by the title alone (worldForBrief), the writer reads both.
export const TITLE_END=' ¶ ';

const DAY_MS=86400000;
const AREA_ID=/^[a-z0-9][a-z0-9-]{0,30}$/;
const MODES=process.platform!=='win32';
const hash=text=>createHash('sha256').update(String(text)).digest('hex');
const short=text=>hash(text).slice(0,8);
const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';
const fail=(kind,message)=>Object.assign(new Error(message),{kind});

// THE AREAS ----------------------------------------------------------------------------------------

const briefRecord=store=>{const record=store.get('settings','brief');return record&&!record.removed_at?record:{};};
const savedAreas=store=>{const areas=briefRecord(store).areas;return Array.isArray(areas)?areas:[];};

function cleanLanguages(list){
 if(!Array.isArray(list))throw Error('An area\'s languages are a list, like ["en", "ja"]');
 const codes=[...new Set(list.map(code=>String(code||'').trim().toLowerCase()))];
 const unknown=codes.find(code=>!Object.hasOwn(LANGUAGES,code));
 if(unknown!==undefined)throw Error('Godspeed cannot search in "'+unknown+'"; the languages are '+Object.keys(LANGUAGES).join(', ')+'.');
 if(!codes.length)throw Error('An area needs at least one language to search in');
 if(codes.length>MAX_LANGUAGES)throw Error('An area is searched in at most '+MAX_LANGUAGES+' languages');
 return codes;
}
// The brief's language and English, when the person names none.
export const defaultLanguages=store=>[...new Set([briefLanguage(store),'en'])];

function readArea(area){
 if(!area||typeof area!=='object'||!AREA_ID.test(String(area.id||'')))return null;
 const name=plainText(area.name,80);if(!name)return null;
 let languages;try{languages=cleanLanguages(area.languages);}catch{languages=['en'];}
 return {id:area.id,name,stake:plainText(area.stake,300)||null,languages};
}
// The areas the person follows, as saved. One that cannot be read is skipped, never the brief.
export function briefAreas(store){
 return [...new Map(savedAreas(store).map(readArea).filter(Boolean).map(a=>[a.id,a])).values()];
}

const slug=name=>String(name).normalize('NFKD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+/,'').slice(0,24).replace(/-+$/,'');

// Saves an area in the person's own words: {id?, name, stake, languages?}. A new area gets an id of its
// own from its name; one given an id replaces the area with that id.
export function saveArea(store,area){
 if(!area||typeof area!=='object'||Array.isArray(area))throw Error('An area is written as an object');
 const name=plainText(area.name,80);
 if(!name)throw Error('An area needs a name, like Personal AI');
 if(area.stake!==undefined&&area.stake!==null&&typeof area.stake!=='string')throw Error('What is at stake is said in a sentence');
 const languages=area.languages===undefined||area.languages===null?defaultLanguages(store):cleanLanguages(area.languages);
 const saved=savedAreas(store);
 let id=area.id===undefined||area.id===null||area.id===''?null:String(area.id).trim();
 if(id!==null&&!AREA_ID.test(id))throw Error('An area\'s id is small letters, digits and dashes, like personal-ai');
 if(id===null){const base=slug(name)||'area';id=base;for(let n=2;saved.some(a=>a?.id===id);n++)id=base+'-'+n;}
 const clean={id,name,stake:plainText(area.stake,300)||null,languages};
 const at=saved.findIndex(a=>a?.id===id);
 store.save('settings',{id:'brief',areas:at<0?[...saved,clean]:saved.map((a,i)=>i===at?clean:a)});
 return clean;
}

// An area removed: its definition, its sources, and their items and status at once (forgetSource).
export function removeArea(store,id){
 if(!AREA_ID.test(String(id||'')))throw Error('Choose an area by its id');
 const record=briefRecord(store),sources=Array.isArray(record.sources)?record.sources:[];
 const gone=sources.filter(s=>s&&s.area===id).map(s=>String(s.id||'')).filter(Boolean);
 if(savedAreas(store).some(a=>a?.id===id)||gone.length)store.save('settings',{id:'brief',areas:savedAreas(store).filter(a=>a?.id!==id),sources:sources.filter(s=>!(s&&s.area===id))});
 for(const source of gone)try{forgetSource(store.root,source);}catch{}
 return {area:id,sources:gone};
}

function areaOf(store,area){
 if(area&&typeof area==='object'){const read=readArea(area);if(!read)throw Error('An area needs an id and a name');return read;}
 const found=store&&briefAreas(store).find(a=>a.id===area);
 if(!found)throw Error('There is no area "'+area+'"');
 return found;
}

// ADDRESSES ----------------------------------------------------------------------------------------

const httpAddress=value=>{
 if(typeof value!=='string'||!value.trim()||value.length>2000)return null;
 try{const url=new URL(value.trim());return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}
};
// Google News and Bing News feeds may only be read in a personal feed reader, so they are never a source.
export function newsAggregator(value){
 let url;try{url=new URL(String(value));}catch{return false;}
 const host=url.hostname.toLowerCase().replace(/^www\./,'');
 if(/^news\.google\.[a-z.]+$/.test(host))return true;
 return /^(?:[a-z0-9-]+\.)*bing\.com$/.test(host)&&/^\/news(?:[/?#]|$)/i.test(url.pathname);
}
const hostOf=value=>{try{return new URL(value).hostname.toLowerCase().replace(/^www\./,'');}catch{return null;}};

// A failure's own words, short, without a key or an address that carries one: an address keeps only its
// site, and anything shaped like a credential is replaced (runtime.mjs scrubCredentials).
export function shortReason(text,fallback='It gave no reason.'){
 const line=String(text||'').replace(/\s+/g,' ').trim();
 const plain=scrubCredentials(line.replace(/\bhttps?:\/\/[^\s"'<>)]+/gi,match=>{try{return new URL(match).host;}catch{return 'an address';}}));
 const words=[...plain.trim()];
 return (words.length>200?words.slice(0,199).join('').trimEnd()+'…':words.join(''))||fallback;
}

// HOW GODSPEED REACHES HERMES ----------------------------------------------------------------------
// Tests replace any of these with useWorldTools: hermes (which Hermes, its Python and its home), run
// (a child program, runChild's contract), now and sleep (the clock the searches are spaced by), and feed
// or search themselves.

const readJson=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,''));}catch{return null;}};
function connectedHermes(store,env=process.env){
 const descriptor=readJson(env.GODSPEED_ASSISTANT_CONFIG||path.join(store.state||path.join(store.root,'.godspeed'),'assistant.json'));
 if(!descriptor?.verified||!descriptor.home)throw fail('no-hermes','Hermes is not connected to this notebook, so its feed reader and web search cannot run.');
 const {python,source}=hermesPython({executable:descriptor.executable,home:descriptor.home,sourceRoot:descriptor.sourceRoot});
 if(!python)throw fail('no-hermes','The Python that Hermes runs on was not found on this computer.');
 return {executable:descriptor.executable||'hermes',home:descriptor.home,python,source:source||null};
}
const exists=file=>{try{return fs.statSync(file).isFile();}catch{return false;}};
// Where Hermes keeps the rss-feeds skill once it is installed (tools/skills_hub.py: <HERMES_HOME>/skills,
// and an official skill goes into its category's folder).
export const feedReaderPath=home=>path.join(home,'skills','research','rss-feeds','scripts','feed.py');

// The feed reader, installed once when missing (`hermes skills install official/research/rss-feeds
// --yes`). One attempt at a time; a failed one is tried again after ten minutes, not for every feed.
const installs=new Map();
async function feedReader(tools,hermes,root){
 const installed=feedReaderPath(hermes.home);
 if(exists(installed))return installed;
 const known=installs.get(hermes.home);
 if(!known||(known.done&&!known.ok&&Date.now()-known.at>600000)){
  const entry={at:Date.now(),done:false,ok:false};
  entry.promise=Promise.resolve().then(()=>tools.run(hermes.executable,['skills','install',RSS_FEEDS_SKILL,'--yes'],{cwd:hermes.home,env:assistantEnvironment({home:hermes.home,workspace:root}),timeoutMs:150000,maxBytes:1024*1024}))
   .then(result=>{entry.ok=result?.code===0;},()=>{}).finally(()=>{entry.done=true;});
  installs.set(hermes.home,entry);
 }
 await installs.get(hermes.home).promise;
 if(exists(installed))return installed;
 // The same file in Hermes's own folder, where its optional skills ship, when the install did not work.
 const shipped=hermes.source&&path.join(hermes.source,'optional-skills','research','rss-feeds','scripts','feed.py');
 if(shipped&&exists(shipped))return shipped;
 throw fail('no-feed-reader','Hermes\'s feed reader (the rss-feeds skill) is not installed and could not be installed.');
}

const DEFAULT_TOOLS=Object.freeze({
 hermes:store=>connectedHermes(store),
 run:runChild,
 now:()=>Date.now(),
 sleep:(ms,signal)=>new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(fail('stopped','It was stopped.'));
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},Math.max(0,ms));
  const stop=()=>{clearTimeout(timer);reject(fail('stopped','It was stopped.'));};
  signal?.addEventListener('abort',stop,{once:true});
 }),
 // feed.py with its own arguments; {code, stdout, stderr} like runChild.
 async feed(args,{store,signal,tools}){
  const hermes=tools.hermes(store),reader=await feedReader(tools,hermes,store.root);
  const helper=fileURLToPath(new URL('../assistant-files/brief-feed.py',import.meta.url));
  return tools.run(hermes.python,['-I',helper,reader,...args],{cwd:path.dirname(reader),env:assistantEnvironment({home:hermes.home,workspace:store.root}),timeoutMs:60000,maxBytes:4*1024*1024,signal});
 },
 publisher:readPublisherPublication,
 // One query through Hermes's web_search_tool: {backend, own_key, answer}, answer being its own JSON.
 async search(query,{store,signal,tools}){
  const hermes=tools.hermes(store),helper=fileURLToPath(new URL('../assistant-files/web-search.py',import.meta.url));
  const run=await tools.run(hermes.python,['-I',helper,hermes.source||''],{cwd:hermes.source&&fs.existsSync(hermes.source)?hermes.source:hermes.home,env:assistantEnvironment({home:hermes.home,workspace:store.root}),input:JSON.stringify({query,limit:SEARCH_RESULTS}),timeoutMs:90000,maxBytes:2*1024*1024,signal});
  let said=null;
  for(const line of String(run?.stdout||'').trim().split(/\r?\n/).reverse()){try{said=JSON.parse(line);break;}catch{}}
  // The helper said it could not load Hermes's web search: it stopped before searching anything.
  if(said?.ok===false)throw Object.assign(fail('no-search',said.error?shortReason(said.error):'Hermes\'s web search could not be loaded on this computer.'),{unsent:true});
  if(!said||said.ok!==true||!said.answer||typeof said.answer!=='object')throw fail('no-search',said?.error?shortReason(said.error):'Hermes\'s web search could not be run on this computer.');
  return {backend:typeof said.backend==='string'?said.backend:null,own_key:said.own_key===true,answer:said.answer};
 },
});
let override=null;
// Stand-ins for a test: any of hermes, run, now, sleep, feed, search. Returns the way to take them back.
export function useWorldTools(tools){
 const before=override;override={...DEFAULT_TOOLS,...tools};
 return ()=>{override=before;};
}
const activeTools=()=>override||DEFAULT_TOOLS;
// The tools in use, a test's stand-ins included: the weekly miss count (brief-misses.mjs) reads feeds and
// searches with the same ones.
export const worldTools=()=>activeTools();

// THE FEEDS ----------------------------------------------------------------------------------------

function feedFailure(run){
 const said=String(run?.stderr||'').trim().split(/\r?\n/).filter(Boolean);
 const http=said.map(l=>/^HTTP (\d{3})\b/.exec(l)).find(Boolean);
 if(http)return fail('unreachable','The feed answered with HTTP '+http[1]+'.');
 if(said.some(l=>/^no feed found\b/i.test(l)))return fail('no-feed','No feed was found at this address.');
 const error=said.find(l=>/^error:/i.test(l));
 if(error)return fail('unreachable','The feed could not be read: '+shortReason(error.replace(/^error:\s*/i,'')));
 return fail('failed','Hermes\'s feed reader stopped'+(said.length?': '+shortReason(said.at(-1)):'.'));
}
async function runFeed(args,{store,signal,tools}){
 let run;
 try{run=await tools.feed(args,{store,signal,tools});}
 catch(error){
  if(error?.kind)throw error;
  if(error?.code==='ABORTED')throw fail('stopped','It was stopped.');
  if(error?.code==='TIMEOUT')throw fail('timeout','Hermes\'s feed reader took too long.');
  throw fail('no-feed-reader','Hermes\'s feed reader could not start.');
 }
 if(run?.code!==0)throw feedFailure(run);
 let feed;try{feed=JSON.parse(String(run.stdout||''));}catch{throw fail('failed','Hermes\'s feed reader gave an answer that could not be read.');}
 if(!feed||typeof feed!=='object'||!Array.isArray(feed.entries))throw fail('failed','Hermes\'s feed reader gave an answer that could not be read.');
 return feed;
}
const joinText=(title,more)=>{const t=plainText(title,300),m=plainText(more,600);return t&&m?t+TITLE_END+m:t||m;};
const atOf=value=>{const at=Date.parse(value);return Number.isFinite(at)?at:-Infinity;};

// A feed source's newest entries since three days back (or since the day given): the 20 newest, each
// {kind:'feed', at: published, from: the site, what: title and summary, link}.
export async function readFeed(source,{store,now=new Date(),since=null,signal=null,tools=activeTools()}={}){
 // url is the address confirmSources saves; feed_url is the name ticket 01's own example gave it.
 const url=httpAddress(source?.url||source?.feed_url);
 if(!url)throw fail('failed','This feed has no address to read.');
 if(newsAggregator(url)||newsAggregator(source.site))throw fail('not-allowed','Google News and Bing News feeds are not read: their terms allow them only in personal feed readers.');
 const day=since||new Date(new Date(now).getTime()-FEED_DAYS*DAY_MS).toISOString().slice(0,10);
 const feed=await runFeed(['read',url,'--since',day,'--limit',String(FEED_ENTRIES),'--json'],{store,signal,tools});
 const from=hostOf(source.site)||hostOf(feed.url)||hostOf(url);
 const items=feed.entries.filter(e=>e&&typeof e==='object'&&(e.title||e.summary))
  .sort((a,b)=>atOf(b.published)-atOf(a.published)).slice(0,FEED_ENTRIES)
  .map(e=>({ref:httpAddress(e.link)||String(e.title||'')+'\n'+String(e.published||''),kind:'feed',at:e.published||null,published_at:publicationTime(e.published_at),from,what:joinText(e.title,e.summary),link:httpAddress(e.link)}));
 return {items,status:{feed:hostOf(feed.url)||hostOf(url),entries:items.length}};
}

// Whether a site has a feed Hermes's feed reader can read: `feed.py read <site> --limit 1 --json` reads
// the address itself when it is a feed, else the feeds its page names, else the usual places (/feed,
// /rss.xml, ...), and names the one it read. (Its `discover` alone lists those usual places unchecked
// when a page names none, so it cannot tell a site without a feed.)
export async function checkSite(site,{store,signal=null,tools=activeTools()}={}){
 const url=httpAddress(site);
 if(!url)return {ok:false,reason:'not-an-address'};
 if(newsAggregator(url))return {ok:false,reason:'news-aggregator'};
 try{
  const feed=await runFeed(['read',url,'--limit','1','--json'],{store,signal,tools});
  const found=httpAddress(feed.url)||url;
  if(newsAggregator(found))return {ok:false,reason:'news-aggregator'};
  return {ok:true,feed:found,title:plainText(feed.title,80)||null};
 }catch(error){
  // Hermes or its feed reader missing is this computer's problem, not the site's: said, never a quiet drop.
  if(['no-hermes','no-feed-reader','stopped'].includes(error?.kind))throw error;
  return {ok:false,reason:error?.kind||'failed'};
 }
}

// THE SEARCHES -------------------------------------------------------------------------------------

const worldFolder=root=>path.join(root,'.godspeed',WORLD_FOLDER);
function folder(dir){fs.mkdirSync(dir,{recursive:true,mode:0o700});if(MODES)fs.chmodSync(dir,0o700);return dir;}
function writeJson(file,value){folder(path.dirname(file));atomic(file,JSON.stringify(value)+'\n',{mode:0o600});if(MODES)fs.chmodSync(file,0o600);}

// Day folders older than yesterday go; what a search answered is kept for its day only.
function pruneDays(root,today){
 const base=worldFolder(root),oldest=new Date(Date.parse(today+'T00:00:00Z')-DAY_MS).toISOString().slice(0,10);
 let names=[];try{names=fs.readdirSync(base);}catch{return;}
 for(const name of names)if(/^\d{4}-\d{2}-\d{2}$/.test(name)&&name<oldest)fs.rmSync(path.join(base,name),{recursive:true,force:true});
}

const publicationsFile=(root,today)=>path.join(worldFolder(root),today,'publication-dates.json');
const publisherDates=(root,today)=>new Map(Object.entries(readJson(publicationsFile(root,today))||{}));
const publisherDate=value=>publicationTime(value?.published_at??value);
const earlier=(a,b)=>a&&b?(Date.parse(a)<=Date.parse(b)?a:b):a||b||null;
// Techmeme's own article links are dated roundups, not publication evidence for the articles they cite.
const roundup=value=>hostOf(value)==='techmeme.com';
const publisherCandidates=items=>[...items].sort((a,b)=>(a.search_rank??SEARCH_RESULTS+1)-(b.search_rank??SEARCH_RESULTS+1));
const eligiblePublisher=(item,key,known)=>key&&item.link.startsWith('https://')&&!roundup(item.link)&&!known.has(key);

async function fetchPublisherDates(todo,checked,tools,{signal,save=()=>{}}={}){
 for(let i=0;i<todo.length;i+=PUBLISHER_BATCH){
  await Promise.all(todo.slice(i,i+PUBLISHER_BATCH).map(async ([key,url])=>{
   try{
    const release=githubReleaseIdentity(url);
    const found=await tools.publisher(url,{signal,...(release?{includeReleaseEvidence:true}:{})});
    const published_at=publisherDate(found);
    const release_excerpt=release&&published_at?plainText(found?.release_excerpt,RELEASE_EXCERPT_LIMIT):'';
    checked.set(key,release_excerpt?{published_at,release_excerpt}:published_at);
   }catch{}
  }));
  save();
 }
}

// Only the publisher's own feed can supply a date for its article. A link from an aggregator
// can still be checked on the actual publisher page. A feed is the publisher's own for the articles on its
// site or on a part of it: the site the person confirmed for it, or the feed's own address with an rss.,
// feed. or feeds. in front left off (ITmedia's feed is at rss.itmedia.co.jp, its articles at
// www.itmedia.co.jp and atmarkit.itmedia.co.jp, #1630). Two short labels such as co.uk are a registry's,
// never one publisher's site.
const registry=host=>/^[a-z]{2,3}\.[a-z]{2}$/.test(host);
const feedSite=host=>{const rest=host.replace(/^(?:rss|feeds?)\./,'');return rest!==host&&rest.includes('.')&&!registry(rest)?rest:host;};
const ownArticle=(source,host)=>[source?.site,source?.url,source?.feed_url].map(hostOf).filter(Boolean).map(feedSite)
 .some(site=>host===site||host.endsWith('.'+site));
function datedFeedItems(items,sources){
 const byId=new Map(sources.filter(s=>s.kind==='feed').map(s=>[s.id,s]));
 const result=new Map();
 for(const item of items){
  if(item.kind!=='feed'||roundup(item.link))continue;
  const source=byId.get(item.source),host=hostOf(item.link);
  const published_at=publicationTime(item.published_at),key=addressKey(item.link);
  if(!host||!ownArticle(source,host)||!key||!published_at)continue;
  const known=result.get(key);
  if(!known||Date.parse(published_at)<Date.parse(known.published_at))result.set(key,{...item,published_at});
 }
 return result;
}

// Called only while collecting sources under the collection lock. One local-day budget for
// the whole notebook, regardless of how many search sources it follows. Claim every lookup
// before fetching, so a restart or another collection does not spend the same budget again.
export async function collectPublisherDates({store,today,only=null,tools=activeTools()}){
 const sources=briefSources(store).filter(s=>s.enabled!==false&&WORLD_KINDS.includes(s.kind));
 if(!sources.length)return;
 const items=readItems(store.root,{day:today,sources:sources.map(s=>s.id)});
 const known=datedFeedItems(items,sources),checked=publisherDates(store.root,today),todo=[];
 const eligible=(item,key)=>eligiblePublisher(item,key,known)&&(!only||only.includes(item.source));
 const claim=(key,item)=>{checked.set(key,null);todo.push([key,item.link]);};

 // The configured makers' own release feeds get a turn before search fills the shared budget.
 const releaseFeeds=new Map();
 for(const source of sources){
  if(source.kind!=='feed'||source.maker!==true)continue;
  const repository=githubReleaseFeedRepository(source.url||source.feed_url);
  if(repository)releaseFeeds.set(source.id,{repository,items:new Map(),attempted:0});
 }
 const attemptedReleases=new Set();
 for(const item of items){
  const feed=releaseFeeds.get(item.source);
  if(!feed||githubReleaseIdentity(item.link)?.repository!==feed.repository)continue;
  const key=addressKey(item.link);
  if(!eligible(item,key)||feed.items.has(key))continue;
  feed.items.set(key,item);
  if(checked.has(key)){feed.attempted++;attemptedReleases.add(key);}
 }
 for(let round=0;round<RELEASE_CHECKS_PER_FEED;round++){
  for(const feed of releaseFeeds.values()){
   if(checked.size>=PUBLISHER_CHECKS_PER_DAY||attemptedReleases.size>=RELEASE_PRIORITY_LIMIT)break;
   if(feed.attempted>round)continue;
   const next=[...feed.items].find(([key])=>!checked.has(key));
   if(!next)continue;
   claim(...next);feed.attempted++;attemptedReleases.add(next[0]);
  }
 }

 for(const item of publisherCandidates(items)){
  const key=addressKey(item.link);
  if(checked.size>=PUBLISHER_CHECKS_PER_DAY)break;
  if(!eligible(item,key)||checked.has(key))continue;
  claim(key,item);
 }
 if(!todo.length)return;
 const save=()=>writeJson(publicationsFile(store.root,today),Object.fromEntries(checked));
 save();
 await fetchPublisherDates(todo,checked,tools,{save});
}

// When Godspeed first saw each address (the search gives no date), for 14 days.
function readSeen(root){const data=readJson(path.join(worldFolder(root),'seen.json'));return data&&typeof data.seen==='object'&&!Array.isArray(data.seen)?data.seen:{};}
function writeSeen(root,seen,nowMs){
 const kept=Object.fromEntries(Object.entries(seen).filter(([,at])=>Number.isFinite(Date.parse(at))&&nowMs-Date.parse(at)<=SEEN_DAYS*DAY_MS));
 writeJson(path.join(worldFolder(root),'seen.json'),{seen:kept});
}

// One search at a time in this program, so the day's count and the spacing are read and written by one.
// (One collection runs at a time on this computer: brief-items.mjs takeCollectLock.)
let queue=Promise.resolve();
function oneAtATime(work){const run=queue.then(work,work);queue=run.catch(()=>{});return run;}

const queryKey=(query,lang)=>hash(String(lang||'')+'\n'+String(query).toLowerCase());
// What a search answered, as {title, url, description}: at most SEARCH_RESULTS, each with an address.
const searchResults=answer=>(Array.isArray(answer?.data?.web)?answer.data.web:[]).slice(0,SEARCH_RESULTS).map(r=>({title:plainText(r?.title,300),url:httpAddress(r?.url),description:plainText(r?.description,600)})).filter(r=>r.url&&(r.title||r.description));
const searchFailure=error=>{
 const kind=error?.code==='ABORTED'?'stopped':error?.code==='TIMEOUT'?'timeout':error?.code==='SPAWN_FAILED'?'no-search':error?.kind||'no-search';
 const message=error?.kind?error.message:kind==='timeout'?'Hermes\'s web search took too long.':kind==='stopped'?'It was stopped.':'Hermes\'s web search could not be run on this computer.';
 // One that never left this computer (no Hermes, its Python could not start, its web search could not be loaded).
 return Object.assign(fail(kind,message),{unsent:error?.unsent===true||error?.kind==='no-hermes'||error?.code==='SPAWN_FAILED'});
};

// One search for the weekly count of missed stories (brief-misses.mjs): the same helper as the
// collection's, one at a time and at least 20 seconds after the last search ended (pace.json, which the
// collection's searches keep too), but never counted in an area's searches of the day and never kept for
// the day: the count has its own weekly limit. Returns {service, results:[{title, url, description}]}
// without Google News or Bing News addresses; a refusal throws error.kind 'refused' with the service's
// own short reason, a search that never left this computer has error.unsent.
export async function searchApart(query,{store,signal=null,tools=activeTools()}={}){
 const words=plainText(query,200);
 if(!words)throw fail('failed','This search has no words to search for.');
 return oneAtATime(async()=>{
  if(signal?.aborted)throw fail('stopped','It was stopped.');
  const paceFile=path.join(worldFolder(store.root),'pace.json'),last=Date.parse(readJson(paceFile)?.last_at);
  const wait=Number.isFinite(last)?Math.min(SEARCH_GAP_MS,last+SEARCH_GAP_MS-tools.now()):0;
  if(wait>0)await tools.sleep(wait,signal);
  if(signal?.aborted)throw fail('stopped','It was stopped.');
  writeJson(paceFile,{last_at:new Date(tools.now()).toISOString()});
  let said;
  try{said=await tools.search(words,{store,signal,tools});}
  catch(error){throw searchFailure(error);}
  finally{writeJson(paceFile,{last_at:new Date(tools.now()).toISOString()});}
  const answer=said?.answer||{};
  if(answer.success!==true)throw fail('refused',shortReason(answer.error,'The search service refused without a reason.'));
  return {service:said.backend||null,results:searchResults(answer).filter(r=>!newsAggregator(r.url))};
 });
}

// A search source's results: each {kind:'search', at: when Godspeed first saw that address, from: the
// outlet's domain, what: title and description, link}. Its area searches at most 6 times a day (20 with
// the person's own key), at least 20 seconds after the last search ended, and a query already answered
// today is answered from that day's answer. A refusal throws error.kind 'refused' with the service's
// own short reason.
export async function searchSource(source,{store,now=new Date(),signal=null,tools=activeTools()}={}){
 const query=plainText(source?.query,200);
 if(!query)throw fail('failed','This search has no words to search for.');
 const lang=Object.hasOwn(LANGUAGES,String(source.lang||''))?source.lang:null;
 const area=String(source.area||'');
 return oneAtATime(async()=>{
  if(signal?.aborted)throw fail('stopped','It was stopped.');
  const root=store.root,today=dayOf(new Date(now),zoneOf(store)),dayDir=path.join(worldFolder(root),today);
  pruneDays(root,today);
  const keptFile=path.join(dayDir,'q-'+queryKey(query,lang).slice(0,32)+'.json');
  let kept=readJson(keptFile),reused=!!kept;
  if(!kept){
   const budgetFile=path.join(dayDir,'searches.json'),budget={areas:{},...(readJson(budgetFile)||{})};
   const limit=budget.own_key===true?SEARCHES_PER_AREA_OWN_KEY:SEARCHES_PER_AREA,used=Number(budget.areas?.[area])||0;
   if(used>=limit)throw fail('daily-limit','This area was searched '+used+' times today, the most a day; this search waits for tomorrow.');
   const paceFile=path.join(worldFolder(root),'pace.json'),last=Date.parse(readJson(paceFile)?.last_at);
   // At most one gap: a stamp from a clock that once ran ahead never holds the searches back for longer.
   const wait=Number.isFinite(last)?Math.min(SEARCH_GAP_MS,last+SEARCH_GAP_MS-tools.now()):0;
   if(wait>0)await tools.sleep(wait,signal);
   if(signal?.aborted)throw fail('stopped','It was stopped.');
   // Counted before it is made, and marked as asked, so a search whose program dies half way is not made
   // again today.
   budget.areas={...budget.areas,[area]:used+1};
   writeJson(budgetFile,budget);
   writeJson(paceFile,{last_at:new Date(tools.now()).toISOString()});
   writeJson(keptFile,{query,lang,state:'asked',at:new Date(tools.now()).toISOString()});
   let said;
   try{said=await tools.search(query,{store,signal,tools});}
   catch(error){
    // A search that failed (no answer, too slow, stopped) is not kept for the day: a later collection
    // may try it again within the day's limit. One that never left this computer (no Hermes, its Python
    // could not start, its web search could not be loaded) is not counted either.
    fs.rmSync(keptFile,{force:true});
    if(error?.unsent===true||error?.kind==='no-hermes'||error?.code==='SPAWN_FAILED')writeJson(budgetFile,{...budget,areas:{...budget.areas,[area]:used}});
    else writeJson(paceFile,{last_at:new Date(tools.now()).toISOString()});
    const kind=error?.code==='ABORTED'?'stopped':error?.code==='TIMEOUT'?'timeout':error?.code==='SPAWN_FAILED'?'no-search':error?.kind||'no-search';
    const message=error?.kind?error.message:kind==='timeout'?'Hermes\'s web search took too long.':kind==='stopped'?'It was stopped.':'Hermes\'s web search could not be run on this computer.';
    throw fail(kind,message);
   }
   writeJson(paceFile,{last_at:new Date(tools.now()).toISOString()});
   writeJson(budgetFile,{...budget,own_key:said.own_key===true,service:said.backend||null});
   const answer=said.answer||{};
   kept=answer.success===true
    ?{query,lang,state:'answered',service:said.backend||null,at:new Date(tools.now()).toISOString(),results:searchResults(answer)}
    :{query,lang,state:'refused',service:said.backend||null,at:new Date(tools.now()).toISOString(),reason:shortReason(answer.error,'The search service refused without a reason.')};
   writeJson(keptFile,kept);
  }
  if(kept.state==='refused')throw fail('refused',kept.reason);
  if(kept.state!=='answered')throw fail('failed','This search was made earlier today and its answer was lost; it is made again tomorrow.');
  const nowMs=tools.now(),seen=readSeen(root);let changed=false;
  const items=[];
  for(const result of kept.results||[]){
   // A search service can answer with Google News's own article addresses (seen on 11 December 2026 for a
   // Japanese query); those are Google News's feed, never a source of the brief.
   if(newsAggregator(result.url))continue;
   const key=addressKey(result.url);if(!key)continue;
   if(!seen[key]){seen[key]=new Date(nowMs).toISOString();changed=true;}
   items.push({ref:result.url,kind:'search',at:seen[key],search_rank:items.length+1,from:hostOf(result.url),what:joinText(result.title,result.description),link:result.url});
  }
  if(changed||!fs.existsSync(path.join(worldFolder(root),'seen.json')))writeSeen(root,seen,nowMs);
  return {items,status:{service:kept.service||null,reused}};
 });
}

// THE PROPOSAL -------------------------------------------------------------------------------------

const PROPOSAL_CONTRACT='The person follows this area and says what is at stake for them in it. Name where its news is first published. '
 +'Return only JSON {"sites":[{"url":string,"name":string,"maker":boolean}],"searches":[{"lang":string,"query":string}]}. '
 +'sites: the makers\' own sites, blogs, newsrooms and release notes (maker: true), and a few named news sites that cover the area closely (maker: false); at most '+MAX_SITES+'; each the address of the site or of its news page; never Google News, Bing News or another news aggregator. '
 +'searches: at most '+PHRASINGS_PER_LANGUAGE+' per language in area.languages, lang being its code; each written the way a speaker of that language would type it into a news search, a few words, no quotation marks and no search operators. '
 +'Use only the area\'s name and stake; there is nothing else about the person here. '
 +'Answer in at most '+PROPOSAL_TOKENS.toLocaleString('en')+' tokens.';

// The proposal, read as the brief's checks read theirs (brief-writing.mjs readAnswer, ticket 31, #1517): the
// first complete JSON object with sites or searches, bare, in a fence or between sentences. Until then only
// a whole answer with its fence taken off was read, so a sentence before the fence lost the proposal. With
// none the proposal fails as before ('unusable'), and the error keeps why (answer_problem).
function proposalAnswer(raw){
 const read=readAnswer(raw,['sites','searches']);
 if(!read.value)throw Object.assign(fail('unusable','The AI\'s proposal could not be read, so nothing was proposed or saved.'),{answer_problem:read.problem});
 return read.value;
}

export const feedSource=(area,{feed,site,name,maker,note})=>({id:area.id+'-feed-'+short(feed),kind:'feed',label:plainText(name,80)||hostOf(site)||hostOf(feed),area:area.id,url:feed,site:site||null,maker:maker===true,...(typeof note==='string'&&note.trim()?{note}:{})});
export const searchDefinition=(area,{query,lang,note})=>({id:area.id+'-search-'+short(lang+'\n'+query.toLowerCase()),kind:'search',label:query,area:area.id,query,lang,...(typeof note==='string'&&note.trim()?{note}:{})});

// Godspeed proposes, the person confirms: one AI call (the notebook's own AI, as the brief uses), asked for
// at most PROPOSAL_TOKENS and given a check's room for thinking on top (callLimit), for the
// makers' sites, a few named sites and the search phrasings; each site is kept only when Hermes's feed
// reader finds its feed, at most two phrasings per language of the area are kept. Nothing is saved here.
// Returns {area, sources, dropped}: sources ready for confirmSources, dropped [{url, reason}] or
// [{query, lang, reason}].
export async function proposeSources(area,{provider,store,now=new Date(),signal=null,tools=activeTools()}={}){
 if(typeof provider!=='function')throw Error('Godspeed needs your AI to propose where to look: connect one in Settings, Your AI.');
 if(!store)throw Error('Godspeed needs this notebook to check the proposed sites');
 const a=areaOf(store,area);
 const raw=await provider({kind:'brief-world-proposal',max_tokens:callLimit(PROPOSAL_TOKENS),context:{area:{name:a.name,stake:a.stake,languages:a.languages.map(code=>({code,name:LANGUAGES[code]}))},today:new Date(now).toISOString().slice(0,10)},contract:PROPOSAL_CONTRACT,...(signal?{signal}:{})});
 const answer=proposalAnswer(raw),dropped=[],sites=[],seen=new Set();
 for(const site of Array.isArray(answer.sites)?answer.sites:[]){
  const given=typeof site==='string'?site:site?.url,url=httpAddress(given);
  if(!url){dropped.push({url:plainText(given,200)||null,reason:'not-an-address'});continue;}
  if(newsAggregator(url)){dropped.push({url,reason:'news-aggregator'});continue;}
  const key=addressKey(url);if(seen.has(key))continue;seen.add(key);
  if(sites.length>=MAX_SITES){dropped.push({url,reason:'too-many'});continue;}
  sites.push({url,name:plainText(site?.name,80)||null,maker:site?.maker===true});
 }
 const checked=await Promise.all(sites.map(async site=>({site,found:await checkSite(site.url,{store,signal,tools})})));
 const sources=[],feeds=new Set();
 for(const {site,found} of checked){
  if(!found.ok){dropped.push({url:site.url,reason:found.reason});continue;}
  if(feeds.has(found.feed))continue;feeds.add(found.feed);
  sources.push(feedSource(a,{feed:found.feed,site:site.url,name:site.name||found.title,maker:site.maker}));
 }
 const perLanguage=new Map();
 for(const search of Array.isArray(answer.searches)?answer.searches:[]){
  const query=plainText(search?.query,200),lang=String(search?.lang||'').trim().toLowerCase();
  if(!query)continue;
  if(!a.languages.includes(lang)){dropped.push({query,lang:lang||null,reason:'other-language'});continue;}
  const list=perLanguage.get(lang)||[];
  if(list.some(q=>q.toLowerCase()===query.toLowerCase()))continue;
  if(list.length>=PHRASINGS_PER_LANGUAGE){dropped.push({query,lang,reason:'too-many'});continue;}
  list.push(query);perLanguage.set(lang,list);
  sources.push(searchDefinition(a,{query,lang}));
 }
 return {area:a.id,sources,dropped};
}

// The sources the person chose, saved as the brief's sources of that area. Only this saves a source.
// chosen: the proposal's sources, or ones the person wrote: {kind:'feed', url, site?, label?, maker?}
// (a feed address checkSite found) or {kind:'search', query, lang}.
export function confirmSources(store,areaId,chosen){
 const a=briefAreas(store).find(x=>x.id===areaId);
 if(!a)throw Error('Save the area first, then choose its sources');
 if(!Array.isArray(chosen))throw Error('Choose the sources as a list');
 const definitions=chosen.map(c=>{
  if(!c||typeof c!=='object')throw Error('A source is written as an object');
  if(c.kind==='feed'){
   const feed=httpAddress(c.url||c.feed);
   if(!feed)throw Error('A feed needs its address');
   if(newsAggregator(feed)||newsAggregator(c.site))throw Error('Google News and Bing News feeds cannot be a source: their terms allow them only in personal feed readers');
   return feedSource(a,{feed,site:httpAddress(c.site),name:c.label||c.name,maker:c.maker,note:c.note});
  }
  if(c.kind==='search'){
   const query=plainText(c.query,200),lang=String(c.lang||'').trim().toLowerCase();
   if(!query)throw Error('A search needs its words');
   if(!Object.hasOwn(LANGUAGES,lang))throw Error('A search needs its language, one of '+Object.keys(LANGUAGES).join(', '));
   return searchDefinition(a,{query,lang,note:c.note});
  }
  throw Error('An area\'s sources are feeds and searches');
 });
 return definitions.map(definition=>saveBriefSource(store,definition));
}

// THE PREVIEW AND THE BRIEF ------------------------------------------------------------------------

const toStorySource=s=>({id:s.id,name:s.label||s.id,area:s.area,lang:s.lang||null,country:null,maker:s.maker===true});
// The stories are grouped by an item's title, without the summary after it.
const titleOnly=item=>{const what=String(item?.what||''),at=what.indexOf(TITLE_END);return at>0?{...item,what:what.slice(0,at)}:item;};

// A publisher whose clock runs ahead, or that writes its local time and calls it GMT, dates an article up to a
// day after the brief's own clock: that article was published now, today. A date further ahead is no date
// (#1630). A calendar date of the next day can be the publisher's own today, so it counts as today.
function publishedBy(stamp,instant,zone){
 const limit=new Date(instant.getTime()+DAY_MS);
 if(stamp.length===10){const today=dayOf(instant,zone);return stamp<=today?stamp:stamp<=dayOf(limit,zone)?today:null;}
 const at=Date.parse(stamp);
 return at<=instant.getTime()?stamp:at<=limit.getTime()?instant.toISOString():null;
}

// An article without a publication date the brief can trust is not news, and the brief leaves it out without a
// word: its area is as quiet as one with nothing new (20 December 2026: "don't throw error messages at me",
// #1630). Which sources' results were left out so (unverified_sources) is said only in Settings' preview of an
// area, where the person chooses its sources; the writer is never given it.
function publishedWorld({store,items,sources,areas,now,since,failed,memory=null,checked=null}){
 const instant=new Date(now),zone=zoneOf(store),today=dayOf(instant,zone);
 checked||=publisherDates(store.root,today);
 const feeds=datedFeedItems(items,sources),unverified=new Set(),usable=[];
 for(const item of items){
  const key=addressKey(item.link);
  if(!key)continue;
  if(roundup(item.link)){unverified.add(item.source);continue;}
  const feed=feeds.get(key),page=checked.get(key),pageDate=publisherDate(page);
  const release=githubReleaseIdentity(item.link)?pageDate:null;
  const stated=release||earlier(feed?.published_at,pageDate);
  const published_at=stated?publishedBy(stated,instant,zone):null;
  if(!published_at){unverified.add(item.source);continue;}
  const event_at=release?published_at:null;
  const day=published_at.length===10?published_at:dayOf(new Date(published_at),zone);
  if(day<since)continue;
  usable.push(titleOnly({...item,what:feed?.what||item.what,at:published_at,published_at,event_at,publication_day:day,found_at:item.kind==='search'?item.at:null,
   ...(event_at&&page?.release_excerpt?{release_excerpt:page.release_excerpt}:{}),
   freshness:publicationFreshness(published_at,instant,today),
   publication_source:!release&&stated===feed?.published_at?'publisher-feed':'publisher-page'}));
 }
 const result=worldStories({items:usable,sources:sources.map(toStorySource),areas,memory,now,failed});
 for(const area of result.areas){
  const names=sources.filter(s=>s.area===area.area&&unverified.has(s.id)).map(s=>s.label||s.id);
  if(names.length)area.unverified_sources=names;
 }
 return result;
}

// "What it would have found yesterday": the area's sources (the proposal's, before they are confirmed,
// or the saved ones) collected once for the day before, and ranked as world-stories.mjs ranks them, as
// if nothing had been told yet. Nothing is kept in the brief's items; the searches count in the day's
// limit and their answers are kept for the day, so the morning's collection reuses them.
export async function previewArea(area,sources=null,{store,now=new Date(),signal=null,tools=activeTools()}={}){
 if(!store)throw Error('Godspeed needs this notebook to preview an area');
 const a=areaOf(store,area);
 const list=(Array.isArray(sources)?sources:briefSources(store).filter(s=>s.area===a.id&&s.enabled!==false))
  .filter(s=>s&&WORLD_KINDS.includes(s.kind)).map((s,i)=>({...s,id:String(s.id||a.id+'-preview-'+i),label:s.label||s.query||hostOf(s.url)||'source '+(i+1),area:a.id}));
 const dayBefore=new Date(new Date(now).getTime()-DAY_MS).toISOString().slice(0,10);
 const items=[],failed=[],errors=[];
 await Promise.all(list.map(async source=>{
  try{
   const found=source.kind==='feed'?await readFeed(source,{store,now,since:dayBefore,signal,tools}):await searchSource(source,{store,now,signal,tools});
   for(const raw of found.items){const item=makeItem(raw,{source,now});if(item)items.push(item);}
  }catch(error){failed.push(source.id);errors.push({source:source.id,label:source.label,error_kind:error?.kind||'failed',error:shortReason(error?.message)});}
 }));
 const known=datedFeedItems(items,list),checked=publisherDates(store.root,dayOf(new Date(now),zoneOf(store))),todo=[];
 for(const item of publisherCandidates(items)){
  if(todo.length>=PUBLISHER_BATCH||signal?.aborted)break;
  const key=addressKey(item.link);
  if(!eligiblePublisher(item,key,known)||checked.has(key))continue;
  checked.set(key,null);
  todo.push([key,item.link]);
 }
 await fetchPublisherDates(todo,checked,tools,{signal});
 const world=publishedWorld({store,items,sources:list,areas:[a],now,since:dayBefore,failed,checked});
 return {...world.areas[0],day:dayBefore,errors};
}

// Which world sources did not bring today's news: status is the brief's own list (briefCollection's
// sources) or status.json's record (brief-items.mjs readStatus), read when none is given.
function failedSources(store,sources,status,now){
 const today=dayOf(new Date(now),zoneOf(store));
 if(Array.isArray(status)){const by=new Map(status.map(s=>[s?.source,s]));return sources.filter(s=>by.get(s.id)?.ok!==true).map(s=>s.id);}
 const record=status&&typeof status==='object'?status:readStatus(store.root);
 return sources.filter(s=>!(record[s.id]?.ok===true&&collectedOn(record[s.id],today,zoneOf(store)))).map(s=>s.id);
}

// For the writing step: the collected feed and search items with their sources and the areas, grouped,
// measured and ranked per area by world-stories.mjs. Returns its {areas, memory}; the brief marks what
// it told (markTold) and keeps the memory (saveStoryMemory) after it is sent.
export function worldForBrief({store,items=[],status=null,now=new Date(),since=null,memory=null}){
 const areas=briefAreas(store);
 const sources=briefSources(store).filter(s=>WORLD_KINDS.includes(s.kind)&&s.enabled!==false&&areas.some(a=>a.id===s.area));
 return publishedWorld({store,items:(Array.isArray(items)?items:[]).filter(i=>WORLD_KINDS.includes(i?.kind)),sources,areas,
  memory:memory||loadStoryMemory(store.root),now,since:since||dayOf(new Date(new Date(now).getTime()-FEED_DAYS*DAY_MS),zoneOf(store)),failed:failedSources(store,sources,status,now)});
}
