/**
 * PuzzleHost (milestone 14): what one PuzzleDO Durable Object does (one object per puzzle id; worker/index.js passes
 * its ctx through). Written against the shape of ctx.storage, tested under Node with a fake storage.
 *
 *   storage  { get, put, delete, list({prefix}), getAlarm, setAlarm }
 *   puzzle   the puzzle (from puzzles/classic.json), or null if the id is unknown
 *   notifyLeaderboard(award) -> Promise  the LeaderboardDO's award() (idempotent); a failure is retried by the alarm
 *
 * One record per browser (keyed by the keyed hash of its puzzle token, made by the LeaderboardDO; never the token, never
 * an address), the best outcome kept (src/puzzle-results.js puzzleResultCompare):
 *   r:<hash>  {id, name, show, outcome, hints, attempts, ms, solvedAt, at, updatedAt}
 *             id: a random public id (for reports; the hash is never shown); name: the display name at the time of the
 *             result, if it passed the name rule; show: "Show my name in puzzle lists"; ms: the time from "opened" to
 *             the result, when known; solvedAt: the first solve; at: the first result; updatedAt: the last change.
 *   o:<hash>  the time this browser last opened the puzzle (deleted with the result, or after RETENTION.puzzleOpenedMs)
 *   n:<hash>  a points notification for the leaderboard that has not gone through yet {points, at, name, show, tries, next}
 *   counts    {clean, hinted, gaveUp}: results by category, kept when records are evicted or expire (anonymous)
 * At most PUZZLE_RESULT_LIMITS.recordsMax records: above that the least recently updated is evicted. A record is deleted
 * RETENTION.puzzleRecordMs (365 days) after its last update.
 *
 * Points: only the browser's first result on this puzzle can earn them (a solve with at most the first hint), so a
 * player who gave up, or used the second hint, cannot come back and earn them by solving again.
 */
import { puzzleResultValid } from '../server/puzzle-check.js';
import { checkName } from '../src/names.js';
import { PUZZLE_RESULT_LIMITS, PUZZLE_RESULT_ENTRY, leaderboardPoints, puzzleResultCounts, puzzleResultCompare, puzzleResultCategory } from '../src/puzzle-results.js';

const RECORD = 'r:';
const OPENED = 'o:';
const NOTIFY = 'n:';
const COUNTS = 'counts';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{32}$/.test(h);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const emptyCounts = () => ({ clean: 0, hinted: 0, gaveUp: 0 });

