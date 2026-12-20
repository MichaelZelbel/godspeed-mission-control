// The world part of the morning brief: collected articles become stories, each story is measured
// by how many outlets report it, ranked inside its area, and told once unless it changed (ticket
// 04 of 2.0.0-beta.44; rules from Hermes's news-monitoring procedure: one event instead of
// syndicated copies and URL variants, a failed source is unknown coverage and never quiet).
// Pure: no AI call, no network. Only loadStoryMemory and saveStoryMemory touch a file.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {githubReleaseIdentity} from './github-release.mjs';

export const DAY_MS=86400000;
// Two articles belong to one story only when first seen this close together.
export const STORY_WINDOW_DAYS=3;
// A story is big with this many independent outlets ...
export const BIG_OUTLETS=5;
// ... in at least this many countries or languages, all within the window.
export const BIG_SPREAD=2;
// At least this share of the smaller title's words (or character pairs) in common makes titles alike.
export const TITLE_SHARE=0.5;
// Distinctive names two articles must share to be one story without alike titles.
export const SHARED_NAMES=2;
// Words in at least this share of an area's titles (when it has at least BACKGROUND_MIN_TITLES different
// titles) are what every page found for the area shares (its search words): they never make titles alike.
// Near all of them, so that the words of one event reported by most outlets are not taken for search words.
export const BACKGROUND_SHARE=0.9;
export const BACKGROUND_MIN_TITLES=10;
export const TOP_STORIES=5;
export const MAX_LINKS=3;
export const MEMORY_DAYS=30;
export const MEMORY_FILE='brief-stories.json';

const TRACKING=/^(utm_.*|fbclid|gclid|ref|oc|amp)$/i;

