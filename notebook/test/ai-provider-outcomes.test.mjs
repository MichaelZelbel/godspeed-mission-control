// #861: one module (core/ai-outcome.mjs) turns every AI provider outcome into the one sentence a
// person reads, and every notebook route that calls the AI answers with it. Here the notebook runs
// against a stand-in AI on 127.0.0.1 and every route in AI_ROUTES is driven through every cause:
// refused key, out of credit, busy or limited, unavailable, stalled, unusable answer. For each, the
// answer a person sees must name the right cause and carry none of the provider's words: no "HTTP",
// no status number, no "Model provider failed", no stack trace, never the key. The three cases of
// #833 and the 402 case are among the legs. A damaged provider file gives one plain log line per
// request, not a stack trace.
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
import {aiRoutes,answerCause,diagnosticCause,plainAIError,connectionTestError} from '../core/ai-outcome.mjs';
import {AI_DISPATCH} from '../core/domains.mjs';
import {AI_FORBIDDEN,AI_UNKNOWN_MODEL,AI_REJECTED,AI_TOO_LONG,AI_REFUSED,AI_UNREACHABLE,AI_STALLED,AI_NO_CREDIT,AI_BUSY,AI_UNREADABLE,
  KEY_REFUSED,CONNECT_UNREACHABLE,AI_SERVICE_FAILED,AI_REQUEST_LIMITED,AI_REQUEST_REJECTED,CONNECT_NO_CREDIT} from '../core/no-ai.mjs';
import {RETRY_WAITS,STALL_WATCH,CONNECTION_TEST_BUDGET} from '../core/runtime.mjs';
import {mediaObjectName} from '../core/media-names.mjs';
import {hash} from '../core/records/store.mjs';

const KEY='sk-fictional-861-secret';
const FAST_WATCH={afterMs:50,timeoutMs:300,everyMs:60000};
const SCHEMA_REQUEST=['/api/functions/generate_collection_schema',{prompt:'A collection for the books I read'}];
// Anything the provider said must stay behind: its wording, its status numbers, the key, a stack.
const RAW=/HTTP|\b[1-5]\d\d\b|Model provider|provider wording|Incorrect API key|invalid_api_key|SyntaxError|\bat .*\.mjs|127\.0\.0\.1|localhost/;

