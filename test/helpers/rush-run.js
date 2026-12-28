// Plays a Puzzle Rush run as the page does (RushRun and PuzzleSession), with a fake clock, and gives what the page sends.
import { RUSH_MODES, RushRun, rushModePool } from '../../src/rush.js';
import { PuzzleSession } from '../../src/puzzle-session.js';
import { rushBoardAnswers } from '../../src/rush-board.js';
import { formatMove } from '../../src/engine.js';
import { rushCheckAnswer } from '../../server/rush-check.js';

/** A legal wrong move of puzzle p (its first one). */
export function wrongMove(p) {
  const s = new PuzzleSession(p);
  return s.legalMoves().map((m) => formatMove(s.state, m)).find((m) => rushCheckAnswer(p, [m]) === 'wrong');
}

/**
 * right(i): is the i-th answer right? Ends by strikes, by time, after `count` answers, or with the pool. session: answer
 * through PuzzleSession as the page does (slower), else from the stored line.
 */
export function playRun({ mode, seed, puzzles, warmup, right = () => true, spent = 4000, count = Infinity, session = false }) {
  const run = new RushRun({ pool: rushModePool(mode, puzzles), warmup, seed, rules: RUSH_MODES[mode] });
  let now = 1000;
  run.start(now);
  now += run.rules.countdownMs;
  run.tick(now);
  while (run.phase === 'play' && run.answers.length < count) {
    const p = run.current();
    const ok = right(run.answers.length);
    now += typeof spent === 'function' ? spent(run.answers.length) : spent;
    let moves = ok ? p.line : [wrongMove(p)];
    if (session) {
      const s = new PuzzleSession(p);
      if (ok) {
        while (!s.solved) {
          if (!s.submit(s.play.lineMove()).right) throw new Error('the page refused the stored line');
          if (!s.solved) s.playReply();
        }
        moves = s.play.played;
      } else {
        if (s.submit(moves[0]).right !== false) throw new Error('the page took a wrong move');
        moves = [...s.wrongMove.played, s.wrongMove.move];
      }
    }
    if (!run.answer(now, ok, moves).ok) break;
    now += ok ? 250 : run.rules.revealMs;
    run.next(now);
  }
  return { run, answers: rushBoardAnswers(run.answers), ms: now - 1000 };
}
