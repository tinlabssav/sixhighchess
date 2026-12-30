// The numbers of the analysis board agree with each other (ANALYSIS.md, "How the numbers are produced"): a proof wins
// in the bar, in every line, in the arrows and in the label at once; a line that is proved to lose goes down; results of
// another position are never shown; swapping the colours mirrors everything. The large check is
// npm run analysis:consistency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, legalMoves, parsePosition } from '../src/engine.js';
import { MATE } from '../src/bot.js';
import { AnalysisSearch, AnalysisJob, AnalysisMemory, AnalysisCache, analysisAccept, analysisWinChance } from '../src/analysis-engine.js';
import { AnalysisSmoother, ANALYSIS_STABLE, analysisScreen, analysisBestMove, analysisCarry } from '../src/analysis-display.js';
import { analysisPositionKey } from '../src/analysis-tree.js';
import { handleAnalysis } from '../src/bot-worker.js';
import { contradictions, mirrorState, visit, stalenessCheck } from '../scripts/analysis-consistency.mjs';

const L = (notation, score, extra = {}) => ({ notation, score, pv: [notation, '+a5'], ...extra });
const data = (lines, o = {}) => ({ depth: 6, elapsedMs: 3000, lines, refuted: [], estimateScore: lines.length ? lines[0].score : null, history: [], proof: null, stopped: null, linesAsked: 3, ...o });
const texts = (s) => s.lines.map((l) => `${l.pv[0]} ${l.ev.kind === 'king' ? `${l.ev.side} King in ${l.ev.n}` : `${Math.round(l.ev.p * 100)} %`}`);

test('a proved loss: bar, label and every line say so, whatever the search thinks', () => {
  // the search gives the side to move 99 %, and even a King of its own; the solver proves that White forces one
  const d = data([L('+a1', 600), L('+b2', MATE - 5), L('+c3', 20, { lost: 2 })], { proof: { kind: 'loss', n: 5, side: 'w', line: ['+c4', '+a5'] }, stopped: 'proof' });
  const s = analysisScreen(d, { turn: 'r', legal: 20 });
  assert.equal(s.red, 0);
  assert.deepEqual(s.label, { kind: 'loss', side: 'w', n: 5 });
  assert.deepEqual(texts(s), ['+c4 w King in 5', '+a1 w King in 5', '+b2 w King in 5'], 'the longest defence first');
  assert.deepEqual(contradictions(s, 'r'), []);
  assert.equal(analysisScreen(d, { turn: 'r', legal: 20 }).lines.every((l) => l.ev.kind === 'king'), true);
});

test('a proved win: 100 % in the bar, the proved line first, then the other lines with their own results', () => {
  const d = data([L('+a1', -600), L('+b2', MATE - 3), L('+c3', MATE - 7, { won: 4 })], { proof: { kind: 'win', n: 3, side: 'w', line: ['+d4', '+a5'] }, stopped: 'proof' });
  const s = analysisScreen(d, { turn: 'w', legal: 20 });
  assert.equal(s.red, 0);
  assert.deepEqual(texts(s), ['+d4 w King in 3', '+c3 w King in 4', '+b2 99 %'], 'a King that only the search has found is not called one');
  assert.deepEqual(contradictions(s, 'w'), []);
});

test('a refuted line is demoted at once: the bar, line 1 and the arrows are the next best move', () => {
  const lines = [L('+a1', 700), L('+b2', 40), L('+c3', 10)];
  const before = analysisScreen(data(lines), { turn: 'r', legal: 20 });
  assert.equal(before.red, 0.99);
  const d = data(lines, { refuted: [{ notation: '+a1', n: 4, was: 700, pv: ['+a1', '+a5'] }] });
  const s = analysisScreen(d, { turn: 'r', legal: 20 });
  assert.deepEqual(texts(s), ['+b2 59 %', '+c3 52 %', '+a1 w King in 4']);
  assert.equal(s.red, s.lines[0].ev.p, 'the bar is line 1');
  assert.ok(s.lines[2].ev.refuted);
  assert.deepEqual(s.arrows, ['+b2', '+c3'], 'no arrow for the refuted move');
  assert.equal(analysisBestMove(d), '+b2');
  assert.deepEqual(contradictions(s, 'r'), []);
  // the only line searched is refuted: nothing is claimed until another one is found
  const one = analysisScreen(data([lines[0]], { refuted: d.refuted, linesAsked: 1 }), { turn: 'r', wanted: 1, legal: 20 });
  assert.equal(one.red, null);
  assert.deepEqual(texts(one), ['+a1 w King in 4']);
});

