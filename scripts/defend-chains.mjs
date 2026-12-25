// Study 1 of docs/puzzles/defend-chains.md: how far does the line of every shipped Defend puzzle go on as a chain of
// unique defences? Reads puzzles/classic.json (blocklisted ids left out) and changes nothing in it. Resumable: one JSON
// line per puzzle is appended to <out>/puzzles.jsonl.gz, and puzzles already there are skipped. Not part of npm test.
//
//   npm run puzzles:chains -- --out <dir> [--threads 4]
//
// Every position of a chain of two or more gets the official check (rules A and B), see scripts/defend-chains-lib.mjs.
// The tables are made by npm run puzzles:chains:report.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { puzzleState } from '../src/puzzles.js';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';
import { ChainFinder } from './defend-chains-lib.mjs';

/** The lines of a file of appended gzip members (a cut-off end is ignored). */
export function readChainLines(file) {
  if (!fs.existsSync(file)) return [];
  const text = zlib.gunzipSync(fs.readFileSync(file), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** The record of one puzzle. `study` null: not a Defend position under this study's rules (never expected). */
export function chainOfPuzzle(p, finder) {
  finder.reset();
  finder.fast.clear();
  const study = finder.study(puzzleState(p));
  return { id: p.id, band: p.band, side: p.side, source: p.source, config: p.config, moves: p.moves, ...study, save: p.line[0], agrees: Boolean(study && study.save === p.line[0] && study.m === p.m) };
}

if (!isMainThread && workerData === 'chains-puzzles') {
  const finder = new ChainFinder({ officialFrom: 2 });
  parentPort.on('message', (p) => {
    if (p === 'done') process.exit(0);
    const t = Date.now();
    parentPort.postMessage({ ...chainOfPuzzle(p, finder), ms: Date.now() - t });
  });
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : dflt);
  if (!arg('out')) throw new Error('--out <dir> is required (a checkout of the data branch)');
  const file = path.join(path.resolve(arg('out')), 'puzzles.jsonl.gz');
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const blocked = new Set(JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8')).ids);
  const all = JSON.parse(fs.readFileSync(PUZZLE_FILE, 'utf8')).puzzles.filter((p) => p.type === 'defend' && !blocked.has(p.id));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const known = readChainLines(file);
  fs.writeFileSync(file, known.length ? zlib.gzipSync(known.map((l) => JSON.stringify(l) + '\n').join('')) : '');
  const have = new Set(known.map((l) => l.id));
  const todo = all.filter((p) => !have.has(p.id));
  process.stderr.write(`${all.length} Defend puzzles, ${have.size} already done\n`);
  const t0 = Date.now();
  let next = 0;
  let finished = 0;
  await new Promise((resolve) => {
    let running = threads;
    for (let t = 0; t < threads; t++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'chains-puzzles' });
      const feed = () => worker.postMessage(next < todo.length ? todo[next++] : 'done');
      worker.on('message', (r) => {
        fs.appendFileSync(file, zlib.gzipSync(JSON.stringify(r) + '\n'));
        if (++finished % 50 === 0) process.stderr.write(`  ${finished}/${todo.length}, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      worker.on('error', (e) => process.stderr.write(`worker error: ${e.stack || e}\n`));
      worker.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
  process.stderr.write(`done: ${finished} puzzles in ${Math.round((Date.now() - t0) / 1000)} s, ${file}\n`);
}
