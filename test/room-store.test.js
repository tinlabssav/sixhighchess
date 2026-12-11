// Milestone 3 additions to GameRoom: the creator's reserved seat, waiting for the opponent, storing and reloading
// a room (wake-up after the host unloaded it), expiry and the wake-up time, and that tokens never leak.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom, EXPIRY_MS } from '../server/room.js';
import { makeNet, TOKENS } from './helpers/net.js';

const reload = (room) => {
  const copy = GameRoom.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));
  for (const id of room.connectionIds()) copy.restoreConnection(id, room.tokenOf(id));
  return copy;
};

test('the creator token has its seat reserved, whoever joins first', () => {
  const net = makeNet({ hostColor: 'w', hostToken: TOKENS.a });
  const b = net.connect('B', TOKENS.b); // the opponent opens the link before the creator's page connects
  assert.equal(b.last('snapshot').you, 'r');
  assert.deepEqual(b.last('snapshot').seats, { r: 'connected', w: 'away' });
  const a = net.connect('A', TOKENS.a);
  assert.equal(a.last('snapshot').you, 'w');
  const c = net.connect('C', TOKENS.c);
  assert.equal(c.last('snapshot').you, 'spectator');
  assert.throws(() => new GameRoom({ hostToken: 'short' }), RangeError);
});

test('nothing can be played until the second seat is taken', () => {
  const net = makeNet({ hostColor: 'r', hostToken: TOKENS.a, timeControl: { baseMs: 60000, incMs: 0 } });
  const a = net.connect('A', TOKENS.a);
  assert.deepEqual(a.last('snapshot').seats, { r: 'connected', w: 'empty' });
  a.raw({ type: 'move', notation: '+a1', ply: 1 });
  assert.deepEqual(a.last(), { type: 'error', code: 'WAITING_FOR_OPPONENT', about: 'move' });
  a.raw({ type: 'resign' });
  assert.deepEqual(a.last(), { type: 'error', code: 'WAITING_FOR_OPPONENT', about: 'resign' });
  net.advance(3600000);
  assert.deepEqual(net.tick(), []); // no clock runs while waiting
  const b = net.connect('B', TOKENS.b);
  assert.deepEqual(a.last('presence').seats, { r: 'connected', w: 'connected' });
  assert.ok(a.session.submit('+a1').ok);
  assert.ok(b.session.submit('+b1').ok);
  assert.deepEqual(net.room.moves, ['+a1', '+b1']);
});

test('wake-up: a room rebuilt from its stored data gives identical snapshots and plays on identically', () => {
  const tc = { baseMs: 60000, incMs: 2000 };
  const net = makeNet({ config: { mode: 'sixth', winPoints: 4 }, timeControl: tc, hostColor: 'w', hostToken: TOKENS.b });
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  const s = net.connect('C', TOKENS.c);
  for (const [c, m] of [[r, '+a1'], [w, '+b1'], [r, '+c1'], [w, 'a1-b1'], [r, '+e5']]) {
    net.advance(1700);
    assert.ok(c.session.submit(m).ok, m);
  }
  net.advance(900);
  assert.ok(w.session.undo()); // white asks to take back a1-b1 (and red's reply); the open request is stored too
  net.advance(4321);
  const room = net.room;
  const copy = reload(room);
  for (const id of ['A', 'B', 'C']) assert.deepEqual(copy.snapshot(id, net.now), room.snapshot(id, net.now), id);
  assert.deepEqual(copy.toJSON(), room.toJSON());
  assert.equal(copy.wakeAt(), room.wakeAt());
  // the same messages give the same answers in both rooms
  const script = [
    ['A', { type: 'takebackAnswer', accept: true }],
    ['B', { type: 'move', notation: '+d4', ply: 4 }],
    ['A', { type: 'move', notation: '+d5', ply: 5 }],
    ['C', { type: 'move', notation: '+e1', ply: 6 }],
    ['B', { type: 'resign' }],
  ];
  for (const [id, msg] of script) {
    net.advance(1111);
    assert.deepEqual(copy.receive(id, JSON.stringify(msg), net.now), room.receive(id, JSON.stringify(msg), net.now), JSON.stringify(msg));
  }
  assert.deepEqual(copy.toJSON(), room.toJSON());
  assert.deepEqual(copy.result, { winner: 'r', reason: 'resignation' });
  void s;
});

