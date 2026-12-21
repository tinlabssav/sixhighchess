// Milestone 2: the authoritative GameRoom, exercised through simulated clients (RemoteSession) and a fake clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GameRoom } from '../server/room.js';
import { LocalSession } from '../src/session.js';
import { rateLimit, parseClientMessage, MAX_MESSAGE_LENGTH, CLIENT_TYPES, SERVER_TYPES, ERROR_CODES } from '../src/protocol.js';
import { LOBBY_CLIENT_TYPES, LOBBY_SERVER_TYPES, LOBBY_ERROR_CODES, LOBBY_SHARED_CODES, LOBBY_PRESETS } from '../src/lobby-protocol.js';
import { makeNet, playOut, TOKENS } from './helpers/net.js';

const FIVE_PLUS_THREE = { baseMs: 300000, incMs: 3000 };

/** Two players (alice = red, bob = white) and optionally a spectator (carol). */
function game(options = {}, { spectator = false } = {}) {
  const net = makeNet(options);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  const s = spectator ? net.connect('C', TOKENS.c) : null;
  return { net, r, w, s, room: net.room };
}

/** Replays the room's moves in a fresh LocalSession at the same times; returns it. */
function replayLocally(room, config, timeControl, times) {
  let t = times.start;
  const local = new LocalSession(config, { clock: timeControl, now: () => t });
  room.moves.forEach((m, i) => {
    t = times.moves[i];
    assert.deepEqual(local.submit(m), { ok: true }, `move ${i + 1} ${m}`);
  });
  t = times.end;
  return local;
}

// ---------- full games ---------------------------------------------------------------------------

for (const [label, config, reason, minPlies] of [
  ['Classic', { mode: 'basic' }, 'king', 5],
  ['Marathon', { mode: 'sixth', winPoints: 6 }, 'points', 60],
]) {
  test(`a full ${label} game played by two clients through the room`, () => {
    const { net, r, w, s, room } = game({ config, timeControl: FIVE_PLUS_THREE }, { spectator: true });
    const start = net.now;
    const moveTimes = [];
    const realSubmit = (c) => {
      const orig = c.session.submit.bind(c.session);
      c.session.submit = (m) => {
        moveTimes.push(net.now);
        return orig(m);
      };
    };
    realSubmit(r);
    realSubmit(w);
    playOut(net, { r, w }, { msPerMove: 1500 });

    assert.equal(room.result.reason, reason);
    assert.ok(room.moves.length >= minPlies, `${room.moves.length} plies`);
    for (const c of [r, w, s]) {
      assert.deepEqual(c.session.state, room.state, `client ${c.id} has the server's state`);
      assert.deepEqual(c.last('result').result, room.result);
      assert.equal(c.inbox.filter((m) => m.type === 'move').length, room.moves.length);
      assert.equal(c.session.timeLeft('r'), room.clock.timeLeft('r', net.now));
      assert.equal(c.session.timeLeft('w'), room.clock.timeLeft('w', net.now));
      assert.deepEqual(c.errors(), []);
    }
    // the same moves at the same times in a hot-seat LocalSession give the identical game and clocks
    const local = replayLocally(room, config, FIVE_PLUS_THREE, { start, moves: moveTimes, end: net.now });
    assert.deepEqual(local.state, room.state);
    assert.equal(local.timeLeft('r'), room.clock.timeLeft('r', net.now));
    assert.equal(local.timeLeft('w'), room.clock.timeLeft('w', net.now));
    // the clocks are frozen once the game is over
    net.advance(60000);
    assert.equal(r.session.timeLeft('r'), room.clock.timeLeft('r', net.now));
    assert.equal(room.deadline(), null);
    assert.deepEqual(net.tick(), []);
  });
}

test('replaying the room move list in a fresh LocalSession gives the identical final state (untimed, 4x4)', () => {
  const config = { size: 4, mode: 'sixth', winPoints: 2, firstPlayer: 'w' };
  const { net, r, w, room } = game({ config, hostColor: 'w' });
  // hostColor 'w': the first token (alice, connection A) sits on white
  assert.equal(r.session.localPlayer, 'w');
  assert.equal(w.session.localPlayer, 'r');
  playOut(net, { r: w, w: r });
  const local = new LocalSession(config);
  for (const m of room.moves) local.submit(m);
  assert.deepEqual(local.state, room.state);
  assert.deepEqual(local.moves, r.session.moves);
  assert.equal(room.result.reason, 'points');
});

