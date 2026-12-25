// Remembers the submit form, then polls user.status for the verdict.
// The code is read from the submission page.
(() => {
  const P = 'codeforces';
  const C = globalThis.CPSync;

  // on window, so Codeforces has already copied the editor into the form
  window.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.querySelector('[name="programTypeId"]')) return;
    const fd = new FormData(form);
    const code = fd.get('source');
    C.setPending(P, { code: typeof code === 'string' ? code : '' }).catch(() => {});
  });

  function detectHandle() {
    const a = document.querySelector('#header a[href^="/profile/"], .lang-chooser a[href^="/profile/"]');
    const m = a && /\/profile\/([^/?#]+)/.exec(a.getAttribute('href'));
    return m ? decodeURIComponent(m[1]) : null;
  }

  async function resume() {
    const pending = await C.getPending(P);
    if (!pending || !(await C.isEnabled(P))) return;
    const handle = detectHandle() || (await C.getSetting('cfHandle'));
    if (!handle) {
      C.toast('Could not find your Codeforces handle on this page. Add it in CP Sync settings.', 'error');
      return;
    }

    const since = Math.floor(pending.since / 1000) - 120;
    const start = Date.now();
    while (Date.now() - start < 8 * 60_000) {
      let subs;
      try {
        const r = await C.fetchJSON(`/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=20`);
        if (r.status !== 'OK') throw new Error(r.comment);
        subs = r.result.filter((s) => s.creationTimeSeconds >= since);
      } catch {
        await C.sleep(5000); // API error or rate limit
        continue;
      }
      if (!subs.length) {
        if (Date.now() - start > 90_000) break; // never submitted
        await C.sleep(3000);
        continue;
      }
      for (const s of subs) {
        if (s.verdict === 'OK' && !(await C.wasProcessed(P, s.id))) {
          await C.markProcessed(P, s.id);
          await pushAccepted(s, subs.length === 1 ? pending.code : '');
        }
      }
      if (!subs.some((s) => !s.verdict || s.verdict === 'TESTING')) break;
      await C.sleep(3000);
    }
    await C.clearPending(P, pending.updated);
  }

  async function readCode(s) {
    const cid = s.problem?.contestId ?? s.contestId;
    try {
      const doc = C.parseHTML(
        await C.fetchText(`/${cid >= 100000 ? 'gym' : 'contest'}/${cid}/submission/${s.id}`),
      );
      return doc.querySelector('#program-source-text')?.textContent || '';
    } catch (e) {
      if (e?.refused) throw e;
      return '';
    }
  }

  // Held until 2h after the contest (system tests), 13h for rounds with open hacking.
  const contestLists = {};
  function contestMap(gym) {
    contestLists[gym] ||= (async () => {
      await C.sleep(2100); // API allows one call per 2s
      const r = await C.fetchJSON(`/api/contest.list?gym=${gym}`);
      if (r.status !== 'OK') throw new Error(r.comment || 'contest.list failed');
      return new Map(r.result.map((c) => [c.id, c]));
    })().catch((e) => {
      delete contestLists[gym];
      throw e;
    });
    return contestLists[gym];
  }

  function releaseFor(s, contests) {
    const cid = s.problem?.contestId ?? s.contestId;
    const c = contests?.get(cid);
    if (c) {
      if (c.phase === 'FINISHED') return null;
      const end = (c.startTimeSeconds + c.durationSeconds) * 1000;
      const extra = (c.type === 'ICPC' ? 13 : 2) * 3600_000;
      return Math.max(end + extra, Date.now() + 30 * 60_000);
    }
    // gym, mashup or no contest list: wait a day if it was a contest entry
    const type = s.author?.participantType;
    if (type === 'CONTESTANT' || type === 'OUT_OF_COMPETITION') {
      const release = s.creationTimeSeconds * 1000 + 24 * 3600_000;
      return release > Date.now() ? release : null;
    }
    return null;
  }

  async function releaseForOne(s) {
    const cid = s.problem?.contestId ?? s.contestId;
    try {
      return releaseFor(s, await contestMap(cid >= 100000));
    } catch {
      return releaseFor(s, null);
    }
  }

  function toSubmission(s, code) {
    const p = s.problem || {};
    const cid = p.contestId ?? s.contestId;
    const gym = cid >= 100000;
    return {
      platform: P,
      submissionId: String(s.id),
      problemId: `${cid}${p.index}`,
      name: p.name,
      url: gym
        ? `https://codeforces.com/gym/${cid}/problem/${p.index}`
        : `https://codeforces.com/problemset/problem/${cid}/${p.index}`,
      difficulty: p.rating ?? null,
      tags: p.tags || [],
      language: s.programmingLanguage,
      code,
    };
  }

  async function pushAccepted(s, fallbackCode) {
    const releaseAt = await releaseForOne(s);
    const code = (await readCode(s).catch(() => '')) || fallbackCode;
    if (!code) {
      C.toast(
        `Accepted ${s.problem?.contestId}${s.problem?.index}, but could not read its code from Codeforces.`,
        'error',
      );
      return;
    }
    await C.submit({ ...toSubmission(s, code), releaseAt });
  }

  // Import
  C.registerImporter(P, {
    delay: 3000, // strict rate limits
    async list(ctx) {
      const handle = detectHandle() || (await C.getSetting('cfHandle'));
      if (!handle)
        throw new Error('Sign in to Codeforces in this tab first (or set your handle in CP Sync settings).');
      ctx.log(`Reading the submission list of ${handle}…`);
      const r = await C.fetchJSON(`/api/user.status?handle=${encodeURIComponent(handle)}`);
      if (r.status !== 'OK') throw new Error(r.comment || 'The Codeforces API returned an error.');
      const accepted = r.result.filter(
        (s) => s.verdict === 'OK' && (s.problem?.contestId ?? s.contestId) && s.problem?.index,
      );

      ctx.log('Checking which of your contests have ended…');
      const contests = new Map();
      for (const gym of [false, true]) {
        if (!accepted.some((s) => (s.problem.contestId ?? s.contestId) >= 100000 === gym)) continue;
        try {
          for (const [id, c] of await contestMap(gym)) contests.set(id, c);
        } catch (e) {
          if (e?.refused) throw e;
        }
      }
      return accepted
        .map((s) => {
          const problemId = `${s.problem.contestId ?? s.contestId}${s.problem.index}`;
          return {
            id: s.id,
            problemId,
            language: s.programmingLanguage,
            time: s.creationTimeSeconds * 1000,
            label: `${problemId} - ${s.problem.name}`,
            releaseAt: releaseFor(s, contests.size ? contests : null),
            s,
          };
        })
        .filter((c) => !ctx.existing.has(`${P}:${c.problemId}`));
    },
    async load(c) {
      const code = await readCode(c.s);
      return code ? { ...toSubmission(c.s, code), solvedAt: c.time, releaseAt: c.releaseAt } : null;
    },
  });

  resume().catch(() => {});
})();
