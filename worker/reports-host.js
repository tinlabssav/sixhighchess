/**
 * ReportsHost (milestone 9): what the ReportsDO Durable Object does (worker/index.js passes its ctx through). One
 * instance ('global'). Written against the shape of ctx.storage, tested under Node with a fake storage.
 *
 *   storage  { get, put, delete, list({prefix}), getAlarm, setAlarm }
 *
 * What is stored, and for how long (see ARCHITECTURE.md, "Retention"):
 *  - each report: {id, gameId, reason, text, at, handled}, deleted REPORT_LIMITS.keepMs (90 days) after `at`;
 *  - per report a dedup entry: a salted SHA-256 hash of (game id, seat token) -> time, deleted with the report. The
 *    salt is random, never leaves this object, and is replaced once no dedup entry is left;
 *  - per client address hash (made by the CreateLimiter, never the address) the times of its recent reports and of its
 *    failed admin sign-ins, deleted an hour after the last one.
 * Never an address, a seat token, or a player's name (the report text may mention one: it is what the reporter wrote),
 * except in a name report (milestone 14), which keeps the reported name as it was shown, the puzzle id and the entry's
 * public id; the reporter's puzzle token hash only goes into the salted "once per entry" hash.
 */
import { REPORT_LIMITS } from '../server/reports.js';
import { ADMIN_FAILURES, ADMIN_FAILURES_KEEP_MS } from '../server/admin-auth.js';
import { rateLimit, PUZZLE_NAME_REPORT_REASON } from '../src/protocol.js';

const SALT_KEY = 'salt';
const GLOBAL_KEY = 'global';
const REPORT = 'r:'; // r:<time, 15 digits>:<id> -> report
const DEDUP = 'd:'; // d:<hash> -> time
const ADDR = 'a:'; // a:<address hash> -> [report times]
const FAIL = 'f:'; // f:<address hash> -> [failed sign-in times]
const HOUR = 60 * 60 * 1000;

const pad = (n) => String(Math.max(0, Math.floor(n))).padStart(15, '0');
const isAddr = (a) => typeof a === 'string' && /^[0-9a-f]{32}$/.test(a);

