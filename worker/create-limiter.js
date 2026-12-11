/**
 * CreateLimiterHost: counts game creations per client for the CreateLimiter Durable Object (worker/index.js), so that
 * one client cannot create more than CREATE_LIMIT games an hour. Written against the shape of ctx.storage, tested with
 * a fake one.
 *
 * Privacy: the client address arrives only in memory. It is turned into a keyed hash (HMAC-SHA-256 with a random key
 * that never leaves this object), and only that hash and the request times are stored. Entries are deleted an hour
 * after their last request, and once no entry is left the key itself is replaced, so old hashes cannot be linked to
 * new ones. Nothing is logged.
 *
 *   storage  { get, put, delete, list({prefix}), getAlarm, setAlarm }
 */
import { CREATE_LIMIT, clientKey } from '../server/limits.js';
import { rateLimit } from '../src/protocol.js';

const SALT_KEY = 'salt';
const PREFIX = 'k:';

export class CreateLimiterHost {
  constructor({ storage, limit = CREATE_LIMIT, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)) }) {
    this.storage = storage;
    this.limit = limit;
    this.randomBytes = randomBytes;
    this.hmacKey = null;
  }

  async _key() {
    if (this.hmacKey) return this.hmacKey;
    let salt = await this.storage.get(SALT_KEY);
    if (!salt) {
      salt = Array.from(this.randomBytes(32));
      await this.storage.put(SALT_KEY, salt);
    }
    this.hmacKey = await crypto.subtle.importKey('raw', new Uint8Array(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return this.hmacKey;
  }

  /**
   * The address key: a keyed hash of the client's address (IPv4, or its IPv6 /64). The lobby (milestone 6) keeps this
   * key, never the address, for its own per-address limit and to count Play now games against the creation limit.
   */
  async hash(ip) {
    const sig = await crypto.subtle.sign('HMAC', await this._key(), new TextEncoder().encode(clientKey(ip)));
    return Array.from(new Uint8Array(sig).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Counts one game creation for this client address.
   * @returns {{ok: true} | {ok: false, retryAfterMs: number}}
   */
  async check(ip, now) {
    return this.checkKey(await this.hash(ip), now);
  }

  /** As check(), for an address key made by hash(). */
  async checkKey(hash, now) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{32}$/.test(hash)) hash = await this.hash(null); // unknown: one shared client
    const key = PREFIX + hash;
    const res = rateLimit((await this.storage.get(key)) || null, now, this.limit);
    if (!res.ok) return { ok: false, retryAfterMs: Math.max(1000, res.state[0] + this.limit.windowMs - now) };
    await this.storage.put(key, res.state);
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(now + this.limit.windowMs);
    return { ok: true };
  }

  /** Alarm: deletes entries without a request in the last hour; replaces the key when nothing is left. */
  async cleanup(now) {
    const entries = await this.storage.list({ prefix: PREFIX });
    let left = 0;
    for (const [key, times] of entries) {
      if (times.some((t) => now - t < this.limit.windowMs)) left++;
      else await this.storage.delete(key);
    }
    if (left) {
      await this.storage.setAlarm(now + this.limit.windowMs);
    } else {
      await this.storage.delete(SALT_KEY);
      this.hmacKey = null;
    }
  }
}
