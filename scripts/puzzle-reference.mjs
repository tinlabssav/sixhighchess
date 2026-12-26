// Independent reference check of puzzles (Classic), written separately from the shared solver (src/solver.js).
//
// Why: the miner, the build, the verifier and the page all use src/solver.js. If that solver had a bug (an earlier set
// had a "King in 4" that was really in 5, with a step that had alternatives), every one of them would agree with it.
// This file shares no code with it: no search interface, no move codes, no Ko or repetition logic of its own. It uses
// only the engine's public game functions (legalMoves for every position, formatMove, and applyMove, against which its own
// short copy of a move is compared all the time), and a plain exhaustive minimax. It is slow, and that is fine: it runs in
// npm run puzzles:verify, not in the page.
//
// The one speed-up is a memo of results. Its key holds everything the answer can depend on under the real rules:
//  - the board and the side to move;
//  - the position before the last move (the Ko rule refuses a move that recreates it);
//  - the repetition counts that can still matter: in Classic no disk ever leaves the board, so a position with fewer
//    disks on the board than now can never come back; only earlier positions with the same number of disks (those
//    since the last disk was placed) can still reach three occurrences;
//  - the number of moves left and who the attacker is.
// Two states with the same key have exactly the same game tree from here on, so a memo hit is exact.
//
// A position where the side to move has no legal move (a pending rules question, BOT.md) stops the check with
// ReferenceStuck: the reference does not judge such puzzles (they are not shipped).
import { legalMoves, applyMove, formatMove } from '../src/engine.js';

export class ReferenceStuck extends Error {
  constructor() {
    super('a position with no legal move was reached');
    this.name = 'ReferenceStuck';
  }
}

export class ReferenceBudget extends Error {
  constructor() {
    super('the reference check ran out of its budget');
    this.name = 'ReferenceBudget';
  }
}

const diskCount = (key) => key.length - key.split('|').length + 1 - 2; // characters of "t:c1|c2|..." minus separators and "t:"

/** Everything the game tree from `s` depends on (see above). */
function stateKey(s) {
  const here = `${s.turn}:${s.cells.join('|')}`;
  const disks = diskCount(here);
  const rep = [];
  for (const k in s.seen) if (diskCount(k) === disks && k !== here) rep.push(`${k}=${s.seen[k]}`);
  rep.sort();
  return `${here}#${s.seen[here] || 0}#${s.prevKey || ''}#${rep.join(',')}`;
}

const CHECK_EVERY = 64;

/** Like applyMove (Classic), for a move the engine has listed as legal, with the history that still matters (see above). */
function nextState(s, m) {
  const { config } = s;
  const cells = s.cells.slice();
  const to = idx(s, m.to);
  const placed = m.type === 'place';
  const reserve = placed ? { ...s.reserve, [s.turn]: s.reserve[s.turn] - 1 } : s.reserve;
  let result = null;
  if (placed) cells[to] = s.turn;
  else {
    const from = idx(s, m.from);
    const keep = cells[from].length - m.count;
    cells[to] += cells[from].slice(keep);
    cells[from] = cells[from].slice(0, keep);
    if (cells[to].length >= 6) result = { winner: cells[to].at(-1), reason: 'king' };
  }
  const turn = s.turn === 'r' ? 'w' : 'r';
  const here = `${turn}:${cells.join('|')}`;
  // after a placement no earlier position can come back (it has fewer disks): no Ko and no repetition reaches behind it
  const seen = placed ? {} : { ...s.seen };
  seen[here] = (seen[here] || 0) + 1;
  if (!result && config.drawOnThreefold && seen[here] >= 3) result = { winner: null, reason: 'repetition' };
  return { config, cells, turn, reserve, score: s.score, prevKey: placed ? null : `${s.turn}:${s.cells.join('|')}`, seen, plies: s.plies + 1, result, last: { move: m } };
}

