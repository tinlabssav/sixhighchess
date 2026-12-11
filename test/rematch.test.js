// Milestone 4: rematch. Offer, accept (the host creates the new game with colours swapped), decline, expiry after
// 5 minutes or when a player leaves, spectators, no rematch after an abort. Simulated clients, fake time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GameRoom } from '../server/room.js';
import { TIMERS } from '../src/protocol.js';
import { makeNet, TOKENS } from './helpers/net.js';

const NEW_ID = 'k7m2p9q4r8s3';

/** A finished game: red (A) and white (B) played two moves, then white resigned. Spectator C watches. */
function finished(options = {}) {
  const net = makeNet({ hostToken: TOKENS.a, timeControl: { baseMs: 300000, incMs: 2000 }, config: { mode: 'sixth', winPoints: 4 }, ...options }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  const s = net.connect('C', TOKENS.c);
  r.raw({ type: 'move', notation: '+a1', ply: 1 });
  w.raw({ type: 'move', notation: '+b1', ply: 2 });
  w.raw({ type: 'resign' });
  assert.deepEqual(net.room.result, { winner: 'r', reason: 'resignation' });
  return { net, r, w, s, room: net.room };
}

test('rematch: offered by one, accepted by the other; the host is asked to create a game with colours swapped', () => {
  const { net, r, w, s, room } = finished();
  w.raw({ type: 'rematchOffer' });
  for (const c of [r, w, s]) assert.deepEqual(c.last(), { type: 'rematchOffered', by: 'w' });
  assert.deepEqual(room.snapshot('A', net.now).rematch, { by: 'w' });
  r.raw({ type: 'rematchAnswer', accept: true });
  assert.equal(net.created.length, 1);
  const options = net.created[0];
  assert.deepEqual(options.config, room.config);
  assert.deepEqual(options.timeControl, { baseMs: 300000, incMs: 2000 });
  assert.deepEqual(options.tokens, { r: TOKENS.b, w: TOKENS.a }); // white now plays red and moves first
  // while the game is being made, nothing else can happen to the offer
  w.raw({ type: 'rematchOffer' });
  assert.equal(w.last('error').code, 'REMATCH_PENDING');
  r.raw({ type: 'rematchAnswer', accept: false });
  assert.equal(r.last('error').code, 'REMATCH_PENDING');
  // the host made it: everyone is told where, spectators included
  net.deliver(room.rematchCreated(NEW_ID, net.now));
  for (const c of [r, w, s]) assert.deepEqual(c.last(), { type: 'rematch', id: NEW_ID });
  assert.equal(room.snapshot('C', net.now).next, NEW_ID);
  assert.equal(room.snapshot('C', net.now).rematch, null);
  r.raw({ type: 'rematchOffer' });
  assert.equal(r.last('error').code, 'REMATCH_STARTED');
  assert.deepEqual(room.rematchCreated('another1234x', net.now), []); // only once
});

test('the new game: both seats reserved for the two players, colours swapped, red to move, nobody else can sit', () => {
  const { net, r, room } = finished();
  r.raw({ type: 'rematchOffer' });
  net.clients.get('B').raw({ type: 'rematchAnswer', accept: true });
  const next = makeNet(net.created[0], net.now);
  const stranger = next.connect('X', TOKENS.d);
  assert.equal(stranger.last('snapshot').you, 'spectator');
  const oldWhite = next.connect('B', TOKENS.b);
  const oldRed = next.connect('A', TOKENS.a);
  assert.equal(oldWhite.last('snapshot').you, 'r');
  assert.equal(oldRed.last('snapshot').you, 'w');
  assert.deepEqual(oldRed.last('snapshot').config, room.config);
  assert.deepEqual(oldRed.last('snapshot').moves, []);
  assert.equal(oldWhite.session.submit('+c3').ok, true); // old white starts
  // the first-move limit runs from creation: both seats were taken at once
  assert.equal(next.room.turnStartedAt, net.now);
});

test('rematch: both offering at once counts as accepting', () => {
  const { net, r, w } = finished();
  r.raw({ type: 'rematchOffer' });
  w.raw({ type: 'rematchOffer' });
  assert.equal(net.created.length, 1);
  assert.deepEqual(net.created[0].tokens, { r: TOKENS.b, w: TOKENS.a });
  void r;
});

test('rematch: declined', () => {
  const { net, r, w, s, room } = finished();
  r.raw({ type: 'rematchOffer' });
  r.raw({ type: 'rematchOffer' });
  assert.equal(r.last('error').code, 'REMATCH_PENDING');
  r.raw({ type: 'rematchAnswer', accept: true });
  assert.equal(r.last('error').code, 'NO_REMATCH_PENDING'); // cannot accept your own offer
  w.raw({ type: 'rematchAnswer', accept: false });
  for (const c of [r, w, s]) assert.deepEqual(c.last(), { type: 'rematchDeclined', by: 'r' });
  assert.equal(room.rematch, null);
  assert.equal(net.created.length, 0);
  w.raw({ type: 'rematchAnswer', accept: true });
  assert.equal(w.last('error').code, 'NO_REMATCH_PENDING');
  // a new offer is possible after a refusal
  w.raw({ type: 'rematchOffer' });
  assert.deepEqual(r.last(), { type: 'rematchOffered', by: 'w' });
});

test('rematch offer expires after 5 minutes', () => {
  const { net, r, w, room } = finished();
  net.advance(1000);
  r.raw({ type: 'rematchOffer' });
  assert.equal(room.wakeAt(), net.now + TIMERS.rematchOfferMs);
  net.advance(TIMERS.rematchOfferMs - 1);
  assert.deepEqual(net.tick(), []);
  net.advance(1);
  net.tick();
  assert.deepEqual(w.last(), { type: 'rematchExpired', reason: 'time' });
  assert.equal(room.rematch, null);
  w.raw({ type: 'rematchAnswer', accept: true });
  assert.equal(w.last('error').code, 'NO_REMATCH_PENDING');
  assert.equal(room.wakeAt(), room.expiresAt());
});

test('rematch offer expires when either player leaves; it cannot be offered to an absent opponent', () => {
  for (const leaver of ['A', 'B']) {
    const { net, r, s, room } = finished();
    r.raw({ type: 'rematchOffer' });
    net.clients.get(leaver).close();
    assert.deepEqual(s.inbox.at(-2), { type: 'rematchExpired', reason: 'left' }, leaver);
    assert.equal(room.rematch, null);
  }
  const { net, r } = finished();
  net.clients.get('C').close(); // a spectator leaving changes nothing
  r.raw({ type: 'rematchOffer' });
  assert.equal(r.last().type, 'rematchOffered');
  net.clients.get('B').close();
  r.raw({ type: 'rematchOffer' });
  assert.equal(r.last('error').code, 'OPPONENT_AWAY');
});

test('rematch: not during a game, not for spectators, not after an aborted game', () => {
  const net = makeNet({ hostToken: TOKENS.a }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  const s = net.connect('C', TOKENS.c);
  r.raw({ type: 'rematchOffer' });
  assert.equal(r.last('error').code, 'GAME_NOT_OVER');
  r.raw({ type: 'abort' });
  w.raw({ type: 'rematchOffer' });
  assert.equal(w.last('error').code, 'GAME_ABORTED');
  s.raw({ type: 'rematchOffer' });
  assert.equal(s.last('error').code, 'NOT_A_PLAYER');

  const late = makeNet({ hostToken: TOKENS.a }, 0);
  const a = late.connect('A', TOKENS.a);
  late.advance(TIMERS.noOpponentMs);
  late.tick(); // aborted by the server
  a.raw({ type: 'rematchOffer' });
  assert.equal(a.last('error').code, 'GAME_ABORTED');
});

test('rematch after a game lost on time', () => {
  const net = makeNet({ timeControl: { baseMs: 10000, incMs: 0 } }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  r.raw({ type: 'move', notation: '+a1', ply: 1 });
  w.raw({ type: 'move', notation: '+b1', ply: 2 });
  net.advance(10000);
  net.tick();
  assert.equal(net.room.result.reason, 'timeout');
  r.raw({ type: 'rematchOffer' });
  w.raw({ type: 'rematchAnswer', accept: true });
  assert.equal(net.created.length, 1);
});

test('if the host cannot create the game, the players are told and the offer is gone', () => {
  const { net, r, w, s, room } = finished();
  r.raw({ type: 'rematchOffer' });
  w.raw({ type: 'rematchAnswer', accept: true });
  const sBefore = s.inbox.length;
  net.deliver(room.rematchFailed(net.now));
  for (const c of [r, w]) assert.deepEqual(c.last(), { type: 'error', code: 'REMATCH_FAILED', about: 'rematchAnswer' });
  assert.equal(s.inbox.length, sBefore);
  assert.equal(room.rematch, null);
  r.raw({ type: 'rematchOffer' });
  assert.equal(r.last().type, 'rematchOffered');
});

test('an accepted rematch that was never created (server restart) expires like an offer', () => {
  const { net, r, w, room } = finished();
  r.raw({ type: 'rematchOffer' });
  w.raw({ type: 'rematchAnswer', accept: true });
  const copy = GameRoom.fromJSON(JSON.parse(JSON.stringify(room.toJSON())));
  assert.equal(copy.rematch.creating, true);
  const out = copy.tick(net.now + TIMERS.rematchOfferMs);
  assert.deepEqual(out.map((o) => o.msg), [{ type: 'rematchExpired', reason: 'time' }]);
});

test('rematch tokens are only handed to the host, never sent to anyone', () => {
  const { net, r, w } = finished();
  r.raw({ type: 'rematchOffer' });
  w.raw({ type: 'rematchAnswer', accept: true });
  net.deliver(net.room.rematchCreated(NEW_ID, net.now));
  const all = JSON.stringify(net.log) + JSON.stringify(net.closed);
  for (const tok of Object.values(TOKENS)) assert.ok(!all.includes(tok), tok);
  assert.ok(JSON.stringify(net.created).includes(TOKENS.a));
});
