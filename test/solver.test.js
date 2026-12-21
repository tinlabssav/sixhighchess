// The puzzle solver (src/solver.js) and the shared puzzle helpers (src/puzzles.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, legalMoves, applyMove, parsePosition, formatMove, positionKey } from '../src/engine.js';
import { Solver, SolverError, solverAnalyzeWin, solverAnalyzeDefend, solverNotation } from '../src/solver.js';
import {
  puzzleSymmetries, puzzleMapMove, puzzleMapCells, puzzleCanonicalKey, puzzleId, puzzleState, PuzzlePlay, puzzleQueue,
  puzzleProgress, puzzleObviousKingInOne,
} from '../src/puzzles.js';
import { createRng } from '../src/bot.js';

// ---------------------------------------------------------------------------------------------
// A naive reference: plain minimax over legalMoves / applyMove (the engine's rules interface, not its search
// interface), no table, no ordering. Slow, so only for small depths.
// ---------------------------------------------------------------------------------------------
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
  const moves = legalMoves(s);
  if (moves.length === 0) throw new Error('no moves');
  for (const m of moves) {
    const c = applyMove(s, m);
    if (c.result) {
      if (c.result.winner === a) continue;
      return false;
    }
    if (!naiveAttackerWins(c, n, a)) return false;
  }
  return true;
}
const naiveMinWin = (s, maxN) => {
  for (let n = 1; n <= maxN; n++) if (naiveAttackerWins(s, n, s.turn)) return n;
  return Infinity;
};

/**
 * Random Classic game states (with their history). With `back`, moves that undo the side's own previous move are preferred, so
 * repeated positions (and the Ko rule) come up often.
 */