/** Throws unless c (nextState) and e (applyMove) are the same game for everything that follows. */
function sameAsEngine(c, e) {
  const here = `${e.turn}:${e.cells.join('|')}`;
  const moves = (s) => JSON.stringify(legalMoves(s));
  const of = (x) => JSON.stringify([x.turn, x.cells, x.reserve.r, x.reserve.w, x.seen[here], x.result && [x.result.winner, x.result.reason]]);
  if (of(c) !== of(e) || moves(c) !== moves(e)) throw new Error(`the reference check and the engine differ after ${e.last.notation}`);
}

const moveName = (m) => (m ? `${m.from || ''}-${m.to}-${m.count || ''}` : '');

export class ReferenceSolver {
  /** @param {{maxNodes?: number}} [o] stop with ReferenceBudget after this many applied moves (default: no limit) */
  constructor({ maxNodes = Infinity, reorder = true } = {}) {
    this.memo = new Map();
    this.nodes = 0;
    this.maxNodes = maxNodes;
    this.reorder = reorder;
    this.killers = new Map(); // "A3" / "D2", alone and with the move before it -> the move that last decided such a node (order only)
  }

  /**
   * The game after move m of `legalMoves(s)`. Written out here for speed (the engine's applyMove generates all legal moves
   * again to check m), and compared with applyMove on the first moves of a check and on one in CHECK_EVERY after that; any
   * difference is an error, not a verdict.
   */
  play(s, m) {
    if (++this.nodes > this.maxNodes) throw new ReferenceBudget();
    if (s.config.mode !== 'basic') return applyMove(s, m);
    const c = nextState(s, m);
    if (this.nodes <= CHECK_EVERY || this.nodes % CHECK_EVERY === 0) sameAsEngine(c, applyMove(s, m));
    return c;
  }

  movesOf(s) {
    const ms = legalMoves(s);
    if (ms.length === 0) throw new ReferenceStuck();
    return ms;
  }

  /**
   * Does the side to move have a move that ends the game with its own King right now? Only moves that make a tower of
   * six or more can end the game with a King, so only those are played (by the engine, which decides the result).
   */
  kingNow(s, ms) {
    for (const m of ms) {
      if (m.type !== 'move' || s.cells[idx(s, m.to)].length + m.count < 6) continue;
      const c = this.play(s, m);
      if (c.result && c.result.winner === s.turn) return true;
    }
    return false;
  }

  /**
   * The moves in a better order (search order only, never the answer): first the one that decided the last node of the same
   * kind after the same move, then the one that decided the last node of the same kind.
   */
  ordered(ms, s, tag) {
    if (!this.reorder) return ms;
    let out = ms;
    for (const k of [this.killers.get(tag), this.killers.get(`${tag}|${moveName(s.last && s.last.move)}`)]) {
      if (k === undefined) continue;
      const i = out.findIndex((m) => m.to === k.to && m.from === k.from && m.count === k.count);
      if (i <= 0) continue;
      const m = out[i];
      out = out.slice();
      out.splice(i, 1);
      out.unshift(m);
    }
    return out;
  }

  /** Move m decided the node `s`. */
  decided(s, tag, m) {
    this.killers.set(tag, m);
    this.killers.set(`${tag}|${moveName(s.last && s.last.move)}`, m);
  }

