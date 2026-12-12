// Accepted submissions -> one commit containing their solution files and every list they affect.

import {
  DB_PATH,
  PLATFORMS,
  applySubmission,
  buildFiles,
  emptyDb,
  hashCode,
  notePath,
  notesByLang,
  problemKey,
  solutionFileContent,
} from './layout.js';

export class ConflictError extends Error {}

const README_INIT = '# DSA / CP Solutions\n\nSolutions will appear here as you solve problems.\n';

// Reads the branch head and the problem database. With init=true an empty repo gets a first commit.
export async function readRepoState(gh, branchSetting, { init = false } = {}) {
  const repo = await gh.getRepo();
  const branch = branchSetting || repo.default_branch || 'main';

  let head = await gh.getRef(branch);
  if (!head && init) {
    // Brand-new empty repo: the Git Data API refuses to work until there is a first commit.
    await gh.putFile(
      'README.md',
      README_INIT,
      'Initialize repository',
      branch === repo.default_branch ? undefined : branch,
    );
    head = await gh.getRef(branch);
    if (!head) throw new Error(`Branch "${branch}" does not exist in ${repo.full_name || 'the repository'}.`);
  }
  if (!head) return { repo, branch, head: null, commit: null, db: emptyDb() };

  const commit = await gh.getCommit(head);
  const dbText = await gh.readFile(DB_PATH, head);
  let db;
  try {
    db = dbText ? JSON.parse(dbText) : emptyDb();
  } catch {
    throw new Error(`${DB_PATH} in the repo is not valid JSON; fix or delete it and try again.`);
  }
  db.problems ||= {};
  return { repo, branch, head, commit, db };
}

const titleOf = (sub) => `${PLATFORMS[sub.platform].name} ${sub.problemId} - ${sub.name}`;

// AI notes are only needed when the code is new: if the repo already has this exact code and notes
// for it (in this language), asking again would just reword the notes and cause a pointless commit.
export function notesNeeded(db, sub) {
  const entry = db.problems?.[problemKey(sub)];
  return !(notesByLang(entry)[sub.ext] && entry.codeHash?.[sub.ext] === hashCode(sub.code));
}

// notesFor(sub) -> Promise<markdown | null>: called only for submissions that need notes.
export async function commitSubmissions(
  gh,
  branchSetting,
  subs,
  now = new Date(),
  { message, notesFor } = {},
) {
  const { branch, head, commit, db } = await readRepoState(gh, branchSetting, { init: true });
  const previouslyGenerated = new Set(db.generatedFiles || []);

  for (const sub of subs) {
    if (!notesNeeded(db, sub))
      sub.aiNotes = null; // keep the notes already in the repo
    else if (notesFor && !sub.aiNotes) sub.aiNotes = (await notesFor(sub)) || null; // kept across retries
  }

  const applied = subs.map((sub) => ({ sub, ...applySubmission(db, sub, now) }));
  const files = buildFiles(db);
  db.generatedFiles = [...files.keys()].sort();
  for (const a of applied) {
    files.set(a.solutionPath, solutionFileContent(a.sub));
    if (a.sub.aiNotes && a.notePath) files.set(a.notePath, a.sub.aiNotes);
  }
  files.set(DB_PATH, JSON.stringify(db, null, 2) + '\n');

  if (!message) {
    if (applied.length === 1) {
      const { sub, isNewProblem } = applied[0];
      const diff = sub.difficulty != null && sub.difficulty !== '' ? ` (${sub.difficulty})` : '';
      message = `${isNewProblem ? 'Add' : 'Update'} ${titleOf(sub)}${diff}`;
    } else {
      message = `Add ${applied.length} solutions\n\n${applied.map((a) => `- ${titleOf(a.sub)}`).join('\n')}`;
    }
  }
  const result = await writeCommit(gh, { branch, head, commit, files, previouslyGenerated, message });
  return { ...result, branch, applied };
}

