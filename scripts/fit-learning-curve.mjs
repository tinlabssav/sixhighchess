// Learning curve of the Classic weight fit (CALIBRATION.md, "Round 7"). Not part of npm test.
//
//   node scripts/fit-learning-curve.mjs --features features.csv.gz [--sizes 10000,30000,60000,all] [--boot 200]
//        [--json out.json] [--pairing strong|noisy|mixed]
//
// Input: the CSV of scripts/selfplay-features.mjs (quiet positions of the stored Classic games).
// Split (fixed, never reshuffled): a game is HELD OUT when its seed is divisible by 5 (20 %), otherwise it is a FIT
// game. Nested subsets of the fit games: the fit games are ordered by SHA-256 of their seed and the first N are taken,
// so the 10k games are part of the 30k games, and so on.
// Model and weights exactly as scripts/bot-fit.mjs (Texel-style): logistic regression of the result for the side to
// move on height (default tower values, the unit), mobility, near, reserve, threat1, threat2, with an intercept; the
// weights are the coefficients divided by the height coefficient. reserveLow is off (it gained nothing, round 6).
// Error bars: bootstrap over GAMES (Poisson(1) weight per game, all positions of a game share it), --boot replicates;
// the table gives the 2.5 % and 97.5 % quantiles. Held-out loss: mean log-loss on all held-out positions.
// --pairing keeps only the games of one bot:games pairing (fit and held-out alike): how much the fit depends on who played.
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRng } from '../src/bot.js';
import { CLASSIC_WEIGHTS } from '../src/bot.js';

export const NAMES = ['height', 'mobility', 'near', 'reserve', 'threat1', 'threat2'];

/** Reads the feature CSV into typed arrays. Returns {n, X (n x 6, row-major), y, game (index), seed, ply, rme, ropp, games}. */
export function loadFeatures(file, heightShape = CLASSIC_WEIGHTS.height) {
  const text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
  const lines = text.split('\n');
  const head = lines[0].split(',');
  const col = Object.fromEntries(head.map((h, i) => [h, i]));
  const n = lines.length - 2 + (lines[lines.length - 1] ? 1 : 0);
  const X = new Float64Array(n * 6);
  const y = new Float64Array(n);
  const game = new Int32Array(n);
  const ply = new Int16Array(n);
  const plies = new Int16Array(n);
  const rme = new Int8Array(n);
  const ropp = new Int8Array(n);
  const pairing = new Int8Array(n);
  const games = []; // {id, seed}
  const P = { strong: 0, noisy: 1, mixed: 2 };
  let last = null;
  let k = 0;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    const f = l.split(',');
    if (f[col.game] !== last) {
      last = f[col.game];
      games.push({ id: last, seed: Number(f[col.seed]) });
    }
    game[k] = games.length - 1;
    let hsum = 0;
    for (let h = 1; h <= 5; h++) hsum += heightShape[h] * Number(f[col[`h${h}`]]);
    const kopp = Number(f[col.kopp]);
    const o = k * 6;
    X[o] = hsum;
    X[o + 1] = Number(f[col.mobility]);
    X[o + 2] = Number(f[col.near]);
    X[o + 3] = Number(f[col.reserve]);
    X[o + 4] = kopp === 1 ? -1 : 0;
    X[o + 5] = kopp >= 2 ? -1 : 0;
    y[k] = Number(f[col.y]);
    ply[k] = Number(f[col.ply]);
    plies[k] = Number(f[col.plies]);
    rme[k] = Number(f[col.rme]);
    ropp[k] = Number(f[col.ropp]);
    pairing[k] = P[f[col.pairing]] ?? -1;
    k++;
  }
  return { n: k, X, y, game, ply, plies, rme, ropp, pairing, games, d: 6 };
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const q = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= q * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/**
 * Weighted logistic regression with an intercept, by Newton's method. rows: Int32Array of row indices, w: weight per
 * row (or null), cols: which of the d feature columns to use. Returns beta (intercept first).
 */
