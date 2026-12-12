// Decides where everything lives in the GitHub repo and renders the Markdown lists.
//
//   Solutions/<Platform>/<id> - <name>.<ext>        code, with problem name + link on top
//   Platforms/<Platform>/By Rating/<bucket>.md       problem name + link, per rating
//   Platforms/<Platform>/By Topic/<topic>.md         problem name + link, per topic
//   All Problems/By Platform/<Platform>.md           every problem from one platform
//   All Problems/By Topic/<topic>.md                 every problem with that topic, all platforms
//
// A small database (.cp-sync/problems.json) is kept in the repo, and every list is rebuilt
// from it on each sync, so the lists can never drift out of step with each other.

import { extForLanguage, stripHeader, withHeader } from './languages.js';
import { normalizeTopics } from './topics.js';

export const ROOT = {
  solutions: 'Solutions',
  platforms: 'Platforms',
  all: 'All Problems',
};
export const DB_PATH = '.cp-sync/problems.json';

export const PLATFORMS = {
  codeforces: { name: 'Codeforces', ratingLabel: 'Rating', hasRating: true },
  leetcode: { name: 'LeetCode', ratingLabel: 'Difficulty', hasRating: true },
  codechef: { name: 'CodeChef', ratingLabel: 'Difficulty rating', hasRating: true },
  atcoder: { name: 'AtCoder', ratingLabel: 'Difficulty (estimated)', hasRating: true },
  cses: { name: 'CSES', ratingLabel: null, hasRating: false },
};
const PLATFORM_ORDER = Object.keys(PLATFORMS);
const LEETCODE_ORDER = { Easy: 1, Medium: 2, Hard: 3 };
const ATCODER_COLORS = ['Gray', 'Brown', 'Green', 'Cyan', 'Blue', 'Yellow', 'Orange', 'Red'];
export const UNRATED = 'Unrated';

const pad4 = (n) => String(n).padStart(4, '0');

export function emptyDb() {
  return { version: 1, problems: {}, generatedFiles: [] };
}

// ---------- ratings ----------

export function ratingBucket(platform, difficulty) {
  if (!PLATFORMS[platform]?.hasRating) return null;
  if (platform === 'leetcode') return LEETCODE_ORDER[difficulty] ? difficulty : UNRATED;
  const n = Number(difficulty);
  if (difficulty == null || difficulty === '' || !Number.isFinite(n) || n <= 0) return UNRATED;
  if (platform === 'codeforces') return pad4(Math.round(n));
  if (platform === 'codechef') {
    const lo = Math.floor(n / 100) * 100;
    return `${pad4(lo)}-${pad4(lo + 99)}`;
  }
  if (platform === 'atcoder') {
    const i = Math.min(7, Math.floor(n / 400));
    return i === 7 ? '2800+ Red' : `${pad4(i * 400)}-${pad4(i * 400 + 399)} ${ATCODER_COLORS[i]}`;
  }
  return UNRATED;
}

function difficultyKey(p) {
  if (p.platform === 'leetcode') return LEETCODE_ORDER[p.difficulty] ?? 99;
  const n = Number(p.difficulty);
  return p.difficulty != null && Number.isFinite(n) && n > 0 ? n : Number.MAX_SAFE_INTEGER;
}

function bucketKey(bucket) {
  if (bucket === UNRATED) return Number.MAX_SAFE_INTEGER;
  if (LEETCODE_ORDER[bucket]) return LEETCODE_ORDER[bucket];
  return parseInt(bucket, 10);
}

// ---------- names & paths ----------

export function sanitizeSegment(s, max = 90) {
  const clean = String(s)
    .replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, max)
    .trim();
  return clean || 'untitled';
}

function displayName(p) {
  return `${p.id} - ${p.name}`;
}

export function solutionPath(sub) {
  const platformName = PLATFORMS[sub.platform].name;
  const id = sub.platform === 'leetcode' && /^\d+$/.test(sub.problemId) ? pad4(sub.problemId) : sub.problemId;
  return `${ROOT.solutions}/${platformName}/${sanitizeSegment(`${id} - ${sub.name}`)}.${sub.ext}`;
}

