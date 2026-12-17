// Bot experiments (not part of npm test): plays candidate evaluations against a baseline and prints win rates with
// 95 % error bars. See BOT.md and CALIBRATION.md. Every game is stored in data/selfplay/ (DATA.md).
//
//   npm run bot:scan -- --weight mobility --values 0,1,3,5,8
//   npm run bot:scan -- --weight height --values 0.5,1.5 --scale           (multiply the baseline, also for lists)
//   npm run bot:scan -- --variant 'zero={"reserve":0}' --variant 'low={"reserve":0,"reserveLow":12,"reserveLowAt":4}'
//   npm run bot:scan -- --modes basic --depth 4 --games 600 --stop --weight near --values 33,44
//
// Baseline: --base NAME (a WEIGHT_SETS name in src/bot.js) or the mode's defaults, changed further by
// --baseline '{"reserve":0}'. Each candidate is the baseline with its own changes on top.
// Search: --depth D (fixed depth, no time budget: the most repeatable) or --level medium|hard with --nodes N (budget per
// move in positions on the virtual clock; default: the level's time at 500 positions per ms). Noise: the level's
// (Medium's 15 with --depth) unless --noise N.
// Games: --modes basic,sixth, --games N per candidate and mode (the most, if --stop), --openings N (random plies,
// default 4), --threads N, --stop (end a candidate early once its result is clear, see below), --json file,
// --label NAME (run name for the stored games), --seed-offset N (fresh openings: pair p uses seed N + p + 1),
// --no-store (smoke tests only).
//
// Fair and repeatable: either a fixed depth or a virtual clock that counts positions, not milliseconds, so every value
// gets the same search effort whatever the machine's load, and a run gives the same result again. Games come in
// pairs: the same random opening is played twice, the candidate once as red and once as white, and the error bars are
// computed from the pairs. Every candidate gets the same openings.
//
// --stop: after every CHECK_PAIRS complete pairs (from MIN_PAIRS on) a candidate stops when its score is more than
// STOP_Z standard errors from 50 %. STOP_Z = 2.58 (99 %) instead of 1.96 because the result is looked at several times
// (about 9 looks; a Pocock boundary for 9-10 looks at an overall 5 % is about 2.56). The printed error bar is the usual 95 %.
//
// Games where the side to move had no legal move (a rules question, BOT.md) are not counted as draws: their pair is
// left out of the score, and they are listed separately.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import { evalWeights, EVAL_WEIGHTS, WEIGHT_SETS, BOT_LEVELS } from '../src/bot.js';
import { POSITIONS_PER_MS, MAX_PLIES, playGame, scoreStats, elo } from './bot-match-lib.mjs';
import { GameStore, gameLine, engineVersion, runName } from './game-store.mjs';

export const MIN_PAIRS = 40;
export const CHECK_PAIRS = 20;
export const STOP_Z = 2.58;

if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    parentPort.postMessage({ job, game: playGame(job.play) });
  });
}

/** The statistics of one candidate's games (pairs with a game that had no legal move are left out of the score). */
export function summarize(results) {
  const pairs = new Map();
  for (const x of results) pairs.set(x.seed, [...(pairs.get(x.seed) || []), x]);
  const complete = [...pairs.values()].filter((p) => p.length === 2);
  const counted = complete.filter((p) => p.every((x) => x.reason !== 'no-moves'));
  const st = scoreStats(counted.map((p) => (p[0].score + p[1].score) / 2));
  const games = counted.flat();
  const wins = games.filter((x) => x.score === 1).length;
  const losses = games.filter((x) => x.score === 0).length;
  return {
    ...st,
    pairs: counted.length,
    games: games.length,
    wins,
    draws: games.length - wins - losses,
    losses,
    limits: games.filter((x) => x.reason === 'limit').length,
    noMoves: results.filter((x) => x.reason === 'no-moves').map((x) => x.stuck),
    red: scoreStats(games.filter((x) => x.candidateRed).map((x) => x.score)).mean,
    white: scoreStats(games.filter((x) => !x.candidateRed).map((x) => x.score)).mean,
    plies: games.reduce((a, x) => a + x.plies, 0) / Math.max(1, games.length),
  };
}

/** Clear enough to stop (see --stop above)? */
export function clearResult(st) {
  if (st.pairs < MIN_PAIRS || st.err === 0) return false;
  return Math.abs(st.mean - 0.5) > (STOP_Z / 1.96) * st.err;
}

/**
 * Plays the matches. spec: {variants: [{label, weights (changes)}], baseName, baseline (changes), modes, games, opening,
 * search: {depth} | {level, nodes}, noise, threads, stop, label, store}. Returns rows (one per candidate and mode).
 */
