// Builds the Expert band of puzzles/classic.json from the mined chains (PUZZLES.md, "Expert puzzles"). Every other puzzle of
// the file stays as it is, except a shorter one that is a part of an Expert puzzle of the band: the longer one replaces it.
// Every Expert puzzle already shipped stays.
//
//   npm run puzzles:expert:build -- --mined ../expert-data/expert --audit ../expert-data/audit --threads 4
//     --check-only   only check what is mined so far (while the miner still runs)
//   then: npm run puzzles:audit -- --out ../expert-data/audit --apply, node build.mjs, npm run puzzles:verify
//
// 1. Candidates: the longest chain of each game (scripts/expert-lib.mjs), else that game's next one, if it is no withdrawn
//    puzzle. If it shares a position in which the player moves with another puzzle (the 16 symmetries counted as the same:
//    mirror images, colours swapped), the longer of the two stays; of equal ones the puzzle already served.
// 2. Every candidate the band can use goes through the audit (scripts/puzzles-audit.mjs, auditPuzzle): replay, rules A, B and C, the judge at
//    every step and the independent reference solver. The results are kept in the audit's own file, so nothing is proved twice.
// 3. The band: every longer chain that passed, and as many of EXPERT_MIN saving moves as EXPERT_SHORT_SHARE allows, those
//    that replace no served puzzle first, then those from games that give no other puzzle, then those the bot in the game missed. Order (rank): fewer saving moves first, then smaller proofs.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT, engineVersion } from './game-store.mjs';
import { applyMove } from '../src/engine.js';
import { dailyAddDays } from '../src/daily.js';
import { puzzleId, puzzleOwnMoves, puzzleState, puzzleSymmetryKey, PUZZLE_EXPERT } from '../src/puzzles.js';
import { solverAnalyzeDefend } from '../src/solver.js';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';
import { classicText, withdrawPuzzles } from './puzzles-withdraw.mjs';
import { auditPuzzle, readResults } from './puzzles-audit.mjs';
import { auditRules, puzzleHash } from './puzzle-verified.mjs';
import { readExpert, expertLengths } from './expert-mine.mjs';
import { expertBandSize, EXPERT_MIN } from './expert-lib.mjs';

/** The symmetry keys of every position of puzzle p in which the player has to move. */
export function expertKeys(p) {
  const keys = [];
  let s = puzzleState(p);
  for (let i = 0; i < p.line.length; i++) {
    if (i % 2 === 0) keys.push(puzzleSymmetryKey(s));
    s = applyMove(s, p.line[i]);
  }
  return keys;
}

/** A mined chain in the stored form (rank and nodes come later). */
export function expertPuzzle(r) {
  const { side, line, mSteps, config, moves, source } = r;
  return { id: puzzleId(config, moves), type: 'defend', side, m: mSteps[0], line, mSteps, band: PUZZLE_EXPERT, config, moves, source };
}

/** Puzzles that are the daily puzzle of a day up to this many days ahead are never replaced. */
export const EXPERT_DAILY_GUARD = 14;

/**
 * Step 1. records: mined chains; served: the puzzles of the file; blocked: withdrawn ids; fixed: ids of served puzzles that
 * must stay. Returns {list, drop}; `replaces` of a candidate: the ids of the shorter served puzzles that are a part of it.
 */
export function expertCandidates(records, { served = [], blocked = new Set(), fixed = new Set() } = {}) {
  const drop = { withdrawn: 0, sameAsServed: 0, duplicate: 0, sameGame: 0 };
  const game = (p) => p.source.split('@')[0];
  const ply = (p) => Number(p.source.split('@')[1]);
  const games = new Set(served.map(game));
  const theirs = new Map(); // position -> the served puzzles that have it
  for (const q of served) for (const k of expertKeys(q)) theirs.set(k, (theirs.get(k) || []).concat(q));
  const stays = (q, r) => q.band === PUZZLE_EXPERT || fixed.has(q.id) || puzzleOwnMoves(q) >= r.length;
  const seen = new Set();
  const list = [];
  const used = new Set();
  const order = records.slice().sort((a, b) => b.length - a.length || (game(a) < game(b) ? -1 : game(a) > game(b) ? 1 : ply(a) - ply(b)));
  for (const r of order) {
    const p = expertPuzzle(r);
    if (used.has(game(r))) drop.sameGame++;
    else if (blocked.has(p.id)) drop.withdrawn++;
    else {
      const keys = expertKeys(p);
      const same = new Set(keys.flatMap((k) => theirs.get(k) || []));
      if ([...same].some((q) => stays(q, r))) drop.sameAsServed++;
      else if (keys.some((k) => seen.has(k))) drop.duplicate++;
      else {
        for (const k of keys) seen.add(k);
        used.add(game(r));
        list.push({ p, length: r.length, played: r.played, gameUsed: games.has(game(r)), replaces: [...same].map((q) => q.id) });
      }
    }
  }
  return { list, drop };
}

