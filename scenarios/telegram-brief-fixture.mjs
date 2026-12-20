// Synthetic inputs and AI for the real scheduled-brief path in telegram-stickers.sh.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {dayOf} from '../notebook/core/trackers.mjs';
import {Store} from '../notebook/core/records/store.mjs';
import {addItems,saveBriefSource,writeStatus} from '../notebook/core/brief-items.mjs';
import {routineFiles,writeRoutineFiles} from '../notebook/core/starting-routines.mjs';

const [root,home,mode]=process.argv.slice(2),state=path.join(root,'.godspeed');
const now=new Date(),timezone='Europe/Berlin',day=dayOf(now,timezone),at=now.toISOString();
const store=new Store(root);
store.save('settings',{id:'installation',timezone});
store.save('goals',{title:'Prepare the fictional library guide',status:'adopted'});
const source={id:'library',kind:'calendar',label:'Fictional library bulletin'};
const stories=['The fictional library opened a new reading room.','The reading room runs until noon.'];
saveBriefSource(store,source);
addItems(root,{source,day,now,items:stories.map((what,index)=>({ref:String(index),at,what,from:source.label,link:'https://example.invalid/library/'+index}))});
const status=(source,kind,count)=>({source,kind,collected_at:at,ok:true,count});
writeStatus(root,{library:status('library','calendar',2),watch:status('watch','watch',0)});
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
   const evidence=health&&numbers.length===2&&numbers[0]===1&&numbers[1]===2;
   fs.appendFileSync(path.join(root,'checks.jsonl'),JSON.stringify({check,numbers,health})+'\n');
   result={passed:mode==='full'&&evidence,reason:evidence?'The fictional sources were available.':'The draft was missing its evidence.',rejection_scope:'non-source',rejected_source_ids:[]};
  }else if(kind==='brief-sentence-repair')result={sentence:''};
  else{
   const day=stories.map(text=>({text,cites:[context.items.find(item=>item.what===text).id]}));
   day.push({text:'The latest completed step count is in your health record.',cites:['health']});
   result={main:[],world:[],day,more:0};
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