// AI notes sit right next to the solution they're about, one per language:
// "Solutions/LeetCode/0001 - Two Sum.cpp" -> "Solutions/LeetCode/0001 - Two Sum.cpp.md".
export function notePath(sub) {
  return `${solutionPath(sub)}.md`;
}

// A problem's notes as { ext: path }. An older single path (one notes file per problem) is kept under ''.
export function notesByLang(entry) {
  const n = entry?.notes;
  if (!n) return {};
  return typeof n === 'string' ? { '': n } : { ...n };
}

const headerLines = (problemId, name, url) => [`Problem: ${problemId} - ${name}`, `Link: ${url}`];

export function solutionFileContent(sub) {
  return withHeader(sub.ext, sub.code, headerLines(sub.problemId, sub.name, sub.url));
}

// Your code back from a solution file in the repo (without the "Problem / Link" header we added).
export function codeFromSolutionFile(entry, ext, text) {
  return stripHeader(ext, text, headerLines(entry.id, entry.name, entry.url));
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

function relLink(fromFile, toPath) {
  const depth = fromFile.split('/').length - 1;
  return '../'.repeat(depth) + encodePath(toPath);
}

// ---------- applying a submission ----------

// `raw` comes from a content script. Returns the cleaned-up submission used everywhere else.
export function prepareSubmission(raw) {
  if (!PLATFORMS[raw.platform]) throw new Error(`Unknown platform: ${raw.platform}`);
  for (const f of ['problemId', 'name', 'url', 'code']) {
    if (!raw[f] || !String(raw[f]).trim()) throw new Error(`Submission is missing "${f}"`);
  }
  const ext = raw.ext || extForLanguage(raw.language, raw.languageExt);
  let difficulty = raw.difficulty ?? null;
  if (raw.platform !== 'leetcode' && difficulty != null) {
    const n = Number(difficulty);
    difficulty = Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  }
  return {
    platform: raw.platform,
    submissionId: String(raw.submissionId ?? ''),
    problemId: String(raw.problemId).trim(),
    name: String(raw.name).trim().replace(/\s+/g, ' '),
    url: String(raw.url).trim(),
    difficulty,
    topics: normalizeTopics(raw.tags),
    language: String(raw.language || ''),
    ext,
    code: String(raw.code),
    aiNotes: typeof raw.aiNotes === 'string' && raw.aiNotes.trim() ? raw.aiNotes : null,
    // Imported (past) submissions carry their original time so the "Solved" dates are right.
    solvedAt: Number.isFinite(Number(raw.solvedAt)) && Number(raw.solvedAt) > 0 ? Number(raw.solvedAt) : null,
  };
}

export function problemKey(sub) {
  return `${sub.platform}:${sub.problemId}`;
}

// Small, fast string hash (FNV-1a) — only used to notice "same code submitted again".
export function hashCode(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function localDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Mutates db. Returns what changed.
export function applySubmission(db, sub, now = new Date()) {
  const when = sub.solvedAt ? new Date(sub.solvedAt) : now;
  const date = localDate(when);
  const at = when.toISOString();
  const key = problemKey(sub);
  const existing = db.problems[key];
  const path = solutionPath(sub);
  const nPath = sub.aiNotes ? notePath(sub) : null;
  const notes = notesByLang(existing);
  if (nPath) {
    notes[sub.ext] = nPath;
    delete notes['']; // the old one-per-problem notes are replaced by per-language ones
  }
  const solutions = { ...(existing?.solutions || {}) };
  solutions[sub.ext] = path;
  const hash = hashCode(sub.code);
  // Re-submitting identical code keeps the old dates, so nothing changes and no commit is made.
  const sameCode = existing?.solutions?.[sub.ext] === path && existing?.codeHash?.[sub.ext] === hash;
  db.problems[key] = {
    platform: sub.platform,
    id: sub.problemId,
    name: sub.name,
    url: sub.url,
    difficulty: sub.difficulty,
    topics: sub.topics,
    solutions,
    ...(Object.keys(notes).length ? { notes } : {}),
    codeHash: { ...(existing?.codeHash || {}), [sub.ext]: hash },
    firstSolved: existing?.firstSolved && existing.firstSolved < date ? existing.firstSolved : date,
    lastSolved: sameCode || (existing?.lastSolved || '') > date ? existing.lastSolved : date,
    lastSolvedAt: sameCode || (existing?.lastSolvedAt || '') > at ? existing.lastSolvedAt : at,
  };
  return { isNewProblem: !existing, solutionPath: path, notePath: nPath, entry: db.problems[key] };
}

// ---------- rendering ----------

const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\[/g, '\\[').replace(/\]/g, '\\]');

function difficultyCell(p) {
  if (!PLATFORMS[p.platform].hasRating) return '—';
  return p.difficulty == null || p.difficulty === '' ? '—' : esc(p.difficulty);
}

// "[cpp] · [notes]" for one language; "[cpp] · [cpp notes] · [py] · [py notes]" for several.
function solutionCell(fromFile, p) {
  const notes = notesByLang(p);
  const exts = Object.keys(p.solutions || {}).sort();
  const links = [];
  for (const ext of exts) {
    links.push(`[${ext}](${relLink(fromFile, p.solutions[ext])})`);
    if (notes[ext])
      links.push(`[${exts.length > 1 ? `${ext} notes` : 'notes'}](${relLink(fromFile, notes[ext])})`);
  }
  if (notes['']) links.push(`[notes](${relLink(fromFile, notes[''])})`);
  return links.join(' · ');
}

function table(fromFile, problems, { showPlatform }) {
  const head = ['#', 'Problem'];
  if (showPlatform) head.push('Platform');
  head.push('Difficulty', 'Topics', 'Solution', 'Solved');
  const lines = [`| ${head.join(' | ')} |`, `|${head.map((h, i) => (i === 0 ? '--:' : '---')).join('|')}|`];
  problems.forEach((p, i) => {
    const row = [String(i + 1), `[${esc(displayName(p))}](${p.url})`];
    if (showPlatform) row.push(PLATFORMS[p.platform].name);
    row.push(difficultyCell(p), esc(p.topics.join(', ')), solutionCell(fromFile, p), p.firstSolved || '');
    lines.push(`| ${row.join(' | ')} |`);
  });
  return lines.join('\n');
}

function byDifficulty(a, b) {
  return (
    PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform) ||
    difficultyKey(a) - difficultyKey(b) ||
    a.id.localeCompare(b.id, undefined, { numeric: true })
  );
}

