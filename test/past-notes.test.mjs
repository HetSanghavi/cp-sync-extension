// "AI notes for past problems" through the real background worker: the backlog, reading code from
// GitHub, the daily budget, stopping on NVIDIA's rate limit, and saving notes in one commit.
// chrome.* is stubbed; GitHub and the AI server are faked behind fetch.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const sha = (s) => createHash('sha1').update(s).digest('hex');
const trees = new Map();
const commits = new Map();
let head = null;
const commitLog = [];
const saveTree = (m) => {
  const s = sha(JSON.stringify([...m].sort()));
  trees.set(s, m);
  return s;
};
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const aiCalls = [];
let ai = () => json(200, { success: true, markdown: '# AI notes\n', requestsUsed: 1 });

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const m = init.method || 'GET';
  if (u.hostname === '127.0.0.1') {
    aiCalls.push(JSON.parse(init.body));
    return ai();
  }
  if (u.host === 'kenkoooo.com') return json(200, {});
  const p = u.pathname.replace('/repos/me/dsa-solutions', '');
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === '' && m === 'GET')
    return json(200, { default_branch: 'main', full_name: 'me/dsa-solutions', size: 1 });
  if (p === '/git/ref/heads/main') return json(200, { object: { sha: head } });
  if (p.startsWith('/git/commits/') && m === 'GET')
    return json(200, { tree: { sha: commits.get(p.split('/').pop()).tree } });
  if (p.startsWith('/contents/') && m === 'GET') {
    const ref = u.searchParams.get('ref');
    const at = ref === 'main' ? head : ref; // a branch name or a commit
    const f = trees.get(commits.get(at).tree).get(decodeURIComponent(p.slice(10)));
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
    commitLog.push(body.message.split('\n')[0]);
    return json(201, { sha: s, html_url: `https://github.com/me/dsa-solutions/commit/${s}` });
  }
  if (p === '/git/refs/heads/main') {
    head = body.sha;
    return json(200, {});
  }
  return json(500, { message: `unhandled ${m} ${p}` });
};
head = sha('c0');
commits.set(head, { tree: saveTree(new Map([['README.md', '# hi\n']])) });
const files = () => trees.get(commits.get(head).tree);

const data = { token: 'github_pat_test', repo: 'me/dsa-solutions' };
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
  alarms: { create: async () => {}, clear: async () => {}, onAlarm: { addListener: () => {} } },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  runtime: {
    onMessage: { addListener: (f) => (listeners.msg = f) },
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
    openOptionsPage: () => {},
  },
};
await import(new URL('../src/background.js', import.meta.url).href);
const send = (msg) => new Promise((res) => listeners.msg(msg, {}, res));

// Some solutions already in the repo (pushed while AI notes were off).
const solve = (id, over = {}) =>
  send({
    type: 'syncBatch',
    platform: over.platform || 'codeforces',
    submissions: [
      {
        platform: 'codeforces',
        submissionId: `s${id}`,
        problemId: `${id}A`,
        name: `Problem ${id}`,
        url: `https://codeforces.com/problemset/problem/${id}/A`,
        difficulty: 800,
        tags: ['math'],
        language: 'GNU C++17',
        code: `int main(){ return ${id}; }\n`,
        solvedAt: Date.parse('2026-01-01') + id * 86400_000,
        ...over,
      },
    ],
  });
for (const id of [1, 2, 3]) await solve(id);
await solve(4, {
  platform: 'codechef',
  problemId: 'FLOW004',
  name: 'Add',
  url: 'https://www.codechef.com/problems/FLOW004',
  language: 'C++',
});

// 1) AI notes off: the page is told so
let b = await send({ type: 'notesBacklog' });
assert.equal(b.ok, true);
assert.equal(b.aiEnabled, false);

// 2) on: 3 solutions need notes (CodeChef skipped), newest first; the budget is shown
data.aiEnabled = true;
b = await send({ type: 'notesBacklog' });
assert.deepEqual(
  b.items.map((i) => i.id),
  ['3A', '2A', '1A'],
);
assert.equal(b.usedToday, 0);
assert.equal(b.dailyLimit, 50);
assert.equal(b.reserve, 10);

// 3) one solution: the original code is read from GitHub (without our header) and sent to the AI
let r = await send({ type: 'notesForPast', item: b.items[0] });
assert.equal(r.ok, true);
assert.equal(r.markdown, '# AI notes\n');
assert.equal(aiCalls.at(-1).code, 'int main(){ return 3; }\n');
assert.equal(aiCalls.at(-1).problemId, '3A');
assert.equal((await send({ type: 'notesBacklog' })).usedToday, 1);

// 4) saving: one commit adds the notes file and the link
const s = await send({
  type: 'saveNotes',
  notes: [{ key: b.items[0].key, ext: 'cpp', markdown: r.markdown }],
});
assert.equal(s.ok, true);
assert.equal(s.added, 1);
assert.equal(commitLog.at(-1), 'Add AI notes for 1 past problem');
assert.equal(files().get('Solutions/Codeforces/3A - Problem 3.cpp.md'), '# AI notes\n');
assert.equal((await send({ type: 'notesBacklog' })).items.length, 2);

// 5) NVIDIA's rate limit: the page is told to stop, and every model the server tried is counted
ai = () => json(429, { success: false, error: 'NVIDIA rate limit reached', requestsUsed: 1 });
r = await send({ type: 'notesForPast', item: b.items[1] });
assert.equal(r.ok, false);
assert.equal(r.stop, true);
assert.match(r.error, /NVIDIA rate limit reached/);
assert.equal((await send({ type: 'notesBacklog' })).usedToday, 2);

// 6) an ordinary failure doesn't stop the run
ai = () => json(502, { success: false, error: 'model failed', requestsUsed: 3 });
r = await send({ type: 'notesForPast', item: b.items[1] });
assert.equal(r.stop, false);
assert.equal((await send({ type: 'notesBacklog' })).usedToday, 5);

// 7) the daily budget: stops 10 short of the limit, without calling the AI
data.aiDailyLimit = 15; // reserve = 3, so past problems may use 12
data.aiUsage = { day: new Date().toISOString().slice(0, 10), count: 12 };
const callsBefore = aiCalls.length;
r = await send({ type: 'notesForPast', item: b.items[1] });
assert.equal(r.stop, true);
assert.equal(r.budget, true);
assert.match(r.error, /used up \(12 of 15; 3 are kept for new solutions\)/);
assert.equal(aiCalls.length, callsBefore);

// 8) yesterday's count doesn't carry over
data.aiUsage = { day: '2000-01-01', count: 999 };
assert.equal((await send({ type: 'notesBacklog' })).usedToday, 0);
