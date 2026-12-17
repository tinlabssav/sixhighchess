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

/**
 * The position after `plies` random legal moves (seeded), or null if the game ended on the way. The state carries the
 * moves played as `history` (notation).
 */
export function randomOpening(mode, plies, seed, winPoints = 6) {
  const rand = createRng(seed * 7919 + 13);
  let s = newGame({ mode, winPoints });
  const history = [];
  for (let i = 0; i < plies; i++) {
    const moves = legalMoves(s);
    s = applyMove(s, moves[Math.floor(rand() * moves.length)]);
    history.push(s.last.notation);
    if (s.result) return null;
  }
  return { ...s, history };
}

/**
 * The level settings of one player. A player is {weights, level?, depth?, nodes?, noise?, temperature?}:
 *  - depth: a fixed search depth (no time budget at all: the same moves whatever the machine does);
 *  - else nodes: a budget in searched positions per move on the virtual clock (default: the level's time);
 *  - noise: root noise (default: the level's), temperature: softmax temperature (default 0, off).
 */
export function playerSearch(p) {
  const base = BOT_LEVELS[p.level || 'medium'];
  const noise = p.noise ?? base.noise;
  if (p.depth) return { level: { maxDepth: p.depth, timeMs: 1e12, noise, blunder: 0 }, budgetMs: 1e12 };
  const nodes = p.nodes ?? base.timeMs * POSITIONS_PER_MS;
  return { level: { ...base, noise, timeMs: nodes / POSITIONS_PER_MS }, budgetMs: undefined };
}

/**
 * One game between two players (see playerSearch), from a random opening of `opening` plies (seeded). Returns
 * {mode, moves (notation, opening included), winner, reason ('king' | 'points' | 'repetition' | 'no-moves' | 'limit'),
 * plies, seed, opening: {plies, seed}, stuck?}. 'no-moves': the side to move had no legal move (see isStuck).
 */
export function playGame({ players, mode, opening, seed, winPoints = 6 }) {
  let openingSeed = seed;
  let s = randomOpening(mode, opening, openingSeed, winPoints);
  let o = 0;
  while (!s) s = randomOpening(mode, opening, (openingSeed = seed + 100000 * ++o), winPoints); // rare: the random opening ended the game
  const moves = s.history;
  const search = { r: playerSearch(players.r), w: playerSearch(players.w) };
  const tables = { r: createTable(), w: createTable() };
  const game = (extra) => ({ mode, winPoints, moves, plies: s.plies, seed, opening: { plies: opening, seed: openingSeed }, ...extra });
  while (!s.result && s.plies < MAX_PLIES) {
    if (isStuck(s)) return game({ winner: null, reason: 'no-moves', stuck: { position: serializePosition(s), turn: s.turn } });
    const p = players[s.turn];
    const { level, budgetMs } = search[s.turn];
    const res = chooseMove(s, { level, budgetMs, seed: seed * 1000 + s.plies, table: tables[s.turn], now: virtualClock(), weights: p.weights, temperature: p.temperature || 0 });
    s = applyMove(s, res.move);
    moves.push(s.last.notation);
  }
  if (!s.result) return game({ winner: null, reason: 'limit' });
  return game({ winner: s.result.winner ?? null, reason: s.result.reason });
}

/**
 * One game: candidate weights against the baseline (the defaults unless `baseline` is given; the candidate's changes
 * apply on top of the baseline). Returns {score} from the candidate's side (1, 0.5, 0), the
 * reason and the length, and the game itself (`game`, see playGame).
 */
export function playMatchGame({ weights, baseline = {}, mode, candidateRed, opening, seed, level, nodes }) {
  const cand = candidateRed ? 'r' : 'w';
  const players = {
    [cand]: { weights: evalWeights({ ...baseline, ...weights }, { mode }), level, nodes },
    [cand === 'r' ? 'w' : 'r']: { weights: evalWeights(baseline, { mode }), level, nodes },
  };
  const game = playGame({ players, mode, opening, seed });
  const score = game.winner === null ? 0.5 : game.winner === cand ? 1 : 0;
  return { score, reason: game.reason, plies: game.plies, ...(game.stuck ? { stuck: game.stuck } : {}), game };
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
