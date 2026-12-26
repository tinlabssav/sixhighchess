// The Defend curation rules (scripts/puzzle-defend-rules.mjs; PUZZLES.md, "Defend puzzles: does the saving move really
// hold?"). Kept fast: two fixture puzzles and a small sample; the full check of every Defend puzzle is
// npm run puzzles:audit and npm run puzzles:verify.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove } from '../src/engine.js';
import { Solver } from '../src/solver.js';
import { puzzleState } from '../src/puzzles.js';
import { solverAnalyzeDefend } from '../src/solver.js';
import { checkDefendRules, defendVerdict, defendLinePositions, WIN_CAP_DEFEND, DEFEND_PROOF_KINGS, DEFEND_EVAL_DEPTH } from '../scripts/puzzle-defend-rules.mjs';
import { ANALYSIS_REVIEW } from '../src/analysis-review-constants.js';

const FIXTURE = JSON.parse(fs.readFileSync(new URL('./fixtures/defend-rules-2026-12.json', import.meta.url), 'utf8'));
const fixture = new Map(FIXTURE.puzzles.map((p) => [p.id, p]));
const FILE = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const BLOCK = JSON.parse(fs.readFileSync(new URL('../puzzles/blocklist.json', import.meta.url), 'utf8'));

test('the constants: cap 60 %, the estimate at the depth the curve was fitted at, rule B proves more than the puzzle\'s horizon', () => {
  assert.equal(WIN_CAP_DEFEND, 0.6);
  assert.equal(DEFEND_EVAL_DEPTH, ANALYSIS_REVIEW.depth);
  assert.equal(DEFEND_PROOF_KINGS, 6, 'the puzzles\' own horizon is 4 opponent moves; the faults found in December 2026 were Kings in 5 and 6');
});

test('a unique survivor that still loses by force later is rejected (rule B)', () => {
  const p = fixture.get('158d93cf60');
  const s = puzzleState(p);
  // rule A holds: the stored move is the only one that avoids a forced King within 4 opponent moves
  const a = solverAnalyzeDefend(s, { maxK: 4, maxWin: 4 });
  assert.equal(a.save, p.line[0]);
  // but the solver proves a forced King for the opponent in 5 after it
  const solver = new Solver();
  const after = solver.root(applyMove(s, p.line[0]));
  assert.equal(solver.minWin(after, 5), 5);
  const { verdict } = checkDefendRules(p, s);
  assert.deepEqual(verdict, { rule: 'B', king: 5 });
});

test('a position that holds, with the opponent at most at the cap, is accepted; the boundary at the cap', () => {
  const p = fixture.get('0b36af71f7');
  const s = puzzleState(p);
  const r = checkDefendRules(p, s);
  assert.equal(r.verdict, null);
  assert.ok(r.chance > 0.5 && r.chance < WIN_CAP_DEFEND, `chance ${r.chance}`);
  // exactly at the cap passes; just under it fails rule C
  assert.equal(checkDefendRules(p, s, { cap: r.chance }).verdict, null);
  assert.equal(checkDefendRules(p, s, { cap: r.chance - 1e-6 }).verdict.rule, 'C');
});

test('verdicts: B before unresolved before C, a chance exactly at the cap passes, the last position decides C', () => {
  const ok = { king: 0, unresolved: false, chance: 0.4 };
  assert.equal(defendVerdict([{ ...ok, chance: WIN_CAP_DEFEND }]), null);
  assert.equal(defendVerdict([{ ...ok, chance: WIN_CAP_DEFEND + 0.001 }]).rule, 'C');
  assert.equal(defendVerdict([{ ...ok, chance: 0.9 }, ok]), null, 'C is judged after the last defender move only');
  assert.deepEqual(defendVerdict([ok, { ...ok, king: 6 }]), { rule: 'B', king: 6 });
  assert.equal(defendVerdict([{ ...ok, unresolved: true, chance: null, depth: 6 }]).rule, 'unresolved');
  assert.equal(defendVerdict([{ ...ok, unresolved: true }, { ...ok, king: 5 }]).rule, 'B');
  // a line of several plies: one position after each defender move (even indices), the opponent to move
  const p = fixture.get('0b36af71f7');
  const pos = defendLinePositions(puzzleState(p), p.line);
  assert.equal(pos.length, 1);
  assert.notEqual(pos[0].turn, p.side);
});

test('curation: removed Defend puzzles are blocklisted with a reason and no longer shipped; a small sample still passes', () => {
  const shipped = new Set(FILE.puzzles.map((p) => p.id));
  for (const p of BLOCK.defendRemoved || []) {
    assert.ok(BLOCK.ids.includes(p.id), `${p.id} is in the blocklist`);
    const by = (BLOCK.replaced || {})[p.id];
    if (by) assert.ok(shipped.has(by) && BLOCK.reasons[p.id] === `not faulty: a part of the longer puzzle ${by}`, `${p.id}: the longer puzzle is shipped`);
    else assert.ok(/rule B|rule C|unresolved|failed the audit/.test(BLOCK.reasons[p.id]), `${p.id} has a reason`);
    assert.ok(!shipped.has(p.id), `${p.id} is not shipped`);
  }
  // a small fixed sample of shipped Defend puzzles that are quick to check
  for (const id of SAMPLE) {
    const p = FILE.puzzles.find((x) => x.id === id);
    assert.ok(p && p.type === 'defend', `${id} is a shipped Defend puzzle`);
    assert.equal(checkDefendRules(p, puzzleState(p)).verdict, null, id);
  }
});

// shipped Defend puzzles that pass in well under a second each (one per band)
const SAMPLE = ['052255a466', '80b2d8acb2', '001b8b89ea'];
