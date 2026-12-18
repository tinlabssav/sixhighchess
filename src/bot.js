import { searchRoot, searchMoves, searchApply, searchMoveObject, reachTargets, KING_HEIGHT } from './engine.js';

/**
 * Computer opponent (milestone 8): chooses a move for the side to move. Pure: no DOM, no timers, no global randomness.
 * The time is read through the `now` function passed in, and randomness comes from a seed, so tests are repeatable.
 * The rules come only from the engine's search interface (searchMoves / searchApply), never from code of its own.
 *
 * Search: iterative deepening negamax with alpha-beta (principal variation search), a transposition table, and move
 * ordering (table move, King-building moves, killer moves, history). At the leaves, the evaluation below.
 * See ARCHITECTURE.md, "Computer opponent", for the evaluation features and the time-budget rules.
 */

export const BOT_LEVEL_IDS = Object.freeze(['beginner', 'easy', 'medium', 'hard']);

/**
 * maxDepth: deepest iteration; timeMs: thinking time per move in an untimed game (the most it may use);
 * noise: random spread between moves at the root (evaluation units; a disk-sized idea is about 30, a point 1000);
 * blunder: chance that Beginner plays a random move that does not lose at once instead of its best one.
 */
export const BOT_LEVELS = Object.freeze({
  beginner: Object.freeze({ maxDepth: 1, timeMs: 150, noise: 160, blunder: 0.35 }),
  easy: Object.freeze({ maxDepth: 2, timeMs: 300, noise: 50, blunder: 0 }),
  medium: Object.freeze({ maxDepth: 4, timeMs: 1000, noise: 15, blunder: 0 }),
  hard: Object.freeze({ maxDepth: 64, timeMs: 2800, noise: 4, blunder: 0 }),
});

/** Time-budget rules for timed games (see moveBudget). */
export const BUDGET = Object.freeze({
  movesToGo: 25, // plan as if this many more moves have to be played with the clock that is left
  incShare: 0.6, // and use this share of the increment
  maxShare: 0.2, // never more than this share of the time left
  minMs: 20, // never plan less than this (the two-ply safety search below may take a few milliseconds more)
});

export const MATE = 1000000;
export const MATE_NEAR = MATE - 10000;
const POINT = 1000; // Marathon: one point

/** Seedable random numbers in [0, 1) (mulberry32). */
export function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Level settings by id; an unknown id gives Medium. */
export function botLevel(id) {
  return BOT_LEVELS[id] || BOT_LEVELS.medium;
}

/**
 * Milliseconds the bot may think for this move.
 * @param level  level settings (BOT_LEVELS[...])
 * @param clock  null (untimed) or {remainingMs, incMs}: the bot's own clock
 */
export function moveBudget(level, clock = null) {
  if (!clock) return level.timeMs;
  const remaining = Math.max(0, clock.remainingMs);
  const inc = Math.max(0, clock.incMs || 0);
  const planned = remaining / BUDGET.movesToGo + inc * BUDGET.incShare;
  return Math.max(BUDGET.minMs, Math.min(level.timeMs, planned, remaining * BUDGET.maxShare));
}

// ---------------------------------------------------------------------------------------------
// Evaluation (from the side to move; positive is good for it)
// ---------------------------------------------------------------------------------------------

/**
 * The evaluation's weights, in one place (evaluation units: a point in Marathon is 1000). Since the Classic calibration
 * (CALIBRATION.md) each mode has its own set: CLASSIC_WEIGHTS and MARATHON_WEIGHTS (defaultWeights(mode) picks one).
 * Every set has every key; a mode simply ignores the keys of the other mode. chooseMove takes another set as
 * options.weights (experiments: scripts/bot-scan.mjs, scripts/bot-fit.mjs, BOT.md); every level uses the defaults.
 *
 * EVAL_WEIGHTS is the one shared set from before the calibration (named 'shared-2026-12' in WEIGHT_SETS). It stays
 * exported, unchanged, for regression tests and as a baseline.
 */
