// Run with: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { extForLanguage, withHeader } from '../src/lib/languages.js';
import { normalizeTopics } from '../src/lib/topics.js';
import {
  DB_PATH,
  emptyDb,
  notePath,
  prepareSubmission,
  ratingBucket,
  solutionPath,
} from '../src/lib/layout.js';
import { planImport } from '../src/lib/importplan.js';
import { commitSubmission, commitSubmissions } from '../src/lib/sync.js';

// ---------- an in-memory stand-in for the GitHub API ----------
function fakeGitHub({ empty = false } = {}) {
  const sha = (s) => createHash('sha1').update(s).digest('hex');
  const trees = new Map(); // treeSha -> Map(path -> content)
  const commits = new Map(); // commitSha -> { tree, message, parents }
  const saveTree = (m) => {
    const s = sha(JSON.stringify([...m].sort()));
    trees.set(s, m);
    return s;
  };
  let head = null;
  const log = [];
  if (!empty) {
    const t = saveTree(new Map([['README.md', '# hi\n']]));
    head = sha('c0');
    commits.set(head, { tree: t, message: 'init', parents: [] });
  }
  const gh = {
    log,
    files: () => trees.get(commits.get(head).tree),
    commits: () => commits,
    getRepo: async () => ({ default_branch: 'main', full_name: 'me/repo', size: head ? 1 : 0 }),
    getRef: async () => head,
    getCommit: async (s) => ({ sha: s, tree: { sha: commits.get(s).tree } }),
    readFile: async (path, ref) => trees.get(commits.get(ref).tree).get(path) ?? null,
    putFile: async (path, text, message) => {
      log.push(['put', path]);
      const t = saveTree(new Map([[path, text]]));
      head = sha('first' + text);
      commits.set(head, { tree: t, message, parents: [] });
    },
    createTree: async (base, entries) => {
      const m = new Map(trees.get(base));
      for (const e of entries) {
        if (e.sha === null) {
          if (!m.has(e.path)) throw Object.assign(new Error('bad delete'), { status: 422 });
          m.delete(e.path);
        } else m.set(e.path, e.content);
      }
      return { sha: saveTree(m) };
    },
    createCommit: async (message, tree, parents) => {
      const s = sha(message + tree + parents.join());
      commits.set(s, { tree, message, parents });
      log.push(['commit', message]);
      return { sha: s, html_url: `https://github.com/me/repo/commit/${s}` };
    },
    updateRef: async (_b, s) => {
      head = s;
    },
  };
  return gh;
}

const cf = (over = {}) =>
  prepareSubmission({
    platform: 'codeforces',
    submissionId: '1',
    problemId: '1850A',
    name: 'To My Critics',
    url: 'https://codeforces.com/problemset/problem/1850/A',
    difficulty: 800,
    tags: ['implementation', 'sortings', '*special'],
    language: 'GNU C++17',
    code: '#include <bits/stdc++.h>\nint main(){}',
    ...over,
  });
const lc = prepareSubmission({
  platform: 'leetcode',
  submissionId: '99',
  problemId: '1',
  name: 'Two Sum',
  url: 'https://leetcode.com/problems/two-sum/',
  difficulty: 'Easy',
  tags: ['Array', 'Hash Table'],
  language: 'python3',
  code: 'class Solution:\n    pass\n',
});
const cses = prepareSubmission({
  platform: 'cses',
  submissionId: '7',
  problemId: '1068',
  name: 'Weird Algorithm',
  url: 'https://cses.fi/problemset/task/1068',
  tags: ['Introductory Problems'],
  language: 'C++ (C++17)',
  code: 'int main(){}',
});

// ---------- tests ----------

