// Puzzle Rush, Survival mode (src/rush.js): the pool, the ramp, the weighted draw, the end of the pool. PUZZLES.md,
// "Survival".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  RUSH_RULES, RUSH_MODES, RUSH_SURVIVAL_RULES, STRIKE_REVEAL_MS, LONG_PUZZLE_WEIGHT, RushRun, rushBandFor, rushIsLong,
  rushModePool, rushOwnMoves, rushRandom, rushWeightedOrder,
} from '../src/rush.js';
import { WARMUP_COUNT, WARMUP_COUNTS_IN_RUSH_SCORE } from '../src/warmup.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
const puzzles = read('classic.json');
const warmup = read('beginner.json');
const pool = rushModePool('survival', puzzles);

// the first 20 puzzles of a 3-minute run with the seed 1234, recorded before Survival was added
const FIXED_TIME_RUN = 'adea4fc2de 59e62dd4f8 9efabf5581 1c248c5c92 0fce8daa17 08ce577266 081cb98a2c 84039a3a4e c7cf3ea336 52b06bb52b 02a078a71a 930c8df7f0 0d8e415a84 ab66ff1767 74d52fd413 0754932114 42a57b11b9 6dfc0297ad 65741ecabc 18153cbc40'.split(' ');

/** A Survival run on the shipped files (or a given pool), started at 0. */
function survival(seed, extra = {}) {
  const run = new RushRun({ pool, warmup, seed, rules: RUSH_SURVIVAL_RULES, ...extra });
  run.start(0);
  run.tick(0);
  return run;
}

/** Plays run on: right(i) says whether answer i is right; at most n answers. Returns the puzzles that came. */
function playOn(run, right = () => true, n = Infinity) {
  const seen = [];
  for (let i = 0; i < n && run.current(); i++) {
    seen.push(run.current());
    const now = (i + 1) * 20_000;
    run.answer(now, right(i));
    run.next(now);
  }
  return seen;
}

test('Survival rules: no time limit, 3 strikes, no countdown, the named constants; the 3-minute rules are as before', () => {
  assert.equal(STRIKE_REVEAL_MS, 1500);
  assert.equal(LONG_PUZZLE_WEIGHT, 1.5);
  assert.deepEqual({ ...RUSH_SURVIVAL_RULES }, {
    mode: 'survival', durationMs: Infinity, strikes: 3, countdownMs: 0, revealMs: 1500, mediumFrom: 10, hardFrom: 25,
    warmups: WARMUP_COUNT, warmupsScore: WARMUP_COUNTS_IN_RUSH_SCORE, longWeight: 1.5,
  });
  assert.deepEqual({ ...RUSH_RULES }, {
    durationMs: 180_000, strikes: 3, countdownMs: 3_000, revealMs: 900, mediumFrom: 5, hardFrom: 14, warmups: WARMUP_COUNT, warmupsScore: WARMUP_COUNTS_IN_RUSH_SCORE,
  });
  assert.deepEqual(Object.keys(RUSH_MODES), ['time', 'survival']);
});

test('the Survival pool is the whole proved file (the numbers PUZZLES.md reports)', () => {
  const count = (band) => ({ total: pool[band].length, long: pool[band].filter(rushIsLong).length });
  assert.deepEqual({ easy: count('easy'), medium: count('medium'), hard: count('hard') }, {
    easy: { total: 1000, long: 228 }, medium: { total: 1000, long: 500 }, hard: { total: 680, long: 500 },
  });
  assert.equal(puzzles.length, 2680);
  // every long puzzle is a Win in 3 or 4: the file has no Defend puzzle with more than one own move
  assert.ok(puzzles.filter(rushIsLong).every((p) => p.type === 'win' && (p.n === 3 || p.n === 4)));
  assert.ok(rushIsLong({ type: 'defend', line: ['a1', 'b1', 'c1'] }), 'one with two own moves would be long');
  assert.equal(rushOwnMoves({ type: 'defend', line: ['a1', 'b1', 'c1'] }), 2);
  assert.ok(!rushIsLong({ type: 'win', n: 2, line: ['a1', 'b1', 'c1'] }));
});

