// THE BRIEF'S WATCH TOPICS AS A SOURCE (2.0.0-beta.44, ticket 01, #1449; brief-collectors.mjs says
// what a collector is). Moved here from briefing.mjs, which until this release fetched these pages
// while it wrote the brief: the watch procedure for the topics marked for the brief (include_in_brief),
// and, when that news was partly read or thin, a wider read of the owner's other watch topics and a
// second try of the brief's topics that failed (#387). Both now run before the brief, in the
// collection; the brief reads the records they wrote and what this collector recorded, and fetches
// nothing itself. The watch topics, their sweeper and the mc-watch commands are unchanged.
//
// Its items are the watch news the brief gets: the newest read of each page of the topics read
// (findings first), the page's changed words when a change was found, else the start of its text.
// Its status says which topics could not be read (unread) and what the wider read did (widened:
// {reason, topics_read, added_topics, error?}), which the brief turns into its pool's record.
import {visibleRows} from '../visibility.mjs';
import {procedure} from '../procedures.mjs';
import {watchCommand} from '../watch-commands.mjs';
import {sentDaysBefore} from '../brief-sent.mjs';
import {newsWindow,classify,newsPool,freshLinks,briefDayOf,THIN_POOL} from '../briefing-news.mjs';
import {dayOf} from '../trackers.mjs';

export const timeoutMs=60000;

const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';
// The topics the brief reads every morning.
export const briefTopics=query=>visibleRows(query,'watch_topics').filter(t=>!t.paused&&t.include_in_brief);

// The brief's one finding, and the latest evidence of the topics read for it and of that finding,
// not every repeat of every source collected by other workflows. News is what came out since
// search_start, two days back plus the mornings without a brief; an older item only when no
// earlier brief could have told it, with its date (#387). extraTopics: topics the wider read added.
export function watchNews({store,query,now=new Date(),zone=zoneOf(store),today=dayOf(now,zone),watch=briefTopics(query),extraTopics=[],sentRoot=store.root}){
 const span=newsWindow({previousBriefs:[...query.rows('notes').map(n=>({day:briefDayOf(n,zone),created_at:n.created_at})).filter(b=>b.day),...sentDaysBefore(sentRoot,today)],today});
 const aged=(row,c)=>c.state==='older'?{...row,age_label:c.age_label,published:c.published}:row;
 const observations=visibleRows(query,'watch_observations'),byId=new Map(observations.map(o=>[o.id,o]));
 const findings=JSON.parse(watchCommand({store,query},['queue']).result).map(f=>{
  const published=byId.get(f.source_observation_id)?.comparison?.published;
  return {row:{...f,found_at:f.created_at,...(published?{published}:{})},...classify({published,found_at:f.created_at},span,today,zone)};
 });
 const told=findings.filter(f=>f.state!=='stale').slice(0,1),chosen=told.map(f=>aged(f.row,f));
 const selected=new Set([...watch.map(t=>t.id),...chosen.map(f=>f.topic_id),...extraTopics]),latest=new Map();
 for(const source of observations.filter(o=>selected.has(o.topic_id)&&Date.parse(o.observed_at)<=Date.now()).sort((a,b)=>a.observed_at.localeCompare(b.observed_at)))latest.set(JSON.stringify([source.topic_id,source.url]),source);
 const receipts=[...latest.values()].map(o=>({row:o,...classify({published:o.comparison?.published,found_at:o.observed_at},span,today,zone)}));
 // The pool counts the findings the writer gets, and the stale ones it was spared.
 const items={findings:[...told,...findings.filter(f=>f.state==='stale')].map(f=>({link:f.row.link,state:f.state})),receipts:receipts.map(r=>({url:r.row.url,changed:r.row.changed,state:r.state}))};
 return {selected,findings:chosen,receipts:receipts.filter(r=>r.state!=='stale').map(r=>aged(r.row,r)),pool:newsPool({window:span,topics:watch,runs:visibleRows(query,'watch_runs'),observations,...items}),links:freshLinks(items)};
}

// A page's words without its markup, for an item's text (brief-items.mjs cuts and cleans it).
const ENTITIES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ','#39':"'"};
export function pageText(html){
 return String(html||'').slice(0,20000).replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi,' ').replace(/<!--[\s\S]*?-->/g,' ').replace(/<[^>]*>/g,' ')
  .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g,(_,name)=>ENTITIES[name]).replace(/\s+/g,' ').trim();
}
const hostOf=url=>{try{return new URL(url).hostname;}catch{return null;}};

export async function collect({store,query,provider=null,now=new Date(),signal}){
 const zone=zoneOf(store),today=dayOf(now,zone),watch=briefTopics(query);
 if(watch.length)await procedure({id:'brief-collection-watch',kind:'watch',topic_ids:watch.map(t=>t.id),signal},{store,query,provider});
 const first=watchNews({store,query,now,zone,today,watch});
 // A partly read or thin pool reads the owner's other watch topics, and the brief's own that
 // failed once more. A failure there costs that part, not the source.
 let widened=null,news=first;
 if(first.pool.status==='partial'||first.pool.fresh<THIN_POOL){
  const reason=[...(first.pool.status==='partial'?['partial']:[]),...(first.pool.fresh<THIN_POOL?['thin']:[])];
  const briefIds=new Set(watch.map(t=>t.id)),topicsRead=[...first.pool.topics.filter(t=>t.status==='partial').map(t=>t.id),...visibleRows(query,'watch_topics').filter(t=>!t.paused&&!briefIds.has(t.id)).map(t=>t.id)];
  const added=new Set();let error=null;
  if(topicsRead.length&&!signal?.aborted){
   const started=new Date().toISOString();
   try{await procedure({id:'brief-collection-wider',kind:'watch',topic_ids:topicsRead,force_sources:true,signal},{store,query,provider});}catch(e){error=e.message;}
   for(const o of visibleRows(query,'watch_observations'))if(topicsRead.includes(o.topic_id)&&!briefIds.has(o.topic_id)&&String(o.observed_at)>=started&&o.status>=200&&o.status<300)added.add(o.topic_id);
  }
  widened={reason,topics_read:topicsRead,added_topics:[...added],...(error?{error:String(error).split('\n')[0].slice(0,300)}:{})};
  news=watchNews({store,query,now,zone,today,watch,extraTopics:[...added]});
 }
 const titles=new Map(visibleRows(query,'watch_topics').map(t=>[t.id,t.title]));
 const items=[
  ...news.findings.map(f=>({ref:'finding:'+f.id,kind:'watch',at:f.found_at||f.created_at,from:titles.get(f.topic_id)||hostOf(f.link),what:f.what,link:f.link})),
  ...news.receipts.map(o=>({ref:'page:'+o.url+'\n'+(o.sha256||o.id),kind:'watch',at:o.observed_at,from:titles.get(o.topic_id)||hostOf(o.url),what:o.changed&&o.comparison?.evidence||pageText(o.content),link:o.url})),
 ];
 const unread=news.pool.topics.filter(t=>t.status==='partial').map(t=>({id:t.id,title:t.title,problems:t.problems.map(p=>({url:p.url,reason:p.reason}))}));
 return {items,status:{unread,widened}};
}
