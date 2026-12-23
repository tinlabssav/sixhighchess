import { searchRoot, searchMoves, searchApply, searchMoveObject, formatMove } from './engine.js';
import { Searcher, ttKey, MATE, MATE_NEAR, SEARCH_ABORT, defaultWeights } from './bot.js';
import { Solver, SolverError } from './solver.js';

/**
 * Engine analysis for the analysis board (stage 2, ANALYSIS.md). Pure: no DOM, no timers; the time comes from a `now`
 * function passed in, so tests run on a fake clock. Runs in the bot's Web Worker (src/bot-worker.js), one time slice
 * at a time, so a stop or a new position is handled between slices.
 *
 *  - AnalysisSearch: the bot's own search (src/bot.js Searcher and evaluate, unchanged), iterative deepening without a
 *    time budget, with up to three lines ("multi-PV": the k best root moves get exact scores; every other root move is
 *    only shown to be no better than the k-th, with a null window). Resumable: an iteration interrupted at the end of a
 *    slice goes on with the same root move next time (the table keeps what was found).
 *  - AnalysisProof: the puzzle solver (src/solver.js, exhaustive, no evaluation) asks, for n = 1, 2, ... up to
 *    ANALYSIS_LIMITS.proofMaxN: can the side to move force a King within n moves, and does every move of the side to
 *    move allow the opponent a forced King within n moves? Under a node budget. Proves something, or says nothing.
 *  - AnalysisJob: both together, with the safety time limit.
 *
 * Every top-level name starts with `analysis` / `Analysis` / `ANALYSIS_` (the page shares one script scope).
 */

export const ANALYSIS_LIMITS = Object.freeze({
  /** desktop: three lines, 60 s of searching, table caps (entries) for the search and the proof */
  desktop: Object.freeze({ lines: 3, timeMs: 60000, ttMax: 300000, proofNodes: 4000000, proofTableMax: 400000 }),
  /** touch devices: one line, 30 s, smaller tables */
  touch: Object.freeze({ lines: 1, timeMs: 30000, ttMax: 100000, proofNodes: 1500000, proofTableMax: 150000 }),
  /** deepest iteration of the search */
  maxDepth: 40,
  /** moves shown in a line (principal variation) */
  pvMoves: 8,
  /** longest forced King the proof search looks for (moves of the winning side) */
  proofMaxN: 6,
  /** share of each time slice given to the proof search while it is not finished */
  proofShare: 0.35,
});

/**
 * Steepness of the logistic curve that turns a search score into an estimated winning chance for the side to move:
 * P = 1 / (1 + exp(-k * score)), with the score of AnalysisSearch.estimateScore. Fitted by maximum likelihood at
 * depth 5 on 84,933 positions of 3,198 held-out self-play games between bots of equal strength (December 2026,
 * scripts/analysis-review-data.mjs and scripts/analysis-curve-fit.mjs; ANALYSIS.md, "Calibration"); 95 % interval
 * 0.0085-0.0096. One curve for every phase (ANALYSIS.md says why). Was 0.0136 (659 games).
 */
export const ANALYSIS_LOGISTIC_K = 0.0091;

/** The estimate is never shown as certain: only a proof gives 0 % or 100 %. */
export const ANALYSIS_CHANCE_CLAMP = 0.01;

/**
 * Estimated winning chance of the side to move for a search score (from the side to move). Antisymmetric:
 * analysisWinChance(-s) === 1 - analysisWinChance(s). A score that means a King found by the search counts as the
 * clamp (99 % or 1 %): the search is not a proof.
 */
export function analysisWinChance(score, k = ANALYSIS_LOGISTIC_K) {
  if (score > MATE_NEAR) return 1 - ANALYSIS_CHANCE_CLAMP;
  if (score < -MATE_NEAR) return ANALYSIS_CHANCE_CLAMP;
  const p = 1 / (1 + Math.exp(-k * score));
  return Math.min(1 - ANALYSIS_CHANCE_CLAMP, Math.max(ANALYSIS_CHANCE_CLAMP, p));
}

