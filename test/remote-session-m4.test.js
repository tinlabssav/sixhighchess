// Milestone 4 on the client: RemoteSession's abort, claim-victory countdown and rematch, played against the real
// GameRoom through simulated clients (test/helpers/net.js), with fake time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TIMERS } from '../src/protocol.js';
import { makeNet, TOKENS } from './helpers/net.js';

function players(options = {}) {
  const net = makeNet({ hostToken: TOKENS.a, ...options }, 0);
  const r = net.connect('A', TOKENS.a);
  const w = net.connect('B', TOKENS.b);
  return { net, r, w, room: net.room };
}

test('abort is offered until both players have moved, then no more', () => {
  const { r, w, room } = players();
  assert.equal(r.session.canAbort, true);
  assert.ok(r.session.submit('+a1').ok);
  assert.equal(w.session.canAbort, true);
  assert.ok(w.session.submit('+b1').ok);
  assert.equal(r.session.canAbort, false);
  assert.equal(r.session.abort(), false);
  assert.equal(room.result, null);

  const fresh = players();
  assert.ok(fresh.w.session.abort());
  assert.deepEqual(fresh.r.session.state.result, { winner: null, reason: 'aborted' });
  assert.equal(fresh.r.session.aborted, true);
  assert.equal(fresh.r.session.canOfferRematch, false);
  assert.equal(fresh.r.session.canAbort, false);
});

test('claim countdown: none while connected, counts down on the server clock, resets when the opponent returns', () => {
  const { net, r, w, room } = players();
  r.session.submit('+a1');
  w.session.submit('+b1');
  assert.equal(r.session.claimIn(), null);
  net.advance(1000);
  w.close();
  assert.equal(r.session.claimIn(), TIMERS.claimAfterMs);
  net.advance(37000);
  assert.equal(r.session.claimIn(), TIMERS.claimAfterMs - 37000);
  assert.equal(r.session.claimVictory(), false); // too early: nothing is sent
  const w2 = net.connect('B2', TOKENS.b);
  assert.equal(r.session.claimIn(), null);
  assert.equal(w2.session.claimIn(), null);
  w2.close();
  net.advance(TIMERS.claimAfterMs);
  assert.equal(r.session.claimIn(), 0);
  assert.ok(r.session.claimVictory());
  assert.deepEqual(room.result, { winner: 'r', reason: 'left' });
  assert.deepEqual(r.session.state.result, { winner: 'r', reason: 'left' });
  assert.equal(r.session.claimIn(), null);
});

test('claim countdown: not before the game started, not for spectators', () => {
  const { net, r, w } = players();
  const s = net.connect('C', TOKENS.c);
  r.session.submit('+a1');
  w.close();
  net.advance(10 * 60000 - 1);
  assert.equal(r.session.claimIn(), null);
  assert.equal(s.session.claimIn(), null);
});

test('rematch through the sessions: offer, decline, offer again, accept, everyone learns the new id', () => {
  const { net, r, w, room } = players();
  const s = net.connect('C', TOKENS.c);
  assert.equal(r.session.canOfferRematch, false); // the game is running
  r.session.submit('+a1');
  w.session.submit('+b1');
  r.session.resign('r');
  assert.equal(r.session.canOfferRematch, true);
  assert.equal(s.session.canOfferRematch, false);
  assert.ok(r.session.offerRematch());
  assert.deepEqual(w.session.rematch, { by: 'r' });
  assert.deepEqual(s.session.rematch, { by: 'r' });
  assert.equal(r.session.canOfferRematch, false); // already offered
  assert.equal(r.session.answerRematch(true), false); // not your own offer
  assert.ok(w.session.answerRematch(false));
  assert.equal(r.session.rematch, null);
  assert.ok(w.session.offerRematch());
  assert.ok(r.session.answerRematch(true));
  assert.equal(net.created.length, 1);
  net.deliver(room.rematchCreated('n3wgame2xyzq', net.now));
  for (const c of [r, w, s]) assert.equal(c.session.next, 'n3wgame2xyzq');
  assert.equal(r.session.canOfferRematch, false);
  // a player whose page connects later learns it from the snapshot
  r.close();
  const back = net.connect('R2', TOKENS.a);
  assert.equal(back.session.next, 'n3wgame2xyzq');
  // someone who did not play gets no snapshot of a finished game (milestone 7: a replay over HTTP, without `next`)
  const late = net.connect('D', TOKENS.d);
  assert.equal(late.session.ready, false);
  assert.equal(late.last('error').code, 'GAME_FINISHED');
});

test('rematch through the sessions: expiry and an opponent leaving clear the offer', () => {
  const { net, r, w } = players();
  r.session.submit('+a1');
  w.session.submit('+b1');
  w.session.resign('w');
  r.session.offerRematch();
  net.advance(TIMERS.rematchOfferMs);
  net.tick();
  assert.equal(w.session.rematch, null);
  r.session.offerRematch();
  assert.deepEqual(w.session.rematch, { by: 'r' });
  w.close();
  assert.equal(r.session.rematch, null);
  assert.equal(r.session.canOfferRematch, false); // the opponent is not connected
});
