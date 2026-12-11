// AtCoder: when the submit form is sent we remember the contest and task. On the next page we find
// the newest submission for that task, poll its detail page until judging finishes, and on AC read
// the code, task name and language from it. Difficulty is added later from AtCoder Problems.
(() => {
  const P = 'atcoder';
  const C = globalThis.CPSync;
  const FINAL = /^(AC|WA|TLE|MLE|RE|CE|OLE|IE|QLE)$/;

  window.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.querySelector('[name="data.TaskScreenName"]')) return;
    const contest = (/^\/contests\/([^/]+)/.exec(location.pathname) || [])[1];
    if (!contest) return;
    const fd = new FormData(form);
    C.setPending(P, {
      contest,
      task: String(fd.get('data.TaskScreenName') || ''),
      code: String(fd.get('sourceCode') || ''),
    }).catch(() => {});
  });

  // "2024-05-04 21:00:42+0900" -> Date
  function parseTime(text) {
    const m = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*([+-]\d{2}):?(\d{2})/.exec(text || '');
    return m ? new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`).getTime() : null;
  }

  // The detail page's labels are English or Japanese depending on the user's AtCoder language.
  const LABELS = {
    'submission time': 'time',
    提出日時: 'time',
    task: 'task',
    問題: 'task',
    language: 'language',
    言語: 'language',
    status: 'status',
    結果: 'status',
  };

  function parseSubmission(doc) {
    const rows = {};
    for (const tr of doc.querySelectorAll('table tr')) {
      const th = tr.querySelector('th');
      const td = tr.querySelector('td');
      const key = th && LABELS[th.textContent.trim().toLowerCase()];
      if (key && td && !rows[key]) rows[key] = td;
    }
    const status = (doc.querySelector('#judge-status') || rows.status)?.textContent.trim() || '';
    const taskLink = rows.task?.querySelector('a[href*="/tasks/"]');
    const taskId = (/\/tasks\/([^/?#]+)/.exec(taskLink?.getAttribute('href') || '') || [])[1];
    return {
      status,
      final: FINAL.test(status),
      taskId,
      taskName: (taskLink?.textContent || '').trim().replace(/^[A-Za-z0-9]+\s*-\s*/, ''),
      language: rows.language?.textContent.trim() || '',
      code: doc.querySelector('#submission-code')?.textContent || '',
      time: parseTime(rows.time?.textContent),
    };
  }

  async function resume() {
    const pending = await C.getPending(P);
    if (!pending?.contest || !(await C.isEnabled(P))) return;
    const { contest, task } = pending;
    const escaped = contest.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    const idRe = new RegExp(`^/contests/${escaped}/submissions/(\\d+)$`);

    const subId = await C.poll(
      async () => {
        const q = task ? `?f.Task=${encodeURIComponent(task)}` : '';
        const doc = C.parseHTML(await C.fetchText(`/contests/${contest}/submissions/me${q}`));
        const ids = [...doc.querySelectorAll('a[href]')]
          .map((a) => (idRe.exec(a.getAttribute('href')) || [])[1])
          .filter(Boolean)
          .map(Number);
        return ids.length ? Math.max(...ids) : null;
      },
      { interval: 3000, timeout: 60_000 },
    );
    if (!subId || (await C.wasProcessed(P, subId))) {
      await C.clearPending(P, pending.updated);
      return;
    }

    const info = await C.poll(
      async () => {
        const s = parseSubmission(
          C.parseHTML(await C.fetchText(`/contests/${contest}/submissions/${subId}`)),
        );
        return s.final ? s : null;
      },
      { interval: 3000, timeout: 8 * 60_000 },
    );
    await C.clearPending(P, pending.updated);
    if (!info) return;
    if (info.time && info.time < pending.since - 5 * 60_000) return; // an older submission, not this one
    await C.markProcessed(P, subId);
    if (info.status !== 'AC' || !info.taskId) return;

    await C.submit({
      platform: P,
      submissionId: String(subId),
      problemId: info.taskId,
      name: info.taskName || info.taskId,
      url: `https://atcoder.jp/contests/${contest}/tasks/${info.taskId}`,
      difficulty: null,
      tags: [],
      language: info.language,
      code: info.code || pending.code,
      releaseAt: await releaseFor(contest),
    });
  }

  // ---------- contests that are still running ----------
  // Every contest page has `startTime = moment("…")` and `endTime = moment("…")` in its script.
  const contestTimes = {};
  function timesOf(contest) {
    contestTimes[contest] ||= (async () => {
      const here = location.pathname.startsWith(`/contests/${contest}`)
        ? document.documentElement.innerHTML
        : null;
      const html =
        here && /endTime\s*=\s*moment/.test(here) ? here : await C.fetchText(`/contests/${contest}`);
      const start = Date.parse((html.match(/startTime\s*=\s*moment\(\s*"([^"]+)"/) || [])[1] || '');
      const end = Date.parse((html.match(/endTime\s*=\s*moment\(\s*"([^"]+)"/) || [])[1] || '');
      if (!Number.isFinite(end)) throw new Error('no contest times on the page');
      return { start, end };
    })().catch((e) => {
      delete contestTimes[contest];
      throw e;
    });
    return contestTimes[contest];
  }

  async function releaseFor(contest) {
    try {
      const { start, end } = await timesOf(contest);
      return C.releaseAfterContest(start, end);
    } catch (e) {
      if (e?.refused) throw e;
      return Date.now() + 24 * 3600_000; // couldn't tell: wait a day to be safe
    }
  }

  // ---------- import past solutions ----------
  // The list of your accepted submissions comes from AtCoder Problems (kenkoooo.com), fetched by the
  // extension's background worker; the code comes from each submission's page here, with your login.
  C.registerImporter(P, {
    delay: 2000,
    async list(ctx) {
      const user = (document.documentElement.innerHTML.match(/userScreenName\s*=\s*"([^"]*)"/) || [])[1];
      if (!user) throw new Error('Sign in to AtCoder in this tab first.');
      ctx.log(`Reading the submission list of ${user} from AtCoder Problems…`);
      const r = await C.bg({ type: 'atcoderHistory', user });
      if (!r.ok) throw new Error(r.error);
      return r.submissions
        .filter((s) => !ctx.existing.has(`${P}:${s.problemId}`))
        .map((s) => ({
          ...s,
          label: `${s.problemId} - ${s.name || ''}`,
          // Contest missing from AtCoder Problems' list (very new): look it up on atcoder.jp in load().
          releaseAt: s.contestEnd ? C.releaseAfterContest(s.contestStart, s.contestEnd) : undefined,
        }));
    },
    async load(c) {
      const releaseAt = c.releaseAt !== undefined ? c.releaseAt : await releaseFor(c.contest);
      const info = parseSubmission(
        C.parseHTML(await C.fetchText(`/contests/${c.contest}/submissions/${c.id}`)),
      );
      if (!info.code) return null;
      return {
        releaseAt,
        platform: P,
        submissionId: String(c.id),
        problemId: c.problemId,
        name: c.name || info.taskName || c.problemId,
        url: `https://atcoder.jp/contests/${c.contest}/tasks/${c.problemId}`,
        difficulty: null,
        tags: [],
        language: info.language || c.language,
        code: info.code,
        solvedAt: c.time,
      };
    },
  });

  resume().catch(() => {});
})();
