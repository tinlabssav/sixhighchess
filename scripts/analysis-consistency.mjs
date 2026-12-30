// Consistency harness for the analysis board (ANALYSIS.md, "Consistency harness"). Not part of npm test.
//   npm run analysis:consistency [-- --positions 360 --depth 5 --ui-ms 3000 --threads 4 --out result.json --label after
//                                   --parts fixed,mirror,page --reuse earlier.json (measure some parts, take the others from a file)
//                                   --compare docs/calibration/analysis-consistency-before.json --doc docs/analysis-consistency.md]
// It runs the page's own code (AnalysisJob, AnalysisCache, AnalysisSmoother, analysisScreen) on positions of the stored
// self-play games (data/selfplay, each game checked by replaying it) and measures:
//   a) the evaluation before and after playing the best move, at fixed depths and as the page would show it;
//   b) whether bar, label and lines agree with each other and with proofs (checked by the independent reference solver);
//   c) that no result of an earlier position is shown when stepping quickly;
//   d) that a position with the colours swapped gives the mirror image.
// The page's time is simulated by a clock that counts searched positions, so a run gives the same result when repeated.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { legalMoves, applyMove, serializePosition, searchApply, searchMoves } from '../src/engine.js';
import { MATE_NEAR, evaluate, defaultWeights } from '../src/bot.js';
import { Solver, SolverError, solverKingSign } from '../src/solver.js';
import * as E from '../src/analysis-engine.js';
import * as D from '../src/analysis-display.js';
import { analysisPositionKey } from '../src/analysis-tree.js';
import { readStore, storeFiles, verifyStoredGame } from './game-store.mjs';
import { ReferenceSolver, ReferenceStuck, ReferenceBudget } from './puzzle-reference.mjs';
import { isMain } from './is-main.mjs';

const { AnalysisSmoother, ANALYSIS_STABLE, analysisScreen } = D;
const { AnalysisSearch, AnalysisJob, AnalysisCache, analysisWinChance, ANALYSIS_LIMITS } = E;
export const JUMP_POINTS = 15; // a jump: more than this many percentage points
/** Searched positions per millisecond of the simulated clock (measured in Node 22 on the development machine). */
const SEARCH_RATE = 450;
const PROOF_RATE = 420;
const phaseOf = (s) => ((h) => (h >= 24 ? 'opening' : h >= 15 ? 'middlegame' : 'endgame'))(s.reserve.r + s.reserve.w);
const other = (c) => (c === 'r' ? 'w' : 'r');

// ---------------------------------------------------------------------------------------------- the positions

/** A fixed sample: one position per game; phases and colours in turn, and every fourth close to the end of its game. */
export function samplePositions(count) {
  const h = (x) => crypto.createHash('sha256').update(x).digest('hex');
  const games = storeFiles().flatMap((f) => readStore(f)).filter((g) => g.mode === 'basic' && g.reason === 'king' && g.plies >= 14);
  games.sort((a, b) => (h(a.id) < h(b.id) ? -1 : 1));
  const wants = [];
  for (const phase of ['opening', 'middlegame', 'endgame', 'end']) for (const turn of ['r', 'w']) wants.push({ phase, turn });
  const out = [];
  const seen = new Set();
  for (const g of games) {
    if (out.length >= count) break;
    const w = wants[out.length % wants.length];
    const states = verifyStoredGame(g);
    const ok = states.map((s, i) => i).filter((i) => {
      const s = states[i];
      if (i < 4 || s.result || s.turn !== w.turn || legalMoves(s).length < 2) return false;
      return w.phase === 'end' ? i >= states.length - 7 && i <= states.length - 3 : phaseOf(s) === w.phase && i < states.length - 7;
    });
    if (!ok.length) continue;
    const ply = ok[parseInt(h(`${g.id}#`).slice(0, 8), 16) % ok.length];
    const key = analysisPositionKey(states[ply]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: `${g.id}@${ply}`, group: w.phase, state: states[ply] });
  }
  return out;
}

/** The same position with the colours swapped (history and Ko included). */
export function mirrorState(s) {
  const c = (x) => x.replace(/[rw]/g, (y) => other(y));
  const seen = {};
  for (const k in s.seen) seen[c(k)] = s.seen[k];
  return {
    ...s, cells: s.cells.map(c), turn: other(s.turn), prevKey: s.prevKey ? c(s.prevKey) : s.prevKey, seen,
    reserve: { r: s.reserve.w, w: s.reserve.r }, score: { r: s.score.w, w: s.score.r },
    config: { ...s.config, firstPlayer: other(s.config.firstPlayer) },
  };
}

