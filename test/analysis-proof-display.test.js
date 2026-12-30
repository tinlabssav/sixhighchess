// A forced King on the analysis board: the bar, the label, the lines and the arrows say the same thing in the same render
// (tester report, December 2026: 1 % / 99 % "estimate" beside "White: King in 6"). ANALYSIS.md, "A King found by the search".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove, legalMoves, newGame, parsePosition } from '../src/engine.js';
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
// Red to move with exactly two legal moves, and with one (found over random games; the same as in scripts/e2e-layout.cjs)
const TWO_MOVES = '+c1 +e2 +b3 +e4 +a2 +d5 +a4 +d3 +c4 +b5 +e1 +a1 +b2 a2-b2 +e5 b2-e2 e2-c1 +a2 +c2 e5-e4 +e2 e4-c4 +e4 +a5 c2-c1 1c1-a1 b5-a5 e1-e2 +c5 2c4-a5 +e3 e3-e2 a2-a1 c5-d5 1d5-d3 +a3 1e2-c1 +a2 1c1-a1 a3-b3 +b1 b3-b1 e2-e4 1d3-d5 +b3 +d4 d4-d5 +e2 +c2 +b5 c2-c1 1c1-c4 c4-a4 +c4';
const ONE_MOVE = '+d2 +e4 +e5 +b5 +e1 +b1 +a4 +b3 +c1 +a2 +c2 c2-d2 d2-a2 +d3 a2-c1 +a2 +c2 +c4 c2-c1 1c1-e1 +c2 e1-e4 +e2 +d1 +a1 +d5 +c3 c3-d3 +b2 b2-b1 a1-b1 +e1 d3-d1 +c5 +a5 e4-c5 +d3 a5-a4 +e4 1a4-a2 a2-c2 c2-e1 e5-d5 +b4 +d2 b4-a4 d2-e2 a4-c4 1e2-e4 e4-c4 2c4-b5 +a2 1d5-d3 d3-d5';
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

test('lines 2 and 3 after a proved win: other forced Kings first, each with a proof of its own', () => {
  const two = parsePosition(TWO_WINS, { mode: 'basic' });
  let end = null;
  const job = analyse(two, (s) => {
    assert.deepEqual(contradictions(s, 'r'), []);
    end = s;
  });
  assert.equal(job.stopped, 'proof');
  // both, and a slower one; each of them checked by the independent reference solver
  assert.deepEqual([end.red, end.label.n, end.max, end.lines.map((l) => l.ev.n)], [1, 2, 3, [2, 2, 3]]);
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
});

test('lines 2 and 3 after a proved win with one winning move: they are shown with their results, bad moves with their proof', () => {
  let refuted = 0;
  for (const n of [2, 3, 4]) {
    for (const p of puzzles.filter((x) => x.type === 'win' && x.n === n).slice(0, 3)) {
      const st = puzzleState(p);
      let end = null;
      const job = analyse(st, (s) => {
        assert.deepEqual(contradictions(s, st.turn), []);
        end = s;
      });
      assert.equal(job.stopped, 'proof');
      assert.deepEqual([end.label, end.lines[0].pv[0], end.lines[0].ev.n], [{ kind: 'win', side: st.turn, n }, p.line[0], n]);
      assert.equal(new Set(end.lines.map((l) => l.pv[0])).size, 3, `${p.id}: three different moves`);
      assert.equal(end.max, 3);
      const ref = new ReferenceSolver({ maxNodes: 200000 });
      for (const l of end.lines.slice(1)) {
        assert.ok(!(l.ev.kind === 'king' && l.ev.side === st.turn && l.ev.n <= n), 'the puzzle has one winning move');
        if (l.ev.kind !== 'king' || l.ev.side === st.turn) continue;
        refuted++;
        assert.ok(l.ev.refuted && !end.arrows.includes(l.pv[0]));
        assert.ok(ref.wins(applyMove(st, l.pv[0]), l.ev.n), `${p.id} ${l.pv[0]}: King in ${l.ev.n} for the opponent`);
      }
    }
  }
  assert.ok(refuted > 0, 'some of them allow the opponent a King');
});

