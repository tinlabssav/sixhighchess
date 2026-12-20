// Re-checks every Defend puzzle of puzzles/classic.json against the curation rules B and C
// (scripts/puzzle-defend-rules.mjs; PUZZLES.md, "Defend puzzles: does the saving move really hold?"). Rule A
// (uniqueness) is checked by npm run puzzles:verify. Not part of npm test.
//
//   node scripts/puzzles-defend-curate.mjs --threads 4            (report only: docs/puzzles/defend-rules.json)
//   node scripts/puzzles-defend-curate.mjs --threads 4 --apply    (also blocklist the failures and take them out of
//                                                                   puzzles/classic.json; their ids stay recorded)
//
// Results are cached in data/puzzles/defend-rules.json (per puzzle id and rules version), so a second run is quick.
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './game-store.mjs';
import { PUZZLE_BANDS } from '../src/puzzles.js';
import { defendCacheEntry, defendVerdict, WIN_CAP_DEFEND, DEFEND_HOLD_DEPTH, DEFEND_EVAL_DEPTH, DEFEND_SEARCH_NODES, DEFEND_RULES_VERSION } from './puzzle-defend-rules.mjs';
import { PUZZLE_FILE, BLOCKLIST_FILE, DEFEND_CACHE_FILE } from './puzzles-build.mjs';
/** The caps the report counts survivors for (the chosen one is WIN_CAP_DEFEND). */
export const DEFEND_REPORT_CAPS = [0.6, 0.65, 0.7];