// The stand-in AI. Every error body carries its provider wording and the key, so a leg that lets
// either through is caught. "network" cuts the connection, "hang" takes it and never answers.
// It counts every request it receives (state.calls), so the route test can prove a function the
// dispatch declares false never reaches it (#900).
function standIn(watch){
  const state={mode:'ok',calls:0,networkPostDelayMs:0,delayedDisconnectElapsedMs:0};
  const ERROR_BODIES={
    refused401:[401,{error:{message:'Incorrect API key provided: '+KEY+' (provider wording)'}}],
    refused403:[403,{error:{message:'Forbidden, provider wording '+KEY}}],
    refusedCode:[400,{error:{code:'invalid_api_key',message:'Incorrect API key provided: '+KEY}}],
    noCredit:[402,{error:{message:'Insufficient credits, provider wording '+KEY}}],
    busy:[429,{error:{message:'Rate limit exceeded, provider wording'}}],
    unavailable500:[500,{error:{message:'Internal server error mentioning invalid_api_key and '+KEY}}],
    // An outage whose body names a refused key is still an outage, whatever the body says: during
    // one, a person with a working key must not be told to replace it (#861 review C1).
    unavailable500key:[500,{error:{code:'invalid_api_key',message:'Incorrect API key provided: '+KEY}}],
    unavailable502key:[502,{error:{code:'invalid_api_key',message:'Incorrect API key provided: '+KEY}}],
    // A plain 4xx with no provider code, the wrong model name Settings' own comment calls the most
    // common mistake: the routes say an outage, and the connection tests say what to check (#861 review R6).
    badModel:[400,{error:{message:'The model fictional-model does not exist, provider wording '+KEY}}],
    // 28 December 2026: the answers a person read as "could not be reached" although the service had answered.
    geminiKey:[400,[{error:{code:400,message:'API key not valid. Please pass a valid API key. '+KEY,status:'INVALID_ARGUMENT'}}]],
    anthropicCredit:[400,{type:'error',error:{type:'invalid_request_error',message:'Your credit balance is too low to access the Anthropic API. provider wording '+KEY}}],
    plainRefusal:[400,{detail:[{msg:'provider wording: Input should be a valid dictionary '+KEY}]}],
  };
  const server=http.createServer((req,res)=>{
    state.calls++;
    req.on('error',()=>{});
    if(state.mode==='network'){
      const socket=req.socket;
      if(req.method==='POST'&&state.networkPostDelayMs){
        const receivedAt=performance.now();
        const timer=setTimeout(()=>{
          socket.destroy();
          state.delayedDisconnectElapsedMs=performance.now()-receivedAt;
        },state.networkPostDelayMs);
        socket.once('close',()=>clearTimeout(timer));
      }else socket.destroy();
      return;
    }
    if(state.mode==='hang')return;
    req.resume();req.on('end',()=>{
      if(state.mode==='ok'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({choices:[{message:{content:'{"title":"Connected"}'}}]}));}
      if(state.mode==='noText'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({choices:[]}));}
      if(state.mode==='notJsonBody'){res.setHeader('content-type','text/html');return res.end('<html>provider wording '+KEY+'</html>');}
      if(state.mode==='replyNotJson'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({choices:[{message:{content:'Connected.'}}]}));}
      const [status,body]=ERROR_BODIES[state.mode];
      res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(body));
    });
  });
  server.on('connection',socket=>{socket.on('error',()=>{});});
  const close=()=>{server.closeAllConnections?.();return new Promise(resolve=>server.close(resolve));};
  const set=mode=>{
    if(state.mode==='hang'&&mode!=='hang')server.closeAllConnections?.();
    // A fast probe can fail before the original connection reports its own error.
    Object.assign(STALL_WATCH,mode==='network'?watch:FAST_WATCH);
    state.mode=mode;
  };
  return {state,set,close,port:0,server,url:'',address:()=>''};
}

