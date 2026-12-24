// Puzzles: the goal is hidden until the first hint; the second hint shows the tower; the hint steps are kept per puzzle.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PuzzleSession } from '../src/puzzle-session.js';
import { puzzleProgress, recordPuzzleHints, PUZZLE_HINT_STEPS } from '../src/puzzles.js';

const file = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const winP = file.puzzles.filter((p) => p.type === 'win').sort((a, b) => a.n - b.n)[0];

test('hint steps: the goal first, then the tower to move; the goal shows after solving too', () => {
  const s = new PuzzleSession(winP);
  assert.equal(s.goalShown, false);
  assert.equal(s.hintSteps, 0);
  assert.deepEqual(s.hint(), { goal: true });
  assert.equal(s.goalShown, true);
  assert.equal(s.hintSquare, null); // no tower highlighted yet
  assert.equal(s.hintSteps, 1);
  const h = s.hint();
  assert.ok(h && (h.from || h.place));
  assert.equal(s.hintLevel, 2);
  assert.equal(s.hintSteps, 2);
  assert.deepEqual(s.hint(), h); // pressing again gives the same second hint: there is no third step
  assert.equal(s.hintLevel, 2);

  const t = new PuzzleSession(winP);
  for (let i = 0; i < winP.line.length; i += 2) {
    assert.equal(t.submit(winP.line[i]).right, true);
    if (!t.solved) t.playReply();
  }
  assert.equal(t.solved, true);
  assert.equal(t.goalShown, true);
  assert.equal(t.firstTry, true);
  assert.equal(t.hint(), null);
});

test('the first hint (the goal) keeps the first try; the second hint and the solution do not', () => {
  const solve = (s) => {
    for (let i = 0; i < winP.line.length; i += 2) {
      s.submit(winP.line[i]);
      if (!s.solved) s.playReply();
    }
    return s;
  };
  const a = new PuzzleSession(winP);
  a.hint();
  assert.equal(solve(a).firstTry, true);
  const b = new PuzzleSession(winP);
  b.hint();
  b.hint();
  assert.equal(solve(b).firstTry, false);
  const c = new PuzzleSession(winP);
  c.revealStep();
  assert.equal(c.hintSteps, PUZZLE_HINT_STEPS.solution);
  assert.equal(c.goalShown, true);
});

test('the progress keeps the most hint steps used per puzzle, and cleans what it reads', () => {
  const pr = puzzleProgress(null);
  assert.deepEqual(pr.hints, {});
  recordPuzzleHints(pr, 'a000000001', 2);
  recordPuzzleHints(pr, 'a000000001', 0); // solved later without hints: the 2 stays
  recordPuzzleHints(pr, 'a000000002', 0);
  recordPuzzleHints(pr, 'a000000003', 3);
  recordPuzzleHints(pr, 'a000000004', 7); // not a step: ignored
  assert.deepEqual(pr.hints, { a000000001: 2, a000000002: 0, a000000003: 3 });
  const back = puzzleProgress(JSON.parse(JSON.stringify({ ...pr, hints: { ...pr.hints, a000000005: -1, zz: 1, a000000006: 1.5 } })));
  assert.deepEqual(back.hints, { a000000001: 2, a000000002: 0, a000000003: 3 });
  assert.deepEqual(PUZZLE_HINT_STEPS, { none: 0, goal: 1, tower: 2, solution: 3 });
});

test('a finished puzzle opens at the end of its solution (the solved daily puzzle), win and defend', () => {
  const defend = file.puzzles.find((p) => p.type === 'defend');
  const long = file.puzzles.filter((p) => p.type === 'win').sort((a, b) => b.n - a.n)[0];
  for (const p of [winP, long, defend]) {
    const s = new PuzzleSession(p);
    assert.equal(s.showFinished({ solved: true, firstTry: true }), true);
    assert.equal(s.phase, 'solved');
    assert.equal(s.firstTry, true);
    assert.equal(s.viewing, false);
    assert.deepEqual(s.moves.map((m) => m.notation), p.line.slice(0, s.moves.length));
    assert.equal(s.canMove(p.side), false);
    s.goto(0); // stepping back works
    assert.equal(s.index, 0);
    const shown = new PuzzleSession(p);
    shown.showFinished({ solved: false, firstTry: true });
    assert.equal(shown.phase, 'shown');
    assert.equal(shown.firstTry, false);
    assert.equal(shown.revealMore, false);
  }
});
