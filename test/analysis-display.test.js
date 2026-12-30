import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AnalysisSmoother, ANALYSIS_STABLE, analysisBestMove } from '../src/analysis-display.js';
import { AnalysisJob } from '../src/analysis-engine.js';
import { MATE } from '../src/bot.js';
import { newGame, applyMove } from '../src/engine.js';
import { STRINGS } from '../src/i18n.js';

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

// "Lines" (the owner's decision, December 2026): as many as chosen, limited only by the legal moves, best first, however
// bad the later ones are (src/analysis-display.js, analysisLinesToShow).
import { analysisLinesToShow } from '../src/analysis-display.js';
import { AnalysisCache } from '../src/analysis-engine.js';

const L = (notation, score, rest = []) => ({ notation, score, pv: [notation, ...rest] });
const firsts = (r) => r.lines.map((l) => l.pv[0]);

test('lines: many legal moves: three lines, also when the others are much worse or lose', () => {
  const show = (lines, o) => analysisLinesToShow({ depth: 8, lines, linesAsked: 3 }, { wanted: 3, legal: 30, ...o });
  for (const [b, c] of [[-400, -900], [0, -400], [-500, -(MATE - 4)], [-(MATE - 6), -(MATE - 4)]]) {
    const r = show([L('+a1', 60), L('+b2', b), L('+c3', c)]);
    assert.deepEqual([firsts(r), r.max], [['+a1', '+b2', '+c3'], 3]);
  }
  // a King that only the search has found hides nothing either
  assert.deepEqual(firsts(show([L('+a1', MATE - 3), L('+b2', MATE - 5), L('+c3', 20)])), ['+a1', '+b2', '+c3']);
  assert.equal(show([L('+a1', 60), L('+b2', -400), L('+c3', -900)], { wanted: 2 }).lines.length, 2, 'the choice is respected');
});

test('lines: a King at once comes first, then the other moves with their results', () => {
  const data = { depth: 6, lines: [L('c5-d5#', MATE - 1), L('+a1', 40), L('+b2', -700)], proof: { kind: 'win', n: 1, side: 'r', line: ['c5-d5#'] }, linesAsked: 3 };
  const one = analysisLinesToShow(data, { wanted: 3, legal: 30, kingMoves: ['c5-d5#'] });
  assert.deepEqual([firsts(one), one.max], [['c5-d5#', '+a1', '+b2'], 3]);
  const two = analysisLinesToShow(data, { wanted: 3, legal: 30, kingMoves: ['c5-d5#', 'b4-d5#'] });
  assert.deepEqual(firsts(two), ['c5-d5#', 'b4-d5#', '+a1'], 'a second winning move, even if the search did not list it');
  const none = analysisLinesToShow(null, { wanted: 3, legal: 30, kingMoves: ['c5-d5#'] });
  assert.deepEqual([none.lines, none.max], [[], 3], 'nothing before the analysis, but the choice is there');
});

test('lines: a proved forced King, the other forced Kings, the estimates, then the moves that lose', () => {
  const proof = { kind: 'win', n: 2, side: 'r', line: ['1c5-d3', '+b1', 'c5-d5#'], winners: [], open: false };
  const data = { depth: 5, lines: [{ ...L('1c5-d3', MATE - 3), won: 2 }, L('+a1', 60), { ...L('+b2', -(MATE - 4)), lost: 2 }], refuted: [{ notation: '+b2', n: 2, was: 10, pv: ['+b2', '+e5'] }], estimateScore: 40, proof, linesAsked: 3 };
  const r = analysisLinesToShow(data, { wanted: 3, legal: 30 });
  assert.deepEqual(firsts(r), ['1c5-d3', '+a1', '+b2'], 'the proof and the same move from the search count once');
  assert.ok(r.lines[0].proof);
  const s = analysisScreen(data, { turn: 'r', legal: 30 });
  assert.deepEqual(s.lines.map((l) => (l.ev.kind === 'king' ? `${l.ev.side} ${l.ev.n}` : Math.round(100 * l.ev.p))), ['r 2', 59, 'w 2']);
  assert.deepEqual([s.red, s.arrows], [1, ['1c5-d3', '+a1']], 'no arrow for a move that loses');
  const more = analysisLinesToShow({ ...data, proof: { ...proof, winners: [{ notation: '+e1', n: 3, pv: ['+e1'] }] } }, { wanted: 3, legal: 30 });
  assert.deepEqual(firsts(more), ['1c5-d3', '+e1', '+a1']);
});

