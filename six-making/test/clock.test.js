import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE_MINUTES, INCREMENT_SECONDS, Clock, clockConfig, formatBase, parseNumber, nearestIndex, formatControl } from '../src/clock.js';
import { LocalSession } from '../src/session.js';

test('allowed values are exactly the agreed lists', () => {
  assert.equal(BASE_MINUTES.length, 40);
  assert.equal(INCREMENT_SECONDS.length, 33);
  assert.deepEqual(BASE_MINUTES.slice(0, 6), [0, 0.25, 0.5, 0.75, 1, 2]);
  assert.equal(BASE_MINUTES[BASE_MINUTES.length - 1], 180);
  assert.deepEqual(INCREMENT_SECONDS.slice(-5), [60, 90, 120, 150, 180]);
  assert.ok(BASE_MINUTES.every((v, i) => i === 0 || v > BASE_MINUTES[i - 1]));
});

test('parsing, snapping and formatting', () => {
  assert.equal(parseNumber('1/4'), 0.25);
  assert.equal(parseNumber('¼'), 0.25);
  assert.equal(parseNumber('1½'), 1.5);
  assert.equal(parseNumber('0,5'), 0.5);
  assert.ok(Number.isNaN(parseNumber('abc')));
  assert.equal(BASE_MINUTES[nearestIndex(BASE_MINUTES, 22)], 20);
  assert.equal(BASE_MINUTES[nearestIndex(BASE_MINUTES, 23)], 25);
  assert.equal(BASE_MINUTES[nearestIndex(BASE_MINUTES, 0.3)], 0.25);
  assert.equal(formatBase(0.75), '¾');
  assert.equal(formatControl(5, 3), '5+3');
  assert.equal(clockConfig(0, 0), null);
  assert.deepEqual(clockConfig(1, 2), { baseMs: 60000, incMs: 2000 });
});

test('clocks start after both first moves; first moves are free; later moves add the increment', () => {
  const c = new Clock({ baseMs: 60000, incMs: 2000 }, 0);
  assert.equal(c.timeLeft('r', 5000), 60000);
  c.onMove('r', 3000); // free
  assert.equal(c.running, null);
  c.onMove('w', 8000); // free, now r's clock starts
  assert.equal(c.running, 'r');
  assert.equal(c.timeLeft('r', 13000), 55000);
  assert.equal(c.timeLeft('w', 13000), 60000);
  c.onMove('r', 13000); // 5 s used, +2 s
  assert.equal(c.timeLeft('r', 13000), 57000);
  assert.equal(c.running, 'w');
  assert.equal(c.timeLeft('w', 20000), 53000);
});

test('base 0 starts with the increment; flagging; pause and stop', () => {
  const c = new Clock({ baseMs: 0, incMs: 3000 }, 0);
  assert.equal(c.timeLeft('w', 0), 3000);
  c.onMove('r', 0);
  c.onMove('w', 0);
  assert.equal(c.flagged(2999), null);
  assert.equal(c.flagged(3000), 'r');
  c.pause(1000);
  assert.equal(c.timeLeft('r', 9000), 2000);
  assert.equal(c.flagged(9000), null);
  c.resume(9000);
  assert.equal(c.timeLeft('r', 9500), 1500);
  c.stop(10000);
  assert.equal(c.timeLeft('r', 99999), 1000);
});

function timed(clock) {
  let t = 0;
  const s = new LocalSession({}, { clock, now: () => t });
  return { s, at: (ms) => (t = ms) };
}

test('session: running out of time ends the game and blocks moves', () => {
  const { s, at } = timed({ baseMs: 10000, incMs: 0 });
  assert.ok(s.submit('+a1').ok);
  assert.ok(s.submit('+b1').ok);
  at(9999);
  assert.equal(s.tick(), false);
  at(10000);
  assert.equal(s.tick(), true);
  assert.deepEqual(s.state.result, { winner: 'w', reason: 'timeout' });
  assert.equal(s.submit('+c1').code, 'GAME_OVER');
  assert.equal(s.moves.length, 2);
  assert.equal(s.timeLeft('r'), 0);
});

test('session: a move submitted after time ran out is refused and loses', () => {
  const { s, at } = timed({ baseMs: 5000, incMs: 0 });
  s.submit('+a1');
  s.submit('+b1');
  at(6000);
  assert.equal(s.submit('+c1').ok, false);
  assert.equal(s.state.result.reason, 'timeout');
  assert.equal(s.state.result.winner, 'w');
});

test('session: resignation; take-back restores the result and the clocks', () => {
  const { s, at } = timed({ baseMs: 60000, incMs: 1000 });
  s.submit('+a1');
  s.submit('+b1');
  at(4000);
  s.submit('+c1'); // red used 4 s, +1 s
  assert.equal(s.timeLeft('r'), 57000);
  at(9000);
  assert.ok(s.resign('w'));
  assert.deepEqual(s.state.result, { winner: 'r', reason: 'resignation' });
  assert.equal(s.resign('r'), false);
  assert.ok(s.undo()); // takes back the resignation only
  assert.equal(s.state.result, null);
  assert.equal(s.moves.length, 3);
  assert.equal(s.timeLeft('w'), 60000);
  assert.ok(s.undo()); // now removes +c1 and restores the clocks
  assert.equal(s.moves.length, 2);
  assert.equal(s.timeLeft('r'), 60000);
  at(12000);
  assert.equal(s.timeLeft('r'), 57000);
  assert.ok(s.submit('+c1').ok);
});

test('session: timed games can only be played from the newest position; untimed games can branch', () => {
  const { s } = timed({ baseMs: 60000, incMs: 0 });
  s.submit('+a1');
  s.submit('+b1');
  s.goto(1);
  assert.equal(s.canMove('w'), false);
  assert.equal(s.submit('+c1').code, 'VIEWING');
  assert.equal(s.canRedo, false);
  s.goto(2);
  assert.equal(s.canMove('r'), true);
  const u = new LocalSession();
  u.submit('+a1');
  u.goto(0);
  assert.ok(u.submit('+b1').ok);
  assert.equal(u.timeLeft('r'), null);
  assert.equal(u.tick(), false);
});

test('session: the game ending on the board freezes the clocks', () => {
  let t = 0;
  const s = new LocalSession({ mode: 'basic' }, { clock: { baseMs: 60000, incMs: 0 }, now: () => t });
  s.submit('+a1');
  s.submit('+b1');
  t = 5000;
  s.resign('r');
  t = 50000;
  assert.equal(s.timeLeft('r'), 55000);
  assert.equal(s.tick(), false);
});
