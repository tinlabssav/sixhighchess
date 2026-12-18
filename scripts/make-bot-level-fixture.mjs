// Writes test/fixtures/bot-levels-2026-12.json: what every playing level chooses, with a fixed seed and a clock that
// moves 1 ms per reading (so the result does not depend on the machine). Made once, before the analysis board changed
// src/bot.js; test/analysis-engine.test.js checks that the levels still choose exactly the same.
//   node scripts/make-bot-level-fixture.mjs
import fs from 'node:fs';
import { newGame, applyMove, serializePosition, legalMoves } from '../src/engine.js';
import { chooseMove, createTable, createRng, BOT_LEVEL_IDS } from '../src/bot.js';

export const HARD_MS = 150;
const fakeNow = () => { let t = 0; return () => t++; };
const positions = [];
const rand = createRng(2026);
for (const mode of ['basic', 'sixth']) {
  for (let g = 0; g < 6; g++) {
    let s = newGame({ mode, winPoints: 6 });
    const plies = 6 + Math.floor(rand() * 24);
    for (let i = 0; i < plies && !s.result; i++) {
      const ms = legalMoves(s);
      s = applyMove(s, ms[Math.floor(rand() * ms.length)]);
    }
    if (!s.result && legalMoves(s).length) positions.push({ mode, position: serializePosition(s) });
  }
}
const out = { positions: [], games: [] };
const { parsePosition } = await import('../src/engine.js');
for (const p of positions) {
  for (const level of BOT_LEVEL_IDS) {
    const s = parsePosition(p.position, { mode: p.mode, winPoints: 6 });
    const seed = out.positions.length + 7;
    const budgetMs = level === 'hard' ? HARD_MS : undefined; // Hard's real 2.8 s would make the test slow
    const r = chooseMove(s, { level, seed, now: fakeNow(), budgetMs });
    out.positions.push({ ...p, level, seed, budgetMs: budgetMs ?? null, move: r.move, score: r.score, depth: r.depth, nodes: r.nodes, reason: r.reason });
  }
}
// two whole games (table kept between moves, as in the page): Medium against Hard, Easy against Beginner
for (const [a, b, mode] of [['medium', 'hard', 'basic'], ['easy', 'beginner', 'basic'], ['medium', 'easy', 'sixth']]) {
  let s = newGame({ mode, winPoints: 6 });
  const tables = { r: createTable(), w: createTable() };
  const moves = [];
  for (let k = 0; k < 30 && !s.result; k++) {
    const level = s.turn === 'r' ? a : b;
    const r = chooseMove(s, { level, seed: 1000 + k, now: fakeNow(), table: tables[s.turn], budgetMs: level === 'hard' ? HARD_MS : undefined });
    moves.push(r.move);
    s = applyMove(s, r.move);
  }
  out.games.push({ mode, red: a, white: b, hardMs: HARD_MS, moves });
}
fs.writeFileSync(new URL('../test/fixtures/bot-levels-2026-12.json', import.meta.url), JSON.stringify(out) + '\n');
console.log(`${out.positions.length} positions, ${out.games.length} games`);
