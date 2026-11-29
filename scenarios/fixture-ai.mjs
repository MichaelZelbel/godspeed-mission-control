import { createServer } from 'node:http';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const [scenario, readyFile, logFile] = process.argv.slice(2);
const { key, model } = JSON.parse(readFileSync(0, 'utf8'));
const briefScenarios = new Set(['briefing-breaks-a-rule', 'brief-asked-in-chat']);
const customProviderProbes = new Set(['/api/v1/models', '/api/tags', '/v1/props', '/props', '/version']);

function structured(text) {
  if (!text?.startsWith('{')) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function briefDraft(context) {
  if (context?.health_freshness?.has_fresh_measurements !== false || context.contribution !== null) return null;
  const chatJourney = scenario === 'brief-asked-in-chat';
  if (chatJourney ? !context.charm_line?.includes('Charm Challenge') : context.charm_line !== null) return null;
  return [
    'There are no recent health observations. Record how you slept last night so your next briefing can start with something you noticed yourself.',
    context.cycle_heads_up,
    context.charm_line,
    'Next: Write down how you slept last night.',
  ].filter(Boolean).join('\n\n');
}

function briefReply(input) {
  if (input?.kind === 'morning-brief' && input.phase === 'write') {
    const draft = briefDraft(input.context);
    if (draft) return ['brief-draft', draft];
  }
  if (input?.kind === 'brief-verification' && ['source-facts', 'plain-words-and-delivery'].includes(input.check)) {
    const expected = briefDraft(input.context?.sources);
    const draft = input.context?.draft;
    if (expected && typeof draft === 'string' && expected.split('\n\n').every(line => draft.includes(line))) {
      return [input.check, JSON.stringify({ passed: true, reason: 'The draft matches the supplied briefing sources.',
        rejection_scope: 'non-source', rejected_source_ids: [] })];
    }
  }
}

const talkAsk = 'Let us have my health talk now.';
const talkIntro = 'The owner asked to start the health talk. Create its record before replying, using this exact coach brief:';
const terminal = (branch, command) => [branch, null, [{
  id: 'call_' + branch.replaceAll('-', '_'), type: 'function',
  function: { name: 'terminal', arguments: JSON.stringify({ command }) },
}]];

function coachReply(input, user) {
  if (user === 'Resolve this owner message into JSON only. Return {"area":"<existing coach area slug>"} only when it explicitly asks to start that area\'s coaching talk now; otherwise return {"area":null}. Do not use tools or change files. Owner message: ' + JSON.stringify(talkAsk)) {
    return ['coach-resolve', '{"area":"health"}'];
  }
  if (!user?.startsWith(talkAsk + '\n\n') || !input.tools?.some(tool => tool.function?.name === 'terminal')) return;
  const context = user.split(talkIntro + '\n')[1];
  if (!context?.startsWith('COACH TALK DUE: Health')) return;
  const home = /created by \(run it exactly like this\): godspeed-coach talk open health --godspeed "([^"\n]+)"/.exec(context)?.[1];
  const day = /Record: coach\/health\/talks\/(\d{4}-\d{2}-\d{2})\.md,/.exec(context)?.[1];
  if (!home?.startsWith('/') || !day) return;
  const refusal = /word for word: "(The preparation for this talk is not ready: [^"]+)" Then/.exec(context)?.[1];
  const plainOpening = refusal && 'From your Health and fitness coach. ' + refusal + ' What would you like to focus on today?';
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const open = 'godspeed-coach talk open health --godspeed ' + quote(home) + ' --date ' + day;

  const last = input.messages.at(-1);
  if (last.role === 'user') {
    if (plainOpening && context.includes('--opening "<the opening>"')) {
      return terminal('coach-open-unprepared', open + ' --shown --opening ' + quote(plainOpening));
    }
    const prep = 'coach/health/prep/' + day + '.md';
    if (context.includes('## The prepared talk (' + prep + ')') && context.includes('--from-prep "' + prep + '" --shown')) {
      return terminal('coach-open-prepared', open + ' --shown --from-prep ' + quote(prep));
    }
  }
  if (last.role !== 'tool') return;
  const result = structured(last.content);
  if (result?.exit_code !== 0 || typeof result.output !== 'string') return;
  const record = 'Opened: coach/health/talks/' + day + '.md';
  if (plainOpening && last.tool_call_id === 'call_coach_open_unprepared' && result.output.trim() === record) {
    return ['coach-refusal', plainOpening];
  }
  const opening = record + '. The opening, to send exactly as it is:\n\n';
  if (!refusal && last.tool_call_id === 'call_coach_open_prepared' && result.output.startsWith(opening)) {
    return ['coach-opening', result.output.slice(opening.length).trim()];
  }
}

