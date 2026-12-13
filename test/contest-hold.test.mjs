// The background worker's contest hold, end to end: chrome.* is stubbed and GitHub is faked behind fetch.
// Covers: holding a running-contest AC, normal pushes, mixed import batches, the release alarm, retry on failure,
// GitHub requests skipping the browser cache, and an import GitHub keeps refusing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// ---- fake GitHub REST API behind fetch ----
const sha = (s) => createHash('sha1').update(s).digest('hex');
const trees = new Map();
const commits = new Map();
let head = null;
const log = [];
const saveTree = (m) => {
  const s = sha(JSON.stringify([...m].sort()));
  trees.set(s, m);
  return s;
};
const json = (status, body) =>
  new Response(body == null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const m = init.method || 'GET';
  const p = u.pathname.replace('/repos/me/dsa-solutions', '');
  const body = init.body ? JSON.parse(init.body) : null;
  if (u.host === 'kenkoooo.com') return json(200, {});
  if (p === '' && m === 'GET')
    return json(200, { default_branch: 'main', full_name: 'me/dsa-solutions', size: head ? 1 : 0 });
  if (p === '/git/ref/heads/main')
    return head ? json(200, { object: { sha: head } }) : json(409, { message: 'Git Repository is empty.' });
  if (p.startsWith('/contents/') && m === 'PUT') {
    const t = saveTree(
      new Map([[decodeURIComponent(p.slice(10)), Buffer.from(body.content, 'base64').toString()]]),
    );
    head = sha('init');
    commits.set(head, { tree: t });
    return json(201, {});
  }
  if (p.startsWith('/git/commits/') && m === 'GET')
    return json(200, { tree: { sha: commits.get(p.split('/').pop()).tree } });
  if (p.startsWith('/contents/') && m === 'GET') {
    const f = trees.get(commits.get(u.searchParams.get('ref')).tree).get(decodeURIComponent(p.slice(10)));
    return f == null ? json(404, { message: 'Not Found' }) : new Response(f, { status: 200 });
  }
  if (p === '/git/trees') {
    const t = new Map(trees.get(body.base_tree));
    for (const e of body.tree) e.sha === null ? t.delete(e.path) : t.set(e.path, e.content);
    return json(201, { sha: saveTree(t) });
  }
  if (p === '/git/commits' && m === 'POST') {
    const s = sha(body.message + body.tree);
    commits.set(s, { tree: body.tree });
    log.push(body.message.split('\n')[0]);
    return json(201, { sha: s, html_url: `https://github.com/me/dsa-solutions/commit/${s}` });
  }
  if (p === '/git/refs/heads/main') {
    head = body.sha;
    return json(200, {});
  }
  return json(500, { message: `unhandled ${m} ${p}` });
};

// ---- chrome stub ----
const data = { token: 'github_pat_test', repo: 'me/dsa-solutions' };
const alarms = {};
const listeners = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => {
        const keys = Array.isArray(k) ? k : [k];
        return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, structuredClone(data[x])]));
      },
      set: async (o) => Object.assign(data, structuredClone(o)),
    },
  },
  alarms: {
    create: async (n, o) => {
      alarms[n] = o.when;
    },
    clear: async (n) => {
      delete alarms[n];
    },
    onAlarm: { addListener: (f) => (listeners.alarm = f) },
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  runtime: {
    onMessage: { addListener: (f) => (listeners.msg = f) },
    onStartup: { addListener: (f) => (listeners.startup = f) },
    onInstalled: { addListener: (f) => (listeners.installed = f) },
    openOptionsPage: () => {},
  },
};
await import(new URL('../src/background.js', import.meta.url).href);
const send = (msg) => new Promise((res) => listeners.msg(msg, {}, res));
const settle = () => new Promise((r) => setTimeout(r, 50));

const sub = (id, extra = {}) => ({
  platform: 'codeforces',
  submissionId: id,
  problemId: `${id}A`,
  name: `P${id}`,
  url: `https://codeforces.com/problemset/problem/${id}/A`,
  difficulty: 800,
  tags: ['math'],
  language: 'GNU C++17',
  code: 'int main(){}',
  ...extra,
});
const inAnHour = Date.now() + 3600_000;

