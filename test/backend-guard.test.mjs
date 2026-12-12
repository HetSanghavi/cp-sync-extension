// Who may use the AI backend (backend/guard.js): only the CP Sync extension, never a web page.
import test from 'node:test';
import assert from 'node:assert/strict';

import { checkAccess, isExtensionOrigin } from '../backend/guard.js';

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const ok = { origin: EXT, client: 'extension' };

test('extension origins are recognised', () => {
  assert.equal(isExtensionOrigin(EXT), true);
  assert.equal(isExtensionOrigin('https://evil.example'), false);
  assert.equal(isExtensionOrigin('chrome-extension://short'), false);
  assert.equal(isExtensionOrigin(undefined), false);
});

test('a web page is refused, even if it sends the extension header', () => {
  assert.equal(checkAccess({ origin: 'https://evil.example', client: 'extension' }, {}).status, 403);
  assert.equal(checkAccess({ origin: 'http://localhost:8080', client: 'extension' }, {}).status, 403);
});

test('requests without the extension header are refused', () => {
  assert.equal(checkAccess({ origin: EXT }, {}).status, 403);
  assert.equal(checkAccess({}, {}).status, 403);
});

test('the extension is let in (with or without an Origin header)', () => {
  assert.equal(checkAccess(ok, {}), null);
  assert.equal(checkAccess({ client: 'extension' }, {}), null);
});

test('ALLOWED_EXTENSION_ID limits it to one extension', () => {
  const env = { ALLOWED_EXTENSION_ID: 'abcdefghijklmnopabcdefghijklmnop' };
  assert.equal(checkAccess(ok, env), null);
  assert.equal(
    checkAccess({ origin: 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba', client: 'extension' }, env)
      .status,
    403,
  );
  assert.equal(checkAccess({ client: 'extension' }, env).status, 403);
});

test('a public deployment refuses everything until CP_SYNC_SECRET is set, then needs it', () => {
  assert.equal(checkAccess(ok, { VERCEL: '1' }).status, 503);
  const env = { VERCEL: '1', CP_SYNC_SECRET: 's3cret-value' };
  assert.equal(checkAccess(ok, env).status, 401);
  assert.equal(checkAccess({ ...ok, secret: 'wrong' }, env).status, 401);
  assert.equal(checkAccess({ ...ok, secret: 's3cret-value' }, env), null);
});
