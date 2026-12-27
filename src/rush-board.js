/**
 * The Puzzle Rush leaderboard (PUZZLES.md, "Rush leaderboard"): the rules shared by the server and the page. Pure: no
 * storage, no DOM, time passed in. Every top-level name starts with rushBoard / RUSH_BOARD_, because the page puts every
 * source file into one scope.
 *
 * Two boards per mode of src/rush.js ("time" and "survival"): this week (Monday 00:00 to Sunday 24:00 UTC) and all time.
 * Each player (a browser's anonymous puzzle token, of which the server keeps only a keyed hash) is on a board once, with
 * the best result of that period.
 */
import { LEADERBOARD_PERIODS, PUZZLE_RESULT_TOKEN, leaderboardWeekStart } from './puzzle-results.js';
import { RETENTION } from './retention.js';
import { RUSH_MODES, rushWarmupPool } from './rush.js';
import { puzzleId, puzzleOwnMoves } from './puzzles.js';

/** The periods of a board: 'week' and 'all'. */
export const RUSH_BOARD_PERIODS = LEADERBOARD_PERIODS;

/** The list shows every player of this rank or better, however many share the last one ... */
export const RUSH_BOARD_RANKS_SHOWN = 20;
/** ... but never more rows than this (a safety cap). */
export const RUSH_BOARD_ROWS_MAX = 100;

const RUSH_BOARD_DAY_MS = 24 * 60 * 60 * 1000;

/** The week that contains `now`: {start, end} in ms, and its key, the Monday's date 'YYYY-MM-DD'. */
export function rushBoardWeek(now) {
  const start = leaderboardWeekStart(now);
  return { key: new Date(start).toISOString().slice(0, 10), start, end: start + 7 * RUSH_BOARD_DAY_MS };
}

/** The time left until a board starts anew: whole days, and the rest in ms (less than a day). */
export function rushBoardCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000)) * 1000;
  return { days: Math.floor(s / RUSH_BOARD_DAY_MS), rest: s % RUSH_BOARD_DAY_MS };
}

/** Is `key` the date of a Monday, as rushBoardWeek gives it? */
export function rushBoardIsWeek(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(key)) return false;
  const at = Date.parse(key + 'T00:00:00Z');
  return Number.isFinite(at) && rushBoardWeek(at).key === key && rushBoardWeek(at).start === at;
}

/**
 * Entries [{player, name, score, ...}] with their ranks, best first. The rank depends on the score ONLY: 1 + the number of
 * players with a higher score, so equal scores share a rank and the next one is skipped (1, 2, 2, 4). There is no
 * tie-break of any kind. Within a group of equal scores the rows are ordered by name, then by player, only so that the
 * list looks the same at every request: that order carries no meaning.
 * @returns {object[]} the entries with {rank, tied}
 */
export function rushBoardRanked(entries) {
  const less = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const list = entries.slice().sort((a, b) => b.score - a.score || less(a.name || '', b.name || '') || less(a.player, b.player));
  let rank = 0;
  return list.map((e, i) => {
    if (i === 0 || e.score !== list[i - 1].score) rank = i + 1;
    const same = (x) => Boolean(x) && x.score === e.score;
    return { ...e, rank, tied: same(list[i - 1]) || same(list[i + 1]) };
  });
}

/**
 * What a player is shown of a board: the rows, and their own place even outside them. `player`: the asker's hash, or
 * null. A row says whether it is the asker's own; no hash ever leaves the server here.
 * @returns {{top: [{rank, tied, name, score, me?}], me: {rank, tied, score} | null}}
 */
