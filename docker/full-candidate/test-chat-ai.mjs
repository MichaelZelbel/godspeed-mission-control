// The notebook's chat against the real Hermes (30 December 2026, #1696). Runs inside the fresh test
// container (test.sh), beside its running notebook, whose inner port on this machine needs no
// sign-in. The only model endpoints are two local fakes; no production credential is involved. It
// proves that an AI connected by address and key answers the first message whether or not the page
// names its model, and that a conversation goes on with the AI connected now, with that AI's own key,
// after Settings connects another one.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

const root=process.env.GODSPEED_WORKSPACE,home=process.env.HERMES_HOME,state=path.join(root,'.godspeed');
const base=process.env.GODSPEED_TEST_NOTEBOOK||'http://127.0.0.1:47832';
const keep=(folder,names)=>Object.fromEntries(names.map(n=>[path.join(folder,n),fs.existsSync(path.join(folder,n))?fs.readFileSync(path.join(folder,n)):null]));
const kept={...keep(home,['config.yaml','.env','auth.json']),...keep(state,['routine-ai.json','backup-ai.json','chat-ai.json'])};
// An AI that answers only its own key, with its own name; a request for a stream (Hermes' chat asks
// for one) gets server-sent events.
function serve(model,key){
 const seen=[];const server=http.createServer(async(req,res)=>{let bytes='';req.setEncoding('utf8');for await(const chunk of req)bytes+=chunk;const body=bytes?JSON.parse(bytes):null;
  const refused=req.headers.authorization!=='Bearer '+key;seen.push({model:body?.model,messages:body?.messages,refused});
  const json=(status,value)=>{res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
  if(refused)return json(401,{error:{message:'Incorrect API key provided.',type:'invalid_request_error',code:'invalid_api_key'}});
  if(req.url.endsWith('/models'))return json(200,{object:'list',data:[{id:model,object:'model'}]});
  const content='Hello from '+model+'.',answer={id:'fictional',created:1,model};
  if(!body?.stream)return json(200,{...answer,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});
  res.setHeader('content-type','text/event-stream');
  const chunk=(delta,finish)=>'data: '+JSON.stringify({...answer,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n';
  res.end(chunk({role:'assistant',content},null)+chunk({},'stop')+'data: [DONE]\n\n');});
 return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve({server,seen,model,key,url:'http://127.0.0.1:'+server.address().port+'/v1'})));
}
const post=async(where,body)=>{const response=await fetch(base+where,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});return {status:response.status,body:await response.json()};};
assert.equal((await (await fetch(base+'/api/provider')).json()).configured,false,'an AI is connected here already; this test only runs where none is');
const connect=async ai=>{const saved=await post('/api/provider',{url:ai.url,key:ai.key,model:ai.model});assert.equal(saved.status,200,JSON.stringify(saved.body));};
const say=async(conversation,more={})=>(await post('/api/functions/conversation-chat',{message:'A wholly invented message.',conversation_id:conversation,request_id:randomUUID(),...more})).body;
const first=await serve('fictional/first','fictional-first-key'),second=await serve('fictional/second','fictional-second-key');
try{
 const named='notebook:'+randomUUID(),plain='notebook:'+randomUUID();
 await connect(first);
 assert.equal((await say(named,{model:first.model})).data?.reply,'Hello from fictional/first.','the first message, with the connected model named, was not answered');
 assert.equal((await say(plain)).data?.reply,'Hello from fictional/first.','the first message, with no model named, was not answered');
 console.log('An AI connected by address and key answers the first message, with its model named and without.');
 await connect(second);const asked=first.seen.length;
 assert.equal((await say(named)).data?.reply,'Hello from fictional/second.','an older conversation did not go on with the AI connected now');
 assert.equal((await say(plain,{model:second.model})).data?.reply,'Hello from fictional/second.','an older conversation did not go on with the AI connected now, with its model named');
 assert.equal(first.seen.length,asked,'the AI connected before was still asked');
 assert.equal(second.seen.some(s=>s.refused),false,'the AI connected now was sent another key');
 // The first message after the switch carries what was said before, this AI never having seen it.
 assert.ok(second.seen.some(s=>/Hello from fictional\/first\./.test(JSON.stringify(s.messages||[]))),'the conversation lost what was said before');
 console.log('After another AI is connected, older conversations go on with it and keep what was said.');
}finally{
 // The notebook forgets the fakes as a person would make it, then every file is as it was.
 await post('/api/provider/remove',{}).catch(()=>{});
 for(const [file,bytes] of Object.entries(kept)){if(bytes===null)fs.rmSync(file,{force:true});else fs.writeFileSync(file,bytes);}
 await Promise.all([first,second].map(s=>new Promise(resolve=>{s.server.close(resolve);s.server.closeAllConnections();})));
}
