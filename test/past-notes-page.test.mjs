// notes/notes.js with a small DOM stub
import fs from 'node:fs';
import assert from 'node:assert/strict';

const src = fs.readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');

// no waiting between requests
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
  // wait for the final message
  for (let i = 0; i < 1000 && !/^(Done!|Stopped\.|Added notes)/.test($('status').textContent); i++)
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

// rate limit: stops and keeps what it has
r = await runPage(items(10), (_it, n) =>
  n === 4 ? { ok: false, stop: true, error: 'NVIDIA rate limit reached' } : okAnswer(),
);
assert.equal(r.asked, 4);
assert.deepEqual(r.saves, [3]);
assert.match(r.status, /^Added notes for 3 solutions; 1 failed\. NVIDIA rate limit reached$/);
assert.equal(r.kind, 'error');

// long run
r = await runPage(items(60), okAnswer);
assert.equal(r.asked, 60);
assert.equal(r.status, 'Done! Added notes for 60 solutions.');

// stops after 3 failures in a row
r = await runPage(items(10), (_it, n) => (n <= 2 ? okAnswer() : { ok: false, error: 'model failed' }));
assert.equal(r.asked, 5);
assert.deepEqual(r.saves, [2]);
assert.match(r.status, /Stopped after 3 failures in a row\. Last one: model failed/);

// a single failure doesn't stop it
r = await runPage(items(4), (_it, n) => (n === 2 ? { ok: false, error: 'model failed' } : okAnswer()));
assert.equal(r.asked, 4);
assert.equal(r.status, 'Done! Added notes for 3 solutions; 1 failed.');

// stop button
r = await runPage(items(10), okAnswer, { stopAfter: 3 });
assert.equal(r.asked, 3);
assert.deepEqual(r.saves, [3]);
assert.equal(r.status, 'Stopped. Added notes for 3 solutions. Run it again to continue.');