export function rushBoardView(entries, player) {
  const ranked = rushBoardRanked(entries);
  const mine = player ? ranked.find((e) => e.player === player) : null;
  return {
    top: ranked
      .filter((e) => e.rank <= RUSH_BOARD_RANKS_SHOWN)
      .slice(0, RUSH_BOARD_ROWS_MAX)
      .map((e) => ({ rank: e.rank, tied: e.tied, name: e.name, score: e.score, ...(e === mine ? { me: true } : {}) })),
    me: mine ? { rank: mine.rank, tied: mine.tied, score: mine.score } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Runs started by the server
// ---------------------------------------------------------------------------------------------

const RUSH_BOARD_HOUR_MS = 60 * 60 * 1000;

export const RUSH_BOARD_LIMITS = Object.freeze({
  startBodyMax: 256, // bytes of a start or board request
  finishBodyMax: 256 * 1024, // bytes of a finished run (the longest possible Survival run fits: test/rush-check.test.js)
  answersMax: 4000, // answers in a run (all puzzles and warm-ups are about 3,000)
  movesMax: 200, // characters of one answer's moves
  // requests an hour per client address hash (starts and finishes counted apart); a shared address (a school) fits too
  startsPerAddress: Object.freeze({ max: 240, windowMs: RETENTION.rushRequestCountMs }),
  finishesPerAddress: Object.freeze({ max: 240, windowMs: RETENTION.rushRequestCountMs }),
  // the 3-minute run, from the start request to the finish request by the server's clock: its countdown and its 180 s, and
  // this much more for the two requests' way and the page's work
  graceMs: 5000,
  // clocks may differ by this much when the server checks that a run's times fit into the time that has really passed
  toleranceMs: 1000,
  // the shortest believable solve: minSolveMs, and minSolvePerMoveMs for each of the player's own moves (rushBoardMinMs)
  minSolveMs: 250,
  minSolvePerMoveMs: 250,
  survivalExpiryMs: 3 * RUSH_BOARD_HOUR_MS, // a Survival run counts only if it is finished within this time
});

/** The page waits this long for the server to start a run; then the run is played locally, "not ranked". */
export const RUSH_BOARD_START_WAIT_MS = 2500;

/** A run id: 32 hex digits, random. */
export const RUSH_BOARD_RUN_ID = /^[0-9a-f]{32}$/;

/**
 * A short fingerprint of everything a run's sequence depends on besides the seed: the rules of the mode, the puzzles it
 * draws from and the warm-ups. The page compares its own with the server's before a run, so a page from before an update
 * of the puzzles plays "not ranked" from the start instead of being refused at the end.
 */
export function rushBoardSequence(mode, pool, warmup) {
  const list = (puzzles) => puzzles.map((p) => p.id).join(''); // an id is a hash of the puzzle's whole game (src/puzzles.js puzzleId)
  return puzzleId({}, [mode, JSON.stringify(RUSH_MODES[mode]), ...Object.keys(pool).sort().map((b) => b + list(pool[b])), list(rushWarmupPool(warmup))].join('|'));
}

/** The config the server sends with a run (JSON has no Infinity: durationMs is null in Survival). */
export function rushBoardConfig(mode, sequence) {
  const r = RUSH_MODES[mode];
  return { mode, durationMs: Number.isFinite(r.durationMs) ? r.durationMs : null, countdownMs: r.countdownMs, strikes: r.strikes, warmups: r.warmups, sequence };
}

/** The key of the board a run counts for: 'all', or the week of `now`. */
export const rushBoardPeriodKey = (period, now) => (period === 'all' ? 'all' : rushBoardWeek(now).key);

const rushBoardFail = (code) => ({ ok: false, code });
const rushBoardObject = (v, keys) => Boolean(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k)));
const rushBoardMode = (mode) => typeof mode === 'string' && Object.hasOwn(RUSH_MODES, mode);

/** {mode}: start a run. */
export function rushBoardParseStart(body) {
  if (!rushBoardObject(body, ['mode']) || !rushBoardMode(body.mode)) return rushBoardFail('BAD_REQUEST');
  return { ok: true, mode: body.mode };
}

/** {token?, mode, period}: a board (the token only adds the asker's own place). */
export function rushBoardParseBoard(body) {
  if (!rushBoardObject(body, ['token', 'mode', 'period']) || !rushBoardMode(body.mode) || !RUSH_BOARD_PERIODS.includes(body.period)) return rushBoardFail('BAD_REQUEST');
  if (body.token !== undefined && body.token !== null && (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token))) return rushBoardFail('BAD_TOKEN');
  return { ok: true, token: body.token || null, mode: body.mode, period: body.period };
}

/** The admin's requests: {mode, period} (a list) or {mode, period, player} (remove one entry); period: 'week', 'all' or a Monday's date. */
export function rushBoardParseAdmin(body, { withPlayer = false } = {}) {
  if (!rushBoardObject(body, withPlayer ? ['mode', 'period', 'player'] : ['mode', 'period']) || !rushBoardMode(body.mode)) return rushBoardFail('BAD_REQUEST');
  if (!RUSH_BOARD_PERIODS.includes(body.period) && !rushBoardIsWeek(body.period)) return rushBoardFail('BAD_REQUEST');
  if (withPlayer && !rushBoardIsPlayer(body.player)) return rushBoardFail('BAD_REQUEST');
  return { ok: true, mode: body.mode, period: body.period, ...(withPlayer ? { player: body.player } : {}) };
}

