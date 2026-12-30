// Analysis board, stage 2: the engine analysis (src/analysis-engine.js), its messages in the bot's worker, the saved
// engine settings, and the check that the playing levels still choose exactly as before (src/bot.js was touched).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { newGame, applyMove, legalMoves, parsePosition, formatMove } from '../src/engine.js';
import { chooseMove, createTable, createRng, MATE_NEAR } from '../src/bot.js';
import { AnalysisSearch, AnalysisProof, AnalysisJob, AnalysisCache, analysisWinChance, analysisKingDistance, ANALYSIS_LIMITS, ANALYSIS_LOGISTIC_K } from '../src/analysis-engine.js';
import { handleAnalysis } from '../src/bot-worker.js';
import { puzzleState } from '../src/puzzles.js';
import { analysisSettings } from '../src/storage.js';

const fakeNow = () => {
  let t = 0;
  return () => t++;
};
const searchTo = (state, depth, lines = 3) => {
  const s = new AnalysisSearch(state, { lines });
  while (!s.done && s.depth < depth) s.step(() => 0, Infinity, depth);
  return s;
};
// the first shipped set (300 puzzles), so the samples below stay the same size however many puzzles are shipped
const FIRST = new Set(JSON.parse(fs.readFileSync(new URL('./fixtures/puzzle-ids-2026-12-18.json', import.meta.url), 'utf8')).ids);
const puzzles = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8')).puzzles.filter((p) => FIRST.has(p.id));

/** Positions from random play (both modes), not finished. */
function randomPositions(count, seed, mode = 'basic') {
  const rand = createRng(seed);
  const out = [];
  while (out.length < count) {
    let s = newGame({ mode, winPoints: 6 });
    const plies = 4 + Math.floor(rand() * 30);
    for (let i = 0; i < plies && !s.result; i++) {
      const ms = legalMoves(s);
      if (!ms.length) break;
      s = applyMove(s, ms[Math.floor(rand() * ms.length)]);
    }
    if (!s.result && legalMoves(s).length) out.push(s);
  }
  return out;
}

test('the playing levels choose exactly what they chose before the analysis board (same seed, same moves)', () => {
  // test/fixtures/bot-levels-2026-12.json was written by scripts/make-bot-level-fixture.mjs before src/bot.js changed
  const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/bot-levels-2026-12.json', import.meta.url), 'utf8'));
  assert.ok(golden.positions.length >= 40);
  for (const g of golden.positions) {
    const s = parsePosition(g.position, { mode: g.mode, winPoints: 6 });
    const r = chooseMove(s, { level: g.level, seed: g.seed, now: fakeNow(), budgetMs: g.budgetMs ?? undefined });
    assert.deepEqual(r.move, g.move, `${g.level} ${g.position}`);
    assert.equal(r.score, g.score, `${g.level} ${g.position}`);
    assert.equal(r.depth, g.depth, `${g.level} ${g.position}`);
    assert.equal(r.nodes, g.nodes, `${g.level} ${g.position}`);
    assert.equal(r.reason, g.reason);
  }
  for (const g of golden.games) {
    let s = newGame({ mode: g.mode, winPoints: 6 });
    const tables = { r: createTable(), w: createTable() };
    g.moves.forEach((want, k) => {
      const level = s.turn === 'r' ? g.red : g.white;
      const r = chooseMove(s, { level, seed: 1000 + k, now: fakeNow(), table: tables[s.turn], budgetMs: level === 'hard' ? g.hardMs : undefined });
      assert.deepEqual(r.move, want, `${g.red}-${g.white} move ${k + 1}`);
      s = applyMove(s, r.move);
    });
  }
});

test('every move of every line is legal in sequence, in both modes', () => {
  for (const mode of ['basic', 'sixth']) {
    for (const st of randomPositions(12, mode === 'basic' ? 11 : 12, mode)) {
      const s = searchTo(st, 4);
      assert.ok(s.lines.length >= 1);
      for (const line of s.lines) {
        assert.ok(line.pv.length >= 1 && line.pv.length <= ANALYSIS_LIMITS.pvMoves);
        assert.equal(line.pv[0].notation, line.notation);
        let x = st;
        for (const m of line.pv) {
          assert.ok(!x.result, 'no move after the end of the game');
          const legal = legalMoves(x).map((mv) => formatMove(x, mv));
          assert.ok(legal.includes(m.notation), `${m.notation} legal`);
          x = applyMove(x, m.notation);
        }
      }
    }
  }
});

