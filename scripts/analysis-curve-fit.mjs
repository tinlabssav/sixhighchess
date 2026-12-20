// Fits the analysis board's score-to-winning-chance curve and measures review thresholds (ANALYSIS.md, "Calibration"
// and "Game review thresholds (suggestions)"). Not part of npm test.
//
//   node scripts/analysis-curve-fit.mjs --scores scores.jsonl.gz [--k K] [--boot 200] [--json out.json]
//        [--pairings strong,noisy] [--extra '40/28/18;...'] (more threshold sets: blunder/mistake/inaccuracy)
//
// Input: scripts/analysis-review-data.mjs output (held-out games, every position scored at the analysis depth).
// Curve: P = 1 / (1 + exp(-k s)), s = estimate score from the side to move, positions where the search sees no King;
// k by maximum likelihood (draws count 1/2). Fit on the games with an even seed hash, checked on the others; error
// bars by bootstrap over games. Separate k for opening / middlegame / endgame (phase by disks in hand, both sides:
// opening 24-32, middlegame 15-23, endgame 0-14). For information, a curve with a constant term (first-move lean).
// Review: for every move after the random opening that does not end the game, the mover's chance before the move
// (curve at s before) and after it (1 - curve at s after), the drop in percentage points, labels for several
// threshold sets, the proved forced-King events (allowed / missed), and how often the mover lost the game.
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRng } from '../src/bot.js';

const argv = process.argv.slice(2);
const arg = (nm, d) => (argv.includes(`--${nm}`) ? argv[argv.indexOf(`--${nm}`) + 1] : d);

export const phaseOf = (hand) => (hand >= 24 ? 'opening' : hand >= 15 ? 'middlegame' : 'endgame');
export const PHASES = ['opening', 'middlegame', 'endgame'];
const sig = (x) => 1 / (1 + Math.exp(-x));
const clampP = (p) => Math.min(0.99, Math.max(0.01, p));

function fitK(data, w = null) {
  let k = 0.01;
  for (let it = 0; it < 60; it++) {
    let g = 0;
    let h = 0;
    for (let i = 0; i < data.length; i++) {
      const wi = w ? w[i] : 1;
      if (!wi) continue;
      const { s, y } = data[i];
      const p = sig(k * s);
      g += wi * (y - p) * s;
      h -= wi * p * (1 - p) * s * s;
    }
    const step = g / h;
    k -= step;
    if (Math.abs(step) < 1e-10) break;
  }
  return k;
}

function fitKC(data) {
  // P = sig(c + k s): Newton in 2 dimensions
  let c = 0;
  let k = 0.01;
  for (let it = 0; it < 60; it++) {
    let gc = 0, gk = 0, hcc = 0, hck = 0, hkk = 0;
    for (const { s, y } of data) {
      const p = sig(c + k * s);
      const w = p * (1 - p);
      gc += y - p;
      gk += (y - p) * s;
      hcc += w;
      hck += w * s;
      hkk += w * s * s;
    }
    const det = hcc * hkk - hck * hck;
    const dc = (hkk * gc - hck * gk) / det;
    const dk = (hcc * gk - hck * gc) / det;
    c += dc;
    k += dk;
    if (Math.abs(dk) < 1e-10 && Math.abs(dc) < 1e-9) break;
  }
  return { c, k };
}

const logLoss = (data, f) => {
  let l = 0;
  for (const { s, y } of data) {
    const p = Math.min(1 - 1e-9, Math.max(1e-9, f(s)));
    l -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
  }
  return l / data.length;
};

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

const q = (a, x) => {
  const s = [...a].sort((u, v) => u - v);
  return s[Math.round((s.length - 1) * x)];
};

/** k with a 95 % bootstrap interval over games. */
function kWithCI(data, B, rand) {
  const k = fitK(data);
  const games = [...new Set(data.map((d) => d.g))];
  const idx = new Map(games.map((g, i) => [g, i]));
  const ks = [];
  for (let b = 0; b < B; b++) {
    const gw = games.map(() => poisson1(rand));
    ks.push(fitK(data, data.map((d) => gw[idx.get(d.g)])));
  }
  return { k, lo: q(ks, 0.025), hi: q(ks, 0.975), n: data.length, games: games.length };
}

