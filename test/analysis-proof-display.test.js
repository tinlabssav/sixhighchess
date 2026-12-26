// A forced King on the analysis board: the bar, the label, the lines and the arrows say the same thing in the same render
// (tester report, December 2026: 1 % / 99 % "estimate" beside "White: King in 6"). ANALYSIS.md, "A King found by the search".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove, legalMoves, parsePosition } from '../src/engine.js';
import { MATE } from '../src/bot.js';
import { puzzleState } from '../src/puzzles.js';
import { AnalysisJob, AnalysisProof, AnalysisCache, AnalysisMemory, analysisWinChance } from '../src/analysis-engine.js';
import { AnalysisSmoother, ANALYSIS_STABLE, analysisScreen } from '../src/analysis-display.js';
import { contradictions, mirrorState } from '../scripts/analysis-consistency.mjs';
import { ReferenceSolver } from '../scripts/puzzle-reference.mjs';
import { STRINGS } from '../src/i18n.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8')).puzzles;
const puzzles = read('../puzzles/classic.json');
/**
 * The tester's screenshot: Red to move, White forces a King in 6 (more than the solver finds alone in its budget). The
 * puzzle audit withdrew it from the served set; the audit's fixture keeps it.
 */
const SHOT = puzzleState(read('./fixtures/faulty-defend-2026-12.json').find((p) => p.id === '930c8df7f0'));
// Red to move, King in 2 with exactly two first moves (test/solver.test.js)
const TWO_WINS = 'w,-,-,-,-/-,rr,-,-,-/-,r,-,rr,-/-,-,-,-,-/-,-,rwr,-,- r 0,0';
const other = (c) => (c === 'r' ? 'w' : 'r');

/** The page's own path from the worker's snapshots to the screen: cache, smoother, analysisScreen. */
function page(state, wanted = 3) {
  const cache = new AnalysisCache();
  const smoother = new AnalysisSmoother(ANALYSIS_STABLE.desktop);
  return (data) => analysisScreen(smoother.update(cache.put('p', { ...data, linesAsked: 3 })), { turn: state.turn, wanted, legal: legalMoves(state).length });
}

/** Runs the job to its end on a clock that counts positions; calls onScreen(screen, snapshot) at every report. */
function analyse(state, onScreen, o = {}) {
  const job = new AnalysisJob(state, { lines: 3, ...o });
  const now = () => (job.search.nodes + job.proof.nodes) / 400;
  const show = page(state);
  while (!job.stopped) {
    if (!job.run(now, 50)) continue;
    const data = job.snapshot();
    onScreen(show(data), data);
  }
  return job;
}

for (const [name, state] of [['the tester\'s position', SHOT], ['its mirror image', mirrorState(SHOT)]]) {
  test(`${name}: bar, line and label agree at every moment, and the King is proved`, () => {
    const winner = other(state.turn);
    let before = null;
    let last = null;
    let final = null;
    // a small budget for the solver's own questions: it could not find this King in 5 million positions anyway
    analyse(state, (screen, data) => {
      assert.deepEqual(contradictions(screen, state.turn), [], `depth ${data.depth}`);
      if (!data.proof && screen.red !== null) before = data;
      last = screen;
      final = data;
    }, { proofNodes: 20000 });
    const check = (screen) => {
      assert.equal(screen.red, winner === 'r' ? 1 : 0, 'exactly 0 or 100 %');
      assert.deepEqual(screen.label, { kind: 'loss', side: winner, n: 6 });
      assert.deepEqual([screen.lines[0].pv[0], screen.lines[0].ev], ['2c3-b2', { kind: 'king', side: winner, n: 6 }]);
      assert.equal(screen.arrows[0], '2c3-b2');
      assert.deepEqual(contradictions(screen, state.turn), []);
    };
    check(last);
    // the proof arrives between two finished depths: the smoothing holds an estimate, the depth stays the same
    assert.ok(before && before.depth < final.depth);
    const show = page(state);
    const estimate = show({ ...before, elapsedMs: 5000 });
    assert.ok(estimate.red > 0 && estimate.red < 1 && estimate.label === null);
    check(show({ ...before, elapsedMs: 5100, proof: final.proof }));
  });
}

test('a King that only the search has found is an estimate everywhere: 99 %, no "King in n", no label', () => {
  const at = (score, turn) => analysisScreen({ depth: 8, lines: [{ notation: '+a1', score, pv: ['+a1'] }], refuted: [], estimateScore: score, history: [], proof: null, linesAsked: 3 }, { turn, legal: 20 });
  for (const [score, p] of [[MATE - 9, 0.99], [-(MATE - 10), 0.01], [100000, 0.99], [-100000, 0.01]]) {
    for (const turn of ['r', 'w']) {
      const s = at(score, turn);
      assert.ok(Math.abs(s.red - (turn === 'r' ? p : 1 - p)) < 1e-12);
      assert.equal(s.label, null);
      assert.deepEqual(s.lines[0].ev, { kind: 'chance', side: turn, p });
      assert.deepEqual(contradictions(s, turn), []);
    }
  }
  for (let score = -3000; score <= 3000; score += 50) assert.ok(at(score, 'r').red >= 0.01 && at(score, 'r').red <= 0.99);
  assert.equal(analysisWinChance(Infinity), 0.99);
});

