// Service worker: receives accepted submissions from the content scripts and commits them to GitHub.

import { createGitHub, parseRepo } from './lib/github.js';
import { HOLD_ALARM, addHeld, nextRelease, splitDue } from './lib/hold.js';
import { planImport } from './lib/importplan.js';
import { PLATFORMS, prepareSubmission } from './lib/layout.js';
import {
  ConflictError,
  atcoderDifficulty,
  commitSubmission,
  commitSubmissions,
  readRepoState,
} from './lib/sync.js';

const MAX_HISTORY = 40;
const MAX_SYNCED = 600;
const MAX_FAILED = 30;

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
          { message },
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
    let result;
    for (let attempt = 0; ; attempt++) {
      try {
        result = await commitSubmission(gh, config.branch, sub);
        break;
      } catch (e) {
        if (e instanceof ConflictError && attempt < 3) continue;
        throw e;
      }
    }

    await store.set({ syncedIds: [key, ...syncedIds].slice(0, MAX_SYNCED) });
    await updateFailed((f) => f.filter((x) => submissionKey(x.submission) !== key));
    await addHistory({
      status: result.changed ? 'pushed' : 'unchanged',
      platform: raw.platform,
      title: label,
      url:
        result.commitUrl ||
        `https://github.com/${config.owner}/${config.repo}/blob/${result.branch}/${result.solutionPath.split('/').map(encodeURIComponent).join('/')}`,
    });
    return { ok: true, status: result.changed ? 'pushed' : 'unchanged', url: result.commitUrl };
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
    const error = friendlyError(e);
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
