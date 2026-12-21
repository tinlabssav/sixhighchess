// Re-proves every puzzle in puzzles/classic.json with the shared solver (src/solver.js) and fails if any proof fails.
//
//   npm run puzzles:verify                  (all puzzles; a few minutes)
//   npm run puzzles:verify -- --sample 40   (a random sample, seeded by the date unless --seed is given; used by CI)
//   npm run puzzles:verify -- --threads 4   (the full check on several threads; writes docs/puzzles/verify.json)
//
// For each puzzle: the moves replay legally from the start; the id is the hash of configuration and moves; it is not in
// the blocklist; and the solver proves it again, under the real rules and without Ko and repetition, with the same
// answer as stored: a win in exactly n with one winning move at every step of the main line (the stored line, which
// must be the best defence), or a defence where the stored move is the only one that does not lose within m plies.
// Then the independent reference check (scripts/puzzle-reference.mjs, no code shared with the solver) must confirm N,
// uniqueness at every step and the whole stored line (win), or the only move and M (defend); --no-reference skips it.
// The stored moves must stop exactly at the puzzle position (their number is the source ply), and a win's line must
// have 2n - 1 plies. A Defend puzzle must also pass the Defend rules B and C (scripts/puzzle-defend-rules.mjs: the
// search to depth 8 finds no King for the opponent after the saving move, and the opponent's estimated chance there is
// at most WIN_CAP_DEFEND); --no-defend-rules skips them. A full run (no --sample) writes docs/puzzles/verify.json.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { referenceCheckPuzzle } from './puzzle-reference.mjs';
import { checkDefendRules } from './puzzle-defend-rules.mjs';
import { ROOT } from './game-store.mjs';
import { createRng } from '../src/bot.js';
import { legalMoves } from '../src/engine.js';
import { solverAnalyzeWin, solverAnalyzeDefend, SolverError } from '../src/solver.js';
import { puzzleId, puzzleState, puzzleSymmetryKey, puzzleCanonicalKey as puzzleCanonicalKey8, puzzleMoves, PUZZLE_FILE_VERSION, PUZZLE_MAX_N, PUZZLE_MAX_K, PUZZLE_BANDS } from '../src/puzzles.js';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';

/** Checks one puzzle; returns null if it is proved, else what failed. */
export function verifyPuzzle(p, blocked = new Set(), { reference = true, defendRules = true } = {}) {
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
  if (p.source && Number(p.source.split('@')[1]) !== puzzleMoves(p).length) return 'the stored moves do not stop at the puzzle ply';
  if (p.type === 'win' && p.line.length !== 2 * p.n - 1) return `a King in ${p.n} needs ${2 * p.n - 1} plies, the line has ${p.line.length}`;
  if (p.type === 'defend' && p.line.length !== 1) return 'a defence is one move';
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
  if (reference) {
    const why = referenceCheckPuzzle(p, s);
    if (why) return `reference check: ${why}`;
  }
  if (defendRules && p.type === 'defend') {
    const { verdict } = checkDefendRules(p, s);
    if (verdict) return `Defend rules: ${verdict.rule === 'unresolved' ? 'unresolved' : `failed rule ${verdict.rule}`} ${JSON.stringify(verdict)}`;
  }
  return null;
}

