import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RESULT_DELAY_MS, resultByMove, resultDelayWanted, resultPerspective } from '../src/result-view.js';

const king = { winner: 'r', reason: 'king', square: 'c3' };

test('the result delay is one named constant of 1 s, used by the page from src/result-view.js only', () => {
  assert.equal(RESULT_DELAY_MS, 1000);
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  assert.ok(!/\b2500\b/.test(ui), 'the old 2.5 s delay is still in ui.js');
  const hold = /function resultHoldSync\(\)[\s\S]*?\n}\n/.exec(ui);
  assert.ok(hold, 'resultHoldSync not found');
  assert.ok(!/\b\d{3,}\b/.test(hold[0]), 'a second copy of the delay (a number in milliseconds) in resultHoldSync');
  assert.match(ui, /setTimeout\([\s\S]{0,80}RESULT_DELAY_MS\)/);
});

test('a result waits only after a move ended a game against an opponent that was seen being played', () => {
  for (const kind of ['online', 'computer']) {
    assert.equal(resultDelayWanted({ kind, sawLive: true, result: king }), true, kind);
    assert.equal(resultDelayWanted({ kind, sawLive: true, result: { winner: 'w', reason: 'points' } }), true, `${kind} Marathon`);
    assert.equal(resultDelayWanted({ kind, sawLive: true, result: { winner: null, reason: 'repetition' } }), true, `${kind} repetition`);
    // opened or reloaded when already finished
    assert.equal(resultDelayWanted({ kind, sawLive: false, result: king }), false, `${kind} reload`);
    // endings without a last move
    for (const reason of ['resignation', 'timeout', 'abandoned', 'aborted', 'notStarted', 'left', 'agreement']) {
      assert.equal(resultDelayWanted({ kind, sawLive: true, result: { winner: 'r', reason } }), false, `${kind} ${reason}`);
    }
  }
  for (const kind of ['local', 'replay', 'imported', 'analysis', 'puzzle', 'other', undefined]) {
    assert.equal(resultDelayWanted({ kind, sawLive: true, result: king }), false, String(kind));
  }
  assert.equal(resultDelayWanted({ kind: 'online', sawLive: true, result: null }), false);
  assert.equal(resultByMove(null), false);
});

test('"You won" / "You lost" only for the person\'s own game against an opponent; colours for everyone else', () => {
  for (const kind of ['online', 'computer']) {
    assert.equal(resultPerspective({ kind, me: 'r', result: king }), 'won');
    assert.equal(resultPerspective({ kind, me: 'w', result: king }), 'lost');
    assert.equal(resultPerspective({ kind, me: 'w', result: { winner: 'w', reason: 'resignation' } }), 'won');
    assert.equal(resultPerspective({ kind, me: 'r', result: { winner: 'w', reason: 'timeout' } }), 'lost');
    assert.equal(resultPerspective({ kind, me: 'r', result: { winner: null, reason: 'repetition' } }), 'draw');
    for (const reason of ['aborted', 'abandoned', 'notStarted']) assert.equal(resultPerspective({ kind, me: 'r', result: { winner: null, reason } }), null, reason);
  }
  assert.equal(resultPerspective({ kind: 'online', me: 'spectator', result: king }), null);
  for (const kind of ['local', 'replay', 'imported', 'analysis', 'puzzle', 'other']) assert.equal(resultPerspective({ kind, me: 'r', result: king }), null, kind);
  assert.equal(resultPerspective({ kind: 'local', me: null, result: king }), null);
});