test('threefold repetition ends the game as a draw through a result message', () => {
  const { r, w, room } = game();
  const opening = ['+a1', '+a2', '+b1', 'a2-a1', '+d5', '+d4', '+e5', 'd4-d5'];
  const cycle = ['1a1-b1', '1d5-e5', '1b1-a1', '1e5-d5'];
  const seq = [...opening, ...cycle, ...cycle];
  for (const m of seq) {
    if (room.result) break;
    const c = room.state.turn === 'r' ? r : w;
    assert.equal(c.session.submit(m).ok, true, m);
  }
  assert.deepEqual(room.result, { winner: null, reason: 'repetition' });
  assert.deepEqual(r.last('result').result, room.result);
  assert.deepEqual(w.session.state.result, room.result);
});

// ---------- refusals ----------------------------------------------------------------------------

test('illegal moves are refused with the engine error code; nothing changes', () => {
  const { r, w, room } = game();
  r.raw({ type: 'move', notation: '+a1', ply: 1 });
  w.raw({ type: 'move', notation: '+a1', ply: 2 });
  assert.deepEqual(w.last('error'), { type: 'error', code: 'SQUARE_OCCUPIED', about: 'move' });
  w.raw({ type: 'move', notation: 'zz9', ply: 2 });
  assert.equal(w.last('error').code, 'MALFORMED');
  w.raw({ type: 'move', notation: 'b2-b3', ply: 2 });
  assert.equal(w.last('error').code, 'EMPTY_SOURCE');
  assert.deepEqual(room.moves, ['+a1']);
  // the client refuses the same move locally with the same code, without sending anything
  const before = w.inbox.length;
  assert.equal(w.session.submit('+a1').code, 'SQUARE_OCCUPIED');
  assert.equal(w.inbox.length, before);
});

test('the Ko rule is enforced by the server', () => {
  const { r, w, room } = game();
  for (const [c, m] of [[r, '+a1'], [w, '+b1'], [r, '+c1'], [w, '+e5'], [r, 'a1-b1']]) assert.ok(c.session.submit(m).ok, m);
  // a1 is empty after a1-b1, and a move must end on a tower
  w.raw({ type: 'move', notation: '1b1-a1', ply: 6 });
  assert.equal(w.last('error').code, 'UNREACHABLE');
  w.raw({ type: 'move', notation: '1b1-c1', ply: 6 });
  assert.equal(room.moves.length, 6);
  // moving that disk straight back would recreate the position from two plies ago
  r.raw({ type: 'move', notation: '1c1-b1', ply: 7 });
  assert.equal(r.last('error').code, 'KO');
});

test('moves out of turn are refused with NOT_YOUR_TURN', () => {
  const { r, w, room } = game();
  w.raw({ type: 'move', notation: '+a1', ply: 1 });
  assert.equal(w.last('error').code, 'NOT_YOUR_TURN');
  assert.equal(w.session.submit('+a1').code, 'NOT_YOUR_TURN');
  assert.ok(r.session.submit('+a1').ok);
  r.raw({ type: 'move', notation: '+b1', ply: 2 });
  assert.equal(r.last('error').code, 'NOT_YOUR_TURN');
  assert.deepEqual(room.moves, ['+a1']);
});

test('spectators cannot move, resign or ask for take-backs', () => {
  const { r, s, room } = game({}, { spectator: true });
  assert.equal(s.session.localPlayer, 'spectator');
  assert.equal(s.session.canMove('r'), false);
  assert.equal(s.session.submit('+a1').code, 'NOT_A_PLAYER');
  for (const msg of [{ type: 'move', notation: '+a1', ply: 1 }, { type: 'resign' }, { type: 'takebackRequest' }, { type: 'takebackAnswer', accept: true }]) {
    s.raw(msg);
    assert.deepEqual(s.last('error'), { type: 'error', code: 'NOT_A_PLAYER', about: msg.type });
  }
  assert.equal(room.moves.length, 0);
  assert.equal(room.result, null);
  assert.ok(r.session.submit('+a1').ok); // the spectator still sees the game
  assert.deepEqual(s.session.moves.map((m) => m.notation), ['+a1']);
});

// ---------- clocks --------------------------------------------------------------------------------

