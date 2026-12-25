// Calls the AI provider picked in settings. All of them are OpenAI-compatible.

import { extractJson, formatRevisionMarkdown } from '../../backend/markdown.js';
import { SYSTEM_PROMPT, buildPrompt } from '../../backend/prompt.js';

// Chrome can kill the service worker if a fetch takes over 30s
const TRY_MS = 28_000;
const TOTAL_MS = 55_000;
const MIN_TRY_MS = 8_000;

// maxTokens: max answer length, gapMs: pause between past problems (free plans with low limits)
// extra: provider specific fields, mostly to turn thinking off because it's slow
// plain: don't send max_tokens and temperature
export const PROVIDERS = {
  nvidia: {
    name: 'NVIDIA',
    url: 'https://integrate.api.nvidia.com/v1',
    keyUrl: 'https://build.nvidia.com',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    about: 'Free. The suggested model is the one CP Sync was tested with.',
    maxTokens: 16384,
    extra: (model) => ({
      seed: 42,
      ...(model.includes('nemotron-3.5-super-vl')
        ? { chat_template_kwargs: { enable_thinking: false } }
        : {}),
    }),
  },
  openrouter: {
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    about: 'One key for hundreds of models. Those ending in ":free" cost nothing (50 requests a day).',
    extra: () => ({ reasoning: { enabled: false } }),
  },
  tokenrouter: {
    name: 'TokenRouter',
    url: 'https://api.tokenrouter.com/v1',
    keyUrl: 'https://www.tokenrouter.com',
    model: 'deepseek/deepseek-v4.1-flash-1214-free',
    about: 'Has a free DeepSeek model, but its free capacity is limited and may end without notice.',
    extra: (model) => (model.includes('deepseek') ? { thinking: { type: 'disabled' } } : {}),
  },
  groq: {
    name: 'Groq',
    url: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    model: 'openai/gpt-oss-120b',
    about: 'Very fast, with a free plan that allows few requests a minute.',
    maxTokens: 4096, // free plan allows 8k tokens a minute
    gapMs: 25_000,
  },
  gemini: {
    name: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    model: 'gemini-3.8-flash',
    about:
      'Free for a few requests a day; on the free plan Google may use your code to improve its products.',
    gapMs: 13_000,
    extra: () => ({ reasoning_effort: 'low' }), // can't be turned off
  },
  deepseek: {
    name: 'DeepSeek',
    url: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    model: 'deepseek-flash',
    about: 'Paid, but cheap.',
    extra: () => ({ thinking: { type: 'disabled' } }),
  },
  openai: {
    name: 'OpenAI',
    url: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    model: 'gpt-6-luna',
    about: 'Paid: needs credit on an OpenAI API account, which is billed separately from ChatGPT.',
    plain: true, // newer models reject max_tokens and temperature
    extra: () => ({ reasoning_effort: 'low' }),
  },
  custom: {
    name: 'Other provider',
    url: '',
    model: '',
    about: 'Any provider with an OpenAI-compatible API. Its docs give the base URL, which often ends in /v1.',
  },
};

// Old setups have no provider saved. A local server moves to NVIDIA, an online one stays.
export function providerOf(settings) {
  const p = settings.aiProvider;
  if (p === 'server' || Object.hasOwn(PROVIDERS, p ?? '')) return p;
  const online = settings.aiUrl && !/^https?:\/\/127\.0\.0\.1(:|\/|$)/.test(settings.aiUrl);
  return settings.aiEnabled === true && online ? 'server' : 'nvidia';
}

// also accepts the full endpoint. http is only allowed for localhost
export function normalizeBaseUrl(input) {
  try {
    const u = new URL(String(input || '').trim());
    if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === '127.0.0.1')) return null;
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  } catch {
    return null;
  }
}

export function directConfig(provider, { key, model, baseUrl } = {}) {
  const p = PROVIDERS[provider];
  return {
    provider,
    name: p.name,
    url: provider === 'custom' ? normalizeBaseUrl(baseUrl) : p.url,
    key: String(key || '').trim(),
    model: String(model || '').trim() || p.model,
    maxTokens: p.maxTokens || 8192,
    extra: p.extra,
    plain: p.plain === true,
    gapMs: p.gapMs,
  };
}

// null if everything is filled in
export function missingSetup(ai, { needModel = true } = {}) {
  if (!ai.url) return "the provider's base URL is missing or not a valid https address";
  if (!ai.key && ai.provider !== 'custom') return `no ${ai.name} API key is set`;
  if (!/^[\x21-\x7e]*$/.test(ai.key)) return 'the API key contains spaces or unusual characters';
  if (needModel && !ai.model) return 'no AI model is chosen';
  return null;
}

// ai is null for the user's own server
export const AI_STORED = ['aiEnabled', 'aiProvider', 'aiKeys', 'aiModels', 'aiBaseUrl', 'aiUrl'];
export function savedAi(s) {
  const provider = providerOf(s);
  // older versions saved "off" by default, so it only counts once a provider is saved
  const on = s.aiEnabled !== false || !s.aiProvider;
  if (provider === 'server') return { on, provider, ai: null, missing: null };
  const ai = directConfig(provider, {
    key: s.aiKeys?.[provider],
    model: s.aiModels?.[provider],
    baseUrl: s.aiBaseUrl,
  });
  return { on, provider, ai, missing: missingSetup(ai) };
}