// Writes `files` on top of the head commit, removes lists that no longer exist, and moves the branch.
async function writeCommit(gh, { branch, head, commit, files, previouslyGenerated, message }) {
  const writes = [...files].map(([path, content]) => ({ path, mode: '100644', type: 'blob', content }));
  // Lists that no longer have any problems in them (e.g. a problem's tags changed) get removed.
  const deletes = [...previouslyGenerated]
    .filter((p) => !files.has(p))
    .map((path) => ({ path, mode: '100644', type: 'blob', sha: null }));

  let tree;
  try {
    tree = await gh.createTree(commit.tree.sha, [...writes, ...deletes]);
  } catch (e) {
    // A file we meant to delete was already removed by hand; just skip the deletes.
    if (!deletes.length || e.status !== 422) throw e;
    tree = await gh.createTree(commit.tree.sha, writes);
  }
  if (tree.sha === commit.tree.sha) return { changed: false };

  const newCommit = await gh.createCommit(message, tree.sha, [head]);
  try {
    await gh.updateRef(branch, newCommit.sha);
  } catch (e) {
    // Someone (another tab, another device) pushed in between: start over from the new head.
    if (e.status === 422 || e.status === 409) throw new ConflictError(e.message);
    throw e;
  }
  return { changed: true, commitSha: newCommit.sha, commitUrl: newCommit.html_url };
}

// ---------- AI notes for problems already in the repo ----------

// Every solution in the repo that has no AI notes yet, newest first.
export function notesBacklog(db, { skipCodechef = true } = {}) {
  const items = [];
  for (const [key, p] of Object.entries(db.problems || {})) {
    if (skipCodechef && p.platform === 'codechef') continue;
    const notes = notesByLang(p);
    for (const [ext, path] of Object.entries(p.solutions || {})) {
      if (notes[ext]) continue;
      items.push({
        key,
        platform: p.platform,
        id: p.id,
        name: p.name,
        url: p.url,
        difficulty: p.difficulty,
        topics: p.topics || [],
        ext,
        path,
        lastSolvedAt: p.lastSolvedAt || p.lastSolved || '',
      });
    }
  }
  return items.sort((a, b) => String(b.lastSolvedAt).localeCompare(String(a.lastSolvedAt)));
}

// items: [{ key, ext, markdown }] -> one commit adding those notes files and the notes links.
export async function commitNotes(gh, branchSetting, items) {
  const { branch, head, commit, db } = await readRepoState(gh, branchSetting);
  if (!head) throw new Error('The repository is empty.');
  const previouslyGenerated = new Set(db.generatedFiles || []);
  const noteFiles = new Map();
  const added = [];
  for (const it of items) {
    const entry = db.problems[it.key];
    if (!entry?.solutions?.[it.ext] || !it.markdown) continue;
    const path = notePath({ platform: entry.platform, problemId: entry.id, name: entry.name, ext: it.ext });
    const notes = notesByLang(entry);
    notes[it.ext] = path;
    delete notes['']; // the old one-per-problem notes are replaced by per-language ones
    entry.notes = notes;
    noteFiles.set(path, it.markdown);
    added.push(`${PLATFORMS[entry.platform].name} ${entry.id} - ${entry.name} (${it.ext})`);
  }
  if (!added.length) return { changed: false, branch, added: 0 };

  const files = buildFiles(db);
  db.generatedFiles = [...files.keys()].sort();
  for (const [path, content] of noteFiles) files.set(path, content);
  files.set(DB_PATH, JSON.stringify(db, null, 2) + '\n');
  const n = added.length;
  const message = `Add AI notes for ${n} past problem${n === 1 ? '' : 's'}\n\n${added.map((a) => `- ${a}`).join('\n')}`;
  const result = await writeCommit(gh, { branch, head, commit, files, previouslyGenerated, message });
  return { ...result, branch, added: n };
}

export async function commitSubmission(gh, branchSetting, sub, now = new Date(), options = {}) {
  const r = await commitSubmissions(gh, branchSetting, [sub], now, options);
  const a = r.applied[0];
  return {
    changed: r.changed,
    title: titleOf(sub),
    branch: r.branch,
    solutionPath: a.solutionPath,
    isNewProblem: a.isNewProblem,
    commitSha: r.commitSha,
    commitUrl: r.commitUrl,
  };
}

// ---------- AtCoder difficulty ----------
// AtCoder shows no difficulty on problems; AtCoder Problems (kenkoooo.com) publishes estimates.

let atcoderModels = null;
let atcoderModelsAt = 0;

export async function atcoderDifficulty(taskId, fetchImpl = fetch) {
  try {
    if (!atcoderModels || Date.now() - atcoderModelsAt > 6 * 3600_000) {
      const res = await fetchImpl('https://kenkoooo.com/atcoder/resources/problem-models.json');
      if (!res.ok) return null;
      atcoderModels = await res.json();
      atcoderModelsAt = Date.now();
    }
    const d = atcoderModels?.[taskId]?.difficulty;
    if (typeof d !== 'number') return null;
    // Same clipping AtCoder Problems uses so very easy problems don't show negative numbers.
    return Math.round(d >= 400 ? d : 400 / Math.exp(1 - d / 400));
  } catch {
    return null;
  }
}
