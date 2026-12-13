// Service worker: receives accepted submissions from the content scripts and commits them to GitHub.

import { createGitHub, parseRepo } from './lib/github.js';
import { HOLD_ALARM, addHeld, nextRelease, splitDue } from './lib/hold.js';
import { planImport } from './lib/importplan.js';
import { PLATFORMS, codeFromSolutionFile, prepareSubmission } from './lib/layout.js';
import {
  ConflictError,
  atcoderDifficulty,
  commitNotes,
  commitSubmission,
  commitSubmissions,
  notesBacklog,
  readRepoState,
} from './lib/sync.js';

const MAX_HISTORY = 40;
const MAX_SYNCED = 600;
const MAX_FAILED = 30;
// ---------- AI notes (optional; settings page section 4) ----------

// 127.0.0.1, not "localhost": the server listens on IPv4 only, and localhost can resolve to IPv6.
const AI_DEFAULT_URL = 'http://127.0.0.1:3000';
const AI_TIMEOUT_MS = 60_000; // the server gives up after 50 s

async function aiSettings() {
  const s = await chrome.storage.local.get([
    'aiEnabled',
    'aiUrl',
    'aiSecret',
    'aiSkipCodechef',
    'aiDailyLimit',
  ]);
  const limit = Number(s.aiDailyLimit);
  return {
    enabled: s.aiEnabled === true,
    url: String(s.aiUrl || AI_DEFAULT_URL).replace(/\/+$/, ''),
    secret: s.aiSecret || '',
    skipCodechef: s.aiSkipCodechef !== false,
    // Your own cap. NVIDIA's free tier limits requests per minute (about 40), not per day.
    dailyLimit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50,
  };
}

// ---------- daily AI budget ----------
// AI requests are counted per UTC day against the Daily AI limit setting. Notes for past problems stop a
// few short of the limit, so solutions you solve later that day still get notes.
const utcDay = () => new Date().toISOString().slice(0, 10);
const reserveFor = (limit) => Math.min(10, Math.floor(limit / 5));

async function aiUsedToday() {
  const { aiUsage } = await chrome.storage.local.get('aiUsage');
  return aiUsage?.day === utcDay() ? aiUsage.count : 0;
}

async function countAiRequests(n) {
  if (!n) return;
  const day = utcDay();
  const { aiUsage } = await chrome.storage.local.get('aiUsage');
  const count = (aiUsage?.day === day ? aiUsage.count : 0) + n;
  await chrome.storage.local.set({ aiUsage: { day, count } });
}

// When the budget resets: next midnight UTC.
const nextUtcMidnight = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

// Only new solutions get notes: not imported past ones (solvedAt), and not CodeChef unless allowed.
const aiWanted = (ai, sub) =>
  ai.enabled && !sub.solvedAt && !(ai.skipCodechef && sub.platform === 'codechef');

function aiHeaders(ai) {
  // The server refuses requests without X-CP-Sync-Client (web pages can't send it; see backend/guard.js).
  return {
    'Content-Type': 'application/json',
    'X-CP-Sync-Client': 'extension',
    ...(ai.secret ? { 'X-CP-Sync-Secret': ai.secret } : {}),
  };
}

