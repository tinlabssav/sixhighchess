// Expert puzzles on the page (PUZZLES.md, "Expert puzzles"): several saving moves one after another, each the only one. The
// puzzles are a fixture of 16 (all through the full audit) and the shipped ones; every step of every shipped one is
// proved by npm run puzzles:verify.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { legalMoves, formatMove } from '../src/engine.js';
import { PuzzlePlay, puzzleOwnMoves, puzzleRefutation, PUZZLE_EXPERT, PUZZLE_EXPERT_MIN } from '../src/puzzles.js';
import { PuzzleSession } from '../src/puzzle-session.js';
import { PUZZLE_RESULT_LIMITS } from '../src/puzzle-results.js';
import { STRINGS } from '../src/i18n.js';
import { judgeCheck, refuteCheck, replayCheck } from '../scripts/puzzle-judge.mjs';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const FIXTURE = read('./fixtures/expert.json').puzzles;
const CLASSIC = read('../puzzles/classic.json').puzzles;
const ALL = FIXTURE.concat(CLASSIC.filter((p) => p.band === PUZZLE_EXPERT));
const wrongAt = (s, right) => legalMoves(s).map((m) => formatMove(s, m)).find((m) => m !== right);

test('the stored form: a defence with 3 or more saving moves, its replies between them, one M for each', () => {
  for (const p of ALL) {
    assert.equal(p.type, 'defend');
    assert.ok(p.mSteps.length >= PUZZLE_EXPERT_MIN, p.id);
    assert.equal(p.m, p.mSteps[0]);
    assert.equal(p.line.length, 2 * p.mSteps.length - 1);
    assert.equal(puzzleOwnMoves(p), p.mSteps.length);
    assert.equal(replayCheck(p), null, p.id);
    assert.ok(p.line.length <= PUZZLE_RESULT_LIMITS.movesMax, `${p.id}: the server takes a solution of ${p.line.length} moves`);
  }
  for (const p of CLASSIC) if (p.band !== PUZZLE_EXPERT) assert.equal(p.mSteps, undefined);
});

test('the judge at every step: only the stored move, then the stored reply; solved at the last one', () => {
  for (const p of ALL) {
    const play = new PuzzlePlay(p);
    p.line.forEach((m, i) => {
      if (i % 2) return assert.equal(play.reply(), m);
      assert.equal(play.solved, false);
      const accepted = legalMoves(play.state).map((x) => formatMove(play.state, x)).filter((x) => {
        const copy = Object.assign(Object.create(PuzzlePlay.prototype), play, { played: play.played.slice() });
        return copy.check(x).ok;
      });
      assert.deepEqual(accepted, [m], `${p.id} step ${i / 2 + 1}`);
      assert.ok(play.check(m).ok);
    });
    assert.equal(play.solved, true);
    assert.equal(play.reply(), null);
  }
  // against the solver, with the opponent's answer to every wrong move at every step (one here; all: puzzles:verify)
  assert.equal(judgeCheck(FIXTURE[0]) || refuteCheck(FIXTURE[0]), null);
});

test('a wrong move at a later step: the answer is shown, and "Try this move again" goes back to that step', () => {
  for (const p of FIXTURE.slice(-4)) {
    const s = new PuzzleSession(p);
    const last = p.mSteps.length - 1;
    for (let step = 0; step <= last; step++) {
      const before = s.state;
      assert.equal(s.rightMoves, step);
      const res = s.submit(wrongAt(s.state, p.line[2 * step]));
      assert.deepEqual([res.ok, res.right, s.phase], [true, false, 'wrong']);
      const answer = puzzleRefutation(p, s.wrongMove.played, s.wrongMove.move);
      assert.notEqual(answer.kind, 'none');
      s.refute(answer);
      assert.equal(s.phase, 'refuted');
      s.backToPlay();
      assert.equal(s.state, before, 'the position of the failed step');
      assert.deepEqual([s.phase, s.rightMoves, s.attempts], ['play', step, step + 1]);
      assert.deepEqual(s.submit(p.line[2 * step]), { ok: true, right: true });
      if (step < last) assert.equal(s.playReply(), p.line[2 * step + 1]);
    }
    assert.equal(s.solved, true);
    assert.equal(s.firstTry, false);
    // Show solution plays the whole line
    const t = new PuzzleSession(p);
    const shown = [];
    for (let m = t.revealStep(); m !== null && shown.length < 40; m = t.revealMore ? t.revealStep() : null) shown.push(m);
    assert.deepEqual(shown, p.line);
  }
});

test('the number of saving moves is not told: the counter counts right moves only, the goal has no number', () => {
  for (const [lang, s] of Object.entries(STRINGS)) {
    for (const side of ['r', 'w']) assert.doesNotMatch(s[`pz.task.defend.${side}`], /\{|\d/, lang);
    for (const text of Object.values(typeof s['pz.line.count'] === 'string' ? { x: s['pz.line.count'] } : s['pz.line.count'])) assert.deepEqual(text.match(/\{\w+\}/g) || ['{n}'], ['{n}'], lang);
  }
});
