// Resumable, sharded wrapper around `npm run bot:games` (scripts/bot-games.mjs) for long unattended runs.
// It does not change how a game is played: every game is gameSpec(n) + playGame from the repository's own
// scripts, played by bot-games.mjs's own worker threads with the same default settings as
//   npm run bot:games -- --games N --seed S
// (mix strong:3,noisy:5,mixed:2, modes basic, depth-strong 5, noisy depths 3/4, 2-6 random opening plies, 400-ply
// limit), and stored in the same line format (DATA.md, version 1) with the same GameStore (gzip members of 50 lines).
//
// Differences from bot:games, all about bookkeeping only:
//  - the seed range is split into shards of --shard games, one file each, named by their seed range
//    (<label>-s<first>-<last>.jsonl.gz); lines in a shard are sorted by seed and the id is <run>/<seed - first>;
//  - a shard is written to .partial/ and renamed when complete, so a file in the output folder is always complete;
//    restarting the same command skips complete shards and redoes an unfinished one (no duplicates, no gaps);
//  - each shard gets <name>.meta.json (commit, command, seeds, settings, date, statistics, SHA-256), and MANIFEST.json
//    lists them all; games with no legal move are also listed in no-moves.jsonl;
//  - with --push, completed shards are committed and pushed every --push-games games or --push-minutes minutes.
//
//   node tools/cloud-shards.mjs --repo /path/to/sixhighchess --out data/selfplay-cloud-1 \
//     --seed 200001 --games 30000 --shard 1000 --threads 4 --label cloud1 --max-mb 300 --push
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes(`--${name}`);

const repo = path.resolve(arg('repo', '.'));
const out = path.resolve(arg('out', 'data/selfplay-cloud-1'));
const seed0 = Number(arg('seed', 200001));
const total = Number(arg('games', 30000));
const shardSize = Number(arg('shard', 1000));
const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
const label = arg('label', 'cloud1');
const maxBytes = Number(arg('max-mb', 300)) * 1e6;
const push = flag('push');
const pushGames = Number(arg('push-games', 2000));
const pushMinutes = Number(arg('push-minutes', 20));
const expectCommit = arg('expect-commit', null);

const imp = (f) => import(pathToFileURL(path.join(repo, f)).href);
const { gameSpec, DEFAULT_MIX } = await imp('scripts/bot-games.mjs');
const { GameStore, gameLine, engineVersion } = await imp('scripts/game-store.mjs');
const { MAX_PLIES } = await imp('scripts/bot-match-lib.mjs');

// exactly the options object bot-games.mjs builds from its defaults
const options = { mix: DEFAULT_MIX, modes: ['basic'], depthStrong: 5 };
const engine = engineVersion();
if (engine.endsWith('+dirty') || engine === 'unknown') throw new Error(`engine is ${engine}: refusing to run`);
if (expectCommit && engine !== expectCommit) throw new Error(`engine ${engine}, expected ${expectCommit}`);

const log = (s) => process.stdout.write(`[${new Date().toISOString()}] ${s}\n`);
const partialDir = path.join(out, '.partial');
fs.mkdirSync(partialDir, { recursive: true });
for (const f of fs.readdirSync(partialDir)) fs.rmSync(path.join(partialDir, f)); // unfinished shard of a stopped run

const command = `node ${path.relative(process.cwd(), process.argv[1]) || process.argv[1]} ${argv.join(' ')}`;
const settings = {
  equivalentTo: `npm run bot:games -- --games ${total} --seed ${seed0}`,
  script: 'scripts/bot-games.mjs (gameSpec, worker) + scripts/bot-match-lib.mjs (playGame)',
  mix: options.mix,
  modes: options.modes,
  depthStrong: options.depthStrong,
  noisyDepths: [3, 4],
  noisyTemperature: '20-60',
  strongNoise: 4,
  openingPlies: '2-6 random (seeded)',
  maxPlies: MAX_PLIES,
  weights: 'mode defaults (defaultWeights("basic"))',
  lineFormat: 'DATA.md version 1, gzip members of 50 lines',
};

