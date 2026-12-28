import { WARMUP_COUNT, WARMUP_COUNTS_IN_RUSH_SCORE, WARMUP_BAND } from './warmup.js';
import { puzzleOwnMoves } from './puzzles.js';

/**
 * Puzzle Rush (PUZZLES.md, "Puzzle Rush"): solve as many quick puzzles as possible in a fixed time, with a few strikes.
 * The shared, pure part: which puzzles a run may use, the order they come in, the clock and the strikes, the score, the
 * personal best and the share text. No DOM, no timers, no storage: the time is always passed in as a number (ms, a
 * monotonic clock), so a server can replay a run. The page puts every source file into one scope, so every top-level
 * name here starts with `rush` or `RUSH_` (except the two constants of Survival, STRIKE_REVEAL_MS and LONG_PUZZLE_WEIGHT).
 *
 * Two modes: "time" (3 minutes, RUSH_RULES) and "survival" (no time limit, RUSH_SURVIVAL_RULES). Both are a RushRun.
 */

/**
 * Rush uses only quick puzzles: a Win with at most RUSH_MAX_WIN_N of the player's own moves, or a Defend puzzle whose
 * solution is one move. The standard is not lowered when a band is short.
 */
export const RUSH_MAX_WIN_N = 2;

/** The bands of the 3-minute mode, and those of Survival, which ends its ramp with Expert (PUZZLES.md, "Survival"). */
export const RUSH_BANDS = Object.freeze(['easy', 'medium', 'hard']);
export const RUSH_SURVIVAL_BANDS = Object.freeze([...RUSH_BANDS, 'expert']);

/** True when puzzle p is quick enough for a rush. */
export function rushEligible(p) {
  if (!p || typeof p.id !== 'string' || !Array.isArray(p.line)) return false;
  if (p.type === 'win') return Number.isInteger(p.n) && p.n >= 1 && p.n <= RUSH_MAX_WIN_N;
  if (p.type === 'defend') return p.line.length === 1;
  return false;
}

/**
 * The rush pool: the eligible puzzles of each band, ordered by id (not by the band's rank), so the same puzzle file
 * gives the same pool on the page and on a server, whatever order the puzzles were loaded in.
 * `bands`: the bands a mode uses (the 3-minute mode has no Expert).
 * @returns {{easy: object[], medium: object[], hard: object[], expert?: object[]}}
 */
export function rushPool(puzzles, eligible = rushEligible, bands = RUSH_BANDS) {
  const pool = Object.fromEntries(bands.map((b) => [b, []]));
  const seen = new Set();
  for (const p of puzzles || []) {
    if (!eligible(p) || !pool[p.band] || seen.has(p.id)) continue;
    seen.add(p.id);
    pool[p.band].push(p);
  }
  for (const band of Object.keys(pool)) pool[band].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return pool;
}

/** Survival has no clock, so it uses every proved puzzle, whatever its length. */
export function rushSurvivalEligible(p) {
  return Boolean(p && typeof p.id === 'string' && Array.isArray(p.line) && p.line.length > 0 && (p.type === 'defend' || (p.type === 'win' && Number.isInteger(p.n) && p.n >= 1)));
}

/** A long puzzle: a Win with 3 or more own moves, or a Defend puzzle with more than one (the Expert band). */
export function rushIsLong(p) {
  return puzzleOwnMoves(p) > (p.type === 'win' ? RUSH_MAX_WIN_N : 1);
}

