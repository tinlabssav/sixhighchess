// Slow quality check for the computer opponent (not part of npm test): plays matches between the levels and prints
// a table. Colours alternate, both modes are played, games run in parallel worker threads.
//   npm run bot:ladder                      (40 games per pairing and mode, adjacent levels)
//   npm run bot:ladder -- --games 10 --pairs all --threads 4
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { newGame, applyMove, serializePosition } from '../src/engine.js';
import { isStuck } from './bot-match-lib.mjs';
import { chooseMove, createTable, BOT_LEVEL_IDS, BOT_LEVELS, defaultWeights } from '../src/bot.js';
import { GameStore, gameLine, engineVersion, runName } from './game-store.mjs';

const MAX_PLIES = 300; // a game this long is stopped and counted as a draw (reported separately)

function playGame({ a, b, mode, aIsRed, seed }) {
  let s = newGame({ mode, winPoints: 6 });
  const level = aIsRed ? { r: a, w: b } : { r: b, w: a };
  const tables = { r: createTable(), w: createTable() };
  const now = () => performance.now();
  let maxMs = { r: 0, w: 0 };
  const moves = [];
  let stuck = null;
  while (!s.result && s.plies < MAX_PLIES) {
    if (isStuck(s)) {
      stuck = { position: serializePosition(s), turn: s.turn }; // no legal move: a rules question (BOT.md)
      break;
    }
    const res = chooseMove(s, { level: level[s.turn], seed: seed * 1000 + s.plies, table: tables[s.turn], now });
    maxMs[s.turn] = Math.max(maxMs[s.turn], res.ms);
    s = applyMove(s, res.move);
    moves.push(s.last.notation);
  }
  const winner = s.result ? s.result.winner : null;
  const aColor = aIsRed ? 'r' : 'w';
  return {
    outcome: winner === null ? 'draw' : winner === aColor ? 'a' : 'b',
    reason: s.result ? s.result.reason : stuck ? 'no-moves' : 'limit',
    plies: s.plies,
    maxMsA: maxMs[aColor],
    maxMsB: maxMs[aColor === 'r' ? 'w' : 'r'],
    game: { mode, moves, winner: s.result ? s.result.winner ?? null : null, reason: s.result ? s.result.reason : stuck ? 'no-moves' : 'limit', plies: s.plies, seed, opening: { plies: 0, seed: null }, ...(stuck ? { stuck } : {}) },
  };
}

if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    parentPort.postMessage({ job, result: playGame(job) });
  });
} else {
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : dflt;
  };
  const games = Number(arg('games', 40));
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const pairsArg = arg('pairs', 'adjacent');
  const modes = arg('modes', 'basic,sixth').split(',');
  const L = BOT_LEVEL_IDS;
  const pairs = [];
  if (pairsArg === 'all') for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) pairs.push([L[j], L[i]]);
  else if (pairsArg === 'adjacent') for (let i = 1; i < L.length; i++) pairs.push([L[i], L[i - 1]]);
  else for (const p of pairsArg.split(',')) pairs.push(p.split('-'));
  const jobs = [];
  for (const [a, b] of pairs) for (const mode of modes) for (let g = 0; g < games; g++) jobs.push({ a, b, mode, aIsRed: g % 2 === 0, seed: g + 1 });
  console.log(`${jobs.length} games on ${threads} threads (stronger level first in each pairing; Marathon to 6 points)`);
  const stats = new Map();
  const engine = engineVersion();
  const run = runName('ladder');
  const store = new GameStore(run);
  // real time (not the virtual clock): the levels' own time budgets, as in the app
  const player = (id, mode) => ({ name: id, level: id, timeMs: BOT_LEVELS[id].timeMs, weights: defaultWeights(mode), noise: BOT_LEVELS[id].noise });
  const t0 = Date.now();
  let next = 0;
  let finished = 0;
  await new Promise((resolve) => {
    for (let w = 0; w < Math.min(threads, jobs.length); w++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: {} });
      const feed = () => {
        if (next < jobs.length) worker.postMessage(jobs[next++]);
        else worker.postMessage('done');
      };
      worker.on('message', ({ job, result }) => {
        const k = `${job.a} - ${job.b} | ${job.mode === 'basic' ? 'Classic' : 'Marathon'}`;
        const st = stats.get(k) || { a: 0, b: 0, draw: 0, limit: 0, plies: 0, n: 0, maxA: 0, maxB: 0, aRed: 0, aWhite: 0 };
        st[result.outcome]++;
        if (result.outcome === 'a') st[job.aIsRed ? 'aRed' : 'aWhite']++;
        if (result.reason === 'limit') st.limit++;
        if (result.reason === 'no-moves') st.noMoves = (st.noMoves || 0) + 1;
        st.plies += result.plies;
        st.n++;
        st.maxA = Math.max(st.maxA, result.maxMsA);
        st.maxB = Math.max(st.maxB, result.maxMsB);
        stats.set(k, st);
        const red = job.aIsRed ? job.a : job.b;
        const white = job.aIsRed ? job.b : job.a;
        store.add(gameLine({ run, index: finished, game: result.game, players: { r: player(red, job.mode), w: player(white, job.mode) }, engine }));
        finished++;
        if (finished % 10 === 0) process.stderr.write(`  ${finished}/${jobs.length} games, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      worker.on('exit', () => {
        if (finished === jobs.length) resolve();
      });
      feed();
    }
  });
  const pad = (s, n) => String(s).padEnd(n);
  console.log('');
  console.log(pad('pairing (A - B) | mode', 36) + pad('games', 7) + pad('A wins', 8) + pad('B wins', 8) + pad('draws', 7) + pad('A score', 9) + pad('A wins as red/white', 21) + pad('avg plies', 11) + 'longest move A/B');
  for (const [k, st] of stats) {
    const pct = ((st.a + st.draw / 2) / st.n) * 100;
    console.log(
      pad(k, 36) + pad(st.n, 7) + pad(st.a, 8) + pad(st.b, 8) + pad(st.draw + (st.limit ? ` (${st.limit} at ${MAX_PLIES} plies)` : '') + (st.noMoves ? ` (${st.noMoves} with no legal move)` : ''), 7) +
        pad(pct.toFixed(0) + '%', 9) + pad(`${st.aRed}/${st.aWhite}`, 21) + pad((st.plies / st.n).toFixed(0), 11) +
        `${(st.maxA / 1000).toFixed(2)} s / ${(st.maxB / 1000).toFixed(2)} s`,
    );
  }
  const saved = store.close();
  console.log(`\n${Math.round((Date.now() - t0) / 1000)} s in all; ${saved.games} games stored in ${saved.file}`);
}
