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

// "Lines" (tester feedback): only different moves, only winning moves when there is a forced King, never more than
// the legal moves, and `max` says what the Lines choice can offer (src/analysis-display.js, analysisLinesToShow).
import { analysisLinesToShow, ANALYSIS_LINE_RULE } from '../src/analysis-display.js';
import { AnalysisCache, ANALYSIS_LOGISTIC_K } from '../src/analysis-engine.js';

const L = (notation, score, rest = []) => ({ notation, score, pv: [notation, ...rest] });
const firsts = (r) => r.lines.map((l) => l.pv[0]);

test('lines: a King at once shows only the moves that build it', () => {
  const data = { depth: 1, lines: [L('c5-d5#', MATE - 1), L('+a1', 40), L('+b2', 30)], proof: { kind: 'win', n: 1, side: 'r', line: ['c5-d5#'] }, linesAsked: 3 };
  const one = analysisLinesToShow(data, { wanted: 3, legal: 30, kingMoves: ['c5-d5#'] });
  assert.deepEqual(firsts(one), ['c5-d5#']);
  assert.equal(one.max, 1, 'options 2 and 3 cannot show anything');
  const two = analysisLinesToShow(data, { wanted: 3, legal: 30, kingMoves: ['c5-d5#', 'b4-d5#'] });
  assert.deepEqual(firsts(two), ['c5-d5#', 'b4-d5#'], 'a second winning move, even if the search did not list it');
  assert.equal(two.max, 2);
  assert.deepEqual(firsts(analysisLinesToShow(null, { wanted: 3, legal: 30, kingMoves: ['c5-d5#'] })), [], 'nothing before the analysis');
  assert.equal(analysisLinesToShow(null, { wanted: 3, legal: 30, kingMoves: ['c5-d5#'] }).max, 1, 'but the choice already knows');
});

test('lines: a forced King keeps only other forced Kings', () => {
  const proof = { kind: 'win', n: 2, side: 'r', line: ['1c5-d3', '+b1', 'c5-d5#'] };
  const data = { depth: 5, lines: [L('1c5-d3', MATE - 3), L('+a1', 60), L('+b2', 50)], proof, linesAsked: 3 };
  const r = analysisLinesToShow(data, { wanted: 3, legal: 30 });
  assert.deepEqual(firsts(r), ['1c5-d3'], 'the proof and the same move from the search count once');
  assert.ok(r.lines[0].proof);
  assert.equal(r.max, 1);
  const data2 = { depth: 5, lines: [L('+a1', MATE - 3), L('+b2', MATE - 5), L('+c3', 20)], proof: null, linesAsked: 3 };
  const r2 = analysisLinesToShow(data2, { wanted: 3, legal: 30 });
  assert.deepEqual(firsts(r2), ['+a1', '+b2']);
  assert.equal(r2.max, 2);
});

test('lines: otherwise a further line must not be clearly lost', () => {
  const data = { depth: 8, lines: [L('+a1', 60), L('+b2', -400), L('+c3', 0)], linesAsked: 3 };
  const r = analysisLinesToShow(data, { wanted: 3, legal: 30 });
  assert.deepEqual(firsts(r), ['+a1', '+c3'], `-400 is about ${Math.round(100 / (1 + Math.exp(ANALYSIS_LOGISTIC_K * 400)))} %, below ${ANALYSIS_LINE_RULE.minChance * 100} %`);
  assert.equal(r.max, 2);
  const lostKing = { depth: 8, lines: [L('+a1', 20), L('+b2', -(MATE - 4))], linesAsked: 2 };
  assert.deepEqual(firsts(analysisLinesToShow(lostKing, { wanted: 3, legal: 30 })), ['+a1'], 'a King for the opponent');
  // a lost position: the best defences are still compared
  const bad = { depth: 8, lines: [L('+a1', -250), L('+b2', -300), L('+c3', -900)], linesAsked: 3 };
  assert.deepEqual(firsts(analysisLinesToShow(bad, { wanted: 3, legal: 30 })), ['+a1', '+b2']);
  const allLose = { depth: 8, lines: [L('+a1', -(MATE - 6)), L('+b2', -(MATE - 4))], linesAsked: 2 };
  assert.deepEqual(firsts(analysisLinesToShow(allLose, { wanted: 3, legal: 2 })), ['+a1', '+b2'], 'every move loses: all are shown');
});

test('lines: never more than the legal moves, never the same move twice, never an empty line', () => {
  const data = { depth: 8, lines: [L('+a1', 20), L('+a1', 20), L('+b2', 10), { notation: '+c3', score: 5, pv: [] }], linesAsked: 3 };
  const r = analysisLinesToShow(data, { wanted: 3, legal: 2 });
  assert.deepEqual(firsts(r), ['+a1', '+b2']);
  assert.equal(r.max, 2);
  assert.equal(analysisLinesToShow(data, { wanted: 3, legal: 1 }).lines.length, 1);
  assert.equal(analysisLinesToShow(data, { wanted: 3, legal: 1 }).max, 1);
  assert.equal(analysisLinesToShow(data, { wanted: 1, legal: 30 }).lines.length, 1, 'the choice is respected');
  // one line asked for: more might exist, so 2 and 3 stay on offer
  assert.equal(analysisLinesToShow({ depth: 8, lines: [L('+a1', 20)], linesAsked: 1 }, { wanted: 1, legal: 30 }).max, 3);
});