test('multi-line: distinct moves, best first, and the best line scores as the single-line search does', () => {
  for (const st of randomPositions(10, 21)) {
    const multi = searchTo(st, 3, 3);
    const codes = multi.lines.map((l) => l.code);
    assert.equal(new Set(codes).size, codes.length, 'distinct moves');
    assert.equal(multi.lines.length, Math.min(3, legalMoves(st).length));
    for (let i = 1; i < multi.lines.length; i++) assert.ok(multi.lines[i - 1].score >= multi.lines[i].score);
    const single = searchTo(st, 3, 1);
    assert.equal(single.lines.length, 1);
    assert.equal(multi.lines[0].score, single.lines[0].score, 'same best score');
  }
});

test('shipped puzzles: the engine plays the stored solution and the proof finds the right "King in N"', () => {
  const wins = puzzles.filter((p) => p.type === 'win' && p.n <= 3).filter((p, i) => i % 12 === 0);
  assert.ok(wins.length >= 8);
  for (const p of wins) {
    const st = puzzleState(p);
    const s = searchTo(st, 2 * p.n - 1, 1);
    assert.equal(s.lines[0].notation, p.line[0], `${p.id}: best move`);
    assert.ok(s.lines[0].score > MATE_NEAR, `${p.id}: the search sees the King`);
    assert.equal(analysisKingDistance(s.lines[0].score), p.n, `${p.id}: King in ${p.n}`);
    const proof = new AnalysisProof(st);
    while (!proof.done) proof.step(100000);
    assert.deepEqual([proof.result.kind, proof.result.n, proof.result.side], ['win', p.n, p.side], p.id);
    assert.equal(proof.result.line[0].notation, p.line[0]);
    assert.equal(proof.result.line.length, 2 * p.n - 1, 'the proved line to the King');
    let x = st;
    for (const m of proof.result.line) x = applyMove(x, m.notation);
    assert.deepEqual(x.result && x.result.winner, p.side, 'the line ends with the King');
  }
  const defends = puzzles.filter((p) => p.type === 'defend' && p.m <= 4).filter((p, i) => i % 6 === 0).slice(0, 6);
  assert.ok(defends.length >= 4);
  for (const p of defends) {
    const s = searchTo(puzzleState(p), p.m + 1, 2);
    assert.equal(s.lines[0].notation, p.line[0], `${p.id}: the only saving move is best`);
    assert.ok(s.lines[0].score > -MATE_NEAR);
    assert.ok(s.lines[1].score < -MATE_NEAR, `${p.id}: the next best move loses to a King`);
  }
});

test('proof: "every move allows a forced King" for a lost position; nothing claimed when nothing is proved', () => {
  // a defend puzzle after a wrong move: the opponent forces a King; seen from the opponent's side that is a win
  const p = puzzles.find((x) => x.type === 'defend' && x.m === 2);
  const st = puzzleState(p);
  const wrong = legalMoves(st).map((m) => formatMove(st, m)).find((n) => n !== p.line[0] && !n.endsWith('#'));
  const after = applyMove(st, wrong);
  const win = new AnalysisProof(after);
  while (!win.done) win.step(100000);
  assert.equal(win.result.kind, 'win');
  assert.equal(win.result.side, after.turn);
  // a position where the side to move loses whatever it does: one King move for the opponent it cannot stop
  const lost = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/rrr,www,-,-,- w 0,0', { mode: 'basic' });
  const lp = new AnalysisProof(lost);
  while (!lp.done) lp.step(100000);
  if (lp.result) {
    assert.equal(lp.result.kind === 'loss' ? lp.result.side : 'w', lp.result.kind === 'loss' ? 'r' : 'w');
  }
  // the opening position: nothing is proved within the cap and budget, and nothing is claimed
  const open = new AnalysisProof(newGame({}), { maxN: 2, maxNodes: 200000 });
  while (!open.done) open.step(50000);
  assert.equal(open.result, null);
  assert.ok(['cap', 'budget'].includes(open.reason));
  // Marathon: never proved
  const m = new AnalysisProof(newGame({ mode: 'sixth' }));
  assert.equal(m.done, true);
  assert.equal(m.result, null);
});

