/**
 * Puzzle Rush (PUZZLES.md, "Puzzle Rush"): solve as many quick puzzles as possible in a fixed time, with a few strikes.
 * The shared, pure part: which puzzles a run may use, the order they come in, the clock and the strikes, the score, the
 * personal best and the share text. No DOM, no timers, no storage: the time is always passed in as a number (ms, a
 * monotonic clock), so a server can replay a run. The page puts every source file into one scope, so every top-level
 * name here starts with `rush` or `RUSH_`.
 */

/**
 * Rush uses only quick puzzles: a Win with at most RUSH_MAX_WIN_N of the player's own moves, or a Defend puzzle whose
 * solution is one move. The standard is not lowered when a band is short.
 */
export const RUSH_MAX_WIN_N = 2;

/** True when puzzle p is quick enough for a rush. */
export function rushEligible(p) {
  if (!p || typeof p.id !== 'string' || !Array.isArray(p.line)) return false;
  if (p.type === 'win') return Number.isInteger(p.n) && p.n >= 1 && p.n <= RUSH_MAX_WIN_N;
  if (p.type === 'defend') return p.line.length === 1;
  return false;
}

/**
 * The rush pool: the eligible puzzles of each band, ordered by id (not by the band's rank), so the same puzzle file
 * gives the same pool on the page and on a server, whatever order the puzzles were loaded in.
 * @returns {{easy: object[], medium: object[], hard: object[]}}
 */
export function rushPool(puzzles) {
  const pool = { easy: [], medium: [], hard: [] };
  const seen = new Set();
  for (const p of puzzles || []) {
    if (!rushEligible(p) || !pool[p.band] || seen.has(p.id)) continue;
    seen.add(p.id);
    pool[p.band].push(p);
  }
  for (const band of Object.keys(pool)) pool[band].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return pool;
}

/** How many puzzles of each band, and of each type, a pool has: {easy: {win, defend, total}, ...}. */
export function rushPoolCounts(pool) {
  const out = {};
  for (const [band, list] of Object.entries(pool)) {
    const win = list.filter((p) => p.type === 'win').length;
    out[band] = { win, defend: list.length - win, total: list.length };
  }
  return out;
}
