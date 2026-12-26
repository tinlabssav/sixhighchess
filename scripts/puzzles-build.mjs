// Builds the shipped puzzle file puzzles/classic.json (PUZZLES.md, "How puzzles are shipped"). Not part of npm test.
//
//   npm run puzzles:build                                     (candidates in data/puzzles/*.jsonl.gz only)
//   npm run puzzles:build -- --mined <dir>,<dir> --per-band 1000 --threads 4
//
// --mined: output folders of scripts/puzzles-mine-shards.mjs (a checkout of the data branch data/puzzles-mine-2).
// --rate-only: stop after rating (fills the rating cache), --per-pattern N (default 3), --per-game N (default 2),
// --no-fill: a band short of one type is not filled up with the other.
//
// Steps:
//  1. Every puzzle already in puzzles/classic.json is kept as it is (id, moves, line, type, N or M, band, level), so
//     saved progress and leaderboard entries stay valid. Only one that the independent reference check
//     (scripts/puzzle-reference.mjs) proves wrong is left out, and its id goes into puzzles/blocklist.json.
//  2. Candidates: drop blocked ids, wins in one (trivial), wins whose last step has two King moves, positions with no
//     legal move; one forced sequence gives one candidate; at most --per-game puzzles per stored game.
//  3. Duplicates: the same position under any of the 16 symmetries (8 board symmetries and the colour swap,
//     puzzleSymmetryKey) is one puzzle, also against the kept puzzles.
//  4. Difficulty: each bot level plays the puzzle; the lowest level that solves it (2 of 3 seeds) gives the band,
//     cached in data/puzzles/ratings.json.
//  5. Choice per band, up to --per-band puzzles (kept ones included), half win and half defend as far as the data
//     allows, spreading over lengths, side to move, game phase and the piece that makes the first solving move; at most
//     --per-pattern puzzles with the same solution pattern (puzzlePattern) and --per-game per stored game.
//  6. Every chosen new puzzle must pass the reference check (cached in data/puzzles/reference.json), and a new Defend
//     puzzle the Defend rules B and C (scripts/puzzle-defend-rules.mjs, cached in data/puzzles/defend-rules.json); a
//     failure is replaced by the next candidate. Kept Defend puzzles that fail those rules are blocklisted (step 1).
//  7. Order within a band: difficulty score, then the solver's proof size (`nodes`, positions the shared solver visits to
//     prove the puzzle without history: a finer key), then fewer legal moves. Write puzzles/classic.json.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { ROOT, engineVersion } from './game-store.mjs';
import { virtualClock, POSITIONS_PER_MS } from './bot-match-lib.mjs';
import { chooseMove, BOT_LEVEL_IDS } from '../src/bot.js';
import { formatMove, parseMove, applyMove, squareIndex, legalMoves } from '../src/engine.js';
import { SOLVER_VERSION, solverAnalyzeWin, solverAnalyzeDefend, SolverError } from '../src/solver.js';
import { puzzleId, puzzleState, puzzleSymmetryKey, PuzzlePlay, PUZZLE_FILE_VERSION, PUZZLE_BANDS as ALL_BANDS, PUZZLE_EXPERT, PUZZLE_MAX_N, PUZZLE_MAX_K } from '../src/puzzles.js';
import { referenceCheckPuzzle } from './puzzle-reference.mjs';
import { defendCacheEntry, defendVerdict, DEFEND_RULES_VERSION } from './puzzle-defend-rules.mjs';

/** Where npm run puzzles:mine writes its candidates (scripts/puzzles-mine.mjs). */
export const MINED_DIR = path.join(ROOT, 'data', 'puzzles');
export const PUZZLE_FILE = path.join(ROOT, 'puzzles', 'classic.json');
export const BLOCKLIST_FILE = path.join(ROOT, 'puzzles', 'blocklist.json');

