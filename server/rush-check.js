/**
 * The check of a finished Puzzle Rush run (PUZZLES.md, "Rush leaderboard"). Pure: no storage, the time passed in.
 *
 * The run is played again with the page's own RushRun (src/rush.js) from the server's seed: the same warm-ups, ramp, draw
 * and strikes, with no second copy of any rule. Nothing the page says about its score is used.
 *
 * No solver runs here. Every puzzle of puzzles/classic.json has exactly one right move at every step (npm run
 * puzzles:verify proves it for the whole file), and its `line` holds those moves with the opponent's replies, so an answer
 * is checked by comparing it with the line. Only a wrong move (is it legal? at most 3 in a run) and a Beginner puzzle (does
 * the move build a King? the first WARMUP_COUNT of a run) need the position; the engine then judges that one move.
 */
import { applyMove, formatMove, newGame, parseMove, positionKey, squareIndex } from '../src/engine.js';
import { puzzleAnyWin, puzzleConfig, puzzleMoves } from '../src/puzzles.js';
import { warmupIsWin } from '../src/warmup.js';
import { RUSH_MODES, RushRun } from '../src/rush.js';
import { RUSH_BOARD_LIMITS, rushBoardMinMs } from '../src/rush-board.js';

const refuse = (code) => ({ ok: false, code });

/**
 * The position of puzzle p after `played` more moves of its line, as an engine state for judging the next move. The moves
 * come from our own puzzle file, where the engine has already accepted every one, so they are only put on the board here
 * and not proved legal again: this is what keeps the check cheap (test/rush-check.test.js compares the result with the
 * engine's for every puzzle). Everything the legality of a move depends on is there (board, turn, hands, Ko); the
 * repetition counts are not.
 */
export function rushCheckPosition(p, played = []) {
  const start = newGame(puzzleConfig(p));
  const { size } = start.config;
  const cells = start.cells.slice();
  const reserve = { ...start.reserve };
  const moves = puzzleMoves(p).concat(played);
  let { turn } = start;
  let prevKey = null;
  moves.forEach((text, i) => {
    if (i === moves.length - 1) prevKey = positionKey({ cells, turn });
    const m = /^(?:\+|(\d)?([a-z]\d)-)([a-z]\d)#?$/.exec(text);
    const to = squareIndex(m[3], size);
    if (!m[2]) {
      cells[to] = turn;
      reserve[turn]--;
    } else {
      const from = squareIndex(m[2], size);
      const keep = m[1] ? cells[from].length - Number(m[1]) : 0; // no number: the whole tower
      cells[to] += cells[from].slice(keep);
      cells[from] = cells[from].slice(0, keep);
    }
    turn = turn === 'r' ? 'w' : 'r';
  });
  return { ...start, cells, reserve, turn, prevKey, plies: moves.length };
}

/** What the moves are for puzzle p: 'right' (solved), 'wrong' (right so far, then one legal wrong move), or null (neither). */
export function rushCheckAnswer(p, moves) {
  const last = moves.length - 1;
  if (last < 0 || last % 2 !== 0 || last >= p.line.length) return null; // the player's move is the last one
  for (let i = 0; i < last; i++) if (moves[i] !== p.line[i]) return null;
  const any = puzzleAnyWin(p);
  if (!any && moves[last] === p.line[last]) return last === p.line.length - 1 ? 'right' : null;
  try {
    const state = rushCheckPosition(p, moves.slice(0, last));
    const move = parseMove(state, moves[last]);
    if (formatMove(state, move) !== moves[last]) return null; // written as the page writes it
    applyMove(state, move);
    return any && warmupIsWin(state, move) ? 'right' : 'wrong';
  } catch (e) {
    return null; // not legal, or not a move
  }
}

/**
 * Checks a run: `started` {mode, seed, at} as the server stored it, `answers` [{id, moves, ms, right}] in order, `now` the
 * server's time of the finish request.
 * @returns {{ok: true, score, accuracy, reason: 'time' | 'strikes' | 'pool'} | {ok: false, code}}
 */
export function rushCheckRun({ mode, seed, at }, answers, now, { pool, warmup, limits = RUSH_BOARD_LIMITS }) {
  const rules = RUSH_MODES[mode];
  const timed = Number.isFinite(rules.durationMs);
  const passed = now - at;
  // the server's clock first: it costs nothing
  if (timed && passed > rules.countdownMs + rules.durationMs + limits.graceMs) return refuse('RUN_TOO_LONG');
  if (!timed && passed >= limits.survivalExpiryMs) return refuse('RUN_EXPIRED');
  if (rules.countdownMs + answers.reduce((sum, a) => sum + a.ms, 0) > passed + limits.toleranceMs) return refuse('TOO_FAST');

  const run = new RushRun({ pool, warmup, seed, rules });
  run.start(-rules.countdownMs); // the run's clock starts at 0
  run.tick(0);
  let clock = 0; // the time spent on the puzzles; the short pauses between them are not counted, in the player's favour
  for (const a of answers) {
    const p = run.current();
    if (!p) return refuse('RUN_AFTER_END');
    if (p.id !== a.id) return refuse('WRONG_SEQUENCE');
    const is = rushCheckAnswer(p, a.moves);
    if (is === null) return refuse('BAD_MOVES');
    if ((is === 'right') !== a.right) return refuse(a.right ? 'NOT_SOLVED' : 'NOT_MISSED');
    if (a.right && a.ms < rushBoardMinMs(p)) return refuse('TOO_FAST');
    clock += a.ms;
    if (!run.answer(clock, a.right).ok) return refuse('RUN_AFTER_END');
    run.next(clock); // null when that was the end
  }
  if (run.phase !== 'over') {
    // strikes and puzzles left: only the clock can have ended it
    if (!timed || passed < rules.countdownMs + rules.durationMs - limits.toleranceMs) return refuse('RUN_NOT_OVER');
    run.tick(rules.durationMs);
  }
  return { ok: true, score: run.score, accuracy: run.accuracy, reason: run.endReason };
}