test('clocks start after both first moves; tick() decides flagging; later moves find the game over', () => {
  const { net, r, w, room } = game({ timeControl: { baseMs: 60000, incMs: 0 } });
  net.advance(590000); // nobody has moved: no clock runs (and the 10-minute first-move limit is not reached)
  assert.deepEqual(net.tick(), []);
  assert.ok(r.session.submit('+a1').ok);
  net.advance(590000);
  assert.deepEqual(net.tick(), []);
  assert.ok(w.session.submit('+b1').ok); // now red's clock runs
  assert.equal(room.deadline(), net.now + 60000);
  net.advance(30000);
  assert.ok(r.session.submit('+c1').ok); // red used 30 s
  assert.equal(room.deadline(), net.now + 60000); // white's turn, full time
  net.advance(59999);
  assert.deepEqual(net.tick(), []);
  assert.equal(w.session.timeLeft('w'), 1); // the client counts down locally from the server's values
  net.advance(1);
  const out = net.tick();
  assert.equal(out.length, 1);
  assert.deepEqual(room.result, { winner: 'r', reason: 'timeout' });
  for (const c of [r, w]) {
    assert.deepEqual(c.last('result').result, { winner: 'r', reason: 'timeout' });
    assert.deepEqual(c.last('result').clock, { left: { r: 30000, w: 0 }, running: null });
    assert.equal(c.session.state.result.reason, 'timeout');
    assert.equal(c.session.clock.stopped, true);
  }
  assert.equal(r.session.tick(), false); // clients never decide flagging
  w.raw({ type: 'move', notation: '+d1', ply: 4 });
  assert.equal(w.last('error').code, 'GAME_OVER');
  assert.deepEqual(net.tick(), []); // only once
});

test('a move that arrives after the flag fell loses on time, even before tick() ran', () => {
  const { net, r, w, room } = game({ timeControl: { baseMs: 10000, incMs: 2000 } });
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(10001);
  r.raw({ type: 'move', notation: '+c1', ply: 3 });
  assert.deepEqual(room.result, { winner: 'w', reason: 'timeout' });
  assert.deepEqual(r.inbox.slice(-2).map((m) => m.type + ':' + (m.code || m.result.reason)), ['result:timeout', 'error:GAME_OVER']);
  assert.deepEqual(room.moves, ['+a1', '+b1']);
});

test('base 0: each side starts with the increment', () => {
  const { r, room } = game({ timeControl: { baseMs: 0, incMs: 5000 } });
  assert.deepEqual(r.last('snapshot').clock, { left: { r: 5000, w: 5000 }, running: null });
  assert.equal(room.deadline(), null);
});

// ---------- resign ----------------------------------------------------------------------------------

test('resign ends the game for the other colour', () => {
  const { net, r, w, room } = game({ timeControl: FIVE_PLUS_THREE });
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(4000);
  assert.equal(r.session.resign('w'), false); // red cannot resign for white
  assert.ok(r.session.resign('r'));
  assert.deepEqual(room.result, { winner: 'w', reason: 'resignation' });
  assert.deepEqual(w.last('result').result, room.result);
  assert.deepEqual(w.last('result').clock, { left: { r: 296000, w: 300000 }, running: null });
  w.raw({ type: 'resign' });
  assert.equal(w.last('error').code, 'GAME_OVER');
  assert.equal(r.session.canUndo, false);
});

test('a resign for a game won on the board is refused with GAME_OVER and changes nothing', () => {
  const { r, w, room } = game({ timeControl: FIVE_PLUS_THREE });
  const line = '+b1 +a1 +b2 b1-b2 +c4 +b3 b2-b3 2b3-a1 a1-b3 3b3-c4 c4-b3 +b1 b3-b1#'.split(' '); // Red builds a King
  line.forEach((m, i) => assert.equal((i % 2 ? w : r).session.submit(m).ok, true, m));
  assert.equal(room.result.winner, 'r');
  assert.equal(room.result.reason, 'king');
  const before = { result: structuredClone(room.result), moves: [...room.moves], r: r.inbox.length };
  assert.equal(w.session.resign('w'), false); // the client does not even send it
  w.raw({ type: 'resign' });
  assert.equal(w.last('error').code, 'GAME_OVER');
  assert.deepEqual({ result: room.result, moves: room.moves, r: r.inbox.length }, before); // nothing sent to the winner
  assert.deepEqual(w.session.finalState.result, before.result);
});

