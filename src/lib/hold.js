// Solutions from running contests are kept here until the contest ends.

export const HOLD_ALARM = 'cp-sync-release-held';

// a newer copy of the same submission replaces the old one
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