/** Runs the rules on `puzzles` (those not cached) on `threads` worker threads; fills `cache`. */
export async function runDefendChecks(puzzles, cache, threads, log = () => {}) {
  const todo = puzzles.filter((p) => !cache[p.id] || cache[p.id].v !== DEFEND_RULES_VERSION);
  if (!todo.length) return;
  const t0 = Date.now();
  let next = 0;
  let done = 0;
  await new Promise((resolve) => {
    let running = 0;
    for (let t = 0; t < Math.max(1, Math.min(threads, todo.length)); t++) {
      const w = new Worker(new URL('./puzzles-defend-curate.mjs', import.meta.url), { workerData: { defendCheck: true } });
      running++;
      const feed = () => w.postMessage(next < todo.length ? todo[next++] : 'done');
      w.on('message', ({ id, entry }) => {
        cache[id] = entry;
        if (++done % 50 === 0) log(`  defend rules: ${done}/${todo.length}, ${Math.round((Date.now() - t0) / 1000)} s\n`);
        feed();
      });
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
}

if (!isMainThread && workerData && workerData.defendCheck) {
  parentPort.on('message', (p) => {
    if (p === 'done') process.exit(0);
    parentPort.postMessage({ id: p.id, entry: defendCacheEntry(p) });
  });
}

const reasonText = (v) =>
  v.rule === 'B' ? `failed rule B: the search to depth ${DEFEND_HOLD_DEPTH} finds a King for the opponent in ${v.king} moves after the saving move`
    : v.rule === 'C' ? `failed rule C: the opponent's chance after the saving move is ${(v.chance * 100).toFixed(1)} % (cap ${WIN_CAP_DEFEND * 100} %)`
      : `unresolved: the search did not finish depth ${DEFEND_HOLD_DEPTH} within ${DEFEND_SEARCH_NODES} positions`;

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const threads = Number(arg('threads', Math.max(1, Math.min(4, os.cpus().length))));
  const apply = argv.includes('--apply');
  const log = (s) => process.stderr.write(s);
  const file = JSON.parse(fs.readFileSync(PUZZLE_FILE, 'utf8'));
  const cache = fs.existsSync(DEFEND_CACHE_FILE) ? JSON.parse(fs.readFileSync(DEFEND_CACHE_FILE, 'utf8')) : {};
  const blockFile = fs.existsSync(BLOCKLIST_FILE) ? JSON.parse(fs.readFileSync(BLOCKLIST_FILE, 'utf8')) : { ids: [] };
  // the puzzles already taken out by an earlier --apply are still reported (their ids are in the blocklist)
  const defend = file.puzzles.filter((p) => p.type === 'defend').concat(blockFile.defendRemoved || []);
  log(`${defend.length} Defend puzzles; rules version ${DEFEND_RULES_VERSION}: depth ${DEFEND_HOLD_DEPTH} (B), depth ${DEFEND_EVAL_DEPTH} estimate at most ${WIN_CAP_DEFEND * 100} % (C), ${DEFEND_SEARCH_NODES} positions per search\n`);
  const t0 = Date.now();
  await runDefendChecks(defend, cache, threads, log);
  fs.writeFileSync(DEFEND_CACHE_FILE, JSON.stringify(cache));
  const wall = (Date.now() - t0) / 1000;

  const verdicts = new Map(defend.map((p) => [p.id, defendVerdict(cache[p.id].results)]));
  const failed = defend.filter((p) => verdicts.get(p.id));
  const byRule = { B: 0, C: 0, unresolved: 0 };
  for (const p of failed) byRule[verdicts.get(p.id).rule]++;
  const perBand = {};
  for (const band of PUZZLE_BANDS) {
    const here = defend.filter((p) => p.band === band);
    const atCap = {};
    for (const cap of DEFEND_REPORT_CAPS) atCap[`${Math.round(cap * 100)}%`] = here.filter((p) => !defendVerdict(cache[p.id].results, cap)).length;
    const rules = { B: 0, C: 0, unresolved: 0 };
    for (const p of here) if (verdicts.get(p.id)) rules[verdicts.get(p.id).rule]++;
    perBand[band] = { before: here.length, failed: rules, kept: here.length - here.filter((p) => verdicts.get(p.id)).length, keptAtCap: atCap };
  }
  const atCap = {};
  for (const cap of DEFEND_REPORT_CAPS) atCap[`${Math.round(cap * 100)}%`] = defend.filter((p) => !defendVerdict(cache[p.id].results, cap)).length;
  const ms = defend.map((p) => cache[p.id].ms).sort((a, b) => a - b);
  const nodes = defend.map((p) => Math.max(...cache[p.id].results.map((r) => r.nodes))).sort((a, b) => a - b);
  const report = {
    date: new Date().toISOString().slice(0, 10),
    rules: { version: DEFEND_RULES_VERSION, holdDepth: DEFEND_HOLD_DEPTH, evalDepth: DEFEND_EVAL_DEPTH, cap: WIN_CAP_DEFEND, searchNodes: DEFEND_SEARCH_NODES },
    defend: defend.length,
    failed: byRule,
    kept: defend.length - failed.length,
    keptAtCap: atCap,
    perBand,
    time: { wallSeconds: Math.round(wall), threads, medianMs: ms[ms.length >> 1], slowestMs: ms[ms.length - 1], medianNodes: nodes[nodes.length >> 1], mostNodes: nodes[nodes.length - 1] },
    failures: failed.map((p) => ({ id: p.id, band: p.band, m: p.m, rule: verdicts.get(p.id).rule, king: verdicts.get(p.id).king, chance: cache[p.id].results.at(-1).chance })),
  };
  fs.mkdirSync(path.join(ROOT, 'docs', 'puzzles'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'puzzles', 'defend-rules.json'), JSON.stringify(report, null, 1) + '\n');
  log(`${JSON.stringify({ failed: byRule, kept: report.kept, keptAtCap: atCap, perBand: Object.fromEntries(Object.entries(perBand).map(([b, x]) => [b, x.kept])), time: report.time })}\nreport: docs/puzzles/defend-rules.json\n`);

  if (apply) {
    const removed = file.puzzles.filter((p) => verdicts.get(p.id));
    blockFile.ids = blockFile.ids || [];
    blockFile.reasons = blockFile.reasons || {};
    blockFile.defendRemoved = blockFile.defendRemoved || [];
    for (const p of removed) {
      if (!blockFile.ids.includes(p.id)) blockFile.ids.push(p.id);
      blockFile.reasons[p.id] = reasonText(verdicts.get(p.id));
      blockFile.defendRemoved.push(p);
    }
    fs.writeFileSync(BLOCKLIST_FILE, JSON.stringify(blockFile, null, 1) + '\n');
    file.puzzles = file.puzzles.filter((p) => !verdicts.get(p.id));
    for (const band of PUZZLE_BANDS) file.puzzles.filter((p) => p.band === band).forEach((p, i) => (p.rank = i)); // the order stays, ranks close up
    file.count = file.puzzles.length;
    const { v, solver, mode, built, count, puzzles, ...rest } = file;
    const text = JSON.stringify({ v, solver, mode, built, count, ...rest, puzzles }, null, 0).replace(/\},\{"id"/g, '},\n{"id"') + '\n';
    fs.writeFileSync(PUZZLE_FILE, text);
    log(`--apply: ${removed.length} puzzles blocklisted (puzzles/blocklist.json, with reasons) and taken out of puzzles/classic.json (${file.count} left)\n`);
  }
}