async function notebook(t,env={}){
  const names=['GODSPEED_ORIGINAL_RUNTIME','GODSPEED_ASSISTANT_CONFIG','GODSPEED_MODEL_URL','GODSPEED_MODEL_KEY','GODSPEED_MODEL'],saved=Object.fromEntries(names.map(n=>[n,process.env[n]]));
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-ai-outcomes-'));
  for(const n of names)delete process.env[n];process.env.GODSPEED_ASSISTANT_CONFIG=path.join(root,'no-assistant.json');Object.assign(process.env,env);
  // Skip retry delays in this test process so a retried 5xx fails at once.
  const waits=[...RETRY_WAITS],watch={...STALL_WATCH};
  RETRY_WAITS[0]=RETRY_WAITS[1]=0;
  Object.assign(STALL_WATCH,FAST_WATCH);
  const {createService}=await import('../server/main.mjs');const service=await createService({root:path.join(root,'workspace'),port:0});
  const ai=standIn(watch);await new Promise(resolve=>ai.server.listen(0,'127.0.0.1',resolve));
  ai.url='http://127.0.0.1:'+ai.server.address().port+'/v1/chat/completions';
  ai.localUrl='http://localhost:'+ai.server.address().port+'/v1/chat/completions';
  t.after(async()=>{await service.close();await ai.close();RETRY_WAITS[0]=waits[0];RETRY_WAITS[1]=waits[1];Object.assign(STALL_WATCH,watch);for(const n of names)if(saved[n]===undefined)delete process.env[n];else process.env[n]=saved[n];fs.rmSync(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+service.address.port;
  const post=async(route,body)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,text:await r.text()};};
  const connect=async()=>assert.equal((await post('/api/provider',{url:ai.url,key:KEY,model:'fictional-model',routines:false})).status,200);
  await connect();
  return {service,ai,base,post,connect,providerFile:path.join(root,'workspace','.godspeed','provider.json')};
}

// One seed of everything the routes read: a note, a moment, a person and a group with them, and an
// uploaded picture and PDF without extracted text, the way pdf-upload.test.mjs uploads one.
async function seeded(t){
  const nb=await notebook(t),{service}=nb,store=service.store;
  const note=store.save('notes',{title:'Lunch with Ada',content:'Ada said she moved to Lisbon in May.'});
  const moment=store.save('moments',{title:'Lunch with Ada',description:'We talked about the garden.',happened_at:'2026-11-01'});
  const person=store.save('contacts',{name:'Fictional Ada'});
  const group=store.save('contact_groups',{name:'Book club'});
  store.save('contact_group_memberships',{group_id:group.id,contact_id:person.id});
  const upload=async(name,data,type,extra={})=>{const form=new FormData();form.set('file',new Blob([data],{type}),name);form.set('path','owner/'+name);for(const [k,v] of Object.entries(extra))form.set(k,v);
    const r=await fetch(nb.base+'/api/media/upload',{method:'POST',body:form});assert.equal(r.status,200,await r.text());return 'owner/'+name;};
  const picture=await upload('picture.png',Buffer.from('89504e470d0a1a0a','hex'),'image/png');
  const pdf=await upload('agreement.pdf',Buffer.from('%PDF-1.4 fictional agreement'),'application/pdf');
  store.save('note_attachments',{note_id:note.id,storage_path:picture,filename:'picture.png',file_type:'image/png'});
  service.domains.addonChat.addons={
    installed:()=>({record:{commit:'fixture'}}),
    page:async()=>({id:'profile',title:'Profile',parts:[]}),
  };
  const run=(route,body)=>nb.post(route,body);
  return {...nb,note,moment,person,group,picture,pdf,run};
}

// What each leg asks, keyed by route. A route listed in AI_ROUTES without an entry here fails the
// first test, so a new AI route is included or the test fails.
function fixturesFor(seeded){
  const {note,moment,group,run}=seeded,uuid=()=>globalThis.crypto.randomUUID();
  return {
    '/api/functions/conversation-chat':()=>[{request_id:uuid(),message:'Hello'},{mode:'summarize',messages:[{role:'user',content:'Hello'}]}],
    '/api/functions/note-chat':()=>[{note_id:note.id,message:'Hello'}],
    '/api/functions/collection-chat':()=>[{message:'Hello'}],
    '/api/functions/addon-chat':()=>[{addon:'fixture',page:'profile',message:'Hello'}],
    '/api/functions/draft-event':()=>[{message:'Lunch with Ada yesterday'}],
    '/api/functions/draft-chat-moments':()=>[{month:'2025-03',person:{name:'Ada'},lines:['2025-03-02 Ada: I got the job in Lisbon!']}],
    '/api/functions/process-note':()=>[{note_id:note.id,reason:'manual'}],
    '/api/functions/preview-note-facts':()=>[{contact_id:seeded.person.id,note_id:note.id}],
    '/api/functions/generate-profile-suggestions':()=>[{}],
    '/api/functions/enrich-people':()=>[{}],
    '/api/functions/extract-moment-profile':()=>[{moment_id:moment.id}],
    '/api/functions/analyze-media':()=>[{storage_path:seeded.picture,media_type:'image',original_filename:'picture.png'}],
    '/api/functions/analyze-pdf':()=>[{storage_path:seeded.pdf,media_type:'pdf',original_filename:'agreement.pdf'}],
    '/api/functions/classify-profile-fact':()=>[{text:'My favourite colour is green'}],
    [SCHEMA_REQUEST[0]]:()=>[SCHEMA_REQUEST[1]],
    '/api/functions/weekly-review':()=>[{}],
    '/api/functions/generate-group-briefing':()=>[{group_id:group.id}],
    '/api/functions/suggest-group-members':()=>[{group_id:group.id}],
    '/api/functions/suggest-group-next-step':()=>[{group_id:group.id}],
    '/api/functions/backfill-metadata':()=>[{}],
    '/api/functions/backfill-profile-extraction':()=>[{}],
    '/api/functions/backfill-moment-profile-extraction':()=>[{}],
    '/api/functions/backfill-media-analysis':()=>[{}],
    '/api/functions/search-notes-semantic':()=>[{query:'Ada'}],
    '/api/browser-chat':()=>[{message:'Hello'}],
    '/api/provider':()=>[{url:seeded.ai.localUrl,key:KEY,model:'fictional-model',routines:false}],
    '/api/backup-ai':()=>[{url:seeded.ai.localUrl,key:KEY,model:'fictional-model'}],
  };
}

// The cause of each mode, the sentence a route answers with, and the sentence Settings' connection
// tests answer with (core/ai-outcome.mjs). replyNotJson succeeds on the connection tests: they never
// read what the model said, only that it answered. A suggestion whose AI never answers says the
// module's stalled sentence like every other route: its form's 20-second budget is the shared one
// (DRAFT_BUDGET_MS), and the timeout travels through the module as a stalled outcome (#861 review D3).
const MODE_CAUSE={refused401:'refused',refused403:'forbidden',refusedCode:'refused',noCredit:'no-credit',busy:'busy',unavailable500:'unavailable',unavailable500key:'unavailable',unavailable502key:'unavailable',badModel:'unknown-model',geminiKey:'refused',anthropicCredit:'no-credit',plainRefusal:'rejected',network:'unavailable',noText:'unusable',notJsonBody:'unusable',replyNotJson:'unusable',hang:'stalled'};
const ROUTE_SAID={refused:AI_REFUSED,forbidden:AI_FORBIDDEN,'unknown-model':AI_UNKNOWN_MODEL,rejected:AI_REJECTED,'no-credit':AI_NO_CREDIT,busy:AI_BUSY,unavailable:AI_UNREACHABLE,stalled:AI_STALLED,unusable:AI_UNREADABLE};
const SETTINGS_SAID={refused:KEY_REFUSED,forbidden:AI_FORBIDDEN,'unknown-model':AI_UNKNOWN_MODEL,rejected:AI_REQUEST_REJECTED,'no-credit':CONNECT_NO_CREDIT,busy:AI_REQUEST_LIMITED,stalled:AI_STALLED,unusable:AI_UNREADABLE};
const settingsSaid=(cause,mode)=>cause==='unavailable'?(mode==='network'?CONNECT_UNREACHABLE:AI_SERVICE_FAILED):SETTINGS_SAID[cause];
const saidFor=(route,mode)=>{
  const cause=MODE_CAUSE[mode];
  if(route==='/api/provider'||route==='/api/backup-ai')return mode==='replyNotJson'?null:settingsSaid(cause,mode);
  return ROUTE_SAID[cause];
};

// The error the person is shown: the route's error line, or, for the backfills (which answer 200 and
// carry on past a failed item), the error kept on the item that failed.
const shown=(route,answer)=>{
  const body=JSON.parse(answer.text);
  if(route.startsWith('/api/functions/backfill')){const payload=body.data??body;return payload.errors.map(e=>e.error);}
  return [body.error];
};

test('a delayed network disconnect uses the default stall watch and says the AI could not be reached',async t=>{
  const watch={...STALL_WATCH};
  const {ai,post}=await notebook(t);
  ai.set('hang');
  ai.set('network');
  // Hold the POST past the fast watch's first probe. The fixture still drops a probe immediately.
  ai.state.networkPostDelayMs=FAST_WATCH.afterMs+100;
  const answer=await post(...SCHEMA_REQUEST);
  assert.deepEqual({...STALL_WATCH},watch);
  assert.ok(ai.state.delayedDisconnectElapsedMs>FAST_WATCH.afterMs,
    'the fixture closed the completion socket after the fast watch would have started');
  assert.equal(answer.status,400);
  assert.equal(JSON.parse(answer.text).error,AI_UNREACHABLE);
});

test('every AI route is driven through every outcome, and says its one plain sentence',async t=>{
  const watch={...STALL_WATCH};
  const seededN=await seeded(t),fixtures=fixturesFor(seededN),run=seededN.run,AI_ROUTES=aiRoutes();
  assert.deepEqual(Object.keys(fixtures).sort(),[...AI_ROUTES].sort(),'the routes the test drives are exactly the ones the module lists');
  const connectionRoutes=['/api/backup-ai','/api/provider'];
  const index=seededN.service.domains.index;
  for(const mode of Object.keys(MODE_CAUSE)){
    seededN.ai.set(mode);
    assert.deepEqual({...STALL_WATCH},mode==='network'?watch:FAST_WATCH,mode+' stall watch');
    // The backup's leg goes first: a connected main AI must not be the backup's own service, so the
    // backup connects against the localhost name of the same stand-in while the main is saved under
    // 127.0.0.1; the provider's own leg may then reconnect it.
    for(const route of [...AI_ROUTES.filter(r=>!connectionRoutes.includes(r)),...connectionRoutes]){
      for(const body of fixtures[route]()){
        // The word search's AI-calling branch is the one that ranks with the provider, and the
        // seeded notebook has a search index, so this route's legs drive the branch without it.
        const withoutIndex=route==='/api/functions/search-notes-semantic';
        if(withoutIndex)seededN.service.domains.index=null;
        let answer;
        try{answer=await run(route,body);}finally{if(withoutIndex)seededN.service.domains.index=index;}
        const expected=saidFor(route,mode);
        if(expected===null){ // the connection test only wants an answer: it passed
          assert.equal(answer.status,200,route+' '+mode+': '+answer.text);
          assert.equal(JSON.parse(answer.text).connected,true,route+' '+mode);
          if(route==='/api/backup-ai')await seededN.post('/api/backup-ai/remove',{});
          // The provider is saved again under 127.0.0.1, so the next mode's backup leg is not told
          // it is the main AI's own service.
          if(route==='/api/provider')await seededN.connect();
          continue;
        }
        // The backfills carry on past a failed item and answer 200 with the failure on the item.
        if(!route.startsWith('/api/functions/backfill'))assert.notEqual(answer.status,200,route+' '+mode+': '+answer.text);
        const saidList=shown(route,answer);
        if(route.startsWith('/api/functions/backfill'))assert.ok(saidList.length>=1,route+' '+mode+': '+answer.text);
        for(const said of saidList)assert.equal(said,expected,route+' '+mode);
        assert.doesNotMatch(answer.text,RAW,route+' '+mode);
        assert.equal(answer.text.includes(KEY),false,route+' '+mode);
      }
    }
    // An answer the AI gave but that could not be used says the AI answered: after the replyNotJson
    // legs on the chats, the availability a person reads still says ready, connected and usable
    // (#861 review R5). An AI that refused, was busy or failed does not (the modes above).
    if(mode==='replyNotJson'){
      const status=JSON.parse(await (await fetch(seededN.base+'/api/status')).text());
      assert.equal(status.aiConfigured,true,mode);
      assert.equal(status.runtimeConfigured,true,mode);
      assert.equal(status.aiAvailability,'ready',mode);
    }
    // The stub's hanging sockets from this mode's legs are closed before the next mode asks.
    seededN.ai.server.closeAllConnections?.();
  }
  await seededN.ai.close();
});

// Every name the dispatch serves that is not published as AI-calling must never reach the AI: the
// dispatch table declares them, and this leg drives each one so a branch that asks the AI under a
// false declaration fails here too (#861).
test('a function the dispatch does not serve AI for never reaches the AI',async t=>{
  const nb=await notebook(t),{ai,service}=nb;
  const nonAI=Object.keys(AI_DISPATCH).filter(name=>!AI_DISPATCH[name]);
  assert.ok(nonAI.length>0);
  ai.set('refused401');
  // The count is already above zero from the connection the notebook's setup made, so a stub whose
  // counting broke fails here and the loop below cannot pass for nothing (#900).
  assert.ok(Number.isInteger(ai.state.calls)&&ai.state.calls>0,'the stub counts its requests');
  for(const name of nonAI){
    const before=ai.state.calls;
    try{await service.domains.invoke(name,{});}catch{}
    assert.equal(ai.state.calls,before,name+' reached the AI though the dispatch declares it false');
  }
});

test('an AI failure through the MCP door is told in plain words too, never the provider\'s',async t=>{
  const nb=await seeded(t);
  nb.ai.set('refused401');
  const response=await fetch(nb.base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'create_moment_with_ai',arguments:{description:'Lunch with Ada yesterday'}}})});
  const result=(await response.json()).result;
  assert.equal(result.isError,true);
  assert.equal(result.content[0].text,AI_REFUSED);
  assert.equal(result.content[0].text.includes(KEY),false);
  assert.doesNotMatch(result.content[0].text,RAW);
});

