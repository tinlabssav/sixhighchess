import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, parsePosition, serializePosition, legalMoves, legalMovesFrom, applyMove, formatMove, parseMove,
  isLegal, replay, perft, positionKey, countDisks, IllegalMoveError, KING_HEIGHT,
} from '../src/engine.js';

// ---------- helpers ----------------------------------------------------------------------------

/** Notation of all legal moves of the tower on `sq`, sorted. */
const movesFrom = (s, sq) => legalMovesFrom(s, sq).map((m) => formatMove(s, m)).sort();
const sorted = (a) => [...a].sort();
const code = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof IllegalMoveError, `unexpected error type: ${e}`);
    return e.code;
  }
  return null;
};

// ---------- user-verified positions T1-T8 (+ king counts) ---------------------------------------

test('T1: rook stops on the first tower in its path', () => {
  const s = parsePosition('-,-,w,-,-/-,-,-,-,-/r,w,rw,-,w/-,-,-,-,-/-,-,r,-,- r 13,12');
  assert.deepEqual(
    movesFrom(s, 'c3'),
    sorted(['c3-b3', '1c3-b3', 'c3-e3', '1c3-e3', 'c3-c5', '1c3-c5', 'c3-c1', '1c3-c1']),
  );
  // a3 is behind b3, so it can never be a target of the rook
  assert.equal(isLegal(s, { type: 'move', from: 'c3', to: 'a3', count: 1 }), false);
  assert.equal(code(() => applyMove(s, '1c3-a3')), 'UNREACHABLE');
});

test('T2: bishop (height 4) moves 1..4 disks; part moves like the ORIGINAL tower', () => {
  const s = parsePosition('w,-,-,-,w/-,-,w,r,-/-,-,rwrw,-,-/-,-,-,-,-/r,-,-,-,- r 12,11');
  const moves = movesFrom(s, 'c3');
  assert.equal(moves.length, 12);
  const expected = [];
  for (const t of ['d4', 'a5', 'a1']) for (const k of [1, 2, 3, 4]) expected.push(`${k === 4 ? '' : k}c3-${t}`);
  assert.deepEqual(moves, sorted(expected));
  const after = applyMove(s, '2c3-d4');
  assert.equal(after.cells[2 * 5 + 2], 'rw'); // c3
  assert.equal(after.cells[3 * 5 + 3], 'rrw'); // d4 = old 'r' + moved 'rw'
  // e5 is behind d4 and c4 is not on a diagonal
  assert.equal(isLegal(s, '1c3-e5'), false);
  assert.equal(isLegal(s, '1c3-c4'), false);
});

test('T3: knight (height 3) jumps, target must be a tower', () => {
  const s = parsePosition('-,-,-,-,w/-,-,w,-,r/-,-,rwr,r,-/-,-,-,-,-/-,w,-,-,- r 12,12');
  assert.deepEqual(
    movesFrom(s, 'c3'),
    sorted(['c3-b1', '1c3-b1', '2c3-b1', 'c3-e4', '1c3-e4', '2c3-e4']),
  );
});

test('T4: pawn moves one square orthogonally onto an adjacent tower only', () => {
  const s = parsePosition('-,-,-,-,-/-,-,w,r,-/-,r,w,-,r/-,-,-,-,-/-,-,-,-,- r 13,14');
  assert.deepEqual(movesFrom(s, 'c3'), sorted(['c3-c4', 'c3-b3']));
});

test('T5: queen (height 5): 8 directions, first tower only, 7 targets x 5 counts = 35', () => {
  const s = parsePosition('r,-,w,-,w/-,-,-,-,-/r,-,rwrwr,w,r/-,-,-,-,-/w,-,-,-,r r 9,10');
  const targets = ['c5', 'e5', 'd3', 'e1', 'a1', 'a3', 'a5']; // all height 1 -> whole tower (5) makes a King
  const expected = [];
  for (const t of targets) for (let k = 1; k <= 5; k++) expected.push(`${k === 5 ? '' : k}c3-${t}${k === 5 ? '#' : ''}`);
  const moves = movesFrom(s, 'c3');
  assert.equal(moves.length, 35);
  assert.deepEqual(moves, sorted(expected));
  // e3 is hidden behind d3, nothing to the south
  assert.equal(isLegal(s, '1c3-e3'), false);
});

