// Milestone 6 additions to GameRoom: what a listed game reports to the lobby (lobbyStatus), the seat held for a lobby
// claimant (reserveSeat), cancelling a listed game (cancelOpen), and stored data version 4 (version 3 still loads).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom, DATA_VERSION } from '../server/room.js';
import { makeNet, TOKENS } from './helpers/net.js';

const OPTIONS = { hostColor: 'r', hostToken: TOKENS.a, id: 'abcdefghijkm', listed: true, names: { r: 'Bálint', w: null } };

test('lobbyStatus: open until the second seat is taken or the game ends; tracks the creator\'s connection', () => {
  const net = makeNet(OPTIONS);
  assert.deepEqual(net.room.lobbyStatus(), { open: true, hostConnected: false });
  const a = net.connect('A', TOKENS.a);
  assert.deepEqual(net.room.lobbyStatus(), { open: true, hostConnected: true });
  a.close();
  assert.deepEqual(net.room.lobbyStatus(), { open: true, hostConnected: false });
  net.connect('A2', TOKENS.a);
  net.connect('B', TOKENS.b);
  assert.deepEqual(net.room.lobbyStatus(), { open: false, hostConnected: true });
  // ended without an opponent: closed too
  const net2 = makeNet(OPTIONS);
  const x = net2.connect('A', TOKENS.a);
  x.raw({ type: 'abort' });
  assert.equal(net2.room.lobbyStatus().open, false);
  assert.equal(net.room.listed, true);
  assert.equal(makeNet().room.listed, false);
});

test('reserveSeat: the empty seat waits for the claimant; others spectate until the hold runs out', () => {
  const net = makeNet(OPTIONS);
  net.connect('A', TOKENS.a);
  assert.equal(net.room.reserveSeat(TOKENS.b, net.now + 30000, net.now), true);
  const c = net.connect('C', TOKENS.c);
  assert.equal(c.last('snapshot').you, 'spectator');
  const b = net.connect('B', TOKENS.b);
  assert.equal(b.last('snapshot').you, 'w');
  assert.equal(net.room.reserved, null);
  // the game is no longer open: no more holds, and nobody can hold the creator's own seat
  assert.equal(net.room.reserveSeat(TOKENS.d, net.now + 30000, net.now), false);
  const net2 = makeNet(OPTIONS);
  assert.equal(net2.room.reserveSeat(TOKENS.a, net2.now + 30000, net2.now), false);
  assert.equal(net2.room.reserveSeat('bad', net2.now + 30000, net2.now), false);
});

test('reserveSeat: after the hold runs out, the next new token takes the seat; a newer hold replaces an older one', () => {
  const net = makeNet(OPTIONS);
  net.connect('A', TOKENS.a);
  net.room.reserveSeat(TOKENS.b, net.now + 30000, net.now);
  net.room.reserveSeat(TOKENS.c, net.now + 30000, net.now); // the lobby gave the game to someone else
  assert.equal(net.connect('B', TOKENS.b).last('snapshot').you, 'spectator');
  net.advance(30000);
  assert.equal(net.connect('D', TOKENS.d).last('snapshot').you, 'w');
});

test('cancelOpen: a listed game still waiting is aborted; a started one is not touched', () => {
  const net = makeNet(OPTIONS);
  const a = net.connect('A', TOKENS.a);
  net.deliver(net.room.cancelOpen(net.now));
  assert.equal(a.last('result').result.reason, 'aborted');
  const net2 = makeNet(OPTIONS);
  net2.connect('A', TOKENS.a);
  net2.connect('B', TOKENS.b);
  assert.deepEqual(net2.room.cancelOpen(net2.now), []);
  assert.equal(net2.room.result, null);
});

test('stored data version 4 keeps id, listing and hold; version 3 games still load (not listed)', () => {
  const net = makeNet(OPTIONS);
  net.connect('A', TOKENS.a);
  net.room.reserveSeat(TOKENS.b, net.now + 30000, net.now);
  const data = JSON.parse(JSON.stringify(net.room.toJSON()));
  assert.equal(data.v, DATA_VERSION);
  assert.equal(DATA_VERSION, 5);
  const copy = GameRoom.fromJSON(data);
  assert.equal(copy.id, 'abcdefghijkm');
  assert.equal(copy.listed, true);
  assert.deepEqual(copy.reserved, { token: TOKENS.b, until: net.now + 30000 });
  assert.deepEqual(copy.toJSON(), net.room.toJSON());
  const v3 = { ...data, v: 3 };
  delete v3.id;
  delete v3.listed;
  delete v3.reserved;
  const old = GameRoom.fromJSON(v3);
  assert.equal(old.listed, false);
  assert.equal(old.id, null);
  assert.equal(old.reserved, null);
  assert.equal(old.names.r, 'Bálint');
});
