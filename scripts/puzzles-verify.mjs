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
//
// Every run also checks every Beginner puzzle (puzzles/beginner.json, verifyBeginnerPuzzle; a second or two, so never
// sampled): the moves replay legally, the side to move has at least one King-making move and the stored one is among
// them, the stored data has the flag (band "beginner", anyWin, a win in one, a rank), it passes the "obvious" rule,
// and the independent reference solver (scripts/puzzle-reference.mjs) agrees move by move with the page's judge on
// which moves build the King. A Beginner id must not be in puzzles/classic.json or the blocklist.
// --beginner-only checks only those.
//
// And every run checks the whole set without solving anything (servedIssues): every served puzzle is in the record of
// the full audit (puzzles/verified.json) unchanged and by the current rules, no withdrawn puzzle is served, in a rush
// pool or the daily puzzle of a day after its withdrawal, and every scheduled puzzle exists.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { referenceCheckPuzzle, ReferenceSolver, ReferenceStuck } from './puzzle-reference.mjs';
import { checkDefendRules } from './puzzle-defend-rules.mjs';
import { judgeCheck, refuteCheck, replayCheck } from './puzzle-judge.mjs';
import { ROOT } from './game-store.mjs';
import { createRng } from '../src/bot.js';
import { applyMove, legalMoves, formatMove } from '../src/engine.js';
import { warmupIsWin, warmupObvious, WARMUP_FILE_VERSION, WARMUP_BAND } from '../src/warmup.js';
import { solverAnalyzeWin, solverAnalyzeDefend, SolverError } from '../src/solver.js';
import { puzzleId, puzzleState, puzzleSymmetryKey, puzzleCanonicalKey as puzzleCanonicalKey8, puzzleMoves, PUZZLE_FILE_VERSION, PUZZLE_MAX_N, PUZZLE_MAX_K, PUZZLE_BANDS, PUZZLE_EXPERT, PUZZLE_EXPERT_MIN } from '../src/puzzles.js';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';
import { readVerified, unverified } from './puzzle-verified.mjs';
import { RUSH_MODES, rushModePool } from '../src/rush.js';
import { dailyEligible } from '../src/daily.js';

/** The Beginner band's file (PUZZLES.md, "Beginner puzzles"). */
export const BEGINNER_FILE = path.join(ROOT, 'puzzles', 'beginner.json');

/**
 * Checks one Beginner puzzle; returns null if it is right, else what failed. `classicIds`: the ids of
 * puzzles/classic.json (a Beginner puzzle is never one of them).
 */
export function verifyBeginnerPuzzle(p, blocked = new Set(), classicIds = new Set()) {
  if (!p || !/^[0-9a-f]{10}$/.test(p.id)) return 'bad id';
  if (blocked.has(p.id)) return 'in the blocklist';
  if (classicIds.has(p.id)) return 'also in puzzles/classic.json';
  if (p.band !== WARMUP_BAND) return `band ${p.band}, not ${WARMUP_BAND}`;
  if (p.anyWin !== true) return 'the flag anyWin is missing';
  if (p.type !== 'win' || p.n !== 1) return 'not a win in one';
  if (!Number.isInteger(p.rank) || p.rank < 0) return 'no rank';
  if (!Array.isArray(p.line) || p.line.length !== 1) return 'the line is not one move';
  let s;
  try {
    s = puzzleState(p);
  } catch (e) {
    return `moves do not replay: ${e.message}`;
  }
  if (puzzleId(p.config, p.moves) !== p.id) return 'id is not the hash of the configuration and moves';
  if (s.result) return 'the game is over at the puzzle position';
  if (s.turn !== p.side) return 'side to move differs';
  if (p.source && Number(p.source.split('@')[1]) !== puzzleMoves(p).length) return 'the stored moves do not stop at the puzzle ply';
  const moves = legalMoves(s);
  if (!moves.length) return 'no legal move';
  const plain = (m) => formatMove(s, m).replace('#', '');
  const judged = moves.filter((m) => warmupIsWin(s, m)).map(plain);
  if (!judged.length) return 'no King-making move';
  const stored = p.line[0].replace('#', '');
  if (!judged.includes(stored)) return `the stored move ${p.line[0]} does not build the King`;
  if (Number.isInteger(p.wins) && p.wins !== judged.length) return `${judged.length} King-making moves, stored ${p.wins}`;
  const ob = warmupObvious(s);
  if (!ob.ok) return `not obvious: ${ob.why}`;
  // the independent reference: which moves force the King within one move, played by the engine's public functions
  try {
    const ref = new ReferenceSolver();
    if (!ref.wins(s, 1)) return 'reference check: no King in one';
    const byRef = moves.filter((m) => ref.moveWins(s, m, 1)).map(plain);
    if (byRef.join(' ') !== judged.join(' ')) return `reference check: King-making moves ${byRef.join(' ')}, the judge ${judged.join(' ')}`;
  } catch (e) {
    if (e instanceof ReferenceStuck) return 'reference check: no legal move';
    throw e;
  }
  return null;
}

