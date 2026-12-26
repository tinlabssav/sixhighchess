// The full audit of every puzzle in the served set (PUZZLES.md, "Audit"): each one is checked by every current rule
// (verifyPuzzleRule and verifyBeginnerPuzzle in scripts/puzzles-verify.mjs), and what passed is written down in
// puzzles/verified.json, so npm run puzzles:verify can tell at once whether a served puzzle was checked by the rules of
// today. Resumable: every result is appended to <out>/audit.jsonl.gz, and a restart goes on with what is missing.
//
//   git worktree add ../audit-data data/puzzle-audit-1
//   npm run puzzles:audit -- --out ../audit-data/audit --threads 4 --push      (runs or goes on)
//   npm run puzzles:audit -- --out ../audit-data/audit --report                (only the numbers: docs/puzzles/audit.json)
//   npm run puzzles:audit -- --out ../audit-data/audit --apply                 (withdraws what failed, writes
//                                                          puzzles/verified.json; then npm run daily:schedule -- --replace-withdrawn)
//
// --pass shared: for the Defend puzzles that passed, asks src/solver.js (the page's solver, real rules and history) too:
//   no forced King within 5 opponent moves after the saving move. Another program than the one that proved rule B.
// --pass deep: information only, never a reason to withdraw: is there a forced King in DEEP_KINGS = 7?
// A result counts only for the same puzzle data and the same rules (puzzleHash, auditRules): otherwise it is made again.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from './game-store.mjs';
import { pushOut } from './puzzles-mine-shards.mjs';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';
import { verifyPuzzleRule, verifyBeginnerPuzzle, BEGINNER_FILE } from './puzzles-verify.mjs';
import { replayCheck, judgeCheck } from './puzzle-judge.mjs';
import { defendProof, defendLinePositions, WIN_CAP_DEFEND } from './puzzle-defend-rules.mjs';
import { withdrawPuzzles } from './puzzles-withdraw.mjs';
import { VERIFIED_FILE, auditRules, puzzleHash, verifiedText } from './puzzle-verified.mjs';
import { Solver, SolverError } from '../src/solver.js';
import { puzzleState, PUZZLE_BANDS, PUZZLE_EXPERT } from '../src/puzzles.js';
import { rushPool } from '../src/rush.js';

export const DEEP_KINGS = 7;
const SHARED_KINGS = 5;

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** The newest result of the main pass per puzzle: a puzzle checked again counts with its last check. */
export const newestMain = (results) => new Map(results.filter((r) => r.pass === 'main').map((r) => [r.id, r]));

/** The results written so far. A cut-off end (a stopped container) is dropped and the file is written again without it. */
export function readResults(file) {
  if (!fs.existsSync(file)) return [];
  const buf = fs.readFileSync(file);
  let text;
  let damaged = false;
  try {
    text = zlib.gunzipSync(buf).toString('utf8');
  } catch {
    damaged = true;
    text = zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
  }
  const lines = text.split('\n');
  if (lines.pop() !== '') damaged = true;
  if (damaged) fs.writeFileSync(file, zlib.gzipSync(lines.map((l) => l + '\n').join('')));
  return lines.map((l) => JSON.parse(l));
}

/** One puzzle, one pass: a plain result (the line that is written). */
export function auditPuzzle(p, pass, { classicIds = new Set() } = {}) {
  const t = Date.now();
  const out = { id: p.id, pass, type: p.band === 'beginner' ? 'beginner' : p.type, band: p.band, hash: puzzleHash(p), rules: auditRules() };
  if (pass === 'main') {
    let r;
    if (p.band === 'beginner') {
      const step = (rule, why) => (why ? { rule, why } : null);
      r = step('replay', replayCheck(p)) || step('beginner', verifyBeginnerPuzzle(p, new Set(), classicIds)) || step('judge', judgeCheck(p));
    } else {
      const details = {};
      r = verifyPuzzleRule(p, new Set(), { details });
      if (details.defend) {
        const last = details.defend.find((x) => x.king) || details.defend.at(-1); // the step that failed rule B, else the last one
        Object.assign(out, { king: last.king, chance: last.chance, nodes: last.nodes, ...(last.king ? { kingLine: last.line } : {}) });
      }
    }
    Object.assign(out, { ok: !r, ...(r || {}) });
  } else {
    const positions = defendLinePositions(puzzleState(p), p.line); // after each saving move
    const [after] = positions.slice(-1);
    if (pass === 'deep') {
      const d = defendProof(after, { kings: DEEP_KINGS, maxNodes: 1000000000 });
      Object.assign(out, { ok: d.king === 0 && !d.unresolved, king: d.king, unresolved: d.unresolved, nodes: d.nodes });
    } else {
      const s = new Solver({ history: 'strict', maxNodes: 100000000 });
      try {
        const n = Math.min(...positions.map((x) => s.minWin(s.root(x), SHARED_KINGS)));
        Object.assign(out, { ok: n === Infinity, king: n === Infinity ? 0 : n, nodes: s.nodes });
      } catch (e) {
        if (!(e instanceof SolverError)) throw e;
        Object.assign(out, { ok: false, unresolved: e.code, nodes: s.nodes });
      }
    }
  }
  out.ms = Date.now() - t;
  return out;
}

