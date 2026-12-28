// ONE MODULE FOR EVERY AI PROVIDER OUTCOME (#861). Since November 2026 the wording of an AI failure
// was fixed one surface at a time, and each layer re-read the provider's raw words out of the error
// message with a regular expression to guess a category; a route none of them knew passed the raw
// words through, and an HTTP 402 was read as an outage. Now the cause is decided once, from the
// status and the answer's structured fields, attached to the error as `aiCause` where the provider
// is asked (core/runtime.mjs), and translated to the one sentence a person reads here.
//
// The six causes, the issue's own words:
//   refused      the key or sign-in was refused (HTTP 401 or 403, or the provider's own
//                refused-key code on another 4xx answer),
//   no-credit    the account is out of credit (HTTP 402, or the provider's own code or sentence for it),
//   busy         the service is busy or has reached a usage limit (HTTP 429, or the provider's own
//                sentence for a limit the owner set),
//   unavailable  an outage: any 5xx whatever its body says, a network failure, a timeout,
//   stalled      the AI took the request and has not answered it,
//   unusable     an answer came but is not the shape asked for or not valid JSON.
//
// The sentences live in core/no-ai.mjs, the words file the browser already imports. The internal
// `message` of a provider error is never rewritten: routines' receipts, the backup's fallback and
// the existing tests read it as before. Only the sentence the person sees is built from the cause.
import {
  AI_REFUSED,AI_UNREACHABLE,AI_STALLED,AI_NO_CREDIT,AI_BUSY,AI_UNREADABLE,AI_FORBIDDEN,AI_UNKNOWN_MODEL,AI_TOO_LONG,AI_REJECTED,
  KEY_REFUSED,CONNECT_UNREACHABLE,AI_SERVICE_FAILED,AI_REQUEST_LIMITED,AI_REQUEST_REJECTED,CONNECT_NO_CREDIT,
} from './no-ai.mjs';

// The first six are the causes of #861. 28 December 2026 added the four an HTTP 4xx answer can also
// mean: forbidden (the key may not do this), unknown-model (the model name or the address),
// too-long (the text is too long for the model) and rejected (any other refusal of the request).
// Until then every such answer was read as an outage, and a person was told to check that the
// computer is online when the service had answered.
export const AI_CAUSES=['refused','forbidden','no-credit','busy','unknown-model','too-long','rejected','unavailable','stalled','unusable'];

// The route's sentence for each cause.
const ROUTE_SENTENCES={refused:AI_REFUSED,forbidden:AI_FORBIDDEN,'no-credit':AI_NO_CREDIT,busy:AI_BUSY,'unknown-model':AI_UNKNOWN_MODEL,'too-long':AI_TOO_LONG,rejected:AI_REJECTED,unavailable:AI_UNREACHABLE,stalled:AI_STALLED,unusable:AI_UNREADABLE};
// Messages that already say a cause in plain words: the sentences above and Godspeed's own
// no-AI answers, which a route may have thrown itself. plainAIError leaves them as they are.
const PLAIN=/^(?:No AI is connected yet|Your AI is connected only to the notebook|Your AI key or sign-in was refused|Your AI could not be reached|Your AI is not answering|Your AI service has no credit left|Your AI service is busy or has reached a usage limit|Your AI answered, but its answer could not be used|Your AI key is not allowed to do this|Your AI service does not know this model|This text is too long for your AI|Your AI service did not accept the request)/;

// The status line the AI program prints for an HTTP answer from the provider behind it, the line
// providerReason (runtime.mjs) shortens for the log. Exported so there is one copy of the pattern.
export const STATUS_LINE=/\b(?:HTTP\s*|Error code:?\s*|status(?:_code)?[=: ]\s*)[45]\d\d\b/i;

// The provider's own codes that name the cause, read from the answer's structured fields, and the
// few sentences that are a code in all but name. Wording is read ONLY on a 4xx answer, never under
// 500: prose matching is what read a 500 that mentions invalid_api_key as a refusal (#833).
const REFUSED_CODES=/^(?:invalid_api_key|authentication_error|invalid_authentication|unauthorized|unauthenticated|api_key_invalid|permission_denied_key)$/i;
const NO_CREDIT_CODES=/^(?:insufficient_quota|billing_error|insufficient_credits?|payment_required)$/i;
const NOT_FOUND_CODES=/^(?:model_not_found|not_found|not_found_error)$/i;
const TOO_LONG_CODES=/^(?:context_length_exceeded|string_above_max_length|request_too_large)$/i;
// WORDS, for the services that answer every refusal with the same code. Anthropic says an account
// with no credit, and one that reached its owner's spending limit, with HTTP 400 and the code of a
// wrong model name; Google says a wrong key with HTTP 400 and the words "API key not valid"; xAI says
// the same with plain text in `error`.
const KEY_WORDS=/invalid[ _-]?api[ _-]?key|incorrect api key|api[ _-]?key (?:is |was )?(?:not valid|invalid|missing|expired|revoked)|valid api key|invalid x-api-key|unauthori[sz]ed|authentication[ _](?:error|failed|required)|invalid (?:authentication|credentials)|invalid_authentication/i;
const NO_CREDIT_WORDS=/\bcredit balance is too low\b|insufficient[ _-]?(?:credits?|funds|balance|quota)|\bout of credits?\b|\bno credits? left\b|payment required/i;
const LIMIT_SENTENCE=/\breached your specified (?:workspace )?API usage limits?\b/i;
const MODEL_WORDS=/model.{0,80}(?:does not exist|not found|not supported|is not available|unknown)|unknown model|no such model|invalid model|model_not_found/i;
const TOO_LONG_WORDS=/context[ _]length|maximum context|too many tokens|prompt is too long|input is too long|request too large|payload too large|reduce the length/i;
// kept under its old name for diagnosticCause
const NO_CREDIT_SENTENCE=NO_CREDIT_WORDS;

