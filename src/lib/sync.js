// Accepted submissions -> one commit containing their solution files and every list they affect.

import { DB_PATH, PLATFORMS, applySubmission, buildFiles, emptyDb, solutionFileContent } from './layout.js';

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

export async function commitSubmissions(gh, branchSetting, subs, now = new Date(), { message } = {}) {
  const { branch, head, commit, db } = await readRepoState(gh, branchSetting, { init: true });
  const previouslyGenerated = new Set(db.generatedFiles || []);

  const applied = subs.map((sub) => ({ sub, ...applySubmission(db, sub, now) }));
  const files = buildFiles(db);
  db.generatedFiles = [...files.keys()].sort();
  for (const a of applied) files.set(a.solutionPath, solutionFileContent(a.sub));
  files.set(DB_PATH, JSON.stringify(db, null, 2) + '\n');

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
  if (tree.sha === commit.tree.sha) return { changed: false, branch, applied };

  if (!message) {
    if (applied.length === 1) {
      const { sub, isNewProblem } = applied[0];
      const diff = sub.difficulty != null && sub.difficulty !== '' ? ` (${sub.difficulty})` : '';
      message = `${isNewProblem ? 'Add' : 'Update'} ${titleOf(sub)}${diff}`;
    } else {
      message = `Add ${applied.length} solutions\n\n${applied.map((a) => `- ${titleOf(a.sub)}`).join('\n')}`;
    }
  }
  const newCommit = await gh.createCommit(message, tree.sha, [head]);
  try {
    await gh.updateRef(branch, newCommit.sha);
  } catch (e) {
    // Someone (another tab, another device) pushed in between: start over from the new head.
    if (e.status === 422 || e.status === 409) throw new ConflictError(e.message);
    throw e;
  }
  return { changed: true, branch, applied, commitSha: newCommit.sha, commitUrl: newCommit.html_url };
}

export async function commitSubmission(gh, branchSetting, sub, now = new Date()) {
  const r = await commitSubmissions(gh, branchSetting, [sub], now);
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