  /** Does the side to move at `s` build a King with its own colour on top within n of its own moves, against any defence? */
  wins(s, n) {
    if (s.result || n < 1) return false;
    const ms = this.movesOf(s);
    if (this.kingNow(s, ms)) return true;
    if (n === 1) return false;
    const key = `W${n}|${stateKey(s)}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    let res = false;
    const tag = `A${n}`;
    for (const m of this.ordered(ms, s, tag)) {
      if (this.moveWins(s, m, n)) {
        res = true;
        this.decided(s, tag, m);
        break;
      }
    }
    this.memo.set(key, res);
    return res;
  }

  /** Does move m of the side to move at `s` force its own King within n moves (m counts as the first)? */
  moveWins(s, m, n) {
    const me = s.turn;
    const c = this.play(s, m);
    if (c.result) return c.result.winner === me; // a King: whose colour is on top; a repetition draw is no win
    if (n <= 1) return false;
    return this.allLose(c, n - 1, me);
  }

  /** The side to move at `c` (the defender) cannot stop `attacker` from building a King within n of the attacker's moves. */
  allLose(c, n, attacker) {
    const ms = this.movesOf(c);
    if (this.kingNow(c, ms)) return false; // the defender builds its own King
    const key = `L${n}${attacker}|${stateKey(c)}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    let res = true;
    const tag = `D${n}`;
    for (const d of this.ordered(ms, c, tag)) {
      const c2 = this.play(c, d);
      if (c2.result) {
        if (c2.result.winner === attacker) continue; // the defender's move built the attacker's King
        res = false; // a repetition draw (the defender's own King was handled above)
      } else if (!this.wins(c2, n)) res = false;
      if (!res) {
        this.decided(c, tag, d);
        break;
      }
    }
    this.memo.set(key, res);
    return res;
  }

  /** The fewest moves (1..max) in which the side to move forces a King, or Infinity. */
  minWin(s, max) {
    for (let n = 1; n <= max; n++) if (this.wins(s, n)) return n;
    return Infinity;
  }
}

const FILES = 'abcdefghijklmnopqrstuvwxyz';
/** Cell index of a square name (a1 = 0, b1 = 1, ..., a2 = size), as in the engine's board layout. */
function idx(s, name) {
  return (Number(name.slice(1)) - 1) * s.config.size + FILES.indexOf(name[0]);
}

/**
 * Checks a win puzzle from its position `s` (the engine state with the game's history), the claimed `n` and the stored
 * main line (notation, 2n-1 plies). Returns null if the reference confirms all of it, else what failed:
 *  - the side to move forces a King within n moves and not within n-1;
 *  - at every one of the solver's turns along the line, exactly one legal move forces the King within the moves left,
 *    and it is the line's move (the last turn too: exactly one move builds the King);
 *  - every reply of the line is legal and is a longest defence: after it the solver still needs all its moves left;
 *  - the line ends with the solver's King on its last ply, and not before.
 */
export function referenceCheckWin(s, n, line, opts = {}) {
  const r = new ReferenceSolver(opts);
  const me = s.turn;
  if (!Array.isArray(line) || line.length !== 2 * n - 1) return `line has ${line && line.length} plies, expected ${2 * n - 1}`;
  if (!r.wins(s, n)) return `no forced King within ${n}`;
  if (n > 1 && r.wins(s, n - 1)) return `a forced King already within ${n - 1}`;
  let pos = s;
  for (let step = 0; step < n; step++) {
    const left = n - step;
    const winners = [];
    for (const m of r.movesOf(pos)) {
      if (r.moveWins(pos, m, left)) winners.push(formatMove(pos, m));
      if (winners.length > 1) break;
    }
    if (winners.length !== 1) return `step ${step + 1}: ${winners.length === 0 ? 'no' : 'more than one'} move wins within ${left}`;
    const mine = line[2 * step];
    if (winners[0] !== mine) return `step ${step + 1}: the winning move is ${winners[0]}, stored ${mine}`;
    try {
      pos = applyMove(pos, mine);
    } catch (e) {
      return `step ${step + 1}: ${mine} is not legal`;
    }
    if (left === 1) {
      if (!pos.result || pos.result.winner !== me || pos.result.reason !== 'king') return `step ${step + 1}: ${mine} does not build the King`;
      break;
    }
    if (pos.result) return `step ${step + 1}: the game ends early`;
    const reply = line[2 * step + 1];
    let after;
    try {
      after = applyMove(pos, reply);
    } catch (e) {
      return `step ${step + 1}: reply ${reply} is not legal`;
    }
    if (after.result) return `step ${step + 1}: reply ${reply} ends the game`;
    // a longest defence: the solver still needs exactly left - 1 moves (every reply loses within left - 1, since the
    // winning move above wins within left)
    if (!r.wins(after, left - 1)) return `step ${step + 1}: after reply ${reply} there is no King within ${left - 1}`;
    if (left - 2 >= 1 && r.wins(after, left - 2)) return `step ${step + 1}: reply ${reply} is not a longest defence`;
    pos = after;
  }
  return null;
}