test('a damaged provider file gives one plain log line per request, not a stack trace, and reconnecting recovers it',async t=>{
  const nb=await notebook(t);
  fs.mkdirSync(path.dirname(nb.providerFile),{recursive:true});fs.writeFileSync(nb.providerFile,'{broken '+KEY);
  const logged=t.mock.method(console,'error',()=>{});
  for(const _ of [1,2]){
    const read=await fetch(nb.base+'/api/provider');
    assert.equal(read.status,400);
    assert.equal(JSON.parse(await read.text()).error,'The saved AI connection could not be read. Connect your AI again in Settings, Your AI.');
  }
  // The log line's instruction works: connecting again in Settings tests the new AI and writes the
  // file whole, over the damaged one (#861 review D4).
  const reconnect=await nb.post('/api/provider',{url:nb.ai.url,key:KEY,model:'fictional-model',routines:false});
  assert.equal(reconnect.status,200,reconnect.text);
  assert.equal(JSON.parse(reconnect.text).connected,true);
  const read=await fetch(nb.base+'/api/provider');
  assert.equal(read.status,200);
  assert.equal(JSON.parse(await read.text()).configured,true);
  assert.equal(fs.readFileSync(nb.providerFile,'utf8').includes(KEY),true,'the file is whole again');
  // One plain line per read of the damaged file: two GET requests and the reconnect's read.
  assert.equal(logged.mock.callCount(),3,'one line per request');
  for(const call of logged.mock.calls){
    assert.equal(call.arguments.length,1,'one argument, not an error object');
    const line=String(call.arguments[0]);
    assert.equal(line.includes('\n'),false,'one line, no stack');
    assert.doesNotMatch(line,/SyntaxError/);assert.equal(line.includes(KEY),false);
  }
});

