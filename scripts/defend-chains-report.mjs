// Tables, candidate file and reference check of the Defend chain study (docs/puzzles/defend-chains.md). Not part of
// npm test.
//
//   npm run puzzles:chains:report -- --data <checkout of the data branch> [--threads 4] [--top 50]
//
// Reads <data>/puzzles.jsonl.gz (study 1) and <data>/sample/ (study 2). Picks the longest chains of the sample (one per
// source game and per position up to symmetry), confirms every position of them with the independent reference solver
// (scripts/puzzle-reference.mjs) and the official rule B and C search, and writes:
//   <data>/candidates-top50.json   the chains with their full move lists from the start of the game
//   <data>/checks.json             the cached check results (a stopped run goes on from there)
//   <data>/summary.json            every number of the tables
//   docs/puzzles/defend-chains.md  the text between the two "tables" marks
import { isMain } from './is-main.mjs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newGame, applyMove } from '../src/engine.js';
import { puzzleState } from '../src/puzzles.js';
import { ROOT } from './game-store.mjs';
import { minedFiles, readMembers } from './puzzles-mined.mjs';
import { readChainLines } from './defend-chains.mjs';
import { referenceCheckDefend, ReferenceStuck } from './puzzle-reference.mjs';
import { defendSearch, defendVerdict } from './puzzle-defend-rules.mjs';
import { chainLine, chainThreat } from './defend-chains-lib.mjs';

const BANDS = ['easy', 'medium', 'hard'];
/** The four lengths the study reports, in the order of the tables. */
const KINDS = [
  ['testing', 'unique defence, most testing replies'],
  ['best', 'unique defence, best over all sensible replies'],
  ['testingForcing', 'forcing, most testing replies'],
  ['bestForcing', 'forcing, best over all sensible replies'],
];

/**
 * Checks one chain from the start of its game with code that shares nothing with the finder: every move is legal, every
 * position of the chain is a Defend position with exactly that saving move (reference solver), rule B holds after every
 * saving move and rule C after the last (defendSearch). null if confirmed, else what failed.
 */
export function checkChain({ config, moves, steps }) {
  let s = newGame({ mode: 'basic', ...config });
  for (const m of moves.split(' ').filter(Boolean)) s = applyMove(s, m);
  const results = [];
  try {
    for (const [i, step] of steps.entries()) {
      if (step.reply) s = applyMove(s, step.reply);
      if (chainThreat(s) !== step.threat) return `step ${i + 1}: the King threat is recorded wrongly`;
      const bad = referenceCheckDefend(s, step.move, step.m);
      if (bad) return `step ${i + 1}: ${bad}`;
      s = applyMove(s, step.move);
      results.push(defendSearch(s));
    }
  } catch (e) {
    if (e instanceof ReferenceStuck) return 'a position with no legal move was reached';
    throw e;
  }
  const v = defendVerdict(results);
  return v ? `rule ${v.rule}` : null;
}

if (!isMainThread && workerData === 'chains-check') {
  parentPort.on('message', (c) => {
    if (c === 'done') process.exit(0);
    const t = Date.now();
    parentPort.postMessage({ source: c.source, failed: checkChain(c), ms: Date.now() - t });
  });
}

async function checkAll(list, cache, file, threads) {
  const todo = list.filter((c) => !cache[c.source]);
  const lineOf = new Map(todo.map((c) => [c.source, chainLine(c.steps).join(' ')]));
  let next = 0;
  await new Promise((resolve) => {
    let running = Math.min(threads, todo.length);
    if (!running) resolve();
    for (let t = Math.min(threads, todo.length); t > 0; t--) {
      const w = new Worker(new URL(import.meta.url), { workerData: 'chains-check' });
      const feed = () => w.postMessage(next < todo.length ? todo[next++] : 'done');
      w.on('message', ({ source, failed, ms }) => {
        cache[source] = { line: lineOf.get(source), failed, ms };
        fs.writeFileSync(file, JSON.stringify(cache, null, 1) + '\n');
        process.stderr.write(`  checked ${source}: ${failed || 'confirmed'} (${Math.round(ms / 1000)} s)\n`);
        feed();
      });
      w.on('error', (e) => process.stderr.write(`worker error: ${e.stack || e}\n`));
      w.on('exit', () => --running === 0 && resolve());
      feed();
    }
  });
}

