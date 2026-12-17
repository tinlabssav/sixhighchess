// Computer opponent (milestone 8): the bot (src/bot.js), its session (src/bot-session.js), the saved opponent choice
// and the Web Worker inside the built page. Fast checks only; the slow ones are `npm run bot:ladder` and
// `npm run bot:check`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { newGame, parsePosition, legalMoves, applyMove, isLegal, KING_HEIGHT } from '../src/engine.js';
import { chooseMove, moveBudget, botLevel, createRng, createTable, evaluate, EVAL_WEIGHTS, evalWeights, defaultWeights, CLASSIC_WEIGHTS, MARATHON_WEIGHTS, WEIGHT_SETS, BOT_LEVELS, BOT_LEVEL_IDS, BUDGET } from '../src/bot.js';
import { searchRoot } from '../src/engine.js';
import { BotSession } from '../src/bot-session.js';
import { readStoredSettings, writeStoredSettings, opponentSettings } from '../src/storage.js';
import { recordName, gameRecordOfSession, exportGameText, parseGameText } from '../src/game-record.js';

/** A clock that moves forward by 1 ms whenever it is read: searches stop at the same point on every run. */
const fakeNow = () => {
  let t = 0;
  return () => t++;
};

/** Moves of the side to move that build a King with its own colour on top. */
const winningMoves = (s) => legalMoves(s).filter((m) => {
  const n = applyMove(s, m);
  return n.result && n.result.winner === s.turn;
});

/** Random positions from random play (both modes), none of them finished. */
function randomPositions(count, seed, config = {}) {
  const rand = createRng(seed);
  const out = [];
  let s = newGame(config);
  while (out.length < count) {
    if (s.result || s.plies > 90) s = newGame({ ...config, mode: rand() < 0.5 ? 'basic' : 'sixth' });
    const moves = legalMoves(s);
    s = applyMove(s, moves[Math.floor(rand() * moves.length)]);
    if (!s.result && s.plies > 6 && rand() < 0.3) out.push(s);
  }
  return out;
}

test('level settings: four levels in order, Hard about 3 s, unknown ids give Medium', () => {
  assert.deepEqual(BOT_LEVEL_IDS, ['beginner', 'easy', 'medium', 'hard']);
  for (let i = 1; i < BOT_LEVEL_IDS.length; i++) {
    const a = BOT_LEVELS[BOT_LEVEL_IDS[i - 1]];
    const b = BOT_LEVELS[BOT_LEVEL_IDS[i]];
    assert.ok(b.maxDepth > a.maxDepth || b.timeMs > a.timeMs, `${BOT_LEVEL_IDS[i]} searches more than ${BOT_LEVEL_IDS[i - 1]}`);
    assert.ok(b.noise <= a.noise && b.blunder <= a.blunder, `${BOT_LEVEL_IDS[i]} is less random`);
  }
  assert.ok(BOT_LEVELS.hard.timeMs >= 2000 && BOT_LEVELS.hard.timeMs <= 3000);
  assert.equal(botLevel('nonsense'), BOT_LEVELS.medium);
  assert.equal(botLevel('beginner'), BOT_LEVELS.beginner);
  // the saved settings accept exactly these ids
  for (const id of BOT_LEVEL_IDS) assert.equal(opponentSettings({ botLevel: id }).botLevel, id);
  assert.equal(opponentSettings({ botLevel: 'grandmaster' }).botLevel, 'easy');
});

test('time budget: the level time untimed; in timed games a safe share of the clock that is left', () => {
  for (const id of BOT_LEVEL_IDS) assert.equal(moveBudget(BOT_LEVELS[id], null), BOT_LEVELS[id].timeMs);
  const hard = BOT_LEVELS.hard;
  assert.equal(moveBudget(hard, { remainingMs: 300000, incMs: 5000 }), hard.timeMs); // plenty of time: the level's own
  assert.equal(moveBudget(hard, { remainingMs: 10000, incMs: 0 }), 10000 / BUDGET.movesToGo);
  for (const remainingMs of [0, 50, 500, 3000, 20000, 60000]) {
    for (const incMs of [0, 1000, 5000, 30000]) {
      const b = moveBudget(hard, { remainingMs, incMs });
      assert.ok(b <= Math.max(BUDGET.minMs, remainingMs * BUDGET.maxShare), `${remainingMs}+${incMs}: ${b}`);
      assert.ok(b >= BUDGET.minMs && b <= hard.timeMs);
    }
  }
});

