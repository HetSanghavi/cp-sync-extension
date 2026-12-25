// Past problems page: one solution at a time, background.js does the work.

const $ = (id) => document.getElementById(id);
const SAVE_EVERY = 5;
// NVIDIA's free limit is about 40 a minute, info.gapMs overrides this
const MIN_GAP_MS = 3500;
const NAMES = {
  codeforces: 'Codeforces',
  leetcode: 'LeetCode',
  codechef: 'CodeChef',
  atcoder: 'AtCoder',
  cses: 'CSES',
};

let running = false;
let stopped = false;

const bg = (msg) => chrome.runtime.sendMessage(msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const label = (it) => `${NAMES[it.platform] || it.platform} ${it.id} - ${it.name} (${it.ext})`;
function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}

function log(text, kind = '') {
  const li = document.createElement('li');
  li.textContent = text;
  if (kind) li.className = kind;
  $('log').prepend(li);
}

function progress(done, total) {
  $('fill').style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
}

async function refresh() {
  const info = await bg({ type: 'notesBacklog' });
  if (!info?.ok) {
    $('summary').textContent = info?.error || 'Could not read your repo.';
    $('start').disabled = true;
    return null;
  }
  if (!info.aiEnabled) {
    $('summary').textContent =
      'AI notes are turned off. Turn them on in CP Sync settings (section 4), then come back.';
    $('settings').hidden = false;
    $('start').disabled = true;
    return info;
  }
  if (info.aiMissing) {
    $('summary').textContent =
      `${info.aiMissing[0].toUpperCase()}${info.aiMissing.slice(1)}. Add it in CP Sync settings (section 4), then come back.`;
    $('settings').hidden = false;
    $('start').disabled = true;
    return info;
  }
  const n = info.items.length;
  $('summary').textContent = n
    ? `${n} solution${n === 1 ? '' : 's'} in ${info.repo} ${n === 1 ? 'has' : 'have'} no AI notes yet${
        info.skipCodechef ? ' (CodeChef is skipped, as set in settings)' : ''
      }.`
    : `Every solution in ${info.repo} already has AI notes.`;
  $('start').disabled = running || !n;
  return info;
}

async function run() {
  running = true;
  stopped = false;
  $('start').disabled = true;
  $('stop').disabled = false;
  $('log').replaceChildren();
  window.addEventListener('beforeunload', warnOnLeave);

  let pending = [];
  let saved = 0;
  let failed = 0;
  let streak = 0;
  let reason = '';
  const flush = async () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    setStatus(`Saving ${batch.length} notes to GitHub…`);
    const r = await bg({ type: 'saveNotes', notes: batch });
    if (!r?.ok) throw new Error(r?.error || 'Could not save to GitHub.');
    saved += r.added;
  };

  try {
    const info = await refresh();
    if (!info?.ok || !info.aiEnabled || info.aiMissing) return;
    const { items } = info;
    for (let i = 0; i < items.length && !stopped; i++) {
      const it = items[i];
      progress(i, items.length);
      setStatus(`Writing notes ${i + 1} of ${items.length}: ${label(it)}`);
      const startedAt = Date.now();
      const r = await bg({ type: 'notesForPast', item: it });
      if (r?.ok) {
        pending.push({ key: it.key, ext: it.ext, markdown: r.markdown });
        log(`✓ ${label(it)}`);
        streak = 0;
      } else {
        failed++;
        log(`✗ ${label(it)}: ${r?.error || 'no answer'}`, 'err');
        if (r?.stop) {
          reason = r.error;
          break;
        }
        if (++streak >= 3) {
          reason = `Stopped after 3 failures in a row. Last one: ${r?.error}`;
          break;
        }
      }
      if (pending.length >= SAVE_EVERY) await flush();
      if (i + 1 < items.length && !stopped)
        await sleep(Math.max(0, (info.gapMs || MIN_GAP_MS) - (Date.now() - startedAt)));
    }
    await flush();
    progress(1, 1);
    const summary = `Added notes for ${saved} solution${saved === 1 ? '' : 's'}${failed ? `; ${failed} failed` : ''}.`;
    if (reason) setStatus(`${summary} ${reason}`, 'error');
    else setStatus(stopped ? `Stopped. ${summary} Run it again to continue.` : `Done! ${summary}`, 'ok');
  } catch (e) {
    try {
      await flush();
    } catch {}
    setStatus(`${e.message || e} (${saved} saved before this happened.)`, 'error');
  } finally {
    running = false;
    $('stop').disabled = true;
    window.removeEventListener('beforeunload', warnOnLeave);
    await refresh();
  }
}

function warnOnLeave(e) {
  e.preventDefault();
  e.returnValue = '';
}

$('start').addEventListener('click', run);
$('stop').addEventListener('click', () => {
  stopped = true;
  $('stop').disabled = true;
  setStatus('Stopping after the current problem…');
});
$('settings').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

refresh();