export function fitLogistic(F, rows, w = null, cols = [0, 1, 2, 3, 4, 5], { iterations = 25, start = null } = {}) {
  const k = cols.length + 1;
  const { X, y, d } = F;
  // column scales for conditioning
  const sd = new Float64Array(k).fill(1);
  for (let j = 1; j < k; j++) {
    let s = 0;
    let s2 = 0;
    for (let i = 0; i < rows.length; i++) {
      const v = X[rows[i] * d + cols[j - 1]];
      s += v;
      s2 += v * v;
    }
    const m = s / rows.length;
    sd[j] = Math.sqrt(Math.max(1e-12, s2 / rows.length - m * m));
  }
  let b = start ? start.map((v, j) => v * sd[j]) : new Array(k).fill(0);
  const z = new Float64Array(k);
  for (let it = 0; it < iterations; it++) {
    const g = new Float64Array(k);
    const H = new Float64Array(k * k);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const wi = w ? w[i] : 1;
      if (wi === 0) continue;
      z[0] = 1;
      for (let j = 1; j < k; j++) z[j] = X[r * d + cols[j - 1]] / sd[j];
      let t = 0;
      for (let j = 0; j < k; j++) t += b[j] * z[j];
      const p = 1 / (1 + Math.exp(-t));
      const e = (p - y[r]) * wi;
      const ww = p * (1 - p) * wi;
      for (let j = 0; j < k; j++) {
        g[j] += e * z[j];
        const wz = ww * z[j];
        for (let l = 0; l <= j; l++) H[j * k + l] += wz * z[l];
      }
    }
    const A = [];
    for (let j = 0; j < k; j++) {
      A.push([]);
      for (let l = 0; l < k; l++) A[j].push(l <= j ? H[j * k + l] : H[l * k + j]);
      A[j][j] += 1e-9 * rows.length;
    }
    const step = solve(A, Array.from(g));
    b = b.map((v, j) => v - step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  return b.map((v, j) => v / sd[j]);
}

export function logLoss(F, rows, beta, cols = [0, 1, 2, 3, 4, 5]) {
  const { X, y, d } = F;
  let s = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let t = beta[0];
    for (let j = 0; j < cols.length; j++) t += beta[j + 1] * X[r * d + cols[j]];
    const p = Math.min(1 - 1e-12, Math.max(1e-12, 1 / (1 + Math.exp(-t))));
    s -= y[r] * Math.log(p) + (1 - y[r]) * Math.log(1 - p);
  }
  return s / rows.length;
}

/** Weights (heights as the unit) from a full 6-feature beta. */
export const asWeights = (beta) => Object.fromEntries(NAMES.slice(1).map((nm, i) => [nm, beta[i + 2] / beta[1]]));

export const isHeldOut = (seed) => seed % 5 === 0;
export const seedOrder = (seed) => crypto.createHash('sha256').update(String(seed)).digest().readUInt32BE(0);

/** Row indices of the fit games' first `size` games (in seed-hash order) and of the held-out games. */
export function splitRows(F, size = Infinity) {
  const fitGames = F.games.map((g, i) => ({ i, o: seedOrder(g.seed), held: isHeldOut(g.seed) })).filter((g) => !g.held);
  fitGames.sort((a, b) => a.o - b.o);
  const chosen = new Uint8Array(F.games.length);
  fitGames.slice(0, Math.min(size, fitGames.length)).forEach((g) => (chosen[g.i] = 1));
  const fit = [];
  const held = [];
  for (let r = 0; r < F.n; r++) {
    if (isHeldOut(F.games[F.game[r]].seed)) held.push(r);
    else if (chosen[F.game[r]]) fit.push(r);
  }
  const count = (rows) => new Set(rows.map((r) => F.game[r])).size;
  return { fit: Int32Array.from(fit), held: Int32Array.from(held), fitGames: count(fit), heldGames: count(held) };
}

/** Poisson(1) draw. */
function poisson1(rand) {
  const L = Math.exp(-1);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > L);
  return k - 1;
}

/** Bootstrap over games: one Poisson(1) weight per game, shared by its rows. */
export function bootstrapWeights(F, rows, rand) {
  const gw = new Map();
  const w = new Float64Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const g = F.game[rows[i]];
    let v = gw.get(g);
    if (v === undefined) gw.set(g, (v = poisson1(rand)));
    w[i] = v;
  }
  return w;
}