test('the bot always plays an immediate win (every level, any seed)', () => {
  // Red to move: the rook c3 (white under red) moves both disks onto the 4-high tower on c4 and builds a red King
  const s = parsePosition('-,-,-,-,-/-,-,w,-,-/-,-,wwww,-,-/-,-,wr,-,-/r,-,-,-,- r');
  assert.ok(winningMoves(s).length > 0);
  for (const level of BOT_LEVEL_IDS) {
    for (let seed = 1; seed <= 8; seed++) {
      const r = chooseMove(s, { level, seed, now: fakeNow() });
      const after = applyMove(s, r.move);
      assert.equal(after.result && after.result.winner, 'r', `${level} seed ${seed}`);
    }
  }
  // the same in Marathon when the point wins the game
  const m = parsePosition('-,-,-,-,-/-,-,w,-,-/-,-,wwww,-,-/-,-,wr,-,-/r,-,-,-,- r 9,9 5,5', { mode: 'sixth', winPoints: 6 });
  const r = chooseMove(m, { level: 'beginner', seed: 3, now: fakeNow() });
  assert.equal(applyMove(m, r.move).result.winner, 'r');
});

test('the bot avoids an immediate loss whenever one move can prevent it (random positions, all levels)', () => {
  let checked = 0;
  for (const s of randomPositions(250, 7, { mode: 'basic' })) {
    if (s.config.mode !== 'basic' || winningMoves(s).length) continue;
    const loses = (m) => {
      const next = applyMove(s, m);
      if (next.result) return next.result.winner !== s.turn; // a King with the opponent's colour on top
      return winningMoves(next).length > 0;
    };
    const moves = legalMoves(s);
    const safe = moves.filter((m) => !loses(m));
    if (safe.length === 0 || safe.length === moves.length) continue; // nothing to avoid, or nothing helps
    for (const level of BOT_LEVEL_IDS) {
      const r = chooseMove(s, { level, seed: checked, now: fakeNow(), budgetMs: 15 });
      assert.ok(!loses(r.move), `${level} lets the opponent build a King after ${JSON.stringify(r.move)}`);
    }
    checked++;
  }
  assert.ok(checked >= 10, `only ${checked} positions with a threat to stop`);
});

test('the bot only plays legal moves and the result is repeatable with the same seed', () => {
  for (const s of randomPositions(30, 11)) {
    for (const level of ['beginner', 'easy', 'medium']) {
      const a = chooseMove(s, { level, seed: 5, now: fakeNow(), budgetMs: 30 });
      assert.ok(isLegal(s, a.move), `${level}: ${JSON.stringify(a.move)}`);
      const b = chooseMove(s, { level, seed: 5, now: fakeNow(), budgetMs: 30 });
      assert.deepEqual(b.move, a.move);
    }
  }
  // whole games between levels end properly
  for (const mode of ['basic', 'sixth']) {
    let s = newGame({ mode, size: 4, winPoints: 2 });
    const tables = { r: createTable(), w: createTable() };
    while (!s.result && s.plies < 200) {
      const r = chooseMove(s, { level: s.turn === 'r' ? 'easy' : 'beginner', seed: s.plies, now: fakeNow(), table: tables[s.turn], budgetMs: 20 });
      s = applyMove(s, r.move);
    }
    assert.ok(s.plies > 0);
  }
});

test('the bot answers inside a short time budget (real clock)', () => {
  const now = () => performance.now();
  for (const s of randomPositions(12, 23)) {
    for (const level of ['medium', 'hard']) {
      const t0 = now();
      const r = chooseMove(s, { level, seed: 1, now, budgetMs: 60 });
      const ms = now() - t0;
      assert.ok(isLegal(s, r.move));
      assert.ok(ms < 60 + 80, `${level} took ${ms.toFixed(0)} ms for a 60 ms budget`);
    }
  }
  // a timed game with little time left: the budget, not the level, decides
  const s = randomPositions(1, 29)[0];
  const t0 = now();
  chooseMove(s, { level: 'hard', seed: 1, now, clock: { remainingMs: 1000, incMs: 0 } });
  assert.ok(now() - t0 < 200 + 80);
});

test('evaluation: a King the side to move can build is a win; one the opponent threatens is bad', () => {
  const s = parsePosition('-,-,-,-,-/-,-,w,-,-/-,-,wwww,-,-/-,-,wr,-,-/r,-,-,-,- r');
  assert.ok(evaluate(searchRoot(s)) > 100000);
  const t = parsePosition('-,-,-,-,-/-,-,w,-,-/-,-,wwww,-,-/-,-,wr,-,-/r,-,-,-,- w');
  assert.ok(evaluate(searchRoot(t)) < 0);
});

