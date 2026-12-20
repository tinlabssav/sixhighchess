// Game review (analysis board, stage 3; ANALYSIS.md, "Game review"): the classifier with fixed fake evaluations, and a
// short real game through the review job.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ANALYSIS_REVIEW } from '../src/analysis-review-constants.js';
import { analysisClassifyReview, analysisReviewCounts, analysisReviewStep, AnalysisReviewJob, analysisReviewProven } from '../src/analysis-review.js';
import { newGame, applyMove, legalMoves } from '../src/engine.js';
import { analysisWinChance } from '../src/analysis-engine.js';

// a linear fake curve: score 0 is 50 %, every 10 points of score is 1 percentage point (so drops are exact)
const chance = (s) => 0.5 + s / 1000;

/** A reviewed position. `turn` is the side to move; scores are from its view. */
function pos(turn, score, { lines = null, proof = null, provedNone = 3, terminal = null } = {}) {
  return { turn, terminal, score: terminal ? null : score, depth: 5, lines: lines || [{ move: 'BEST', score }], proof, provedNone, noMoves: false };
}

/**
 * One move by Red from a position worth 0 (50 %) to one where Red's chance is 50 % - drop: `drop` in percentage
 * points. The move played is 'X' (not among the lines) unless given.
 */
function oneMove(drop, { played = 'X', before = {}, after = {} } = {}) {
  const A = pos('r', 0, before);
  const B = pos('w', drop * 10, after); // White's view: +10 per point
  return analysisClassifyReview([A, B], [{ notation: played, player: 'r' }], { chance });
}

test('the thresholds come from the one constants file: 15 / 25 / 35 points, review depth 5', () => {
  assert.deepEqual({ ...ANALYSIS_REVIEW.thresholds }, { inaccuracy: 15, mistake: 25, blunder: 35 });
  assert.equal(ANALYSIS_REVIEW.depth, 5);
  assert.equal(ANALYSIS_REVIEW.proofMaxN, 3);
});

test('labels exactly at and just below each threshold', () => {
  const kind = (d) => oneMove(d).marks[0].kind;
  assert.equal(kind(0), null);
  assert.equal(kind(14.9), null);
  assert.equal(kind(15), 'inaccuracy');
  assert.equal(kind(24.9), 'inaccuracy');
  assert.equal(kind(25), 'mistake');
  assert.equal(kind(34.9), 'mistake');
  assert.equal(kind(35), 'blunder');
  assert.equal(kind(49), 'blunder');
  assert.equal(oneMove(25).marks[0].drop, 25);
  assert.equal(kind(-30), null); // the position got better for the mover
});

test('the drop is measured on the real curve from the mover\'s side', () => {
  // Red at +100 before (71 %), White at +100 after (Red 29 %): a drop of about 42 points
  const A = pos('r', 100);
  const B = pos('w', 100);
  const { marks, chances } = analysisClassifyReview([A, B], [{ notation: 'X', player: 'r' }]);
  const want = 100 * (analysisWinChance(100) - (1 - analysisWinChance(100)));
  assert.ok(Math.abs(marks[0].drop - want) < 1e-6);
  assert.equal(marks[0].kind, 'blunder');
  assert.ok(Math.abs(chances[0] - analysisWinChance(100)) < 1e-12);
  assert.ok(Math.abs(chances[1] - (1 - analysisWinChance(100))) < 1e-12);
});

test('the best move is never labelled, whatever the drop', () => {
  const m = oneMove(60, { played: 'BEST' }).marks[0];
  assert.equal(m.kind, null);
  assert.equal(m.better, null); // nothing better to show
});

test('a move among the top lines is not labelled when the search scores it close to the best', () => {
  const lines = [{ move: 'BEST', score: 0 }, { move: 'GOOD', score: -100 }, { move: 'BAD', score: -400 }];
  // GOOD: 10 points below the best line by the search's own score -> not labelled although the drop after is 40
  assert.equal(oneMove(40, { played: 'GOOD', before: { lines } }).marks[0].kind, null);
  // BAD is a top line too, but the search scores it 40 points worse: labelled
  assert.equal(oneMove(40, { played: 'BAD', before: { lines } }).marks[0].kind, 'blunder');
  // exactly 15 points below the best line is no longer "close"
  const edge = [{ move: 'BEST', score: 0 }, { move: 'EDGE', score: -150 }];
  assert.equal(oneMove(30, { played: 'EDGE', before: { lines: edge } }).marks[0].kind, 'mistake');
  assert.equal(oneMove(40, { played: 'X', before: { lines } }).marks[0].better, 'BEST');
});

test('"allowed a forced King": proven, overrides the percentage label', () => {
  const after = { proof: { kind: 'win', n: 2, side: 'w', line: ['a', 'b', 'c'] } };
  const m = oneMove(45, { after }).marks[0];
  assert.equal(m.kind, 'allowed');
  assert.equal(m.n, 2);
  assert.deepEqual(m.line, ['a', 'b', 'c']);
  assert.equal(m.lineFrom, 'after');
  // even with no drop at all (the estimate missed it), the proof marks it
  assert.equal(oneMove(0, { after }).marks[0].kind, 'allowed');
});

