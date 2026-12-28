/**
 * RushHost: what the RushDO Durable Object does (worker/index.js passes its ctx through): the runs the server started and
 * the leaderboards of Puzzle Rush (PUZZLES.md, "Rush leaderboard"). One instance ('global') for both modes: a finished run
 * touches one mode only, but the rate limits, deleting a player and the admin's list concern both, and one small object is
 * plenty at this size. Written against the shape of ctx.storage and tested under Node with a fake storage.
 *
 *   storage  { get, put, delete, list({prefix}), getAlarm, setAlarm }
 *
 * Stored (ARCHITECTURE.md, "Retention"), never a token and never an address:
 *   run:<id>   {mode, seed, at}: a run started here and not finished; {mode, at, used: true} once its result was sent
 *   b:<mode>:<period>:<hash>   {score, name, at}: the best run of a player on one board. period: 'all' or the Monday of the
 *              week ('2026-12-28'); hash: the keyed hash of the puzzle token (LeaderboardHost.gate); name: the guest name used in
 *              that run (null: hidden or refused by src/names.js); at: the finish time
 *   f:<addr>   finish request times of an address hash (an hour)
 *   s:<addr>   start request times of an address hash (an hour)
 */
import { rateLimit } from '../src/protocol.js';
import { RETENTION } from '../src/retention.js';
import { RUSH_MODES, rushModePool } from '../src/rush.js';
import { checkName } from '../src/names.js';
import { rushCheckRun } from '../server/rush-check.js';
import { RUSH_BOARD_LIMITS, rushBoardConfig, rushBoardIsWeek, rushBoardPeriodKey, rushBoardRanked, rushBoardSequence, rushBoardView, rushBoardWeek } from '../src/rush-board.js';

const RUN = 'run:';
const BOARD = 'b:';
const START_COUNT = 's:';
const FINISH_COUNT = 'f:';
const HOUR = 60 * 60 * 1000;

const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{32}$/.test(h);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The pool, the warm-ups and the config of every mode, made with the page's own functions (src/rush.js). The Worker makes
 * them once, when it starts (worker/index.js), so that no request pays for it.
 */
export function rushHostModes(puzzles, warmup) {
  return Object.fromEntries(Object.keys(RUSH_MODES).map((mode) => {
    const pool = rushModePool(mode, puzzles);
    return [mode, { pool, warmup, config: rushBoardConfig(mode, rushBoardSequence(mode, pool, warmup)) }];
  }));
}