test('BotSession: only the human moves; the computer moves with submitBot', () => {
  const g = new BotSession({}, { human: 'r', level: 'easy' });
  assert.equal(g.localPlayer, 'r');
  assert.equal(g.vsBot, true);
  assert.equal(g.botToMove, false);
  assert.equal(g.canMove('r'), true);
  assert.equal(g.canMove('w'), false);
  assert.equal(g.submitBot('+a1').ok, false); // not the computer's turn
  assert.equal(g.submit('+c3').ok, true);
  assert.equal(g.botToMove, true);
  assert.equal(g.submit('+a1').code, 'NOT_YOUR_TURN'); // the human cannot move for the computer
  assert.equal(g.submitBot('+a1').ok, true);
  assert.equal(g.canRedo, false);
  // the computer moves first when the human plays the second colour
  const h = new BotSession({ firstPlayer: 'r' }, { human: 'w', level: 'hard' });
  assert.equal(h.botToMove, true);
  assert.equal(h.canUndo, false);
  // a level that does not exist falls back to Medium
  assert.equal(new BotSession({}, { human: 'r', level: 'x' }).level, 'medium');
});

test('take-back with the computer removes the human move together with the reply', () => {
  const g = new BotSession({}, { human: 'r', level: 'easy' });
  g.submit('+c3');
  g.submitBot('+a1');
  g.submit('+b2');
  g.submitBot('+e5');
  assert.equal(g.moves.length, 4);
  assert.equal(g.undo(), true);
  assert.deepEqual(g.moves.map((m) => m.notation), ['+c3', '+a1']);
  assert.equal(g.state.turn, 'r');
  // while the computer is still thinking, only the human move goes
  g.submit('+d4');
  assert.equal(g.botToMove, true);
  g.undo();
  assert.deepEqual(g.moves.map((m) => m.notation), ['+c3', '+a1']);
  assert.equal(g.botToMove, false);
  g.undo();
  assert.equal(g.moves.length, 0);
  assert.equal(g.canUndo, false);
  assert.equal(g.undo(), false);
  // the computer moved first: the take-back keeps its first move
  const h = new BotSession({}, { human: 'w', level: 'easy' });
  h.submitBot('+c3');
  h.submit('+a1');
  h.submitBot('+b2');
  h.undo();
  assert.deepEqual(h.moves.map((m) => m.notation), ['+c3']);
  assert.equal(h.botToMove, false);
  // after a resignation the take-back also brings the game back
  const r = new BotSession({}, { human: 'r', level: 'easy' });
  r.submit('+c3');
  r.submitBot('+a1');
  r.resign('r');
  assert.ok(r.state.result);
  r.undo();
  assert.equal(r.state.result, null);
  assert.equal(r.moves.length, 0);
});

test('take-back with the computer in a timed game puts both clocks back', () => {
  let now = 0;
  const g = new BotSession({}, { human: 'r', level: 'easy', clock: { baseMs: 60000, incMs: 2000 }, now: () => now });
  g.submit('+c3');
  now += 1000;
  g.submitBot('+a1');
  now += 5000;
  g.submit('+b2'); // red's clock runs from here on: both have moved
  const before = { r: g.timeLeft('r'), w: g.timeLeft('w') };
  now += 3000;
  g.submitBot('+e5');
  now += 4000;
  g.submit('+d4');
  now += 1500;
  g.undo(); // the computer had not answered +d4 yet: only +d4 goes
  assert.deepEqual(g.moves.map((m) => m.notation), ['+c3', '+a1', '+b2', '+e5']);
  g.undo();
  assert.deepEqual(g.moves.map((m) => m.notation), ['+c3', '+a1']);
  assert.equal(g.state.turn, 'r');
  assert.ok(g.timeLeft('w') >= before.w);
});

test('saved settings remember the last opponent choice', () => {
  const data = new Map();
  const storage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
  assert.deepEqual(opponentSettings(readStoredSettings(storage)), { opponent: 'person', botLevel: 'easy', botColor: 'random' });
  writeStoredSettings(storage, { mode: 'sixth', opponent: 'computer', botLevel: 'hard', botColor: 'w' });
  assert.deepEqual(opponentSettings(readStoredSettings(storage)), { opponent: 'computer', botLevel: 'hard', botColor: 'w' });
  writeStoredSettings(storage, { opponent: 'robot', botLevel: 7, botColor: 'blue' });
  assert.deepEqual(opponentSettings(readStoredSettings(storage)), { opponent: 'person', botLevel: 'easy', botColor: 'random' });
});