test('the cause of an HTTP answer is read from its status first, its structured fields second',()=>{
  const body=message=>({error:{message}});
  assert.equal(answerCause(401,null),'refused');assert.equal(answerCause(403,body('Forbidden')),'forbidden');
  assert.equal(answerCause(402,body('Insufficient credits')),'no-credit');
  assert.equal(answerCause(429,body('Rate limit exceeded')),'busy');
  assert.equal(answerCause(429,{error:{code:'insufficient_quota',message:'quota'}}),'no-credit');
  // A 5xx is an outage whatever its body says: a body that mentions a refused key, or carries the
  // provider's own refused-key code, is not a refusal (#833, #861 review C1).
  assert.equal(answerCause(500,body('invalid_api_key was named')),'unavailable');
  assert.equal(answerCause(500,{error:{code:'invalid_api_key',message:'Incorrect API key provided'}}),'unavailable');
  assert.equal(answerCause(502,{error:{code:'invalid_api_key'}}),'unavailable');
  assert.equal(answerCause(503,null),'unavailable');
  assert.equal(answerCause(400,{error:{code:'invalid_api_key',message:'Incorrect API key provided'}}),'refused');
  assert.equal(answerCause(400,{error:{type:'authentication_error'}}),'refused');
  assert.equal(answerCause(400,{error:{code:'insufficient_quota'}}),'no-credit');
  assert.equal(answerCause(408,body('timed out')),'unavailable');
  assert.equal(answerCause(400,body('The model does not exist')),'unknown-model');
  // Anthropic says a used-up account with HTTP 400 and the code of a wrong model name; only its
  // sentence tells them apart (both wordings met live, the second on 28 December 2026).
  const anthropic=message=>({error:{code:'invalid_request_error',type:'invalid_request_error',message}});
  assert.equal(answerCause(400,anthropic('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.')),'no-credit');
  assert.equal(answerCause(400,anthropic('You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.')),'busy');
  assert.equal(answerCause(400,anthropic('You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.')),'busy');
  assert.equal(answerCause(400,anthropic('model: fictional-model')),'rejected');
  assert.equal(answerCause(529,anthropic('Your credit balance is too low')),'unavailable','an outage stays an outage');
});

