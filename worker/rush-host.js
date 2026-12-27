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
 *   f:<addr>   finish request times of an address hash (an hour)
 *   s:<addr>   start request times of an address hash (an hour)
 */
import { rateLimit } from '../src/protocol.js';
import { RETENTION } from '../src/retention.js';
import { rushModePool } from '../src/rush.js';
import { rushCheckRun } from '../server/rush-check.js';
import { RUSH_BOARD_LIMITS, rushBoardConfig, rushBoardSequence } from '../src/rush-board.js';

const RUN = 'run:';
const START_COUNT = 's:';
const FINISH_COUNT = 'f:';
const HOUR = 60 * 60 * 1000;

const isHash = (h) => typeof h === 'string' && /^[0-9a-f]{32}$/.test(h);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export class RushHost {
  constructor({ storage, puzzles, warmup, randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)), limits = RUSH_BOARD_LIMITS }) {
    this.storage = storage;
    this.puzzles = puzzles;
    this.warmup = warmup;
    this.randomBytes = randomBytes;
    this.limits = limits;
    this.modes = new Map(); // mode -> {pool, warmup, config}: made when first needed, kept while the object is loaded
  }

  /** The pool, the warm-ups and the config of a mode: the same functions as the page's (src/rush.js). */
  _mode(mode) {
    if (!this.modes.has(mode)) {
      const pool = rushModePool(mode, this.puzzles);
      this.modes.set(mode, { pool, warmup: this.warmup, config: rushBoardConfig(mode, rushBoardSequence(mode, pool, this.warmup)) });
    }
    return this.modes.get(mode);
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
    const { config } = this._mode(mode);
    const run = hex(this.randomBytes(16));
    const seed = parseInt(hex(this.randomBytes(4)), 16);
    await this.storage.put(RUN + run, { mode, seed, at: now });
    return { ok: true, run, seed, config };
  }

  /**
   * A finished run of the player `hash`. The run id is used up first, whatever the check says; the check never writes, so
   * a run that is refused, or whose check is cut off by a CPU limit or an error, leaves nothing on any board.
   * @returns {{ok: true, score, accuracy} | {ok: false, code}}
   */
  async finish({ run, answers, hash, addr }, now) {
    if (!isHash(hash)) return { ok: false, code: 'BAD_TOKEN' };
    const refused = await this._limited(FINISH_COUNT, addr, this.limits.finishesPerAddress, now);
    if (refused) return refused;
    const started = await this.storage.get(RUN + run);
    if (!started) return { ok: false, code: 'NO_SUCH_RUN' };
    if (started.used) return { ok: false, code: 'RUN_USED' };
    await this.storage.put(RUN + run, { mode: started.mode, at: started.at, used: true });
    const { pool, warmup } = this._mode(started.mode);
    const res = rushCheckRun(started, answers, now, { pool, warmup, limits: this.limits });
    if (!res.ok) return res;
    return { ok: true, score: res.score, accuracy: res.accuracy };
  }

  /** Alarm (hourly while anything is stored): old request counts and runs. */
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
    if (left) await this.storage.setAlarm(now + HOUR);
  }
}
