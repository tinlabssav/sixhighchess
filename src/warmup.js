import { legalMoves, applyMove, squareIndex, formatMove, KING_HEIGHT } from './engine.js';

/**
 * Beginner puzzles (PUZZLES.md, "Beginner puzzles"; formerly the Rush warm-ups): a King in one move that is easy to see,
 * mined from stored self-play games into their own file, puzzles/beginner.json. They are the band "beginner" of the
 * Puzzles screen (shown before Easy) and the first puzzles of every Puzzle Rush run. Every King-making move is right
 * (the flag `anyWin` in the data). They are never in puzzles/classic.json: no daily schedule, no points, no puzzle
 * results or statistics on the server. Pure (no DOM, no storage). The page puts every source file into one scope, so
 * every top-level name here starts with `warmup` or `WARMUP_`.
 */

/**
 * The "obvious" rule (WARMUP_RULES): a position is a warm-up when
 *  - the side to move can build its own King at once (any such move is a right answer), and
 *  - one of those moves picks up a whole tower (what a tap or a click on the square selects, so no disk count has to be
 *    chosen) and puts it on a neighbouring tower (one step, straight or diagonal: no long slide, no knight jump), making
 *    a tower of exactly six; and
 *  - no move of the side to move builds a King for the opponent (no trap: a careless move cannot lose at once); and
 *  - the board has at most `maxTowers` towers (a quiet board, easy to take in at a glance).
 */
export const WARMUP_RULES = Object.freeze({ maxTowers: 10, maxDistance: 1 });

/** How many warm-ups start every Puzzle Rush run (src/rush.js RUSH_RULES.warmups). Change it here only (e.g. to 2). */
export const WARMUP_COUNT = 3;

/**
 * Do the warm-ups count in a Puzzle Rush run's score? true: a solved warm-up scores 1 like any other puzzle. false: it
 * scores nothing and is left out of the accuracy too (the end screen, the personal best and the share text all use the
 * run's score and accuracy, src/rush.js RushRun.result). Either way a wrong warm-up is a strike. Change it here only.
 */
export const WARMUP_COUNTS_IN_RUSH_SCORE = true;

/**
 * The file format version of puzzles/beginner.json. 2: every puzzle has band "beginner", a rank (the order of the band,
 * most obvious first) and `anyWin: true` (version 1 was puzzles/warmup.json, with `warmup: true` and no band).
 */
export const WARMUP_FILE_VERSION = 2;

/** The band name of these puzzles on the Puzzles screen (src/puzzles.js PUZZLE_MENU_BANDS). */
export const WARMUP_BAND = 'beginner';

/** The Chebyshev distance (king steps) between two squares. */
function warmupDistance(from, to, size) {
  const a = squareIndex(from, size);
  const b = squareIndex(to, size);
  return Math.max(Math.abs((a % size) - (b % size)), Math.abs(Math.floor(a / size) - Math.floor(b / size)));
}

/** Does move m build a King for the side to move? (The judge of a warm-up puzzle: any such move is right.) */
export function warmupIsWin(state, m) {
  if (!m || m.type !== 'move' || state.result) return false;
  const { size } = state.config;
  if (state.cells[squareIndex(m.to, size)].length + m.count < KING_HEIGHT) return false;
  let next;
  try {
    next = applyMove(state, m);
  } catch (e) {
    return false; // not legal here
  }
  return Boolean(next.result && next.result.reason === 'king' && next.result.winner === state.turn);
}

/** Every move that builds the King of the side to move. */
export function warmupWinningMoves(state) {
  return legalMoves(state).filter((m) => warmupIsWin(state, m));
}

/** Moves of the side to move that build a King for the opponent (a tower of six or more with the opponent on top). */
export function warmupTraps(state) {
  const { size } = state.config;
  return legalMoves(state).filter((m) => {
    if (m.type !== 'move' || state.cells[squareIndex(m.to, size)].length + m.count < KING_HEIGHT) return false;
    const next = applyMove(state, m);
    return Boolean(next.result && next.result.winner && next.result.winner !== state.turn);
  });
}

