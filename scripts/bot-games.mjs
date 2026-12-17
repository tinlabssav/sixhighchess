// Bot games for puzzle mining (not part of npm test): plays a mix of pairings and stores every game in
// data/selfplay/ (DATA.md). Nothing is mined here; see PUZZLES.md for the plan.
//
//   npm run bot:games -- --games 1000
//   npm run bot:games -- --games 200 --mix strong:1,noisy:1 --modes basic,sixth --threads 4
//
// Pairings (--mix name:share,...; default strong:3,noisy:5,mixed:2):
//   strong  fixed depth 5 against fixed depth 5, small root noise (4, as Hard): clean, strong games
//   noisy   fixed depth 3 or 4 on each side, each with a softmax temperature of 20 to 60 (no noise): mid-level bots
//           that now and then play a weaker move, so the games hold more tactics (missed threats, forced Kings)
//   mixed   fixed depth 5 (noise 4) against a noisy mid-level bot: the strong side punishes the errors
// Both sides use the mode's default weights. Openings: 2 to 6 random plies (seeded, chosen per game).
// Options: --games N (default 100), --modes basic (default; basic,sixth for both), --seed N (first game, default 1),
// --threads N, --label NAME (run name), --depth-strong D (default 5).
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import os from 'node:os';
import { createRng, defaultWeights } from '../src/bot.js';
import { playGame } from './bot-match-lib.mjs';
import { GameStore, gameLine, engineVersion, runName } from './game-store.mjs';

export const DEFAULT_MIX = 'strong:3,noisy:5,mixed:2';

/** The players and opening of game number `n` (deterministic: the same n always gives the same game). */
export function gameSpec(n, { mix = DEFAULT_MIX, modes = ['basic'], depthStrong = 5, noisyDepths = [3, 4] } = {}) {
  const rand = createRng(n * 2654435761 + 7);
  const parts = mix.split(',').map((x) => {
    const [name, share] = x.split(':');
    if (!['strong', 'noisy', 'mixed'].includes(name)) throw new Error(`unknown pairing ${name}`);
    return { name, share: Number(share ?? 1) };
  });
  const total = parts.reduce((a, p) => a + p.share, 0);
  let r = rand() * total;
  let pairing = parts[parts.length - 1].name;
  for (const p of parts) {
    if ((r -= p.share) < 0) {
      pairing = p.name;
      break;
    }
  }
  const mode = modes[Math.floor(rand() * modes.length)];
  const weights = defaultWeights(mode);
  const strong = { name: `depth ${depthStrong}`, weights, depth: depthStrong, noise: 4 };
  const noisy = () => {
    const depth = noisyDepths[Math.floor(rand() * noisyDepths.length)];
    const temperature = 20 + Math.round(rand() * 40);
    return { name: `depth ${depth}, temperature ${temperature}`, weights, depth, noise: 0, temperature };
  };
  let players;
  if (pairing === 'strong') players = { r: strong, w: strong };
  else if (pairing === 'noisy') players = { r: noisy(), w: noisy() };
  else players = rand() < 0.5 ? { r: strong, w: noisy() } : { r: noisy(), w: strong };
  const opening = 2 + Math.floor(rand() * 5);
  return { pairing, mode, players, opening, seed: n };
}

if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    const spec = gameSpec(job.n, job.options);
    parentPort.postMessage({ n: job.n, spec, game: playGame({ players: spec.players, mode: spec.mode, opening: spec.opening, seed: spec.seed }) });
  });
}

/** Plays games first..first+games-1 and stores them. Returns {games, file, bytes, byPairing, noMoves, seconds}. */
export async function runGames({ games, first = 1, options = {}, threads = 1, label = 'games', store = true }, log = (s) => process.stderr.write(s)) {
  const engine = engineVersion();
  const run = runName(label);
  const st = store ? new GameStore(run) : null;
  // stopped by hand (Ctrl+C) or by a time limit: write the games played so far before leaving
  const onSignal = () => {
    if (st) {
      const saved = st.close();
      log(`\nstopped: ${saved.games} games stored in ${saved.file}\n`);
    }
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const byPairing = {};
  const noMoves = [];
  let next = 0;
  let finished = 0;
  const t0 = Date.now();
  await new Promise((resolve) => {
    let running = 0;
    for (let t = 0; t < Math.max(1, Math.min(threads, games)); t++) {
      const worker = new Worker(new URL(import.meta.url));
      running++;
      const feed = () => worker.postMessage(next < games ? { n: first + next++, options } : 'done');
      worker.on('message', ({ spec, game }) => {
        const b = (byPairing[spec.pairing] ||= { games: 0, plies: 0, r: 0, w: 0, draw: 0, other: 0 });
        b.games++;
        b.plies += game.plies;
        if (game.reason === 'no-moves') noMoves.push(game.stuck);
        if (game.winner === 'r' || game.winner === 'w') b[game.winner]++;
        else if (game.reason === 'repetition') b.draw++;
        else b.other++;
        if (st) st.add(gameLine({ run, index: finished, game, players: spec.players, engine, extra: { experiment: { pairing: spec.pairing } } }));
        if (++finished % 100 === 0) log(`  ${finished}/${games} games, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      worker.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  const saved = st ? st.close() : { file: null, bytes: 0 };
  return { games: finished, file: saved.file, bytes: saved.bytes, byPairing, noMoves, seconds: Math.round((Date.now() - t0) / 1000) };
}

if (isMainThread && process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const games = Number(arg('games', 100));
  const options = { mix: arg('mix', DEFAULT_MIX), modes: arg('modes', 'basic').split(','), depthStrong: Number(arg('depth-strong', 5)) };
  gameSpec(1, options); // fail early on a bad --mix
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  console.log(`${games} games on ${threads} threads, mix ${options.mix}, modes ${options.modes.join(',')}`);
  const out = await runGames({ games, first: Number(arg('seed', 1)), options, threads, label: arg('label', 'games') });
  console.log('\n| Pairing | Games | Red wins | White wins | Draws | Other | Avg plies |\n|---|---|---|---|---|---|---|');
  for (const [k, b] of Object.entries(out.byPairing)) console.log(`| ${k} | ${b.games} | ${b.r} | ${b.w} | ${b.draw} | ${b.other} | ${(b.plies / b.games).toFixed(0)} |`);
  console.log(`\nGames with no legal move: ${out.noMoves.length}${out.noMoves.length ? ' ' + JSON.stringify(out.noMoves) : ''}`);
  console.log(`${out.games} games in ${out.seconds} s; stored in ${out.file} (${out.bytes} bytes, ${Math.round(out.bytes / out.games * 1000 / 1024)} KB per 1000 games)`);
}