test('the cause of what the AI program printed is read from its status line and its own codes',()=>{
  assert.equal(diagnosticCause('Error: 402 HTTP 402 Payment Required (provider wording '+KEY+')'),'no-credit');
  assert.equal(diagnosticCause('HTTP 401 Unauthorized, incorrect api key used'),'refused');
  assert.equal(diagnosticCause('HTTP 429 rate_limit_exceeded'),'busy');
  assert.equal(diagnosticCause('HTTP 429 insufficient_quota'),'no-credit');
  assert.equal(diagnosticCause('HTTP 500 Internal server error mentioning invalid_api_key '+KEY),'unavailable');
  assert.equal(diagnosticCause('usage limit reached, try later'),'busy');
  assert.equal(diagnosticCause('insufficient credits left on the account'),'no-credit');
  assert.equal(diagnosticCause('AuthenticationError: token expired'),'refused');
  assert.equal(diagnosticCause('Context length exceeded: 413,274 tokens. Cannot compress further.'),null,'a context limit is its own kind of problem');
  assert.equal(diagnosticCause('the process failed for no named reason'),'unavailable');
  assert.equal(diagnosticCause("Error code: 400 - {'error': {'message': 'Your credit balance is too low to access the Anthropic API.'}}"),'no-credit');
  assert.equal(diagnosticCause("Error code: 400 - {'error': {'message': 'You have reached your specified workspace API usage limits.'}}"),'busy');
});

