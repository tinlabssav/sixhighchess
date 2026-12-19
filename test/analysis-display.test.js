import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AnalysisSmoother, ANALYSIS_STABLE, analysisBestMove } from '../src/analysis-display.js';
import { AnalysisJob } from '../src/analysis-engine.js';
import { MATE } from '../src/bot.js';
import { newGame, applyMove } from '../src/engine.js';

// What the analysis board shows while the engine works (src/analysis-display.js, ANALYSIS.md "What is shown").

const D = ANALYSIS_STABLE.desktop;
const T = ANALYSIS_STABLE.touch;

/** A snapshot with the best move `best` at `depth`; `bests` are the best moves of the finished depths up to it. */
function snap(depth, elapsedMs, bests, { score = 20, lines = null, stopped = null, proof = null } = {}) {
  const history = bests.slice(-4).map((m, i, a) => ({ depth: depth - a.length + 1 + i, move: m, score }));
  const best = bests[bests.length - 1];
  return { depth, elapsedMs, lines: lines || [{ notation: best, score, pv: [best] }], history, stopped, proof, noMoves: false };
}

const shownBest = (sm) => analysisBestMove(sm.shown);

test('nothing is shown before the minimum depth and time, and not while the best move changes', () => {
  const sm = new AnalysisSmoother(D);
  assert.equal(sm.update(snap(2, 50, ['+a1', '+a1'])), null, 'too shallow');
  assert.equal(sm.update(snap(4, 300, ['+a1', '+a1', '+a1', '+a1'])), null, 'too early');
  assert.equal(sm.update(snap(5, 800, ['+a1', '+a1', '+a1', '+a1', '+b2'])), null, 'the best move just changed');
  assert.equal(sm.ready, false);
  assert.equal(shownBest({ shown: sm.update(snap(6, 900, ['+a1', '+a1', '+a1', '+a1', '+b2', '+b2'])) }), '+b2', 'two depths agree');
  assert.equal(sm.ready, true);
});

test('touch devices wait longer (deeper and later)', () => {
  const s = snap(4, 1000, ['+a1', '+a1', '+a1', '+a1']);
  const d = new AnalysisSmoother(D);
  const t = new AnalysisSmoother(T);
  assert.ok(d.update(s));
  assert.equal(t.update(s), null);
  assert.equal(t.update(snap(5, 1400, ['+a1', '+a1', '+a1', '+a1', '+a1'])), null, 'touch: not before 1.5 s');
  assert.ok(t.update(snap(5, 1600, ['+a1', '+a1', '+a1', '+a1', '+a1'])));
  assert.ok(T.minDepth > D.minDepth && T.minMs > D.minMs && T.maxWaitMs > D.maxWaitMs);
});

test('a position that never settles is shown after the longest wait', () => {
  const sm = new AnalysisSmoother(D);
  assert.equal(sm.update(snap(5, D.maxWaitMs - 1, ['+a1', '+b2', '+a1', '+b2', '+a1'])), null);
  assert.equal(shownBest({ shown: sm.update(snap(5, D.maxWaitMs, ['+a1', '+b2', '+a1', '+b2', '+a1'])) }), '+a1');
});

test('alternating best moves do not flicker once shown', () => {
  const sm = new AnalysisSmoother(D);
  sm.update(snap(6, 1000, ['+a1', '+a1', '+a1', '+a1', '+a1', '+a1']));
  const seen = new Set();
  const bests = ['+a1', '+a1', '+a1', '+a1', '+a1', '+a1'];
  for (let d = 7; d <= 14; d++) {
    bests.push(d % 2 ? '+b2' : '+a1'); // +b2 at odd depths, +a1 at even depths
    sm.update(snap(d, 1000 + d * 300, bests));
    seen.add(shownBest(sm));
  }
  assert.deepEqual([...seen], ['+a1']);
});

test('a new best move is shown after two depths in a row, or at once when clearly better', () => {
  const sm = new AnalysisSmoother(D);
  const bests = ['+a1', '+a1', '+a1', '+a1', '+a1'];
  sm.update(snap(5, 1000, bests));
  bests.push('+b2');
  sm.update(snap(6, 1200, bests));
  assert.equal(shownBest(sm), '+a1', 'one depth is not enough');
  bests.push('+b2');
  sm.update(snap(7, 1500, bests));
  assert.equal(shownBest(sm), '+b2', 'two depths in a row');
  // clearly better: with several lines, the shown move's own score at the same depth is known
  bests.push('+c3');
  const lines = [{ notation: '+c3', score: 150, pv: ['+c3'] }, { notation: '+b2', score: 30, pv: ['+b2'] }];
  sm.update(snap(8, 1800, bests, { lines }));
  assert.equal(shownBest(sm), '+c3', '120 points better');
  bests.push('+d4');
  sm.update(snap(9, 2000, bests, { lines: [{ notation: '+d4', score: 200, pv: ['+d4'] }, { notation: '+c3', score: 140, pv: ['+c3'] }] }));
  assert.equal(shownBest(sm), '+c3', 'only 60 points better');
  bests.push('+e5');
  sm.update(snap(10, 2200, bests, { score: MATE - 3 }));
  assert.equal(shownBest(sm), '+e5', 'a King found: at once');
});

