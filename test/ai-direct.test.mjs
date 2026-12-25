// AI providers (src/lib/ai.js), fetch is mocked
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PROVIDERS,
  askAi,
  directConfig,
  listModels,
  missingSetup,
  normalizeBaseUrl,
  providerOf,
  savedAi,
} from '../src/lib/ai.js';
import { extractJson } from '../backend/markdown.js';

const json = (status, body) => new Response(JSON.stringify(body), { status });
const answer = (content) => json(200, { choices: [{ message: { content } }] });
const NOTE = {
  userApproach: { name: 'Parity', summary: 'Checks w.', timeComplexity: 'O(1)', spaceComplexity: 'O(1)' },
  thinkingProcess: ['w must be even.'],
  keyTakeaways: ['w = 2 is special.'],
};
const good = () => answer(JSON.stringify(NOTE));
const problem = {
  platform: 'codeforces',
  platformName: 'Codeforces',
  problemId: '4A',
  name: 'Watermelon',
  ext: 'cpp',
  language: 'C++17',
  code: 'int main(){}',
};

// returns the replies in order (the last one repeats) and records the requests
function fake(...replies) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers, body: init.body && JSON.parse(init.body) });
    return replies[Math.min(calls.length, replies.length) - 1]();
  };
  return calls;
}
const nvidia = (over) => directConfig('nvidia', { key: 'nvapi-test', ...over });

