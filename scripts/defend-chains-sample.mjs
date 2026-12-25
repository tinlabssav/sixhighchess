// Study 2 of docs/puzzles/defend-chains.md: how common are Defend positions, and chains of them, in stored self-play
// games? Every position of every sampled game is looked at. Resumable, for long cloud runs; the output belongs on a data
// branch, never on main. Not part of npm test.
//
//   npm run puzzles:chains:sample -- --dirs <folder>,<folder> --out <dir>/sample --games 20000 --threads 4 [--push]
//
// Input: the folders of stored games (DATA.md, "Large runs"; `git archive` of the branch data/selfplay-cloud-1). One game
// from each folder in turn, and within a folder one from each file in turn, so a run stopped early is an even sample.
// Output: <out>/<folder>/<shard>.mined.jsonl.gz, gzip members appended about once a minute (read with readMembers of
// scripts/puzzles-mined.mjs). One line per Defend position found (ChainFinder.study: scripts/defend-chains-lib.mjs), then
// one {"game", "stats", "ms"} line per game. A game counts as done only when its line is there; the same command goes on
// where the last run stopped.
//
// Options: --games N (in all, the ones already done included), --minutes M, --threads T, --control K (one position in K
// gets the official check whatever its chain length; default 20), --push (commit and push the output, every
// --push-minutes P, default 20).
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { readStore, storedStates, engineVersion } from './game-store.mjs';
import { parseGameText } from '../src/game-record.js';
import { puzzleSymmetryKey } from '../src/puzzles.js';
import { readMembers } from './puzzles-mined.mjs';
import { pushOut } from './puzzles-mine-shards.mjs';
import { ChainFinder } from './defend-chains-lib.mjs';

const shortHash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

/** Every Defend position of one stored game: {found: [record], stats}. */
export function chainsOfGame(line, finder, { control = 20 } = {}) {
  finder.reset();
  finder.fast.clear();
  const states = storedStates(line);
  const { record } = parseGameText(line.record);
  const found = [];
  let scanned = 0;
  // from the end of the game to its start: later positions fill the solver's table for the earlier ones
  for (let i = states.length - 1; i >= 0; i--) {
    if (states[i].result) continue;
    scanned++;
    if (!finder.defend(states[i])) continue;
    const source = `${line.id}@${i}`;
    const r = finder.study(states[i], { control: control > 0 && parseInt(shortHash(source).slice(0, 6), 16) % control === 0 });
    found.push({
      source,
      side: states[i].turn,
      key: shortHash(puzzleSymmetryKey(states[i])),
      played: record.moves[i] === r.save,
      ...r,
      ...(r.best > 1 ? { config: { size: record.config.size, firstPlayer: record.config.firstPlayer, drawOnThreefold: record.config.drawOnThreefold }, moves: record.moves.slice(0, i).join(' ') } : {}),
    });
  }
  return { found, stats: { scanned, ...finder.stats } };
}

