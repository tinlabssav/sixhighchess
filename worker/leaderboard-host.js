/**
 * LeaderboardHost (milestone 14): what the LeaderboardDO Durable Object does (worker/index.js passes its ctx through).
 * One instance ('global') for now; it could be split later (see ARCHITECTURE.md). Written against the shape of
 * ctx.storage and tested under Node with a fake storage.
 *
 *   storage  { get, put, delete, list({prefix}), getAlarm, setAlarm }
 *
 * Three jobs:
 *  1. The gate for every puzzle request (`gate`): turns the browser's puzzle token into a keyed hash (HMAC-SHA-256 with
 *     a random key that never leaves this object and is kept as long as any result may be kept, so the same browser
 *     gets the same hash in every puzzle object) and counts the request against two sliding windows: per token hash
 *     and per address hash (the address hash comes from the CreateLimiter, as for games and reports). The token
 *     itself is never stored, here or anywhere.
 *  2. Points: puzzle objects call `award` after validating a solve that earns points. Idempotent: the key
 *     `a:<hash>:<puzzle id>` says the points for that puzzle were already given, so a retried notification never
 *     counts twice. The points and the solve time come from the puzzle object: points are fixed at solve time, and a
 *     solve counts for the week it was made in.
 *  3. The board (`board`): the top 50 players who show their name, This week (since Monday 00:00 UTC) or All time,
 *     and the asking browser's own rank, even outside the top 50 or with its name hidden (only it sees that).
 *
 * Stored (see ARCHITECTURE.md, "Retention"):
 *   key                    the HMAC key (random bytes)
 *   e:<hash>               {id, name, show, points, solved, week, weekPoints, weekSolved, lastAt, updatedAt}
 *   a:<hash>:<puzzle id>   {points, at}: points given for this puzzle
 *   t:<hash>, d:<addr>     request times for the rate limits (an hour)
 * An entry and its a: keys are deleted RETENTION.leaderboardEntryMs (365 days) after the entry's last update.
 */
import { rateLimit } from '../src/protocol.js';
import { checkName } from '../src/names.js';
import { PUZZLE_RESULT_LIMITS, PUZZLE_RESULT_TOKEN, PUZZLE_RESULT_ID, PUZZLE_RESULT_ENTRY, leaderboardWeekStart } from '../src/puzzle-results.js';

const KEY = 'key';
const ENTRY = 'e:';
const AWARD = 'a:';
const TOKEN_COUNT = 't:';
const ADDR_COUNT = 'd:';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{32}$/.test(h);
/** The name to show: the cleaned name if it passes the shared name rule, else none. */
export const leaderboardCleanName = (name) => {
  const c = checkName(name);
  return c.ok ? c.name : null;
};