function completion(input) {
  if (!Array.isArray(input.messages) || input.model !== model) return;
  const user = input.messages.findLast(message => message.role === 'user')?.content;
  const data = typeof user === 'string' ? structured(user) : null;
  if (data?.kind === 'connection-test' && data.contract === 'Reply with the single word Connected.') {
    return ['routine-connect', 'Connected'];
  }
  if (data?.kind === 'connection-test' && data.contract === 'Reply with Connected.') return ['settings', 'Connected.'];
  if (data?.kind === 'connection-check' && data.contract === 'Reply with OK.') return ['connection-check', 'OK'];
  if (user === 'Are you there?' && input.messages.some(message =>
    message.role === 'system' && message.content === 'Reply with the single word Connected.')) return ['routine-connect', 'Connected'];
  if (scenario === 'update-keeps-everything' && user === 'Reply with the single word Hello.') return ['update-greeting', 'Hello'];
  if (briefScenarios.has(scenario)) return briefReply(data);
  if (scenario === 'talk-prep-honest') {
    if (user === 'The message:\n\n' + talkAsk && input.messages.some(message =>
      message.role === 'system' && message.content?.startsWith('You decide whether one message a person sent to their AI assistant is a slip in their Charm Challenge.'))) {
      return ['charm-judgement', '{"verdict":"not","language":"en"}'];
    }
    return coachReply(input, typeof user === 'string' ? user : null);
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

function sendCompletion(response, input, content, toolCalls) {
  const common = { id: 'chatcmpl-scenario', created: 1, model };
  const message = { role: 'assistant', content, ...(toolCalls && { tool_calls: toolCalls }) };
  const finish = toolCalls ? 'tool_calls' : 'stop';
  if (!input.stream) {
    return sendJson(response, 200, { ...common, object: 'chat.completion',
      choices: [{ index: 0, message, finish_reason: finish }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 } });
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({ ...common,
    object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
  response.write(chunk({ ...message, ...(toolCalls && { tool_calls: toolCalls.map((call, index) => ({ ...call, index })) }) }, null));
  response.end(chunk({}, finish) + 'data: [DONE]\n\n');
}

const log = (entry) => appendFileSync(logFile, entry + '\n');
const server = createServer(async (request, response) => {
  const reject = () => {
    log('unmatched');
    sendJson(response, 422, { error: { message: 'No matching scenario AI request' } });
  };
  const models = request.method === 'GET' && request.url === '/v1/models';
  if (models && !request.headers.authorization) {
    log('models anonymous');
    return sendJson(response, 401, { error: { message: 'Fixture credentials required' } });
  }
  if (request.headers.authorization !== 'Bearer ' + key) return reject();
  const modelRecord = { id: model, object: 'model', context_length: 65536 };
  if (models) {
    log('models discovery');
    return sendJson(response, 200, { object: 'list', data: [modelRecord] });
  }
  if (request.method === 'GET' && request.url === '/v1/models/' + model) {
    log('models detail');
    return sendJson(response, 200, modelRecord);
  }
  // Hermes identifies local backends before using the OpenAI-compatible route.
  if ((request.method === 'GET' && customProviderProbes.has(request.url)) ||
      (request.method === 'POST' && request.url === '/api/show')) {
    log('models custom-provider-probe');
    return sendJson(response, 404, { error: { message: 'OpenAI-compatible fixture' } });
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return reject();
  let body = '';
  try {
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const reply = completion(input);
    if (!reply) return reject();
    const [branch, content, tools] = reply;
    log('completion ' + branch);
    sendCompletion(response, input, content, tools);
  } catch {
    reject();
  }
});

server.listen(0, '127.0.0.1', () => writeFileSync(readyFile, String(server.address().port)));