function listFile(path, title, problems, { showPlatform = false, note = '' } = {}) {
  const sorted = [...problems].sort(byDifficulty);
  const count = `${sorted.length} problem${sorted.length === 1 ? '' : 's'}`;
  return `# ${title}\n\n${note ? `${note}\n\n` : ''}${count}\n\n${table(path, sorted, { showPlatform })}\n`;
}

function groupBy(items, keysOf) {
  const m = new Map();
  for (const it of items) {
    for (const k of keysOf(it)) {
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(it);
    }
  }
  return m;
}

function indexTable(fromFile, label, entries) {
  const lines = [`| ${label} | Solved |`, '|---|--:|'];
  for (const [name, path, n] of entries) lines.push(`| [${esc(name)}](${relLink(fromFile, path)}) | ${n} |`);
  return lines.join('\n');
}

const byName = ([a], [b]) => a.localeCompare(b);

// Returns Map<path, markdown> of every generated list file (solutions and the DB are not included).
export function buildFiles(db) {
  const files = new Map();
  const all = Object.values(db.problems);
  const perPlatform = groupBy(all, (p) => [p.platform]);
  const platformsPresent = PLATFORM_ORDER.filter((k) => perPlatform.has(k));

  // 2) Platforms/<Platform>/By Rating + By Topic
  for (const key of platformsPresent) {
    const meta = PLATFORMS[key];
    const problems = perPlatform.get(key);
    const base = `${ROOT.platforms}/${meta.name}`;
    const ratingIndex = [];
    const topicIndex = [];

    if (meta.hasRating) {
      const buckets = groupBy(problems, (p) => [ratingBucket(key, p.difficulty)]);
      for (const [bucket, list] of [...buckets].sort(([a], [b]) => bucketKey(a) - bucketKey(b))) {
        const path = `${base}/By Rating/${sanitizeSegment(bucket)}.md`;
        files.set(
          path,
          listFile(path, `${meta.name} — ${meta.ratingLabel}: ${bucket}`, list, {
            note:
              key === 'atcoder'
                ? 'Difficulty is the estimate published by AtCoder Problems (kenkoooo.com).'
                : '',
          }),
        );
        ratingIndex.push([bucket, path, list.length]);
      }
    }
    const topics = groupBy(problems, (p) => p.topics);
    for (const [topic, list] of [...topics].sort(byName)) {
      const path = `${base}/By Topic/${sanitizeSegment(topic)}.md`;
      files.set(path, listFile(path, `${meta.name} — ${topic}`, list));
      topicIndex.push([topic, path, list.length]);
    }

    const readme = `${base}/README.md`;
    files.set(
      readme,
      `# ${meta.name}\n\n${problems.length} solved\n\n` +
        (meta.hasRating
          ? `## By ${meta.ratingLabel}\n\n${indexTable(readme, meta.ratingLabel, ratingIndex)}\n\n`
          : '') +
        `## By Topic\n\n${indexTable(readme, 'Topic', topicIndex)}\n`,
    );
  }

  // 3) All Problems/By Platform + By Topic
  const platformIndex = [];
  for (const key of platformsPresent) {
    const meta = PLATFORMS[key];
    const path = `${ROOT.all}/By Platform/${meta.name}.md`;
    files.set(path, listFile(path, `All problems — ${meta.name}`, perPlatform.get(key)));
    platformIndex.push([meta.name, path, perPlatform.get(key).length]);
  }
  const topicIndex = [];
  for (const [topic, list] of [...groupBy(all, (p) => p.topics)].sort(byName)) {
    const path = `${ROOT.all}/By Topic/${sanitizeSegment(topic)}.md`;
    files.set(path, listFile(path, `All problems — ${topic}`, list, { showPlatform: true }));
    topicIndex.push([topic, path, list.length]);
  }
  const allReadme = `${ROOT.all}/README.md`;
  files.set(
    allReadme,
    `# All Problems\n\n${all.length} solved across ${platformsPresent.length} platform${platformsPresent.length === 1 ? '' : 's'}\n\n` +
      `## By Platform\n\n${indexTable(allReadme, 'Platform', platformIndex)}\n\n` +
      `## By Topic\n\n${indexTable(allReadme, 'Topic', topicIndex)}\n`,
  );

  // Repo front page
  const recent = [...all]
    .sort((a, b) =>
      (b.lastSolvedAt || b.lastSolved || '').localeCompare(a.lastSolvedAt || a.lastSolved || ''),
    )
    .slice(0, 10);
  const statRows = platformsPresent
    .map(
      (k) =>
        `| [${PLATFORMS[k].name}](${encodePath(`${ROOT.platforms}/${PLATFORMS[k].name}`)}) | ${perPlatform.get(k).length} |`,
    )
    .join('\n');
  files.set(
    'README.md',
    `# DSA / CP Solutions\n\n` +
      `Every accepted solution is pushed here automatically by the CP Sync browser extension.\n\n` +
      `| Platform | Solved |\n|---|--:|\n${statRows}\n| **Total** | **${all.length}** |\n\n` +
      `## Layout\n\n` +
      `- [\`${ROOT.solutions}/\`](${encodePath(ROOT.solutions)}) — the code for every solved problem, with the problem name and link at the top` +
      (all.some((p) => Object.keys(notesByLang(p)).length)
        ? `; next to a solution, a \`.md\` file with the same name holds its AI notes (approach, complexity, optimal or alternative solution)\n`
        : '\n') +
      `- [\`${ROOT.platforms}/\`](${encodePath(ROOT.platforms)}) — each platform's problems, sorted **By Rating** and **By Topic**\n` +
      `- [\`${ROOT.all}/\`](${encodePath(ROOT.all)}) — every problem, sorted **By Platform** and **By Topic**\n\n` +
      `## Recently solved\n\n${table('README.md', recent, { showPlatform: true })}\n`,
  );

  return files;
}