const shards = [];
for (let first = seed0; first < seed0 + total; first += shardSize) {
  const last = Math.min(first + shardSize - 1, seed0 + total - 1);
  const run = `${label}-s${first}-${last}`;
  shards.push({ first, last, run, file: path.join(out, `${run}.jsonl.gz`), meta: path.join(out, `${run}.meta.json`) });
}
const done = (s) => fs.existsSync(s.file) && fs.existsSync(s.meta);
const storedBytes = () => shards.filter(done).reduce((a, s) => a + fs.statSync(s.file).size, 0);

function writeManifest() {
  const metas = shards.filter(done).map((s) => JSON.parse(fs.readFileSync(s.meta, 'utf8')));
  const sum = (k) => metas.reduce((a, m) => a + m.stats[k], 0);
  const manifest = {
    description: 'Classic self-play games from bot:games settings, generated in a Claude Code cloud session (resumable shards).',
    engine,
    command,
    settings,
    plannedSeeds: [seed0, seed0 + total - 1],
    shardSize,
    updated: new Date().toISOString(),
    completeShards: metas.length,
    games: sum('games'),
    bytes: metas.reduce((a, m) => a + m.bytes, 0),
    results: { r: sum('r'), w: sum('w'), draw: sum('draw'), noMoves: sum('noMoves'), limit: sum('limit') },
    plies: sum('plies'),
    shards: metas.map((m) => ({ file: m.file, seeds: m.seeds, games: m.stats.games, bytes: m.bytes, sha256: m.sha256, date: m.finished })),
  };
  const tmp = path.join(partialDir, 'MANIFEST.json');
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 1) + '\n');
  fs.renameSync(tmp, path.join(out, 'MANIFEST.json'));
}

// git: commit and push completed shards
const git = (...a) => execFileSync('git', ['-C', out, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 });
let lastPush = Date.now();
let pendingGames = 0;
function commitAndPush(reason) {
  if (!push) return;
  try {
    git('add', '-A', '--', '.');
    if (git('status', '--porcelain', '--', '.').trim()) {
      const m = JSON.parse(fs.readFileSync(path.join(out, 'MANIFEST.json'), 'utf8'));
      git('commit', '-q', '-m', `Self-play data (${label}): ${m.games} Classic games, ${m.completeShards} shards (${reason})`, '-m',
        'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01B6nFYpZRH7dHGeoR5L5JXH');
    }
    // nothing committed and nothing left unpushed from an earlier failed push: done
    if (git('rev-list', '--count', '@{u}..HEAD').trim() === '0') return;
  } catch (e) {
    log(`commit failed: ${e.stderr || e.message}`);
    return;
  }
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  for (let i = 0, wait = 2; i < 5; i++, wait *= 2) {
    try {
      git('push', '-q', '-u', 'origin', branch); // never forced
      log(`pushed (${reason})`);
      lastPush = Date.now();
      pendingGames = 0;
      return;
    } catch (e) {
      log(`push attempt ${i + 1} failed: ${(e.stderr || e.message).trim()}`);
      execFileSync('sleep', [String(wait)]);
      // others may have added files to the branch meanwhile (uploads in other folders): merge them, never rewrite
      try {
        git('pull', '-q', '--no-rebase', '--no-edit', 'origin', branch);
      } catch (e2) {
        log(`pull failed: ${(e2.stderr || e2.message).trim()}`);
        try { git('merge', '--abort'); } catch {}
      }
    }
  }
  log('push failed 5 times; will try again at the next shard or timer tick');
}

