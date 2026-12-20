// The board's symmetries used for duplicate puzzles (PUZZLES.md, "Quality filters"): the 8 rotations and reflections
// (test/solver.test.js) and, checked here, swapping the two colours.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, legalMoves, applyMove } from '../src/engine.js';
import { createRng } from '../src/bot.js';
import { puzzleSwapColours, puzzleSymmetryKey, puzzleSymmetries, puzzleMapCells, puzzleCanonicalKey } from '../src/puzzles.js';

const key = (m) => (m.type === 'place' ? `+${m.to}` : `${m.count}${m.from}-${m.to}`);

test('the rules do not depend on the colour: the same moves from a game White starts give the colour-swapped game', () => {
  const rand = createRng(91);
  let positions = 0;
  let ko = 0;
  let ends = 0;
  for (const size of [5, 4]) {
    for (let g = 0; g < 80; g++) {
      let a = newGame({ mode: 'basic', size, firstPlayer: 'r' });
      let b = newGame({ mode: 'basic', size, firstPlayer: 'w' });
      for (let ply = 0; ply < 80 && !a.result; ply++) {
        assert.deepEqual(b.cells, puzzleSwapColours(a.cells));
        assert.equal(b.turn, a.turn === 'r' ? 'w' : 'r');
        assert.deepEqual(b.reserve, { r: a.reserve.w, w: a.reserve.r });
        const ma = legalMoves(a);
        assert.deepEqual(legalMoves(b).map(key).sort(), ma.map(key).sort(), `size ${size} game ${g} ply ${ply}`);
        if (!ma.length) break;
        positions++;
        if (a.prevKey) ko++;
        const towers = ma.filter((m) => m.type === 'move');
        const pool = towers.length && rand() < 0.7 ? towers : ma;
        const m = pool[Math.floor(rand() * pool.length)];
        a = applyMove(a, m);
        b = applyMove(b, m);
        const wa = a.result ? a.result.winner : undefined;
        const wb = b.result ? b.result.winner : undefined;
        assert.equal(wb, wa === 'r' ? 'w' : wa === 'w' ? 'r' : wa, 'the colour-swapped game ends the same way');
        if (a.result) ends++;
      }
    }
  }
  assert.ok(positions > 3000 && ko > 1000 && ends > 50, `${positions} positions, ${ko} with Ko history, ${ends} ended`);
});

test('the symmetry key is the same under all 16 symmetries and finer than nothing', () => {
  const rand = createRng(5);
  const keys = new Set();
  for (let g = 0; g < 30; g++) {
    let s = newGame({ mode: 'basic' });
    for (let ply = 0; ply < 25 && !s.result; ply++) {
      const ms = legalMoves(s);
      s = applyMove(s, ms[Math.floor(rand() * ms.length)]);
      if (s.result) break;
      const k = puzzleSymmetryKey(s);
      keys.add(k);
      for (const sym of puzzleSymmetries(5)) {
        const cells = puzzleMapCells(s.cells, 5, sym);
        assert.equal(puzzleSymmetryKey({ ...s, cells }), k);
        assert.equal(puzzleSymmetryKey({ ...s, cells: puzzleSwapColours(cells), turn: s.turn === 'r' ? 'w' : 'r' }), k);
        // the 8-symmetry key does not see the colour swap
        assert.equal(puzzleCanonicalKey({ ...s, cells }), puzzleCanonicalKey(s));
      }
    }
  }
  assert.ok(keys.size > 500, `${keys.size} different keys`);
});