test('language names map to extensions', () => {
  const cases = {
    'GNU C++17': 'cpp',
    'GNU C++20 (64)': 'cpp',
    'C++ 20 (gcc 12.2)': 'cpp',
    'GNU C11': 'c',
    'C (gcc 12.2.0)': 'c',
    'PyPy 3-64': 'py',
    'Python 3': 'py',
    python3: 'py',
    Python3: 'py',
    'PyPy 3': 'py',
    'Java 21': 'java',
    'JavaScript V8': 'js',
    'Node.js': 'js',
    'JavaScript (Node.js 18.16.1)': 'js',
    'Kotlin 1.9': 'kt',
    'Kotlin (Kotlin/JVM 1.8.20)': 'kt',
    'C# 10': 'cs',
    'C#': 'cs',
    csharp: 'cs',
    'Rust 2021': 'rs',
    'Go 1.22.2': 'go',
    golang: 'go',
    'Go (go 1.20.6)': 'go',
    'TypeScript 5.1 (Deno 1.35.1)': 'ts',
    'Haskell (GHC 9.4.5)': 'hs',
    'D (DMD 2.104.0)': 'd',
    Ocaml: 'ml',
    mysql: 'sql',
    'Scala 3': 'scala',
    R: 'r',
    'Ruby 3': 'rb',
    // CodeChef full_name values from /api/ide/<contest>/languages/<problem>
    'C++': 'cpp',
    C: 'c',
    Java: 'java',
    'PyPy 3': 'py',
    JavaScript: 'js',
    Go: 'go',
    TypeScript: 'ts',
    PHP: 'php',
    Kotlin: 'kt',
    Rust: 'rs',
    SQL: 'sql',
    // CSES
    'C++ (C++17)': 'cpp',
    'Python3 (CPython3)': 'py',
    'Rust (2021)': 'rs',
    // CodeChef short names in the submission history list
    'PYTH 3': 'py',
    PYTH: 'py',
    PYP3: 'py',
    PYPY3: 'py',
    'C++14': 'cpp',
    CPP17: 'cpp',
    JAVA: 'java',
    NODEJS: 'js',
    KTLN: 'kt',
    TS: 'ts',
    CS2: 'cs',
    GO: 'go',
    rust: 'rs',
    CAML: 'ml',
  };
  for (const [name, ext] of Object.entries(cases)) assert.equal(extForLanguage(name), ext, name);
  assert.equal(extForLanguage('SomethingNew', 'zz'), 'zz');
  assert.equal(extForLanguage(''), 'txt');
});

