// The faults a tester found in December 2026 and the checks made because of them (PUZZLES.md, "Audit";
// docs/puzzles/audit-2026-12.md). Kept fast: the whole set is checked by npm run puzzles:audit and npm run puzzles:verify.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyMove, legalMoves, formatMove } from '../src/engine.js';
import { puzzleState, puzzleWithdrawn, PuzzlePlay } from '../src/puzzles.js';
import { RushRun, rushModePool } from '../src/rush.js';
import { AnalysisSearch } from '../src/analysis-engine.js';
import { MATE, MATE_NEAR } from '../src/bot.js';
import { FastSolver } from '../scripts/defend-chain-solver.mjs';
import { checkDefendRules, defendProof, koAwareSearch, verifyForcedKing, DEFEND_PROOF_KINGS } from '../scripts/puzzle-defend-rules.mjs';
import { judgeAccepts, solverAccepts, judgeCheck, replayCheck } from '../scripts/puzzle-judge.mjs';

import { newestMain } from '../scripts/puzzles-audit.mjs';
import { servedIssues } from '../scripts/puzzles-verify.mjs';
import { readVerified, puzzleHash } from '../scripts/puzzle-verified.mjs';

const read = (f) => JSON.parse(fs.readFileSync(new URL(f, import.meta.url), 'utf8'));
const FAULTY = new Map(read('./fixtures/faulty-defend-2026-12.json').puzzles.map((p) => [p.id, p]));
const CLASSIC = read('../puzzles/classic.json').puzzles;
const BEGINNER = read('../puzzles/beginner.json').puzzles;

for (const [id, what] of [['930c8df7f0', 'a King in 6, beyond what the old search looked at'], ['4a8d57328d', 'a King in 5 that only the Ko rule forces']]) {
  test(`regression ${id}: the saving move does not save (${what}), and rule B refuses the puzzle`, () => {
    const p = FAULTY.get(id);
    const s = puzzleState(p);
    assert.equal(replayCheck(p), null, 'the stored game and line are legal');
    assert.deepEqual(judgeAccepts(new PuzzlePlay(p)), p.line, 'the page accepts the stored move only');
    const after = applyMove(s, p.line[0]);
    const proof = defendProof(after);
    assert.equal(proof.king, p.kingWithKo);
    assert.deepEqual(checkDefendRules(p, s).verdict, { rule: 'B', king: p.kingWithKo });
    assert.equal(new FastSolver({ bits: 20 }).minWin(after, DEFEND_PROOF_KINGS, { ko: false }), p.kingWithoutKo);
    // the line found is a real one: legal moves only, and the attacker's King at its end
    let at = after;
    for (const m of proof.line) {
      assert.equal(at.result, null);
      assert.ok(legalMoves(at).some((x) => formatMove(at, x) === m), m);
      at = applyMove(at, m);
    }
    assert.equal(at.result.reason, 'king');
    assert.notEqual(at.result.winner, p.side);
  });
}

test('4a8d57328d: the search to 8 plies misses the King only because its table does not know Ko', () => {
  const p = FAULTY.get('4a8d57328d');
  const after = applyMove(puzzleState(p), p.line[0]);
  const run = (search) => {
    while (!search.done && search.depth < 8) search.step(() => 0, Infinity, search.depth + 1);
    return search.lines[0].score;
  };
  assert.ok(run(new AnalysisSearch(after, { lines: 1, ttMax: 200000 })) < MATE_NEAR, 'the old rule B');
  assert.equal(run(koAwareSearch(after)), MATE - 9, 'the same search with a Ko-aware table: a King on ply 9, the 5th move');
});

test('a forced King is believed only when the engine plays it out against every reply', () => {
  const p = FAULTY.get('4a8d57328d');
  const after = applyMove(puzzleState(p), p.line[0]);
  assert.equal(verifyForcedKing(after, 5, { proposals: () => [] }).ok, false, 'no proposal, no proof');
  const wrong = (s) => legalMoves(s).slice(0, 1);
  assert.equal(verifyForcedKing(after, 2, { proposals: wrong }).ok, false, 'a wrong proposal is refused');
});

// spread evenly over each kind, only puzzles that are quick to check
const pick = (list, n) => Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]);
const SAMPLE = [
  ...pick(BEGINNER, 12),
  ...pick(CLASSIC.filter((p) => p.type === 'win' && p.n <= 3), 12),
  ...pick(CLASSIC.filter((p) => p.type === 'defend' && p.m <= 4 && p.nodes < 30000), 6),
];

test('the page\'s judge and the solver accept the same moves at every step (sample)', () => {
  for (const p of SAMPLE) {
    assert.equal(replayCheck(p), null, p.id);
    assert.equal(judgeCheck(p), null, p.id);
  }
});

