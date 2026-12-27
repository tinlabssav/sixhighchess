// The server's check of a finished Rush run (server/rush-check.js) and its request (src/rush-board.js), with the real files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rushCheckAnswer, rushCheckPosition, rushCheckRun } from '../server/rush-check.js';
import { RUSH_MODES, RushRun, rushModePool, rushSavedRun } from '../src/rush.js';
import { RUSH_BOARD_LIMITS, rushBoardMinMs, rushBoardParseFinish } from '../src/rush-board.js';
import { playRun, wrongMove } from './helpers/rush-run.js';
import { PuzzlePlay, puzzleState } from '../src/puzzles.js';
import { applyMove, legalMoves, formatMove } from '../src/engine.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
const puzzles = read('classic.json');
const warmup = read('beginner.json');
const POOLS = { time: rushModePool('time', puzzles), survival: rushModePool('survival', puzzles) };
const SEED = 20261227;
const TOKEN = 't'.repeat(24);
const RUN = '0'.repeat(32);
const FULL = 183_000; // the countdown and three minutes
const play = (mode, opts = {}) => playRun({ mode, seed: SEED, puzzles, warmup, ...opts });
/** Sends the answers through the request's own parser, then checks them. */
function check(mode, answers, passed, seed = SEED) {
  const req = rushBoardParseFinish(JSON.parse(JSON.stringify({ token: TOKEN, run: RUN, answers })));
  if (!req.ok) return req;
  return rushCheckRun({ mode, seed, at: 5000 }, req.answers, 5000 + passed, { pool: POOLS[mode], warmup });
}
const code = (...args) => check(...args).code;
const edit = (answers, i, change) => answers.map((a, k) => (k === i ? change(a.slice()) : a));

test('a correct run is accepted, with the page\'s own score and accuracy, in both modes', () => {
  // answered through PuzzleSession, as on the page
  const t = play('time', { spent: 6000, right: (i) => i !== 7, session: true });
  assert.equal(t.run.endReason, 'time');
  assert.deepEqual(check('time', t.answers, FULL + 900), { ok: true, score: t.run.score, accuracy: t.run.accuracy, reason: 'time' });
  const s = play('survival', { right: (i) => i !== 4 && i < 48, session: true });
  assert.equal(s.run.endReason, 'strikes');
  assert.ok(s.answers.some((a) => a[1].split(' ').length >= 5), 'long puzzles too');
  assert.deepEqual(check('survival', s.answers, s.ms + 100), { ok: true, score: 47, accuracy: 47 / 50, reason: 'strikes' });
  const three = play('time', { right: (i) => i < 6 });
  assert.equal(check('time', three.answers, three.ms).reason, 'strikes');
});

test('the server gets the client\'s sequence from the seed, in both modes, warm-ups and ramp included', () => {
  for (const mode of ['time', 'survival']) {
    for (const seed of [0, 1, 4294967295, 777]) {
      const c = playRun({ mode, seed, puzzles: puzzles.slice().reverse(), warmup: warmup.slice().reverse(), spent: 1500, right: (i) => i % 23 !== 11, count: 70 });
      const server = new RushRun({ pool: POOLS[mode], warmup, seed, rules: RUSH_MODES[mode] });
      server.start(0);
      server.tick(server.rules.countdownMs);
      const ids = c.run.answers.map((a) => {
        const { id } = server.current();
        server.answer(server.rules.countdownMs, a.right);
        server.next(server.rules.countdownMs);
        return id;
      });
      assert.ok(ids.length >= 50);
      assert.deepEqual(ids, c.run.answers.map((a) => a.id));
      if (mode === 'survival') assert.ok(c.run.answers.some((a) => a.band === 'expert'));
    }
  }
});