test('the exported game records the computer as "Computer (Level)" and reads back', () => {
  assert.equal(recordName('Computer (Medium)'), 'Computer (Medium)');
  assert.equal(recordName('Számítógép (Közepes)'), 'Számítógép (Közepes)');
  assert.equal(recordName('Компьютер (Сложный)'), 'Компьютер (Сложный)');
  assert.equal(recordName('admin (Hard)'), null); // each part follows the name rule
  assert.equal(recordName('Computer (<b>)'), null);
  assert.equal(recordName('Anna'), 'Anna');
  const g = new BotSession({}, { human: 'w', level: 'medium' });
  g.submitBot('+c3');
  g.submit('+a1');
  const text = exportGameText(gameRecordOfSession(g, { names: { r: 'Computer (Medium)', w: null }, date: '2026-12-11' }));
  assert.match(text, /^Red: Computer \(Medium\)$/m);
  assert.match(text, /^White: -$/m);
  const back = parseGameText(text);
  assert.equal(back.ok, true);
  assert.deepEqual(back.record.names, { r: 'Computer (Medium)', w: null });
});

test('the built page runs as the Web Worker: it answers a move request without a document', async () => {
  const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  // the game's script is the last inline script (milestone 9 added a small font loader in <head>)
  const m = /<script>((?:(?!<script>)[\s\S])*?)<\/script>\s*<\/body>/.exec(html);
  assert.ok(m, 'no inline script');
  assert.ok(m[1].includes('const BOT_WORKER_SOURCE = '), 'the page passes its own code to the worker');
  const answers = [];
  const self = { postMessage: (msg) => answers.push(msg) };
  self.self = self;
  const ctx = vm.createContext({ self, performance, console, setTimeout, clearTimeout, Map, Math, JSON, Intl, URL });
  vm.runInContext(m[1], ctx);
  assert.equal(typeof self.onmessage, 'function', 'bot-worker.js installs its message handler');
  const state = applyMove(newGame({ mode: 'basic' }), '+c3');
  self.onmessage({ data: { type: 'think', id: 7, state: JSON.parse(JSON.stringify(state)), level: 'beginner', clock: null, seed: 1, newGame: true } });
  assert.equal(answers.length, 1);
  assert.equal(answers[0].type, 'move');
  assert.equal(answers[0].id, 7);
  assert.ok(isLegal(state, answers[0].move));
  assert.ok(KING_HEIGHT === 6);
});

// ---------------------------------------------------------------------------------------------
// Configurable evaluation weights (bot experiments)
// ---------------------------------------------------------------------------------------------

test('the old weights give exactly the moves, scores and search sizes recorded before they became configurable', () => {
  // test/fixtures/bot-default-moves.json was made with the bot as it was before EVAL_WEIGHTS existed: fixed depth 3 or
  // 4, no clock, so it does not depend on the machine. Those weights were today's defaults with reserve +6 (changed to
  // -2 after the experiments in BOT.md); everything else in the search is unchanged.
  const OLD = { reserve: 6 };
  assert.deepEqual(Object.keys(EVAL_WEIGHTS).filter((k) => String(EVAL_WEIGHTS[k]) !== String(evalWeights(OLD, { base: 'shared-2026-12' })[k])), ['reserve']);
  const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/bot-default-moves.json', import.meta.url), 'utf8'));
  assert.ok(golden.length >= 30);
  for (const g of golden) {
    const s = parsePosition(g.position, { mode: g.mode, winPoints: 6 });
    const level = { maxDepth: g.depth, timeMs: 1e9, noise: 15, blunder: 0 };
    for (const weights of [evalWeights(OLD, { base: 'shared-2026-12' }), { ...EVAL_WEIGHTS, ...OLD }, WEIGHT_SETS['reserve6-2026-12']]) {
      const res = chooseMove(s, { level, budgetMs: 1e12, now: () => 0, seed: g.seed, weights });
      assert.deepEqual(res.move, g.move, g.position);
      assert.equal(res.score, g.score, g.position);
      assert.equal(res.nodes, g.nodes, g.position);
    }
    assert.equal(evaluate(searchRoot(s), 0, evalWeights(OLD, { base: 'shared-2026-12' })), g.eval, g.position);
  }
});

