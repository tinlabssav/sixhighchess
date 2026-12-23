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
 * move's score at the same depth); until then the last accepted snapshot stays on screen.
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
  return data.lines && data.lines.length ? data.lines[0].notation : null;
}

/** The last two finished iterations had the same best move (from the snapshot's `history`). */
function analysisTwoDepthsAgree(data, move = null) {
  const h = data.history || [];
  if (h.length < 2) return false;
  const a = h[h.length - 1];
  const b = h[h.length - 2];
  return a.depth === b.depth + 1 && a.move === b.move && (move === null || a.move === move);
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
    const final = Boolean(data.proof) || Boolean(data.stopped) || Boolean(data.noMoves);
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
    const held = analysisBestMove(this.shown);
    const best = analysisBestMove(data);
    if (best === held || this.switchAllowed(data, held, best)) this.shown = data;
    return this.shown;
  }

  /** May the shown best move `held` give way to `best` (the best move of `data`)? */
  switchAllowed(data, held, best) {
    if (analysisTwoDepthsAgree(data, best)) return true;
    const top = data.lines[0].score;
    if (top > MATE_NEAR) return true; // a King found for the side to move
    const old = data.lines.find((l) => l.notation === held); // the shown move's exact score at this depth, if searched
    return Boolean(old) && top - old.score >= this.clearlyBetter;
  }
}

/**
 * Which engine lines are worth showing (tester feedback: "Lines 2 and 3" often showed nothing new). Every line is a
 * different first move. When the side to move can build a King at once, only such moves are shown. When the best line
 * is a forced King for the side to move (found by the search or proved), only other forced Kings. Otherwise a further
 * line is shown only if it is not a forced King for the opponent (unless every line is) and its estimated chance is at
 * least `minChance`, or its score is at most `nearBest` points below the best line's (so that in a lost position the
 * best defences can still be compared).
 */
export const ANALYSIS_LINE_RULE = Object.freeze({ minChance: 0.1, nearBest: 150 });

/**
 * @param data   a settled snapshot (or null)
 * @param o      {wanted: lines the person chose, legal: number of legal moves, kingMoves: notations of the moves that
 *               build a King for the side to move at once, chance: score -> estimated chance of the side to move}
 * @returns      {lines: [{score, pv, proof?}], max: the most lines this position can show (for the Lines choice)}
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
    const lines = order.slice(0, cap).map((m) => found.find((l) => l.pv && l.pv[0] === m) || { score: MATE - 1, pv: [m] });
    return { lines: data ? lines.slice(0, wanted) : [], max: Math.max(1, Math.min(cap, kingMoves.length)) };
  }
  if (!data) return { lines: [], max: cap };
  const proofWin = data.proof && data.proof.kind === 'win';
  const all = (proofWin ? [{ proof: true, score: data.lines[0] ? data.lines[0].score : 0, pv: data.proof.line }] : []).concat(data.lines);
  const seen = new Set();
  const distinct = all.filter((l) => l.pv && l.pv.length && !seen.has(l.pv[0]) && seen.add(l.pv[0]));
  if (!distinct.length) return { lines: [], max: cap };
  const best = distinct[0];
  const win = (l) => l.proof || l.score > MATE_NEAR;
  const lost = (l) => !l.proof && l.score < -MATE_NEAR;
  let keep;
  if (win(best)) keep = distinct.filter(win);
  else {
    const allLost = lost(best) || (data.proof && data.proof.kind === 'loss');
    keep = distinct.filter((l, i) => i === 0 || allLost || (!lost(l) && (chance(l.score) >= ANALYSIS_LINE_RULE.minChance || l.score >= best.score - ANALYSIS_LINE_RULE.nearBest)));
  }
  keep = keep.slice(0, cap);
  // fewer lines than were searched for: the others are not worth showing, so asking for more cannot show more
  const searched = Math.min(cap, data.linesAsked || 1);
  const max = keep.length < searched ? Math.max(1, keep.length) : cap;
  return { lines: keep.slice(0, wanted), max };
}

/** Red's estimated winning chance (0..1) from an analysis, or null. A proof counts as certain. */
export function analysisRedChance(data, turn) {
  if (!data) return null;
  if (data.proof) return data.proof.side === 'r' ? 1 : 0;
  if (!data.lines.length) return null;
  const p = analysisWinChance(analysisEstimateOf(data, data.lines[0].score));
  return turn === 'r' ? p : 1 - p;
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

/** A line's evaluation: {kind: 'king', side, n} for a forced King, else {kind: 'chance', side: the side to move, p}. */
function analysisLineEval(data, l, turn) {
  if (l.proof) return { kind: 'king', side: data.proof.side, n: data.proof.n };
  const n = analysisKingDistance(l.score);
  if (n) return { kind: 'king', side: n > 0 ? turn : turn === 'r' ? 'w' : 'r', n: Math.abs(n) };
  return { kind: 'chance', side: turn, p: analysisWinChance(analysisEstimateOf(data, l.score)) };
}

/**
 * Everything the page shows of a settled snapshot (or of null: nothing yet), as plain data: the bar, the label, the
 * lines and the arrows (the lines' first moves). src/ui.js only draws it; scripts/analysis-consistency.mjs checks it.
 * @param o  {turn, wanted, legal, kingMoves} (see analysisLinesToShow)
 * @returns  {red: Red's chance (0..1) or null, label: null | {kind: 'win'|'loss', side, n}, lines: [{pv, ev}], max}
 */
export function analysisScreen(data, { turn, wanted = 3, legal = 3, kingMoves = [] }) {
  const pick = analysisLinesToShow(data, { wanted, legal, kingMoves, chance: (score) => analysisWinChance(analysisEstimateOf(data, score)) });
  return {
    red: analysisRedChance(data, turn),
    label: data && data.proof ? { kind: data.proof.kind, side: data.proof.side, n: data.proof.n } : null,
    lines: pick.lines.map((l) => ({ pv: l.pv, ev: analysisLineEval(data, l, turn) })),
    max: pick.max,
  };
}