test('a position with no legal move: no lines, no proof, no crash', () => {
  const stuck = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,r,-,-/-,-,-,-,-/-,-,-,-,- w 0,0', { mode: 'basic' });
  const job = new AnalysisJob(stuck, { lines: 3, timeMs: 1000 });
  const now = fakeNow();
  for (let i = 0; i < 5 && !job.stopped; i++) job.run(now, 50);
  const snap = job.snapshot();
  assert.equal(snap.noMoves, true);
  assert.deepEqual(snap.lines, []);
  assert.equal(snap.proof, null);
  assert.ok(snap.stopped);
});

test('the estimate uses the mean of the best scores of the last two depths (odd and even depths), not a forced King', () => {
  let checked = 0;
  for (const st of randomPositions(8, 33)) {
    const s = new AnalysisSearch(st, { lines: 1 });
    s.step(() => 0, Infinity, 1);
    assert.equal(s.estimateScore, s.lines[0].score, 'one depth only: its own score');
    const scores = [s.lines[0].score];
    while (!s.done && s.depth < 4) {
      s.step(() => 0, Infinity, s.depth + 1);
      scores.push(s.lines[0].score);
      const [a, b] = scores.slice(-2);
      if (Math.abs(a) > MATE_NEAR || Math.abs(b) > MATE_NEAR) assert.equal(s.estimateScore, b);
      else {
        assert.equal(s.estimateScore, (a + b) / 2);
        checked++;
      }
    }
  }
  assert.ok(checked >= 10);
});

test('winning chance: monotonic, antisymmetric, never certain from the estimate', () => {
  assert.ok(ANALYSIS_LOGISTIC_K > 0);
  let prev = -1;
  for (let s = -3000; s <= 3000; s += 7) {
    const p = analysisWinChance(s);
    assert.ok(p >= prev, `monotonic at ${s}`);
    prev = p;
    assert.ok(Math.abs(analysisWinChance(-s) - (1 - p)) < 1e-12, `antisymmetric at ${s}`);
    assert.ok(p >= 0.01 && p <= 0.99);
  }
  assert.equal(analysisWinChance(0), 0.5);
  assert.equal(analysisWinChance(999999), 0.99);
  assert.equal(analysisWinChance(-999995), 0.01);
  assert.equal(analysisKingDistance(999999), 1);
  assert.equal(analysisKingDistance(999995), 3);
  assert.equal(analysisKingDistance(-999996), -2);
  assert.equal(analysisKingDistance(120), 0);
});

test('the job stops at its time limit (searching time only) and reports its speed', () => {
  const st = randomPositions(1, 5)[0];
  const job = new AnalysisJob(st, { lines: 2, timeMs: 100 });
  let t = 0;
  const now = () => (t += 0.25); // a fake clock: a quarter millisecond per reading
  let slices = 0;
  while (!job.stopped && slices < 10000) {
    job.run(now, 50);
    slices++;
  }
  const snap = job.snapshot();
  assert.ok(['limit', 'done', 'proof'].includes(snap.stopped));
  if (snap.stopped === 'limit') assert.ok(snap.elapsedMs >= 100 && snap.elapsedMs < 200);
  assert.ok(snap.depth >= 1 && snap.nodes > 0 && snap.nps > 0);
  assert.equal(job.run(now, 50), false, 'a stopped job does nothing');
});

test('worker messages: analyse reports, a new position replaces the old one, stop ends the reports', async () => {
  const got = [];
  const post = (m) => got.push(m);
  const st = randomPositions(2, 9);
  handleAnalysis({ type: 'analyse', id: 1, state: st[0], lines: 2, timeMs: 5000, ttMax: 50000, proofNodes: 100000, proofTableMax: 50000 }, post);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(got.some((m) => m.type === 'analysis' && m.id === 1 && m.data.depth >= 1));
  handleAnalysis({ type: 'analyse', id: 2, state: st[1], lines: 1, timeMs: 5000, ttMax: 50000, proofNodes: 100000, proofTableMax: 50000 }, post);
  const n1 = got.filter((m) => m.id === 1).length;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.filter((m) => m.id === 1).length, n1, 'nothing more for the old position');
  assert.ok(got.some((m) => m.id === 2));
  // the opening position (nothing ends its analysis soon): pause and resume
  handleAnalysis({ type: 'analyse', id: 3, state: newGame({}), lines: 3, timeMs: 5000, ttMax: 50000, proofNodes: 100000, proofTableMax: 50000 }, post);
  await new Promise((r) => setTimeout(r, 150));
  handleAnalysis({ type: 'analysisPause' }, post);
  await new Promise((r) => setTimeout(r, 120));
  const paused = got.length;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.length, paused, 'paused: no reports');
  handleAnalysis({ type: 'analysisResume' }, post);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(got.length > paused, 'resumed');
  assert.equal(handleAnalysis({ type: 'analysisStop', free: true }, post), true);
  const stopped = got.length;
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(got.length, stopped, 'stopped: no more reports');
  assert.equal(handleAnalysis({ type: 'think' }, post), false, 'other messages are left to the bot');
});

