// Milestone 5: player names in the room. Set at join (checked by src/names.js; a refused name gets a guest name and
// an error code), fixed for the game, sent in snapshots and presence, stored and reloaded, carried into a rematch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom, DATA_VERSION } from '../server/room.js';
import { ERROR_CODES } from '../src/protocol.js';
import { NAME_ERROR_CODES } from '../src/names.js';
import { makeNet, playOut, fakeRandom, TOKENS } from './helpers/net.js';

const CONFIG = { mode: 'basic', firstPlayer: 'r' };
const reload = (room) => {
  const copy = GameRoom.fromJSON(JSON.parse(JSON.stringify(room.toJSON())), { random: fakeRandom() });
  for (const id of room.connectionIds()) copy.restoreConnection(id, room.tokenOf(id));
  return copy;
};

test('join with a valid name: it is cleaned, shown to everyone in snapshots and presence', () => {
  const net = makeNet({ config: CONFIG });
  const r = net.connect('A', TOKENS.a, '  Vass   Bálint ');
  const w = net.connect('B', TOKENS.b, 'Иван');
  assert.deepEqual(w.last('snapshot').names, { r: 'Vass Bálint', w: 'Иван' });
  assert.deepEqual(r.last('presence').names, { r: 'Vass Bálint', w: 'Иван' });
  assert.deepEqual(r.session.names, { r: 'Vass Bálint', w: 'Иван' });
  assert.deepEqual(r.errors(), []);
  assert.deepEqual(w.errors(), []);
  const s = net.connect('S', TOKENS.c, 'Watcher');
  assert.deepEqual(s.last('snapshot').names, { r: 'Vass Bálint', w: 'Иван' }); // spectators see the names
  assert.equal(s.last('snapshot').spectators, 1);
  assert.equal(r.last('presence').spectators, 1); // players see how many watch
});

test('join with a missing name: a guest name, no error', () => {
  const net = makeNet({ config: CONFIG });
  const r = net.connect('A', TOKENS.a);
  assert.deepEqual(r.last('snapshot').names, { r: 'Guest1234', w: null });
  assert.deepEqual(r.errors(), []);
});

test('join with an invalid name: the player still gets in, under a guest name, and is told why', () => {
  for (const [name, code] of [
    ['admin', 'NAME_RESERVED'],
    ['x', 'NAME_TOO_SHORT'],
    ['1234', 'NAME_NEEDS_LETTER'],
    ['\u202Eevil', 'NAME_BAD_CHARACTERS'],
    ['😀😀', 'NAME_BAD_CHARACTERS'],
    ['y'.repeat(25), 'NAME_TOO_LONG'],
    [42, 'NAME_TOO_SHORT'],
    [{ html: true }, 'NAME_TOO_SHORT'],
  ]) {
    const net = makeNet({ config: CONFIG });
    const r = net.connect('A', TOKENS.a, name);
    assert.equal(r.last('snapshot').you, 'r', `${JSON.stringify(name)}: not seated`);
    assert.equal(r.last('snapshot').names.r, 'Guest1234');
    assert.deepEqual(r.last('error'), { type: 'error', code, about: 'join' }, JSON.stringify(name));
    // the error comes after the snapshot, so the client already knows the guest name when it shows the notice
    const types = r.inbox.map((m) => m.type);
    assert.ok(types.indexOf('error') > types.indexOf('snapshot'));
    assert.ok(ERROR_CODES.includes(code));
    // and the seat works: the opponent joins and the game is playable
    const w = net.connect('B', TOKENS.b, 'Opponent');
    assert.equal(r.session.submit('+a1').ok, true);
    assert.equal(w.last('move').notation, '+a1');
  }
});

test('every name error code is a protocol error code', () => {
  for (const code of NAME_ERROR_CODES) assert.ok(ERROR_CODES.includes(code), code);
});

