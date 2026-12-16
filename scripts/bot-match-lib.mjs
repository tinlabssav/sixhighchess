// Shared by the bot experiment scripts (bot-scan.mjs, bot-selfplay.mjs): a virtual clock, random openings, one
// candidate-against-defaults game, and the statistics. See BOT.md.
import { newGame, applyMove, legalMoves, serializePosition } from '../src/engine.js';
import { chooseMove, createTable, createRng, evalWeights, BOT_LEVELS } from '../src/bot.js';

export const POSITIONS_PER_MS = 500; // measured on an idle machine (src/bot.js at depth 4, Node 22)
export const MAX_PLIES = 400; // a game this long is stopped and counted as a draw (reported separately)

/**
 * True when the side to move has no legal move but the engine has not ended the game. README says this cannot happen,
 * but bot games found such positions (see BOT.md). The engine has no rule for it, so the experiment scripts stop the
 * game there, score it as a draw and report it separately; the rule itself is the game author's question.
 */
export const isStuck = (s) => !s.result && legalMoves(s).length === 0;

/** A clock for chooseMove that advances by 1024 positions' worth each time the search reads it. */
export function virtualClock() {
  let calls = 0;
  return () => (calls++ * 1024) / POSITIONS_PER_MS;
}

/** The position after `plies` random legal moves (seeded), or null if the game ended on the way. */
export function randomOpening(mode, plies, seed) {
  const rand = createRng(seed * 7919 + 13);
  let s = newGame({ mode, winPoints: 6 });
  for (let i = 0; i < plies; i++) {
    const moves = legalMoves(s);
    s = applyMove(s, moves[Math.floor(rand() * moves.length)]);
    if (s.result) return null;
  }
  return s;
}

/**
 * One game: candidate weights against the baseline (the defaults unless `baseline` is given; the candidate's changes
 * apply on top of the baseline). Returns {score} from the candidate's side (1, 0.5, 0), the
 * reason and the length.
 */
export function playMatchGame({ weights, baseline = {}, mode, candidateRed, opening, seed, level, nodes }) {
  let s = randomOpening(mode, opening, seed);
  let o = 0;
  while (!s) s = randomOpening(mode, opening, seed + 100000 * ++o); // rare: the random opening ended the game
  const cand = candidateRed ? 'r' : 'w';
  const lvl = { ...BOT_LEVELS[level], timeMs: nodes / POSITIONS_PER_MS };
  const w = { [cand]: evalWeights({ ...baseline, ...weights }), [cand === 'r' ? 'w' : 'r']: evalWeights(baseline) };
  const tables = { r: createTable(), w: createTable() };
  while (!s.result && s.plies < MAX_PLIES) {
    if (isStuck(s)) return { score: 0.5, reason: 'no-moves', plies: s.plies, stuck: { position: serializePosition(s), turn: s.turn } };
    const res = chooseMove(s, { level: lvl, seed: seed * 1000 + s.plies, table: tables[s.turn], now: virtualClock(), weights: w[s.turn] });
    s = applyMove(s, res.move);
  }
  const winner = s.result ? s.result.winner : null;
  return { score: winner === null || winner === undefined ? 0.5 : winner === cand ? 1 : 0, reason: s.result ? s.result.reason : 'limit', plies: s.plies };
}

/**
 * Score share with a 95 % error bar (normal approximation). Give the scores of whole pairs (the mean of the two games
 * of one opening): the two games of a pair are not independent, so the spread is measured between pairs.
 */
export function scoreStats(scores) {
  const n = scores.length;
  const mean = scores.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? scores.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return { n, mean, err: 1.96 * Math.sqrt(variance / n) };
}

/** Elo difference for a score share (clamped near 0 and 1). */
export const elo = (p) => {
  const q = Math.min(0.999, Math.max(0.001, p));
  return -400 * Math.log10(1 / q - 1);
};