/**
 * Checks the obvious rule. Returns {ok: true, move, wins} (move: the obvious winning move, the first in the engine's
 * move order; wins: every winning move, in notation) or {ok: false, why: 'none' | 'towers' | 'trap' | 'hidden'}.
 */
export function warmupObvious(state, rules = WARMUP_RULES) {
  if (state.result || state.config.mode !== 'basic') return { ok: false, why: 'none' };
  const wins = warmupWinningMoves(state);
  if (!wins.length) return { ok: false, why: 'none' };
  const towers = state.cells.filter((c) => c !== '').length;
  if (towers > rules.maxTowers) return { ok: false, why: 'towers' };
  if (warmupTraps(state).length) return { ok: false, why: 'trap' };
  const { size } = state.config;
  const move = wins.find((m) => {
    const h = state.cells[squareIndex(m.from, size)].length;
    const t = state.cells[squareIndex(m.to, size)].length;
    return m.count === h && h + t === KING_HEIGHT && warmupDistance(m.from, m.to, size) <= rules.maxDistance;
  });
  if (!move) return { ok: false, why: 'hidden' };
  return { ok: true, move: formatMove(state, move), wins: wins.map((m) => formatMove(state, m)) };
}

/** The board mirrored left-right (file a <-> e), as cells. */
export function warmupMirrorCells(cells, size) {
  const out = new Array(cells.length);
  for (let i = 0; i < cells.length; i++) out[Math.floor(i / size) * size + (size - 1 - (i % size))] = cells[i];
  return out;
}

/** The same key for a position and its left-right mirror image (the side to move included). */
export function warmupMirrorKey(state) {
  const { size } = state.config;
  const a = `${state.turn}:${state.cells.join('|')}`;
  const b = `${state.turn}:${warmupMirrorCells(state.cells, size).join('|')}`;
  return a < b ? a : b;
}

/** The area of a square: 'corner', 'edge' or 'centre'. */
export function warmupArea(square, size) {
  const i = squareIndex(square, size);
  const f = i % size;
  const r = Math.floor(i / size);
  const onEdge = (x) => x === 0 || x === size - 1;
  if (onEdge(f) && onEdge(r)) return 'corner';
  if (onEdge(f) || onEdge(r)) return 'edge';
  return 'centre';
}

/**
 * The pattern of a warm-up (the variety limit of the build): the height of the tower that moves, straight or diagonal,
 * and the area of the King's square, e.g. "h2-diag-edge". 5 heights x 2 directions x 3 areas.
 */
export function warmupPattern(state, notation) {
  const { size } = state.config;
  const m = /^(\d?)([a-f]\d)-([a-f]\d)#?$/.exec(notation);
  if (!m) return null;
  const from = squareIndex(m[2], size);
  const to = squareIndex(m[3], size);
  const diag = from % size !== to % size && Math.floor(from / size) !== Math.floor(to / size);
  return `h${state.cells[from].length}-${diag ? 'diag' : 'straight'}-${warmupArea(m[3], size)}`;
}

/**
 * How obvious a position's King is, as a sort key (smaller = more obvious), from the same things the "obvious" rule
 * looks at: fewer towers on the board first (the rule's quiet board), then more King-making moves (more ways to find
 * one), then a straight step before a diagonal one (for the stored move). Ties: by id. Used for the order (`rank`) of
 * the Beginner band.
 */
export function warmupObviousKey(state, notation) {
  const towers = state.cells.filter((c) => c !== '').length;
  const wins = warmupWinningMoves(state).length;
  const pattern = warmupPattern(state, notation) || '';
  return [towers, -wins, pattern.includes('-diag-') ? 1 : 0];
}

/** Sets `rank` on every puzzle of the band (0 = most obvious), given a function that gives a puzzle's engine state. */
export function warmupRank(puzzles, stateOf) {
  const keyed = puzzles.map((p) => ({ p, k: warmupObviousKey(stateOf(p), p.line[0]) }));
  keyed.sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2] || (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0));
  keyed.forEach(({ p }, i) => (p.rank = i));
  return keyed.map(({ p }) => p);
}
