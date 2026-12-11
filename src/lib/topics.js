// Each platform names topics differently ("dp" on Codeforces, "Dynamic Programming" on LeetCode,
// "Graph Algorithms" on CSES). Mapping them to one name lets "All Problems/By Topic" merge them.

const CANONICAL = {
  dp: 'Dynamic Programming',
  'dynamic programming': 'Dynamic Programming',
  greedy: 'Greedy',
  math: 'Math',
  maths: 'Math',
  mathematics: 'Math',
  'basic math': 'Math',
  'basic maths': 'Math',
  implementation: 'Implementation',
  'brute force': 'Brute Force',
  'constructive algorithms': 'Constructive Algorithms',
  'construction problems': 'Constructive Algorithms',
  sortings: 'Sorting',
  sorting: 'Sorting',
  'binary search': 'Binary Search',
  graphs: 'Graph',
  graph: 'Graph',
  'graph algorithms': 'Graph',
  trees: 'Tree',
  tree: 'Tree',
  'tree algorithms': 'Tree',
  'dfs and similar': 'Depth-First Search',
  dfs: 'Depth-First Search',
  bfs: 'Breadth-First Search',
  'number theory': 'Number Theory',
  strings: 'String',
  string: 'String',
  'string algorithms': 'String',
  'data structures': 'Data Structures',
  'two pointers': 'Two Pointers',
  bitmasks: 'Bit Manipulation',
  bitmask: 'Bit Manipulation',
  'bit manipulation': 'Bit Manipulation',
  'bitwise operations': 'Bit Manipulation',
  combinatorics: 'Combinatorics',
  'counting problems': 'Counting',
  dsu: 'Union Find',
  'union find': 'Union Find',
  'disjoint set union': 'Union Find',
  'shortest paths': 'Shortest Path',
  'shortest path': 'Shortest Path',
  geometry: 'Geometry',
  hashing: 'Hashing',
  games: 'Game Theory',
  'game theory': 'Game Theory',
  probabilities: 'Probability and Statistics',
  'divide and conquer': 'Divide and Conquer',
  interactive: 'Interactive',
  'interactive problems': 'Interactive',
  matrices: 'Matrix',
  matrix: 'Matrix',
  'string suffix structures': 'Suffix Structures',
  fft: 'FFT',
  flows: 'Flows',
  'graph matchings': 'Graph Matchings',
  'ternary search': 'Ternary Search',
  'meet-in-the-middle': 'Meet in the Middle',
  'expression parsing': 'Expression Parsing',
  '2-sat': '2-SAT',
  'chinese remainder theorem': 'Chinese Remainder Theorem',
  schedules: 'Schedules',
  'prefix sum': 'Prefix Sum',
  'prefix sums': 'Prefix Sum',
  'segment tree': 'Segment Tree',
  'segment trees': 'Segment Tree',
  'sliding window': 'Sliding Window',
  'sliding window problems': 'Sliding Window',
  'introductory problems': 'Introductory',
  'sorting and searching': 'Sorting and Searching',
  'range queries': 'Range Queries',
  'advanced techniques': 'Advanced Techniques',
  'advanced graph problems': 'Advanced Graph Problems',
  'additional problems': 'Additional Problems',
  'additional problems i': 'Additional Problems',
  'additional problems ii': 'Additional Problems',
};

export const UNTAGGED = 'Untagged';

export function normalizeTopic(raw) {
  const t = String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!t || t.startsWith('*')) return null; // Codeforces "*special", "*1200"
  const key = t.toLowerCase();
  if (CANONICAL[key]) return CANONICAL[key];
  // Title-case all-lowercase tags ("bitset" -> "Bitset"); keep a platform's own casing otherwise.
  return t === key ? t.replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : t;
}

export function normalizeTopics(tags) {
  const out = [];
  for (const tag of tags || []) {
    const n = normalizeTopic(tag);
    if (n && !out.includes(n)) out.push(n);
  }
  return out.length ? out.sort((a, b) => a.localeCompare(b)) : [UNTAGGED];
}
