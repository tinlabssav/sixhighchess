import { searchRoot, searchMoves, searchApply, searchSeenCount, searchMoveObject, reachTargets, formatMove, KING_HEIGHT } from './engine.js';

/**
 * Puzzle proof search (Classic only). Pure: no DOM, no timers, no randomness. Shared by the miner
 * (scripts/puzzles-mine.mjs), the verifier (scripts/puzzles-verify.mjs) and the Puzzles screen (src/puzzles.js, ui.js).
 *
 * This is not the bot: there is no evaluation and no pruning that could be wrong. It is an exhaustive AND-OR search over
 * legal moves (the engine's search interface, so the same rules as the game): at the attacker's nodes one move that
 * works is enough, at the defender's nodes every legal move must fail. A transposition table only speeds it up.
 *
 * "Win in n": the attacker (the side to move at the root of the question) builds a King with its own colour on top
 * within n of its own moves, whatever the defender does. A King with the other colour on top wins for the other side
 * (Classic rule), a repetition draw is not a win, so both end a line without a win for the attacker.
 *
 * Two kinds of history handling:
 *  - 'strict' (default): the real rules. Ko and the threefold repetition draw are applied exactly as in a game, with
 *    the history of the game the position came from. The table key includes the previous position (Ko), and a result is
 *    stored or read only where no position of the line (game history included) has occurred twice, so a repetition
 *    can never make a stored result wrong (see PUZZLES.md, "Proof search").
 *  - 'free': the same rules without Ko and without the repetition draw. A puzzle is accepted only if both give the same
 *    answer along its solution, which is how "the solution does not involve Ko or repetition" is checked.
 *
 * A position where the side to move has no legal move (a pending rules question, BOT.md) is never judged: it counts as
 * unknown (three-valued logic), and a question whose answer depends on one stops with SolverError code 'NO_MOVES';
 * callers drop the puzzle (or treat the move being checked as not proved).
 * With maxNodes set, the search stops with code 'BUDGET' when it has visited that many positions.
 */

export const SOLVER_VERSION = 1;

export class SolverError extends Error {
  /** @param {'NO_MOVES'|'BUDGET'|'MODE'} code */
  constructor(code, message) {
    super(message || code);
    this.name = 'SolverError';
    this.code = code;
  }
}

/** Does this move code build a King? +1: with the mover's colour on top, -1: the other colour's, 0: no King. */
export function solverKingSign(node, code) {
  const k = code & 7;
  if (k === 0) return 0;
  const to = (code >> 3) & 63;
  if (node.cells[to].length + k < KING_HEIGHT) return 0;
  const src = node.cells[code >> 9];
  return src[src.length - 1] === node.turn ? 1 : -1;
}

/** Can a tower with `colour` on top build a King now? (King moves are never refused by Ko.) */
export function solverHasKingMove(node, colour) {
  const { cells } = node;
  const size = node.config.size;
  for (let i = 0; i < cells.length; i++) {
    const h = cells[i].length;
    if (h === 0 || h > 5 || cells[i][h - 1] !== colour) continue;
    const t = reachTargets(cells, size, i);
    for (let j = 0; j < t.length; j++) if (cells[t[j]].length + h >= KING_HEIGHT) return true;
  }
  return false;
}

/** The side to move has no legal move (and the game is not over). Cheap when a disk can be placed. */
export function solverStuck(node) {
  if (node.result) return false;
  if (node.reserve[node.turn] > 0 && node.cells.includes('')) return false;
  return searchMoves(node).length === 0;
}

export class Solver {
  /**
   * @param {object} [o]
   * @param {'strict'|'free'} [o.history] see above
   * @param {number} [o.maxNodes] stop with SolverError('BUDGET') after this many positions (default: no limit)
   */
  constructor({ history = 'strict', maxNodes = Infinity } = {}) {
    this.history = history;
    this.maxNodes = maxNodes;
    this.nodes = 0;
    this.tables = { r: new Map(), w: new Map() }; // per attacker colour: key -> {lo, hi}
    this.sawDirty = false;
    this.killers = [];
  }

