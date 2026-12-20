import { MATE_NEAR } from './bot.js';
import { AnalysisSearch, AnalysisProof, analysisWinChance, analysisKingDistance } from './analysis-engine.js';
import { ANALYSIS_REVIEW } from './analysis-review-constants.js';

/**
 * Game review (analysis board, stage 3; ANALYSIS.md, "Game review"). Pure: no DOM, no timers; the time comes from a
 * `now` function passed in. Two parts:
 *
 *  - AnalysisReviewJob: goes through the positions of a game, one after the other, in time slices (it runs in the
 *    computer player's Web Worker, src/bot-worker.js): the analysis search to ANALYSIS_REVIEW.depth with
 *    ANALYSIS_REVIEW.lines lines (the table is kept from position to position), then the proof search (forced Kings
 *    within ANALYSIS_REVIEW.proofMaxN moves, under a node budget). Each position gives a small plain record
 *    (analysisReviewPosition).
 *  - analysisClassifyReview: from those records, the mark of every move: a percentage label (inaccuracy, mistake,
 *    blunder: the drop in the mover's estimated chance, thresholds in src/analysis-review-constants.js) or a proven
 *    mark ("allowed a forced King", "missed a forced King"), which takes precedence.
 *
 * Every top-level name starts with `analysis` / `Analysis` / `ANALYSIS_` (the page shares one script scope).
 */

/** The kinds of marks, worst first among the percentage labels; 'allowed' and 'missed' are the proven marks. */
export const ANALYSIS_REVIEW_KINDS = Object.freeze(['allowed', 'missed', 'blunder', 'mistake', 'inaccuracy']);

/** Is `kind` a proven (solver) mark? */
export const analysisReviewProven = (kind) => kind === 'allowed' || kind === 'missed';

const other = (c) => (c === 'r' ? 'w' : 'r');

/**
 * The record of one reviewed position (plain data, it goes through postMessage):
 *   turn        the side to move
 *   terminal    null, or {winner: 'r' | 'w' | null} when the game is over in this position (a King, a repetition draw)
 *   score       AnalysisSearch.estimateScore at the review depth (side to move's view), or null (not searched)
 *   depth       the depth reached
 *   lines       the best lines: [{move: notation, score}], best first
 *   proof       null, or {kind: 'win' | 'loss', n, side (the colour that forces the King), line: [notation]}
 *   provedNone  the largest n for which the proof showed neither a win nor a loss (0 if not even n = 1 was settled)
 *   noMoves     the side to move has no legal move
 */
export function analysisReviewPosition(state, search, proof, maxN = ANALYSIS_REVIEW.proofMaxN) {
  if (state.result) return { turn: state.turn, terminal: { winner: state.result.winner || null }, score: null, depth: 0, lines: [], proof: null, provedNone: 0, noMoves: false };
  let provedNone = 0;
  if (proof) {
    if (proof.result) provedNone = proof.result.n - 1;
    else if (proof.reason === 'cap') provedNone = maxN;
    else if (proof.reason === 'budget') provedNone = Math.max(0, proof.n - 1);
  }
  return {
    turn: state.turn,
    terminal: null,
    score: search && search.lines.length ? search.estimateScore : null,
    depth: search ? search.depth : 0,
    lines: search ? search.lines.map((l) => ({ move: l.notation, score: l.score })) : [],
    proof: proof && proof.result ? { kind: proof.result.kind, n: proof.result.n, side: proof.result.side, line: proof.result.line.map((p) => p.notation) } : null,
    provedNone,
    noMoves: Boolean(search && search.rootMoves.length === 0),
  };
}

export class AnalysisReviewJob {
  /**
   * @param states  the positions of the game line, from the start (engine states; the last may be over)
   * @param o       {depth, lines, proofMaxN, proofNodes, ttMax, positionMs, table (the search table, shared)}
   */
  constructor(states, o = {}) {
    this.states = states;
    this.depth = o.depth || ANALYSIS_REVIEW.depth;
    this.lines = o.lines || ANALYSIS_REVIEW.lines;
    this.proofMaxN = o.proofMaxN || ANALYSIS_REVIEW.proofMaxN;
    this.proofNodes = o.proofNodes || ANALYSIS_REVIEW.proofNodes.desktop;
    this.ttMax = o.ttMax || ANALYSIS_REVIEW.ttMax.desktop;
    this.positionMs = o.positionMs || ANALYSIS_REVIEW.positionMs.desktop;
    this.table = o.table || new Map();
    this.results = [];
    this.i = 0; // the position being reviewed
    this.cur = null; // {search, proof, elapsed}
    this.elapsed = 0;
    this.proofRate = 200; // positions per millisecond, measured as it goes
    this.done = states.length === 0;
  }

  get total() {
    return this.states.length;
  }