if (!isMainThread && workerData && workerData.audit) {
  const classicIds = new Set(workerData.classicIds);
  parentPort.on('message', (p) => {
    if (p === 'done') process.exit(0);
    parentPort.postMessage(auditPuzzle(p, workerData.pass, { classicIds }));
  });
}

/** The numbers for docs/puzzles/audit.json: per category and band what was checked, what failed and by which rule. */
export function auditReport(results, { classic, beginner, daily }) {
  const all = classic.concat(beginner);
  const byId = newestMain(results);
  const count = (list) => {
    const rs = list.map((p) => byId.get(p.id)).filter(Boolean);
    const failed = {};
    for (const r of rs) if (!r.ok) failed[r.rule] = (failed[r.rule] || 0) + 1;
    const kings = {};
    for (const r of rs) if (r.king) kings[r.king] = (kings[r.king] || 0) + 1;
    const bad = rs.filter((r) => !r.ok).length;
    const cpu = rs.reduce((a, r) => a + r.ms, 0) / 1000;
    return { puzzles: list.length, checked: rs.length, failed: bad, left: rs.length - bad, byRule: failed, ...(Object.keys(kings).length ? { kingIn: kings } : {}), threadSecondsPer1000: rs.length ? Math.round((cpu / rs.length) * 1000) : 0 };
  };
  const days = new Set(Object.values(daily.days));
  const pools = rushPool(classic);
  const extra = (pass) => {
    const rs = results.filter((r) => r.pass === pass);
    const kings = {};
    for (const r of rs) if (r.king) kings[r.king] = (kings[r.king] || 0) + 1;
    return { checked: rs.length, noKing: rs.filter((r) => r.ok).length, kingIn: kings, unresolved: rs.filter((r) => r.unresolved).length, threadSeconds: Math.round(rs.reduce((a, r) => a + r.ms, 0) / 1000), ids: rs.filter((r) => r.king).map((r) => r.id) };
  };
  return {
    rules: auditRules(),
    total: count(all),
    win: count(classic.filter((p) => p.type === 'win')),
    defend: count(classic.filter((p) => p.type === 'defend')),
    beginner: count(beginner),
    perBand: Object.fromEntries(PUZZLE_BANDS.flatMap((b) => (b === PUZZLE_EXPERT ? ['defend'] : ['win', 'defend']).map((t) => [`${b} ${t}`, count(classic.filter((p) => p.band === b && p.type === t))]))),
    daily: count(all.filter((p) => days.has(p.id))),
    rush: Object.fromEntries(Object.entries(pools).map(([b, list]) => [b, count(list)])),
    shared: { question: `src/solver.js: no King within ${SHARED_KINGS} after the saving move, for the puzzles that passed`, ...extra('shared') },
    deep: { question: `information only: a King within ${DEEP_KINGS} after the saving move, for the puzzles that passed`, ...extra('deep') },
    failures: [...byId.values()].filter((r) => !r.ok).map(({ id, type, band, rule, why, king, chance, kingLine }) => ({ id, type, band, rule, ...(king ? { king, line: kingLine.join(' ') } : {}), ...(chance !== undefined ? { chance: Math.round(chance * 1000) / 1000 } : {}), ...(rule === 'B' || rule === 'C' ? {} : { why }) })),
  };
}