export class LeaderboardHost {
  constructor({ storage, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)), limits = PUZZLE_RESULT_LIMITS }) {
    this.storage = storage;
    this.randomBytes = randomBytes;
    this.limits = limits;
    this.hmacKey = null;
    this.cache = null; // every entry, kept in memory between requests; dropped on any change
  }

  async _key() {
    if (this.hmacKey) return this.hmacKey;
    let raw = await this.storage.get(KEY);
    if (!raw) {
      raw = Array.from(this.randomBytes(32));
      await this.storage.put(KEY, raw);
    }
    this.hmacKey = await crypto.subtle.importKey('raw', new Uint8Array(raw), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return this.hmacKey;
  }

  /** The keyed hash of a puzzle token (32 hex digits). */
  async tokenHash(token) {
    const sig = await crypto.subtle.sign('HMAC', await this._key(), new TextEncoder().encode('puzzle|' + token));
    return hex(new Uint8Array(sig).slice(0, 16));
  }

  async _ensureAlarm(now) {
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(now + HOUR);
  }

  /**
   * Every puzzle request passes here first. `token` may be null (a leaderboard view without a token: only the address
   * is counted). @returns {{ok: true, hash} | {ok: false, code: 'TOO_MANY_REQUESTS', retryAfterMs}}
   */
  async gate(token, addr, now) {
    const hash = token && PUZZLE_RESULT_TOKEN.test(token) ? await this.tokenHash(token) : null;
    const addrKey = ADDR_COUNT + (isHash(addr) ? addr : 'unknown');
    const perAddr = rateLimit((await this.storage.get(addrKey)) || null, now, this.limits.perAddress);
    if (!perAddr.ok) return { ok: false, code: 'TOO_MANY_REQUESTS', retryAfterMs: Math.max(1000, perAddr.state[0] + this.limits.perAddress.windowMs - now) };
    let perToken = null;
    if (hash) {
      perToken = rateLimit((await this.storage.get(TOKEN_COUNT + hash)) || null, now, this.limits.perToken);
      if (!perToken.ok) return { ok: false, code: 'TOO_MANY_REQUESTS', retryAfterMs: Math.max(1000, perToken.state[0] + this.limits.perToken.windowMs - now) };
      await this.storage.put(TOKEN_COUNT + hash, perToken.state);
    }
    await this.storage.put(addrKey, perAddr.state);
    await this._ensureAlarm(now);
    return { ok: true, hash };
  }

  async _entries() {
    if (!this.cache) this.cache = [...(await this.storage.list({ prefix: ENTRY }))].map(([k, e]) => ({ hash: k.slice(ENTRY.length), ...e }));
    return this.cache;
  }

  async _putEntry(hash, entry) {
    await this.storage.put(ENTRY + hash, entry);
    this.cache = null;
  }

  /**
   * A validated solve that earns points (from a puzzle object). Idempotent by (hash, puzzle id): a second call for the
   * same pair changes nothing. `at` is the solve time: it decides the week the points count for.
   * @returns {{ok: true, duplicate: boolean}}
   */
  async award({ hash, puzzleId, points, at, name, show }, now) {
    if (!isHash(hash) || !PUZZLE_RESULT_ID.test(puzzleId || '') || !Number.isInteger(points) || points <= 0 || !Number.isFinite(at)) return { ok: false };
    const awardKey = AWARD + hash + ':' + puzzleId;
    if ((await this.storage.get(awardKey)) !== undefined) return { ok: true, duplicate: true };
    const week = leaderboardWeekStart(now);
    const solveWeek = leaderboardWeekStart(at);
    const e = (await this.storage.get(ENTRY + hash)) || { id: hex(this.randomBytes(8)), name: null, show: true, points: 0, solved: 0, week, weekPoints: 0, weekSolved: 0, lastAt: 0, updatedAt: now };
    if (e.week !== week) Object.assign(e, { week, weekPoints: 0, weekSolved: 0 });
    e.points += points;
    e.solved += 1;
    if (solveWeek === week) {
      e.weekPoints += points;
      e.weekSolved += 1;
    }
    e.name = leaderboardCleanName(name) || e.name;
    e.show = show !== false;
    e.lastAt = Math.max(e.lastAt, at);
    e.updatedAt = now;
    await this.storage.put(awardKey, { points, at });
    await this._putEntry(hash, e);
    await this._ensureAlarm(now);
    return { ok: true, duplicate: false };
  }

  /** The Settings switch "Show my name in puzzle lists" (and the current name). @returns {boolean} an entry existed */
  async setShow(hash, show, name, now) {
    if (!isHash(hash)) return false;
    const e = await this.storage.get(ENTRY + hash);
    if (!e) return false;
    e.show = Boolean(show);
    e.name = leaderboardCleanName(name) || e.name;
    e.updatedAt = now;
    await this._putEntry(hash, e);
    return true;
  }

  /**
   * The board. `hash`: the asking browser's token hash, or null. Rows are the players who show their name, by points
   * (equal points share a rank), then puzzles solved, then who got there first.
   * @returns {{period, weekStart, top: [{rank, entry, name, points, solved}], me: {rank, points, solved, shown} | null}}
   */
  async board(hash, period, now) {
    const week = leaderboardWeekStart(now);
    const value = (e) => (period === 'week' ? (e.week === week ? { points: e.weekPoints, solved: e.weekSolved } : { points: 0, solved: 0 }) : { points: e.points, solved: e.solved });
    const rows = (await this._entries()).map((e) => ({ e, ...value(e) })).filter((r) => r.points > 0);
    const order = (a, b) => b.points - a.points || b.solved - a.solved || a.e.lastAt - b.e.lastAt || (a.e.id < b.e.id ? -1 : 1);
    const pub = rows.filter((r) => r.e.show && r.e.name).sort(order);
    const rankOf = (points) => 1 + pub.filter((r) => r.points > points).length;
    const top = pub.slice(0, this.limits.topShown).map((r) => ({ rank: rankOf(r.points), entry: r.e.id, name: r.e.name, points: r.points, solved: r.solved }));
    let me = null;
    const mine = isHash(hash) ? rows.find((r) => r.e.hash === hash) : null;
    if (mine) me = { rank: rankOf(mine.points), points: mine.points, solved: mine.solved, shown: Boolean(mine.e.show && mine.e.name), entry: mine.e.id };
    return { period, weekStart: week, top, me };
  }

  /** "Delete my puzzle results": the entry and every award key of this hash. @returns {boolean} anything was deleted */
  async deleteToken(hash) {
    if (!isHash(hash)) return false;
    let any = await this.storage.delete(ENTRY + hash);
    for (const [k] of await this.storage.list({ prefix: AWARD + hash + ':' })) any = (await this.storage.delete(k)) || any;
    await this.storage.delete(TOKEN_COUNT + hash);
    this.cache = null;
    return Boolean(any);
  }

  /** The name of a public entry (for a report), or null. */
  async entryName(entryId) {
    if (!PUZZLE_RESULT_ENTRY.test(entryId || '')) return null;
    const e = (await this._entries()).find((x) => x.id === entryId);
    return e && e.name ? e.name : null;
  }

  /**
   * Admin: removes an entry from the board (a reported name). Its award keys stay, so the same puzzles do not earn the
   * points again; the player appears again only with new solves. @returns {boolean}
   */
  async removeEntry(entryId) {
    if (!PUZZLE_RESULT_ENTRY.test(entryId || '')) return false;
    const e = (await this._entries()).find((x) => x.id === entryId);
    if (!e) return false;
    await this.storage.delete(ENTRY + e.hash);
    this.cache = null;
    return true;
  }

  /** Alarm (hourly while anything is stored): old counts, and entries (with their award keys) past their period. */
  async cleanup(now) {
    let left = 0;
    for (const prefix of [TOKEN_COUNT, ADDR_COUNT]) {
      for (const [k, times] of await this.storage.list({ prefix })) {
        if (times.some((t) => now - t < this.limits.perToken.windowMs)) left++;
        else await this.storage.delete(k);
      }
    }
    const live = new Set();
    const expired = new Set();
    for (const [k, e] of await this.storage.list({ prefix: ENTRY })) {
      const hash = k.slice(ENTRY.length);
      if (now - e.updatedAt >= this.limits.entryMs) {
        await this.storage.delete(k);
        expired.add(hash);
      } else {
        live.add(hash);
        left++;
      }
    }
    for (const [k, a] of await this.storage.list({ prefix: AWARD })) {
      const hash = k.slice(AWARD.length, AWARD.length + 32);
      // an award key goes with its entry; without an entry (removed by the admin) a period after it was given
      if (expired.has(hash) || (!live.has(hash) && now - a.at >= this.limits.entryMs)) await this.storage.delete(k);
      else left++;
    }
    this.cache = null;
    if (left) await this.storage.setAlarm(now + HOUR);
  }
}