test('header goes on top, after a shebang or <?php', () => {
  assert.match(
    withHeader('cpp', 'int main(){}', ['Problem: A', 'Link: x']),
    /^\/\/ Problem: A\n\/\/ Link: x\n\nint main/,
  );
  assert.match(withHeader('py', 'print(1)', ['Problem: A']), /^# Problem: A\n\nprint/);
  assert.match(withHeader('php', '<?php\necho 1;', ['P']), /^<\?php\n\/\/ P\n\necho/);
  assert.match(withHeader('ml', 'let () = ()', ['P']), /^\(\*\n {2}P\n\*\)/);
});

test('topics are merged across platforms', () => {
  assert.deepEqual(normalizeTopics(['dp', 'greedy', '*special']), ['Dynamic Programming', 'Greedy']);
  assert.deepEqual(normalizeTopics(['Dynamic Programming']), ['Dynamic Programming']);
  assert.deepEqual(normalizeTopics(['Graph Algorithms']), ['Graph']);
  assert.deepEqual(normalizeTopics(['Additional Problems II']), ['Additional Problems']);
  assert.deepEqual(normalizeTopics([]), ['Untagged']);
  assert.deepEqual(normalizeTopics(['bitset']), ['Bitset']);
  // CodeChef: user_tags + computed_tags after filtering handles/contest codes
  assert.deepEqual(normalizeTopics(['Basic Math', 'Mathematics']), ['Math']);
  assert.deepEqual(normalizeTopics(['math']), ['Math']);
});

test('rating buckets', () => {
  assert.equal(ratingBucket('codeforces', 800), '0800');
  assert.equal(ratingBucket('codeforces', null), 'Unrated');
  assert.equal(ratingBucket('leetcode', 'Medium'), 'Medium');
  assert.equal(ratingBucket('codechef', 1453), '1400-1499');
  assert.equal(ratingBucket('codechef', 400), '0400-0499');
  assert.equal(ratingBucket('atcoder', 1846), '1600-1999 Blue');
  assert.equal(ratingBucket('atcoder', 3100), '2800+ Red');
  assert.equal(ratingBucket('cses', null), null);
});

test('solution paths', () => {
  assert.equal(solutionPath(cf()), 'Solutions/Codeforces/1850A - To My Critics.cpp');
  assert.equal(solutionPath(lc), 'Solutions/LeetCode/0001 - Two Sum.py');
  assert.equal(solutionPath(cf({ name: 'A/B: what?' })), 'Solutions/Codeforces/1850A - A B what.cpp');
});

test('empty repo: first sync creates the whole layout in one commit', async () => {
  const gh = fakeGitHub({ empty: true });
  const r = await commitSubmission(gh, '', cf(), new Date('2026-12-09T10:00:00'));
  assert.equal(r.changed, true);
  assert.deepEqual(gh.log, [
    ['put', 'README.md'],
    ['commit', 'Add Codeforces 1850A - To My Critics (800)'],
  ]);
  const files = gh.files();
  const paths = [...files.keys()].sort();
  assert.deepEqual(paths, [
    '.cp-sync/problems.json',
    'All Problems/By Platform/Codeforces.md',
    'All Problems/By Topic/Implementation.md',
    'All Problems/By Topic/Sorting.md',
    'All Problems/README.md',
    'Platforms/Codeforces/By Rating/0800.md',
    'Platforms/Codeforces/By Topic/Implementation.md',
    'Platforms/Codeforces/By Topic/Sorting.md',
    'Platforms/Codeforces/README.md',
    'README.md',
    'Solutions/Codeforces/1850A - To My Critics.cpp',
  ]);
  const sol = files.get('Solutions/Codeforces/1850A - To My Critics.cpp');
  assert.ok(
    sol.startsWith(
      '// Problem: 1850A - To My Critics\n// Link: https://codeforces.com/problemset/problem/1850/A\n\n#include',
    ),
  );
  const list = files.get('Platforms/Codeforces/By Rating/0800.md');
  assert.match(list, /\[1850A - To My Critics\]\(https:\/\/codeforces\.com\/problemset\/problem\/1850\/A\)/);
  assert.match(
    list,
    /\[cpp\]\(\.\.\/\.\.\/\.\.\/Solutions\/Codeforces\/1850A%20-%20To%20My%20Critics\.cpp\)/,
  );
});

test('more platforms, merged topics, no-op resubmit, and stale lists removed', async () => {
  const gh = fakeGitHub();
  await commitSubmission(gh, '', cf());
  await commitSubmission(gh, '', lc);
  await commitSubmission(gh, '', cses);
  let files = gh.files();
  assert.ok(files.has('Platforms/LeetCode/By Rating/Easy.md'));
  assert.ok(files.has('Platforms/CSES/By Topic/Introductory.md'));
  assert.ok(![...files.keys()].some((p) => p.startsWith('Platforms/CSES/By Rating')), 'CSES has no ratings');
  const allCf = files.get('All Problems/By Platform/Codeforces.md');
  assert.match(allCf, /1 problem\n/);
  const db = JSON.parse(files.get(DB_PATH));
  assert.equal(Object.keys(db.problems).length, 3);
  assert.match(files.get('README.md'), /\| \*\*Total\*\* \| \*\*3\*\* \|/);

  // Same code again, days later: nothing changes, so no commit.
  const before = gh.commits().size;
  const again = await commitSubmission(
    gh,
    '',
    { ...lc, submissionId: '100' },
    new Date('2030-01-01T00:00:00'),
  );
  assert.equal(again.changed, false);
  assert.equal(gh.commits().size, before);
  // Changed code does commit.
  const changed = await commitSubmission(gh, '', {
    ...lc,
    submissionId: '101',
    code: 'class Solution:\n    x = 1\n',
  });
  assert.equal(changed.changed, true);
  assert.equal(gh.log.at(-1)[1], 'Update LeetCode 1 - Two Sum (Easy)');

  // Codeforces re-tags the problem: the old "Sorting" lists disappear.
  await commitSubmission(gh, '', cf({ submissionId: '2', tags: ['implementation', 'math'] }));
  files = gh.files();
  assert.ok(!files.has('Platforms/Codeforces/By Topic/Sorting.md'));
  assert.ok(!files.has('All Problems/By Topic/Sorting.md'));
  assert.ok(files.has('All Problems/By Topic/Math.md'));

  // A second language for the same problem keeps both files.
  await commitSubmission(gh, '', cf({ submissionId: '3', language: 'PyPy 3-64', code: 'print(1)' }));
  files = gh.files();
  assert.ok(files.has('Solutions/Codeforces/1850A - To My Critics.py'));
  assert.match(files.get('All Problems/By Platform/Codeforces.md'), /\[cpp\]\([^)]+\) · \[py\]\([^)]+\)/);
});