export class PuzzleHost {
  constructor({ storage, puzzle, notifyLeaderboard = async () => {}, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)), limits = PUZZLE_RESULT_LIMITS, validate = puzzleResultValid }) {
    this.storage = storage;
    this.puzzle = puzzle;
    this.notifyLeaderboard = notifyLeaderboard;
    this.randomBytes = randomBytes;
    this.limits = limits;
    this.validate = validate;
  }

  async _counts() {
    return { ...emptyCounts(), ...((await this.storage.get(COUNTS)) || {}) };
  }

  /** Sets the one alarm: soon for a pending notification, else daily while anything is stored. */
  async _schedule(now) {
    let at = null;
    for (const [, n] of await this.storage.list({ prefix: NOTIFY })) at = at === null ? n.next : Math.min(at, n.next);
    const anything = (await this.storage.list({ prefix: RECORD })).size || (await this.storage.list({ prefix: OPENED })).size;
    if (anything) at = at === null ? now + DAY : Math.min(at, now + DAY);
    if (at !== null) await this.storage.setAlarm(Math.max(at, now + 1000));
  }

  /** "Puzzle opened": remembers the time, so that the result can say how long it took. */
  async open(hash, now) {
    if (!puzzleResultCounts(this.puzzle) || !isHash(hash)) return { ok: false, code: 'NO_SUCH_PUZZLE' };
    await this.storage.put(OPENED + hash, now);
    if ((await this.storage.getAlarm()) === null) await this._schedule(now);
    return { ok: true };
  }

  /**
   * A finished puzzle. The Worker has checked the request's shape (puzzleResultParse) and turned the token into `hash`.
   * The moves are replayed (server/puzzle-check.js); an invalid result changes nothing.
   * @returns {{ok: true, stats} | {ok: false, code}}
   */
  async result({ hash, outcome, hints, attempts, moves, name, show }, now) {
    if (!puzzleResultCounts(this.puzzle)) return { ok: false, code: 'NO_SUCH_PUZZLE' }; // also a Beginner puzzle: never stored
    if (!isHash(hash)) return { ok: false, code: 'BAD_TOKEN' };
    if (!this.validate(this.puzzle, outcome, moves)) return { ok: false, code: 'RESULT_INVALID' };
    const opened = await this.storage.get(OPENED + hash);
    const ms = Number.isFinite(opened) && now >= opened && now - opened < this.limits.openedMs ? now - opened : null;
    const checked = checkName(name);
    const fresh = { outcome, hints: outcome === 'solved' ? hints : Math.max(hints, 0), attempts, ms };
    const was = await this.storage.get(RECORD + hash);
    const counts = await this._counts();
    let rec;
    if (!was) {
      rec = { id: hex(this.randomBytes(8)), name: checked.ok ? checked.name : null, show: Boolean(show), ...fresh, solvedAt: outcome === 'solved' ? now : null, at: now, updatedAt: now };
      counts[puzzleResultCategory(rec)]++;
      // points: only for the first result this browser reports on this puzzle
      const points = leaderboardPoints(this.puzzle.band, outcome, hints);
      if (points > 0) await this.storage.put(NOTIFY + hash, { points, at: now, name: rec.name, show: rec.show, tries: 0, next: now });
    } else {
      rec = { ...was, show: Boolean(show), updatedAt: now };
      if (puzzleResultCompare(fresh, was) < 0) {
        counts[puzzleResultCategory(was)] = Math.max(0, counts[puzzleResultCategory(was)] - 1);
        Object.assign(rec, fresh);
        if (checked.ok) rec.name = checked.name; // the name at the time of the better result
        if (outcome === 'solved' && !rec.solvedAt) rec.solvedAt = now;
        counts[puzzleResultCategory(rec)]++;
      }
    }
    await this.storage.put(RECORD + hash, rec);
    await this.storage.put(COUNTS, counts);
    await this.storage.delete(OPENED + hash);
    await this._evict();
    await this._sendPending(hash, now);
    await this._schedule(now);
    return { ok: true, stats: await this.stats(hash) };
  }

  /** Keeps at most recordsMax records: the least recently updated go first (the counts stay). */
  async _evict() {
    const all = await this.storage.list({ prefix: RECORD });
    if (all.size <= this.limits.recordsMax) return;
    const byAge = [...all].sort((a, b) => a[1].updatedAt - b[1].updatedAt || (a[0] < b[0] ? -1 : 1));
    for (const [k] of byAge.slice(0, all.size - this.limits.recordsMax)) {
      await this.storage.delete(k);
      await this.storage.delete(OPENED + k.slice(RECORD.length));
    }
  }

  /** Tries to hand one pending notification to the leaderboard; on failure it waits for the alarm (backing off). */
  async _sendPending(hash, now) {
    const n = await this.storage.get(NOTIFY + hash);
    if (!n) return;
    try {
      const res = await this.notifyLeaderboard({ hash, puzzleId: this.puzzle.id, points: n.points, at: n.at, name: n.name, show: n.show });
      if (!res || !res.ok) throw new Error('refused');
      await this.storage.delete(NOTIFY + hash);
    } catch (e) {
      const tries = n.tries + 1;
      await this.storage.put(NOTIFY + hash, { ...n, tries, next: now + Math.min(HOUR, MINUTE * 2 ** Math.min(tries - 1, 6)) });
    }
  }

  /**
   * What a browser that has finished the puzzle sees; null for any other (no spoilers before finishing).
   * @returns {{solvedOthers, gaveUp, solved, cleanShare, names: [{entry, name}], more, me: {outcome, hints, attempts, ms}} | null}
   */
  async stats(hash) {
    if (!isHash(hash)) return null;
    const me = await this.storage.get(RECORD + hash);
    if (!me) return null;
    const counts = await this._counts();
    const solved = counts.clean + counts.hinted;
    const iSolved = me.outcome === 'solved';
    const named = [...(await this.storage.list({ prefix: RECORD }))]
      .filter(([k, r]) => k !== RECORD + hash && r.outcome === 'solved' && r.show && r.name)
      .sort((a, b) => b[1].solvedAt - a[1].solvedAt || (a[0] < b[0] ? -1 : 1))
      .slice(0, this.limits.namesShown)
      .map(([, r]) => ({ entry: r.id, name: r.name }));
    const solvedOthers = Math.max(0, solved - (iSolved ? 1 : 0));
    return {
      solved,
      solvedOthers,
      gaveUp: counts.gaveUp,
      cleanShare: solved ? counts.clean / solved : 0,
      names: named,
      more: Math.max(0, solvedOthers - named.length),
      me: { outcome: me.outcome, hints: me.hints, attempts: me.attempts, ms: me.ms },
    };
  }

  /** The Settings switch: shows or hides this browser's name in this puzzle's list. @returns {boolean} */
  async setShow(hash, show, now) {
    const rec = isHash(hash) ? await this.storage.get(RECORD + hash) : undefined;
    if (!rec) return false;
    await this.storage.put(RECORD + hash, { ...rec, show: Boolean(show), updatedAt: now });
    return true;
  }

  async _remove(key, rec) {
    const counts = await this._counts();
    const cat = puzzleResultCategory(rec);
    counts[cat] = Math.max(0, counts[cat] - 1);
    await this.storage.put(COUNTS, counts);
    await this.storage.delete(key);
  }

  /** "Delete my puzzle results": this browser's record, its opened time and any pending notification. */
  async deleteToken(hash) {
    if (!isHash(hash)) return false;
    const rec = await this.storage.get(RECORD + hash);
    if (rec) await this._remove(RECORD + hash, rec);
    const any = Boolean(rec) | (await this.storage.delete(OPENED + hash)) | (await this.storage.delete(NOTIFY + hash));
    return Boolean(any);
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

  /** Alarm: retries pending notifications, deletes records and opened times past their periods. */
  async alarm(now) {
    for (const [k, n] of await this.storage.list({ prefix: NOTIFY })) {
      if (n.next <= now) await this._sendPending(k.slice(NOTIFY.length), now);
    }
    for (const [k, r] of await this.storage.list({ prefix: RECORD })) {
      if (now - r.updatedAt >= this.limits.recordMs) await this.storage.delete(k); // the counts stay
    }
    for (const [k, t] of await this.storage.list({ prefix: OPENED })) {
      if (now - t >= this.limits.openedMs) await this.storage.delete(k);
    }
    for (const [k, n] of await this.storage.list({ prefix: NOTIFY })) {
      if (now - n.at >= this.limits.recordMs) await this.storage.delete(k); // given up after a year
    }
    await this._schedule(now);
  }
}