test('the ramp: warm-ups, then Easy until the 10th solved, Medium until the 25th, then Hard; long puzzles from the start of Easy', () => {
  const want = Array(WARMUP_COUNT).fill('warmup').concat(Array(10).fill('easy'), Array(15).fill('medium'), Array(12).fill('hard'));
  for (let seed = 0; seed < 20; seed++) assert.deepEqual(playOn(survival(seed), () => true, want.length).map((p) => p.band), want);
  assert.equal(rushBandFor(9, RUSH_SURVIVAL_RULES), 'easy');
  // a strike does not move it on
  const run = survival(3);
  playOn(run, (i) => i !== 5 && i !== 7, WARMUP_COUNT + 11);
  assert.equal(run.current().band, 'easy');
  const firstEasyLong = Array.from({ length: 200 }, (_, seed) => playOn(survival(seed), () => true, WARMUP_COUNT + 1).pop()).filter(rushIsLong).length;
  assert.ok(firstEasyLong > 30 && firstEasyLong < 95, `the first Easy puzzle is long in ${firstEasyLong} of 200 runs`);
});

test('the weighted draw: deterministic from the seed, a permutation, long puzzles drawn with 1.5 times the odds', () => {
  const a = rushWeightedOrder(pool.easy, rushRandom(5), LONG_PUZZLE_WEIGHT).map((p) => p.id);
  assert.deepEqual(rushWeightedOrder(pool.easy, rushRandom(5), LONG_PUZZLE_WEIGHT).map((p) => p.id), a);
  assert.notDeepEqual(rushWeightedOrder(pool.easy, rushRandom(6), LONG_PUZZLE_WEIGHT).map((p) => p.id), a);
  assert.deepEqual(a.slice().sort(), pool.easy.map((p) => p.id));
  // the first draws of many seeds: the odds long : short are 1.5 times those of the pool
  for (const band of ['easy', 'medium', 'hard']) {
    const long = pool[band].filter(rushIsLong).length;
    const odds = long / (pool[band].length - long);
    let n = 0;
    let hits = 0;
    for (let seed = 0; seed < 1500; seed++) {
      for (const p of rushWeightedOrder(pool[band], rushRandom(seed), LONG_PUZZLE_WEIGHT).slice(0, 10)) {
        n++;
        if (rushIsLong(p)) hits++;
      }
    }
    const ratio = hits / (n - hits) / odds;
    assert.ok(Math.abs(ratio - 1.5) < 0.12, `${band}: ${ratio}`);
  }
});

test('the 3-minute mode does not use the weights: its order of quick puzzles is the plain shuffle, as before', () => {
  const run = new RushRun({ pool: rushModePool('time', puzzles), warmup, seed: 1234 });
  run.start(-3000);
  run.tick(0);
  const ids = [];
  for (let i = 0; i < 20; i++) {
    ids.push(run.current().id);
    run.answer(i, true);
    run.next(i);
  }
  assert.deepEqual(ids, FIXED_TIME_RUN);
});

test('the same seed and answers give the same Survival run on another machine (what a server would regenerate)', () => {
  const right = (i) => i !== 14 && i !== 40;
  const first = playOn(survival(987654321), right, 60);
  // another machine: the files in another order, through JSON
  const other = { pool: rushModePool('survival', JSON.parse(JSON.stringify(puzzles)).reverse()), warmup: JSON.parse(JSON.stringify(warmup)).reverse() };
  assert.deepEqual(playOn(survival(987654321, other), right, 60).map((p) => p.id), first.map((p) => p.id));
  assert.notDeepEqual(playOn(survival(987654322), right, 60).map((p) => p.id), first.map((p) => p.id));
});

test('no repeats, and the whole pool can be solved: the run then ends cleanly with every puzzle in it', () => {
  const run = survival(42);
  const seen = playOn(run);
  assert.equal(seen.length, WARMUP_COUNT + 2680);
  assert.equal(new Set(seen.map((p) => p.id)).size, seen.length);
  assert.equal(run.phase, 'over');
  assert.equal(run.endReason, 'pool');
  assert.equal(run.score, WARMUP_COUNT + 2680);
  assert.equal(run.next(1e9), null);
  // with two strikes on the way too
  const two = survival(43);
  assert.equal(playOn(two, (i) => i !== 100 && i !== 2000).length, WARMUP_COUNT + 2680);
  assert.deepEqual([two.endReason, two.score, two.strikes], ['pool', WARMUP_COUNT + 2678, 2]);
});