// ---------- take-back -------------------------------------------------------------------------------

test('take-back accepted: own last move removed, both clocks restored as in LocalSession', () => {
  const tc = { baseMs: 60000, incMs: 1000 };
  const { net, r, w, room } = game({ timeControl: tc });
  let t = net.now;
  const local = new LocalSession({}, { clock: tc, now: () => t });
  const both = (c, m) => {
    t = net.now;
    assert.ok(local.submit(m).ok);
    assert.ok(c.session.submit(m).ok);
  };
  both(r, '+a1');
  both(w, '+b1');
  net.advance(4000);
  both(r, '+c1'); // red used 4 s, +1 s => 57 s
  assert.equal(room.clock.timeLeft('r', net.now), 57000);
  net.advance(2000);
  assert.ok(r.session.canUndo);
  assert.ok(r.session.undo()); // red asks to take back +c1 (white's clock is running)
  assert.deepEqual(w.last(), { type: 'takebackOffered', by: 'r' });
  assert.deepEqual(w.session.takeback, { by: 'r' });
  assert.equal(r.session.canUndo, false); // one request at a time
  net.advance(1000);
  assert.ok(w.session.answerTakeback(true));
  t = net.now;
  assert.ok(local.undo());
  assert.deepEqual(room.moves, ['+a1', '+b1']);
  for (const c of [r, w]) {
    const m = c.last('takeback');
    assert.deepEqual(m, { type: 'takeback', by: 'r', ply: 2, clock: { left: { r: 60000, w: 60000 }, running: 'r' }, serverTime: net.now });
    assert.deepEqual(c.session.state, room.state);
    assert.equal(c.session.takeback, null);
  }
  assert.equal(room.clock.timeLeft('r', net.now), local.timeLeft('r'));
  assert.equal(room.clock.timeLeft('w', net.now), local.timeLeft('w'));
  net.advance(3000);
  t = net.now;
  assert.equal(room.clock.timeLeft('r', net.now), 57000); // counting resumed from the take-back
  assert.equal(local.timeLeft('r'), 57000);
  assert.ok(r.session.submit('+d1').ok);
});

test('take-back after the opponent replied removes two plies, so the requester is to move again', () => {
  const tc = { baseMs: 60000, incMs: 0 };
  const { net, r, w, room } = game({ timeControl: tc });
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(5000);
  r.session.submit('+c1'); // red 55 s
  net.advance(7000);
  w.session.submit('+d1'); // white 53 s
  const clockBeforeC1 = { r: 60000, w: 60000 };
  net.advance(1000);
  assert.ok(r.session.undo());
  w.session.answerTakeback(true);
  assert.deepEqual(room.moves, ['+a1', '+b1']);
  assert.equal(room.state.turn, 'r');
  assert.deepEqual(r.last('takeback').clock, { left: clockBeforeC1, running: 'r' });
  assert.deepEqual(r.session.state, room.state);
});

test('take-back declined, and the refusals around it', () => {
  const { r, w, room } = game();
  r.raw({ type: 'takebackRequest' });
  assert.equal(r.last('error').code, 'NOTHING_TO_TAKE_BACK');
  r.session.submit('+a1');
  w.raw({ type: 'takebackAnswer', accept: true });
  assert.equal(w.last('error').code, 'NO_TAKEBACK_PENDING');
  assert.ok(r.session.undo());
  r.raw({ type: 'takebackRequest' });
  assert.equal(r.last('error').code, 'TAKEBACK_PENDING');
  w.raw({ type: 'takebackRequest' }); // white has no move yet, and a request is open
  assert.equal(w.last('error').code, 'TAKEBACK_PENDING');
  r.raw({ type: 'takebackAnswer', accept: true }); // cannot accept your own request
  assert.equal(r.last('error').code, 'NO_TAKEBACK_PENDING');
  assert.equal(r.session.answerTakeback(true), false);
  assert.ok(w.session.answerTakeback(false));
  assert.deepEqual(r.last(), { type: 'takebackDeclined', by: 'r' });
  assert.equal(r.session.takeback, null);
  assert.deepEqual(room.moves, ['+a1']);
  // a move cancels an open request
  assert.ok(w.session.submit('+b1').ok);
  assert.ok(w.session.undo());
  assert.ok(r.session.submit('+c1').ok);
  assert.equal(room.takebackBy, null);
  assert.equal(r.session.takeback, null);
  r.raw({ type: 'takebackAnswer', accept: true });
  assert.equal(r.last('error').code, 'NO_TAKEBACK_PENDING');
  assert.deepEqual(room.moves, ['+a1', '+b1', '+c1']);
});