test('a route that wrapped the provider\'s raw words in its own text is still worded by the module',()=>{
  // The route-exhaustive guarantee cannot reach a branch that builds its own error text around the
  // provider's words, so the shared handling reads the raw words themselves and says the cause
  // (#861 review C2): the wrapped wording, the status number and the key never reach the person.
  const wrapped=plainAIError(new Error('raw provider said: Model provider failed with HTTP 401: Incorrect API key provided: '+KEY));
  assert.equal(wrapped.message,AI_REFUSED);assert.equal(wrapped.message.includes(KEY),false);
  const outage=plainAIError(new Error('raw provider said: Model provider failed with HTTP 502 Bad Gateway'));assert.equal(outage.message,AI_UNREACHABLE);
  // A reset leg: the boundary's own network-error wording carries the AI's address, so a route
  // that wraps it says the sentence alone, and the address never reaches the person (#861).
  const reset=plainAIError(new Error('raw provider said: The AI at 127.0.0.1:57000 could not be reached. Check that this computer is online and that the AI\'s address in Settings is right.'));
  assert.equal(reset.message,AI_UNREACHABLE);assert.doesNotMatch(reset.message,RAW);
  const stall=plainAIError(new Error('raw provider said: The model provider at 127.0.0.1:57000 stopped answering. Check that this computer is online and that the AI\'s address in Settings is right.'));
  assert.equal(stall.message,AI_STALLED);assert.doesNotMatch(stall.message,RAW);
  // The notebook's own kinds of problem are left as they are: a context limit is not an AI failure,
  // and a refusal that is already plain stays plain.
  const context=plainAIError(new Error('Context length exceeded: 413,274 tokens. Cannot compress further.'));
  assert.equal(context.message,'Context length exceeded: 413,274 tokens. Cannot compress further.');
  const alreadyPlain=plainAIError(Object.assign(new Error(AI_REFUSED),{aiCause:'refused'}));
  assert.equal(alreadyPlain.message,AI_REFUSED);
  // Settings' connection tests pick their own sentence from the cause and the status the boundary
  // attached (#861 review R6): a plain 4xx, the wrong model name, says what to check.
  const settings=connectionTestError(Object.assign(new Error('Model provider failed with HTTP 400: The model fictional-model does not exist'),{aiStatus:400}));
  assert.equal(settings.message,AI_UNKNOWN_MODEL);
  const limit=connectionTestError(Object.assign(new Error('Model provider failed with HTTP 400: You have reached your specified workspace API usage limits.'),{aiCause:'busy',aiStatus:400}));
  assert.equal(limit.message,AI_REQUEST_LIMITED,'a used-up limit is never told to check the model name');
});

