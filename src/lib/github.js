// Minimal GitHub REST client: just the calls needed to make one commit that touches many files.

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

export function parseRepo(input) {
  const s = String(input || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(s);
  return m ? { owner: m[1], repo: m[2] } : null;
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function createGitHub({ token, owner, repo, fetchImpl = fetch }) {
  const base = `https://api.github.com/repos/${owner}/${repo}`;

  async function req(method, path, body, accept = 'application/vnd.github+json') {
    const res = await fetchImpl(base + path, {
      method,
      // GitHub lets browsers cache its answers for 60 s. A cached branch head would make the next commit
      // (a retry, the next import batch, a second Accepted) build on an old commit: "not a fast forward".
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let message = `${res.status} ${res.statusText || ''}`.trim();
      try {
        const j = await res.json();
        if (j?.message) message = j.message;
      } catch {}
      throw new GitHubError(message, res.status);
    }
    if (res.status === 204) return null;
    return accept.includes('raw') ? res.text() : res.json();
  }

  return {
    getRepo: () => req('GET', ''),

    // Returns the commit SHA a branch points to, or null when the branch (or the whole repo) is empty.
    async getRef(branch) {
      try {
        const r = await req('GET', `/git/ref/heads/${encodePath(branch)}`);
        return r?.object?.sha || null;
      } catch (e) {
        if (e.status === 404 || e.status === 409) return null;
        throw e;
      }
    },

    getCommit: (sha) => req('GET', `/git/commits/${sha}`),

    async readFile(path, ref) {
      try {
        return await req(
          'GET',
          `/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
          null,
          'application/vnd.github.raw+json',
        );
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },

    putFile: (path, text, message, branch) =>
      req('PUT', `/contents/${encodePath(path)}`, {
        message,
        content: base64Utf8(text),
        ...(branch ? { branch } : {}),
      }),

    createTree: (baseTree, tree) => req('POST', '/git/trees', { base_tree: baseTree, tree }),

    createCommit: (message, tree, parents) => req('POST', '/git/commits', { message, tree, parents }),

    updateRef: (branch, sha) => req('PATCH', `/git/refs/heads/${encodePath(branch)}`, { sha, force: false }),
  };
}