const atLeast = (list, kind, n) => list.filter((r) => r[kind] >= n).length;
/** Exact lengths 1, 2, 3, 4 and 5 or more. */
export function chainHistogram(list, kind) {
  const h = [0, 0, 0, 0, 0];
  for (const r of list) if (r[kind] > 0) h[Math.min(5, r[kind]) - 1]++;
  return h;
}

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const num = (x) => x.toLocaleString('en-US');
const rate = (x) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x === 0 ? '0' : x.toFixed(3));
const showLine = (steps) => steps.map((s) => `${s.reply ? `${s.reply}${s.threat ? '!' : ''} ` : ''}**${s.move}**`).join(' ');

/** How often a chain goes on, step by step, on the line with the most testing replies. */
export function chainShares(list) {
  const out = [];
  for (const r of list) {
    if (r.why === 'B' || r.why === 'unresolved' || (r.why === 'C' && !r.testingSteps)) continue; // rule B fails or was not needed
    const reached = r.testingSteps ? r.testingSteps.filter((s) => s.b !== false).length : 1;
    for (let i = 0; i < reached; i++) {
      const o = (out[i] = out[i] || { positions: 0, goOn: 0, share: 0, allowed: 0, only: 0 });
      o.positions++;
      const [keep, allowed] = (r.share && r.share[i]) || [0, 0];
      if (!keep) continue;
      o.goOn++;
      o.share += keep / allowed;
      o.allowed += allowed;
      if (allowed === 1) o.only++;
    }
  }
  return out.map((o) => ({ ...o, meanShare: o.goOn ? o.share / o.goOn : 0, meanAllowed: o.goOn ? o.allowed / o.goOn : 0 }));
}