test('a list file deleted by hand on GitHub does not break the next sync', async () => {
  const gh = fakeGitHub();
  await commitSubmission(gh, '', cf());
  gh.files().delete('Platforms/Codeforces/By Topic/Sorting.md'); // simulate a manual delete
  const r = await commitSubmission(gh, '', cf({ submissionId: '2', tags: ['implementation'] }));
  assert.equal(r.changed, true);
});

// ---------- importing past submissions ----------

test('import plan: latest AC per problem and language, skipping what is already there', () => {
  const db = emptyDb();
  db.problems['codeforces:1A'] = { platform: 'codeforces', id: '1A' };
  const c = (id, problemId, language, time) => ({ id, problemId, language, time });
  const plan = planImport(
    db,
    'codeforces',
    [
      c('10', '1A', 'GNU C++17', 100), // already in repo
      c('11', '4A', 'GNU C++17', 100),
      c('12', '4A', 'GNU C++20 (64)', 200), // newer C++ for 4A wins
      c('13', '4A', 'PyPy 3-64', 150), // Python kept too: a different language
      c('14', '71A', 'GNU C++17', 50),
      c('15', '71A', 'GNU C++17', 50), // same time: higher id wins
      c('16', '158A', 'Java 21', 300), // already synced live
    ],
    new Set(['codeforces:16']),
  );
  assert.deepEqual(plan.ids, ['15', '13', '12']); // oldest first
  assert.equal(plan.problems, 2);
  assert.equal(plan.alreadyThere, 1);
});

test('import plan: CSES one candidate per task, CodeChef short language names', () => {
  const p1 = planImport(emptyDb(), 'cses', [{ id: 'task-1068', problemId: '1068', language: '', time: 0 }]);
  assert.deepEqual(p1.ids, ['task-1068']);
  const p2 = planImport(emptyDb(), 'codechef', [
    { id: '1', problemId: 'FLOW001', language: 'PYTH 3', time: 1 },
    { id: '2', problemId: 'FLOW001', language: 'PYPY3', time: 2 }, // same .py file, newer wins
  ]);
  assert.deepEqual(p2.ids, ['2']);
});

