// Scores every position of stored Classic games the way the analysis board does, for the estimate curve and the
// review thresholds (ANALYSIS.md, "Calibration" and "Game review thresholds"). Not part of npm test.
//
//   node scripts/analysis-review-data.mjs --out scores.jsonl.gz --games 3000 [--depth 5] [--proof-n 3]
//        [--proof-nodes 200000] [--threads 4] [--skip 0] <folders or .jsonl.gz files>
//
// Games: only HELD-OUT games (seed divisible by 5, the split of scripts/fit-learning-curve.mjs) that ended with a King
// or by repetition, in the order of SHA-256 of their seed (the same order as the fit subsets); --skip N leaves out the
// first N of that order (for a second, disjoint batch).
// Per position after the random opening (every position up to the last before the end):
//   s   AnalysisSearch.estimateScore at --depth (the mean of the best scores of depth - 1 and depth; what the page's
//       estimate uses), from the side to move; m: 1 if the search sees a King (its score is then the King score)
//   p   proof (the puzzle solver, as the analysis board, history 'strict'): 'W<n>' the side to move forces a King in n
//       moves, 'L<n>' every move lets the opponent force one within n, '-' neither within --proof-n moves (complete),
//       '?' budget (--proof-nodes per position) ran out before that was settled
//   h   disks in hand, both players together (Classic: 32 at the start, only goes down)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';
import crypto from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

export function proveBounded(Solver, SolverError, state, maxN, maxNodes) {
  const s = new Solver({ history: 'strict', maxNodes });
  const node = s.root(state);
  const opp = state.turn === 'r' ? 'w' : 'r';
  try {
    for (let n = 1; n <= maxN; n++) {
      if (s.attackerWins(node, n)) return `W${n}`;
      if (s.defenderLoses(node, n, opp)) return `L${n}`;
    }
    return '-';
  } catch (e) {
    if (!(e instanceof SolverError)) throw e;
    return e.code === 'NO_MOVES' ? 'N' : '?';
  }
}

async function scoreGame(line, o) {
  const { storedStates } = await import('./game-store.mjs');
  const { AnalysisSearch } = await import('../src/analysis-engine.js');
  const { MATE_NEAR } = await import('../src/bot.js');
  const { Solver, SolverError } = await import('../src/solver.js');
  const states = storedStates(line);
  const pos = [];
  for (let i = line.opening.plies; i < states.length - 1; i++) {
    const st = states[i];
    const search = new AnalysisSearch(st, { lines: 1, ttMax: 200000 });
    while (!search.done && search.depth < o.depth) search.step(() => 0, Infinity, o.depth);
    const best = search.lines.length ? search.lines[0].score : 0;
    const mate = Math.abs(best) > MATE_NEAR ? 1 : 0;
    pos.push({ i, t: st.turn, h: st.reserve.r + st.reserve.w, s: search.estimateScore, m: mate, p: o.proofN > 0 ? proveBounded(Solver, SolverError, st, o.proofN, o.proofNodes) : '' });
  }
  return { id: line.id, seed: line.seed, pairing: (line.experiment && line.experiment.pairing) || '-', result: line.result, opening: line.opening.plies, plies: states.length - 1, pos };
}

if (!isMainThread) {
  parentPort.on('message', async (msg) => {
    if (msg === 'done') process.exit(0);
    parentPort.postMessage(await scoreGame(msg, workerData));
  });
} else if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const named = {};
  const inputs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) named[argv[i].slice(2)] = argv[++i];
    else inputs.push(argv[i]);
  }
  const o = { depth: Number(named.depth || 5), proofN: Number(named['proof-n'] ?? 3), proofNodes: Number(named['proof-nodes'] || 200000) };
  const files = inputs.flatMap((p) => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter((f) => f.endsWith('.jsonl.gz')).sort().map((f) => path.join(p, f)) : [p]));
  const order = (seed) => crypto.createHash('sha256').update(String(seed)).digest().readUInt32BE(0);
  let games = [];
  for (const f of files) {
    for (const t of zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').split('\n')) {
      if (!t) continue;
      const g = JSON.parse(t);
      if (g.mode === 'basic' && ['r', 'w', 'draw'].includes(g.result) && g.seed % 5 === 0) games.push(g);
    }
  }
  games.sort((a, b) => order(a.seed) - order(b.seed));
  games = games.slice(Number(named.skip || 0), Number(named.skip || 0) + Number(named.games || 1000));
  const threads = Number(named.threads || Math.min(4, os.cpus().length));
  const gz = zlib.createGzip();
  const sink = fs.createWriteStream(named.out);
  gz.pipe(sink);
  let next = 0;
  let done = 0;
  const t0 = Date.now();
  await new Promise((resolve) => {
    let alive = threads;
    for (let k = 0; k < threads; k++) {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: o });
      const feed = () => {
        if (next < games.length) w.postMessage(games[next++]);
        else {
          w.terminate();
          if (--alive === 0) resolve();
        }
      };
      w.on('message', (r) => {
        gz.write(JSON.stringify(r) + '\n');
        if (++done % 100 === 0) console.log(`${done}/${games.length} games (${Math.round((Date.now() - t0) / 1000)} s)`);
        feed();
      });
      feed();
    }
  });
  await new Promise((resolve) => {
    sink.on('finish', resolve);
    gz.end();
  });
  console.log(`${done} games scored at depth ${o.depth} in ${Math.round((Date.now() - t0) / 1000)} s`);
}
