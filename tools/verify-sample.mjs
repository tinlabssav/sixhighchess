// Integrity check of the cloud self-play shards: checks every shard's SHA-256 against its meta, that the seeds are
// complete with no duplicates, totals the results, and replays a random sample (default 200) of games through the
// engine with the repository's verifyStoredGame (legal moves, stored result reached, weight hashes).
//   node tools/verify-sample.mjs --repo /path/to/sixhighchess --out data/selfplay-cloud-1 [--sample 200] [--rng 1]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const repo = path.resolve(arg('repo', '.'));
const out = path.resolve(arg('out', 'data/selfplay-cloud-1'));
const sample = Number(arg('sample', 200));
const { readStore, verifyStoredGame } = await import(pathToFileURL(path.join(repo, 'scripts/game-store.mjs')).href);
const { legalMoves } = await import(pathToFileURL(path.join(repo, 'src/engine.js')).href);

const metas = fs.readdirSync(out).filter((f) => f.endsWith('.meta.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')));
const all = [];
const problems = [];
let bytes = 0;
for (const m of metas) {
  const file = path.join(out, m.file);
  const buf = fs.readFileSync(file);
  bytes += buf.length;
  if (crypto.createHash('sha256').update(buf).digest('hex') !== m.sha256) problems.push(`${m.file}: SHA-256 differs from meta`);
  const lines = readStore(file);
  if (lines.length !== m.seeds[1] - m.seeds[0] + 1) problems.push(`${m.file}: ${lines.length} lines for seeds ${m.seeds}`);
  lines.forEach((g, i) => {
    if (g.seed !== m.seeds[0] + i) problems.push(`${g.id}: seed ${g.seed}, expected ${m.seeds[0] + i}`);
    if (g.mode !== 'basic') problems.push(`${g.id}: mode ${g.mode}`);
  });
  all.push(...lines);
}
const seeds = all.map((g) => g.seed).sort((a, b) => a - b);
const dup = seeds.filter((s, i) => i && s === seeds[i - 1]).length;
const gaps = seeds.length ? seeds[seeds.length - 1] - seeds[0] + 1 - seeds.length + dup : 0;
const engines = [...new Set(all.map((g) => g.engine))];

const count = (f) => all.filter(f).length;
const res = { r: count((g) => g.result === 'r'), w: count((g) => g.result === 'w'), draw: count((g) => g.result === 'draw'), noMoves: count((g) => g.result === 'no-moves'), limit: count((g) => g.result === 'limit') };
const byPairing = {};
for (const g of all) {
  const p = (byPairing[g.experiment?.pairing] ||= { games: 0, r: 0, w: 0, draw: 0, noMoves: 0, limit: 0, plies: 0 });
  p.games++;
  p[g.result === 'no-moves' ? 'noMoves' : g.result]++;
  p.plies += g.plies;
}
const reasons = {};
for (const g of all) reasons[g.reason] = (reasons[g.reason] || 0) + 1;

// random sample, seeded (mulberry32) so the check can be repeated
let x = Number(arg('rng', 1)) >>> 0;
const rand = () => {
  x = (x + 0x6d2b79f5) >>> 0;
  let t = x;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pool = all.map((_, i) => i);
for (let i = pool.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [pool[i], pool[j]] = [pool[j], pool[i]];
}
const picked = pool.slice(0, Math.min(sample, pool.length));
let ok = 0;
for (const i of picked) {
  try {
    verifyStoredGame(all[i]);
    ok++;
  } catch (e) {
    problems.push(`replay: ${e.message}`);
  }
}
// every stored no-moves game is replayed as well (the side to move must really have no legal move)
const stuck = all.filter((g) => g.result === 'no-moves');
for (const g of stuck) {
  try {
    const states = verifyStoredGame(g);
    if (legalMoves(states[states.length - 1]).length) problems.push(`${g.id}: no-moves but moves exist`);
  } catch (e) {
    problems.push(`replay no-moves: ${e.message}`);
  }
}

const plies = all.map((g) => g.plies).sort((a, b) => a - b);
console.log(JSON.stringify({
  shards: metas.length,
  games: all.length,
  seedRange: seeds.length ? [seeds[0], seeds[seeds.length - 1]] : null,
  duplicates: dup,
  gaps,
  engines,
  bytes,
  bytesPerGame: +(bytes / all.length).toFixed(1),
  results: res,
  reasons,
  avgPlies: +(plies.reduce((a, b) => a + b, 0) / plies.length).toFixed(2),
  medianPlies: plies[Math.floor(plies.length / 2)],
  minPlies: plies[0],
  maxPlies: plies[plies.length - 1],
  byPairing: Object.fromEntries(Object.entries(byPairing).map(([k, p]) => [k, { ...p, avgPlies: +(p.plies / p.games).toFixed(1) }])),
  sampleReplayed: picked.length,
  sampleOk: ok,
  noMovesGames: stuck.map((g) => ({ id: g.id, seed: g.seed, plies: g.plies, stuck: g.stuck })),
  problems,
}, null, 1));