// -> { markdown } on success, { error } with a reason the user can act on otherwise.
async function fetchAiNotes(sub, ai) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch(`${ai.url}/api/analyze`, {
      method: 'POST',
      headers: aiHeaders(ai),
      body: JSON.stringify({
        platform: sub.platform,
        platformName: PLATFORMS[sub.platform]?.name || sub.platform,
        problemId: sub.problemId,
        name: sub.name,
        url: sub.url,
        difficulty: sub.difficulty,
        topics: sub.topics,
        language: sub.language,
        ext: sub.ext,
        code: sub.code,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    // The server reports how many NVIDIA requests it used (it may try more than one model).
    await countAiRequests(
      Number.isFinite(Number(data?.requestsUsed)) ? Number(data.requestsUsed) : res.ok ? 1 : 0,
    );
    if (!res.ok) {
      return { error: `the AI server said: ${data?.error || `HTTP ${res.status}`}`, status: res.status };
    }
    const markdown = data?.success && typeof data.markdown === 'string' ? data.markdown.trim() : '';
    return markdown ? { markdown: `${markdown}\n` } : { error: 'the AI gave an empty answer' };
  } catch (err) {
    if (err?.name === 'AbortError') return { error: `the AI took longer than ${AI_TIMEOUT_MS / 1000} s` };
    return { error: `couldn't reach the AI server at ${ai.url} (start it with: cd backend && npm start)` };
  } finally {
    clearTimeout(timer);
  }
}

async function testAi({ url, secret }) {
  const ai = { url: String(url || AI_DEFAULT_URL).replace(/\/+$/, ''), secret: secret || '' };
  try {
    const res = await fetch(`${ai.url}/health`, {
      headers: aiHeaders(ai),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (!data?.ok) throw new Error('unexpected answer');
    if (!data.hasApiKey) {
      return { ok: false, error: 'The AI server is running, but backend/.env has no NVIDIA_API_KEY.' };
    }
    return { ok: true, model: data.model };
  } catch {
    return {
      ok: false,
      error: `Couldn't reach the AI server at ${ai.url}. Start it with: cd backend && npm start`,
    };
  }
}

// What happened with notes, for the toast and the popup. Null when the AI wasn't asked.
const aiNoteText = (outcome) =>
  !outcome ? null : outcome.markdown ? 'AI notes added.' : `AI notes skipped: ${outcome.error}.`;

// ---------- AI notes for past problems (notes/notes.html) ----------
// The page drives the run, one solution at a time, so it can show progress and be stopped; the code
// is read from your GitHub repo, so the coding sites are never contacted.

let defaultBranch = null;
async function branchOf(gh, config) {
  if (config.branch) return config.branch;
  defaultBranch ||= (await gh.getRepo()).default_branch || 'main';
  return defaultBranch;
}

async function notesBacklogMsg() {
  const config = await getConfig();
  if (!config) return { ok: false, error: NOT_SET_UP };
  const ai = await aiSettings();
  try {
    const { db } = await readRepoState(createGitHub(config), config.branch);
    return {
      ok: true,
      aiEnabled: ai.enabled,
      skipCodechef: ai.skipCodechef,
      items: notesBacklog(db, { skipCodechef: ai.skipCodechef }),
      usedToday: await aiUsedToday(),
      dailyLimit: ai.dailyLimit,
      reserve: reserveFor(ai.dailyLimit),
      resetsAt: nextUtcMidnight(),
      repo: `${config.owner}/${config.repo}`,
    };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

// One solution: read its code from GitHub and ask the AI. `stop` tells the page not to go on.
async function notesForPastMsg({ item }) {
  const config = await getConfig();
  if (!config) return { ok: false, stop: true, error: NOT_SET_UP };
  const ai = await aiSettings();
  if (!ai.enabled) return { ok: false, stop: true, error: 'AI notes are turned off in CP Sync settings.' };
  const used = await aiUsedToday();
  if (used >= ai.dailyLimit - reserveFor(ai.dailyLimit)) {
    return {
      ok: false,
      stop: true,
      budget: true,
      error: `Today's AI budget for past problems is used up (${used} of ${ai.dailyLimit}; ${reserveFor(ai.dailyLimit)} are kept for new solutions).`,
    };
  }
  try {
    const gh = createGitHub(config);
    const text = await gh.readFile(item.path, await branchOf(gh, config));
    if (text == null) return { ok: false, error: 'its solution file is no longer in the repo' };
    const outcome = await fetchAiNotes(
      {
        platform: item.platform,
        problemId: item.id,
        name: item.name,
        url: item.url,
        difficulty: item.difficulty,
        topics: item.topics,
        language: item.ext,
        ext: item.ext,
        code: codeFromSolutionFile(item, item.ext, text),
      },
      ai,
    );
    if (outcome.markdown) return { ok: true, markdown: outcome.markdown };
    // 429: NVIDIA's rate limit; 401/403: bad key. Going on would only fail again.
    return { ok: false, stop: [401, 403, 429].includes(outcome.status), error: outcome.error };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

async function saveNotesMsg({ notes }) {
  const config = await getConfig();
  if (!config) return { ok: false, error: NOT_SET_UP };
  try {
    const result = await withRetry(() => commitNotes(createGitHub(config), config.branch, notes || []));
    if (result.added) {
      await addHistory({
        status: 'pushed',
        title: `AI notes for ${result.added} past problem${result.added === 1 ? '' : 's'}`,
        url: result.commitUrl || `https://github.com/${config.owner}/${config.repo}`,
      });
    }
    return { ok: true, added: result.added, url: result.commitUrl };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

// Syncs run one at a time so two quick ACs never race each other on the same branch.
let chain = Promise.resolve();
function enqueue(task) {
  const run = chain.then(task, task);
  chain = run.catch(() => {});
  return run;
}

const store = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (obj) => chrome.storage.local.set(obj),
};

async function getConfig() {
  const { token, repo, branch } = await store.get(['token', 'repo', 'branch']);
  const parsed = parseRepo(repo);
  if (!token || !parsed) return null;
  return { token: token.trim(), ...parsed, branch: (branch || '').trim() };
}

function submissionKey(raw) {
  return `${raw.platform}:${raw.submissionId || `${raw.problemId}:${raw.code?.length}`}`;
}

async function addHistory(item) {
  const { history = [] } = await store.get('history');
  history.unshift({ time: Date.now(), ...item });
  await store.set({ history: history.slice(0, MAX_HISTORY) });
}

async function updateFailed(fn) {
  const { failed = [] } = await store.get('failed');
  const next = fn(failed).slice(0, MAX_FAILED);
  await store.set({ failed: next });
  await chrome.action.setBadgeBackgroundColor({ color: '#d1242f' });
  await chrome.action.setBadgeText({ text: next.length ? String(next.length) : '' });
}

function friendlyError(e) {
  switch (e?.status) {
    case 401:
      return 'GitHub rejected the token (expired or mistyped). Paste a new one in CP Sync settings.';
    case 403:
      return /rate limit/i.test(e.message)
        ? 'GitHub rate limit reached. It will work again in a few minutes; use Retry in the CP Sync popup.'
        : 'The token cannot write to this repo. Give it "Contents: Read and write" access to the repo.';
    case 404:
      return 'Repository not found. Check the owner/name in CP Sync settings, and that the token has access to it.';
    default:
      return e?.message || String(e);
  }
}

const labelOf = (raw) => `${PLATFORMS[raw.platform]?.name || raw.platform} ${raw.problemId} - ${raw.name}`;
const isHeldBack = (raw) => Number(raw.releaseAt) > Date.now();

// ---------- holding solutions until their contest ends ----------

async function scheduleRelease(held) {
  const next = nextRelease(held);
  if (next == null) return chrome.alarms.clear(HOLD_ALARM);
  // Alarms can't fire sooner than ~30s; if Chrome is closed then, it fires when Chrome starts.
  return chrome.alarms.create(HOLD_ALARM, { when: Math.max(next, Date.now() + 60_000) });
}

async function holdBack(raws) {
  let { held = [] } = await store.get('held');
  for (const raw of raws) {
    prepareSubmission(raw); // reject broken submissions now, not when the contest ends
    held = addHeld(held, {
      key: submissionKey(raw),
      submission: raw,
      releaseAt: Number(raw.releaseAt),
      title: labelOf(raw),
    });
  }
  await store.set({ held });
  await scheduleRelease(held);
}

// Pushes held solutions whose contest is over, in one commit.
async function releaseHeld() {
  const { held = [] } = await store.get('held');
  const { due, rest } = splitDue(held, Date.now() + 30_000);
  if (!due.length) return scheduleRelease(held);
  const config = await getConfig();
  if (!config) return chrome.alarms.create(HOLD_ALARM, { when: Date.now() + 3600_000 });

  const { syncedIds = [] } = await store.get('syncedIds');
  const ready = [];
  for (const h of due) {
    if (syncedIds.includes(h.key)) continue;
    try {
      const sub = prepareSubmission(h.submission);
      if (sub.platform === 'atcoder' && sub.difficulty == null)
        sub.difficulty = await atcoderDifficulty(sub.problemId);
      ready.push({ key: h.key, sub, title: h.title });
    } catch {}
  }
  const ai = await aiSettings();
  const aiOutcomes = new Map();
  // AI notes for live solutions held during a contest (made now, after it ended); imported ones get none.
  const notesFor = async (s) => {
    if (!aiWanted(ai, s)) return null;
    const outcome = await fetchAiNotes(s, ai);
    aiOutcomes.set(s, outcome);
    return outcome.markdown || null;
  };
  try {
    let url = null;
    if (ready.length) {
      const n = ready.length;
      const message = `Add ${n} solution${n === 1 ? '' : 's'} from contests that have ended\n\n${ready.map((r) => `- ${r.title}`).join('\n')}`;
      const result = await withRetry(() =>
        commitSubmissions(
          createGitHub(config),
          config.branch,
          ready.map((r) => r.sub),
          new Date(),
          { message, notesFor },
        ),
      );
      url = result.commitUrl || null;
      await store.set({ syncedIds: [...ready.map((r) => r.key), ...syncedIds].slice(0, MAX_SYNCED) });
    }
    // Re-read: a new solution may have been held while this commit was running.
    const { held: latest = [] } = await store.get('held');
    const left = latest.filter((h) => !due.some((d) => d.key === h.key));
    await store.set({ held: left });
    for (const r of ready)
      await addHistory({
        status: 'pushed',
        platform: r.sub.platform,
        title: `${r.title} (contest ended)`,
        url: url || `https://github.com/${config.owner}/${config.repo}`,
        note: aiNoteText(aiOutcomes.get(r.sub)),
      });
    await scheduleRelease(left);
  } catch (e) {
    await addHistory({
      status: 'error',
      title: `Pushing ${ready.length} held solution(s)`,
      error: `${friendlyError(e)} Trying again in 15 minutes.`,
    });
    await chrome.alarms.create(HOLD_ALARM, { when: Date.now() + 15 * 60_000 });
  }
}

async function syncOne(raw) {
  const key = submissionKey(raw);
  const { syncedIds = [] } = await store.get('syncedIds');
  if (syncedIds.includes(key)) return { ok: true, status: 'duplicate' };

  const label = labelOf(raw);
  if (isHeldBack(raw)) {
    try {
      await holdBack([raw]);
      await addHistory({
        status: 'held',
        platform: raw.platform,
        title: label,
        releaseAt: Number(raw.releaseAt),
      });
      return { ok: true, status: 'held', releaseAt: Number(raw.releaseAt) };
    } catch (e) {
      return { ok: false, error: friendlyError(e) };
    }
  }
  try {
    const config = await getConfig();
    if (!config)
      throw new Error('Not set up yet. Open CP Sync settings and add your GitHub token and repository.');

    const sub = prepareSubmission(raw);
    if (sub.platform === 'atcoder' && sub.difficulty == null)
      sub.difficulty = await atcoderDifficulty(sub.problemId);
    const gh = createGitHub(config);
    const ai = await aiSettings();
    let aiOutcome = null;
    // Called inside the commit only when this code is new (not for an identical resubmit).
    const notesFor = aiWanted(ai, sub)
      ? async (s) => {
          aiOutcome = await fetchAiNotes(s, ai);
          return aiOutcome.markdown || null;
        }
      : undefined;
    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await commitSubmission(gh, config.branch, sub, new Date(), { notesFor });
        break;
      } catch (e) {
        if (e instanceof ConflictError && attempt < 3) continue;
        throw e;
      }
    }

    await store.set({ syncedIds: [key, ...syncedIds].slice(0, MAX_SYNCED) });
    await updateFailed((f) => f.filter((x) => submissionKey(x.submission) !== key));
    const aiNote = aiNoteText(aiOutcome);
    await addHistory({
      status: result.changed ? 'pushed' : 'unchanged',
      platform: raw.platform,
      title: label,
      url:
        result.commitUrl ||
        `https://github.com/${config.owner}/${config.repo}/blob/${result.branch}/${result.solutionPath.split('/').map(encodeURIComponent).join('/')}`,
      note: aiNote,
    });
    return { ok: true, status: result.changed ? 'pushed' : 'unchanged', url: result.commitUrl, aiNote };
  } catch (e) {
    const error = friendlyError(e);
    await updateFailed((f) => [
      { submission: raw, error, time: Date.now() },
      ...f.filter((x) => submissionKey(x.submission) !== key),
    ]);
    await addHistory({ status: 'error', platform: raw.platform, title: label, error });
    return { ok: false, error };
  }
}

// ---------- importing past submissions ----------

const NOT_SET_UP = 'Not set up yet. Open CP Sync settings and add your GitHub token and repository.';

async function withRetry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ConflictError && attempt < 3) continue;
      throw e;
    }
  }
}

// Which problems are already in the repo, so importers can skip them early.
async function importInfo() {
  const config = await getConfig();
  if (!config) return { ok: false, error: NOT_SET_UP };
  try {
    const { db } = await readRepoState(createGitHub(config), config.branch);
    return { ok: true, keys: Object.keys(db.problems), repo: `${config.owner}/${config.repo}` };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

async function planImportMsg({ platform, candidates }) {
  const config = await getConfig();
  if (!config) return { ok: false, error: NOT_SET_UP };
  try {
    const { db } = await readRepoState(createGitHub(config), config.branch);
    const { syncedIds = [] } = await store.get('syncedIds');
    return { ok: true, ...planImport(db, platform, candidates || [], new Set(syncedIds)) };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

async function syncBatch({ platform, submissions }) {
  const config = await getConfig();
  if (!config) return { ok: false, error: NOT_SET_UP };
  const { syncedIds = [] } = await store.get('syncedIds');
  const ready = [];
  const later = [];
  let invalid = 0;
  for (const raw of submissions || []) {
    const key = submissionKey(raw);
    if (syncedIds.includes(key)) continue;
    try {
      if (isHeldBack(raw)) {
        prepareSubmission(raw);
        later.push(raw);
        continue;
      }
      const sub = prepareSubmission(raw);
      if (sub.platform === 'atcoder' && sub.difficulty == null)
        sub.difficulty = await atcoderDifficulty(sub.problemId);
      ready.push({ key, sub });
    } catch {
      invalid++;
    }
  }
  if (later.length) {
    await holdBack(later);
    await addHistory({
      status: 'held',
      platform,
      title: `${later.length} imported ${PLATFORMS[platform]?.name || platform} solution${later.length === 1 ? '' : 's'} from contests still running`,
      releaseAt: Math.min(...later.map((r) => Number(r.releaseAt))),
    });
  }
  if (!ready.length) return { ok: true, pushed: 0, held: later.length, invalid };

  const name = PLATFORMS[platform]?.name || platform;
  const n = ready.length;
  const message = `Import ${n} past ${name} solution${n === 1 ? '' : 's'}\n\n${ready
    .map(({ sub }) => `- ${sub.problemId} - ${sub.name}`)
    .join('\n')}`;
  try {
    const gh = createGitHub(config);
    const result = await withRetry(() =>
      commitSubmissions(
        gh,
        config.branch,
        ready.map((r) => r.sub),
        new Date(),
        { message },
      ),
    );
    const { syncedIds: latest = [] } = await store.get('syncedIds');
    await store.set({ syncedIds: [...ready.map((r) => r.key), ...latest].slice(0, MAX_SYNCED) });
    await addHistory({
      status: result.changed ? 'pushed' : 'unchanged',
      platform,
      title: `Imported ${n} past ${name} solution${n === 1 ? '' : 's'}`,
      url: result.commitUrl || `https://github.com/${config.owner}/${config.repo}`,
    });
    return { ok: true, pushed: n, held: later.length, invalid, url: result.commitUrl };
  } catch (e) {
    // Nothing from this batch was marked as done, so running the import again picks it up.
    const error = `${friendlyError(e).replace(/\.?$/, '.')} Run the import again; it continues where it stopped.`;
    await addHistory({ status: 'error', platform, title: `Import of ${n} ${name} solutions`, error });
    return { ok: false, error };
  }
}

// AtCoder Problems' problems.json can't be read from atcoder.jp (no CORS header), but the extension
// itself has permission for kenkoooo.com, so the AtCoder submission list is fetched here.
const KENKOOOO = 'https://kenkoooo.com/atcoder';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function atcoderHistory({ user }) {
  try {
    const res = await fetch(`${KENKOOOO}/resources/problems.json`);
    if (!res.ok) throw new Error(`AtCoder Problems answered ${res.status}`);
    const names = Object.fromEntries((await res.json()).map((p) => [p.id, p.name]));
    // Contest times, so solutions from contests still running are held back.
    const contests = {};
    try {
      const cr = await fetch(`${KENKOOOO}/resources/contests.json`);
      if (cr.ok) for (const c of await cr.json()) contests[c.id] = c;
    } catch {}
    await sleep(1100);
    const submissions = [];
    for (let from = 0, pages = 0; pages < 400; pages++) {
      const r = await fetch(
        `${KENKOOOO}/atcoder-api/v3/user/submissions?user=${encodeURIComponent(user)}&from_second=${from}`,
      );
      if (!r.ok) throw new Error(`AtCoder Problems answered ${r.status}`);
      const page = await r.json();
      for (const s of page) {
        if (s.result !== 'AC') continue;
        const c = contests[s.contest_id];
        submissions.push({
          id: s.id,
          problemId: s.problem_id,
          language: s.language,
          time: s.epoch_second * 1000,
          contest: s.contest_id,
          name: names[s.problem_id] || null,
          contestStart: c ? c.start_epoch_second * 1000 : null,
          contestEnd: c ? (c.start_epoch_second + c.duration_second) * 1000 : null,
        });
      }
      if (page.length < 500) break;
      from = page[page.length - 1].epoch_second + 1;
      await sleep(1100); // AtCoder Problems asks for at least 1s between calls
    }
    return { ok: true, submissions };
  } catch (e) {
    return { ok: false, error: `Could not read your AtCoder history: ${e.message}` };
  }
}

async function testConnection({ token, repo }) {
  const parsed = parseRepo(repo);
  if (!parsed) return { ok: false, error: 'Repository should look like "username/repo-name".' };
  if (!token) return { ok: false, error: 'Paste a GitHub token first.' };
  try {
    const gh = createGitHub({ token: token.trim(), ...parsed });
    const info = await gh.getRepo();
    return {
      ok: true,
      fullName: info.full_name,
      private: info.private,
      defaultBranch: info.default_branch,
      empty: info.size === 0,
      url: info.html_url,
    };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'sync' && msg.submission) {
    enqueue(() => syncOne(msg.submission)).then(sendResponse);
    return true;
  }
  if (msg?.type === 'retryFailed') {
    (async () => {
      const { failed = [] } = await store.get('failed');
      const results = await Promise.all(failed.map((f) => enqueue(() => syncOne(f.submission))));
      sendResponse({ ok: true, retried: results.length, succeeded: results.filter((r) => r.ok).length });
    })();
    return true;
  }
  if (msg?.type === 'clearFailed') {
    updateFailed(() => []).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === 'testConnection') {
    testConnection(msg).then(sendResponse);
    return true;
  }
  if (msg?.type === 'notesBacklog') {
    notesBacklogMsg().then(sendResponse);
    return true;
  }
  if (msg?.type === 'notesForPast') {
    notesForPastMsg(msg).then(sendResponse);
    return true;
  }
  if (msg?.type === 'saveNotes') {
    enqueue(() => saveNotesMsg(msg)).then(sendResponse);
    return true;
  }
  if (msg?.type === 'testAi') {
    testAi(msg).then(sendResponse);
    return true;
  }
  if (msg?.type === 'importInfo') {
    importInfo().then(sendResponse);
    return true;
  }
  if (msg?.type === 'planImport') {
    planImportMsg(msg).then(sendResponse);
    return true;
  }
  if (msg?.type === 'atcoderHistory') {
    atcoderHistory(msg).then(sendResponse);
    return true;
  }
  if (msg?.type === 'syncBatch') {
    enqueue(() => syncBatch(msg)).then(sendResponse);
    return true;
  }
  return false;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HOLD_ALARM) enqueue(releaseHeld);
});
chrome.runtime.onStartup.addListener(() => enqueue(releaseHeld));

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { failed = [] } = await store.get('failed');
  await chrome.action.setBadgeText({ text: failed.length ? String(failed.length) : '' });
  enqueue(releaseHeld);
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