test('cache: asking for more lines replaces a deeper result with fewer lines', () => {
  const c = new AnalysisCache();
  c.put('k', { depth: 11, lines: [L('+a1', 20)], linesAsked: 1, stopped: 'limit' });
  assert.equal(c.isFinal('k', 3), false);
  const three = { depth: 3, lines: [L('+a1', 20), L('+b2', 10), L('+c3', 5)], linesAsked: 3 };
  assert.equal(c.put('k', three), three, 'before: the one-line result stayed until the new search was deeper');
  assert.equal(c.put('k', { depth: 2, lines: [L('+a1', 20)], linesAsked: 1 }).linesAsked, 3, 'fewer lines and shallower: kept');
});

// ---- "The other moves are much worse" and the "volatile" marker (tester report, December 2026: a tempo fight) ----
import { analysisVolatile, ANALYSIS_VOLATILE_POINTS, analysisScreen, analysisCarry } from '../src/analysis-display.js';
import { analysisWinChance as winChance } from '../src/analysis-engine.js';

test('lines: `worse` says that other legal moves exist but are left out', () => {
  const far = { depth: 8, lines: [L('+a1', 60), L('+b2', -400), L('+c3', -500)], linesAsked: 3 };
  assert.equal(analysisLinesToShow(far, { wanted: 3, legal: 30 }).worse, true);
  assert.equal(analysisLinesToShow(far, { wanted: 1, legal: 30 }).worse, true, 'also when one line is asked for');
  const king = { depth: 1, lines: [L('c5-d5#', MATE - 1)], proof: null, linesAsked: 3 };
  assert.equal(analysisLinesToShow(king, { wanted: 3, legal: 30, kingMoves: ['c5-d5#'] }).worse, true, 'a King at once: the others are worse');
  assert.equal(analysisLinesToShow(king, { wanted: 3, legal: 1, kingMoves: ['c5-d5#'] }).worse, false, 'the only legal move');
  const two = { depth: 8, lines: [L('+a1', 20), L('+b2', 10)], linesAsked: 3 };
  assert.equal(analysisLinesToShow(two, { wanted: 3, legal: 2 }).worse, false, 'both legal moves are shown');
  assert.equal(analysisLinesToShow({ ...two, lines: [L('+a1', 20), L('+b2', -900)] }, { wanted: 3, legal: 2 }).worse, true);
  assert.equal(analysisLinesToShow({ depth: 8, lines: [L('+a1', 20)], linesAsked: 1 }, { wanted: 1, legal: 30 }).worse, false, 'one line searched: nothing is known about the others');
  assert.equal(analysisLinesToShow(null, { wanted: 3, legal: 30 }).worse, false);
});

test('volatile: the last two depths differ by more than the threshold; never with a proof or a King', () => {
  const h = (a, b, da = 8) => ({ history: [{ depth: da, move: '+a1', score: a }, { depth: 9, move: '+a1', score: b }], proof: null, estimateScore: (a + b) / 2 });
  assert.equal(analysisVolatile(h(-147, 219)), true, "the tester's position: 21 % at depth 8, 88 % at depth 9");
  assert.equal(analysisVolatile(h(-20, 30)), false);
  // exactly at the threshold: not yet; the sign does not matter
  const at = (points) => Math.log((0.5 + points / 200) / (0.5 - points / 200)) / 0.0091;
  for (const [d, want] of [[-0.5, false], [0.5, true]]) {
    const s = at(ANALYSIS_VOLATILE_POINTS + d);
    assert.ok(Math.abs(100 * (winChance(s) - winChance(-s)) - ANALYSIS_VOLATILE_POINTS - d) < 0.01);
    assert.equal(analysisVolatile(h(-s, s)), want);
    assert.equal(analysisVolatile(h(s, -s)), want);
  }
  assert.equal(analysisVolatile({ ...h(-147, 219), proof: { kind: 'win' } }), false);
  assert.equal(analysisVolatile(h(-147, MATE - 5)), false, 'a King found by the search');
  assert.equal(analysisVolatile(h(-147, 219, 7)), false, 'not neighbouring depths');
  assert.equal(analysisVolatile({ history: [{ depth: 1, move: '+a1', score: 300 }] }), false);
  assert.equal(analysisVolatile(null), false);
  assert.equal(analysisVolatile({ ...h(-147, 219), estimateScore: 219 }), false, 'the number shown is not their mean (a line was refuted)');
});

test('volatile: carried over with the evaluation after playing a line, and part of the one screen object', () => {
  const data = { depth: 9, elapsedMs: 5000, linesAsked: 1, refuted: [], proof: null, estimateScore: 36, history: [{ depth: 8, move: '+a4', score: -147 }, { depth: 9, move: '+a4', score: 219 }], lines: [L('+a4', 219, ['+d4', 'a4-b4'])] };
  const o = { turn: 'w', wanted: 1, legal: 30 };
  assert.equal(analysisScreen(data, o).volatile, true);
  const next = analysisCarry(data, '+a4');
  const after = analysisScreen(next, { ...o, turn: 'r' });
  assert.equal(after.volatile, true);
  assert.ok(Math.abs(after.red - analysisScreen(data, o).red) < 1e-9, 'the same number, 58 % for White, with the same marker');
  assert.equal(analysisScreen(analysisCarry({ ...data, history: [{ ...data.history[0], score: 30 }, { ...data.history[1], score: 42 }] }, '+a4'), o).volatile, false);
});

test('lines: `worse` is not said when every move loses by proof', () => {
  const loss = { depth: 2, lines: [L('+a1', -20)], linesAsked: 3, refuted: [], proof: { kind: 'loss', n: 2, side: 'w', line: ['+a1', '+b1'] } };
  assert.equal(analysisLinesToShow(loss, { wanted: 3, legal: 30 }).worse, false);
});