  /** A search node for an engine state (the game's history included in 'strict'). */
  root(state) {
    if (state.config.mode !== 'basic') throw new SolverError('MODE', 'The puzzle solver handles Classic only.');
    const node = searchRoot(state);
    if (this.history === 'free') {
      node.config = { ...node.config, drawOnThreefold: false };
      node.prevCells = null;
      node.prevTurn = null;
      node.rootSeen = {};
      node.pk = '';
      node.hc = true;
    } else {
      node.pk = state.prevKey || '';
      let clean = true;
      for (const k in node.rootSeen) if (node.rootSeen[k] > 1) clean = false;
      node.hc = clean;
    }
    return node;
  }

  /** The child node after a move code. */
  child(node, code) {
    if (++this.nodes > this.maxNodes) throw new SolverError('BUDGET');
    const c = searchApply(node, code);
    if (this.history === 'free') {
      c.prevCells = null;
      c.prevTurn = null;
      c.parent = null;
      c.pk = '';
      c.hc = true;
    } else {
      c.pk = node.key;
      c.hc = node.hc && searchSeenCount(c) === 1;
      if (!c.hc) this.sawDirty = true;
    }
    return c;
  }

  /** Legal moves of a node; a node that is not over and has none (stuck) stops a question about it (NO_MOVES). */
  moves(node) {
    const m = searchMoves(node);
    if (m.length === 0 && !node.result) throw new SolverError('NO_MOVES', 'A position with no legal move was reached.');
    return m;
  }

  key(node) {
    return this.history === 'free' ? node.key : `${node.key}/${node.pk}`;
  }

  probe(attacker, node) {
    if (!node.hc) return null;
    return this.tables[attacker].get(this.key(node)) || null;
  }

  store(attacker, node, n, win) {
    if (!node.hc || win === null) return;
    const t = this.tables[attacker];
    const k = this.key(node);
    let e = t.get(k);
    if (!e) t.set(k, (e = { lo: 0, hi: Infinity }));
    if (win) e.hi = Math.min(e.hi, n);
    else e.lo = Math.max(e.lo, n);
  }

  /**
   * True if the side to move (the attacker) at `node` forces a King within n of its moves (n >= 1), false if not.
   * Throws SolverError('NO_MOVES') when the answer depends on a position where the side to move has no legal move.
   */
  attackerWins(node, n) {
    const r = this.aw(node, n);
    if (r === null) throw new SolverError('NO_MOVES', 'The answer depends on a position with no legal move.');
    return r;
  }

  /** True if `attacker` (not to move) forces a King within n of its moves (n >= 1) whatever the side to move does. */
  defenderLoses(node, n, attacker) {
    const r = this.dl(node, n, attacker);
    if (r === null) throw new SolverError('NO_MOVES', 'The answer depends on a position with no legal move.');
    return r;
  }

  // The search itself, in three-valued logic: true, false, or null (unknown) when the answer depends on a position
  // where the side to move has no legal move. Such a position counts as unknown (it could be anything under a future
  // rule): "one move wins" is true if a winning move needs no unknown position; "every move fails" is false only if
  // no unknown is involved. Unknown results are never stored in the table.

  aw(node, n) {
    const a = node.turn;
    if (solverHasKingMove(node, a)) return true;
    const e = this.probe(a, node);
    if (e) {
      if (e.hi <= n) return true;
      if (e.lo >= n) return false;
    }
    const moves = searchMoves(node);
    if (moves.length === 0) return null; // stuck
    if (n === 1) return false;
    const saved = this.sawDirty;
    this.sawDirty = false;
    let win = false;
    const ordered = this.orderAttack(node, moves, n);
    for (let i = 0; i < ordered.length && win !== true; i++) {
      const m = ordered[i];
      if (solverKingSign(node, m) !== 0) continue; // own King: handled above; the other colour's King loses at once
      const c = this.child(node, m);
      if (c.result) continue; // repetition draw
      const r = this.dl(c, n - 1, a);
      if (r === true) {
        win = true;
        this.killers[n * 2] = m;
      } else if (r === null) win = null;
    }
    if (!this.sawDirty) this.store(a, node, n, win);
    this.sawDirty = saved || this.sawDirty;
    return win;
  }

