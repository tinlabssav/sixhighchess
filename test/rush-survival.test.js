// Puzzle Rush, Survival mode (src/rush.js): the pool, the ramp, the weighted draw, the end of the pool. PUZZLES.md,
// "Survival".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  RUSH_RULES, RUSH_MODES, RUSH_SURVIVAL_RULES, STRIKE_REVEAL_MS, LONG_PUZZLE_WEIGHT, RushRun, rushBandFor, rushIsLong,
  rushModePool, rushRandom, rushWeightedOrder, rushSavedRun, rushAverageMs, rushElapsedText, rushRecord,
  rushKeepLast, rushEndedRun, RUSH_SURVIVAL_KEY,
} from '../src/rush.js';
import { puzzleOwnMoves } from '../src/puzzles.js';
import { WARMUP_COUNT, WARMUP_COUNTS_IN_RUSH_SCORE } from '../src/warmup.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
// the bands before Expert are the shipped ones; Expert is the fixture (test/expert-band.test.js), so that these numbers do
// not change with it
const EXPERT = JSON.parse(fs.readFileSync(new URL('./fixtures/expert.json', import.meta.url), 'utf8')).puzzles;
const puzzles = read('classic.json').filter((p) => p.band !== 'expert').concat(EXPERT);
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
    mode: 'survival', durationMs: Infinity, strikes: 3, countdownMs: 0, revealMs: 1500, mediumFrom: 10, hardFrom: 25, expertFrom: 40,
    warmups: WARMUP_COUNT, warmupsScore: WARMUP_COUNTS_IN_RUSH_SCORE, longWeight: 1.5,
  });
  assert.deepEqual({ ...RUSH_RULES }, {
    durationMs: 180_000, strikes: 3, countdownMs: 3_000, revealMs: 900, mediumFrom: 5, hardFrom: 14, warmups: WARMUP_COUNT, warmupsScore: WARMUP_COUNTS_IN_RUSH_SCORE,
  });
  assert.deepEqual(Object.keys(RUSH_MODES), ['time', 'survival']);
});

test('the Survival pool is the whole proved file (the numbers PUZZLES.md reports)', () => {
  const count = (band) => ({ total: pool[band].length, long: pool[band].filter(rushIsLong).length });
  assert.deepEqual({ easy: count('easy'), medium: count('medium'), hard: count('hard'), expert: count('expert') }, {
    easy: { total: 966, long: 228 }, medium: { total: 966, long: 500 }, hard: { total: 661, long: 500 }, expert: { total: EXPERT.length, long: EXPERT.length },
  });
  assert.equal(puzzles.length, 2593 + EXPERT.length);
  // every long puzzle is a Win in 3 or 4, or an Expert defence: no other Defend puzzle has more than one own move
  assert.ok(puzzles.filter(rushIsLong).every((p) => p.band === 'expert' || p.type === 'win' && (p.n === 3 || p.n === 4)));
  assert.ok(rushIsLong({ type: 'defend', line: ['a1', 'b1', 'c1'] }), 'one with two own moves would be long');
  assert.equal(puzzleOwnMoves({ type: 'defend', line: ['a1', 'b1', 'c1'] }), 2);
  assert.ok(!rushIsLong({ type: 'win', n: 2, line: ['a1', 'b1', 'c1'] }));
});

test('the ramp: warm-ups, then Easy until the 10th solved, Medium until the 25th, Hard until the 40th, then Expert; long puzzles from the start of Easy', () => {
  const want = Array(WARMUP_COUNT).fill('warmup').concat(Array(10).fill('easy'), Array(15).fill('medium'), Array(15).fill('hard'), Array(12).fill('expert'));
  for (let seed = 0; seed < 20; seed++) assert.deepEqual(playOn(survival(seed), () => true, want.length).map((p) => p.band), want);
  assert.deepEqual([9, 10, 25, 39, 40, 4000].map((n) => rushBandFor(n, RUSH_SURVIVAL_RULES)), ['easy', 'medium', 'hard', 'hard', 'expert', 'expert']);
  assert.equal(rushBandFor(4000), 'hard', 'the 3-minute mode has no Expert');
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
  // the run was recorded before the first withdrawals, so with the withdrawn puzzles still in the pool
  const block = JSON.parse(fs.readFileSync(new URL('../puzzles/blocklist.json', import.meta.url), 'utf8'));
  // (and with the two Medium defences that later became longer, with the same id, as they were)
  const short = ['8ed87515e5', '9b0fa42a71'];
  const before = read('classic.json').map((p) => (short.includes(p.id) ? { ...p, band: 'medium', line: p.line.slice(0, 1), mSteps: undefined } : p));
  const then = before.concat(block.defendRemoved.concat(block.removed || []).filter((p) => (block.withdrawn || {})[p.id]));
  const run = new RushRun({ pool: rushModePool('time', then), warmup, seed: 1234 });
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
  assert.equal(seen.length, WARMUP_COUNT + puzzles.length);
  assert.equal(new Set(seen.map((p) => p.id)).size, seen.length);
  assert.equal(run.phase, 'over');
  assert.equal(run.endReason, 'pool');
  assert.equal(run.score, WARMUP_COUNT + puzzles.length);
  assert.equal(run.next(1e9), null);
  // with two strikes on the way too
  const two = survival(43);
  assert.equal(playOn(two, (i) => i !== 100 && i !== 2000).length, WARMUP_COUNT + puzzles.length);
  assert.deepEqual([two.endReason, two.score, two.strikes], ['pool', WARMUP_COUNT + puzzles.length - 2, 2]);
});

// ---- strikes, times and the resume after a reload ----

