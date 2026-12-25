import { newGame, applyMove, parseMove, formatMove, legalMoves, squareIndex, squareName } from './engine.js';
import { Solver, SolverError, solverKingSign, solverNotation } from './solver.js';
import { warmupIsWin, WARMUP_BAND } from './warmup.js';

/**
 * Puzzles (Classic): the shared, pure part. Used by the miner, the build and verify scripts and the Puzzles screen.
 * No DOM, no timers, no storage. The page puts every source file into one scope, so every top-level name here starts
 * with `puzzle` or `PUZZLE_`.
 *
 * A puzzle (puzzles/classic.json, PUZZLES.md):
 *   {id, type: 'win' | 'defend', side: 'r' | 'w', n (win: King in n moves) | m (defend: every other move loses within
 *    m plies), line: [notation...] (the main solution: the solver's moves and the defender's best replies; a defence of
 *    several saving moves, the Expert band: the saving moves and the attacker's scripted replies), mSteps (only there: m
 *    at each saving move),
 *    band: 'easy' | 'medium' | 'hard' | 'expert', rank (order within the band, easiest first), level (lowest bot level that solved
 *    it, or null), config: {size, firstPlayer, drawOnThreefold}, moves: 'move move ...' (from the start of the game up to
 *    the puzzle position, FORMAT.md notation), source: stored game id and ply, engine: engine version}
 */

/** Version of the puzzle file format (puzzles/classic.json "v"). */
export const PUZZLE_FILE_VERSION = 1;
/**
 * The Expert band (PUZZLES.md, "Expert puzzles"): defences in which PUZZLE_EXPERT_MIN or more saving moves have to be found
 * one after another, each the only one, with the attacker's replies stored. In every other band a defence is one move.
 */
export const PUZZLE_EXPERT = 'expert';
export const PUZZLE_EXPERT_MIN = 3;
/** The bands of the mined, proved set (puzzles/classic.json). */
export const PUZZLE_BANDS = Object.freeze(['easy', 'medium', 'hard', PUZZLE_EXPERT]);
/** The band of the Beginner puzzles (puzzles/beginner.json, src/warmup.js): King in one, any King counts, no points. */
export const PUZZLE_BEGINNER = WARMUP_BAND;
/** The bands of the Puzzles screen's menu, in their order: Beginner first, then the proved set's. */
export const PUZZLE_MENU_BANDS = Object.freeze([PUZZLE_BEGINNER, ...PUZZLE_BANDS]);

/**
 * Does puzzle p accept any winning move? (The flag `anyWin` in the data, PUZZLES.md "Stored form": the Beginner band.)
 * Then every move that builds the player's King at once is right, and the stored line is only one example.
 */
export function puzzleAnyWin(p) {
  return Boolean(p && p.anyWin === true && p.type === 'win' && p.n === 1);
}
/**
 * The page's progress in the browser (localStorage, one key; PUZZLES.md, Privacy Policy): {solved: {id: true},
 * attempts: {id: wrong moves}, hints: {id: hint steps}, band, bad: {id: true} (review mode marks)}. Nothing is sent
 * anywhere. hints holds the most hint steps ever used on a puzzle (PUZZLE_HINT_STEPS); a puzzle solved without any
 * hint gets 0, so a missing id means it was never finished nor helped.
 */
export const PUZZLE_STORAGE_KEY = 'turrifex.puzzles.v1';
/** Longest win (moves of the solver's side) and longest defence horizon (opponent moves) the puzzles use. */
export const PUZZLE_MAX_N = 4;
export const PUZZLE_MAX_K = 4;

/**
 * Was puzzle `id` withdrawn as faulty (puzzles/blocklist.json; PUZZLES.md, "Withdrawing a puzzle")? `list`: the withdrawn
 * ids one after another, 10 hex digits each, as build.mjs puts them into the page.
 */
export function puzzleWithdrawn(id, list) {
  if (typeof id !== 'string' || !/^[0-9a-f]{10}$/.test(id) || typeof list !== 'string') return false;
  for (let i = 0; i < list.length; i += 10) if (list.startsWith(id, i)) return true;
  return false;
}