test('T6: Ko rule forbids undoing the opponent move', () => {
  const s0 = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/rw,r,-,-,- r 14,15');
  assert.ok(isLegal(s0, '1a1-b1'));
  const s1 = applyMove(s0, '1a1-b1');
  assert.equal(s1.cells[0], 'r');
  assert.equal(s1.cells[1], 'rw');
  assert.equal(code(() => applyMove(s1, '1b1-a1')), 'KO');
  assert.equal(isLegal(s1, '1b1-a1'), false);
  assert.ok(isLegal(s1, 'b1-a1')); // moving the whole rook is a different position
  assert.ok(isLegal(s1, 'a1-b1')); // so is moving the pawn
  // once something else happens, the same move is allowed again
  const s2 = applyMove(s1, '+e5');
  const s3 = applyMove(s2, '+e4');
  assert.ok(isLegal(s3, '1b1-a1'));
});

test('T7: building a King (basic mode) - top colour wins, even the opponent', () => {
  const s = parsePosition('-,-,wrwr,-,-/-,-,-,-,-/-,-,rw,-,-/-,-,-,-,-/-,-,-,-,- r 13,13');
  assert.deepEqual(movesFrom(s, 'c3'), sorted(['1c3-c5', 'c3-c5#']));
  assert.deepEqual(movesFrom(s, 'c5'), []);
  const a = applyMove(s, '1c3-c5');
  assert.equal(a.result, null);
  assert.equal(a.cells[4 * 5 + 2], 'wrwrw');
  assert.equal(a.cells[2 * 5 + 2], 'r');
  const b = applyMove(s, 'c3-c5#');
  assert.equal(b.cells[4 * 5 + 2], 'wrwrrw');
  assert.equal(b.result.winner, 'w');
  assert.equal(b.result.reason, 'king');
  assert.deepEqual(legalMoves(b), []);
  assert.equal(code(() => applyMove(b, '+a1')), 'GAME_OVER');
});

test('T8: Sixth MaKING - King removed, disks return, point to top colour, opponent of mover continues', () => {
  const s = parsePosition('-,-,wrwr,-,-/-,-,-,-,-/-,-,rw,-,-/-,-,-,-,-/-,-,-,-,- r 13,13', { mode: 'sixth' });
  const a = applyMove(s, 'c3-c5#');
  assert.ok(a.cells.every((c) => c === ''));
  assert.deepEqual(a.reserve, { r: 16, w: 16 });
  assert.deepEqual(a.score, { r: 0, w: 1 });
  assert.equal(a.turn, 'w');
  assert.equal(a.result, null);
  assert.equal(a.prevKey, null);
  assert.equal(a.last.king.top, 'w');
});

test('King counts: any count 2..5 builds a King; remainder stays; ALL King disks go back to reserves', () => {
  const pos = '-,-,wrwr,-,-/-,-,-,-,-/-,-,rrrrw,-,-/-,-,-,-,-/-,-,-,-,-';
  const sixth = parsePosition(pos + ' r', { mode: 'sixth' });
  assert.deepEqual(sixth.reserve, { r: 10, w: 13 });
  assert.deepEqual(movesFrom(sixth, 'c3'), sorted(['1c3-c5', '2c3-c5#', '3c3-c5#', '4c3-c5#', 'c3-c5#']));

  // k -> [remaining stack on c3, red disks in King, white disks in King]
  const expect = { 2: ['rrr', 3, 3], 3: ['rr', 4, 3], 4: ['r', 5, 3], 5: ['', 6, 3] };
  for (const [k, [rest, kr, kw]] of Object.entries(expect)) {
    const s = applyMove(sixth, { type: 'move', from: 'c3', to: 'c5', count: Number(k) });
    assert.equal(s.cells[2 * 5 + 2], rest, `k=${k} remainder`);
    assert.equal(s.cells[4 * 5 + 2], '', `k=${k} King removed`);
    assert.deepEqual(s.reserve, { r: 10 + kr, w: 13 + kw }, `k=${k} reserves`);
    assert.deepEqual(s.score, { r: 0, w: 1 }, `k=${k} the top disk is white`);
    // conservation: board + reserve = 16 per colour
    const b = countDisks(s.cells);
    assert.equal(b.r + s.reserve.r, 16);
    assert.equal(b.w + s.reserve.w, 16);
  }
  // basic mode: every King-making count ends the game with the same winner
  const basic = parsePosition(pos + ' r');
  for (const k of [2, 3, 4, 5]) {
    const s = applyMove(basic, { type: 'move', from: 'c3', to: 'c5', count: k });
    assert.equal(s.result.winner, 'w');
  }
  assert.equal(applyMove(basic, '1c3-c5').result, null);
});

