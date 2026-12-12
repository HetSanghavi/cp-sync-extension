// Decides who may use this server. Only the CP Sync extension should: any website you have open
// could otherwise send your code here and use up your OpenRouter quota.
//
// - Web pages always send an "Origin" header they can't fake; anything that isn't an extension
//   origin (chrome-extension://<32 letters a-p>) is refused.
// - The extension also sends "X-CP-Sync-Client: extension". A web page can't add a custom header
//   to a request to this server unless the server allows it in a CORS check, which it never does
//   for web pages.
// - A copy deployed on the public internet (e.g. Vercel) must also have CP_SYNC_SECRET set, and
//   requests must carry the same value in "X-CP-Sync-Secret". Without it a deployed copy refuses
//   everything, since programs other than browsers can send any headers they like.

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

// Returns null when the request may go through, otherwise { status, error }.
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
