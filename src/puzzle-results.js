/**
 * Puzzle results and the puzzle leaderboard (milestone 14): the rules shared by the server and the page. Pure: no
 * storage, no DOM, time passed in. Every top-level name starts with PUZZLE_RESULT / puzzleResult / LEADERBOARD /
 * leaderboard, because the page puts every source file into one scope.
 *
 * A browser has one random puzzle token (kept in the puzzle progress, src/puzzles.js). The server never stores it: the
 * Worker turns it into a keyed hash first (worker/leaderboard-host.js), and only that hash is kept with a result.
 */
import { RETENTION } from './retention.js';

/** The two outcomes the server records. "gaveUp" is Show solution. */
export const PUZZLE_RESULT_OUTCOMES = Object.freeze(['solved', 'gaveUp']);

/**
 * Points by the band shown to players, fixed at solve time: the one table of puzzle points (the page, the server and
 * the docs use only this). Beginner is worth 0: its solves never reach the server at all (puzzleResultCounts).
 */
export const LEADERBOARD_POINTS = Object.freeze({ beginner: 0, easy: 1, medium: 2, hard: 3, expert: 5 });

/**
 * Does a result on puzzle p count on the server (puzzle statistics, "who else solved it", the leaderboard)? Only for a
 * band worth points, and never for a puzzle that accepts any winning move (the Beginner band, `anyWin`). The page sends
 * nothing for the others, and the server's puzzle set (puzzleResultServerSet) leaves them out, so a result sent by hand
 * is refused as an unknown puzzle.
 */
export function puzzleResultCounts(p) {
  return Boolean(p && typeof p.id === 'string' && (LEADERBOARD_POINTS[p.band] || 0) > 0 && p.anyWin !== true);
}

/** The server's puzzles by id (worker/index.js): every puzzle of the file whose results count (puzzleResultCounts). */
export function puzzleResultServerSet(puzzles) {
  return new Map((puzzles || []).filter(puzzleResultCounts).map((p) => [p.id, p]));
}

/** The leaderboard's two tabs. */
export const LEADERBOARD_PERIODS = Object.freeze(['week', 'all']);

export const PUZZLE_RESULT_LIMITS = Object.freeze({
  bodyMax: 2048, // bytes of a request body
  movesMax: 16, // moves in a result (an Expert puzzle of L saving moves has 2L - 1; test/expert.test.js checks the longest)
  moveLength: 16, // characters of one move in notation
  idsMax: 1000, // puzzle ids in a delete or visibility request
  idsBodyMax: 16384, // bytes of a delete or visibility request body (1000 ids of 10 characters, quoted)
  recordsMax: 200, // records kept per puzzle; above that the oldest are evicted (the counts stay)
  namesShown: 10, // most recent solvers named after finishing
  topShown: 50, // leaderboard rows
  // requests (opened, result, stats, leaderboard, delete, visibility, report) per puzzle token and per address an hour
  perToken: Object.freeze({ max: 240, windowMs: RETENTION.puzzleRequestCountMs }),
  perAddress: Object.freeze({ max: 1200, windowMs: RETENTION.puzzleRequestCountMs }),
  openedMs: RETENTION.puzzleOpenedMs, // a "puzzle opened" time is kept this long; a later result gets no time
  recordMs: RETENTION.puzzleRecordMs,
  entryMs: RETENTION.leaderboardEntryMs,
});

/** A puzzle token: 16-64 characters of A-Z a-z 0-9 _ - (the page makes 24 with crypto.getRandomValues, src/online.js newToken). */
export const PUZZLE_RESULT_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
/** A puzzle id (src/puzzles.js puzzleId). */
export const PUZZLE_RESULT_ID = /^[0-9a-f]{10}$/;
/** A public entry id (a random id per record or leaderboard entry, never the token hash). */
export const PUZZLE_RESULT_ENTRY = /^[0-9a-f]{16}$/;

const PUZZLE_RESULT_DAY = 24 * 60 * 60 * 1000;

/** The start of the leaderboard week that contains `now`: Monday 00:00 UTC, in ms. */
export function leaderboardWeekStart(now) {
  const midnight = Math.floor(now / PUZZLE_RESULT_DAY) * PUZZLE_RESULT_DAY;
  const weekday = (new Date(midnight).getUTCDay() + 6) % 7; // Monday 0 ... Sunday 6
  return midnight - weekday * PUZZLE_RESULT_DAY;
}

/**
 * Points a result earns: the band's points for a solve with at most the first hint (the goal), else 0. The puzzle
 * object decides separately that only the token's first result on a puzzle can earn them (worker/puzzle-host.js).
 */
export function leaderboardPoints(band, outcome, hints) {
  if (outcome !== 'solved' || !(Number.isInteger(hints) && hints <= 1)) return 0;
  return LEADERBOARD_POINTS[band] || 0;
}

/**
 * Orders two results, best first (negative: a is better): solved before gave up, then fewer hint steps, then fewer
 * wrong attempts, then less time (an unknown time counts as worse than any known one).
 */
export function puzzleResultCompare(a, b) {
  const o = (r) => (r.outcome === 'solved' ? 0 : 1);
  if (o(a) !== o(b)) return o(a) - o(b);
  if (a.hints !== b.hints) return a.hints - b.hints;
  if (a.attempts !== b.attempts) return a.attempts - b.attempts;
  const ms = (r) => (Number.isFinite(r.ms) ? r.ms : Infinity);
  return ms(a) === ms(b) ? 0 : ms(a) < ms(b) ? -1 : 1;
}

/** The category a result counts in: 'clean' (solved without hints), 'hinted' (solved with hints) or 'gaveUp'. */
export function puzzleResultCategory(r) {
  return r.outcome !== 'solved' ? 'gaveUp' : r.hints === 0 ? 'clean' : 'hinted';
}

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (body, keys) => Object.keys(body).every((k) => keys.includes(k));
const fail = (code) => ({ ok: false, code });

