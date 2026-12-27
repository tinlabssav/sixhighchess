/**
 * How long Turrifex keeps data on the server: every retention period in one place, so the privacy policy can quote
 * them (see ARCHITECTURE.md, "Retention"). Pure constants, shared by the server and inlined into the page.
 * Names start with RETENTION because the page puts every source file into one scope.
 */
const RETENTION_HOUR = 60 * 60 * 1000;
const RETENTION_DAY = 24 * RETENTION_HOUR;

export const RETENTION = Object.freeze({
  /** An online game that has not ended: deleted this long after its last activity (join, move, resignation, ...). */
  unfinishedGameMs: 7 * RETENTION_DAY,
  /** A finished game (won, lost, drawn, resigned, lost on time, left, abandoned): deleted this long after it ended. */
  finishedGameMs: 365 * RETENTION_DAY,
  /** An aborted game (no result: aborted by a player, or never started): deleted this long after it was aborted. */
  abortedGameMs: 24 * RETENTION_HOUR,
  /** Game creations counted per client: the keyed hash of the address and the request times, kept this long. */
  addressCountMs: RETENTION_HOUR,
  /** A public game's listing in the lobby (creator's name, settings, address hash) is dropped after this long at most. */
  lobbyListingMs: RETENTION_HOUR,
  /** Milestone 9: a report (game id, reason, text, time, a hash for "once per game") is deleted this long after it was made. */
  reportMs: 90 * RETENTION_DAY,
  /** Milestone 9: report and admin sign-in counts per client (keyed hash of the address and the times), kept this long. */
  reportAddressMs: RETENTION_HOUR,
  /** Milestone 14: a puzzle result (name, outcome, hint steps, wrong attempts, time; a keyed hash of the browser's puzzle token), deleted this long after its last update. */
  puzzleRecordMs: 365 * RETENTION_DAY,
  /** Milestone 14: a leaderboard entry (name, points, puzzles solved, keyed token hash, which puzzles earned points), deleted this long after its last update. */
  leaderboardEntryMs: 365 * RETENTION_DAY,
  /** Milestone 14: the time a puzzle was opened (to measure the time spent), kept this long at most. */
  puzzleOpenedMs: 24 * RETENTION_HOUR,
  /** Milestone 14: puzzle requests counted per puzzle token hash and per address hash, kept this long. */
  puzzleRequestCountMs: RETENTION_HOUR,
  /** The daily puzzle: a day's solves (keyed token hash, name, first try, time) and its totals, deleted this long after that day. */
  dailyResultMs: 400 * RETENTION_DAY,
  /** The daily puzzle: the time a browser first opened the day's puzzle (to check the solving time), kept this long at most. */
  dailyOpenedMs: 48 * RETENTION_HOUR,
  /** Puzzle Rush: a run started by the server (its random id, seed, mode and start time; whether it was used), deleted this long after its start. */
  rushRunMs: 24 * RETENTION_HOUR,
  /** Puzzle Rush: requests counted per address hash, kept this long. */
  rushRequestCountMs: RETENTION_HOUR,
  /** Puzzle Rush: a weekly board (keyed token hash, name, score, finish time per entry), deleted this long after its week ended. */
  rushWeekMs: 8 * 7 * RETENTION_DAY,
  /** Puzzle Rush: the all-time boards keep the entries of this rank or better (not a time); the others are deleted within the hour. */
  rushAllTimeRanks: 100,
});
