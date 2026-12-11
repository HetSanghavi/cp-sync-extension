// CodeChef: hook.js reports POST /api/ide/submit (code, language id, problem, contest) and its
// response (upid). We poll /api/ide/submit?solution_id=<upid> until the verdict is in, then read the
// name, difficulty rating and tags from /api/contests/<contest>/problems/<code>.
(() => {
  const P = 'codechef';
  const C = globalThis.CPSync;
  const seen = new Set();

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'cp-sync-hook') return;
    if (!/\/api\/ide\/submit\/?(?:[?#]|$)/.test(e.data.url || '') || !e.data.response) return;
    let body = e.data.body;
    let res;
    try {
      if (typeof body === 'string')
        body = body.trim().startsWith('{') ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
      res = JSON.parse(e.data.response);
    } catch {
      return;
    }
    const upid = res?.upid;
    if (!upid || res.status === 'error' || seen.has(upid) || !body?.sourceCode || !body?.problemCode) return;
    seen.add(upid);
    track(String(upid), body).catch((err) => C.toast(`CodeChef sync failed: ${err.message}`, 'error'));
  });

  // user_tags mixes real topics with author handles and contest codes
  // (e.g. ["jay_sharma_adm", "math", "start107"]); computed_tags is clean but often empty.
  function cleanTags(problem) {
    const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []);
    const people = new Set(
      [
        problem.problem_author,
        problem.problem_editorialist,
        problem.problem_tester,
        ...list(problem.problem_display_authors),
        ...list(problem.problem_testers_usernames),
      ]
        .filter(Boolean)
        .map((s) => String(s).trim().toLowerCase()),
    );
    return [...list(problem.user_tags), ...list(problem.computed_tags)].filter((t) => {
      const s = String(t).trim();
      if (!s || people.has(s.toLowerCase())) return false;
      if (/^algorithms?$/i.test(s)) return false;
      if (s.includes('_')) return false; // handles like name_adm
      if (!/\s/.test(s) && /\d/.test(s)) return false; // contest codes (start107) and handles (name76)
      return true;
    });
  }

  // ---------- import past solutions ----------
  // History: /recent/user?page=N&user_handle=<you> (about 13 submissions a page, back to your first).
  // Code: /api/submission-code/<id>; name, difficulty, date: /api/submission-details/<id>.

  // "08:07 PM 01/08/24" (dd/mm/yy) -> ms
  function parseCodeChefTime(text) {
    const m = /(\d{1,2}):(\d{2})\s*(AM|PM)\s+(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i.exec(text || '');
    if (!m) return Date.now(); // "x min ago" style entries are recent
    let h = Number(m[1]) % 12;
    if (/pm/i.test(m[3])) h += 12;
    const y = Number(m[6]) < 100 ? 2000 + Number(m[6]) : Number(m[6]);
    return new Date(y, Number(m[5]) - 1, Number(m[4]), h, Number(m[2])).getTime();
  }

  // Problem data, plus which contest it came from (its `time` block is only that contest's times).
  async function problemMeta(contest, code) {
    for (const c of [...new Set([contest, 'PRACTICE'].filter(Boolean))]) {
      try {
        const p = await C.fetchJSON(
          `/api/contests/${encodeURIComponent(c)}/problems/${encodeURIComponent(code)}`,
          {},
          { retries: 1 },
        );
        if (p?.problem_code || p?.problem_name) return { problem: p, from: c };
      } catch (e) {
        if (e?.refused) throw e;
      }
      await C.sleep(1000);
    }
    return { problem: null, from: null };
  }

  // ---------- contests that are still running ----------
  // A contest problem's data has `time.end_date`; practice problems and courses "end" decades away.
  let runningContests = null;
  async function releaseFor(contest, problem, from) {
    if (!contest || contest === 'PRACTICE') return null;
    if (problem && from === contest) {
      if (problem.is_a_practice_or_college_contest) return null;
      const t = problem.time || {};
      if (t.end_date)
        return C.releaseAfterContest(Number(t.submit_start_date) * 1000, Number(t.end_date) * 1000);
    }
    // No data for this contest: is it in the list of contests running right now?
    try {
      runningContests ||= C.fetchJSON(
        '/api/list/contests/all?sort_by=START&sorting_order=asc&offset=0&mode=all',
      ).then((j) => j.present_contests || []);
      const live = (await runningContests).find((c) =>
        contest.toUpperCase().startsWith(String(c.contest_code).toUpperCase()),
      );
      return live
        ? C.releaseAfterContest(
            Date.parse(live.contest_start_date_iso),
            Date.parse(live.contest_end_date_iso),
          )
        : null;
    } catch (e) {
      runningContests = null;
      if (e?.refused) throw e;
      return Date.now() + 24 * 3600_000; // couldn't tell: wait a day to be safe
    }
  }

  C.registerImporter(P, {
    delay: 2000,
    async list(ctx) {
      const me = await C.fetchJSON('/api/user/me').catch(() => null);
      const handle = me?.user?.username;
      if (!handle) throw new Error('Sign in to CodeChef in this tab first.');
      const out = [];
      for (let page = 0, max = 1; page < max && !ctx.stopped(); page++) {
        const j = await C.fetchJSON(`/recent/user?page=${page}&user_handle=${encodeURIComponent(handle)}`);
        max = Number(j.max_page) || 0;
        const doc = C.parseHTML(j.content || '');
        let rows = 0;
        for (const tr of doc.querySelectorAll('tbody tr')) {
          const sol = tr.querySelector('a[href^="/viewsolution/"]');
          if (!sol) continue;
          rows++;
          const cells = tr.querySelectorAll('td');
          const verdict = cells[2]?.querySelector('[title]')?.getAttribute('title') || '';
          if (verdict.trim().toLowerCase() !== 'accepted') continue;
          const problemId = cells[1]?.textContent.trim();
          if (!problemId || ctx.existing.has(`${P}:${problemId}`)) continue;
          // The problem link includes the contest: /START107D/problems/X, /learn/course/…/LTCPY05/problems/X
          const contestHint =
            (/\/([^/]+)\/problems\/[^/]+\/?$/.exec(
              cells[1]?.querySelector('a')?.getAttribute('href') || '',
            ) || [])[1] || null;
          out.push({
            id: sol.getAttribute('href').split('/').pop(),
            contestHint,
            problemId,
            language: cells[3]?.textContent.trim() || '',
            time: parseCodeChefTime(cells[0]?.getAttribute('title') || cells[0]?.textContent),
            label: problemId,
          });
        }
        ctx.log(`Reading your history: page ${page + 1} of ${max} (${out.length} accepted so far)…`);
        if (!rows) break; // past the last real page
        await C.sleep(2000);
      }
      return out;
    },
    // One request at a time, a second apart.
    async load(c) {
      const codeRes = await C.fetchJSON(`/api/submission-code/${encodeURIComponent(c.id)}`);
      const code = codeRes?.data?.code;
      if (!code) return null;
      await C.sleep(1000);
      const details = await C.soft(C.fetchJSON(`/api/submission-details/${encodeURIComponent(c.id)}`));
      const od = details?.data?.other_details || {};
      const problemCode = od.problemCode || c.problemId;
      const contest = od.contestCode || c.contestHint;
      await C.sleep(1000);
      const { problem, from } = await problemMeta(contest, problemCode);
      const releaseAt = await releaseFor(contest, problem, from);
      const path = od.problemUrl || `/problems/${problemCode}`;
      const lang = codeRes.data.language || {};
      return {
        releaseAt,
        platform: P,
        submissionId: String(c.id),
        problemId: problemCode,
        name: od.problemName || problem?.problem_name || problemCode,
        url: /^https?:/.test(path) ? path : `https://www.codechef.com${path}`,
        difficulty: od.difficultyRating ?? problem?.difficulty_rating ?? null,
        tags: problem ? cleanTags(problem) : [],
        language: lang.full_name || lang.short_name || c.language,
        languageExt: lang.extension || '',
        code,
        solvedAt: Number(od.submissionDate) || c.time,
      };
    },
  });

  async function track(upid, body) {
    if (!(await C.isEnabled(P))) return;
    const result = await C.poll(
      async () => {
        const r = await C.fetchJSON(`/api/ide/submit?solution_id=${encodeURIComponent(upid)}`);
        return r?.result_code && r.result_code !== 'wait' ? r : null;
      },
      { interval: 3000, timeout: 6 * 60_000 },
    );
    if (result?.result_code !== 'accepted') return;

    const contest = body.contestCode || 'PRACTICE';
    const code = body.problemCode;
    const problem = await C.fetchJSON(
      `/api/contests/${encodeURIComponent(contest)}/problems/${encodeURIComponent(code)}`,
    ).catch(() => null);
    const langs = await C.fetchJSON(
      `/api/ide/${encodeURIComponent(contest)}/languages/${encodeURIComponent(code)}`,
    ).catch(() => null);
    const lang = (langs?.languages || []).find((l) => String(l.id) === String(body.language));
    const releaseAt = await releaseFor(contest, problem, problem ? contest : null).catch(
      () => Date.now() + 24 * 3600_000,
    );

    await C.submit({
      releaseAt,
      platform: P,
      submissionId: upid,
      problemId: code,
      name: problem?.problem_name || code,
      url:
        contest === 'PRACTICE'
          ? `https://www.codechef.com/problems/${code}`
          : `https://www.codechef.com/${contest}/problems/${code}`,
      difficulty: problem?.difficulty_rating ?? null,
      tags: problem ? cleanTags(problem) : [],
      language: lang?.full_name || lang?.short_name || '',
      languageExt: lang?.extension || '',
      code: body.sourceCode,
    });
  }
})();