test('"allowed" needs the position before to be settled as not lost within that many moves', () => {
  const after = { proof: { kind: 'win', n: 3, side: 'w', line: ['a'] } };
  // the solver ran out of budget during n = 3 before the move: not claimed, the percentage label stays
  assert.equal(oneMove(40, { after, before: { provedNone: 2 } }).marks[0].kind, 'blunder');
  assert.equal(oneMove(40, { after, before: { provedNone: 3 } }).marks[0].kind, 'allowed');
});

test('"missed a forced King": proven, overrides the percentage label, with the winning line from the position before', () => {
  const before = { proof: { kind: 'win', n: 2, side: 'r', line: ['W1', 'd', 'W2'] } };
  const m = oneMove(10, { before }).marks[0];
  assert.equal(m.kind, 'missed');
  assert.equal(m.n, 2);
  assert.equal(m.better, 'W1');
  assert.equal(m.lineFrom, 'before');
  assert.deepEqual(m.line, ['W1', 'd', 'W2']);
  // played the winning move: nothing
  assert.equal(oneMove(10, { before, played: 'W1', after: { proof: { kind: 'loss', n: 1, side: 'r', line: [] } } }).marks[0].kind, null);
  // a slower move that still forces a King (proved after the move): not missed, and no percentage label either
  assert.equal(oneMove(40, { before, after: { proof: { kind: 'loss', n: 3, side: 'r', line: [] } } }).marks[0].kind, null);
  // the solver could not settle the position after (budget): not claimed
  assert.equal(oneMove(10, { before, after: { provedNone: 1 } }).marks[0].kind, null);
  // missed and allowed at once: one mark, "missed", which says it also allowed one
  const both = oneMove(60, { before, after: { proof: { kind: 'win', n: 1, side: 'w', line: ['x'] } } }).marks[0];
  assert.equal(both.kind, 'missed');
  assert.equal(both.alsoAllowed, 1);
});

test('the already-lost rule: no more percentage labels for that player, the opponent still gets them', () => {
  const lost = { kind: 'loss', n: 2, side: 'w', line: ['a'] };
  // Red is proven lost before its first move; then White blunders, then Red again drops 40 points
  const P = [pos('r', 0, { proof: lost }), pos('w', 400), pos('r', 400), pos('w', 400), pos('r', -400)];
  const moves = [
    { notation: 'X', player: 'r' },
    { notation: 'Y', player: 'w' },
    { notation: 'Z', player: 'r' },
    { notation: 'V', player: 'w' },
  ];
  const { marks } = analysisClassifyReview(P, moves, { chance });
  assert.equal(marks[0].kind, null); // 40 points, but Red was already lost
  assert.equal(marks[0].lost, true);
  assert.equal(marks[1].kind, 'blunder'); // White: 0.9 -> 0.1 for White, still labelled
  assert.equal(marks[2].kind, null); // Red's later move: still no percentage label
  assert.equal(marks[2].lost, true);
  assert.equal(marks[3].lost, false);
  // a proven mark is still given to the lost player later (here: Red had a forced King and missed it)
  const P2 = [pos('r', 0, { proof: lost }), pos('w', 0), pos('r', 0, { proof: { kind: 'win', n: 1, side: 'r', line: ['K'] } }), pos('w', 0)];
  const m2 = analysisClassifyReview(P2, moves.slice(0, 3), { chance }).marks;
  assert.equal(m2[2].kind, 'missed');
});

test('a move that builds a King or ends the game is handled: a King is never labelled, a draw is measured', () => {
  const win = analysisClassifyReview([pos('r', 300), pos('w', 0, { terminal: { winner: 'r' } })], [{ notation: 'K', player: 'r' }], { chance }).marks[0];
  assert.equal(win.kind, null);
  assert.equal(win.after, 1);
  // a repetition draw from a winning position (80 %): 30 points lost -> mistake
  const draw = analysisClassifyReview([pos('r', 300), pos('w', 0, { terminal: { winner: null } })], [{ notation: 'D', player: 'r' }], { chance }).marks[0];
  assert.equal(draw.after, 0.5);
  assert.equal(draw.kind, 'mistake');
});

test('positions without an estimate give no percentage label', () => {
  const m = analysisClassifyReview([pos('r', null), pos('w', 400)], [{ notation: 'X', player: 'r' }], { chance }).marks[0];
  assert.equal(m.drop, null);
  assert.equal(m.kind, null);
});

