/**
 * Game review (analysis board, stage 3; ANALYSIS.md, "Game review"): every threshold and limit of the review, in one
 * place. The page, the worker, the tests and scripts/analysis-review-check.mjs all read them from here.
 *
 * The percentage thresholds belong to the estimate curve (ANALYSIS_LOGISTIC_K in src/analysis-engine.js, fitted at
 * search depth 5) and to that depth: if the curve or the depth changes, they must be measured again (ANALYSIS.md, "Game
 * review thresholds").
 *
 * Every top-level name starts with `ANALYSIS_` (the page shares one script scope).
 */
export const ANALYSIS_REVIEW = Object.freeze({
  /**
   * The drop in the mover's estimated winning chance (percentage points) from which a move is labelled. A drop exactly
   * at a threshold gets that label. Proposed in ANALYSIS.md ("Game review thresholds"): 35 / 25 / 15.
   */
  thresholds: Object.freeze({ inaccuracy: 15, mistake: 25, blunder: 35 }),
  /** search depth per position: the depth the estimate curve was fitted at (estimateScore: mean of depths 4 and 5) */
  depth: 5,
  /**
   * lines searched per position: a move among them that the search itself scores within the Inaccuracy threshold of
   * the best line is never labelled (and the best line never is)
   */
  lines: 3,
  /**
   * the solver's limit for the proven marks: forced Kings within this many moves of the side that builds it (the
   * threshold study used 3 too, so its event rates apply)
   */
  proofMaxN: 3,
  /**
   * the solver's budget per position (positions visited); when it runs out nothing is claimed for that position. The
   * same on every device, like the table's cap, so a game gives the same marks on a phone and on a desktop.
   */
  proofNodes: Object.freeze({ desktop: 300000, touch: 300000 }),
  /**
   * the search table's cap (entries). A review starts with an empty table and keeps it from position to position; the
   * live engine goes on with it afterwards.
   */
  ttMax: Object.freeze({ desktop: 200000, touch: 200000 }),
  /**
   * safety limit per position (ms of searching): a position that takes longer (never seen in the measurements) is left
   * without an estimate, and its move without a percentage label
   */
  positionMs: Object.freeze({ desktop: 15000, touch: 15000 }),
});
