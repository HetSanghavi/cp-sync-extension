import {
  AI_STORED,
  PROVIDERS,
  directConfig,
  missingSetup,
  normalizeBaseUrl,
  savedAi,
} from '../src/lib/ai.js';

const $ = (id) => document.getElementById(id);
const PLATFORMS = {
  codeforces: 'Codeforces',
  leetcode: 'LeetCode',
  codechef: 'CodeChef',
  atcoder: 'AtCoder',
  cses: 'CSES',
};
const AI_DEFAULT_URL = 'http://127.0.0.1:3000';

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = kind;
}

function setSmall(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = `small ${kind}`;
}
const setAiStatus = (text, kind) => setSmall('aiStatus', text, kind);
const setModelStatus = (text, kind) => setSmall('modelStatus', text, kind);

// every provider keeps its own key and model
const aiKeys = {};
const aiModels = {};
let shownProvider = null;

function rememberProvider() {
  if (!PROVIDERS[shownProvider]) return;
  aiKeys[shownProvider] = $('aiKey').value.trim();
  aiModels[shownProvider] = $('aiModel').value.trim();
}

function showProvider(id) {
  shownProvider = id;
  const p = PROVIDERS[id];
  $('aiProvider').value = id;
  $('aiDirect').hidden = !p;
  $('aiServer').hidden = Boolean(p);
  $('aiModelList').replaceChildren();
  setModelStatus('');
  setAiStatus('');
  if (!p) {
    $('aiAbout').textContent =
      'For the CP Sync AI server in backend/. It has to be running (cd backend && npm start) while you solve; the key and the model are set in backend/.env.';
    $('aiPrivacy').textContent =
      "Privacy: your code and the problem's name and link go to your server, and from there to the AI it uses. Your code is public on GitHub anyway.";
    return;
  }
  $('aiAbout').textContent = p.about;
  $('aiBaseUrlRow').hidden = id !== 'custom';
  $('aiKeyLink').hidden = !p.keyUrl;
  if (p.keyUrl) $('aiKeyLink').href = p.keyUrl;
  $('aiKey').value = aiKeys[id] || '';
  $('aiModel').value = aiModels[id] || p.model;
  $('aiModel').placeholder = p.model || 'model name';
  $('aiPrivacy').textContent =
    `Privacy: your code and the problem's name and link go to ${id === 'custom' ? 'that provider' : p.name}, which may log them. Your code is public on GitHub anyway. The key is stored only in this browser and is sent only to ${id === 'custom' ? 'that address' : new URL(p.url).host}.`;
}

// form values, saved or not
const currentAi = () =>
  directConfig(shownProvider, {
    key: $('aiKey').value,
    model: $('aiModel').value,
    baseUrl: $('aiBaseUrl').value,
  });

const sentence = (text) => `${text[0].toUpperCase()}${text.slice(1)}.`;

// the server only listens on 127.0.0.1, localhost can be IPv6
function normalizeAiUrl(input) {
  let s = String(input || '').trim();
  if (!s) return AI_DEFAULT_URL;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

// needs a user gesture, only call it from click/submit handlers
async function allowAiOrigin(url) {
  const origin = `${new URL(url).origin}/*`;
  if (new URL(url).hostname === '127.0.0.1') return true;
  return chrome.permissions.request({ origins: [origin] });
}

function readForm() {
  rememberProvider();
  const enabled = {};
  for (const key of Object.keys(PLATFORMS)) enabled[key] = $(`p-${key}`).checked;
  return {
    repo: $('repo').value.trim(),
    branch: $('branch').value.trim(),
    token: $('token').value.trim(),
    cfHandle: $('cfHandle').value.trim(),
    enabled,
    aiEnabled: $('aiEnabled').checked,
    aiSkipCodechef: $('aiSkipCodechef').checked,
    aiProvider: shownProvider,
    aiKeys: { ...aiKeys },
    aiModels: { ...aiModels },
    aiBaseUrl: normalizeBaseUrl($('aiBaseUrl').value) || '',
    aiUrl: normalizeAiUrl($('aiUrl').value),
    aiSecret: $('aiSecret').value.trim(),
  };
}

async function load() {
  const s = await chrome.storage.local.get([
    'repo',
    'branch',
    'token',
    'cfHandle',
    'enabled',
    ...AI_STORED,
    'aiSkipCodechef',
    'aiSecret',
  ]);
  $('repo').value = s.repo || '';
  $('branch').value = s.branch || '';
  $('token').value = s.token || '';
  $('cfHandle').value = s.cfHandle || '';
  $('aiEnabled').checked = savedAi(s).on;
  $('aiSkipCodechef').checked = s.aiSkipCodechef !== false;
  $('aiUrl').value = s.aiUrl && s.aiUrl !== AI_DEFAULT_URL ? s.aiUrl : '';
  $('aiSecret').value = s.aiSecret || '';
  $('aiBaseUrl').value = s.aiBaseUrl || '';
  Object.assign(aiKeys, s.aiKeys);
  Object.assign(aiModels, s.aiModels);
  for (const [id, { name }] of [...Object.entries(PROVIDERS), ['server', { name: 'My own CP Sync server' }]])
    $('aiProvider').append(new Option(name, id));
  showProvider(savedAi(s).provider);
  const box = $('platforms');
  for (const [key, name] of Object.entries(PLATFORMS)) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = `p-${key}`;
    cb.checked = !s.enabled || s.enabled[key] !== false;
    label.append(cb, document.createTextNode(name));
    box.append(label);
  }
}

