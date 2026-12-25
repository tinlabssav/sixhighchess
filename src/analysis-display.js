import { MATE, MATE_NEAR } from './bot.js';
import { analysisWinChance, analysisKingDistance } from './analysis-engine.js';

/**
 * What the analysis board shows of a running analysis (tester feedback, December 2026: the arrows jumped around in the
 * first seconds). Pure: no DOM, no timers; the time is the search time each snapshot carries (`elapsedMs`).
 *
 * Nothing (no arrows, no percentages, no lines) is shown until the analysis has settled: at least `minDepth` finished
 * iterations, at least `minMs` of searching, and the same best move in the last two finished iterations. If it never
 * settles (the best move keeps alternating), it is shown after `maxWaitMs` anyway. A proof or a finished search is
 * shown at once. After that the best move shown changes only when another move has been best in two finished
 * iterations in a row, or is clearly better (a forced King, or a score at least `clearlyBetter` higher than the shown
 * move's score at the same depth), or a shown move has been proved to lose; until then the last accepted snapshot stays
 * on screen. Always a whole snapshot: bar, label, lines and arrows can never come from different moments.
 *
 * Every top-level name starts with `analysis` / `Analysis` / `ANALYSIS_` (the page shares one script scope).
 */
export const ANALYSIS_STABLE = Object.freeze({
  desktop: Object.freeze({ minDepth: 4, minMs: 700, maxWaitMs: 2500 }),
  touch: Object.freeze({ minDepth: 5, minMs: 1500, maxWaitMs: 4000 }),
  /** a new best move is "clearly better" by this many score points (about 0.14 on the logistic curve's slope at 0) */
  clearlyBetter: 100,
});

/** The first move of a snapshot's best line (or of a proved win), or null. */
export function analysisBestMove(data) {
  if (!data) return null;
  if (data.proof && data.proof.kind === 'win' && data.proof.line && data.proof.line.length) return data.proof.line[0];
  if (!data.lines || !data.lines.length) return null;
  const refuted = analysisRefuted(data);
  return (data.lines.find((l) => !refuted.has(l.notation)) || data.lines[0]).notation;
}

/** The root moves proved to allow the opponent a forced King: notation -> {n, pv, was}. */
export function analysisRefuted(data) {
  return new Map(((data && data.refuted) || []).map((r) => [r.notation, r]));
}

/** The last two finished iterations had the same best move (from the snapshot's `history`). */
function analysisTwoDepthsAgree(data, move = null) {
  const h = data.history || [];
  if (h.length < 2) return false;
  const a = h[h.length - 1];
  const b = h[h.length - 2];
  return a.depth === b.depth + 1 && a.move === b.move && (move === null || a.move === move);
}

/**
 * The result to start with after playing the first move of a line on the screen: what the search already knows about
 * the new position, seen from the other side. The line's search looked `depth - 1` plies beyond the move, so its score
 * is a better first number than the first shallow depths of a new search, which made the evaluation jump at once
 * (tester feedback, December 2026). AnalysisCache.put keeps it until the new search is as deep, or has taken as long as
 * the old one had. Null when the line has no evaluation to carry (proofs are carried by AnalysisMemory).
 * @param data  the result on the screen before the move
 * @param move  the move played (notation)
 */
export function analysisCarry(data, move, { posKey = null } = {}) {
  if (!data || data.proof || data.depth < 3 || analysisRefuted(data).has(move)) return null;
  const line = data.lines.find((l) => l.notation === move);
  if (!line || line.lost || line.won || line.pv.length < 2) return null;
  // a King found by the search is one ply nearer after the move
  const score = -(Math.abs(line.score) > MATE_NEAR ? line.score + Math.sign(line.score) : line.score);
  return {
    posKey, depth: data.depth - 1, nodes: 0, nps: 0, elapsedMs: 0, history: [], refuted: [], proof: null, stopped: null, noMoves: false, linesAsked: 1,
    lines: [{ code: null, notation: line.pv[1], score, pv: line.pv.slice(1) }],
    estimateScore: Math.abs(score) > MATE_NEAR ? score : -analysisEstimateOf(data, line.score),
    carried: true,
    volatile: analysisVolatile(data), // the same two depths, seen from the other side
    carryMs: Math.max(data.elapsedMs, ANALYSIS_STABLE.touch.maxWaitMs),
  };
}

