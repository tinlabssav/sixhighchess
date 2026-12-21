/**
 * DailyHost: what one DailyDO Durable Object does (one object per UTC day, named by the day; worker/index.js passes its
 * ctx through). Written against the shape of ctx.storage and tested under Node with a fake storage.
 *
 *   storage   { get, put, delete, list({prefix}), deleteAll, getAlarm, setAlarm }
 *   validate  (puzzle, outcome, moves) -> boolean: server/puzzle-check.js, the shared solver's check of a solve
 *
 * Stored (see ARCHITECTURE.md, "Retention"), never a token and never an address:
 *   day        the day this object is for ('YYYY-MM-DD')
 *   o:<hash>   the time this browser (keyed hash of its puzzle token) first opened the day's puzzle; deleted with its
 *              result or after RETENTION.dailyOpenedMs
 *   r:<hash>   {id, name, show, firstTry, ms, at}: one solve per browser and day. id: a random public id (for reports);
 *              name: the display name at the time, if it passed the name rule; ms: the solving time, only when the
 *              server saw the puzzle opened (else null: counted, never ranked)
 *   counts     {solvers, firstTry}
 * Everything is deleted RETENTION.dailyResultMs (400 days) after the day ended.
 *
 * The fastest first-try solvers who show their name are read from the records when asked (a day has few solvers
 * at this size; a kept top list can come later if it grows).
 */
import { checkName } from '../src/names.js';
import { dailyDayStart, dailyIsDay } from '../src/daily.js';
import { DAILY_RESULT_LIMITS, dailyResultMinMs } from '../src/daily-results.js';
import { PUZZLE_RESULT_ENTRY } from '../src/puzzle-results.js';
import { puzzleResultValid } from '../server/puzzle-check.js';

const OPENED = 'o:';
const RECORD = 'r:';
const COUNTS = 'counts';
const DAY_KEY = 'day';
const DAY_MS = 24 * 60 * 60 * 1000;

const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{32}$/.test(h);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const emptyCounts = () => ({ solvers: 0, firstTry: 0 });

