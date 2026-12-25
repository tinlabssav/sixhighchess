// Curation rules for Defend puzzles (PUZZLES.md, "Defend puzzles: does the saving move really hold?"). Data curation
// only: used by the miner (scripts/puzzles-mine.mjs), the build (scripts/puzzles-build.mjs), the verifier
// (scripts/puzzles-verify.mjs), the audit (scripts/puzzles-audit.mjs) and scripts/puzzles-defend-curate.mjs. Nothing here
// is shown to the player.
//
// A Defend puzzle is accepted only if all three hold:
//  A. Uniqueness (as before, proved by src/solver.js and the reference check): every other legal move loses to a forced
//     King within the puzzle's horizon (4 opponent moves), and exactly one move does not.
//  B. The saving line really saves: after each defender move of the stored line, the opponent has no forced King within
//     DEFEND_PROOF_KINGS = 6 of its moves. Since version 2 this is an exhaustive proof with the Ko rule and the game's
//     history (defendProof). Version 1 used the analysis board's search to 8 plies; it missed two kinds of King:
//      - its table of results does not know Ko, so a King that is forced only because Ko forbids the defender's best
//        answer could be overwritten by the result of the same board without Ko (puzzle 4a8d57328d, King in 5);
//      - 8 plies see a King in 5 at most, so a King in 6 was never looked for (puzzle 930c8df7f0).
//  C. After the defender's last move of the stored line, the opponent's estimated winning chance (the curve of
//     ANALYSIS.md: analysisWinChance of AnalysisSearch.estimateScore at the depth the curve was fitted at, 5) is at most
//     WIN_CAP_DEFEND. The search is the bot's, but with a table that knows Ko and repetitions (KoTable below).
// A position whose proof does not finish within DEFEND_PROOF_NODES positions is "unresolved" and rejected. The budget
// counts positions, not milliseconds, so every machine gets the same answer.
import { applyMove, legalMoves, formatMove, searchMoveObject, searchSeenCount } from '../src/engine.js';
import { puzzleState } from '../src/puzzles.js';
import { AnalysisSearch, analysisWinChance } from '../src/analysis-engine.js';
import { ANALYSIS_REVIEW } from '../src/analysis-review-constants.js';
import { MATE_NEAR, Searcher, defaultWeights } from '../src/bot.js';
import { FastSolver, FastBudget } from './defend-chain-solver.mjs';

/** Rule C: the most the opponent's estimated winning chance may be after the saving line (0.6 = 60 %; was 65 % until 21 December 2026). */
export const WIN_CAP_DEFEND = 0.6;
/** Rule C: the search depth of the estimate: the depth the win-probability curve was fitted at (ANALYSIS.md). */
export const DEFEND_EVAL_DEPTH = ANALYSIS_REVIEW.depth;
/** Rule B: the opponent must have no forced King within this many of its moves after the saving move (proved). */
export const DEFEND_PROOF_KINGS = 6;
/** Positions the proof may visit per checked position before it counts as unresolved (the slowest shipped one needs about 60 million). */
export const DEFEND_PROOF_NODES = 400000000;
/** Version of these rules: results of another version (cached, or in the audit record) are made again. */
export const DEFEND_RULES_VERSION = 2;

// ---------------------------------------------------------------------------------------------
// A Ko-aware table for the bot's search (rule C). src/bot.js is not changed: the playing levels stay as they are.
// ---------------------------------------------------------------------------------------------

/**
 * The search looks results up by board and side to move only. Under the real rules a result also depends on the position
 * before the last move (Ko) and on repetitions. This table is told the node being searched (KoSearcher) and adds the
 * previous position to the key; and, as src/solver.js does, it stores and reads nothing where a position of the line (the
 * game included) has occurred twice, so a repetition draw can never leak into another line.
 */
export class KoTable {
  constructor() {
    this.map = new Map();
    this.node = null;
    this.dirty = false; // a position that had occurred before was met below the node being searched
  }
  get size() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  get(key) {
    const n = this.node;
    return n && !n.repeated ? this.map.get(`${key}/${n.koKey}`) : undefined;
  }
  set(key, entry) {
    const n = this.node;
    if (n && !n.repeated && !this.dirty) this.map.set(`${key}/${n.koKey}`, entry);
  }
}