test('chooseMove uses the Classic defaults when no weights are given (Classic position)', () => {
  const s = parsePosition('w,-,r,-,-/-,rr,-,w,-/-,-,ww,-,r/-,-,-,-,-/r,-,-,w,- r 11,11 0,0', { mode: 'basic' });
  const level = { maxDepth: 3, timeMs: 1e9, noise: 15, blunder: 0 };
  const run = (weights) => chooseMove(s, { level, budgetMs: 1e12, now: () => 0, seed: 5, weights });
  assert.deepEqual(run(undefined), run(CLASSIC_WEIGHTS));
  assert.deepEqual(run(evalWeights({})), run(CLASSIC_WEIGHTS));
});

test('evalWeights: changes one weight, refuses unknown names; the scarcity term only counts disks below its threshold', () => {
  assert.throws(() => evalWeights({ reserv: 0 }), /Unknown evaluation weight/);
  assert.equal(evalWeights({ reserve: 0 }).mobility, CLASSIC_WEIGHTS.mobility);
  // red to move, 3 disks in hand against white's 9 (Classic, quiet position)
  const s = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/-,-,-,-,- r 3,9 0,0', { mode: 'basic' });
  const node = searchRoot(s);
  const base = evaluate(node, 0, evalWeights({ reserve: 0 }));
  assert.equal(evaluate(node, 0) - base, CLASSIC_WEIGHTS.reserve * (3 - 9));
  assert.equal(evaluate(node, 0, evalWeights({ reserve: 0, reserveLow: 10, reserveLowAt: 5 })) - base, -10 * (5 - 3));
  assert.equal(evaluate(node, 0, evalWeights({ reserve: 0, reserveLow: 10, reserveLowAt: 2 })) - base, 0);
});

test('Classic and Marathon have their own default sets; old defaults keep a name', () => {
  assert.equal(defaultWeights('basic'), CLASSIC_WEIGHTS);
  assert.equal(defaultWeights('sixth'), MARATHON_WEIGHTS);
  // Marathon is not part of the Classic calibration: its defaults stay the shared set from before it
  assert.deepEqual(MARATHON_WEIGHTS, WEIGHT_SETS['shared-2026-12']);
  assert.deepEqual(WEIGHT_SETS['shared-2026-12'], EVAL_WEIGHTS);
  assert.equal(WEIGHT_SETS['reserve6-2026-12'].reserve, 6);
  for (const set of [CLASSIC_WEIGHTS, MARATHON_WEIGHTS, ...Object.values(WEIGHT_SETS)]) {
    assert.deepEqual(Object.keys(set).sort(), Object.keys(EVAL_WEIGHTS).sort());
  }
  assert.equal(evalWeights({}, { mode: 'sixth' }).mobility, MARATHON_WEIGHTS.mobility);
  assert.equal(evalWeights({ mobility: 7 }, { base: 'reserve6-2026-12' }).reserve, 6);
  assert.throws(() => evalWeights({}, { base: 'nope' }), /Unknown weight set/);
  // without options.weights, each mode searches with its own defaults
  for (const mode of ['basic', 'sixth']) {
    const s = parsePosition('w,-,r,-,-/-,rr,-,w,-/-,-,ww,-,r/-,-,-,-,-/r,-,-,w,- r 11,11 0,0', { mode });
    const level = { maxDepth: 3, timeMs: 1e9, noise: 15, blunder: 0 };
    const run = (weights) => chooseMove(s, { level, budgetMs: 1e12, now: () => 0, seed: 5, weights });
    assert.deepEqual(run(undefined), run(defaultWeights(mode)));
    assert.equal(evaluate(searchRoot(s), 0), evaluate(searchRoot(s), 0, defaultWeights(mode)));
  }
});

test('temperature (experiments only): off by default, repeatable with a seed, varied across seeds, never a forced loss', () => {
  const s = parsePosition('w,-,r,-,-/-,rr,-,w,-/-,-,ww,-,r/-,-,-,-,-/r,-,-,w,- r 11,11 0,0', { mode: 'basic' });
  const level = { maxDepth: 2, timeMs: 1e9, noise: 0, blunder: 0 };
  const run = (seed, temperature) => chooseMove(s, { level, budgetMs: 1e12, now: () => 0, seed, temperature });
  assert.deepEqual(run(3, 0), run(3, undefined));
  assert.deepEqual(run(3, 40), run(3, 40));
  const picks = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const r = run(seed, 40);
    picks.add(r.code);
    assert.ok(r.score > -900000, 'never a move that loses by force');
  }
  assert.ok(picks.size >= 3, `${picks.size} different moves`);
  // a tiny temperature plays the best move
  for (let seed = 1; seed <= 5; seed++) assert.equal(run(seed, 0.001).code, run(seed, 0).code);
});
