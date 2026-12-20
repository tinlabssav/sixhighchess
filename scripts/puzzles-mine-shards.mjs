// Resumable puzzle miner for the large self-play runs (Classic), which live on a data branch, not on main (DATA.md,
// "Large runs"). The proof work per game is the same as npm run puzzles:mine (mineGame in scripts/puzzles-mine.mjs);
// this script adds what a long cloud run needs:
//  - shards: the stored games are read from one or more folders of `*.jsonl.gz` files (each a shard), and mined in turn
//    one game from each shard after another, so a run stopped early still covers every folder evenly;
//  - progress per shard: `<out>/<folder>/<shard>.mined.jsonl.gz`, a series of gzip members appended as the run goes on.
//    Each member holds the candidates of some games followed by one `{"game": id, "stats": {...}}` line per game. A
//    game counts as done only when its line is there, so a stopped run loses at most its last unwritten batch, and a
//    restart with the same --out continues where it stopped (a cut-off last member is ignored);
//  - optional pushing: with --push, every --push-minutes the output folder is committed and pushed (it must be inside a
//    git checkout of a data branch, never main);
//  - a funnel report (--report): games, positions looked at, and what happened to them, per folder and in all.
//
//   node scripts/puzzles-mine-shards.mjs --dirs <folder>,<folder> --out <dir> --threads 3 --window 16 --nodes 100000
//   node scripts/puzzles-mine-shards.mjs --out <dir> --report
//
// Options: --minutes M (stop after M minutes), --games N (at most N more games), --threads T, --window W (positions
// before the end of each game), --skip S (leave out the last S of them: a second pass), --nodes K (solver budget per question; the check with history gets twice that),
// --push (commit and push the output folder), --push-minutes P (default 20), --label TEXT (commit messages).
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { readStore, engineVersion } from './game-store.mjs';
import { mineGame } from './puzzles-mine.mjs';

/** The complete lines of a file of appended gzip members (a cut-off last member is skipped). */
export function readMembers(file) {
  if (!fs.existsSync(file)) return [];
  const buf = fs.readFileSync(file);
  let text;
  try {
    text = zlib.gunzipSync(buf).toString('utf8');
  } catch {
    text = zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
  }
  const lines = text.split('\n');
  lines.pop(); // the part after the last newline: empty, or a cut-off line
  const out = [];
  for (const l of lines) {
    try {
      out.push(JSON.parse(l));
    } catch {
      break; // a damaged member: stop at the last good line
    }
  }
  // only games whose done line was read count; candidates after the last done line belong to an unfinished batch
  let lastDone = -1;
  for (let i = 0; i < out.length; i++) if (out[i].game) lastDone = i;
  return out.slice(0, lastDone + 1);
}

/** Every mined shard file under `out`: [{folder, shard, file}]. */
export function minedFiles(out) {
  const res = [];
  if (!fs.existsSync(out)) return res;
  for (const folder of fs.readdirSync(out).sort()) {
    const dir = path.join(out, folder);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.endsWith('.mined.jsonl.gz')) res.push({ folder, shard: f.slice(0, -'.mined.jsonl.gz'.length), file: path.join(dir, f) });
    }
  }
  return res;
}

/** All candidates and the funnel counts of a mining output folder. */
export function readMined(out) {
  const candidates = [];
  const funnel = {};
  const seenGames = new Set();
  for (const { folder, file } of minedFiles(out)) {
    const f = (funnel[folder] = funnel[folder] || { games: 0, candidates: 0, win: 0, defend: 0 });
    const pending = [];
    for (const l of readMembers(file)) {
      if (l.game) {
        if (seenGames.has(l.game)) {
          pending.length = 0; // a game mined twice (a batch written, then the run restarted before noting it): once
          continue;
        }
        seenGames.add(l.game);
        f.games++;
        for (const [k, v] of Object.entries(l.stats)) f[k] = (f[k] || 0) + v;
        for (const c of pending) {
          candidates.push(c);
          f.candidates++;
        }
        pending.length = 0;
      } else pending.push(l);
    }
  }
  return { candidates, funnel };
}

if (!isMainThread && workerData === 'mine-shards') {
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    const res = mineGame(JSON.parse(job.line), job.options);
    parentPort.postMessage({ id: job.id, shardIndex: job.shardIndex, ...res });
  });
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Commits and pushes the output folder (inside a checkout of a data branch). Retries the push a few times. */
function pushOut(out, label, log) {
  const top = git(out, ['rev-parse', '--show-toplevel']);
  const branch = git(top, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === 'main' || !branch.startsWith('data/')) throw new Error(`refusing to push mining output to ${branch}: use a data/... branch`);
  git(top, ['add', '-A', path.relative(top, out) || '.']);
  if (!git(top, ['status', '--porcelain'])) return;
  git(top, ['commit', '-q', '-m', `Puzzle mining progress (${label}), ${new Date().toISOString().slice(0, 16)}Z`]);
  for (let i = 0, wait = 2000; i < 5; i++, wait *= 2) {
    try {
      git(top, ['push', '-q', 'origin', branch]);
      log(`  pushed to ${branch}\n`);
      return;
    } catch (e) {
      log(`  push failed (${String(e.stderr || e.message).split('\n')[0]}), retrying\n`);
      execFileSync('sleep', [String(wait / 1000)]);
    }
  }
  log('  push failed 5 times; the progress stays committed locally and goes with the next push\n');
}