export class AnalysisSmoother {
  /** @param o {minDepth, minMs, maxWaitMs} (ANALYSIS_STABLE.desktop or .touch), clearlyBetter */
  constructor(o = ANALYSIS_STABLE.desktop) {
    this.minDepth = o.minDepth;
    this.minMs = o.minMs;
    this.maxWaitMs = o.maxWaitMs;
    this.clearlyBetter = o.clearlyBetter === undefined ? ANALYSIS_STABLE.clearlyBetter : o.clearlyBetter;
    this.shown = null; // the snapshot on screen (null: "Thinking…")
    this.last = null; // the last snapshot given to update()
  }

  get ready() {
    return this.shown !== null;
  }

  /** A new snapshot of the same analysis (same position, same number of lines). Returns the snapshot to show, or null. */
  update(data) {
    this.last = data;
    if (!data) return this.shown;
    if (this.shown && this.shown.proof && !data.proof) return this.shown; // a proof is never taken back or averaged
    const final = Boolean(data.carried) || Boolean(data.proof) || Boolean(data.stopped) || Boolean(data.noMoves);
    if (final) {
      this.shown = data;
      return this.shown;
    }
    if (!data.lines || !data.lines.length) return this.shown;
    if (!this.shown) {
      const deepEnough = data.depth >= this.minDepth;
      const settled = deepEnough && data.elapsedMs >= this.minMs && analysisTwoDepthsAgree(data);
      const waited = deepEnough && data.elapsedMs >= this.maxWaitMs;
      if (settled || waited) this.shown = data;
      return this.shown;
    }
    // the smoothing never keeps a move on the screen as playable that is proved to lose
    const old = analysisRefuted(this.shown);
    const now = analysisRefuted(data);
    if (this.shown.lines.some((l) => now.has(l.notation) && !old.has(l.notation))) {
      this.shown = data;
      return this.shown;
    }
    const held = analysisBestMove(this.shown);
    const best = analysisBestMove(data);
    if (best === held || this.switchAllowed(data, held, best)) this.shown = data;
    return this.shown;
  }

  /** May the shown best move `held` give way to `best` (the best move of `data`)? */
  switchAllowed(data, held, best) {
    if (analysisTwoDepthsAgree(data, best)) return true;
    const top = (data.lines.find((l) => l.notation === best) || data.lines[0]).score;
    if (top > MATE_NEAR) return true; // a King found for the side to move
    const old = data.lines.find((l) => l.notation === held); // the shown move's exact score at this depth, if searched
    return Boolean(old) && top - old.score >= this.clearlyBetter;
  }
}

/**
 * The "volatile" marker (tester report, December 2026; ANALYSIS.md, "Tempo fights"): the last two finished depths, one
 * odd and one even, disagree by more than this many points of winning chance. The number shown is their mean, and it
 * stays on the screen; the marker only says that it depends on the search depth.
 */
export const ANALYSIS_VOLATILE_POINTS = 40;

/** Is the estimate of this snapshot volatile? Never with a proof or a King found by the search (nothing to average). */
export function analysisVolatile(data, chance = analysisWinChance) {
  if (!data || data.proof) return false;
  if (data.carried) return Boolean(data.volatile); // the number carried over from the position before (analysisCarry)
  const h = data.history || [];
  if (h.length < 2) return false;
  const a = h[h.length - 1];
  const b = h[h.length - 2];
  if (a.depth !== b.depth + 1 || typeof a.score !== 'number' || typeof b.score !== 'number') return false;
  if (Math.abs(a.score) > MATE_NEAR || Math.abs(b.score) > MATE_NEAR) return false;
  // only when the number shown really is their mean (after a refuted line it may not be)
  if (typeof data.estimateScore !== 'number' || Math.abs(data.estimateScore - (a.score + b.score) / 2) > 0.01) return false;
  return 100 * Math.abs(chance(a.score) - chance(b.score)) > ANALYSIS_VOLATILE_POINTS;
}