  dl(node, n, attacker) {
    const d = node.turn;
    if (solverHasKingMove(node, d)) return false;
    const e = this.probe(attacker, node);
    if (e) {
      if (e.hi <= n) return true;
      if (e.lo >= n) return false;
    }
    const moves = searchMoves(node);
    if (moves.length === 0) return null; // stuck
    const saved = this.sawDirty;
    this.sawDirty = false;
    let loses = true;
    const killer = this.killers[n * 2 + 1];
    if (killer !== undefined) {
      const i = moves.indexOf(killer);
      if (i > 0) {
        moves[i] = moves[0];
        moves[0] = killer;
      }
    }
    for (let i = 0; i < moves.length && loses !== false; i++) {
      const m = moves[i];
      if (solverKingSign(node, m) < 0) continue; // the defender builds a King with the attacker's colour on top: loses
      const c = this.child(node, m);
      let r;
      if (c.result) r = false; // repetition draw
      else if (n > 1) r = this.aw(c, n);
      else if (solverHasKingMove(c, attacker)) r = true;
      else r = solverStuck(c) ? null : false;
      if (r === false) {
        loses = false;
        this.killers[n * 2 + 1] = m;
      } else if (r === null) loses = null;
    }
    if (!this.sawDirty) this.store(attacker, node, n, loses);
    this.sawDirty = saved || this.sawDirty;
    return loses;
  }

