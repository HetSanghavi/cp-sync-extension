const $ = (id) => document.getElementById(id);
const PLATFORMS = {
  codeforces: 'Codeforces',
  leetcode: 'LeetCode',
  codechef: 'CodeChef',
  atcoder: 'AtCoder',
  cses: 'CSES',
};

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = kind;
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
  };
}

async function load() {
  const s = await chrome.storage.local.get(['repo', 'branch', 'token', 'cfHandle', 'enabled']);
  $('repo').value = s.repo || '';
  $('branch').value = s.branch || '';
  $('token').value = s.token || '';
  $('cfHandle').value = s.cfHandle || '';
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

$('test').addEventListener('click', test);
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = readForm();
  await chrome.storage.local.set(data);
  const ok = await test();
  if (ok) setStatus(`${$('status').textContent} Saved.`, 'ok');
  else setStatus(`Saved, but: ${$('status').textContent}`, 'error');
});

load();