test('wake-up of a finished game and of an untimed game', () => {
  const net = makeNet({ timeControl: { baseMs: 10000, incMs: 0 } });
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  r.session.submit('+a1');
  w.session.submit('+b1');
  net.advance(10000);
  net.tick();
  const copy = reload(net.room);
  assert.deepEqual(copy.snapshot('A', net.now + 5000), net.room.snapshot('A', net.now + 5000));
  assert.deepEqual(copy.result, { winner: 'w', reason: 'timeout' });

  const net2 = makeNet();
  net2.connect('A', TOKENS.a).session.submit('+c3');
  net2.connect('B', TOKENS.b);
  assert.deepEqual(reload(net2.room).snapshot('B', 5), net2.room.snapshot('B', 5));
  assert.throws(() => GameRoom.fromJSON({ v: 99 }), RangeError);
});

test('revision grows with every change to store, not with pings, refusals or leaving', () => {
  const net = makeNet();
  const room = net.room;
  const r = net.connect('A', TOKENS.a);
  const rev1 = room.revision;
  assert.ok(rev1 > 0);
  r.raw({ type: 'ping' });
  r.raw({ type: 'sync' });
  r.raw({ type: 'move', notation: '+a1', ply: 1 }); // refused: waiting
  assert.equal(room.revision, rev1);
  const w = net.connect('B', TOKENS.b);
  const rev2 = room.revision;
  assert.ok(rev2 > rev1);
  r.session.submit('+a1');
  assert.ok(room.revision > rev2);
  const rev3 = room.revision;
  w.close();
  assert.equal(room.revision, rev3);
});

test('expiry after 7 days without activity; wakeAt is the flag fall or the expiry', () => {
  const net = makeNet({ timeControl: { baseMs: 60000, incMs: 0 } }, 0);
  const room = net.room;
  assert.equal(room.wakeAt(), EXPIRY_MS); // nothing runs yet
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  net.advance(1000);
  r.session.submit('+a1');
  w.session.submit('+b1');
  assert.equal(room.wakeAt(), 1000 + 60000); // red's flag
  net.advance(30000);
  r.session.submit('+c1');
  assert.equal(room.wakeAt(), 31000 + 60000); // white's flag
  w.session.resign('w');
  assert.equal(room.wakeAt(), 31000 + EXPIRY_MS); // game over: only the expiry is left
  assert.equal(room.isExpired(31000 + EXPIRY_MS - 1), false);
  assert.equal(room.isExpired(31000 + EXPIRY_MS), true);
});

test('tokens never appear in any message, to players or spectators', () => {
  const net = makeNet({ hostToken: TOKENS.a, timeControl: { baseMs: 60000, incMs: 1000 } });
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  const s = net.connect('C', TOKENS.c);
  r.session.submit('+a1');
  w.session.submit('+b1');
  r.session.undo();
  w.session.answerTakeback(false);
  r.raw({ type: 'ping', id: 1 });
  s.raw({ type: 'move', notation: '+c1', ply: 2 });
  net.connect('A2', TOKENS.a); // reconnect replaces A
  w.close();
  net.connect('B2', TOKENS.b);
  net.advance(120000);
  net.tick();
  assert.ok(net.log.length > 20);
  const all = JSON.stringify(net.log) + JSON.stringify(net.closed);
  for (const tok of Object.values(TOKENS)) assert.ok(!all.includes(tok), `token ${tok} leaked`);
  // and no message has a field that could carry one
  for (const { msg } of net.log) assert.ok(!('token' in msg) && !JSON.stringify(msg).includes('token'), msg.type);
});
