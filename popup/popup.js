import { AI_STORED, savedAi } from '../src/lib/ai.js';

const $ = (id) => document.getElementById(id);

function ago(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

const when = (t) =>
  new Date(t).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

async function render() {
  const {
    token,
    repo,
    history = [],
    failed = [],
    held = [],
  } = await chrome.storage.local.get(['token', 'repo', 'history', 'failed', 'held']);

  $('heldBox').hidden = held.length === 0;
  if (held.length) {
    $('heldText').textContent = `${held.length} waiting for a contest to end`;
    const list = $('heldList');
    list.replaceChildren();
    for (const h of held.slice(0, 8)) {
      const li = document.createElement('li');
      li.textContent = `${h.title} (after ${when(h.releaseAt)})`;
      list.append(li);
    }
  }
  const configured = Boolean(token && repo);
  $('setup').hidden = configured;
  const link = $('repoLink');
  if (configured) {
    const clean = repo.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '');
    link.textContent = clean;
    link.href = `https://github.com/${clean}`;
  } else {
    link.textContent = 'Not connected';
    link.removeAttribute('href');
  }

  $('failedBox').hidden = failed.length === 0;
  if (failed.length) {
    $('failedText').textContent = `${failed.length} solution${failed.length === 1 ? '' : 's'} not pushed yet`;
    $('failedError').textContent = failed[0].error || '';
  }

  const ul = $('history');
  ul.replaceChildren();
  $('empty').hidden = history.length > 0;
  for (const h of history.slice(0, 15)) {
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = `dot ${h.status}`;
    const item = document.createElement('div');
    item.className = 'item';
    const title = document.createElement(h.url ? 'a' : 'span');
    title.className = 'title';
    title.textContent = h.title;
    if (h.url) {
      title.href = h.url;
      title.target = '_blank';
      title.rel = 'noopener';
    }
    const meta = document.createElement('div');
    meta.className = 'meta';
    const verb =
      {
        pushed: 'Pushed',
        unchanged: 'Already up to date',
        error: 'Failed',
        held: 'Waiting for its contest to end',
      }[h.status] || h.status;
    meta.textContent = `${verb} · ${ago(h.time)}${h.status === 'held' && h.releaseAt ? ` · goes out after ${when(h.releaseAt)}` : ''}`;
    item.append(title, meta);
    if (h.status === 'error' && h.error) {
      const err = document.createElement('div');
      err.className = 'err';
      err.textContent = h.error;
      item.append(err);
    }
    if (h.note) {
      const note = document.createElement('div');
      note.className = h.note.startsWith('AI notes skipped') ? 'err' : 'meta';
      note.textContent = h.note;
      item.append(note);
    }
    li.append(dot, item);
    ul.append(li);
  }
}

// ask the current tab if it can import
async function setupImport() {
  const { token, repo } = await chrome.storage.local.get(['token', 'repo']);
  if (!token || !repo) return; // setup card is shown
  const box = $('importBox');
  const text = $('importText');
  const btn = $('importBtn');
  box.hidden = false;
  let info = null;
  let tabId = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
    if (tabId != null) info = await chrome.tabs.sendMessage(tabId, { type: 'cpsync:probe' });
  } catch {
    info = null; // not a supported page
  }
  if (!info?.platform) {
    text.textContent =
      'Open Codeforces, LeetCode, CodeChef, AtCoder or CSES in this tab (signed in), then click the CP Sync icon again to import everything you solved before.';
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  if (info.running) {
    text.textContent = `An import from ${info.name} is already running in this tab.`;
    btn.textContent = 'Running…';
    btn.disabled = true;
    return;
  }
  text.textContent = `Pushes the latest accepted solution of every ${info.name} problem you've solved that isn't in your repo yet. Keep the tab open while it runs; progress shows on the page.`;
  btn.textContent = `Import from ${info.name}`;
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'cpsync:import' });
      window.close();
    } catch {
      text.textContent = 'Could not reach the page. Reload it and try again.';
      btn.disabled = false;
    }
  };
}

$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('setupBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('retryBtn').addEventListener('click', async () => {
  $('retryBtn').disabled = true;
  $('retryBtn').textContent = 'Retrying…';
  await chrome.runtime.sendMessage({ type: 'retryFailed' });
  $('retryBtn').disabled = false;
  $('retryBtn').textContent = 'Retry';
  render();
});
$('dismissBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'clearFailed' });
  render();
});
// past problems card, or a reminder if there's no key
async function setupAiNotes() {
  const { token, repo, ...s } = await chrome.storage.local.get(['token', 'repo', ...AI_STORED]);
  const { on, missing } = savedAi(s);
  const show = Boolean(token && repo && on);
  $('pastNotesBox').hidden = !show || Boolean(missing);
  $('aiKeyBox').hidden = !show || !missing;
  if (missing)
    $('aiKeyText').textContent =
      `${missing[0].toUpperCase()}${missing.slice(1)}. Your solutions are pushed without notes until you add it.`;
}
$('aiKeyBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('pastNotesBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('notes/notes.html') });
  window.close();
});

chrome.storage.onChanged.addListener(render);
render();
setupImport();
setupAiNotes();
