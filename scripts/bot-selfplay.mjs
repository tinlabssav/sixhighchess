// Self-play data for tuning the evaluation later (not part of npm test; nothing is tuned here). Plays games of the
// bot against itself and writes every position with the game's final result, one JSON object per line. See BOT.md.
//
//   npm run bot:selfplay -- --games 200 --out selfplay.jsonl
//
// Options: --level (default medium), --nodes N (search budget per move, positions), --modes basic,sixth,
// --openings N (random plies at the start, default 6, marked "opening": true), --every N (keep every Nth position,
// default 1), --threads N, --seed N (first game's seed, default 1), --out file.
//
// Each line: {game, mode, size, ply, position (engine position string), toMove, opening, result, winner, plies,
// features}. result is from the side to move: 1 it went on to win, 0 draw, -1 it lost. features are the raw counts
// behind the evaluation (evalFeatures below), from the side to move, so a weight set is a linear model on them.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import { applyMove, serializePosition, searchRoot, reachTargets, KING_HEIGHT } from '../src/engine.js';
import { chooseMove, createTable, BOT_LEVELS } from '../src/bot.js';
import { virtualClock, randomOpening, isStuck, POSITIONS_PER_MS, MAX_PLIES } from './bot-match-lib.mjs';

/**
 * The raw features of the evaluation for the side to move of a search node (see evaluate in src/bot.js). With the
 * default weights, in Classic and without a King move for the side to move:
 *   evaluate = sum over h of height[h] * towers[h] + mobility * mobility + near * near + reserve * reserve
 *              - threat1 * (kingsOpp === 1) - threat2 * (kingsOpp >= 2)
 * (test/bot-experiments.test.js checks this).
 */
export function evalFeatures(node) {
  const { cells, turn } = node;
  const { size } = node.config;
  const opp = turn === 'r' ? 'w' : 'r';
  const towers = [0, 0, 0, 0, 0, 0]; // per height: own-topped towers minus the opponent's
  let mobility = 0;
  let near = 0;
  let kingsMe = 0;
  let kingsOpp = 0;
  for (let i = 0; i < cells.length; i++) {
    const h = cells[i].length;
    if (h === 0) continue;
    const sign = cells[i][h - 1] === turn ? 1 : -1;
    const targets = reachTargets(cells, size, i);
    let kings = 0;
    for (const t of targets) {
      const sum = h + cells[t].length;
      if (sum >= KING_HEIGHT) kings++;
      else if (sum === KING_HEIGHT - 1) near += sign;
    }
    towers[h] += sign;
    mobility += sign * targets.length;
    if (sign > 0) kingsMe += kings;
    else kingsOpp += kings;
  }
  return {
    towers,
    mobility,
    near,
    reserve: node.reserve[turn] - node.reserve[opp],
    reserveMe: node.reserve[turn],
    reserveOpp: node.reserve[opp],
    kingsMe,
    kingsOpp,
    scoreMe: node.score[turn],
    scoreOpp: node.score[opp],
  };
}

export function playSelfGame({ game, mode, opening, every, level, nodes }) {
  let s = randomOpening(mode, opening, game);
  let o = 0;
  while (!s) s = randomOpening(mode, opening, game + 100000 * ++o);
  const lvl = { ...BOT_LEVELS[level], timeMs: nodes / POSITIONS_PER_MS };
  const tables = { r: createTable(), w: createTable() };
  const positions = [];
  const keep = (st, isOpening) => {
    if (st.plies % every === 0) positions.push({ ply: st.plies, position: serializePosition(st), toMove: st.turn, opening: isOpening, features: evalFeatures(searchRoot(st)) });
  };
  while (!s.result && s.plies < MAX_PLIES) {
    if (isStuck(s)) break; // no legal move: kept as a draw (see isStuck)
    keep(s, s.plies <= opening);
    const res = chooseMove(s, { level: lvl, seed: game * 1000 + s.plies, table: tables[s.turn], now: virtualClock() });
    s = applyMove(s, res.move);
  }
  const winner = s.result ? s.result.winner ?? null : null;
  return positions.map((p) => ({
    game, mode, size: s.config.size, ...p,
    result: winner === null ? 0 : winner === p.toMove ? 1 : -1,
    winner, plies: s.plies,
  }));
}

if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    parentPort.postMessage(playSelfGame(job));
  });
} else if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const level = arg('level', 'medium');
  if (!BOT_LEVELS[level]) throw new Error(`unknown level ${level}`);
  const nodes = Number(arg('nodes', BOT_LEVELS[level].timeMs * POSITIONS_PER_MS));
  const games = Number(arg('games', 100));
  const first = Number(arg('seed', 1));
  const opening = Number(arg('openings', 6));
  const every = Math.max(1, Number(arg('every', 1)));
  const modes = arg('modes', 'basic,sixth').split(',');
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const outFile = arg('out', 'selfplay.jsonl');
  const jobs = [];
  for (let g = 0; g < games; g++) jobs.push({ game: first + g, mode: modes[g % modes.length], opening, every, level, nodes });
  const out = fs.createWriteStream(outFile);
  let lines = 0;
  let finished = 0;
  let next = 0;
  const t0 = Date.now();
  await new Promise((resolve) => {
    for (let t = 0; t < Math.min(threads, jobs.length); t++) {
      const worker = new Worker(new URL(import.meta.url));
      const feed = () => worker.postMessage(next < jobs.length ? jobs[next++] : 'done');
      worker.on('message', (rows) => {
        for (const r of rows) out.write(JSON.stringify(r) + '\n');
        lines += rows.length;
        if (++finished % 20 === 0) process.stderr.write(`  ${finished}/${jobs.length} games, ${lines} positions\n`);
        feed();
      });
      worker.on('exit', () => finished === jobs.length && resolve());
      feed();
    }
  });
  await new Promise((r) => out.end(r));
  console.log(`${lines} positions from ${games} games (level ${level}, ${nodes} positions per move) written to ${outFile} in ${Math.round((Date.now() - t0) / 1000)} s`);
}
