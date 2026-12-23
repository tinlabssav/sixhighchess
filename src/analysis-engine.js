import { searchRoot, searchMoves, searchApply, searchMoveObject, formatMove, applyMove } from './engine.js';
import { Searcher, ttKey, MATE, MATE_NEAR, SEARCH_ABORT, defaultWeights } from './bot.js';
import { Solver, SolverError, solverKingSign } from './solver.js';
import { analysisPositionKey } from './analysis-tree.js';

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
 *    move allow the opponent a forced King within n moves? And for each line on the screen (setLines): does its first
 *    move allow the opponent a forced King within n moves? Under a node budget. Proves something, or says nothing.
 *  - AnalysisJob: both together, with the safety time limit. A line the proof refutes goes back to the search, which
 *    takes the move out of the running and looks for a better one (AnalysisSearch.refute). Its snapshot() is the one
 *    result object the page draws everything from (src/analysis-display.js, analysisScreen).
 *  - AnalysisMemory: what is kept from position to position while the board is open: every proof found.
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
  /** once the budget is spent: this share of it again, only for the first moves of lines that appear later */
  proofLateShare: 0.25,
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

export class AnalysisSearch {
  /**
   * @param state  engine state (the position to analyse, with its game history: Ko and repetition count)
   * @param o      {lines: 1..3, ttMax, table, weights}
   */
  constructor(state, { lines = 3, ttMax = 300000, table = null, weights = null } = {}) {
    this.root = searchRoot(state);
    this.rootMoves = this.root.result ? [] : searchMoves(this.root);
    this.k = Math.max(1, Math.min(lines, this.rootMoves.length || 1));
    this.table = table || new Map();
    this.searcher = new Searcher(this.table, () => 0, Infinity, weights || defaultWeights(state.config.mode), ttMax);
    this.depth = 0; // the last finished iteration
    this.lines = []; // its lines: [{code, notation, score, pv: [{code, notation}]}], best first
    this.iter = null;
    this.prev = new Map(); // root move -> score (or bound) of the last finished iteration, for the move order
    this.prevLines = []; // the lines of the iteration before the last
    this.refuted = new Map(); // root move -> {n, line}: proved to allow the opponent a King within n moves (refute())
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
    const before = this.prevLines.find((l) => !this.refuted.has(l.code)); // a refuted move's old score counts no more
    if (!before || Math.abs(best) > MATE_NEAR || Math.abs(before.score) > MATE_NEAR) return best;
    return (best + before.score) / 2;
  }

  /** The score of a move that lets the opponent force a King within n of its moves (its King is built on ply 2n). */
  static lostScore(n) {
    return -(MATE - 2 * n);
  }

  /**
   * The proof search has shown that the root move `code` allows the opponent a forced King within n moves (`line`: the
   * proved line after it, [{code, notation}]). From now on the move counts as lost and is not searched. If it is one of
   * the lines, the lines are sorted again at once: the lines left have exact scores and stay the best of the others.
   * Only when none is left (one line asked for, or all of them refuted) is the last iteration repeated without them,
   * with an empty table: it may already hold results of the next depth, which the repeated one would take for its own
   * (AnalysisJob has the same problem from position to position).
   */
  refute(code, n, line = []) {
    if (this.refuted.has(code)) return;
    this.refuted.set(code, { n, line });
    const it = this.iter;
    if (it && it.top.some((l) => l.code === code)) this.iter = null; // the others were compared with it: start again
    const was = this.lines.find((l) => l.code === code);
    if (!was) return;
    this.refuted.get(code).was = was.score;
    this.lines = this.lines.map((l) => (l.code === code ? this.lostLine(code) : l)).sort((a, b) => b.score - a.score);
    this.prev.set(code, AnalysisSearch.lostScore(n));
    if (this.refuted.size >= this.rootMoves.length) return;
    this.done = false;
    if (this.lines.some((l) => !l.lost)) {
      const h = this.history[this.history.length - 1];
      if (h) this.history[this.history.length - 1] = { ...h, move: this.lines[0].notation, score: this.lines[0].score };
      return;
    }
    this.iter = null;
    this.repeat = true;
    this.table.clear();
  }

