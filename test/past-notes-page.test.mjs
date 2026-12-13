// The "AI notes for past problems" page (notes/notes.js): saving every 5 notes, stopping when the
// background says so, giving up after 3 failures in a row, and the Stop button. A tiny DOM shim and
// a stubbed chrome.runtime stand in for the browser; waits are skipped.
import fs from 'node:fs';
import assert from 'node:assert/strict';

const src = fs.readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');

// Skip the page's pauses between requests.
const realSetTimeout = setTimeout;
globalThis.setTimeout = (fn) => realSetTimeout(fn, 0);

function makePage() {
  const els = {};
  const el = (id) =>
    (els[id] ||= {
      id,
      textContent: '',
      className: '',
      disabled: false,
      hidden: false,
      style: {},
      items: [],
      ls: {},
      prepend(child) {
        this.items.unshift(child);
      },
      replaceChildren() {
        this.items = [];
      },
      addEventListener(type, fn) {
        this.ls[type] = fn;
      },
      click() {
        this.ls.click?.({ preventDefault() {} });
      },
    });
  globalThis.document = { getElementById: el, createElement: () => ({ textContent: '', className: '' }) };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  return el;
}

async function runPage(items, answer, { stopAfter } = {}) {
  const saves = [];
  let asked = 0;
  globalThis.chrome = {
    runtime: {
      openOptionsPage() {},
      sendMessage: async (msg) => {
        if (msg.type === 'notesBacklog') {
          return {
            ok: true,
            aiEnabled: true,
            skipCodechef: true,
            items,
            usedToday: 0,
            dailyLimit: 50,
            reserve: 10,
            resetsAt: Date.now(),
            repo: 'me/dsa',
          };
        }
        if (msg.type === 'notesForPast') {
          asked++;
          if (stopAfter && asked === stopAfter) $('stop').click();
          return answer(msg.item, asked);
        }
        if (msg.type === 'saveNotes') {
          saves.push(msg.notes.length);
          return { ok: true, added: msg.notes.length };
        }
      },
    },
  };
  const $ = makePage();
  new Function(src)();
  await new Promise((r) => realSetTimeout(r, 20)); // first refresh()
  $('start').click();
  for (let i = 0; i < 200 && !$('stop').disabled === false; i++)
    await new Promise((r) => realSetTimeout(r, 5));
  for (
    let i = 0;
    i < 200 && $('start').disabled === true && $('status').textContent.startsWith('Writing');
    i++
  )
    await new Promise((r) => realSetTimeout(r, 5));
  await new Promise((r) => realSetTimeout(r, 50));
  return {
    saves,
    asked,
    status: $('status').textContent,
    kind: $('status').className,
    log: $('log').items.map((i) => i.textContent),
  };
}

const items = (n) =>
  Array.from({ length: n }, (_, i) => ({
    key: `codeforces:${i}A`,
    platform: 'codeforces',
    id: `${i}A`,
    name: `P${i}`,
    ext: 'cpp',
  }));
const okAnswer = () => ({ ok: true, markdown: '# n\n' });

// 12 solutions: saved as 5 + 5 + 2
let r = await runPage(items(12), okAnswer);
assert.deepEqual(r.saves, [5, 5, 2]);
assert.equal(r.status, 'Done! Added notes for 12 solutions.');
assert.equal(r.kind, 'ok');

// the background says stop (e.g. the daily limit): stops at once, keeps what was written
r = await runPage(items(10), (_it, n) =>
  n === 4 ? { ok: false, stop: true, error: 'NVIDIA rate limit reached' } : okAnswer(),
);
assert.equal(r.asked, 4);
assert.deepEqual(r.saves, [3]);
assert.match(r.status, /^Added notes for 3 solutions; 1 failed\. NVIDIA rate limit reached$/);
assert.equal(r.kind, 'error');

// 3 failures in a row: gives up
r = await runPage(items(10), (_it, n) => (n <= 2 ? okAnswer() : { ok: false, error: 'model failed' }));
assert.equal(r.asked, 5);
assert.deepEqual(r.saves, [2]);
assert.match(r.status, /Stopped after 3 failures in a row\. Last one: model failed/);

// one failure between successes doesn't stop it
r = await runPage(items(4), (_it, n) => (n === 2 ? { ok: false, error: 'model failed' } : okAnswer()));
assert.equal(r.asked, 4);
assert.equal(r.status, 'Done! Added notes for 3 solutions; 1 failed.');

// Stop button: finishes the current problem, saves, and says how to continue
r = await runPage(items(10), okAnswer, { stopAfter: 3 });
assert.equal(r.asked, 3);
assert.deepEqual(r.saves, [3]);
assert.equal(r.status, 'Stopped. Added notes for 3 solutions. Run it again to continue.');