// ---------------------------------------------------------------------------------------------- the page, simulated

const facts = (state) => {
  const moves = legalMoves(state);
  const kingMoves = [];
  for (const m of moves) {
    const n = applyMove(state, m);
    if (n.result && n.result.reason === 'king' && n.result.winner === state.turn) kingMoves.push(n.last.notation);
  }
  return { turn: state.turn, legal: moves.length, kingMoves };
};

const newMemory = () => (E.AnalysisMemory ? new E.AnalysisMemory() : { table: new Map() });

/** One visit of a position on a desktop: the job, cache, smoother and screen of the page, for `ms` of searching. */
export function visit(state, memory, { ms, lines = 3, before = null, onScreen = () => {} }) {
  const lim = ANALYSIS_LIMITS.desktop;
  const job = new AnalysisJob(state, { ...lim, lines, table: memory.table, memory });
  const now = () => job.search.nodes / SEARCH_RATE + (job.proof.nodes + (job.lineProof ? job.lineProof.nodes : 0)) / PROOF_RATE;
  const cache = new AnalysisCache();
  const smoother = new AnalysisSmoother(ANALYSIS_STABLE.desktop);
  const f = facts(state);
  let screen = analysisScreen(null, { ...f, wanted: lines, running: true });
  let first = null;
  let data = null;
  let reported = 0;
  let shown = null;
  if (before && D.analysisCarry && !state.result) {
    // the page starts with what the line just played already said about this position
    const carried = D.analysisCarry(before.shown, before.move);
    if (carried) {
      shown = smoother.update(cache.put('p', carried));
      screen = analysisScreen(shown, { ...f, wanted: lines, running: true });
      first = { red: screen.red, depth: shown.depth, ms: 0 };
      onScreen(screen, shown);
    }
  }
  while (!job.stopped && job.elapsed < ms) {
    // the worker reports at every change, and every 0.4 s for the speed shown (src/bot-worker.js)
    if (!job.run(now, 50) && job.elapsed - reported < 400) continue;
    reported = job.elapsed;
    data = cache.put('p', { ...job.snapshot(), linesAsked: lines });
    shown = smoother.update(data);
    screen = analysisScreen(shown, { ...f, wanted: lines, running: true });
    if (screen.red !== null && !first) first = { red: screen.red, depth: shown.depth, ms: Math.round(job.elapsed) };
    onScreen(screen, shown);
  }
  // the simulated visit ends: what is on the screen now (after a longer visit than the smoother's longest wait)
  return { screen, first, data, shown, depth: data ? data.depth : 0, stopped: job.stopped, ms: Math.round(job.elapsed) };
}

/** Contradictions inside one screen: bar, label and lines (list of codes, empty when they agree). */
export function contradictions(screen, turn) {
  const out = [];
  // only a proof is certain, and only a proof may say "King in n" (a refuted line has its own proof)
  const certain = screen.red === 0 || screen.red === 1;
  if (certain && !screen.label) out.push('certain-unproved');
  if (screen.red !== null && !certain && (screen.red < 0.01 - 1e-9 || screen.red > 0.99 + 1e-9)) out.push('estimate-cap');
  if (!screen.label && screen.lines.some((l) => l.ev.kind === 'king' && !l.ev.refuted)) out.push('king-unproved');
  if (screen.label && screen.lines.length && screen.lines[0].ev.n !== screen.label.n) out.push('label-line1-n');
  const redOf = (ev) => (ev.kind === 'king' ? (ev.side === 'r' ? 1 : 0) : ev.side === 'r' ? ev.p : 1 - ev.p);
  const better = (x, y) => (turn === 'r' ? redOf(x) - redOf(y) : redOf(y) - redOf(x)) > 0.011; // for the side to move
  if (screen.label) {
    const win = screen.label.side === 'r' ? 1 : 0;
    if (screen.red !== win) out.push('label-bar');
    screen.lines.forEach((l, i) => {
      if (l.ev.kind === 'king' && l.ev.side === screen.label.side) return;
      if (i === 0) out.push('label-line1');
      // beside a forced King for the side to move the other lines may be anything; when every move loses, none may
      if (screen.label.kind === 'win' && i > 0) return;
      if (l.ev.kind === 'king') out.push('label-line-king');
      else out.push('label-line-pct', ...(Math.abs(redOf(l.ev) - win) > 0.5 ? ['label-line-pct-other-side'] : []));
    });
  } else if (screen.lines.length && screen.red !== null && Math.abs(redOf(screen.lines[0].ev) - screen.red) > 0.011) out.push('bar-line1');
  if (screen.lines.some((l, i) => i > 0 && better(l.ev, screen.lines[i - 1].ev))) out.push('order');
  if (new Set(screen.lines.map((l) => l.pv[0])).size !== screen.lines.length) out.push('duplicate');
  return out;
}