export const EVAL_WEIGHTS = Object.freeze({
  /** value of a tower of each height (0-5) for the colour on top: taller towers are closer to a King */
  height: Object.freeze([0, 4, 10, 18, 26, 34]),
  /** per tower a tower can land on (mobility) */
  mobility: 3,
  /** per move of a tower onto a tower one disk too short for a King (the next threats) */
  near: 22,
  /**
   * per disk in hand, compared with the opponent's. Slightly negative: a disk on the board is worth more than one in
   * hand. Was +6; -2 won clearly against it at Medium and Hard in both modes (BOT.md, Results).
   */
  reserve: -2,
  /**
   * Scarcity term (off by default): per disk a side has fewer than reserveLowAt in hand, compared with the opponent.
   * It only switches on when a side is running out of disks.
   */
  reserveLow: 0,
  reserveLowAt: 0,
  /** Classic: the opponent has one King move / two or more King moves ready */
  threat1: 160,
  threat2: 450,
  /** Marathon: per point of score difference, and the bonus for being one point from winning */
  point: 1000,
  urgency: 200,
  /** Marathon, in points: a King move of one's own (a point to take), the opponent's one / two or more King moves */
  ownKingShare: 0.85,
  threat1Share: 0.2,
  threat2Share: 0.6,
});

/** Classic defaults (the first King wins). Calibrated separately from Marathon: see CALIBRATION.md. */
export const CLASSIC_WEIGHTS = EVAL_WEIGHTS;

/** Marathon defaults: unchanged by the Classic calibration. */
export const MARATHON_WEIGHTS = EVAL_WEIGHTS;

/**
 * Named weight sets, for regression tests and experiments (scripts accept these names). Old defaults keep their
 * name here when the defaults change, so a later version can still be compared with them.
 */
export const WEIGHT_SETS = Object.freeze({
  /** the one shared set before the Classic calibration (reserve already -2) */
  'shared-2026-12': EVAL_WEIGHTS,
  /** the set before the reserve experiment (BOT.md): reserve +6 */
  'reserve6-2026-12': Object.freeze({ ...EVAL_WEIGHTS, reserve: 6 }),
});

/** The default weights of a mode ('basic' = Classic, 'sixth' = Marathon). */
export function defaultWeights(mode) {
  return mode === 'sixth' ? MARATHON_WEIGHTS : CLASSIC_WEIGHTS;
}

/**
 * A full weight set: a base set with `changes` applied (unknown names are refused, so a typo cannot pass). The base is
 * `base` when given (a set or a WEIGHT_SETS name), else the defaults of `mode` (Classic when no mode is given).
 */
export function evalWeights(changes = {}, { mode = 'basic', base = null } = {}) {
  for (const k of Object.keys(changes)) if (!(k in EVAL_WEIGHTS)) throw new RangeError(`Unknown evaluation weight: ${k}`);
  let b = base === null ? defaultWeights(mode) : base;
  if (typeof b === 'string') {
    if (!WEIGHT_SETS[b]) throw new RangeError(`Unknown weight set: ${b}`);
    b = WEIGHT_SETS[b];
  }
  return Object.freeze({ ...b, ...changes });
}

/**
 * Features:
 *  - kings[c]: moves that build a King with colour c on top (the moved disks' top disk is c, and target height +
 *    moved disks >= 6). For the side to move these are wins (Classic) or points (Marathon); for the other side,
 *    threats the side to move must answer, and two of them are hard to stop.
 *  - near[c]: moves of a c-topped tower onto a tower one disk too short for a King: the next threats.
 *  - reach[c]: how many towers c-topped towers can land on (mobility), and the height value of c-topped towers (weights: EVAL_WEIGHTS).
 *  - reserves: disks in hand (placing a disk blocks a line or starts a new tower).
 *  - Marathon: the score, and more weight as a player gets close to winPoints.
 */