test('the smoothing never holds a move that is proved to lose', () => {
  const h = (d, ...m) => m.map((move, i) => ({ depth: d - m.length + 1 + i, move, score: 0 }));
  const sm = new AnalysisSmoother(ANALYSIS_STABLE.desktop);
  sm.update(data([L('+a1', 60), L('+b2', 55)], { history: h(6, '+a1', '+a1') }));
  assert.equal(analysisBestMove(sm.shown), '+a1');
  const other = data([L('+b2', 65), L('+a1', 60)], { depth: 7, history: h(7, '+a1', '+b2') });
  assert.equal(analysisBestMove(sm.update(other)), '+a1', 'an ordinary change waits');
  const refuted = data([L('+b2', 65), L('+a1', -(MATE - 8), { lost: 4 })], { depth: 7, history: h(7, '+a1', '+b2'), refuted: [{ notation: '+a1', n: 4, was: 60, pv: ['+a1'] }] });
  assert.equal(sm.update(refuted), refuted, 'a refuted one does not');
});

test('stale answers are dropped: another search, or another position', () => {
  const run = { id: 7, posKey: 'P' };
  assert.equal(analysisAccept(run, { id: 7, data: { id: 7, posKey: 'P' } }), true);
  assert.equal(analysisAccept(run, { id: 6, data: { id: 6, posKey: 'P' } }), false);
  assert.equal(analysisAccept(run, { id: 7, data: { id: 7, posKey: 'Q' } }), false);
  assert.equal(analysisAccept(null, { id: 7 }), false);
  assert.equal(analysisScreen(data([L('+a1', 60)], { posKey: 'Q' }), { turn: 'r', posKey: 'P' }).red, null, 'and never drawn');
  const s = parsePosition('w,-,-,-,-/-,r,w,w,w/r,r,r,-,-/-,-,-,-,-/-,-,-,-,- r 12,12 0,0', { mode: 'basic' });
  const states = [s];
  for (const m of legalMoves(s).slice(0, 4)) states.push(applyMove(s, m));
  const r = stalenessCheck(states);
  assert.ok(r.answers > 5 && r.dropped > 0);
  assert.equal(r.shownWrong, 0);
});

test('the worker: every answer carries its search and its position', async () => {
  const got = [];
  const s = parsePosition('w,-,-,-,-/-,r,w,w,w/r,r,r,-,-/-,-,-,-,-/-,-,-,-,- r 12,12 0,0', { mode: 'basic' });
  handleAnalysis({ type: 'analyse', id: 41, posKey: analysisPositionKey(s), state: s, lines: 1, timeMs: 60, ttMax: 50000, proofNodes: 10000, proofTableMax: 50000 }, (m) => got.push(m));
  for (let i = 0; i < 100 && !got.some((m) => m.data.stopped); i++) await new Promise((r) => setTimeout(r, 10));
  handleAnalysis({ type: 'analysisStop', free: true }, () => {});
  assert.ok(got.length > 0);
  for (const m of got) assert.deepEqual([m.data.id, m.data.posKey], [41, analysisPositionKey(s)]);
});

// A position of a stored game (20261217-144457-r1-threat1/179, after 29 moves), White to move. Two plies deep the search
// likes 1a5-e5 best, with 90 % for White; the solver proves that Red then forces a King in 4.
const TRAP = 'rw,-,-,-,rwr/-,-,-,-,-/w,-,-,-,-/-,-,r,-,wrrw/wr,w,-,-,wrr w 7,8 0,0';
const nodeClock = (job) => () => (job.search.nodes + job.proof.nodes) / 400;