// 1) live AC from a running contest is held, not pushed
let r = await send({ type: 'sync', submission: sub('2291', { releaseAt: inAnHour }) });
assert.equal(r.status, 'held');
assert.equal(r.releaseAt, inAnHour);
assert.equal(data.held.length, 1);
assert.equal(alarms['cp-sync-release-held'], inAnHour);
assert.equal(log.length, 0, 'nothing committed');
assert.equal(data.history[0].status, 'held');
// same submission again does not duplicate
await send({ type: 'sync', submission: sub('2291', { releaseAt: inAnHour }) });
assert.equal(data.held.length, 1);

// 2) a normal AC still pushes right away
r = await send({ type: 'sync', submission: sub('4') });
assert.equal(r.status, 'pushed');
assert.deepEqual(log, ['Add Codeforces 4A - P4 (800)']);

// 3) import batch: one from a running contest, one old
r = await send({
  type: 'syncBatch',
  platform: 'codeforces',
  submissions: [sub('71', { solvedAt: 1.6e12 }), sub('2295', { releaseAt: inAnHour + 5000 })],
});
assert.equal(r.pushed, 1);
assert.equal(r.held, 1);
assert.equal(data.held.length, 2);
assert.equal(alarms['cp-sync-release-held'], inAnHour, 'alarm stays at the earliest release');

// 4) contest ends: the alarm pushes held solutions in one commit
data.held = data.held.map((h) => ({ ...h, releaseAt: Date.now() - 1000 }));
listeners.alarm({ name: 'cp-sync-release-held' });
await settle();
await settle();
assert.equal(log.at(-1), 'Add 2 solutions from contests that have ended');
assert.equal(data.held.length, 0);
assert.equal(alarms['cp-sync-release-held'], undefined, 'alarm cleared');
const files = [...trees.get(commits.get(head).tree).keys()];
assert.ok(
  files.includes('Solutions/Codeforces/2291A - P2291.cpp') &&
    files.includes('Solutions/Codeforces/2295A - P2295.cpp'),
);
assert.ok(data.syncedIds.includes('codeforces:2291'));

// 5) a release that fails (GitHub down) keeps them and retries in 15 min
await send({ type: 'sync', submission: sub('2296', { releaseAt: Date.now() + 1000 }) });
const realFetch = globalThis.fetch;
globalThis.fetch = async () => json(503, { message: 'down' });
data.held = data.held.map((h) => ({ ...h, releaseAt: Date.now() - 1 }));
listeners.alarm({ name: 'cp-sync-release-held' });
await settle();
await settle();
assert.equal(data.held.length, 1, 'kept');
assert.ok(alarms['cp-sync-release-held'] > Date.now() + 14 * 60_000, 'retry scheduled ~15 min later');
globalThis.fetch = realFetch;

// 6) every GitHub request skips the browser cache (GitHub allows 60 s), so the next commit always builds
//    on the branch as it is now, not on a cached old head ("Update is not a fast forward")
const cacheModes = [];
globalThis.fetch = async (url, init = {}) => {
  if (new URL(url).host === 'api.github.com') cacheModes.push(init.cache);
  return realFetch(url, init);
};
r = await send({ type: 'sync', submission: sub('72') });
assert.equal(r.status, 'pushed');
assert.ok(cacheModes.length && cacheModes.every((c) => c === 'no-store'), `cache modes: ${cacheModes}`);

// 7) an import GitHub keeps refusing says to run it again and marks nothing as done; the next run pushes it
globalThis.fetch = async (url, init = {}) =>
  init.method === 'PATCH' && new URL(url).pathname.endsWith('/git/refs/heads/main')
    ? json(422, { message: 'Update is not a fast forward' })
    : realFetch(url, init);
const batch73 = { type: 'syncBatch', platform: 'codeforces', submissions: [sub('73', { solvedAt: 1.6e12 })] };
r = await send(batch73);
assert.equal(r.ok, false);
assert.equal(r.error, 'Update is not a fast forward. Run the import again; it continues where it stopped.');
assert.equal(data.history[0].error, r.error);
assert.ok(!data.syncedIds.includes('codeforces:73'));
globalThis.fetch = realFetch;
r = await send(batch73);
assert.equal(r.pushed, 1, 'running the import again pushes it');