test('the judge check notices a disagreement, an illegal reply and a wrong line', () => {
  const win = CLASSIC.find((p) => p.type === 'win' && p.n === 2);
  const defend = SAMPLE.find((p) => p.type === 'defend');
  const other = legalMoves(puzzleState(defend)).map((m) => formatMove(puzzleState(defend), m)).find((m) => m !== defend.line[0]);
  assert.match(judgeCheck({ ...defend, line: [other] }), /the judge accepts .*, the solver /);
  assert.deepEqual(solverAccepts(defend, puzzleState(defend), 1), defend.line);
  assert.match(replayCheck({ ...win, line: [win.line[0], 'a1-a1', win.line[2]] }), /the scripted reply a1-a1 is not legal/);
  assert.match(replayCheck({ ...win, line: win.line.slice(0, 1) }), /does not build the King/);
  assert.match(replayCheck({ ...win, moves: `${win.moves} ${win.line[0]}` }), /do not stop at the puzzle ply/);
});

const BLOCK = read('../puzzles/blocklist.json');
const SERVED = { classic: CLASSIC, beginner: BEGINNER, block: BLOCK, days: read('../puzzles/daily.json').days, record: readVerified() };

test('the served set: every puzzle is in the audit record, no withdrawn one is served, scheduled or in a rush pool', () => {
  assert.deepEqual(servedIssues(SERVED), []);
  for (const id of FAULTY.keys()) {
    assert.ok(BLOCK.ids.includes(id) && BLOCK.reasons[id], `${id} is withdrawn, with a reason`);
    assert.ok(!CLASSIC.some((p) => p.id === id), `${id} is not served`);
  }
});

test('the check of the served set finds each kind of mistake', () => {
  const p = CLASSIC.find((x) => x.type === 'defend');
  const why = (over) => servedIssues({ ...SERVED, ...over }).map((x) => x.why).join('; ');
  const block = { ...BLOCK, ids: BLOCK.ids.concat(p.id), withdrawn: { ...BLOCK.withdrawn, [p.id]: '2027-01-10' } };
  assert.match(why({ block }), /still served.*rush pool of time.*rush pool of survival/);
  const classic = CLASSIC.filter((x) => x !== p);
  const only = (days) => why({ block, classic, days });
  assert.equal(only({ '2027-01-09': p.id, '2027-01-10': p.id }), '', 'today and past days stay');
  assert.match(only({ '2027-01-11': p.id }), /the daily puzzle of 2027-01-11/);
  assert.match(why({ days: { '2027-01-11': '0000000000' } }), /not in the served set/);
  assert.match(why({ record: null }), /missing/);
  assert.match(why({ record: { ...SERVED.record, rules: 'old' } }), /other rules/);
  assert.match(why({ classic: classic.concat({ ...p, line: ['a1'] }) }), /changed since the audit/);
  const { [p.id]: gone, ...passed } = SERVED.record.passed;
  assert.equal(gone, puzzleHash(p));
  assert.match(why({ record: { ...SERVED.record, passed } }), /not in the audit record/);
});

test('an old link to a withdrawn puzzle is known as such; other unknown ids are not', () => {
  const list = BLOCK.ids.slice().sort().join('');
  for (const id of FAULTY.keys()) assert.ok(puzzleWithdrawn(id, list));
  assert.ok(!puzzleWithdrawn(CLASSIC[0].id, list));
  for (const bad of ['', '0000000000', null, undefined, list.slice(5, 15), list.slice(0, 20)]) assert.ok(!puzzleWithdrawn(bad, list) || BLOCK.ids.includes(bad), String(bad));
});

test('a stored Survival run on a withdrawn puzzle goes on with another one, keeping its score', () => {
  const pool = rushModePool('survival', CLASSIC);
  const saved = { v: 1, mode: 'survival', seed: 7, ms: 5000, cur: '930c8df7f0', shownAt: 4000, answers: [{ id: '4a8d57328d', band: 'easy', right: true, ms: 900, spent: 900 }] };
  const run = RushRun.restore(saved, { pool, warmup: [], now: 1000 });
  assert.equal(run.score, 1);
  assert.equal(run.phase, 'play');
  assert.ok(CLASSIC.some((p) => p.id === run.current().id));
});

test('a puzzle checked again counts with its newest result, whichever way it went', () => {
  const r = (id, ok, pass = 'main') => ({ id, ok, pass });
  const newest = newestMain([r('a', false), r('b', true), r('a', true), r('b', false), r('c', true), r('c', false, 'ko')]);
  assert.deepEqual([...newest.values()].map((x) => [x.id, x.ok]), [['a', true], ['b', false], ['c', true]]);
});