const EDGES = [-Infinity, -400, -250, -150, -75, -25, 25, 75, 150, 250, 400, Infinity];
function calibrationTable(data, f) {
  const rows = [];
  for (let b = 0; b < EDGES.length - 1; b++) {
    const bin = data.filter((d) => d.s >= EDGES[b] && d.s < EDGES[b + 1]);
    if (!bin.length) continue;
    const actual = bin.reduce((a, d) => a + d.y, 0) / bin.length;
    const pred = bin.reduce((a, d) => a + clampP(f(d.s)), 0) / bin.length;
    // 95 % interval of the actual rate, by games would be better; binomial is shown (positions within a bin are mostly from different games)
    const se = Math.sqrt(Math.max(actual * (1 - actual), 1e-4) / bin.length);
    rows.push({ bin: `${Number.isFinite(EDGES[b]) ? EDGES[b] : ''}..${Number.isFinite(EDGES[b + 1]) ? EDGES[b + 1] : ''}`, n: bin.length, actual, err: 1.96 * se, predicted: pred });
  }
  return rows;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  let games = zlib.gunzipSync(fs.readFileSync(arg('scores'))).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const B = Number(arg('boot', 200));
  const rand = createRng(777);
  const half = (seed) => crypto.createHash('sha256').update(`half:${seed}`).digest()[0] & 1;
  // --pairings strong,noisy: only these bot:games pairings (curve and review alike). Default: all.
  const keepP = arg('pairings', null);
  const data = [];
  if (keepP) games = games.filter((g) => keepP.split(',').includes(g.pairing));
  for (const g of games) {
    for (const p of g.pos) {
      if (p.m || p.s === null) continue;
      const y = g.result === 'draw' ? 0.5 : g.result === p.t ? 1 : 0;
      data.push({ s: p.s, y, g: g.seed, half: half(g.seed), phase: phaseOf(p.h), pairing: g.pairing, turn: p.t });
    }
  }
  const out = { games: games.length, positions: data.length };
  const fitSet = data.filter((d) => !d.half);
  const checkSet = data.filter((d) => d.half);
  const kFit = fitK(fitSet);
  out.all = kWithCI(data, B, rand);
  out.kFitHalf = kFit;
  out.checkLoss = logLoss(checkSet, (s) => sig(kFit * s));
  out.checkLossCoin = logLoss(checkSet, () => 0.5);
  const kOld = Number(arg('k-old', 0.0136));
  out.checkLossOld = logLoss(checkSet, (s) => sig(kOld * s));
  out.kc = fitKC(data);
  out.kcRed = fitKC(data.map((d) => ({ s: d.turn === 'r' ? d.s : -d.s, y: d.turn === 'r' ? d.y : 1 - d.y }))); // from Red's view: c = Red's lean
  out.table = calibrationTable(checkSet, (s) => sig(kFit * s));
  out.tableOld = calibrationTable(checkSet, (s) => sig(kOld * s));
  out.phases = {};
  for (const ph of PHASES) {
    const d = data.filter((x) => x.phase === ph);
    const r = kWithCI(d, B, rand);
    r.lossOwn = logLoss(d, (s) => sig(r.k * s));
    r.lossCommon = logLoss(d, (s) => sig(out.all.k * s));
    r.table = calibrationTable(d, (s) => sig(out.all.k * s));
    r.kc = fitKC(d); // with a constant term: c < 0 means the side to move wins less than half at score 0
    r.within25 = d.filter((x) => Math.abs(x.s) < 25).length / d.length;
    out.phases[ph] = r;
  }
  out.phaseByPairing = {};
  for (const pr of ['strong', 'noisy', 'mixed']) {
    out.phaseByPairing[pr] = {};
    for (const ph of PHASES) {
      const d = data.filter((x) => x.phase === ph && x.pairing === pr);
      if (d.length > 200) out.phaseByPairing[pr][ph] = kWithCI(d, Math.min(B, 100), rand);
    }
  }
  out.pairings = {};
  for (const pr of ['strong', 'noisy', 'mixed']) out.pairings[pr] = kWithCI(data.filter((x) => x.pairing === pr), Math.min(B, 100), rand);

  // ---- review
  const k = Number(arg('k', 0)) || out.all.k;
  const chance = (p) => (p.m ? (p.s > 0 ? 0.99 : 0.01) : clampP(sig(k * p.s)));
  const SETS = { 'lichess (15/10/5)': [15, 10, 5], 'literal (30/20/10)': [30, 20, 10] };
  for (const t of (arg('extra', '') || '').split(';').filter(Boolean)) SETS[t] = t.split('/').map(Number);
  const moves = [];
  for (const g of games) {
    for (let j = 0; j + 1 < g.pos.length; j++) {
      const a = g.pos[j];
      const b = g.pos[j + 1];
      if (b.i !== a.i + 1) continue;
      const before = chance(a);
      const after = 1 - chance(b);
      const lost = g.result !== 'draw' && g.result !== a.t;
      const allowed = b.p[0] === 'W' && a.p[0] !== 'L'; // the mover now faces a forced King (and did not before)
      const missed = a.p[0] === 'W' && b.p[0] !== 'L'; // the mover had a forced King and let it go
      moves.push({ drop: 100 * (before - after), phase: phaseOf(a.h), pairing: g.pairing, lost, allowed, missed, game: g.seed, unsure: a.p === '?' || b.p === '?' });
    }
  }
  const perGame = (n, set) => n / new Set(set.map((m) => m.game)).size;
  out.review = { k, moves: moves.length, unsure: moves.filter((m) => m.unsure).length, sets: {} };
  const label = (m, t) => (m.drop >= t[0] ? 'blunder' : m.drop >= t[1] ? 'mistake' : m.drop >= t[2] ? 'inaccuracy' : null);
  const lossRate = (ms) => (ms.length ? ms.filter((m) => m.lost).length / ms.length : null);
  for (const [name, t] of Object.entries(SETS)) {
    const r = {};
    for (const scope of ['all', ...PHASES, 'strong', 'noisy', 'mixed']) {
      const ms = scope === 'all' ? moves : PHASES.includes(scope) ? moves.filter((m) => m.phase === scope) : moves.filter((m) => m.pairing === scope);
      const row = { moves: ms.length };
      for (const L of ['blunder', 'mistake', 'inaccuracy']) {
        const lm = ms.filter((m) => label(m, t) === L);
        row[L] = { per100: (100 * lm.length) / ms.length, perGame: perGame(lm.length, moves.filter((m) => scope === 'all' || m.phase === scope || m.pairing === scope)), lossRate: lossRate(lm), proved: lm.length ? lm.filter((m) => m.allowed || m.missed).length / lm.length : null };
      }
      row.unlabelled = { lossRate: lossRate(ms.filter((m) => !label(m, t))) };
      row.allowed = (100 * ms.filter((m) => m.allowed).length) / ms.length;
      row.missed = (100 * ms.filter((m) => m.missed).length) / ms.length;
      row.provedLossRate = lossRate(ms.filter((m) => m.allowed));
      row.provedLabelled = ms.filter((m) => m.allowed || m.missed).length ? ms.filter((m) => (m.allowed || m.missed) && label(m, t)).length / ms.filter((m) => m.allowed || m.missed).length : null;
      r[scope] = row;
    }
    out.review.sets[name] = r;
  }
  // drop quantiles, to choose thresholds for target rates
  const drops = moves.filter((m) => !m.allowed && !m.missed).map((m) => m.drop);
  out.review.dropQuantiles = Object.fromEntries([0.5, 0.75, 0.9, 0.95, 0.97, 0.98, 0.99, 0.995].map((x) => [x, q(drops, x)]));
  for (const pr of ['strong', 'noisy', 'mixed']) {
    const d = moves.filter((m) => m.pairing === pr && !m.allowed && !m.missed).map((m) => m.drop);
    out.review[`dropQuantiles_${pr}`] = Object.fromEntries([0.5, 0.9, 0.95, 0.97, 0.98, 0.99].map((x) => [x, q(d, x)]));
  }
  console.log(JSON.stringify(out, null, 1));
  if (arg('json', null)) fs.writeFileSync(arg('json'), JSON.stringify(out, null, 1));
}
