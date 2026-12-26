// The miner of the Expert band (PUZZLES.md, "Expert puzzles"): looks at every position of stored self-play games for a chain
// of 3 or more saving moves. Resumable, for long cloud runs; the output belongs on a data branch, never on main.
//
//   npm run puzzles:expert:mine -- --dirs <folder>,<folder> --out <dir>/expert --threads 4 --push
//     --study <dir>/sample   the study's output (branch data/defend-chains-1): for a game it has scanned, only the chains it
//                            found are judged again by today's rules (rule B is stricter now, so there can be no new ones)
//     --games 30000          at least this many games (the ones already done included)
//     --band 430             then go on until the band could have this many puzzles (expertBandSize: with the limit on
//                            chains of 3), or the games run out
//     --longest-first        the games with the most moves first: a game of 50 plies gives about 7 times as many chains of 4 or
//                            more as one of 30 to 39 (default: one game from each folder in turn, an even sample)
//     --minutes M            stop after M minutes; the same command goes on where the last run stopped
//     --report               only the numbers
//
// Output: <out>/<folder>/<shard>.mined.jsonl.gz, gzip members (scripts/puzzles-mined.mjs reads them): one line per chain, then
// one {"game", "stats", "ms"} line per game. A game counts as done only when its line is there.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readStore, storedStates, engineVersion } from './game-store.mjs';
import { parseGameText } from '../src/game-record.js';
import { minedFiles, readMembers } from './puzzles-mined.mjs';
import { pushOut } from './puzzles-mine-shards.mjs';
import { expertChain, expertRecord, expertLook, expertPerGame, expertBandSize, newExpertFinder, EXPERT_MIN } from './expert-lib.mjs';

/** Every chain of one stored game: {found, stats}. `plies`: only these positions (from the study), else all of them. */
export function expertOfGame(line, finder, plies = null) {
  finder.reset();
  finder.fast.clear();
  const states = storedStates(line);
  const { record } = parseGameText(line.record);
  const { size, firstPlayer, drawOnThreefold } = record.config;
  const found = [];
  const stats = { scanned: 0, looked: 0, defend: 0 };
  // from the end of the game to its start: later positions fill the solver's table for the earlier ones
  for (let i = states.length - 1; i >= 0; i--) {
    if (states[i].result || (plies && !plies.includes(i))) continue;
    stats.scanned++;
    if (!plies && !expertLook(finder.fast, states[i])) continue;
    stats.looked++;
    if (!finder.defend(states[i])) continue;
    stats.defend++;
    const chain = expertChain(finder, states[i]);
    if (!chain) continue;
    found.push({ source: `${line.id}@${i}`, side: states[i].turn, ...expertRecord(chain), played: record.moves[i] === chain.steps[0].move, config: { size, firstPlayer, drawOnThreefold }, moves: record.moves.slice(0, i).join(' ') });
  }
  if (plies) stats.study = 1;
  return { found, stats: { ...stats, official: finder.stats.official, officialRefused: finder.stats.officialRefused } };
}

if (!isMainThread && workerData === 'expert-mine') {
  const finder = newExpertFinder();
  parentPort.on('message', (job) => {
    if (job === 'done') process.exit(0);
    const t = Date.now();
    const res = expertOfGame(JSON.parse(job.line), finder, job.plies);
    parentPort.postMessage({ id: job.id, shard: job.shard, ...res, ms: Date.now() - t });
  });
}

/** Everything mined so far: {games, records, stats, ms}. */
export function readExpert(out) {
  const res = { games: new Set(), records: [], stats: {}, ms: 0 };
  for (const { file } of minedFiles(out)) {
    let pending = [];
    for (const l of readMembers(file)) {
      if (!l.game) {
        pending.push(l);
        continue;
      }
      if (!res.games.has(l.game)) {
        res.games.add(l.game);
        res.records.push(...pending);
        res.ms += l.ms;
        for (const [k, v] of Object.entries(l.stats)) res.stats[k] = (res.stats[k] || 0) + v;
      }
      pending = [];
    }
  }
  return res;
}

/** The chains of the best start of each game, counted by length. */
export function expertLengths(records) {
  const out = {};
  for (const r of expertPerGame(records)) out[r.length] = (out[r.length] || 0) + 1;
  return out;
}

