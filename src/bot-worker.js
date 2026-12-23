import { chooseMove, createTable } from './bot.js';
import { puzzleRefutation } from './puzzles.js';
import { AnalysisJob, AnalysisMemory } from './analysis-engine.js';
import { AnalysisReviewJob } from './analysis-review.js';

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
 * Messages in:  {type: 'analyse', id, posKey, state, lines, timeMs, ttMax, proofNodes, proofTableMax}  (replaces any analysis)
 *               {type: 'analysisStop', free}  (free: also drop the table and the proofs, when the analysis board is left)
 *               {type: 'analysisPause'} | {type: 'analysisResume'}  (the page's tab was hidden / shown again)
 * Message out:  {type: 'analysis', id, data}  (AnalysisJob.snapshot(): at each new depth, a proof, the end, and
 *               about every 0.4 s for the speed), never after a stop.
 *
 * The game review (ANALYSIS.md, "Game review") runs here too, one position after the other, in the same slices; it
 * replaces any analysis (the page does not start one while the review runs) and shares the analysis table:
 * Messages in:  {type: 'review', id, states, proofNodes, ttMax, positionMs}  |  {type: 'reviewStop'}
 *               (analysisPause / analysisResume pause it as well)
 * Messages out: {type: 'reviewPosition', id, i, total, pos}  (src/analysis-review.js analysisReviewPosition, in order)
 *               {type: 'reviewDone', id, ms}  (ms: searching time in all)  |  {type: 'reviewError', id, message}
 */
let table = createTable();

const ANALYSIS_SLICE_MS = 50;
const ANALYSIS_REPORT_MS = 400;
let analysisMemory = null; // the search's table and the proofs, kept while the analysis board is open
let analysisJob = null; // {id, job, paused, timer, lastReport}
let reviewJob = null; // {id, job, paused, timer, post}

function analysisStart(msg, post) {
  analysisStop(false);
  reviewStop();
  if (!analysisMemory) analysisMemory = new AnalysisMemory();
  const job = new AnalysisJob(msg.state, {
    lines: msg.lines,
    timeMs: msg.timeMs,
    ttMax: msg.ttMax,
    proofNodes: msg.proofNodes,
    proofTableMax: msg.proofTableMax,
    memory: analysisMemory,
    id: msg.id,
    posKey: msg.posKey,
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
  if (free) analysisMemory = null;
}

function reviewStart(msg, post) {
  analysisStop(false);
  reviewStop();
  if (!analysisMemory) analysisMemory = new AnalysisMemory();
  analysisMemory.table = new Map(); // a fresh table: the same game always gives the same marks (it is kept afterwards)
  const job = new AnalysisReviewJob(msg.states, { proofNodes: msg.proofNodes, ttMax: msg.ttMax, positionMs: msg.positionMs, table: analysisMemory.table });
  reviewJob = { id: msg.id, job, paused: false, timer: 0, post };
  reviewSchedule();
}

function reviewSchedule() {
  const r = reviewJob;
  if (!r || r.paused || r.timer) return;
  r.timer = setTimeout(() => reviewSlice(r), 0);
}

function reviewSlice(r) {
  r.timer = 0;
  if (reviewJob !== r || r.paused) return;
  let done;
  try {
    done = r.job.run(() => performance.now(), ANALYSIS_SLICE_MS);
  } catch (e) {
    r.post({ type: 'reviewError', id: r.id, message: String((e && e.message) || e) });
    reviewJob = null;
    return;
  }
  for (const d of done) r.post({ type: 'reviewPosition', id: r.id, i: d.i, total: r.job.total, pos: d.pos });
  if (r.job.done) {
    r.post({ type: 'reviewDone', id: r.id, ms: Math.round(r.job.elapsed) });
    reviewJob = null;
    return;
  }
  reviewSchedule();
}

function reviewStop() {
  if (reviewJob && reviewJob.timer) clearTimeout(reviewJob.timer);
  reviewJob = null;
}

/** Messages of the analysis board; true if `msg` was one of them. Answers go through `post`. */
export function handleAnalysis(msg, post) {
  if (!msg) return false;
  if (msg.type === 'analyse') analysisStart(msg, post);
  else if (msg.type === 'analysisStop') {
    analysisStop(Boolean(msg.free));
    if (msg.free) reviewStop();
  } else if (msg.type === 'review') reviewStart(msg, post);
  else if (msg.type === 'reviewStop') reviewStop();
  else if (msg.type === 'analysisPause') {
    if (analysisJob) analysisJob.paused = true;
    if (reviewJob) reviewJob.paused = true;
  } else if (msg.type === 'analysisResume') {
    if (analysisJob) {
      analysisJob.paused = false;
      analysisSchedule();
    }
    if (reviewJob) {
      reviewJob.paused = false;
      reviewSchedule();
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
