/**
 * The Puzzle Rush leaderboard (PUZZLES.md, "Rush leaderboard"): the rules shared by the server and the page. Pure: no
 * storage, no DOM, time passed in. Every top-level name starts with rushBoard / RUSH_BOARD_, because the page puts every
 * source file into one scope.
 *
 * Two boards per mode of src/rush.js ("time" and "survival"): this week (Monday 00:00 to Sunday 24:00 UTC) and all time.
 * Each player (a browser's anonymous puzzle token, of which the server keeps only a keyed hash) is on a board once, with
 * the best result of that period.
 */
import { LEADERBOARD_PERIODS, leaderboardWeekStart } from './puzzle-results.js';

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