/**
 * The id a link to puzzle `id` leads to: the longer puzzle that replaced it (`replaced` of puzzles/blocklist.json, old id ->
 * new id, as build.mjs puts it into the page), else `id` itself.
 */
export function puzzleReplacement(id, replaced) {
  return typeof id === 'string' && replaced && Object.hasOwn(replaced, id) ? replaced[id] : id;
}

/** The player's own moves in puzzle p's solution: a win's n, a defence's saving moves (every other move of its line). */
export function puzzleOwnMoves(p) {
  return p.type === 'win' ? p.n : Math.ceil(p.line.length / 2);
}

/** The engine config of a puzzle (always Classic). */
export function puzzleConfig(p) {
  const c = p.config || {};
  return { mode: 'basic', size: c.size || 5, firstPlayer: c.firstPlayer || 'r', drawOnThreefold: c.drawOnThreefold !== false };
}

/** The move list of a puzzle (notation strings). */
export function puzzleMoves(p) {
  return p.moves ? p.moves.split(' ').filter(Boolean) : [];
}

/** The engine state at the puzzle position (the whole game replayed, so Ko and repetition are right). */
export function puzzleState(p) {
  let s = newGame(puzzleConfig(p));
  for (const m of puzzleMoves(p)) s = applyMove(s, m);
  return s;
}