test('the shown snapshot is kept while held: lines and the estimate come from it', () => {
  const sm = new AnalysisSmoother(D);
  const bests = ['+a1', '+a1', '+a1', '+a1', '+a1'];
  const first = snap(5, 1000, bests, { score: 40 });
  sm.update(first);
  bests.push('+b2');
  sm.update(snap(6, 1200, bests, { score: -80 }));
  assert.equal(sm.shown, first);
  bests.push('+a1');
  const back = snap(7, 1400, bests, { score: 35 });
  sm.update(back);
  assert.equal(sm.shown, back, 'the shown move is best again: the newer snapshot is taken');
});

test('a proof or a finished search is shown at once', () => {
  const sm = new AnalysisSmoother(T);
  const proof = { kind: 'win', n: 2, side: 'r', line: ['+c3', '+d4', 'c3-d4'] };
  assert.equal(analysisBestMove(sm.update(snap(1, 10, ['+a1'], { proof, stopped: 'proof' }))), '+c3');
  const sm2 = new AnalysisSmoother(T);
  assert.ok(sm2.update(snap(2, 30, ['+a1', '+b2'], { stopped: 'done' })));
});

test('recorded search updates: arrows only after settling, and the shown move changes rarely', () => {
  const file = JSON.parse(fs.readFileSync(new URL('./fixtures/analysis-updates-2026-12.json', import.meta.url), 'utf8'));
  let raw = 0;
  let shown = 0;
  for (const g of file.games) {
    for (const th of [D, T]) {
      const sm = new AnalysisSmoother(th);
      let prevRaw = null;
      let prevShown = null;
      for (const s of g.seq) {
        const data = {
          depth: s.depth,
          elapsedMs: s.elapsedMs,
          lines: s.best ? [{ notation: s.best, score: s.score, pv: [s.best] }] : [],
          history: s.history.map(([depth, move, score]) => ({ depth, move, score })),
          stopped: s.stopped,
          proof: null,
          noMoves: false,
        };
        if (prevRaw && s.best !== prevRaw) raw++;
        prevRaw = s.best;
        const before = sm.ready;
        sm.update(data);
        if (!before && sm.ready) {
          const agree = data.history.length >= 2 && data.history[data.history.length - 1].move === data.history[data.history.length - 2].move;
          assert.ok(s.depth >= th.minDepth && s.elapsedMs >= th.minMs, `${g.puzzle}: shown at depth ${s.depth}, ${s.elapsedMs} ms`);
          assert.ok(agree || s.elapsedMs >= th.maxWaitMs, `${g.puzzle}: shown before settling`);
        }
        const b = analysisBestMove(sm.shown);
        if (b && prevShown && b !== prevShown) shown++;
        if (b) prevShown = b;
      }
    }
  }
  // the engine's best move changed 21 times in these recordings (counted for both sets of thresholds: 42); the move
  // shown changed 3 times with the desktop thresholds and twice with the touch ones
  assert.ok(raw >= 20, `raw changes ${raw}`);
  assert.ok(shown * 4 <= raw, `shown changes ${shown} of ${raw}`);
});

test('snapshots carry the best move of the last finished depths', () => {
  let st = newGame({ size: 5, firstPlayer: 'r', drawOnThreefold: true, mode: 'basic' });
  for (const m of ['+c3', '+b2', '+d4', '+a1']) st = applyMove(st, m);
  const job = new AnalysisJob(st, { lines: 1 });
  let t = 0;
  const now = () => (t += 1);
  for (let i = 0; i < 40 && job.search.depth < 4; i++) job.run(now, 2000);
  const s = job.snapshot();
  assert.ok(s.history.length >= 2 && s.history.length <= 4);
  const last = s.history[s.history.length - 1];
  assert.equal(last.depth, s.depth);
  assert.equal(last.move, s.lines[0].notation);
  s.history.forEach((h, i) => i && assert.equal(h.depth, s.history[i - 1].depth + 1));
});