// WHAT AN ANSWER'S BODY SAYS, whatever its shape: Gemini sends an ARRAY ([{"error":{...}}]), xAI sends
// `error` as plain text with the code beside it, others `detail` or `message` (a string, or a list
// of {msg}), and a proxy may send a page of text. {codes, said}: the codes the provider named, and
// all its words as one line. Strings only, to a small depth, so a hostile body costs nothing.
const CODE_KEYS=['code','type','status','reason'];
export function answerBody(body){
  const codes=[],words=[];
  const walk=(value,key,depth)=>{
    if(depth>4||value==null)return;
    if(typeof value==='string'){(CODE_KEYS.includes(key)?codes:words).push(value.slice(0,500));if(CODE_KEYS.includes(key)&&value.length>40)words.push(value.slice(0,500));return;}
    if(typeof value==='number'){return;}
    if(Array.isArray(value)){for(const item of value.slice(0,8))walk(item,key,depth+1);return;}
    if(typeof value==='object')for(const [k,v] of Object.entries(value).slice(0,20))walk(v,k,depth+1);
  };
  walk(body,'',0);
  return {codes,said:words.join(' ').replace(/\s+/g,' ').slice(0,1000)};
}

// THE CAUSE OF AN HTTP ANSWER, from the status first, the body second. body is the parsed JSON
// (an object, an array or a string), or null when the answer had none. The order:
//   5xx and 408      the service is down, whatever the body says (#861 review C1);
//   401, a refused-key code, key wording      the key was refused (403 without such wording: forbidden);
//   402, a credit code, credit wording      no credit;
//   429 or a usage-limit sentence      too many requests;
//   404 or a model-not-found code or wording      unknown model or address;
//   413 or text too long      the text is too long;
//   any other 4xx      the service rejected the request. Never "could not be reached".
// The ONE function every place uses; assistant-files/addon-model.py has the same table in Python
// and test/fixtures/ai-answer-cases.json is the list both must agree on.
export function answerCause(status,body){
  return decide(Number(status),answerBody(body));
}
function decide(status,{codes,said}){
  const has=re=>codes.some(code=>re.test(code));
  if(status>=500||status===408)return 'unavailable';
  if(!(status>=400&&status<500))return 'unavailable';
  if(status===401||has(REFUSED_CODES)||KEY_WORDS.test(said))return 'refused';
  if(status===402||has(NO_CREDIT_CODES)||NO_CREDIT_WORDS.test(said))return 'no-credit';
  if(status===403)return 'forbidden';
  if(status===429||LIMIT_SENTENCE.test(said))return 'busy';
  if(status===404||has(NOT_FOUND_CODES)||MODEL_WORDS.test(said))return 'unknown-model';
  if(status===413||has(TOO_LONG_CODES)||TOO_LONG_WORDS.test(said))return 'too-long';
  return 'rejected';
}

// THE CAUSE OF WHAT THE AI PROGRAM PRINTED when it could not answer (Hermes, the assistant runtime).
// A context-limit text is its own kind of problem with its own sentence, said by
// hermesFailureMessage itself: null, so the cause is left off the error.
export function diagnosticCause(text){
  const diagnostic=String(text||'');
  if(/context length exceeded|context_length_exceeded|maximum context length|cannot compress further|(?:model )?input exceeds (?:the )?context (?:window|limit)/i.test(diagnostic))return null;
  const line=diagnostic.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).map(l=>l.trim()).filter(l=>STATUS_LINE.test(l)).at(-1);
  if(line){
    const status=Number(/\b(?:HTTP\s*|Error code:?\s*|status(?:_code)?[=: ]\s*)([45]\d\d)\b/i.exec(line)?.[1]);
    // The line's own words stand in for the answer's body, which Hermes does not keep.
    if(status>=400&&status<500)return decide(status,{codes:[],said:diagnostic});
    return 'unavailable';
  }
  if(/insufficient_quota|insufficient credits/i.test(diagnostic)||NO_CREDIT_SENTENCE.test(diagnostic))return 'no-credit';
  if(LIMIT_SENTENCE.test(diagnostic)||/rate_limit_exceeded|rate limit exceeded|too many requests|usage limit reached|quota exceeded/i.test(diagnostic))return 'busy';
  if(/authenticationerror|invalid_api_key|incorrect api key|token expired|unauthorized|authentication failed/i.test(diagnostic))return 'refused';
  return 'unavailable';
}

