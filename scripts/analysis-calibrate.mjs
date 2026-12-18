// Calibrates the analysis board's winning-chance estimate (ANALYSIS.md): fits the steepness k of
// P(side to move wins) = 1 / (1 + exp(-k * score)) on positions of the stored Classic self-play games (data/selfplay/,
// DATA.md) with their final results. Not part of npm test.
//
//   npm run analysis:calibrate                    (defaults: depth 4, every 3rd position, at most 12000 positions)
//   npm run analysis:calibrate -- --depth 3 --every 2 --max 20000 --json calib.json
//
// The score is what the analysis board's estimate uses: AnalysisSearch.estimateScore (src/analysis-engine.js, the
// bot's search and evaluation), the mean of the best scores at depths DEPTH - 1 and DEPTH, from the side to move. Positions: Classic games that ended with a King (draws by repetition count
// as 1/2; games stopped by the ply limit or with no legal move are left out), after the random opening, and not
// already decided in the search (a King found by the search is shown as 99 % / 1 % anyway). The curve has no constant
// term, so swapping the colours gives exactly 1 - P (antisymmetry); the first-move advantage is not modelled.
// The split into a fitting half and a checking half is by game (a hash of its id).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { storeFiles, readStore, storedStates } from './game-store.mjs';
import { AnalysisSearch, analysisWinChance } from '../src/analysis-engine.js';
import { MATE_NEAR } from '../src/bot.js';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const DEPTH = Number(opt('depth', 4));
const EVERY = Number(opt('every', 3));
const MAX = Number(opt('max', 12000));
const JSON_OUT = opt('json', null);

const half = (id) => crypto.createHash('sha256').update(id).digest()[0] & 1; // 0: fit, 1: check

const samples = [];
let games = 0;
const t0 = Date.now();
outer: for (const file of storeFiles()) {
  for (const line of readStore(file)) {
    if (line.mode !== 'basic' || !['r', 'w', 'draw'].includes(line.result)) continue;
    games++;
    const states = storedStates(line);
    const open = line.opening ? line.opening.plies : 4;
    for (let i = open; i < states.length - 1; i += EVERY) {
      const s = states[i];
      if (s.result) break;
      const search = new AnalysisSearch(s, { lines: 1, ttMax: 200000 });
      while (!search.done && search.depth < DEPTH) search.step(() => 0, Infinity, DEPTH);
      if (!search.lines.length) continue;
      if (Math.abs(search.lines[0].score) > MATE_NEAR) continue;
      const score = search.estimateScore; // what the page's estimate uses: the mean of depths DEPTH - 1 and DEPTH
      const y = line.result === 'draw' ? 0.5 : line.result === s.turn ? 1 : 0;
      samples.push({ score, y, half: half(line.id), ply: i });
      if (samples.length >= MAX) break outer;
    }
  }
}

/** Maximum-likelihood k (Newton's method on the log-likelihood of a one-parameter logistic curve). */
function fitK(data) {
  let k = 0.003;
  for (let it = 0; it < 50; it++) {
    let g = 0;
    let h = 0;
    for (const { score, y } of data) {
      const p = 1 / (1 + Math.exp(-k * score));
      g += (y - p) * score;
      h -= p * (1 - p) * score * score;
    }
    const step = g / h;
    k -= step;
    if (Math.abs(step) < 1e-9) break;
  }
  return k;
}

const logLoss = (data, k) => {
  let l = 0;
  for (const { score, y } of data) {
    const p = Math.min(1 - 1e-9, Math.max(1e-9, 1 / (1 + Math.exp(-k * score))));
    l -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
  }
  return l / data.length;
};

const fitSet = samples.filter((x) => x.half === 0);
const checkSet = samples.filter((x) => x.half === 1);
const k = fitK(fitSet);
const kAll = fitK(samples);

// calibration table on the checking half: score bins (side to move) against the actual result
const edges = [-Infinity, -600, -400, -250, -150, -75, -25, 25, 75, 150, 250, 400, 600, Infinity];
const rows = [];
for (let b = 0; b < edges.length - 1; b++) {
  const inBin = checkSet.filter((x) => x.score >= edges[b] && x.score < edges[b + 1]);
  if (!inBin.length) continue;
  const actual = inBin.reduce((a, x) => a + x.y, 0) / inBin.length;
  const predicted = inBin.reduce((a, x) => a + analysisWinChance(x.score, k), 0) / inBin.length;
  const lo = Number.isFinite(edges[b]) ? edges[b] : '';
  const hi = Number.isFinite(edges[b + 1]) ? edges[b + 1] : '';
  rows.push({ bin: `${lo}..${hi}`, n: inBin.length, actual, predicted });
}

console.log(`${games} Classic games, ${samples.length} positions (depth ${DEPTH}, every ${EVERY}th), ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log(`k fitted on half A (${fitSet.length} positions): ${k.toFixed(5)}; on all: ${kAll.toFixed(5)}`);
console.log(`log-loss on half B: fitted ${logLoss(checkSet, k).toFixed(4)}, coin flip ${logLoss(checkSet, 0).toFixed(4)}`);
console.log('\n| Score (side to move) | Positions | Actual result | Estimate |');
console.log('|---|---|---|---|');
for (const r of rows) console.log(`| ${r.bin} | ${r.n} | ${(r.actual * 100).toFixed(1)} % | ${(r.predicted * 100).toFixed(1)} % |`);
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ depth: DEPTH, every: EVERY, games, positions: samples.length, k, kAll, rows }, null, 1));
