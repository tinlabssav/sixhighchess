// The CPU time of the server's check of a Puzzle Rush run (server/rush-check.js; PUZZLES.md, "Rush leaderboard").
//   node scripts/rush-check-cost.mjs            (a few seconds; prints CPU ms, one core of this machine)
// "Cold": the first check in a fresh process, with the pool still to be made and nothing optimised yet, as in a Durable
// Object that has just been loaded (each cold number is from a process of its own). "Warm": the median of 40 checks after.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rushModePool } from '../src/rush.js';
import { rushBoardParseFinish, rushBoardSequence } from '../src/rush-board.js';
import { rushCheckRun } from '../server/rush-check.js';

const CASES = [
  { name: '3 minutes, 20 puzzles', mode: 'time', right: 17, puzzles: 20, spent: 8000 },
  { name: 'Survival, 100 puzzles', mode: 'survival', right: 97, puzzles: 100, spent: 9000 },
  { name: 'Survival, the whole pool (3,006)', mode: 'survival', right: Infinity, puzzles: 3006, spent: 3000 },
];
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
const cpu = () => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
const median = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

if (process.argv[2] === '--case') {
  const c = CASES[Number(process.argv[3])];
  const { seed, passed, text } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const puzzles = read('classic.json');
  const warmup = read('beginner.json');
  const check = (pool) => {
    const req = rushBoardParseFinish(JSON.parse(text));
    const res = rushCheckRun({ mode: c.mode, seed, at: 0 }, req.answers, passed, { pool, warmup });
    if (!res.ok) throw new Error(res.code);
    return res;
  };
  let t = cpu();
  rushBoardParseFinish(JSON.parse(text)); // what the Worker itself does, outside the Durable Object
  const parse = cpu() - t;
  t = cpu();
  const pool = rushModePool(c.mode, puzzles);
  rushBoardSequence(c.mode, pool, warmup);
  const made = cpu() - t;
  t = cpu();
  check(pool);
  const cold = cpu() - t;
  const warm = [];
  for (let i = 0; i < 40; i++) {
    t = cpu();
    check(pool);
    warm.push(cpu() - t);
  }
  console.log(JSON.stringify({ parse, made, cold, warm: median(warm) }));
} else {
  const { playRun } = await import('../test/helpers/rush-run.js');
  const puzzles = read('classic.json');
  const warmup = read('beginner.json');
  console.log(`${'run'.padEnd(34)}Worker: parse   object: pool (start)   first check   later checks   (CPU ms; request size)`);
  CASES.forEach((c, i) => {
    const seed = 12345 + i;
    const { answers, ms } = playRun({ mode: c.mode, seed, puzzles, warmup, spent: c.spent, right: (k) => k < c.right });
    if (answers.length !== c.puzzles) throw new Error(`${c.name}: ${answers.length} puzzles`);
    const text = JSON.stringify({ token: 't'.repeat(24), run: '0'.repeat(32), name: 'Guest1234', answers });
    const input = JSON.stringify({ seed, passed: ms + 200, text });
    const runs = Array.from({ length: 5 }, () => JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--case', String(i)], { input, encoding: 'utf8' })));
    const of = (k) => median(runs.map((r) => r[k])).toFixed(1).padStart(8);
    console.log(`${c.name.padEnd(34)}${of('parse')}        ${of('made')}           ${of('cold')}       ${of('warm')}         ${(text.length / 1024).toFixed(1)} KB`);
  });
}
