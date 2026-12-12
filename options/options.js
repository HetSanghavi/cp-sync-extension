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

function setAiStatus(text, kind = '') {
  const s = $('aiStatus');
  s.textContent = text;
  s.className = `small ${kind}`;
}

// "localhost:3000/", "http://localhost:3000/api/analyze" -> "http://127.0.0.1:3000". The server
// listens on 127.0.0.1 only, and "localhost" can resolve to the IPv6 address instead.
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

// 127.0.0.1 is allowed in the manifest; a server elsewhere (e.g. on Vercel) needs the user's OK.
// Must run straight from a click, which is why it's called from the button and Save handlers.
async function allowAiOrigin(url) {
  const origin = `${new URL(url).origin}/*`;
  if (new URL(url).hostname === '127.0.0.1') return true;
  return chrome.permissions.request({ origins: [origin] });
}

function readForm() {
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
    aiUrl: normalizeAiUrl($('aiUrl').value),
    aiSecret: $('aiSecret').value.trim(),
    aiDailyLimit: Math.max(1, Math.floor(Number($('aiDailyLimit').value) || 50)),
  };
}

async function load() {
  const s = await chrome.storage.local.get([
    'repo',
    'branch',
    'token',
    'cfHandle',
    'enabled',
    'aiEnabled',
    'aiSkipCodechef',
    'aiUrl',
    'aiSecret',
    'aiDailyLimit',
  ]);
  $('repo').value = s.repo || '';
  $('branch').value = s.branch || '';
  $('token').value = s.token || '';
  $('cfHandle').value = s.cfHandle || '';
  $('aiEnabled').checked = s.aiEnabled === true;
  $('aiSkipCodechef').checked = s.aiSkipCodechef !== false;
  $('aiUrl').value = s.aiUrl && s.aiUrl !== AI_DEFAULT_URL ? s.aiUrl : '';
  $('aiSecret').value = s.aiSecret || '';
  $('aiDailyLimit').value = s.aiDailyLimit && s.aiDailyLimit !== 50 ? s.aiDailyLimit : '';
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

async function test() {
  const { repo, token } = readForm();
  setStatus('Checking…');
  const r = await chrome.runtime.sendMessage({ type: 'testConnection', repo, token });
  if (!r.ok) return (setStatus(r.error, 'error'), false);
  const notes = [`Connected to ${r.fullName} (default branch: ${r.defaultBranch}).`];
  if (r.private)
    notes.push('Note: this repo is private. Make it public on GitHub if you want others to see it.');
  if (r.empty) notes.push('It is empty; CP Sync will create the first commit.');
  setStatus(notes.join(' '), 'ok');
  return true;
}

async function testAi() {
  const { aiUrl, aiSecret } = readForm();
  if (!aiUrl) return setAiStatus('That AI server address is not valid.', 'error');
  if (!(await allowAiOrigin(aiUrl)))
    return setAiStatus(`CP Sync wasn't allowed to contact ${aiUrl}.`, 'error');
  setAiStatus('Checking…');
  const r = await chrome.runtime.sendMessage({ type: 'testAi', url: aiUrl, secret: aiSecret });
  setAiStatus(
    r.ok ? `The AI server at ${aiUrl} is running (model: ${r.model}).` : r.error,
    r.ok ? 'ok' : 'error',
  );
}

$('test').addEventListener('click', test);
$('testAi').addEventListener('click', testAi);
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = readForm();
  if (!data.aiUrl) {
    setAiStatus('That AI server address is not valid, so it was not saved.', 'error');
    data.aiUrl = AI_DEFAULT_URL;
  } else if (data.aiEnabled && !(await allowAiOrigin(data.aiUrl))) {
    setAiStatus(`CP Sync wasn't allowed to contact ${data.aiUrl}; AI notes stay off.`, 'error');
    data.aiEnabled = false;
  }
  await chrome.storage.local.set(data);
  $('aiEnabled').checked = data.aiEnabled;
  const ok = await test();
  if (ok) setStatus(`${$('status').textContent} Saved.`, 'ok');
  else setStatus(`Saved, but: ${$('status').textContent}`, 'error');
});

load();