/**
 * Which engine lines are worth showing (tester feedback: "Lines 2 and 3" often showed nothing new). Every line is a
 * different first move. When the side to move can build a King at once, only such moves are shown. When it is proved to
 * force a King, only other moves proved to do so; when the search has only found one, only other lines with a King. Otherwise a further
 * line is shown only if it is not a forced King for the opponent (unless every line is) and its estimated chance is at
 * least `minChance`, or its score is at most `nearBest` points below the best line's (so that in a lost position the
 * best defences can still be compared). A move that looked good to the search but is proved to allow a forced King goes
 * to the end of the list, if there is room, and says so.
 */
export const ANALYSIS_LINE_RULE = Object.freeze({ minChance: 0.1, nearBest: 150 });

/**
 * @param data   a settled snapshot (or null)
 * @param o      {wanted: lines the person chose, legal: number of legal moves, kingMoves: notations of the moves that
 *               build a King for the side to move at once, chance: score -> estimated chance of the side to move}
 * @returns      {lines: [{score, pv, proof?}], max: the most lines this position can show (for the Lines choice),
 *               worse: other legal moves exist, but they are left out because they are much worse}
 */
export function analysisLinesToShow(data, { wanted = 3, legal = 3, kingMoves = [], chance = analysisWinChance } = {}) {
  const cap = Math.max(0, Math.min(3, legal));
  if (kingMoves.length) {
    // a King at once: only the moves that build it (the search's line for each, else the move alone)
    const found = data ? [].concat(data.proof && data.proof.kind === 'win' ? [{ proof: true, score: MATE - 1, pv: data.proof.line }] : [], data.lines) : [];
    const order = [];
    const add = (m) => kingMoves.includes(m) && !order.includes(m) && order.push(m);
    found.forEach((l) => l.pv && add(l.pv[0])); // the proof's move first, then the search's order
    kingMoves.forEach(add);
    const lines = order.slice(0, cap).map((m) => ({ score: MATE - 1, pv: [m], won: 1 })); // the rules say so: as good as a proof
    return { lines: data ? lines.slice(0, wanted) : [], max: Math.max(1, Math.min(cap, kingMoves.length)), worse: legal > kingMoves.length };
  }
  if (!data) return { lines: [], max: cap, worse: false };
  const proof = data.proof || null;
  const refuted = analysisRefuted(data);
  const first = proof && proof.line && proof.line.length ? [{ proof: true, score: data.lines[0] ? data.lines[0].score : 0, pv: proof.line }] : [];
  const seen = new Set();
  const distinct = first.concat(data.lines).filter((l) => l.pv && l.pv.length && !seen.has(l.pv[0]) && seen.add(l.pv[0]));
  if (!distinct.length) return { lines: [], max: cap, worse: false };
  const lostIn = (l) => l.lost || (refuted.has(l.pv[0]) ? refuted.get(l.pv[0]).n : 0);
  const win = (l) => l.score > MATE_NEAR;
  const lost = (l) => l.score < -MATE_NEAR;
  let keep;
  if (proof && proof.kind === 'loss') {
    // every move loses: the longest defence first
    const left = (l) => (l.proof ? Infinity : lostIn(l) || proof.n);
    keep = distinct.map((l) => (l.proof ? l : { ...l, lost: Math.min(proof.n, lostIn(l) || proof.n) })).sort((a, b) => (left(a) === left(b) ? 0 : left(b) - left(a)));
  } else if (proof) {
    // a forced King: the proved line, then the other moves with a proof of their own, the fastest first
    const won = data.lines.filter((l) => l.won).concat((proof.winners || []).map((w) => ({ score: MATE - 2 * w.n + 1, pv: w.pv, won: w.n })));
    const more = won.filter((l, i) => l.pv && l.pv.length && won.findIndex((x) => x.pv && x.pv[0] === l.pv[0]) === i && !(first.length && first[0].pv[0] === l.pv[0]));
    keep = first.concat(more.sort((a, b) => a.won - b.won)).slice(0, cap);
    return { lines: keep.slice(0, wanted), max: Math.max(1, keep.length), worse: Math.max(1, keep.length) < cap && !proof.open };
  } else {
    const open = distinct.filter((l) => !lostIn(l));
    const best = open[0];
    if (best && win(best)) keep = open.filter(win);
    else if (best) keep = open.filter((l, i) => i === 0 || lost(best) || (!lost(l) && (chance(l.score) >= ANALYSIS_LINE_RULE.minChance || l.score >= best.score - ANALYSIS_LINE_RULE.nearBest)));
    else keep = [];
    if (!best || !win(best)) {
      // proved to lose: at the end, the longest resistance first, unless the search had given them up anyway
      const surprise = [...refuted.values()].filter((r) => !best || (typeof r.was === 'number' && r.was > -MATE_NEAR && chance(r.was) >= ANALYSIS_LINE_RULE.minChance));
      keep = keep.concat(surprise.sort((a, b) => b.n - a.n).map((r) => ({ score: -(MATE - 2 * r.n), pv: r.pv, lost: r.n })));
    }
  }
  keep = keep.slice(0, cap);
  // fewer lines than were searched for: the others are not worth showing, so asking for more cannot show more
  const searched = Math.min(cap, data.linesAsked || 1);
  const max = keep.length < searched ? Math.max(1, keep.length) : cap;
  return { lines: keep.slice(0, wanted), max, worse: max < cap && !proof };
}

