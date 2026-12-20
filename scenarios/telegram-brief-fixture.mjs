// Synthetic inputs and AI for the real scheduled-brief path in telegram-stickers.sh.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {dayOf} from '../notebook/core/trackers.mjs';
import {Store} from '../notebook/core/records/store.mjs';
import {addItems,saveBriefSource,writeStatus} from '../notebook/core/brief-items.mjs';
import {saveArea} from '../notebook/core/brief-world.mjs';
import {routineFiles,writeRoutineFiles} from '../notebook/core/starting-routines.mjs';

const [root,home,mode]=process.argv.slice(2),state=path.join(root,'.godspeed');
const now=new Date(),timezone='Europe/Berlin',day=dayOf(now,timezone),at=now.toISOString();
const store=new Store(root);
store.save('settings',{id:'installation',timezone});
store.save('goals',{title:'Prepare the fictional library guide',status:'adopted'});
const area=saveArea(store,{name:'Fictional libraries',stake:'Follow local reading rooms.'});
const calendar={id:'library-calendar',kind:'calendar',label:'Fictional library calendar'};
const feed={id:'library-news',kind:'feed',label:'Fictional library bulletin',area:area.id,url:'https://example.invalid/feed.xml',site:'https://example.invalid',maker:true};
const news='The fictional library opened a new reading room.',event='The reading room runs until noon.';
const publishedAt=new Date(now.getTime()-3600000).toISOString();
saveBriefSource(store,calendar);
saveBriefSource(store,feed);
addItems(root,{source:calendar,day,now,items:[{ref:'hours',at,what:event,link:'https://example.invalid/library/hours'}]});
addItems(root,{source:feed,day,now,items:[
 {ref:'fresh',at,what:news,published_at:publishedAt,link:'https://example.invalid/library/new-room'},
 {ref:'old',at,what:'Old fictional library story.',published_at:'2025-01-01T10:00:00Z',link:'https://example.invalid/library/old-room'},
 {ref:'undated',at,what:'Undated fictional library story.',link:'https://example.invalid/library/unknown-room'}
]});
const status=(source,kind,count)=>({source,kind,collected_at:at,ok:true,count});
writeStatus(root,{[calendar.id]:status(calendar.id,'calendar',1),[feed.id]:status(feed.id,'feed',3),watch:status('watch','watch',0)});
for(let index=0;index<75;index++)store.save('health_observations',{id:'fixture-measurement-'+index,metric:'steps',unit:'steps',value:100+index,
 observed_at:new Date(now.getTime()-86400000).toISOString(),source:'Fictional import',notes:'Synthetic details. '.repeat(60)});
writeRoutineFiles(home,routineFiles({root,home,state,timezone}));

const server=http.createServer(async(req,res)=>{
 try{
  let raw='';for await(const chunk of req)raw+=chunk;
  const {kind,context,check}=JSON.parse(JSON.parse(raw).messages.at(-1).content);
  let result;
  if(kind==='brief-verification'){
   const numbers=context.items.map(item=>item.citation_number).sort();
   const health=context.notebook.some(row=>row.id==='health'&&row.health_freshness&&!row.health_freshness.observations);
   const currentNews=context.items.some(item=>item.kind==='story'&&item.published_at===publishedAt&&item.publication_source==='publisher-feed');
   const evidence=health&&currentNews&&numbers.length===2&&numbers[0]===1&&numbers[1]===2;
   fs.appendFileSync(path.join(root,'checks.jsonl'),JSON.stringify({check,numbers,health,currentNews})+'\n');
   result={passed:mode==='full'&&evidence,reason:evidence?'The fictional sources were available.':'The draft was missing its evidence.',rejection_scope:'non-source',rejected_source_ids:[]};
  }else if(kind==='brief-sentence-repair')result={sentence:''};
  else{
   if(context.items.some(item=>/Old fictional library story|Undated fictional library story/.test(item.what)))throw Error('An old or undated feed item reached the daily writer.');
   const story=context.items.find(item=>item.what.startsWith(news));
   const appointment=context.items.find(item=>item.what===event);
   result={main:[],world:[{area:area.name,text:news,cites:[story.id]}],day:[{text:event,cites:[appointment.id]},
    {text:'The latest completed step count is in your health record.',cites:['health']}],more:0};
  }
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
 }catch(error){res.writeHead(500).end(error.message);}
});
server.listen(0,'127.0.0.1',()=>{
 fs.writeFileSync(path.join(state,'provider.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}/v1/chat/completions`,key:'synthetic',model:'synthetic'}));
 fs.writeFileSync(path.join(root,'fixture.tmp'),JSON.stringify({day,at}));
 fs.renameSync(path.join(root,'fixture.tmp'),path.join(root,'fixture.json'));
});
