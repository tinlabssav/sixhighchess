// Puzzle Rush (src/rush.js): the ramp, the seeded order without repeats, the clock and the strikes with injected time,
// the end-screen numbers (score, accuracy, personal best) and the share text. PUZZLES.md, "Puzzle Rush".
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RUSH_RULES, RUSH_SURVIVAL_RULES, RushRun, rushBandFor, rushPool, rushRandom, rushOrder, rushSeed, rushClockText,
  rushRecord, rushKeepBest, rushKeepLast, rushEndedRun, rushIsFrom, rushSearch, rushPercent, rushShareText, RUSH_STORAGE_KEY,
} from '../src/rush.js';
import { LANGUAGES, STRINGS, t } from '../src/i18n.js';
import { WARMUP_COUNT, WARMUP_COUNTS_IN_RUSH_SCORE } from '../src/warmup.js';
import fs from 'node:fs';
import { rushLast } from '../src/rush.js';
import { playRun as playWhole } from './helpers/rush-run.js';

const langs = LANGUAGES.map((l) => l.code);

/** A small made-up pool: n puzzles per band, ids like e000, m000, h000 (only id, band, type and line matter here). */
function fakePool(n = 40) {
  const pool = {};
  for (const [band, c] of [['easy', 'e'], ['medium', 'm'], ['hard', 'h']]) {
    pool[band] = Array.from({ length: n }, (_, i) => ({ id: `${c}${String(i).padStart(3, '0')}`, band, type: 'defend', line: ['a1'] }));
  }
  return pool;
}

/** A run with its clock at 0 (the countdown starts at t = -countdownMs). */
function started(seed = 7, pool = fakePool()) {
  const run = new RushRun({ pool, seed });
  run.start(-RUSH_RULES.countdownMs);
  return run;
}

test('the rules: 3 minutes, 3 strikes, a 3 s countdown, the right move shown under a second', () => {
  assert.equal(RUSH_RULES.durationMs, 180_000);
  assert.equal(RUSH_RULES.strikes, 3);
  assert.equal(RUSH_RULES.countdownMs, 3_000);
  assert.ok(RUSH_RULES.revealMs > 0 && RUSH_RULES.revealMs <= 1000);
});

test('the ramp: the first 5 correct answers Easy, then Medium, Hard from the 15th', () => {
  const bands = Array.from({ length: 20 }, (_, i) => rushBandFor(i));
  assert.deepEqual(bands.slice(0, 5), Array(5).fill('easy'));
  assert.deepEqual(bands.slice(5, 14), Array(9).fill('medium'));
  assert.deepEqual(bands.slice(14), Array(6).fill('hard'));
  // a run: the band of the puzzle that becomes the k-th correct answer
  const run = started();
  run.tick(0);
  const solvedBands = [];
  for (let k = 0; k < 20; k++) {
    solvedBands.push(run.current().band);
    run.answer(k * 1000 + 500, true);
    run.next(k * 1000 + 600);
  }
  assert.deepEqual(solvedBands, bands);
  // a strike does not move the ramp on: still Easy after 4 right and 2 wrong
  const r2 = started();
  r2.tick(0);
  for (const right of [true, false, true, true, false, true]) {
    r2.answer(100, right);
    r2.next(100);
  }
  assert.equal(r2.current().band, 'easy');
  r2.answer(200, true);
  r2.next(200);
  assert.equal(r2.current().band, 'medium');
});

