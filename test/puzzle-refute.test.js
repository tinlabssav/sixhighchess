// A wrong move on the Puzzles screen: the opponent's answer (src/puzzles.js puzzleRefutation) and the session's
// "refuted" phase (src/puzzle-session.js). Every answer is checked independently: legal by the engine's legalMoves,
// and good by a naive minimax over legalMoves / applyMove (no table, no ordering) for one move ahead, else by a fresh
// solver (its own tables, not the one that found the answer).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { legalMoves, applyMove, formatMove } from '../src/engine.js';
import { Solver } from '../src/solver.js';
import { PuzzlePlay, puzzleRefutation, puzzleState } from '../src/puzzles.js';
import { PuzzleSession } from '../src/puzzle-session.js';

// the first shipped set (300 puzzles), so the samples below stay the same size however many puzzles are shipped
const FIRST = new Set(JSON.parse(fs.readFileSync(new URL('./fixtures/puzzle-ids-2026-12-18.json', import.meta.url), 'utf8')).ids);
const puzzles = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8')).puzzles.filter((p) => FIRST.has(p.id));

function naiveAttackerWins(s, n, a) {
  for (const m of legalMoves(s)) {
    const c = applyMove(s, m);
    if (c.result) {
      if (c.result.winner === a) return true;
      continue;
    }
    if (n > 1 && naiveDefenderLoses(c, n - 1, a)) return true;
  }
  return false;
}
function naiveDefenderLoses(s, n, a) {
  for (const m of legalMoves(s)) {
    const c = applyMove(s, m);
    if (c.result) {
      if (c.result.winner === a) continue;
      return false;
    }
    if (!naiveAttackerWins(c, n, a)) return false;
  }
  return true;
}
const other = (c) => (c === 'r' ? 'w' : 'r');

/** The puzzle played along its main line for `plies` plies (the solver's moves and the stored replies). */
function along(p, plies) {
  const play = new PuzzlePlay(p);
  for (let i = 0; i < plies; i++) {
    if (i % 2 === 0) assert.ok(play.check(p.line[i]).ok);
    else play.reply();
  }
  return play;
}

/** Up to `count` moves the puzzle does not accept at the given ply, spread over the move list. */
function wrongMoves(p, plies, count) {
  const st = along(p, plies).state;
  const all = legalMoves(st).map((m) => formatMove(st, m));
  const out = [];
  const stepBy = Math.max(1, Math.floor(all.length / (count * 2)));
  for (let i = 0; i < all.length && out.length < count; i += stepBy) {
    if (!along(p, plies).check(all[i]).ok) out.push(all[i]);
  }
  return out;
}

/** Checks one answer independently. */
function verify(p, plies, move, r) {
  const before = along(p, plies).state;
  const after = applyMove(before, move);
  const what = `${p.id} ply ${plies} ${move}: ${JSON.stringify(r)}`;
  assert.notEqual(r.kind, 'none', what);
  if (r.kind === 'over') {
    assert.ok(after.result, what);
    assert.notEqual(after.result.winner, p.side, what);
    return;
  }
  const left = p.type === 'win' ? p.n - plies / 2 : 1;
  if (r.kind === 'slower') {
    assert.equal(p.type, 'win', what);
    const s = new Solver();
    const node = s.root(before);
    const code = s.moves(node).find((c) => s.child(node, c).key === s.root(after).key);
    assert.ok(s.moveWins(node, code, left + 1), what);
    assert.ok(!s.moveWins(node, code, left), what);
    return;
  }
  assert.equal(r.kind, 'reply', what);
  const legal = legalMoves(after).map((m) => formatMove(after, m));
  assert.ok(legal.includes(r.move), `${what}: not legal`);
  const end = applyMove(after, r.move);
  const opp = other(p.side);
  if (p.type === 'defend') {
    // the opponent forces a King after this reply (within its remaining moves)
    if (end.result) assert.equal(end.result.winner, opp, what);
    else {
      const k = new Solver().minWin(new Solver().root(after), 4);
      assert.ok(k >= 2 && k <= 4, what);
      if (k === 2) assert.ok(naiveDefenderLoses(end, 1, opp), what);
      else assert.ok(new Solver().defenderLoses(new Solver().root(end), k - 1, opp), what);
    }
    return;
  }
  // win puzzle: after the reply the puzzle's side has no forced King within the moves it has left
  if (end.result) {
    assert.notEqual(end.result.winner, p.side, what);
    return;
  }
  if (left - 1 >= 1) {
    if (left - 1 === 1) assert.ok(!naiveAttackerWins(end, left - 1, p.side), `${what} (naive)`);
    else assert.ok(!new Solver({ history: 'strict' }).attackerWins(new Solver().root(end), left - 1), `${what} (solver)`);
  }
  if (r.defenderWins) assert.ok(new Solver().defenderLoses(new Solver().root(end), 2, opp), `${what}: defender wins`);
}

// a sample of the shipped puzzles of each kind (every 9th), so that the test stays fast
const sample = puzzles.filter((_, i) => i % 9 === 0);

test('wrong first moves: an answer is found for each and checked independently', () => {
  let n = 0;
  for (const p of sample) {
    for (const m of wrongMoves(p, 0, 3)) {
      verify(p, 0, m, puzzleRefutation(p, [], m));
      n++;
    }
  }
  assert.ok(n >= 60, `only ${n} wrong moves checked`);
});

