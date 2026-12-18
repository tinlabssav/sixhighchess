// Re-proves every puzzle in puzzles/classic.json with the shared solver (src/solver.js) and fails if any proof fails.
//
//   npm run puzzles:verify                  (all puzzles; a few minutes)
//   npm run puzzles:verify -- --sample 40   (a random sample, seeded by the date unless --seed is given; used by CI)
//
// For each puzzle: the moves replay legally from the start; the id is the hash of configuration and moves; it is not in
// the blocklist; and the solver proves it again, under the real rules and without Ko and repetition, with the same
// answer as stored: a win in exactly n with one winning move at every step of the main line (the stored line, which
// must be the best defence), or a defence where the stored move is the only one that does not lose within m plies.
import fs from 'node:fs';
import { createRng } from '../src/bot.js';
import { legalMoves } from '../src/engine.js';
import { solverAnalyzeWin, solverAnalyzeDefend, SolverError } from '../src/solver.js';
import { puzzleId, puzzleState, puzzleCanonicalKey, PUZZLE_FILE_VERSION, PUZZLE_MAX_N, PUZZLE_MAX_K, PUZZLE_BANDS } from '../src/puzzles.js';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';

/** Checks one puzzle; returns null if it is proved, else what failed. */
export function verifyPuzzle(p, blocked = new Set()) {
  if (!/^[0-9a-f]{10}$/.test(p.id)) return 'bad id';
  if (blocked.has(p.id)) return 'in the blocklist';
  if (p.type !== 'win' && p.type !== 'defend') return 'bad type';
  if (!PUZZLE_BANDS.includes(p.band)) return 'bad band';
  if (!Array.isArray(p.line) || !p.line.length) return 'no line';
  let s;
  try {
    s = puzzleState(p);
  } catch (e) {
    return `moves do not replay: ${e.message}`;
  }
  if (puzzleId(p.config, p.moves) !== p.id) return 'id is not the hash of the configuration and moves';
  if (s.result) return 'the game is over at the puzzle position';
  if (s.turn !== p.side) return 'side to move differs';
  if (legalMoves(s).length === 0) return 'no legal move';
  try {
    for (const history of ['strict', 'free']) {
      if (p.type === 'win') {
        const a = solverAnalyzeWin(s, { maxN: PUZZLE_MAX_N, history });
        if (!a) return `${history}: no forced King within ${PUZZLE_MAX_N}`;
        if (a.n !== p.n) return `${history}: King in ${a.n}, stored ${p.n}`;
        if (!a.ok) return `${history}: ${a.why}`;
        if (a.line.join(' ') !== p.line.join(' ')) return `${history}: main line ${a.line.join(' ')}, stored ${p.line.join(' ')}`;
      } else {
        const d = solverAnalyzeDefend(s, { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N, history });
        if (!d) return `${history}: not an only-move position`;
        if (d.save !== p.line[0] || d.m !== p.m) return `${history}: only move ${d.save} within ${d.m}, stored ${p.line[0]} within ${p.m}`;
      }
    }
  } catch (e) {
    if (e instanceof SolverError) return `solver stopped: ${e.code}`;
    throw e;
  }
  return null;
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const file = JSON.parse(fs.readFileSync(arg('file', PUZZLE_FILE), 'utf8'));
  if (file.v !== PUZZLE_FILE_VERSION) throw new Error(`unknown puzzle file version ${file.v}`);
  if (file.count !== file.puzzles.length) throw new Error('count differs from the number of puzzles');
  const blocked = fs.existsSync(BLOCKLIST_FILE) ? new Set(JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8')).ids || []) : new Set();
  let list = file.puzzles;
  // ids and positions are unique (positions under every symmetry)
  const ids = new Set();
  const canon = new Set();
  let failed = 0;
  for (const p of list) {
    if (ids.has(p.id)) {
      console.log(`${p.id}: FAILED: id twice`);
      failed++;
    }
    ids.add(p.id);
    try {
      const k = puzzleCanonicalKey(puzzleState(p));
      if (canon.has(k)) {
        console.log(`${p.id}: FAILED: the same position as another puzzle (up to symmetry)`);
        failed++;
      }
      canon.add(k);
    } catch {
      /* reported below */
    }
  }
  const sample = arg('sample', null);
  if (sample) {
    const seed = Number(arg('seed', new Date().toISOString().slice(0, 10).replace(/-/g, '')));
    const rand = createRng(seed);
    const pool = list.slice();
    list = [];
    while (list.length < Number(sample) && pool.length) list.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    console.log(`sample of ${list.length} puzzles (seed ${seed})`);
  }
  const t0 = Date.now();
  let worst = 0;
  for (const p of list) {
    const t = Date.now();
    const why = verifyPuzzle(p, blocked);
    worst = Math.max(worst, Date.now() - t);
    if (why) {
      console.log(`${p.id}: FAILED: ${why}`);
      failed++;
    }
  }
  console.log(`${list.length - failed} of ${list.length} puzzles proved in ${((Date.now() - t0) / 1000).toFixed(1)} s (slowest ${worst} ms)`);
  if (failed) process.exit(1);
}
