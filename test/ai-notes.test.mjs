// AI notes through the real background worker: chrome.* is stubbed, and both GitHub and the AI server
// are faked behind fetch. Covers the settings (off by default, CodeChef skipped, custom address and
// secret), visible reasons when notes are skipped, and no AI call for an identical resubmit.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// ---- fake GitHub REST API + fake AI server behind fetch ----
const sha = (s) => createHash('sha1').update(s).digest('hex');
const trees = new Map();
const commits = new Map();
let head = null;
const saveTree = (m) => {
  const s = sha(JSON.stringify([...m].sort()));
  trees.set(s, m);
  return s;
};
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const aiCalls = [];
let ai = (_req) => json(200, { success: true, markdown: '# AI notes\n' }); // swapped per scenario

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const m = init.method || 'GET';
  if (u.hostname === '127.0.0.1' || u.hostname === 'ai.example.com') {
    const req = { url: u.href, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
    if (u.pathname === '/api/analyze') aiCalls.push(req);
    return ai(req);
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

// ---- chrome stub ----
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

let n = 0;
const sub = (over = {}) => ({
  platform: 'codeforces',
  submissionId: String(++n),
  problemId: '4A',
  name: 'Watermelon',
  url: 'https://codeforces.com/problemset/problem/4/A',
  difficulty: 800,
  tags: ['math'],
  language: 'GNU C++17',
  code: 'int main(){}',
  ...over,
});

// 1) AI notes are off until turned on in settings
let r = await send({ type: 'sync', submission: sub() });
assert.equal(r.status, 'pushed');
assert.equal(r.aiNote, null);
assert.equal(aiCalls.length, 0);

// 2) turned on: the notes are written next to the solution, and the toast says so
data.aiEnabled = true;
r = await send({ type: 'sync', submission: sub({ code: 'int main(){ return 0; }' }) });
assert.equal(r.status, 'pushed');
assert.equal(r.aiNote, 'AI notes added.');
assert.equal(aiCalls.length, 1);
assert.equal(aiCalls[0].url, 'http://127.0.0.1:3000/api/analyze');
assert.equal(aiCalls[0].headers['X-CP-Sync-Client'], 'extension');
assert.equal(aiCalls[0].body.problemId, '4A');
assert.equal(files().get('Solutions/Codeforces/4A - Watermelon.cpp.md'), '# AI notes\n');
assert.equal(data.history[0].note, 'AI notes added.');

// 3) identical resubmit: no AI call and nothing to commit
r = await send({ type: 'sync', submission: sub({ code: 'int main(){ return 0; }' }) });
assert.equal(r.status, 'unchanged');
assert.equal(aiCalls.length, 1);

// 4) AI server not running: the solution still goes out, and the reason is shown
ai = () => Promise.reject(new TypeError('fetch failed'));
r = await send({ type: 'sync', submission: sub({ code: 'int main(){ return 1; }' }) });
assert.equal(r.status, 'pushed');
assert.match(
  r.aiNote,
  /^AI notes skipped: couldn't reach the AI server at http:\/\/127\.0\.0\.1:3000 \(start it with: cd backend && npm start\)\.$/,
);
assert.match(data.history[0].note, /^AI notes skipped/);

// 5) the server reports a problem (e.g. the free daily limit): its message is passed on
ai = () => json(429, { success: false, error: 'NVIDIA rate limit reached' });
r = await send({ type: 'sync', submission: sub({ code: 'int main(){ return 2; }' }) });
assert.equal(r.aiNote, 'AI notes skipped: the AI server said: NVIDIA rate limit reached.');

// 6) CodeChef is skipped unless allowed
ai = () => json(200, { success: true, markdown: '# CodeChef notes\n' });
const before = aiCalls.length;
const cc = {
  platform: 'codechef',
  problemId: 'FLOW001',
  name: 'Add Two Numbers',
  url: 'https://www.codechef.com/problems/FLOW001',
  difficulty: 400,
  language: 'C++',
};
r = await send({ type: 'sync', submission: sub(cc) });
assert.equal(r.status, 'pushed');
assert.equal(aiCalls.length, before, 'no AI call for CodeChef by default');
data.aiSkipCodechef = false;
r = await send({ type: 'sync', submission: sub({ ...cc, code: 'int main(){ return 3; }' }) });
assert.equal(r.aiNote, 'AI notes added.');
assert.equal(aiCalls.length, before + 1);

// 7) a server put online: its address and the secret are used
data.aiUrl = 'https://ai.example.com';
data.aiSecret = 'shh';
r = await send({ type: 'sync', submission: sub({ code: 'int main(){ return 4; }' }) });
assert.equal(aiCalls.at(-1).url, 'https://ai.example.com/api/analyze');
assert.equal(aiCalls.at(-1).headers['X-CP-Sync-Secret'], 'shh');

// 8) "Test AI server" in settings
ai = () => json(200, { ok: true, model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', hasApiKey: true });
assert.deepEqual(await send({ type: 'testAi', url: 'http://127.0.0.1:3000' }), {
  ok: true,
  model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
});
ai = () => json(200, { ok: true, model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', hasApiKey: false });
assert.match((await send({ type: 'testAi', url: 'http://127.0.0.1:3000' })).error, /no NVIDIA_API_KEY/);
ai = () => Promise.reject(new TypeError('fetch failed'));
assert.match(
  (await send({ type: 'testAi', url: 'http://127.0.0.1:3000' })).error,
  /^Couldn't reach the AI server/,
);
