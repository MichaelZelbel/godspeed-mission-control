// A STAND-IN AI THAT THINKS BEFORE IT ANSWERS (2.0.0-beta.44, tickets 28 and 31, #1510 and #1517). Claude
// Haiku, Sonnet and Opus spend part of a call's max_tokens on thinking before they answer, and the AI
// connection in Settings does not tell them not to. This answers the chat-completions requests that
// connection sends (core/runtime.mjs modelProvider) the way such a model does: it spends `thinking` tokens
// of the call's limit first, then writes its answer and stops where the limit runs out. It listens on this
// computer only, and nothing reaches a real AI.
import http from 'node:http';
import {modelProvider} from '../core/runtime.mjs';
import {tokensOf} from '../core/brief-writing.mjs';

// What the stand-in thinks before it answers, in tokens of the call's own limit.
export const THINKING=1500;

// The longest start of an answer that fits in room tokens.
function cut(text,room){
 if(tokensOf(text)<=room)return text;
 let low=0,high=text.length;
 while(low<high){const mid=Math.ceil((low+high)/2);if(tokensOf(text.slice(0,mid))<=room)low=mid;else high=mid-1;}
 return text.slice(0,low);
}

// answer(input) is what the model would write in full for a request, input being what the program sent (the
// user message). Returns {calls, provider}: calls holds each request's {kind, check, max_tokens, input}, and
// provider is the notebook's own AI connection pointed at the stand-in.
export async function thinkingAi(t,answer,{thinking=THINKING}={}){
 const calls=[];
 const server=http.createServer((request,response)=>{let body='';request.on('data',chunk=>body+=chunk);request.on('end',()=>{
  response.setHeader('Content-Type','application/json');
  // The connection's stall watch may ask for the list of models while a call is slow.
  if(request.method!=='POST'){response.end(JSON.stringify({data:[]}));return;}
  try{
   const sent=JSON.parse(body),input=JSON.parse(sent.messages[1].content);
   calls.push({kind:input.kind,check:input.check||null,max_tokens:sent.max_tokens,input});
   const full=String(answer(input)??''),text=cut(full,Math.max(0,sent.max_tokens-thinking));
   response.end(JSON.stringify({choices:[{message:{content:text},finish_reason:text===full?'stop':'length'}]}));
  }catch(error){
   // A request the test did not expect fails that call at once (400 is never retried), not the whole run.
   response.statusCode=400;response.end(JSON.stringify({error:{message:'The stand-in AI could not answer: '+error.message}}));
  }
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 return {calls,provider:modelProvider({url:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',key:'made-up-key',model:'made-up-model'})};
}