test('wrong claims are refused: a wrong move as a solve, a solve as a miss, illegal or half answers', () => {
  const { run, answers } = play('time', { spent: 8000 });
  const i = 5;
  const p = puzzles.find((x) => x.id === answers[i][0]);
  assert.equal(code('time', edit(answers, i, (a) => [a[0], wrongMove(p), a[2], 1]), FULL), 'NOT_SOLVED');
  assert.equal(code('time', edit(answers, i, (a) => [a[0], a[1], a[2], 0]), FULL), 'NOT_MISSED');
  assert.equal(code('time', edit(answers, 0, (a) => [a[0], a[1], a[2], 0]), FULL), 'NOT_MISSED');
  for (const moves of ['a1-a1', 'nonsense', 'x9-b2', p.line[0] + ' +a1', '2' + p.line[0]]) assert.equal(code('time', edit(answers, i, (a) => [a[0], moves, a[2], 0]), FULL), 'BAD_MOVES', moves);
  const long = puzzles.find((x) => x.type === 'win' && x.n === 3);
  assert.equal(rushCheckAnswer(long, long.line.slice(0, 1)), null, 'an answer that stops half way');
  assert.equal(rushCheckAnswer(long, long.line.slice(0, 2)), null);
  assert.equal(rushCheckAnswer(long, long.line), 'right');
  assert.equal(run.endReason, 'time');
});

test('a changed sequence is refused', () => {
  const { answers } = play('time', { spent: 8000 });
  assert.equal(code('time', [answers[1], answers[0], ...answers.slice(2)], FULL), 'WRONG_SEQUENCE');
  assert.equal(code('time', answers.slice(1), FULL), 'WRONG_SEQUENCE');
  assert.equal(code('time', answers, FULL, SEED + 1), 'WRONG_SEQUENCE');
  assert.equal(code('survival', answers, FULL), 'WRONG_SEQUENCE'); // the other mode's order
});

test('times: too fast a solve, more time than has passed, a run longer than the limit', () => {
  const { run, answers } = play('time', { spent: 8000 });
  const two = run.answers.findIndex((a) => puzzles.some((p) => p.id === a.id && p.n === 2));
  assert.equal(rushBoardMinMs({ type: 'defend', line: ['+a1'] }), 500);
  assert.equal(rushBoardMinMs({ type: 'win', n: 4, line: [] }), 1250);
  assert.equal(code('time', edit(answers, 3, (a) => [a[0], a[1], 100, 1]), FULL), 'TOO_FAST');
  if (two >= 0) assert.equal(code('time', edit(answers, two, (a) => [a[0], a[1], 700, 1]), FULL), 'TOO_FAST');
  // believable times, but the server knows that only 20 s have passed
  const quick = play('survival', { right: (i) => i < 40 });
  assert.equal(code('survival', quick.answers, 20_000), 'TOO_FAST');
  assert.equal(check('time', answers, FULL + RUSH_BOARD_LIMITS.graceMs).ok, true);
  assert.equal(code('time', answers, FULL + RUSH_BOARD_LIMITS.graceMs + 1), 'RUN_TOO_LONG');
  // a miss may be instant (a double click)
  const miss = play('time', { right: (i) => i < 4, spent: (i) => (i < 4 ? 3000 : 5) });
  assert.equal(check('time', miss.answers, miss.ms).ok, true);
});

test('the end: nothing after the third strike or the time, and no run that had not ended', () => {
  const s = play('survival', { right: (i) => i < 10 });
  const more = play('survival', { count: 14 });
  assert.equal(code('survival', [...s.answers, more.answers[13]], s.ms + 9000), 'RUN_AFTER_END');
  assert.equal(code('survival', s.answers.slice(0, -1), s.ms), 'RUN_NOT_OVER');
  const t = play('time', { spent: 8000, count: 5 });
  assert.equal(code('time', t.answers, 60_000), 'RUN_NOT_OVER');
  // the puzzle the time ran out on, sent as a solve: its time does not fit into the three minutes
  const full = play('time', { spent: 8000 });
  assert.ok(full.run.unfinished);
  const p = puzzles.find((x) => x.id === full.run.unfinished.id);
  const used = full.answers.reduce((sum, a) => sum + a[2], 0);
  assert.equal(code('time', [...full.answers, [p.id, p.line.join(' '), 180_000 - used, 1]], FULL + 2000), 'RUN_AFTER_END');
  // no answer at all is a run of score 0
  assert.equal(check('time', [], FULL).score, 0);
});