test('a move crossing an accepted take-back is refused as OUT_OF_SYNC and the client is resynced', () => {
  const { r, w, room } = game();
  r.session.submit('+a1');
  w.session.submit('+b1');
  r.session.submit('+c1');
  w.raw({ type: 'takebackRequest' }); // white asks to take back +b1 (two plies)
  // white's client has not seen the request answered yet when red accepts ...
  r.raw({ type: 'takebackAnswer', accept: true });
  assert.deepEqual(room.moves, ['+a1']);
  // ... and a move white had already sent for the old position arrives
  w.raw({ type: 'move', notation: '+d1', ply: 4 });
  assert.equal(w.inbox.at(-2).code, 'OUT_OF_SYNC');
  assert.equal(w.last().type, 'snapshot');
  assert.deepEqual(room.moves, ['+a1']);
  assert.deepEqual(w.session.state, room.state);
});

// ---------- connections ------------------------------------------------------------------------------

test('seats: the first token gets the host colour, the second the other, later ones spectate', () => {
  const { net, r, w, s } = game({}, { spectator: true });
  assert.equal(r.last('snapshot').you, 'r');
  assert.equal(w.last('snapshot').you, 'w');
  assert.equal(s.last('snapshot').you, 'spectator');
  assert.deepEqual(s.last('presence'), { type: 'presence', seats: { r: 'connected', w: 'connected' }, names: { r: 'Guest1234', w: 'Guest5678' }, away: { r: null, w: null }, spectators: 1, serverTime: net.now });
  net.advance(500);
  w.close();
  assert.deepEqual(r.last('presence'), { type: 'presence', seats: { r: 'connected', w: 'away' }, names: { r: 'Guest1234', w: 'Guest5678' }, away: { r: null, w: net.now }, spectators: 1, serverTime: net.now });
  const d = net.connect('D', TOKENS.d); // a newcomer does not get the empty-but-taken seat
  assert.equal(d.last('snapshot').you, 'spectator');
});

test('reconnect: the same token replaces the old connection and gets a fresh snapshot', () => {
  const { net, r, w, room } = game({ timeControl: FIVE_PLUS_THREE });
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(2000);
  const r2 = net.connect('A2', TOKENS.a); // red reopens the page while the old socket still looks open
  assert.deepEqual(net.closed, [{ to: 'A', close: { code: 4000, reason: 'REPLACED' } }]);
  const snap = r2.last('snapshot');
  assert.equal(snap.you, 'r');
  assert.deepEqual(snap.moves, ['+a1', '+b1']);
  assert.deepEqual(snap.clock, { left: { r: 298000, w: 300000 }, running: 'r' });
  assert.deepEqual(r2.session.state, room.state);
  assert.deepEqual(room.connectionIds().sort(), ['A2', 'B']);
  r.raw({ type: 'move', notation: '+c1', ply: 3 }); // the replaced connection is no longer joined
  assert.equal(r.last('error').code, 'NOT_JOINED');
  assert.ok(r2.session.submit('+c1').ok);
  // after a real disconnect the seat waits for the same token
  r2.close();
  assert.equal(w.last('presence').seats.r, 'away');
  const r3 = net.connect('A3', TOKENS.a);
  assert.equal(r3.last('snapshot').you, 'r');
  assert.equal(w.last('presence').seats.r, 'connected');
});

test('two clients receive identical snapshots (apart from their own seat)', () => {
  const { net, r, w } = game({ config: { mode: 'sixth' }, timeControl: FIVE_PLUS_THREE }, { spectator: true });
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(1234);
  r.session.submit('+c1');
  w.session.undo();
  r.session.sync();
  w.session.sync();
  const a = r.last('snapshot');
  const b = w.last('snapshot');
  assert.equal(a.you, 'r');
  assert.equal(b.you, 'w');
  assert.deepEqual({ ...a, you: null }, { ...b, you: null });
  assert.deepEqual(a.takeback, { by: 'w' });
  assert.deepEqual(r.session.state, w.session.state);
});