test('a batch of past solutions becomes one commit with their original dates', async () => {
  const gh = fakeGitHub({ empty: true });
  const past = [
    cf({ submissionId: '501', solvedAt: new Date('2023-03-05T10:00:00').getTime() }),
    { ...lc, submissionId: '502', solvedAt: new Date('2024-07-01T09:00:00').getTime() },
    cses,
  ].map((s) => prepareSubmission(s));
  const r = await commitSubmissions(gh, '', past, new Date('2026-12-09T12:00:00'), {
    message: 'Import 3 past solutions',
  });
  assert.equal(r.changed, true);
  assert.deepEqual(
    gh.log.filter((l) => l[0] === 'commit'),
    [['commit', 'Import 3 past solutions']],
  );
  const files = gh.files();
  const db = JSON.parse(files.get(DB_PATH));
  assert.equal(db.problems['codeforces:1850A'].firstSolved, '2023-03-05');
  assert.equal(db.problems['leetcode:1'].firstSolved, '2024-07-01');
  assert.equal(db.problems['cses:1068'].firstSolved, '2026-12-09'); // no date given -> today
  assert.ok(files.has('Solutions/LeetCode/0001 - Two Sum.py'));

  // Importing an older AC of a problem solved later must not move its dates backwards or forwards wrongly.
  await commitSubmission(
    gh,
    '',
    prepareSubmission({
      ...cf(),
      submissionId: '503',
      language: 'PyPy 3-64',
      code: 'print(2)',
      solvedAt: new Date('2022-01-01T00:00:00').getTime(),
    }),
  );
  const db2 = JSON.parse(gh.files().get(DB_PATH));
  assert.equal(db2.problems['codeforces:1850A'].firstSolved, '2022-01-01');
  assert.equal(db2.problems['codeforces:1850A'].lastSolved, '2023-03-05');
});

// ---------- holding solutions until their contest ends ----------
import { addHeld, nextRelease, splitDue } from '../src/lib/hold.js';

test('held list: newer copy replaces older, sorted by release time, due items split off', () => {
  let held = [];
  held = addHeld(held, { key: 'codeforces:1', releaseAt: 300, title: 'a' });
  held = addHeld(held, { key: 'leetcode:2', releaseAt: 100, title: 'b' });
  held = addHeld(held, { key: 'codeforces:1', releaseAt: 200, title: 'a2' }); // same submission again
  assert.deepEqual(
    held.map((h) => h.title),
    ['b', 'a2'],
  );
  assert.equal(nextRelease(held), 100);
  const { due, rest } = splitDue(held, 150);
  assert.deepEqual(
    due.map((h) => h.key),
    ['leetcode:2'],
  );
  assert.deepEqual(
    rest.map((h) => h.key),
    ['codeforces:1'],
  );
  assert.equal(nextRelease([]), null);
});

test('aiNotes creates Notes markdown file and links [notes] in tables', async () => {
  const gh = fakeGitHub({ empty: true });
  const withNotes = prepareSubmission({
    ...lc,
    aiNotes: '# 0001 - Two Sum\n\n## 1. Your Solution (Optimal)\n',
  });
  assert.equal(notePath(withNotes), 'Solutions/LeetCode/0001 - Two Sum.py.md');
  const r = await commitSubmission(gh, '', withNotes, new Date('2026-12-11T10:00:00'));
  assert.equal(r.changed, true);
  const files = gh.files();
  assert.equal(
    files.get('Solutions/LeetCode/0001 - Two Sum.py.md'),
    '# 0001 - Two Sum\n\n## 1. Your Solution (Optimal)\n',
  );
  assert.match(
    files.get('README.md'),
    /\[py\]\(Solutions\/LeetCode\/0001%20-%20Two%20Sum\.py\) · \[notes\]\(Solutions\/LeetCode\/0001%20-%20Two%20Sum\.py\.md\)/,
  );
});

test('AI notes: asked only for new code; an identical resubmit makes no AI call and no commit', async () => {
  const gh = fakeGitHub();
  const asked = [];
  const notesFor = async (s) => {
    asked.push(s.submissionId);
    return `# notes, version ${asked.length}\n`;
  };
  const day = new Date('2026-12-11T10:00:00');
  const first = prepareSubmission({ ...lc, submissionId: '700' });
  await commitSubmission(gh, '', first, day, { notesFor });
  assert.deepEqual(asked, ['700']);
  assert.equal(gh.files().get('Solutions/LeetCode/0001 - Two Sum.py.md'), '# notes, version 1\n');

  // Same code again, days later: no AI call, notes untouched, nothing to commit.
  const commitsBefore = gh.commits().size;
  const again = await commitSubmission(
    gh,
    '',
    prepareSubmission({ ...lc, submissionId: '701' }),
    new Date('2026-12-20'),
    { notesFor },
  );
  assert.equal(again.changed, false);
  assert.deepEqual(asked, ['700']);
  assert.equal(gh.commits().size, commitsBefore);
  assert.equal(gh.files().get('Solutions/LeetCode/0001 - Two Sum.py.md'), '# notes, version 1\n');

  // Changed code: notes are asked for again and the commit goes through.
  const changed = await commitSubmission(
    gh,
    '',
    prepareSubmission({ ...lc, submissionId: '702', code: 'class Solution:\n    y = 2\n' }),
    day,
    { notesFor },
  );
  assert.equal(changed.changed, true);
  assert.deepEqual(asked, ['700', '702']);
  assert.equal(gh.files().get('Solutions/LeetCode/0001 - Two Sum.py.md'), '# notes, version 2\n');
});

