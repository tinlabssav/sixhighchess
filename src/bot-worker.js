import { chooseMove, createTable } from './bot.js';
import { puzzleRefutation } from './puzzles.js';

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
 */
let table = createTable();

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
    const out = handle(ev.data);
    if (out) self.postMessage(out);
  };
}