export class DailyHost {
  constructor({ storage, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)), limits = DAILY_RESULT_LIMITS, validate = puzzleResultValid }) {
    this.storage = storage;
    this.randomBytes = randomBytes;
    this.limits = limits;
    this.validate = validate;
  }

  /** Remembers which day this object is for (its alarm needs it). */
  async _day(day) {
    if (!dailyIsDay(day)) throw new Error('not a day');
    if ((await this.storage.get(DAY_KEY)) !== day) await this.storage.put(DAY_KEY, day);
  }

  /** The next alarm: the opened times go 48 hours after the day ended; everything goes 400 days after it. */
  async _schedule(day, now) {
    const end = dailyDayStart(day) + DAY_MS;
    const opened = end + this.limits.openedMs;
    const all = end + this.limits.recordMs;
    await this.storage.setAlarm(Math.max(now + 1000, now < opened && (await this.storage.list({ prefix: OPENED })).size ? opened : all));
  }

  async _counts() {
    return { ...emptyCounts(), ...((await this.storage.get(COUNTS)) || {}) };
  }

  /** "Opened": the first time only, so the server's time runs from the first look at the puzzle. */
  async open(day, hash, now) {
    if (!isHash(hash)) return { ok: false, code: 'BAD_TOKEN' };
    await this._day(day);
    if (!(await this.storage.get(OPENED + hash)) && !(await this.storage.get(RECORD + hash))) await this.storage.put(OPENED + hash, now);
    await this._schedule(day, now);
    return { ok: true };
  }

  /**
   * A solve. The Worker has checked the request (dailyResultParse, the day) and turned the token into `hash`; `puzzle`
   * is the day's puzzle. Refused: a second solve of the same browser (ALREADY_SUBMITTED), moves that do not solve the
   * puzzle (RESULT_INVALID), a time under dailyResultMinMs by the page's or the server's clock (TOO_FAST).
   * @returns {{ok: true, stats} | {ok: false, code}}
   */
  async result(day, { hash, puzzle, moves, firstTry, ms, name, show }, now) {
    if (!isHash(hash)) return { ok: false, code: 'BAD_TOKEN' };
    await this._day(day);
    if (await this.storage.get(RECORD + hash)) return { ok: false, code: 'ALREADY_SUBMITTED' };
    if (!puzzle || !this.validate(puzzle, 'solved', moves)) return { ok: false, code: 'RESULT_INVALID' };
    const min = dailyResultMinMs(puzzle);
    const opened = await this.storage.get(OPENED + hash);
    const serverMs = Number.isFinite(opened) && now >= opened ? now - opened : null;
    if (ms < min || (serverMs !== null && serverMs < min)) return { ok: false, code: 'TOO_FAST' };
    // the page's time counts only the visible tab, so it is at most the server's (plus the request's way); never more
    const time = serverMs === null ? null : Math.min(ms, serverMs + this.limits.toleranceMs);
    const checked = checkName(name);
    const rec = { id: hex(this.randomBytes(8)), name: checked.ok ? checked.name : null, show: Boolean(show), firstTry: Boolean(firstTry), ms: time, at: now };
    const counts = await this._counts();
    counts.solvers++;
    if (rec.firstTry) counts.firstTry++;
    await this.storage.put(RECORD + hash, rec);
    await this.storage.put(COUNTS, counts);
    await this.storage.delete(OPENED + hash);
    await this._schedule(day, now);
    return { ok: true, stats: await this.stats(day, hash) };
  }

  /** The ranked records: first try, timed; fastest first, then the earlier solve. */
  async _ranked() {
    return [...(await this.storage.list({ prefix: RECORD }))]
      .filter(([, r]) => r.firstTry && Number.isFinite(r.ms))
      .sort((a, b) => a[1].ms - b[1].ms || a[1].at - b[1].at || (a[0] < b[0] ? -1 : 1));
  }

  /**
   * The day's numbers and the fastest first-try solvers who show their name. `hash` (may be null) adds the asker's own
   * result and rank among all first-try solvers (named or not; only the asker sees it).
   * @returns {{day, solvers, firstTry, top: [{entry, name, ms}], me: {firstTry, ms, rank} | null}}
   */
  async stats(day, hash) {
    const counts = await this._counts();
    const ranked = await this._ranked();
    const top = ranked.filter(([, r]) => r.show && r.name).slice(0, this.limits.topShown).map(([k, r]) => ({ entry: r.id, name: r.name, ms: r.ms, me: k === RECORD + hash }));
    const mine = isHash(hash) ? await this.storage.get(RECORD + hash) : undefined;
    const rank = mine ? ranked.findIndex(([k]) => k === RECORD + hash) : -1;
    return {
      day,
      solvers: counts.solvers,
      firstTry: counts.firstTry,
      top: top.map(({ entry, name, ms, me }) => (me ? { entry, name, ms, me: true } : { entry, name, ms })),
      me: mine ? { firstTry: mine.firstTry, ms: mine.ms, rank: rank >= 0 ? rank + 1 : null } : null,
    };
  }

  /** The Settings switch "Show my name in puzzle lists" (and the name at the time). @returns {boolean} */
  async setShow(hash, show, name) {
    const rec = isHash(hash) ? await this.storage.get(RECORD + hash) : undefined;
    if (!rec) return false;
    const checked = checkName(name);
    await this.storage.put(RECORD + hash, { ...rec, show: Boolean(show), name: checked.ok ? checked.name : rec.name });
    return true;
  }

  async _remove(key, rec) {
    const counts = await this._counts();
    counts.solvers = Math.max(0, counts.solvers - 1);
    if (rec.firstTry) counts.firstTry = Math.max(0, counts.firstTry - 1);
    await this.storage.put(COUNTS, counts);
    await this.storage.delete(key);
  }

  /** "Delete my puzzle results": this browser's solve and opened time for the day. @returns {boolean} */
  async deleteToken(hash) {
    if (!isHash(hash)) return false;
    const rec = await this.storage.get(RECORD + hash);
    if (rec) await this._remove(RECORD + hash, rec);
    return Boolean(rec) | (await this.storage.delete(OPENED + hash));
  }

  /** The name of a record by its public id (for a report), or null. */
  async entryName(entryId) {
    if (!PUZZLE_RESULT_ENTRY.test(entryId || '')) return null;
    for (const [, r] of await this.storage.list({ prefix: RECORD })) if (r.id === entryId) return r.name || null;
    return null;
  }

  /** Admin: removes a record by its public id (a reported name). @returns {boolean} */
  async removeEntry(entryId) {
    if (!PUZZLE_RESULT_ENTRY.test(entryId || '')) return false;
    for (const [k, r] of await this.storage.list({ prefix: RECORD })) {
      if (r.id !== entryId) continue;
      await this._remove(k, r);
      return true;
    }
    return false;
  }

  /** Alarm: deletes opened times after 48 hours, and everything 400 days after the day ended. */
  async alarm(now) {
    const day = await this.storage.get(DAY_KEY);
    if (!dailyIsDay(day)) return this.storage.deleteAll();
    const end = dailyDayStart(day) + DAY_MS;
    if (now >= end + this.limits.recordMs) return this.storage.deleteAll();
    for (const [k, t] of await this.storage.list({ prefix: OPENED })) if (now - t >= this.limits.openedMs || now >= end + this.limits.openedMs) await this.storage.delete(k);
    await this._schedule(day, now);
  }
}