test('cache: a position keeps its deepest analysis; proved and finished ones count as final', () => {
  const c = new AnalysisCache(3);
  const snap = (depth, extra = {}) => ({ depth, lines: [{}, {}], proof: null, stopped: null, linesAsked: 2, ...extra });
  assert.equal(c.put('a', snap(5)).depth, 5);
  assert.equal(c.put('a', snap(2)).depth, 5, 'a shallower result does not replace a deeper one');
  assert.equal(c.put('a', snap(6)).depth, 6);
  assert.equal(c.isFinal('a', 2), false);
  c.put('a', snap(6, { stopped: 'limit' }));
  assert.equal(c.isFinal('a', 2), true);
  assert.equal(c.isFinal('a', 3), false, 'more lines asked for: not final');
  c.put('b', snap(1, { proof: { kind: 'win', n: 2 } }));
  assert.equal(c.isFinal('b', 2), true);
  assert.equal(c.isFinal('b', 3), false, 'a proved win too: a third line needs a search');
  c.put('c', snap(1));
  c.put('d', snap(1));
  assert.equal(c.get('a'), null, 'the oldest goes above the size');
  assert.ok(c.get('d'));
});

test('engine settings: on with three lines on a desktop, off with one line on a touch device, remembered once changed', () => {
  assert.deepEqual(analysisSettings(null, { touch: false }), { engine: true, lines: 3, arrows: true });
  assert.deepEqual(analysisSettings({}, { touch: true }), { engine: false, lines: 1, arrows: true });
  assert.deepEqual(analysisSettings({ analysis: { engine: true, lines: 2, arrows: false } }, { touch: true }), { engine: true, lines: 2, arrows: false });
  assert.deepEqual(analysisSettings({ analysis: { engine: 'yes', lines: 7 } }, { touch: false }), { engine: true, lines: 3, arrows: true });
  assert.deepEqual(analysisSettings({ analysis: { engine: false, lines: null } }, { touch: false }), { engine: false, lines: 3, arrows: true });
});

// ---- A table kept from position to position (tester report, December 2026; ANALYSIS.md, "Tempo fights") ----
test('a tempo fight: a kept table made two depths return one stored score; the board starts every position with an empty one', () => {
  // puzzle 0b36af71f7 after 1b4-d3 +b3 2d3-b3 2d3-b4 (White to move): about -100 at even depths, +100 at odd ones
  const p = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8')).puzzles.find((x) => x.id === '0b36af71f7');
  let s = newGame({ ...p.config, mode: 'basic' });
  const states = [];
  for (const m of `${p.moves} 1b4-d3 +b3 2d3-b3 2d3-b4`.split(' ')) states.push((s = applyMove(s, m)));
  const search = (st, depth, o) => {
    const a = new AnalysisSearch(st, { lines: 1, ...o });
    while (!a.done && a.depth < depth) a.step(() => 0, Infinity, a.depth + 1);
    return a;
  };
  const last = states[states.length - 1];
  const fresh = search(last, 4, {});
  const depths = (a) => a.history.map((h) => h.score);
  assert.ok(Math.abs(depths(fresh)[3] - depths(fresh)[2]) > 40, `${depths(fresh)}: the zig-zag`);
  // the position before, one table for both, as the board did until December 2026
  const table = new Map();
  search(states[states.length - 2], 6, { table });
  const old = search(last, 4, { table });
  assert.equal(depths(old)[3], depths(old)[2], 'the same stored score for both depths (what the tester saw)');
  const job = new AnalysisJob(last, { lines: 1, table });
  while (job.search.depth < 4) job.search.step(() => 0, Infinity, job.search.depth + 1);
  assert.deepEqual(depths(job.search), depths(fresh), 'the board: as with a fresh table');
});