// ---------------------------------------------------------------------------------------------- one position

const bounded = (f) => {
  try {
    return f();
  } catch (e) {
    if (e instanceof SolverError || e instanceof ReferenceStuck || e instanceof ReferenceBudget) return null;
    throw e;
  }
};

/** Truth about a line's first move, by the solver: {refuted: n} | {wins: n} | {} (nothing within the budget). */
function lineTruth(state, code, maxNodes) {
  const s = new Solver({ history: 'strict', maxNodes });
  const root = s.root(state);
  if (solverKingSign(root, code) > 0) return { wins: 1 };
  const c = s.child(root, code);
  if (c.result) return {};
  for (let n = 1; n <= ANALYSIS_LIMITS.proofMaxN; n++) {
    const opp = bounded(() => s.attackerWins(c, n));
    if (opp === null) return {};
    if (opp) return { refuted: n };
    const me = n < ANALYSIS_LIMITS.proofMaxN ? bounded(() => s.defenderLoses(c, n, state.turn)) : false;
    if (me === null) return {};
    if (me) return { wins: n + 1 };
  }
  return {};
}

const est = (search) => {
  const t0 = search.estimateScore;
  return { score: t0, p: analysisWinChance(t0), raw: search.lines[0].score };
};

/** Does the position at the end of the table's line have a King threat against the side to move (threat1 / threat2)? */
function leafThreat(state, search) {
  let n = search.root;
  for (const p of search.lines[0].pv.slice(0, search.depth)) n = searchApply(n, p.code);
  if (n.result) return 0;
  const w = defaultWeights('basic');
  const a = evaluate(n, 0, w);
  return Math.abs(a) > MATE_NEAR ? 0 : evaluate(n, 0, { ...w, threat1: 0, threat2: 0 }) - a;
}

export function fixedDepth(state, d, options) {
  const never = [() => 0, 1];
  const a = new AnalysisSearch(state, { lines: 3, ...options });
  const t0 = performance.now();
  a.step(...never, d); // finishes iterations until depth d
  while (!a.done && a.depth < d) a.step(...never, d);
  const ms = performance.now() - t0;
  const best = a.lines[0];
  const child = applyMove(state, best.notation);
  const out = { depth: a.depth, best: best.notation, s0: est(a), ms: Math.round(ms), nodes: a.nodes, history: a.history.map((h) => [h.depth, h.move, Math.round(h.score)]) };
  if (child.result) return { ...out, ended: true };
  if (!legalMoves(child).length) return { ...out, ended: true };
  const run = (st, depth, o = {}) => {
    const s = new AnalysisSearch(st, { lines: 1, ...options, ...o });
    while (!s.done && s.depth < depth) s.step(...never, depth);
    return s;
  };
  const c1 = run(child, Math.max(1, a.depth - 1));
  const c0 = run(child, a.depth);
  const jump = (c) => {
    const e = est(c);
    return { score: -e.score, raw: -e.raw, points: Math.round(-e.score - out.s0.score), pct: (1 - e.p - out.s0.p) * 100 };
  };
  out.same = jump(c0);
  out.less = jump(c1);
  // the same number of plies seen from both positions: the scores must be equal, or the table or the history changed one
  // (only when neither search stopped early at a forced King)
  if (c1.depth === a.depth - 1) out.rawDiff = Math.round(-c1.lines[0].score - best.score);
  if (Math.abs(out.rawDiff) > 0) {
    const bare = { ...child, prevKey: null, seen: { [Object.keys(child.seen).pop()]: 1 } };
    out.rawDiffNoHistory = Math.round(-run(bare, c1.depth).lines[0].score - best.score);
  }
  const lead = (x) => Math.abs(x) > 0;
  out.threat = { parent: lead(leafThreat(state, a)), child: lead(leafThreat(child, c0)) };
  if (Math.abs(out.same.pct) > JUMP_POINTS) {
    const mate = (x) => Math.abs(x) > MATE_NEAR;
    const h = a.history;
    if (mate(out.same.score) !== mate(out.s0.score)) out.cause = 'king';
    else if (out.threat.parent || out.threat.child) out.cause = 'threat';
    else if (h.length > 1 && h[h.length - 1].move !== h[h.length - 2].move) out.cause = 'best-changed';
    else out.cause = 'depth';
  }
  return out;
}