test('Sixth mode: reaching winPoints ends the game', () => {
  const s = parsePosition('-,-,wrwr,-,-/-,-,-,-,-/-,-,rw,-,-/-,-,-,-,-/-,-,-,-,- r 13,13 0,5', { mode: 'sixth' });
  const a = applyMove(s, 'c3-c5#');
  assert.deepEqual(a.score, { r: 0, w: 6 });
  assert.deepEqual(a.result && [a.result.winner, a.result.reason], ['w', 'points']);
  assert.deepEqual(legalMoves(a), []);
});

test('Sixth mode: a King made by the mover with own colour on top scores for the mover', () => {
  // red builds a King with red on top: 'wrwr' + 'wr' -> top r
  const s = parsePosition('-,-,wrwr,-,-/-,-,-,-,-/-,-,wr,-,-/-,-,-,-,-/-,-,-,-,- r', { mode: 'sixth' });
  const a = applyMove(s, 'c3-c5#');
  assert.deepEqual(a.score, { r: 1, w: 0 });
  assert.equal(a.turn, 'w');
});

// ---------- placement and basic legality -------------------------------------------------------

test('placement rules', () => {
  const s = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,w,-,-/-,-,-,-,-/-,-,-,-,- r 0,5');
  assert.equal(code(() => applyMove(s, '+a1')), 'NO_DISKS');
  assert.equal(legalMoves(s).some((m) => m.type === 'place'), false);
  const s2 = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,w,-,-/-,-,-,-,-/-,-,-,-,- r');
  assert.equal(code(() => applyMove(s2, '+c3')), 'SQUARE_OCCUPIED');
  const t = applyMove(s2, '+a1');
  assert.equal(t.cells[0], 'r');
  assert.equal(t.reserve.r, 15 - 0);
  assert.equal(t.turn, 'w');
});

test('illegal move diagnostics', () => {
  const s = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,w,r,-/-,-,-,-,-/-,-,-,-,- r');
  assert.equal(code(() => applyMove(s, '1a1-a2')), 'EMPTY_SOURCE');
  assert.equal(code(() => applyMove(s, '2c3-d3')), 'BAD_COUNT');
  assert.equal(code(() => applyMove(s, '1c3-c5')), 'UNREACHABLE'); // pawn cannot go to an empty square
  assert.equal(code(() => applyMove(s, 'hello')), 'MALFORMED');
  assert.equal(code(() => applyMove(s, { type: 'move', from: 'z9', to: 'c3', count: 1 })), 'MALFORMED');
  assert.ok(isLegal(s, 'c3-d3'));
  assert.equal(isLegal(s, 'nonsense'), false);
});

test('whole-tower move leaves an empty square; moving own or opponent towers is allowed', () => {
  const s = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,w,r,-/-,-,-,-,-/-,-,-,-,- r');
  const a = applyMove(s, 'c3-d3'); // red moves the WHITE tower onto its own
  assert.equal(a.cells[2 * 5 + 2], '');
  assert.equal(a.cells[2 * 5 + 3], 'rw');
});

// ---------- repetition -------------------------------------------------------------------------

test('threefold repetition is a draw (and can be switched off)', () => {
  const pos = '-,-,-,rw,r/-,-,-,-,-/-,-,-,-,-/-,-,-,-,-/rw,r,-,-,- r';
  const cycle = ['1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5'];
  let s = parsePosition(pos);
  for (let i = 0; i < 7; i++) {
    s = applyMove(s, cycle[i % 4]);
    assert.equal(s.result, null, `no result after ply ${i + 1}`);
  }
  s = applyMove(s, cycle[3]);
  assert.deepEqual(s.result && [s.result.winner, s.result.reason], [null, 'repetition']);

  let t = parsePosition(pos, { drawOnThreefold: false });
  for (let i = 0; i < 12; i++) t = applyMove(t, cycle[i % 4]);
  assert.equal(t.result, null);
});

// ---------- notation / serialization -----------------------------------------------------------

test('position strings round-trip', () => {
  const s = parsePosition('r,-,w,-,w/-,-,-,-,-/r,-,rwrwr,w,r/-,-,-,-,-/w,-,-,-,r w 9,10 1,2');
  assert.equal(serializePosition(s), 'r,-,w,-,w/-,-,-,-,-/r,-,rwrwr,w,r/-,-,-,-,-/w,-,-,-,r w 9,10 1,2');
  assert.deepEqual(parsePosition(serializePosition(s)).cells, s.cells);
});