test('the seeded generator and the order: the same seed gives the same sequence, another seed another', () => {
  const a = rushRandom(42);
  const b = rushRandom(42);
  const xs = Array.from({ length: 50 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(xs, Array.from({ length: 50 }, rushRandom(43)));
  // fixed numbers, so a server (item 5) or another machine gets exactly the same
  assert.equal(rushRandom(1)().toFixed(10), '0.6270739406');
  const pool = fakePool();
  const o1 = rushOrder(pool, 123);
  const o2 = rushOrder(pool, 123);
  const o3 = rushOrder(pool, 124);
  for (const band of ['easy', 'medium', 'hard']) {
    assert.deepEqual(o1[band].map((p) => p.id), o2[band].map((p) => p.id));
    assert.deepEqual(o1[band].map((p) => p.id).sort(), pool[band].map((p) => p.id), 'a shuffle of the band');
  }
  assert.notDeepEqual(o1.easy.map((p) => p.id), o3.easy.map((p) => p.id));
  assert.deepEqual(pool.easy.map((p) => p.id), fakePool().easy.map((p) => p.id), 'the pool itself is not changed');
  for (let i = 0; i < 20; i++) {
    const s = rushSeed();
    assert.ok(Number.isInteger(s) && s >= 0 && s < 2 ** 32);
  }
  assert.equal(rushSeed(() => 0.5), 2 ** 31);
});

test('no repeats inside a run, and the same seed and answers give the same puzzles (what a server would replay)', () => {
  const play = (seed, answers) => {
    const run = started(seed, fakePool(12));
    run.tick(0);
    const ids = [];
    for (let k = 0; k < answers.length && run.current(); k++) {
      ids.push(run.current().id);
      run.answer(k * 10 + 5, answers[k]);
      if (run.phase === 'over') break;
      run.next(k * 10 + 6);
    }
    return { ids, run };
  };
  const answers = [true, true, false, true, true, true, true, false, true, true, true, true, true, true, true, true, true, true, true, true];
  const a = play(9, answers);
  const b = play(9, answers);
  assert.deepEqual(a.ids, b.ids);
  assert.equal(new Set(a.ids).size, a.ids.length);
  assert.notDeepEqual(play(10, answers).ids, a.ids);
  // a long run through a small pool: a band that runs out falls back to the others, never a repeat; at the end 'pool'
  const run = started(3, fakePool(4));
  run.tick(0);
  const seen = new Set();
  for (let k = 0; k < 20 && run.current(); k++) {
    assert.ok(!seen.has(run.current().id));
    seen.add(run.current().id);
    run.answer(k + 1, true);
    run.next(k + 1);
  }
  assert.equal(seen.size, 12);
  assert.equal(run.phase, 'over');
  assert.equal(run.endReason, 'pool');
});

test('the countdown: 3, 2, 1, then the clock starts; no puzzle before it, the first one prepared', () => {
  const run = new RushRun({ pool: fakePool(), seed: 5 });
  assert.equal(run.phase, 'idle');
  assert.ok(run.start(1000));
  assert.ok(!run.start(1000), 'started once');
  assert.equal(run.phase, 'countdown');
  assert.equal(run.current(), null);
  assert.ok(run.upcoming && run.upcoming.band === 'easy');
  const first = run.upcoming.id;
  assert.deepEqual([1000, 1001, 2000, 2001, 3000, 3999].map((n) => run.countdownLeft(n)), [3, 3, 2, 2, 1, 1]);
  assert.equal(run.timeLeft(2500), 180_000, 'the clock does not run during the countdown');
  assert.equal(run.answer(2500, true).ok, false, 'no answer during the countdown');
  assert.ok(!run.tick(3999));
  assert.ok(run.tick(4000));
  assert.equal(run.phase, 'play');
  assert.equal(run.current().id, first);
  assert.equal(run.upcoming, null);
  assert.equal(run.countdownLeft(4000), 0);
  assert.equal(run.timeLeft(4000), 180_000);
  assert.equal(run.timeLeft(5500), 178_500);
});

test('the clock: injected time, no pause (a hidden tab or a long gap still counts), time up ends the run', () => {
  const run = started();
  run.tick(0);
  assert.equal(rushClockText(run.timeLeft(0)), '3:00');
  assert.equal(rushClockText(run.timeLeft(1)), '3:00', 'whole seconds, rounded up');
  assert.equal(rushClockText(run.timeLeft(1000)), '2:59');
  assert.equal(rushClockText(run.timeLeft(170_500)), '0:10');
  run.answer(10_000, true);
  run.next(10_000);
  // nothing happens for two minutes (a hidden tab: no tick at all), then a move: the time went on
  assert.equal(run.timeLeft(130_000), 50_000);
  assert.ok(run.answer(130_000, true).ok);
  run.next(130_000);
  assert.equal(run.score, 2);
  // the time runs out: a move after it does not count, the run ends by time at exactly 180 s
  assert.deepEqual(run.answer(180_000, true), { ok: false, over: true });
  assert.equal(run.phase, 'over');
  assert.equal(run.endReason, 'time');
  assert.equal(run.score, 2);
  assert.equal(run.timeLeft(999_999), 0);
  assert.equal(rushClockText(run.timeLeft(999_999)), '0:00');
  assert.equal(run.result().ms, 180_000);
  // tick() alone ends it too (the page's timer), and says so once
  const r2 = started();
  r2.tick(0);
  assert.ok(!r2.tick(179_999));
  assert.ok(r2.tick(180_000));
  assert.ok(!r2.tick(180_001));
  assert.equal(r2.next(180_001), null);
});

test('strikes: a wrong move is a strike, the third ends the run; the numbers of the end screen', () => {
  const run = started();
  run.tick(0);
  const answers = [true, false, true, true, false, true, false];
  let last;
  for (const [k, right] of answers.entries()) {
    last = run.answer(1000 * (k + 1), right);
    if (!last.over) assert.ok(run.next(1000 * (k + 1)));
  }
  assert.deepEqual(last, { ok: true, over: true });
  assert.equal(run.phase, 'over');
  assert.equal(run.endReason, 'strikes');
  assert.equal(run.current(), null);
  assert.equal(run.next(8000), null);
  const r = run.result();
  const { puzzles, ...rest } = r;
  assert.deepEqual(rest, { mode: 'time', score: 4, strikes: 3, answered: 7, accuracy: 4 / 7, reason: 'strikes', ms: 7000 });
  assert.deepEqual(puzzles.map((p) => p.right), answers, 'every puzzle of the run, in order, for the end screen boxes');
  assert.deepEqual(puzzles.map((p) => p.id), run.answers.map((a) => a.id));
  assert.equal(rushPercent(r.accuracy), 57);
  assert.equal(rushPercent(1), 100);
  assert.equal(rushPercent(0.999), 99, 'rounded down: 100 only when every answer was right');
  assert.equal(rushPercent(0), 0);
  // the answers, with their times, for a later server check
  assert.deepEqual(run.answers.map((a) => [a.right, a.ms]), answers.map((x, k) => [x, 1000 * (k + 1)]));
  // an empty pool: over at once
  const empty = new RushRun({ pool: { easy: [], medium: [], hard: [] }, seed: 1 });
  empty.start(0);
  assert.equal(empty.phase, 'over');
  assert.equal(empty.endReason, 'pool');
});

test('the personal best: versioned key, a clean record from anything stored, only a higher score replaces it', () => {
  assert.equal(RUSH_STORAGE_KEY, 'turrifex.rush.v2');
  const none = { v: 2, best: { time: null, survival: null }, runs: { time: 0, survival: 0 } };
  for (const raw of [null, 'x', 5, {}, { v: 3, best: { time: { score: 9 } } }, { v: 2, best: { score: 9 } }, { v: 2, best: 4, runs: 'x' }, { v: 1, best: { score: -1 } }, { v: 1, best: { score: 1.5 } }]) {
    assert.deepEqual(rushRecord(raw), none, JSON.stringify(raw));
  }
  assert.deepEqual(rushRecord({ v: 1, best: { score: 12, accuracy: 3, day: 'bad' }, runs: 4 }), { v: 2, best: { time: { score: 12, accuracy: 1, day: null }, survival: null }, runs: { time: 4, survival: 0 } });
  const rec = rushRecord(null);
  assert.deepEqual(rushKeepBest(rec, { mode: 'time', score: 0, accuracy: 0 }, '2027-01-01'), { best: false, before: null }, 'a score of 0 is no best');
  assert.deepEqual(rushKeepBest(rec, { mode: 'time', score: 8, accuracy: 0.8 }, '2027-01-01'), { best: true, before: null });
  assert.deepEqual(rushKeepBest(rec, { mode: 'time', score: 8, accuracy: 1 }, '2027-01-02'), { best: false, before: { score: 8, accuracy: 0.8, day: '2027-01-01' } }, 'a tie keeps the first');
  assert.deepEqual(rushKeepBest(rec, { mode: 'time', score: 11, accuracy: 0.9 }, '2027-01-03').best, true);
  assert.deepEqual(rushKeepBest(rec, { mode: 'survival', score: 5, accuracy: 0.6 }, '2027-01-04'), { best: true, before: null }, 'Survival has a best of its own');
  assert.deepEqual(rec, { v: 2, best: { time: { score: 11, accuracy: 0.9, day: '2027-01-03' }, survival: { score: 5, accuracy: 0.6, day: '2027-01-04' } }, runs: { time: 4, survival: 1 } });
  assert.deepEqual(rushRecord(JSON.parse(JSON.stringify(rec))), rec, 'survives a round trip through storage');
});

test('share text: score, 3 minutes and accuracy, the link on its own line, no puzzle or move, in six languages', () => {
  const en = (k, v) => t(k, v, 'en');
  assert.equal(rushShareText(en, { score: 12, accuracy: 0.86, url: 'https://example.test/#rush' }), 'Turrifex Puzzle Rush: 12 solved in 3 minutes, 86% accuracy\nhttps://example.test/#rush');
  assert.equal(rushShareText(en, { score: 0, accuracy: 0, url: '' }), 'Turrifex Puzzle Rush: 0 solved in 3 minutes, 0% accuracy');
  assert.equal(rushShareText(en, { mode: 'survival', score: 30, accuracy: 0.9, url: '' }), 'Turrifex Puzzle Rush, Survival: 30 solved, 90% accuracy');
  const moveLike = /\b[a-f][1-6]\b|[+#]|\d-[a-f]/;
  assert.equal(langs.length, 6);
  for (const lang of langs) {
    const long = rushShareText((k, v) => t(k, v, lang), { mode: 'survival', score: 17, accuracy: 0.85, url: '' });
    assert.ok(/^Turrifex/.test(long) && long.includes('17') && long.includes('85') && long.includes(t('rush.mode.survival', {}, lang)) && !/[{}]/.test(long) && !moveLike.test(long), `${lang}: ${long}`);
    const text = rushShareText((k, v) => t(k, v, lang), { score: 17, accuracy: 0.85, url: '' });
    assert.match(text, /^Turrifex/, lang);
    assert.ok(text.includes('17') && text.includes('85') && text.includes('3'), `${lang}: ${text}`);
    assert.ok(!/[{}]/.test(text) && !moveLike.test(text), `${lang}: ${text}`);
  }
});

test('six-language parity of every Puzzle Rush text (and none left in English by mistake)', () => {
  const keys = Object.keys(STRINGS.en).filter((k) => k.startsWith('rush.') || k === 'home.rush.sub');
  const same = new Set(['fr/rush.score', 'fr/rush.ok', 'fr/rush.mode.time']); // the same words in French
  assert.ok(keys.length >= 25, `${keys.length} keys`);
  for (const lang of langs) {
    for (const k of keys) {
      assert.ok(STRINGS[lang][k] !== undefined, `${lang}/${k}`);
      if (lang !== 'en' && !same.has(`${lang}/${k}`) && typeof STRINGS.en[k] === 'string' && !/^\{/.test(STRINGS.en[k])) {
        assert.notEqual(STRINGS[lang][k], STRINGS.en[k], `${lang}/${k} is the English text`);
      }
    }
  }
});

// ---- warm-ups (PUZZLES.md, "Beginner puzzles"): the first WARMUP_COUNT puzzles of every run come from the Beginner band ----

/** A made-up warm-up pool: n Beginner King-in-one puzzles (band "beginner", flagged `anyWin`), ids w000... */
function fakeWarmups(n = 30) {
  return Array.from({ length: n }, (_, i) => ({ id: `w${String(i).padStart(3, '0')}`, type: 'win', n: 1, band: 'beginner', rank: i, anyWin: true, side: 'r', line: ['a1-b1#'] }));
}

/** A started run with warm-ups, its clock at 0. */
function warmStarted(seed = 7, warmup = fakeWarmups(), pool = fakePool()) {
  const run = new RushRun({ pool, warmup, seed });
  run.start(-RUSH_RULES.countdownMs);
  run.tick(0);
  return run;
}

/** Plays a run with the given answers (true / false), returns the puzzles shown, in order. */
function playRun(run, answers) {
  const shown = [];
  answers.forEach((right, k) => {
    const p = run.current();
    if (!p) return;
    shown.push({ id: p.id, band: p.band });
    run.answer(k * 1000 + 500, right);
    run.next(k * 1000 + 600);
  });
  return shown;
}

test('warm-ups: WARMUP_COUNT = 3 is the one setting, and Rush uses it', () => {
  assert.equal(WARMUP_COUNT, 3);
  assert.equal(RUSH_RULES.warmups, WARMUP_COUNT);
});

test('warm-ups: the first WARMUP_COUNT puzzles come from the warm-up pool, then the ramp from Easy as before', () => {
  const warm = fakeWarmups();
  const run = warmStarted(11, warm);
  const shown = playRun(run, Array(25).fill(true));
  const ids = new Set(warm.map((p) => p.id));
  assert.deepEqual(shown.slice(0, WARMUP_COUNT).map((p) => p.band), Array(WARMUP_COUNT).fill('warmup'));
  for (const p of shown.slice(0, WARMUP_COUNT)) assert.ok(ids.has(p.id));
  for (const p of shown.slice(WARMUP_COUNT)) assert.ok(!ids.has(p.id) && p.band !== 'warmup');
  // after the warm-ups: 5 Easy, 9 Medium, then Hard, exactly the ramp of a run without warm-ups
  const after = shown.slice(WARMUP_COUNT).map((p) => p.band);
  assert.deepEqual(after, Array.from({ length: after.length }, (_, i) => rushBandFor(i)));
  // and the very same puzzles as a run with the same seed and no warm-ups
  const plainRun = started(11);
  plainRun.tick(0);
  const plain = playRun(plainRun, Array(25 - WARMUP_COUNT).fill(true)).map((p) => p.id);
  assert.deepEqual(shown.slice(WARMUP_COUNT).map((p) => p.id), plain);
  // they count in the score like any other puzzle
  assert.equal(run.score, 25);
});

test('warm-ups: a wrong move is a strike, and the run goes on with the next warm-up', () => {
  const run = warmStarted(3);
  const shown = playRun(run, [false, true, false, true, true]);
  assert.deepEqual(shown.map((p) => p.band), ['warmup', 'warmup', 'warmup', 'easy', 'easy']);
  assert.equal(run.strikes, 2);
  assert.equal(run.score, 3);
  assert.deepEqual(run.answers.map((a) => a.band).slice(0, 3), ['warmup', 'warmup', 'warmup']);
  // three wrong warm-ups end the run, as three wrong puzzles anywhere do
  const r2 = warmStarted(3);
  playRun(r2, [false, false, false]);
  assert.equal(r2.phase, 'over');
  assert.equal(r2.endReason, 'strikes');
});

test('warm-ups: deterministic from the seed, no repeats, another seed another order', () => {
  const a = playRun(warmStarted(42), Array(30).fill(true)).map((p) => p.id);
  const b = playRun(warmStarted(42, fakeWarmups().reverse()), Array(30).fill(true)).map((p) => p.id);
  assert.deepEqual(a, b, 'the same seed, the same sequence, whatever order the file lists the warm-ups in');
  assert.equal(new Set(a).size, a.length);
  const warmOrders = new Set(Array.from({ length: 20 }, (_, s) => playRun(warmStarted(s), [true, true, true]).map((p) => p.id).join()));
  assert.ok(warmOrders.size >= 15, 'seeds give different warm-ups');
  // the warm-up generator is separate: the band orders are the same with or without warm-ups
  const withW = rushOrder({ ...fakePool(), warmup: fakeWarmups() }, 9);
  const without = rushOrder(fakePool(), 9);
  for (const band of ['easy', 'medium', 'hard']) assert.deepEqual(withW[band].map((p) => p.id), without[band].map((p) => p.id));
});

test('warm-ups: a small or missing pool is handled; only flagged King-in-one puzzles count', () => {
  const one = playRun(warmStarted(5, fakeWarmups(1)), Array(4).fill(true)).map((p) => p.band);
  assert.deepEqual(one, ['warmup', 'easy', 'easy', 'easy']);
  const none = playRun(warmStarted(5, []), Array(3).fill(true)).map((p) => p.band);
  assert.deepEqual(none, ['easy', 'easy', 'easy']);
  const unflagged = fakeWarmups(5).map((p) => ({ ...p, anyWin: false }));
  assert.deepEqual(playRun(warmStarted(5, unflagged), [true]).map((p) => p.band), ['easy']);
  // WARMUP_COUNT is easy to change: with 2 there are two warm-ups
  const run = new RushRun({ pool: fakePool(), warmup: fakeWarmups(), seed: 5, rules: { ...RUSH_RULES, warmups: 2 } });
  run.start(-RUSH_RULES.countdownMs);
  run.tick(0);
  assert.deepEqual(playRun(run, [true, true, true]).map((p) => p.band), ['warmup', 'warmup', 'easy']);
});

test('warm-ups: the shipped pool runs end to end (the real files, 50 seeds, no repeats)', () => {
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8'));
  const warm = read('beginner.json').puzzles;
  const pool = rushPool(read('classic.json').puzzles);
  const warmIds = new Set(warm.map((p) => p.id));
  for (let seed = 0; seed < 50; seed++) {
    const shown = playRun(warmStarted(seed, warm, pool), Array(40).fill(true));
    assert.equal(new Set(shown.map((p) => p.id)).size, shown.length);
    shown.forEach((p, i) => assert.equal(warmIds.has(p.id), i < WARMUP_COUNT, `${seed}: ${i} ${p.id}`));
  }
});

test('WARMUP_COUNTS_IN_RUSH_SCORE: true by default; both values give one consistent score everywhere', () => {
  assert.equal(WARMUP_COUNTS_IN_RUSH_SCORE, true);
  assert.equal(RUSH_RULES.warmupsScore, WARMUP_COUNTS_IN_RUSH_SCORE);
  const tr = (key, v) => `${key} ${JSON.stringify(v)}`;
  // three warm-ups (right, wrong, right), then five puzzles (four right): the same seed and answers under both values
  const answers = [true, false, true, true, true, false, true, true];
  const go = (warmupsScore) => {
    const run = new RushRun({ pool: fakePool(), warmup: fakeWarmups(), seed: 21, rules: { ...RUSH_RULES, warmupsScore } });
    run.start(-RUSH_RULES.countdownMs);
    run.tick(0);
    const shown = playRun(run, answers);
    return { run, shown, r: run.result(), share: rushShareText(tr, { score: run.result().score, accuracy: run.result().accuracy, url: '' }) };
  };
  const on = go(true);
  const off = go(false);
  // the same puzzles in the same order: the ramp never counts warm-ups, whichever value
  assert.deepEqual(on.shown, off.shown);
  assert.deepEqual(on.shown.map((p) => p.band), ['warmup', 'warmup', 'warmup', 'easy', 'easy', 'easy', 'easy', 'easy']);
  // true: warm-ups score like any puzzle
  assert.equal(on.run.score, 6);
  assert.equal(on.r.score, 6);
  assert.equal(on.r.answered, 8);
  assert.equal(on.r.accuracy, 6 / 8);
  // false: warm-ups neither score nor count in the accuracy (a wrong one is still a strike)
  assert.equal(off.run.score, 4);
  assert.equal(off.r.score, 4);
  assert.equal(off.r.answered, 5);
  assert.equal(off.r.accuracy, 4 / 5);
  assert.equal(off.r.strikes, 2);
  assert.equal(on.r.strikes, 2);
  // the share text and the personal best follow the run's numbers
  assert.match(on.share, /"n":6,"p":75/);
  assert.match(off.share, /"n":4,"p":80/);
  const recOn = rushRecord(null);
  const recOff = rushRecord(null);
  rushKeepBest(recOn, on.r, '2026-12-21');
  rushKeepBest(recOff, off.r, '2026-12-21');
  assert.equal(recOn.best.time.score, 6);
  assert.equal(recOff.best.time.score, 4);
  // both lists of puzzles hold the warm-ups (the end screen links them all)
  assert.deepEqual(on.r.puzzles.map((p) => p.id), off.r.puzzles.map((p) => p.id));
  assert.equal(off.r.puzzles.filter((p) => p.band === 'warmup').length, 3);
});

test('the end screen and the share text use only the run result (no score of their own)', () => {
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const card = /function renderRushBanner[\s\S]*?\n}/.exec(ui)[0];
  assert.match(card, /r\.score/);
  assert.doesNotMatch(card, /run\.score|answers\.length/);
  const share = /function rushShareGet[\s\S]*?\n}/.exec(ui)[0];
  assert.match(share, /mode: r\.mode, score: r\.score, accuracy: r\.accuracy/);
});

// ---- the last run (#rush/results) and the mark of puzzles opened from it (?from=rush) ----

test('the last run: kept with the record, and its end screen has the same numbers after a round trip through storage', () => {
  const hex = (band) => Array.from({ length: 30 }, (_, i) => ({ id: `${band.charCodeAt(0).toString(16)}${String(i).padStart(8, '0')}`, band, type: 'defend', side: 'r', line: ['+a1'] }));
  const warm = fakeWarmups().map((p, i) => ({ ...p, id: `ff${String(i).padStart(8, '0')}` }));
  const play = (answers, end) => {
    const run = new RushRun({ pool: { easy: hex('easy'), medium: hex('medium'), hard: hex('hard') }, warmup: warm, seed: 3 });
    run.start(-RUSH_RULES.countdownMs);
    run.tick(0);
    playRun(run, answers);
    if (end) run.tick(end);
    return run;
  };
  for (const run of [play([true, true, false, true, false, false]), play([true, false, true], RUSH_RULES.durationMs), play([], RUSH_RULES.durationMs)]) {
    const rec = rushRecord(null);
    const result = run.result();
    rushKeepBest(rec, result, '2027-01-01');
    rushKeepLast(rec, result, true);
    const { last } = rushRecord(JSON.parse(JSON.stringify(rec)));
    assert.deepEqual(last, { ...result, best: true });
    const ended = rushEndedRun(last);
    assert.deepEqual(ended.result(), result);
    assert.equal(ended.timeLeft(5), run.timeLeft(1e9), 'the clock in the top bar');
    assert.equal(ended.countdownLeft(0), 0);
    assert.equal(ended.current(), null);
  }
});

test('the last run: anything unusable in the storage is no last run, and the best is still read', () => {
  const good = { score: 1, strikes: 1, answered: 2, accuracy: 0.5, reason: 'time', ms: 180000, best: false, puzzles: [{ id: '0123456789', band: 'warmup', right: true }, { id: 'abcdef0123', band: 'easy', right: false }] };
  const best = { score: 4, accuracy: 1, day: null };
  assert.deepEqual(rushRecord({ v: 1, best, runs: 2, last: good }).last, { mode: 'time', ...good }, 'a run stored before Survival is a 3-minute one');
  assert.equal(rushRecord({ v: 2, last: { ...good, mode: 'survival', reason: 'strikes', ms: 5e6 } }).last.ms, 5e6, 'no time limit in Survival');
  const bad = [null, 5, {}, { ...good, mode: 'x' }, { ...good, mode: 'toString' }, { ...good, score: 3 }, { ...good, score: -1 }, { ...good, reason: '<b>' }, { ...good, puzzles: 'x' }, { ...good, puzzles: [null, null] }, { ...good, puzzles: [{ id: '"><img>', band: 'easy' }, good.puzzles[1]] }, { ...good, puzzles: [{ ...good.puzzles[0], band: 'x' }, good.puzzles[1]] }];
  for (const last of bad) assert.deepEqual(rushRecord({ v: 1, best, runs: 2, last }), { v: 2, best: { time: best, survival: null }, runs: { time: 2, survival: 0 } }, JSON.stringify(last));
});

test('from=rush: found, added and removed in the query, everything else stays as it is', () => {
  assert.ok(rushIsFrom('?from=rush') && rushIsFrom('?review&from=rush'));
  for (const q of ['', '?', '?review', '?from=rushes', '?xfrom=rush', undefined]) assert.equal(rushIsFrom(q), false, q);
  assert.equal(rushSearch('', true), '?from=rush');
  assert.equal(rushSearch('?review', true), '?review&from=rush');
  assert.equal(rushSearch('?from=rush', true), '?from=rush');
  assert.equal(rushSearch('?review&from=rush', false), '?review');
  assert.equal(rushSearch('?from=rush', false), '');
});

test('the results boxes are plain links to a new tab: no click handler gets them', () => {
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const boxes = /function rushBoxesHtml[\s\S]*?\n}/.exec(ui)[0];
  assert.match(boxes, /<a class="rushbox [^\n]*target="_blank" rel="noopener"/);
  assert.doesNotMatch(boxes, /data-rush/);
  assert.doesNotMatch(/function onRushClick[\s\S]*?\n}/.exec(ui)[0], /preventDefault/);
});

// ---- the puzzle the time ran out on (PUZZLES.md, "End screen"): a grey box, and nothing else ----

test('time up in the middle of a puzzle: the result names it, after the answered ones', () => {
  const run = warmStarted(8);
  playRun(run, [true, true, true, true, false, false, true]);
  const eighth = run.current();
  assert.ok(run.tick(RUSH_RULES.durationMs));
  const r = run.result();
  assert.equal(r.reason, 'time');
  assert.deepEqual(r.unfinished, { id: eighth.id, band: eighth.band });
  assert.equal(r.puzzles.length, 7, 'so its number is 8');
  assert.ok(!r.puzzles.some((p) => p.id === eighth.id));
});

test('the unfinished puzzle in the stored last run: it survives a reload, and older or damaged runs still load', () => {
  // as every run was stored before the grey box: no `unfinished`
  const old = { mode: 'time', score: 1, strikes: 1, answered: 2, accuracy: 0.5, reason: 'time', ms: 180000, best: false, puzzles: [{ id: '0123456789', band: 'warmup', right: true }, { id: 'abcdef0123', band: 'easy', right: false }] };
  const read = (last) => rushRecord(JSON.parse(JSON.stringify({ v: 2, best: {}, runs: {}, last }))).last;
  assert.deepEqual(read(old), old);
  assert.equal(rushEndedRun(read(old)).result().unfinished, undefined);
  const unfinished = { id: '00000000ff', band: 'medium' };
  assert.deepEqual(read({ ...old, unfinished }), { ...old, unfinished });
  assert.deepEqual(rushEndedRun(read({ ...old, unfinished })).result().unfinished, unfinished);
  // a damaged one, one that was answered, or one in a run that did not end by time: the run loads without it
  for (const bad of [null, 5, {}, { id: '"><img>', band: 'easy' }, { id: ['00000000ff'], band: 'easy' }, { id: '00000000ff', band: 'x' }, { id: '0123456789', band: 'easy' }]) assert.deepEqual(read({ ...old, unfinished: bad }), old, JSON.stringify(bad));
  assert.equal(read({ ...old, reason: 'strikes', unfinished }).unfinished, undefined);
  assert.equal(read({ ...old, mode: 'survival', unfinished }).unfinished, undefined);
});

test('the unfinished puzzle: only one that was on screen, not answered, when the time ran out', () => {
  const end = RUSH_RULES.durationMs;
  const at = (fn) => {
    const run = warmStarted(8);
    playRun(run, [true, false]);
    fn(run);
    return run.result();
  };
  // a move at 3:00.000 or later is too late: the puzzle stays unfinished, right or wrong
  for (const right of [true, false]) {
    const r = at((run) => assert.deepEqual(run.answer(end, right), { ok: false, over: true }));
    assert.equal(r.unfinished && r.puzzles.length, 2);
    assert.deepEqual([r.score, r.strikes], [1, 1]);
  }
  // solved one millisecond before: it counts, and the time runs out in the pause before the next puzzle
  const solved = at((run) => {
    assert.deepEqual(run.answer(end - 1, true), { ok: true, over: false });
    assert.equal(run.next(end + 249), null);
  });
  assert.deepEqual([solved.reason, solved.score, solved.puzzles.length, solved.unfinished], ['time', 2, 3, undefined]);
  // the time runs out while the right move is shown after a strike: that puzzle is missed, no other was shown
  const strike = at((run) => {
    run.answer(end - 500, false);
    run.tick(end);
  });
  assert.deepEqual([strike.reason, strike.strikes, strike.puzzles.length, strike.unfinished], ['time', 2, 3, undefined]);
  // three strikes, also when the third one is the last thing before the time runs out
  const three = at((run) => {
    run.answer(end - 2, false);
    run.next(end - 1);
    run.answer(end - 1, false);
    run.tick(end + 1);
  });
  assert.deepEqual([three.reason, three.strikes, three.unfinished], ['strikes', 3, undefined]);
  // no puzzle left
  const empty = new RushRun({ pool: {}, seed: 1 });
  empty.start(0);
  assert.deepEqual([empty.result().reason, empty.result().unfinished], ['pool', undefined]);
  // the page slept from the countdown to the end: the first puzzle never came out of its cover
  const slept = new RushRun({ pool: fakePool(), warmup: fakeWarmups(), seed: 8 });
  slept.start(0);
  slept.tick(RUSH_RULES.countdownMs + end);
  assert.deepEqual([slept.result().reason, slept.result().unfinished], ['time', undefined]);
});

test('Survival never has an unfinished puzzle: no time runs out', () => {
  const run = new RushRun({ pool: fakePool(), warmup: fakeWarmups(), seed: 8, rules: RUSH_SURVIVAL_RULES });
  run.start(0);
  run.tick(0);
  assert.ok(run.current());
  run.tick(1e12);
  assert.equal(run.phase, 'play');
  playRun(run, [true, false, false, false]);
  assert.deepEqual([run.result().reason, run.result().unfinished], ['strikes', undefined]);
});

test('the moment of a rush move is read before the page checks and draws it', () => {
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const submit = /function submitMove[\s\S]*?\n}/.exec(ui)[0];
  assert.ok(submit.indexOf('rushNow()') > 0 && submit.indexOf('rushNow()') < submit.indexOf('session.submit('));
  assert.doesNotMatch(/function rushAfterMove[\s\S]*?\n}/.exec(ui)[0], /rushNow\(\)/);
});

