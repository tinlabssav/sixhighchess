// Milestone 4: the client's estimate of the server clock (src/clock-sync.js) and the clocks RemoteSession shows,
// over a simulated network with delay and a local clock that is far off the server's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ClockSync } from '../src/clock-sync.js';
import { RemoteSession } from '../src/remote-session.js';

const CONFIG = { size: 5, disks: 13, mode: 'basic', winPoints: 6, drawOnThreefold: true, firstPlayer: 'r' };

test('ClockSync: bounds from stamped messages, the middle of the fastest ping', () => {
  const s = new ClockSync();
  assert.equal(s.offset, null);
  assert.equal(s.serverNow(100), 100);
  s.observe(5000, 1000); // stamped at server 5000, arrived at local 1000: offset >= 4000
  assert.equal(s.offset, 4000);
  s.sample(2000, 6100, 2200); // rtt 200: offset in [3900, 4100], middle 4000
  assert.equal(s.rtt, 200);
  assert.equal(s.offset, 4000);
  s.sample(3000, 7090, 3100); // rtt 100 is better: middle 4040, upper bound 4090
  assert.equal(s.rtt, 100);
  assert.equal(s.offset, 4040);
  s.observe(8100, 4040); // proves offset >= 4060
  assert.equal(s.offset, 4060);
  assert.equal(s.serverNow(10000), 14060);
  s.sample(5000, 1, 4000); // answer before the question: ignored
  assert.equal(s.rtt, 100);
});

/**
 * A session whose local clock reads `skew` ms less than the server's, with one-way delays `up` (to the server) and
 * `down`. Each step: server time advances; messages are stamped on the server and arrive `down` ms later.
 */
function network({ skew, up, down }) {
  const net = { server: 1_000_000, pings: [] };
  net.local = () => net.server - skew;
  const session = new RemoteSession({ send: (m) => (m.type === 'ping' ? net.pings.push({ id: m.id, at: net.server + up }) : null), now: () => net.local() });
  net.session = session;
  /** Server stamps `msg` now; it arrives `down` ms later. */
  net.fromServer = (msg) => {
    const stamped = { ...msg, serverTime: net.server };
    net.server += down;
    session.onMessage(stamped, net.local());
  };
  net.ping = () => {
    session.measure();
    const p = net.pings.shift();
    net.server = p.at; // arrives at the server
    net.fromServer({ type: 'pong', id: p.id });
  };
  return net;
}

function snapshot(left, running) {
  return { type: 'snapshot', config: CONFIG, timeControl: { baseMs: 300000, incMs: 0 }, moves: ['+a1', '+b1'], clock: { left, running },
    result: null, you: 'w', seats: { r: 'connected', w: 'connected' }, away: { r: null, w: null }, spectators: 0, takeback: null, rematch: null, next: null, claimAfterMs: 120000 };
}

test('clocks match the server despite a 150 ms delay and a local clock 10 minutes off', () => {
  for (const [up, down] of [[150, 150], [80, 220], [220, 80]]) {
    const net = network({ skew: 600000, up, down });
    for (let i = 0; i < 3; i++) net.ping();
    // red's clock: 200000 ms left at the server's stamp, counting down
    const stampedAt = net.server;
    net.fromServer(snapshot({ r: 200000, w: 250000 }, 'r'));
    net.server += 1234;
    const truth = 200000 - (net.server - stampedAt);
    const shown = net.session.timeLeft('r');
    assert.ok(Math.abs(shown - truth) <= Math.abs(up - down) / 2 + 1, `up ${up} down ${down}: shown ${shown}, server ${truth}`);
    assert.equal(net.session.timeLeft('w'), 250000); // not running: exactly the server's value
    assert.equal(net.session.timeSync.rtt, up + down);
  }
});

test('without any ping the error is at most the one-way delay (the old behaviour), never negative time', () => {
  const net = network({ skew: -42, up: 150, down: 150 });
  const stampedAt = net.server;
  net.fromServer(snapshot({ r: 1000, w: 1000 }, 'r'));
  const truth = 1000 - (net.server - stampedAt);
  assert.ok(Math.abs(net.session.timeLeft('r') - truth) <= 150);
  net.server += 5000;
  assert.equal(net.session.timeLeft('r'), 0);
});