// a pool of bot-games.mjs's own workers
const workerUrl = pathToFileURL(path.join(repo, 'scripts', 'bot-games.mjs'));
async function playShard(s) {
  const n = s.last - s.first + 1;
  const results = [];
  let next = s.first;
  const t0 = Date.now();
  await new Promise((resolve, reject) => {
    let running = 0;
    for (let t = 0; t < Math.min(threads, n); t++) {
      const w = new Worker(workerUrl);
      running++;
      const feed = () => w.postMessage(next <= s.last ? { n: next++, options } : 'done');
      w.on('message', (msg) => {
        results.push(msg);
        feed();
      });
      w.on('error', reject);
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  if (results.length !== n) throw new Error(`${s.run}: ${results.length} games, expected ${n}`);
  results.sort((a, b) => a.n - b.n);
  const date = new Date().toISOString().slice(0, 10);
  const store = new GameStore(s.run, { dir: partialDir });
  const stats = { games: 0, r: 0, w: 0, draw: 0, noMoves: 0, limit: 0, plies: 0, byPairing: {} };
  const stuck = [];
  for (const { n: seed, spec, game } of results) {
    if (seed !== s.first + stats.games) throw new Error(`${s.run}: seed gap at ${seed}`);
    const line = gameLine({ run: s.run, index: seed - s.first, game, players: spec.players, engine, date, extra: { experiment: { pairing: spec.pairing } } });
    store.add(line);
    stats.games++;
    stats.plies += game.plies;
    const key = line.result === 'no-moves' ? 'noMoves' : line.result;
    stats[key]++;
    const b = (stats.byPairing[spec.pairing] ||= { games: 0, r: 0, w: 0, draw: 0, noMoves: 0, limit: 0, plies: 0 });
    b.games++;
    b[key]++;
    b.plies += game.plies;
    if (line.result === 'no-moves') stuck.push({ id: line.id, seed, pairing: spec.pairing, plies: game.plies, stuck: game.stuck });
  }
  const saved = store.close();
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(saved.file)).digest('hex');
  const meta = {
    file: path.basename(s.file),
    run: s.run,
    seeds: [s.first, s.last],
    engine,
    command,
    settings,
    started: new Date(t0).toISOString(),
    finished: new Date().toISOString(),
    seconds: Math.round((Date.now() - t0) / 1000),
    threads,
    host: { cpus: os.cpus().length, node: process.version },
    bytes: saved.bytes,
    sha256,
    stats,
  };
  // order matters for resuming: the shard file first, its meta last (a shard counts as done only with both)
  fs.renameSync(saved.file, s.file);
  if (stuck.length) fs.appendFileSync(path.join(out, 'no-moves.jsonl'), stuck.map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(partialDir, 'meta.tmp'), JSON.stringify(meta, null, 1) + '\n');
  fs.renameSync(path.join(partialDir, 'meta.tmp'), s.meta);
  return meta;
}

log(`engine ${engine}; ${shards.length} shards of ${shardSize}; seeds ${seed0}-${seed0 + total - 1}; ${threads} threads; out ${out}`);
const timer = push
  ? setInterval(() => {
      if (pendingGames > 0 && Date.now() - lastPush >= pushMinutes * 60000) commitAndPush('timer');
    }, 60000)
  : null;
let stopReason = 'all shards done';
for (const s of shards) {
  // a meta without its shard (or the reverse) cannot happen by the write order above, except by hand: redo it
  if (fs.existsSync(s.file) !== fs.existsSync(s.meta)) {
    log(`${s.run}: incomplete pair on disk, redoing`);
    fs.rmSync(s.file, { force: true });
    fs.rmSync(s.meta, { force: true });
  }
  if (done(s)) continue;
  if (storedBytes() >= maxBytes) {
    stopReason = `size limit ${maxBytes / 1e6} MB reached`;
    break;
  }
  const meta = await playShard(s);
  writeManifest();
  pendingGames += meta.stats.games;
  const st = meta.stats;
  log(`${s.run}: ${st.games} games in ${meta.seconds} s (${(st.games / meta.seconds * 60).toFixed(1)}/min), ${meta.bytes} bytes; ` +
    `r ${st.r} w ${st.w} draw ${st.draw} no-moves ${st.noMoves} limit ${st.limit}, avg ${(st.plies / st.games).toFixed(1)} plies`);
  if (pendingGames >= pushGames || Date.now() - lastPush >= pushMinutes * 60000) commitAndPush(`${pendingGames} new games`);
}
if (timer) clearInterval(timer);
writeManifest();
commitAndPush('final');
log(`finished: ${stopReason}; ${shards.filter(done).length}/${shards.length} shards complete`);