export function evaluate(node, ply = 0, w = defaultWeights(node.config.mode)) {
  const { cells, turn } = node;
  const { size, mode, winPoints } = node.config;
  const me = turn;
  const opp = me === 'r' ? 'w' : 'r';
  let kingsMe = 0;
  let kingsOpp = 0;
  let nearMe = 0;
  let nearOpp = 0;
  let posMe = 0;
  let posOpp = 0;
  const heightValue = w.height;
  const mobility = w.mobility;
  for (let i = 0; i < cells.length; i++) {
    const src = cells[i];
    const h = src.length;
    if (h === 0) continue;
    const top = src[h - 1];
    const targets = reachTargets(cells, size, i);
    let kings = 0;
    let near = 0;
    for (let n = 0; n < targets.length; n++) {
      const sum = h + cells[targets[n]].length;
      if (sum >= KING_HEIGHT) kings++;
      else if (sum === KING_HEIGHT - 1) near++;
    }
    const pos = heightValue[h] + mobility * targets.length;
    if (top === me) {
      kingsMe += kings;
      nearMe += near;
      posMe += pos;
    } else {
      kingsOpp += kings;
      nearOpp += near;
      posOpp += pos;
    }
  }
  const rMe = node.reserve[me];
  const rOpp = node.reserve[opp];
  let s = posMe - posOpp + w.near * (nearMe - nearOpp) + w.reserve * (rMe - rOpp);
  if (w.reserveLow !== 0) s -= w.reserveLow * (Math.max(0, w.reserveLowAt - rMe) - Math.max(0, w.reserveLowAt - rOpp));
  if (mode === 'basic') {
    if (kingsMe > 0) return MATE - (ply + 1); // the side to move builds a King now
    if (kingsOpp >= 2) s -= w.threat2;
    else if (kingsOpp === 1) s -= w.threat1;
    return s;
  }
  // Marathon
  const sMe = node.score[me];
  const sOpp = node.score[opp];
  if (kingsMe > 0 && sMe + 1 >= winPoints) return MATE - (ply + 1);
  const urgency = (pts) => (pts >= winPoints - 1 ? 2 : 1);
  s += w.point * (sMe - sOpp);
  s += w.urgency * (urgency(sMe) - urgency(sOpp));
  if (kingsMe > 0) s += Math.round(w.point * w.ownKingShare); // a point is there for the taking
  if (kingsOpp >= 2) s -= Math.round(w.point * w.threat2Share * urgency(sOpp));
  else if (kingsOpp === 1) s -= Math.round(w.point * w.threat1Share * urgency(sOpp));
  return s;
}

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------

const EXACT = 0;
const LOWER = 1;
const UPPER = 2;
const ABORT = { abort: true };
/** What a search that ran out of time throws (the analysis board catches it to pause between time slices). */
export const SEARCH_ABORT = ABORT;
const TT_MAX = 400000;

/** A transposition table that can be kept between moves of one game (it is cleared when it grows too large). */
export function createTable() {
  return new Map();
}

export function ttKey(node) {
  return node.config.mode === 'sixth' ? `${node.key}#${node.score.r},${node.score.w}` : node.key;
}

const toTT = (v, ply) => (v > MATE_NEAR ? v + ply : v < -MATE_NEAR ? v - ply : v);
const fromTT = (v, ply) => (v > MATE_NEAR ? v - ply : v < -MATE_NEAR ? v + ply : v);

function terminalScore(node, ply) {
  const { winner } = node.result;
  if (winner === null || winner === undefined) return 0;
  return winner === node.turn ? MATE - ply : -(MATE - ply);
}

/** Does this move build a King? Then which colour is on top: +1 the mover's, -1 the other's, 0 no King. */
function kingSign(node, code) {
  const k = code & 7;
  if (k === 0) return 0;
  const to = (code >> 3) & 63;
  if (node.cells[to].length + k < KING_HEIGHT) return 0;
  const src = node.cells[code >> 9];
  return src[src.length - 1] === node.turn ? 1 : -1;
}

/**
 * The search itself. Exported for the analysis board (src/analysis-engine.js), which runs it on its own table with
 * its own size cap (ttMax); chooseMove always uses the default cap, so the playing levels are unchanged.
 */
export class Searcher {
  constructor(table, now, deadline, weights = EVAL_WEIGHTS, ttMax = TT_MAX) {
    this.tt = table;
    this.ttMax = ttMax;
    this.w = weights;
    this.now = now;
    this.deadline = deadline;
    this.nodes = 0;
    this.killers = [];
    this.history = new Map();
  }

  order(node, moves, ttMove, ply) {
    const k1 = this.killers[ply * 2];
    const k2 = this.killers[ply * 2 + 1];
    const keyed = moves.map((m) => {
      let s;
      if (m === ttMove) s = 1e9;
      else {
        const ks = kingSign(node, m);
        if (ks > 0) s = 1e8;
        else if (ks < 0) s = -1e8;
        else if (m === k1) s = 1e7;
        else if (m === k2) s = 1e7 - 1;
        else s = this.history.get(m) || 0;
      }
      return { m, s };
    });
    keyed.sort((a, b) => b.s - a.s);
    return keyed.map((x) => x.m);
  }

