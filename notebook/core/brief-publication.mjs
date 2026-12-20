import {publicSource} from './public-source.mjs';
import {addressKey} from './world-stories.mjs';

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
export function publicationFreshness(stamp,now,localDay){
 const age=now.getTime()-Date.parse(stamp);
 const hours=new Date(localDay+'T00:00:00Z').getUTCDay()===1?36:24;
 return stamp?.length>10&&age>=0&&age<=hours*3600000?'fresh':'background';
}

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

export async function readPublisherPublication(url,{signal,read=publicSource}={}){
 const options={timeoutMs:5000,maxBytes:1024*1024,signal};
 const releaseApi=githubReleaseApi(url);
 if(releaseApi){
  const page=await read(releaseApi,options);
  const release=JSON.parse(page.content);
  return release?.draft===false&&githubReleaseApi(release.html_url)===releaseApi?publicationTime(release.published_at):null;
 }
 const page=await read(url,options);
 return publisherPublication(page.content,page.url);
}

function githubReleaseApi(value){
 let url;
 try{url=new URL(value);}catch{return null;}
 if(url.origin!=='https://github.com'||url.username||url.password)return null;
 const release=/^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})\/releases\/tag\/([^/]+)\/?$/.exec(url.pathname);
 if(!release)return null;
 const [,owner,repo,segment]=release;
 let tag;
 try{tag=decodeURIComponent(segment);}catch{return null;}
 if(!tag||/[\u0000-\u0020\u007f]/.test(tag))return null;
 return 'https://api.github.com/repos/'+owner.toLowerCase()+'/'+repo.toLowerCase()+'/releases/tags/'+encodeURIComponent(tag);
}
