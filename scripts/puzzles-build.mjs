// Builds the shipped puzzle file puzzles/classic.json from the mined candidates (data/puzzles/*.jsonl, written by
// npm run puzzles:mine). Not part of npm test.
//
//   npm run puzzles:build                 (rates new candidates with the bot levels, then writes the file)
//   npm run puzzles:build -- --target 300 --threads 4
//
// Steps (PUZZLES.md, "How puzzles are shipped"):
//  1. read every candidate; drop the ids in puzzles/blocklist.json;
//  2. quality: a win must have one winning move at every step (the last step too unless --any-last);
//     at most --per-game puzzles from one stored game, and never two from the same forced sequence;
//  3. remove duplicates: the same position under any rotation or reflection (the rules are symmetric: test/solver.test.js);
//  4. difficulty: each bot level plays the puzzle with the same budget; the lowest level that solves it (2 of 3 seeds)
//     is cached in data/puzzles/ratings.json, so a rebuild only rates new puzzles;
//  5. bands Easy / Medium / Hard from that level and the length, order within each band, choose --target puzzles,
//     and write puzzles/classic.json (format: src/puzzles.js).
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { ROOT, engineVersion } from './game-store.mjs';
import { virtualClock, POSITIONS_PER_MS } from './bot-match-lib.mjs';
import { chooseMove, BOT_LEVEL_IDS } from '../src/bot.js';
import { formatMove } from '../src/engine.js';
import { SOLVER_VERSION } from '../src/solver.js';
import { puzzleId, PuzzlePlay, PUZZLE_FILE_VERSION, PUZZLE_BANDS } from '../src/puzzles.js';

/** Where npm run puzzles:mine writes its candidates (scripts/puzzles-mine.mjs). */
export const MINED_DIR = path.join(ROOT, 'data', 'puzzles');
export const PUZZLE_FILE = path.join(ROOT, 'puzzles', 'classic.json');
export const BLOCKLIST_FILE = path.join(ROOT, 'puzzles', 'blocklist.json');
const RATINGS_FILE = path.join(MINED_DIR, 'ratings.json');

/** The bot's budget per move when rating, the same for every level: 100 000 positions on the virtual clock. */
export const RATE_NODES = 100000;
export const RATE_SEEDS = [1, 2, 3];
/** Version of the rating method: ratings cached with another version are made again. */
const RATE_VERSION = 1;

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

if (!isMainThread && workerData === 'rate') {
  parentPort.on('message', (p) => {
    if (p === 'done') process.exit(0);
    parentPort.postMessage({ id: p.id, level: rateLevel(p) });
  });
}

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

/** The candidates after steps 1-3 (no rating yet), with their id, and the counts of what was dropped. */
export function selectCandidates({ anyLast = false, perGame = 2, blocklist = new Set() } = {}) {
  const drop = { blocked: 0, lastStep: 0, sameLine: 0, perGame: 0, duplicate: 0 };
  // a round's file is committed compressed (<run>.jsonl.gz; *.jsonl is not committed): read one of the two, not both
  const names = fs.existsSync(MINED_DIR) ? fs.readdirSync(MINED_DIR) : [];
  const files = names.filter((f) => f.endsWith('.jsonl.gz') || (f.endsWith('.jsonl') && !names.includes(f + '.gz'))).sort();
  let all = [];
  for (const f of files) all = all.concat(readJsonl(path.join(MINED_DIR, f)));
  const read = all.length;
  for (const c of all) c.id = puzzleId(c.config, c.moves);
  // quality: a unique last step unless allowed
  all = all.filter((c) => {
    if (blocklist.has(c.id)) return !++drop.blocked;
    if (c.type === 'win' && !anyLast && c.steps[c.steps.length - 1] !== 1) return !++drop.lastStep;
    return true;
  });
  // one forced sequence gives one puzzle: drop a candidate whose position lies on an earlier candidate's main line
  const bySource = new Map();
  for (const c of all) {
    const [game, ply] = c.source.split('@');
    c._game = game;
    c._ply = Number(ply);
    if (!bySource.has(game)) bySource.set(game, []);
    bySource.get(game).push(c);
  }
  const kept = [];
  for (const list of bySource.values()) {
    list.sort((a, b) => a._ply - b._ply);
    const mine = [];
    for (const c of list) {
      const moves = c.moves ? c.moves.split(' ') : [];
      const onLine = mine.some((a) => {
        const prefix = (a.moves ? a.moves.split(' ') : []).concat(a.line);
        return moves.length > prefix.length - a.line.length && moves.length <= prefix.length &&
          moves.every((m, i) => m === prefix[i]);
      });
      if (onLine) {
        drop.sameLine++;
        continue;
      }
      mine.push(c);
    }
    // at most perGame from one game: prefer those right after a mistake, then the longer ones
    mine.sort((a, b) => (b.mistake === true) - (a.mistake === true) || lengthOf(b) - lengthOf(a));
    drop.perGame += Math.max(0, mine.length - perGame);
    kept.push(...mine.slice(0, perGame));
  }
  // duplicates (the same position under a symmetry): keep the first after a mistake, else the first by id
  kept.sort((a, b) => (b.mistake === true) - (a.mistake === true) || (a.id < b.id ? -1 : 1));
  const seen = new Set();
  const out = [];
  for (const c of kept) {
    if (seen.has(c.canon)) {
      drop.duplicate++;
      continue;
    }
    seen.add(c.canon);
    out.push(c);
  }
  return { candidates: out, read, drop };
}