test('wrong later moves (win puzzles, after the first move and reply): an answer is found and checked', () => {
  let n = 0;
  for (const p of puzzles.filter((x) => x.type === 'win' && x.n >= 2).filter((_, i) => i % 6 === 0)) {
    for (const m of wrongMoves(p, 2, 3)) {
      verify(p, 2, m, puzzleRefutation(p, p.line.slice(0, 2), m));
      n++;
    }
  }
  assert.ok(n >= 30, `only ${n} wrong moves checked`);
});

test('the answer is never an illegal move, also from positions off the main line', () => {
  for (const p of sample.slice(0, 12)) {
    const st = puzzleState(p);
    for (const mv of legalMoves(st).slice(0, 6)) {
      const m = formatMove(st, mv);
      if (new PuzzlePlay(p).check(m).ok) continue;
      const r = puzzleRefutation(p, [], m);
      if (r.kind !== 'reply') continue;
      const after = applyMove(st, m);
      assert.ok(legalMoves(after).some((x) => formatMove(after, x) === r.move), `${p.id} ${m} -> ${r.move}`);
    }
  }
});

test('a "wins, but slower" move gets no answer; a move that ends the game is "over"', () => {
  // King in 2 puzzles where a first move wins in 3: found among the easy ones
  let slower = 0;
  let over = 0;
  for (const p of puzzles.filter((x) => x.type === 'win' && x.n <= 2)) {
    for (const m of wrongMoves(p, 0, 12)) {
      const r = puzzleRefutation(p, [], m);
      if (r.kind === 'slower') {
        slower++;
        verify(p, 0, m, r);
      } else if (r.kind === 'over') {
        over++;
        verify(p, 0, m, r);
      }
    }
    if (slower >= 1 && over >= 1) break;
  }
  assert.ok(slower >= 1, 'no slower win found');
  assert.ok(over >= 1, 'no game-ending move found');
});

test('PuzzleSession: a wrong move is answered, not taken back; Try again restarts; then the puzzle is solved', () => {
  const p = puzzles.find((x) => x.type === 'win' && x.n === 2);
  const s = new PuzzleSession(p);
  const wrong = wrongMoves(p, 0, 1)[0];
  const res = s.submit(wrong);
  assert.deepEqual([res.ok, res.right], [true, false]);
  assert.equal(s.phase, 'wrong');
  assert.equal(s.canMove(p.side), false);
  assert.deepEqual(s.wrongMove, { played: [], move: wrong });
  s.goto(0); // no stepping while the answer is being worked out
  assert.equal(s.index, 1);
  const r = puzzleRefutation(p, s.wrongMove.played, s.wrongMove.move);
  assert.equal(s.refute(r), r.move);
  assert.equal(s.phase, 'refuted');
  assert.equal(s.states.length, 3);
  assert.equal(s.state.last.notation, r.move);
  assert.equal(s.canMove(p.side), false);
  assert.equal(s.goalShown, false); // the goal stays hidden
  s.goto(0); // stepping through the moves is allowed
  assert.equal(s.index, 0);
  s.goto(2);
  s.restart();
  assert.equal(s.phase, 'play');
  assert.equal(s.states.length, 1);
  assert.equal(s.attempts, 1); // the wrong move still counts
  assert.equal(s.submit(p.line[0]).right, true);
  s.playReply();
  assert.equal(s.submit(p.line[2]).right, true);
  assert.equal(s.solved, true);
  assert.equal(s.firstTry, false);
});

test('PuzzleSession: the second hint and Show solution go back to the position before the wrong move', () => {
  const p = puzzles.find((x) => x.type === 'win' && x.n === 3);
  const s = new PuzzleSession(p);
  assert.ok(s.submit(p.line[0]).right);
  s.playReply();
  const wrong = wrongMoves(p, 2, 1)[0];
  s.submit(wrong);
  s.refute(puzzleRefutation(p, s.wrongMove.played, s.wrongMove.move));
  assert.equal(s.phase, 'refuted');
  assert.deepEqual(s.hint(), { goal: true });
  assert.equal(s.phase, 'refuted'); // the first hint only shows the goal
  const h = s.hint();
  assert.ok(h && (h.from || h.place));
  assert.equal(s.phase, 'play');
  assert.equal(s.states.length, 3);
  s.submit(wrong);
  s.refute({ kind: 'none' }); // no answer in time: Try again only
  assert.equal(s.phase, 'refuted');
  assert.equal(s.states.length, 4);
  s.revealStep();
  assert.equal(s.phase, 'shown');
  assert.equal(s.state.last.notation, p.line[2]);
});

test('PuzzleSession: an answer that is not a legal move is shown as no answer', () => {
  const p = puzzles.find((x) => x.type === 'defend');
  const s = new PuzzleSession(p);
  s.submit(wrongMoves(p, 0, 1)[0]);
  assert.equal(s.refute({ kind: 'reply', move: 'z9-z8' }), null);
  assert.equal(s.phase, 'refuted');
  assert.deepEqual(s.refutation, { kind: 'none' });
  assert.equal(s.states.length, 2);
});
