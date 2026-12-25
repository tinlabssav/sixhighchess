// The audit of Expert puzzles (PUZZLES.md, "Audit"): each kind of fault is found, at any step.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove, legalMoves, formatMove } from '../src/engine.js';
import { puzzleState } from '../src/puzzles.js';
import { referenceCheckPuzzle } from '../scripts/puzzle-reference.mjs';
import { verifyPuzzleRule, servedIssues } from '../scripts/puzzles-verify.mjs';
import { puzzleHash } from '../scripts/puzzle-verified.mjs';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const FIXTURE = read('./fixtures/expert.json').puzzles;
const wrongAt = (s, right) => legalMoves(s).map((m) => formatMove(s, m)).find((m) => m !== right);

test('the audit rules hold for Expert: each kind of fault is found, at any step', () => {
  const quick = { reference: false, defendRules: false };
  const p = FIXTURE[0];
  assert.equal(verifyPuzzleRule(p, new Set(), quick), null);
  const why = (over) => {
    const r = verifyPuzzleRule({ ...p, ...over }, new Set(), quick);
    return r && `${r.rule}: ${r.why}`;
  };
  assert.match(why({ mSteps: p.mSteps.slice(0, 2), line: p.line.slice(0, 3) }), /^data: .*3 or more saving moves/);
  assert.match(why({ line: p.line.slice(0, -2) }), /^data: /);
  assert.match(why({ mSteps: [p.mSteps[0], p.mSteps[1] + 1, ...p.mSteps.slice(2)] }), /step 2/);
  let s = puzzleState(p);
  for (const m of p.line.slice(0, -1)) s = applyMove(s, m);
  assert.match(why({ line: [...p.line.slice(0, -1), wrongAt(s, p.line.at(-1))] }), new RegExp(`step ${p.mSteps.length}`), 'a last move that does not save');
  assert.match(why({ type: 'win', n: 3 }), /^data: /);
  assert.notEqual(puzzleHash(p), puzzleHash({ ...p, mSteps: p.mSteps.map((m) => m + 1) }), 'the record covers every M');
  // in the served set: a withdrawn one still served, and an Expert puzzle scheduled as a daily
  const served = (over) => servedIssues({ classic: [p], beginner: [], block: { ids: [] }, days: {}, record: null, ...over }).map((x) => x.why).join('; ');
  assert.match(served({ block: { ids: [p.id] } }), /still served.*rush pool of survival/);
  assert.match(served({ days: { '2031-01-01': p.id } }), /may not be a daily/);
});

test('the independent reference solver checks every step', () => {
  const p = FIXTURE[0];
  assert.equal(referenceCheckPuzzle(p, puzzleState(p)), null);
  assert.match(referenceCheckPuzzle({ ...p, mSteps: p.mSteps.slice(1) }, puzzleState(p)), /with 2 saving moves/);
});