// An error that carries its cause, set at the boundary where the status and the answer are in hand.
// `detail` becomes the error's own cause (a fetch failure, a syntax error), kept for the server log.
export function aiFailed(cause,message,{status,detail}={}){
  return cause
    ?Object.assign(new Error(message,detail?{cause:detail}:undefined),{aiCause:cause,...(status!==undefined?{aiStatus:status}:{})})
    :new Error(message,detail?{cause:detail}:undefined);
}

// The provider's raw words a route may have wrapped in its own text: if such an error passes the
// shared handling without a cause, its own wording must not carry the provider's words (and its
// key) to the person (#861 review). ONLY THE AI PROGRAM'S OWN WRAPPER WORDS count: the boundary's
// "Model provider failed" and the Python SDK's "Error code: 400 - {...}". Until 28 December 2026 any
// text with "HTTP 4xx" in it counted, so a wrong Google Drive token, a food table that could not be
// downloaded and a refused voice key all read "Your AI key or sign-in was refused".
const RAW_PROVIDER=/Model provider failed|\bError code:?\s*[45]\d\d\s*-/i;

// The boundary's own network-error and stall wording (runtime.mjs): a route that wraps the AI's
// error in its own words leaks the AI's address, so the shared handling reads these words too and
// says the sentence alone (#861 review).
const WRAPPED_NETWORK=/could not be reached\. Check that this computer is online|stopped answering\. Check that this computer is online/;

// The cause an error carries, read from aiCause first, or from raw provider words a route wrapped
// in its own text (a context limit reads as no cause, its own kind of problem). Null is no cause.
const causeOf=error=>{
  if(AI_CAUSES.includes(error?.aiCause))return error.aiCause;
  if(error instanceof Error){
    const message=String(error.message||'');
    if(WRAPPED_NETWORK.test(message))return /stopped answering/.test(message)?'stalled':'unavailable';
    if(RAW_PROVIDER.test(message)){const read=diagnosticCause(message);if(read)return read;}
  }
  return null;
};

// THE SENTENCE A ROUTE ANSWERS WITH. Applied to every error a route can raise, so a route added
// later is worded by construction, not by being added to a list. An error without a cause (the
// notebook's own refusals, a stopped reply, a context limit) passes as it is, and one whose message
// already says a cause passes unchanged, so applying it twice changes nothing.
export function plainAIError(error){
  const cause=causeOf(error);if(!cause)return error;
  const message=String(error?.message||'');
  if(PLAIN.test(message))return error;
  return Object.assign(new Error(ROUTE_SENTENCES[cause],{cause:error}),{aiCause:cause,aiStatus:error.aiStatus});
}

// THE SENTENCE SETTINGS' CONNECTION TESTS ANSWER WITH ("Test and connect"): Settings' own words for
// each cause, chosen on the server now. A refused key, an outage and a 5xx keep the sentences the
// browser used to build from the raw status; an out-of-credit and a busy service gain their own.
export function connectionTestError(error){
  const cause=causeOf(error);if(!cause)return error;
  const sentence=cause==='refused'?KEY_REFUSED
    :cause==='forbidden'?AI_FORBIDDEN
    :cause==='no-credit'?CONNECT_NO_CREDIT
    :cause==='unknown-model'?AI_UNKNOWN_MODEL
    :cause==='too-long'?AI_TOO_LONG
    :cause==='rejected'?AI_REQUEST_REJECTED
    :cause==='busy'?AI_REQUEST_LIMITED
    :cause==='stalled'?AI_STALLED
    :cause==='unusable'?AI_UNREADABLE
    :error.aiStatus===408||error.aiStatus>=500?AI_SERVICE_FAILED
    :CONNECT_UNREACHABLE;
  // The sentence is the last word: it carries no aiCause, so a later plainAIError leaves it as it is.
  return new Error(sentence,{cause:error});
}

// EVERY ROUTE THAT CALLS THE AI, for the server test that drives every outcome through every one
// of them: the AI-calling function names come from the dispatch owner itself (core/domains.mjs,
// published beside its branches), and this module keeps only the routes outside the generic
// /api/functions/ dispatch. Translation does not depend on the list (plainAIError is applied to
// every route's errors by construction); the list exists so a new AI route is included or the test
// fails: a function published without a fixture fails the test, and an AI route outside the
// generic dispatch is added to the list here, in the file that owns the wording.
const AI_ROUTES_OUTSIDE_FUNCTIONS=Object.freeze(['/api/browser-chat','/api/provider','/api/backup-ai']);
let aiFunctionNames=null;
export function publishAIFunctions(names){aiFunctionNames=Object.freeze([...names]);}
export function aiRoutes(){
  if(!aiFunctionNames)throw new Error('The AI-calling functions are not published (core/domains.mjs publishes them beside its dispatch)');
  return Object.freeze([...aiFunctionNames.map(name=>'/api/functions/'+name),...AI_ROUTES_OUTSIDE_FUNCTIONS]);
}
