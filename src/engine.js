/**
 * Turrifex rules engine: the rules of Six MaKING, József Dorsonczky's game, as agreed.
 *
 * Design goals
 *  - Pure and deterministic: no I/O, no randomness, no globals. Runs unchanged in the browser and Node.
 *  - States are plain JSON objects and are never mutated; applyMove returns a new state.
 *    => trivially serializable for networking, persistence, undo stacks and AI search.
 *  - Moves are plain JSON objects too ({type:'place',to} / {type:'move',from,to,count}).
 *    A human-readable notation (formatMove / parseMove) is provided on top.
 *
 * Board: squares are named a1..e5 (file a-e, rank 1-5, a1 bottom-left). Internally cell index = rank*size + file.
 * A cell holds a stack written bottom -> top as a string of 'r' / 'w' ('' = empty), e.g. 'rw' = red under white.
 *
 * Rules summary (see README.md): tower of height h moves as pawn/rook/knight/bishop/queen for h = 1..5
 * (the type depends on the ORIGINAL height, even when only the top k <= h disks are moved). A move always ends
 * on top of another tower. Sliders stop on the first tower in their path. A tower of >= 6 disks is a King.
 *   basic mode : the first King ends the game; the colour on top wins.
 *   sixth mode : the King is removed, all its disks return to the reserves of their owners, the colour on top
 *                scores a point, play continues with the opponent of the mover; first to winPoints wins.
 * Ko: a move may not recreate the position (board + side to move) that existed two plies earlier.
 * Optional (default on): the same position occurring three times is a draw.
 */

export const RED = 'r';
export const WHITE = 'w';
export const KING_HEIGHT = 6;

export const DEFAULT_CONFIG = Object.freeze({
  size: 5, // 5 (16 disks each) or 4 (12 disks each)
  disks: null, // disks per player; null = default for the size
  mode: 'basic', // 'basic' | 'sixth'
  winPoints: 6, // sixth mode: points needed to win
  drawOnThreefold: true, // same position (incl. side to move) three times = draw
  firstPlayer: RED,
});

const DEFAULT_DISKS = { 4: 12, 5: 16 };

export class IllegalMoveError extends Error {
  /** @param {string} code GAME_OVER | MALFORMED | SQUARE_OCCUPIED | NO_DISKS | EMPTY_SOURCE | BAD_COUNT | UNREACHABLE | KO */
  constructor(code, message) {
    super(message);
    this.name = 'IllegalMoveError';
    this.code = code;
  }
}

export function normalizeConfig(input = {}) {
  const c = { ...DEFAULT_CONFIG, ...input };
  if (!DEFAULT_DISKS[c.size]) throw new RangeError(`Unsupported board size: ${c.size}`);
  if (c.disks == null) c.disks = DEFAULT_DISKS[c.size];
  if (!Number.isInteger(c.disks) || c.disks < 1) throw new RangeError(`Invalid disk count: ${c.disks}`);
  if (c.mode !== 'basic' && c.mode !== 'sixth') throw new RangeError(`Unknown mode: ${c.mode}`);
  if (!Number.isInteger(c.winPoints) || c.winPoints < 1) throw new RangeError(`Invalid winPoints: ${c.winPoints}`);
  if (c.firstPlayer !== RED && c.firstPlayer !== WHITE) throw new RangeError(`Invalid firstPlayer: ${c.firstPlayer}`);
  c.drawOnThreefold = Boolean(c.drawOnThreefold);
  return Object.freeze(c);
}

// ---------------------------------------------------------------------------------------------
// Squares and pieces
// ---------------------------------------------------------------------------------------------

const FILES = 'abcdefgh';

export function squareName(idx, size) {
  const f = idx % size;
  const r = (idx - f) / size;
  return FILES[f] + (r + 1);
}

/** @returns {number} cell index, or -1 if the name is not a square of this board */
export function squareIndex(name, size) {
  if (typeof name !== 'string') return -1;
  const m = /^([a-h])([1-8])$/.exec(name);
  if (!m) return -1;
  const f = FILES.indexOf(m[1]);
  const r = Number(m[2]) - 1;
  if (f >= size || r >= size) return -1;
  return r * size + f;
}

export function pieceName(height) {
  if (height >= KING_HEIGHT) return 'king';
  return ['', 'pawn', 'rook', 'knight', 'bishop', 'queen'][height] || null;
}

const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];

