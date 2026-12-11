// Solutions from contests that are still running wait in a "held" list and are pushed after the
// contest ends: publishing during a contest breaks every platform's rules. Pure helpers, unit-tested.

export const HOLD_ALARM = 'cp-sync-release-held';

// item: { key, submission, releaseAt, title }. A newer copy of the same submission replaces the old one.
export function addHeld(held, item) {
  return [...held.filter((h) => h.key !== item.key), item].sort((a, b) => a.releaseAt - b.releaseAt);
}

export function splitDue(held, now) {
  return {
    due: held.filter((h) => h.releaseAt <= now),
    rest: held.filter((h) => h.releaseAt > now),
  };
}

export function nextRelease(held) {
  return held.length ? Math.min(...held.map((h) => h.releaseAt)) : null;
}
