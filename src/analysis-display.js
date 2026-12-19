import { MATE_NEAR } from './bot.js';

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
