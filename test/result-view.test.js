import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RESULT_DELAY_MS, resultByMove, resultDelayWanted } from '../src/result-view.js';

const king = { winner: 'r', reason: 'king', square: 'c3' };

test('the result delay is one named constant of 2.5 s, used by the page from src/result-view.js only', () => {
  assert.equal(RESULT_DELAY_MS, 2500);
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  assert.ok(!/\b2500\b/.test(ui), 'a second copy of the delay in ui.js');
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