export class ReportsHost {
  constructor({ storage, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)), makeId = () => crypto.randomUUID(), limits = REPORT_LIMITS }) {
    this.storage = storage;
    this.randomBytes = randomBytes;
    this.makeId = makeId;
    this.limits = limits;
  }

  async _salt() {
    let salt = await this.storage.get(SALT_KEY);
    if (!salt) {
      salt = Array.from(this.randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
      await this.storage.put(SALT_KEY, salt);
    }
    return salt;
  }

  async _dedupKey(gameId, token) {
    const text = `${await this._salt()}|${gameId}|${token}`;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return DEDUP + Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async _ensureAlarm(now) {
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(now + HOUR);
  }

  /**
   * Stores a report. The caller (the Worker) has already checked the request (parseReportRequest) and that `token`
   * holds a seat in `gameId`. `addr` is the client's address hash (or null).
   * @returns {{ok: true, id} | {ok: false, code: 'ALREADY_REPORTED' | 'TOO_MANY_REPORTS'}}
   */
  async add({ gameId, token, reason, text, addr }, now) {
    return this._store(await this._dedupKey(gameId, token), { gameId, reason, text }, addr, now);
  }

  /**
   * Milestone 14: a report about a name in a puzzle list (kind 'puzzle', with the puzzle id), on the leaderboard
   * (kind 'leaderboard') or in a daily puzzle's list (kind 'daily', with the day as puzzleId). `entry` is the entry's public id, `name` the name as it was shown, `reporter` the reporter's
   * puzzle token hash (only used, salted again, for "once per entry"). Same limits as game reports.
   */
  async addNameReport({ kind, puzzleId, entry, name, reporter, addr }, now) {
    const target = `name|${kind}|${puzzleId || ''}|${entry}`;
    return this._store(await this._dedupKey(target, reporter), { gameId: null, reason: PUZZLE_NAME_REPORT_REASON, text: '', kind, puzzleId: puzzleId || null, entry, name }, addr, now);
  }

  async _store(dedupKey, fields, addr, now) {
    if ((await this.storage.get(dedupKey)) !== undefined) return { ok: false, code: 'ALREADY_REPORTED' };
    const global = rateLimit((await this.storage.get(GLOBAL_KEY)) || null, now, this.limits.global);
    if (!global.ok) return { ok: false, code: 'TOO_MANY_REPORTS' };
    const addrKey = ADDR + (isAddr(addr) ? addr : 'unknown');
    const perAddr = rateLimit((await this.storage.get(addrKey)) || null, now, this.limits.perAddress);
    if (!perAddr.ok) return { ok: false, code: 'TOO_MANY_REPORTS' };
    const stored = await this.storage.list({ prefix: REPORT });
    if (stored.size >= this.limits.maxStored) return { ok: false, code: 'TOO_MANY_REPORTS' };
    const id = this.makeId();
    await this.storage.put(REPORT + pad(now) + ':' + id, { id, ...fields, at: now, handled: false });
    await this.storage.put(dedupKey, now);
    await this.storage.put(GLOBAL_KEY, global.state);
    await this.storage.put(addrKey, perAddr.state);
    await this._ensureAlarm(now);
    return { ok: true, id };
  }

  /**
   * All reports kept, newest first: [{id, gameId, reason, text, at, handled}]; a name report (milestone 14) has
   * gameId null and also {kind, puzzleId, entry, name}.
   */
  async list() {
    const out = [];
    for (const [, r] of await this.storage.list({ prefix: REPORT })) {
      const item = { id: r.id, gameId: r.gameId, reason: r.reason, text: r.text, at: r.at, handled: Boolean(r.handled) };
      if (r.reason === PUZZLE_NAME_REPORT_REASON) Object.assign(item, { kind: r.kind, puzzleId: r.puzzleId, entry: r.entry, name: r.name, removed: Boolean(r.removed) });
      out.push(item);
    }
    return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  }

  /** Marks a report handled (or not). @returns {boolean} false if there is no such report */
  async setHandled(id, handled = true) {
    for (const [key, r] of await this.storage.list({ prefix: REPORT })) {
      if (r.id !== id) continue;
      await this.storage.put(key, { ...r, handled: Boolean(handled) });
      return true;
    }
    return false;
  }

  /** Milestone 14: marks the name reports about an entry as removed (the admin removed it). */
  async markEntryRemoved(kind, puzzleId, entry) {
    for (const [key, r] of await this.storage.list({ prefix: REPORT })) {
      if (r.reason === PUZZLE_NAME_REPORT_REASON && r.kind === kind && (r.puzzleId || null) === (puzzleId || null) && r.entry === entry) {
        await this.storage.put(key, { ...r, removed: true, handled: true });
      }
    }
  }

  /** May this client try to sign in to the admin pages now? */
  async adminAllowed(addr, now) {
    const times = (await this.storage.get(FAIL + (isAddr(addr) ? addr : 'unknown'))) || [];
    const recent = times.filter((t) => now - t < ADMIN_FAILURES.windowMs);
    if (recent.length < ADMIN_FAILURES.max) return { ok: true };
    return { ok: false, retryAfterMs: Math.max(1000, recent[0] + ADMIN_FAILURES.windowMs - now) };
  }

  /** Counts a failed admin sign-in for this client. */
  async adminFailed(addr, now) {
    const key = FAIL + (isAddr(addr) ? addr : 'unknown');
    const times = ((await this.storage.get(key)) || []).filter((t) => now - t < ADMIN_FAILURES_KEEP_MS);
    times.push(now);
    await this.storage.put(key, times.slice(-50));
    await this._ensureAlarm(now);
  }

  /** Alarm (hourly while anything is stored): deletes old reports, dedup entries and counts. */
  async cleanup(now) {
    const keep = this.limits.keepMs;
    for (const [key, r] of await this.storage.list({ prefix: REPORT })) if (now - r.at >= keep) await this.storage.delete(key);
    let dedupLeft = 0;
    for (const [key, at] of await this.storage.list({ prefix: DEDUP })) {
      if (now - at >= keep) await this.storage.delete(key);
      else dedupLeft++;
    }
    let countsLeft = 0;
    for (const prefix of [ADDR, FAIL]) {
      for (const [key, times] of await this.storage.list({ prefix })) {
        if (times.some((t) => now - t < ADMIN_FAILURES_KEEP_MS)) countsLeft++;
        else await this.storage.delete(key);
      }
    }
    const global = (await this.storage.get(GLOBAL_KEY)) || [];
    if (!global.some((t) => now - t < this.limits.global.windowMs)) await this.storage.delete(GLOBAL_KEY);
    if (!dedupLeft) await this.storage.delete(SALT_KEY); // nothing to deduplicate: a fresh salt next time
    const reportsLeft = (await this.storage.list({ prefix: REPORT })).size;
    if (reportsLeft || dedupLeft || countsLeft) await this.storage.setAlarm(now + HOUR);
  }
}