/** The shipped form of a candidate. */
export function shippedPuzzle(c, engine) {
  const p = {
    id: c.id,
    type: c.type,
    side: c.side,
    ...(c.type === 'win' ? { n: c.n } : { m: c.m }),
    line: c.line,
    band: c.band,
    rank: c.rank,
    level: c.level,
    config: c.config,
    moves: c.moves,
    source: c.source,
    engine,
  };
  return p;
}

function readBlocklist() {
  if (!fs.existsSync(BLOCKLIST_FILE)) return new Set();
  const b = JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8'));
  return new Set(b.ids || []);
}

async function rateAll(list, threads, log) {
  const cache = fs.existsSync(RATINGS_FILE) ? JSON.parse(fs.readFileSync(RATINGS_FILE, 'utf8')) : {};
  const todo = list.filter((c) => !cache[c.id] || cache[c.id].v !== RATE_VERSION);
  log(`rating ${todo.length} puzzles (${list.length - todo.length} cached) with ${BOT_LEVEL_IDS.join(', ')} at ${RATE_NODES} positions per move\n`);
  const t0 = Date.now();
  let next = 0;
  let done = 0;
  await new Promise((resolve) => {
    if (!todo.length) return resolve();
    let running = 0;
    for (let t = 0; t < Math.max(1, Math.min(threads, todo.length)); t++) {
      const w = new Worker(new URL(import.meta.url), { workerData: 'rate' });
      running++;
      const feed = () => w.postMessage(next < todo.length ? todo[next++] : 'done');
      w.on('message', ({ id, level }) => {
        cache[id] = { v: RATE_VERSION, level };
        if (++done % 25 === 0) {
          fs.writeFileSync(RATINGS_FILE, JSON.stringify(cache));
          log(`  ${done}/${todo.length} rated, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        }
        feed();
      });
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  fs.mkdirSync(MINED_DIR, { recursive: true });
  fs.writeFileSync(RATINGS_FILE, JSON.stringify(cache));
  for (const c of list) c.level = cache[c.id].level;
}

/**
 * At most `max` candidates to rate (rating every candidate takes long): those already rated, then in turn one from each
 * group of the same type and length (after a mistake first, then by id), so every type and length is represented.
 */
export function rateSubset(list, max) {
  const cache = fs.existsSync(RATINGS_FILE) ? JSON.parse(fs.readFileSync(RATINGS_FILE, 'utf8')) : {};
  const out = list.filter((c) => cache[c.id] && cache[c.id].v === RATE_VERSION).slice(0, max);
  const groups = new Map();
  for (const c of list) {
    if (out.includes(c)) continue;
    const k = `${c.type}${lengthOf(c)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  for (const g of groups.values()) g.sort((a, b) => (b.mistake === true) - (a.mistake === true) || (a.id < b.id ? -1 : 1));
  while (out.length < max && [...groups.values()].some((g) => g.length)) {
    for (const g of groups.values()) if (g.length && out.length < max) out.push(g.shift());
  }
  return out;
}

/** Chooses about `target` puzzles: balanced between bands, and between types within a band as far as the data allows. */
export function choose(list, target) {
  const perBand = Math.ceil(target / PUZZLE_BANDS.length);
  const out = [];
  const pick = (pool, n) => {
    // alternate types; within a type, take the lengths in turn (variety, not easiest first), after a mistake first
    const byType = { win: [], defend: [] };
    for (const c of pool) byType[c.type].push(c);
    const order = (a, b) => (b.mistake === true) - (a.mistake === true) || (a.id < b.id ? -1 : 1);
    for (const k of Object.keys(byType)) {
      const groups = new Map();
      for (const c of byType[k].sort(order)) {
        if (!groups.has(lengthOf(c))) groups.set(lengthOf(c), []);
        groups.get(lengthOf(c)).push(c);
      }
      const lists = [...groups.keys()].sort((a, b) => a - b).map((len) => groups.get(len));
      const turns = [];
      while (lists.some((g) => g.length)) for (const g of lists) if (g.length) turns.push(g.shift());
      byType[k] = turns;
    }
    const res = [];
    let turn = 0;
    while (res.length < n && (byType.win.length || byType.defend.length)) {
      const k = turn++ % 2 === 0 ? 'win' : 'defend';
      const from = byType[k].length ? byType[k] : byType[k === 'win' ? 'defend' : 'win'];
      res.push(from.shift());
    }
    return res;
  };
  const left = [];
  for (const band of PUZZLE_BANDS) {
    const pool = list.filter((c) => c.band === band);
    const got = pick(pool, perBand);
    out.push(...got);
    left.push(...pool.filter((c) => !got.includes(c)));
  }
  // a band with too few: fill up from the others
  if (out.length < target) out.push(...pick(left, target - out.length));
  return out;
}

if (isMainThread && process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const target = Number(arg('target', 300));
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const anyLast = argv.includes('--any-last');
  const log = (s) => process.stderr.write(s);
  const blocklist = readBlocklist();
  const { candidates, read, drop } = selectCandidates({ anyLast, perGame: Number(arg('per-game', 2)), blocklist });
  log(`${read} candidates read; dropped ${JSON.stringify(drop)}; ${candidates.length} left\n`);
  const rateMax = Number(arg('rate-max', 0));
  if (rateMax && candidates.length > rateMax) {
    const kept = rateSubset(candidates, rateMax);
    log(`rating only ${kept.length} of ${candidates.length} (--rate-max): the same number from each type and length\n`);
    candidates.splice(0, candidates.length, ...kept);
  }
  await rateAll(candidates, threads, log);
  for (const c of candidates) {
    c.score = difficulty(c);
    c.band = bandOf(c.score);
  }
  const chosen = choose(candidates, target);
  for (const band of PUZZLE_BANDS) {
    chosen
      .filter((c) => c.band === band)
      .sort((a, b) => a.score - b.score || a.legal - b.legal || (a.id < b.id ? -1 : 1))
      .forEach((c, i) => (c.rank = i));
  }
  chosen.sort((a, b) => PUZZLE_BANDS.indexOf(a.band) - PUZZLE_BANDS.indexOf(b.band) || a.rank - b.rank);
  const engine = engineVersion().slice(0, 12);
  const file = {
    v: PUZZLE_FILE_VERSION,
    solver: SOLVER_VERSION,
    mode: 'basic',
    built: new Date().toISOString().slice(0, 10),
    count: chosen.length,
    puzzles: chosen.map((c) => shippedPuzzle(c, engine)),
  };
  fs.mkdirSync(path.dirname(PUZZLE_FILE), { recursive: true });
  fs.writeFileSync(PUZZLE_FILE, JSON.stringify(file, null, 0).replace(/\},\{"id"/g, '},\n{"id"') + '\n');
  // report
  const table = {};
  for (const c of chosen) {
    const k = `${c.band} ${c.type}`;
    table[k] = (table[k] || 0) + 1;
  }
  const levels = {};
  for (const c of candidates) levels[c.level] = (levels[c.level] || 0) + 1;
  log(`\nwrote ${path.relative(ROOT, PUZZLE_FILE)}: ${chosen.length} puzzles ${JSON.stringify(table)}\n`);
  log(`lowest solving level over all ${candidates.length} candidates (0 beginner .. 3 hard, 4 none): ${JSON.stringify(levels)}\n`);
}
