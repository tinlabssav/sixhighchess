import test from 'node:test';
import assert from 'node:assert/strict';
import { analysisWinChance, ANALYSIS_LOGISTIC_K, ANALYSIS_CHANCE_CLAMP } from '../src/analysis-engine.js';

// The estimate curve refitted in December 2026 (ANALYSIS.md, "Calibration"): one logistic curve, no constant term.

test('estimate curve: exactly 50 % at equal evaluation', () => {
  assert.equal(analysisWinChance(0), 0.5);
  assert.equal(analysisWinChance(-0), 0.5);
});

test('estimate curve: strictly increasing between the clamps, never decreasing anywhere', () => {
  let prev = -Infinity;
  for (let s = -2000; s <= 2000; s += 1) {
    const p = analysisWinChance(s);
    assert.ok(p >= prev, `not decreasing at ${s}`);
    if (p > ANALYSIS_CHANCE_CLAMP && p < 1 - ANALYSIS_CHANCE_CLAMP && prev > ANALYSIS_CHANCE_CLAMP) assert.ok(p > prev, `strictly increasing at ${s}`);
    prev = p;
  }
});

test('estimate curve: the two sides add up to 100 %', () => {
  for (let s = 1; s <= 1000; s += 13) assert.ok(Math.abs(analysisWinChance(s) + analysisWinChance(-s) - 1) < 1e-12);
});

test('estimate curve: the fitted steepness (refit: 95 % interval 0.0085-0.0096)', () => {
  assert.ok(ANALYSIS_LOGISTIC_K >= 0.0085 && ANALYSIS_LOGISTIC_K <= 0.0096);
  // +100 points is about 71 % for the side to move
  assert.equal(Math.round(analysisWinChance(100) * 100), 71);
});
