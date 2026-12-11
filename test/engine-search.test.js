// Differential test: the fast search interface of the engine (searchRoot / searchMoves / searchApply, used by the
// computer opponent) must behave exactly like legalMoves / applyMove, which hold the rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, legalMoves, applyMove, positionKey, parsePosition, reachTargets, legalMovesFrom,
  searchRoot, searchMoves, searchApply, searchMoveObject, searchSeenCount,
} from '../src/engine.js';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const prevKeyOf = (node) => (node.prevCells === null ? null : `${node.prevTurn}:${node.prevCells.join('|')}`);
const brief = (r) => (r ? { winner: r.winner, reason: r.reason } : null);

function sameState(state, node, where) {
  assert.deepEqual(node.cells, state.cells, `${where}: cells`);
  assert.equal(node.turn, state.turn, `${where}: turn`);
  assert.deepEqual(node.reserve, state.reserve, `${where}: reserve`);
  assert.deepEqual(node.score, state.score, `${where}: score`);
  assert.equal(node.key, positionKey(state), `${where}: key`);
  assert.equal(prevKeyOf(node), state.prevKey, `${where}: Ko key`);
  assert.equal(searchSeenCount(node), state.seen[positionKey(state)], `${where}: repetition count`);
  assert.deepEqual(brief(node.result), brief(state.result), `${where}: result`);
}

function sameMoves(state, node, where) {
  const want = legalMoves(state);
  const got = searchMoves(node).map((c) => searchMoveObject(node, c));
  assert.deepEqual(got, want, `${where}: moves`);
  // a root made from the state itself gives the same moves too (Ko and repetition read from the state)
  const root = searchRoot(state);
  assert.deepEqual(searchMoves(root).map((c) => searchMoveObject(root, c)), want, `${where}: moves from root`);
}

/**
 * Plays a random game with both interfaces side by side. `backProb` makes it prefer moves that put disks back
 * where they came from, so Ko refusals and repeated positions come up often.
 */
function playBoth(config, seed, maxPlies, backProb) {
  const rand = rng(seed);
  let state = newGame(config);
  let node = searchRoot(state);
  const stats = { plies: 0, ko: 0, repetition: 0, kings: 0 };
  const history = [];
  for (let ply = 0; ply < maxPlies && !state.result; ply++) {
    const where = `seed ${seed} ply ${ply}`;
    sameMoves(state, node, where);
    const codes = searchMoves(node);
    if (state.prevKey !== null) {
      const all = legalMoves({ ...state, prevKey: null });
      stats.ko += all.length - codes.length;
    }
    let code = codes[Math.floor(rand() * codes.length)];
    // undo the last move (a Ko attempt) or the move two plies ago (towards a repeated position)
    const target = history[history.length - (rand() < 0.3 ? 1 : 2)];
    if (target && target.type === 'move' && rand() < backProb) {
      const back = codes.find((c) => {
        const m = searchMoveObject(node, c);
        return m.type === 'move' && m.from === target.to && m.to === target.from && m.count === target.count;
      });
      if (back !== undefined) code = back;
    }
    const move = searchMoveObject(node, code);
    state = applyMove(state, move);
    node = searchApply(node, code);
    if (state.last.king) stats.kings++;
    sameState(state, node, where);
    if (state.result && state.result.reason === 'repetition') stats.repetition++;
    history.push(move);
    stats.plies++;
  }
  return stats;
}

test('search interface gives the same moves and results as legalMoves/applyMove (many random games)', () => {
  const total = { plies: 0, ko: 0, repetition: 0, kings: 0 };
  const configs = [
    { size: 5, mode: 'basic' },
    { size: 5, mode: 'sixth', winPoints: 6 },
    { size: 4, mode: 'basic' },
    { size: 4, mode: 'sixth', winPoints: 3 },
    { size: 5, mode: 'sixth', winPoints: 2, drawOnThreefold: false, firstPlayer: 'w' },
    { size: 5, mode: 'basic', drawOnThreefold: false },
  ];
  let seed = 1;
  for (let g = 0; g < 240; g++) {
    const config = configs[g % configs.length];
    const s = playBoth(config, seed++, 220, g % 2 ? 0.9 : 0);
    for (const k in total) total[k] += s[k];
  }
  // the games must really have exercised the rules that matter
  assert.ok(total.plies > 15000, `plies ${total.plies}`);
  assert.ok(total.ko > 50, `Ko refusals ${total.ko}`);
  assert.ok(total.repetition > 5, `repetition draws ${total.repetition}`);
  assert.ok(total.kings > 100, `kings ${total.kings}`);
});

test('reachTargets agrees with the engine on every tower of random positions', () => {
  const rand = rng(99);
  let state = newGame({ mode: 'sixth' });
  for (let ply = 0; ply < 3000; ply++) {
    if (state.result) state = newGame({ mode: 'sixth' });
    const { size } = state.config;
    for (let i = 0; i < state.cells.length; i++) {
      if (!state.cells[i]) continue;
      const sq = String.fromCharCode(97 + (i % size)) + (Math.floor(i / size) + 1);
      const want = new Set(legalMovesFrom({ ...state, prevKey: null }, sq).map((m) => m.to));
      const got = new Set(reachTargets(state.cells, size, i).map((j) => String.fromCharCode(97 + (j % size)) + (Math.floor(j / size) + 1)));
      assert.deepEqual(got, want, `${sq} at ply ${ply}`);
    }
    const moves = legalMoves(state);
    state = applyMove(state, moves[Math.floor(rand() * moves.length)]);
  }
});

test('search root from a parsed position (no Ko history) and from a state after a Ko-creating move', () => {
  const s = parsePosition('-,-,w,-,-/-,-,-,-,-/r,w,rw,-,w/-,-,-,-,-/-,-,r,-,- r 13,12');
  const root = searchRoot(s);
  assert.deepEqual(searchMoves(root).map((c) => searchMoveObject(root, c)), legalMoves(s));
  const after = applyMove(s, 'c3-b3');
  const node = searchApply(root, searchMoves(root).find((c) => searchMoveObject(root, c).to === 'b3' && (c & 7) === 2));
  sameState(after, node, 'after c3-b3');
  sameMoves(after, node, 'after c3-b3');
});