test('counts per player and the previous / next flagged move', () => {
  const marks = [
    { ply: 1, player: 'r', kind: null },
    { ply: 2, player: 'w', kind: 'blunder' },
    { ply: 3, player: 'r', kind: 'inaccuracy' },
    { ply: 4, player: 'w', kind: null },
    { ply: 5, player: 'r', kind: 'allowed' },
    { ply: 6, player: 'w', kind: 'missed' },
  ];
  assert.deepEqual(analysisReviewCounts(marks), { r: { inaccuracy: 1, mistake: 0, blunder: 0, king: 1 }, w: { inaccuracy: 0, mistake: 0, blunder: 1, king: 1 } });
  assert.equal(analysisReviewStep(marks, 0, 1), 2);
  assert.equal(analysisReviewStep(marks, 2, 1), 3);
  assert.equal(analysisReviewStep(marks, 3, 1), 5);
  assert.equal(analysisReviewStep(marks, 6, 1), null);
  assert.equal(analysisReviewStep(marks, 6, -1), 5);
  assert.equal(analysisReviewStep(marks, 5, -1), 3);
  assert.equal(analysisReviewStep(marks, 2, -1), null);
  assert.equal(analysisReviewStep(marks, 4, -1), 3);
  assert.ok(analysisReviewProven('allowed') && analysisReviewProven('missed') && !analysisReviewProven('blunder'));
});

test('the review job goes through a short real game; its lines use the moves\' own notation', () => {
  // a few opening moves
  let s = newGame({ mode: 'basic' });
  const states = [s];
  for (const m of ['+c3', '+c2', '+b3', '+d3', '+b2']) states.push((s = applyMove(s, m)));
  let t = 0; // a fake clock: every reading is 1 ms later
  const job = new AnalysisReviewJob(states, { proofNodes: 50000 });
  let finished = [];
  for (let k = 0; k < 10000 && !job.done; k++) {
    finished = finished.concat(job.run(() => (t += 1), 50));
  }
  assert.ok(job.done);
  assert.equal(job.results.length, states.length);
  assert.deepEqual(finished.map((f) => f.i), states.map((_, i) => i));
  for (const p of job.results) {
    assert.equal(p.depth, 5);
    assert.equal(typeof p.score, 'number');
    assert.ok(p.lines.length >= 1 && p.lines.length <= 3);
  }
  // every line's first move is legal in its position and written as the engine writes a played move
  job.results.forEach((p, i) => {
    const notations = legalMoves(states[i]).map((m) => applyMove(states[i], m).last.notation);
    for (const l of p.lines) assert.ok(notations.includes(l.move), `${l.move} at ${i}`);
  });
  const moves = states.slice(1).map((st) => ({ notation: st.last.notation, player: st.last.player }));
  const { marks, chances } = analysisClassifyReview(job.results, moves);
  assert.equal(marks.length, 5);
  assert.equal(chances.length, 6);
  marks.forEach((m, i) => assert.equal(m.player, i % 2 === 0 ? 'r' : 'w'));
});

test('worker messages: review reports every position in order, then done; stop and a new analysis end it', async () => {
  const { handleAnalysis } = await import('../src/bot-worker.js');
  let s = newGame({ mode: 'basic' });
  const states = [s];
  for (const m of ['+c3', '+c2', '+b3']) states.push((s = applyMove(s, m)));
  const got = [];
  const post = (m) => got.push(m);
  assert.equal(handleAnalysis({ type: 'review', id: 7, states, proofNodes: 50000, ttMax: 50000, positionMs: 15000 }, post), true);
  for (let k = 0; k < 200 && !got.some((m) => m.type === 'reviewDone'); k++) await new Promise((r) => setTimeout(r, 25));
  const pos = got.filter((m) => m.type === 'reviewPosition');
  assert.deepEqual(pos.map((m) => m.i), [0, 1, 2, 3]);
  assert.ok(pos.every((m) => m.id === 7 && m.total === 4 && m.pos.depth === 5));
  assert.equal(got[got.length - 1].type, 'reviewDone');
  // stop: nothing more
  got.length = 0;
  handleAnalysis({ type: 'review', id: 8, states, proofNodes: 50000, ttMax: 50000, positionMs: 15000 }, post);
  handleAnalysis({ type: 'reviewStop' }, post);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(got.length, 0);
  // an analysis replaces a running review
  handleAnalysis({ type: 'review', id: 9, states, proofNodes: 50000, ttMax: 50000, positionMs: 15000 }, post);
  handleAnalysis({ type: 'analyse', id: 10, state: states[1], lines: 1, timeMs: 300, ttMax: 50000, proofNodes: 10000, proofTableMax: 10000 }, post);
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(!got.some((m) => m.id === 9));
  handleAnalysis({ type: 'analysisStop', free: true }, post);
});

test('the review does not depend on the timing: different slices, the same records', () => {
  let s = newGame({ mode: 'basic' });
  const states = [s];
  for (const m of ['+c3', '+c2', '+b3', '+d3']) states.push((s = applyMove(s, m)));
  const review = (slice, step) => {
    let t = 0;
    const job = new AnalysisReviewJob(states, { proofNodes: 50000 });
    while (!job.done) job.run(() => (t += step), slice);
    return job.results;
  };
  assert.deepEqual(review(1, 1), review(1000, 0.01));
});