const disksOn = (cells) => cells.reduce((a, c) => a + c.length, 0);

/** Marks a search node: koKey (the position before the last move) and repeated (some position of the line occurred twice). */
function markNode(node) {
  if (node.koKey !== undefined) return node;
  node.koKey = node.prevCells ? `${node.prevTurn}:${node.prevCells.join('|')}` : '';
  if (node.parent) node.repeated = markNode(node.parent).repeated || searchSeenCount(node) > 1;
  else {
    // the game before: only positions with as many disks as now can come back (no disk leaves the board in Classic)
    const disks = disksOn(node.cells);
    node.repeated = Object.entries(node.rootSeen).some(([k, n]) => n > 1 && disksOn(k.slice(2).split('|')) >= disks);
  }
  return node;
}

export class KoSearcher extends Searcher {
  search(node, depth, alpha, beta, ply) {
    const table = this.tt;
    const was = table.node;
    const wasDirty = table.dirty;
    table.node = markNode(node);
    table.dirty = false;
    try {
      return super.search(node, depth, alpha, beta, ply);
    } finally {
      table.dirty = wasDirty || table.dirty || node.repeated;
      table.node = was;
    }
  }
}

/** AnalysisSearch (the search of the analysis board) with the Ko-aware table. One line. */
export function koAwareSearch(state) {
  const search = new AnalysisSearch(state, { lines: 1, ttMax: 200000, table: new KoTable() });
  search.searcher = new KoSearcher(search.table, () => 0, Infinity, defaultWeights(state.config.mode), 200000);
  return search;
}

// ---------------------------------------------------------------------------------------------
// Rule B: the proof
// ---------------------------------------------------------------------------------------------

let proofSolver = null; // one per thread: its tables are large (cleared for every position)

/** Would move m make a tower of six or more? */
const endsWithKing = (s, m) => m.type === 'move' && s.cells[s.config.size * (Number(m.to.slice(1)) - 1) + 'abcdefgh'.indexOf(m.to[0])].length + m.count >= 6;

/**
 * Is a forced King real? Plays it out with the engine's own game functions (legalMoves and applyMove: Ko, repetition
 * draws and the whole history of the game, exactly as in a game): at each of the attacker's turns the move the solver
 * proposes, at each of the defender's turns EVERY legal move, until every branch ends in the attacker's King. The solver
 * only proposes; nothing it says is believed. Returns {ok, line (the attacker's moves against the longest defence)}.
 */
export function verifyForcedKing(state, n, solver) {
  const me = state.turn;
  const memo = new Map();
  const keyOf = (s, k) => {
    const now = `${s.turn}:${s.cells.join('|')}`;
    const disks = disksOn(s.cells);
    const seen = Object.entries(s.seen).filter(([p]) => p !== now && disksOn(p.slice(2).split('|')) === disks).map(([p, c]) => `${p}=${c}`).sort();
    return `${k}#${now}#${s.seen[now]}#${s.prevKey || ''}#${seen.join(',')}`;
  };
  // null: not proved; else the line
  const attack = (s, k) => {
    if (k < 1) return null;
    const key = keyOf(s, k);
    if (memo.has(key)) return memo.get(key);
    let out = null;
    const moves = legalMoves(s);
    for (const m of moves) {
      if (!endsWithKing(s, m)) continue;
      const c = applyMove(s, m);
      if (c.result && c.result.winner === me) {
        out = [formatMove(s, m)];
        break;
      }
    }
    if (!out && k > 1) {
      for (const m of solver.proposals(s, k)) {
        out = defend(s, m, k);
        if (out) break;
      }
    }
    memo.set(key, out);
    return out;
  };
  const defend = (s, m, k) => {
    const c = applyMove(s, m);
    if (c.result) return null;
    let longest = [];
    const replies = legalMoves(c);
    if (!replies.length) return null; // no legal move: never judged (PUZZLES.md, "No stuck positions")
    for (const r of replies) {
      const d = applyMove(c, r);
      if (d.result) {
        if (d.result.winner === me) continue;
        return null; // the defender's King, or a repetition draw
      }
      const rest = attack(d, k - 1);
      if (!rest) return null;
      if (rest.length + 1 > longest.length) longest = [formatMove(c, r)].concat(rest);
    }
    return [formatMove(s, m)].concat(longest);
  };
  const line = attack(state, n);
  return { ok: line !== null, line: line || [] };
}