/** A short stable id: 10 hex digits of a 53-bit hash (cyrb53) of the configuration and the moves. */
export function puzzleId(config, moves) {
  const c = puzzleConfig({ config });
  const text = `${c.size}|${c.firstPlayer}|${c.drawOnThreefold ? 1 : 0}|${Array.isArray(moves) ? moves.join(' ') : moves}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, '0').slice(-10);
}

// ---------------------------------------------------------------------------------------------
// Symmetries of the board (rotations and reflections)
// ---------------------------------------------------------------------------------------------

/** The 8 symmetries of a size x size board, each as a function from (file, rank) to (file, rank). */
export function puzzleSymmetries(size) {
  const n = size - 1;
  return [
    (f, r) => [f, r],
    (f, r) => [n - r, f],
    (f, r) => [n - f, n - r],
    (f, r) => [r, n - f],
    (f, r) => [n - f, r],
    (f, r) => [f, n - r],
    (f, r) => [r, f],
    (f, r) => [n - r, n - f],
  ];
}

/** A square name mapped by a symmetry. */
export function puzzleMapSquare(name, size, sym) {
  const i = squareIndex(name, size);
  const [f, r] = sym(i % size, Math.floor(i / size));
  return squareName(r * size + f, size);
}

/** A move object mapped by a symmetry. */
export function puzzleMapMove(move, size, sym) {
  if (move.type === 'place') return { type: 'place', to: puzzleMapSquare(move.to, size, sym) };
  return { type: 'move', from: puzzleMapSquare(move.from, size, sym), to: puzzleMapSquare(move.to, size, sym), count: move.count };
}

/** The board cells mapped by a symmetry. */
export function puzzleMapCells(cells, size, sym) {
  const out = new Array(cells.length);
  for (let i = 0; i < cells.length; i++) {
    const [f, r] = sym(i % size, Math.floor(i / size));
    out[r * size + f] = cells[i];
  }
  return out;
}

/**
 * The same position under every symmetry gets the same key: the smallest of the 8 mapped "turn:cells" keys. (In
 * Classic the disks in hand follow from the board.) Used to remove duplicates; test/solver.test.js checks that the
 * rules are symmetric, which is what makes this valid.
 */
export function puzzleCanonicalKey(state) {
  const { size } = state.config;
  let best = null;
  for (const sym of puzzleSymmetries(size)) {
    const k = `${state.turn}:${puzzleMapCells(state.cells, size, sym).join('|')}`;
    if (best === null || k < best) best = k;
  }
  return best;
}

/** The board with the two colours swapped (every disk of each stack). */
export function puzzleSwapColours(cells) {
  return cells.map((c) => c.replace(/[rw]/g, (x) => (x === 'r' ? 'w' : 'r')));
}

/**
 * Like puzzleCanonicalKey, but also with the colours swapped (Red's disks become White's and the other side is to
 * move): 16 symmetries in all. The rules do not depend on the colour (test/puzzle-symmetry.test.js plays the same moves
 * from a game Red starts and one White starts), so a position and its colour-swapped image are the same puzzle. Used by
 * the build to remove duplicates; the reserves follow from the board in Classic.
 */
export function puzzleSymmetryKey(state) {
  const { size } = state.config;
  const swapped = puzzleSwapColours(state.cells);
  const other = state.turn === 'r' ? 'w' : 'r';
  let best = null;
  for (const sym of puzzleSymmetries(size)) {
    for (const [turn, cells] of [[state.turn, state.cells], [other, swapped]]) {
      const k = `${turn}:${puzzleMapCells(cells, size, sym).join('|')}`;
      if (best === null || k < best) best = k;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Beginner filter for "King in 1"
// ---------------------------------------------------------------------------------------------

/**
 * Is the only winning move of a "King in 1" obvious? Simple heuristics: it is obvious unless another move also makes a
 * tower of six or more (with the opponent's colour on top: a trap that loses at once), or the winning tower moves as a
 * knight (a jump) or slides over two squares or more. Obvious ones are not shipped (definition 1).
 */
export function puzzleObviousKingInOne(state, winning) {
  const node = { cells: state.cells, turn: state.turn, config: state.config };
  const { size } = state.config;
  let traps = 0;
  for (const m of legalMoves(state)) {
    if (m.type !== 'move') continue;
    const code = (squareIndex(m.from, size) << 9) | (squareIndex(m.to, size) << 3) | m.count;
    if (solverKingSign(node, code) < 0) traps++;
  }
  if (traps > 0) return false;
  const mv = parseMove(state, winning);
  const from = squareIndex(mv.from, size);
  const to = squareIndex(mv.to, size);
  const h = state.cells[from].length;
  if (h === 3) return false;
  const dist = Math.max(Math.abs((from % size) - (to % size)), Math.abs(Math.floor(from / size) - Math.floor(to / size)));
  return dist < 2;
}

// ---------------------------------------------------------------------------------------------
// Playing a puzzle (the page): check a move, the defender's reply
// ---------------------------------------------------------------------------------------------

/**
 * A puzzle being played. `state` is the current engine state; `step` counts the solver's moves made so far.
 * Win puzzles: the player has `n - step` moves left. A move is right if the shared solver proves that it still forces a
 * King within the moves left (so any other winning move is accepted too); the reply is the main line's when the
 * position is the main line's, else the solver's best defence.
 * Defend puzzles: at each step the one saving move (proved unique by the solver when the puzzle was made and by npm run
 * puzzles:verify) is right; between two of them (Expert) the reply is the stored one of the attacker.
 */
export class PuzzlePlay {
  constructor(puzzle, { maxNodes = 3000000 } = {}) {
    this.puzzle = puzzle;
    this.start = puzzleState(puzzle);
    this.state = this.start;
    this.step = 0;
    this.played = []; // notation of the moves made on the puzzle board (both sides)
    this.onLine = true; // still on the stored main line
    this.maxNodes = maxNodes;
    this.solved = false;
  }

  /** Moves of the solver's side the puzzle needs in total. */
  get total() {
    return puzzleOwnMoves(this.puzzle);
  }

  /** The main line's next move (notation) for the side to move, if still on the main line. */
  lineMove() {
    return this.onLine ? this.puzzle.line[this.played.length] || null : null;
  }

  /** The square of the tower (or "+" for a disk from hand) the next solving move starts from: the hint. */
  hint() {
    let m;
    try {
      m = this.solutionMove();
    } catch (e) {
      if (!(e instanceof SolverError)) throw e;
      m = null;
    }
    if (!m) return null;
    const mv = parseMove(this.state, m);
    return mv.type === 'place' ? { place: true } : { from: mv.from };
  }

  /**
   * Checks the player's move (a move object or notation). Returns {ok, why?}; ok: the move is applied (state updated),
   * and solved is set after the last one. Not ok: nothing changes ('wrong', or 'unknown' if the check ran out of its
   * budget or met a position with no legal move; also treated as wrong).
   */
  check(move) {
    const mv = typeof move === 'string' ? parseMove(this.state, move) : move;
    const notation = formatMove(this.state, mv);
    const p = this.puzzle;
    let ok = false;
    let why = 'wrong';
    if (p.type === 'defend') {
      ok = notation === p.line[this.played.length]; // never off the line: every other move is wrong
    } else if (puzzleAnyWin(p)) {
      ok = warmupIsWin(this.state, mv); // any King-making move (no search needed)
    } else {
      const left = p.n - this.step;
      if (this.lineMove() === notation && this.onLine) ok = true;
      else {
        try {
          const solver = new Solver({ maxNodes: this.maxNodes });
          const node = solver.root(this.state);
          const code = puzzleCode(node, mv);
          ok = code !== null && solver.moveWins(node, code, left);
        } catch (e) {
          if (!(e instanceof SolverError)) throw e;
          why = 'unknown';
        }
      }
    }
    if (!ok) return { ok: false, why };
    if (this.lineMove() !== notation) this.onLine = false;
    this.state = applyMove(this.state, mv);
    this.played.push(notation);
    this.step++;
    if (this.state.result || this.step >= this.total) this.solved = true;
    return { ok: true };
  }

  /** A move of the solution for the side to move (the main line's, else the first the solver finds), or null. */
  solutionMove() {
    const m = this.lineMove();
    if (m) return m;
    if (this.puzzle.type !== 'win') return null;
    const solver = new Solver({ maxNodes: this.maxNodes * 4 });
    const node = solver.root(this.state);
    const wins = solver.winningMoves(node, this.puzzle.n - this.step, 1);
    return wins.length ? solverNotation(node, wins[0], this.state) : null;
  }

  /**
   * The defender's reply after a right move (notation), or null when the puzzle is solved. On the main line it is the
   * stored reply; off it, the solver's best defence (the reply after which the player needs the most moves).
   */
  reply() {
    if (this.solved || this.state.result) return null;
    let m = this.lineMove();
    if (!m) {
      const left = this.puzzle.n - this.step;
      const solver = new Solver({ maxNodes: this.maxNodes * 4 });
      const node = solver.root(this.state);
      const best = solver.bestDefence(node, left);
      m = best ? solverNotation(node, best.code, this.state) : formatMove(this.state, legalMoves(this.state)[0]);
    }
    const mv = parseMove(this.state, m);
    this.state = applyMove(this.state, mv);
    this.played.push(m);
    return m;
  }
}

// ---------------------------------------------------------------------------------------------
// After a move that is not accepted: the opponent's best answer (the page plays it instead of taking the move back)
// ---------------------------------------------------------------------------------------------

/** Node budget of the refutation search (the page also stops it after PUZZLE_REFUTE_MS, ui.js). */
export const PUZZLE_REFUTE_NODES = 4000000;

/**
 * The opponent's answer to a move the puzzle does not accept. `played`: the moves made on the puzzle board before it
 * (notation, both sides, from the puzzle position); `move`: the move (notation). Pure: the shared solver only.
 *
 * Returns one of
 *   {kind: 'reply', move, defenderWins}  the answer (notation). Win puzzle: a reply after which the puzzle's side has no
 *     forced King within the moves it has left; preferred: one that builds the opponent's King at once, then one after
 *     which the opponent forces a King itself (fewest moves first, defenderWins true), then the one after which the
 *     puzzle's side needs the most moves (counted up to PUZZLE_MAX_N), then the first in move order. Defend puzzle: the
 *     first move of the opponent's shortest forced King.
 *   {kind: 'slower'}  win puzzle only: the move does force a King, but needs more moves than are left (no answer shown).
 *   {kind: 'over'}    the move ends the game (it builds the opponent's King, or it is a repetition draw).
 *   {kind: 'none'}    no answer was found (the move is not shown to be wrong, or the budget ran out).
 */
export function puzzleRefutation(puzzle, played, move, { maxNodes = PUZZLE_REFUTE_NODES } = {}) {
  let state = puzzleState(puzzle);
  let step = 0;
  for (const m of played) {
    if (state.turn === puzzle.side) step++;
    state = applyMove(state, m);
  }
  const solver = new Solver({ maxNodes });
  try {
    const node = solver.root(state);
    const code = puzzleCode(node, parseMove(state, move));
    if (code === null) return { kind: 'none' };
    if (solverKingSign(node, code) < 0) return { kind: 'over' };
    const after = solver.child(node, code);
    if (after.result) return { kind: 'over' };
    const notation = (c) => solverNotation(after, c, state);
    if (puzzle.type === 'defend') {
      const k = solver.minWin(after, PUZZLE_MAX_K);
      if (k === Infinity) return { kind: 'none' };
      return { kind: 'reply', move: notation(solver.winningMoves(after, k, 1)[0]), defenderWins: true };
    }
    const left = puzzle.n - step;
    const opp = after.turn;
    const replies = solver.moves(after);
    for (const r of replies) {
      if (solverKingSign(after, r) > 0) return { kind: 'reply', move: notation(r), defenderWins: true }; // a King at once
    }
    const children = new Map();
    const childOf = (r) => {
      if (!children.has(r)) children.set(r, solver.child(after, r));
      return children.get(r);
    };
    // the reply refutes: the puzzle's side cannot force a King within left - 1 moves after it
    const refutes = (r) => {
      if (solverKingSign(after, r) < 0) return false;
      const c = childOf(r);
      return Boolean(c.result) || left <= 1 || !solver.attackerWins(c, left - 1);
    };
    // 1. one refuting reply (the whole budget may be used for this)
    const first = replies.find(refutes);
    if (first === undefined) return { kind: 'none' };
    // 2. does the move force a King, only more slowly? (a part of the budget; not known counts as no)
    const budgeted = (nodes, fn) => {
      const was = solver.maxNodes;
      solver.maxNodes = Math.min(was, solver.nodes + nodes);
      try {
        return fn();
      } catch (e) {
        if (!(e instanceof SolverError)) throw e;
        return null;
      } finally {
        solver.maxNodes = was;
      }
    };
    if (left + 1 <= PUZZLE_MAX_N && budgeted(maxNodes / 4, () => solver.moveWins(node, code, left + 1))) return { kind: 'slower' };
    // 3. a better reply, within a part of the budget: one after which the opponent forces a King itself (fewest moves),
    // else one after which the puzzle's side cannot force a King even within `left` moves
    const better = budgeted(maxNodes / 4, () => {
      for (let d = 1; d <= 2; d++) {
        for (const r of replies) {
          if (solverKingSign(after, r) !== 0) continue;
          const c = childOf(r);
          if (!c.result && solver.dl(c, d, opp) === true) return { code: r, defenderWins: true };
        }
      }
      return null;
    }) || (left + 1 <= PUZZLE_MAX_N
      ? budgeted(maxNodes / 4, () => {
        for (const r of replies) {
          const c = solverKingSign(after, r) === 0 ? childOf(r) : null;
          if (c && (c.result || !solver.attackerWins(c, left))) return { code: r, defenderWins: false };
        }
        return null;
      })
      : null);
    const best = better || { code: first, defenderWins: false };
    return { kind: 'reply', move: notation(best.code), defenderWins: best.defenderWins };
  } catch (e) {
    if (!(e instanceof SolverError)) throw e;
    return { kind: 'none' };
  }
}

/** The move code of a move object at a search node, or null if it is not legal there. */
function puzzleCode(node, mv) {
  const size = node.config.size;
  const to = squareIndex(mv.to, size);
  const code = mv.type === 'place' ? to << 3 : (squareIndex(mv.from, size) << 9) | (to << 3) | mv.count;
  return new Solver().moves(node).includes(code) ? code : null;
}

// ---------------------------------------------------------------------------------------------
// Order and progress (the page keeps progress in localStorage; this is the pure part)
// ---------------------------------------------------------------------------------------------

/** Puzzles of a band, easiest first (by rank), unsolved ones first and solved ones after. */
export function puzzleQueue(puzzles, band, solved = {}) {
  const list = puzzles.filter((p) => p.band === band).sort((a, b) => a.rank - b.rank);
  return list.filter((p) => !solved[p.id]).concat(list.filter((p) => solved[p.id]));
}

/** Hint steps kept per puzzle in the progress: none, the goal, the tower to move, the solution shown. */
export const PUZZLE_HINT_STEPS = { none: 0, goal: 1, tower: 2, solution: 3 };

/** Records that `steps` hint steps were used on puzzle `id` (the progress keeps the most ever used). Changes `progress`. */
export function recordPuzzleHints(progress, id, steps) {
  if (!Number.isInteger(steps) || steps < 0 || steps > PUZZLE_HINT_STEPS.solution) return progress;
  const was = progress.hints[id];
  progress.hints[id] = Number.isInteger(was) ? Math.max(was, steps) : steps;
  return progress;
}

/**
 * First visit: a player who has not chosen a band starts in Beginner, and in Easy once they have solved this many
 * Beginner puzzles (puzzleStartBand). The player can always choose any band. Change it here only.
 */
export const PUZZLE_BEGINNER_GRADUATE = 10;

/**
 * The band the Puzzles screen opens in: the band the player chose (progress.chosen), else Beginner until
 * PUZZLE_BEGINNER_GRADUATE Beginner puzzles are solved, then Easy. `beginnerIds`: the ids of the Beginner band.
 */
export function puzzleStartBand(progress, beginnerIds) {
  if (progress.chosen && PUZZLE_MENU_BANDS.includes(progress.band)) return progress.band;
  let n = 0;
  for (const id of beginnerIds) if (progress.solved[id]) n++;
  return n >= PUZZLE_BEGINNER_GRADUATE ? 'easy' : PUZZLE_BEGINNER;
}

/**
 * Progress object read back from storage, cleaned: {solved: {id: true}, attempts: {id: n}, hints: {id: 0-3}, band,
 * chosen, bad: {id: true}, token, sent: {id: true}}. `band` is the band last shown; `chosen` is true once the player
 * picked a band themself (then the screen opens in it; else puzzleStartBand decides). Progress stored before the
 * Beginner band (no `chosen`) counts as chosen when it has any solved, tried or helped puzzle, so returning players keep
 * their band; without any, the player starts in Beginner like a new one. Milestone 14: `token` is this browser's random puzzle token (null until
 * the first result is sent to the server), `sent` the puzzles whose result was sent (kept by Reset progress, so that
 * "Delete my puzzle results" still finds them).
 */
export function puzzleProgress(raw) {
  const out = { solved: {}, attempts: {}, hints: {}, band: PUZZLE_BEGINNER, chosen: false, bad: {}, token: null, sent: {} };
  if (!raw || typeof raw !== 'object') return out;
  if (typeof raw.token === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(raw.token)) out.token = raw.token;
  if (raw.sent && typeof raw.sent === 'object') {
    for (const k of Object.keys(raw.sent)) if (/^[0-9a-f]{10}$/.test(k) && raw.sent[k]) out.sent[k] = true;
  }
  if (raw.solved && typeof raw.solved === 'object') {
    for (const k of Object.keys(raw.solved)) if (/^[0-9a-f]{10}$/.test(k) && raw.solved[k]) out.solved[k] = true;
  }
  if (raw.attempts && typeof raw.attempts === 'object') {
    for (const k of Object.keys(raw.attempts)) {
      const v = raw.attempts[k];
      if (/^[0-9a-f]{10}$/.test(k) && Number.isInteger(v) && v > 0 && v < 1e6) out.attempts[k] = v;
    }
  }
  if (raw.hints && typeof raw.hints === 'object') {
    for (const k of Object.keys(raw.hints)) {
      const v = raw.hints[k];
      if (/^[0-9a-f]{10}$/.test(k) && Number.isInteger(v) && v >= 0 && v <= PUZZLE_HINT_STEPS.solution) out.hints[k] = v;
    }
  }
  if (PUZZLE_MENU_BANDS.includes(raw.band)) out.band = raw.band;
  if (typeof raw.chosen === 'boolean') out.chosen = raw.chosen && PUZZLE_MENU_BANDS.includes(raw.band);
  else if (PUZZLE_MENU_BANDS.includes(raw.band)) {
    const any = (o) => Object.keys(o).length > 0;
    out.chosen = any(out.solved) || any(out.attempts) || any(out.hints);
  }
  if (raw.bad && typeof raw.bad === 'object') {
    for (const k of Object.keys(raw.bad)) if (/^[0-9a-f]{10}$/.test(k) && raw.bad[k]) out.bad[k] = true;
  }
  return out;
}
