// Only the extension may use this server, otherwise any open website could use up the quota.
// Web pages can't fake their Origin or send X-CP-Sync-Client (CORS). Other programs can, so a
// server on the internet also needs CP_SYNC_SECRET.

import { timingSafeEqual } from 'node:crypto';

export function isExtensionOrigin(origin) {
  return typeof origin === 'string' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
}

function sameSecret(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

const refuse = (status, error) => ({ status, error });

// null if allowed
export function checkAccess({ origin, client, secret }, env = process.env) {
  if (origin && !isExtensionOrigin(origin)) {
    return refuse(403, 'Only the CP Sync extension can use this server.');
  }
  if (client !== 'extension') {
    return refuse(403, 'Only the CP Sync extension can use this server.');
  }
  const allowedId = String(env.ALLOWED_EXTENSION_ID || '').trim();
  if (allowedId && origin !== `chrome-extension://${allowedId}`) {
    return refuse(403, 'This extension is not allowed to use this server (see ALLOWED_EXTENSION_ID).');
  }
  const required = String(env.CP_SYNC_SECRET || '').trim();
  if (env.VERCEL && !required) {
    return refuse(503, 'Set CP_SYNC_SECRET before running this server on the public internet.');
  }
  if (required && !sameSecret(secret || '', required)) {
    return refuse(401, 'Missing or wrong X-CP-Sync-Secret.');
  }
  return null;
}