/** The text of puzzles/blocklist.json: one id, reason or removed puzzle per line. */
export function blocklistText(blockFile) {
  const lines = (list) => list.map((x) => `  ${x}`).join(',\n');
  const parts = [];
  for (const [k, v] of Object.entries(blockFile)) {
    let body;
    if (Array.isArray(v) && v.length) body = `[\n${lines(v.map((x) => JSON.stringify(x)))}\n ]`;
    else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) body = `{\n${lines(Object.entries(v).map(([a, b]) => `${JSON.stringify(a)}: ${JSON.stringify(b)}`))}\n }`;
    else body = JSON.stringify(v);
    parts.push(` ${JSON.stringify(k)}: ${body}`);
  }
  return `{\n${parts.join(',\n')}\n}\n`;
}
const RATINGS_FILE = path.join(MINED_DIR, 'ratings.json');
const REFERENCE_FILE = path.join(MINED_DIR, 'reference.json');
/** Cached results of the Defend rules B and C (scripts/puzzle-defend-rules.mjs), per puzzle id. */
export const DEFEND_CACHE_FILE = path.join(MINED_DIR, 'defend-rules.json');

/** The bot's budget per move when rating, the same for every level: 100 000 positions on the virtual clock. */
export const RATE_NODES = 100000;
export const RATE_SEEDS = [1, 2, 3];
/** Version of the rating method: ratings cached with another version are made again. */
const RATE_VERSION = 1;
/** Version of the reference check (scripts/puzzle-reference.mjs): results cached with another version are made again. */
export const REFERENCE_VERSION = 1;

/**
 * Does the bot at `level` solve the puzzle with this seed? It plays the solver's side; a move counts when the shared
 * solver accepts it (PuzzlePlay.check, the same check as the page), and the defender answers as on the page.
 */
export function botSolves(puzzle, level, seed) {
  const play = new PuzzlePlay(puzzle, { maxNodes: 4000000 });
  for (let step = 0; step < play.total; step++) {
    const res = chooseMove(play.state, { level, budgetMs: RATE_NODES / POSITIONS_PER_MS, now: virtualClock(), seed: seed * 100 + step });
    const notation = formatMove(play.state, res.move);
    if (!play.check(notation).ok) return false;
    if (play.solved) return true;
    play.reply();
  }
  return play.solved;
}

/** The lowest bot level (0 beginner .. 3 hard) that solves the puzzle with at least 2 of the 3 seeds, or 4 (none). */
export function rateLevel(puzzle) {
  for (let l = 0; l < BOT_LEVEL_IDS.length; l++) {
    let ok = 0;
    for (const seed of RATE_SEEDS) {
      if (botSolves(puzzle, BOT_LEVEL_IDS[l], seed)) ok++;
      if (ok >= 2 || ok + (RATE_SEEDS.length - seed) < 2) break;
    }
    if (ok >= 2) return l;
  }
  return BOT_LEVEL_IDS.length;
}

/** Positions the shared solver visits to prove the puzzle without history, from a fresh table (the finer order key). */
export function proofNodes(p) {
  const s = puzzleState(p);
  try {
    const a = p.type === 'win'
      ? solverAnalyzeWin(s, { maxN: PUZZLE_MAX_N, history: 'free' })
      : solverAnalyzeDefend(s, { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N, history: 'free' });
    return a ? a.nodes : null;
  } catch (e) {
    if (e instanceof SolverError) return null;
    throw e;
  }
}

if (!isMainThread && workerData === 'build') {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    let value;
    if (job.kind === 'rate') value = rateLevel(job.p);
    else if (job.kind === 'ref') value = referenceCheckPuzzle(job.p, puzzleState(job.p)) || true;
    else if (job.kind === 'nodes') value = proofNodes(job.p);
    else if (job.kind === 'defend') value = defendCacheEntry(job.p);
    parentPort.postMessage({ id: job.p.id, kind: job.kind, value });
  });
}

const PUZZLE_BANDS = ALL_BANDS.filter((b) => b !== PUZZLE_EXPERT); // the bands this build makes

/** Length of a puzzle in the solver's moves (win: n) or the opponent's moves it holds off (defend: m / 2). */
const lengthOf = (p) => (p.type === 'win' ? p.n : Math.max(1, Math.ceil(p.m / 2)));

