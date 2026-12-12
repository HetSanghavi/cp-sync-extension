// Shared helpers for every platform's content script: storage, fetching, polling and the on-page toast.
(() => {
  if (globalThis.CPSync) return;

  const PENDING_TTL = 20 * 60 * 1000;
  const NAMES = {
    codeforces: 'Codeforces',
    leetcode: 'LeetCode',
    codechef: 'CodeChef',
    atcoder: 'AtCoder',
    cses: 'CSES',
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const local = () => chrome.storage.local;

  async function isEnabled(platform) {
    try {
      const { enabled } = await local().get('enabled');
      return !enabled || enabled[platform] !== false;
    } catch {
      return false; // extension was reloaded; this page's script is orphaned
    }
  }

  async function getSetting(key) {
    return (await local().get(key))[key];
  }

  // "Pending" = the user just pressed submit on this platform; the verdict shows up on a later page.
  async function setPending(platform, data) {
    const key = `pending:${platform}`;
    const cur = (await local().get(key))[key];
    const now = Date.now();
    const since = cur && now - cur.updated < PENDING_TTL ? cur.since : now;
    await local().set({ [key]: { ...data, since, updated: now } });
  }

  async function getPending(platform) {
    const key = `pending:${platform}`;
    const cur = (await local().get(key))[key];
    if (!cur) return null;
    if (Date.now() - cur.updated > PENDING_TTL) {
      await local().remove(key);
      return null;
    }
    return cur;
  }

  // Only clears if nobody submitted again in the meantime.
  async function clearPending(platform, updated) {
    const key = `pending:${platform}`;
    const cur = (await local().get(key))[key];
    if (cur && (updated == null || cur.updated === updated)) await local().remove(key);
  }

  async function wasProcessed(platform, id) {
    const key = `processed:${platform}`;
    const list = (await local().get(key))[key] || [];
    return list.includes(String(id));
  }

  async function markProcessed(platform, id) {
    const key = `processed:${platform}`;
    const list = (await local().get(key))[key] || [];
    if (!list.includes(String(id))) await local().set({ [key]: [String(id), ...list].slice(0, 200) });
  }

  // Retries rate limits (429) and server errors twice, with pauses of 5s and 15s. If the site still
  // refuses (429/503), or blocks us outright (403), the error is marked `refused` so an import stops.
  async function fetchText(url, init = {}, { retries = 2 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { credentials: 'include', ...init });
      if (res.ok) return res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(attempt ? 15000 : 5000);
        continue;
      }
      const err = new Error(`${res.status} for ${url}`);
      err.status = res.status;
      err.refused = res.status === 403 || res.status === 429 || res.status === 503;
      throw err;
    }
  }

  // Like p, but resolves to null on ordinary failures; a `refused` error still goes through.
  const soft = (p) =>
    p.catch((e) => {
      if (e?.refused) throw e;
      return null;
    });

  // When a solution from a contest may be published: null means right away. Contests that "run"
  // for months (AtCoder's practice contest, CodeChef courses) are practice, not contests.
  function releaseAfterContest(startMs, endMs, extraMs = 15 * 60_000) {
    if (!Number.isFinite(endMs) || endMs <= 0) return null;
    if (Number.isFinite(startMs) && startMs > 0 && endMs - startMs > 30 * 86400_000) return null;
    if (endMs - Date.now() > 60 * 86400_000) return null; // e.g. AtCoder's practice contest, listed with start 0
    const release = endMs + extraMs;
    return release > Date.now() ? release : null;
  }

  const whenText = (t) =>
    new Date(t).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

  async function fetchJSON(url, init, opts) {
    return JSON.parse(await fetchText(url, init, opts));
  }

  const parseHTML = (text) => new DOMParser().parseFromString(text, 'text/html');

  // Calls fn until it returns something truthy. Returns null on timeout.
  async function poll(fn, { interval = 2000, timeout = 5 * 60_000 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const v = await fn();
        if (v) return v;
      } catch {}
      await sleep(interval);
    }
    return null;
  }

  // ---------- toast ----------
  let stack = null;
  function ensureStack() {
    if (stack?.isConnected) return stack;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      .stack{display:flex;flex-direction:column;gap:8px;align-items:flex-end;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
      .t{display:flex;gap:10px;align-items:flex-start;max-width:360px;padding:10px 12px;border-radius:10px;background:#0f172a;color:#e2e8f0;box-shadow:0 6px 24px rgba(0,0,0,.25);border-left:4px solid #64748b}
      .t.ok{border-left-color:#22c55e}.t.error{border-left-color:#ef4444}.t.info{border-left-color:#3b82f6}
      .t b{display:block;font-weight:600;color:#fff;margin-bottom:2px}
      .t a{color:#86efac}
      .x{all:unset;cursor:pointer;color:#94a3b8;padding:0 2px;margin-left:auto}
      .t.panel{width:340px}
      .panel .main{flex:1;min-width:0}
      .status{color:#cbd5e1;word-break:break-word}
      .bar{height:6px;border-radius:3px;background:#1e293b;overflow:hidden;margin-top:8px}
      .bar i{display:block;height:100%;width:0;background:#22c55e;transition:width .3s}
      .btn{all:unset;cursor:pointer;display:inline-block;margin-top:8px;padding:3px 10px;border-radius:6px;background:#1e293b;color:#e2e8f0;font-weight:600}
    </style><div class="stack"></div>`;
    (document.body || document.documentElement).appendChild(host);
    stack = root.querySelector('.stack');
    return stack;
  }

  function toast(message, kind = 'info', { link, linkText = 'View on GitHub', timeout } = {}) {
    const el = document.createElement('div');
    const close = () => el.remove();
    let timer;
    const render = (msg, k, opts = {}) => {
      el.className = `t ${k}`;
      el.replaceChildren();
      const body = document.createElement('div');
      const title = document.createElement('b');
      title.textContent = 'CP Sync';
      body.append(title, document.createTextNode(msg));
      if (opts.link && /^https:\/\/github\.com\//.test(opts.link)) {
        const a = document.createElement('a');
        a.href = opts.link;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = ` ${opts.linkText || 'View on GitHub'}`;
        body.append(a);
      }
      const x = document.createElement('button');
      x.className = 'x';
      x.textContent = '×';
      x.addEventListener('click', close);
      el.append(body, x);
      clearTimeout(timer);
      const ms = opts.timeout ?? (k === 'error' ? 15000 : k === 'ok' ? 7000 : 0);
      if (ms) timer = setTimeout(close, ms);
    };
    render(message, kind, { link, linkText, timeout });
    ensureStack().appendChild(el);
    return { update: render, close };
  }

  // Hands an accepted submission to the background worker and reports the outcome on the page.
  async function submit(sub) {
    const label = `${NAMES[sub.platform]} ${sub.problemId}`;
    const t = toast(`Accepted! Pushing ${label} to GitHub…`, 'info');
    try {
      const res = await chrome.runtime.sendMessage({ type: 'sync', submission: sub });
      if (!res) t.update('No answer from the extension. Reload this page and try again.', 'error');
      else if (res.ok && res.status === 'pushed')
        t.update(`Pushed ${label}.${res.aiNote ? ` ${res.aiNote}` : ''}`, 'ok', {
          link: res.url,
          linkText: 'See commit',
          timeout: res.aiNote ? 12000 : undefined,
        });
      else if (res.ok && res.status === 'unchanged')
        t.update(`${label} is already up to date on GitHub.`, 'ok');
      else if (res.ok && res.status === 'held') {
        t.update(
          `${label} is from a contest that's still running, so it's saved and will be pushed after the contest ends (around ${whenText(res.releaseAt)}).`,
          'info',
          { timeout: 12000 },
        );
      } else if (res.ok) t.close();
      else t.update(`${res.error} (saved; use Retry in the CP Sync popup)`, 'error');
    } catch {
      t.update(
        'The extension was updated or reloaded. Refresh this page so CP Sync can push again.',
        'error',
      );
    }
  }

  // ---------- importing past solutions ----------
  // Each platform script registers { list(ctx), load(candidate, ctx), delay }:
  //   list -> accepted submissions [{ id, problemId, language, time, label?, ...anything load needs }]
  //   load -> a full submission (with code) for one of them, or null
  const importers = {};
  let importRunning = false;
  const BATCH_SIZE = 25;

  function registerImporter(platform, importer) {
    importers[platform] = importer;
  }

  async function bg(msg) {
    const r = await chrome.runtime.sendMessage(msg);
    if (!r) throw new Error('No answer from the extension. Reload this page and try again.');
    return r;
  }

  // A toast that stays open with a progress bar and a Stop button.
  function panel(heading) {
    const el = document.createElement('div');
    el.className = 't info panel';
    const main = document.createElement('div');
    main.className = 'main';
    const b = document.createElement('b');
    b.textContent = heading;
    const status = document.createElement('div');
    status.className = 'status';
    const bar = document.createElement('div');
    bar.className = 'bar';
    const fill = document.createElement('i');
    bar.append(fill);
    const stop = document.createElement('button');
    stop.className = 'btn';
    stop.textContent = 'Stop';
    main.append(b, status, bar, stop);
    el.append(main);
    ensureStack().appendChild(el);
    let onStop = () => {};
    stop.addEventListener('click', () => {
      stop.disabled = true;
      stop.textContent = 'Stopping…';
      onStop();
    });
    return {
      onStop: (fn) => (onStop = fn),
      status: (text) => (status.textContent = text),
      progress(done, total, text) {
        fill.style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
        if (text) status.textContent = text;
      },
      finish(text, kind, { link, linkText } = {}) {
        el.className = `t panel ${kind}`;
        status.textContent = text;
        stop.remove();
        if (link && /^https:\/\/github\.com\//.test(link)) {
          const a = document.createElement('a');
          a.href = link;
          a.target = '_blank';
          a.rel = 'noopener';
          a.textContent = ` ${linkText || 'Open repo'}`;
          status.append(a);
        }
        const x = document.createElement('button');
        x.className = 'x';
        x.textContent = '×';
        x.addEventListener('click', () => el.remove());
        el.append(x);
      },
    };
  }

  async function runImport(platform) {
    const imp = importers[platform];
    const name = NAMES[platform];
    importRunning = true;
    const p = panel(`Importing past ${name} solutions`);
    let stopped = false;
    p.onStop(() => (stopped = true));
    const ctx = { log: p.status, stopped: () => stopped, existing: new Set() };
    const onLeave = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onLeave);

    let batch = [];
    let pushed = 0;
    let heldBack = 0;
    let repo = '';
    const flush = async () => {
      if (!batch.length) return;
      const sending = batch;
      batch = [];
      p.status(`Pushing ${sending.length} solutions to GitHub…`);
      const r = await bg({ type: 'syncBatch', platform, submissions: sending });
      if (!r.ok) throw new Error(r.error);
      pushed += r.pushed;
      heldBack += r.held || 0;
    };
    const refusedMessage = (e) =>
      `${name} started refusing requests (HTTP ${e.status}), so the import stopped to keep your account safe. Wait about 30 minutes, then run it again; it continues where it stopped.`;

    try {
      p.status('Checking what is already in your GitHub repo…');
      const info = await bg({ type: 'importInfo' });
      if (!info.ok) throw new Error(info.error);
      repo = info.repo;
      ctx.existing = new Set(info.keys);
      const inRepo = info.keys.filter((k) => k.startsWith(`${platform}:`)).length;

      p.status(`Finding your accepted ${name} submissions… (keep this tab open)`);
      const candidates = (await imp.list(ctx)) || [];
      if (stopped) return p.finish('Import stopped. Nothing was pushed.', 'info');

      const byId = new Map(candidates.map((c) => [String(c.id), c]));
      const plan = await bg({
        type: 'planImport',
        platform,
        candidates: candidates.map((c) => ({
          id: String(c.id),
          problemId: String(c.problemId),
          language: String(c.language || ''),
          time: Number(c.time) || 0,
        })),
      });
      if (!plan.ok) throw new Error(plan.error);
      const todo = plan.ids.map((id) => byId.get(id)).filter(Boolean);
      if (!todo.length) {
        const msg = inRepo
          ? `Nothing new: all ${inRepo} of your solved ${name} problems are already in the repo.`
          : `No accepted ${name} submissions found for this account.`;
        return p.finish(msg, 'ok', { link: `https://github.com/${repo}` });
      }

      let unreadable = 0;
      let failStreak = 0;
      for (let i = 0; i < todo.length && !stopped; i++) {
        const c = todo[i];
        p.progress(i, todo.length, `Reading ${i + 1} of ${todo.length}: ${c.label || c.problemId}`);
        let sub = null;
        try {
          sub = await imp.load(c, ctx);
        } catch (e) {
          if (e?.refused) throw e; // the site is pushing back: stop now, not after more requests
        }
        if (sub?.code?.trim()) {
          batch.push({
            ...sub,
            solvedAt: sub.solvedAt || c.time || null,
            releaseAt: sub.releaseAt ?? c.releaseAt ?? null,
          });
          failStreak = 0;
        } else {
          unreadable++;
          if (++failStreak >= 3) {
            throw new Error(
              `${name} stopped giving back your code (probably a rate limit). Wait about 30 minutes and run the import again; it continues where it stopped.`,
            );
          }
        }
        if (batch.length >= BATCH_SIZE) await flush();
        await sleep(imp.delay ?? 1200);
      }
      await flush();
      p.progress(todo.length, todo.length);
      const what = `${pushed} ${name} solution${pushed === 1 ? '' : 's'}`;
      const extra =
        (heldBack
          ? ` ${heldBack} more ${heldBack === 1 ? 'is' : 'are'} from contests still running and will be pushed when they end.`
          : '') + (unreadable ? ` ${unreadable} could not be read.` : '');
      p.finish(
        stopped
          ? `Stopped. Imported ${what}.${extra} Run it again to continue.`
          : `Done! Imported ${what}.${extra}${inRepo ? ` ${inRepo} were already there.` : ''}`,
        'ok',
        { link: `https://github.com/${repo}` },
      );
    } catch (e) {
      try {
        await flush(); // keep whatever was read before the error
      } catch {}
      const done = pushed ? ` (${pushed} imported before this happened.)` : '';
      const msg = e?.refused ? refusedMessage(e) : e.message || String(e);
      p.finish(`${msg}${done}`, 'error', repo ? { link: `https://github.com/${repo}` } : {});
    } finally {
      importRunning = false;
      window.removeEventListener('beforeunload', onLeave);
    }
  }

  // The toolbar popup asks the current tab whether it can import, and starts it.
  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      const platform = Object.keys(importers)[0];
      if (!platform) return;
      if (msg?.type === 'cpsync:probe') {
        sendResponse({ platform, name: NAMES[platform], running: importRunning });
      } else if (msg?.type === 'cpsync:import') {
        if (!importRunning) runImport(platform);
        sendResponse({ started: true });
      }
    });
  } catch {}

  globalThis.CPSync = {
    NAMES,
    sleep,
    isEnabled,
    getSetting,
    setPending,
    getPending,
    clearPending,
    wasProcessed,
    markProcessed,
    fetchText,
    fetchJSON,
    parseHTML,
    poll,
    toast,
    submit,
    registerImporter,
    bg,
    soft,
    releaseAfterContest,
    whenText,
  };
})();