/** For a score that means a King found by the search: in how many moves of the side that builds it (+ for the side to move). */
export function analysisKingDistance(score) {
  if (Math.abs(score) <= MATE_NEAR) return 0;
  const plies = MATE - Math.abs(score); // plies from the root to the King
  const moves = Math.ceil(plies / 2);
  return score > 0 ? moves : -moves;
}

/** Notation of a move code where it is played (the engine's own formatter: '+c3', '2c3-b2', 'c3-b2#'). */
export function analysisNotation(node, code) {
  return formatMove({ config: node.config, cells: node.cells }, searchMoveObject(node, code));
}

/** The principal variation from `node` by the table's best moves (each checked to be legal), at most `max` moves. */
export function analysisTablePv(table, node, max) {
  const out = [];
  const seen = new Set();
  let n = node;
  while (out.length < max && !n.result) {
    const key = ttKey(n);
    if (seen.has(key)) break;
    seen.add(key);
    const e = table.get(key);
    if (!e || e.move === undefined || e.move < 0) break;
    if (!searchMoves(n).includes(e.move)) break;
    out.push({ code: e.move, notation: analysisNotation(n, e.move) });
    n = searchApply(n, e.move);
  }
  return out;
}

/**
 * The bot's search with a stricter use of the table, for a table that is kept from one position to the next (tester
 * report, December 2026; ANALYSIS.md, "Tempo fights"). The bot takes any stored result that is at least as deep as
 * asked. In a tempo fight the score depends on whether the search ends after an odd or an even number of plies, so an
 * answer one ply deeper is an answer to another question: "depth 5" and "depth 6" both returned the stored result
 * of depth 7, and the mean of two neighbouring depths (estimateScore) was the mean of one number with itself. Here a
 * stored score counts only if it is deeper by an even number of plies, or is a King found (true at any depth); the
 * stored move is always used for the move order. src/bot.js is not touched.
 */
export class AnalysisSearcher extends Searcher {
  constructor(table, now, deadline, weights, ttMax) {
    super(table, now, deadline, weights, ttMax);
    this.asked = 0; // the depth of the node being looked up (search() reads the table before it goes deeper)
    this.tt = {
      get: (key) => {
        const e = table.get(key);
        if (!e || e.depth <= this.asked || (e.depth - this.asked) % 2 === 0 || Math.abs(e.score) > MATE_NEAR) return e;
        return { depth: -1, score: 0, flag: e.flag, move: e.move };
      },
      set: (key, e) => table.set(key, e),
      clear: () => table.clear(),
      get size() {
        return table.size;
      },
    };
  }

  search(node, depth, alpha, beta, ply) {
    this.asked = depth;
    return super.search(node, depth, alpha, beta, ply);
  }
}

export class AnalysisSearch {
  /**
   * @param state  engine state (the position to analyse, with its game history: Ko and repetition count)
   * @param o      {lines: 1..3, ttMax, table, weights, keptTable: the table is kept from one position to the next
   *               at growing depths (the live engine of the analysis board): use AnalysisSearcher}
   */
  constructor(state, { lines = 3, ttMax = 300000, table = null, weights = null, keptTable = false } = {}) {
    this.root = searchRoot(state);
    this.rootMoves = this.root.result ? [] : searchMoves(this.root);
    this.k = Math.max(1, Math.min(lines, this.rootMoves.length || 1));
    this.table = table || new Map();
    this.searcher = new (keptTable ? AnalysisSearcher : Searcher)(this.table, () => 0, Infinity, weights || defaultWeights(state.config.mode), ttMax);
    this.depth = 0; // the last finished iteration
    this.lines = []; // its lines: [{code, notation, score, pv: [{code, notation}]}], best first
    this.iter = null;
    this.prev = new Map(); // root move -> score (or bound) of the last finished iteration, for the move order
    this.prevBest = null; // the best score of the iteration before the last
    this.history = []; // the best move of each of the last finished iterations: [{depth, move (notation), score}]
    this.done = this.rootMoves.length === 0;
  }