if (!isMainThread && workerData === 'chains-sample') {
  const finder = new ChainFinder();
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    const t = Date.now();
    const res = chainsOfGame(JSON.parse(job.line), finder, job.options);
    parentPort.postMessage({ id: job.id, shard: job.shard, ...res, ms: Date.now() - t });
  });
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : dflt);
  const log = (s) => process.stderr.write(s);
  const dirs = String(arg('dirs', '')).split(',').filter(Boolean).map((d) => path.resolve(d));
  if (!dirs.length || !arg('out')) throw new Error('--dirs <folder>,<folder> and --out <dir> are required');
  const out = path.resolve(arg('out'));
  const target = Number(arg('games', 20000));
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const deadline = Date.now() + Number(arg('minutes', Infinity)) * 60000;
  const options = { control: Number(arg('control', 20)) };
  const push = argv.includes('--push');
  const pushEvery = Number(arg('push-minutes', 20)) * 60000;

  const shards = [];
  for (const dir of dirs) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl.gz')).sort()) {
      const file = path.join(out, path.basename(dir), f.replace('.jsonl.gz', '.mined.jsonl.gz'));
      // a run killed while writing leaves a cut-off last member: nothing may be appended after it, so rewrite the good part
      const good = readMembers(file);
      const done = new Set(good.filter((l) => l.game).map((l) => l.game));
      if (good.length) {
        let whole = true;
        try {
          zlib.gunzipSync(fs.readFileSync(file));
        } catch {
          whole = false;
        }
        if (!whole) fs.writeFileSync(file, zlib.gzipSync(good.map((l) => JSON.stringify(l) + '\n').join('')));
      }
      shards.push({ dir, src: path.join(dir, f), file, done, turn: 0, games: null, buffer: [] });
    }
  }
  let done = shards.reduce((a, s) => a + s.done.size, 0);
  let started = done;
  fs.mkdirSync(out, { recursive: true });
  log(`${shards.length} files, ${done} games already done, going to ${target}; ${threads} threads; engine ${engineVersion().slice(0, 12)}\n`);

  // one game from each folder in turn, one file after another within it
  const order = dirs.map((dir) => ({ list: shards.filter((s) => s.dir === dir), turn: 0 }));
  let turn = 0;
  const nextJob = () => {
    for (let tries = 0; tries < order.length; tries++) {
      const fo = order[turn++ % order.length];
      for (let t = 0; t < fo.list.length; t++) {
        const sh = fo.list[fo.turn++ % fo.list.length];
        if (!sh.games) sh.games = readStore(sh.src).filter((g) => g.mode === 'basic' && !sh.done.has(g.id));
        const g = sh.games[sh.turn++];
        if (g) return { id: g.id, shard: shards.indexOf(sh), line: JSON.stringify(g), options };
      }
    }
    return null;
  };
  const flush = () => {
    for (const sh of shards) {
      if (!sh.buffer.length) continue;
      fs.mkdirSync(path.dirname(sh.file), { recursive: true });
      fs.appendFileSync(sh.file, zlib.gzipSync(sh.buffer.join('')));
      sh.buffer = [];
    }
  };
  const t0 = Date.now();
  const before = done;
  let lastFlush = t0;
  let lastPush = t0;
  const lengths = {};
  const finish = (code) => {
    flush();
    log(`${done} games done (${done - before} in this run, ${Math.round((Date.now() - t0) / 1000)} s)\n`);
    if (push) pushOut(out, `chains sample, ${done} games`, log);
    process.exit(code);
  };
  process.once('SIGINT', () => finish(130));
  process.once('SIGTERM', () => finish(130));
  await new Promise((resolve) => {
    let running = threads;
    for (let t = 0; t < threads; t++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'chains-sample' });
      const feed = () => {
        const job = started < target && Date.now() < deadline ? nextJob() : null;
        if (job) started++;
        worker.postMessage(job || 'done');
      };
      worker.on('message', ({ id, shard, found, stats, ms }) => {
        const sh = shards[shard];
        for (const r of found) {
          sh.buffer.push(JSON.stringify(r) + '\n');
          lengths[r.best] = (lengths[r.best] || 0) + 1;
        }
        sh.buffer.push(JSON.stringify({ game: id, stats, ms }) + '\n');
        done++;
        if (Date.now() - lastFlush > 60000) {
          flush();
          lastFlush = Date.now();
        }
        if ((done - before) % 100 === 0) log(`  ${done} games, ${((done - before) / ((Date.now() - t0) / 1000)).toFixed(2)}/s, best chain lengths in this run ${JSON.stringify(lengths)}\n`);
        if (push && Date.now() - lastPush > pushEvery) {
          lastPush = Date.now();
          flush();
          pushOut(out, `chains sample, ${done} games`, log);
        }
        feed();
      });
      worker.on('error', (e) => log(`worker error: ${e.stack || e}\n`));
      worker.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  finish(0);
}
