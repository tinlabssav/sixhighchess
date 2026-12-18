import { chooseMove, createTable } from './bot.js';
import { puzzleRefutation } from './puzzles.js';
import { AnalysisJob } from './analysis-engine.js';

/**
 * The computer opponent's Web Worker (milestone 8): it runs the search off the page's main thread, so the page never
 * freezes. In dist/index.html this file, bot.js and engine.js are inlined as one script and started from a Blob URL
 * (build.mjs), so it also works when the page is opened from disk.
 *
 * Messages in:  {type: 'think', id, state, level, clock: null | {remainingMs, incMs}, seed, newGame}
 * Messages out: {type: 'move', id, move, depth, nodes, ms, score, reason}  |  {type: 'error', id, message}
 * The page ignores answers whose id is not the one it waits for (the game was taken back or replaced meanwhile).
 *
 * The Puzzles screen uses the same worker for the opponent's answer to a wrong move (puzzles.js puzzleRefutation):
 * Message in:   {type: 'refute', id, puzzle, played, move}
 * Message out:  {type: 'refutation', id, result, ms}  (result: {kind: 'none'} if the search failed)
 *
 * The analysis board (ANALYSIS.md) runs its engine here too, in time slices, so a stop or a new position is read
 * between two slices (about 50 ms):
 * Messages in:  {type: 'analyse', id, state, lines, timeMs, ttMax, proofNodes, proofTableMax}  (replaces any analysis)
 *               {type: 'analysisStop', free}  (free: also drop the analysis table, when the analysis board is left)
 *               {type: 'analysisPause'} | {type: 'analysisResume'}  (the page's tab was hidden / shown again)
 * Message out:  {type: 'analysis', id, data}  (AnalysisJob.snapshot(): at each new depth, a proof, the end, and
 *               about every 0.4 s for the speed), never after a stop.
 */
let table = createTable();

const ANALYSIS_SLICE_MS = 50;
const ANALYSIS_REPORT_MS = 400;
let analysisTable = null; // the search's table, kept while the analysis board is open (positions repeat when stepping)
let analysisJob = null; // {id, job, paused, timer, lastReport}

function analysisStart(msg, post) {
  analysisStop(false);
  if (!analysisTable || msg.freshTable) analysisTable = new Map();
  const job = new AnalysisJob(msg.state, {
    lines: msg.lines,
    timeMs: msg.timeMs,
    ttMax: msg.ttMax,
    proofNodes: msg.proofNodes,
    proofTableMax: msg.proofTableMax,
    table: analysisTable,
  });
  analysisJob = { id: msg.id, job, paused: false, timer: 0, lastReport: 0, post };
  analysisSchedule();
}

function analysisSchedule() {
  const a = analysisJob;
  if (!a || a.paused || a.timer) return;
  a.timer = setTimeout(() => analysisSlice(a), 0);
}

function analysisSlice(a) {
  a.timer = 0;
  if (analysisJob !== a || a.paused) return;
  const now = () => performance.now();
  let changed;
  try {
    changed = a.job.run(now, ANALYSIS_SLICE_MS);
  } catch (e) {
    a.post({ type: 'analysisError', id: a.id, message: String((e && e.message) || e) });
    analysisJob = null;
    return;
  }
  const t = now();
  if (changed || t - a.lastReport >= ANALYSIS_REPORT_MS) {
    a.lastReport = t;
    a.post({ type: 'analysis', id: a.id, data: a.job.snapshot() });
  }
  if (a.job.stopped) {
    analysisJob = null;
    return;
  }
  analysisSchedule();
}

function analysisStop(free) {
  if (analysisJob && analysisJob.timer) clearTimeout(analysisJob.timer);
  analysisJob = null;
  if (free) analysisTable = null;
}

/** Messages of the analysis board; true if `msg` was one of them. Answers go through `post`. */
export function handleAnalysis(msg, post) {
  if (!msg) return false;
  if (msg.type === 'analyse') analysisStart(msg, post);
  else if (msg.type === 'analysisStop') analysisStop(Boolean(msg.free));
  else if (msg.type === 'analysisPause') {
    if (analysisJob) analysisJob.paused = true;
  } else if (msg.type === 'analysisResume') {
    if (analysisJob) {
      analysisJob.paused = false;
      analysisSchedule();
    }
  } else return false;
  return true;
}

function handle(msg) {
  if (msg && msg.type === 'refute') {
    const t0 = performance.now();
    let result;
    try {
      result = puzzleRefutation(msg.puzzle, msg.played, msg.move);
    } catch (e) {
      result = { kind: 'none' };
    }
    return { type: 'refutation', id: msg.id, result, ms: Math.round(performance.now() - t0) };
  }
  if (!msg || msg.type !== 'think') return null;
  if (msg.newGame) table = createTable();
  try {
    const r = chooseMove(msg.state, {
      level: msg.level,
      clock: msg.clock || null,
      seed: msg.seed,
      table,
      now: () => performance.now(),
    });
    return { type: 'move', id: msg.id, move: r.move, depth: r.depth, nodes: r.nodes, ms: r.ms, score: r.score, reason: r.reason };
  } catch (e) {
    return { type: 'error', id: msg.id, message: String((e && e.message) || e) };
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = (ev) => {
    if (handleAnalysis(ev.data, (m) => self.postMessage(m))) return;
    const out = handle(ev.data);
    if (out) self.postMessage(out);
  };
}