  /**
   * The score the estimate is based on: the mean of the best scores of the last two finished iterations. A search
   * that stops after an even number of plies judges the position with the side to move to play, after an odd number
   * with the opponent to play, and the evaluation leans towards the side to play (ANALYSIS.md, "Odd and even
   * depths"); the mean of two neighbouring depths cancels most of that. A forced King is taken as it is.
   */
  get estimateScore() {
    if (!this.lines.length) return null;
    const best = this.lines[0].score;
    if (this.prevBest === null || Math.abs(best) > MATE_NEAR || Math.abs(this.prevBest) > MATE_NEAR) return best;
    return (best + this.prevBest) / 2;
  }

  get nodes() {
    return this.searcher.nodes;
  }

  /**
   * Searches until `now() >= deadline`, until done, or until iteration `maxDepth` is finished (tests and the
   * calibration). Returns true when an iteration finished in this call.
   */
  step(now, deadline, maxDepth = Infinity) {
    if (this.done) return false;
    this.searcher.now = now;
    this.searcher.deadline = deadline;
    let finished = false;
    try {
      while (!this.done) {
        if (!this.iter) this.startIteration();
        this.continueIteration();
        this.finishIteration();
        finished = true;
        if (now() >= deadline || this.depth >= maxDepth) break;
      }
    } catch (e) {
      if (e !== SEARCH_ABORT) throw e;
    }
    return finished;
  }

  startIteration() {
    const depth = this.depth + 1;
    let order;
    if (this.depth === 0) order = this.searcher.order(this.root, this.rootMoves, -1, 0);
    else {
      const rank = (m) => (this.prev.has(m) ? this.prev.get(m) : -Infinity);
      order = this.rootMoves.slice().sort((a, b) => rank(b) - rank(a));
    }
    this.iter = { depth, order, i: 0, top: [], scores: new Map() };
  }

  continueIteration() {
    const it = this.iter;
    const s = this.searcher;
    const d = it.depth;
    for (; it.i < it.order.length; it.i++) {
      const m = it.order[it.i];
      const child = searchApply(this.root, m);
      let v;
      let exact = false;
      if (it.top.length < this.k) {
        v = -s.search(child, d - 1, -Infinity, Infinity, 1);
        exact = true;
      } else {
        const thr = it.top[this.k - 1].score;
        v = -s.search(child, d - 1, -thr - 1, -thr, 1);
        if (v > thr) {
          v = -s.search(child, d - 1, -Infinity, -thr, 1);
          exact = v > thr;
        }
      }
      it.scores.set(m, v);
      if (exact) {
        const line = { code: m, notation: analysisNotation(this.root, m), score: v, pv: [] };
        line.pv = [{ code: m, notation: line.notation }].concat(child.result ? [] : analysisTablePv(this.table, child, ANALYSIS_LIMITS.pvMoves - 1));
        it.top.push(line);
        it.top.sort((a, b) => b.score - a.score);
        if (it.top.length > this.k) it.top.length = this.k;
      }
    }
  }

  finishIteration() {
    const it = this.iter;
    this.iter = null;
    this.depth = it.depth;
    this.prevBest = this.lines.length ? this.lines[0].score : null;
    this.lines = it.top;
    this.prev = it.scores;
    if (this.lines.length) {
      this.history.push({ depth: this.depth, move: this.lines[0].notation, score: this.lines[0].score });
      if (this.history.length > 4) this.history.shift();
    }
    const allKings = this.lines.length > 0 && this.lines.every((l) => Math.abs(l.score) > MATE_NEAR);
    // stop: the deepest iteration, a forced King found for the side to move (as the bot does), or every line ends in a King
    if (this.depth >= ANALYSIS_LIMITS.maxDepth || this.lines[0].score > MATE_NEAR || allKings) this.done = true;
  }
}