/** Step 3: which of the proved candidates ({p, length, played, gameUsed, replaces}) make the band. `kept`: Expert puzzles already shipped. */
export function expertChoose(proved, kept = []) {
  const long = proved.filter((c) => c.length > EXPERT_MIN);
  const short = proved.filter((c) => c.length === EXPERT_MIN).sort((a, b) => (a.replaces.length > 0) - (b.replaces.length > 0) || a.gameUsed - b.gameUsed || a.played - b.played || (a.p.id < b.p.id ? -1 : 1));
  const keptShort = kept.filter((p) => p.mSteps.length === EXPERT_MIN).length;
  const allLong = long.length + kept.length - keptShort;
  const room = expertBandSize(short.length + keptShort, allLong) - allLong - keptShort;
  return long.concat(short.slice(0, Math.max(0, room)));
}

/** Positions src/solver.js visits to prove every step (the finer order within the band). */
export function expertNodes(p) {
  let s = puzzleState(p);
  let nodes = 0;
  for (let i = 0; i < p.line.length; i++) {
    if (i % 2 === 0) nodes += solverAnalyzeDefend(s, { history: 'free' }).nodes || 0;
    s = applyMove(s, p.line[i]);
  }
  return nodes;
}

if (!isMainThread && workerData === 'expert-build') {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    parentPort.postMessage(job.nodes ? { id: job.p.id, nodes: expertNodes(job.p) } : auditPuzzle(job.p, 'main'));
  });
}

