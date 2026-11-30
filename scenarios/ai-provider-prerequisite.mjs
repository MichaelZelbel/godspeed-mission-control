import { appendFileSync } from 'node:fs';

const base = 'https://openrouter.ai/api/v1';
const responseLimit = 1024 * 1024;
const requestTimeout = 30_000;
const slug = '[a-z0-9][a-z0-9._-]*';
const freeModel = new RegExp(`^${slug}/${slug}:free$`);
const providerTag = new RegExp(`^${slug}(?:/${slug})*$`);

async function readJson(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    size += value.byteLength;
    if (size > responseLimit) {
      await reader.cancel();
      throw new Error('response too large');
    }
    chunks.push(value);
  }
}

async function request(path, options) {
  try {
    const response = await fetch(base + path, {
      ...options,
      redirect: 'manual',
      signal: AbortSignal.timeout(requestTimeout),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { status: response.status };
    }
    return { data: await readJson(response) };
  } catch {
    return {};
  }
}

function isZero(value) {
  return value === 0 || (typeof value === 'string' && /^0+(?:\.0+)?$/.test(value));
}

function hasZeroPricing({ pricing }) {
  return isZero(pricing?.prompt) && isZero(pricing?.completion)
    && Object.entries(pricing).every(([field, value]) => field === 'discount' || isZero(value));
}

function verifiedProvider(catalog, model) {
  if (catalog?.id !== model || !Array.isArray(catalog.endpoints)) return undefined;
  const endpoints = catalog.endpoints.filter((endpoint) => typeof endpoint?.tag === 'string'
    && providerTag.test(endpoint.tag));

  // OpenRouter expands an allowlisted provider slug to endpoints sharing that prefix.
  return endpoints.find(({ tag }) => endpoints
    .filter((endpoint) => endpoint.tag === tag || endpoint.tag.startsWith(tag + '/'))
    .every(hasZeroPricing))?.tag;
}

function httpStatus(result) {
  return result.status ? ` (HTTP ${result.status})` : '';
}

async function probe(env) {
  const {
    GODSPEED_SCENARIO_AI_URL: url,
    GODSPEED_SCENARIO_AI_KEY: key,
    GODSPEED_SCENARIO_AI_FREE_MODEL: model,
  } = env;
  if (!url?.trim() || !key?.trim() || !model?.trim()) return 'missing provider configuration';
  if (url !== base && url !== base + '/') return 'unsupported provider route';
  if (!freeModel.test(model)) return 'a concrete OpenRouter free model is required';

  const headers = { Authorization: `Bearer ${key}` };
  const account = await request('/key', { headers });
  if ([401, 403].includes(account.status)) return `key or account rejected${httpStatus(account)}`;
  const accountDetails = account.data?.data;
  if (account.data?.error || !accountDetails || typeof accountDetails !== 'object' || Array.isArray(accountDetails)) {
    return `key or account lookup failed${httpStatus(account)}`;
  }

  const catalog = await request(`/models/${model}/endpoints`);
  if (catalog.data?.error || !catalog.data?.data) return `free model lookup failed${httpStatus(catalog)}`;
  const provider = verifiedProvider(catalog.data.data, model);
  if (!provider) return 'no verified zero-cost endpoint for the free model';

  const completion = await request('/chat/completions', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'Reply with Hello.' }],
      max_tokens: 32,
      stream: false,
      provider: {
        only: [provider],
        allow_fallbacks: false,
        max_price: { prompt: 0, completion: 0, request: 0 },
      },
    }),
  });
  if (completion.status === 503) return `free route unavailable${httpStatus(completion)}`;
  const answer = completion.data;
  const choice = Array.isArray(answer?.choices) ? answer.choices[0] : undefined;
  if (answer?.error || answer?.model !== model || choice?.error || choice?.finish_reason !== 'stop'
      || choice?.message?.role !== 'assistant' || typeof choice.message.content !== 'string'
      || !choice.message.content.trim()
      || (answer.usage?.cost != null && !isZero(answer.usage.cost))) {
    return `free completion failed${httpStatus(completion)}`;
  }
}

const failure = await probe(process.env);
const line = failure
  ? `FAIL ai-provider-prerequisite: ${failure}`
  : 'PASS ai-provider-prerequisite: the designated free model returned a completion';
console.log(line);
try {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
} catch {
  process.stderr.write('Could not write the AI provider prerequisite summary.\n');
  process.exitCode = 1;
}
if (failure) process.exitCode = 1;