const bandOf = (records) => {
  const best = expertPerGame(records);
  const short = best.filter((r) => r.length === EXPERT_MIN).length;
  return expertBandSize(short, best.length - short);
};

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : dflt);
  const log = (s) => process.stderr.write(s);
  if (!arg('out')) throw new Error('--out <dir> is required (a folder in a checkout of a data/... branch)');
  const out = path.resolve(arg('out'));
  const runsFile = path.join(out, 'runs.jsonl');
  if (argv.includes('--report')) {
    const r = readExpert(out);
    const runs = fs.existsSync(runsFile) ? fs.readFileSync(runsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    console.log(JSON.stringify({ games: r.games.size, threadSeconds: Math.round(r.ms / 1000), wallSeconds: runs.reduce((a, x) => a + x.seconds, 0), runs: runs.length, stats: r.stats, chains: r.records.length, perGame: expertLengths(r.records), band: bandOf(r.records) }, null, 1));
    process.exit(0);
  }
  const dirs = String(arg('dirs', '')).split(',').filter(Boolean).map((d) => path.resolve(d));
  if (!dirs.length) throw new Error('--dirs <folder>,<folder> is required');
  const minGames = Number(arg('games', 30000));
  const band = Number(arg('band', 430));
  const threads = Number(arg('threads', 4));
  const deadline = Date.now() + Number(arg('minutes', Infinity)) * 60000;
  const push = argv.includes('--push');
  const pushEvery = Number(arg('push-minutes', 15)) * 60000;

  const study = new Map();
  if (arg('study')) {
    for (const { file } of minedFiles(path.resolve(arg('study')))) {
      let plies = [];
      for (const l of readMembers(file)) {
        if (l.game) {
          study.set(l.game, plies);
          plies = [];
        } else if ((l.testingSteps || []).length >= EXPERT_MIN) plies.push(Number(l.source.split('@')[1]));
      }
    }
  }

  const before = readExpert(out);
  const records = before.records;
  let done = before.games.size;
  let started = done;
  const shards = [];
  for (const dir of dirs) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl.gz')).sort()) {
      const file = path.join(out, path.basename(dir), f.replace('.jsonl.gz', '.mined.jsonl.gz'));
      // a run killed while writing leaves a cut-off last member: nothing may be appended after it, so rewrite the good part
      if (fs.existsSync(file)) {
        try {
          zlib.gunzipSync(fs.readFileSync(file));
        } catch {
          fs.writeFileSync(file, zlib.gzipSync(readMembers(file).map((l) => JSON.stringify(l) + '\n').join('')));
        }
      }
      shards.push({ dir, src: path.join(dir, f), file, turn: 0, games: null, buffer: [] });
    }
  }
  fs.mkdirSync(out, { recursive: true });
  log(`${shards.length} files, ${done} games done, ${study.size} known from the study; ${threads} threads; engine ${engineVersion().slice(0, 12)}\n`);

  // one game from each folder in turn, and within a folder one from each file in turn, so a run stopped early is an even sample
  const order = dirs.map((dir) => ({ list: shards.filter((s) => s.dir === dir), turn: 0 }));
  let turn = 0;
  let queue = null;
  if (argv.includes('--longest-first')) {
    const plies = (g) => g.plies ?? parseGameText(g.record).record.moves.length;
    queue = [];
    shards.forEach((sh, shard) => {
      for (const g of readStore(sh.src)) if (g.mode === 'basic' && !before.games.has(g.id)) queue.push({ id: g.id, shard, line: JSON.stringify(g), plies: study.get(g.id) || null, n: plies(g) });
    });
    queue.sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
    log(`${queue.length} games to do, ${queue.length ? `${queue[0].n} to ${queue.at(-1).n} plies` : ''}\n`);
  }
  const nextJob = () => {
    if (queue) return queue[turn++] || null;
    for (let tries = 0; tries < order.length; tries++) {
      const fo = order[turn++ % order.length];
      for (let t = 0; t < fo.list.length; t++) {
        const sh = fo.list[fo.turn++ % fo.list.length];
        if (!sh.games) sh.games = readStore(sh.src).filter((g) => g.mode === 'basic' && !before.games.has(g.id));
        const g = sh.games[sh.turn++];
        if (g) return { id: g.id, shard: shards.indexOf(sh), line: JSON.stringify(g), plies: study.get(g.id) || null };
      }
    }
    return null;
  };
  const t0 = Date.now();
  const had = done;
  const flush = () => {
    for (const sh of shards) {
      if (!sh.buffer.length) continue;
      fs.mkdirSync(path.dirname(sh.file), { recursive: true });
      fs.appendFileSync(sh.file, zlib.gzipSync(sh.buffer.join('')));
      sh.buffer = [];
    }
  };
  const seconds = () => Math.round((Date.now() - t0) / 1000);
  const finish = (code) => {
    flush();
    if (done > had) fs.appendFileSync(runsFile, JSON.stringify({ start: new Date(t0).toISOString(), seconds: seconds(), games: done - had, threads }) + '\n');
    log(`${done} games done (${done - had} in this run, ${seconds()} s); lengths ${JSON.stringify(expertLengths(records))}; band ${bandOf(records)}\n`);
    if (push) pushOut(out, `${done} games`, log, 'Expert mining progress');
    process.exit(code);
  };
  process.once('SIGINT', () => finish(130));
  process.once('SIGTERM', () => finish(130));
  let lastFlush = t0;
  let lastPush = t0;
  await new Promise((resolve) => {
    let running = threads;
    for (let t = 0; t < threads; t++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'expert-mine' });
      const feed = () => {
        const job = Date.now() < deadline && (started < minGames || bandOf(records) < band) ? nextJob() : null;
        if (job) started++;
        worker.postMessage(job || 'done');
      };
      worker.on('message', ({ id, shard, found, stats, ms }) => {
        const sh = shards[shard];
        for (const r of found) sh.buffer.push(JSON.stringify(r) + '\n');
        sh.buffer.push(JSON.stringify({ game: id, stats, ms }) + '\n');
        records.push(...found);
        done++;
        if (Date.now() - lastFlush > 60000) {
          flush();
          lastFlush = Date.now();
        }
        if ((done - had) % 500 === 0) log(`  ${done} games${queue ? ` (now ${(queue[Math.min(turn, queue.length) - 1] || {}).n} plies)` : ''}, ${((done - had) / ((Date.now() - t0) / 1000)).toFixed(2)}/s, lengths ${JSON.stringify(expertLengths(records))}, band ${bandOf(records)}\n`);
        if (push && Date.now() - lastPush > pushEvery) {
          lastPush = Date.now();
          flush();
          pushOut(out, `${done} games`, log, 'Expert mining progress');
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
