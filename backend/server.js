import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { checkAccess, isExtensionOrigin } from './guard.js';
import { extractJson, formatRevisionMarkdown } from './markdown.js';
import { SYSTEM_PROMPT, buildPrompt } from './prompt.js';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
// Only reachable from this computer, not from other devices on the same Wi-Fi.
const HOST = process.env.HOST || '127.0.0.1';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_MODEL = process.env.OPENROUTER_MODEL || 'openrouter/free';
// Backup models, tried if the first one fails. None by default: "openrouter/free" already picks a
// working free model, and named free models come and go.
const FALLBACK_MODELS = String(process.env.OPENROUTER_FALLBACK_MODELS || '')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

// The extension waits up to 60 s for notes, so everything here must be done within 50 s.
const TOTAL_BUDGET_MS = 50_000;
const PER_MODEL_MS = 45_000;

// CORS headers go only to the extension, so no web page can read answers or send the custom headers
// below. The guard then refuses anything that isn't the extension (see guard.js).
app.use(
  '/api',
  cors({
    origin: (origin, done) => done(null, isExtensionOrigin(origin)),
    allowedHeaders: ['Content-Type', 'X-CP-Sync-Client', 'X-CP-Sync-Secret'],
  }),
);
app.use('/api', (req, res, next) => {
  const denied = checkAccess({
    origin: req.get('origin'),
    client: req.get('x-cp-sync-client'),
    secret: req.get('x-cp-sync-secret'),
  });
  if (denied) return res.status(denied.status).json({ success: false, error: denied.error });
  next();
});
app.use(express.json({ limit: '1mb' }));

async function callOpenRouter(model, prompt, apiKey, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let text;
  try {
    res = await fetch(OPENROUTER_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'http://127.0.0.1:3000',
        'X-Title': 'CP Sync AI Revision',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt },
        ],
      }),
    });
    text = await res.text();
  } catch (e) {
    if (e?.name !== 'AbortError') throw e;
    const err = new Error(`${model} took longer than ${Math.round(timeoutMs / 1000)} s`);
    err.status = 504;
    throw err;
  } finally {
    clearTimeout(timer);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `OpenRouter HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenRouter returned an empty response');
  return content;
}

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    model: DEFAULT_MODEL,
    hasApiKey: Boolean(process.env.OPENROUTER_API_KEY),
  });
});

app.post('/api/analyze', async (req, res) => {
  const apiKey = (process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      success: false,
      requestsUsed: 0,
      error: 'OPENROUTER_API_KEY is missing in backend/.env',
    });
  }

  const problem = req.body || {};
  if (!problem.code || !problem.name || !problem.problemId) {
    return res.status(400).json({
      success: false,
      requestsUsed: 0,
      error: 'Missing required fields: problemId, name, and code are required.',
    });
  }

  const prompt = buildPrompt(problem);
  const modelsToTry = [...new Set([DEFAULT_MODEL, ...FALLBACK_MODELS])];
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  console.log(`[AI] Analyzing ${problem.platformName || problem.platform} ${problem.problemId} - ${problem.name}...`);

  let lastErr = null;
  // Every model tried counts against OpenRouter's daily limit; the extension keeps a tally.
  let requestsUsed = 0;
  for (const model of modelsToTry) {
    const left = deadline - Date.now();
    if (left < 5000) break; // not enough time for another model to answer
    try {
      requestsUsed++;
      const rawContent = await callOpenRouter(model, prompt, apiKey, Math.min(PER_MODEL_MS, left));
      const analysis = extractJson(rawContent);
      const markdown = formatRevisionMarkdown(problem, analysis);
      console.log(`[AI] Done (${model}, isOptimal=${Boolean(analysis.isOptimal)})`);
      return res.json({
        success: true,
        modelUsed: model,
        isOptimal: Boolean(analysis.isOptimal),
        requestsUsed,
        markdown,
      });
    } catch (err) {
      lastErr = err;
      console.warn(`[AI] Model ${model} failed:`, err?.message || err);
      // Bad key: other models won't help. Rate limit: all free models share one daily quota, and
      // failed attempts count against it, so trying more models would only use it up faster.
      if ([401, 403, 429].includes(err.status)) break;
    }
  }

  const status = [401, 403, 429, 504].includes(lastErr?.status) ? lastErr.status : 502;
  const error =
    status === 429
      ? 'OpenRouter limit reached (free models: 20 a minute, 50 a day, or 1,000 a day after buying $10 of credit). Try again later.'
      : lastErr?.message || 'AI analysis failed';
  return res.status(status).json({ success: false, requestsUsed, error });
});

if (!process.env.VERCEL) {
  app.listen(PORT, HOST, () => {
    console.log(`CP Sync AI backend listening on http://${HOST}:${PORT} (model: ${DEFAULT_MODEL})`);
  });
}

export default app;