function randomStates(seed, games, plies, back = 0) {
  const rand = createRng(seed);
  const out = [];
  for (let g = 0; g < games; g++) {
    let s = newGame({ mode: 'basic' });
    const n = 8 + Math.floor(rand() * plies);
    const played = [];
    for (let i = 0; i < n && !s.result; i++) {
      const lastMove = played.length >= 2 ? played[played.length - 2] : null; // own move, to undo (a 4-ply cycle)
      const moves = legalMoves(s);
      if (!moves.length) break;
      // prefer moves of towers over placements after a while, so that tall towers appear
      const towerMoves = moves.filter((m) => m.type === 'move');
      const undo = lastMove && lastMove.type === 'move' && i > 6
        ? moves.filter((m) => m.type === 'move' && m.from === lastMove.to && m.to === lastMove.from && m.count === lastMove.count)
        : [];
      const pool = undo.length && rand() < back ? undo : towerMoves.length && rand() < 0.6 ? towerMoves : moves;
      const m = pool[Math.floor(rand() * pool.length)];
      const c = applyMove(s, m);
      if (c.result) break;
      played.push(m);
      s = c;
    }
    if (!s.result && legalMoves(s).length) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Hand-built positions (no disks in hand, few towers, so every line can be checked by hand). Any tower can be moved
// by either player; a King's top disk decides who wins.
// ---------------------------------------------------------------------------------------------

// Red to move, forced King in 2. b2-d1 (the red-topped knight on b2 jumps onto the white disk on d1: wwrr, a red
// bishop). White's own knight on e4 has nowhere to jump, so White can only move red-topped towers, and every reply
// leaves Red a King next move (e.g. e1-d1 makes d1 a red queen, which slides to b1: d1-b1#).
//   5  .   .   .   .   .
//   4  .   .   .   .   www
//   3  .   .   .   .   .
//   2  .   wrr .   .   .
//   1  .   r   .   w   r
const WIN2 = '-,-,-,-,-/-,-,-,-,www/-,-,-,-,-/-,wrr,-,-,-/-,r,-,w,r r 0,0';

// Red to move, King in 2, but two first moves win (c1-b3, the red-topped knight jumping onto b3, and another):
// rejected as a puzzle.
//   5  w   .   .   .   .
//   4  .   rr  .   .   .
//   3  .   r   .   rr  .
//   2  .   .   .   .   .
//   1  .   .   rwr .   .
const TWO_WINS = 'w,-,-,-,-/-,rr,-,-,-/-,r,-,rr,-/-,-,-,-,-/-,-,rwr,-,- r 0,0';

// Red to move; White threatens a forced King. Only 1e4-c2 (the top white disk of e4 jumps onto c2) does not lose
// within 4 plies; each of the 7 other moves does.
//   5  .    .    w    .    .
//   4  .    .    .    wrw  wrrr
//   3  .    .    .    .    .
//   2  .    .    w    .    .
//   1  .    .    rrwr .    .
const ONLY_MOVE = '-,-,w,-,-/-,-,-,wrw,wrrr/-,-,-,-,-/-,-,w,-,-/-,-,rrwr,-,- r 0,0';

// Red to move: no forced King for Red within 3 moves, and no only move either.
//   5  .    www  .    .    .
//   4  .    .    .    .    wrww
//   3  .    .    .    rrrw r
//   2  .    .    .    .    rrr
//   1  .    .    .    .    .
const NOTHING = '-,www,-,-,-/-,-,-,-,wrww/-,-,-,rrrw,r/-,-,-,-,rrr/-,-,-,-,- r 0,0';

test('a known forced King in 2 is proved, with one winning move at every step', () => {
  const s = parsePosition(WIN2);
  assert.equal(naiveMinWin(s, 2), 2);
  const a = solverAnalyzeWin(s, { maxN: 4 });
  assert.equal(a.n, 2);
  assert.equal(a.ok, true);
  assert.equal(a.line[0], 'b2-d1');
  assert.equal(a.line.length, 3);
  assert.ok(a.line[2].endsWith('#'));
  assert.deepEqual(a.steps.map((x) => x.wins), [1, 1]);
  assert.equal(solverAnalyzeWin(s, { maxN: 4, history: 'free' }).line.join(' '), a.line.join(' '));
});

test('a position with two winning first moves is rejected', () => {
  const s = parsePosition(TWO_WINS);
  const a = solverAnalyzeWin(s, { maxN: 4 });
  assert.equal(a.n, 2);
  assert.equal(a.ok, false);
  assert.equal(a.steps[0].wins, 2);
  assert.match(a.why, /^step 1: 2 winning moves/);
  // the naive search agrees that exactly two first moves force a King in 2
  const wins = legalMoves(s).filter((m) => {
    const c = applyMove(s, m);
    return (c.result && c.result.winner === 'r') || (!c.result && naiveDefenderLoses(c, 1, 'r'));
  });
  assert.equal(wins.length, 2);
});

test('the only saving move is found and is unique', () => {
  const s = parsePosition(ONLY_MOVE);
  const d = solverAnalyzeDefend(s, { maxK: 2, maxWin: 2 });
  assert.ok(d);
  assert.equal(d.save, '1e4-c2');
  assert.equal(d.moves, 8);
  assert.equal(d.m, 4);
  // naive check: after 1e4-c2 White has no forced King in 2; after every other move it has one within 2
  for (const m of legalMoves(s)) {
    const c = applyMove(s, m);
    const lost = c.result ? c.result.winner === 'w' : naiveAttackerWins(c, 2, 'w');
    assert.equal(lost, formatMove(s, m) !== '1e4-c2', formatMove(s, m));
  }
});

test('a position with no forced result gives no puzzle', () => {
  const s = parsePosition(NOTHING);
  assert.equal(solverAnalyzeWin(s, { maxN: 3 }), null);
  assert.equal(solverAnalyzeDefend(s, { maxK: 3, maxWin: 3 }), null);
  assert.equal(naiveMinWin(s, 2), Infinity);
});

function compareWithNaive(states, n) {
  let wins = 0;
  for (const s of states) {
    const solver = new Solver();
    let got;
    try {
      got = solver.minWin(solver.root(s), n);
    } catch (e) {
      if (e instanceof SolverError && e.code === 'NO_MOVES') continue;
      throw e;
    }
    assert.equal(got, naiveMinWin(s, n), positionKey(s));
    if (got < Infinity) wins++;
    // the winning first moves are the same too
    const node = solver.root(s);
    const fast = solver.winningMoves(node, n).length;
    const slow = legalMoves(s).filter((m) => {
      const c = applyMove(s, m);
      return (c.result && c.result.winner === s.turn) || (!c.result && n > 1 && naiveDefenderLoses(c, n - 1, s.turn));
    }).length;
    assert.equal(fast, slow, positionKey(s));
  }
  return wins;
}

test('the solver agrees with a naive search on random positions (real rules, with Ko and history)', () => {
  const wins = compareWithNaive(randomStates(11, 24, 40), 2);
  assert.ok(wins >= 5, `only ${wins} positions with a win; the test needs more`);
});

test('the solver agrees with a naive search where positions repeat (repetition draws in the lines)', () => {
  // Repeated positions are rare in random play, so the history is edited: for each state, a few positions two and three
  // plies ahead are marked as already seen twice (reaching one is a draw) or once. Both searches read the same history.
  const rand = createRng(31);
  const states = randomStates(21, 24, 40).map((s) => {
    const seen = { ...s.seen };
    for (let k = 0; k < 6; k++) {
      let t = s;
      const depth = 2 + Math.floor(rand() * 2);
      for (let d = 0; d < depth && !t.result; d++) {
        const lm = legalMoves(t);
        if (!lm.length) break;
        t = applyMove(t, lm[Math.floor(rand() * lm.length)]);
      }
      if (!t.result) seen[positionKey(t)] = rand() < 0.7 ? 2 : 1;
    }
    return { ...s, seen };
  });
  compareWithNaive(states, 2);
});

test('a position with no legal move counts as unknown: only questions that depend on it stop with NO_MOVES', () => {
  // Red to move, no disks in hand. Red forces a King in 2 (that line never meets a stuck position), but for one of
  // the other first moves the answer depends on a position where a side has no legal move, so the uniqueness check
  // cannot be decided and stops.
  const s = parsePosition('-,-,-,w,-/-,-,-,-,-/-,-,wr,-,rrw/-,-,-,-,-/-,-,rrr,-,- r 0,0');
  const solver = new Solver();
  const node = solver.root(s);
  assert.equal(solver.minWin(node, 2), 2);
  assert.throws(() => solver.winningMoves(node, 2), (e) => e instanceof SolverError && e.code === 'NO_MOVES');
  assert.throws(() => solverAnalyzeWin(s, { maxN: 4 }), (e) => e instanceof SolverError && e.code === 'NO_MOVES');
});

test('the node budget stops the search with code BUDGET', () => {
  const s = randomStates(5, 20, 30).find((x) => new Solver().minWin(new Solver().root(x), 1) === Infinity);
  const solver = new Solver({ maxNodes: 10 });
  assert.throws(() => solver.minWin(solver.root(s), 3), (e) => e instanceof SolverError && e.code === 'BUDGET');
});

test('the solver refuses Marathon positions', () => {
  const s = newGame({ mode: 'sixth' });
  assert.throws(() => new Solver().root(s), (e) => e instanceof SolverError && e.code === 'MODE');
});

// ---------------------------------------------------------------------------------------------
// Symmetry: the rules give the same legal moves under every rotation and reflection of the board
// ---------------------------------------------------------------------------------------------

test('the rules are symmetric: random games replayed under each of the 8 symmetries keep the same legal moves', () => {
  const rand = createRng(77);
  const key = (m) => (m.type === 'place' ? `+${m.to}` : `${m.count}${m.from}-${m.to}`);
  let positions = 0;
  for (const size of [5, 4]) {
    const syms = puzzleSymmetries(size);
    for (let g = 0; g < 60; g++) {
      let s = newGame({ mode: 'basic', size });
      const mapped = syms.map(() => newGame({ mode: 'basic', size }));
      for (let ply = 0; ply < 60 && !s.result; ply++) {
        const moves = legalMoves(s);
        if (!moves.length) break;
        syms.forEach((sym, k) => {
          const mine = new Set(moves.map((m) => key(puzzleMapMove(m, size, sym))));
          const theirs = new Set(legalMoves(mapped[k]).map(key));
          assert.deepEqual([...theirs].sort(), [...mine].sort(), `size ${size} game ${g} ply ${ply} symmetry ${k}`);
          assert.deepEqual(mapped[k].cells, puzzleMapCells(s.cells, size, sym));
        });
        positions++;
        // prefer tower moves that go back and forth, so Ko and repetition come up
        const towerMoves = moves.filter((m) => m.type === 'move');
        const pool = towerMoves.length && rand() < 0.7 ? towerMoves : moves;
        const m = pool[Math.floor(rand() * pool.length)];
        s = applyMove(s, m);
        syms.forEach((sym, k) => {
          mapped[k] = applyMove(mapped[k], puzzleMapMove(m, size, sym));
          assert.deepEqual(mapped[k].result ? mapped[k].result.winner : null, s.result ? s.result.winner : null);
        });
      }
    }
  }
  assert.ok(positions > 2500, `${positions} positions`);
});

test('the canonical key is the same for a position under every symmetry', () => {
  const states = randomStates(3, 30, 30);
  for (const s of states) {
    const k = puzzleCanonicalKey(s);
    for (const sym of puzzleSymmetries(5)) {
      const t = { ...s, cells: puzzleMapCells(s.cells, 5, sym) };
      assert.equal(puzzleCanonicalKey(t), k);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Puzzle helpers
// ---------------------------------------------------------------------------------------------

test('puzzle ids are short, stable and depend on configuration and moves', () => {
  const id = puzzleId({ size: 5, firstPlayer: 'r', drawOnThreefold: true }, '+c3 +b2');
  assert.match(id, /^[0-9a-f]{10}$/);
  assert.equal(puzzleId({ size: 5, firstPlayer: 'r', drawOnThreefold: true }, ['+c3', '+b2']), id);
  assert.notEqual(puzzleId({ size: 5, firstPlayer: 'r', drawOnThreefold: true }, '+c3 +b3'), id);
  assert.notEqual(puzzleId({ size: 5, firstPlayer: 'w', drawOnThreefold: true }, '+c3 +b2'), id);
  assert.equal(id, '27df73ae48'); // fixed: changing the hash would change every puzzle's id and address
});

/** A puzzle object for a position reached by real moves from the start (WIN2 is built from a position string). */
function puzzleFromGame(moves, extra) {
  return { id: 'x', config: { size: 5, firstPlayer: 'r', drawOnThreefold: true }, moves: moves.join(' '), ...extra };
}

test('PuzzlePlay: right moves advance with the solver\'s replies, wrong ones change nothing, other wins are accepted', () => {
  // build a real game ending in a forced King in 2 for the side to move, from random games
  const rand = createRng(9);
  let found = null;
  for (let g = 0; g < 400 && !found; g++) {
    let s = newGame({ mode: 'basic' });
    const moves = [];
    for (let i = 0; i < 40 && !s.result; i++) {
      const lm = legalMoves(s);
      const towerMoves = lm.filter((m) => m.type === 'move');
      const pool = towerMoves.length && rand() < 0.6 ? towerMoves : lm;
      const m = pool[Math.floor(rand() * pool.length)];
      const c = applyMove(s, m);
      if (c.result) break;
      moves.push(formatMove(s, m));
      s = c;
      if (i > 10) {
        try {
          const a = solverAnalyzeWin(s, { maxN: 2, maxNodes: 50000 });
          if (a && a.n === 2) found = { moves: moves.slice(), a };
        } catch {
          /* skip */
        }
      }
      if (found) break;
    }
  }
  assert.ok(found, 'no King-in-2 position found');
  const p = puzzleFromGame(found.moves, { type: 'win', n: 2, side: 'r', line: found.a.line });
  const start = puzzleState(p);
  // a wrong move: one that does not force a King in 2
  const solver = new Solver();
  const node = solver.root(start);
  const winning = solver.winningMoves(node, 2).map((code) => solverNotation(node, code, start));
  const wrong = legalMoves(start).find((m) => !winning.includes(formatMove(start, m)));
  const play = new PuzzlePlay(p);
  assert.ok(play.hint());
  assert.ok(wrong);
  assert.equal(play.check(wrong).ok, false);
  assert.equal(play.played.length, 0);
  // every winning first move is accepted (not only the main line's)
  for (const notation of winning) {
    const pl = new PuzzlePlay(p);
    assert.equal(pl.check(notation).ok, true, notation);
    const reply = pl.reply();
    assert.ok(reply);
    // after the reply, the player can still build a King at once
    const finish = legalMoves(pl.state).find((m) => {
      const c = applyMove(pl.state, m);
      return c.result && c.result.winner === start.turn;
    });
    assert.ok(finish, `no King after ${notation} ${reply}`);
    assert.equal(pl.check(finish).ok, true);
    assert.equal(pl.solved, true);
  }
});

test('King in 1 is obvious unless a trap or a knight or a long slide makes it less so', () => {
  // red knight a1 (rrr) can jump onto b3 (rrr): King, nothing else makes six: knight, so not obvious
  const s = parsePosition('-,-,-,-,-/-,-,-,-,-/-,rrr,-,-,-/-,-,-,-,-/rrr,-,-,-,- r 0,0');
  assert.equal(puzzleObviousKingInOne(s, 'a1-b3#'), false);
  // red rook (rr) next to a tower of 4: a short slide, obvious
  const t = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/rr,wwrr,-,-,w r 0,0');
  assert.equal(puzzleObviousKingInOne(t, 'a1-b1#'), true);
});

test('puzzle order: easiest first within the band, solved ones last; progress is cleaned when read', () => {
  const ps = [
    { id: 'a000000001', band: 'easy', rank: 3 },
    { id: 'a000000002', band: 'easy', rank: 1 },
    { id: 'a000000003', band: 'hard', rank: 0 },
    { id: 'a000000004', band: 'easy', rank: 2 },
  ];
  assert.deepEqual(puzzleQueue(ps, 'easy', { a000000002: true }).map((p) => p.id), ['a000000004', 'a000000001', 'a000000002']);
  const pr = puzzleProgress({ solved: { a000000001: true, bad: true }, attempts: { a000000001: 2, a000000002: -1 }, band: 'hard', x: 1, bad: { a000000003: true, '<b>': true } });
  // stored before the Beginner band (no `chosen`), with a solved puzzle: the band counts as chosen
  assert.deepEqual(pr, { solved: { a000000001: true }, attempts: { a000000001: 2 }, hints: {}, band: 'hard', chosen: true, bad: { a000000003: true }, token: null, sent: {} });
  assert.deepEqual(puzzleProgress('nonsense'), { solved: {}, attempts: {}, hints: {}, band: 'beginner', chosen: false, bad: {}, token: null, sent: {} });
});