  search(node, depth, alpha, beta, ply) {
    if (node.result) return terminalScore(node, ply);
    if ((++this.nodes & 1023) === 0 && this.now() >= this.deadline) throw ABORT;
    if (depth <= 0) return evaluate(node, ply, this.w);
    const key = ttKey(node);
    const entry = this.tt.get(key);
    let ttMove = -1;
    if (entry) {
      ttMove = entry.move;
      if (entry.depth >= depth) {
        const v = fromTT(entry.score, ply);
        if (entry.flag === EXACT) return v;
        if (entry.flag === LOWER && v >= beta) return v;
        if (entry.flag === UPPER && v <= alpha) return v;
      }
    }
    const moves = searchMoves(node);
    if (moves.length === 0) return 0; // cannot happen under the rules (see README), kept as a draw for safety
    const ordered = this.order(node, moves, ttMove, ply);
    const alpha0 = alpha;
    let best = -Infinity;
    let bestMove = ordered[0];
    for (let i = 0; i < ordered.length; i++) {
      const m = ordered[i];
      const child = searchApply(node, m);
      let v;
      if (i === 0) v = -this.search(child, depth - 1, -beta, -alpha, ply + 1);
      else {
        v = -this.search(child, depth - 1, -alpha - 1, -alpha, ply + 1);
        if (v > alpha && v < beta) v = -this.search(child, depth - 1, -beta, -alpha, ply + 1);
      }
      if (v > best) {
        best = v;
        bestMove = m;
      }
      if (v > alpha) alpha = v;
      if (alpha >= beta) {
        if (kingSign(node, m) === 0) {
          if (this.killers[ply * 2] !== m) {
            this.killers[ply * 2 + 1] = this.killers[ply * 2];
            this.killers[ply * 2] = m;
          }
          this.history.set(m, (this.history.get(m) || 0) + depth * depth);
        }
        break;
      }
    }
    if (this.tt.size >= this.ttMax) this.tt.clear();
    const flag = best <= alpha0 ? UPPER : best >= beta ? LOWER : EXACT;
    this.tt.set(key, { depth, score: toTT(best, ply), flag, move: bestMove });
    return best;
  }
}

/**
 * Chooses a move for the side to move of `state` (an engine state; the game must not be over).
 * options:
 *   level     'beginner' | 'easy' | 'medium' | 'hard' (or level settings)
 *   clock     null, or {remainingMs, incMs} of the bot's clock (see moveBudget)
 *   budgetMs  overrides the time budget (tests)
 *   seed      for the random choice between near-equal moves
 *   now       () => milliseconds (required: the bot reads no clock of its own)
 *   table     a transposition table from createTable(), kept between moves (optional)
 *   shouldStop  () => true to give up early (optional; the best move found so far is returned)
 *   weights   evaluation weights (optional; defaultWeights(mode) by default, see evalWeights). Experiments only: a
 *             table kept between moves must not be shared between different weight sets.
 *   temperature  experiments only (default 0, off): every root move is searched exactly and a move is drawn by a
 *             softmax of the scores with this temperature (evaluation units). Use with noise 0.
 * Returns {move, code, score, depth, nodes, ms, reason}; reason 'only' | 'win' | 'search' | 'blunder' | 'temperature'.
 */