test('a Survival run expires after 3 hours', () => {
  const { answers } = play('survival', { right: (i) => i < 10 });
  assert.equal(check('survival', answers, RUSH_BOARD_LIMITS.survivalExpiryMs - 1).ok, true);
  assert.equal(code('survival', answers, RUSH_BOARD_LIMITS.survivalExpiryMs), 'RUN_EXPIRED');
});

test('the whole Survival pool can be cleared, and its request fits into the body limit', () => {
  const { run, answers } = play('survival', { spent: 3000 });
  assert.equal(run.endReason, 'pool');
  assert.equal(answers.length, puzzles.length + RUSH_MODES.survival.warmups);
  assert.ok(answers.length <= RUSH_BOARD_LIMITS.answersMax);
  assert.ok(JSON.stringify({ token: TOKEN, run: RUN, name: 'x'.repeat(100), answers }).length < RUSH_BOARD_LIMITS.finishBodyMax);
  assert.equal(check('survival', answers, RUSH_BOARD_LIMITS.survivalExpiryMs - 1).reason, 'pool');
});

test('the request: anything malformed is refused', () => {
  const good = { token: TOKEN, run: RUN, name: 'Ann', answers: [['0123456789', 'a1-b2', 900, 1]] };
  assert.ok(rushBoardParseFinish(good).ok);
  const a = good.answers[0];
  for (const bad of [null, [], { ...good, score: 9 }, { ...good, run: 'x' }, { ...good, name: 5 }, { ...good, answers: {} }, ...[[a[0], a[1], 900], [a[0], '', 900, 1], [a[0], a[1], -1, 1], [a[0], a[1], 1.5, 1], [a[0], a[1], 900, true], ['zz', a[1], 900, 1], [a[0], 'x'.repeat(201), 900, 1]].map((x) => ({ ...good, answers: [x] }))]) {
    assert.equal(rushBoardParseFinish(bad).code, 'BAD_REQUEST', JSON.stringify(bad));
  }
  assert.equal(rushBoardParseFinish({ ...good, token: 'short' }).code, 'BAD_TOKEN');
});

test('the stored line is the only right answer on the page too (a sample; puzzles:verify proves the whole file)', () => {
  const wins = puzzles.filter((p) => p.type === 'win');
  for (let k = 0; k < 6; k++) {
    const p = wins[(k * 251 + 7) % wins.length];
    const start = new PuzzlePlay(p).state;
    const accepted = legalMoves(start).map((m) => formatMove(start, m)).filter((m) => new PuzzlePlay(p).check(m).ok);
    assert.deepEqual(accepted, [p.line[0]], p.id);
  }
});

test('the quick position is the engine\'s own, for every puzzle and at every step', () => {
  const same = (quick, state, id) => {
    for (const k of ['cells', 'turn', 'reserve', 'prevKey', 'plies', 'config', 'result']) assert.deepEqual(quick[k], state[k], `${id} ${k}`);
  };
  for (const p of puzzles.concat(warmup)) {
    let state = puzzleState(p);
    same(rushCheckPosition(p), state, p.id);
    for (let i = 1; i < p.line.length; i++) {
      state = applyMove(state, p.line[i - 1]);
      if (i % 2 === 0) same(rushCheckPosition(p, p.line.slice(0, i)), state, p.id);
    }
  }
  const ko = puzzles.slice(0, 400).find((p) => legalMoves({ ...puzzleState(p), prevKey: null }).length > legalMoves(puzzleState(p)).length);
  if (ko) assert.deepEqual(legalMoves(rushCheckPosition(ko)), legalMoves(puzzleState(ko))); // Ko counts
});

test('a Survival run keeps its run id and moves over a reload; one without all its moves is a local run', () => {
  const { run } = play('survival', { count: 6 });
  assert.equal(run.save(99_000).server, undefined);
  run.server = { id: RUN, at: 123 };
  const saved = rushSavedRun(JSON.parse(JSON.stringify(run.save(99_000))));
  const again = RushRun.restore(saved, { pool: POOLS.survival, warmup, now: 0 });
  assert.deepEqual(again.server, run.server);
  assert.deepEqual(again.answers.map((a) => a.moves), run.answers.map((a) => a.moves));
  const raw = run.save(99_000);
  raw.answers[2].length = 5;
  assert.equal(rushSavedRun(raw).server, undefined);
});