test('ping answers pong with the server time', () => {
  const { net, r } = game();
  r.raw({ type: 'ping', id: 7 });
  assert.deepEqual(r.last(), { type: 'pong', id: 7, serverTime: net.now });
  r.raw({ type: 'ping' });
  assert.deepEqual(r.last(), { type: 'pong', serverTime: net.now });
});

// ---------- rate limit and malformed messages ---------------------------------------------------------

test('rateLimit is a pure sliding window', () => {
  const limit = { max: 3, windowMs: 1000 };
  let st = null;
  const results = [];
  for (const t of [0, 100, 200, 300, 999, 1000, 1100, 1150]) {
    const r = rateLimit(st, t, limit);
    st = r.state;
    results.push(r.ok);
  }
  // 1000: the message at 0 has left the window; 1100: the one at 100 too; 1150: 200, 1000, 1100 still count
  assert.deepEqual(results, [true, true, true, false, false, true, true, false]);
});

test('too many messages from one connection are refused with RATE_LIMITED', () => {
  const net = makeNet({ rateLimit: { max: 5, windowMs: 1000 } });
  const r = net.connect('A', TOKENS.a); // join counts
  const w = net.connect('B', TOKENS.b);
  for (let i = 0; i < 4; i++) r.raw({ type: 'ping' });
  r.raw({ type: 'ping' });
  assert.equal(r.last().code, 'RATE_LIMITED');
  w.raw({ type: 'ping' }); // per connection
  assert.equal(w.last().type, 'pong');
  net.advance(1000);
  r.raw({ type: 'ping' });
  assert.equal(r.last().type, 'pong');
});

test('malformed, oversize and unknown messages are refused with codes', () => {
  const net = makeNet();
  const c = net.connect('A');
  const cases = [
    ['not json', 'MALFORMED_MESSAGE', null],
    ['[1,2]', 'MALFORMED_MESSAGE', null],
    ['null', 'MALFORMED_MESSAGE', null],
    ['{"type":7}', 'MALFORMED_MESSAGE', null],
    ['{"type":"hello"}', 'UNKNOWN_TYPE', null],
    ['{"type":"drawOffer"}', 'UNKNOWN_TYPE', null],
    ['{"type":"rematchAnswer","accept":1}', 'MALFORMED_MESSAGE', 'rematchAnswer'],
    ['{"type":"__proto__"}', 'UNKNOWN_TYPE', null],
    ['{"type":"join"}', 'MALFORMED_MESSAGE', 'join'],
    ['{"type":"join","token":5}', 'MALFORMED_MESSAGE', 'join'],
    ['{"type":"join","token":"short"}', 'BAD_TOKEN', 'join'],
    ['{"type":"join","token":"has spaces in it!!"}', 'BAD_TOKEN', 'join'],
    ['{"type":"move","notation":"+a1","ply":1}', 'NOT_JOINED', 'move'],
    ['{"type":"resign"}', 'NOT_JOINED', 'resign'],
    [JSON.stringify({ type: 'ping', pad: 'x'.repeat(MAX_MESSAGE_LENGTH) }), 'MESSAGE_TOO_LONG', null],
  ];
  for (const [raw, code, about] of cases) {
    net.advance(500); // stay under the rate limit
    c.raw(raw);
    assert.deepEqual(c.last(), { type: 'error', code, about }, raw.slice(0, 60));
  }
  c.raw({ type: 'join', token: TOKENS.a });
  assert.equal(c.last().type, 'presence');
  const more = [
    [{ type: 'join', token: TOKENS.a }, 'ALREADY_JOINED', 'join'],
    [{ type: 'move', notation: '+a1' }, 'MALFORMED_MESSAGE', 'move'],
    [{ type: 'move', notation: '+a1', ply: '1' }, 'MALFORMED_MESSAGE', 'move'],
    [{ type: 'move', notation: '+a1', ply: 0 }, 'MALFORMED_MESSAGE', 'move'],
    [{ type: 'move', notation: '+a1', ply: 1.5 }, 'MALFORMED_MESSAGE', 'move'],
    [{ type: 'move', notation: 'x'.repeat(17), ply: 1 }, 'MALFORMED_MESSAGE', 'move'],
    [{ type: 'move', notation: '+a1', ply: 1, extra: true }, 'MALFORMED_MESSAGE', 'move'],
    [{ type: 'takebackAnswer', accept: 'yes' }, 'MALFORMED_MESSAGE', 'takebackAnswer'],
    [{ type: 'resign', color: 'w' }, 'MALFORMED_MESSAGE', 'resign'],
  ];
  for (const [msg, code, about] of more) {
    net.advance(500);
    c.raw(msg);
    assert.deepEqual(c.last(), { type: 'error', code, about }, JSON.stringify(msg));
  }
  assert.deepEqual(parseClientMessage(new ArrayBuffer(4)), { ok: false, code: 'MALFORMED_MESSAGE', about: null });
  assert.equal(net.room.moves.length, 0);
});