  lostLine(code) {
    const { n, line, was = null } = this.refuted.get(code);
    const notation = analysisNotation(this.root, code);
    return { code, notation, score: AnalysisSearch.lostScore(n), pv: [{ code, notation }].concat(line).slice(0, ANALYSIS_LIMITS.pvMoves), lost: n, was };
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
    const depth = this.repeat && this.depth > 0 ? this.depth : this.depth + 1;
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
      if (this.refuted.has(m)) {
        const lost = this.lostLine(m);
        it.scores.set(m, lost.score);
        if (it.top.length < this.k || lost.score > it.top[this.k - 1].score) this.keepLine(it, lost);
        continue;
      }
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
        this.keepLine(it, line);
      }
    }
  }

  keepLine(it, line) {
    it.top.push(line);
    it.top.sort((a, b) => b.score - a.score);
    if (it.top.length > this.k) it.top.length = this.k;
  }

  finishIteration() {
    const it = this.iter;
    this.iter = null;
    if (it.depth > this.depth) this.prevLines = this.lines;
    else this.history.pop(); // the last iteration repeated without a refuted move
    this.repeat = false;
    this.depth = it.depth;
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
    this.lines = []; // root moves on the screen (setLines)
    this.moves = new Map(); // root move -> what is known about it (move())
    this.fresh = []; // root moves refuted since the job last looked
    this.exhausted = false; // even that share is used up
    this.spent = false; // the budget is used up; only lines that appear later are still looked at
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

  /**
   * The first moves (codes) of the lines on the screen, best first: each is asked "does it allow the opponent a forced
   * King within n moves?" for n = 1, 2, ..., before the question about the whole position goes on to the next n.
   * Without lines (the game review) only the two questions about the position are asked.
   */
  setLines(codes) {
    this.lines = codes;
    if (this.done && !this.result && !this.exhausted && (this.reason === 'cap' || this.reason === 'budget') && this.nextLine()) this.done = false;
  }

  /** What is known about a root move: {n: refuted within n, line} once proved, else {checked: no King within n}. */
  move(code) {
    let m = this.moves.get(code);
    if (!m) this.moves.set(code, (m = { checked: 0, n: 0, line: [], dead: false }));
    return m;
  }

  /** The displayed move to ask about next (the least looked at first), or null: all are as far as the position is. */
  nextLine() {
    const upTo = Math.min(this.maxN, this.phase === 'win' ? this.n - 1 : this.n);
    let best = null;
    for (const code of this.lines) {
      const m = this.move(code);
      if (m.n || m.dead || m.checked >= upTo) continue;
      if (!best || m.checked < best.m.checked) best = { code, m };
    }
    return best;
  }

  /** A root move is proved to allow the opponent a King within n moves (here, or known from another position). */
  refuted(code, n, line = []) {
    const m = this.move(code);
    if (m.n) return;
    m.n = n;
    m.line = line;
    this.fresh.push(code);
  }

  /** Works through at most `slice` more positions. */
  step(slice) {
    if (this.done) return;
    const s = this.solver;
    // the budget; when it is spent, a share more for the first moves of lines that appear later
    const total = this.maxNodesTotal * (this.spent ? 1 + ANALYSIS_LIMITS.proofLateShare : 1);
    const limit = Math.min(total, s.nodes + Math.max(1, slice));
    s.maxNodes = limit;
    const opp = this.turn === 'r' ? 'w' : 'r';
    let asked = null;
    try {
      while (!this.done) {
        if (s.tables.r.size + s.tables.w.size > this.tableMax) {
          s.tables.r.clear();
          s.tables.w.clear();
        }
        asked = this.nextLine();
        if (asked) {
          const { code, m } = asked;
          const sign = solverKingSign(this.node, code);
          const child = sign ? null : s.child(this.node, code);
          if (sign > 0 || (child && child.result)) m.dead = true; // the game ends with this move: nothing to ask
          else if (sign < 0) this.refuted(code, 1, []);
          else if (s.attackerWins(child, m.checked + 1)) this.refuted(code, m.checked + 1, this.line('win', child, m.checked + 1));
          else m.checked++;
          s.maxNodes = limit; // line() has its own
        } else if (this.spent || this.n > this.maxN) {
          this.done = true;
          this.reason = this.spent ? 'budget' : 'cap';
        } else if (this.phase === 'win') {
          if (s.attackerWins(this.node, this.n)) this.found('win', this.turn);
          else this.phase = 'loss';
        } else if (s.defenderLoses(this.node, this.n, opp)) this.found('loss', opp);
        else {
          this.n++;
          this.phase = 'win';
        }
      }
    } catch (e) {
      if (!(e instanceof SolverError)) throw e;
      if (e.code === 'NO_MOVES') {
        if (asked) asked.m.dead = true; // only this move's answer depends on a position with no legal move
        else {
          this.done = true;
          this.reason = 'nomoves';
        }
      } else if (s.nodes >= total) {
        if (this.spent || !this.lines.length) {
          this.exhausted = true;
          this.done = true;
          this.reason = 'budget';
        }
        this.spent = true;
      }
    }
  }

  /** A result known from another position (AnalysisMemory): {kind, n, side, line: [{code, notation}]}. */
  adopt(result) {
    if (this.result) return;
    this.done = true;
    this.result = { ...result, moves: {} };
  }

  found(kind, side) {
    this.done = true;
    this.result = { kind, n: this.n, side, line: this.line(kind, this.node, this.n), moves: {} };
  }

  /**
   * After a proof: in how many moves each of these root moves ends in the proved side's King, when the solver finds it
   * within a small budget (for a loss the proof's n is a bound for every move in any case). Kept in result.moves.
   */
  proveMoves(codes) {
    if (!this.result || !this.solver) return;
    const s = this.solver;
    const { kind, n, moves } = this.result;
    for (const code of codes) {
      if (moves[code]) continue;
      s.maxNodes = s.nodes + 100000;
      const known = this.moves.get(code);
      try {
        if (kind === 'loss') {
          if (known && known.n) moves[code] = known.n;
          else if (solverKingSign(this.node, code) < 0) moves[code] = 1;
          else moves[code] = Math.min(n, s.minWin(s.child(this.node, code), n));
        } else {
          for (let k = n; k <= this.maxN && !moves[code]; k++) if (s.moveWins(this.node, code, k)) moves[code] = k;
        }
      } catch (e) {
        if (!(e instanceof SolverError)) throw e;
        if (kind === 'loss') moves[code] = n;
      }
    }
  }

  /**
   * The proved line: the winner's moves (a move that still forces the King in the moves left) and the loser's longest
   * defence (Solver.bestDefence), up to ANALYSIS_LIMITS.pvMoves moves. Empty if the budget runs out on the way.
   */
  line(kind, from, n) {
    const s = this.solver;
    s.maxNodes = s.nodes + 400000;
    const out = [];
    try {
      let node = from;
      let r = n;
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

/**
 * What is kept from one position to the next while the analysis board is open (in the worker): every proof found, by
 * position (the search's table is not kept: see AnalysisJob). A proof holds for the positions along its line as well, and a forced King found for
 * the side to move refutes the move that led there: so playing the move of a proved line, or stepping back from a
 * refuted one, shows the proof at once instead of an estimate.
 */
export class AnalysisMemory {
  constructor(max = 2000) {
    this.max = max;
    this.proofs = new Map(); // analysisPositionKey -> {kind, n, side, line: [{code, notation}]}
  }

  get(state) {
    return this.proofs.get(analysisPositionKey(state)) || null;
  }

  /** Keeps a proof for `state` and for the positions along its line (the best play of both sides). */
  add(state, { kind, n, side, line }) {
    let s = state;
    let p = { kind, n, side, line };
    for (;;) {
      const key = analysisPositionKey(s);
      if (!this.proofs.has(key)) this.proofs.set(key, p);
      if (!p.line.length) break;
      s = applyMove(s, p.line[0].notation);
      const left = p.kind === 'win' ? p.n - 1 : p.n; // the winner's moves still needed
      if (s.result || left < 1) break;
      p = { kind: p.kind === 'win' ? 'loss' : 'win', n: left, side, line: p.line.slice(1) };
    }
    while (this.proofs.size > this.max) this.proofs.delete(this.proofs.keys().next().value);
  }
}

export class AnalysisJob {
  /**
   * @param state  the position
   * @param o      {lines, timeMs (safety limit of searching time), ttMax, proofNodes, proofTableMax, memory
   *               (AnalysisMemory), id and posKey (the page's number of this search and its position: every snapshot
   *               carries them)}
   */
  constructor(state, o = {}) {
    const lim = { ...ANALYSIS_LIMITS.desktop, ...o };
    this.state = state;
    this.id = o.id === undefined ? null : o.id;
    this.posKey = o.posKey || analysisPositionKey(state);
    this.timeMs = lim.timeMs;
    this.linesAsked = lim.lines;
    this.classic = state.config.mode === 'basic';
    this.memory = o.memory || new AnalysisMemory();
    // An empty table for every position. The table of the position before already holds results one ply deeper than the
    // iterations here ask for, and the search takes them as they are: two neighbouring depths then came from the same
    // depth, their mean no longer cancelled the odd/even swing (estimateScore), and the evaluation jumped after a move
    // (ANALYSIS.md, "Jumps after playing the best move").
    this.search = new AnalysisSearch(state, { lines: lim.lines, ttMax: lim.ttMax });
    this.proof = new AnalysisProof(state, { maxNodes: lim.proofNodes, tableMax: lim.proofTableMax });
    const known = this.classic ? this.memory.get(state) : null;
    if (known) this.proof.adopt(known);
    this.elapsed = 0;
    this.stopped = null; // null while running, else 'limit' | 'proof' | 'done'
    this.proofRate = 50; // positions per millisecond, measured as it goes
    this.looked = new Set(); // root moves whose position after them was looked up in the memory
  }

  /** One time slice (sliceMs of searching). Returns true if anything the page shows has changed. */
  run(now, sliceMs = 50) {
    if (this.stopped) return false;
    const t0 = now();
    const proofMs = this.proof.done ? 0 : sliceMs * ANALYSIS_LIMITS.proofShare;
    let changed = this.search.step(now, t0 + sliceMs - proofMs);
    changed = this.proveLines() || changed;
    if (!this.proof.done) {
      const p0 = now();
      const n0 = this.proof.nodes;
      this.proof.step(Math.max(500, Math.round(this.proofRate * proofMs)));
      const dt = now() - p0;
      if (dt > 0 && this.proof.nodes > n0) this.proofRate = Math.max(5, Math.min(5000, (this.proof.nodes - n0) / dt));
      if (this.proof.done) changed = true;
      changed = this.takeProofs() || changed;
    }
    this.elapsed += now() - t0;
    if (this.proof.result && this.search.depth > 0) this.finishProof();
    else if (this.search.done && this.proof.done && !this.proof.result) this.stopped = 'done';
    else if (this.elapsed >= this.timeMs) this.stopped = 'limit';
    return changed || Boolean(this.stopped);
  }

  /** The lines' first moves go to the proof search (from depth 2 on), or are known from the memory. */
  proveLines() {
    if (!this.classic || this.proof.result || this.search.depth < 2) return false;
    const codes = this.search.lines.map((l) => l.code);
    for (const code of codes) {
      if (this.looked.has(code)) continue;
      this.looked.add(code);
      const child = applyMove(this.state, analysisNotation(this.search.root, code));
      const p = child.result ? null : this.memory.get(child);
      if (p && p.kind === 'win') this.proof.refuted(code, p.n, p.line);
    }
    this.proof.setLines(codes);
    return this.takeProofs();
  }

  /** Newly refuted moves: the search drops them, the memory keeps them. When every move is refuted, so is the position. */
  takeProofs() {
    const codes = this.proof.fresh.splice(0);
    for (const code of codes) {
      const m = this.proof.move(code);
      this.search.refute(code, m.n, m.line);
      const child = applyMove(this.state, analysisNotation(this.search.root, code));
      if (!child.result) this.memory.add(child, { kind: 'win', n: m.n, side: child.turn, line: m.line });
    }
    const all = this.search.refuted;
    if (codes.length && !this.proof.result && all.size === this.search.rootMoves.length) {
      const [code, worst] = [...all].sort((a, b) => b[1].n - a[1].n)[0];
      const line = [{ code, notation: analysisNotation(this.search.root, code) }].concat(worst.line).slice(0, ANALYSIS_LIMITS.pvMoves);
      this.proof.adopt({ kind: 'loss', n: worst.n, side: this.state.turn === 'r' ? 'w' : 'r', line });
    }
    return codes.length > 0;
  }

  /** The position is proved: each line's own number of moves, and the memory. */
  finishProof() {
    this.stopped = 'proof';
    this.proof.proveMoves(this.search.lines.map((l) => l.code));
    this.memory.add(this.state, this.proof.result);
  }

  /**
   * The one result object of this position and this search (plain data: it goes through postMessage). The bar, the
   * label, the lines and the arrows are all derived from it (src/analysis-display.js, analysisScreen).
   *   id, posKey   which search of which position it belongs to
   *   lines        best first: {code, notation, score, pv, lost?: n (proved: allows the opponent a King within n),
   *                won?: n (proved: forces a King within n)}
   *   refuted      every root move refuted so far: [{notation, n, was: the search's score for it before, pv}],
   *                also those no longer among the lines
   *   proof        null, or {kind: 'win' | 'loss', n, side, line}: the whole position is decided
   */
  snapshot() {
    const nodes = this.search.nodes + this.proof.nodes;
    const p = this.proof.result;
    const known = (code) => (p && p.moves[code] ? (p.kind === 'win' ? { won: p.moves[code] } : { lost: p.moves[code] }) : {});
    return {
      id: this.id,
      posKey: this.posKey,
      depth: this.search.depth,
      nodes,
      nps: this.elapsed > 0 ? Math.round((nodes * 1000) / this.elapsed) : 0,
      elapsedMs: Math.round(this.elapsed),
      lines: this.search.lines.map((l) => ({ code: l.code, notation: l.notation, score: l.score, pv: l.pv.map((x) => x.notation), ...(l.lost ? { lost: l.lost, was: l.was } : {}), ...known(l.code) })),
      refuted: [...this.search.refuted.keys()].map((code) => this.search.lostLine(code)).map((l) => ({ notation: l.notation, n: l.lost, was: l.was, pv: l.pv.map((x) => x.notation) })),
      estimateScore: this.search.estimateScore,
      history: this.search.history.slice(),
      proof: p ? { kind: p.kind, n: p.n, side: p.side, line: p.line.map((x) => x.notation) } : null,
      proofDone: this.proof.done,
      stopped: this.stopped,
      noMoves: this.search.rootMoves.length === 0,
      linesAsked: this.linesAsked,
    };
  }
}

/** May the page take this answer of the worker? Only one of the search it is waiting for now, about its position. */
export function analysisAccept(run, msg) {
  if (!run || !msg || msg.id !== run.id) return false;
  const d = msg.data;
  return !d || ((d.id === undefined || d.id === null || d.id === run.id) && (!d.posKey || d.posKey === run.posKey));
}

/**
 * The page's memory of analyses, by position (analysisPositionKey in src/analysis-tree.js), for the session: stepping
 * back to a position shows its last analysis at once. A newer result replaces a kept one only if it is at least as
 * deep, or proved, or final, or asked for more lines, or from the same search; the oldest entries go above `max`.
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
    if (old && old.carried && !data.carried) {
      // the evaluation carried over from the position before (analysisCarry) stays until the search here has looked as
      // far, or as long; the speed shown is the search's own
      if (!data.proof && !data.stopped && !data.noMoves && data.depth < old.depth && data.elapsedMs < old.carryMs) {
        this.map.set(key, { ...old, nps: data.nps, nodes: data.nodes });
        return this.map.get(key);
      }
      this.map.delete(key);
      this.map.set(key, data);
      return data;
    }
    // more lines asked for than the kept result has: the new result, even if shallower (otherwise a deeper one-line
    // result would hide the extra lines until the new search got deeper still, which it often never did)
    const more = Boolean(old) && (data.linesAsked || 1) > (old.linesAsked || 1);
    const same = Boolean(old) && Boolean(data.id) && old.id === data.id; // the same search: what it says now counts
    const better = !old || Boolean(data.proof) || (!old.proof && (same || more || data.depth > old.depth || (data.depth === old.depth && (Boolean(data.stopped) || data.lines.length >= old.lines.length))));
    const kept = better ? data : old;
    this.map.delete(key);
    this.map.set(key, kept);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return kept;
  }

  /**
   * The position after `move` turned out to be a forced King within n for its side to move: the kept result of the
   * position before it learns that the move is refuted, and is no longer final (the engine looks for a better move).
   * `pv`: the move and the proved line after it.
   */
  refute(key, move, n, pv) {
    const old = this.map.get(key);
    if (!old || old.proof || (old.refuted || []).some((r) => r.notation === move)) return;
    this.map.set(key, { ...old, refuted: (old.refuted || []).concat({ notation: move, n, pv, was: (old.lines.find((l) => l.notation === move) || { score: null }).score }), stopped: null, reopened: true });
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
