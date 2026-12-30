// How long the analysis board needs with 1, 2 and 3 lines (ANALYSIS.md, "What more lines cost"). Real clock, one thread,
// the page's own code (AnalysisJob, AnalysisCache, AnalysisSmoother, analysisScreen) in the worker's 50 ms slices.
//   node scripts/analysis-lines-time.mjs [--max-ms 6000] [--depth 6] [--runs 1] [--only 2]
// all lines: every line asked for is on the screen, settled; depth: that depth is finished (open positions); end: the
// analysis has stopped by itself (proved positions). The median of the runs.
import fs from 'node:fs';
import { parsePosition, legalMoves, applyMove } from '../src/engine.js';
import { puzzleState } from '../src/puzzles.js';
import { AnalysisJob, AnalysisCache } from '../src/analysis-engine.js';
import { AnalysisSmoother, ANALYSIS_STABLE, analysisScreen } from '../src/analysis-display.js';

const arg = (name, d) => (process.argv.includes(`--${name}`) ? Number(process.argv[process.argv.indexOf(`--${name}`) + 1]) : d);
const MAX = arg('max-ms', 6000);
const DEPTH = arg('depth', 6);
const RUNS = arg('runs', 1);
const ONLY = arg('only', -1); // the number of one position: several can be measured side by side;

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8')).puzzles;
const wins = (n) => read('../puzzles/classic.json').filter((p) => p.type === 'win' && p.n === n);
const pos = (text) => parsePosition(text, { mode: 'basic' });
const POSITIONS = [
  ['quiet (few disks)', pos('-,-,-,-,-/-,r,-,-,-/-,-,w,-,-/-,-,-,r,-/-,w,-,-,- r 14,14 0,0')],
  ['tactical', pos('-,rrw,-,-,rwr/w,-,-,-,-/r,w,-,r,-/-,w,-,-,-/-,-,r,-,w r 10,10 0,0')],
  ['tempo-rich', pos('wrwr,-,-,-,r/wwr,r,-,r,r/-,-,-,-,w/rr,-,w,w,-/-,rww,-,-,- w 6,7 0,0')],
  ['tempo-rich 2', pos('rw,-,-,-,rwr/-,-,-,-,-/w,-,-,-,-/-,-,r,-,wrrw/wr,w,-,-,wrr w 7,8 0,0')],
  ['King in 1', (() => { const p = wins(2)[0]; let s = puzzleState(p); for (const m of p.line.slice(0, 2)) s = applyMove(s, m); return s; })()],
  ['King in 2', puzzleState(wins(2)[0])],
  ['King in 3', puzzleState(wins(3)[0])],
  ['King in 4', wins(4).length ? puzzleState(wins(4)[0]) : null],
  ['lost in 6', puzzleState(read('../test/fixtures/faulty-defend-2026-12.json').find((p) => p.id === '930c8df7f0'))],
].filter((x) => x[1]).filter((x, i) => ONLY < 0 || i === ONLY);

const facts = (state) => {
  const moves = legalMoves(state);
  const kingMoves = moves.map((m) => applyMove(state, m)).filter((s) => s.result && s.result.reason === 'king' && s.result.winner === state.turn).map((s) => s.last.notation);
  return { turn: state.turn, legal: moves.length, kingMoves };
};

function measure(state, lines, waitForProof = false) {
  const f = facts(state);
  const job = new AnalysisJob(state, { lines });
  const cache = new AnalysisCache();
  const smoother = new AnalysisSmoother(ANALYSIS_STABLE.desktop);
  const t0 = performance.now();
  const at = () => Math.round(performance.now() - t0);
  const out = { all: null, depth: null, end: null, proof: null };
  let screen = null;
  while (!job.stopped && at() < MAX && !(out.depth !== null && out.all !== null && !job.proof.result && !waitForProof)) {
    if (!job.run(() => performance.now(), 50)) continue;
    screen = analysisScreen(smoother.update(cache.put('p', { ...job.snapshot(), linesAsked: lines })), { ...f, wanted: lines, running: !job.stopped });
    if (out.proof === null && screen.label) out.proof = at();
    if (out.all === null && screen.lines.length >= Math.min(lines, f.legal)) out.all = at();
    if (out.depth === null && job.search.depth >= DEPTH) out.depth = at();
  }
  if (job.stopped) out.end = at();
  out.screen = screen ? screen.lines.map((l) => `${l.pv[0]} ${l.ev.kind === 'king' ? `${l.ev.side}:K${l.ev.n}` : `${Math.round(100 * l.ev.p)}%`}`).join(', ') : '';
  return out;
}

const median = (xs) => (xs.some((x) => x === null) ? '-' : xs.sort((a, b) => a - b)[xs.length >> 1]);
measure(POSITIONS[0][1], 1); // warm up
console.log(`| position | legal | lines | proof ms | all lines ms | depth ${DEPTH} ms | end ms | on the screen |\n|---|---|---|---|---|---|---|---|`);
for (const [name, state] of POSITIONS)
  for (const lines of [1, 2, 3]) {
    const rs = Array.from({ length: RUNS }, () => measure(state, lines, /King|lost/.test(name)));
    console.log(`| ${name} | ${legalMoves(state).length} | ${lines} | ${['proof', 'all', 'depth', 'end'].map((k) => median(rs.map((r) => r[k]))).join(' | ')} | ${rs[RUNS - 1].screen} |`);
  }
