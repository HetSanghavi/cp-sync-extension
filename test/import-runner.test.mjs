// The shared import runner in src/content/common.js, with a tiny DOM shim and stubbed chrome.* APIs.
// Covers: batching, Stop, giving up on repeated failures, refusals (429/403), held solutions, and the messages shown.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const src = fs.readFileSync(new URL('../src/content/common.js', import.meta.url), 'utf8');

// --- tiny DOM shim: just what common.js's toast/panel touch ---
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.kids = [];
    this.style = {};
    this.ls = {};
    this.className = '';
    this._t = '';
    this.isConnected = true;
  }
  append(...c) {
    this.kids.push(...c);
  }
  appendChild(c) {
    this.kids.push(c);
    return c;
  }
  replaceChildren(...c) {
    this.kids = [];
    this.append(...c);
  }
  remove() {
    this.removed = true;
  }
  addEventListener(t, f) {
    (this.ls[t] ||= []).push(f);
  }
  click() {
    (this.ls.click || []).forEach((f) => f());
  }
  set textContent(v) {
    this._t = v;
    this.kids = [];
  }
  get textContent() {
    return this._t + this.kids.map((k) => k.text ?? k.textContent ?? '').join('');
  }
  attachShadow() {
    const r = new El('root');
    r.querySelector = () => (this.stack = new El('div'));
    return r;
  }
}
const body = new El('body');
globalThis.document = {
  createElement: (t) => new El(t),
  createTextNode: (t) => ({ text: t }),
  body,
  documentElement: body,
  cookie: '',
};
globalThis.window = globalThis;
window.addEventListener = () => {};
window.removeEventListener = () => {};
const panels = () => body.kids[0].stack.kids; // every toast/panel element

// --- chrome stub ---
let listener;
let handler;
globalThis.chrome = {
  storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
  runtime: {
    id: 'x',
    onMessage: { addListener: (f) => (listener = f) },
    sendMessage: async (m) => handler(m),
  },
};
new Function(src)();
const C = globalThis.CPSync;

const ask = (msg) => new Promise((res) => listener(msg, {}, res));
async function runOnce(importer, bgHandler) {
  handler = bgHandler;
  C.registerImporter('codeforces', importer);
  const before = panels?.length ? panels().length : 0;
  await ask({ type: 'cpsync:import' });
  for (let i = 0; i < 400 && (await ask({ type: 'cpsync:probe' })).running; i++)
    await new Promise((r) => setTimeout(r, 10));
  const p = panels().at(-1);
  return { cls: p.className, text: p.kids[0].kids[1].textContent };
}
const cands = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i + 1),
    problemId: `${i + 1}A`,
    language: 'GNU C++17',
    time: i,
  }));
const bgFor =
  (batches, { info = { ok: true, keys: [], repo: 'me/dsa-solutions' }, ids } = {}) =>
  async (m) => {
    if (m.type === 'importInfo') return info;
    if (m.type === 'planImport')
      return { ok: true, ids: ids ?? m.candidates.map((c) => c.id), problems: 0, alreadyThere: 0 };
    if (m.type === 'syncBatch') {
      batches.push(m.submissions.length);
      return { ok: true, pushed: m.submissions.length };
    }
  };
const sub = (c) => ({
  platform: 'codeforces',
  submissionId: c.id,
  problemId: c.problemId,
  name: 'x',
  url: 'u',
  code: 'int main(){}',
});

// A: 60 found, 3 unreadable -> batches of 25
{
  const batches = [];
  const r = await runOnce(
    {
      delay: 0,
      list: async () => cands(60),
      load: async (c) => (['5', '20', '40'].includes(c.id) ? null : sub(c)),
    },
    bgFor(batches),
  );
  assert.deepEqual(batches, [25, 25, 7]);
  assert.match(r.text, /^Done! Imported 57 Codeforces solutions\. 3 could not be read\. Open repo$/);
  assert.match(r.cls, /ok/);
}
// B: Stop pressed mid-way keeps what was read
{
  const batches = [];
  let n = 0;
  const r = await runOnce(
    {
      delay: 0,
      list: async () => cands(60),
      load: async (c) => {
        if (++n === 30) panels().at(-1).kids[0].kids[3].click();
        return sub(c);
      },
    },
    bgFor(batches),
  );
  assert.deepEqual(batches, [25, 5]);
  assert.match(r.text, /^Stopped\. Imported 30 Codeforces solutions\. Run it again to continue\./);
}
// C: 6 unreadable in a row -> stops with an error, earlier ones still pushed
{
  const batches = [];
  const r = await runOnce(
    { delay: 0, list: async () => cands(40), load: async (c) => (Number(c.id) > 10 ? null : sub(c)) },
    bgFor(batches),
  );
  assert.deepEqual(batches, [10]);
  assert.match(r.cls, /error/);
  assert.match(r.text, /rate limit.*\(10 imported before this happened\.\)/);
}
// D: extension not set up
{
  const r = await runOnce(
    { delay: 0, list: async () => cands(3), load: async (c) => sub(c) },
    bgFor([], { info: { ok: false, error: 'Not set up yet.' } }),
  );
  assert.match(r.cls, /error/);
  assert.match(r.text, /^Not set up yet\./);
}
// E: everything already in the repo
{
  const r = await runOnce(
    { delay: 0, list: async () => [], load: async () => null },
    bgFor([], {
      info: { ok: true, keys: ['codeforces:1A', 'codeforces:2B', 'leetcode:1'], repo: 'me/dsa-solutions' },
    }),
  );
  assert.match(r.text, /^Nothing new: all 2 of your solved Codeforces problems are already in the repo\./);
}
// F: a sign-in error from list() is shown as-is
{
  const r = await runOnce(
    {
      delay: 0,
      list: async () => {
        throw new Error('Sign in to Codeforces in this tab first.');
      },
      load: async () => null,
    },
    bgFor([]),
  );
  assert.match(r.text, /^Sign in to Codeforces in this tab first\./);
}
// G: the site starts refusing (429) -> stop at once, keep what was read, clear message
{
  const batches = [];
  let calls = 0;
  const refused = Object.assign(new Error('429 for /x'), { status: 429, refused: true });
  const r = await runOnce(
    {
      delay: 0,
      list: async () => cands(40),
      load: async (c) => {
        calls++;
        if (c.id === '4') throw refused;
        return sub(c);
      },
    },
    bgFor(batches),
  );
  assert.equal(calls, 4, 'no requests after the refusal');
  assert.deepEqual(batches, [3]);
  assert.match(r.cls, /error/);
  assert.match(
    r.text,
    /^Codeforces started refusing requests \(HTTP 429\), so the import stopped to keep your account safe\..*\(3 imported before this happened\.\)/,
  );
}
// H: some solutions are from contests still running -> reported as held
{
  const batches = [];
  const bg = async (m) => {
    if (m.type === 'syncBatch') {
      batches.push(m.submissions.map((s) => s.releaseAt));
      const held = m.submissions.filter((s) => s.releaseAt).length;
      return { ok: true, pushed: m.submissions.length - held, held };
    }
    return bgFor([])(m);
  };
  const r = await runOnce(
    {
      delay: 0,
      list: async () => cands(3).map((c, i) => ({ ...c, releaseAt: i === 2 ? Date.now() + 3600e3 : null })),
      load: async (c) => sub(c),
    },
    bg,
  );
  assert.equal(batches[0].filter(Boolean).length, 1, 'releaseAt passed through from list()');
  assert.match(
    r.text,
    /^Done! Imported 2 Codeforces solutions\. 1 more is from contests still running and will be pushed when they end\./,
  );
}