/** Checks a whole Beginner file: {checked, failed: [{id, why}]} (also the file's own fields, as id "file"). */
export function verifyBeginnerFile(file, blocked = new Set(), classicIds = new Set()) {
  const failed = [];
  if (file.v !== WARMUP_FILE_VERSION) failed.push({ id: 'file', why: `version ${file.v}, expected ${WARMUP_FILE_VERSION}` });
  if (file.count !== file.puzzles.length) failed.push({ id: 'file', why: 'count differs from the number of puzzles' });
  const ids = new Set();
  const ranks = new Set();
  for (const p of file.puzzles) {
    if (ids.has(p.id)) failed.push({ id: p.id, why: 'id twice' });
    ids.add(p.id);
    if (ranks.has(p.rank)) failed.push({ id: p.id, why: `rank ${p.rank} twice` });
    ranks.add(p.rank);
    const why = verifyBeginnerPuzzle(p, blocked, classicIds);
    if (why) failed.push({ id: p.id, why });
  }
  return { checked: file.puzzles.length, failed };
}

/**
 * What is wrong with the served set as a whole: [{id, why}]. `classic`, `beginner`: the puzzles of the two files;
 * `block`: puzzles/blocklist.json; `days`: the daily schedule {day: id}; `record`: puzzles/verified.json.
 */
export function servedIssues({ classic, beginner, block, days, record }) {
  const served = classic.concat(beginner);
  const blocked = new Set(block.ids || []);
  const ids = new Set(classic.map((p) => p.id));
  const out = unverified(served, record);
  for (const p of served) if (blocked.has(p.id)) out.push({ id: p.id, why: 'withdrawn, but still served' });
  for (const mode of Object.keys(RUSH_MODES)) {
    for (const p of Object.values(rushModePool(mode, served)).flat()) if (blocked.has(p.id)) out.push({ id: p.id, why: `withdrawn, but in the rush pool of ${mode}` });
  }
  const all = new Set(served.map((p) => p.id));
  for (const [id, by] of Object.entries(block.replaced || {})) {
    if (!blocked.has(id)) out.push({ id, why: `replaced by ${by}, but not on the blocklist` });
    if (!all.has(by) && !blocked.has(by)) out.push({ id, why: `replaced by ${by}, which is not served` });
  }
  for (const [day, id] of Object.entries(days)) {
    // a day up to the withdrawal was played with the puzzle and stays (older entries have no date: before the first day)
    if (blocked.has(id)) {
      if (day > ((block.withdrawn || {})[id] || '')) out.push({ id, why: `withdrawn, but the daily puzzle of ${day}: npm run daily:schedule -- --replace-withdrawn` });
    } else if (!ids.has(id)) out.push({ id, why: `the daily puzzle of ${day}, but not in the served set` });
    else if (!dailyEligible(classic.find((p) => p.id === id))) out.push({ id, why: `may not be a daily puzzle (its band), but is that of ${day}` });
  }
  return out;
}

/** Checks one puzzle; returns null if it is proved, else what failed (with the rule it failed: verifyPuzzleRule). */
export function verifyPuzzle(p, blocked = new Set(), options = {}) {
  const r = verifyPuzzleRule(p, blocked, options);
  return r && r.why;
}

/**
 * Checks one puzzle of puzzles/classic.json by every current rule, cheap ones first; null if it passes, else
 * {rule, why} for the first rule it fails:
 *   data    the stored fields, the id, the blocklist        replay  the stored game and line under the player's rules
 *   win     N, one winning move at every step, best defence A       a defence: the only move that does not lose
 *   judge   the page accepts exactly the solver's moves     B, C    the Defend rules (puzzle-defend-rules.mjs)
 */