/** The colours swapped, `d` ms of the simulated clock on the position and after its best move. */
function mirrorCheck(state, d) {
  const swap = (sc) => ({
    red: sc.red === null ? null : 1 - sc.red,
    label: sc.label && { ...sc.label, side: other(sc.label.side) },
    lines: sc.lines.map((l) => ({ pv: l.pv, ev: { ...l.ev, side: other(l.ev.side) } })),
    ...(sc.arrows ? { arrows: sc.arrows } : {}),
    max: sc.max,
    volatile: sc.volatile,
  });
  const norm = (sc) => JSON.stringify(sc, (k, v) => (typeof v === 'number' ? Math.round(v * 1e9) / 1e9 : v));
  // the newest result, not the settled one: after such a short time nothing would be on the screen yet
  const at = (s) => analysisScreen(visit(s, newMemory(), { ms: d }).data, { ...facts(s), wanted: 3 });
  const a = at(state);
  const b = at(mirrorState(state));
  let ok = norm(swap(a)) === norm(b);
  if (ok && a.lines.length && a.red !== null) {
    const c = applyMove(state, a.lines[0].pv[0]);
    if (!c.result && legalMoves(c).length) ok = norm(swap(at(c))) === norm(at(applyMove(mirrorState(state), a.lines[0].pv[0])));
  }
  return ok;
}

export function checkPosition({ id, group, state }, o) {
  const r = { id, group, turn: state.turn, phase: phaseOf(state), position: serializePosition(state) };
  if (o.parts.includes('fixed')) r.fixed = fixedDepth(state, o.depth, o.search || {});
  if (o.parts.includes('mirror')) r.mirror = mirrorCheck(state, 300);
  if (!o.parts.includes('page')) return r;

  // as the page: 3 s on the position, then the best line's first move, then 3 s there
  const memory = newMemory();
  const found = new Set();
  const look = (turn, where) => (screen) => contradictions(screen, turn).forEach((c) => found.add(`${where}:${c}`));
  const a = visit(state, memory, { ms: o.uiMs, onScreen: look(state.turn, 'a') });
  r.ui = { red: a.screen.red, label: a.screen.label, depth: a.depth, ms: a.ms, lines: a.screen.lines.map((l) => ({ m: l.pv[0], ev: l.ev })) };
  const moves = new Map();
  const root = new Solver().root(state);
  for (const c of searchMoves(root)) moves.set(E.analysisNotation(root, c), c);

  // proofs and claims, checked by the solver and by the independent reference solver
  r.truth = a.screen.lines.map((l) => lineTruth(state, moves.get(l.pv[0]), o.truthNodes));
  if (a.screen.label) {
    const { kind, n } = a.screen.label;
    const ref = new ReferenceSolver({ maxNodes: o.refNodes });
    const claim = kind === 'win' ? bounded(() => ref.wins(state, n)) : bounded(() => legalMoves(state).every((m) => {
      const c = applyMove(state, m);
      return c.result ? c.result.winner === other(state.turn) : ref.wins(c, n);
    }));
    const line = a.data.lines[0];
    const red = analysisWinChance(a.data.estimateScore === null ? line.score : a.data.estimateScore);
    r.proof = { kind, n, reference: claim, estimateForLoser: line ? (kind === 'win' ? 1 - red : red) : null };
  }
  if (a.screen.lines.length && a.screen.red !== null) {
    const next = applyMove(state, a.screen.lines[0].pv[0]);
    if (!next.result && legalMoves(next).length) {
      const b = visit(next, memory, { ms: o.uiMs, before: { shown: a.shown, move: a.screen.lines[0].pv[0] }, onScreen: look(next.turn, 'b') });
      const mover = (red) => (red === null ? null : (state.turn === 'r' ? red : 1 - red) * 100);
      r.play = {
        move: a.screen.lines[0].pv[0], p0: mover(a.screen.red), first: b.first && mover(b.first.red), firstDepth: b.first && b.first.depth, firstMs: b.first && b.first.ms,
        last: mover(b.screen.red), depth0: a.depth, depth1: b.depth, label: b.screen.label,
      };
    }
  }
  r.contradictions = [...found];
  return r;
}