// The address of an article without what makes the same article look different: tracking
// parameters, www., a trailing slash, AMP forms. Null when it is no address.
export function addressKey(link){
 let url;
 try{url=new URL(String(link).trim());}catch{return null;}
 if(!/^https?:$/.test(url.protocol))return null;
 const release=githubReleaseIdentity(url);
 if(release)return 'github.com/'+release.repository+'/releases/tag/'+encodeURIComponent(release.tag);
 const host=url.host.toLowerCase().replace(/^www\./,'');
 let pathname=url.pathname.replace(/^\/amp(?=\/)/i,'').replace(/\/amp\/*$/i,'').replace(/\.amp(?=\.\w+$|$)/i,'').replace(/\/+$/,'');
 const query=[...url.searchParams].filter(([k])=>!TRACKING.test(k)).map(([k,v])=>k+'='+v).sort().join('&');
 return host+pathname+(query?'?'+query:'');
}

const SECOND_LEVEL=new Set(['co','com','org','net','gov','ac','edu','ne','or','go']);
// The registered domain: example.co.uk, not news.example.co.uk.
export function registeredDomain(host){
 const labels=String(host).toLowerCase().replace(/^www\./,'').split('.').filter(Boolean);
 if(labels.length<=2||/^[\d.]+$/.test(host))return labels.join('.');
 const last=labels.at(-1),second=labels.at(-2);
 return (last.length===2&&SECOND_LEVEL.has(second)?labels.slice(-3):labels.slice(-2)).join('.');
}

// Two-letter endings that are used worldwide, not as a country.
const GENERIC_TLD=new Set(['ai','io','tv','co','me','ly','fm','cc','ws','to','gg','sh','so','vc','ms','eu','ac','ag','dj']);
export function countryOfHost(host){
 const tld=String(host).toLowerCase().split('.').at(-1);
 if(!/^[a-z]{2}$/.test(tld)||GENERIC_TLD.has(tld))return null;
 return tld==='uk'?'GB':tld.toUpperCase();
}

// The commonest words of the 13 brief languages; they never make two titles alike.
const STOPWORDS=new Set(`
the a an of in on at to for and or is are was were be with by from as it its this that new says said
der die das den dem des ein eine einer eines und oder ist sind war mit von zu im am auf fuer für bei nach aus über ueber neue neuer neues
le la les un une des du de et ou est sont dans sur pour par avec au aux en
el los las una unos unas del y o es son en con por para al
o os as um uma uns umas do da dos das e ou em no na nos nas com
il lo gli i uno di da e o è sono nel nella con per
het een van en of is zijn in op met voor
ve bir bu şu ile için de da mi
yang dan di ke dari untuk dengan ini itu
की के का में है और से पर को
في من على إلى عن مع هذا هذه و
`.split(/\s+/).filter(Boolean));

const CJK='\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}';
const TOKEN=new RegExp(`[${CJK}]+|(?:(?![${CJK}])[\\p{L}\\p{M}\\p{N}])(?:(?![${CJK}])[\\p{L}\\p{M}\\p{N}._'’-])*`,'gu');
const CJK_RUN=new RegExp(`^[${CJK}]+$`,'u');
const LATIN_WORD=/[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}._-]*/gu;
const trimEdge=s=>s.replace(/^[._'’-]+|[._'’-]+$/g,'');

// The words of a title: lowercase words without the commonest ones; text without spaces
// (Japanese, Korean, Thai, Chinese) gives pairs of characters instead.
export function titleTokens(title){
 const out=new Set();
 for(const raw of String(title||'').toLowerCase().match(TOKEN)||[]){
  if(CJK_RUN.test(raw)){
   const chars=[...raw];
   if(chars.length===1)out.add(raw);
   for(let i=0;i<chars.length-1;i++)out.add(chars[i]+chars[i+1]);
  }else{
   const word=trimEdge(raw);
   if(word.length>=2&&!STOPWORDS.has(word))out.add(word);
  }
 }
 return [...out];
}

// Distinctive names: Latin words that start with a capital or hold a digit (Muse, Llama, 2026.4.2),
// also inside Japanese, Korean, Hindi or Arabic text. Bare numbers (a year) and the area's own
// name are no names.
export function distinctiveNames(title,areaName=''){
 const own=new Set(titleTokens(areaName).concat(String(areaName).toLowerCase().split(/\s+/)));
 const out=new Set();
 for(const raw of String(title||'').match(LATIN_WORD)||[]){
  const word=trimEdge(raw),lower=word.toLowerCase();
  if(word.length<2||STOPWORDS.has(lower)||own.has(lower)||/^\p{N}+$/u.test(word))continue;
  if(/^\p{Lu}/u.test(word)||/\p{N}/u.test(word))out.add(lower);
 }
 return [...out];
}

const common=(a,b)=>{const set=new Set(b);return a.filter(x=>set.has(x)).length;};
export function titlesAlike(a,b){
 if(!a.length||!b.length)return false;
 const n=common(a,b);
 return n>=2&&n/Math.min(a.length,b.length)>=TITLE_SHARE;
}
export const sharedNames=(a,b)=>common(a,b)>=SHARED_NAMES;

const normalTitle=title=>String(title||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const toMs=value=>value instanceof Date?value.getTime():typeof value==='number'?value:Date.parse(value);
const dayOf=ms=>new Date(ms).toISOString().slice(0,10);
const dayMs=day=>Date.parse(day+'T00:00:00Z');

function groups(count,joined){
 const parent=[...Array(count).keys()];
 const find=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
 for(let i=0;i<count;i++)for(let j=i+1;j<count;j++)if(joined(i,j)){const a=find(i),b=find(j);if(a!==b)parent[Math.max(a,b)]=Math.min(a,b);}
 const by=new Map();
 for(let i=0;i<count;i++){const root=find(i);if(!by.has(root))by.set(root,[]);by.get(root).push(i);}
 return [...by.values()];
}

// Counts for a set of articles: outlets, independent (reprints with an identical title count once),
// countries, languages.
function measure(articles){
 const outlets=[...new Set(articles.map(a=>a.outlet))].sort();
 const independent=groups(outlets.length,(i,j)=>articles.some(a=>a.outlet===outlets[i]&&articles.some(b=>b.outlet===outlets[j]&&b.title_key===a.title_key))).length;
 return {outlets:outlets.length,independent,
  countries:[...new Set(articles.map(a=>a.country).filter(Boolean))].sort(),
  languages:[...new Set(articles.map(a=>a.lang).filter(Boolean))].sort()};
}

const isBig=m=>m.independent>=BIG_OUTLETS&&Math.max(m.countries.length,m.languages.length)>=BIG_SPREAD;

function prepare(items,sourceById,areaById){
 const byAddress=new Map();
 for(const item of items||[]){
  if(!item||(item.kind!=='feed'&&item.kind!=='search'))continue;
  const source=sourceById.get(item.source);
  if(!source||!areaById.has(source.area))continue;
  const address=addressKey(item.link),at=toMs(item.at),title=String(item.what||'').trim();
  if(!address||!Number.isFinite(at)||!title)continue;
  const host=new URL(item.link).host.replace(/^www\./i,'').toLowerCase();
  const article={id:item.id,source:source.id,area:source.area,address,at,title,from:item.from||null,link:item.link,
   release:githubReleaseIdentity(item.link),
   ...(item.published_at?{published_at:item.published_at,event_at:item.event_at||null,publication_day:item.publication_day,publication_source:item.publication_source,found_at:item.found_at||null,freshness:item.freshness}:{}),
   ...(item.event_at&&item.release_excerpt?{release_excerpt:item.release_excerpt}:{}),
   outlet:registeredDomain(host),country:countryOfHost(host)||(source.country?String(source.country).toUpperCase():null),
   lang:source.lang||null,maker:source.maker===true,title_key:normalTitle(title),tokens:titleTokens(title),names:distinctiveNames(title,areaById.get(source.area).name)};
  const id=address+'\n'+source.area,kept=byAddress.get(id);
  if(!kept){byAddress.set(id,article);continue;}
  const maker=kept.maker||article.maker;
  const pick=at<kept.at||(at===kept.at&&String(article.id)<String(kept.id))?article:kept;
  const known=[kept.found_at,article.found_at].filter(Boolean).sort()[0];
  byAddress.set(id,{...pick,maker,...(known?{found_at:known}:{})});
 }
 return [...byAddress.values()].sort((a,b)=>a.at-b.at||(a.address<b.address?-1:a.address>b.address?1:0));
}

// The words every page of an area shares: its name always, and any word in most of its titles (its
// search words). When taking those words out would leave most titles with under two words, they are
// not search words but the words of one big story, and they stay. Distinctive names (a company, a
// product) are never background: they are what holds one event's rewrites together.
export function backgroundWords(articles,areaName=''){
 const background=new Set(titleTokens(areaName).concat(String(areaName).toLowerCase().split(/\s+/).filter(Boolean)));
 const titles=new Map(articles.map(a=>[a.title_key,a.tokens]));
 if(titles.size<BACKGROUND_MIN_TITLES)return background;
 const count=new Map(),shared=new Set();
 for(const tokens of titles.values())for(const token of tokens)count.set(token,(count.get(token)||0)+1);
 for(const [token,n] of count)if(n/titles.size>=BACKGROUND_SHARE)shared.add(token);
 const left=[...titles.values()].filter(tokens=>tokens.filter(t=>!shared.has(t)&&!background.has(t)).length>=2).length;
 if(left*2>=titles.size)for(const token of shared)background.add(token);
 return background;
}

// Stories by average linkage: two groups of pages merge only when more than half of the pairs between
// them are alike, so a page that is alike to only one page of a group (A like B, B like C) does not
// pull its group in. A pair of different tags from the same GitHub repository always blocks a merge.
export function storyGroups(count,alike,releaseAt=()=>null){
 const size=new Array(count).fill(1),cross=Array.from({length:count},()=>new Map()),gone=new Array(count).fill(false);
 const releases=Array.from({length:count},(_,i)=>{
  const release=releaseAt(i);
  return release?new Map([[release.repository,release.tag]]):null;
 });
 for(let i=0;i<count;i++)for(let j=i+1;j<count;j++)if(alike(i,j)){cross[i].set(j,1);cross[j].set(i,1);}
 const members=Array.from({length:count},(_,i)=>[i]);
 for(;;){
  let best=null;
  for(let a=0;a<count;a++){
   if(gone[a])continue;
   for(const [b,n] of cross[a]){
    if(b<a)continue;
    const share=n/(size[a]*size[b]);
    if(share<=0.5)continue;
    if(releases[a]&&releases[b]&&[...releases[a]].some(([repo,tag])=>releases[b].has(repo)&&releases[b].get(repo)!==tag))continue;
    if(!best||share>best.share||(share===best.share&&n>best.n)||(share===best.share&&n===best.n&&(a<best.a||(a===best.a&&b<best.b))))best={a,b,n,share};
   }
  }
  if(!best)break;
  const {a,b}=best;
  for(const [c,n] of cross[b]){
   cross[c].delete(b);
   if(c===a)continue;
   cross[a].set(c,(cross[a].get(c)||0)+n);cross[c].set(a,cross[a].get(c));
  }
  cross[a].delete(b);cross[b]=new Map();gone[b]=true;
  size[a]+=size[b];members[a]=members[a].concat(members[b]).sort((x,y)=>x-y);
  if(releases[b])releases[a]=new Map([...(releases[a]||[]),...releases[b]]);
 }
 return members.filter((_,i)=>!gone[i]);
}

function buildStories(articles){
 const alike=(i,j)=>{
  const a=articles[i],b=articles[j];
  if(a.address===b.address)return true;
  if(Math.abs(a.at-b.at)>STORY_WINDOW_DAYS*DAY_MS)return false;
  return titlesAlike(a.tokens,b.tokens)||sharedNames(a.names,b.names);
 };
 return storyGroups(articles.length,alike,i=>articles[i].release).map(ix=>{
  const list=ix.map(i=>articles[i]);
  const first=list[0],start=first.at,window=list.filter(a=>a.at-start<=STORY_WINDOW_DAYS*DAY_MS);
  const m=measure(list),inWindow=measure(window);
  return {key:'st-'+createHash('sha1').update(first.area+'\n'+first.address).digest('hex').slice(0,12),
   area:first.area,articles:list,title:first.title,from:first.from,
   outlets:m.outlets,independent:m.independent,countries:m.countries,languages:m.languages,
   first_seen:new Date(start).toISOString(),primary:list.some(a=>a.maker),big:isBig(inWindow),
   addresses:list.map(a=>a.address),
   signature:{titles:list.slice(0,8).map(a=>a.tokens),names:[...new Set(list.flatMap(a=>a.names))].sort()}};
 });
}

const outputLinks=story=>{
 const picked=[],seen=new Set();
 const order=[...story.articles].sort((a,b)=>(b.maker-a.maker)||a.at-b.at||(a.address<b.address?-1:1));
 for(const a of order){
  if(seen.has(a.outlet))continue;
  seen.add(a.outlet);
  const {published_at,event_at,publication_day,publication_source,found_at,freshness,release_excerpt}=a;
  picked.push({link:a.link,what:a.title,outlet:a.outlet,maker:a.maker,...(published_at?{published_at,event_at,publication_day,publication_source,found_at,freshness}:{}),...(release_excerpt?{release_excerpt}:{})});
  if(picked.length===MAX_LINKS)break;
 }
 return picked;
};

function matches(story,entry){
 if(entry.area!==story.area)return false;
 const known=new Set(entry.links||[]);
 const releases=story.articles.map(a=>a.release).filter(Boolean);
 if(releases.length){
  // Old digests could group different tags and kept every address, including links never shown.
  const told=[...known].map(link=>githubReleaseIdentity('https://'+link)).filter(Boolean);
  return releases.every(release=>{
   const tags=new Set(told.filter(t=>t.repository===release.repository).map(t=>t.tag));
   return tags.size===1&&tags.has(release.tag);
  });
 }
 if(story.addresses.some(a=>known.has(a)))return true;
 if(Math.abs(Date.parse(story.first_seen)-Date.parse(entry.first_seen))>STORY_WINDOW_DAYS*DAY_MS)return false;
 const sig=entry.signature||{titles:[],names:[]};
 return story.articles.some(a=>sig.titles.some(t=>titlesAlike(a.tokens,t)))||sharedNames(story.signature.names,sig.names||[]);
}

// What changed since the story was told, or null (then it stays out of today's brief).
function changeSince(story,entries){
 if(story.primary&&!entries.some(e=>e.told_primary))return 'maker';
 const before=Math.max(0,...entries.map(e=>e.told_independent||0));
 return story.big&&story.independent>before&&story.independent>=2*before?'wider':null;
}

const emptyMemory=()=>({version:1,told:[],pending:[]});
function prune(memory,nowMs){
 // An unreadable date must never wipe what was told: refuse loudly instead.
 if(!Number.isFinite(nowMs))throw new Error('world stories need a valid date for now');
 const base={...emptyMemory(),...(memory||{})};
 base.told=(base.told||[]).filter(e=>e&&Number.isFinite(dayMs(e.told_on))&&(nowMs-dayMs(e.told_on))/DAY_MS<=MEMORY_DAYS);
 return base;
}

// items: collected items; sources: {id,name,area,lang,country,maker}; areas: {id,name,stake};
// memory: what this returned last time; failed: ids of sources whose collection failed today;
// top: how many stories of an area are returned (the weekly miss count, brief-misses.mjs, wants all).
export function worldStories({items=[],sources=[],areas=[],memory=null,now=new Date(),failed=[],top:keep=TOP_STORIES}={}){
 const nowMs=toMs(now),mem=prune(memory,nowMs);
 const sourceById=new Map(sources.map(s=>[s.id,s])),areaById=new Map(areas.map(a=>[a.id,a]));
 const articles=prepare(items,sourceById,areaById),failedSet=new Set(failed);
 const pending=[],result=[];
 for(const area of areas){
  const inArea=articles.filter(a=>a.area===area.id),background=backgroundWords(inArea,area.name);
  const stories=buildStories(inArea.map(a=>({...a,tokens:a.tokens.filter(t=>!background.has(t)),names:a.names})));
  const eligible=[];
  for(const story of stories){
   const entries=mem.told.filter(e=>matches(story,e));
   let changed=null;
   if(entries.length){changed=changeSince(story,entries);if(!changed)continue;}
   eligible.push({story,changed,replaces:entries.map(e=>e.key)});
  }
  eligible.sort((x,y)=>(y.story.primary-x.story.primary)||(y.story.big-x.story.big)||(y.story.independent-x.story.independent)
   ||Date.parse(y.story.first_seen)-Date.parse(x.story.first_seen)||(x.story.key<y.story.key?-1:1));
  const shape=({story,changed,replaces})=>{
   const out={key:story.key,area:area.id,stake:area.stake??null,title:story.title,from:story.from,links:outputLinks(story),
    outlets:story.outlets,independent:story.independent,countries:story.countries,languages:story.languages,
    first_seen:story.first_seen,primary:story.primary,big:story.big};
   if(changed)out.changed=changed;
   pending.push({key:story.key,area:area.id,links:story.addresses,signature:story.signature,first_seen:story.first_seen,
    told_independent:story.independent,told_primary:story.primary,replaces});
   return out;
  };
  const top=eligible.slice(0,keep).map(shape);
  const failedNames=sources.filter(s=>s.area===area.id&&failedSet.has(s.id)).map(s=>s.name||s.id);
  result.push({area:area.id,name:area.name,stake:area.stake??null,stories:top,quiet_line:top[0]||null,more:Math.max(0,eligible.length-top.length),
   coverage:failedNames.length?'partial':'ok',failed_sources:failedNames,quiet:!failedNames.length&&!top.length});
 }
 return {areas:result,memory:{...mem,pending}};
}

// Records what a brief actually told: the stories with these keys move from pending to told.
export function markTold(memory,storyKeys,day){
 const mem=prune(memory,dayMs(day)),keys=new Set(storyKeys),take=(mem.pending||[]).filter(p=>keys.has(p.key));
 const replaced=new Set(take.flatMap(p=>p.replaces||[]));
 const told=mem.told.filter(e=>!replaced.has(e.key)&&!keys.has(e.key));
 for(const p of take){const{replaces,...entry}=p;told.push({...entry,told_on:day});}
 return {...mem,told,pending:(mem.pending||[]).filter(p=>!keys.has(p.key))};
}

const memoryPath=root=>path.join(root,'.godspeed',MEMORY_FILE);
export function loadStoryMemory(root){
 try{
  const data=JSON.parse(fs.readFileSync(memoryPath(root),'utf8'));
  return Array.isArray(data?.told)?{...emptyMemory(),...data}:emptyMemory();
 }catch{return emptyMemory();}
}
export function saveStoryMemory(root,memory){
 const file=memoryPath(root);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const temp=file+'.tmp';
 fs.writeFileSync(temp,JSON.stringify(memory,null,1));
 fs.renameSync(temp,file);
}
