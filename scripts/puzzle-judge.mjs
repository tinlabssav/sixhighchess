// Do the page's judge and the solver agree on which moves are right? (PUZZLES.md, "Audit".) Used by npm run
// puzzles:verify and scripts/puzzles-audit.mjs for every puzzle they check, and by test/puzzle-audit.test.js.
//
// The judge is PuzzlePlay in src/puzzles.js: the Puzzles screen, Puzzle Rush, the daily puzzle and the server
// (server/puzzle-check.js) all use it. It has three ways to accept a move (the stored saving move of a defence, any
// King-making move in the Beginner band, the shared solver for a win), so its answers are compared here with the shared
// solver asked directly, for every legal move, at every step of the stored line.
import { newGame, applyMove, legalMoves, formatMove } from '../src/engine.js';
import { Solver, solverNotation, solverKingSign } from '../src/solver.js';
import { PuzzlePlay, puzzleConfig, puzzleMoves, puzzleAnyWin, puzzleRefutation, puzzleState, PUZZLE_MAX_K } from '../src/puzzles.js';
import { searchMoves } from '../src/engine.js';

const plain = (m) => m.replace('#', '');

/** A copy of a puzzle in play (engine states are never changed, only replaced). */
const copyPlay = (play) => Object.assign(Object.create(PuzzlePlay.prototype), play, { played: play.played.slice() });

/** Every legal move the page's judge accepts now (notation, sorted). */
export function judgeAccepts(play) {
  return legalMoves(play.state).map((m) => formatMove(play.state, m)).filter((m) => copyPlay(play).check(m).ok).map(plain).sort();
}

/** Every move the shared solver says is right at `state` with `left` moves to go (real rules, Ko and history included). */
export function solverAccepts(p, state, left) {
  const solver = new Solver({ history: 'strict' });
  const node = solver.root(state);
  let codes;
  if (puzzleAnyWin(p)) codes = searchMoves(node).filter((c) => solverKingSign(node, c) > 0);
  else if (p.type === 'win') codes = solver.winningMoves(node, left);
  else codes = solver.defenceTable(node, PUZZLE_MAX_K).filter((x) => x.k === Infinity || x.k === -1).map((x) => x.code);
  return codes.map((c) => plain(solverNotation(node, c, state))).sort();
}

/**
 * Compares judge and solver at every turn of the player along the stored line, and the judge's scripted reply with the
 * stored one. Returns null if they agree everywhere, else what differs.
 */
export function judgeCheck(p) {
  const play = new PuzzlePlay(p);
  for (let i = 0; i < p.line.length; i++) {
    if (i % 2 === 1) {
      const reply = play.reply();
      if (reply !== p.line[i]) return `the page plays the reply ${reply}, stored ${p.line[i]}`;
      continue;
    }
    const judge = judgeAccepts(play);
    const solver = solverAccepts(p, play.state, play.total - play.step);
    const step = `step ${i / 2 + 1}`;
    if (judge.join(' ') !== solver.join(' ')) return `${step}: the judge accepts ${judge.join(' ') || 'nothing'}, the solver ${solver.join(' ') || 'nothing'}`;
    if (!puzzleAnyWin(p) && solver.length !== 1) return `${step}: ${solver.length} right moves (${solver.join(' ')})`;
    if (!play.check(p.line[i]).ok) return `${step}: the judge refuses the stored move ${p.line[i]}`;
  }
  return play.solved ? null : 'the stored line does not solve the puzzle on the page';
}

/**
 * After a wrong move the page plays the opponent's answer (puzzleRefutation). For a defence, at every step of the line:
 * does every wrong legal move get one that starts a forced King, or end the game at once? Returns null or what is missing.
 */
export function refuteCheck(p) {
  let s = puzzleState(p);
  for (let i = 0; i < p.line.length; i++) {
    if (i % 2 === 0) {
      for (const m of legalMoves(s).map((x) => formatMove(s, x))) {
        if (plain(m) === plain(p.line[i])) continue;
        const r = puzzleRefutation(p, p.line.slice(0, i), m);
        const next = applyMove(s, m);
        if (r.kind === 'over' ? !next.result || next.result.winner === p.side : !(r.kind === 'reply' && r.defenderWins && legalMoves(next).some((x) => formatMove(next, x) === r.move))) {
          return `step ${i / 2 + 1}: no answer to the wrong move ${m} (${r.kind})`;
        }
      }
    }
    s = applyMove(s, p.line[i]);
  }
  return null;
}

/**
 * Replays the stored game and line from an empty board with the rules settings the player gets (puzzleConfig), looking
 * every move up in the list of legal moves. Returns null, or what is wrong: an illegal move (the defender's scripted
 * replies too), a game that ends early, moves after the puzzle position, or another position than the page shows.
 */
export function replayCheck(p) {
  const config = puzzleConfig(p);
  if (p.config && p.config.drawOnThreefold !== config.drawOnThreefold) return 'the repetition setting is not stored';
  let s = newGame(config);
  const play = (m, what) => {
    const legal = legalMoves(s).find((x) => formatMove(s, x) === m);
    if (!legal) return `${what} ${m} is not legal`;
    s = applyMove(s, legal);
    return null;
  };
  const moves = puzzleMoves(p);
  for (let i = 0; i < moves.length; i++) {
    const why = play(moves[i], `move ${i + 1} of the game,`);
    if (why) return why;
    if (s.result) return `the game is over after move ${i + 1}`;
  }
  if (p.source && Number(p.source.split('@')[1]) !== moves.length) return 'the stored moves do not stop at the puzzle ply';
  const shown = new PuzzlePlay(p).start;
  if (JSON.stringify(shown) !== JSON.stringify(s)) return 'the page shows another position (or another history) than the replay';
  if (s.turn !== p.side) return 'side to move differs';
  for (let i = 0; i < p.line.length; i++) {
    const why = play(p.line[i], i % 2 ? 'the scripted reply' : 'the stored move');
    if (why) return why;
    const last = i === p.line.length - 1;
    if (p.type === 'win' && last && !(s.result && s.result.reason === 'king' && s.result.winner === p.side)) return `the last move ${p.line[i]} does not build the King`;
    if (s.result && !(p.type === 'win' && last)) return `the game ends after ${p.line[i]}`;
  }
  return null;
}