test('AI notes: if the AI fails, the solution still goes out and the next identical resubmit fills the notes in', async () => {
  const gh = fakeGitHub();
  const r1 = await commitSubmission(gh, '', prepareSubmission({ ...lc, submissionId: '800' }), new Date(), {
    notesFor: async () => null,
  });
  assert.equal(r1.changed, true);
  assert.ok(gh.files().has('Solutions/LeetCode/0001 - Two Sum.py'));
  assert.ok(!gh.files().has('Solutions/LeetCode/0001 - Two Sum.py.md'));
  const r2 = await commitSubmission(gh, '', prepareSubmission({ ...lc, submissionId: '801' }), new Date(), {
    notesFor: async () => '# late notes\n',
  });
  assert.equal(r2.changed, true);
  assert.equal(gh.files().get('Solutions/LeetCode/0001 - Two Sum.py.md'), '# late notes\n');
});

test('AI notes are kept per language: a Python solution adds notes instead of replacing the C++ ones', async () => {
  const gh = fakeGitHub();
  const notesFor = async (s) => `# notes for ${s.ext}\n`;
  const cpp = prepareSubmission({
    ...lc,
    submissionId: '900',
    language: 'cpp',
    ext: 'cpp',
    code: 'int main(){}',
  });
  await commitSubmission(gh, '', cpp, new Date(), { notesFor });
  await commitSubmission(gh, '', prepareSubmission({ ...lc, submissionId: '901' }), new Date(), { notesFor });
  const files = gh.files();
  assert.equal(files.get('Solutions/LeetCode/0001 - Two Sum.cpp.md'), '# notes for cpp\n');
  assert.equal(files.get('Solutions/LeetCode/0001 - Two Sum.py.md'), '# notes for py\n');
  assert.match(
    files.get('All Problems/By Platform/LeetCode.md'),
    /\[cpp\]\([^)]+\) · \[cpp notes\]\([^)]+\.cpp\.md\) · \[py\]\([^)]+\) · \[py notes\]\([^)]+\.py\.md\)/,
  );
});

test('AI notes: an older single notes link (one per problem) still shows, and is replaced by per-language notes', async () => {
  const { emptyDb: empty, applySubmission, buildFiles } = await import('../src/lib/layout.js');
  const db = empty();
  const sub = prepareSubmission({ ...lc, submissionId: '950' });
  applySubmission(db, sub, new Date());
  db.problems['leetcode:1'].notes = 'Notes/LeetCode/0001 - Two Sum.md'; // the old format
  assert.match(
    buildFiles(db).get('All Problems/By Platform/LeetCode.md'),
    /\[py\]\([^)]+\) · \[notes\]\([^)]+Two%20Sum\.md\)/,
  );
  applySubmission(db, { ...sub, aiNotes: '# new\n' }, new Date());
  assert.deepEqual(db.problems['leetcode:1'].notes, { py: 'Solutions/LeetCode/0001 - Two Sum.py.md' });
});

// ---------- AI notes for past problems ----------
import { stripHeader } from '../src/lib/languages.js';
import { codeFromSolutionFile } from '../src/lib/layout.js';
import { commitNotes, notesBacklog } from '../src/lib/sync.js';

