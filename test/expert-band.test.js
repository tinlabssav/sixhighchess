// The Expert band (PUZZLES.md, "Expert puzzles"): its points, the server's check of a solution, and where it is used: the
// Puzzles menu and the end of Survival, not the 3-minute rush and not the daily puzzle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove, legalMoves, formatMove } from '../src/engine.js';
import { puzzleQueue, puzzleState, PUZZLE_EXPERT } from '../src/puzzles.js';
import { LEADERBOARD_POINTS, leaderboardPoints, puzzleResultServerSet } from '../src/puzzle-results.js';
import { RushRun, rushModePool, rushSavedRun, RUSH_MODES, RUSH_SURVIVAL_RULES } from '../src/rush.js';
import { dailyEligible, dailyFallbackId } from '../src/daily.js';
import { STRINGS } from '../src/i18n.js';
import { puzzleResultValid } from '../server/puzzle-check.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const FIXTURE = read('./fixtures/expert.json').puzzles;
const CLASSIC = read('../puzzles/classic.json').puzzles;
const WARMUP = read('../puzzles/beginner.json').puzzles;
const SHIPPED = CLASSIC.filter((p) => p.band === PUZZLE_EXPERT);
const ALL = FIXTURE.concat(SHIPPED);
const wrongAt = (s, right) => legalMoves(s).map((m) => formatMove(s, m)).find((m) => m !== right);

test('the band has a name in the six languages', () => {
  assert.equal(Object.keys(STRINGS).length, 6);
  for (const [lang, s] of Object.entries(STRINGS)) assert.ok(s['pz.band.expert'], lang);
  assert.equal(STRINGS.hu['pz.band.expert'], 'Szakértő');
});

test('points: more than Hard, and the server accepts exactly the stored solution', () => {
  assert.ok(LEADERBOARD_POINTS.expert > LEADERBOARD_POINTS.hard);
  assert.equal(leaderboardPoints('expert', 'solved', 1), 5);
  assert.equal(leaderboardPoints('expert', 'solved', 2), 0, 'the second hint');
  assert.equal(leaderboardPoints('expert', 'gaveUp', 0), 0);
  const server = puzzleResultServerSet(ALL);
  for (const { id, line } of ALL) {
    const p = server.get(id);
    assert.ok(puzzleResultValid(p, 'solved', line), id);
    assert.ok(!puzzleResultValid(p, 'solved', line.slice(0, 1)), `${id}: only the first saving move`);
    assert.ok(!puzzleResultValid(p, 'solved', line.slice(0, -2)), `${id}: the last saving move is missing`);
    let s = puzzleState(p);
    line.forEach((m, i) => {
      // another move of the player at any step, or another reply, is no solution
      assert.ok(!puzzleResultValid(p, 'solved', [...line.slice(0, i), wrongAt(s, m), ...line.slice(i + 1)]), `${id} ply ${i + 1}`);
      s = applyMove(s, m);
    });
  }
});

test('Expert is in the Survival pool only: not in the 3 minutes, not a daily puzzle', () => {
  const time = rushModePool('time', CLASSIC.concat(FIXTURE));
  assert.deepEqual(Object.keys(time), ['easy', 'medium', 'hard']);
  assert.ok(Object.values(time).flat().every((p) => p.band !== PUZZLE_EXPERT));
  // a 3-minute run that uses up every other puzzle ends; it never falls back on Expert
  const few = CLASSIC.slice(0, 20).concat(FIXTURE);
  const run = new RushRun({ pool: rushModePool('time', few), warmup: [], seed: 1 });
  run.start(-3000);
  run.tick(0);
  let n = 0;
  for (; run.current(); n++) {
    assert.notEqual(run.current().band, PUZZLE_EXPERT);
    run.answer(n, true);
    run.next(n);
  }
  assert.ok(n > 0 && n <= 20);
  assert.equal(rushModePool('survival', FIXTURE).expert.length, FIXTURE.length);
  assert.ok(ALL.every((p) => !dailyEligible(p)));
  assert.equal(dailyFallbackId('2031-05-05', FIXTURE), null, 'not even as the fallback');
  const days = read('../puzzles/daily.json').days;
  const ids = new Set(SHIPPED.map((p) => p.id));
  assert.ok(Object.values(days).every((id) => !ids.has(id)));
});

test('Survival: a run through Expert is made again from its seed and answers alone, also after a reload (what a server would do)', () => {
  const files = CLASSIC.filter((p) => p.band !== PUZZLE_EXPERT).concat(FIXTURE);
  const right = (i) => i !== 20 && i !== 47;
  const start = (seed, list, warmup) => {
    const r = new RushRun({ pool: rushModePool('survival', list), warmup, seed, rules: RUSH_MODES.survival });
    r.start(0);
    r.tick(0);
    return r;
  };
  const go = (r, from, to) => {
    const out = [];
    for (let i = from; i < to && r.current(); i++) {
      out.push([r.current().id, r.current().band]);
      r.answer(i * 1000, right(i));
      r.next(i * 1000);
    }
    return out;
  };
  const mine = go(start(24680, files, WARMUP), 0, 56);
  const expert = mine.findIndex(([, band]) => band === PUZZLE_EXPERT);
  const ramp = mine.slice(0, expert).filter(([, band], i) => band !== 'warmup' && right(i)).length;
  assert.equal(ramp, RUSH_SURVIVAL_RULES.expertFrom, 'Expert comes after 40 solved');
  assert.ok(mine.slice(expert).every(([, band]) => band === PUZZLE_EXPERT));
  const shuffled = JSON.parse(JSON.stringify(files)).sort((a, b) => (a.id.slice(3) < b.id.slice(3) ? -1 : 1));
  assert.deepEqual(go(start(24680, shuffled, WARMUP.slice().reverse()), 0, 56), mine, 'another machine, the files in another order');
  for (const stop of [expert - 1, expert, expert + 3]) {
    const r = start(24680, files, WARMUP);
    go(r, 0, stop);
    const back = RushRun.restore(rushSavedRun(JSON.parse(JSON.stringify(r.save(stop * 1000)))), { pool: rushModePool('survival', shuffled), warmup: WARMUP, now: 9e6 });
    assert.deepEqual(go(back, stop, 56), mine.slice(stop), `resumed at ${stop}`);
  }
});

test('the Expert band adds nothing to the other bands\' orders: a run is the same up to its first Expert puzzle', () => {
  const plain = CLASSIC.filter((p) => p.band !== PUZZLE_EXPERT);
  const orders = [plain, plain.concat(FIXTURE)].map((l) => new RushRun({ pool: rushModePool('survival', l), warmup: WARMUP, seed: 99, rules: RUSH_SURVIVAL_RULES }).order);
  for (const band of ['warmup', 'easy', 'medium', 'hard']) assert.deepEqual(orders[0][band].map((p) => p.id), orders[1][band].map((p) => p.id), band);
});

test('the menu\'s queue: rank order, fewer saving moves first', () => {
  for (const list of [FIXTURE, SHIPPED]) {
    const q = puzzleQueue(list, PUZZLE_EXPERT, {});
    assert.equal(q.length, list.length);
    for (let i = 1; i < q.length; i++) assert.ok(q[i - 1].mSteps.length <= q[i].mSteps.length);
  }
});
