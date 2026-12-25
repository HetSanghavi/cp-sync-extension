// Service worker: commits accepted submissions to GitHub.

import { AI_STORED, PROVIDERS, STOP_STATUSES, askAi, directConfig, listModels, savedAi } from './lib/ai.js';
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
// AI notes. The provider is called directly (src/lib/ai.js) unless "server" is selected.

// not localhost, it can resolve to IPv6 and the server only listens on IPv4
const AI_DEFAULT_URL = 'http://127.0.0.1:3000';
const AI_TIMEOUT_MS = 60_000; // server gives up after 55 s

async function aiSettings() {
  const s = await chrome.storage.local.get([...AI_STORED, 'aiSecret', 'aiSkipCodechef']);
  const { on, ai, missing } = savedAi(s);
  return {
    enabled: on,
    missing, // e.g. "no NVIDIA API key is set"
    skipCodechef: s.aiSkipCodechef !== false,
    ...(ai || serverConfig(s.aiUrl, s.aiSecret)),
  };
}

const serverConfig = (url, secret) => ({
  provider: 'server',
  url: String(url || AI_DEFAULT_URL).replace(/\/+$/, ''),
  secret: secret || '',
});

// no notes for imports (solvedAt), and CodeChef only if allowed
const aiWanted = (ai, sub) =>
  ai.enabled && !sub.solvedAt && !(ai.skipCodechef && sub.platform === 'codechef');

function aiHeaders(ai) {
  // see backend/guard.js
  return {
    'Content-Type': 'application/json',
    'X-CP-Sync-Client': 'extension',
    ...(ai.secret ? { 'X-CP-Sync-Secret': ai.secret } : {}),
  };
}

// returns { markdown }, { missing } or { error }
async function fetchAiNotes(sub, ai) {
  if (ai.missing) return { missing: ai.missing };
  const problem = {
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
  };
  if (ai.provider === 'server') return askServer(problem, ai);
  return askAi(problem, ai);
}

async function askServer(problem, ai) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch(`${ai.url}/api/analyze`, {
      method: 'POST',
      headers: aiHeaders(ai),
      body: JSON.stringify(problem),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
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

// sample for the "Test AI notes" button
const SAMPLE = {
  platform: 'codeforces',
  platformName: 'Codeforces',
  problemId: '4A',
  name: 'Watermelon',
  url: 'https://codeforces.com/problemset/problem/4/A',
  difficulty: 800,
  topics: ['Math'],
  language: 'C++17',
  ext: 'cpp',
  code: '#include <iostream>\nint main() {\n  int w;\n  std::cin >> w;\n  std::cout << (w > 2 && w % 2 == 0 ? "YES" : "NO");\n}\n',
};

async function testAi(msg) {
  if (!Object.hasOwn(PROVIDERS, msg.provider ?? '')) return testServer(msg);
  const ai = directConfig(msg.provider, msg);
  const startedAt = Date.now();
  const { markdown, error } = await askAi(SAMPLE, ai);
  if (!markdown) return { ok: false, error: `${error[0].toUpperCase()}${error.slice(1)}.` };
  return { ok: true, model: ai.model, seconds: (Date.now() - startedAt) / 1000 };
}

async function testServer({ url, secret }) {
  const ai = serverConfig(url, secret);
  try {
    const res = await fetch(`${ai.url}/health`, {
      headers: aiHeaders(ai),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (!data?.ok) throw new Error('unexpected answer');
    if (!data.hasApiKey) {
      return { ok: false, error: 'The AI server is running, but backend/.env has no API key.' };
    }
    return { ok: true, model: data.model };
  } catch {
    return {
      ok: false,
      error: `Couldn't reach the AI server at ${ai.url}. Start it with: cd backend && npm start`,
    };
  }
}

// text for the toast and popup, null = nothing to show
async function aiNoteText(outcome) {
  if (!outcome) return null;
  if (outcome.markdown) return 'AI notes added.';
  if (!outcome.missing) return `AI notes skipped: ${outcome.error}.`;
  // only mention the missing key once
  const { aiKeyAlerted } = await store.get('aiKeyAlerted');
  if (aiKeyAlerted) return null;
  await store.set({ aiKeyAlerted: true });
  return `AI notes skipped: ${outcome.missing}. Add it in CP Sync settings (section 4) to get notes; until then, your solutions are pushed without them.`;
}

// Past problems page (notes/notes.html). The code is read from the GitHub repo.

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
      aiMissing: ai.missing,
      skipCodechef: ai.skipCodechef,
      items: notesBacklog(db, { skipCodechef: ai.skipCodechef }),
      gapMs: ai.gapMs || null, // pause between requests
      repo: `${config.owner}/${config.repo}`,
    };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

// stop = tell the page not to continue
async function notesForPastMsg({ item }) {
  const config = await getConfig();
  if (!config) return { ok: false, stop: true, error: NOT_SET_UP };
  const ai = await aiSettings();
  if (!ai.enabled) return { ok: false, stop: true, error: 'AI notes are turned off in CP Sync settings.' };
  if (ai.missing) return { ok: false, stop: true, error: `${ai.missing} (CP Sync settings, section 4)` };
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
    // rate limit, bad key etc. would fail for the next one too
    return { ok: false, stop: STOP_STATUSES.includes(outcome.status), error: outcome.error };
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

// one sync at a time, otherwise two quick ACs race on the same branch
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

// Contest hold

async function scheduleRelease(held) {
  const next = nextRelease(held);
  if (next == null) return chrome.alarms.clear(HOLD_ALARM);
  // alarms need at least ~30s. If Chrome is closed, it fires on the next start
  return chrome.alarms.create(HOLD_ALARM, { when: Math.max(next, Date.now() + 60_000) });
}

async function holdBack(raws) {
  let { held = [] } = await store.get('held');
  for (const raw of raws) {
    prepareSubmission(raw); // throws if the submission is broken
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

// push everything whose contest has ended, in one commit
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
  // imported solutions don't get notes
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
    // re-read, something may have been held in the meantime
    const { held: latest = [] } = await store.get('held');
    const left = latest.filter((h) => !due.some((d) => d.key === h.key));
    await store.set({ held: left });
    for (const r of ready)
      await addHistory({
        status: 'pushed',
        platform: r.sub.platform,
        title: `${r.title} (contest ended)`,
        url: url || `https://github.com/${config.owner}/${config.repo}`,
        note: await aiNoteText(aiOutcomes.get(r.sub)),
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
    // only called when the code is new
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
    const aiNote = await aiNoteText(aiOutcome);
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

// Import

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
    // nothing was marked as synced, so running it again picks this up
    const error = `${friendlyError(e).replace(/\.?$/, '.')} Run the import again; it continues where it stopped.`;
    await addHistory({ status: 'error', platform, title: `Import of ${n} ${name} solutions`, error });
    return { ok: false, error };
  }
}

// kenkoooo.com can't be read from atcoder.jp (no CORS header), so it's done here
const KENKOOOO = 'https://kenkoooo.com/atcoder';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function atcoderHistory({ user }) {
  try {
    const res = await fetch(`${KENKOOOO}/resources/problems.json`);
    if (!res.ok) throw new Error(`AtCoder Problems answered ${res.status}`);
    const names = Object.fromEntries((await res.json()).map((p) => [p.id, p.name]));
    // contest times for the hold check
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
      await sleep(1100); // they ask for 1s between calls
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
  if (msg?.type === 'aiModels' && Object.hasOwn(PROVIDERS, msg.provider ?? '')) {
    listModels(directConfig(msg.provider, msg)).then(sendResponse);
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