// no answer usually means Chrome still runs the old version
async function askBackground(msg, ms) {
  const noAnswer = {
    ok: false,
    error:
      "CP Sync's background didn't answer. Reload CP Sync in chrome://extensions (the ↻ button on its card), then try again.",
  };
  let timer;
  try {
    const r = await Promise.race([
      chrome.runtime.sendMessage(msg),
      new Promise((done) => (timer = setTimeout(() => done(null), ms))),
    ]);
    return r && typeof r === 'object' ? r : noAnswer;
  } catch {
    return noAnswer;
  } finally {
    clearTimeout(timer);
  }
}

async function test() {
  const { repo, token } = readForm();
  setStatus('Checking…');
  const r = await askBackground({ type: 'testConnection', repo, token }, 30_000);
  if (!r.ok) return (setStatus(r.error, 'error'), false);
  const notes = [`Connected to ${r.fullName} (default branch: ${r.defaultBranch}).`];
  if (r.private)
    notes.push('Note: this repo is private. Make it public on GitHub if you want others to see it.');
  if (r.empty) notes.push('It is empty; CP Sync will create the first commit.');
  setStatus(notes.join(' '), 'ok');
  return true;
}

async function testAi() {
  if (shownProvider === 'server') return testAiServer();
  const ai = currentAi();
  const missing = missingSetup(ai);
  if (missing) return setAiStatus(sentence(missing), 'error');
  if (!(await allowAiOrigin(ai.url)))
    return setAiStatus(`CP Sync wasn't allowed to contact ${ai.name}.`, 'error');
  setAiStatus('Writing a sample note…');
  const { provider, key, model, url } = ai;
  // background gives up after 55 s
  const r = await askBackground({ type: 'testAi', provider, key, model, baseUrl: url }, 65_000);
  if (shownProvider !== provider) return; // provider changed meanwhile
  setAiStatus(
    r.ok ? `It works: ${r.model} wrote a sample note in ${r.seconds.toFixed(1)} s.` : r.error,
    r.ok ? 'ok' : 'error',
  );
}

async function testAiServer() {
  const { aiUrl, aiSecret } = readForm();
  if (!aiUrl) return setAiStatus('That AI server address is not valid.', 'error');
  if (!(await allowAiOrigin(aiUrl)))
    return setAiStatus(`CP Sync wasn't allowed to contact ${aiUrl}.`, 'error');
  setAiStatus('Checking…');
  // background gives up after 8 s
  const r = await askBackground({ type: 'testAi', url: aiUrl, secret: aiSecret }, 15_000);
  setAiStatus(
    r.ok ? `The AI server at ${aiUrl} is running (model: ${r.model}).` : r.error,
    r.ok ? 'ok' : 'error',
  );
}

async function showModels() {
  const ai = currentAi();
  const missing = missingSetup(ai, { needModel: false });
  if (missing) return setModelStatus(sentence(missing), 'error');
  if (!(await allowAiOrigin(ai.url)))
    return setModelStatus(`CP Sync wasn't allowed to contact ${ai.name}.`, 'error');
  setModelStatus('Loading…');
  const { provider, key, url } = ai;
  const r = await askBackground({ type: 'aiModels', provider, key, baseUrl: url }, 20_000);
  if (shownProvider !== provider) return;
  if (!r.ok) return setModelStatus(r.error, 'error');
  $('aiModelList').replaceChildren(...r.models.map((id) => new Option(id, id)));
  setModelStatus(
    `${r.models.length} models found. Clear the box to see them all, or type to search. Some may not be chat models, so test your choice.`,
    'ok',
  );
}

// error text or null
async function aiProblem(data) {
  if (data.aiProvider === 'server') {
    if (!data.aiUrl) return 'That AI server address is not valid';
    return (await allowAiOrigin(data.aiUrl)) ? null : `CP Sync wasn't allowed to contact ${data.aiUrl}`;
  }
  const ai = currentAi();
  return (await allowAiOrigin(ai.url)) ? null : `CP Sync wasn't allowed to contact ${ai.name}`;
}

$('test').addEventListener('click', test);
$('testAi').addEventListener('click', testAi);
$('showModels').addEventListener('click', showModels);
// key entered, so turn notes on
$('aiKey').addEventListener('change', () => {
  if ($('aiKey').value.trim()) $('aiEnabled').checked = true;
});
$('aiProvider').addEventListener('change', () => {
  rememberProvider();
  showProvider($('aiProvider').value);
});
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = readForm();
  // no key: save anyway, solutions go out without notes
  const missing = data.aiProvider === 'server' ? null : missingSetup(currentAi());
  if (data.aiEnabled && missing) {
    setAiStatus(
      `${sentence(missing)} Your solutions will be pushed without AI notes until you add it.`,
      'error',
    );
  } else {
    const problem = data.aiEnabled ? await aiProblem(data) : null;
    setAiStatus(problem ? `${problem}, so AI notes stay off.` : '', 'error');
    if (problem) data.aiEnabled = false;
    data.aiKeyAlerted = false; // remind again if the key gets removed
  }
  data.aiUrl ||= AI_DEFAULT_URL;
  await chrome.storage.local.set(data);
  $('aiEnabled').checked = data.aiEnabled;
  const ok = await test();
  if (ok) setStatus(`${$('status').textContent} Saved.`, 'ok');
  else setStatus(`Saved, but: ${$('status').textContent}`, 'error');
});

load();
