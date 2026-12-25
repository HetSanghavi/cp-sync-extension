// The AI backend's prompt and note format (backend/prompt.js, backend/markdown.js). Pure functions:
// no server is started and no AI is called.
import test from 'node:test';
import assert from 'node:assert/strict';

import { fenceFor, formatRevisionMarkdown } from '../backend/markdown.js';
import { buildPrompt } from '../backend/prompt.js';

const problem = {
  platformName: 'Codeforces',
  problemId: '4A',
  name: 'Watermelon',
  url: 'https://codeforces.com/problemset/problem/4/A',
  difficulty: 800,
  topics: ['Brute Force', 'Math'],
  language: 'GNU C++17',
  ext: 'cpp',
  code: 'int main(){ int w; std::cin >> w; std::cout << (w % 2 == 0 && w > 2 ? "YES" : "NO"); }',
};

const base = {
  userApproach: {
    name: 'Parity check',
    timeComplexity: 'O(1)',
    spaceComplexity: 'O(1)',
    summary: 'Checks w is even and > 2.',
  },
  thinkingProcess: [
    'Both parts must be even, so w must be even.',
    'w = 2 only splits into 1 + 1, so exclude it.',
  ],
  keyTakeaways: ['Check the smallest cases.'],
};

test('code fences are always longer than any backticks inside the code', () => {
  assert.equal(fenceFor('int main(){}'), '```');
  assert.equal(fenceFor('s = `a ``` b`'), '````');
  assert.equal(fenceFor('``````'), '```````');
});

test('the note explains only your code: your solution, how you thought about it, takeaways', () => {
  const md = formatRevisionMarkdown(problem, base);
  assert.match(md, /^# 4A - Watermelon$/m);
  assert.match(md, /^## 1\. Your Solution$/m);
  assert.match(md, /- \*\*Time Complexity:\*\* `O\(1\)`/);
  assert.match(md, /^## 2\. How You Thought About It$/m);
  assert.match(md, /_Reconstructed by the AI from your code\._\n\n1\. Both parts must be even/);
  assert.match(md, /^## 3\. Key Revision Takeaways$/m);
  assert.equal((md.match(/^```cpp$/gm) || []).length, 1, 'only your own code is shown');
});

test('an answer in the old format still gives a note without AI-written code or an "optimal" label', () => {
  const md = formatRevisionMarkdown(problem, {
    ...base,
    isOptimal: true,
    optimalSolution: { name: 'Parity', code: 'int main(){ /* optimal */ }' },
    alternativeSolution: { name: 'Try every split', code: 'int main(){ /* slower */ }' },
    alternativeApproaches: [{ name: 'Brute force', timeComplexity: 'O(w)' }],
  });
  assert.doesNotMatch(md, /Optimal|Another Way|Other Approaches|not tested|\/\* (optimal|slower) \*\//);
  assert.match(md, /^## 3\. Key Revision Takeaways$/m);
});

test("your code can't break the note's code block, even if it contains ```", () => {
  const tricky = { ...problem, ext: 'js', code: 'const s = `\n```\n`;\nconsole.log(s);' };
  const md = formatRevisionMarkdown(tricky, base);
  assert.ok(md.includes('````javascript\nconst s = `\n```\n`;\nconsole.log(s);\n````'), md);
});

test('missing pieces of the AI answer are handled', () => {
  const md = formatRevisionMarkdown(problem, {});
  assert.match(md, /Submitted Solution/);
  assert.doesNotMatch(md, /How You Thought About It|Key Revision Takeaways/);
});

test('the prompt asks only about your code: no new code, no other solutions, no "optimal" verdict', () => {
  const p = buildPrompt(problem);
  assert.match(p, /"userApproach"/);
  assert.match(p, /"thinkingProcess"/);
  assert.match(p, /"keyTakeaways"/);
  assert.match(p, /Do not write any code/);
  assert.match(
    p,
    /C\+\+ map, set and multiset .* are balanced trees with O\(log n\) operations, not hash tables/,
  );
  assert.match(p, /Add up every part of the code, not just its main loop/);
  assert.match(p, /"costBreakdown"/);
  assert.match(p, /peak memory in use at any one time/);
  assert.doesNotMatch(p, /isOptimal|optimalSolution|alternativeSolution|alternativeApproaches/);
  assert.ok(p.includes(problem.code));
});
