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
  "isOptimal": boolean,
  "userApproach": {
    "name": "short name of the user's approach",
    "timeComplexity": "e.g. O(n)",
    "spaceComplexity": "e.g. O(n)",
    "summary": "1-2 sentences on how the user's code works"
  },
  "thinkingProcess": [
    "3 to 6 short steps reconstructing how the user most likely reasoned their way to this code: the key observation first, then each decision in order"
  ],
  "optimalSolution": {
    "name": "approach name",
    "timeComplexity": "e.g. O(n)",
    "spaceComplexity": "e.g. O(1)",
    "explanation": "why it beats the user's code",
    "code": "complete solution"
  },
  "alternativeSolution": {
    "name": "approach name",
    "timeComplexity": "e.g. O(n^2)",
    "spaceComplexity": "e.g. O(1)",
    "explanation": "how it works and why it is slower or simpler than the user's code",
    "code": "complete solution"
  },
  "alternativeApproaches": [
    {
      "name": "approach name",
      "timeComplexity": "e.g. O(n log n)",
      "spaceComplexity": "e.g. O(1)",
      "explanation": "1-2 sentences on the idea and its trade-off"
    }
  ],
  "keyTakeaways": ["short revision bullet", "short revision bullet"]
}

Rules:
1. "isOptimal" is true when the user's code already has the best known time and space complexity for this problem.
2. If "isOptimal" is false: fill "optimalSolution" with a complete optimal solution, and set "alternativeSolution" to null.
3. If "isOptimal" is true: set "optimalSolution" to null, and fill "alternativeSolution" with a DIFFERENT approach that is less optimal but still correct and would still be Accepted within the problem's limits (for example a slower brute force, or a simpler data structure). Never repeat the user's own approach there.
4. Every "code" field must be a complete submission in the SAME language as the user's code, reading input and printing output the same way the user's code does.
5. "thinkingProcess" must follow what is visible in the user's code; don't invent steps the code doesn't show.
6. Include 1 to 3 "alternativeApproaches" that differ from both the user's code and the solution you wrote.`;
}