export class RushHost {
  constructor({ storage, modes, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)), limits = RUSH_BOARD_LIMITS }) {
    this.storage = storage;
    this.modes = modes;
    this.boards = new Map(); // board key prefix -> its entries, kept in memory between requests; dropped on any change
    this.randomBytes = randomBytes;
    this.limits = limits;
  }

  async _ensureAlarm(now) {
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(now + HOUR);
  }

  /** Counts a request against an address hash's limit: null, or the refusal. */
  async _limited(prefix, addr, limit, now) {
    const key = prefix + (isHash(addr) ? addr : 'unknown');
    const res = rateLimit((await this.storage.get(key)) || null, now, limit);
    if (!res.ok) return { ok: false, code: 'TOO_MANY_REQUESTS', retryAfterMs: Math.max(1000, res.state[0] + limit.windowMs - now) };
    await this.storage.put(key, res.state);
    await this._ensureAlarm(now);
    return null;
  }

  /** Starts a run: a random id and seed, and the server's time. @returns {{ok: true, run, seed, config} | {ok: false, code}} */
  async start({ mode, addr }, now) {
    const refused = await this._limited(START_COUNT, addr, this.limits.startsPerAddress, now);
    if (refused) return refused;
    const { config } = this.modes[mode];
    const run = hex(this.randomBytes(16));
    const seed = parseInt(hex(this.randomBytes(4)), 16);
    await this.storage.put(RUN + run, { mode, seed, at: now });
    return { ok: true, run, seed, config };
  }

  /**
   * A finished run of the player `hash`. The run id is used up first, whatever the check says; the check never writes, so
   * a run that is refused, or whose check is cut off by a CPU limit or an error, leaves nothing on any board.
   * The run counts for the week it is finished in, and for all time: it replaces the player's entry of a board only when it
   * is better (an equal score changes nothing, the name included); a score of 0 is not put on a board.
   * @returns {{ok: true, score, accuracy, week, all} | {ok: false, code}} week, all: the player's place {rank, tied, score}
   *   there now (by their best run), or null without an entry
   */
  async finish({ run, answers, name, hash, addr }, now) {
    if (!isHash(hash)) return { ok: false, code: 'BAD_TOKEN' };
    const refused = await this._limited(FINISH_COUNT, addr, this.limits.finishesPerAddress, now);
    if (refused) return refused;
    const started = await this.storage.get(RUN + run);
    if (!started) return { ok: false, code: 'NO_SUCH_RUN' };
    if (started.used) return { ok: false, code: 'RUN_USED' };
    await this.storage.put(RUN + run, { mode: started.mode, at: started.at, used: true });
    const { pool, warmup } = this.modes[started.mode];
    const res = rushCheckRun(started, answers, now, { pool, warmup, limits: this.limits });
    if (!res.ok) return res;
    const checked = checkName(name);
    const entry = { score: res.score, name: checked.ok ? checked.name : null, at: now };
    const out = { ok: true, score: res.score, accuracy: res.accuracy };
    for (const period of ['week', 'all']) {
      const board = this._board(started.mode, rushBoardPeriodKey(period, now));
      const old = await this.storage.get(board + hash);
      if (entry.score > 0 && (!old || entry.score > old.score)) {
        await this.storage.put(board + hash, entry);
        this.boards.delete(board);
      }
      out[period] = rushBoardView(await this._entries(board), hash).me;
    }
    await this._ensureAlarm(now);
    return out;
  }

  _board(mode, periodKey) {
    return `${BOARD}${mode}:${periodKey}:`;
  }

  async _entries(board) {
    if (!this.boards.has(board)) {
      this.boards.set(board, [...(await this.storage.list({ prefix: board }))].map(([k, e]) => ({ player: k.slice(board.length), ...e })));
    }
    return this.boards.get(board);
  }

  /**
   * A board as players see it (rushBoardView): names and scores, never a hash. `hash`: the asker's, or null.
   * @returns {{mode, period, now, weekEnd, top, me}}
   */
  async board({ mode, period, hash }, now) {
    const entries = await this._entries(this._board(mode, rushBoardPeriodKey(period, now)));
    return { mode, period, now, weekEnd: rushBoardWeek(now).end, ...rushBoardView(entries, isHash(hash) ? hash : null) };
  }

  /** Every board key of a player: ['b:time:all:<hash>', ...]. */
  async _keysOf(hash) {
    return isHash(hash) ? [...(await this.storage.list({ prefix: BOARD })).keys()].filter((k) => k.endsWith(':' + hash)) : [];
  }

  /** "Delete my puzzle results", or the admin: every entry of a player, on every board. @returns {number} how many */
  async deletePlayer(hash) {
    const keys = await this._keysOf(hash);
    for (const k of keys) await this.storage.delete(k);
    this.boards.clear();
    return keys.length;
  }

  /** "Show my name in puzzle lists" was turned off: the names of this player's entries go; the scores stay. */
  async hideName(hash) {
    for (const k of await this._keysOf(hash)) await this.storage.put(k, { ...(await this.storage.get(k)), name: null });
    this.boards.clear();
  }

  /**
   * Admin: a whole board, every entry of it. period: 'week' (this one), 'all' or a Monday's date.
   * @returns {{weeks: string[] (the weeks kept, newest first), entries: [{player, rank, tied, name, score, at}]}}
   */
  async adminList({ mode, period }, now) {
    const start = `${BOARD}${mode}:`;
    const keys = [...(await this.storage.list({ prefix: start })).keys()].map((k) => k.slice(start.length).split(':')[0]);
    const weeks = [...new Set(keys)].filter(rushBoardIsWeek).sort().reverse();
    const board = this._board(mode, rushBoardIsWeek(period) ? period : rushBoardPeriodKey(period, now));
    return { weeks, entries: rushBoardRanked(await this._entries(board)) };
  }

  /** Admin: removes one entry. @returns {boolean} it was there */
  async adminRemove({ mode, period, player }, now) {
    const board = this._board(mode, rushBoardIsWeek(period) ? period : rushBoardPeriodKey(period, now));
    this.boards.delete(board);
    return isHash(player) && this.storage.delete(board + player);
  }

  /**
   * Alarm (hourly while anything is stored): old request counts and runs, weekly boards past their period, and all-time
   * entries below the rank that is kept (players tied on the last rank all stay).
   */
  async cleanup(now) {
    let left = 0;
    for (const prefix of [START_COUNT, FINISH_COUNT]) {
      for (const [k, times] of await this.storage.list({ prefix })) {
        if (times.some((t) => now - t < RETENTION.rushRequestCountMs)) left++;
        else await this.storage.delete(k);
      }
    }
    for (const [k, r] of await this.storage.list({ prefix: RUN })) {
      if (now - r.at >= RETENTION.rushRunMs) await this.storage.delete(k);
      else left++;
    }
    for (const mode of Object.keys(RUSH_MODES)) {
      const all = this._board(mode, 'all');
      for (const e of rushBoardRanked(await this._entries(all))) {
        if (e.rank <= RETENTION.rushAllTimeRanks) left++;
        else await this.storage.delete(all + e.player);
      }
      const start = `${BOARD}${mode}:`;
      for (const [k] of await this.storage.list({ prefix: start })) {
        const week = k.slice(start.length).split(':')[0];
        if (!rushBoardIsWeek(week)) continue;
        if (now >= rushBoardWeek(Date.parse(week)).end + RETENTION.rushWeekMs) await this.storage.delete(k);
        else left++;
      }
    }
    this.boards.clear();
    if (left) await this.storage.setAlarm(now + HOUR);
  }
}
