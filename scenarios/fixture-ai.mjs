import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

import { firstDayReply, isBriefVerification, researchPath, researchSource } from './fixture-first-day.mjs';

const [scenario, readyFile, logFile] = process.argv.slice(2);
const { key, model, tls } = JSON.parse(readFileSync(0, 'utf8'));
const dockerJourney = tls || scenario === 'plain-yes' || scenario === 'what-was-that' || scenario === 'first-day' || scenario === 'no-question-he-cannot-judge';
const briefScenarios = new Set(['briefing-breaks-a-rule', 'brief-asked-in-chat']);

function structured(text) {
  if (!text?.startsWith('{')) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// The brief's writer answers in the JSON shape of notebook/core/brief-shape.mjs (2.0.0-beta.44, ticket 14),
// and the program renders it: the lines the program owns (the Charm line) after the writer's, and the
// writer's own "Next:" line last. The checks are given that rendered draft and what it cites, never the
// writer's context, so the draft the writer's answer must become is kept here and the checks pass only it.
const BRIEF_HEALTH = 'There are no recent health observations. Record how you slept last night so your next briefing can start with something you noticed yourself.';
const BRIEF_NEXT = 'Next: Write down how you slept last night.';
let expectedBrief = null;

function briefDraft(context) {
  if (context?.health_freshness?.has_fresh_measurements !== false || context.contribution !== null) return null;
  const chatJourney = scenario === 'brief-asked-in-chat';
  if (chatJourney ? !context.charm_line?.includes('Charm Challenge') : context.charm_line !== null) return null;
  // These installs seed no cycle records. Accept only the scenario's own Charm line.
  if (context.cycle_heads_up != null || context.done_line != null || context.next_line != null) return null;
  if (context.charm_line !== null && !/^Charm Challenge: day [1-9]\d? of 21, [1-9]\d? days? to go\.$/.test(context.charm_line)) return null;
  expectedBrief = [BRIEF_HEALTH, context.charm_line, BRIEF_NEXT].filter(Boolean).join('\n');
  return JSON.stringify({ main: [], world: [], day: [{ text: BRIEF_HEALTH, cites: ['health'] }, { text: BRIEF_NEXT, cites: [] }], triage: [], more: 0 });
}

function briefReply(input) {
  if (input?.kind === 'morning-brief' && input.phase === 'write') {
    const draft = briefDraft(input.context);
    if (draft) return ['brief-draft', draft];
  }
  if (isBriefVerification(input) && expectedBrief !== null && input.context?.draft === expectedBrief) {
    return [input.check, JSON.stringify({ passed: true, reason: 'The draft is the one the writer was answered with.',
      rejection_scope: 'non-source', rejected_source_ids: [] })];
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

const backupSubject = 'The nightly backup of your notebook to GitHub stopped';
const refusedSignIn = 'At 03:00 GitHub refused the sign-in this computer uses for the backup';
const safeNotes = 'Your notes are safe on this computer; the copy on GitHub is from the day before';
const backupReport = 'The notebook backup to GitHub stopped because GitHub refused its sign-in at 03:00. Your notes are safe on this computer. The copy on GitHub is from the day before.';

function reportReply(data, user, context) {
  if (data?.kind === 'background-report' && data.handover?.about === backupSubject &&
      data.handover.facts?.includes(refusedSignIn) && data.handover.facts.includes(safeNotes)) {
    return ['report-write', JSON.stringify({ reports: [{ about: backupSubject, text: backupReport }] })];
  }
  if (user === 'what is this about?' && context.includes('[godspeed-reports]') &&
      context.includes(backupSubject) && context.includes(refusedSignIn) && context.includes(safeNotes)) {
    return ['report-answer', backupReport];
  }
}

function stepReply(user, context) {
  if (user === 'yes' && context.includes('[godspeed-step]')) {
    if (context.includes('the program has recorded it. Confirm in one plain sentence what happens now: The books are renewed')) {
      return ['step-books', 'The books are renewed.'];
    }
    if (context.includes('2 things wait for an answer') &&
        context.includes('Water the balcony plants this week') && context.includes('Cancel the renewal of your gym membership')) {
      return ['step-question', 'Did you mean watering the balcony plants or cancelling the gym membership?'];
    }
  }
  if (user === 'the plants one' && context.includes('[godspeed-step]') &&
      context.includes('the program has recorded it. Confirm in one plain sentence what happens now: The plants are watered')) {
    return ['step-plants', 'The plants are watered.'];
  }
  if (user === 'yes' && !context.includes('[godspeed-step]')) {
    return ['step-no-waiting', 'What would you like to do next?'];
  }
}

// no-question-he-cannot-judge: the owner's plain "approve" answers the one real yes that waits (the seven old
// programs). The program has recorded the answer before the model is asked; the model only says, in one plain
// sentence, what happens now. The question is plain "approve", the context the program's own answered-step note.
function approveReply(question, context) {
  if (question === 'approve' && context.includes('[godspeed-step]') &&
      context.includes('the program has recorded it. Confirm in one plain sentence what happens now: They are turned off')) {
    return ['step-approve', 'They are turned off.'];
  }
}

// day-becomes-facts: the nightly routine asks the model for the dated facts in the archived messages
// (notebook/core/memory-daily.mjs modelRequest: a JSON prompt with the messages, each with its id, its own
// day and its text). The stand-in answers the two sentences the scenario invents, each with its exact words
// as the quote, and nothing for any other message.
function factsReply(data) {
  if (!Array.isArray(data?.messages) || !Array.isArray(data.fixed_fact_names)) return;
  const facts = [];
  for (const message of data.messages) {
    if (typeof message?.text !== 'string' || typeof message.id !== 'string' || !message.day) continue;
    const move = /^I moved to ([A-Z][a-z]+) on \d{4}-\d{2}-\d{2}$/.exec(message.text);
    const doctor = /^my new doctor is (Dr\. [A-Z][a-z]+) as of \d{4}-\d{2}-\d{2}$/.exec(message.text);
    const found = move ? ['lives-in', move[1], 'one'] : doctor ? ['doctor', doctor[1], 'many'] : null;
    if (found) {
      facts.push({ subject: { kind: 'self' }, kind: found[0], value: found[1], date: message.day, one_or_many: found[2],
        confidence: 'certain', citation: { id: message.id, quote: message.text } });
    }
  }
  return ['facts-extraction', JSON.stringify({ people: [], things: [], facts, events: [] })];
}

// forget-a-chat: the nightly day log (notebook/core/day-log.mjs dayLogRequest: a JSON prompt with the day's exchanges).
// Every sentence of the person that begins "I decided" becomes one line, with its exact words as the quote.
function dayLogReply(data) {
  if (!data?.day || !data.response?.items || !Array.isArray(data.exchanges)) return;
  const items = data.exchanges.filter((e) => /^I decided /.test(e?.question ?? '')).map((e) => ({
    kind: 'decided', who: 'person', text: e.question.replace(/^I decided (that )?/, ''), cites: [{ id: e.id, quote: e.question }] }));
  return ['day-log', JSON.stringify({ items })];
}

function completion(input) {
  if (!Array.isArray(input.messages) || input.model !== model) return;
  const content = input.messages.findLast(message => message.role === 'user')?.content;
  const user = dockerJourney && Array.isArray(content) && content.every(part =>
    part.type === 'text' && typeof part.text === 'string')
    ? content.map(part => part.text).join('\n\n')
    : content;
  if (typeof user === 'string' && user && input.messages.length === 2 && !input.tools?.length &&
      input.messages[0].role === 'system' && typeof input.messages[0].content === 'string' &&
      input.messages[0].content.startsWith('You name chat sessions. Given the user\'s opening message,') &&
      input.messages[0].content.endsWith('Reply with JSON only: {"title": "..."}')) {
    return ['session-title', '{"title":"Scenario assistant session"}'];
  }
  const data = typeof user === 'string' ? structured(user) : null;
  if (data?.kind === 'connection-test' && data.contract === 'Reply with the single word Connected.') {
    return ['routine-connect', 'Connected'];
  }
  if (data?.kind === 'connection-test' && data.contract === 'Reply with Connected.') return ['settings', 'Connected.'];
  if (data?.kind === 'connection-check' && data.contract === 'Reply with OK.') return ['connection-check', 'OK'];
  if (user === 'Are you there?' && input.messages.some(message =>
    message.role === 'system' && message.content === 'Reply with the single word Connected.')) return ['routine-connect', 'Connected'];
  if (dockerJourney && typeof user === 'string') {
    const [question, ...blocks] = user.split('\n\n');
    const context = blocks.join('\n\n');
    if (tls && question === 'Reply with the single word: ready') return ['setup-ready', 'ready'];
    if (scenario === 'plain-yes') return stepReply(question, context);
    if (scenario === 'what-was-that') return reportReply(data, question, context);
    if (scenario === 'no-question-he-cannot-judge') return approveReply(question, context);
  }
  if (scenario === 'first-day') return firstDayReply(input, data, user);
  if (scenario === 'day-becomes-facts') return factsReply(data);
  if (scenario === 'forget-a-chat') return dayLogReply(data);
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
async function handle(request, response) {
  const route = tls ? request.url.replace(/^\/api(?=\/v1\/)/, '') : request.url;
  const reject = () => {
    log('unmatched');
    sendJson(response, 422, { error: { message: 'No matching scenario AI request' } });
  };
  const discoveryRead = request.method === 'GET' && !request.headers['transfer-encoding'] &&
    (request.headers['content-length'] === undefined || request.headers['content-length'] === '0');
  if (scenario === 'first-day' && discoveryRead && route === researchPath) {
    log('source emergency-kit');
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return response.end(researchSource);
  }
  // Hermes discovers public video models during Telegram setup and gateway startup.
  // These fixtures have no video model. Only the observed public catalog request is handled.
  if (dockerJourney && discoveryRead && route === '/v1/videos/models' && !request.headers.authorization) {
    log('models video catalog');
    return sendJson(response, 200, { object: 'list', data: [] });
  }
  // Native Hermes also reads the model list at LM Studio's catalog path.
  const nativeModels = discoveryRead && !tls && route === '/api/v1/models';
  const models = discoveryRead && route === '/v1/models';
  const accountKey = tls && discoveryRead && route === '/v1/key';
  if ((models || nativeModels || accountKey) && !request.headers.authorization) {
    log((models || nativeModels) ? 'models anonymous' : 'account anonymous');
    return sendJson(response, 401, { error: { message: 'Fixture credentials required' } });
  }
  if (request.headers.authorization !== 'Bearer ' + key) return reject();
  if (accountKey) {
    log('account key');
    return sendJson(response, 200, { data: { usage_daily: 0, limit: 100, limit_remaining: 100 } });
  }
  if (tls && discoveryRead && route === '/v1/credits') {
    log('account credits');
    return sendJson(response, 200, { data: { balance: 100 } });
  }
  const contextLength = 65536;
  if (nativeModels) {
    log('models discovery');
    return sendJson(response, 200, { models: [{ key: model, loaded_instances: [{ config: { context_length: contextLength } }] }] });
  }
  const modelRecord = { id: model, object: 'model', context_length: contextLength };
  if (models) {
    log('models discovery');
    return sendJson(response, 200, { object: 'list', data: [modelRecord] });
  }
  if (request.method !== 'POST' || route !== '/v1/chat/completions') return reject();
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
}

const server = tls
  ? createTlsServer({ key: readFileSync('key.pem'), cert: readFileSync('/tmp/scenario-ai-ca.pem') }, handle)
  : createServer(handle);
server.listen(tls ? 443 : 0, '127.0.0.1', () => writeFileSync(readyFile, String(server.address().port)));
