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
  alternativeApproaches: [
    { name: 'Brute force', timeComplexity: 'O(w)', spaceComplexity: 'O(1)', explanation: 'Try every split.' },
  ],
  keyTakeaways: ['Check the smallest cases.'],
};

test('code fences are always longer than any backticks inside the code', () => {
  assert.equal(fenceFor('int main(){}'), '```');
  assert.equal(fenceFor('s = `a ``` b`'), '````');
  assert.equal(fenceFor('``````'), '```````');
});

test('already optimal: the note shows a slower solution that still gets AC, not an "optimal" one', () => {
  const md = formatRevisionMarkdown(problem, {
    ...base,
    isOptimal: true,
    optimalSolution: null,
    alternativeSolution: {
      name: 'Try every split',
      timeComplexity: 'O(w)',
      spaceComplexity: 'O(1)',
      explanation: 'Loops over a = 2, 4, ... and checks w - a is even and positive.',
      code: 'int main(){ /* loop */ }',
    },
  });
  assert.match(md, /^# 4A - Watermelon$/m);
  assert.match(md, /^## 1\. Your Solution \(Optimal\)$/m);
  assert.match(md, /^## 2\. How You Thought About It$/m);
  assert.match(md, /_Reconstructed by the AI from your code\._\n\n1\. Both parts must be even/);
  assert.match(md, /^## 3\. Another Way \(slower, still accepted\)$/m);
  assert.match(md, /not tested\*\* by a judge[\s\S]*```cpp\nint main\(\)\{ \/\* loop \*\/ \}\n```/);
  assert.doesNotMatch(md, /Optimal Solution/);
  assert.match(md, /^## 4\. Other Approaches$/m);
  assert.match(md, /^## 5\. Key Revision Takeaways$/m);
});

test('not optimal: the note shows the optimal solution and no slower one', () => {
  const md = formatRevisionMarkdown(problem, {
    ...base,
    isOptimal: false,
    optimalSolution: {
      name: 'Parity',
      timeComplexity: 'O(1)',
      spaceComplexity: 'O(1)',
      explanation: 'Constant time.',
      code: 'int main(){}',
    },
    alternativeSolution: null,
  });
  assert.match(md, /^## 1\. Your Solution$/m);
  assert.match(md, /^## 3\. Optimal Solution$/m);
  assert.match(md, /\*\*Why it is better:\*\* Constant time\./);
  assert.doesNotMatch(md, /Another Way/);
});

test("your code can't break the note's code block, even if it contains ```", () => {
  const tricky = { ...problem, ext: 'js', code: 'const s = `\n```\n`;\nconsole.log(s);' };
  const md = formatRevisionMarkdown(tricky, { ...base, isOptimal: true });
  assert.ok(md.includes('````javascript\nconst s = `\n```\n`;\nconsole.log(s);\n````'), md);
});

test('missing pieces of the AI answer are handled', () => {
  const md = formatRevisionMarkdown(problem, { isOptimal: true });
  assert.match(md, /Submitted Solution/);
  assert.match(md, /No other approaches suggested/);
  assert.doesNotMatch(md, /How You Thought About It/);
});

test('the prompt asks for the slower-but-accepted solution and the thinking steps', () => {
  const p = buildPrompt(problem);
  assert.match(p, /"thinkingProcess"/);
  assert.match(p, /"alternativeSolution"/);
  assert.match(p, /less optimal but still correct and would still be Accepted/);
  assert.match(p, /Never repeat the user's own approach/);
  assert.ok(p.includes(problem.code));
});