/**
 * Difficulty score: the lowest bot level that solved it (0-4) plus the length beyond one move: 0.75 for each further
 * move the solver must find (win), 0.5 for each further opponent move the only saving move must see (defend: the player
 * finds a single move). Bands: Easy up to 1.5, Medium up to 3, Hard above (PUZZLES.md).
 */
export function difficulty(p) {
  return p.level + (lengthOf(p) - 1) * (p.type === 'win' ? 0.75 : 0.5);
}
export function bandOf(score) {
  return score <= 1.5 ? 'easy' : score <= 3 ? 'medium' : 'hard';
}

/**
 * The solution pattern of a puzzle: its type and length and, for each of the solver's moves of the main line, the
 * shape of the move: 'P' for a disk placed, else the height of the tower it starts from (the piece: 1 pawn .. 5 queen),
 * the disks moved, whether it lands on an own ('s') or an opponent's ('o') tower, and the height of the tower it makes.
 * Example: "w2:31o2,22s6" (King in 2: a knight moves one disk onto an opponent's single disk, then a rook of two moves
 * onto an own tower of four). A defence adds the position's tall towers (height 3 or more, own or opponent's colour on
 * top), e.g. "d4:41s3|o3o4s3s5". Puzzles with the same pattern play alike; the build ships at
 * most --per-pattern of each.
 */
export function puzzlePattern(p) {
  let s = puzzleState(p);
  const shapes = [];
  p.line.forEach((m, i) => {
    const mv = parseMove(s, m);
    if (i % 2 === 0) {
      if (mv.type === 'place') shapes.push('P');
      else {
        const size = s.config.size;
        const h = s.cells[squareIndex(mv.from, size)].length;
        const dest = s.cells[squareIndex(mv.to, size)];
        const onto = dest[dest.length - 1] === s.turn ? 's' : 'o'; // onto an own or an opponent's tower
        shapes.push(`${h}${mv.count}${onto}${dest.length + mv.count}`);
      }
    }
    if (i < p.line.length - 1) s = applyMove(s, mv);
  });
  if (p.type === 'win') return `w${p.n}:${shapes.join(',')}`;
  // a defence is one move, so its shape alone says little: add the tall towers of the position (height 3 or more,
  // 's' own colour on top, 'o' the opponent's), which is where the threats are
  const start = puzzleState(p);
  const tall = start.cells.filter((c) => c.length >= 3).map((c) => `${c[c.length - 1] === start.turn ? 's' : 'o'}${c.length}`).sort();
  return `d${p.m}:${shapes.join(',')}|${tall.join('')}`;
}

/** The variety class of a puzzle (the choice takes these in turn): length, side to move, game phase, first piece. */
function varietyOf(p) {
  const ply = p.moves ? p.moves.split(' ').length : 0;
  const phase = ply < 20 ? 0 : ply < 30 ? 1 : ply < 40 ? 2 : 3;
  return `${lengthOf(p)}|${p.side}|${phase}|${p._pattern.split(':')[1].split(',')[0].slice(0, 1)}`; // first piece: P or 1-5
}

/** The lines of a candidates file (.jsonl, or .jsonl.gz as committed); a cut-off last line (a run in progress) is skipped. */
function readJsonl(file) {
  const buf = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  const out = [];
  for (const l of text.split('\n')) {
    if (!l) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* incomplete line */
    }
  }
  return out;
}

/** Every candidate: data/puzzles/*.jsonl(.gz) and the mined folders. */
export async function readCandidates(mined = []) {
  const names = fs.existsSync(MINED_DIR) ? fs.readdirSync(MINED_DIR) : [];
  const files = names.filter((f) => f.endsWith('.jsonl.gz') || (f.endsWith('.jsonl') && !names.includes(f + '.gz'))).sort();
  let all = [];
  for (const f of files) all = all.concat(readJsonl(path.join(MINED_DIR, f)));
  const funnel = {};
  if (mined.length) {
    const { readMined } = await import('./puzzles-mined.mjs');
    for (const dir of mined) {
      const r = readMined(dir);
      all = all.concat(r.candidates);
      funnel[path.basename(dir)] = r.funnel;
    }
  }
  return { all, funnel };
}

