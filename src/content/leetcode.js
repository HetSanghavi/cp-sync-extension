// LeetCode: hook.js reports the submit call (code, language, submission id); we poll the
// verdict ourselves, and on "Accepted" fetch the title, difficulty and topic tags via GraphQL.
(() => {
  const P = 'leetcode';
  const C = globalThis.CPSync;
  const seen = new Set();

  const QUESTION = `query cpSyncQuestion($titleSlug: String!) {
    question(titleSlug: $titleSlug) { questionFrontendId title titleSlug difficulty topicTags { name } }
  }`;

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'cp-sync-hook') return;
    const m = /\/problems\/([^/]+)\/submit\/?(?:[?#]|$)/.exec(e.data.url || '');
    if (!m || !e.data.response) return;
    let req, res;
    try {
      req = typeof e.data.body === 'string' ? JSON.parse(e.data.body) : e.data.body;
      res = JSON.parse(e.data.response);
    } catch {
      return;
    }
    const id = res?.submission_id;
    if (!id || seen.has(id) || !req?.typed_code) return;
    seen.add(id);
    // Contest submissions go to /contest/api/<contest>/problems/<slug>/submit/
    const contest = (/\/contest\/api\/([^/]+)\/problems\//.exec(e.data.url) || [])[1] || null;
    track(m[1], String(id), req, contest).catch((err) =>
      C.toast(`LeetCode sync failed: ${err.message}`, 'error'),
    );
  });

  // Held until 15 minutes after the contest ends. Unknown end: wait 3 hours (contests last 90 minutes).
  async function contestRelease(contest) {
    try {
      const info = await C.fetchJSON(`/contest/api/info/${encodeURIComponent(contest)}/`);
      const start = Number(info?.contest?.start_time) * 1000;
      const duration = Number(info?.contest?.duration) * 1000;
      if (!start || !duration) throw new Error('no contest times');
      return C.releaseAfterContest(start, start + duration);
    } catch {
      return Date.now() + 3 * 3600_000;
    }
  }

  async function track(slug, id, req, contest) {
    if (!(await C.isEnabled(P))) return;
    const check = await C.poll(
      async () => {
        const r = await C.fetchJSON(`/submissions/detail/${id}/check/`);
        return r?.state === 'SUCCESS' ? r : null;
      },
      { interval: 1500, timeout: 5 * 60_000 },
    );
    if (!check) return;
    if (check.status_msg !== 'Accepted' && check.status_code !== 10) return;

    const releaseAt = contest ? await contestRelease(contest) : null;
    const q = await question(slug);
    await C.submit({
      releaseAt,
      platform: P,
      submissionId: id,
      problemId: q?.questionFrontendId || slug,
      name: q?.title || slug,
      url: `https://leetcode.com/problems/${slug}/`,
      difficulty: q?.difficulty || null,
      tags: (q?.topicTags || []).map((t) => t.name),
      language: req.lang,
      code: req.typed_code,
    });
  }

  async function gql(query, variables) {
    const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1];
    return C.fetchJSON('/graphql/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrftoken': csrf } : {}) },
      body: JSON.stringify({ query, variables }),
    });
  }

  async function question(slug) {
    try {
      return (await gql(QUESTION, { titleSlug: slug }))?.data?.question || null;
    } catch {
      return null;
    }
  }

  // ---------- import past solutions ----------
  // 1) userProgressQuestionList: every problem you've solved, with difficulty and topics
  // 2) questionSubmissionList(status: 10): your accepted submissions for each new problem
  // 3) submissionDetails: the code of the ones being imported
  const PROGRESS = `query cpSyncProgress($filters: UserProgressQuestionListInput) {
    userProgressQuestionList(filters: $filters) {
      totalNum
      questions { frontendId title titleSlug difficulty topicTags { name } questionStatus lastResult }
    }
  }`;
  const AC_SUBMISSIONS = `query cpSyncAcSubmissions($questionSlug: String!, $offset: Int!, $limit: Int!) {
    questionSubmissionList(questionSlug: $questionSlug, offset: $offset, limit: $limit, status: 10) {
      submissions { id lang timestamp statusDisplay }
    }
  }`;
  const DETAILS = `query cpSyncSubmission($id: Int!) {
    submissionDetails(submissionId: $id) { code timestamp statusCode lang { name } }
  }`;
  const PAGE = 50;
  const titleCase = (d) => (d ? d.charAt(0).toUpperCase() + d.slice(1).toLowerCase() : null);

  // LeetCode's terms forbid scraping, so the import goes slowly: about one request every 3 seconds.
  C.registerImporter(P, {
    delay: 3000,
    async list(ctx) {
      const solved = [];
      for (let skip = 0; !ctx.stopped(); skip += PAGE) {
        const page = (await gql(PROGRESS, { filters: { skip, limit: PAGE } }))?.data
          ?.userProgressQuestionList;
        if (!page) throw new Error('Sign in to LeetCode in this tab first.');
        const qs = page.questions || [];
        solved.push(
          ...qs.filter((q) => /solved/i.test(q.questionStatus || '') || /^ac$/i.test(q.lastResult || '')),
        );
        ctx.log(`Found ${solved.length} solved problems so far…`);
        if (!qs.length || skip + PAGE >= (page.totalNum || 0)) break;
        await C.sleep(3000);
      }
      const todo = solved.filter((q) => !ctx.existing.has(`${P}:${q.frontendId}`));
      const out = [];
      for (let i = 0; i < todo.length && !ctx.stopped(); i++) {
        const q = todo[i];
        ctx.log(`Looking up your accepted submissions: ${i + 1} of ${todo.length} (${q.title})`);
        const r = await C.soft(gql(AC_SUBMISSIONS, { questionSlug: q.titleSlug, offset: 0, limit: 20 }));
        for (const s of r?.data?.questionSubmissionList?.submissions || []) {
          if (s.statusDisplay && s.statusDisplay !== 'Accepted') continue;
          const time = Number(s.timestamp) * 1000;
          // Contest problems are only listed after the contest, but a solution from the last 3 hours
          // could be from one that just ran: hold it until then (weekly contests last 90 minutes).
          const releaseAt = time + 3 * 3600_000 > Date.now() ? time + 3 * 3600_000 : null;
          out.push({
            id: s.id,
            problemId: q.frontendId,
            language: s.lang,
            time,
            releaseAt,
            label: `${q.frontendId}. ${q.title}`,
            q,
          });
        }
        await C.sleep(3000);
      }
      return out;
    },
    async load(c) {
      const d = (await gql(DETAILS, { id: Number(c.id) }))?.data?.submissionDetails;
      if (!d?.code) return null;
      return {
        platform: P,
        submissionId: String(c.id),
        problemId: c.q.frontendId,
        name: c.q.title,
        url: `https://leetcode.com/problems/${c.q.titleSlug}/`,
        difficulty: titleCase(c.q.difficulty),
        tags: (c.q.topicTags || []).map((t) => t.name),
        language: d.lang?.name || c.language,
        code: d.code,
        solvedAt: c.time,
        releaseAt: c.releaseAt,
      };
    },
  });
})();
