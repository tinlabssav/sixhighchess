// Slow quality check for the computer opponent (not part of npm test): on several hundred random positions (both
// modes, both board sizes, untimed and timed), every level must return a legal move inside its time budget.
//   npm run bot:check                 (300 positions)
//   npm run bot:check -- --positions 100
import { newGame, legalMoves, applyMove, isLegal } from '../src/engine.js';
import { chooseMove, moveBudget, botLevel, createRng, BOT_LEVEL_IDS } from '../src/bot.js';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const COUNT = Number(arg('positions', 300));
// How much later than its budget an answer may come: the search looks at the clock every 1024 positions, and the
// first two plies (the safety search) are never cut short.
const SLACK_MS = 60;

const rand = createRng(2026);
const positions = [];
while (positions.length < COUNT) {
  const config = { mode: rand() < 0.5 ? 'basic' : 'sixth', size: rand() < 0.8 ? 5 : 4, winPoints: 1 + Math.floor(rand() * 8) };
  let s = newGame(config);
  const stopAt = Math.floor(rand() * 80);
  while (!s.result && s.plies < stopAt) {
    const moves = legalMoves(s);
    s = applyMove(s, moves[Math.floor(rand() * moves.length)]);
  }
  if (!s.result) positions.push(s);
}

const clocks = [null, { remainingMs: 600000, incMs: 5000 }, { remainingMs: 20000, incMs: 0 }, { remainingMs: 2500, incMs: 1000 }, { remainingMs: 300, incMs: 0 }];
const now = () => performance.now();
const rows = [];
let failures = 0;
for (const level of BOT_LEVEL_IDS) {
  // Hard thinks up to its full time: fewer positions for it, so the check ends in a few minutes
  const list = level === 'hard' ? positions.slice(0, Math.max(20, Math.floor(COUNT / 6))) : positions;
  let worstOver = -Infinity;
  let maxMs = 0;
  let depthSum = 0;
  list.forEach((s, i) => {
    const clock = clocks[i % clocks.length];
    const budget = moveBudget(botLevel(level), clock);
    const t0 = now();
    const r = chooseMove(s, { level, clock, seed: i, now });
    const ms = now() - t0;
    depthSum += r.depth;
    maxMs = Math.max(maxMs, ms);
    worstOver = Math.max(worstOver, ms - budget);
    if (!isLegal(s, r.move)) {
      failures++;
      console.log(`ILLEGAL ${level} position ${i}: ${JSON.stringify(r.move)}`);
    }
    if (ms > budget + SLACK_MS) {
      failures++;
      console.log(`SLOW ${level} position ${i}: ${ms.toFixed(0)} ms for a budget of ${budget.toFixed(0)} ms`);
    }
  });
  rows.push({ level, positions: list.length, 'avg depth': (depthSum / list.length).toFixed(1), 'longest ms': maxMs.toFixed(0), 'most over budget ms': worstOver.toFixed(0) });
}
console.table(rows);
console.log(failures ? `${failures} problems` : `all moves legal and inside the budget (+${SLACK_MS} ms)`);
process.exit(failures ? 1 : 0);
