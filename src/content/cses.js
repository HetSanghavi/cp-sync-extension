// CSES: when the submit form is sent we remember it. Submitting lands on /problemset/result/<id>/;
// we re-fetch that page until judging is done, and on ACCEPTED read the task, language and code.
// CSES has no ratings or tags, so the task's section on the problem-set page is used as its topic.
(() => {
  const P = 'cses';
  const C = globalThis.CPSync;

  window.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (!form.querySelector('input[type="file"], textarea')) return; // only the code-submission form
    C.setPending(P, { from: location.pathname }).catch(() => {});
  });

  function parseResult(doc) {
    const rows = {};
    for (const tr of doc.querySelectorAll('tr')) {
      const cells = tr.querySelectorAll('td, th');
      if (cells.length >= 2) {
        const label = cells[0].textContent.trim().replace(/:$/, '').toLowerCase();
        if (label && !(label in rows)) rows[label] = cells[1];
      }
    }
    const taskLink = rows.task?.querySelector('a[href*="/task/"]');
    const taskId = (/\/task\/(\d+)/.exec(taskLink?.getAttribute('href') || '') || [])[1];
    const status = (rows.status?.textContent || '').trim().toUpperCase();
    const result = (rows.result?.textContent || '').trim().toUpperCase();
    const judging = /PENDING|TESTING|COMPILING|WAITING|JUDGING|QUEUE/.test(status);
    const t = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\s*([+-]\d{2}):?(\d{2}))?/.exec(
      rows['submission time']?.textContent || '',
    );
    return {
      taskId,
      taskName: (taskLink?.textContent || '').trim(),
      language: (rows.language?.textContent || '').trim(),
      done: !judging && Boolean(status || result),
      accepted: /ACCEPTED/.test(result),
      code: pickCode(doc),
      time: t ? new Date(`${t[1]}T${t[2]}${t[3] ? `${t[3]}:${t[4]}` : ''}`).getTime() : null,
    };
  }

  // The code <pre> follows a "Code" heading; test inputs further down are also <pre>s.
  function pickCode(doc) {
    for (const h of doc.querySelectorAll('h1, h2, h3, h4')) {
      if (!/code/i.test(h.textContent)) continue;
      for (let n = h.nextElementSibling; n; n = n.nextElementSibling) {
        if (n.matches('pre')) return n.textContent;
        const pre = n.querySelector?.('pre');
        if (pre) return pre.textContent;
        if (/^H[1-4]$/.test(n.tagName)) break;
      }
    }
    return doc.querySelector('pre.prettyprint, pre.linenums, pre')?.textContent || '';
  }

  async function categoryOf(taskId) {
    try {
      const doc = C.parseHTML(await C.fetchText('/problemset/'));
      const link = doc.querySelector(`a[href^="/problemset/task/${taskId}"]`);
      for (let n = link?.closest('ul')?.previousElementSibling; n; n = n.previousElementSibling) {
        if (n.tagName === 'H2') return n.textContent.trim();
      }
    } catch {}
    return null;
  }

  async function handleResult(id) {
    const pending = await C.getPending(P);
    if (!pending || !(await C.isEnabled(P)) || (await C.wasProcessed(P, id))) return;
    const info = await C.poll(
      async () => {
        const r = parseResult(C.parseHTML(await C.fetchText(location.pathname)));
        return r.done ? r : null;
      },
      { interval: 2500, timeout: 5 * 60_000 },
    );
    if (!info) return;
    await C.markProcessed(P, id);
    await C.clearPending(P, pending.updated);
    if (!info.accepted || !info.taskId || !info.code) return;

    const category = await categoryOf(info.taskId);
    await C.submit({
      platform: P,
      submissionId: id,
      problemId: info.taskId,
      name: info.taskName || `Task ${info.taskId}`,
      url: `https://cses.fi/problemset/task/${info.taskId}`,
      difficulty: null,
      tags: category ? [category] : [],
      language: info.language,
      code: info.code,
    });
  }

  // ---------- import past solutions ----------
  // Signed in, the problem list marks solved tasks with a "full" score icon. Each task page lists
  // your submissions; we open them newest first until we find the accepted one.
  // CSES has no contests (nothing to hold back) and is a small university server, so go gently.
  C.registerImporter(P, {
    delay: 2000,
    async list(ctx) {
      const doc = C.parseHTML(await C.fetchText('/problemset/'));
      // Signed out, the header shows a "Login" link and no task is marked solved.
      if (doc.querySelector('a[href="/login"], a[href="/login/"]'))
        throw new Error('Sign in to CSES in this tab first.');
      const tasks = [...doc.querySelectorAll('li.task')];
      const out = [];
      for (const li of tasks) {
        const a = li.querySelector('a[href*="/problemset/task/"]');
        const id = (/\/task\/(\d+)/.exec(a?.getAttribute('href') || '') || [])[1];
        if (!id || !li.querySelector('.task-score.full, .full') || ctx.existing.has(`${P}:${id}`)) continue;
        let section = null;
        for (let n = li.closest('ul')?.previousElementSibling; n; n = n.previousElementSibling) {
          if (n.tagName === 'H2') {
            section = n.textContent.trim();
            break;
          }
        }
        // One candidate per task; load() finds the accepted submission.
        out.push({
          id: `task-${id}`,
          problemId: id,
          language: '',
          time: 0,
          name: a.textContent.trim(),
          section,
          label: `${id} - ${a.textContent.trim()}`,
        });
      }
      ctx.log(`Found ${out.length} solved tasks that aren't in the repo yet…`);
      return out;
    },
    async load(c) {
      const page = C.parseHTML(await C.fetchText(`/problemset/task/${c.problemId}/`));
      const links = [...page.querySelectorAll('a[href*="/problemset/result/"]')]
        .map((a) => ({
          id: Number((/\/result\/(\d+)/.exec(a.getAttribute('href')) || [])[1]),
          full: !!(a.querySelector('.full') || a.parentElement?.querySelector('.full')),
        }))
        .filter((l) => l.id);
      // Newest accepted first if the icons say so, otherwise just newest first.
      links.sort((x, y) => Number(y.full) - Number(x.full) || y.id - x.id);
      for (const l of links.slice(0, 6)) {
        await C.sleep(1500);
        const r = parseResult(C.parseHTML(await C.fetchText(`/problemset/result/${l.id}/`)));
        if (!r.accepted || !r.code) continue;
        return {
          platform: P,
          submissionId: String(l.id),
          problemId: c.problemId,
          name: r.taskName || c.name,
          url: `https://cses.fi/problemset/task/${c.problemId}`,
          difficulty: null,
          tags: c.section ? [c.section] : [],
          language: r.language,
          code: r.code,
          solvedAt: r.time || null,
        };
      }
      return null;
    },
  });

  const m = /^\/problemset\/result\/(\d+)/.exec(location.pathname);
  if (m) handleResult(m[1]).catch(() => {});
})();
