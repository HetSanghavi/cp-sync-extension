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
const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_MODEL = process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const ENABLE_THINKING = process.env.NVIDIA_ENABLE_THINKING === 'true';
// Optional comma-separated backup models, tried if the primary model fails.
const FALLBACK_MODELS = String(process.env.NVIDIA_FALLBACK_MODELS || '')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);

// The extension waits up to 60 s for notes, so everything here must be done within 55 s.
// Each attempt gets at most 30 s so a fast fallback still has ~25 s to finish.
const TOTAL_BUDGET_MS = 55_000;
const PER_MODEL_MS = 30_000;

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

async function callNvidia(model, prompt, apiKey, timeoutMs, thinking) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let text;
  try {
    res = await fetch(NVIDIA_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt },
        ],
        max_tokens: 16384,
        temperature: 0.2,
        top_p: 0.95,
        seed: 42,
        stream: false,
        ...(model.includes('nemotron-3.5-super-vl')
          ? { chat_template_kwargs: { enable_thinking: thinking } }
          : {}),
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
    const err = new Error(data?.error?.message || data?.detail || `NVIDIA API HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('NVIDIA API returned an empty response');
  return content;
}

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    model: DEFAULT_MODEL,
    hasApiKey: Boolean(process.env.NVIDIA_API_KEY),
  });
});

app.post('/api/analyze', async (req, res) => {
  const apiKey = (process.env.NVIDIA_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      success: false,
      requestsUsed: 0,
      error: 'NVIDIA_API_KEY is missing in backend/.env',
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
  const attempts = [{ model: DEFAULT_MODEL, thinking: ENABLE_THINKING }];
  if (ENABLE_THINKING && DEFAULT_MODEL.includes('nemotron-3.5-super-vl')) {
    attempts.push({ model: DEFAULT_MODEL, thinking: false });
  }
  for (const fb of FALLBACK_MODELS) {
    if (fb !== DEFAULT_MODEL) attempts.push({ model: fb, thinking: false });
  }
  const deadline = Date.now() + TOTAL_BUDGET_MS;
  console.log(`[AI] Analyzing ${problem.platformName || problem.platform} ${problem.problemId} - ${problem.name}...`);

  let lastErr = null;
  // Every model tried counts as one request; the extension keeps a daily tally.
  let requestsUsed = 0;
  for (const { model, thinking } of attempts) {
    const left = deadline - Date.now();
    if (left < 5000) break; // not enough time for another attempt to answer
    try {
      requestsUsed++;
      const rawContent = await callNvidia(model, prompt, apiKey, Math.min(PER_MODEL_MS, left), thinking);
      const analysis = extractJson(rawContent);
      const markdown = formatRevisionMarkdown(problem, analysis);
      console.log(`[AI] Done (${model}, thinking=${thinking}, isOptimal=${Boolean(analysis.isOptimal)})`);
      return res.json({
        success: true,
        modelUsed: model,
        isOptimal: Boolean(analysis.isOptimal),
        requestsUsed,
        markdown,
      });
    } catch (err) {
      lastErr = err;
      console.warn(`[AI] Model ${model} (thinking=${thinking}) failed:`, err?.message || err);
      if ([401, 403, 429].includes(err.status)) break;
    }
  }

  const status = [401, 403, 429, 504].includes(lastErr?.status) ? lastErr.status : 502;
  const error =
    status === 429
      ? 'NVIDIA NIM rate limit reached. Wait a moment and try again.'
      : lastErr?.message || 'AI analysis failed';
  return res.status(status).json({ success: false, requestsUsed, error });
});

if (!process.env.VERCEL) {
  app.listen(PORT, HOST, () => {
    console.log(`CP Sync AI backend listening on http://${HOST}:${PORT} (model: ${DEFAULT_MODEL})`);
  });
}

export default app;
