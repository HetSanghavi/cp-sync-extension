// Parses the AI's JSON answer and turns it into the Markdown revision note pushed to GitHub.

const LANG_FENCE = {
  cpp: 'cpp',
  c: 'c',
  py: 'python',
  java: 'java',
  js: 'javascript',
  ts: 'typescript',
  kt: 'kotlin',
  rs: 'rust',
  go: 'go',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  scala: 'scala',
  hs: 'haskell',
  ml: 'ocaml',
  sql: 'sql',
};

function langFor(ext, language) {
  if (ext && LANG_FENCE[ext]) return LANG_FENCE[ext];
  const l = String(language || '').toLowerCase();
  if (l.includes('c++') || l.includes('cpp')) return 'cpp';
  if (l.includes('python') || l.includes('pypy')) return 'python';
  if (l.includes('javascript') || l.includes('node')) return 'javascript';
  if (l.includes('typescript')) return 'typescript';
  if (l.includes('java')) return 'java';
  return '';
}

// A code fence longer than any run of backticks inside the code, so the code can't end the block early.
export function fenceFor(code) {
  const longest = Math.max(0, ...(String(code || '').match(/`+/g) || []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function codeBlock(code, lang) {
  const text = String(code || '').trimEnd();
  const fence = fenceFor(text);
  return [`${fence}${lang}`, text, fence];
}

export function extractJson(rawText) {
  const text = String(rawText || '').trim();
  if (!text) throw new Error('Empty AI response');

  // Strip optional markdown ```json ... ``` fences.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('Could not parse JSON from AI response');
  }
}

function escapeCell(s) {
  return String(s || '—')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

const UNTESTED = '> ⚠️ Written by AI and **not tested** by a judge. Check it before relying on it.';

function solutionSection(title, sol, whyLabel, lang) {
  const lines = [
    `## ${title}`,
    '',
    `- **Approach:** ${sol.name || 'Approach'}`,
    `- **Time Complexity:** \`${sol.timeComplexity || 'N/A'}\``,
    `- **Space Complexity:** \`${sol.spaceComplexity || 'N/A'}\``,
  ];
  if (sol.explanation) lines.push(`- **${whyLabel}:** ${sol.explanation}`);
  if (sol.code) lines.push('', UNTESTED, '', ...codeBlock(sol.code, lang));
  return lines;
}

export function formatRevisionMarkdown(problem, analysis) {
  const { platformName, problemId, name, url, difficulty, topics = [], language, ext, code } = problem;

  const isOptimal = Boolean(analysis?.isOptimal);
  const userApproach = analysis?.userApproach || {};
  const optimal = analysis?.optimalSolution || {};
  const slower = analysis?.alternativeSolution || {};
  const thinking = Array.isArray(analysis?.thinkingProcess) ? analysis.thinkingProcess.filter(Boolean) : [];
  const alternatives = Array.isArray(analysis?.alternativeApproaches) ? analysis.alternativeApproaches : [];
  const takeaways = Array.isArray(analysis?.keyTakeaways) ? analysis.keyTakeaways : [];
  const lang = langFor(ext, language);

  const metaParts = [`**Platform:** ${platformName || problem.platform}`];
  if (difficulty != null && difficulty !== '') metaParts.push(`**Difficulty:** ${difficulty}`);
  if (topics.length) metaParts.push(`**Topics:** ${topics.join(', ')}`);

  let n = 1;
  const lines = [
    `# ${problemId} - ${name}`,
    '',
    metaParts.join(' | '),
    url ? `**Problem Link:** ${url}` : '',
    '',
    '> Notes written by AI from your accepted solution.',
    '',
    '---',
    '',
    `## ${n++}. Your Solution${isOptimal ? ' (Optimal)' : ''}`,
    '',
    `- **Approach:** ${userApproach.name || 'Submitted Solution'}`,
    `- **Time Complexity:** \`${userApproach.timeComplexity || 'N/A'}\``,
    `- **Space Complexity:** \`${userApproach.spaceComplexity || 'N/A'}\``,
  ];
  if (userApproach.summary) lines.push(`- **Summary:** ${userApproach.summary}`);
  lines.push('', ...codeBlock(code, lang));

  if (thinking.length) {
    lines.push('', '---', '', `## ${n++}. How You Thought About It`, '', '_Reconstructed by the AI from your code._', '');
    thinking.forEach((step, i) => lines.push(`${i + 1}. ${String(step).trim()}`));
  }

  // Not optimal: show the optimal solution. Already optimal: show a slower one that still gets AC.
  if (!isOptimal && (optimal.code || optimal.explanation)) {
    lines.push('', '---', '', ...solutionSection(`${n++}. Optimal Solution`, optimal, 'Why it is better', lang));
  } else if (isOptimal && (slower.code || slower.explanation)) {
    lines.push(
      '',
      '---',
      '',
      ...solutionSection(`${n++}. Another Way (slower, still accepted)`, slower, 'How it works', lang),
    );
  }

  lines.push('', '---', '', `## ${n++}. Other Approaches`, '');
  if (alternatives.length) {
    lines.push('| Approach | Time | Space | Idea / Trade-off |', '|---|---|---|---|');
    for (const alt of alternatives) {
      lines.push(
        `| **${escapeCell(alt.name)}** | \`${escapeCell(alt.timeComplexity)}\` | \`${escapeCell(alt.spaceComplexity)}\` | ${escapeCell(alt.explanation)} |`,
      );
    }
  } else {
    lines.push('No other approaches suggested for this problem.');
  }

  if (takeaways.length) {
    lines.push('', '---', '', `## ${n++}. Key Revision Takeaways`, '');
    for (const item of takeaways) lines.push(`- ${String(item).trim()}`);
  }

  return lines.filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n') + '\n';
}