test('a real position: the estimate likes a move that allows a forced King; the proof demotes it on the whole screen', () => {
  const s = parsePosition(TRAP, { mode: 'basic' });
  const search = new AnalysisSearch(s, { lines: 3 });
  while (search.depth < 2) search.step(() => 0, 1, 2);
  assert.equal(search.lines[0].notation, '1a5-e5');
  assert.ok(analysisWinChance(search.estimateScore) > 0.85, 'the estimate alone');
  const job = new AnalysisJob(s, { lines: 3 });
  const now = nodeClock(job);
  let refuted = null;
  for (let i = 0; i < 400 && !job.stopped && !refuted; i++) {
    job.run(now, 50);
    const d = job.snapshot();
    const screen = analysisScreen(d, { turn: 'w', legal: 20 });
    assert.deepEqual(contradictions(screen, 'w'), [], `slice ${i}`);
    refuted = d.refuted.find((r) => r.notation === '1a5-e5') || null;
    if (refuted) {
      assert.notEqual(analysisBestMove(d), '1a5-e5');
      assert.ok(!screen.arrows.includes('1a5-e5'));
      assert.notEqual(screen.lines[0].pv[0], '1a5-e5');
    }
  }
  assert.equal(refuted && refuted.n, 4);
  let x = s;
  for (const m of refuted.pv) x = applyMove(x, m);
  assert.equal(x.result && x.result.winner, 'r', 'the refutation is a line to the King');
});

test('a proof is remembered: along its line, and for the move that led into it', () => {
  // three plies before a King: a forced King for the side to move
  const s = parsePosition('w,-,-,-,-/-,-,-,-,-/-,-,rrr,-,-/-,-,-,-,-/rrr,-,-,-,- r 6,10 0,0', { mode: 'basic' });
  const memory = new AnalysisMemory();
  const line = [{ notation: '+b1' }, { notation: '+a2' }, { notation: '+c1' }];
  memory.add(s, { kind: 'win', n: 3, side: 'r', line });
  const one = applyMove(s, '+b1');
  assert.deepEqual([memory.get(one).kind, memory.get(one).n, memory.get(one).side], ['loss', 2, 'r']);
  const two = applyMove(one, '+a2');
  assert.deepEqual([memory.get(two).kind, memory.get(two).n], ['win', 2]);
  assert.equal(memory.get(applyMove(s, '+b2')), null);
  // the kept result of the position before: the move is refuted there, and the position is searched again
  const c = new AnalysisCache();
  c.put('before', data([L('+a1', 60), L('+b2', 50)], { stopped: 'limit' }));
  assert.equal(c.isFinal('before', 3), true);
  c.refute('before', '+a1', 3, ['+a1', '+c3']);
  assert.equal(c.isFinal('before', 3), false);
  const kept = analysisScreen(c.get('before'), { turn: 'r', legal: 20 });
  assert.deepEqual(texts(kept), ['+b2 61 %', '+a1 w King in 3']);
});

// the newest result after 150 simulated milliseconds, without the smoothing (which would still show nothing)
const seen = (s) => analysisScreen(visit(s, new AnalysisMemory(), { ms: 150 }).data, { turn: s.turn, legal: legalMoves(s).length });

test('swapped colours give the mirror image, also after playing the best move', () => {
  for (const p of [TRAP, '-,rrw,-,-,rwr/w,-,-,-,-/r,w,-,r,-/-,w,-,-,-/-,-,r,-,w r 10,10 0,0']) {
    let a = parsePosition(p, { mode: 'basic' });
    let b = mirrorState(a);
    for (let step = 0; step < 2; step++) {
      const x = seen(a);
      const y = seen(b);
      const swap = (c) => (c === 'r' ? 'w' : 'r');
      assert.ok(x.lines.length > 0 && x.red !== null);
      assert.ok(Math.abs(x.red - (1 - y.red)) < 1e-12);
      assert.deepEqual(x.lines.map((l) => ({ ...l, ev: { ...l.ev, side: swap(l.ev.side) } })), y.lines);
      const m = legalMoves(a)[0];
      a = applyMove(a, m);
      b = applyMove(b, m);
    }
  }
});