test('states are JSON-serializable and behave identically after a round trip', () => {
  let s = newGame({ mode: 'sixth' });
  for (const m of ['+a1', '+a2', 'a1-a2', '+c3']) s = applyMove(s, m);
  const copy = JSON.parse(JSON.stringify(s));
  assert.deepEqual(copy, s);
  assert.deepEqual(legalMoves(copy), legalMoves(s));
  assert.deepEqual(applyMove(copy, '+e5'), applyMove(s, '+e5'));
});

test('replay reproduces a game from its move list', () => {
  const moves = ['+a1', '+a2', 'a1-a2', '+c3'];
  const g = newGame();
  const s1 = replay(g, moves);
  const s2 = moves.reduce((s, m) => applyMove(s, m), g);
  assert.deepEqual(s1, s2);
  assert.equal(s1.plies, 4);
  assert.equal(s1.cells[5], 'wr'); // a2: white disk placed there, then red's a1 disk moved on top
  assert.equal(s1.last.notation, '+c3');
});

test('4x4 board: 12 disks each, squares a1..d4', () => {
  const g = newGame({ size: 4 });
  assert.equal(g.cells.length, 16);
  assert.deepEqual(g.reserve, { r: 12, w: 12 });
  assert.equal(legalMoves(g).length, 16);
  assert.equal(code(() => applyMove(g, '+e5')), 'MALFORMED');
  assert.ok(isLegal(g, '+d4'));
});

test('perft from the empty 5x5 board (hand-derived: 25, 600, 13960)', () => {
  const g = newGame();
  assert.equal(perft(g, 1), 25);
  assert.equal(perft(g, 2), 25 * 24);
  // red: 23 placements; plus, for the 80 ordered adjacent pairs, 2 pawn moves each
  assert.equal(perft(g, 3), 600 * 23 + 80 * 2);
});

// ---------- randomized invariant checks --------------------------------------------------------

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function playout(seed, config, maxPlies) {
  const rnd = mulberry32(seed);
  let s = newGame(config);
  const keys = [positionKey(s)];
  let plies = 0;
  while (plies < maxPlies) {
    const before = JSON.stringify(s);
    const moves = legalMoves(s);
    if (s.result) {
      assert.equal(moves.length, 0);
      break;
    }
    assert.ok(moves.length > 0, `non-terminal position without legal moves:\n${serializePosition(s)}`);
    // notation round trip for every legal move
    for (const m of moves) assert.deepEqual(parseMove(s, formatMove(s, m)), m);
    const m = moves[Math.floor(rnd() * moves.length)];
    const next = applyMove(s, m);
    assert.equal(JSON.stringify(s), before, 'applyMove must not mutate its input');

    // conservation of disks and absence of Kings on the board
    const b = countDisks(next.cells);
    assert.equal(b.r + next.reserve.r, next.config.disks);
    assert.equal(b.w + next.reserve.w, next.config.disks);
    const maxH = Math.max(...next.cells.map((c) => c.length));
    if (next.config.mode === 'sixth') assert.ok(maxH < KING_HEIGHT, 'Sixth mode never leaves a King on the board');
    else assert.equal(maxH >= KING_HEIGHT, next.result?.reason === 'king');

    // Ko: never equal to the position two plies earlier (history restarts after a removed King)
    if (!next.last.king) {
      const nk = positionKey(next);
      if (keys.length >= 2) assert.notEqual(nk, keys[keys.length - 2], 'Ko violated');
      keys.push(nk);
    } else {
      keys.length = 0;
      keys.push(positionKey(next));
    }
    s = next;
    plies++;
  }
  return { s, plies };
}

for (const [label, config] of [
  ['basic 5x5', { mode: 'basic', size: 5 }],
  ['basic 4x4', { mode: 'basic', size: 4 }],
  ['sixth 5x5', { mode: 'sixth', size: 5 }],
  ['sixth 4x4, 3 points', { mode: 'sixth', size: 4, winPoints: 3 }],
]) {
  test(`random playouts keep all invariants (${label})`, () => {
    let finished = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const { s } = playout(seed, config, 500);
      if (s.result) finished++;
    }
    assert.ok(finished > 60, `only ${finished} of 120 games finished`);
  });
}

test('finish() ends the game from outside the board rules and is pure', async () => {
  const { newGame, finish, applyMove } = await import('../src/engine.js');
  const s = newGame({});
  const f = finish(s, 'w', 'timeout');
  assert.deepEqual(f.result, { winner: 'w', reason: 'timeout' });
  assert.equal(s.result, null);
  assert.throws(() => applyMove(f, '+a1'), { code: 'GAME_OVER' });
  assert.throws(() => finish(f, 'r', 'resignation'), { code: 'GAME_OVER' });
});