// ---------------------------------------------------------------------------------------------- quick stepping

/**
 * Steps through a game faster than the engine answers, with the page's rule for accepting answers, and with answers
 * delivered late and out of order. Returns {answers, dropped, shownWrong}.
 */
export function stalenessCheck(states, seed = 1) {
  const cache = new AnalysisCache();
  let run = null;
  let seq = 0;
  const mail = [];
  let answers = 0;
  let dropped = 0;
  let shownWrong = 0;
  let x = seed;
  const rnd = (n) => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 8) % n;
  const accept = E.analysisAccept || ((r, msg) => Boolean(r && msg.id === r.id));
  for (let i = 0; i < 3 * states.length; i++) {
    const state = states[rnd(states.length)];
    const posKey = analysisPositionKey(state);
    run = { id: ++seq, posKey, lines: 3 };
    const job = new AnalysisJob(state, { ...ANALYSIS_LIMITS.desktop, lines: 3, proofNodes: 3000, memory: newMemory(), id: run.id, posKey });
    for (let d = 1; d <= 2; d++) {
      while (job.search.depth < d && !job.search.done) job.search.step(() => 0, 0, d);
      mail.push({ id: run.id, posKey, data: { ...job.snapshot(), truePos: posKey, id: run.id, posKey } });
    }
    for (let k = rnd(4); k > 0 && mail.length; k--) {
      const msg = mail.splice(rnd(mail.length), 1)[0];
      answers++;
      if (!accept(run, msg)) dropped++;
      else cache.put(run.posKey, { ...msg.data, linesAsked: 3 });
      const shown = cache.get(posKey);
      if (shown && shown.truePos !== posKey) shownWrong++;
    }
  }
  return { answers, dropped, shownWrong };
}

// ---------------------------------------------------------------------------------------------- the report

const pc = (n, of) => (of ? `${((100 * n) / of).toFixed(1)} %` : '–');
const quant = (a, q) => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))] : NaN);

export function summarize(rows, stale) {
  const fixed = rows.filter((r) => r.fixed.same);
  const abs = (f) => fixed.map((r) => Math.abs(f(r)));
  const dist = (a) => ({ n: a.length, median: quant(a, 0.5), p75: quant(a, 0.75), p90: quant(a, 0.9), max: a.length ? Math.max(...a) : NaN, jumps: a.filter((x) => x > JUMP_POINTS).length });
  const causes = {};
  for (const r of fixed) if (r.fixed.cause) causes[r.fixed.cause] = (causes[r.fixed.cause] || 0) + 1;
  const play = rows.filter((r) => r.play && r.play.first !== null && r.play.last !== null);
  const proofs = rows.filter((r) => r.proof);
  const lines = rows.flatMap((r) => r.ui.lines.map((l, i) => ({ l, i, t: r.truth[i], turn: r.turn, proof: r.proof })));
  const wrong = lines.filter(({ l, t, turn }) => t.refuted && !(l.ev.kind === 'king' && l.ev.side !== turn));
  const missed = lines.filter(({ l, t, turn }) => t.wins && !(l.ev.kind === 'king' && l.ev.side === turn));
  const kinds = {};
  for (const r of rows) for (const c of new Set(r.contradictions.map((x) => x.slice(2)))) kinds[c] = (kinds[c] || 0) + 1;
  // a King found is one ply nearer after the move, which is no difference
  const mateShift = (r) => Math.abs(r.fixed.s0.raw) > MATE_NEAR && Math.abs(r.fixed.rawDiff) <= 1;
  const raw = fixed.filter((r) => r.fixed.rawDiff !== undefined).map((r) => (mateShift(r) ? { ...r, fixed: { ...r.fixed, rawDiff: 0, rawDiffNoHistory: undefined } } : r));
  return {
    positions: rows.length,
    groups: rows.reduce((m, r) => ({ ...m, [r.group]: (m[r.group] || 0) + 1 }), {}),
    turns: rows.reduce((m, r) => ({ ...m, [r.turn]: (m[r.turn] || 0) + 1 }), {}),
    fixed: {
      same: dist(abs((r) => r.fixed.same.pct)), less: dist(abs((r) => r.fixed.less.pct)), points: dist(abs((r) => (Math.abs(r.fixed.same.points) > 5000 ? NaN : r.fixed.same.points)).filter((x) => !Number.isNaN(x))),
      causes, rawCompared: raw.length, rawDifferent: raw.filter((r) => r.fixed.rawDiff !== 0).length, rawBig: raw.filter((r) => Math.abs(r.fixed.rawDiff) > 60).length,
      rawHistory: raw.filter((r) => r.fixed.rawDiff !== 0 && r.fixed.rawDiffNoHistory !== r.fixed.rawDiff).length,
      ms: rows.reduce((a, r) => a + r.fixed.ms, 0) / rows.length, nodes: Math.round(rows.reduce((a, r) => a + r.fixed.nodes, 0) / rows.length),
    },
    play: { first: dist(play.map((r) => Math.abs(r.play.first - r.play.p0))), last: dist(play.map((r) => Math.abs(r.play.last - r.play.p0))), firstMs: quant(play.map((r) => r.play.firstMs), 0.5), newProof: play.filter((r) => r.play.label && !r.ui.label).length, depth0: quant(play.map((r) => r.play.depth0), 0.5), firstDepth: quant(play.map((r) => r.play.firstDepth), 0.5) },
    contradictions: { positions: rows.filter((r) => r.contradictions.length).length, kinds },
    proofs: {
      n: proofs.length, win: proofs.filter((r) => r.proof.kind === 'win').length, loss: proofs.filter((r) => r.proof.kind === 'loss').length,
      confirmed: proofs.filter((r) => r.proof.reference === true).length, refuted: proofs.filter((r) => r.proof.reference === false).length, unknown: proofs.filter((r) => r.proof.reference === null).length,
      against: proofs.filter((r) => r.proof.estimateForLoser > 0.5).length, againstStrong: proofs.filter((r) => r.proof.estimateForLoser > 0.8).length,
    },
    lines: { n: lines.length, refutedNotShown: wrong.length, refutedFirst: wrong.filter((x) => x.i === 0).length, winNotShown: missed.length, kingClaims: lines.filter((x) => x.l.ev.kind === 'king').length, kingClaimsFalse: lines.filter((x) => x.l.ev.kind === 'king' && ((x.t.refuted && x.l.ev.side === x.turn) || (x.t.wins && x.l.ev.side !== x.turn))).length },
    mirror: { n: rows.length, different: rows.filter((r) => !r.mirror).length },
    stale,
  };
}

