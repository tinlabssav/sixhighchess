/**
 * Admin sign-in (milestone 9). The admin token is a Worker secret (ADMIN_TOKEN, set in the Cloudflare dashboard,
 * never in the repository). The admin page sends it in an `Authorization: Bearer <token>` header.
 *
 *  - No ADMIN_TOKEN configured (or one shorter than ADMIN_TOKEN_MIN): every admin route answers 404, as if it did not
 *    exist.
 *  - The comparison is in constant time: both values are hashed with SHA-256 and the two digests are compared byte by
 *    byte without stopping early, so the time taken says nothing about how much of the token was right.
 *  - Failed attempts are counted per client (a keyed hash of the address, kept an hour) by the reports object; after
 *    ADMIN_FAILURES.max failures in ADMIN_FAILURES.windowMs every attempt from that client is refused with 429, even with
 *    the right token, until the window has passed.
 */
import { RETENTION } from '../src/retention.js';

export const ADMIN_TOKEN_MIN = 24;
export const ADMIN_FAILURES = Object.freeze({ max: 5, windowMs: 15 * 60 * 1000 });
/** All failure counts are dropped after this long. */
export const ADMIN_FAILURES_KEEP_MS = RETENTION.reportAddressMs;

/** Is an admin token configured? */
export function adminConfigured(secret) {
  return typeof secret === 'string' && secret.length >= ADMIN_TOKEN_MIN;
}

/** The token from an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(header) {
  const m = /^Bearer ([\x21-\x7e]{1,512})$/.exec(typeof header === 'string' ? header.trim() : '');
  return m ? m[1] : null;
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** Equal bytes, compared without an early exit. */
export function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Does `given` equal the configured secret? Constant time (see above). */
export async function tokenMatches(given, secret) {
  if (!adminConfigured(secret) || typeof given !== 'string') return false;
  return constantTimeEqual(await sha256(given), await sha256(secret));
}
