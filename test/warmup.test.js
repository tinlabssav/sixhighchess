// Warm-up puzzles for Puzzle Rush (src/warmup.js, puzzles/warmup.json): every position is a King in one that passes
// the "obvious" rule, the judge accepts every King-making move and nothing else, the pool has no mirror duplicates and
// keeps its variety, and the file stays out of the normal puzzle set. PUZZLES.md, "Warm-up puzzles".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { legalMoves, applyMove, formatMove, KING_HEIGHT, squareIndex } from '../src/engine.js';
import { puzzleState, puzzleId, puzzleConfig, puzzleMoves, PuzzlePlay } from '../src/puzzles.js';
import { PuzzleSession } from '../src/puzzle-session.js';
import {
  WARMUP_RULES, WARMUP_COUNT, WARMUP_FILE_VERSION, warmupIsWin, warmupWinningMoves, warmupTraps, warmupObvious,
  warmupMirrorKey, warmupPattern,
} from '../src/warmup.js';
import { rushWarmupPool } from '../src/rush.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8'));
const file = read('warmup.json');
const classic = read('classic.json');
const daily = read('daily.json');
const blocklist = read('blocklist.json');
const pool = file.puzzles;
const states = new Map(pool.map((p) => [p.id, puzzleState(p)]));

test('the rule and the count: at most 10 towers, one step; 3 warm-ups a run', () => {
  assert.deepEqual({ ...WARMUP_RULES }, { maxTowers: 10, maxDistance: 1 });
  assert.equal(WARMUP_COUNT, 3);
  assert.equal(file.v, WARMUP_FILE_VERSION);
  assert.equal(file.kind, 'warmup');
  assert.deepEqual(file.rule, { ...WARMUP_RULES });
});

test('the pool: at least 150 positions, every one flagged, Classic, a King in one', () => {
  assert.ok(pool.length >= 150, `${pool.length}`);
  assert.equal(file.count, pool.length);
  for (const p of pool) {
    assert.equal(p.warmup, true);
    assert.equal(p.type, 'win');
    assert.equal(p.n, 1);
    assert.equal(p.line.length, 1);
    assert.equal(puzzleConfig(p).mode, 'basic', p.id);
    assert.equal(p.id, puzzleId(puzzleConfig(p), puzzleMoves(p)), `the id is the position's hash: ${p.id}`);
  }
  assert.equal(rushWarmupPool(pool).length, pool.length, 'Rush takes every one of them');
});

test('every position: the side to move has a King-making move, the stored one among them, and it is obvious', () => {
  for (const p of pool) {
    const s = states.get(p.id);
    assert.equal(s.result, null, p.id);
    assert.equal(s.turn, p.side, p.id);
    const wins = warmupWinningMoves(s).map((m) => formatMove(s, m));
    assert.ok(wins.length >= 1, p.id);
    assert.equal(wins.length, p.wins, p.id);
    assert.ok(wins.includes(p.line[0].replace('#', '')) || wins.includes(p.line[0]), `${p.id}: ${p.line[0]} in ${wins}`);
    const ob = warmupObvious(s);
    assert.ok(ob.ok, `${p.id}: ${ob.why}`);
    assert.equal(warmupTraps(s).length, 0, p.id);
    assert.ok(s.cells.filter((c) => c !== '').length <= WARMUP_RULES.maxTowers, p.id);
    // the stored answer is the obvious one: a whole tower, one step, onto a tower, exactly six
    const m = legalMoves(s).find((x) => formatMove(s, x) === p.line[0] || `${formatMove(s, x)}#` === p.line[0]);
    assert.ok(m && m.type === 'move', p.id);
    const { size } = s.config;
    const h = s.cells[squareIndex(m.from, size)].length;
    assert.equal(m.count, h, p.id);
    assert.equal(h + s.cells[squareIndex(m.to, size)].length, KING_HEIGHT, p.id);
    assert.equal(p.pattern, warmupPattern(s, p.line[0]), p.id);
  }
});

test('the judge: every King-making move is right, every other legal move is wrong', () => {
  for (const p of pool) {
    const s = states.get(p.id);
    for (const m of legalMoves(s)) {
      const next = applyMove(s, m);
      const kingForMe = Boolean(next.result && next.result.reason === 'king' && next.result.winner === s.turn);
      assert.equal(warmupIsWin(s, m), kingForMe, `${p.id} ${formatMove(s, m)}`);
    }
  }
  // garbage is wrong, never an error
  const s = states.get(pool[0].id);
  assert.equal(warmupIsWin(s, null), false);
  assert.equal(warmupIsWin(s, { type: 'place', to: 'a1' }), false);
  assert.equal(warmupIsWin(s, { type: 'move', from: 'a1', to: 'a1', count: 9 }), false);
});

test('the puzzle page (PuzzlePlay, PuzzleSession) accepts every winning move and rejects the others', () => {
  // every 4th position (the page's check runs the solver for a move off the stored line, so all of them take seconds)
  for (const p of pool.filter((_, i) => i % 4 === 0)) {
    const s = states.get(p.id);
    for (const m of legalMoves(s)) {
      const play = new PuzzlePlay(p);
      const r = play.check(m);
      assert.equal(r.ok, warmupIsWin(s, m), `${p.id} ${formatMove(s, m)}`);
      if (r.ok) assert.ok(play.solved);
    }
    const win = warmupWinningMoves(s).at(-1);
    const session = new PuzzleSession(p);
    assert.equal(session.play.check(win).ok, true, p.id);
  }
});

test('no mirror duplicates, one position per source game, both colours, no pattern over its share', () => {
  const keys = pool.map((p) => warmupMirrorKey(states.get(p.id)));
  assert.equal(new Set(keys).size, keys.length, 'a position and its left-right mirror are one position');
  const games = pool.map((p) => p.source.split('@')[0]);
  assert.equal(new Set(games).size, games.length, 'one position per game');
  const sides = new Set(pool.map((p) => p.side));
  assert.deepEqual([...sides].sort(), ['r', 'w']);
  const cap = Math.floor(pool.length * file.share);
  const byPattern = {};
  for (const p of pool) byPattern[p.pattern] = (byPattern[p.pattern] || 0) + 1;
  for (const [k, n] of Object.entries(byPattern)) assert.ok(n <= cap, `${k}: ${n} > ${cap}`);
  assert.ok(Object.keys(byPattern).length >= 10, 'different heights, directions and board areas');
  // the mirror key: a position and its mirror give the same key
  const s = states.get(pool[0].id);
  const size = s.config.size;
  const mirrored = { ...s, cells: s.cells.map((_, i) => s.cells[Math.floor(i / size) * size + (size - 1 - (i % size))]) };
  assert.equal(warmupMirrorKey(mirrored), warmupMirrorKey(s));
});

test('the warm-ups stay out of the normal puzzles: not in the set, the bands, the daily schedule or the blocklist', () => {
  const ids = new Set(pool.map((p) => p.id));
  assert.equal(ids.size, pool.length);
  for (const p of classic.puzzles) assert.ok(!ids.has(p.id), `in classic.json: ${p.id}`);
  for (const p of classic.puzzles) assert.notEqual(p.warmup, true);
  for (const id of Object.values(daily.days)) assert.ok(!ids.has(id), `in the daily schedule: ${id}`);
  for (const id of blocklist.ids) assert.ok(!ids.has(id), `in the blocklist: ${id}`);
  for (const p of pool) assert.equal(p.band, undefined, 'no difficulty band');
});
