// Puzzle miner (Classic): replays stored bot games (data/selfplay/, DATA.md), and proves candidate positions with the
// shared solver (src/solver.js). Every accepted candidate is written to data/puzzles/<run>.jsonl as one JSON line; the
// games looked at go to data/puzzles/<run>.games.txt, so a later round skips them. Not part of npm test.
//
//   npm run puzzles:mine -- --minutes 60 --threads 4
//   npm run puzzles:mine -- --games 50 --window 20          (a quick sample)
//
// Options: --minutes M (stop after M minutes; games in progress are finished), --games N (at most N games),
// --threads T, --window W (positions looked at: the last W before the game's end, default 24), --nodes K (search budget
// per question, default 400000 positions), --label NAME, --files a,b (only these stored files, by name part).
// The last step of a win may have several King moves here (steps[] records how many); the build decides (PUZZLES.md).
// `nodes` of a candidate: positions the solver visited to prove it without history (a finer difficulty key).
// The large self-play runs (data branch) are mined by scripts/puzzles-mine-shards.mjs, which uses mineGame below.
// See PUZZLES.md ("How puzzles are mined") for what is accepted. A defence must also pass rules B and C
// (scripts/puzzle-defend-rules.mjs): stats defendB, defendC and defendUnresolved count the ones that do not.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeFiles, readStore, storedStates, runName, engineVersion, ROOT } from './game-store.mjs';
import { solverAnalyzeWin, solverAnalyzeDefend, Solver, SolverError } from '../src/solver.js';
import { puzzleCanonicalKey, puzzleObviousKingInOne, PUZZLE_MAX_N, PUZZLE_MAX_K } from '../src/puzzles.js';
import { parseGameText } from '../src/game-record.js';
import { searchMoves, legalMoves } from '../src/engine.js';
import { checkDefendRules } from './puzzle-defend-rules.mjs';

export { MINED_DIR } from './puzzles-build.mjs';
import { MINED_DIR } from './puzzles-build.mjs';

/** Did the previous mover have a move that does not allow the forced King? (win puzzles; free history, budgeted) */
function afterMistake(prev, n, maxNodes) {
  if (!prev || prev.result) return null;
  const s = new Solver({ history: 'free', maxNodes });
  const node = s.root(prev);
  try {
    for (const code of searchMoves(node)) {
      const c = s.child(node, code);
      if (c.result) {
        if (c.result.winner === prev.turn) return true; // it could even have won
        continue;
      }
      if (!s.attackerWins(c, n)) return true;
    }
    return false;
  } catch (e) {
    if (e instanceof SolverError) return null; // unknown
    throw e;
  }
}

const sameWin = (a, b) => a && b && a.n === b.n && a.ok && b.ok && a.line.join(' ') === b.line.join(' ');
const sameDefend = (a, b) => a && b && a.m === b.m && a.save === b.save;

/**
 * Looks at one stored game. Returns {candidates: [...], stats}. A candidate is proved under the real rules and
 * without Ko and repetition ('free'), with the same answer.
 */
export function mineGame(line, { window = 24, skip = 0, maxNodes = 400000, strictLast = false } = {}) {
  const stats = { positions: 0, win: 0, defend: 0, nonUnique: 0, obvious: 0, historyDiffers: 0, budget: 0, noMoves: 0, defendB: 0, defendC: 0, defendUnresolved: 0 };
  const out = [];
  if (line.mode !== 'basic') return { candidates: out, stats };
  const states = storedStates(line);
  const { record } = parseGameText(line.record);
  const last = states.length - 1; // the final state (game over)
  for (let i = Math.max(0, last - window); i < last - skip; i++) {
    const s = states[i];
    if (s.result) continue;
    stats.positions++;
    try {
      if (legalMoves(s).length === 0) {
        stats.noMoves++;
        continue;
      }
      const free = solverAnalyzeWin(s, { maxN: PUZZLE_MAX_N, history: 'free', maxNodes, stopEarly: true, strictLast });
      let cand = null;
      if (free) {
        if (!free.ok) {
          stats.nonUnique++;
          continue;
        }
        if (free.n === 1 && puzzleObviousKingInOne(s, free.line[0])) {
          stats.obvious++;
          continue;
        }
        const strict = solverAnalyzeWin(s, { maxN: PUZZLE_MAX_N, history: 'strict', maxNodes: maxNodes * 2, stopEarly: true, strictLast });
        if (!sameWin(free, strict)) {
          stats.historyDiffers++;
          continue;
        }
        cand = { type: 'win', n: free.n, line: free.line, steps: free.steps.map((x) => x.wins), nodes: free.nodes, mistake: afterMistake(states[i - 1], free.n, maxNodes) };
        stats.win++;
      } else {
        const fd = solverAnalyzeDefend(s, { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N, history: 'free', maxNodes });
        if (!fd) continue;
        const sd = solverAnalyzeDefend(s, { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N, history: 'strict', maxNodes: maxNodes * 2 });
        if (!sameDefend(fd, sd)) {
          stats.historyDiffers++;
          continue;
        }
        // rules B and C (scripts/puzzle-defend-rules.mjs): the saving move must really hold
        const rules = checkDefendRules({ line: [fd.save] }, s);
        if (rules.verdict) {
          stats[rules.verdict.rule === 'B' ? 'defendB' : rules.verdict.rule === 'C' ? 'defendC' : 'defendUnresolved']++;
          continue;
        }
        // for a defence, the game's own move here shows whether the bot found it (the previous move made the threat)
        cand = { type: 'defend', m: fd.m, line: [fd.save], legal: fd.moves, nodes: fd.nodes, mistake: record.moves[i] !== fd.save, chance: Math.round(rules.chance * 1000) / 1000 };
        stats.defend++;
      }
      out.push({
        ...cand,
        side: s.turn,
        source: `${line.id}@${i}`,
        config: { size: record.config.size, firstPlayer: record.config.firstPlayer, drawOnThreefold: record.config.drawOnThreefold },
        moves: record.moves.slice(0, i).join(' '),
        canon: puzzleCanonicalKey(s),
        legal: cand.legal ?? legalMoves(s).length,
        engine: line.engine,
      });
    } catch (e) {
      if (!(e instanceof SolverError)) throw e;
      if (e.code === 'BUDGET') stats.budget++;
      else stats.noMoves++;
    }
  }
  return { candidates: out, stats };
}

