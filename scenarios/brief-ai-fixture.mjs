import http from 'node:http';
import fs from 'node:fs';

// The scenarios' AI stand-in for the morning brief. Since 2.0.0-beta.44 (ticket 14) the writer answers in
// the brief's JSON shape (notebook/core/brief-shape.mjs) and is recognised by the items list in its last
// message: every item becomes a day line citing it, except the first item whose text holds [decide],
// which becomes the one main item with three options; with no items, one day line from the request's
// "Next:" line (and, when today's decision names live proposals, a line naming them before it, as the
// stand-in did before). The mail and LinkedIn items are sorted as reference. The checks are passed as before.
//
//   node brief-ai-fixture.mjs <port> [--log <file>]
//
// --log <file> appends one JSON line for each request: {"t": <ISO time>, "text": <its last message, cut to 4,000 characters>}.
// A request with "stream": true is answered as a stream of one chunk, as a chat gateway asks.
const port=Number(process.argv[2]);
if(!Number.isInteger(port)||port<1)throw Error('usage: node brief-ai-fixture.mjs <port> [--log <file>]');
const logAt=process.argv.indexOf('--log'),logFile=logAt>0?process.argv[logAt+1]:'';

// A text the brief's checks accept from a writer: no web address and no long dash.
const plain=(text,limit)=>{
 const words=String(text??'').replace(/https?:\/\/\S+|www\.\S+/gi,' ').replace(/\bhttps?\b|www\./gi,' ').replace(/\u2014/g,',').replace(/\s+/g,' ').trim();
 const chars=[...words];return (chars.length>limit?chars.slice(0,limit).join('').trimEnd():words)||'An item came in.';
};
// A headline: the item's first clause, or its words up to the last whole word that fits.
const headline=text=>{
 const words=plain(text,500),clause=words.split(/[;:.!?]\s/)[0];
 if([...clause].length<=80)return clause.replace(/[;:,.!?]+$/,'');
 const cut=plain(words,80),space=cut.lastIndexOf(' ');return (space>20?cut.slice(0,space):cut).replace(/[;:,.!?]+$/,'');
};

function writerDraft(input){
 const context=input?.context||{},items=Array.isArray(context.items)?context.items:[];
 const likelihood=(Array.isArray(context.likelihoods)&&context.likelihoods[0])||'likely';
 const decide=items.find(item=>String(item?.what??'').includes('[decide]'));
 const main=decide?[{headline:headline(String(decide.what).replace('[decide]','')),happened:{text:plain(String(decide.what).replace('[decide]',''),200),cites:[decide.id]},
  means:{text:'It needs your decision today.',likelihood},
  options:[{text:'Say yes today.',cost:'Ten minutes.',risk:'Little.'},{text:'Ask for more time.',cost:'One message.',risk:'It may wait a week.'},{text:'Say no.',cost:'Nothing.',risk:'The chance is gone.'}],
  recommend:{option:1,why:'It is the quickest way forward.',when:'Today.'}}]:[];
 const day=items.filter(item=>item!==decide).map(item=>({text:plain(item.what,200),cites:[item.id]}));
 if(!items.length){
  // Today's decision with live proposals (established-daily-trust): named, and the choice between them is the "Next:" line.
  const proposals=Array.isArray(context.current_decision?.proposals)?context.current_decision.proposals.filter(p=>typeof p==='string'&&p.trim()).map(p=>plain(p,80)):[];
  if(proposals.length>1)day.push({text:proposals.join(' and ')+' are waiting for your decision.',cites:[]});
  const next=proposals.length>1?'Next: choose '+proposals.join(' or ')+'.':typeof context.next_line==='string'&&context.next_line.trim()?context.next_line.trim():'Next: Ask Godspeed to show one concrete result.';
  day.push({text:plain(next,200),cites:[]});
 }
 const triage=items.filter(item=>['mail','linkedin'].includes(item?.kind)).map(item=>({id:item.id,disposition:'reference',reason:'The fixture reads every mail as reference.'}));
 return {main,world:[],day,triage,more:0};
}

const server=http.createServer((request,response)=>{
 let body='';
 request.setEncoding('utf8');
 request.on('data',chunk=>body+=chunk);
 request.on('end',()=>{
  let input={};
  try{input=JSON.parse(body);}catch{}
  const last=input.messages?.at(-1)?.content;
  const prompt=String(Array.isArray(last)?last.map(part=>typeof part==='string'?part:part?.text||'').join(''):last||'');
  if(logFile)fs.appendFileSync(logFile,JSON.stringify({t:new Date().toISOString(),text:prompt.slice(0,4000)})+'\n');
  let asked=null;try{asked=JSON.parse(prompt);}catch{}
  const kind=asked?.kind??(prompt.match(/"kind":"([^"]+)"/)||[])[1];
  let content='Connected.';
  if(kind==='brief-verification')content=JSON.stringify({passed:true,reason:'The fixture accepts the deterministic scenario briefing.',rejection_scope:'non-source',rejected_source_ids:[]});
  else if(kind==='morning-brief'||(!kind&&Array.isArray(asked?.context?.items)))content=JSON.stringify(writerDraft(asked));
  if(input.stream===true){
   const chunk=(delta,finish)=>`data: ${JSON.stringify({id:'stand-in',object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:finish}]})}\n\n`;
   response.writeHead(200,{'content-type':'text/event-stream'});
   response.end(chunk({role:'assistant',content},null)+chunk({},'stop')+'data: [DONE]\n\n');
   return;
  }
  response.writeHead(200,{'content-type':'application/json'});
  response.end(JSON.stringify({choices:[{message:{role:'assistant',content}}]}));
 });
});
server.listen(port,'127.0.0.1');