/**
 * Steps 2 and 3 on the candidates (no rating yet). `kept`: the puzzles kept from the current file. Returns the
 * candidates left and the counts of what was dropped, per reason.
 */
export function filterCandidates(all, { kept = [], blocklist = new Set(), perGame = 2 } = {}) {
  const drop = { sameId: 0, blocked: 0, shipped: 0, trivial: 0, lastStep: 0, stuck: 0, sameLine: 0, perGame: 0, duplicate: 0 };
  const byType = { win: { read: 0 }, defend: { read: 0 } }; // the same counts per type
  for (const c of all) byType[c.type].read++;
  const count = (reason, c, k = 1) => {
    drop[reason] += k;
    byType[c.type][reason] = (byType[c.type][reason] || 0) + k;
  };
  const keptIds = new Set(kept.map((p) => p.id));
  const seenIds = new Set();
  let list = [];
  for (const c of all) {
    c.id = puzzleId(c.config, c.moves);
    if (seenIds.has(c.id)) {
      count('sameId', c);
      continue;
    }
    seenIds.add(c.id);
    if (blocklist.has(c.id)) count('blocked', c);
    else if (keptIds.has(c.id)) count('shipped', c);
    else if (c.type === 'win' && c.n === 1) count('trivial', c);
    else if (c.type === 'win' && c.steps[c.steps.length - 1] !== 1) count('lastStep', c);
    else if (c.legal === 0) count('stuck', c);
    else list.push(c);
  }
  // one forced sequence gives one puzzle: drop a candidate whose position lies on an earlier one's main line
  const byGame = new Map();
  for (const c of list) {
    const [game, ply] = c.source.split('@');
    c._game = game;
    c._ply = Number(ply);
    if (!byGame.has(game)) byGame.set(game, []);
    byGame.get(game).push(c);
  }
  const keptPerGame = new Map();
  for (const p of kept) {
    const g = p.source.split('@')[0];
    keptPerGame.set(g, (keptPerGame.get(g) || 0) + 1);
  }
  list = [];
  for (const [game, cands] of byGame) {
    cands.sort((a, b) => a._ply - b._ply);
    const mine = [];
    for (const c of cands) {
      const moves = c.moves ? c.moves.split(' ') : [];
      const onLine = mine.some((a) => {
        const prefix = (a.moves ? a.moves.split(' ') : []).concat(a.line);
        return moves.length > prefix.length - a.line.length && moves.length <= prefix.length && moves.every((m, i) => m === prefix[i]);
      });
      if (onLine) count('sameLine', c);
      else mine.push(c);
    }
    mine.sort((a, b) => (b.mistake === true) - (a.mistake === true) || lengthOf(b) - lengthOf(a) || (a.id < b.id ? -1 : 1));
    const room = Math.max(0, perGame - (keptPerGame.get(game) || 0));
    for (const c of mine.slice(room)) count('perGame', c);
    list.push(...mine.slice(0, room));
  }
  // duplicates up to the 16 symmetries, against the kept puzzles too
  const seen = new Set(kept.map((p) => puzzleSymmetryKey(puzzleState(p))));
  list.sort((a, b) => (b.mistake === true) - (a.mistake === true) || lengthOf(b) - lengthOf(a) || (a.id < b.id ? -1 : 1));
  const out = [];
  for (const c of list) {
    const k = puzzleSymmetryKey(puzzleState(c));
    if (seen.has(k)) {
      count('duplicate', c);
      continue;
    }
    seen.add(k);
    c._sym = k;
    out.push(c);
  }
  for (const c of out) byType[c.type].left = (byType[c.type].left || 0) + 1;
  return { candidates: out, drop, byType };
}

/** The shipped form of a puzzle. */
export function shippedPuzzle(c, engine) {
  return {
    id: c.id,
    type: c.type,
    side: c.side,
    ...(c.type === 'win' ? { n: c.n } : { m: c.m }),
    line: c.line,
    band: c.band,
    rank: c.rank,
    level: c.level,
    nodes: c.nodes,
    config: c.config,
    moves: c.moves,
    source: c.source,
    engine: c.engine && c.shipped ? c.engine : engine,
  };
}

function readJson(file, dflt) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : dflt;
}