  /**
   * Works for about `sliceMs` (at least one step). Returns the records of the positions finished in this slice
   * ([{i, pos}]), in order.
   */
  run(now, sliceMs = 50) {
    const out = [];
    const t0 = now();
    while (!this.done && now() - t0 < sliceMs) {
      const st = this.states[this.i];
      if (st.result || st.config.mode !== 'basic') {
        this.finish(out, analysisReviewPosition(st, null, null, this.proofMaxN));
        continue;
      }
      if (!this.cur) {
        if (this.table.size > this.ttMax) this.table.clear();
        this.cur = {
          search: new AnalysisSearch(st, { lines: this.lines, ttMax: this.ttMax, table: this.table }),
          proof: new AnalysisProof(st, { maxN: this.proofMaxN, maxNodes: this.proofNodes, tableMax: Math.max(this.proofNodes, 50000) }),
          elapsed: 0,
        };
      }
      const c = this.cur;
      const s0 = now();
      const left = Math.max(1, sliceMs - (s0 - t0));
      if (!c.search.done && c.search.depth < this.depth) c.search.step(now, s0 + left, this.depth);
      else if (!c.proof.done) {
        const p0 = now();
        const n0 = c.proof.nodes;
        c.proof.step(Math.max(500, Math.round(this.proofRate * left)));
        const dt = now() - p0;
        if (dt > 0 && c.proof.nodes > n0) this.proofRate = Math.max(5, Math.min(5000, (c.proof.nodes - n0) / dt));
      }
      c.elapsed += now() - s0;
      const searched = c.search.done || c.search.depth >= this.depth;
      if (searched && c.proof.done) this.finish(out, analysisReviewPosition(st, c.search, c.proof, this.proofMaxN));
      else if (c.elapsed >= this.positionMs) {
        // the safety limit: what is finished counts (a search short of the review depth gives no estimate)
        const pos = analysisReviewPosition(st, searched ? c.search : null, c.proof.done ? c.proof : null, this.proofMaxN);
        pos.limit = true;
        this.finish(out, pos);
      }
    }
    this.elapsed += now() - t0;
    return out;
  }

  finish(out, pos) {
    this.results.push(pos);
    out.push({ i: this.i, pos });
    this.cur = null;
    this.i++;
    if (this.i >= this.states.length) this.done = true;
  }
}

/**
 * The score a line's estimate uses: its search score moved by the same amount as the best line's (estimateScore is
 * the mean of the last two depths), as on the page (analysisEstimateOf in src/ui.js). King scores stay as they are.
 */
function analysisReviewLineScore(pos, score) {
  const best = pos.lines.length ? pos.lines[0].score : score;
  if (typeof pos.score !== 'number' || analysisKingDistance(score) || analysisKingDistance(best)) return score;
  return score + (pos.score - best);
}

/**
 * The marks of a reviewed game.
 * @param positions  analysisReviewPosition records of the game line, positions[0] = the start
 * @param moves      the moves between them: moves[i] = {notation, player} leads from positions[i] to positions[i + 1]
 * @param o          {thresholds, proofMaxN, chance (score -> chance of the side to move; default the page's curve)}
 * @returns {marks, chances}
 *   marks[i]  for moves[i]: {ply, player, notation, before, after (the mover's chance, 0..1, or null), drop
 *             (percentage points, or null), kind (null | 'inaccuracy' | 'mistake' | 'blunder' | 'allowed' | 'missed'),
 *             n (moves of the forced King, proven marks), alsoAllowed (a 'missed' move that also allowed a forced King,
 *             its n), better (the engine's preferred move in the position before, notation, or null), line (the
 *             solver's line, proven marks), lineFrom ('before' | 'after': the position the line starts from), lost (the
 *             mover was proven lost before this move or earlier: no percentage label)}
 *   chances[i]  Red's estimated chance in positions[i] (0..1; a proof or the end of the game counts as certain), or
 *               null where nothing is known
 */
