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
 *    A King that the search has found (setClaim) is checked before anything else, trying the search's own moves first:
 *    that takes a few thousand positions where the question asked from scratch takes millions.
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
  /** checking the Kings the search has found (setClaim): this share of the budget, on top of it */
  proofClaimShare: 0.5,
  /** after a proof, the other lines (stepOthers): this share of the budget in all, and at most so many positions per move */
  proofOthersShare: 0.25,
  proofOtherNodes: 100000,
  /**
   * lines 2 and 3 beside a proved forced King (their moves need not win): the search goes on to this depth for them, a
   * King for the opponent after them is looked for only up to this many moves (further only where the search has seen
   * one), and all of it within this time (ms)
   */
  extraDepth: 6,
  extraProofN: 3,
  extraMs: 1500,
  /** after playing a line: from this depth on the new search fills lines 2 and 3 below the evaluation carried over */
  carryLinesDepth: 4,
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
    this.won = new Map(); // root move -> {n, line}: proved to force a King within n moves (win())
    this.extraDepth = 0; // after a proved win: search the other lines up to this depth (searchOthers)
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

  /**
   * Beside a proved win: the score the other lines' estimates are based on, the same mean for the best line that is
   * not a proved win.
   */
  get othersScore() {
    const open = (l) => !this.won.has(l.code) && !this.refuted.has(l.code);
    const now = this.lines.find(open);
    if (!now) return null;
    const before = this.prevLines.find(open);
    if (!before || Math.abs(now.score) > MATE_NEAR || Math.abs(before.score) > MATE_NEAR) return now.score;
    return (now.score + before.score) / 2;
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
    if (this.extraDepth) {
      // beside a proved win: look for a better line in its place, unless the search had given the move up anyway. The
      // table is kept: it holds nothing deeper than the last depth, and with it the repeated depth costs little
      if (was.score < -MATE_NEAR) return;
      if (this.done) this.repeat = true;
      this.done = false;
      return;
    }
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

  /** The root move `code` is proved to force a King within n moves: it is not searched any more and stays on top. */
  win(code, n, line = []) {
    if (this.won.has(code)) return;
    this.won.set(code, { n, line });
    this.prev.set(code, MATE - 2 * n + 1);
    this.iter = null; // the others were compared without it
    this.lines = [this.wonLine(code)].concat(this.lines.filter((l) => l.code !== code)).sort((a, b) => b.score - a.score).slice(0, this.k);
  }

  wonLine(code) {
    const { n, line } = this.won.get(code);
    const notation = analysisNotation(this.root, code);
    return { code, notation, score: MATE - 2 * n + 1, pv: line.length ? line : [{ code, notation }], won: n };
  }

  /** After a proved win the search goes on, up to `depth`, for the lines that are not proved. */
  searchOthers(depth) {
    this.extraDepth = depth;
    this.done = this.othersDone();
  }

  othersDone() {
    return this.depth >= this.extraDepth || this.lines.every((l) => Math.abs(l.score) > MATE_NEAR);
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
      if (this.refuted.has(m) || this.won.has(m)) {
        const known = this.won.has(m) ? this.wonLine(m) : this.lostLine(m);
        it.scores.set(m, known.score);
        if (it.top.length < this.k || known.score > it.top[this.k - 1].score) this.keepLine(it, known);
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
    if (this.extraDepth) {
      this.done = this.othersDone();
      return;
    }
    const allKings = this.lines.length > 0 && this.lines.every((l) => Math.abs(l.score) > MATE_NEAR);
    // stop: the deepest iteration, a forced King found for the side to move (as the bot does), or every line ends in a King
    if (this.depth >= ANALYSIS_LIMITS.maxDepth || this.lines[0].score > MATE_NEAR || allKings) this.done = true;
  }
}

/**
 * The puzzle solver with a better first guess: where `guide` (the search's table) holds a move that leads to a King, the
 * attacker tries that move first. Only the order changes, so the answers are as exact as without it.
 */
class AnalysisGuidedSolver extends Solver {
  orderAttack(node, moves, n) {
    const ordered = super.orderAttack(node, moves, n);
    const e = this.guide ? this.guide.get(ttKey(node)) : null;
    const i = e && e.score > MATE_NEAR ? ordered.indexOf(e.move) : -1;
    return i > 0 ? [e.move].concat(ordered.slice(0, i), ordered.slice(i + 1)) : ordered;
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
    // {kind: 'win' | 'loss', n, side: the colour that forces the King, line: [{code, notation}], others: root move ->
    //  {n, line}: a win: the other moves that force a King, a loss: in how many moves this move loses (stepOthers)}
    this.result = null;
    this.claim = null; // a King found by the search, to be checked first (setClaim)
    this.claims = new Map(); // every claim so far, by kind, number of moves and move
    this.claimNodes = 0; // positions used for claims
    this.others = null; // what stepOthers still has to look at
    this.othersNodes = 0;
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
    this.solver = new AnalysisGuidedSolver({ history: 'strict', maxNodes: 0 });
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

  /**
   * The search has found a forced King: {kind: 'win' | 'loss', n, code: its best move, pv: its line [{code, notation}],
   * table: its table}. A search score is not a proof (its table ignores Ko and repetition), so it is checked at once,
   * before every other question and also when their budget is spent. Until then it is only an estimate on the screen.
   */
  setClaim({ kind, n, code, pv, table }) {
    if (this.result || !this.solver) return;
    const key = `${kind}${n}:${code}`;
    let c = this.claims.get(key);
    if (!c) this.claims.set(key, (c = { kind, n, code, pv, table, dead: false }));
    if (c.dead) return;
    this.claim = c;
    this.done = false;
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

  /** The next question about a root move: does it allow the opponent a King within one move more than asked so far? */
  ask(code, m) {
    const s = this.solver;
    const sign = solverKingSign(this.node, code);
    const child = sign ? null : s.child(this.node, code);
    if (sign > 0 || (child && child.result)) m.dead = true; // the game ends with this move: nothing to ask
    else if (sign < 0) this.refuted(code, 1, []);
    else if (s.attackerWins(child, m.checked + 1)) this.refuted(code, m.checked + 1, this.line('win', child, m.checked + 1));
    else m.checked++;
  }

  /** Works through at most `slice` more positions. */
  step(slice) {
    if (this.done) return;
    const s = this.solver;
    // the budget; when it is spent, a share more for the first moves of lines that appear later
    const end = s.nodes + Math.max(1, slice);
    if (this.claim && !this.checkClaim(end)) return;
    const total = this.maxNodesTotal * (this.spent ? 1 + ANALYSIS_LIMITS.proofLateShare : 1) + this.claimNodes;
    const limit = Math.min(total, end);
    s.maxNodes = limit;
    const opp = this.turn === 'r' ? 'w' : 'r';
    let asked = null;
    try {
      while (!this.done) {
        if (this.exhausted) {
          this.done = true; // only a claim was left to look at
          this.reason = 'budget';
          break;
        }
        if (s.tables.r.size + s.tables.w.size > this.tableMax) {
          s.tables.r.clear();
          s.tables.w.clear();
        }
        asked = this.nextLine();
        if (asked) {
          this.ask(asked.code, asked.m);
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

  /** Checks the search's claim up to the solver's position count `end`; true when the claim is settled. */
  checkClaim(end) {
    const s = this.solver;
    const c = this.claim;
    const from = s.nodes;
    const left = this.maxNodesTotal * ANALYSIS_LIMITS.proofClaimShare - this.claimNodes;
    const opp = this.turn === 'r' ? 'w' : 'r';
    let holds = false;
    s.maxNodes = Math.min(end, from + left);
    s.guide = c.table;
    try {
      holds = c.kind === 'win' ? s.moveWins(this.node, c.code, c.n) : s.defenderLoses(this.node, c.n, opp);
    } catch (e) {
      if (!(e instanceof SolverError)) throw e;
      if (e.code === 'BUDGET' && s.nodes - from < left) {
        this.claimNodes += s.nodes - from;
        return false; // goes on in the next slice (the solver's table keeps what was found)
      }
    }
    this.claimNodes += s.nodes - from;
    this.claim = null;
    c.dead = !holds;
    if (holds) this.found(c.kind, c.kind === 'win' ? this.turn : opp, c.n, this.claimLine(c.kind, this.node, c.n, c.pv));
    s.guide = null;
    return true;
  }

  /** A result known from another position (AnalysisMemory): {kind, n, side, line: [{code, notation}], others}. */
  adopt(result) {
    if (this.result) return;
    this.done = true;
    this.claim = null;
    this.result = { ...result, others: new Map(result.others || []) };
  }

  found(kind, side, n = this.n, line = this.line(kind, this.node, n)) {
    this.done = true;
    this.claim = null;
    this.result = { kind, n, side, line, others: new Map() };
  }

  /**
   * After a proof, what the other lines are worth: `lines` are the search's lines, `rootMoves` every legal move, `table`
   * the search's table, `wanted` the number of lines asked for. A win: which other moves force a King as well (every move
   * is asked, until there are enough lines; not at all for one line). A loss: in how many moves each line loses (the
   * proof's n is a bound for all of them in any case).
   */
  startOthers(lines, rootMoves, table, wanted) {
    this.wanted = wanted;
    const { kind, n, line, others } = this.result;
    const best = line.length ? line[0].code : -1;
    const items = [];
    const add = (code, k, pv = null) => code !== best && !others.has(code) && items.push({ code, k, pv, nodes: 0 });
    if (kind === 'loss') {
      for (const l of lines) {
        const k = -analysisKingDistance(l.score);
        if (k > 0 && k < n) add(l.code, k);
        add(l.code, 0);
      }
    } else if ((!line.length && !others.size) || (this.result.searched || 1) < wanted) {
      const open = rootMoves.filter((code) => !(this.moves.has(code) && this.move(code).n));
      for (const l of lines) if (analysisKingDistance(l.score) >= n) add(l.code, analysisKingDistance(l.score), l.pv);
      for (const code of open) add(code, n);
      for (const l of lines) if (open.includes(l.code)) for (let k = n + 1; k <= Math.min(this.maxN, n + 2); k++) add(l.code, k);
    }
    this.others = items;
    this.othersTable = table;
  }

  /** Works through at most `slice` positions of what startOthers left to do. True if something new is known. */
  stepOthers(slice) {
    const s = this.solver;
    const { kind, n, line, others } = this.result;
    const end = s.nodes + slice;
    const budget = this.maxNodesTotal * ANALYSIS_LIMITS.proofOthersShare;
    const known = others.size;
    s.guide = this.othersTable;
    while (this.others.length && s.nodes < end) {
      const it = this.others[0];
      const enough = kind === 'win' && others.size + (line.length ? 1 : 0) >= this.wanted;
      if (enough || this.othersNodes >= budget) {
        this.others = [];
        break;
      }
      const from = s.nodes;
      let k = 0;
      let settled = true;
      if (!others.has(it.code)) {
        s.maxNodes = Math.min(end, from + ANALYSIS_LIMITS.proofOtherNodes - it.nodes);
        try {
          if (kind === 'win') k = s.moveWins(this.node, it.code, it.k) ? it.k : 0;
          else if (solverKingSign(this.node, it.code) < 0) k = 1;
          else if (this.moves.has(it.code) && this.move(it.code).n) k = this.move(it.code).n;
          else if (it.k) k = s.attackerWins(s.child(this.node, it.code), it.k) ? it.k : 0;
          else k = Math.min(n, s.minWin(s.child(this.node, it.code), n));
        } catch (e) {
          if (!(e instanceof SolverError)) throw e;
          settled = e.code !== 'BUDGET' || it.nodes + s.nodes - from >= ANALYSIS_LIMITS.proofOtherNodes;
        }
        if (k) others.set(it.code, { n: k, line: kind === 'win' ? this.claimLine('win', this.node, k, it.pv || [{ code: it.code }]) : [] });
      }
      it.nodes += s.nodes - from;
      this.othersNodes += s.nodes - from;
      if (settled) this.others.shift();
    }
    s.guide = null;
    if (!this.others.length) this.result.searched = Math.max(this.result.searched || 1, this.wanted);
    return others.size > known;
  }

  /**
   * Beside a proved win: the search's `lines` that are not proved. Do they allow the opponent a King within extraProofN
   * moves, or within the number the search has seen? A line where the search has seen a King for the side to move goes to
   * stepOthers. Works through at most `slice` positions, per line at most proofOtherNodes. True when nothing is left to ask.
   */
  stepUnproved(lines, slice) {
    const s = this.solver;
    const end = s.nodes + slice;
    for (const { code, score, pv } of lines) {
      const m = this.move(code);
      const seen = analysisKingDistance(score);
      if (seen > 0 && !m.claimed) {
        m.claimed = true;
        this.others.push({ code, k: Math.max(seen, this.result.n), pv, nodes: 0 });
      }
      while (!m.n && !m.dead && (m.checked < ANALYSIS_LIMITS.extraProofN || -seen > m.checked)) {
        const from = s.nodes;
        const left = ANALYSIS_LIMITS.proofOtherNodes - (m.extra || 0);
        if (from >= end) return false;
        s.maxNodes = Math.min(end, from + left);
        if (m.checked >= ANALYSIS_LIMITS.extraProofN) m.checked = -seen - 1; // only the number the search has seen
        s.guide = this.othersTable;
        try {
          this.ask(code, m);
        } catch (e) {
          if (!(e instanceof SolverError)) throw e;
          if (e.code !== 'BUDGET' || s.nodes - from >= left) m.dead = true; // too large: the estimate stays
        } finally {
          s.guide = null;
        }
        m.extra = (m.extra || 0) + s.nodes - from;
      }
    }
    return true;
  }

  /**
   * The line of a King that was proved with the search's help: along `pv` and then the search's table. Every move of the
   * winner is checked to force the King in the moves left; the line ends where that is not known cheaply.
   */
  claimLine(kind, from, n, pv) {
    const s = this.solver;
    const out = [];
    let node = from;
    let r = n;
    let winnerToMove = kind === 'win';
    let along = true;
    s.maxNodes = s.nodes + 20000;
    try {
      while (out.length < ANALYSIS_LIMITS.pvMoves && r >= 1 && !node.result) {
        const legal = searchMoves(node);
        const e = s.guide ? s.guide.get(ttKey(node)) : null;
        const next = along && pv[out.length] ? pv[out.length].code : -1;
        const tries = [next, e ? e.move : -1].concat(winnerToMove ? legal.filter((m) => solverKingSign(node, m) > 0) : []);
        const good = (m) => legal.includes(m) && (!winnerToMove || s.moveWins(node, m, r));
        const code = tries.find(good);
        if (code === undefined) break;
        along = along && code === next;
        out.push({ code, notation: analysisNotation(node, code) });
        if (winnerToMove) r--;
        node = s.child(node, code);
        winnerToMove = !winnerToMove;
      }
    } catch (err) {
      if (!(err instanceof SolverError)) throw err;
    }
    return out;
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

  /** What was found about the other moves of a proved position (AnalysisProof.stepOthers), for the next visit. */
  addOthers(state, result) {
    const p = this.get(state);
    if (p && p.kind === result.kind && p.n === result.n) this.proofs.set(analysisPositionKey(state), { ...p, line: result.line, others: new Map(result.others), searched: result.searched });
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
    this.extraMs = 0; // time spent on lines 2 and 3 beside a proved win (stepExtra)
    this.complete = false; // the position is proved and the other lines are finished
    this.looked = new Set(); // root moves whose position after them was looked up in the memory
  }

  /** One time slice (sliceMs of searching). Returns true if anything the page shows has changed. */
  run(now, sliceMs = 50) {
    if (this.stopped) return false;
    const t0 = now();
    let changed = false;
    if (this.proof.others) changed = this.stepOthers(now, sliceMs);
    else {
      // a finished search leaves the whole slice to the proof
      const proofMs = () => (this.proof.done ? 0 : sliceMs * (this.search.done ? 1 : ANALYSIS_LIMITS.proofShare));
      changed = this.search.step(now, t0 + sliceMs - proofMs());
      changed = this.proveLines() || changed;
      if (!this.proof.done) {
        const p0 = now();
        const n0 = this.proof.nodes;
        this.proof.step(Math.max(500, Math.round(this.proofRate * proofMs())));
        const dt = now() - p0;
        if (dt > 0 && this.proof.nodes > n0) this.proofRate = Math.max(5, Math.min(5000, (this.proof.nodes - n0) / dt));
        if (this.proof.done) changed = true;
        changed = this.takeProofs() || changed;
      }
      if (this.proof.result && this.search.depth > 0) {
        // shown at once; what the other moves are worth follows in the next slices, if it takes longer than a moment
        this.memory.add(this.state, this.proof.result);
        this.startOthers();
        this.stepOthers(now, sliceMs / 5);
        changed = true;
      } else if (this.search.done && this.proof.done && !this.proof.result) this.stopped = 'done';
    }
    this.elapsed += now() - t0;
    if (!this.stopped && this.elapsed >= this.timeMs) {
      this.stopped = this.proof.result ? 'proof' : 'limit';
      if (this.proof.result) this.complete = true; // no time left for the other lines
    }
    return changed || Boolean(this.stopped);
  }

  /** The position is proved: what is still to be done for the other lines on the screen. */
  startOthers() {
    const p = this.proof.result;
    const wanted = this.search.k;
    if (p.kind === 'win' && wanted > 1) {
      if (p.line.length) this.search.win(p.line[0].code, p.n, p.line);
      for (const [code, w] of p.others) this.search.win(code, w.n, w.line);
      this.search.searchOthers(ANALYSIS_LIMITS.extraDepth);
    }
    this.proof.startOthers(this.search.lines, this.search.rootMoves, this.search.table, wanted);
  }

  /** One slice for the other lines of a proved position; at its end the analysis stops. */
  stepOthers(now, ms) {
    const t0 = now();
    const win = this.proof.result.kind === 'win' && this.search.k > 1;
    let changed = false;
    if (win) {
      if (!this.search.done) changed = this.search.step(now, t0 + ms / 2);
      const open = this.search.lines.filter((l) => !l.won && !l.lost);
      const asked = this.proof.stepUnproved(open, Math.max(500, Math.round((this.proofRate * ms) / 4)));
      changed = this.takeProofs() || changed; // a refuted line may send the search on
      this.asked = asked && this.search.done;
    }
    if (this.proof.others.length || !win) changed = this.proof.stepOthers(Math.max(500, Math.round(this.proofRate * (win ? ms / 4 : ms)))) || changed;
    if (win) {
      for (const [code, w] of this.proof.result.others) {
        if (this.search.won.has(code)) continue;
        this.search.win(code, w.n, w.line);
        this.asked = false; // the lines have changed
      }
      this.extraMs += now() - t0;
      if (this.extraMs >= ANALYSIS_LIMITS.extraMs) this.complete = true;
    }
    if (!this.proof.others.length && (!win || (this.asked && this.search.done))) this.complete = true;
    if (this.complete) {
      this.stopped = 'proof';
      this.memory.addOthers(this.state, this.proof.result);
    }
    return changed;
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
    const top = this.search.lines[0];
    const king = top && !top.lost ? analysisKingDistance(top.score) : 0;
    if (king) this.proof.setClaim({ kind: king > 0 ? 'win' : 'loss', n: Math.abs(king), code: top.code, pv: top.pv, table: this.search.table });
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

  /**
   * The one result object of this position and this search (plain data: it goes through postMessage). The bar, the
   * label, the lines and the arrows are all derived from it (src/analysis-display.js, analysisScreen).
   *   id, posKey   which search of which position it belongs to
   *   lines        best first: {code, notation, score, pv, lost?: n (proved: allows the opponent a King within n),
   *                won?: n (proved: forces a King within n)}
   *   refuted      every root move refuted so far: [{notation, n, was: the search's score for it before, pv}],
   *                also those no longer among the lines
   *   proof        null, or {kind: 'win' | 'loss', n, side, line, winners, open}: the whole position is decided. winners
   *                (a win): the other moves proved to force a King too, [{notation, n, pv}]; open: the other lines are
   *                not finished. Beside a win estimateScore is that of the best line that is not proved to win
   */
  snapshot() {
    const nodes = this.search.nodes + this.proof.nodes;
    const p = this.proof.result;
    const known = (code) => (p && p.others.has(code) ? { [p.kind === 'win' ? 'won' : 'lost']: p.others.get(code).n } : {});
    const winners = p && p.kind === 'win' ? [...p.others].map(([code, w]) => ({ notation: analysisNotation(this.search.root, code), n: w.n, pv: w.line.map((x) => x.notation) })) : [];
    return {
      id: this.id,
      posKey: this.posKey,
      depth: this.search.depth,
      nodes,
      nps: this.elapsed > 0 ? Math.round((nodes * 1000) / this.elapsed) : 0,
      elapsedMs: Math.round(this.elapsed),
      lines: this.search.lines.map((l) => ({ code: l.code, notation: l.notation, score: l.score, pv: l.pv.map((x) => x.notation), ...(l.lost ? { lost: l.lost, was: l.was } : {}), ...known(l.code) })),
      refuted: [...this.search.refuted.keys()].map((code) => this.search.lostLine(code)).map((l) => ({ notation: l.notation, n: l.lost, was: l.was, pv: l.pv.map((x) => x.notation) })),
      estimateScore: p && p.kind === 'win' ? this.search.othersScore : this.search.estimateScore,
      history: this.search.history.slice(),
      proof: p ? { kind: p.kind, n: p.n, side: p.side, line: p.line.map((x) => x.notation), winners, open: !this.complete } : null,
      proofDone: this.proof.done,
      stopped: this.stopped,
      noMoves: this.search.rootMoves.length === 0,
      linesAsked: this.linesAsked,
    };
  }
}

/**
 * Lines 2 and 3 below an evaluation carried over (analysisCarry), from the new search `data` once it is deep enough:
 * never above the line carried over, which is the better informed one. {} while there is nothing to add.
 */
function analysisCarryLines(old, data) {
  if (data.depth < ANALYSIS_LIMITS.carryLinesDepth || (data.linesAsked || 1) < 2 || !data.lines.length) return {};
  const king = (x) => Math.abs(x) > MATE_NEAR;
  const [first] = old.lines;
  const top = king(first.score) ? first.score : old.estimateScore;
  // each score moved as analysisEstimateOf does for its own result, then back by what it does for the carried one
  const own = (x) => (king(x) || king(data.lines[0].score) || typeof data.estimateScore !== 'number' ? x : x + data.estimateScore - data.lines[0].score);
  const back = king(first.score) ? 0 : old.estimateScore - first.score;
  const more = data.lines.filter((l) => l.notation !== first.notation).map((l) => {
    const e = Math.min(own(l.score), top);
    return { ...l, score: king(e) ? e : e - back };
  });
  return { lines: [first].concat(more), refuted: data.refuted, linesAsked: data.linesAsked };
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
      const lost = (data.refuted || []).some((r) => r.notation === old.lines[0].notation); // the move carried over loses
      if (!lost && !data.proof && !data.stopped && !data.noMoves && data.depth < old.depth && data.elapsedMs < old.carryMs) {
        this.map.set(key, { ...old, nps: data.nps, nodes: data.nodes, ...analysisCarryLines(old, data) });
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
    let kept = better ? data : old;
    // a new search that ended without finding the known proof again: the proof stays, and nothing more will be found
    if (!better && old.proof && data.stopped) kept = { ...old, lines: more ? data.lines : old.lines, estimateScore: more ? data.estimateScore : old.estimateScore, linesAsked: Math.max(old.linesAsked || 1, data.linesAsked || 1), proof: { ...old.proof, open: false } };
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

  /**
   * Nothing more to do for this position: the search finished or reached its limit, or the position is proved, with
   * enough lines.
   */
  isFinal(key, lines) {
    const d = this.map.get(key);
    return Boolean(d && ((d.proof && !d.proof.open && (d.linesAsked || 1) >= lines) || (!d.proof && (d.stopped === 'done' || d.stopped === 'limit') && d.linesAsked >= lines)));
  }

  clear() {
    this.map.clear();
  }
}