export function chooseMove(state, options) {
  const level = typeof options.level === 'object' && options.level ? options.level : botLevel(options.level);
  const { now } = options;
  if (typeof now !== 'function') throw new TypeError('chooseMove needs options.now');
  const start = now();
  const budget = options.budgetMs !== undefined ? options.budgetMs : moveBudget(level, options.clock || null);
  const rand = createRng(options.seed === undefined ? 1 : options.seed);
  const table = options.table || createTable();
  const root = searchRoot(state);
  const moves = searchMoves(root);
  if (moves.length === 0) throw new Error('No legal move (is the game over?)');
  const done = (code, extra) => ({
    move: searchMoveObject(root, code),
    code,
    ms: now() - start,
    ...extra,
  });
  if (moves.length === 1) return done(moves[0], { score: 0, depth: 0, nodes: 0, reason: 'only' });

  // 1. An immediate win is always played.
  const children = moves.map((m) => searchApply(root, m));
  const wins = moves.filter((m, i) => children[i].result && children[i].result.winner === root.turn);
  if (wins.length) return done(wins[Math.floor(rand() * wins.length)], { score: MATE - 1, depth: 1, nodes: moves.length, reason: 'win' });

  // Root noise: a fixed random amount per move, so near-equal moves are picked at random (seeded).
  const noise = new Map();
  for (const m of moves) noise.set(m, Math.round((rand() * 2 - 1) * level.noise));

  // 2. A full two-ply search first (never interrupted): it sees every King the opponent could build in reply,
  //    so an immediate loss is avoided whenever it can be. Then deeper iterations while time allows.
  const searcher = new Searcher(table, now, Infinity, options.weights || defaultWeights(root.config.mode));
  const temperature = options.temperature > 0 ? options.temperature : 0;
  let lastScores = null; // the root scores of the last finished iteration (temperature only)
  let best = moves[0];
  let bestScore = -Infinity;
  let depthDone = 0;
  const rootScores = new Map();
  const stop = options.shouldStop || (() => false);
  const maxDepth = Math.max(2, level.maxDepth);
  for (let depth = 1; depth <= maxDepth; depth++) {
    if (depth > 2) {
      const elapsed = now() - start;
      if (elapsed >= budget * 0.45 || stop()) break; // the next iteration would not finish in time
      searcher.deadline = start + budget;
    }
    let alpha = -Infinity;
    let iterBest = -1;
    let iterScore = -Infinity;
    const ordered = searcher.order(root, moves, best, 0);
    try {
      for (let i = 0; i < ordered.length; i++) {
        const m = ordered[i];
        const child = searchApply(root, m);
        const nz = noise.get(m);
        let v;
        // the first two plies are searched with a full window: exact scores for every move (used by Beginner)
        if (i === 0 || depth <= 2 || temperature > 0) v = -searcher.search(child, depth - 1, -Infinity, Infinity, 1);
        else {
          // null window around the best so far (noise included), then a full re-search if it might be better
          const a = alpha - nz;
          v = -searcher.search(child, depth - 1, -a - 1, -a, 1);
          if (v > a) v = -searcher.search(child, depth - 1, -Infinity, -a, 1);
        }
        const mated = Math.abs(v) > MATE_NEAR;
        const total = mated ? v : v + nz;
        rootScores.set(m, v);
        if (total > iterScore) {
          iterScore = total;
          iterBest = m;
        }
        if (total > alpha) alpha = total;
      }
      best = iterBest;
      bestScore = iterScore;
      depthDone = depth;
      if (temperature > 0) lastScores = new Map(rootScores);
      if (bestScore > MATE_NEAR) break; // a forced win was found: no need to look deeper
    } catch (e) {
      if (e !== ABORT) throw e;
      // keep a move from the unfinished iteration only if it beat the previous best at this depth
      if (iterBest >= 0 && iterBest !== best && iterScore > -MATE_NEAR) {
        best = iterBest;
        bestScore = iterScore;
      }
      break;
    }
  }

  // Softmax temperature (experiments: varied bot games, scripts/bot-games.mjs): with temperature T > 0 every root move
  // got an exact score above, and a move is drawn with probability proportional to exp((score - best) / T). Forced
  // wins are always played, and a move that loses by force is never drawn while another does not.
  if (temperature > 0 && lastScores && bestScore < MATE_NEAR) {
    const scored = [...lastScores].filter(([, v]) => v > -MATE_NEAR);
    if (scored.length > 1) {
      const top = Math.max(...scored.map(([, v]) => v));
      const p = scored.map(([, v]) => Math.exp((v - top) / temperature));
      let r = rand() * p.reduce((a, b) => a + b, 0);
      let pick = scored[scored.length - 1][0];
      for (let i = 0; i < scored.length; i++) {
        r -= p[i];
        if (r < 0) {
          pick = scored[i][0];
          break;
        }
      }
      return done(pick, { score: lastScores.get(pick), depth: depthDone, nodes: searcher.nodes, reason: pick === best ? 'search' : 'temperature' });
    }
  }

  // 3. Beginner sometimes plays a random move instead, but never one the two-ply search saw losing at once.
  if (level.blunder > 0 && rand() < level.blunder && bestScore > -MATE_NEAR) {
    const safe = moves.filter((m) => {
      const v = rootScores.get(m);
      return v !== undefined && v > -MATE_NEAR && v > bestScore - 2 * POINT;
    });
    if (safe.length) {
      return done(safe[Math.floor(rand() * safe.length)], { score: rootScores.get(best), depth: depthDone, nodes: searcher.nodes, reason: 'blunder' });
    }
  }
  return done(best, { score: bestScore, depth: depthDone, nodes: searcher.nodes, reason: 'search' });
}