test('one line chosen: a proved win ends at once, without the work for lines 2 and 3', () => {
  const st = puzzleState(puzzles.find((x) => x.type === 'win' && x.n === 3));
  const job = analyse(st, () => {}, { lines: 1 });
  assert.deepEqual([job.stopped, job.extraMs, job.snapshot().lines.length], ['proof', 0, 1]);
  // the proof is remembered: three lines asked for later start from it
  const again = analyse(st, () => {}, { memory: job.memory });
  assert.deepEqual([again.stopped, again.snapshot().lines.length], ['proof', 3]);
});

test('two legal moves give two lines, one legal move gives one', () => {
  for (const [text, legal] of [[TWO_MOVES, 2], [ONE_MOVE, 1]]) {
    let st = newGame({ size: 5, firstPlayer: 'r', drawOnThreefold: true, mode: 'basic' });
    for (const m of text.split(' ')) st = applyMove(st, m);
    assert.equal(legalMoves(st).length, legal);
    let end = null;
    analyse(st, (s) => (end = s), { timeMs: 1500 });
    assert.deepEqual([end.lines.length, end.max], [legal, legal]);
  }
});

test('after playing a line, lines 2 and 3 appear below the evaluation carried over, never above it', () => {
  const cache = new AnalysisCache();
  const carried = { depth: 9, elapsedMs: 0, carryMs: 9000, carried: true, volatile: false, history: [], refuted: [], proof: null, stopped: null, linesAsked: 1, estimateScore: 30, lines: [{ notation: '+a1', score: 50, pv: ['+a1'] }] };
  cache.put('p', carried);
  const at = (depth, o = {}) => analysisScreen(cache.put('p', { depth, elapsedMs: 500, history: [], refuted: [], proof: null, stopped: null, linesAsked: 3, estimateScore: 60, lines: [['+b2', 80], ['+a1', 20], ['+c3', -900]].map(([m, score]) => ({ notation: m, score, pv: [m] })), ...o }), { turn: 'r', legal: 20, running: true });
  assert.deepEqual([at(2).lines.length, at(2).pending], [1, 2], 'too shallow: their rows wait');
  const s = at(4);
  assert.deepEqual(s.lines.map((l) => l.pv[0]), ['+a1', '+b2', '+c3']);
  assert.ok(Math.abs(s.red - analysisWinChance(30)) < 1e-9 && s.lines[1].ev.p <= s.lines[0].ev.p && s.pending === 0);
  assert.deepEqual(contradictions(s, 'r'), []);
  // the line carried over is refuted by the new search: it does not stay
  assert.equal(at(5, { refuted: [{ notation: '+a1', n: 2, was: 20, pv: ['+a1'] }] }).lines[0].pv[0], '+b2');
});

test('a proved position: with one line known, asking for more searches again, for a loss and for a win', () => {
  const c = new AnalysisCache();
  const snap = (kind, linesAsked, open = false) => ({ depth: 5, lines: [], linesAsked, stopped: 'proof', proof: { kind, n: 3, side: 'r', line: ['+a1'], winners: [], open } });
  for (const kind of ['loss', 'win']) {
    c.put(kind, snap(kind, 1));
    assert.deepEqual([c.isFinal(kind, 1), c.isFinal(kind, 3)], [true, false]);
  }
  c.put('open', snap('win', 3, true));
  assert.equal(c.isFinal('open', 3), false, 'still working on the other lines');
  // a later search that ends without the proof keeps it, takes over its lines, and does not start again for ever
  c.put('win', { depth: 9, lines: ['+a1', '+b2', '+c3'].map((m) => ({ notation: m, score: 0, pv: [m] })), linesAsked: 3, stopped: 'limit', proof: null });
  assert.ok(c.get('win').proof);
  assert.equal(c.isFinal('win', 3), true);
  assert.equal(analysisScreen(c.get('win'), { turn: 'r', legal: 20 }).lines.length, 3);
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
