// Milestone 4: games that are abandoned or never start. Claim victory, abandonment of untimed games, aborting by a
// player and by the server's limits, and the spectator limit. Simulated clients, fake time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/room.js';
import { TIMERS, MAX_SPECTATORS } from '../src/protocol.js';
import { makeNet, TOKENS } from './helpers/net.js';

const MIN = 60000;

/** Red (A) and white (B) have joined; `plies` first moves are played. */
function started(options = {}, plies = 2) {
  const net = makeNet({ hostToken: TOKENS.a, ...options }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  const moves = ['+a1', '+b1', '+c1', '+d1'];
  for (let i = 0; i < plies; i++) net.deliver(net.room.receive(i % 2 ? 'B' : 'A', JSON.stringify({ type: 'move', notation: moves[i], ply: i + 1 }), net.now));
  return { net, r, w, room: net.room };
}

const claim = (c) => c.raw({ type: 'claimVictory' });

// ---------- claim victory -------------------------------------------------------------------------

test('claim victory: refused while the opponent is connected, too early, or before the game started', () => {
  const { net, r, w, room } = started();
  claim(r);
  assert.deepEqual(r.last('error'), { type: 'error', code: 'OPPONENT_CONNECTED', about: 'claimVictory' });
  net.advance(5000);
  w.close();
  const awayAt = net.now;
  assert.deepEqual(r.last('presence').away, { r: null, w: awayAt });
  assert.equal(room.claimableAt('r'), awayAt + TIMERS.claimAfterMs);
  net.advance(TIMERS.claimAfterMs - 1);
  claim(r);
  assert.equal(r.last('error').code, 'CLAIM_TOO_EARLY');
  assert.equal(room.result, null);

  const fresh = started({}, 1);
  fresh.w.close();
  fresh.net.advance(5 * MIN);
  claim(fresh.r);
  assert.equal(fresh.r.last('error').code, 'GAME_NOT_STARTED'); // fewer than 2 moves: abort instead
});

test('claim victory on time ends the game for the claimer, with reason "left"', () => {
  const { net, r, w, room } = started({ timeControl: { baseMs: 10 * MIN, incMs: 0 } });
  const s = net.connect('C', TOKENS.c);
  w.close();
  net.advance(TIMERS.claimAfterMs);
  s.raw({ type: 'claimVictory' });
  assert.equal(s.last('error').code, 'NOT_A_PLAYER');
  claim(r);
  assert.deepEqual(room.result, { winner: 'r', reason: 'left' });
  for (const c of [r, s]) assert.deepEqual(c.last('result').result, { winner: 'r', reason: 'left' });
  assert.equal(room.clock.stopped, true);
  claim(r);
  assert.equal(r.last('error').code, 'GAME_OVER');
});

test('claim victory after the opponent came back is refused; the countdown starts again when they leave again', () => {
  const { net, r, room } = started();
  net.clients.get('B').close();
  net.advance(TIMERS.claimAfterMs - 1000);
  const w2 = net.connect('B2', TOKENS.b); // white is back
  assert.deepEqual(r.last('presence').away, { r: null, w: null });
  net.advance(5000);
  claim(r);
  assert.equal(r.last('error').code, 'OPPONENT_CONNECTED');
  w2.close();
  const again = net.now;
  net.advance(TIMERS.claimAfterMs - 1);
  claim(r);
  assert.equal(r.last('error').code, 'CLAIM_TOO_EARLY');
  net.advance(1);
  assert.equal(room.claimableAt('r'), again + TIMERS.claimAfterMs);
  claim(r);
  assert.deepEqual(room.result, { winner: 'r', reason: 'left' });
});

test('a second tab of the leaving player keeps the seat connected; the last one closing starts the countdown', () => {
  const { net, r, room } = started();
  const w2 = net.connect('B2', TOKENS.b); // replaces B (same token): B is closed by the server
  assert.equal(net.closed.at(-1).to, 'B');
  net.advance(TIMERS.claimAfterMs);
  claim(r);
  assert.equal(r.last('error').code, 'OPPONENT_CONNECTED');
  w2.close();
  assert.equal(room.awaySince.w, net.now);
});

test('claim works in an untimed game and in a timed one; the clock still decides first', () => {
  const { net, r, room } = started({ timeControl: { baseMs: MIN, incMs: 0 } });
  net.clients.get('B').close();
  net.advance(MIN); // red's clock runs (white answered red's first move) and falls before the claim is possible
  claim(r);
  assert.deepEqual(room.result, { winner: 'w', reason: 'timeout' });
  assert.equal(r.last('error').code, 'GAME_OVER');
});

// ---------- abandonment ---------------------------------------------------------------------------

test('both players disconnected for 30 minutes in an untimed game: ended as abandoned, no winner', () => {
  const { net, r, w, room } = started();
  const s = net.connect('C', TOKENS.c);
  r.close();
  net.advance(10 * MIN);
  w.close(); // both are away from here
  assert.equal(room.wakeAt(), net.now + TIMERS.abandonAfterMs);
  net.advance(TIMERS.abandonAfterMs - 1);
  assert.deepEqual(net.tick(), []);
  net.advance(1);
  net.tick();
  assert.deepEqual(room.result, { winner: null, reason: 'abandoned' });
  assert.deepEqual(s.last('result').result, { winner: null, reason: 'abandoned' });
});

test('abandonment: one player coming back in time stops it; timed games are left to the clock', () => {
  const { net, r, w, room } = started();
  r.close();
  w.close();
  net.advance(TIMERS.abandonAfterMs - 1000);
  const r2 = net.connect('A2', TOKENS.a);
  net.advance(TIMERS.abandonAfterMs);
  net.tick();
  assert.equal(room.result, null);
  // red can claim now: white has been away for an hour
  r2.raw({ type: 'claimVictory' });
  assert.deepEqual(room.result, { winner: 'r', reason: 'left' });

  const timed = started({ timeControl: { baseMs: 120 * MIN, incMs: 0 } });
  timed.r.close();
  timed.w.close();
  timed.net.advance(TIMERS.abandonAfterMs + MIN);
  timed.net.tick();
  assert.equal(timed.room.result, null); // red's two hours are still running
  assert.equal(timed.room.wakeAt(), timed.room.deadline());
});

// ---------- abort ---------------------------------------------------------------------------------

test('abort: either player before the second move; no winner; the game cannot be continued', () => {
  for (const [plies, who] of [[0, 'A'], [0, 'B'], [1, 'A'], [1, 'B']]) {
    const { net, room } = started({}, plies);
    const c = net.clients.get(who);
    c.raw({ type: 'abort' });
    assert.deepEqual(room.result, { winner: null, reason: 'aborted' }, `${plies} ${who}`);
    for (const x of net.clients.values()) assert.deepEqual(x.last('result').result, { winner: null, reason: 'aborted' });
    const other = net.clients.get(who === 'A' ? 'B' : 'A');
    other.raw({ type: 'move', notation: '+e5', ply: plies + 1 });
    assert.equal(other.last('error').code, 'GAME_OVER');
  }
});

test('abort: refused after both players moved, and for spectators; allowed while waiting for the opponent', () => {
  const { net, r, room } = started();
  r.raw({ type: 'abort' });
  assert.equal(r.last('error').code, 'TOO_LATE_TO_ABORT');
  const s = net.connect('C', TOKENS.c);
  s.raw({ type: 'abort' });
  assert.equal(s.last('error').code, 'NOT_A_PLAYER');
  assert.equal(room.result, null);

  const alone = makeNet({ hostToken: TOKENS.a });
  const a = alone.connect('A', TOKENS.a);
  a.raw({ type: 'abort' });
  assert.deepEqual(alone.room.result, { winner: null, reason: 'aborted' });
});

test('a take-back that goes back before the second move makes the game abortable again', () => {
  const { net, r, w, room } = started({}, 3);
  r.raw({ type: 'takebackRequest' });
  w.raw({ type: 'takebackAnswer', accept: true });
  assert.equal(room.plies, 2);
  w.raw({ type: 'takebackRequest' }); // white takes back +b1 (red has not replied yet)
  r.raw({ type: 'takebackAnswer', accept: true });
  assert.equal(room.plies, 1);
  net.advance(1000);
  w.raw({ type: 'abort' });
  assert.deepEqual(room.result, { winner: null, reason: 'aborted' });
});

test('the server aborts a game whose second player never comes (1 hour)', () => {
  const net = makeNet({ hostToken: TOKENS.a }, 0);
  const a = net.connect('A', TOKENS.a);
  assert.equal(net.room.wakeAt(), TIMERS.noOpponentMs);
  net.advance(TIMERS.noOpponentMs - 1);
  assert.deepEqual(net.tick(), []);
  net.advance(1);
  net.tick();
  assert.deepEqual(net.room.result, { winner: null, reason: 'notStarted' });
  assert.deepEqual(a.last('result').result, { winner: null, reason: 'notStarted' });
  // whoever comes now cannot take the empty seat: the game is over, so it is a replay (milestone 7)
  const b = net.connect('B', TOKENS.b);
  assert.equal(b.last('snapshot'), undefined);
  assert.equal(b.last('error').code, 'GAME_FINISHED');
  assert.equal(net.room.seats.w, null);
  // the creator still gets the game
  a.raw({ type: 'move', notation: '+a1', ply: 1 });
  assert.equal(a.last('error').code, 'GAME_OVER');
});

test('the server aborts a game whose players do not make their first moves (10 minutes each)', () => {
  // red never moves: 10 minutes from when white joined
  const one = makeNet({ hostToken: TOKENS.a }, 0);
  one.connect('A', TOKENS.a);
  one.advance(20 * MIN);
  one.connect('B', TOKENS.b);
  assert.equal(one.room.wakeAt(), 30 * MIN);
  one.advance(TIMERS.noFirstMoveMs - 1);
  one.tick();
  assert.equal(one.room.result, null);
  one.advance(1);
  one.tick();
  assert.deepEqual(one.room.result, { winner: null, reason: 'notStarted' });

  // white never answers: 10 minutes from red's first move, even while connected
  const two = started({}, 1);
  two.net.advance(TIMERS.noFirstMoveMs - 1);
  two.r.raw({ type: 'sync' });
  assert.equal(two.room.result, null);
  two.net.advance(1);
  two.r.raw({ type: 'sync' }); // decided on any message too, before it is handled
  assert.deepEqual(two.room.result, { winner: null, reason: 'notStarted' });
  assert.equal(two.r.inbox.at(-2).type, 'result');

  // after the second move the limit no longer applies
  const three = started({}, 2);
  three.net.advance(3 * TIMERS.noFirstMoveMs);
  three.net.tick();
  assert.equal(three.room.result, null);
});

// ---------- connection limit ----------------------------------------------------------------------

test('at most MAX_SPECTATORS spectators; extra ones are refused with ROOM_FULL and closed with 4029', () => {
  const { net, room } = started({ maxSpectators: 2 });
  net.connect('S1', 'spectator-token-0001');
  const s2 = net.connect('S2', 'spectator-token-0002');
  const s3 = net.connect('S3', 'spectator-token-0003');
  assert.deepEqual(s3.last(), { type: 'error', code: 'ROOM_FULL', about: 'join' });
  assert.deepEqual(net.closed.at(-1), { to: 'S3', close: { code: 4029, reason: 'ROOM_FULL' } });
  assert.equal(room.connectionIds().length, 4);
  // players always get in, also on a new connection
  net.clients.get('A').close();
  const r2 = net.connect('A2', TOKENS.a);
  assert.equal(r2.last('snapshot').you, 'r');
  // a spectator reconnecting replaces its own connection and is let in
  const s2b = net.connect('S2b', 'spectator-token-0002');
  assert.equal(s2b.last('snapshot').you, 'spectator');
  void s2;
  assert.equal(new GameRoom().maxSpectators, MAX_SPECTATORS);
});
