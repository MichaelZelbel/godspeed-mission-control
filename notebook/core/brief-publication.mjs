import {publicSource} from './public-source.mjs';
import {addressKey} from './world-stories.mjs';
import {githubReleaseIdentity} from './github-release.mjs';
import {plainText} from './brief-items.mjs';

export const PUBLISHER_TIMEOUT_MS=5000;
export const RELEASE_EXCERPT_LIMIT=1200;
const releaseSentences=new Intl.Segmenter('en',{granularity:'sentence'});

// Accept an explicit calendar date or an ISO timestamp with an offset, never search prose.
export function publicationTime(value){
 if(typeof value!=='string')return null;
 const stamp=value.trim();
 if(!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(stamp))return null;
 const day=new Date(stamp.slice(0,10));
 if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==stamp.slice(0,10)||!Number.isFinite(Date.parse(stamp)))return null;
 return stamp.length===10?stamp:new Date(stamp).toISOString();
}

// A calendar date alone does not establish that the publication falls inside an elapsed-hours window.
export function publicationFreshSince(now,localDay){
 const hours=new Date(localDay+'T00:00:00Z').getUTCDay()===1?36:24;
 return new Date(now.getTime()-hours*3600000);
}

export function publicationFreshness(stamp,now,localDay){
 const at=Date.parse(stamp);
 return stamp?.length>10&&at<=now.getTime()&&at>=publicationFreshSince(now,localDay).getTime()?'fresh':'background';
}
export const isVerifiedDevelopment=item=>item?.kind==='story'&&Boolean(item.event_at)&&item.freshness==='fresh';

const attrs=markup=>Object.fromEntries([...markup.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/g)].map(([,name,a,b,c])=>[name.toLowerCase(),a??b??c]));
const firstDate=values=>values.map(publicationTime).filter(Boolean).sort()[0]||null;
const publishedMeta=new Set(['article:published_time','og:article:published_time','datepublished']);
const articleType=/^(?:NewsArticle|Article|BlogPosting|PodcastEpisode|ReportageNewsArticle|AnalysisNewsArticle|ReviewNewsArticle|TechArticle)$/i;

function declaredArticleDates(json,url){
 const top=Array.isArray(json)?json:[json],page=addressKey(url);
 return top.flatMap(node=>[node,...(Array.isArray(node?.['@graph'])?node['@graph']:[])]).flatMap(node=>{
  const type=[node?.['@type']].flat().filter(t=>typeof t==='string');
  if(!type.some(t=>articleType.test(t)))return [];
  const references=[node?.url,node?.['@id'],node?.mainEntityOfPage];
  if(!references.some(ref=>addressKey(typeof ref==='string'?ref:ref?.['@id'])===page))return [];
  return [node.datePublished];
 });
}

// Read the page's explicit publication fields. Modified dates, snippets, body text and dates
// belonging to another article on the page cannot give a result a publication date.
export function publisherPublication(html,url){
 if(!addressKey(url))return null;
 const head=String(html).replace(/<!--[\s\S]*?-->/g,'').split(/<\/head\s*>|<body\b/i,1)[0],dates=[];
 const meta=head.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
 for(const tag of meta.matchAll(/<meta\b[^>]*>/gi)){
  const fields=attrs(tag[0]);
  if(publishedMeta.has(String(fields.property||fields.name||fields.itemprop).toLowerCase()))dates.push(fields.content);
 }
 for(const [,markup,body] of head.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
  if(attrs(markup).type?.toLowerCase()!=='application/ld+json')continue;
  try{dates.push(...declaredArticleDates(JSON.parse(body),url));}catch{}
 }
 return firstDate(dates);
}

// Prefer literal release prose to the download table or changelog scaffolding in the Atom summary.
function releaseExcerpt(body){
 if(typeof body!=='string')return '';
 const sections=[],other=[];
 let relevant=false,skip=false,fence=false;
 for(const raw of body.replace(/<!--[\s\S]*?-->/g,'').split(/\r?\n/)){
  const line=raw.trim();
  if(/^(?:`{3,}|~{3,})/.test(line)){fence=!fence;continue;}
  if(fence||!line||line.startsWith('|'))continue;
  const heading=/^#{1,6}\s+(.+)/.exec(line);
  if(heading){
   const words=heading[1];
   relevant=/\b(?:about this release|highlights?|features?|changes?|fixes?|improvements?|added|changed|fixed|improved|removed|what[’']?s new)\b/i.test(words);
   skip=/^(?:(?:desktop|native)\s+)?(?:downloads?|install(?:ation|ing)?|updating|upgrade instructions|upgrade guide|assets?|contributors?|thanks|release verification|checksums?|full changelog)\b/i.test(words);
   continue;
  }
  if(skip||/^\W*(?:release date\s*[:*]|measured at\b|(?:this (?:patch|release) )?rolls up \d+|full changelog\b|compare\s*[:*])/i.test(line))continue;
  // Keep the text of Markdown links, not arbitrary URLs in an external source's prose.
  const clean=plainText(line.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/https?:\/\/[^\s>]+/gi,'').replace(/^[-*+]\s+/,''),Infinity);
  if(clean.length<24)continue;
  (relevant?sections:other).push(clean);
 }
 const kept=[];
 let room=RELEASE_EXCERPT_LIMIT;
 for(const line of [...sections,...other]){
  if(room<=0)break;
  const passages=line.length<=room?[line]:Array.from(releaseSentences.segment(line),sentence=>sentence.segment.trim());
  for(const sentence of passages){
   if(!sentence||sentence.length>room)continue;
   kept.push(sentence);
   room-=sentence.length+1;
  }
 }
 return kept.join(' ');
}

export async function readPublisherPublication(url,{signal,read=publicSource,includeReleaseEvidence=false}={}){
 const options={timeoutMs:PUBLISHER_TIMEOUT_MS,maxBytes:1024*1024,signal};
 const releaseApi=githubReleaseApi(url);
 if(releaseApi){
  const page=await read(releaseApi,options);
  const release=JSON.parse(page.content);
  const published_at=release?.draft===false&&githubReleaseApi(release.html_url)===releaseApi?publicationTime(release.published_at):null;
  if(!published_at||!includeReleaseEvidence)return published_at;
  const release_excerpt=releaseExcerpt(release.body);
  return release_excerpt?{published_at,release_excerpt}:published_at;
 }
 const page=await read(url,options);
 return publisherPublication(page.content,page.url);
}

function githubReleaseApi(value){
 const release=githubReleaseIdentity(value);
 if(!release)return null;
 return 'https://api.github.com/repos/'+release.repository+'/releases/tags/'+encodeURIComponent(release.tag);
}
