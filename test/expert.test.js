// The Expert band (PUZZLES.md, "Expert puzzles"): Defend puzzles of 3 or more saving moves with scripted replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { expertPerGame, expertBandSize, EXPERT_MIN } from '../scripts/expert-lib.mjs';

test('mining: one chain per game, the longest, then the earliest; at most half of the band has 3 saving moves', () => {
  const r = (source, length) => ({ source, length });
  assert.deepEqual(expertPerGame([r('a/1@30', 3), r('a/1@20', 4), r('a/1@18', 4), r('a/2@9', 3)]).map((x) => x.source), ['a/1@18', 'a/2@9']);
  assert.equal(EXPERT_MIN, 3);
  assert.equal(expertBandSize(300, 100), 200, 'as many short ones as long ones');
  assert.equal(expertBandSize(50, 100), 150);
  assert.equal(expertBandSize(50, 0), 0);
});