const quantile = (a, q) => {
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (pos - lo);
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const argv = process.argv.slice(2);
  const arg = (nm, dflt) => (argv.includes(`--${nm}`) ? argv[argv.indexOf(`--${nm}`) + 1] : dflt);
  const t0 = Date.now();
  const F = loadFeatures(arg('features'));
  const only = arg('pairing', null);
  if (only) {
    const code = { strong: 0, noisy: 1, mixed: 2 }[only];
    const keep = [];
    for (let r = 0; r < F.n; r++) if (F.pairing[r] === code) keep.push(r);
    const cols = ['y', 'game', 'ply', 'plies', 'rme', 'ropp', 'pairing'];
    for (const c of cols) F[c] = F[c].constructor.from(keep, (r) => F[c][r]);
    F.X = Float64Array.from({ length: keep.length * 6 }, (_, i) => F.X[keep[Math.floor(i / 6)] * 6 + (i % 6)]);
    F.n = keep.length;
    console.log(`pairing ${only} only`);
  }
  const B = Number(arg('boot', 200));
  const sizes = arg('sizes', '10000,30000,60000,all').split(',').map((s) => (s === 'all' ? Infinity : Number(s)));
  console.log(`${F.games.length} games, ${F.n} quiet positions loaded (${Math.round((Date.now() - t0) / 1000)} s)`);
  const results = [];
  for (const size of sizes) {
    const { fit, held, fitGames, heldGames } = splitRows(F, size);
    const beta = fitLogistic(F, fit);
    const w0 = asWeights(beta);
    const loss = logLoss(F, held, beta);
    const fitLoss = logLoss(F, fit, beta);
    const rand = createRng(12345 + fitGames);
    const boots = [];
    for (let b = 0; b < B; b++) {
      const bw = bootstrapWeights(F, fit, rand);
      const bb = fitLogistic(F, fit, bw, undefined, { start: beta, iterations: 8 });
      boots.push({ w: asWeights(bb), held: logLoss(F, held, bb) });
    }
    const ci = Object.fromEntries(NAMES.slice(1).map((nm) => [nm, [quantile(boots.map((x) => x.w[nm]), 0.025), quantile(boots.map((x) => x.w[nm]), 0.975)]]));
    const sdw = Object.fromEntries(NAMES.slice(1).map((nm) => {
      const v = boots.map((x) => x.w[nm]);
      const m = v.reduce((a, c) => a + c, 0) / v.length;
      return [nm, Math.sqrt(v.reduce((a, c) => a + (c - m) ** 2, 0) / (v.length - 1))];
    }));
    const r = { fitGames, fitPositions: fit.length, heldGames, heldPositions: held.length, beta, weights: w0, ci, sd: sdw, heldLoss: loss, fitLoss, heldLossBoot: [quantile(boots.map((x) => x.held), 0.025), quantile(boots.map((x) => x.held), 0.975)] };
    results.push(r);
    console.log(`${fitGames} fit games (${fit.length} positions): held-out loss ${loss.toFixed(5)}; ` +
      NAMES.slice(1).map((nm) => `${nm} ${w0[nm].toFixed(2)} [${ci[nm][0].toFixed(2)}, ${ci[nm][1].toFixed(2)}]`).join('; ') + ` (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
  // held-out loss of the current defaults (only a common scale and the intercept fitted on all fit games)
  const { fit, held } = splitRows(F, Infinity);
  const dw = CLASSIC_WEIGHTS;
  const ratio = 1; // height column already uses the default shape
  const Fd = { ...F, d: 1, X: new Float64Array(F.n) };
  for (let r = 0; r < F.n; r++) {
    const o = r * 6;
    Fd.X[r] = ratio * F.X[o] + dw.mobility * F.X[o + 1] + dw.near * F.X[o + 2] + dw.reserve * F.X[o + 3] + dw.threat1 * F.X[o + 4] + dw.threat2 * F.X[o + 5];
  }
  const bd = fitLogistic(Fd, fit, null, [0]);
  const defaults = { heldLoss: logLoss(Fd, held, bd, [0]), scale: bd[1] };
  const yMean = held.reduce((a, r) => a + F.y[r], 0) / held.length;
  const base = -(yMean * Math.log(yMean) + (1 - yMean) * Math.log(1 - yMean));
  console.log(`defaults (scale and intercept fitted): held-out loss ${defaults.heldLoss.toFixed(5)}; constant only ${base.toFixed(5)}`);
  const out = arg('json', null);
  if (out) fs.writeFileSync(out, JSON.stringify({ games: F.games.length, positions: F.n, boot: B, results, defaults, constantLoss: base }, null, 1));
}