/**
 * Checks a defend puzzle from its position `s`, the stored saving move and `m` (every other move loses within m plies,
 * the defender's move included; 1 when the move itself builds the opponent's King). Returns null if confirmed:
 *  - the side to move cannot build a King itself at once;
 *  - after the saving move the opponent has no forced King within maxK of its moves, and the saving move is not itself
 *    a forced King of the defender within maxWin moves (then it would be a win puzzle);
 *  - every other legal move loses: the opponent forces a King within maxK of its moves, and the slowest of them takes
 *    exactly m plies.
 */
export function referenceCheckDefend(s, save, m, { maxK = 4, maxWin = 4, ...opts } = {}) {
  const r = new ReferenceSolver(opts);
  const me = s.turn;
  let worst = 0;
  let found = false;
  for (const mv of r.movesOf(s)) {
    const name = formatMove(s, mv);
    const c = r.play(s, mv);
    if (c.result) {
      if (c.result.winner === me) return `the side to move has a King move (${name})`;
      if (c.result.winner === null) return `${name} is a repetition draw`;
      worst = Math.max(worst, 1); // builds the opponent's King: loses at once (1 ply)
      if (name === save) return `the stored move ${save} builds the opponent's King`;
      continue;
    }
    const k = r.minWin(c, maxK);
    if (name === save) {
      if (k !== Infinity) return `the stored move ${save} loses within ${k} opponent moves`;
      found = true;
      continue;
    }
    if (k === Infinity) return `${name} also holds for ${maxK} opponent moves`;
    worst = Math.max(worst, 2 * k);
  }
  if (!found) return `the stored move ${save} is not legal`;
  if (worst !== m) return `every other move loses within ${worst} plies, stored ${m}`;
  if (r.moveWins(s, legalMoves(s).find((mv) => formatMove(s, mv) === save), maxWin)) return `the saving move ${save} is itself a forced King within ${maxWin}`;
  return null;
}

/**
 * Checks a stored puzzle (the shipped form) with the reference; `state` is its position. null if confirmed. Which side lines
 * are looked at depends on the order of the moves, so the faster order can meet a position with no legal move that the proof
 * does not need. Then the check is made once more in the engine's own order, which decides (as before the faster order).
 */
export function referenceCheckPuzzle(p, state, opts = {}) {
  const why = checkPuzzle(p, state, opts);
  return why === STUCK && opts.reorder !== false ? checkPuzzle(p, state, { ...opts, reorder: false }) : why;
}

const STUCK = 'reference: a position with no legal move was reached';

function checkPuzzle(p, state, opts) {
  try {
    if (state.turn !== p.side) return 'side to move differs';
    if (p.type === 'win') return referenceCheckWin(state, p.n, p.line, opts);
    if (p.type === 'defend') {
      // one saving move, or several with the attacker's replies between them (Expert): every position is checked by itself
      const ms = p.mSteps || [p.m];
      if (p.line.length !== 2 * ms.length - 1) return `a line of ${p.line.length} plies with ${ms.length} saving moves`;
      let s = state;
      for (let i = 0; i < p.line.length; i++) {
        const why = i % 2 ? null : referenceCheckDefend(s, p.line[i], ms[i / 2], opts);
        if (why) return ms.length > 1 ? `step ${i / 2 + 1}: ${why}` : why;
        s = applyMove(s, p.line[i]);
        if (s.result) return `${p.line[i]} ends the game`;
      }
      return null;
    }
    return 'unknown type';
  } catch (e) {
    if (e instanceof ReferenceStuck) return STUCK;
    if (e instanceof ReferenceBudget) return 'reference: budget exhausted';
    throw e;
  }
}