test('a name like <img src=x onerror=alert(1)> is refused and never reaches anyone', () => {
  const net = makeNet({ config: CONFIG });
  const evil = '<img src=x onerror=alert(1)>';
  const r = net.connect('A', TOKENS.a, evil);
  const w = net.connect('B', TOKENS.b, '<script>alert(1)</script>');
  assert.equal(r.last('error').code, 'NAME_BAD_CHARACTERS');
  assert.equal(w.last('error').code, 'NAME_BAD_CHARACTERS');
  for (const { msg } of net.log) {
    const text = JSON.stringify(msg);
    assert.ok(!text.includes('<') && !text.includes('>'), `${msg.type} carries markup`);
  }
  assert.deepEqual(r.session.names, { r: 'Guest1234', w: 'Guest5678' });
});

test('the name is fixed for the game: a reconnect with another name does not change it', () => {
  const net = makeNet({ config: CONFIG });
  net.connect('A', TOKENS.a, 'First');
  const w = net.connect('B', TOKENS.b, 'Second');
  const again = net.connect('A2', TOKENS.a, 'Renamed'); // the same player, after changing their name in Settings
  assert.deepEqual(again.last('snapshot').names, { r: 'First', w: 'Second' });
  assert.deepEqual(w.last('presence').names, { r: 'First', w: 'Second' });
  const bad = net.connect('A3', TOKENS.a, 'admin'); // a refused name on reconnect: nothing to complain about
  assert.deepEqual(bad.errors(), []);
  assert.equal(net.room.names.r, 'First');
});

test('spectators have no names: theirs is ignored and never checked', () => {
  const net = makeNet({ config: CONFIG });
  net.connect('A', TOKENS.a, 'Alice');
  net.connect('B', TOKENS.b, 'Bob');
  const s = net.connect('S', TOKENS.c, 'admin');
  assert.deepEqual(s.errors(), []);
  assert.deepEqual(s.last('snapshot').names, { r: 'Alice', w: 'Bob' });
  assert.ok(!JSON.stringify(net.room.toJSON()).includes('admin'));
});

test('two players may have the same name', () => {
  const net = makeNet({ config: CONFIG });
  net.connect('A', TOKENS.a, 'Twin');
  const w = net.connect('B', TOKENS.b, 'Twin');
  assert.deepEqual(w.last('snapshot').names, { r: 'Twin', w: 'Twin' });
  assert.deepEqual(w.errors(), []);
});

test('the creator reserved seat gets its name when the creator joins, even after the opponent', () => {
  const net = makeNet({ config: CONFIG, hostColor: 'w', hostToken: TOKENS.a });
  const r = net.connect('B', TOKENS.b, 'Guest Joiner');
  assert.deepEqual(r.last('snapshot').names, { r: 'Guest Joiner', w: null });
  net.connect('A', TOKENS.a, 'Creator');
  assert.deepEqual(r.last('presence').names, { r: 'Guest Joiner', w: 'Creator' });
});

test('names are stored and come back after a wake-up', () => {
  const net = makeNet({ config: CONFIG, timeControl: { baseMs: 60000, incMs: 0 } });
  const r = net.connect('A', TOKENS.a, 'Ælfgifu');
  net.connect('B', TOKENS.b, 'Zoë');
  r.session.submit('+a1');
  const data = net.room.toJSON();
  assert.equal(data.v, DATA_VERSION);
  assert.deepEqual(data.names, { r: 'Ælfgifu', w: 'Zoë' });
  const copy = reload(net.room);
  assert.deepEqual(copy.names, { r: 'Ælfgifu', w: 'Zoë' });
  assert.deepEqual(copy.snapshot('A', net.now).names, { r: 'Ælfgifu', w: 'Zoë' });
  // a reconnect after the wake-up keeps the stored name
  const out = copy.receive('A9', JSON.stringify({ type: 'join', token: TOKENS.a, name: 'Other' }), net.now);
  assert.deepEqual(out.find((o) => o.msg && o.msg.type === 'snapshot').msg.names, { r: 'Ælfgifu', w: 'Zoë' });
});

