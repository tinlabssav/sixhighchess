// Bot experiments (not part of npm test): plays a candidate evaluation against the default one (EVAL_WEIGHTS) and
// prints win rates with 95 % error bars. See BOT.md.
//
//   npm run bot:scan -- --weight mobility --values 0,1,3,5,8
//   npm run bot:scan -- --weight height --values 0.5,1.5 --scale           (multiply the default, also for lists)
//   npm run bot:scan -- --variant 'zero={"reserve":0}' --variant 'low={"reserve":0,"reserveLow":12,"reserveLowAt":4}'
//
// --baseline '{"reserve":0}' plays against that weight set instead of the defaults (variants change it further).
// Options: --level medium|hard (default medium), --nodes N (search budget per move in positions; default: the
// level's time at 500 positions per ms), --modes basic,sixth, --games N per value and mode (default 200),
// --threads N, --openings N (random plies at the start of each game, default 4), --json file (raw results).
//
// Fair and repeatable: the search runs on a virtual clock that counts positions, not milliseconds, so every value
// gets the same search effort whatever the machine's load, and a run gives the same result again. Games come in
// pairs: the same random opening is played twice, the candidate once as red and once as white (so --games should be
// even), and the error bars are computed from the pairs.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import { evalWeights, EVAL_WEIGHTS, BOT_LEVELS } from '../src/bot.js';
import { POSITIONS_PER_MS, MAX_PLIES, playMatchGame, scoreStats, elo } from './bot-match-lib.mjs';

if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    parentPort.postMessage({ job, result: playMatchGame(job) });
  });
} else if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const all = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
  const level = arg('level', 'medium');
  if (!BOT_LEVELS[level]) throw new Error(`unknown level ${level}`);
  const nodes = Number(arg('nodes', BOT_LEVELS[level].timeMs * POSITIONS_PER_MS));
  const games = Number(arg('games', 200));
  const opening = Number(arg('openings', 4));
  const modes = arg('modes', 'basic,sixth').split(',');
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const baseline = JSON.parse(arg('baseline', '{}'));
  const base = evalWeights(baseline);
  const variants = [];
  const weight = arg('weight', null);
  if (weight) {
    if (!(weight in EVAL_WEIGHTS)) throw new Error(`unknown weight ${weight}; known: ${Object.keys(EVAL_WEIGHTS).join(', ')}`);
    const scale = argv.includes('--scale');
    for (const v of arg('values', '').split(',').filter(Boolean).map(Number)) {
      const d = base[weight];
      const value = scale ? (Array.isArray(d) ? d.map((x) => Math.round(x * v)) : d * v) : v;
      variants.push({ label: scale ? `${weight} x${v}` : `${weight} = ${v}`, weights: { [weight]: value } });
    }
  }
  for (const spec of all('variant')) {
    const i = spec.indexOf('=');
    variants.push({ label: spec.slice(0, i), weights: JSON.parse(spec.slice(i + 1)) });
  }
  if (!variants.length) throw new Error('nothing to play: give --weight NAME --values a,b,c or --variant label={...}');
  for (const v of variants) evalWeights({ ...baseline, ...v.weights }); // fail early on a typo

  const jobs = [];
  for (const [vi, v] of variants.entries()) {
    for (const mode of modes) {
      for (let g = 0; g < games; g++) {
        const seed = Math.floor(g / 2) + 1; // pairs: same opening and seeds, colours swapped
        jobs.push({ vi, weights: v.weights, baseline, mode, candidateRed: g % 2 === 0, opening, seed, level, nodes });
      }
    }
  }
  console.log(`${jobs.length} games on ${threads} threads: candidate against ${Object.keys(baseline).length ? `the baseline ${JSON.stringify(baseline)}` : 'the defaults'}, level ${level}, ` +
    `${nodes} positions per move, ${opening} random opening plies, Marathon to 6 points`);
  const results = new Map();
  const t0 = Date.now();
  let next = 0;
  let finished = 0;
  await new Promise((resolve) => {
    for (let t = 0; t < Math.min(threads, jobs.length); t++) {
      const worker = new Worker(new URL(import.meta.url));
      const feed = () => worker.postMessage(next < jobs.length ? jobs[next++] : 'done');
      worker.on('message', ({ job, result }) => {
        const k = `${job.vi}|${job.mode}`;
        if (!results.has(k)) results.set(k, []);
        results.get(k).push({ ...result, candidateRed: job.candidateRed, seed: job.seed });
        if (++finished % 50 === 0) process.stderr.write(`  ${finished}/${jobs.length} games, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      worker.on('exit', () => finished === jobs.length && resolve());
      feed();
    }
  });
  const pad = (s, n) => String(s).padEnd(n);
  const rows = [];
  console.log('');
  console.log(pad('candidate', 34) + pad('mode', 10) + pad('games', 7) + pad('W-D-L', 13) + pad('score', 17) + pad('Elo', 19) + pad('as red / white', 16) + 'avg plies');
  for (const [vi, v] of variants.entries()) {
    for (const mode of modes) {
      const r = results.get(`${vi}|${mode}`);
      const pairs = new Map();
      for (const x of r) pairs.set(x.seed, [...(pairs.get(x.seed) || []), x.score]);
      const st = { ...scoreStats([...pairs.values()].map((p) => p.reduce((a, b) => a + b, 0) / p.length)), n: r.length };
      const wins = r.filter((x) => x.score === 1).length;
      const losses = r.filter((x) => x.score === 0).length;
      const limits = r.filter((x) => x.reason === 'limit').length;
      const stuck = r.filter((x) => x.reason === 'no-moves');
      const red = scoreStats(r.filter((x) => x.candidateRed).map((x) => x.score)).mean;
      const white = scoreStats(r.filter((x) => !x.candidateRed).map((x) => x.score)).mean;
      const plies = r.reduce((a, x) => a + x.plies, 0) / r.length;
      const verdict = st.mean - st.err > 0.5 ? ' better' : st.mean + st.err < 0.5 ? ' worse' : '';
      rows.push({ label: v.label, weights: v.weights, mode, ...st, wins, draws: r.length - wins - losses, losses, limits, noMoves: stuck.map((x) => x.stuck), red, white, plies });
      console.log(
        pad(v.label, 34) + pad(mode === 'basic' ? 'Classic' : 'Marathon', 10) + pad(st.n, 7) +
          pad(`${wins}-${r.length - wins - losses}-${losses}`, 13) +
          pad(`${(st.mean * 100).toFixed(1)} ± ${(st.err * 100).toFixed(1)}%`, 17) +
          pad(`${Math.round(elo(st.mean))} (${Math.round(elo(st.mean - st.err))}..${Math.round(elo(st.mean + st.err))})`, 19) +
          pad(`${(red * 100).toFixed(0)}% / ${(white * 100).toFixed(0)}%`, 16) + plies.toFixed(0) +
          (limits ? ` (${limits} at ${MAX_PLIES} plies)` : '') + (stuck.length ? ` (${stuck.length} with no legal move)` : '') + verdict,
      );
    }
  }
  console.log(`\nscore: the candidate's share of points (win 1, draw 1/2) against the baseline, ± 95 % error bar; ` +
    `"better"/"worse" when the whole error bar is above/below 50 %.\n${Math.round((Date.now() - t0) / 1000)} s in all`);
  const out = arg('json', null);
  if (out) fs.writeFileSync(out, JSON.stringify({ level, nodes, opening, games, rows }, null, 1));
}
