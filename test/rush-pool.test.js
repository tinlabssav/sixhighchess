// Puzzle Rush, the pool (src/rush.js): only quick puzzles (a Win in at most 2 own moves, a one-move Defend), and how
// many of them the shipped file has per band (PUZZLES.md, "Puzzle Rush").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rushEligible, rushPool, rushPoolCounts, RUSH_MAX_WIN_N } from '../src/rush.js';

const file = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));

test('only wins in at most two own moves and one-move defences are eligible', () => {
  assert.equal(RUSH_MAX_WIN_N, 2);
  const win = (n) => ({ id: 'a', type: 'win', n, line: new Array(2 * n - 1).fill('a1') });
  assert.ok(rushEligible(win(1)));
  assert.ok(rushEligible(win(2)));
  assert.ok(!rushEligible(win(3)));
  assert.ok(!rushEligible(win(4)));
  assert.ok(rushEligible({ id: 'b', type: 'defend', m: 8, line: ['a1'] }));
  assert.ok(!rushEligible({ id: 'c', type: 'defend', m: 2, line: ['a1', 'b2'] }));
  assert.ok(!rushEligible(null));
  assert.ok(!rushEligible({ id: 'd', type: 'other', line: ['a1'] }));
});

test('the pool is ordered by id, has no duplicates and does not depend on the order of the input', () => {
  const a = rushPool(file.puzzles);
  const b = rushPool(file.puzzles.slice().reverse().concat(file.puzzles.slice(0, 50)));
  for (const band of ['easy', 'medium', 'hard']) {
    assert.deepEqual(a[band].map((p) => p.id), b[band].map((p) => p.id));
    const ids = a[band].map((p) => p.id);
    assert.deepEqual(ids, ids.slice().sort());
    assert.equal(new Set(ids).size, ids.length);
    for (const p of a[band]) assert.ok(rushEligible(p) && p.band === band);
  }
});

test('the shipped file has at least 150 rush puzzles in every band (the numbers PUZZLES.md reports)', () => {
  const c = rushPoolCounts(rushPool(file.puzzles));
  for (const band of ['easy', 'medium', 'hard']) assert.ok(c[band].total >= 150, `${band}: ${c[band].total}`);
  // PUZZLES.md, "Puzzle Rush": update both when the puzzle file changes
  assert.deepEqual(c, {
    easy: { win: 272, defend: 467, total: 739 },
    medium: { win: 0, defend: 473, total: 473 },
    hard: { win: 0, defend: 162, total: 162 },
  });
});

test('the shipped set has 17 Win puzzles in one move (King in one), all Easy, with their ids unchanged (PUZZLES.md, "Warm-up puzzles")', () => {
  const ones = file.puzzles.filter((p) => p.type === 'win' && p.n === 1);
  assert.deepEqual(ones.map((p) => p.band), Array(17).fill('easy'));
  assert.deepEqual(ones.map((p) => p.id).sort(), ['102fa9061a', '1d28d80e61', '47d0c50ff6', '54918eb2c6', '5765586541', '5f6b2a7dcd', '7799547545', '89f9688e58', '8c61b15504', 'a0824ecdac', 'a5dc7b0ee1', 'c4e643e9f2', 'c544ebdc73', 'c6498d0bf6', 'f07c7bf915', 'f38aa5c6e3', 'f5c601d57a']);
});