export function analysisClassifyReview(positions, moves, o = {}) {
  const th = o.thresholds || ANALYSIS_REVIEW.thresholds;
  const maxN = o.proofMaxN || ANALYSIS_REVIEW.proofMaxN;
  const chance = o.chance || analysisWinChance;
  const lostFrom = { r: false, w: false }; // proven lost before one of this player's moves: no more percentage labels
  const marks = [];
  const n = Math.min(moves.length, positions.length - 1);
  for (let i = 0; i < n; i++) {
    const mv = moves[i];
    const me = mv.player;
    const opp = other(me);
    const A = positions[i];
    const B = positions[i + 1];
    const m = { ply: i + 1, player: me, notation: mv.notation, before: null, after: null, drop: null, kind: null, n: 0, alsoAllowed: 0, better: null, line: null, lineFrom: null, lost: false };
    marks.push(m);
    if (!A || !B || A.terminal) continue;

    // the mover's chance before (the estimate of the position before) and after (the opponent's estimate, mirrored)
    if (typeof A.score === 'number') m.before = chance(A.score);
    if (B.terminal) m.after = B.terminal.winner === me ? 1 : B.terminal.winner === opp ? 0 : 0.5;
    else if (typeof B.score === 'number') m.after = 1 - chance(B.score);
    if (m.before !== null && m.after !== null) m.drop = Math.round(100 * (m.before - m.after) * 1e6) / 1e6;

    // the engine's preferred move in the position before: a proven winning move, else the best line
    const winBefore = A.proof && A.proof.kind === 'win' && A.proof.side === me ? A.proof : null;
    const lostBefore = A.proof && A.proof.kind === 'loss' && A.proof.side === opp ? A.proof : null;
    m.better = winBefore && winBefore.line.length ? winBefore.line[0] : A.lines.length ? A.lines[0].move : null;
    if (m.better === mv.notation) m.better = null;

    // the facts after the move: the opponent now forces a King (proved), or the mover still does
    const oppWinsAfter = !B.terminal && B.proof && B.proof.kind === 'win' && B.proof.side === opp ? B.proof : null;
    const stillWinning = (B.terminal && B.terminal.winner === me) || Boolean(!B.terminal && B.proof && B.proof.kind === 'loss' && B.proof.side === me);
    // "missed": the mover could force a King and the move played no longer does, as far as the solver looks (it
    // settled the position after up to its limit, or found a forced King for the opponent there)
    const settledAfter = Boolean(oppWinsAfter) || (!B.terminal && B.provedNone >= maxN) || Boolean(B.terminal && B.terminal.winner !== me);
    // "allowed": the opponent forces a King after the move, and before it the mover was not lost within that many moves
    const notLostBefore = (n2) => Boolean(winBefore) || A.provedNone >= n2;
    if (winBefore && !stillWinning && settledAfter) {
      m.kind = 'missed';
      m.n = winBefore.n;
      m.line = winBefore.line.slice();
      m.lineFrom = 'before';
      if (oppWinsAfter) m.alsoAllowed = oppWinsAfter.n;
    } else if (oppWinsAfter && !lostBefore && notLostBefore(oppWinsAfter.n)) {
      m.kind = 'allowed';
      m.n = oppWinsAfter.n;
      m.line = oppWinsAfter.line.slice();
      m.lineFrom = 'after';
    }

    // the already-lost rule: from a proven lost position on, that player's moves get no percentage labels
    if (lostBefore) lostFrom[me] = true;
    m.lost = lostFrom[me];
    if (m.kind || m.lost || m.drop === null || stillWinning) continue;

    // the best move, and a move among the top lines that the search scores close to the best, are never labelled
    const j = A.lines.findIndex((l) => l.move === mv.notation);
    if (j === 0) continue;
    if (j > 0) {
      const lineDrop = 100 * (m.before - chance(analysisReviewLineScore(A, A.lines[j].score)));
      if (lineDrop < th.inaccuracy) continue;
    }
    if (m.drop >= th.blunder) m.kind = 'blunder';
    else if (m.drop >= th.mistake) m.kind = 'mistake';
    else if (m.drop >= th.inaccuracy) m.kind = 'inaccuracy';
  }

  const chances = positions.map((p) => {
    if (!p) return null;
    if (p.terminal) return p.terminal.winner === 'r' ? 1 : p.terminal.winner === 'w' ? 0 : 0.5;
    if (p.proof) return p.proof.side === 'r' ? 1 : 0;
    if (typeof p.score !== 'number') return null;
    const c = chance(p.score);
    return p.turn === 'r' ? c : 1 - c;
  });
  return { marks, chances };
}

/** Per player: how many moves got each kind of mark ({r: {inaccuracy, mistake, blunder, king}, w: {...}}). */
export function analysisReviewCounts(marks) {
  const out = { r: { inaccuracy: 0, mistake: 0, blunder: 0, king: 0 }, w: { inaccuracy: 0, mistake: 0, blunder: 0, king: 0 } };
  for (const m of marks) {
    if (!m || !m.kind) continue;
    out[m.player][analysisReviewProven(m.kind) ? 'king' : m.kind]++;
  }
  return out;
}

/**
 * The flagged move before or after ply `from` (dir -1 or +1) in `marks`, as a ply (1 = the first move), or null.
 */
export function analysisReviewStep(marks, from, dir) {
  if (dir > 0) {
    for (let i = Math.max(0, from); i < marks.length; i++) if (marks[i] && marks[i].kind && marks[i].ply > from) return marks[i].ply;
  } else {
    for (let i = Math.min(marks.length, from - 1) - 1; i >= 0; i--) if (marks[i] && marks[i].kind) return marks[i].ply;
  }
  return null;
}

/** A search score that means a King found by the search (not a proof). */
export const analysisReviewIsKingScore = (score) => Math.abs(score) > MATE_NEAR;
