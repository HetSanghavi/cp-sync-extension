// Decides which past submissions to import: for every problem not yet in the repo, the latest
// accepted submission in each language. Pure, so it can be unit-tested.

import { extForLanguage } from './languages.js';

// candidates: [{ id, problemId, language, time }]
export function planImport(db, platform, candidates, syncedIds = new Set()) {
  const best = new Map();
  const alreadyThere = new Set();
  for (const c of candidates) {
    const key = `${platform}:${c.problemId}`;
    if (db.problems?.[key]) {
      alreadyThere.add(key);
      continue;
    }
    if (syncedIds.has(`${platform}:${c.id}`)) continue;
    const slot = `${key}|${extForLanguage(c.language)}`;
    const cur = best.get(slot);
    const newer =
      !cur ||
      c.time > cur.time ||
      (c.time === cur.time && String(c.id).localeCompare(String(cur.id), undefined, { numeric: true }) > 0);
    if (newer) best.set(slot, c);
  }
  const chosen = [...best.values()].sort((a, b) => a.time - b.time);
  return {
    ids: chosen.map((c) => String(c.id)),
    problems: new Set(chosen.map((c) => c.problemId)).size,
    alreadyThere: alreadyThere.size,
  };
}