test('room options are checked when the room is created', () => {
  assert.throws(() => new GameRoom({ config: { mode: 'chess' } }), RangeError);
  assert.throws(() => new GameRoom({ config: { size: 6 } }), RangeError);
  assert.throws(() => new GameRoom({ timeControl: { baseMs: 0, incMs: 0 } }), RangeError);
  assert.throws(() => new GameRoom({ timeControl: { baseMs: -1, incMs: 0 } }), RangeError);
  assert.throws(() => new GameRoom({ timeControl: { baseMs: 1000 } }), RangeError);
  assert.throws(() => new GameRoom({ hostColor: 'x' }), RangeError);
  const room = new GameRoom({ config: { mode: 'sixth', winPoints: 3, drawOnThreefold: false, firstPlayer: 'w' }, timeControl: { baseMs: 15000, incMs: 0 } });
  assert.equal(room.config.winPoints, 3);
  assert.equal(room.state.turn, 'w');
});

// ---------- the protocol document and the single-file build ------------------------------------------

test('PROTOCOL.md lists every message type and error code', () => {
  const doc = fs.readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8');
  const engineCodes = ['GAME_OVER', 'MALFORMED', 'SQUARE_OCCUPIED', 'NO_DISKS', 'EMPTY_SOURCE', 'BAD_COUNT', 'UNREACHABLE', 'KO'];
  for (const name of [...CLIENT_TYPES, ...SERVER_TYPES, ...ERROR_CODES, ...engineCodes]) {
    assert.ok(doc.includes('`' + name + '`'), `PROTOCOL.md does not mention \`${name}\``);
  }
});

test('PROTOCOL.md has a Lobby section that lists every lobby message type, error code and preset', () => {
  const doc = fs.readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8');
  const start = doc.indexOf('## Lobby');
  assert.ok(start >= 0, 'no "## Lobby" section');
  const next = doc.indexOf('\n## ', start + 1);
  const section = doc.slice(start, next < 0 ? undefined : next);
  for (const name of [...LOBBY_CLIENT_TYPES, ...LOBBY_SERVER_TYPES, ...LOBBY_ERROR_CODES, ...LOBBY_SHARED_CODES, ...LOBBY_PRESETS.map((p) => p.id)]) {
    assert.ok(section.includes('`' + name + '`'), `the Lobby section of PROTOCOL.md does not mention \`${name}\``);
  }
});

test('the game page contains the online client but none of the server code', () => {
  const html = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('class RemoteSession'));
  assert.ok(html.includes('class OnlineConnection'));
  assert.ok(html.includes('class LobbyConnection'));
  for (const serverOnly of ['class GameRoom', 'class GameHost', 'class Lobby ', 'class LobbyHost', 'createGameFlow', 'parseCreateRequest', 'makeGameId', 'cloudflare:workers']) {
    assert.ok(!html.includes(serverOnly), serverOnly);
  }
});

test('RemoteSession: nothing can be played while the socket is down; events are reported', () => {
  const seen = [];
  const { r, w } = game();
  r.session._onEvent = (msg) => seen.push(msg.type);
  r.session.setConnected(false);
  assert.equal(r.session.canMove('r'), false);
  assert.equal(r.session.submit('+a1').code, 'OFFLINE');
  assert.equal(r.session.resign('r'), false);
  r.session.setConnected(true);
  assert.ok(r.session.submit('+a1').ok);
  assert.ok(w.session.submit('+b1').ok);
  assert.ok(r.session.undo());
  w.session.answerTakeback(false);
  assert.deepEqual(seen, ['move', 'move', 'takebackOffered', 'takebackDeclined']);
});