export function printReport(out, log = (s) => process.stdout.write(s)) {
  const { candidates, funnel } = readMined(out);
  const total = { games: 0 };
  for (const f of Object.values(funnel)) for (const [k, v] of Object.entries(f)) total[k] = (total[k] || 0) + v;
  log(`${JSON.stringify({ ...funnel, total }, null, 1)}\n`);
  const kinds = {};
  for (const c of candidates) {
    const k = c.type === 'win' ? `win n=${c.n}` : `defend m=${c.m}`;
    kinds[k] = (kinds[k] || 0) + 1;
  }
  log(`candidates by kind: ${JSON.stringify(kinds)}\n`);
  return { candidates, funnel, total };
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const log = (s) => process.stderr.write(s);
  const out = path.resolve(arg('out', 'data/puzzles/mine2'));
  if (argv.includes('--report')) {
    printReport(out);
    process.exit(0);
  }
  const dirs = String(arg('dirs', '')).split(',').filter(Boolean).map((d) => path.resolve(d));
  if (!dirs.length) throw new Error('--dirs <folder>,<folder> is required');
  const minutes = Number(arg('minutes', Infinity));
  const maxGames = Number(arg('games', Infinity));
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length - 1))));
  const options = { window: Number(arg('window', 16)), skip: Number(arg('skip', 0)), maxNodes: Number(arg('nodes', 100000)), strictLast: true };
  const push = argv.includes('--push');
  const pushEvery = Number(arg('push-minutes', 20)) * 60000;
  const label = arg('label', 'mine2');

  // shards and what is done already
  const shards = [];
  for (const dir of dirs) {
    const folder = path.basename(dir);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl.gz')).sort()) {
      const shard = f.slice(0, -'.jsonl.gz'.length);
      const file = path.join(out, folder, `${shard}.mined.jsonl.gz`);
      const done = new Set(readMembers(file).filter((l) => l.game).map((l) => l.game));
      shards.push({ folder, shard, src: path.join(dir, f), file, done, games: null, next: 0, buffer: [], doneCount: done.size });
    }
  }
  fs.mkdirSync(out, { recursive: true });
  log(`${shards.length} shards in ${dirs.length} folders; ${shards.reduce((a, s) => a + s.done.size, 0)} games already mined; ` +
    `window ${options.window}, skip ${options.skip}, ${options.maxNodes} positions per question, ${threads} threads; engine ${engineVersion().slice(0, 12)}\n`);

  // games are read shard by shard when first needed (a shard of 1000 games is about 1 MB of text)
  const gamesOf = (sh) => {
    if (!sh.games) sh.games = readStore(sh.src).filter((g) => g.mode === 'basic' && !sh.done.has(g.id));
    return sh.games;
  };
  // one game from each folder in turn, and within a folder one from each shard in turn (a folder may be one big file)
  const folders = [...new Set(shards.map((x) => x.folder))].map((f) => ({ list: shards.filter((x) => x.folder === f), turn: 0 }));
  let turn = 0;
  const fromFolder = (fo) => {
    for (let tries = 0; tries < fo.list.length; tries++) {
      const sh = fo.list[fo.turn++ % fo.list.length];
      if (sh.exhausted) continue;
      const list = gamesOf(sh);
      if (sh.next >= list.length) {
        sh.exhausted = true;
        sh.games = [];
        continue;
      }
      const g = list[sh.next++];
      return { id: g.id, shardIndex: shards.indexOf(sh), line: JSON.stringify(g), options };
    }
    return null;
  };
  const nextJob = () => {
    for (let tries = 0; tries < folders.length; tries++) {
      const job = fromFolder(folders[turn++ % folders.length]);
      if (job) return job;
    }
    return null;
  };
  const flush = (sh) => {
    if (!sh.buffer.length) return;
    fs.mkdirSync(path.dirname(sh.file), { recursive: true });
    fs.appendFileSync(sh.file, zlib.gzipSync(sh.buffer.join('')));
    sh.buffer = [];
  };
  const flushAll = () => shards.forEach(flush);

  const t0 = Date.now();
  const deadline = t0 + minutes * 60000;
  let started = 0;
  let finished = 0;
  let found = 0;
  let lastFlush = Date.now();
  let lastPush = Date.now();
  const stop = (why) => {
    flushAll();
    log(`\n${why}: ${finished} games this run, ${found} candidates; progress written\n`);
    if (push) pushOut(out, label, log);
    process.exit(why === 'finished' ? 0 : 130);
  };
  process.once('SIGINT', () => stop('stopped'));
  process.once('SIGTERM', () => stop('stopped'));
  const sum = {};
  await new Promise((resolve) => {
    let running = 0;
    for (let t = 0; t < threads; t++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'mine-shards' });
      running++;
      const feed = () => {
        const job = started < maxGames && Date.now() < deadline ? nextJob() : null;
        if (job) {
          started++;
          worker.postMessage(job);
        } else worker.postMessage('done');
      };
      worker.on('message', ({ id, shardIndex, candidates, stats }) => {
        const sh = shards[shardIndex];
        for (const c of candidates) sh.buffer.push(JSON.stringify(c) + '\n');
        sh.buffer.push(JSON.stringify({ game: id, stats }) + '\n');
        sh.doneCount++;
        for (const [k, v] of Object.entries(stats)) sum[k] = (sum[k] || 0) + v;
        found += candidates.length;
        finished++;
        if (Date.now() - lastFlush > 60000) {
          flushAll();
          lastFlush = Date.now();
        }
        if (finished % 200 === 0) {
          const rate = finished / ((Date.now() - t0) / 1000);
          log(`  ${finished} games (${rate.toFixed(2)}/s), ${found} candidates, ${JSON.stringify(sum)}\n`);
        }
        if (push && Date.now() - lastPush > pushEvery) {
          flushAll();
          pushOut(out, label, log);
          lastPush = Date.now();
        }
        feed();
      });
      worker.on('error', (e) => {
        log(`worker error: ${e.stack || e}\n`);
      });
      worker.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  stop('finished');
}