if (isMainThread && isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name, dflt) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : dflt);
  if (!arg('data')) throw new Error('--data <checkout of the data branch> is required');
  const data = path.resolve(arg('data'));
  const threads = Number(arg('threads', Math.max(1, Math.min(8, os.cpus().length))));
  const top = Number(arg('top', 50));
  const text = [];

  // ---- study 1
  const puzzles = readChainLines(path.join(data, 'puzzles.jsonl.gz'));
  const s1 = { puzzles: puzzles.length, notConfirmed: puzzles.filter((p) => !p.agrees).map((p) => p.id), refusedB: puzzles.filter((p) => p.why).map((p) => ({ id: p.id, why: p.why })), bands: {} };
  const rows1 = [];
  for (const [kind, name] of KINDS) {
    for (const band of ['all', ...BANDS]) {
      const list = band === 'all' ? puzzles : puzzles.filter((p) => p.band === band);
      const h = chainHistogram(list, kind);
      (s1.bands[band] = s1.bands[band] || { puzzles: list.length })[kind] = h;
      rows1.push([band === 'all' ? `**${name}**` : '', band, ...h.map(num), num(atLeast(list, kind, 2)), num(atLeast(list, kind, 3)), num(atLeast(list, kind, 4))]);
    }
  }
  text.push(`### Study 1: the ${num(puzzles.length)} shipped Defend puzzles`, '', table(['Chain', 'Band', 'L = 1', '2', '3', '4', '5+', 'at least 2', 'at least 3', 'at least 4'], rows1), '');
  const longest = puzzles.slice().sort((a, b) => b.best - a.best || b.bestForcing - a.bestForcing || b.testing - a.testing || (a.id < b.id ? -1 : 1)).slice(0, 10);
  s1.longest = longest.map((p) => ({ id: p.id, band: p.band, best: p.best, bestForcing: p.bestForcing, testing: p.testing, line: chainLine(p.bestSteps || []) }));
  text.push('The 10 longest (saving moves in bold, `!`: the reply makes a King threat):', '', table(['Puzzle', 'Band', 'L', 'L, most testing', 'L, forcing', 'Line'], longest.map((p) => [`\`${p.id}\``, p.band, p.best, p.testing, p.bestForcing, showLine(p.bestSteps || [])])), '');

  // ---- study 2
  const records = [];
  const folders = {};
  let games = 0;
  let ms = 0;
  const stats = {};
  const seen = new Set();
  for (const { folder, file } of minedFiles(path.join(data, 'sample'))) {
    let pending = [];
    for (const l of readMembers(file)) {
      if (!l.game) {
        pending.push(l);
        continue;
      }
      if (!seen.has(l.game)) {
        seen.add(l.game);
        games++;
        folders[folder] = (folders[folder] || 0) + 1;
        ms += l.ms;
        for (const [k, v] of Object.entries(l.stats)) stats[k] = (stats[k] || 0) + v;
        for (const r of pending) records.push(r);
      }
      pending = [];
    }
  }
  const per = (n) => (1000 * n) / games;
  const s2 = { games, folders, stats, threadSecondsPer1000Games: ms / games, defendPositions: records.length, refused: {}, atLeast: {}, histogram: {} };
  for (const r of records) if (!r.best) s2.refused[r.why] = (s2.refused[r.why] || 0) + 1;
  const rows2 = [];
  for (const [kind, name] of [...KINDS, ['strict', 'unique defence, best, strict blunder limit']]) {
    s2.histogram[kind] = chainHistogram(records, kind);
    s2.atLeast[kind] = [1, 2, 3, 4, 5].map((n) => atLeast(records, kind, n));
    rows2.push([name, ...s2.atLeast[kind].map((n) => `${num(n)} (${rate(per(n))})`)]);
  }
  text.push(`### Study 2: ${num(games)} self-play games`, '', `${num(stats.scanned)} game positions, of which **${num(records.length)} are Defend positions by rule A** (${rate(per(records.length))} per 1000 games). ${num(s2.atLeast.best[0])} of them count with rules B and C, on their own or as the start of a chain.`, '', `Computing time: ${num(Math.round(ms / games))} thread-seconds per 1000 games, so ${num(Math.round(ms / games / 4 / 60))} minutes on 4 threads.`, '', 'Number of starting positions (in brackets: per 1000 games). Every position of a chain counts as a start of its own, so a chain of 3 also gives one of 2 and one of 1.', '', table(['Chain', 'L at least 1', '2', '3', '4', '5'], rows2), '');
  s2.duplicates = {};
  const rows3 = [];
  for (const n of [1, 2, 3, 4, 5]) {
    const list = records.filter((r) => r.best >= n);
    const keys = new Set(list.map((r) => r.key));
    const src = new Set(list.map((r) => r.source.split('@')[0]));
    const usedKey = new Set();
    const usedGame = new Set();
    let left = 0;
    for (const r of list.slice().sort((a, b) => b.best - a.best)) {
      const g = r.source.split('@')[0];
      if (usedKey.has(r.key) || usedGame.has(g)) continue;
      usedKey.add(r.key);
      usedGame.add(g);
      left++;
    }
    s2.duplicates[n] = { starts: list.length, differentUpToSymmetry: keys.size, games: src.size, onePerGameAndSymmetry: left };
    rows3.push([`at least ${n}`, num(list.length), num(list.length - keys.size), num(list.length - src.size), num(left), rate(per(left))]);
  }
  text.push('Near duplicates (unique-defence chains, best over all sensible replies):', '', table(['L', 'Starts', 'Mirror images or repeats of another', 'More from the same game', 'Left: one per game, no mirror images', 'Left per 1000 games'], rows3), '');
  s2.shares = chainShares(records);
  text.push('Does the chain go on? On the line with the most testing replies, after each saving move for which rule B holds:', '', table(['After saving move', 'Positions', 'Some sensible reply keeps the chain', 'Sensible replies there (mean)', 'Share of them that keep it (mean)', 'Only one sensible reply'], s2.shares.map((o, i) => [i + 1, num(o.positions), `${num(o.goOn)} (${((100 * o.goOn) / o.positions).toFixed(1)} %)`, o.meanAllowed.toFixed(1), `${(100 * o.meanShare).toFixed(0)} %`, o.goOn ? `${((100 * o.only) / o.goOn).toFixed(0)} %` : '-'])), '');
  const control = records.filter((r) => r.control !== undefined);
  s2.control = { checked: control.length, disagree: control.filter((r) => !r.control).length, refusedLong: records.filter((r) => r.refused).length, cut: records.filter((r) => r.cut).length };

  // ---- the longest chains, checked
  const cacheFile = path.join(data, 'checks.json');
  const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
  const ranked = records.filter((r) => r.best > 1).sort((a, b) => b.best - a.best || b.bestForcing - a.bestForcing || b.testing - a.testing || (a.source < b.source ? -1 : 1));
  // a check counts only for the line it was made for: a new study may have found another line from the same position
  const current = new Map(ranked.map((r) => [r.source, chainLine(r.bestSteps).join(' ')]));
  for (const [source, v] of Object.entries(cache)) if (v.line !== current.get(source)) delete cache[source];
  let chosen;
  for (;;) {
    chosen = [];
    const usedKey = new Set();
    const usedGame = new Set();
    for (const r of ranked) {
      if (chosen.length >= top) break;
      const g = r.source.split('@')[0];
      if (usedKey.has(r.key) || usedGame.has(g) || (cache[r.source] && cache[r.source].failed)) continue;
      usedKey.add(r.key);
      usedGame.add(g);
      chosen.push(r);
    }
    if (chosen.every((r) => cache[r.source])) break;
    await checkAll(chosen.map((r) => ({ source: r.source, config: r.config, moves: r.moves, steps: r.bestSteps })), cache, cacheFile, threads);
  }
  s2.candidates = { chosen: chosen.length, lengths: chainHistogram(chosen, 'best'), checked: Object.keys(cache).length, failed: Object.entries(cache).filter(([, v]) => v.failed).map(([source, v]) => ({ source, why: v.failed })) };
  const candidates = chosen.map((r, i) => ({
    rank: i + 1,
    source: r.source,
    length: r.best,
    forcingLength: r.bestForcing,
    testingLength: r.testing,
    side: r.side,
    config: r.config,
    moves: r.moves, // from the start of the game to the first Defend position
    line: chainLine(r.bestSteps).join(' '), // d1 a1 d2 a2 ...
    fullMoves: [r.moves, ...chainLine(r.bestSteps)].join(' '),
    steps: r.bestSteps,
    symmetryKey: r.key,
    referenceConfirmed: true,
  }));
  for (const c of candidates) puzzleState({ config: c.config, moves: c.fullMoves }); // replays, or throws
  fs.writeFileSync(path.join(data, 'candidates-top50.json'), `{"about": "The longest unique-defence chains of the sample (docs/puzzles/defend-chains.md on main), one per source game", "candidates": [\n${candidates.map((c) => JSON.stringify(c)).join(',\n')}\n]}\n`);
  fs.writeFileSync(path.join(data, 'summary.json'), JSON.stringify({ study1: s1, study2: s2 }, null, 1) + '\n');
  text.push('The 5 longest of the candidate file:', '', table(['Source', 'L', 'L, forcing', 'Line'], chosen.slice(0, 5).map((r) => [`\`${r.source}\``, r.best, r.bestForcing, showLine(r.bestSteps)])), '');

  const doc = path.join(ROOT, 'docs', 'puzzles', 'defend-chains.md');
  const [a, b] = ['<!-- tables: npm run puzzles:chains:report -->', '<!-- end of tables -->'];
  const old = fs.readFileSync(doc, 'utf8');
  if (old.includes(a) && old.includes(b)) fs.writeFileSync(doc, `${old.slice(0, old.indexOf(a) + a.length)}\n${text.join('\n')}${old.slice(old.indexOf(b))}`);
  process.stdout.write(`${text.join('\n')}\n${JSON.stringify({ stats, control: s2.control, candidates: s2.candidates, threadSecondsPer1000Games: s2.threadSecondsPer1000Games, folders })}\n`);
}