export async function runScan(spec, log = (s) => process.stderr.write(s)) {
  const { variants, modes, games, opening, threads, stop } = spec;
  const pairsMax = Math.ceil(games / 2);
  const engine = engineVersion();
  const run = runName(spec.label || 'scan');
  const store = spec.store === false ? null : new GameStore(run);
  // stopped by hand (Ctrl+C) or by a time limit: write the games played so far before leaving
  const onSignal = () => {
    if (store) {
      const saved = store.close();
      log(`\nstopped: ${saved.games} games stored in ${saved.file}\n`);
    }
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const baseOf = (mode) => evalWeights(spec.baseline || {}, { mode, base: spec.baseName || null });
  const player = (name, weights) => ({
    name,
    weights,
    ...(spec.search.depth ? { depth: spec.search.depth } : { level: spec.search.level, nodes: spec.search.nodes }),
    ...(spec.noise !== undefined ? { noise: spec.noise } : {}),
  });
  const keyOf = (vi, mode) => `${vi}|${mode}`;
  const state = new Map();
  for (const [vi] of variants.entries()) for (const mode of modes) state.set(keyOf(vi, mode), { results: [], stopped: false, sent: 0 });
  // jobs in the order pair by pair, candidate by candidate, so all candidates move forward together
  const jobs = [];
  for (let p = 0; p < pairsMax; p++) {
    for (const [vi, v] of variants.entries()) {
      for (const mode of modes) {
        for (const candidateRed of [true, false]) {
          const base = baseOf(mode);
          const cand = Object.freeze({ ...base, ...v.weights });
          const c = player(`candidate: ${v.label}`, cand);
          const b = player(`baseline: ${spec.baseName || 'defaults'}${spec.baseline && Object.keys(spec.baseline).length ? ' ' + JSON.stringify(spec.baseline) : ''}`, base);
          const seed = (spec.seedOffset || 0) + p + 1;
          jobs.push({ vi, mode, candidateRed, seed, play: { players: candidateRed ? { r: c, w: b } : { r: b, w: c }, mode, opening, seed } });
        }
      }
    }
  }
  const t0 = Date.now();
  let next = 0;
  let finished = 0;
  let noMovesTotal = 0;
  const nextJob = () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      const st = state.get(keyOf(j.vi, j.mode));
      if (!st.stopped) {
        st.sent++;
        return j;
      }
    }
    return null;
  };
  await new Promise((resolve) => {
    let running = 0;
    for (let t = 0; t < Math.max(1, threads); t++) {
      const worker = new Worker(new URL(import.meta.url));
      running++;
      const feed = () => worker.postMessage(nextJob() || 'done');
      worker.on('message', ({ job, game }) => {
        const cand = job.candidateRed ? 'r' : 'w';
        const score = game.winner === null ? 0.5 : game.winner === cand ? 1 : 0;
        const st = state.get(keyOf(job.vi, job.mode));
        st.results.push({ score, reason: game.reason, plies: game.plies, candidateRed: job.candidateRed, seed: job.seed, stuck: game.stuck });
        if (game.reason === 'no-moves') noMovesTotal++;
        if (store) store.add(gameLine({ run, index: finished, game, players: job.play.players, engine, extra: { experiment: { candidate: variants[job.vi].label, candidateRed: job.candidateRed } } }));
        finished++;
        if (stop && !st.stopped) {
          const s = summarize(st.results);
          if (s.pairs % CHECK_PAIRS === 0 && clearResult(s)) {
            st.stopped = true;
            log(`  ${variants[job.vi].label} (${job.mode}): clear after ${s.pairs} pairs: ${(s.mean * 100).toFixed(1)} ± ${(s.err * 100).toFixed(1)} %\n`);
          }
        }
        if (finished % 100 === 0) log(`  ${finished} games, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      worker.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  const saved = store ? store.close() : null;
  const rows = [];
  for (const [vi, v] of variants.entries()) {
    for (const mode of modes) {
      const st = state.get(keyOf(vi, mode));
      rows.push({ label: v.label, weights: v.weights, mode, stoppedEarly: st.stopped, ...summarize(st.results) });
    }
  }
  return { rows, run, saved, seconds: Math.round((Date.now() - t0) / 1000), noMovesTotal, games: finished };
}

/** The table as printed (and pasted into CALIBRATION.md). */
export function formatRows(rows) {
  const lines = ['| Candidate | Mode | Games | W-D-L | Score ± 95 % | Elo | Verdict |', '|---|---|---|---|---|---|---|'];
  for (const r of rows) {
    const verdict = r.mean - r.err > 0.5 ? 'better' : r.mean + r.err < 0.5 ? 'worse' : 'equal within error';
    lines.push(`| ${r.label} | ${r.mode === 'basic' ? 'Classic' : 'Marathon'} | ${r.games}${r.stoppedEarly ? ' (stopped)' : ''} | ` +
      `${r.wins}-${r.draws}-${r.losses} | ${(r.mean * 100).toFixed(1)} ± ${(r.err * 100).toFixed(1)} % | ` +
      `${Math.round(elo(r.mean))} (${Math.round(elo(r.mean - r.err))}..${Math.round(elo(r.mean + r.err))}) | ${verdict}` +
      `${r.limits ? `, ${r.limits} at ${MAX_PLIES} plies` : ''}${r.noMoves.length ? `, ${r.noMoves.length} with no legal move` : ''} |`);
  }
  return lines.join('\n');
}

if (isMainThread && process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const all = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
  const level = arg('level', 'medium');
  if (!BOT_LEVELS[level]) throw new Error(`unknown level ${level}`);
  const depth = arg('depth', null) ? Number(arg('depth')) : null;
  const nodes = Number(arg('nodes', BOT_LEVELS[level].timeMs * POSITIONS_PER_MS));
  const baseName = arg('base', null);
  if (baseName && !WEIGHT_SETS[baseName]) throw new Error(`unknown weight set ${baseName}; known: ${Object.keys(WEIGHT_SETS).join(', ')}`);
  const baseline = JSON.parse(arg('baseline', '{}'));
  const modes = arg('modes', 'basic,sixth').split(',');
  const variants = [];
  const weight = arg('weight', null);
  if (weight) {
    if (!(weight in EVAL_WEIGHTS)) throw new Error(`unknown weight ${weight}; known: ${Object.keys(EVAL_WEIGHTS).join(', ')}`);
    const scale = argv.includes('--scale');
    const base = evalWeights(baseline, { mode: modes[0], base: baseName });
    for (const v of arg('values', '').split(',').filter(Boolean).map(Number)) {
      const d = base[weight];
      const value = scale ? (Array.isArray(d) ? d.map((x) => Math.round(x * v)) : d * v) : v;
      variants.push({ label: scale ? `${weight} x${v}` : `${weight} = ${v}`, weights: { [weight]: value } });
    }
  }
  for (const spec of all('variant')) {
    const i = spec.indexOf('={'); // the label may itself contain '='
    variants.push({ label: spec.slice(0, i), weights: JSON.parse(spec.slice(i + 1)) });
  }
  if (!variants.length) throw new Error('nothing to play: give --weight NAME --values a,b,c or --variant label={...}');
  for (const v of variants) for (const mode of modes) evalWeights({ ...baseline, ...v.weights }, { mode, base: baseName }); // fail early on a typo
  const spec = {
    variants,
    baseName,
    baseline,
    modes,
    games: Number(arg('games', 200)),
    opening: Number(arg('openings', 4)),
    search: depth ? { depth } : { level, nodes },
    noise: arg('noise', null) !== null ? Number(arg('noise')) : depth ? BOT_LEVELS.medium.noise : undefined,
    threads: Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length)))),
    stop: argv.includes('--stop'),
    seedOffset: Number(arg('seed-offset', 0)),
    label: arg('label', weight ? `scan-${weight}` : 'scan'),
    store: !argv.includes('--no-store'),
  };
  const how = depth ? `fixed depth ${depth}` : `level ${level}, ${nodes} positions per move`;
  console.log(`Up to ${variants.length * modes.length * spec.games} games on ${spec.threads} threads: candidates against ` +
    `${baseName || 'the defaults'}${Object.keys(baseline).length ? ' ' + JSON.stringify(baseline) : ''}, ${how}, noise ${spec.noise ?? 'of the level'}, ` +
    `${spec.opening} random opening plies, Marathon to 6 points${spec.stop ? ', stopping early when clear' : ''}`);
  const out = await runScan(spec);
  console.log('\n' + formatRows(out.rows));
  console.log(`\nscore: the candidate's share of points (win 1, draw 1/2) against the baseline, ± 95 % error bar (pairs); ` +
    `"better"/"worse" when the whole error bar is above/below 50 %. Games with no legal move: ${out.noMovesTotal} (not counted).`);
  console.log(`${out.games} games in ${out.seconds} s` + (out.saved ? `; stored in ${out.saved.file} (${out.saved.games} games, ${out.saved.bytes} bytes)` : ''));
  const json = arg('json', null);
  if (json) fs.writeFileSync(json, JSON.stringify({ spec: { ...spec, variants }, run: out.run, rows: out.rows, noMovesTotal: out.noMovesTotal }, null, 1));
}