const MOVEMENT = {
  1: { dirs: ORTH, maxSteps: 1 },
  2: { dirs: ORTH, maxSteps: Infinity },
  3: { jumps: KNIGHT },
  4: { dirs: DIAG, maxSteps: Infinity },
  5: { dirs: [...ORTH, ...DIAG], maxSteps: Infinity },
};

/** Indices of the towers a tower of `height` standing on `idx` can land on (before choosing how many disks). */
function targetsFrom(cells, size, idx, height) {
  const mv = MOVEMENT[height];
  if (!mv) return [];
  const f0 = idx % size;
  const r0 = (idx - f0) / size;
  const out = [];
  if (mv.jumps) {
    for (const [df, dr] of mv.jumps) {
      const f = f0 + df;
      const r = r0 + dr;
      if (f < 0 || f >= size || r < 0 || r >= size) continue;
      const j = r * size + f;
      if (cells[j] !== '') out.push(j);
    }
    return out;
  }
  for (const [df, dr] of mv.dirs) {
    let f = f0 + df;
    let r = r0 + dr;
    let steps = 1;
    while (f >= 0 && f < size && r >= 0 && r < size && steps <= mv.maxSteps) {
      const j = r * size + f;
      if (cells[j] !== '') {
        out.push(j);
        break;
      }
      f += df;
      r += dr;
      steps++;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

const other = (c) => (c === RED ? WHITE : RED);
const keyOf = (cells, turn) => `${turn}:${cells.join('|')}`;

/** Canonical key of the position (board + side to move). Used for Ko and repetition. */
export function positionKey(state) {
  return keyOf(state.cells, state.turn);
}

export function countDisks(cells) {
  const n = { r: 0, w: 0 };
  for (const stack of cells) for (const ch of stack) n[ch]++;
  return n;
}

function makeState(config, cells, turn, reserve, score) {
  return {
    config,
    cells,
    turn,
    reserve,
    score,
    prevKey: null, // key of the position before the last move (Ko); null if none / reset
    seen: { [keyOf(cells, turn)]: 1 }, // position -> occurrence count (repetition draw)
    plies: 0,
    result: null, // null | {winner:'r'|'w'|null, reason:'king'|'points'|'repetition'|'timeout'|'resignation', ...}
    last: null, // description of the last move (for UIs): {player, notation, move, king}
  };
}

export function newGame(configInput = {}) {
  const config = normalizeConfig(configInput);
  const cells = new Array(config.size * config.size).fill('');
  return makeState(config, cells, config.firstPlayer, { r: config.disks, w: config.disks }, { r: 0, w: 0 });
}

// ---------------------------------------------------------------------------------------------
// Move generation
// ---------------------------------------------------------------------------------------------

function moveCells(cells, from, to, k) {
  const next = cells.slice();
  const src = cells[from];
  next[from] = src.slice(0, src.length - k);
  next[to] = cells[to] + src.slice(src.length - k);
  return next;
}

function generateMoves(state, ignoreKo) {
  if (state.result) return [];
  const { size } = state.config;
  const { cells, turn } = state;
  const opp = other(turn);
  const moves = [];
  if (state.reserve[turn] > 0) {
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === '') moves.push({ type: 'place', to: squareName(i, size) });
    }
  }
  for (let i = 0; i < cells.length; i++) {
    const h = cells[i].length;
    if (h === 0) continue;
    for (const t of targetsFrom(cells, size, i, h)) {
      for (let k = 1; k <= h; k++) {
        if (!ignoreKo && state.prevKey !== null && cells[t].length + k < KING_HEIGHT) {
          if (keyOf(moveCells(cells, i, t, k), opp) === state.prevKey) continue; // Ko
        }
        moves.push({ type: 'move', from: squareName(i, size), to: squareName(t, size), count: k });
      }
    }
  }
  return moves;
}

/** All legal moves of the side to move ([] if the game is over). */
export function legalMoves(state) {
  return generateMoves(state, false);
}

/** Legal moves of the tower on `square` (convenience for UIs). */
export function legalMovesFrom(state, square) {
  return legalMoves(state).filter((m) => m.type === 'move' && m.from === square);
}

// ---------------------------------------------------------------------------------------------
// Moves: normalization, notation
// ---------------------------------------------------------------------------------------------

function normalizeMove(input) {
  if (input && input.type === 'place' && typeof input.to === 'string') {
    return { type: 'place', to: input.to };
  }
  if (
    input && input.type === 'move' &&
    typeof input.from === 'string' && typeof input.to === 'string' && Number.isInteger(input.count)
  ) {
    return { type: 'move', from: input.from, to: input.to, count: input.count };
  }
  throw new IllegalMoveError('MALFORMED', 'Malformed move object.');
}

const sameMove = (a, b) =>
  a.type === b.type && a.to === b.to && (a.type === 'place' || (a.from === b.from && a.count === b.count));

/**
 * Notation:  '+c3'  place a disk;  'b2-b5' move the whole tower;  '2b2-b5' move the top 2 disks;
 * a trailing '#' marks a move that builds a King. Must be called with the state BEFORE the move.
 */
export function formatMove(state, moveInput) {
  const m = normalizeMove(moveInput);
  if (m.type === 'place') return `+${m.to}`;
  const { size } = state.config;
  const from = squareIndex(m.from, size);
  const to = squareIndex(m.to, size);
  if (from < 0 || to < 0) throw new IllegalMoveError('MALFORMED', 'Unknown square.');
  const h = state.cells[from].length;
  if (h === 0) throw new IllegalMoveError('EMPTY_SOURCE', `No tower on ${m.from}.`);
  const prefix = m.count === h ? '' : String(m.count);
  const king = state.cells[to].length + m.count >= KING_HEIGHT;
  return `${prefix}${m.from}-${m.to}${king ? '#' : ''}`;
}

/** Parses notation (see formatMove) into a move object. Legality is checked by applyMove. */
export function parseMove(state, text) {
  const s = String(text).trim();
  let m = /^\+([a-h][1-8])$/.exec(s);
  if (m) return { type: 'place', to: m[1] };
  m = /^(\d+)?([a-h][1-8])-([a-h][1-8])#?$/.exec(s);
  if (!m) throw new IllegalMoveError('MALFORMED', `Cannot parse move "${s}".`);
  const { size } = state.config;
  const from = squareIndex(m[2], size);
  if (from < 0 || squareIndex(m[3], size) < 0) throw new IllegalMoveError('MALFORMED', `Unknown square in "${s}".`);
  let count;
  if (m[1] !== undefined) count = Number(m[1]);
  else {
    count = state.cells[from].length;
    if (count === 0) throw new IllegalMoveError('EMPTY_SOURCE', `No tower on ${m[2]}.`);
  }
  return { type: 'move', from: m[2], to: m[3], count };
}

// ---------------------------------------------------------------------------------------------
// Applying moves
// ---------------------------------------------------------------------------------------------

function diagnose(state, move) {
  if (state.result) throw new IllegalMoveError('GAME_OVER', 'The game is over.');
  const { size } = state.config;
  const to = squareIndex(move.to, size);
  if (to < 0) throw new IllegalMoveError('MALFORMED', `Unknown square ${move.to}.`);
  if (move.type === 'place') {
    if (state.cells[to] !== '') throw new IllegalMoveError('SQUARE_OCCUPIED', `${move.to} is not empty.`);
    throw new IllegalMoveError('NO_DISKS', 'No disks left in reserve.');
  }
  const from = squareIndex(move.from, size);
  if (from < 0) throw new IllegalMoveError('MALFORMED', `Unknown square ${move.from}.`);
  const h = state.cells[from].length;
  if (h === 0) throw new IllegalMoveError('EMPTY_SOURCE', `No tower on ${move.from}.`);
  if (move.count < 1 || move.count > h) throw new IllegalMoveError('BAD_COUNT', `Cannot move ${move.count} of ${h} disks.`);
  throw new IllegalMoveError('UNREACHABLE', `The ${pieceName(h)} on ${move.from} cannot move to ${move.to}.`);
}

export function isLegal(state, moveInput) {
  let m;
  try {
    m = typeof moveInput === 'string' ? parseMove(state, moveInput) : normalizeMove(moveInput);
  } catch {
    return false;
  }
  return legalMoves(state).some((x) => sameMove(x, m));
}

/**
 * Applies a move (object or notation string) and returns the NEW state. Never mutates `state`.
 * @throws {IllegalMoveError} with a machine-readable `code` if the move is not legal
 */
export function applyMove(state, input) {
  const move = typeof input === 'string' ? parseMove(state, input) : normalizeMove(input);
  if (!legalMoves(state).some((x) => sameMove(x, move))) {
    if (!state.result && generateMoves(state, true).some((x) => sameMove(x, move))) {
      throw new IllegalMoveError('KO', 'Ko rule: this move recreates the position from two plies ago.');
    }
    diagnose(state, move);
  }

  const { config } = state;
  const { size } = config;
  const me = state.turn;
  const opp = other(me);
  const notation = formatMove(state, move);
  const oldKey = keyOf(state.cells, me);

  let cells;
  const reserve = { ...state.reserve };
  const score = { ...state.score };
  let result = null;
  let king = null;
  let removedKing = false;

  if (move.type === 'place') {
    cells = state.cells.slice();
    cells[squareIndex(move.to, size)] = me;
    reserve[me]--;
  } else {
    const from = squareIndex(move.from, size);
    const to = squareIndex(move.to, size);
    cells = moveCells(state.cells, from, to, move.count);
    if (cells[to].length >= KING_HEIGHT) {
      const stack = cells[to];
      const top = stack[stack.length - 1];
      king = { square: move.to, stack, top, disks: countDisks([stack]) };
      if (config.mode === 'basic') {
        result = { winner: top, reason: 'king', square: move.to, stack };
      } else {
        removedKing = true;
        cells[to] = '';
        reserve.r += king.disks.r;
        reserve.w += king.disks.w;
        score[top]++;
        if (score[top] >= config.winPoints) result = { winner: top, reason: 'points', square: move.to, stack };
      }
    }
  }

  const newKey = keyOf(cells, opp);
  let seen;
  let prevKey;
  if (removedKing) {
    // the board changed irreversibly: Ko and repetition history restart
    seen = { [newKey]: 1 };
    prevKey = null;
  } else {
    seen = { ...state.seen };
    seen[newKey] = (seen[newKey] || 0) + 1;
    prevKey = oldKey;
    if (!result && config.drawOnThreefold && seen[newKey] >= 3) result = { winner: null, reason: 'repetition' };
  }

  return {
    config,
    cells,
    turn: opp,
    reserve,
    score,
    prevKey,
    seen,
    plies: state.plies + 1,
    result,
    last: { player: me, notation, move, king },
  };
}

/**
 * Ends the game from outside the board rules (a clock ran out, a player resigned). Pure: returns a new state.
 * reason: 'timeout' | 'resignation'; `winner` is the colour that wins.
 */
export function finish(state, winner, reason) {
  if (state.result) throw new IllegalMoveError('GAME_OVER', 'The game is already over.');
  return { ...state, result: { winner, reason } };
}

/** Rebuilds a state by applying `moves` (objects or notation strings) to `initial`. */
export function replay(initial, moves) {
  return moves.reduce((s, m) => applyMove(s, m), initial);
}

/** Number of leaf nodes at `depth` plies (for regression tests and AI work). */
export function perft(state, depth) {
  if (depth === 0) return 1;
  let n = 0;
  for (const m of legalMoves(state)) n += perft(applyMove(state, m), depth - 1);
  return n;
}

// ---------------------------------------------------------------------------------------------
// Search interface (for the computer opponent, src/bot.js)
//   The same rules as legalMoves / applyMove, written for speed: moves are small integers, nothing is validated,
//   no notation is built, and the repetition history is a chain of parent links instead of a copied `seen` object.
//   test/engine-search.test.js plays many random games and checks that both give the same moves and results.
//   Move code: k = code & 7 (0 = place a disk, else the number of disks moved), to = (code >> 3) & 63, from = code >> 9.
// ---------------------------------------------------------------------------------------------

const TABLES = new Map();

/** Per board size: for each square and tower height 1..5, the jumps (knight) or rays (other pieces) it can use. */
function tablesFor(size) {
  let t = TABLES.get(size);
  if (t) return t;
  t = [];
  for (let i = 0; i < size * size; i++) {
    const f0 = i % size;
    const r0 = (i - f0) / size;
    const byHeight = [null];
    for (let h = 1; h <= 5; h++) {
      const mv = MOVEMENT[h];
      const rays = [];
      if (mv.jumps) {
        for (const [df, dr] of mv.jumps) {
          const f = f0 + df;
          const r = r0 + dr;
          if (f >= 0 && f < size && r >= 0 && r < size) rays.push([r * size + f]);
        }
      } else {
        for (const [df, dr] of mv.dirs) {
          const ray = [];
          let f = f0 + df;
          let r = r0 + dr;
          let steps = 1;
          while (f >= 0 && f < size && r >= 0 && r < size && steps <= mv.maxSteps) {
            ray.push(r * size + f);
            f += df;
            r += dr;
            steps++;
          }
          if (ray.length) rays.push(ray);
        }
      }
      byHeight.push(rays);
    }
    t.push(byHeight);
  }
  TABLES.set(size, t);
  return t;
}

/** Same as targetsFrom: the towers the tower on `idx` (height = its current height) can land on. */
export function reachTargets(cells, size, idx) {
  const h = cells[idx].length;
  const out = [];
  if (h < 1 || h > 5) return out;
  for (const ray of tablesFor(size)[idx][h]) {
    for (let n = 0; n < ray.length; n++) {
      if (cells[ray[n]] !== '') {
        out.push(ray[n]);
        break;
      }
    }
  }
  return out;
}

/** Starts a search from a game state. The node keeps the state's repetition history and Ko information. */
export function searchRoot(state) {
  let prevCells = null;
  let prevTurn = null;
  if (state.prevKey !== null && state.prevKey !== undefined) {
    prevTurn = state.prevKey[0];
    prevCells = state.prevKey.slice(2).split('|');
  }
  return {
    config: state.config,
    cells: state.cells,
    turn: state.turn,
    reserve: { r: state.reserve.r, w: state.reserve.w },
    score: { r: state.score.r, w: state.score.w },
    key: keyOf(state.cells, state.turn),
    prevCells,
    prevTurn,
    parent: null,
    reset: false,
    rootSeen: state.seen || {},
    plies: state.plies,
    result: state.result,
  };
}

/** Legal moves of a search node as move codes, in the same order as legalMoves. */
export function searchMoves(node) {
  if (node.result) return [];
  const { cells, turn } = node;
  const size = node.config.size;
  const n = cells.length;
  const moves = [];
  if (node.reserve[turn] > 0) {
    for (let i = 0; i < n; i++) if (cells[i] === '') moves.push(i << 3);
  }
  // Ko: a move is refused when it recreates prevCells (with the other side to move). Only cells that differ from
  // prevCells can make that happen, and a move changes just its two squares.
  let diff = null;
  if (node.prevCells !== null && node.prevTurn === other(turn)) {
    diff = [];
    const pc = node.prevCells;
    for (let j = 0; j < n; j++) if (cells[j] !== pc[j]) diff.push(j);
  }
  const tables = tablesFor(size);
  for (let i = 0; i < n; i++) {
    const src = cells[i];
    const h = src.length;
    if (h === 0 || h > 5) continue;
    const rays = tables[i][h];
    for (let a = 0; a < rays.length; a++) {
      const ray = rays[a];
      let t = -1;
      for (let b = 0; b < ray.length; b++) {
        if (cells[ray[b]] !== '') {
          t = ray[b];
          break;
        }
      }
      if (t < 0) continue;
      const base = (i << 9) | (t << 3);
      const th = cells[t].length;
      let koPossible = false;
      if (diff !== null) {
        koPossible = true;
        for (let d = 0; d < diff.length; d++) {
          if (diff[d] !== i && diff[d] !== t) {
            koPossible = false;
            break;
          }
        }
      }
      for (let k = 1; k <= h; k++) {
        if (koPossible && th + k < KING_HEIGHT) {
          const pc = node.prevCells;
          if (src.slice(0, h - k) === pc[i] && cells[t] + src.slice(h - k) === pc[t]) continue; // Ko
        }
        moves.push(base | k);
      }
    }
  }
  return moves;
}

/** Applies a move code (one returned by searchMoves for this node) and returns the child node. */
export function searchApply(node, code) {
  const { config } = node;
  const me = node.turn;
  const opp = other(me);
  const k = code & 7;
  const to = (code >> 3) & 63;
  const cells = node.cells.slice();
  const reserve = { r: node.reserve.r, w: node.reserve.w };
  const score = { r: node.score.r, w: node.score.w };
  let result = null;
  let removed = false;
  if (k === 0) {
    cells[to] = me;
    reserve[me]--;
  } else {
    const from = code >> 9;
    const src = cells[from];
    cells[from] = src.slice(0, src.length - k);
    const stack = cells[to] + src.slice(src.length - k);
    cells[to] = stack;
    if (stack.length >= KING_HEIGHT) {
      const top = stack[stack.length - 1];
      if (config.mode === 'basic') {
        result = { winner: top, reason: 'king' };
      } else {
        removed = true;
        cells[to] = '';
        for (let j = 0; j < stack.length; j++) reserve[stack[j]]++;
        score[top]++;
        if (score[top] >= config.winPoints) result = { winner: top, reason: 'points' };
      }
    }
  }
  const key = keyOf(cells, opp);
  const child = {
    config,
    cells,
    turn: opp,
    reserve,
    score,
    key,
    prevCells: removed ? null : node.cells,
    prevTurn: removed ? null : me,
    parent: node,
    reset: removed,
    rootSeen: null,
    plies: node.plies + 1,
    result,
  };
  if (!removed && !result && config.drawOnThreefold && searchSeenCount(child) >= 3) {
    child.result = { winner: null, reason: 'repetition' };
  }
  return child;
}

/** How often the node's position has occurred in its game so far (the same count as state.seen[key]). */
export function searchSeenCount(node) {
  const { key } = node;
  let c = 0;
  for (let n = node; n; n = n.parent) {
    if (n.rootSeen) {
      c += n.rootSeen[key] || 0;
      break;
    }
    if (n.key === key) c++;
    if (n.reset) break;
  }
  return c;
}

/** The move object ({type:'place',to} / {type:'move',from,to,count}) of a move code. */
export function searchMoveObject(node, code) {
  const { size } = node.config;
  const k = code & 7;
  const to = squareName((code >> 3) & 63, size);
  if (k === 0) return { type: 'place', to };
  return { type: 'move', from: squareName(code >> 9, size), to, count: k };
}

// ---------------------------------------------------------------------------------------------
// Position strings (for tests, bug reports and saved games)
//   "<rank5>/<rank4>/.../<rank1> <turn> <reserveR>,<reserveW> <scoreR>,<scoreW>"
//   cells separated by ',', '-' = empty, otherwise the stack bottom->top, e.g. "-,-,rw,-,-/..."
//   everything after the board is optional. Missing reserves = disks minus disks on board.
// ---------------------------------------------------------------------------------------------

export function serializePosition(state) {
  const { size } = state.config;
  const ranks = [];
  for (let r = size - 1; r >= 0; r--) {
    ranks.push(state.cells.slice(r * size, r * size + size).map((c) => c || '-').join(','));
  }
  return `${ranks.join('/')} ${state.turn} ${state.reserve.r},${state.reserve.w} ${state.score.r},${state.score.w}`;
}

export function parsePosition(text, configInput = {}) {
  const parts = String(text).trim().split(/\s+/);
  const rows = parts[0].split('/');
  const config = normalizeConfig({ size: rows.length, ...configInput });
  const { size } = config;
  if (rows.length !== size) throw new RangeError(`Expected ${size} ranks, got ${rows.length}.`);
  const cells = new Array(size * size).fill('');
  rows.forEach((row, i) => {
    const toks = row.split(',');
    if (toks.length !== size) throw new RangeError(`Rank ${size - i} needs ${size} cells.`);
    toks.forEach((tok, f) => {
      if (tok === '-') return;
      if (!/^[rw]+$/.test(tok)) throw new RangeError(`Bad cell "${tok}".`);
      if (tok.length >= KING_HEIGHT) throw new RangeError(`Tower of ${tok.length} disks is not a valid position.`);
      cells[(size - 1 - i) * size + f] = tok;
    });
  });
  const turn = parts[1] || config.firstPlayer;
  if (turn !== RED && turn !== WHITE) throw new RangeError(`Bad side to move "${turn}".`);
  const onBoard = countDisks(cells);
  let reserve;
  if (parts[2]) {
    const [a, b] = parts[2].split(',').map(Number);
    reserve = { r: a, w: b };
  } else {
    reserve = { r: config.disks - onBoard.r, w: config.disks - onBoard.w };
  }
  if (!(reserve.r >= 0 && reserve.w >= 0 && Number.isInteger(reserve.r) && Number.isInteger(reserve.w))) {
    throw new RangeError('Invalid reserves.');
  }
  let score = { r: 0, w: 0 };
  if (parts[3]) {
    const [a, b] = parts[3].split(',').map(Number);
    score = { r: a, w: b };
  }
  return makeState(config, cells, turn, reserve, score);
}

/** Human-readable board for debugging. */
export function toAscii(state) {
  const { size } = state.config;
  const w = Math.max(3, ...state.cells.map((c) => c.length + 1));
  const lines = [];
  for (let r = size - 1; r >= 0; r--) {
    lines.push(`${r + 1}  ` + state.cells.slice(r * size, r * size + size).map((c) => (c || '.').padEnd(w)).join(''));
  }
  lines.push('   ' + [...FILES.slice(0, size)].map((f) => f.padEnd(w)).join(''));
  return lines.join('\n');
}