export class AnalysisProof {
  /**
   * @param state  engine state (Classic only; Marathon is never proved: done at once)
   * @param o      {maxN, maxNodes (total budget), tableMax (entries kept; cleared above, which only costs time)}
   */
  constructor(state, { maxN = ANALYSIS_LIMITS.proofMaxN, maxNodes = 4000000, tableMax = 400000 } = {}) {
    this.maxN = maxN;
    this.maxNodesTotal = maxNodes;
    this.tableMax = tableMax;
    this.result = null; // {kind: 'win' | 'loss', n, side: the colour that forces the King, line: [notation...]}
    this.reason = null; // why it stopped without a result: 'cap' (nothing within maxN), 'budget', 'nomoves', 'mode'
    this.n = 1;
    this.phase = 'win';
    this.done = false;
    if (state.config.mode !== 'basic' || state.result) {
      this.done = true;
      this.reason = 'mode';
      return;
    }
    this.solver = new Solver({ history: 'strict', maxNodes: 0 });
    this.node = this.solver.root(state);
    this.turn = state.turn;
  }

  get nodes() {
    return this.solver ? this.solver.nodes : 0;
  }

  /** Works through at most `slice` more positions. */
  step(slice) {
    if (this.done) return;
    const s = this.solver;
    s.maxNodes = Math.min(this.maxNodesTotal, s.nodes + Math.max(1, slice));
    const opp = this.turn === 'r' ? 'w' : 'r';
    try {
      while (!this.done) {
        if (s.tables.r.size + s.tables.w.size > this.tableMax) {
          s.tables.r.clear();
          s.tables.w.clear();
        }
        if (this.phase === 'win') {
          if (s.attackerWins(this.node, this.n)) this.found('win', this.turn);
          else this.phase = 'loss';
        } else if (s.defenderLoses(this.node, this.n, opp)) this.found('loss', opp);
        else {
          this.n++;
          this.phase = 'win';
          if (this.n > this.maxN) {
            this.done = true;
            this.reason = 'cap';
          }
        }
      }
    } catch (e) {
      if (!(e instanceof SolverError)) throw e;
      if (e.code === 'NO_MOVES') {
        this.done = true;
        this.reason = 'nomoves';
      } else if (s.nodes >= this.maxNodesTotal) {
        this.done = true;
        this.reason = 'budget';
      }
    }
  }

  found(kind, side) {
    this.done = true;
    this.result = { kind, n: this.n, side, line: this.line(kind) };
  }

  /**
   * The proved line: the winner's moves (a move that still forces the King in the moves left) and the loser's longest
   * defence (Solver.bestDefence), up to ANALYSIS_LIMITS.pvMoves moves. Empty if the budget runs out on the way.
   */
  line(kind) {
    const s = this.solver;
    s.maxNodes = s.nodes + 400000;
    const out = [];
    try {
      let node = this.node;
      let r = this.n;
      let winnerToMove = kind === 'win';
      while (out.length < ANALYSIS_LIMITS.pvMoves && r >= 1) {
        let code;
        if (winnerToMove) {
          code = s.winningMoves(node, r, 1)[0];
          if (code === undefined) break;
        } else {
          const d = s.bestDefence(node, r);
          if (!d) break;
          code = d.code;
        }
        out.push({ code, notation: analysisNotation(node, code) });
        if (winnerToMove) r--;
        node = s.child(node, code);
        if (node.result) break;
        winnerToMove = !winnerToMove;
      }
    } catch (e) {
      if (!(e instanceof SolverError)) throw e;
    }
    return out;
  }
}

export class AnalysisJob {
  /**
   * @param state  the position
   * @param o      {lines, timeMs (safety limit of searching time), ttMax, proofNodes, proofTableMax, table}
   */
  constructor(state, o = {}) {
    const lim = { ...ANALYSIS_LIMITS.desktop, ...o };
    this.timeMs = lim.timeMs;
    this.linesAsked = lim.lines;
    this.classic = state.config.mode === 'basic';
    this.search = new AnalysisSearch(state, { lines: lim.lines, ttMax: lim.ttMax, table: o.table || null, keptTable: true });
    this.proof = new AnalysisProof(state, { maxNodes: lim.proofNodes, tableMax: lim.proofTableMax });
    this.elapsed = 0;
    this.stopped = null; // null while running, else 'limit' | 'proof' | 'done'
    this.proofRate = 50; // positions per millisecond, measured as it goes
  }

