// Codeforces: when a submit form is sent we remember it (plus the code, as a fallback). On the
// page Codeforces redirects to, we poll the public API (user.status) for the verdict; it also gives
// the problem's name, rating and tags. The code itself is read from the submission page.
(() => {
  const P = 'codeforces';
  const C = globalThis.CPSync;

  // Bubble phase on window, so Codeforces' own handler has already copied the editor into the form.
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
        await C.sleep(5000); // API hiccup or the 1-request-per-2-seconds limit
        continue;
      }
      if (!subs.length) {
        if (Date.now() - start > 90_000) break; // the submit never went through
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

  // ---------- contests that are still running ----------
  // contest.list gives every contest's phase. A solution from a contest that isn't FINISHED is held
  // until 2 hours after the end (system tests), or 13 hours for Educational / Div. 3 / Div. 4 rounds
  // ("ICPC" type), which have a 12-hour open hacking phase.
  const contestLists = {};
  function contestMap(gym) {
    contestLists[gym] ||= (async () => {
      await C.sleep(2100); // the API allows one call every 2 seconds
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
    // Contest not in the public list (private gym, mashup) or the list couldn't be read: if this was
    // an official or unofficial contest entry, wait a day to be safe.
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

  // Builds the submission sent to GitHub from a user.status entry.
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

  // ---------- import past solutions ----------
  C.registerImporter(P, {
    delay: 3000, // Codeforces is strict about request rates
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