test('lines: never more than the legal moves, never the same move twice, never an empty line', () => {
  const data = { depth: 8, lines: [L('+a1', 20), L('+a1', 20), L('+b2', -900), { notation: '+c3', score: 5, pv: [] }], linesAsked: 3 };
  const r = analysisLinesToShow(data, { wanted: 3, legal: 2 });
  assert.deepEqual([firsts(r), r.max], [['+a1', '+b2'], 2], 'two legal moves: two lines, 3 is not on offer');
  assert.deepEqual([analysisLinesToShow(data, { wanted: 3, legal: 1 }).lines.length, analysisLinesToShow(data, { wanted: 3, legal: 1 }).max], [1, 1]);
  assert.equal(analysisLinesToShow(data, { wanted: 1, legal: 30 }).lines.length, 1, 'the choice is respected');
  assert.equal(analysisLinesToShow({ depth: 8, lines: [L('+a1', 20)], linesAsked: 1 }, { wanted: 1, legal: 30 }).max, 3);
});

test('lines: `pending` counts the lines still being searched, only while the engine runs', () => {
  const one = { depth: 8, lines: [L('+a1', 20)], linesAsked: 1 };
  const pending = (data, o) => analysisLinesToShow(data, { wanted: 3, legal: 30, running: true, ...o }).pending;
  assert.deepEqual([pending(null), pending(one), pending(one, { legal: 2 }), pending(one, { wanted: 1 }), pending(one, { running: false })], [3, 2, 1, 0, 0]);
  // beside a proof, the other lines wait until the search is deep enough for a number
  const proof = { kind: 'win', n: 1, side: 'r', line: ['+a1'], winners: [], open: true };
  const at = (depth, open) => analysisLinesToShow({ depth, lines: [L('+a1', MATE - 1), L('+b2', 0), L('+c3', 0)], proof: { ...proof, open }, linesAsked: 3 }, { wanted: 3, legal: 30, running: true });
  assert.deepEqual([at(1, true).pending, at(4, true).pending, at(1, false).pending], [2, 0, 0]);
});

test('cache: asking for more lines replaces a deeper result with fewer lines', () => {
  const c = new AnalysisCache();
  c.put('k', { depth: 11, lines: [L('+a1', 20)], linesAsked: 1, stopped: 'limit' });
  assert.equal(c.isFinal('k', 3), false);
  const three = { depth: 3, lines: [L('+a1', 20), L('+b2', 10), L('+c3', 5)], linesAsked: 3 };
  assert.equal(c.put('k', three), three, 'before: the one-line result stayed until the new search was deeper');
  assert.equal(c.put('k', { depth: 2, lines: [L('+a1', 20)], linesAsked: 1 }).linesAsked, 3, 'fewer lines and shallower: kept');
});

// ---- The "volatile" marker (tester report, December 2026: a tempo fight) ----
import { analysisVolatile, ANALYSIS_VOLATILE_POINTS, analysisScreen, analysisCarry } from '../src/analysis-display.js';
import { analysisWinChance as winChance } from '../src/analysis-engine.js';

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

test('"No other lines in this position" is the text of old in six languages; "much worse" is gone', () => {
  const old = {
    en: 'No other lines in this position', hu: 'Ebben az állásban nincs más változat', de: 'Keine weiteren Varianten in dieser Stellung',
    fr: 'Pas d’autre ligne dans cette position', ru: 'Других линий в этой позиции нет', es: 'No hay otras líneas en esta posición',
  };
  for (const [lang, text] of Object.entries(old)) {
    assert.equal(STRINGS[lang]['an.noOtherLines'], text);
    assert.equal(STRINGS[lang]['an.othersWorse'], undefined);
  }
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const uses = ui.split('\n').filter((l) => l.includes('an.noOtherLines'));
  assert.ok(uses.length > 0 && uses.every((l) => l.includes('facts.legal === 1')), 'only with a single legal move');
});