class AiError extends Error {
  constructor(message, { status, retry = false } = {}) {
    super(message);
    this.status = status;
    this.retry = retry;
  }
}

async function request(ai, path, { body, timeoutMs }) {
  let res;
  let text;
  try {
    res = await fetch(`${ai.url}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        ...(ai.key ? { Authorization: `Bearer ${ai.key}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError')
      throw new AiError(
        `${ai.name} took longer than ${Math.round(timeoutMs / 1000)} s; a smaller or faster model may help`,
        { status: 504 },
      );
    throw new AiError(`couldn't reach ${ai.name}; check your internet connection`);
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) throw httpError(ai, res.status, data);
  return data;
}

function httpError(ai, status, data) {
  const d = Array.isArray(data) ? data[0] : data; // Gemini returns a list
  const raw = [d?.error?.message, d?.error, d?.detail, d?.message].find((x) => typeof x === 'string') || '';
  // some providers repeat the key in the error
  const said = (ai.key.length >= 8 ? raw.replaceAll(ai.key, '(your key)') : raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  const because = said ? `: ${said.replace(/\.$/, '')}` : '';
  // NVIDIA returns 403 and Gemini 400 for a wrong key
  if (status === 401 || ([400, 403].includes(status) && /api key|authorization failed/i.test(said)))
    return new AiError(`${ai.name} refused the API key; check it in settings`, { status: 401 });
  // OpenAI also returns 429 when there's no credit left
  const codes = `${d?.error?.type} ${d?.error?.code}`;
  if (status === 402 || (status === 429 && /quota|credit_balance|spend_limit|usage_limit/.test(codes)))
    return new AiError(`${ai.name} says this account has no credit left or is over its limit${because}`, {
      status: 402,
    });
  if (status === 404 || status === 410)
    return new AiError(`${ai.name} doesn't offer the model "${ai.model}"; pick another in settings`, {
      status,
    });
  if (status === 429)
    return new AiError(`${ai.name}'s rate limit is reached; wait a while and try again${because}`, {
      status,
    });
  return new AiError(`${ai.name} answered HTTP ${status}${because}`, { status, retry: status >= 500 });
}

async function askOnce(ai, body, timeoutMs) {
  const data = await request(ai, '/chat/completions', { body, timeoutMs });
  const content = data?.choices?.[0]?.message?.content;
  const unreadable = new AiError(`${ai.model} gave an answer CP Sync couldn't read`, { retry: true });
  if (typeof content !== 'string' || !content.trim()) throw unreadable;
  let analysis;
  try {
    // reasoning models may start with a <think> block
    analysis = extractJson(content.replace(/^\s*<think>[\s\S]*?<\/think>/i, ''));
  } catch {
    throw unreadable;
  }
  if (!analysis?.userApproach?.timeComplexity) throw unreadable;
  return analysis;
}

// the next problem would fail with these too
export const STOP_STATUSES = [401, 402, 403, 404, 410, 429];

export async function askAi(problem, ai) {
  const missing = missingSetup(ai);
  if (missing) return { error: `${missing} (CP Sync settings, section 4)`, status: 401 };
  const basics = {
    model: ai.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildPrompt(problem) },
    ],
    stream: false,
  };
  let body = {
    ...basics,
    ...(ai.plain ? {} : { max_tokens: ai.maxTokens, temperature: 0.2, top_p: 0.95 }),
    ...ai.extra?.(ai.model),
  };
  const deadline = Date.now() + TOTAL_MS;
  let last;
  // one retry at most
  for (let tries = 0; tries < 2 && deadline - Date.now() >= MIN_TRY_MS; tries++) {
    try {
      const analysis = await askOnce(ai, body, Math.min(TRY_MS, deadline - Date.now()));
      return { markdown: `${formatRevisionMarkdown(problem, analysis).trim()}\n` };
    } catch (e) {
      last = e instanceof AiError ? e : new AiError(`${ai.name}: ${e?.message || e}`);
      // some models don't accept temperature, max_tokens etc.
      if ((last.status === 400 || last.status === 422) && body !== basics) body = basics;
      else if (last.retry)
        body = { ...body, seed: undefined }; // same seed = same answer
      else break;
    }
  }
  return { error: last.message, status: last.status };
}

export async function listModels(ai) {
  const missing = missingSetup(ai, { needModel: false });
  if (missing) return { ok: false, error: `Can't list models: ${missing}.` };
  try {
    const data = await request(ai, '/models', { timeoutMs: 15_000 });
    const ids = (Array.isArray(data?.data) ? data.data : [])
      .map((m) => String(m?.id || '').replace(/^models\//, ''))
      .filter(Boolean);
    if (!ids.length)
      return { ok: false, error: `${ai.name} didn't send a list of models. Type the name instead.` };
    return { ok: true, models: [...new Set(ids)].sort((a, b) => a.localeCompare(b)) };
  } catch (e) {
    const why = e.status === 404 ? `${ai.name} has no list of models at this address` : e.message;
    return { ok: false, error: `Can't list models: ${why}.` };
  }
}