test('the smoothing never delays, averages or takes back a proof', () => {
  const lines = [{ notation: '+a1', score: -500, pv: ['+a1'] }, { notation: '+b2', score: -550, pv: ['+b2'] }];
  const snap = (depth, o = {}) => ({ depth, elapsedMs: 100 * depth, lines, refuted: [], estimateScore: -500, history: [{ depth: depth - 1, move: '+a1', score: -900 }, { depth, move: '+a1', score: -100 }], proof: null, stopped: null, linesAsked: 3, ...o });
  const proof = { kind: 'win', n: 4, side: 'r', line: ['+c3', '+d4'], winners: [], open: true };
  for (const first of [null, snap(9)]) {
    const sm = new AnalysisSmoother(ANALYSIS_STABLE.desktop);
    if (first) sm.update(first);
    const seen = (d) => analysisScreen(sm.update(d), { turn: 'r', legal: 20 });
    const check = (s) => assert.deepEqual([s.red, s.label.n, s.lines[0].ev.n, s.volatile], [1, 4, 4, false]);
    check(seen(snap(1, { proof }))); // before anything has settled, and against another best move
    check(seen(snap(12))); // an estimate that comes later changes nothing
    check(seen(snap(13, { stopped: 'limit' })));
  }
});

test('lines 2 and 3 after a proved win: only other moves with a proof of their own, else 2 and 3 are off with the reason', () => {
  const two = parsePosition(TWO_WINS, { mode: 'basic' });
  let end = null;
  const job = analyse(two, (s) => {
    assert.deepEqual(contradictions(s, 'r'), []);
    end = s;
  });
  assert.equal(job.stopped, 'proof');
  // both, and a slower one; each of them checked by the independent reference solver
  assert.deepEqual([end.red, end.label.n, end.max, end.worse, end.lines.map((l) => l.ev.n)], [1, 2, 3, false, [2, 2, 3]]);
  const ref = new ReferenceSolver({ maxNodes: 200000 });
  for (const l of end.lines) {
    const after = applyMove(two, l.pv[0]);
    const lost = (c, n) => (c.result ? c.result.winner === 'r' : ref.wins(c, n));
    assert.ok(legalMoves(after).every((m) => lost(applyMove(after, m), l.ev.n - 1)), l.pv[0]);
  }
  for (const l of end.lines) {
    assert.equal(l.ev.kind, 'king');
    let s = two;
    for (const m of l.pv) s = applyMove(s, m);
    assert.ok(l.pv.length < 2 * l.ev.n - 1 || (s.result && s.result.winner === 'r'), `${l.pv} ends in the King`);
  }
  // a puzzle with one winning move
  const p = puzzles.find((x) => x.type === 'win' && x.n === 3);
  const st = puzzleState(p);
  analyse(st, (s) => (end = s));
  assert.deepEqual([end.label, end.lines[0].pv[0], end.lines[0].ev.n], [{ kind: 'win', side: st.turn, n: 3 }, p.line[0], 3]);
  assert.deepEqual([end.max, end.worse, end.lines.length], [1, true, 1]);
});

test('a lost position: with one line known, asking for more searches again; a proved win needs no new search', () => {
  const c = new AnalysisCache();
  const snap = (kind, linesAsked, open = false) => ({ depth: 5, lines: [], linesAsked, stopped: 'proof', proof: { kind, n: 3, side: 'r', line: [], winners: [], open } });
  c.put('loss', snap('loss', 1));
  assert.deepEqual([c.isFinal('loss', 1), c.isFinal('loss', 3)], [true, false]);
  c.put('win', snap('win', 1));
  assert.equal(c.isFinal('win', 3), true);
  c.put('open', snap('win', 3, true));
  assert.equal(c.isFinal('open', 3), false, 'still looking for other winning moves');
  // a later search that ends without the proof keeps it, and does not start again for ever
  c.put('loss', { depth: 9, lines: [], linesAsked: 3, stopped: 'limit', proof: null });
  assert.ok(c.get('loss').proof);
  assert.equal(c.isFinal('loss', 3), true);
});

test('a claim of the search that is not true proves nothing', () => {
  const st = puzzleState(puzzles.find((x) => x.type === 'win' && x.n === 3));
  const proof = new AnalysisProof(st, { maxNodes: 1 });
  const root = proof.solver.moves(proof.node);
  for (const [kind, n] of [['win', 2], ['loss', 2]]) {
    proof.setClaim({ kind, n, code: root[0], pv: [], table: new Map() });
    for (let i = 0; i < 50 && proof.claim; i++) proof.step(100000);
    assert.equal(proof.result, null, `${kind} in ${n}`);
  }
});

test('"Forced win in N" exists in the six languages', () => {
  for (const [lang, s] of Object.entries(STRINGS)) assert.match(s['an.forcedWin'], /\{n\}/, lang);
});