if (!isMainThread && workerData === 'mine') {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    const t = Date.now();
    const res = mineGame(JSON.parse(job.line), job.options);
    parentPort.postMessage({ id: job.id, ...res, ms: Date.now() - t });
  });
}

/** Game ids already looked at by earlier rounds (data/puzzles/*.games.txt). */
export function minedGameIds(dir = MINED_DIR) {
  const done = new Set();
  if (!fs.existsSync(dir)) return done;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.games.txt')) continue;
    for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) if (l) done.add(l);
  }
  return done;
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const minutes = Number(arg('minutes', Infinity));
  const maxGames = Number(arg('games', Infinity));
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const options = { window: Number(arg('window', 24)), maxNodes: Number(arg('nodes', 400000)) };
  const only = arg('files', null);
  const run = runName(arg('label', 'mine'));
  fs.mkdirSync(MINED_DIR, { recursive: true });
  const outFile = path.join(MINED_DIR, `${run}.jsonl`);
  const gamesFile = path.join(MINED_DIR, `${run}.games.txt`);
  const done = minedGameIds();
  // newest stored files first: they hold the varied games made for puzzles
  let files = storeFiles().reverse();
  if (only) files = files.filter((f) => only.split(',').some((x) => f.includes(x)));
  const queue = [];
  for (const f of files) {
    for (const g of readStore(f)) if (g.mode === 'basic' && !done.has(g.id)) queue.push(g);
  }
  const total = Math.min(queue.length, maxGames);
  console.log(`${queue.length} Classic games not mined yet; mining up to ${total} on ${threads} threads` +
    `${Number.isFinite(minutes) ? `, for at most ${minutes} min` : ''} (window ${options.window}, ${options.maxNodes} positions per question); engine ${engineVersion()}`);
  const t0 = Date.now();
  const deadline = t0 + minutes * 60000;
  const sum = {};
  let next = 0;
  let finished = 0;
  let found = 0;
  const onSignal = () => {
    console.log(`\nstopped: ${finished} games, ${found} candidates in ${outFile}`);
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  await new Promise((resolve) => {
    let running = 0;
    for (let t = 0; t < Math.max(1, Math.min(threads, total)); t++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'mine' });
      running++;
      const feed = () => {
        if (next < total && Date.now() < deadline) {
          const g = queue[next++];
          worker.postMessage({ id: g.id, line: JSON.stringify(g), options });
        } else worker.postMessage('done');
      };
      worker.on('message', ({ id, candidates, stats }) => {
        for (const [k, v] of Object.entries(stats)) sum[k] = (sum[k] || 0) + v;
        for (const c of candidates) fs.appendFileSync(outFile, JSON.stringify(c) + '\n');
        fs.appendFileSync(gamesFile, id + '\n');
        found += candidates.length;
        if (++finished % 100 === 0) console.log(`  ${finished}/${total} games, ${found} candidates, ${Math.round((Date.now() - t0) / 1000)} s ${JSON.stringify(sum)}`);
        feed();
      });
      worker.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  console.log(`\n${finished} games in ${Math.round((Date.now() - t0) / 1000)} s; ${found} candidates written to ${path.relative(ROOT, outFile)}`);
  console.log(JSON.stringify(sum));
}
