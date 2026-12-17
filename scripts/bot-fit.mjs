// Fits the Classic evaluation weights jointly from the stored games (not part of npm test; CALIBRATION.md, step c).
//
//   npm run bot:fit                          (all Classic games in data/selfplay/)
//   npm run bot:fit -- --files 'r1-,r2-' --test-share 0.2 --every 1 --json fit.json
//
// Model: logistic regression of the final result (from the side to move: win 1, draw 1/2, loss 0) on the evaluation's
// features, P(win) = sigmoid(c + sum_i b_i x_i). The evaluation is linear in the same features, so the fitted b_i,
// divided by the height coefficient, are evaluation weights with the tower heights as the unit (a common scale factor
// has no effect on the bot's choices, and the intercept c, the value of having the move, is the same at every leaf of
// a fixed-depth search). Features (side to move minus opponent; see evaluate in src/bot.js):
//   height    sum over towers of the default height value (CLASSIC_WEIGHTS.height) for the colour on top (unit: x1)
//   mobility  towers a tower can land on
//   near      moves onto a tower one disk short of a King
//   reserve   disks in hand
//   reserveLow  -(max(0, t - own) - max(0, t - opponent's)) for the threshold t = reserveLowAt (fitted for several t)
//   threat1   -1 if the opponent has exactly one King move ready
//   threat2   -1 if the opponent has two or more
// Positions used: Classic games that ended with a King or by repetition (not 'no-moves' or 'limit'), after the random
// opening, "quiet" only: the side to move has no King move of its own (the evaluation would return a win) and, if the
// opponent has King moves ready, the side to move has at least one move after which the opponent has none (otherwise
// the position is lost in one, a tactical fact and not a matter of weights). The split into training and test is by
// game (--test-share of the games, chosen by a hash of the game id), so positions of one game never fall on both sides.
//
// Options: --files a,b (only files whose name contains one of these), --test-share (default 0.2), --every N (keep every
// Nth position, default 1), --thresholds 2,3,4,6 (reserveLowAt values tried), --json file, --compare 'name={...}'
// (weight sets whose test log-loss is reported next to the fit, with only scale and intercept refitted).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { applyMove, newGame, searchRoot, searchMoves, searchApply } from '../src/engine.js';
import { CLASSIC_WEIGHTS, evalWeights } from '../src/bot.js';
import { parseGameText } from '../src/game-record.js';
import { evalFeatures } from './bot-selfplay.mjs';
import { readStore, storeFiles } from './game-store.mjs';

export const FEATURES = ['height', 'mobility', 'near', 'reserve', 'reserveLow', 'threat1', 'threat2'];

/** Is the position quiet (see the top of this file)? node: a search node, f: its evalFeatures. */
export function isQuiet(node, f) {
  if (f.kingsMe > 0) return false;
  if (f.kingsOpp === 0) return true;
  for (const m of searchMoves(node)) {
    const child = searchApply(node, m);
    if (child.result || evalFeatures(child).kingsMe === 0) return true; // a move that stops every King move
  }
  return false;
}

/** The model's feature vector (FEATURES order) for evalFeatures `f`, a height shape and a reserveLowAt threshold. */
export function featureRow(f, heightShape, threshold) {
  const low = (r) => Math.max(0, threshold - r);
  return [
    f.towers.reduce((a, n, h) => a + heightShape[h] * n, 0),
    f.mobility,
    f.near,
    f.reserve,
    -(low(f.reserveMe) - low(f.reserveOpp)),
    f.kingsOpp === 1 ? -1 : 0,
    f.kingsOpp >= 2 ? -1 : 0,
  ];
}