test('what was analysed before does not change the numbers (no search table is carried from position to position)', () => {
  const s = parsePosition('-,rrw,-,-,rwr/w,-,-,-,-/r,w,-,r,-/-,w,-,-,-/-,-,r,-,w r 10,10 0,0', { mode: 'basic' });
  const next = applyMove(s, legalMoves(s)[0]);
  const memory = new AnalysisMemory();
  visit(s, memory, { ms: 300 });
  const strip = (v) => v.data.lines.map((l) => [l.notation, l.score]).concat([[v.data.depth, v.data.estimateScore]]);
  assert.deepEqual(strip(visit(next, memory, { ms: 150 })), strip(visit(next, new AnalysisMemory(), { ms: 150 })));
});

test('after playing a shown line, its evaluation is the first one of the new position, until the search is as deep', () => {
  const before = data([L('+a1', 60), L('+b2', 50)], { estimateScore: 40, elapsedMs: 2000 });
  const pct = (d, turn) => analysisScreen(d, { turn, legal: 20 }).red;
  for (const [move, score] of [['+a1', 40], ['+b2', 30]]) {
    const c = analysisCarry(before, move, { posKey: 'next' });
    assert.ok(Math.abs(pct(c, 'w') - analysisWinChance(score)) < 1e-9, move); // Red moved: the same chance for Red
    assert.equal(c.lines[0].notation, '+a5'); // the answer the line expected
  }
  assert.equal(analysisCarry(before, '+c3'), null); // not one of the lines
  const cache = new AnalysisCache();
  const carried = cache.put('next', analysisCarry(before, '+a1', { posKey: 'next' }));
  assert.equal(new AnalysisSmoother(ANALYSIS_STABLE.desktop).update(carried), carried, 'shown at once');
  const at = (depth, elapsedMs, o = {}) => cache.put('next', data([L('+d4', -200)], { depth, elapsedMs, ...o }));
  assert.equal(at(3, 100).carried, true);
  assert.equal(at(4, 900).carried, true);
  assert.equal(at(5, 1500).carried, undefined); // as deep as the line was after its first move
  const again = new AnalysisCache();
  again.put('next', carried);
  assert.equal(again.put('next', data([], { depth: 1, elapsedMs: 50, proof: { kind: 'win', n: 1, side: 'w', line: [{ notation: '+a5' }] } })).carried, undefined, 'a proof replaces it at once');
});

test('dropping a refuted line does not mix depths: the lines left keep their scores, a repeated depth starts clean', () => {
  const s = parsePosition('wrwr,-,-,-,r/wwr,r,-,r,r/-,-,-,-,w/rr,-,w,w,-/-,rww,-,-,- w 6,7 0,0', { mode: 'basic' });
  const upTo = (a, d) => {
    while (!a.done && a.depth < d) a.step(() => 0, 1, d);
    return a;
  };
  const partly = (a) => {
    // stopped in the middle of the next depth, as a time slice does
    let calls = 0;
    a.step(() => calls++, 12);
    return a;
  };
  // three lines: nothing is searched again, line 2 moves up with its own score
  const three = partly(upTo(new AnalysisSearch(s, { lines: 3 }), 4));
  assert.equal(three.depth, 4);
  const [bad, next] = three.lines;
  three.refute(bad.code, 3);
  assert.deepEqual([three.lines[0].notation, three.lines[0].score, three.lines[2].lost], [next.notation, next.score, 3]);
  // one line: the depth is repeated, and gives what a search that never saw the next depth gives
  const one = partly(upTo(new AnalysisSearch(s, { lines: 1 }), 4));
  const clean = upTo(new AnalysisSearch(s, { lines: 1 }), 3);
  assert.equal(one.depth, 4);
  const code = one.lines[0].code;
  one.refute(code, 3);
  clean.refute(code, 3);
  upTo(clean, 4);
  while (one.repeat) one.step(() => 0, 1, 4);
  assert.deepEqual([one.depth, one.lines[0].notation, one.lines[0].score], [4, clean.lines[0].notation, clean.lines[0].score]);
});