test('the code can be recovered exactly from a solution file (header removed)', () => {
  const lines = ['Problem: 4A - Watermelon', 'Link: https://codeforces.com/problemset/problem/4/A'];
  const cases = [
    ['cpp', '#include <bits/stdc++.h>\nint main(){}\n'],
    ['py', 'print(1)\n'],
    ['py', '#!/usr/bin/env python3\nprint(1)\n'],
    ['php', '<?php\necho 1;\n'],
    ['ml', 'let () = print_int 1\n'],
    ['txt', 'whatever\n'],
  ];
  for (const [ext, code] of cases)
    assert.equal(stripHeader(ext, withHeader(ext, code, lines), lines), code, ext);
  assert.equal(stripHeader('cpp', 'no header here\n', lines), 'no header here\n');
  const entry = { id: '1', name: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/' };
  const file = withHeader('py', 'class Solution:\n    pass\n', [
    'Problem: 1 - Two Sum',
    `Link: ${entry.url}`,
  ]);
  assert.equal(codeFromSolutionFile(entry, 'py', file), 'class Solution:\n    pass\n');
});

test('backlog: every solution without notes, per language, newest first, CodeChef skipped if asked', () => {
  const db = emptyDb();
  db.problems = {
    'codeforces:4A': {
      platform: 'codeforces',
      id: '4A',
      name: 'W',
      url: 'u',
      solutions: { cpp: 'S/a.cpp', py: 'S/a.py' },
      notes: { cpp: 'N/a.cpp.md' },
      lastSolvedAt: '2026-01-02',
    },
    'leetcode:1': {
      platform: 'leetcode',
      id: '1',
      name: 'Two Sum',
      url: 'u',
      solutions: { py: 'S/b.py' },
      lastSolvedAt: '2026-03-01',
    },
    'codechef:FLOW001': {
      platform: 'codechef',
      id: 'FLOW001',
      name: 'Add',
      url: 'u',
      solutions: { cpp: 'S/c.cpp' },
      lastSolvedAt: '2026-04-01',
    },
  };
  assert.deepEqual(
    notesBacklog(db).map((i) => `${i.key}|${i.ext}`),
    ['leetcode:1|py', 'codeforces:4A|py'],
  );
  assert.deepEqual(notesBacklog(db, { skipCodechef: false }).map((i) => i.key)[0], 'codechef:FLOW001');
});

test('notes for past problems are saved in one commit, with links in the lists', async () => {
  const gh = fakeGitHub();
  await commitSubmission(gh, '', cf(), new Date());
  await commitSubmission(gh, '', lc, new Date());
  const before = gh.commits().size;
  const r = await commitNotes(gh, '', [
    { key: 'codeforces:1850A', ext: 'cpp', markdown: '# cf notes\n' },
    { key: 'leetcode:1', ext: 'py', markdown: '# lc notes\n' },
    { key: 'leetcode:999', ext: 'py', markdown: '# not in the repo, ignored\n' },
  ]);
  assert.equal(r.changed, true);
  assert.equal(r.added, 2);
  assert.equal(gh.commits().size, before + 1);
  assert.equal(
    gh.log.at(-1)[1],
    'Add AI notes for 2 past problems\n\n- Codeforces 1850A - To My Critics (cpp)\n- LeetCode 1 - Two Sum (py)',
  );
  const files = gh.files();
  assert.equal(files.get('Solutions/Codeforces/1850A - To My Critics.cpp.md'), '# cf notes\n');
  assert.equal(files.get('Solutions/LeetCode/0001 - Two Sum.py.md'), '# lc notes\n');
  assert.match(
    files.get('All Problems/By Platform/LeetCode.md'),
    /\[py\]\([^)]+\) · \[notes\]\([^)]+Two%20Sum\.py\.md\)/,
  );
  const again = await commitNotes(gh, '', [{ key: 'leetcode:999', ext: 'py', markdown: 'x' }]);
  assert.equal(again.changed, false);
});