/** Every quiet position of the stored Classic games: {raw features, y, test}. */
export function collectPositions({ files = storeFiles(), every = 1, testShare = 0.2 } = {}) {
  const rows = [];
  let games = 0;
  let skipped = 0;
  for (const file of files) {
    for (const line of readStore(file)) {
      if (line.mode !== 'basic') continue;
      if (!['r', 'w', 'draw'].includes(line.result)) {
        skipped++;
        continue;
      }
      games++;
      const test = parseInt(crypto.createHash('sha256').update(line.id).digest('hex').slice(0, 8), 16) / 2 ** 32 < testShare;
      const parsed = parseGameText(line.record);
      let s = newGame(parsed.record.config);
      const moves = parsed.record.moves;
      for (let i = 0; i < moves.length; i++) {
        if (s.plies >= line.opening.plies && s.plies % every === 0) {
          const node = searchRoot(s);
          const f = evalFeatures(node);
          if (isQuiet(node, f)) {
            const y = line.result === 'draw' ? 0.5 : line.result === s.turn ? 1 : 0;
            rows.push({ f, y, test, game: line.id });
          }
        }
        s = applyMove(s, moves[i]);
      }
    }
  }
  return { rows, games, skipped };
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/** Solves A x = b (small dense system, Gaussian elimination with pivoting). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c || M[c][c] === 0) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

function invert(A) {
  const n = A.length;
  return A.map((_, j) => solve(A, A.map((__, i) => (i === j ? 1 : 0)))).reduce((inv, col, j) => {
    col.forEach((v, i) => (inv[i][j] = v));
    return inv;
  }, A.map(() => new Array(n).fill(0)));
}

/**
 * Logistic regression with soft labels by Newton's method. X: rows of features (an intercept column is added),
 * y in [0, 1]. Returns {beta (intercept first), cov (inverse Hessian), loss (mean log-loss)}. ridge: tiny L2 on the
 * non-intercept coefficients for stability.
 */
export function logistic(X, y, { ridge = 1e-6, iterations = 30 } = {}) {
  const k = X[0].length + 1;
  // scale columns to unit spread for a well-conditioned Newton step, then scale back
  const sd = new Array(k).fill(1);
  for (let j = 1; j < k; j++) {
    const m = X.reduce((a, r) => a + r[j - 1], 0) / X.length;
    sd[j] = Math.sqrt(X.reduce((a, r) => a + (r[j - 1] - m) ** 2, 0) / X.length) || 1;
  }
  const Z = X.map((r) => [1, ...r.map((v, j) => v / sd[j + 1])]);
  let b = new Array(k).fill(0);
  let H = null;
  for (let it = 0; it < iterations; it++) {
    const g = new Array(k).fill(0);
    H = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < Z.length; i++) {
      const z = Z[i];
      let t = 0;
      for (let j = 0; j < k; j++) t += b[j] * z[j];
      const p = sigmoid(t);
      const w = p * (1 - p);
      const e = p - y[i];
      for (let j = 0; j < k; j++) {
        g[j] += e * z[j];
        const wz = w * z[j];
        for (let l = 0; l <= j; l++) H[j][l] += wz * z[l];
      }
    }
    for (let j = 0; j < k; j++) for (let l = 0; l < j; l++) H[l][j] = H[j][l];
    for (let j = 1; j < k; j++) {
      H[j][j] += ridge * Z.length;
      g[j] += ridge * Z.length * b[j];
    }
    const step = solve(H, g);
    b = b.map((v, j) => v - step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  const covZ = invert(H);
  const beta = b.map((v, j) => v / sd[j]);
  const cov = covZ.map((r, i) => r.map((v, j) => v / (sd[i] * sd[j])));
  return { beta, cov, loss: logLoss(X, y, beta) };
}

export function logLoss(X, y, beta) {
  let s = 0;
  for (let i = 0; i < X.length; i++) {
    let t = beta[0];
    for (let j = 0; j < X[i].length; j++) t += beta[j + 1] * X[i][j];
    const p = Math.min(1 - 1e-12, Math.max(1e-12, sigmoid(t)));
    s -= y[i] * Math.log(p) + (1 - y[i]) * Math.log(1 - p);
  }
  return s / X.length;
}

/** The evaluation of the features with a weight set (without the intercept): a single column for scale fits. */
function evalColumn(rows, w, heightShape) {
  // height enters as its own column of the row (computed with heightShape); rescale to w.height
  const ratio = w.height[5] / heightShape[5];
  return rows.map((r) => [ratio * r[0] + w.mobility * r[1] + w.near * r[2] + w.reserve * r[3] + w.reserveLow * r[4] + w.threat1 * r[5] + w.threat2 * r[6]]);
}

/** The fitted coefficients as evaluation weights relative to height (with 95 % error bars by the delta method). */
export function asWeights(fit) {
  const b = fit.beta;
  const out = {};
  for (let i = 1; i < FEATURES.length; i++) {
    const r = b[i + 1] / b[1];
    // var(b_i / b_h) = (var_i - 2 r cov_ih + r^2 var_h) / b_h^2
    const v = (fit.cov[i + 1][i + 1] - 2 * r * fit.cov[i + 1][1] + r * r * fit.cov[1][1]) / (b[1] * b[1]);
    out[FEATURES[i]] = { value: r, err: 1.96 * Math.sqrt(Math.max(0, v)) };
  }
  return out;
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const all = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
  const only = arg('files', null);
  let files = storeFiles();
  if (only) files = files.filter((f) => only.split(',').some((p) => f.includes(p)));
  const t0 = Date.now();
  const { rows, games, skipped } = collectPositions({ files, every: Number(arg('every', 1)), testShare: Number(arg('test-share', 0.2)) });
  const train = rows.filter((r) => !r.test);
  const test = rows.filter((r) => r.test);
  console.log(`${games} Classic games (${skipped} left out: no legal move or move limit) from ${files.length} files; ` +
    `${rows.length} quiet positions: ${train.length} training, ${test.length} test (${Math.round((Date.now() - t0) / 1000)} s)`);
  const shape = CLASSIC_WEIGHTS.height;
  const ys = (rs) => rs.map((r) => r.y);
  const results = [];
  for (const t of arg('thresholds', '0,2,3,4,6').split(',').map(Number)) {
    const X = train.map((r) => featureRow(r.f, shape, t));
    const Xt = test.map((r) => featureRow(r.f, shape, t));
    const cols = t === 0 ? [0, 1, 2, 3, 5, 6] : [0, 1, 2, 3, 4, 5, 6]; // threshold 0: no scarcity term
    const pick = (M) => M.map((r) => cols.map((c) => r[c]));
    const fit = logistic(pick(X), ys(train));
    // put the dropped column back as a zero coefficient
    const beta = [fit.beta[0]];
    const cov = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const idx = [0, ...cols.map((c) => c + 1)];
    for (let i = 0; i < 8; i++) beta[i] = idx.includes(i) ? fit.beta[idx.indexOf(i)] : 0;
    for (let i = 0; i < idx.length; i++) for (let j = 0; j < idx.length; j++) cov[idx[i]][idx[j]] = fit.cov[i][j];
    const full = { beta, cov };
    results.push({ threshold: t, train: fit.loss, test: logLoss(Xt, ys(test), beta), weights: asWeights(full), beta, scale: beta[1] });
  }
  results.sort((a, b) => a.test - b.test);
  console.log('\nJoint fit (weights in evaluation units, tower heights as the unit), ± 95 %:');
  console.log('| reserveLowAt | test log-loss | train log-loss | mobility | near | reserve | reserveLow | threat1 | threat2 |\n|---|---|---|---|---|---|---|---|---|');
  const fmt = (x) => `${x.value.toFixed(2)} ± ${x.err.toFixed(2)}`;
  for (const r of results) {
    const w = r.weights;
    console.log(`| ${r.threshold || 'off'} | ${r.test.toFixed(5)} | ${r.train.toFixed(5)} | ${fmt(w.mobility)} | ${fmt(w.near)} | ${fmt(w.reserve)} | ${r.threshold ? fmt(w.reserveLow) : '-'} | ${fmt(w.threat1)} | ${fmt(w.threat2)} |`);
  }
  // weight sets to compare: only a common scale and the intercept are fitted (on the training set)
  const compare = [['CLASSIC_WEIGHTS (defaults)', CLASSIC_WEIGHTS]];
  for (const spec of all('compare')) {
    const i = spec.indexOf('=');
    compare.push([spec.slice(0, i), evalWeights(JSON.parse(spec.slice(i + 1)), { mode: 'basic' })]);
  }
  console.log('\nOther weight sets (only a scale and the intercept fitted):\n| Set | test log-loss | train log-loss |\n|---|---|---|');
  const compared = [];
  for (const [name, w] of compare) {
    const t = w.reserveLowAt;
    const X = evalColumn(train.map((r) => featureRow(r.f, shape, t)), w, shape);
    const Xt = evalColumn(test.map((r) => featureRow(r.f, shape, t)), w, shape);
    const fit = logistic(X, ys(train));
    const lt = logLoss(Xt, ys(test), fit.beta);
    compared.push({ name, weights: w, train: fit.loss, test: lt });
    console.log(`| ${name} | ${lt.toFixed(5)} | ${fit.loss.toFixed(5)} |`);
  }
  // the height shape, free (for information: the shape is not one of the calibrated weights)
  const Xh = train.map((r) => [...r.f.towers.slice(1), r.f.mobility, r.f.near, r.f.reserve, r.f.kingsOpp === 1 ? -1 : 0, r.f.kingsOpp >= 2 ? -1 : 0]);
  const Xht = test.map((r) => [...r.f.towers.slice(1), r.f.mobility, r.f.near, r.f.reserve, r.f.kingsOpp === 1 ? -1 : 0, r.f.kingsOpp >= 2 ? -1 : 0]);
  const fh = logistic(Xh, ys(train));
  const unit = fh.beta.slice(1, 6).reduce((a, v, i) => a + v * shape[i + 1], 0) / shape.slice(1).reduce((a, v) => a + v * v, 0);
  console.log(`\nFree height shape (information only; scaled so that it best matches the default shape): ` +
    `${fh.beta.slice(1, 6).map((v) => (v / unit).toFixed(1)).join(', ')} for heights 1-5 (default ${shape.slice(1).join(', ')}); ` +
    `test log-loss ${logLoss(Xht, ys(test), fh.beta).toFixed(5)}`);
  const json = arg('json', null);
  if (json) fs.writeFileSync(json, JSON.stringify({ games, positions: rows.length, train: train.length, test: test.length, results, compared }, null, 1));
}