/** How many puzzles of each band, and of each type, a pool has: {easy: {win, defend, total}, ...}. */
export function rushPoolCounts(pool) {
  const out = {};
  for (const [band, list] of Object.entries(pool)) {
    const win = list.filter((p) => p.type === 'win').length;
    out[band] = { win, defend: list.length - win, total: list.length };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// A run: 3 minutes, 3 strikes, difficulty by the number of correct answers, no repeats
// ---------------------------------------------------------------------------------------------

/** The rules of a run. Change them here only (the docs and the tests quote them). */
export const RUSH_RULES = Object.freeze({
  /** The run's time, from the end of the countdown. It runs on while the tab is hidden (no pause). */
  durationMs: 180_000,
  /** Wrong moves that end the run. */
  strikes: 3,
  /** The 3-2-1 countdown before the clock starts. */
  countdownMs: 3_000,
  /** After a wrong move: how long the right move is shown before the next puzzle (at most one second). */
  revealMs: 900,
  /** The ramp: the first `mediumFrom` puzzles answered correctly are Easy, then Medium, and Hard from the `hardFrom`-th correct answer on. */
  mediumFrom: 5,
  hardFrom: 14,
  /** Warm-ups (PUZZLES.md, "Beginner puzzles"): the first WARMUP_COUNT puzzles of a run come from the Beginner band. */
  warmups: WARMUP_COUNT,
  /** Whether a solved warm-up scores (src/warmup.js WARMUP_COUNTS_IN_RUSH_SCORE): the score and the accuracy follow it. */
  warmupsScore: WARMUP_COUNTS_IN_RUSH_SCORE,
});

/** Survival: how long the right move is shown after a wrong one, before the next puzzle comes (a click, tap or key skips it). */
export const STRIKE_REVEAL_MS = 1500;

/**
 * Survival: the weight of a long puzzle (rushIsLong) against 1 for a short one, each time the next puzzle of a band is
 * drawn. So with as many long as short ones left, a long one comes 1.5 times as often.
 */
export const LONG_PUZZLE_WEIGHT = 1.5;

/** The rules of a Survival run: no time limit (the clock counts up, as information), no countdown, 3 strikes. */
export const RUSH_SURVIVAL_RULES = Object.freeze({
  mode: 'survival',
  durationMs: Infinity,
  strikes: 3,
  countdownMs: 0,
  revealMs: STRIKE_REVEAL_MS,
  /** The ramp (correct answers after the warm-ups, as in the 3-minute mode): Easy until the 10th, Medium until the 25th, Hard until the 40th, then Expert. */
  mediumFrom: 10,
  hardFrom: 25,
  expertFrom: 40,
  warmups: WARMUP_COUNT,
  warmupsScore: WARMUP_COUNTS_IN_RUSH_SCORE,
  longWeight: LONG_PUZZLE_WEIGHT,
});

/** The modes, in the order of the start screen, and their rules. */
export const RUSH_MODES = Object.freeze({ time: RUSH_RULES, survival: RUSH_SURVIVAL_RULES });

/** The puzzles a mode draws from. */
export function rushModePool(mode, puzzles) {
  return mode === 'survival' ? rushPool(puzzles, rushSurvivalEligible, RUSH_SURVIVAL_BANDS) : rushPool(puzzles);
}

/**
 * The band of the next puzzle, by the number of correct answers so far: 0-4 Easy (the first five), 5-13 Medium, from
 * 14 on Hard (the next puzzle after 14 correct answers is the 15th to be solved, so "from the 15th Hard"). Survival has
 * its own numbers and a last phase, Expert (rules.expertFrom; the 3-minute mode has none).
 */
export function rushBandFor(correct, rules = RUSH_RULES) {
  if (correct >= (rules.expertFrom ?? Infinity)) return 'expert';
  if (correct >= rules.hardFrom) return 'hard';
  if (correct >= rules.mediumFrom) return 'medium';
  return 'easy';
}

/** The fallback order of bands when one runs out in a run (so a run never stops for lack of puzzles before all are used). */
// (never the warm-ups: they come only at the start)
const RUSH_FALLBACK = Object.freeze({ easy: ['easy', 'medium', 'hard'], medium: ['medium', 'hard', 'easy'], hard: ['hard', 'medium', 'easy'], expert: ['expert', 'hard', 'medium', 'easy'] });

/** A run's seed: a whole number 0 .. 2^32 - 1 (the page makes a random one; a server could hand one out). */
export function rushSeed(rand = Math.random) {
  return Math.floor(rand() * 4294967296) >>> 0;
}

/** A small seeded generator (mulberry32): the same seed gives the same numbers on every machine. Returns () => [0, 1). */
export function rushRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The order a run takes each band's puzzles in: the band's pool (ordered by id) shuffled by the seed (Fisher-Yates,
 * one generator per band so the bands do not depend on each other). A run walks through it from the front, so no puzzle
 * comes twice, and the sequence depends only on the seed and on how many answers were correct when each puzzle came.
 * longWeight (Survival): the bands are drawn with rushWeightedOrder instead; the warm-ups are not.
 */
export function rushOrder(pool, seed, longWeight = 0) {
  const out = {};
  // the warm-ups (salt 4) and Expert (salt 5) have generators of their own, so the other bands' orders are the same with or
  // without them
  ['easy', 'medium', 'hard', 'warmup', 'expert'].forEach((band, i) => {
    const list = (pool[band] || []).slice();
    const rand = rushRandom((seed + Math.imul(i + 1, 0x9e3779b9)) >>> 0);
    if (longWeight && band !== 'warmup') {
      out[band] = rushWeightedOrder(list, rand, longWeight);
      return;
    }
    for (let k = list.length - 1; k > 0; k--) {
      const j = Math.floor(rand() * (k + 1));
      [list[k], list[j]] = [list[j], list[k]];
    }
    out[band] = list;
  });
  return out;
}

/**
 * A weighted draw without replacement: at every step each long puzzle left has the weight `weight` and each short one
 * 1. First the kind is drawn by its total weight, then one puzzle of that kind, which is the same as drawing one by
 * weight. Only +, * and < on numbers (no logarithm or power), so every machine gives the same order.
 */
export function rushWeightedOrder(list, rand, weight) {
  const long = list.filter(rushIsLong);
  const short = list.filter((p) => !rushIsLong(p));
  const out = [];
  while (long.length || short.length) {
    const heavy = long.length * weight;
    const from = rand() * (heavy + short.length) < heavy ? long : short;
    const j = Math.floor(rand() * from.length);
    out.push(from[j]);
    from[j] = from[from.length - 1];
    from.pop();
  }
  return out;
}

/**
 * The warm-up pool of a run: the Beginner band (puzzles/beginner.json: band "beginner", `anyWin`, King in one), ordered
 * by id and without duplicates, so the page and a server get the same pool from the same file.
 */
export function rushWarmupPool(puzzles) {
  const seen = new Set();
  const out = [];
  for (const p of puzzles || []) {
    if (!p || p.band !== WARMUP_BAND || p.anyWin !== true || p.type !== 'win' || p.n !== 1 || typeof p.id !== 'string' || !Array.isArray(p.line) || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * One rush. Phases: 'countdown' (from start(now) for countdownMs; no move), 'play' (the clock runs), 'over'. Every
 * method that depends on time takes `now` (ms of a monotonic clock); nothing here reads a clock or sets a timer.
 *
 * The page: start(now) shows 3-2-1; when tick(now) turns the phase to 'play', it shows current(); after the player's
 * move it calls answer(now, true | false); after a correct answer, or after a wrong one once the right move has been
 * shown (revealMs), next() gives the next puzzle. tick(now) ends the run when the time is up, whatever is happening.
 * Results: score (correct answers), strikes, accuracy, the puzzles with their answers and times (for a later server
 * check: the same seed and answers give the same sequence).
 */
export class RushRun {
  constructor({ pool, warmup = [], seed, rules = RUSH_RULES, server = null }) {
    this.rules = rules;
    this.seed = seed >>> 0;
    this.server = server; // {id, at}: a run the server started (rush-board.js), with the page's time of its start; null: a local run
    this.order = rushOrder({ ...pool, warmup: rushWarmupPool(warmup) }, this.seed, rules.longWeight);
    this.taken = { easy: 0, medium: 0, hard: 0, expert: 0, warmup: 0 }; // how many of each band's order have been handed out
    this.warmupRight = 0; // warm-ups answered correctly: never in the ramp; in the score only if rules.warmupsScore
    this.rampRight = 0; // the other puzzles answered correctly: they move the ramp
    this.phase = 'idle';
    this.startedAt = null; // when the countdown started
    this.score = 0;
    this.strikes = 0;
    this.answers = []; // {id, band, right, ms, spent}: one per answered puzzle, ms from the clock's start to the answer, spent on this puzzle
    this.puzzle = null; // the puzzle on screen ({..., band}); null between puzzles and at the end
    this.shownAt = 0; // the clock time (ms since its start) the current puzzle was shown at
    this.unfinished = null; // {id, band}: the puzzle on screen, not answered, when the time ran out; it counts nowhere
    this.endReason = null; // 'time' | 'strikes' | 'pool'
    this.endedAt = null; // ms on the run's clock when it ended (at most durationMs)
  }

  /** Starts the countdown. */
  start(now) {
    if (this.phase !== 'idle') return false;
    this.phase = 'countdown';
    this.startedAt = now;
    this._take(this.clockStart); // the first puzzle is chosen now, so the page can draw it under the countdown's cover
    return true;
  }

  /** The puzzle that comes when the countdown ends (null otherwise): the page prepares it, hidden. */
  get upcoming() {
    return this.phase === 'countdown' ? this.puzzle : null;
  }

  /** When the clock starts (the end of the countdown). */
  get clockStart() {
    return this.startedAt + this.rules.countdownMs;
  }

  /** The run's clock: ms since the end of the countdown (0 during it), never past durationMs. */
  elapsed(now) {
    if (this.startedAt === null) return 0;
    if (this.endedAt !== null) return this.endedAt;
    return Math.max(0, Math.min(this.rules.durationMs, now - this.clockStart));
  }

  /** Time left on the clock (ms); during the countdown the whole duration. */
  timeLeft(now) {
    return this.rules.durationMs - this.elapsed(now);
  }

  /** Whole seconds of the countdown still to show (3, 2, 1), or 0 once it is over. */
  countdownLeft(now) {
    if (this.phase !== 'countdown') return 0;
    return Math.max(0, Math.ceil((this.clockStart - now) / 1000));
  }

  /**
   * Moves the run on to `now`: the countdown turns into play (with the first puzzle), and the run ends when the time
   * is up. Returns true when the phase changed.
   */
  tick(now) {
    const before = this.phase;
    if (this.phase === 'countdown' && now >= this.clockStart) this.phase = 'play';
    if (this.phase === 'play' && now - this.clockStart >= this.rules.durationMs) {
      if (before === 'countdown') this.puzzle = null; // the page slept through the whole run: the puzzle never came out of its cover
      this._end('time', this.rules.durationMs);
    }
    return this.phase !== before;
  }

  /** The puzzle to solve now, or null. */
  current() {
    return this.phase === 'play' ? this.puzzle : null;
  }

  /**
   * The player answered the current puzzle: right (solved it) or wrong (a strike). A move after the time is up is not
   * counted (the run ends by time). moves: what was played on the puzzle (both sides, notation, a wrong move last), kept for
   * the server's check only. Returns {ok, over} (over: the run has ended with this answer).
   */
  answer(now, right, moves = null) {
    this.tick(now);
    if (this.phase !== 'play' || !this.puzzle) return { ok: false, over: this.phase === 'over' };
    const ms = this.elapsed(now);
    const warm = this.puzzle.band === 'warmup';
    this.answers.push({ id: this.puzzle.id, band: this.puzzle.band, right: Boolean(right), ms, spent: Math.max(0, ms - this.shownAt), ...(moves ? { moves: moves.join(' ') } : {}) });
    if (!right) this.strikes++; // a wrong warm-up is a strike too
    else if (warm) this.warmupRight++;
    else this.rampRight++;
    this.score = this.rampRight + (this.rules.warmupsScore === false ? 0 : this.warmupRight);
    this.puzzle = null;
    if (this.strikes >= this.rules.strikes) {
      this._end('strikes', ms);
      return { ok: true, over: true };
    }
    return { ok: true, over: false };
  }

  /** The next puzzle after an answer (the band by the score so far). Null when the run is over. */
  next(now) {
    this.tick(now);
    if (this.phase !== 'play') return null;
    if (!this.puzzle) this._take(now);
    return this.current();
  }

  /** The answers that count in the score and the accuracy (without the warm-ups when rules.warmupsScore is false). */
  get scored() {
    return this.rules.warmupsScore === false ? this.answers.filter((a) => a.band !== 'warmup') : this.answers;
  }

  /** Correct answers out of the answers that count, 0..1 (1 before the first one). */
  get accuracy() {
    const n = this.scored.length;
    return n ? this.score / n : 1;
  }

  /** The run's mode: 'time' (3 minutes) or 'survival'. */
  get mode() {
    return this.rules.mode || 'time';
  }

  /** The result of an ended run, for the end screen, the personal best and the share text. */
  result() {
    return {
      mode: this.mode,
      score: this.score,
      strikes: this.strikes,
      answered: this.scored.length,
      accuracy: this.accuracy,
      // every puzzle of the run in order, warm-ups included (the end screen's boxes link to each one's puzzle page)
      // (Survival: with the time spent on each)
      puzzles: this.answers.map((a) => ({ id: a.id, band: a.band, right: a.right, ...(this.mode === 'survival' ? { spent: a.spent } : {}) })),
      // the puzzle the time ran out on: apart from `puzzles`, so nothing that counts answers can count it
      ...(this.unfinished ? { unfinished: { ...this.unfinished } } : {}),
      reason: this.endReason,
      ms: this.endedAt === null ? 0 : this.endedAt,
    };
  }

  /**
   * A run in progress as plain data, for a reload (Survival; rushSavedRun checks it when it is read): the seed, the time
   * played, the answers in order and the puzzle on screen with the time it was shown at.
   */
  save(now) {
    return {
      v: 1, mode: this.mode, seed: this.seed, ms: Math.round(this.elapsed(now)), cur: this.puzzle ? this.puzzle.id : null, shownAt: Math.round(this.shownAt),
      answers: this.answers.map((a) => [a.id, a.band, a.right ? 1 : 0, Math.round(a.ms), Math.round(a.spent), ...(this.server && a.moves ? [a.moves] : [])]),
      ...(this.server ? { server: { ...this.server } } : {}),
    };
  }

  /**
   * The run that save() gave, going on at `now` with the same puzzle, time, strikes and answers. The seed gives the same
   * order again; the puzzles already answered are put at its front, so none comes twice even if the puzzle file has
   * changed since. A wrong answer whose right move was still being shown is simply answered: the next puzzle comes.
   */
  static restore(saved, { pool, warmup = [], now }) {
    const run = new RushRun({ pool, warmup, seed: saved.seed, rules: RUSH_MODES[saved.mode], server: saved.server || null });
    run.answers = saved.answers.map((a) => ({ ...a }));
    for (const band of Object.keys(run.order)) {
      const used = run.answers.filter((a) => a.band === band);
      const ids = new Set(run.answers.map((a) => a.id));
      const rest = run.order[band].filter((p) => !ids.has(p.id));
      const k = rest.findIndex((p) => p.id === saved.cur);
      if (k > 0) rest.unshift(rest.splice(k, 1)[0]);
      run.order[band] = used.concat(rest);
      run.taken[band] = used.length;
    }
    run.strikes = run.answers.filter((a) => !a.right).length;
    run.warmupRight = run.answers.filter((a) => a.right && a.band === 'warmup').length;
    run.rampRight = run.answers.filter((a) => a.right).length - run.warmupRight;
    run.score = run.rampRight + (run.rules.warmupsScore === false ? 0 : run.warmupRight);
    run.startedAt = now - saved.ms - run.rules.countdownMs;
    run.phase = 'play';
    if (run.strikes >= run.rules.strikes) run._end('strikes', saved.ms);
    else {
      // the puzzle that was on the board stays, also when the ramp has changed since the run was stored (an update of the page)
      const held = ['easy', 'medium', 'hard', 'expert'].find((b) => (run.order[b][run.taken[b]] || {}).id === saved.cur);
      run._take(now, held);
      if (run.puzzle && run.puzzle.id === saved.cur) run.shownAt = saved.shownAt;
    }
    return run;
  }

  _take(now, held = null) {
    // the first `warmups` puzzles of the run: warm-ups (as many as the pool has); then the ramp from Easy, counting the
    // correct answers after the warm-ups only, so it goes on exactly as without them
    const warm = this.order.warmup;
    if (this.answers.length === this.taken.warmup && this.taken.warmup < Math.min(this.rules.warmups || 0, warm.length)) {
      this.puzzle = { ...warm[this.taken.warmup++], band: 'warmup' };
      this.shownAt = Math.max(0, Math.min(this.rules.durationMs, now - this.clockStart));
      return;
    }
    const want = held || rushBandFor(this.rampRight, this.rules);
    for (const band of RUSH_FALLBACK[want]) {
      const list = this.order[band];
      if (this.taken[band] < list.length) {
        this.puzzle = { ...list[this.taken[band]++], band };
        this.shownAt = Math.max(0, Math.min(this.rules.durationMs, now - this.clockStart));
        return;
      }
    }
    this.puzzle = null;
    this._end('pool', Math.max(0, Math.min(this.rules.durationMs, now - this.clockStart)));
  }

  _end(reason, ms) {
    if (this.phase === 'over') return;
    this.phase = 'over';
    if (reason === 'time' && this.puzzle) this.unfinished = { id: this.puzzle.id, band: this.puzzle.band };
    this.puzzle = null;
    this.endReason = reason;
    this.endedAt = ms;
  }
}

/** The time on the rush clock: "2:59" (whole seconds, rounded up, so 0:00 only when the time is really up). */
export function rushClockText(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A time that counts up (Survival): "0:07", "83:20" (whole seconds, rounded down, minutes without a limit). */
export function rushElapsedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------------------
// A Survival run in progress, kept in the browser so that a reload changes nothing
// ---------------------------------------------------------------------------------------------

/** The Survival run in progress (localStorage; the Privacy Policy lists it): what RushRun.save() gives. Removed when the run ends. */
export const RUSH_SURVIVAL_KEY = 'turrifex.rush.survival.v1';

/** A saved run, checked, with its answers as RushRun has them; null if there is none or it is unusable. */
export function rushSavedRun(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || raw.mode !== 'survival' || !Array.isArray(raw.answers) || raw.answers.length > 10_000) return null;
  const time = (x) => Number.isFinite(x) && x >= 0 && x < 1e12;
  const id = (x) => typeof x === 'string' && /^[0-9a-f]{10}$/.test(x);
  if (!Number.isInteger(raw.seed) || raw.seed < 0 || raw.seed > 0xffffffff || !time(raw.ms) || !time(raw.shownAt) || (raw.cur !== null && !id(raw.cur))) return null;
  const answers = [];
  for (const a of raw.answers) {
    if (!Array.isArray(a) || !id(a[0]) || !['warmup', 'easy', 'medium', 'hard', 'expert'].includes(a[1]) || !time(a[3]) || !time(a[4])) return null;
    answers.push({ id: a[0], band: a[1], right: a[2] === 1, ms: a[3], spent: a[4], ...(typeof a[5] === 'string' ? { moves: a[5] } : {}) });
  }
  if (new Set(answers.map((a) => a.id)).size !== answers.length) return null;
  // a run the server started stays one only while every answer has its moves
  const sv = raw.server;
  const server = sv && typeof sv.id === 'string' && /^[0-9a-f]{32}$/.test(sv.id) && Number.isFinite(sv.at) && answers.every((a) => a.moves) ? { server: { id: sv.id, at: sv.at } } : {};
  return { v: 1, mode: 'survival', seed: raw.seed, ms: raw.ms, cur: raw.cur, shownAt: Math.min(raw.shownAt, raw.ms), answers, ...server };
}

/** The average time per puzzle of an ended run whose puzzles have their times (Survival), in ms; null without any. */
export function rushAverageMs(result) {
  const list = result.puzzles.filter((p) => Number.isFinite(p.spent));
  return list.length ? list.reduce((sum, p) => sum + p.spent, 0) / list.length : null;
}

// ---------------------------------------------------------------------------------------------
// The personal best (in the browser only) and the share text
// ---------------------------------------------------------------------------------------------

/**
 * The browser's Puzzle Rush record (localStorage, one key; the Privacy Policy lists it): {v: 2, best: {time, survival},
 * runs: {time, survival}, last?}. Each best is {score, accuracy, day} | null: the highest score of that mode (a tie
 * keeps the earlier one); runs counts the runs of each mode that ended; last is the last run that ended, of either mode,
 * for the end screen's own address (#rush/results). Nothing of it is sent anywhere.
 */
export const RUSH_STORAGE_KEY = 'turrifex.rush.v2';

/**
 * The key before Survival: {v: 1, best, runs, last?}, all of the 3-minute mode. Read only while there is no version 2
 * yet, and never changed, so the old best is not lost whatever happens on the way.
 */
export const RUSH_STORAGE_KEY_V1 = 'turrifex.rush.v1';

/** A clean record from whatever was stored, of version 2 or 1 (anything unusable gives an empty record). */
export function rushRecord(raw) {
  const out = { v: 2, best: { time: null, survival: null }, runs: { time: 0, survival: 0 } };
  if (!raw || typeof raw !== 'object' || (raw.v !== 1 && raw.v !== 2)) return out;
  for (const mode of raw.v === 1 ? ['time'] : Object.keys(RUSH_MODES)) {
    const b = raw.v === 1 ? raw.best : raw.best && raw.best[mode];
    const runs = raw.v === 1 ? raw.runs : raw.runs && raw.runs[mode];
    if (b && Number.isInteger(b.score) && b.score > 0 && b.score < 10_000) {
      const acc = Number(b.accuracy);
      out.best[mode] = { score: b.score, accuracy: Number.isFinite(acc) ? Math.max(0, Math.min(1, acc)) : 0, day: typeof b.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(b.day) ? b.day : null };
    }
    if (Number.isInteger(runs) && runs > 0) out.runs[mode] = Math.min(runs, 1e9);
  }
  const last = rushLast(raw.last);
  if (last) out.last = last;
  return out;
}

/**
 * A clean stored last run, or null if it is not usable: what RushRun.result() gave ({mode, score, strikes, answered,
 * accuracy, puzzles: [{id, band, right, spent (Survival)}], unfinished? ({id, band}), reason, ms}) and `best` (it was a new personal best when it ended). A run
 * stored before Survival has no mode: it is a 3-minute one.
 */
export function rushLast(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.puzzles) || raw.puzzles.length > 10_000) return null;
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= raw.puzzles.length;
  if (!count(raw.score) || !count(raw.strikes) || !count(raw.answered) || raw.score > raw.answered) return null;
  if (!['time', 'strikes', 'pool'].includes(raw.reason)) return null;
  const mode = raw.mode === undefined ? 'time' : raw.mode;
  if (!Object.hasOwn(RUSH_MODES, mode)) return null;
  const isId = (x) => typeof x === 'string' && /^[0-9a-f]{10}$/.test(x);
  const isBand = (x) => ['warmup', 'easy', 'medium', 'hard', 'expert'].includes(x);
  const puzzles = [];
  for (const p of raw.puzzles) {
    if (!p || !isId(p.id) || !isBand(p.band)) return null;
    puzzles.push({ id: p.id, band: p.band, right: p.right === true, ...(mode === 'survival' ? { spent: Number.isFinite(p.spent) ? Math.max(0, p.spent) : 0 } : {}) });
  }
  const ms = Number.isFinite(raw.ms) ? Math.max(0, Math.min(RUSH_MODES[mode].durationMs, raw.ms)) : 0;
  // only a run that ended by time can have one; a run stored before there was any, or a damaged one, loads without it
  const u = raw.reason === 'time' && mode === 'time' ? raw.unfinished : null;
  const unfinished = u && isId(u.id) && isBand(u.band) && !puzzles.some((p) => p.id === u.id) ? { unfinished: { id: u.id, band: u.band } } : {};
  // a run the server started: its id, and whether it was put on the leaderboard (unknown until the server has answered)
  const ranked = typeof raw.run === 'string' && /^[0-9a-f]{32}$/.test(raw.run) ? { run: raw.run, ...(typeof raw.ranked === 'boolean' ? { ranked: raw.ranked } : {}) } : {};
  return { mode, score: raw.score, strikes: raw.strikes, answered: raw.answered, accuracy: raw.answered ? raw.score / raw.answered : 1, puzzles, ...unfinished, reason: raw.reason, ms, best: raw.best === true, ...ranked };
}

/** Keeps an ended run (RushRun.result()) as the last run; best: it is a new personal best. Changes `rec`. */
export function rushKeepLast(rec, result, best) {
  rec.last = { ...result, best: Boolean(best) };
}

/** An ended RushRun with a stored last run's numbers (rushLast), so the page draws its end screen as after the run. */
export function rushEndedRun(last) {
  const run = new RushRun({ pool: {}, seed: 0, rules: RUSH_MODES[last.mode] });
  run.phase = 'over';
  run.startedAt = 0; // the clock reads endedAt only for a run that has started
  run.score = last.score;
  run.strikes = last.strikes;
  run.answers = last.puzzles.map((p) => ({ ...p }));
  run.unfinished = last.unfinished ? { ...last.unfinished } : null;
  run.endReason = last.reason;
  run.endedAt = last.ms;
  return run;
}

/**
 * Counts an ended run and keeps it as the best of its mode if its score is higher. Changes `rec`. Returns {best: true}
 * when this run is a new personal best, and the best of the mode before it (null if none).
 */
export function rushKeepBest(rec, result, day) {
  const mode = result.mode;
  const before = rec.best[mode] ? { ...rec.best[mode] } : null;
  rec.runs[mode] += 1;
  const better = result.score > 0 && (!before || result.score > before.score);
  if (better) rec.best[mode] = { score: result.score, accuracy: result.accuracy, day: day || null };
  return { best: better, before };
}

/**
 * The mark of a puzzle page opened from a rush's results box: `from=rush` in the address's query, so it works in a new
 * tab. True if the query (location.search) has it.
 */
export function rushIsFrom(search) {
  return String(search || '').replace(/^\?/, '').split('&').includes('from=rush');
}

/** The query `search` with the mark (from: true) or without it; everything else in it stays as it is. */
export function rushSearch(search, from) {
  const rest = String(search || '').replace(/^\?/, '').split('&').filter((x) => x && x !== 'from=rush');
  if (from) rest.push('from=rush');
  return rest.length ? `?${rest.join('&')}` : '';
}

/** Accuracy as a whole percent (rounded down, so 100 only when every answer was right). */
export function rushPercent(accuracy) {
  return Math.floor(Math.max(0, Math.min(1, Number(accuracy) || 0)) * 100 + 1e-9);
}

/**
 * The text of "Share result": the score, the mode and the accuracy, never a puzzle or a move. tr is the page's t().
 * "Turrifex Puzzle Rush: 12 solved in 3 minutes, 86% accuracy" or "Turrifex Puzzle Rush, Survival: 30 solved, 90%
 * accuracy", and the address on its own line (none offline).
 */
export function rushShareText(tr, { mode = 'time', score, accuracy, url }) {
  const text = tr(mode === 'survival' ? 'rush.share.textSurvival' : 'rush.share.text', { n: score, p: rushPercent(accuracy) });
  return url ? `${text}\n${url}` : text;
}