const CAUSE_TEXT = {
  king: 'one ply more shows a forced King that was not seen before',
  threat: 'a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other',
  'best-changed': 'another best move in the last two depths, so the mean mixes two moves',
  depth: 'one more ply changes the ordinary evaluation',
};

/** The report's text: one column per result ({label, summary, rows, options}). */
export function report(results) {
  const last = results[results.length - 1];
  const s = results.map((r) => r.summary);
  const row = (name, f) => `| ${name} | ${s.map(f).join(' | ')} |`;
  const head = (what) => [`| ${what} | ${results.map((r) => r.label).join(' | ')} |`, `|---|${'---|'.repeat(results.length)}`];
  const d = (x) => `${x.median.toFixed(1)} / ${x.p75.toFixed(1)} / ${x.p90.toFixed(1)} / ${x.max.toFixed(1)}`;
  const o = last.options;
  const out = [
    '# Analysis board: consistency check',
    '',
    'Written by `npm run analysis:consistency` (scripts/analysis-consistency.mjs); do not edit by hand. What the numbers mean and what was changed: ANALYSIS.md, "How the numbers are produced".',
    '',
    `${last.summary.positions} positions from the stored, checked Classic self-play games, one per game: ${Object.entries(last.summary.groups).map(([k, v]) => `${v} ${k === 'end' ? 'close to the end of the game (2 to 6 moves before it)' : k}`).join(', ')}; Red to move in ${last.summary.turns.r}, White in ${last.summary.turns.w}. Fixed depth ${o.depth}; the page simulated for ${o.uiMs / 1000} s per position (desktop, 3 lines). A **jump** is a change of more than ${JUMP_POINTS} percentage points of winning chance.`,
    '',
    '## a) Playing the best move',
    'The chance of the player who moves, before the best move and after it. A perfect engine would give 0.',
    '',
    ...head('Fixed depth: the position after the move'),
    row(`Same depth: jumps`, (x) => `**${pc(x.fixed.same.jumps, x.fixed.same.n)}** (${x.fixed.same.jumps} of ${x.fixed.same.n})`),
    row('Same depth: median / 75 % / 90 % / largest change, percentage points', (x) => d(x.fixed.same)),
    row('Same depth: the same in score points (forced Kings left out)', (x) => d(x.fixed.points)),
    row('One ply less (the same horizon): jumps', (x) => `${pc(x.fixed.less.jumps, x.fixed.less.n)} (${x.fixed.less.jumps})`),
    row('Mean time and positions searched for the first position', (x) => `${Math.round(x.fixed.ms)} ms, ${x.fixed.nodes.toLocaleString('en-US')}`),
    ...Object.entries(CAUSE_TEXT).map(([k, v]) => row(`Jumps because: ${v}`, (x) => x.fixed.causes[k] || 0)),
    row('Same horizon, single depth, different score (table or history effect)', (x) => `${pc(x.fixed.rawDifferent, x.fixed.rawCompared)} (${x.fixed.rawDifferent}); more than 60 points: ${x.fixed.rawBig}`),
    row('... of these, changed by leaving out the game history (Ko, repetition)', (x) => x.fixed.rawHistory),
    '',
    ...head('As the page shows it'),
    row('First number shown after the move: jumps', (x) => `**${pc(x.play.first.jumps, x.play.first.n)}** (${x.play.first.jumps} of ${x.play.first.n})`),
    row(`After ${o.uiMs / 1000} s: jumps`, (x) => `**${pc(x.play.last.jumps, x.play.last.n)}** (${x.play.last.jumps})`),
    row('First number: median / 75 % / 90 % / largest change', (x) => d(x.play.first)),
    row(`After ${o.uiMs / 1000} s: median / 75 % / 90 % / largest change`, (x) => d(x.play.last)),
    row('A proof appears after the move that was not known before it', (x) => x.play.newProof),
    row('Median depth before the move; of the first number after it; its time', (x) => `${x.play.depth0}; ${x.play.firstDepth}; ${x.play.firstMs} ms`),
    '',
    '## b) Bar, label, lines and proofs',
    '',
    ...head('Contradictions on the screen (positions, any moment of the visit)'),
    row('Positions with any', (x) => `**${x.contradictions.positions}** (${pc(x.contradictions.positions, x.positions)})`),
    row('A label with a line that gives the side the label says loses more than 50 %', (x) => x.contradictions.kinds['label-line-pct-other-side'] || 0),
    row('A label with any line that shows a percentage', (x) => x.contradictions.kinds['label-line-pct'] || 0),
    row('A label with a line that promises the other side a King', (x) => x.contradictions.kinds['label-line-king'] || 0),
    row('Bar and label', (x) => x.contradictions.kinds['label-bar'] || 0),
    row('A line says "King in n" while the bar is only an estimate (99 %)', (x) => x.contradictions.kinds['king-unproved'] || 0),
    row('Label and line 1 give a different n; 0 or 100 % without a proof; an estimate outside 1 to 99 %', (x) => `${x.contradictions.kinds['label-line1-n'] || 0}; ${x.contradictions.kinds['certain-unproved'] || 0}; ${x.contradictions.kinds['estimate-cap'] || 0}`),
    row('Bar and line 1; a line ranked above a better one', (x) => `${x.contradictions.kinds['bar-line1'] || 0}; ${x.contradictions.kinds.order || 0}`),
    '',
    ...head('Proofs'),
    row('Positions with a proof on the screen (forced King for the side to move / lost)', (x) => `${x.proofs.n} (${x.proofs.win} / ${x.proofs.loss})`),
    row('Independent reference solver: confirmed / refuted / too large for its budget', (x) => `${x.proofs.confirmed} / ${x.proofs.refuted} / ${x.proofs.unknown}`),
    row('The search gave the losing side more than 50 % (more than 80 %)', (x) => `${x.proofs.against} (${x.proofs.againstStrong})`),
    row('Lines shown whose first move allows a forced King, not said (line 1)', (x) => `${x.lines.refutedNotShown} of ${x.lines.n} (${x.lines.refutedFirst})`),
    row('Lines shown whose first move forces a King, not said', (x) => x.lines.winNotShown),
    row('Lines that say "King in n"; of these false', (x) => `${x.lines.kingClaims}; ${x.lines.kingClaimsFalse}`),
    '',
    '## c) Quick stepping, d) colours swapped',
    '',
    ...head('Check'),
    row('Answers delivered late or out of order; dropped; shown on the wrong position', (x) => `${x.stale.answers}; ${x.stale.dropped}; **${x.stale.shownWrong}**`),
    row('Positions whose colour-swapped twin differs (also after the best move)', (x) => `**${x.mirror.different}** of ${x.mirror.n}`),
    '',
  ];
  for (const r of results) {
    const worst = r.rows.filter((x) => x.fixed.same).sort((a, b) => Math.abs(b.fixed.same.pct) - Math.abs(a.fixed.same.pct)).slice(0, 20);
    out.push(`## The 20 largest jumps at fixed depth: ${r.label}`, '', '| Position | Best move | Before | After | Cause |', '|---|---|---|---|---|');
    const num = (v) => (Math.abs(v) > MATE_NEAR ? (v > 0 ? 'King' : 'King against') : Math.round(v));
    for (const x of worst) out.push(`| \`${x.position}\` (${x.id}) | ${x.fixed.best} | ${(100 * x.fixed.s0.p).toFixed(0)} % (${num(x.fixed.s0.score)}) | ${(100 * x.fixed.s0.p + x.fixed.same.pct).toFixed(0)} % (${num(x.fixed.same.score)}) | ${CAUSE_TEXT[x.fixed.cause] || '–'} |`);
    out.push('');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------- main

if (!isMainThread) {
  parentPort.on('message', (i) => {
    if (i === null) process.exit(0);
    parentPort.postMessage({ i, r: checkPosition(workerData.positions[i], workerData.options) });
  });
} else if (isMain(import.meta.url)) {
  const arg = (name, def) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? def : typeof def === 'number' ? Number(process.argv[i + 1]) : process.argv[i + 1];
  };
  const options = { depth: arg('depth', 5), uiMs: arg('ui-ms', 3000), truthNodes: arg('truth-nodes', 150000), refNodes: arg('ref-nodes', 60000), search: JSON.parse(arg('search', '{}')), parts: arg('parts', 'fixed,mirror,page').split(',') };
  const positions = samplePositions(arg('positions', 360));
  const rows = new Array(positions.length);
  const t0 = Date.now();
  let next = 0;
  let got = 0;
  await Promise.all(Array.from({ length: arg('threads', 4) }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { positions, options } });
    const give = () => w.postMessage(next < positions.length ? next++ : null);
    w.on('message', ({ i, r }) => {
      rows[i] = r;
      if (++got % 40 === 0) process.stderr.write(`${got}/${positions.length} ${Math.round((Date.now() - t0) / 1000)} s\n`);
      give();
    });
    w.on('error', reject);
    w.on('exit', resolve);
    give();
  })));
  const g = verifyStoredGame(readStore(storeFiles()[0]).find((x) => x.mode === 'basic' && x.plies > 24)).filter((s) => !s.result);
  const reuse = arg('reuse', '');
  if (reuse) {
    // the parts not measured now come from an earlier result over the same positions
    const old = new Map(JSON.parse(fs.readFileSync(reuse, 'utf8')).rows.map((r) => [r.id, r]));
    rows.forEach((r, i) => {
      if (!old.has(r.id)) throw new Error(`${r.id} is not in ${reuse}`);
      rows[i] = { ...old.get(r.id), ...r };
    });
  }
  if (!rows[0].fixed || !rows[0].ui || rows[0].mirror === undefined) {
    const done = rows.filter((r) => r.fixed && r.fixed.same);
    const jumps = done.filter((r) => Math.abs(r.fixed.same.pct) > JUMP_POINTS).length;
    if (arg('out', '')) fs.writeFileSync(arg('out', ''), JSON.stringify({ options, rows }) + '\n');
    console.log(`${done.length} positions, ${jumps} jumps, ${rows.filter((r) => r.mirror === false).length} mirror differences, ${Math.round(rows.reduce((a, r) => a + (r.fixed ? r.fixed.ms : 0), 0) / rows.length)} ms each (one part only: use --reuse for a full report)`);
    process.exit(0);
  }
  const result = { label: arg('label', 'now'), options, summary: summarize(rows, stalenessCheck(g)), rows };
  const out = arg('out', '');
  if (out) fs.writeFileSync(out, JSON.stringify(result) + '\n');
  const compare = arg('compare', '');
  const text = report((compare ? [JSON.parse(fs.readFileSync(compare, 'utf8'))] : []).concat(result));
  if (arg('doc', '')) fs.writeFileSync(arg('doc', ''), text);
  else console.log(text);
  process.stderr.write(`${Math.round((Date.now() - t0) / 1000)} s\n`);
}