test('the unfinished puzzle counts nowhere: score, accuracy, strikes, personal best, runs and share text', () => {
  const play = (stop) => {
    const run = warmStarted(8);
    playRun(run, [true, true, true, true, false, false, true]);
    if (!stop) run.puzzle = null; // as if the time ran out in a pause: the same run without an unfinished puzzle
    run.tick(RUSH_RULES.durationMs);
    return run.result();
  };
  const withIt = play(true);
  const { unfinished, ...numbers } = withIt;
  assert.ok(unfinished);
  assert.deepEqual(numbers, play(false), 'everything else in the result is the same');
  assert.deepEqual([withIt.score, withIt.answered, withIt.strikes, rushPercent(withIt.accuracy)], [5, 7, 2, 71]);
  const rec = rushRecord(null);
  rushKeepBest(rec, withIt, '2026-12-27');
  assert.deepEqual(rec.best.time, { score: 5, accuracy: 5 / 7, day: '2026-12-27' });
  assert.equal(rec.runs.time, 1);
  assert.equal(rushShareText((key, v) => t(key, v, 'en'), { ...withIt, url: '' }), 'Turrifex Puzzle Rush: 5 solved in 3 minutes, 71% accuracy');
  // a run that ended on its very first puzzle: a grey box 1, no accuracy, no best
  const none = warmStarted(8);
  none.tick(RUSH_RULES.durationMs);
  const r = none.result();
  assert.ok(r.unfinished);
  assert.deepEqual([r.score, r.answered, r.puzzles.length], [0, 0, 0]);
  assert.equal(rushKeepBest(rushRecord(null), r, '2026-12-27').best, false);
});