/** The reason written into the blocklist. */
export function auditReason(r) {
  if (r.rule === 'B') return `failed rule B: after the saving move the opponent has a forced King in ${r.king} moves (${r.kingLine.join(' ')})`;
  if (r.rule === 'C') return `failed rule C: the opponent's chance after the saving move is ${(r.chance * 100).toFixed(1)} % (cap ${WIN_CAP_DEFEND * 100} %)`;
  return `failed the audit (${r.rule}): ${r.why}`;
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const log = (s) => process.stderr.write(s);
  if (!arg('out')) throw new Error('--out <folder> is required (a folder in a checkout of a data/... branch)');
  const out = path.resolve(arg('out'));
  const file = path.join(out, 'audit.jsonl.gz');
  const pass = arg('pass', 'main');
  if (!['main', 'shared', 'deep'].includes(pass)) throw new Error('--pass main, shared or deep');
  const threads = Number(arg('threads', Math.min(4, os.cpus().length)));
  const push = argv.includes('--push');
  fs.mkdirSync(out, { recursive: true });

  const classicFile = readJson(PUZZLE_FILE);
  const beginnerFile = readJson(BEGINNER_FILE);
  const daily = readJson(path.join(ROOT, 'puzzles', 'daily.json'));
  const all = classicFile.puzzles.concat(beginnerFile.puzzles);
  const wanted = new Map(all.map((p) => [p.id, puzzleHash(p)]));
  const current = (r) => r.rules === auditRules() && wanted.get(r.id) === r.hash;
  const load = () => readResults(file).filter(current);

  if (!argv.includes('--report') && !argv.includes('--apply')) {
    const results = load();
    const done = new Set(results.filter((r) => r.pass === pass).map((r) => r.id));
    const passed = new Set(results.filter((r) => r.pass === 'main' && r.ok).map((r) => r.id));
    const todo = all.filter((p) => !done.has(p.id) && (pass === 'main' || (p.type === 'defend' && passed.has(p.id))));
    // the Defend puzzles first (the slow ones, and where the known faults are)
    todo.sort((a, b) => (a.type === 'defend' ? 0 : 1) - (b.type === 'defend' ? 0 : 1));
    log(`audit, pass ${pass}: ${done.size} done, ${todo.length} to go; rules ${auditRules()}; ${threads} threads\n`);
    const t0 = Date.now();
    let buffer = [];
    let next = 0;
    let n = 0;
    let bad = 0;
    let lastPush = Date.now();
    const flush = () => {
      if (buffer.length) fs.appendFileSync(file, zlib.gzipSync(buffer.join('')));
      buffer = [];
    };
    const stop = () => {
      flush();
      if (push) pushOut(out, 'audit', log, 'Puzzle audit progress');
      process.exit(130);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const timer = setInterval(() => {
      flush();
      if (push && Date.now() - lastPush > 10 * 60000) {
        pushOut(out, 'audit', log, 'Puzzle audit progress');
        lastPush = Date.now();
      }
    }, 15000);
    await new Promise((resolve, reject) => {
      let running = 0;
      for (let t = 0; t < Math.min(threads, todo.length); t++) {
        const w = new Worker(new URL(import.meta.url), { workerData: { audit: true, pass, classicIds: classicFile.puzzles.map((p) => p.id) } });
        running++;
        const feed = () => w.postMessage(next < todo.length ? todo[next++] : 'done');
        w.on('message', (r) => {
          buffer.push(JSON.stringify(r) + '\n');
          if (!r.ok) bad++;
          if (++n % 50 === 0) log(`  ${n}/${todo.length}, ${bad} not passed, ${Math.round((Date.now() - t0) / 1000)} s\n`);
          feed();
        });
        w.on('error', reject);
        w.on('exit', () => --running === 0 && resolve());
        feed();
      }
      if (!todo.length) resolve();
    });
    clearInterval(timer);
    flush();
    log(`pass ${pass} finished: ${n} checked this run, ${bad} not passed, ${Math.round((Date.now() - t0) / 1000)} s\n`);
    if (push) pushOut(out, 'audit', log, 'Puzzle audit progress');
  }

  if (argv.includes('--report') || argv.includes('--apply')) {
    const results = load();
    const report = { date: new Date().toISOString().slice(0, 10), ...auditReport(results, { classic: classicFile.puzzles, beginner: beginnerFile.puzzles, daily }) };
    const { failures, ...short } = report;
    log(`${JSON.stringify(short, null, 1)}\n`);
    if (report.total.checked !== all.length) {
      log(`not finished: ${report.total.checked} of ${all.length} puzzles checked; nothing is written\n`);
      process.exit(1);
    }
    if (report.total.failed || !argv.includes('--apply')) fs.writeFileSync(path.join(ROOT, 'docs', 'puzzles', 'audit.json'), JSON.stringify(report, null, 1) + '\n');
    if (argv.includes('--apply')) {
      const failed = new Map([...newestMain(results).values()].filter((r) => !r.ok).map((r) => [r.id, auditReason(r)]));
      const left = withdrawPuzzles(failed, { classicFile, beginnerFile, blockFile: readJson(BLOCKLIST_FILE), day: report.date });
      fs.writeFileSync(VERIFIED_FILE, verifiedText(left, report.date));
      log(`--apply: ${failed.size} puzzles withdrawn (puzzles/blocklist.json), ${left.length} left and recorded in puzzles/verified.json\n` +
        'next: npm run daily:schedule -- --replace-withdrawn, node build.mjs, npm run puzzles:verify\n');
    }
  }
}