export function verifyPuzzleRule(p, blocked = new Set(), { reference = true, defendRules = true, judge = true, details = {} } = {}) {
  const proof = p.type === 'defend' ? 'A' : 'win';
  const fail = (rule, why) => ({ rule, why });
  if (!/^[0-9a-f]{10}$/.test(p.id)) return fail('data', 'bad id');
  if (blocked.has(p.id)) return fail('data', 'in the blocklist');
  if (p.type !== 'win' && p.type !== 'defend') return fail('data', 'bad type');
  if (!PUZZLE_BANDS.includes(p.band)) return fail('data', 'bad band');
  if (!Array.isArray(p.line) || !p.line.length) return fail('data', 'no line');
  let s;
  try {
    s = puzzleState(p);
  } catch (e) {
    return fail('replay', `moves do not replay: ${e.message}`);
  }
  if (puzzleId(p.config, p.moves) !== p.id) return fail('data', 'id is not the hash of the configuration and moves');
  if (s.result) return fail('replay', 'the game is over at the puzzle position');
  if (s.turn !== p.side) return fail('replay', 'side to move differs');
  if (legalMoves(s).length === 0) return fail('replay', 'no legal move');
  if (p.source && Number(p.source.split('@')[1]) !== puzzleMoves(p).length) return fail('replay', 'the stored moves do not stop at the puzzle ply');
  if (p.type === 'win' && p.line.length !== 2 * p.n - 1) return fail('data', `a King in ${p.n} needs ${2 * p.n - 1} plies, the line has ${p.line.length}`);
  const steps = p.type === 'defend' && p.band === PUZZLE_EXPERT ? p.mSteps : [p.m];
  if (p.band === PUZZLE_EXPERT) {
    if (p.type !== 'defend') return fail('data', 'an Expert puzzle is a defence');
    if (!Array.isArray(steps) || steps.length < PUZZLE_EXPERT_MIN || steps[0] !== p.m) return fail('data', `an Expert puzzle has ${PUZZLE_EXPERT_MIN} or more saving moves, each with its m`);
    if (p.line.length !== 2 * steps.length - 1) return fail('data', `${steps.length} saving moves need ${2 * steps.length - 1} plies, the line has ${p.line.length}`);
  } else if (p.type === 'defend' && p.line.length !== 1) return fail('data', 'a defence is one move');
  const replay = replayCheck(p);
  if (replay) return fail('replay', `replay: ${replay}`);
  if (defendRules && p.type === 'defend') {
    const { verdict, results } = checkDefendRules(p, s);
    details.defend = results;
    if (verdict) return fail(verdict.rule, `Defend rules: ${verdict.rule === 'unresolved' ? 'unresolved' : `failed rule ${verdict.rule}`} ${JSON.stringify(verdict)}`);
  }
  try {
    for (const history of ['strict', 'free']) {
      if (p.type === 'win') {
        const a = solverAnalyzeWin(s, { maxN: PUZZLE_MAX_N, history });
        if (!a) return fail(proof, `${history}: no forced King within ${PUZZLE_MAX_N}`);
        if (a.n !== p.n) return fail(proof, `${history}: King in ${a.n}, stored ${p.n}`);
        if (!a.ok) return fail(proof, `${history}: ${a.why}`);
        if (a.line.join(' ') !== p.line.join(' ')) return fail(proof, `${history}: main line ${a.line.join(' ')}, stored ${p.line.join(' ')}`);
      } else {
        // rule A before every saving move
        let at = s;
        for (let i = 0; i < steps.length; i++) {
          const step = steps.length > 1 ? `step ${i + 1}: ` : '';
          const d = solverAnalyzeDefend(at, { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N, history });
          if (!d) return fail(proof, `${step}${history}: not an only-move position`);
          if (d.save !== p.line[2 * i] || d.m !== steps[i]) return fail(proof, `${step}${history}: only move ${d.save} within ${d.m}, stored ${p.line[2 * i]} within ${steps[i]}`);
          if (i < steps.length - 1) at = applyMove(applyMove(at, p.line[2 * i]), p.line[2 * i + 1]);
        }
      }
    }
    if (judge) {
      const why = judgeCheck(p) || (steps.length > 1 ? refuteCheck(p) : null);
      if (why) return fail('judge', `judge: ${why}`);
    }
  } catch (e) {
    if (e instanceof SolverError) return fail(proof, `solver stopped: ${e.code}`);
    throw e;
  }
  if (reference) {
    const why = referenceCheckPuzzle(p, s);
    if (why) return fail(proof, `reference check: ${why}`);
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
  const failures = [];
  const fail = (id, why) => {
    console.log(`${id}: FAILED: ${why}`);
    failures.push({ id, why });
  };
  // the Beginner band: every puzzle, every run (fast)
  const tb = Date.now();
  const beginner = verifyBeginnerFile(JSON.parse(fs.readFileSync(BEGINNER_FILE, 'utf8')), blocked, new Set(file.puzzles.map((p) => p.id)));
  for (const f of beginner.failed) fail(`beginner ${f.id}`, f.why);
  console.log(`${beginner.checked - beginner.failed.length} of ${beginner.checked} Beginner puzzles right (King-making moves confirmed by the reference) in ${((Date.now() - tb) / 1000).toFixed(1)} s`);
  if (!arg('file', null)) {
    const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'puzzles', f), 'utf8'));
    const issues = servedIssues({ classic: file.puzzles, beginner: readJson('beginner.json').puzzles, block: readJson('blocklist.json'), days: readJson('daily.json').days, record: readVerified() });
    for (const f of issues) fail(f.id, f.why);
    console.log(issues.length ? `${issues.length} problem(s) in the served set` : 'served set: every puzzle is in the audit record, no withdrawn puzzle is served, scheduled or in a rush pool');
  }
  if (argv.includes('--beginner-only')) process.exit(failures.length ? 1 : 0);
  let list = file.puzzles;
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
  const listed = new Set(list.map((p) => p.id));
  const bad = new Set(failures.map((f) => f.id).filter((id) => listed.has(id)));
  console.log(`${list.length - bad.size} of ${list.length} puzzles proved${reference ? ' and confirmed by the reference check' : ''} in ${seconds.toFixed(1)} s on ${threads} thread(s) (slowest ${worst} ms, ${worstId})`);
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
      beginner: { checked: beginner.checked, failed: beginner.failed },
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