test('a note comes straight from the provider, with the key only in the Authorization header', async () => {
  const calls = fake(good);
  const r = await askAi(problem, nvidia());
  assert.equal(calls.length, 1);
  assert.match(r.markdown, /^# 4A - Watermelon\n/);
  assert.match(r.markdown, /\*\*Time Complexity:\*\* `O\(1\)`/);
  assert.equal(calls[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer nvapi-test');
  assert.equal(calls[0].body.model, PROVIDERS.nvidia.model);
  assert.deepEqual(calls[0].body.chat_template_kwargs, { enable_thinking: false });
  assert.ok(!JSON.stringify(calls[0].body).includes('nvapi-test') && !calls[0].url.includes('nvapi-test'));
});

test('any provider and model can be used, each with its own address', async () => {
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const calls = fake(good);
    const ai = directConfig(id, { key: 'k', model: 'some/model', baseUrl: 'https://ai.example.com/v1/' });
    assert.equal(missingSetup(ai), null, id);
    assert.ok((await askAi(problem, ai)).markdown, id);
    assert.equal(calls[0].url, `${p.url || 'https://ai.example.com/v1'}/chat/completions`);
    assert.equal(calls[0].body.model, 'some/model');
  }
});

test('OpenAI works with just a key, and never gets the settings its newer models reject', async () => {
  const calls = fake(good);
  assert.ok((await askAi(problem, directConfig('openai', { key: 'sk-test-key' }))).markdown);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.deepEqual(Object.keys(calls[0].body).sort(), ['messages', 'model', 'reasoning_effort', 'stream']);
});

test('a model that rejects the usual settings is asked again without them', async () => {
  const calls = fake(() => json(400, { error: { message: "'max_tokens' is not supported" } }), good);
  const r = await askAi(problem, nvidia());
  assert.ok(r.markdown);
  assert.equal(calls.length, 2);
  assert.deepEqual(Object.keys(calls[1].body).sort(), ['messages', 'model', 'stream']);
});

test('an unreadable answer or a server error gets one more try, not more', async () => {
  let calls = fake(() => answer('Sorry, here is some prose.'), good);
  assert.ok((await askAi(problem, nvidia())).markdown);
  assert.equal(calls[1].body.seed, undefined, 'a fixed seed would repeat the bad answer');
  calls = fake(() => json(502, {}));
  const r = await askAi(problem, nvidia());
  assert.equal(calls.length, 2);
  assert.match(r.error, /^NVIDIA answered HTTP 502$/);
  fake(() => answer('{"something": "else"}'));
  assert.match((await askAi(problem, nvidia())).error, /gave an answer CP Sync couldn't read/);
});

test('problems a retry cannot fix are reported at once, in plain words and without the key', async () => {
  const cases = [
    [401, /^NVIDIA refused the API key; check it in settings$/],
    [402, /^NVIDIA says this account has no credit left/],
    [404, /^NVIDIA doesn't offer the model "nvidia\/nemotron-3\.5-super-vl-120b-a12b"; pick another/],
    [429, /^NVIDIA's rate limit is reached/],
  ];
  for (const [status, text] of cases) {
    const calls = fake(() => json(status, { error: { message: 'Problem with key nvapi-test.' } }));
    const r = await askAi(problem, nvidia());
    assert.equal(calls.length, 1, `HTTP ${status}`);
    assert.equal(r.status, status);
    assert.match(r.error, text);
    assert.doesNotMatch(r.error, /nvapi-test/);
  }
  // OpenAI returns 429 when there's no credit left
  fake(() => json(429, { error: { message: 'Over quota.', type: 'insufficient_quota' } }));
  const broke = await askAi(problem, directConfig('openai', { key: 'sk-test-key' }));
  assert.equal(broke.status, 402);
  assert.match(broke.error, /^OpenAI says this account has no credit left/);
  // NVIDIA and Gemini don't return 401 for a wrong key
  for (const reply of [
    () => json(403, { detail: 'Authorization failed' }),
    () => json(400, [{ error: { message: 'API key not valid. Please pass a valid API key.' } }]),
  ]) {
    const calls = fake(reply);
    const r = await askAi(problem, nvidia());
    assert.equal(calls.length, 1);
    assert.equal(r.status, 401);
    assert.match(r.error, /refused the API key/);
  }
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  assert.match((await askAi(problem, nvidia())).error, /^couldn't reach NVIDIA/);
  globalThis.fetch = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
  assert.match((await askAi(problem, nvidia())).error, /^NVIDIA took longer than 28 s/);
});

test('nothing is sent until the setup is complete', async () => {
  const calls = fake(good);
  assert.match((await askAi(problem, nvidia({ key: '' }))).error, /^no NVIDIA API key is set/);
  const noModel = directConfig('custom', { key: 'k', baseUrl: 'https://ai.example.com/v1' });
  assert.match(missingSetup(noModel), /no AI model is chosen/);
  assert.match(missingSetup(directConfig('custom', { key: 'k', model: 'm' })), /base URL/);
  assert.match(missingSetup(nvidia({ key: 'my key' })), /spaces or unusual characters/);
  assert.equal(calls.length, 0);
});

test('keys only go over https, except to this computer', () => {
  assert.equal(normalizeBaseUrl('https://a.com/v1/chat/completions/'), 'https://a.com/v1');
  assert.equal(normalizeBaseUrl('http://localhost:1234/v1'), 'http://127.0.0.1:1234/v1');
  assert.equal(normalizeBaseUrl('http://a.com/v1'), null);
  assert.equal(normalizeBaseUrl('not a url'), null);
});

test('the model list is sorted and cleaned up, and says why when there is none', async () => {
  fake(() => json(200, { data: [{ id: 'models/b' }, { id: 'a' }, { id: 'a' }] }));
  assert.deepEqual(await listModels(nvidia()), { ok: true, models: ['a', 'b'] });
  fake(() => json(401, {}));
  assert.match((await listModels(nvidia())).error, /refused the API key/);
});

test('setups that ran the AI server on this computer move to NVIDIA; one put online stays', () => {
  assert.equal(providerOf({}), 'nvidia');
  assert.equal(providerOf({ aiEnabled: true, aiUrl: 'http://127.0.0.1:3000' }), 'nvidia');
  assert.equal(providerOf({ aiEnabled: true, aiUrl: 'https://my-notes.vercel.app' }), 'server');
  assert.equal(providerOf({ aiEnabled: true, aiProvider: 'server' }), 'server');
  assert.equal(providerOf({ aiEnabled: true, aiProvider: 'groq' }), 'groq');
  assert.equal(providerOf({ aiProvider: 'toString' }), 'nvidia');
});

test('a key is used when there is one; without one, notes wait for it', () => {
  assert.deepEqual([savedAi({}).on, savedAi({}).missing], [true, 'no NVIDIA API key is set']);
  // old default
  assert.equal(savedAi({ aiEnabled: false }).on, true);
  assert.equal(savedAi({ aiEnabled: false, aiProvider: 'nvidia' }).on, false);
  const ready = savedAi({ aiProvider: 'openai', aiKeys: { openai: 'sk-test' } });
  assert.deepEqual([ready.on, ready.missing, ready.ai.key], [true, null, 'sk-test']);
  assert.equal(savedAi({ aiProvider: 'server' }).missing, null, 'the server keeps its own key');
});

test('answers with a stray comma or visible reasoning are still read', async () => {
  assert.deepEqual(extractJson('{"a": ["x,]", "y",\n ],}'), { a: ['x,]', 'y'] });
  fake(() => answer(`<think>maybe {this}?</think>\n${JSON.stringify(NOTE)}`));
  assert.ok((await askAi(problem, nvidia())).markdown);
});

test('through the background worker: the chosen provider is used, tested and obeyed', async () => {
  const data = {
    aiEnabled: true,
    aiProvider: 'groq',
    aiKeys: { groq: 'gsk-test', nvidia: 'nvapi-test' },
    aiModels: { groq: 'openai/gpt-oss-20b' },
    token: 't',
    repo: 'me/dsa',
  };
  let onMessage;
  const event = { addListener() {} };
  globalThis.chrome = {
    storage: {
      local: {
        get: async (k) => Object.fromEntries([k].flat().map((x) => [x, data[x]])),
        set: async (o) => Object.assign(data, o),
      },
    },
    alarms: { onAlarm: event },
    action: {},
    runtime: { onMessage: { addListener: (f) => (onMessage = f) }, onStartup: event, onInstalled: event },
  };
  await import('../src/background.js');
  const send = (msg) => new Promise((done) => onMessage(msg, {}, done));

  // the test button uses the form values, not the saved ones
  let calls = fake(good);
  let r = await send({ type: 'testAi', provider: 'nvidia', key: 'typed-key', model: 'm1' });
  assert.equal(r.ok, true);
  assert.equal(r.model, 'm1');
  assert.equal(calls[0].headers.Authorization, 'Bearer typed-key');
  fake(() => json(401, {}));
  r = await send({ type: 'testAi', provider: 'nvidia', key: 'bad' });
  assert.deepEqual(r, { ok: false, error: 'NVIDIA refused the API key; check it in settings.' });

  // past problem
  const item = { platform: 'codeforces', id: '4A', name: 'Watermelon', ext: 'cpp', path: 'Solutions/x.cpp' };
  const withGitHub = (reply) => {
    calls = [];
    globalThis.fetch = async (url, init) => {
      const u = new URL(url);
      if (u.host !== 'api.github.com') {
        calls.push({ url: u.href, headers: init.headers, body: JSON.parse(init.body) });
        return reply();
      }
      return u.pathname.includes('/contents/')
        ? new Response('int main(){}')
        : json(200, { default_branch: 'main' });
    };
  };
  withGitHub(good);
  r = await send({ type: 'notesForPast', item });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer gsk-test');
  assert.equal(calls[0].body.model, 'openai/gpt-oss-20b');

  // rate limit stops the run
  withGitHub(() => json(429, { error: { message: 'slow down' } }));
  r = await send({ type: 'notesForPast', item });
  assert.equal(r.stop, true);
  assert.match(r.error, /Groq's rate limit is reached/);
});
