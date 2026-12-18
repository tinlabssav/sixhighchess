/**
 * Milestone 14: checks a puzzle result reported by a browser, by replaying it through the engine and the page's own
 * puzzle checker (src/puzzles.js PuzzlePlay, the shared solver). Pure: no storage, no time.
 *
 *  - solved: the moves are the player's moves and the defender's replies from the puzzle position, in order. Every
 *    player move must be accepted by PuzzlePlay.check (any move that still wins within the moves left), every defender
 *    move must be exactly the reply PuzzlePlay.reply gives (the stored main line, or the solver's best defence off it:
 *    deterministic, so the page and the server agree), and the last move must finish the puzzle.
 *  - gaveUp (Show solution): the moves must be legal by the engine from the puzzle position (nothing else to prove).
 *
 * Never throws: a malformed or unprovable result is simply not valid.
 */
import { applyMove, parseMove } from '../src/engine.js';
import { PuzzlePlay, puzzleState } from '../src/puzzles.js';
import { PUZZLE_RESULT_LIMITS } from '../src/puzzle-results.js';

/** @returns {boolean} */
export function puzzleResultValid(puzzle, outcome, moves) {
  if (!puzzle || !Array.isArray(moves) || moves.length > PUZZLE_RESULT_LIMITS.movesMax) return false;
  try {
    if (outcome === 'gaveUp') {
      let state = puzzleState(puzzle);
      for (const m of moves) {
        if (state.result) return false;
        state = applyMove(state, parseMove(state, m));
      }
      return true;
    }
    if (outcome !== 'solved') return false;
    const play = new PuzzlePlay(puzzle);
    for (let i = 0; i < moves.length; i++) {
      if (play.solved) return false; // moves after the end
      if (play.state.turn === puzzle.side) {
        if (!play.check(moves[i]).ok) return false;
        if (play.played[play.played.length - 1] !== moves[i]) return false; // the same move, written the same way
      } else if (play.reply() !== moves[i]) return false;
    }
    return play.solved;
  } catch (e) {
    return false; // an illegal or unreadable move, or the check ran out of its budget
  }
}
