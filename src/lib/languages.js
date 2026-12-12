// Turns a platform's language name ("GNU C++17", "python3", "PyPy 3-64", "C++ 20 (gcc 12.2)")
// into a file extension, and writes the "problem name + link" header in that language's comment syntax.

// LeetCode sends short slugs; match those exactly first.
const EXACT = {
  cpp: 'cpp',
  java: 'java',
  python: 'py',
  python3: 'py',
  pythondata: 'py',
  c: 'c',
  csharp: 'cs',
  javascript: 'js',
  typescript: 'ts',
  php: 'php',
  swift: 'swift',
  kotlin: 'kt',
  dart: 'dart',
  golang: 'go',
  go: 'go',
  ruby: 'rb',
  scala: 'scala',
  rust: 'rs',
  racket: 'rkt',
  erlang: 'erl',
  elixir: 'ex',
  mysql: 'sql',
  mssql: 'sql',
  oraclesql: 'sql',
  postgresql: 'sql',
  bash: 'sh',
};

// Order matters: C++ before C, JavaScript/Kotlin before Java, everything before the bare "C" rule.
const RULES = [
  [/c\+\+|g\+\+|clang\+\+|\bcpp/i, 'cpp'],
  [/pypy|python|cpython|\bpyth\b|\bpyth ?\d|\bpyp\d?\b/i, 'py'], // CodeChef short names: "PYTH 3", "PYP3"
  [/typescript|^\s*ts\s*$/i, 'ts'],
  [/javascript|node\.?js|\bv8\b|spidermonkey|^\s*js\s*$/i, 'js'],
  [/kotlin|\bktln\b/i, 'kt'],
  [/java/i, 'java'],
  [/c#|csharp|\bmono\b|\.net|^\s*cs2\s*$/i, 'cs'],
  [/f#/i, 'fs'],
  [/rust/i, 'rs'],
  [/\bgo\b|golang/i, 'go'],
  [/ruby/i, 'rb'],
  [/haskell|\bghc\b|\bhask\b/i, 'hs'],
  [/scala/i, 'scala'],
  [/swift/i, 'swift'],
  [/ocaml|\bcaml\b/i, 'ml'],
  [/pascal|delphi|\bfpc\b|\bpas\b/i, 'pas'],
  [/perl/i, 'pl'],
  [/php/i, 'php'],
  [/dart/i, 'dart'],
  [/julia/i, 'jl'],
  [/\blua/i, 'lua'],
  [/\bnim\b/i, 'nim'],
  [/crystal/i, 'cr'],
  [/\bzig\b/i, 'zig'],
  [/racket/i, 'rkt'],
  [/clojure/i, 'clj'],
  [/lisp|sbcl/i, 'lisp'],
  [/elixir/i, 'ex'],
  [/erlang/i, 'erl'],
  [/fortran/i, 'f90'],
  [/cobol/i, 'cob'],
  [/assembl|\bnasm\b/i, 'asm'],
  [/\bd\b|\bdmd\b|\bldc\b|\bgdc\b/i, 'd'],
  [/bash|\bshell\b/i, 'sh'],
  [/\bsql\b|sqlite|mysql|postgres|oracle/i, 'sql'],
  [/^\s*r\b/i, 'r'],
  [/^\s*c\b|gnu c\d*\b|\bc\d\d\b/i, 'c'],
];

export function extForLanguage(language, hint) {
  const name = String(language || '').trim();
  const exact = EXACT[name.toLowerCase()];
  if (exact) return exact;
  for (const [re, ext] of RULES) if (re.test(name)) return ext;
  const h = String(hint || '')
    .replace(/^\./, '')
    .toLowerCase();
  return /^[a-z0-9]{1,6}$/.test(h) ? h : 'txt';
}

const LINE_PREFIX = {
  py: '#',
  rb: '#',
  sh: '#',
  r: '#',
  pl: '#',
  ex: '#',
  jl: '#',
  nim: '#',
  cr: '#',
  hs: '--',
  lua: '--',
  sql: '--',
  erl: '%',
  rkt: ';;',
  lisp: ';;',
  clj: ';;',
  asm: ';',
  cob: '*>',
  txt: '',
};
const BLOCK = { ml: ['(*', '*)'], pas: ['(*', '*)'] };

export function commentBlock(ext, lines) {
  if (BLOCK[ext]) {
    const [open, close] = BLOCK[ext];
    return `${open}\n${lines.map((l) => `  ${l}`).join('\n')}\n${close}\n`;
  }
  const p = LINE_PREFIX[ext] ?? '//';
  return lines.map((l) => (p ? `${p} ${l}` : l)).join('\n') + '\n';
}

// Puts the header at the top of the code, after a shebang or `<?php` line if there is one.
export function withHeader(ext, code, lines) {
  const header = commentBlock(ext, lines);
  let body = String(code).replace(/\r\n/g, '\n');
  if (!body.endsWith('\n')) body += '\n';
  const firstLine = body.slice(0, body.indexOf('\n') + 1);
  if (/^#!/.test(firstLine) || (ext === 'php' && /^\s*<\?php/.test(firstLine))) {
    return firstLine + header + '\n' + body.slice(firstLine.length);
  }
  return header + '\n' + body;
}

// The reverse of withHeader: the code as it was submitted. Text without that exact header is returned as is.
export function stripHeader(ext, text, lines) {
  const header = commentBlock(ext, lines) + '\n';
  const body = String(text).replace(/\r\n/g, '\n');
  const firstLine = body.slice(0, body.indexOf('\n') + 1);
  if (/^#!/.test(firstLine) || (ext === 'php' && /^\s*<\?php/.test(firstLine))) {
    const rest = body.slice(firstLine.length);
    return rest.startsWith(header) ? firstLine + rest.slice(header.length) : body;
  }
  return body.startsWith(header) ? body.slice(header.length) : body;
}