/**
 * Rule B for one position (the opponent to move, with the game's history): {king: the fewest moves in which the
 * opponent forces a King (0: none within `kings`), line, checked: proved up to this many moves, nodes, unresolved}.
 *
 * "No King" is proved by the exhaustive solver of scripts/defend-chain-solver.mjs with Ko. It leaves out the repetition
 * draw, which can only help the defender, so its "no" holds under the full rules. A "yes" is replayed with the engine and the
 * full rules (verifyForcedKing); one that fails there (only a repetition could do that) counts as unresolved.
 */
export function defendProof(state, { kings = DEFEND_PROOF_KINGS, maxNodes = DEFEND_PROOF_NODES } = {}) {
  if (state.result) return { king: 0, line: [], checked: kings, nodes: 0, unresolved: false };
  if (!proofSolver) proofSolver = new FastSolver({ bits: 22 });
  const s = proofSolver;
  s.clear();
  s.nodes = 0;
  s.maxNodes = maxNodes;
  s.set(state, true);
  let checked = 0;
  try {
    for (let n = 1; n <= kings; n++) {
      if (s.aw(n, 0)) {
        s.maxNodes = Infinity;
        const { ok, line } = verifyForcedKing(state, n, {
          proposals: (at, k) => {
            const code = s.winningMove(at, k, { ko: true });
            return code === -1 ? [] : [searchMoveObject({ config: at.config }, code)];
          },
        });
        return { king: ok ? n : 0, line, checked, nodes: s.nodes, unresolved: !ok };
      }
      checked = n;
    }
  } catch (e) {
    if (!(e instanceof FastBudget)) throw e;
    return { king: 0, line: [], checked, nodes: s.nodes, unresolved: true };
  }
  return { king: 0, line: [], checked, nodes: s.nodes, unresolved: false };
}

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

/** Rule C's estimate for one position (the opponent to move): {score, chance (the opponent's view), nodes}. */
export function defendEstimate(state, { evalDepth = DEFEND_EVAL_DEPTH } = {}) {
  const search = koAwareSearch(state);
  while (!search.done && search.depth < evalDepth) search.step(() => 0, Infinity, search.depth + 1);
  const score = search.estimateScore;
  return { score, chance: score === null ? null : analysisWinChance(score), nodes: search.nodes, sees: score !== null && Math.abs(score) > MATE_NEAR ? Math.sign(score) : 0 };
}

/**
 * Checks one position (the opponent to move) for rules B and C. Returns {depth (opponent moves proved), unresolved, king
 * (opponent moves to its forced King, 0 if none), line (that King against the longest defence), score and chance (the
 * estimate, the opponent's view), nodes}.
 */
export function defendSearch(state, o = {}) {
  const proof = defendProof(state, o);
  const est = defendEstimate(state, o);
  return { depth: proof.checked, unresolved: proof.unresolved || est.score === null, king: proof.king, line: proof.line, score: est.score, chance: est.chance, nodes: proof.nodes + est.nodes };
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

/** A cacheable result in plain form: {v, results: [{depth, unresolved, king, line, chance, nodes}], ms}. */
export function defendCacheEntry(p) {
  const t = Date.now();
  const { results } = checkDefendRules(p, puzzleState(p));
  return { v: DEFEND_RULES_VERSION, results: results.map(({ depth, unresolved, king, line, chance, nodes }) => ({ depth, unresolved, king, ...(king ? { line } : {}), chance, nodes })), ms: Date.now() - t };
}
