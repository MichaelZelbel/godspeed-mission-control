import http from 'node:http';
import fs from 'node:fs';

// The scenarios' stand-in for the brief's AI, loopback only. It writes nothing of its own; it answers
// what the product asks in the plainest way that a check can follow.
//
//   node brief-ai-fixture.mjs <port> [--log <file>]
//
// --log <file>  appends one JSON line for each request: {"t": <ISO time>, "text": <its last message, cut to 4,000 characters>}
const port=Number(process.argv[2]);
if(!Number.isInteger(port)||port<1)throw Error('usage: node brief-ai-fixture.mjs <port> [--log <file>]');
const option=name=>{const at=process.argv.indexOf(name);return at>0?process.argv[at+1]:'';};
const logFile=option('--log');

const textOf=content=>typeof content==='string'?content:Array.isArray(content)?content.map(part=>typeof part==='string'?part:part?.text||'').join(''):String(content||'');

// The writer's call is recognised by the `items` list of its last message (the writing step hands the
// collected items over inside it). The list is read from the message's own JSON where the message is
// JSON, and else from the array that follows the word "items".
const itemsOf=prompt=>{
 const found=[];
 try{const whole=JSON.parse(prompt);if(Array.isArray(whole?.items))return {items:whole.items,context:whole};}catch{}
 const at=prompt.search(/"items"\s*:\s*\[/);
 if(at<0)return null;
 let from=prompt.indexOf('[',at),depth=0,inString=false,escaped=false;
 for(let i=from;i<prompt.length;i++){
  const c=prompt[i];
  if(inString){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')inString=false;continue;}
  if(c==='"')inString=true;
  else if(c==='[')depth++;
  else if(c===']'&&--depth===0){
   try{found.push(...JSON.parse(prompt.slice(from,i+1)));return {items:found,context:null};}catch{return null;}
  }
 }
 return null;
};
const cut=(text,n)=>String(text||'').replace(/\s+/g,' ').trim().slice(0,n);
const likelihoodOf=(prompt,context)=>{
 const listed=context?.likelihoods||context?.likelihood_words;
 if(Array.isArray(listed)&&listed.length)return String(listed[0]);
 const m=prompt.match(/"likelihoods?(?:_words)?"\s*:\s*\[\s*"([^"]+)"/);
 return m?m[1]:'likely';
};
const nextLineOf=prompt=>(prompt.match(/Next:[^\n"\\]*/)||[''])[0].trim()||'Next: choose one useful step.';

// The writer's answer in the brief's JSON shape: every item one `day` line with its own words, except
// the first item that holds [decide], which becomes the one main item with three options.
const draftFor=(prompt,found)=>{
 const items=found.items;
 const draft={main:[],world:[],day:[],more:0};
 const decide=items.find(item=>String(item?.what||'').includes('[decide]'));
 if(decide){
  draft.main.push({
   headline:'A decision is waiting for you',
   happened:{text:cut(decide.what,200),cites:[decide.id]},
   means:{text:'It needs an answer from you today.',likelihood:likelihoodOf(prompt,found.context)},
   options:[
    {text:'Take the first path now',cost:'a small cost today',risk:'a small risk'},
    {text:'Take the second path later',cost:'some time this week',risk:'a modest risk'},
    {text:'Leave it for now',cost:'nothing today',risk:'it may get harder'}],
   recommend:{option:1,why:'It is the simplest of the three.',when:'today'}});
 }
 for(const item of items){
  if(item===decide)continue;
  draft.day.push({text:cut(item?.what,200),cites:[item?.id].filter(Boolean)});
 }
 if(!items.length)draft.day.push({text:nextLineOf(prompt),cites:[]});
 return draft;
};

const answerFor=prompt=>{
 if(prompt.includes('"kind":"brief-verification"'))return JSON.stringify({passed:true,reason:'The fixture accepts the deterministic scenario briefing.',rejection_scope:'non-source',rejected_source_ids:[]});
 const found=itemsOf(prompt);
 if(found)return JSON.stringify(draftFor(prompt,found));
 if(prompt.includes('"kind":"morning-brief"'))return prompt.includes('Atlas proposal')&&prompt.includes('River proposal')
  ?'Good morning. Atlas proposal and River proposal are waiting for your decision.\n\nNext: choose Atlas proposal or River proposal.'
  :'Good morning. Choose one useful step and finish it today.\n\nNext: Ask Godspeed to show one concrete result.';
 return 'Connected.';
};

const server=http.createServer((request,response)=>{
 let body='';
 request.setEncoding('utf8');
 request.on('data',chunk=>body+=chunk);
 request.on('end',()=>{
  let input={};
  try{input=JSON.parse(body);}catch{}
  const prompt=textOf(input.messages?.at(-1)?.content);
  if(logFile&&request.method==='POST')fs.appendFileSync(logFile,JSON.stringify({t:new Date().toISOString(),text:prompt.slice(0,4000)})+'\n');
  const content=answerFor(prompt);
  if(input.stream===true){
   response.writeHead(200,{'content-type':'text/event-stream'});
   const chunk=(delta,finish)=>`data: ${JSON.stringify({id:'stand-in',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:finish}]})}\n\n`;
   response.write(chunk({role:'assistant',content},null));
   response.write(chunk({},'stop'));
   response.end('data: [DONE]\n\n');
   return;
  }
  response.writeHead(200,{'content-type':'application/json'});
  response.end(JSON.stringify({choices:[{message:{role:'assistant',content}}]}));
 });
});
server.listen(port,'127.0.0.1');
