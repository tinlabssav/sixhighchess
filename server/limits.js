/**
 * Limits on creating games, pure (no Cloudflare imports): which "client" a request counts against, and the limit.
 * The address is used only to count requests (worker/create-limiter.js); it is never stored with a game or logged.
 */

import { RETENTION } from '../src/retention.js';

/** At most this many games per client in any hour (the counts are kept for RETENTION.addressCountMs, one hour). */
export const CREATE_LIMIT = Object.freeze({ max: 20, windowMs: RETENTION.addressCountMs });

/**
 * The counting key for a client address (Cloudflare's CF-Connecting-IP header): an IPv4 address as it is, an IPv6
 * address cut to its /64 network (one home or phone usually has a whole /64, so counting single IPv6 addresses
 * would be easy to dodge). Anything unreadable counts as one shared client.
 */
export function clientKey(ip) {
  if (typeof ip !== 'string' || ip.length > 64) return 'unknown';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
  if (!/^[0-9a-fA-F:.]+$/.test(ip) || !ip.includes(':')) return 'unknown';
  const halves = ip.toLowerCase().split('::');
  if (halves.length > 2) return 'unknown';
  const part = (s) => (s ? s.split(':') : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  // an embedded IPv4 tail (::ffff:1.2.3.4) counts as two groups
  const groups = (list) => list.reduce((n, g) => n + (g.includes('.') ? 2 : 1), 0);
  const missing = 8 - groups(head) - groups(tail);
  if (halves.length === 1 ? missing !== 0 : missing < 0) return 'unknown';
  const all = [...head, ...Array(Math.max(0, missing)).fill('0'), ...tail];
  if (all.slice(0, 4).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return 'unknown';
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}