/** Checks {token}: the body of "puzzle opened" and of a stats request. */
export function puzzleResultParseToken(body) {
  if (!isObject(body) || !onlyKeys(body, ['token'])) return fail('BAD_REQUEST');
  if (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token)) return fail('BAD_TOKEN');
  return { ok: true, token: body.token };
}

/**
 * Checks a result: {token, outcome, hints, attempts, moves, name?, show}. The name is checked later with the shared
 * name rule (a refused name is stored as no name); here only its type and length.
 */
export function puzzleResultParse(body) {
  const L = PUZZLE_RESULT_LIMITS;
  if (!isObject(body) || !onlyKeys(body, ['token', 'outcome', 'hints', 'attempts', 'moves', 'name', 'show'])) return fail('BAD_REQUEST');
  if (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token)) return fail('BAD_TOKEN');
  if (!PUZZLE_RESULT_OUTCOMES.includes(body.outcome)) return fail('BAD_REQUEST');
  if (!Number.isInteger(body.hints) || body.hints < 0 || body.hints > 2) return fail('BAD_REQUEST');
  if (!Number.isInteger(body.attempts) || body.attempts < 0 || body.attempts > 1e6) return fail('BAD_REQUEST');
  if (!Array.isArray(body.moves) || body.moves.length > L.movesMax) return fail('BAD_REQUEST');
  if (!body.moves.every((m) => typeof m === 'string' && m.length > 0 && m.length <= L.moveLength)) return fail('BAD_REQUEST');
  if (body.name !== undefined && body.name !== null && (typeof body.name !== 'string' || body.name.length > 400)) return fail('BAD_REQUEST');
  if (typeof body.show !== 'boolean') return fail('BAD_REQUEST');
  return { ok: true, token: body.token, outcome: body.outcome, hints: body.hints, attempts: body.attempts, moves: body.moves.slice(), name: body.name || null, show: body.show };
}

/** Checks {token, ids} (Delete my puzzle results) or {token, ids, show, name?} (the Settings switch). */
export function puzzleResultParseIds(body, { withShow = false } = {}) {
  const keys = withShow ? ['token', 'ids', 'show', 'name'] : ['token', 'ids'];
  if (!isObject(body) || !onlyKeys(body, keys)) return fail('BAD_REQUEST');
  if (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token)) return fail('BAD_TOKEN');
  if (!Array.isArray(body.ids) || body.ids.length > PUZZLE_RESULT_LIMITS.idsMax) return fail('BAD_REQUEST');
  if (!body.ids.every((id) => typeof id === 'string' && PUZZLE_RESULT_ID.test(id))) return fail('BAD_REQUEST');
  const out = { ok: true, token: body.token, ids: [...new Set(body.ids)] };
  if (withShow) {
    if (typeof body.show !== 'boolean') return fail('BAD_REQUEST');
    if (body.name !== undefined && body.name !== null && (typeof body.name !== 'string' || body.name.length > 400)) return fail('BAD_REQUEST');
    out.show = body.show;
    out.name = body.name || null;
  }
  return out;
}

/** Checks {token, period}: a leaderboard request (the token is optional: without it there is no own rank). */
export function leaderboardParse(body) {
  if (!isObject(body) || !onlyKeys(body, ['token', 'period'])) return fail('BAD_REQUEST');
  if (body.token !== undefined && body.token !== null && (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token))) return fail('BAD_TOKEN');
  if (!LEADERBOARD_PERIODS.includes(body.period)) return fail('BAD_REQUEST');
  return { ok: true, token: body.token || null, period: body.period };
}

/** Checks a name report: {token, kind: 'puzzle', puzzleId, entry} or {token, kind: 'leaderboard', entry}. */
export function puzzleResultParseReport(body) {
  if (!isObject(body) || !onlyKeys(body, ['token', 'kind', 'puzzleId', 'entry'])) return fail('BAD_REQUEST');
  if (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token)) return fail('BAD_TOKEN');
  if (body.kind !== 'puzzle' && body.kind !== 'leaderboard') return fail('BAD_REQUEST');
  if (typeof body.entry !== 'string' || !PUZZLE_RESULT_ENTRY.test(body.entry)) return fail('BAD_REQUEST');
  if (body.kind === 'puzzle' && (typeof body.puzzleId !== 'string' || !PUZZLE_RESULT_ID.test(body.puzzleId))) return fail('BAD_REQUEST');
  if (body.kind === 'leaderboard' && body.puzzleId !== undefined && body.puzzleId !== null) return fail('BAD_REQUEST');
  return { ok: true, token: body.token, kind: body.kind, puzzleId: body.kind === 'puzzle' ? body.puzzleId : null, entry: body.entry };
}

/** Refusal codes of the puzzle routes (also in PROTOCOL.md). */
export const PUZZLE_RESULT_ERROR_CODES = Object.freeze([
  'BAD_REQUEST', // not JSON, too large, or a field of the wrong type
  'BAD_TOKEN', // the puzzle token is missing or not a token
  'NO_SUCH_PUZZLE', // the puzzle id is not in the puzzle file
  'RESULT_INVALID', // the moves do not replay to the outcome: the result is ignored
  'NOT_FINISHED', // stats asked for by a browser that has not finished the puzzle
  'NO_SUCH_ENTRY', // a report or removal names an entry that is not there (any more)
  'ALREADY_REPORTED', // this browser has already reported this entry
  'TOO_MANY_REQUESTS', // the per-token or per-address limit was reached
  'TOO_MANY_REPORTS', // the report limits (as for game reports)
]);