  /** One time slice (sliceMs of searching). Returns true if anything the page shows has changed. */
  run(now, sliceMs = 50) {
    if (this.stopped) return false;
    const t0 = now();
    const proofMs = this.proof.done ? 0 : sliceMs * ANALYSIS_LIMITS.proofShare;
    let changed = this.search.step(now, t0 + sliceMs - proofMs);
    if (!this.proof.done) {
      const p0 = now();
      const n0 = this.proof.nodes;
      this.proof.step(Math.max(500, Math.round(this.proofRate * proofMs)));
      const dt = now() - p0;
      if (dt > 0 && this.proof.nodes > n0) this.proofRate = Math.max(5, Math.min(5000, (this.proof.nodes - n0) / dt));
      if (this.proof.done) changed = true;
    }
    this.elapsed += now() - t0;
    if (this.proof.result) this.stopped = 'proof';
    else if (this.search.done && this.proof.done) this.stopped = 'done';
    else if (this.elapsed >= this.timeMs) this.stopped = 'limit';
    return changed || Boolean(this.stopped);
  }

  /** What the page shows: plain data (it goes through postMessage). */
  snapshot() {
    const nodes = this.search.nodes + this.proof.nodes;
    return {
      depth: this.search.depth,
      nodes,
      nps: this.elapsed > 0 ? Math.round((nodes * 1000) / this.elapsed) : 0,
      elapsedMs: Math.round(this.elapsed),
      lines: this.search.lines.map((l) => ({ code: l.code, notation: l.notation, score: l.score, pv: l.pv.map((p) => p.notation) })),
      estimateScore: this.search.estimateScore,
      history: this.search.history.slice(),
      proof: this.proof.result ? { kind: this.proof.result.kind, n: this.proof.result.n, side: this.proof.result.side, line: this.proof.result.line.map((p) => p.notation) } : null,
      proofDone: this.proof.done,
      stopped: this.stopped,
      noMoves: this.search.rootMoves.length === 0,
      linesAsked: this.linesAsked,
    };
  }
}

/**
 * The page's memory of analyses, by position (analysisPositionKey in src/analysis-tree.js), for the session: stepping
 * back to a position shows its last analysis at once. A newer result replaces a kept one only if it is at least as
 * deep, or proved, or final, or asked for more lines; the oldest entries go above `max`.
 */
export class AnalysisCache {
  constructor(max = 400) {
    this.max = max;
    this.map = new Map();
  }

  get(key) {
    return this.map.get(key) || null;
  }

  /** Keeps `data` (an AnalysisJob snapshot, with `lines` asked for) for `key` if it is better; returns what is kept. */
  put(key, data) {
    const old = this.map.get(key);
    // more lines asked for than the kept result has: the new result, even if shallower (otherwise a deeper one-line
    // result would hide the extra lines until the new search got deeper still, which it often never did)
    const more = Boolean(old) && (data.linesAsked || 1) > (old.linesAsked || 1);
    const better = !old || Boolean(data.proof) || (!old.proof && (more || data.depth > old.depth || (data.depth === old.depth && (Boolean(data.stopped) || data.lines.length >= old.lines.length))));
    const kept = better ? data : old;
    this.map.delete(key);
    this.map.set(key, kept);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return kept;
  }

  /** Nothing more to do for this position: proved, or the search finished or reached its limit, with enough lines. */
  isFinal(key, lines) {
    const d = this.map.get(key);
    return Boolean(d && (d.proof || ((d.stopped === 'done' || d.stopped === 'limit') && d.linesAsked >= lines)));
  }

  clear() {
    this.map.clear();
  }
}