/** A player as the server stores one: the keyed hash of the puzzle token (32 hex digits). Only the admin's list shows it. */
export const rushBoardIsPlayer = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

/** Does the page's own copy of the game give the same run as the server's? `answer`: what /api/rush/start sent. */
export function rushBoardStartUsable(answer, mode, sequence) {
  return Boolean(
    answer && typeof answer.run === 'string' && RUSH_BOARD_RUN_ID.test(answer.run) && Number.isInteger(answer.seed) && answer.seed >= 0 && answer.seed <= 0xffffffff &&
    answer.config && answer.config.mode === mode && answer.config.sequence === sequence,
  );
}

// ---------------------------------------------------------------------------------------------
// Finished runs
// ---------------------------------------------------------------------------------------------

/**
 * The shortest time a solve of puzzle p can take, in ms: 500 for one move, 750 for two, 1250 for four. No person sees a new
 * position, decides and makes the move faster. For solves only: a miss in no time is an accident (a double click), and
 * gains nothing.
 */
export const rushBoardMinMs = (p) => RUSH_BOARD_LIMITS.minSolveMs + RUSH_BOARD_LIMITS.minSolvePerMoveMs * puzzleOwnMoves(p);

/** An ended run's answers as the server takes them: [[puzzle id, 'move move ...', ms on this puzzle, 1 solved | 0 missed], ...]. */
export function rushBoardAnswers(answers) {
  return answers.map((a) => [a.id, a.moves || '', Math.round(a.spent), a.right ? 1 : 0]);
}

/** {token, run, name?, answers}: a finished run. The name is checked later (src/names.js); here only its type and length. */
export function rushBoardParseFinish(body) {
  const L = RUSH_BOARD_LIMITS;
  if (!rushBoardObject(body, ['token', 'run', 'name', 'answers'])) return rushBoardFail('BAD_REQUEST');
  if (typeof body.token !== 'string' || !PUZZLE_RESULT_TOKEN.test(body.token)) return rushBoardFail('BAD_TOKEN');
  if (typeof body.run !== 'string' || !RUSH_BOARD_RUN_ID.test(body.run)) return rushBoardFail('BAD_REQUEST');
  if (body.name !== undefined && body.name !== null && (typeof body.name !== 'string' || body.name.length > 400)) return rushBoardFail('BAD_REQUEST');
  if (!Array.isArray(body.answers) || body.answers.length > L.answersMax) return rushBoardFail('BAD_REQUEST');
  const answers = [];
  for (const a of body.answers) {
    if (!Array.isArray(a) || a.length !== 4 || typeof a[0] !== 'string' || !/^[0-9a-f]{10}$/.test(a[0])) return rushBoardFail('BAD_REQUEST');
    if (typeof a[1] !== 'string' || !a[1] || a[1].length > L.movesMax || !Number.isInteger(a[2]) || a[2] < 0 || a[2] > 1e9 || (a[3] !== 0 && a[3] !== 1)) return rushBoardFail('BAD_REQUEST');
    answers.push({ id: a[0], moves: a[1].split(' '), ms: a[2], right: a[3] === 1 });
  }
  return { ok: true, token: body.token, run: body.run, name: body.name || null, answers };
}

/** Refusal codes of the Rush routes (also in PROTOCOL.md); the page says only "Not ranked". */
export const RUSH_BOARD_ERROR_CODES = Object.freeze([
  'BAD_REQUEST', // not JSON, too large, or a field of the wrong type
  'BAD_TOKEN', // the puzzle token is missing or not a token
  'TOO_MANY_REQUESTS', // the limit per address (or per token) was reached
  'NO_SUCH_RUN', // the run id is unknown, or was deleted after a day
  'RUN_USED', // a result was already sent for this run id
  'RUN_EXPIRED', // a Survival run finished more than 3 hours after its start
  'RUN_TOO_LONG', // a 3-minute run finished later than its time and the grace
  'RUN_NOT_OVER', // the run had not ended: strikes left, and time (or puzzles) too
  'RUN_AFTER_END', // an answer after the third strike or after the time was up
  'WRONG_SEQUENCE', // a puzzle that is not the next one of this run
  'BAD_MOVES', // moves that are not a whole answer, or not legal
  'NOT_SOLVED', // said to be solved, but the moves do not solve it
  'NOT_MISSED', // said to be missed, but the moves solve it
  'TOO_FAST', // a solve below the minimum time, or more time claimed than has passed since the start
]);