/**
 * The score a line's estimate uses: its search score moved by the same amount as the best line's
 * (AnalysisSearch.estimateScore: the mean of the last two depths), so line 1 agrees with the bar.
 */
export function analysisEstimateOf(data, score) {
  const best = data.lines.length ? data.lines[0].score : score;
  if (typeof data.estimateScore !== 'number' || analysisKingDistance(score) || analysisKingDistance(best)) return score;
  return score + (data.estimateScore - best);
}

/**
 * A line's evaluation: {kind: 'king', side, n} for a forced King, only when it is proved; else {kind: 'chance', side: the
 * side to move, p}. A King that only the search has found is an estimate like any other (99 or 1 %), so the line never
 * claims more than the bar. `refuted`: this move is proved to allow the King, while other moves do not.
 */
function analysisLineEval(data, l, turn) {
  const opp = turn === 'r' ? 'w' : 'r';
  if (l.proof) return { kind: 'king', side: data.proof.side, n: data.proof.n };
  if (l.lost) return { kind: 'king', side: opp, n: l.lost, ...(data.proof ? {} : { refuted: true }) };
  if (l.won) return { kind: 'king', side: turn, n: l.won };
  return { kind: 'chance', side: turn, p: analysisWinChance(analysisEstimateOf(data, l.score)) };
}

/**
 * Everything the page shows of one result object (AnalysisJob.snapshot, settled; or null: nothing yet), as plain data.
 * src/ui.js only draws it; scripts/analysis-consistency.mjs checks it. A proof wins everywhere: with a proof of the
 * position the bar is 0 or 100 % and every line says who gets the King; otherwise the bar is the evaluation of the
 * best line that is not refuted, the very number line 1 shows.
 * @param o  {turn, wanted, legal, kingMoves} (see analysisLinesToShow), posKey: the position on the screen (a result of
 *           another position is not shown)
 * Without a label the bar is an estimate, 1 to 99 %; with one it is 0 or 100 % and line 1 has the label's n.
 * @returns  {red: Red's chance (0..1) or null, label: null | {kind: 'win'|'loss', side, n}, lines: [{pv, ev}],
 *            arrows: first moves (not of refuted lines), max, worse (see analysisLinesToShow), volatile: the estimate
 *            depends on the search depth (analysisVolatile)}
 */
export function analysisScreen(data, { turn, wanted = 3, legal = 3, kingMoves = [], posKey = null }) {
  const d = data && posKey && data.posKey && data.posKey !== posKey ? null : data;
  const pick = analysisLinesToShow(d, { wanted, legal, kingMoves, chance: (score) => analysisWinChance(analysisEstimateOf(d, score)) });
  const lines = pick.lines.map((l) => ({ pv: l.pv, ev: analysisLineEval(d, l, turn) }));
  const proof = d && kingMoves.length ? { kind: 'win', side: turn, n: 1 } : d && d.proof;
  const label = proof ? { kind: proof.kind, side: proof.side, n: proof.n } : null;
  const best = lines.find((l) => !l.ev.refuted);
  return {
    red: label ? (label.side === 'r' ? 1 : 0) : best ? (turn === 'r' ? best.ev.p : 1 - best.ev.p) : null,
    label,
    lines,
    arrows: lines.filter((l) => !l.ev.refuted).map((l) => l.pv[0]),
    max: pick.max,
    worse: pick.worse,
    volatile: !label && analysisVolatile(d),
  };
}