/** What a reload does: through storage as text, checked, restored at another clock reading. */
function reload(run, now, later = 5_000_000, extra = {}) {
  const saved = rushSavedRun(JSON.parse(JSON.stringify(run.save(now))));
  assert.ok(saved, 'the saved run is usable');
  return RushRun.restore(saved, { pool, warmup, now: later, ...extra });
}

test('strikes: a wrong move is one, the run goes on by itself, the third ends it, however long it took', () => {
  const run = survival(9);
  const hour = 3_600_000;
  run.answer(hour, false);
  assert.equal(run.current(), null, 'no puzzle while the right move is shown');
  assert.ok(run.next(hour + STRIKE_REVEAL_MS));
  run.answer(2 * hour, true);
  run.next(2 * hour);
  run.answer(3 * hour, false);
  run.next(3 * hour);
  assert.deepEqual([run.phase, run.strikes, run.score], ['play', 2, 1]);
  assert.deepEqual(run.answer(4 * hour, false), { ok: true, over: true });
  assert.deepEqual([run.endReason, run.strikes, run.next(4 * hour)], ['strikes', 3, null]);
  assert.equal(run.result().ms, 4 * hour);
});

test('times: spent on each puzzle (without the shown right move), the average, the clock counting up, kept with the last run', () => {
  const run = survival(9);
  run.answer(10_000, false);
  run.next(11_500);
  run.answer(31_500, true);
  run.next(31_750);
  run.answer(61_750, false);
  run.next(63_250);
  run.answer(63_250, false);
  const r = run.result();
  assert.deepEqual(r.puzzles.map((p) => p.spent), [10_000, 20_000, 30_000, 0]);
  assert.equal(rushAverageMs(r), 15_000);
  assert.deepEqual([0, 7_999, 60_000, 5_000_000].map(rushElapsedText), ['0:00', '0:07', '1:00', '83:20']);
  const rec = rushRecord(null);
  rushKeepLast(rec, r, true);
  const { last } = rushRecord(JSON.parse(JSON.stringify(rec)));
  assert.deepEqual(last, { ...r, best: true });
  assert.equal(rushEndedRun(last).elapsed(0), 63_250);
});

test('resume: after a reload at any point the same puzzle, strikes, score and time, and the same puzzles after it', () => {
  assert.equal(RUSH_SURVIVAL_KEY, 'turrifex.rush.survival.v1');
  const right = (i) => i !== 4 && i !== 30;
  const whole = playOn(survival(77), right, 45).map((p) => p.id);
  for (const stop of [0, 1, 3, 5, 13, 28, 31, 44]) {
    const run = survival(77);
    playOn(run, right, stop);
    const now = stop * 20_000 + 7_000;
    const back = reload(run, now);
    assert.equal(back.current().id, run.current().id);
    assert.equal(back.current().band, run.current().band);
    assert.deepEqual([back.score, back.strikes, back.rampRight], [run.score, run.strikes, run.rampRight]);
    assert.equal(back.elapsed(5_000_000), run.elapsed(now), 'the time while the page was closed does not count');
    assert.equal(back.shownAt, run.shownAt, 'the time on this puzzle goes on');
    const ids = whole.slice(0, stop);
    for (let i = stop; i < whole.length; i++) {
      ids.push(back.current().id);
      back.answer(6_000_000 + i, right(i));
      back.next(6_000_000 + i);
    }
    assert.deepEqual(ids, whole);
  }
});

test('resume: a reload cannot take a strike back, not even while the right move is shown', () => {
  const run = survival(5);
  const missed = run.current().id;
  run.answer(1000, false);
  const back = reload(run, 1200);
  assert.equal(back.strikes, 1);
  assert.notEqual(back.current().id, missed);
  // the third strike: the run is over, with its result
  back.answer(5_000_000, false);
  back.next(5_000_000);
  back.answer(5_000_000, false);
  const over = reload(back, 5_000_000);
  assert.deepEqual([over.phase, over.endReason, over.result().strikes, over.result().puzzles.length], ['over', 'strikes', 3, 3]);
});

test('resume: a changed puzzle file never repeats a puzzle, and unusable data is no run', () => {
  const run = survival(8);
  const seen = playOn(run, () => true, 20).map((p) => p.id);
  const gone = new Set(seen.slice(5, 9).concat(run.current().id));
  const less = Object.fromEntries(Object.entries(pool).map(([b, l]) => [b, l.filter((p) => !gone.has(p.id)).slice(0, 30)]));
  const back = reload(run, 0, 0, { pool: less });
  const rest = playOn(back).map((p) => p.id);
  assert.equal(back.endReason, 'pool');
  assert.equal(new Set(seen.concat(rest)).size, 20 + rest.length);
  const good = run.save(0);
  for (const bad of [null, 5, {}, { ...good, v: 2 }, { ...good, mode: 'time' }, { ...good, seed: -1 }, { ...good, ms: 'x' }, { ...good, cur: '<b>' }, { ...good, answers: 'x' }, { ...good, answers: [good.answers[0], good.answers[0]] }, { ...good, answers: [['x', 'easy', 1, 0, 0]] }]) {
    assert.equal(rushSavedRun(bad), null, JSON.stringify(bad));
  }
});

test('resume: a run stored before Expert existed keeps the Hard puzzle on the board, then goes on with Expert', () => {
  const old = new RushRun({ pool: { ...pool, expert: [] }, warmup, seed: 31, rules: RUSH_SURVIVAL_RULES });
  old.start(0);
  old.tick(0);
  playOn(old, () => true, WARMUP_COUNT + 60);
  const cur = old.current();
  assert.equal(cur.band, 'hard');
  const back = reload(old, 2_000_000);
  assert.deepEqual([back.current().id, back.current().band, back.shownAt], [cur.id, 'hard', old.shownAt]);
  back.answer(6_000_000, true);
  back.next(6_000_000);
  assert.equal(back.current().band, 'expert');
});