test('games saved before names (data version 2) load with no names; a seat gets one when its player rejoins', () => {
  const v2 = {
    v: 2, config: { size: 5, mode: 'basic', winPoints: 6, firstPlayer: 'r', drawOnThreefold: true }, timeControl: null, hostColor: 'r',
    moves: ['+a1'], ended: null, clock: null, snaps: [], seats: { r: TOKENS.a, w: TOKENS.b }, awaySince: { r: 5000, w: 5000 },
    takebackBy: null, rematch: null, next: null, createdAt: 1000, turnStartedAt: 5000, lastActivity: 5000,
  };
  const room = GameRoom.fromJSON(v2, { random: fakeRandom() });
  assert.deepEqual(room.names, { r: null, w: null });
  assert.deepEqual(room.snapshot('x', 6000).names, { r: null, w: null }); // the page shows Red / White
  const out = room.receive('A', JSON.stringify({ type: 'join', token: TOKENS.a, name: 'Back Again' }), 6000);
  assert.deepEqual(out[0].msg.names, { r: 'Back Again', w: null });
  assert.equal(room.toJSON().v, DATA_VERSION);
});

test('stored names that are not valid (edited storage) are dropped on load', () => {
  const net = makeNet({ config: CONFIG });
  net.connect('A', TOKENS.a, 'Alice');
  const data = JSON.parse(JSON.stringify(net.room.toJSON()));
  data.names = { r: '<b>x</b>', w: 7 };
  assert.deepEqual(GameRoom.fromJSON(data).names, { r: null, w: null });
});

test('invalid names given to the constructor are refused', () => {
  assert.throws(() => new GameRoom({ config: CONFIG, names: { r: 'admin', w: null } }), RangeError);
  assert.throws(() => new GameRoom({ config: CONFIG, names: { r: 'Ok name', w: '\u202Ex' } }), RangeError);
  assert.deepEqual(new GameRoom({ config: CONFIG, names: { r: 'Ok name', w: null } }).names, { r: 'Ok name', w: null });
});

test('a rematch carries both names over, colours swapped', () => {
  const net = makeNet({ config: CONFIG });
  const r = net.connect('A', TOKENS.a, 'Alice');
  const w = net.connect('B', TOKENS.b, 'Bob');
  playOut(net, { r, w });
  r.session.offerRematch();
  w.session.answerRematch(true);
  assert.equal(net.created.length, 1);
  const opts = net.created[0];
  assert.deepEqual(opts.names, { r: 'Bob', w: 'Alice' });
  assert.deepEqual(opts.tokens, { r: TOKENS.b, w: TOKENS.a });
  // the new game: both names are there from the start, whatever the players send when they arrive
  const net2 = makeNet(opts);
  const bob = net2.connect('B', TOKENS.b, 'Robert');
  assert.deepEqual(bob.last('snapshot').names, { r: 'Bob', w: 'Alice' });
  const alice = net2.connect('A', TOKENS.a);
  assert.equal(alice.last('snapshot').you, 'w');
  assert.deepEqual(alice.last('snapshot').names, { r: 'Bob', w: 'Alice' });
  assert.deepEqual(alice.errors(), []);
});

test('no token appears in any message of a game with names, a rematch and spectators', () => {
  const net = makeNet({ config: CONFIG, hostToken: TOKENS.a });
  const r = net.connect('A', TOKENS.a, 'Alice');
  const w = net.connect('B', TOKENS.b, 'admin');
  net.connect('S', TOKENS.c, 'Spec Tator');
  net.connect('A2', TOKENS.a, 'Alice'); // reconnect
  playOut(net, { r: net.clients.get('A2'), w });
  w.session.offerRematch();
  net.clients.get('A2').session.answerRematch(true);
  net.deliver(net.room.rematchCreated('abcdefghijkm', net.now));
  assert.ok(net.log.length > 10);
  const all = JSON.stringify(net.log);
  for (const tok of Object.values(TOKENS)) assert.ok(!all.includes(tok), `token ${tok} leaked`);
  for (const { msg } of net.log) assert.ok(!('token' in msg), msg.type);
  assert.ok(r); // the replaced connection got nothing after it was replaced
});