test('Test and connect gives up on an AI that never answers within its short budget and says so',async t=>{
  const {ai,post}=await notebook(t);
  const budget=CONNECTION_TEST_BUDGET.ms;CONNECTION_TEST_BUDGET.ms=400;t.after(()=>{CONNECTION_TEST_BUDGET.ms=budget;});
  ai.set('hang');
  for(const route of ['/api/provider']){
    const started=Date.now();
    const answer=await post(route,{url:ai.url,key:KEY,model:'fictional-model',routines:false});
    assert.ok(Date.now()-started<5000,route+' answered within the short budget, not the ten-minute chat budget');
    assert.equal(answer.status,400,route);
    assert.equal(JSON.parse(answer.text).error,AI_STALLED,route);
  }
});

// 28 December 2026. ONE list of answers, read by this test and by test/addon-model-python.py, so the
// JavaScript function and the Python table cannot drift apart.
test('every answer in the shared list has the cause it names',()=>{
  const cases=JSON.parse(fs.readFileSync(new URL('./fixtures/ai-answer-cases.json',import.meta.url),'utf8'));
  assert.ok(cases.length>=20);
  for(const {status,body,cause,note} of cases)assert.equal(answerCause(status,body),cause,note+' (HTTP '+status+')');
});

test('another service\'s failure is never blamed on the AI key',()=>{
  // The raw words of services that are not the AI. Until 28 December 2026 any text with "HTTP 4xx"
  // in it read as "Your AI key or sign-in was refused".
  for(const message of ['Connector failed with HTTP 401','Posting connector returned HTTP 403','Media transfer failed with HTTP 401','ElevenLabs refused it (HTTP 401). ElevenLabs says: invalid_api_key','Source returned HTTP 402','Open Food Facts did not answer (HTTP 429). Try again later.']){
    const error=new Error(message);
    assert.equal(plainAIError(error),error,message);
    assert.equal(connectionTestError(error),error,message);
  }
  // The AI program's own wrapper words and an error that carries its cause are still worded.
  assert.equal(plainAIError(new Error('Model provider failed with HTTP 401: x')).message,AI_REFUSED);
  assert.equal(plainAIError(Object.assign(new Error('x'),{aiCause:'forbidden'})).message,AI_FORBIDDEN);
});

test('a request the service answered and refused is never said to be unreachable',()=>{
  const rejected=plainAIError(Object.assign(new Error('Model provider failed with HTTP 400: nope'),{aiCause:answerCause(400,{detail:'nope'}),aiStatus:400}));
  assert.equal(rejected.message,AI_REJECTED);assert.doesNotMatch(rejected.message,/online|reached/);
  assert.equal(connectionTestError(Object.assign(new Error('x'),{aiCause:'too-long',aiStatus:413})).message,AI_TOO_LONG);
});
