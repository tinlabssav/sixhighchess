// Curation rules for Defend puzzles (PUZZLES.md, "Defend puzzles: does the saving move really hold?"). Data curation
// only: used by the miner (scripts/puzzles-mine.mjs), the build (scripts/puzzles-build.mjs), the verifier
// (scripts/puzzles-verify.mjs) and scripts/puzzles-defend-curate.mjs. Nothing here is shown to the player.
//
// A Defend puzzle is accepted only if all three hold:
//  A. Uniqueness (as before, proved by src/solver.js and the reference check): every other legal move loses to a forced
//     King within the puzzle's horizon (4 opponent moves), and exactly one move does not.
//  B. The saving line really saves: after each defender move of the stored line, the analysis search
//     (AnalysisSearch, the bot's search as on the analysis board) to DEFEND_HOLD_DEPTH plies, from the opponent's view,
//     finds no King for the opponent. This replaced an exhaustive proof to M >= 8 opponent moves, which the solver
//     could not decide in a sensible time (about 42 million positions, 90 s, for one held position at M = 8; see
//     PUZZLES.md). The search is not a proof; with its extensions it also sees some Kings 5 or more moves away.
//  C. After the defender's last move of the stored line, the opponent's estimated winning chance (the curve of
//     ANALYSIS.md: analysisWinChance of AnalysisSearch.estimateScore at the depth the curve was fitted at, 5) is at most
//     WIN_CAP_DEFEND.
// A position whose search does not finish DEFEND_HOLD_DEPTH within DEFEND_SEARCH_NODES positions is "unresolved" and
// rejected. The budget counts positions, not milliseconds, so every machine gets the same answer.
import { applyMove } from '../src/engine.js';
import { puzzleState } from '../src/puzzles.js';
import { AnalysisSearch, analysisWinChance, analysisKingDistance } from '../src/analysis-engine.js';
import { ANALYSIS_REVIEW } from '../src/analysis-review-constants.js';
import { MATE_NEAR } from '../src/bot.js';

/** Rule C: the most the opponent's estimated winning chance may be after the saving line (0.6 = 60 %; was 65 % until 21 December 2026). */
export const WIN_CAP_DEFEND = 0.6;
/** Rule C: the search depth of the estimate: the depth the win-probability curve was fitted at (ANALYSIS.md). */
export const DEFEND_EVAL_DEPTH = ANALYSIS_REVIEW.depth;
/** Rule B: the search depth (plies) at which the search must find no King for the opponent. */
export const DEFEND_HOLD_DEPTH = 8;
/** Positions the search may visit per checked position before it counts as unresolved. */
export const DEFEND_SEARCH_NODES = 20000000;
/** Version of these rules: cached results (data/puzzles/defend-rules.json) of another version are made again. */
export const DEFEND_RULES_VERSION = 1;

/**
 * The positions after each of the defender's moves of a line (the defender's moves are at even indices), each with
 * the opponent to move. `state` is the puzzle position (engine state with the game's history).
 */
export function defendLinePositions(state, line) {
  const out = [];
  let s = state;
  for (let i = 0; i < line.length; i++) {
    s = applyMove(s, line[i]);
    if (i % 2 === 0) out.push(s);
  }
  return out;
}

/**
 * Searches one position (the opponent to move) to DEFEND_HOLD_DEPTH. Returns {depth, king (opponent moves to a King
 * the search found, 0 if none), score and chance (estimate at DEFEND_EVAL_DEPTH, the opponent's view), nodes}.
 * `depth` below the hold depth means the budget ran out (unresolved). A search that sees a King for the defender ends
 * there (the opponent cannot win): king 0, and the chance is the clamp (1 %).
 */
export function defendSearch(state, { holdDepth = DEFEND_HOLD_DEPTH, evalDepth = DEFEND_EVAL_DEPTH, maxNodes = DEFEND_SEARCH_NODES } = {}) {
  const search = new AnalysisSearch(state, { lines: 1, ttMax: 200000 });
  const now = () => search.nodes;
  let score = null;
  let king = 0;
  while (!search.done && search.depth < holdDepth) {
    search.step(now, maxNodes, search.depth + 1);
    if (search.nodes >= maxNodes) break;
    const best = search.lines.length ? search.lines[0].score : 0;
    if (search.depth === evalDepth || (score === null && Math.abs(best) > MATE_NEAR)) score = search.estimateScore;
    if (best > MATE_NEAR) {
      king = analysisKingDistance(best);
      break;
    }
    if (best < -MATE_NEAR) break; // the defender's King: the line ends there
  }
  const decided = king > 0 || search.done || search.depth >= holdDepth || (search.lines.length && search.lines[0].score < -MATE_NEAR);
  return {
    depth: decided ? Math.max(search.depth, holdDepth) : search.depth,
    unresolved: !decided || score === null,
    king,
    score,
    chance: score === null ? null : analysisWinChance(score),
    nodes: search.nodes,
  };
}

/**
 * The verdict for the searched positions of a line (defendSearch results, in order): null if accepted, else
 * {rule: 'B' | 'C' | 'unresolved', ...}. Rule B on every position, rule C on the last. A chance exactly at the cap
 * passes.
 */
export function defendVerdict(results, cap = WIN_CAP_DEFEND) {
  for (const r of results) if (r.king > 0) return { rule: 'B', king: r.king };
  for (const r of results) if (r.unresolved) return { rule: 'unresolved', depth: r.depth };
  const last = results[results.length - 1];
  if (!(last.chance <= cap + 1e-12)) return { rule: 'C', chance: last.chance };
  return null;
}

/**
 * Checks a Defend puzzle (stored form) from its position `state`. Returns {verdict (null = accepted), chance (the
 * opponent's chance after the line), results}.
 */
export function checkDefendRules(p, state, o = {}) {
  const results = defendLinePositions(state, p.line).map((s) => defendSearch(s, o));
  return { verdict: defendVerdict(results, o.cap), chance: results[results.length - 1].chance, results };
}

/** A cacheable result in plain form: {v, results: [{depth, unresolved, king, chance, nodes}], ms}. */
export function defendCacheEntry(p) {
  const t = Date.now();
  const { results } = checkDefendRules(p, puzzleState(p));
  return { v: DEFEND_RULES_VERSION, results: results.map(({ depth, unresolved, king, chance, nodes }) => ({ depth, unresolved, king, chance, nodes })), ms: Date.now() - t };
}
