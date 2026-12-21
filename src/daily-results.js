/**
 * The daily puzzle's results on the server (PUZZLES.md, "Daily puzzle"): the rules shared by the server and the page.
 * Pure: no storage, no DOM, time passed in. Every top-level name starts with DAILY_RESULT / dailyResult, because the
 * page puts every source file into one scope.
 *
 * The browser sends its daily solve with the same random puzzle token as other puzzle results; the Worker turns it into
 * the keyed hash first (worker/leaderboard-host.js gate), and only the hash is kept, one record per hash and day.
 */
import { RETENTION } from './retention.js';
import { dailyIsDay } from './daily.js';
import { PUZZLE_RESULT_LIMITS, PUZZLE_RESULT_TOKEN, PUZZLE_RESULT_ENTRY } from './puzzle-results.js';

const DAILY_RESULT_MINUTE = 60 * 1000;

export const DAILY_RESULT_LIMITS = Object.freeze({
  bodyMax: PUZZLE_RESULT_LIMITS.bodyMax, // bytes of a request body
  movesMax: PUZZLE_RESULT_LIMITS.movesMax,
  moveLength: PUZZLE_RESULT_LIMITS.moveLength,
  daysMax: 400, // days in a delete or visibility request (the browser keeps 400)
  daysBodyMax: 8192, // bytes of such a body (400 days of 12 characters, quoted)
  topShown: 10, // the fastest first-try solvers named
  maxMs: 24 * 60 * DAILY_RESULT_MINUTE, // a solving time above a day is not believed (the day is over)
  // a solve sent after midnight UTC still counts for the day before if it comes this soon (opened before midnight)
  graceMs: 30 * DAILY_RESULT_MINUTE,
  // a time measured by the page may be this much longer than the server's own (the server's open time is later)
  toleranceMs: 5000,
  recordMs: RETENTION.dailyResultMs,
  openedMs: RETENTION.dailyOpenedMs,
});

/**
 * The shortest believable solve: DAILY_RESULT_MIN_MS for a puzzle of one move, and DAILY_RESULT_MIN_MS_PER_MOVE more
 * for each further move of the player (the opponent's replies also take the page about half a second each). A faster
 * result, by the page's time or by the server's own clock from "opened", is refused (TOO_FAST).
 */
export const DAILY_RESULT_MIN_MS = 3000;
export const DAILY_RESULT_MIN_MS_PER_MOVE = 1500;

/** The player's moves in a puzzle's solution: N for a win in N, 1 for a defence. */
export const dailyResultPlayerMoves = (puzzle) => (puzzle.type === 'win' ? puzzle.n : 1);

/** The minimum solving time for a puzzle, ms. */
export const dailyResultMinMs = (puzzle) => DAILY_RESULT_MIN_MS + DAILY_RESULT_MIN_MS_PER_MOVE * (dailyResultPlayerMoves(puzzle) - 1);

/**
 * May a result or an "opened" for `day` be sent at `now`? Today's UTC day, or the day before during the first
 * graceMs of today (a puzzle opened before midnight and solved just after).
 */
export function dailyResultDayOpen(day, now) {
  if (!dailyIsDay(day)) return false;
  const today = new Date(now).toISOString().slice(0, 10);
  if (day === today) return true;
  const start = Date.parse(today + 'T00:00:00Z');
  return now - start < DAILY_RESULT_LIMITS.graceMs && new Date(start - 1).toISOString().slice(0, 10) === day;
}

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (body, keys) => Object.keys(body).every((k) => keys.includes(k));
const fail = (code) => ({ ok: false, code });
const tokenOk = (v) => typeof v === 'string' && PUZZLE_RESULT_TOKEN.test(v);
const nameOk = (v) => v === undefined || v === null || (typeof v === 'string' && v.length <= 400);

/** {token, day}: "opened". */
export function dailyResultParseOpen(body) {
  if (!isObject(body) || !onlyKeys(body, ['token', 'day'])) return fail('BAD_REQUEST');
  if (!tokenOk(body.token)) return fail('BAD_TOKEN');
  if (!dailyIsDay(body.day)) return fail('BAD_REQUEST');
  return { ok: true, token: body.token, day: body.day };
}