  /** Attacker's move order: the move that won last time at this depth first (a cheap, exact-safe ordering). */
  orderAttack(node, moves, n) {
    const killer = this.killers[n * 2];
    if (killer === undefined) return moves;
    const i = moves.indexOf(killer);
    if (i <= 0) return moves;
    const out = moves.slice();
    out[i] = out[0];
    out[0] = killer;
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // Questions about one position (all relative to the side to move)
  // ---------------------------------------------------------------------------------------------

  /** The fewest moves in which the side to move forces a King (1..maxN), or Infinity if not within maxN. */
  minWin(node, maxN) {
    if (node.result) return Infinity;
    for (let n = 1; n <= maxN; n++) if (this.attackerWins(node, n)) return n;
    return Infinity;
  }

  /** Does move `code` (of the side to move) force a King within n moves (the move itself counts as one)? */
  moveWins(node, code, n) {
    const ks = solverKingSign(node, code);
    if (ks > 0) return true;
    if (ks < 0 || n <= 1) return false;
    const c = this.child(node, code);
    if (c.result) return false;
    return this.defenderLoses(c, n - 1, node.turn);
  }

  /** Every move of the side to move that forces a King within n moves (at most `limit` of them). */
  winningMoves(node, n, limit = Infinity) {
    const out = [];
    for (const m of this.moves(node)) {
      if (this.moveWins(node, m, n)) out.push(m);
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * The side to move is the defender: for each of its moves, in how many moves the opponent then forces a King.
   * 0: the move itself builds a King for the opponent; -1: the move builds the mover's own King (it wins);
   * Infinity: no forced King within maxK. Returns [{code, k}].
   */
  defenceTable(node, maxK) {
    return this.moves(node).map((code) => {
      const ks = solverKingSign(node, code);
      if (ks > 0) return { code, k: -1 };
      if (ks < 0) return { code, k: 0 };
      const c = this.child(node, code);
      if (c.result) return { code, k: Infinity };
      return { code, k: this.minWin(c, maxK) };
    });
  }

  /**
   * The defender's best reply when the opponent forces a King within n (the side to move is the defender): the reply
   * after which the opponent needs the most moves; among those, the one leaving the opponent the fewest winning moves;
   * then the first in move order. Returns {code, k, wins} (k: the opponent's moves still needed), or null if the
   * defender is not losing within n.
   */
  bestDefence(node, n) {
    const table = this.defenceTable(node, n);
    if (table.some((x) => x.k === -1 || x.k === Infinity)) return null;
    const kmax = Math.max(...table.map((x) => x.k));
    let best = null;
    for (const x of table) {
      if (x.k !== kmax) continue;
      if (kmax === 0) return { code: x.code, k: 0, wins: 0 };
      const c = this.child(node, x.code);
      const wins = this.winningMoves(c, kmax).length;
      if (!best || wins < best.wins) best = { code: x.code, k: kmax, wins };
    }
    return best;
  }
}

// ---------------------------------------------------------------------------------------------
// Puzzle analysis (used by the miner and the verifier)
// ---------------------------------------------------------------------------------------------

export const solverNotation = (node, code, state) => formatMove({ config: state.config, cells: node.cells }, searchMoveObject(node, code));

/**
 * Analyses a "win" puzzle: the side to move forces a King in N moves (N = the fewest, 1..maxN).
 * Returns null if there is no forced King within maxN, else
 *   {n, unique, line: [notation...] (2N-1 plies, best defence), steps: [{ply, wins}], ok, why}
 * `ok` is true when every step of the solver's side along the line has exactly one winning move (the last step too
 * when `strictLast`), else `why` says what failed. With `stopEarly`, the analysis stops at the first failed step. Throws SolverError (NO_MOVES, BUDGET, MODE).
 */
export function solverAnalyzeWin(state, { maxN = 4, history = 'strict', maxNodes = Infinity, strictLast = true, stopEarly = false } = {}) {
  const s = new Solver({ history, maxNodes });
  let node = s.root(state);
  if (node.result) return null;
  const n = s.minWin(node, maxN);
  if (n === Infinity) return null;
  const line = [];
  const codes = [];
  const steps = [];
  let ok = true;
  let why = null;
  for (let r = n; r >= 1; r--) {
    const wins = s.winningMoves(node, r, stopEarly && (r > 1 || strictLast) ? 2 : Infinity);
    steps.push({ ply: line.length, wins: wins.length });
    if (wins.length !== 1 && (r > 1 || strictLast)) {
      ok = false;
      why = why || `step ${n - r + 1}: ${wins.length} winning moves`;
      if (stopEarly) return { n, line, codes, steps, ok, why, nodes: s.nodes };
    }
    const m = wins[0];
    line.push(solverNotation(node, m, state));
    codes.push(m);
    if (r === 1) break;
    node = s.child(node, m);
    const def = s.bestDefence(node, r - 1);
    if (!def || def.k !== r - 1) {
      // cannot happen when n is the fewest (kept as a safety check)
      ok = false;
      why = why || `step ${n - r + 1}: defence does not take ${r - 1} moves`;
      break;
    }
    line.push(solverNotation(node, def.code, state));
    codes.push(def.code);
    node = s.child(node, def.code);
  }
  return { n, line, codes, steps, ok, why, nodes: s.nodes };
}

/**
 * Analyses a "defend" puzzle: the side to move must find the only move that does not lose by force.
 * Returns null unless exactly one move avoids a forced King of the opponent within maxK opponent moves and every other
 * move loses within maxK; else {m (plies within which every other move loses, the defender's move included), save
 * (notation), code, losers: number of losing moves, moves: number of legal moves}.
 * Positions where the side to move can build a King itself, or has a forced King within maxWin, are not defend puzzles.
 */
export function solverAnalyzeDefend(state, { maxK = 4, maxWin = 4, history = 'strict', maxNodes = Infinity } = {}) {
  const s = new Solver({ history, maxNodes });
  const node = s.root(state);
  if (node.result) return null;
  if (solverHasKingMove(node, node.turn)) return null; // it wins at once: not a defence
  const moves = s.moves(node);
  const kOf = new Map(); // move -> the opponent's moves to a forced King (0: the move builds the opponent's King)
  const children = new Map();
  let open = [];
  for (const code of moves) {
    if (solverKingSign(node, code) < 0) kOf.set(code, 0);
    else {
      const c = s.child(node, code);
      if (c.result) return null; // a repetition draw: the line involves repetition
      children.set(code, c);
      open.push(code);
    }
  }
  // Deepen one opponent move at a time: a move that loses within k is settled; the rest stay open. Most positions
  // have several safe moves, so the cheap small k drop them before the expensive last step.
  for (let k = 1; k <= maxK && open.length; k++) {
    const still = [];
    for (const code of open) {
      if (k === maxK && still.length >= 2) {
        still.push(code); // already two moves that hold: not a puzzle, no need to finish
        continue;
      }
      if (s.attackerWins(children.get(code), k)) kOf.set(code, k);
      else still.push(code);
    }
    open = still;
    if (open.length === 0) return null; // every move loses: the position is lost, not a puzzle
    if (k === maxK && open.length !== 1) return null;
  }
  if (open.length !== 1) return null;
  const saver = open[0];
  let worst = 0;
  for (const v of kOf.values()) worst = Math.max(worst, v === 0 ? 0.5 : v);
  // the saving move must not be a forced King of the defender's own: then it is a win puzzle, not a defence
  if (s.moveWins(node, saver, maxWin)) return null;
  return {
    m: Math.round(worst * 2),
    save: solverNotation(node, saver, state),
    code: saver,
    moves: moves.length,
    nodes: s.nodes,
  };
}
