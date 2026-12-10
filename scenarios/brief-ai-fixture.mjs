import fs from 'node:fs';
import http from 'node:http';

// node brief-ai-fixture.mjs <port> [--log <file>] [--mode <file>]
//   --log   appends one JSON line per request: {"t": <epoch ms>, "message": <its last message, 4,000 characters at most>}
//   --mode  a file read on every request: while it says "no-credit", every call is answered HTTP 402
//           {"error":{"message":"Insufficient credits","code":402}}, as a provider whose account ran out does
const port=Number(process.argv[2]);
if(!Number.isInteger(port)||port<1)throw Error('usage: node brief-ai-fixture.mjs <port> [--log <file>] [--mode <file>]');
const option=name=>{const at=process.argv.indexOf(name,3);return at>0?process.argv[at+1]:undefined;};
const logFile=option('--log'),modeFile=option('--mode');
const modeNow=()=>{try{return modeFile?fs.readFileSync(modeFile,'utf8').trim():'';}catch{return '';}};

const server=http.createServer((request,response)=>{
 let body='';
 request.setEncoding('utf8');
 request.on('data',chunk=>body+=chunk);
 request.on('end',()=>{
  let input={};
  try{input=JSON.parse(body);}catch{}
  const last=input.messages?.at(-1)?.content;
  const prompt=String(last||'');
  if(logFile){
   const message=(typeof last==='string'?last:JSON.stringify(last??'')).slice(0,4000);
   try{fs.appendFileSync(logFile,JSON.stringify({t:Date.now(),message})+'\n');}catch{}
  }
  if(modeNow()==='no-credit'){
   response.writeHead(402,{'content-type':'application/json'});
   response.end(JSON.stringify({error:{message:'Insufficient credits',code:402}}));
   return;
  }
  let content='Connected.';
  if(prompt.includes('"kind":"morning-brief"'))content=prompt.includes('Atlas proposal')&&prompt.includes('River proposal')
   ?'Good morning. Atlas proposal and River proposal are waiting for your decision.\n\nNext: choose Atlas proposal or River proposal.'
   :'Good morning. Choose one useful step and finish it today.\n\nNext: Ask Godspeed to show one concrete result.';
  else if(prompt.includes('"kind":"brief-verification"'))content=JSON.stringify({passed:true,reason:'The fixture accepts the deterministic scenario briefing.',rejection_scope:'non-source',rejected_source_ids:[]});
  response.writeHead(200,{'content-type':'application/json'});
  response.end(JSON.stringify({choices:[{message:{role:'assistant',content}}]}));
 });
});
server.listen(port,'127.0.0.1');
