// What the AI is asked. Kept apart from server.js so it can be tested without starting a server.

import { fenceFor } from './markdown.js';

export const SYSTEM_PROMPT =
  'You are an expert DSA and competitive programming mentor. You reply with one strictly valid JSON object and nothing else.';

export function buildPrompt(problem) {
  const { platformName, platform, problemId, name, url, difficulty, topics, language, code } = problem;
  const fence = fenceFor(code);
  return `Analyze the user's ACCEPTED solution below. Reply with ONLY one JSON object (no text outside it).

Problem:
- Platform: ${platformName || platform}
- Problem: ${problemId} - ${name}
- URL: ${url || 'N/A'}
- Difficulty: ${difficulty ?? 'N/A'}
- Topics: ${Array.isArray(topics) && topics.length ? topics.join(', ') : 'N/A'}
- Language: ${language || 'N/A'}

User's accepted code:
${fence}
${code}
${fence}

JSON structure:
{
  "userApproach": {
    "name": "short name of the user's approach",
    "summary": "1-2 sentences on how the user's code works",
    "costBreakdown": [
      "one short line per part of the code with its cost, e.g. \"sort a: O(n log n) time\", \"q queries, each a set lookup: O(q log n) time\", \"vis array re-created for each BFS and freed after it: O(n) memory at a time\""
    ],
    "timeComplexity": "the total of costBreakdown, e.g. O(n log n + q log n)",
    "spaceComplexity": "the peak memory from costBreakdown, e.g. O(n)"
  },
  "thinkingProcess": [
    "3 to 6 short steps reconstructing how the user most likely reasoned their way to this code: the key observation first, then each decision in order"
  ],
  "keyTakeaways": ["short revision bullet", "short revision bullet"]
}

Rules:
1. Explain ONLY the user's own code. Do not write any code, and do not suggest other solutions, approaches or optimizations.
2. "timeComplexity" and "spaceComplexity" are those of the user's code as written, in terms of the problem's input sizes. Count the real cost of each library call and name containers by what they are: C++ map, set and multiset (and Java TreeMap and TreeSet) are balanced trees with O(log n) operations, not hash tables; C++ unordered_map and unordered_set, Java HashMap and HashSet, and Python dict and set are hash tables. Add up every part of the code, not just its main loop: sorting, precomputation (sieves, tables, factorials) even when it runs up to a fixed limit, and the cost of every helper called inside a loop (for example modular exponentiation is O(log MOD), gcd is O(log) of its arguments, every priority_queue push and pop is O(log n), and a union-find without path compression is O(log n) per find). Read the body of every helper function the code defines (such as find or check) and count its loops instead of assuming O(1). Comparing or copying a string of length L costs O(L), so each lookup in a set or map with string keys costs O(L log n). Write "costBreakdown" first, covering every loop, container operation and helper call, then take "timeComplexity" and "spaceComplexity" from it.
3. "spaceComplexity" is the peak memory in use at any one time: memory that is freed or re-created inside a loop counts once, a table counts by the part the input can fill (dp[101][101] used for n, m <= 100 is O(n*m), and a [S][S] table with S = sqrt(N) is O(N)), and recursion adds only its maximum depth.
4. "thinkingProcess" must follow what is visible in the user's code; don't invent steps the code doesn't show.
5. "keyTakeaways" are 2 to 4 short bullets to remember when revising this solution: the key idea, edge cases it handles, pitfalls it avoids. Don't say whether the code is optimal.`;
}