if (!isMainThread && workerData && workerData.verify) {
  const blocked = new Set(workerData.blocked);
  parentPort.on('message', (p) => {
    if (p === 'done') process.exit(0);
    const t = Date.now();
    const why = verifyPuzzle(p, blocked, { reference: workerData.reference, defendRules: workerData.defendRules });
    parentPort.postMessage({ id: p.id, why, ms: Date.now() - t });
  });
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const reference = !argv.includes('--no-reference');
  const defendRules = !argv.includes('--no-defend-rules');
  const threads = Number(arg('threads', 1));
  const file = JSON.parse(fs.readFileSync(arg('file', PUZZLE_FILE), 'utf8'));
  if (file.v !== PUZZLE_FILE_VERSION) throw new Error(`unknown puzzle file version ${file.v}`);
  if (file.count !== file.puzzles.length) throw new Error('count differs from the number of puzzles');
  const blocked = fs.existsSync(BLOCKLIST_FILE) ? new Set(JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8')).ids || []) : new Set();
  let list = file.puzzles;
  const failures = [];
  const fail = (id, why) => {
    console.log(`${id}: FAILED: ${why}`);
    failures.push({ id, why });
  };
  // ids and positions are unique (positions under all 16 symmetries: board symmetries and the colour swap). The first
  // set (built before the colour swap was used) may hold colour-swapped pairs: they are reported, not failed (the build
  // never adds a new one).
  const ids = new Set();
  const canon = new Map();
  const colourPairs = [];
  for (const p of list) {
    if (ids.has(p.id)) fail(p.id, 'id twice');
    ids.add(p.id);
    try {
      const k = puzzleSymmetryKey(puzzleState(p));
      if (canon.has(k)) {
        const q = canon.get(k);
        if (sameBoardKey(p, q)) fail(p.id, `the same position as ${q.id} (up to a board symmetry)`);
        else colourPairs.push([q.id, p.id]);
      } else canon.set(k, p);
    } catch {
      /* reported below */
    }
  }
  if (colourPairs.length) console.log(`note: ${colourPairs.length} pairs are the same position up to symmetry: ${colourPairs.map((x) => x.join('=')).join(', ')}`);
  const sample = arg('sample', null);
  let seed = null;
  if (sample) {
    seed = Number(arg('seed', new Date().toISOString().slice(0, 10).replace(/-/g, '')));
    const rand = createRng(seed);
    const pool = list.slice();
    list = [];
    while (list.length < Number(sample) && pool.length) list.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
    console.log(`sample of ${list.length} puzzles (seed ${seed})`);
  }
  const t0 = Date.now();
  let worst = 0;
  let worstId = null;
  await new Promise((resolve) => {
    let next = 0;
    let running = 0;
    let done = 0;
    for (let t = 0; t < Math.max(1, Math.min(threads, list.length)); t++) {
      const w = new Worker(new URL(import.meta.url), { workerData: { verify: true, blocked: [...blocked], reference, defendRules } });
      running++;
      const feed = () => w.postMessage(next < list.length ? list[next++] : 'done');
      w.on('message', ({ id, why, ms }) => {
        if (ms > worst) {
          worst = ms;
          worstId = id;
        }
        if (why) fail(id, why);
        if (++done % 100 === 0) console.log(`  ${done}/${list.length} checked, ${Math.round((Date.now() - t0) / 1000)} s`);
        feed();
      });
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  const seconds = (Date.now() - t0) / 1000;
  console.log(`${list.length - failures.length} of ${list.length} puzzles proved${reference ? ' and confirmed by the reference check' : ''} in ${seconds.toFixed(1)} s on ${threads} thread(s) (slowest ${worst} ms, ${worstId})`);
  if (!sample) {
    const counts = {};
    for (const p of file.puzzles) {
      const k = `${p.band} ${p.type}`;
      counts[k] = (counts[k] || 0) + 1;
    }
    const out = {
      date: new Date().toISOString().slice(0, 10),
      file: { built: file.built, count: file.count, byBandType: counts },
      reference,
      defendRules,
      checked: list.length,
      failed: failures,
      sameUpToSymmetry: colourPairs,
      seconds: Math.round(seconds),
      threads,
      slowest: { id: worstId, ms: worst },
    };
    fs.mkdirSync(path.join(ROOT, 'docs', 'puzzles'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'docs', 'puzzles', 'verify.json'), JSON.stringify(out, null, 1) + '\n');
    console.log('result written to docs/puzzles/verify.json');
  }
  if (failures.length) process.exit(1);
}

/** Two puzzles whose positions are the same up to the 8 board symmetries only (no colour swap). */
function sameBoardKey(p, q) {
  return puzzleCanonicalKey8(puzzleState(p)) === puzzleCanonicalKey8(puzzleState(q));
}