/** Runs jobs ({kind, p}) on worker threads; `done(job, value)` is called for each result. */
async function runJobs(jobs, threads, done, log, what) {
  if (!jobs.length) return;
  const t0 = Date.now();
  let next = 0;
  let finished = 0;
  await new Promise((resolve) => {
    let running = 0;
    for (let t = 0; t < Math.max(1, Math.min(threads, jobs.length)); t++) {
      const w = new Worker(new URL(import.meta.url), { workerData: 'build' });
      running++;
      const feed = () => w.postMessage(next < jobs.length ? jobs[next++] : 'done');
      w.on('message', ({ id, kind, value }) => {
        done({ id, kind }, value);
        if (++finished % 200 === 0) log(`  ${what}: ${finished}/${jobs.length}, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      w.on('error', (e) => log(`worker error: ${e.stack || e}\n`));
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
}

/** The fields a worker needs to replay and check a puzzle. */
const jobPuzzle = (c) => ({ id: c.id, type: c.type, side: c.side, n: c.n, m: c.m, line: c.line, config: c.config, moves: c.moves });

/**
 * Chooses puzzles for one band: the kept ones first, then new ones up to `target`, half of each type as far as the
 * data allows. Within a type the variety classes are taken in turn (each class: after a mistake first, then by id).
 * Respects the per-pattern and per-game limits and skips ids in `rejected`.
 */
export function chooseBand(kept, pool, target, { perPattern, perGame, patternCount, gameCount, rejected, fill = true }) {
  const chosen = [];
  const want = { win: Math.ceil(target / 2), defend: Math.floor(target / 2) };
  const have = { win: 0, defend: 0 };
  for (const p of kept) have[p.type]++;
  const queues = {};
  for (const type of ['win', 'defend']) {
    const classes = new Map();
    for (const c of pool.filter((x) => x.type === type)) {
      const v = varietyOf(c);
      if (!classes.has(v)) classes.set(v, []);
      classes.get(v).push(c);
    }
    for (const list of classes.values()) list.sort((a, b) => (b.mistake === true) - (a.mistake === true) || (a.id < b.id ? -1 : 1));
    queues[type] = [...classes.keys()].sort().map((k) => classes.get(k));
  }
  const take = (type) => {
    const lists = queues[type];
    while (lists.some((l) => l.length)) {
      for (const l of lists) {
        while (l.length) {
          const c = l.shift();
          if (rejected.has(c.id)) continue;
          if ((patternCount.get(c._pattern) || 0) >= perPattern) continue;
          if ((gameCount.get(c._game) || 0) >= perGame) continue;
          patternCount.set(c._pattern, (patternCount.get(c._pattern) || 0) + 1);
          gameCount.set(c._game, (gameCount.get(c._game) || 0) + 1);
          lists.push(lists.shift()); // next time start with the next class
          return c;
        }
      }
    }
    return null;
  };
  let total = kept.length;
  for (const type of ['win', 'defend']) {
    while (have[type] < want[type] && total < target) {
      const c = take(type);
      if (!c) break;
      chosen.push(c);
      have[type]++;
      total++;
    }
  }
  // one type short: fill up with the other (unless --no-fill)
  for (const type of fill ? ['win', 'defend'] : []) {
    while (total < target) {
      const c = take(type);
      if (!c) break;
      chosen.push(c);
      total++;
    }
  }
  return chosen;
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const perBand = Number(arg('per-band', 1000));
  const perGame = Number(arg('per-game', 2));
  const perPattern = Number(arg('per-pattern', 3));
  const fill = !argv.includes('--no-fill');
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const mined = String(arg('mined', '')).split(',').filter(Boolean).map((d) => path.resolve(d));
  const log = (s) => process.stderr.write(s);
  const report = { built: new Date().toISOString().slice(0, 10), options: { perBand, perGame, perPattern, mined: mined.map((d) => path.basename(d)) } };

  const blockFile = readJson(BLOCKLIST_FILE, { ids: [] });
  const blocklist = new Set(blockFile.ids || []);
  // the Expert band is built by scripts/expert-build.mjs: here it is only kept, unchanged, and nothing new may be one of its positions
  const whole = readJson(PUZZLE_FILE, { puzzles: [] }).puzzles;
  const expert = whole.filter((p) => p.band === PUZZLE_EXPERT);
  const current = whole.filter((p) => p.band !== PUZZLE_EXPERT);
  const ratings = readJson(RATINGS_FILE, {});
  const reference = readJson(REFERENCE_FILE, {});
  const defendRules = readJson(DEFEND_CACHE_FILE, {});
  let sinceSave = 0;
  const saveCaches = () => {
    fs.writeFileSync(RATINGS_FILE, JSON.stringify(ratings));
    fs.writeFileSync(REFERENCE_FILE, JSON.stringify(reference));
    fs.writeFileSync(DEFEND_CACHE_FILE, JSON.stringify(defendRules));
  };
  const refOf = (id) => (reference[id] && reference[id].v === REFERENCE_VERSION ? reference[id].ok : undefined);
  // the Defend rules B and C (scripts/puzzle-defend-rules.mjs): undefined (not checked yet), null (accepted) or the verdict
  const defendOf = (c) => (c.type !== 'defend' ? null : defendRules[c.id] && defendRules[c.id].v === DEFEND_RULES_VERSION ? defendVerdict(defendRules[c.id].results) : undefined);
  const defendJobs = (list) => list.filter((c) => defendOf(c) === undefined).map((c) => ({ kind: 'defend', p: jobPuzzle(c) }));
  const storeDefend = ({ id }, value) => (defendRules[id] = value);

  // 1. kept puzzles, each confirmed by the reference check (cached)
  let kept = current.filter((p) => !blocklist.has(p.id)).map((p) => ({ ...p, shipped: true }));
  const refJobs = kept.filter((p) => refOf(p.id) === undefined).map((p) => ({ kind: 'ref', p: jobPuzzle(p) }));
  log(`${kept.length} puzzles kept from ${path.relative(ROOT, PUZZLE_FILE)}; reference check of ${refJobs.length} (others cached)\n`);
  await runJobs(refJobs, threads, ({ id }, value) => (reference[id] = { v: REFERENCE_VERSION, ok: value }), log, 'reference (kept)');
  saveCaches();
  const failedKept = kept.filter((p) => refOf(p.id) !== true);
  if (failedKept.length) {
    blockFile.reasons = blockFile.reasons || {};
    for (const p of failedKept) {
      blockFile.ids.push(p.id);
      blockFile.reasons[p.id] = `failed the reference check: ${refOf(p.id)}`;
      blocklist.add(p.id);
      log(`  kept puzzle ${p.id} FAILED the reference check (${refOf(p.id)}): put on the blocklist\n`);
    }
    fs.writeFileSync(BLOCKLIST_FILE, blocklistText(blockFile));
    kept = kept.filter((p) => refOf(p.id) === true);
  }
  // kept Defend puzzles must pass the Defend rules too (normally done once by scripts/puzzles-defend-curate.mjs --apply)
  await runJobs(defendJobs(kept), threads, storeDefend, log, 'defend rules (kept)');
  saveCaches();
  const failedDefend = kept.filter((p) => defendOf(p));
  if (failedDefend.length) {
    blockFile.reasons = blockFile.reasons || {};
    for (const p of failedDefend) {
      blockFile.ids.push(p.id);
      blockFile.reasons[p.id] = `failed the Defend rules: ${JSON.stringify(defendOf(p))}`;
      blocklist.add(p.id);
      log(`  kept puzzle ${p.id} failed the Defend rules (${JSON.stringify(defendOf(p))}): put on the blocklist\n`);
    }
    fs.writeFileSync(BLOCKLIST_FILE, blocklistText(blockFile));
    kept = kept.filter((p) => !defendOf(p));
  }
  report.kept = { checked: current.length, failedReference: failedKept.map((p) => ({ id: p.id, why: refOf(p.id) })), failedDefendRules: failedDefend.map((p) => ({ id: p.id, why: defendOf(p) })) };

  // 2-3. candidates
  const { all, funnel } = await readCandidates(mined);
  report.mining = funnel;
  let { candidates, drop, byType } = filterCandidates(all, { kept: kept.concat(expert), blocklist, perGame });
  log(`${all.length} candidates read; dropped ${JSON.stringify(drop)}; ${candidates.length} left\n`);
  report.candidates = { read: all.length, dropped: drop, left: candidates.length, byType };
  // the Defend rules B and C on every Defend candidate first (cached): only those that pass are rated and chosen
  log(`Defend rules on ${defendJobs(candidates).length} Defend candidates (others cached)\n`);
  await runJobs(defendJobs(candidates), threads, (job, value) => {
    storeDefend(job, value);
    if (++sinceSave % 200 === 0) saveCaches();
  }, log, 'defend rules (candidates)');
  saveCaches();
  const defendFailed = { B: 0, C: 0, unresolved: 0 };
  for (const c of candidates) if (defendOf(c)) defendFailed[defendOf(c).rule]++;
  report.candidates.defendRules = { checked: candidates.filter((c) => c.type === 'defend').length, failed: defendFailed };
  log(`Defend candidates failing the rules: ${JSON.stringify(defendFailed)}\n`);
  candidates = candidates.filter((c) => !defendOf(c));
  for (const c of candidates) c._pattern = puzzlePattern(c);
  for (const p of kept) {
    p._pattern = puzzlePattern(p);
    p._game = p.source.split('@')[0];
  }

  // 4. difficulty (cached)
  const rateJobs = candidates.filter((c) => !ratings[c.id] || ratings[c.id].v !== RATE_VERSION).map((c) => ({ kind: 'rate', p: jobPuzzle(c) }));
  log(`rating ${rateJobs.length} candidates (${candidates.length - rateJobs.length} cached)\n`);
  await runJobs(rateJobs, threads, ({ id }, level) => {
    ratings[id] = { v: RATE_VERSION, level };
    if (++sinceSave % 500 === 0) saveCaches();
  }, log, 'rating');
  saveCaches();
  for (const c of candidates) {
    c.level = ratings[c.id].level;
    c.score = difficulty(c);
    c.band = bandOf(c.score);
  }
  const pool = {};
  for (const band of PUZZLE_BANDS) {
    pool[band] = {};
    for (const type of ['win', 'defend']) pool[band][type] = candidates.filter((c) => c.band === band && c.type === type).length;
  }
  report.pool = pool;
  log(`pool after rating: ${JSON.stringify(pool)}\n`);
  if (argv.includes('--rate-only')) process.exit(0); // only fill the rating cache (e.g. while mining goes on)

  // 5-6. choose; replace new puzzles that fail the reference check
  const rejected = new Set();
  const defendRejected = new Set();
  let chosen;
  for (let round = 1; ; round++) {
    const patternCount = new Map();
    const gameCount = new Map();
    for (const p of kept) {
      patternCount.set(p._pattern, (patternCount.get(p._pattern) || 0) + 1);
      gameCount.set(p._game, (gameCount.get(p._game) || 0) + 1);
    }
    chosen = [];
    for (const band of PUZZLE_BANDS) {
      const k = kept.filter((p) => p.band === band);
      chosen.push(...k, ...chooseBand(k, candidates.filter((c) => c.band === band), perBand, { perPattern, perGame, patternCount, gameCount, rejected, fill }));
    }
    const todo = chosen.filter((c) => !c.shipped && refOf(c.id) === undefined).map((c) => ({ kind: 'ref', p: jobPuzzle(c) }));
    log(`choice round ${round}: ${chosen.length} puzzles; reference check of ${todo.length} new ones\n`);
    await runJobs(todo, threads, ({ id }, value) => {
      reference[id] = { v: REFERENCE_VERSION, ok: value };
      if (++sinceSave % 100 === 0) saveCaches();
    }, log, 'reference');
    await runJobs(defendJobs(chosen.filter((c) => !c.shipped)), threads, storeDefend, log, 'defend rules');
    saveCaches();
    const bad = chosen.filter((c) => !c.shipped && (refOf(c.id) !== true || defendOf(c)));
    if (!bad.length) break;
    for (const c of bad) {
      rejected.add(c.id);
      if (defendOf(c)) defendRejected.add(c.id);
      log(`  ${c.id} failed ${defendOf(c) ? `the Defend rules (${JSON.stringify(defendOf(c))})` : `the reference check (${refOf(c.id)})`}; replaced\n`);
    }
  }
  const candById = new Map(candidates.map((c) => [c.id, c]));
  report.defendRulesRejected = [...defendRejected].map((id) => ({ id, band: candById.get(id).band, why: defendOf(candById.get(id)) }));
  report.referenceRejected = [...rejected].filter((id) => !defendRejected.has(id)).map((id) => ({ id, type: candById.get(id).type, band: candById.get(id).band, why: refOf(id) }));
  report.accepted = {};
  for (const band of PUZZLE_BANDS) {
    for (const type of ['win', 'defend']) {
      const here = chosen.filter((c) => c.band === band && c.type === type);
      report.accepted[`${band} ${type}`] = { kept: here.filter((c) => c.shipped).length, new: here.filter((c) => !c.shipped).length, pool: pool[band][type] };
    }
  }

  // 7. proof size, order, write
  const nodeJobs = chosen.filter((c) => !Number.isFinite(ratings[c.id] && ratings[c.id].nodes)).map((c) => ({ kind: 'nodes', p: jobPuzzle(c) }));
  log(`proof size of ${nodeJobs.length} puzzles\n`);
  await runJobs(nodeJobs, threads, ({ id }, value) => {
    ratings[id] = { ...(ratings[id] || { v: RATE_VERSION, level: null }), nodes: value };
  }, log, 'proof size');
  saveCaches();
  for (const c of chosen) {
    c.nodes = ratings[c.id].nodes;
    if (c.legal === undefined) c.legal = legalMoves(puzzleState(c)).length;
    if (c.shipped) c.score = difficulty(c);
  }
  for (const band of PUZZLE_BANDS) {
    chosen
      .filter((c) => c.band === band)
      .sort((a, b) => a.score - b.score || a.nodes - b.nodes || a.legal - b.legal || (a.id < b.id ? -1 : 1))
      .forEach((c, i) => (c.rank = i));
  }
  chosen.sort((a, b) => PUZZLE_BANDS.indexOf(a.band) - PUZZLE_BANDS.indexOf(b.band) || a.rank - b.rank);
  const engine = engineVersion().slice(0, 12);
  const file = {
    v: PUZZLE_FILE_VERSION,
    solver: SOLVER_VERSION,
    mode: 'basic',
    built: report.built,
    count: chosen.length + expert.length,
    puzzles: chosen.map((c) => shippedPuzzle(c, engine)).concat(expert),
  };
  fs.mkdirSync(path.dirname(PUZZLE_FILE), { recursive: true });
  const text = JSON.stringify(file, null, 0).replace(/\},\{"id"/g, '},\n{"id"') + '\n';
  fs.writeFileSync(PUZZLE_FILE, text);

  const table = {};
  for (const c of chosen) {
    const k = `${c.band} ${c.type}${c.type === 'win' ? c.n : c.m}`;
    table[k] = (table[k] || 0) + 1;
  }
  const patterns = new Map();
  for (const c of chosen) patterns.set(c._pattern, (patterns.get(c._pattern) || 0) + 1);
  report.shipped = { count: chosen.length, kept: kept.length, bytes: Buffer.byteLength(text), gzipBytes: zlib.gzipSync(text).length, byBandKind: table, patterns: patterns.size, sides: { r: chosen.filter((c) => c.side === 'r').length, w: chosen.filter((c) => c.side === 'w').length } };
  fs.mkdirSync(path.join(ROOT, 'docs', 'puzzles'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'puzzles', 'build.json'), JSON.stringify(report, null, 1) + '\n');
  log(`\nwrote ${path.relative(ROOT, PUZZLE_FILE)}: ${chosen.length} puzzles (${(report.shipped.bytes / 1024).toFixed(0)} KB, ${(report.shipped.gzipBytes / 1024).toFixed(0)} KB gzipped) ${JSON.stringify(table)}\n`);
  log(`report: docs/puzzles/build.json\n`);
}