/**
 * {token, day, moves, firstTry, ms, name?, show}: a solve. moves: the player's moves and the replies from the puzzle
 * position (as for other puzzle results); firstTry: the page's judgement (no wrong move, no second hint, no solution
 * that day); ms: the page's solving time (tab visible only).
 */
export function dailyResultParse(body) {
  const L = DAILY_RESULT_LIMITS;
  if (!isObject(body) || !onlyKeys(body, ['token', 'day', 'moves', 'firstTry', 'ms', 'name', 'show'])) return fail('BAD_REQUEST');
  if (!tokenOk(body.token)) return fail('BAD_TOKEN');
  if (!dailyIsDay(body.day)) return fail('BAD_REQUEST');
  if (!Array.isArray(body.moves) || !body.moves.length || body.moves.length > L.movesMax) return fail('BAD_REQUEST');
  if (!body.moves.every((m) => typeof m === 'string' && m.length > 0 && m.length <= L.moveLength)) return fail('BAD_REQUEST');
  if (typeof body.firstTry !== 'boolean' || typeof body.show !== 'boolean') return fail('BAD_REQUEST');
  if (!Number.isFinite(body.ms) || body.ms < 0 || body.ms > L.maxMs) return fail('BAD_REQUEST');
  if (!nameOk(body.name)) return fail('BAD_REQUEST');
  return { ok: true, token: body.token, day: body.day, moves: body.moves.slice(), firstTry: body.firstTry, ms: Math.round(body.ms), name: body.name || null, show: body.show };
}

/** {token?, day}: the day's numbers and the fastest first-try solvers (the token only adds the asker's own result). */
export function dailyResultParseStats(body) {
  if (!isObject(body) || !onlyKeys(body, ['token', 'day'])) return fail('BAD_REQUEST');
  if (body.token !== undefined && body.token !== null && !tokenOk(body.token)) return fail('BAD_TOKEN');
  if (!dailyIsDay(body.day)) return fail('BAD_REQUEST');
  return { ok: true, token: body.token || null, day: body.day };
}

/** {token, days} (Delete my puzzle results) or {token, days, show, name?} (the Settings switch). */
export function dailyResultParseDays(body, { withShow = false } = {}) {
  const keys = withShow ? ['token', 'days', 'show', 'name'] : ['token', 'days'];
  if (!isObject(body) || !onlyKeys(body, keys)) return fail('BAD_REQUEST');
  if (!tokenOk(body.token)) return fail('BAD_TOKEN');
  if (!Array.isArray(body.days) || body.days.length > DAILY_RESULT_LIMITS.daysMax || !body.days.every(dailyIsDay)) return fail('BAD_REQUEST');
  const out = { ok: true, token: body.token, days: [...new Set(body.days)] };
  if (withShow) {
    if (typeof body.show !== 'boolean' || !nameOk(body.name)) return fail('BAD_REQUEST');
    out.show = body.show;
    out.name = body.name || null;
  }
  return out;
}

/** {token, day, entry}: a report about a name in a day's list. */
export function dailyResultParseReport(body) {
  if (!isObject(body) || !onlyKeys(body, ['token', 'day', 'entry'])) return fail('BAD_REQUEST');
  if (!tokenOk(body.token)) return fail('BAD_TOKEN');
  if (!dailyIsDay(body.day) || typeof body.entry !== 'string' || !PUZZLE_RESULT_ENTRY.test(body.entry)) return fail('BAD_REQUEST');
  return { ok: true, token: body.token, day: body.day, entry: body.entry };
}

/** Refusal codes of the daily routes, besides those of the puzzle routes (also in PROTOCOL.md). */
export const DAILY_RESULT_ERROR_CODES = Object.freeze([
  'DAY_CLOSED', // the day is not today (nor yesterday within the grace period), or is before the launch
  'ALREADY_SUBMITTED', // this browser has already sent a solve for this day
  'TOO_FAST', // faster than the minimum solving time, by the page's or by the server's clock
]);