async function runJobs(jobs, threads, onResult) {
  await new Promise((resolve, reject) => {
    let next = 0;
    let running = Math.min(threads, jobs.length);
    if (!running) resolve();
    for (let t = running; t > 0; t--) {
      const w = new Worker(new URL(import.meta.url), { workerData: 'expert-build' });
      const feed = () => w.postMessage(next < jobs.length ? jobs[next++] : 'done');
      w.on('message', (r) => {
        onResult(r);
        feed();
      });
      w.on('error', reject);
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : dflt);
  const log = (s) => process.stderr.write(s);
  if (!arg('mined') || !arg('audit')) throw new Error('--mined <folder> and --audit <folder> are required (folders of a data/... branch)');
  const threads = Number(arg('threads', 4));
  const auditFile = path.join(path.resolve(arg('audit')), 'audit.jsonl.gz');
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  const file = JSON.parse(fs.readFileSync(PUZZLE_FILE, 'utf8'));
  const block = JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8'));
  const mined = readExpert(path.resolve(arg('mined')));
  const today = new Date().toISOString().slice(0, 10);
  const days = JSON.parse(fs.readFileSync(path.join(ROOT, 'puzzles', 'daily.json'), 'utf8')).days;
  const fixed = new Set(Object.keys(days).filter((d) => d <= dailyAddDays(today, EXPERT_DAILY_GUARD)).map((d) => days[d]));
  const { list, drop } = expertCandidates(mined.records, { served: file.puzzles, blocked: new Set(block.ids), fixed });
  const byLength = (cs) => cs.reduce((o, c) => ({ ...o, [c.length]: (o[c.length] || 0) + 1 }), {});
  log(`${mined.games.size} games, ${mined.records.length} chains (best of each game: ${JSON.stringify(expertLengths(mined.records))}); candidates ${JSON.stringify(byLength(list))}, dropped ${JSON.stringify(drop)}\n`);

  const results = new Map(readResults(auditFile).filter((r) => r.pass === 'main' && r.rules === auditRules()).map((r) => [r.id, r]));
  const resultOf = (p) => (results.get(p.id) && results.get(p.id).hash === puzzleHash(p) ? results.get(p.id) : null);
  const kept = file.puzzles.filter((p) => p.band === PUZZLE_EXPERT);
  const t0 = Date.now();
  let n = 0;
  // the longer chains first, then only the short ones the band would take; a failed one makes room for the next
  const usable = () => expertChoose(list.filter((c) => !resultOf(c.p) || resultOf(c.p).ok), kept);
  for (let todo; (todo = usable().filter((c) => !resultOf(c.p))).length; ) {
    log(`${todo.length} to check\n`);
    await runJobs(todo, threads, (r) => {
      fs.appendFileSync(auditFile, zlib.gzipSync(JSON.stringify(r) + '\n'));
      results.set(r.id, r);
      if (!r.ok) log(`  ${r.id} fails: ${r.rule}: ${r.why}\n`);
      if (++n % 20 === 0) log(`  ${n} checked, ${Math.round((Date.now() - t0) / 1000)} s\n`);
    });
  }
  const proved = list.filter((c) => resultOf(c.p)?.ok);
  const failed = {};
  for (const c of list) if (resultOf(c.p)?.ok === false) failed[resultOf(c.p).rule] = (failed[resultOf(c.p).rule] || 0) + 1;
  const chosen = expertChoose(proved, kept);
  log(`proved ${JSON.stringify(byLength(proved))}, failed ${JSON.stringify(failed)}; chosen ${JSON.stringify(byLength(chosen))}, already shipped ${kept.length}\n`);
  if (!argv.includes('--check-only')) {
    const engine = engineVersion().slice(0, 12);
    const nodes = new Map();
    await runJobs(chosen.map((c) => ({ p: c.p, nodes: true })), threads, (r) => nodes.set(r.id, r.nodes));
    const added = chosen.map(({ p }) => {
      const { config, moves, source, ...head } = p;
      return { ...head, rank: 0, level: null, nodes: nodes.get(p.id), config, moves, source, engine };
    });
    // the shorter puzzles that are a part of a chosen one; one with the same start has the same id: it just gets longer
    const replaced = {};
    for (const c of chosen) for (const id of c.replaces) replaced[id] = c.p.id;
    const longer = Object.keys(replaced).filter((id) => replaced[id] === id);
    file.puzzles = file.puzzles.filter((p) => !longer.includes(p.id));
    const band = kept.concat(added).sort((a, b) => a.mSteps.length - b.mSteps.length || a.nodes - b.nodes || (a.id < b.id ? -1 : 1));
    band.forEach((p, i) => (p.rank = i));
    file.puzzles = file.puzzles.filter((p) => p.band !== PUZZLE_EXPERT).concat(band);
    file.count = file.puzzles.length;
    fs.writeFileSync(PUZZLE_FILE, classicText(file));
    const parts = Object.entries(replaced).filter(([id, by]) => id !== by);
    if (parts.length) {
      block.replaced = { ...block.replaced, ...Object.fromEntries(parts) };
      withdrawPuzzles(new Map(parts.map(([id, by]) => [id, `not faulty: a part of the longer puzzle ${by}`])), { classicFile: file, beginnerFile: { puzzles: [] }, blockFile: block, day: today });
    }
    const lengths = band.reduce((o, p) => ({ ...o, [p.mSteps.length]: (o[p.mSteps.length] || 0) + 1 }), {});
    const report = {
      date: today, games: mined.games.size, stats: mined.stats, threadSeconds: Math.round(mined.ms / 1000),
      chains: mined.records.length, bestOfEachGame: expertLengths(mined.records), dropped: drop, replacedShorter: replaced, candidates: byLength(list), failedAudit: failed,
      band: band.length, bySavingMoves: lengths, fromGamesWithAnotherPuzzle: chosen.filter((c) => c.gameUsed).length, sides: { r: band.filter((p) => p.side === 'r').length, w: band.filter((p) => p.side === 'w').length },
      kilobytes: Math.round(Buffer.byteLength(band.map((p) => JSON.stringify(p)).join('\n')) / 1024),
    };
    fs.writeFileSync(path.join(ROOT, 'docs', 'puzzles', 'expert-build.json'), JSON.stringify(report, null, 1) + '\n');
    log(`${path.relative(ROOT, PUZZLE_FILE)}: ${band.length} Expert puzzles ${JSON.stringify(lengths)}\n`);
  }
}