test('the page sends a run only through rushBoardAnswers, which never holds the unfinished puzzle', () => {
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const part = ui.slice(ui.indexOf('\nconst RUSH_HASH = '), ui.indexOf('\n// The front page (front-page.js)'));
  assert.ok(part.length > 10_000);
  assert.doesNotMatch(part, /fetch\(|sendBeacon/);
  assert.deepEqual([...new Set(part.match(/\/api\/[a-z/]+/g))].sort(), ['/api/rush/board', '/api/rush/finish', '/api/rush/start']);
  assert.equal(part.split('answers: rushBoardAnswers(v.run.answers)').length, 2);
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
  const { run, answers } = playWhole({ mode: 'time', seed: 7, puzzles: read('classic.json'), warmup: read('beginner.json'), spent: 25_000 });
  assert.equal(run.endReason, 'time');
  assert.ok(run.unfinished && !answers.some((a) => a[0] === run.unfinished.id));
  assert.doesNotMatch(fs.readFileSync(new URL('../src/rush.js', import.meta.url), 'utf8'), /fetch\(|\/api\//);
});

test('the stored last run keeps its server run id and whether it was ranked, and only clean values', () => {
  const id = 'ab'.repeat(16);
  const base = { mode: 'time', score: 0, strikes: 0, answered: 0, puzzles: [], reason: 'time', ms: 1000 };
  const cleaned = (x) => {
    const { run, ranked } = rushLast({ ...base, ...x });
    return { run, ranked };
  };
  assert.deepEqual(cleaned({ run: id, ranked: true }), { run: id, ranked: true });
  assert.deepEqual(cleaned({ run: id, ranked: 'yes' }), { run: id, ranked: undefined });
  assert.deepEqual(cleaned({ run: '<b>', ranked: true }), { run: undefined, ranked: undefined });
  assert.ok(!('run' in rushLast(base)));
});
