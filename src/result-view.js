/**
 * How the page shows the end of a game (tester feedback, December 2026). Pure: no DOM, no timers; the page passes in
 * what it knows and runs the timer itself.
 */

/**
 * The pause between the move that ends a game against an opponent (online, or the computer) and the result card: the
 * final position stays on screen, with the last move's animation finished and the move highlighted, so both players
 * see how the game ended. One second (it was 2.5 s until December 2026; testers found that too long). A click, tap,
 * Enter or Esc ends the pause at once. The one place this value is set.
 */
export const RESULT_DELAY_MS = 1000;

/** Results that a move produced (a King, the winning point in Marathon, a repetition draw); the rest have no last move. */
export const RESULT_BY_MOVE = ['king', 'points', 'repetition'];

/** True when the result came from a move on the board (not resignation, time, abandonment, an abort or an agreement). */
export function resultByMove(result) {
  return Boolean(result && RESULT_BY_MOVE.includes(result.reason));
}

/**
 * Should the result wait RESULT_DELAY_MS?
 *  kind:    'online' (player or spectator), 'computer', or anything else ('local', 'replay', 'imported', 'analysis',
 *           'puzzle'), which never waits;
 *  sawLive: the page showed this game without a result before (false for a finished game that was opened or reloaded);
 *  result:  the game's result.
 */
export function resultDelayWanted({ kind, sawLive, result }) {
  return (kind === 'online' || kind === 'computer') && Boolean(sawLive) && resultByMove(result);
}

/**
 * The result from the person's side: 'won', 'lost' or 'draw' in a game they played against an opponent (online, or the
 * computer), else null: local games on one screen, spectators, replays and the analysis board keep the colour wording
 * ("Red wins"), and so do endings that are nobody's win (an aborted or abandoned game).
 *  kind: as for resultDelayWanted; me: the person's colour ('r' | 'w'; anything else for a spectator).
 */
export function resultPerspective({ kind, me, result }) {
  if ((kind !== 'online' && kind !== 'computer') || (me !== 'r' && me !== 'w') || !result) return null;
  if (['aborted', 'abandoned', 'notStarted'].includes(result.reason)) return null;
  if (result.winner === 'r' || result.winner === 'w') return result.winner === me ? 'won' : 'lost';
  return result.reason === 'repetition' ? 'draw' : null;
}
