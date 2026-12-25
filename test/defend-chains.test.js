// The Defend chain study (scripts/defend-chains-lib.mjs, scripts/defend-chain-solver.mjs; docs/puzzles/defend-chains.md).
// Kept fast: rule functions on plain data, small fixture positions and a few shipped puzzles. The heavy runs are
// npm run puzzles:chains and npm run puzzles:chains:sample.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { newGame, legalMoves, applyMove } from '../src/engine.js';
import { Solver, solverAnalyzeDefend } from '../src/solver.js';
import { puzzleState } from '../src/puzzles.js';
import { createRng } from '../src/bot.js';
import { FastSolver } from '../scripts/defend-chain-solver.mjs';
import { ChainFinder, chainCountedLength, chainForcingLength, chainReplyAllowed, chainMostTesting, chainThreat, chainLine } from '../scripts/defend-chains-lib.mjs';
import { referenceCheckDefend } from '../scripts/puzzle-reference.mjs';

const FILE = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const puzzle = (id) => FILE.puzzles.find((p) => p.id === id);

test('the fast solver gives the answers of src/solver.js, with and without Ko, on random games', () => {
  const rng = createRng(20261225);
  const fast = new FastSolver({ bits: 12 }); // a small table, so that entries are replaced often
  const seen = { 0: 0, 1: 0, 2: 0, 3: 0 };
  let defends = 0;
  for (let g = 0; g < 14; g++) {
    let s = newGame({ mode: 'basic', size: g % 3 === 0 ? 4 : 5 });
    for (let ply = 0; ply < 60 && !s.result; ply++) {
      if (ply > 8 && ply % 3 === 0) {
        for (const ko of [false, true]) {
          const solver = new Solver({ history: ko ? 'strict' : 'free' });
          const n = solver.minWin(solver.root(s), 3);
          const mine = fast.minWin(s, 3, { ko });
          assert.equal(mine, n === Infinity ? 0 : n, `game ${g} ply ${ply} ko ${ko}`);
          seen[mine]++;
        }
        const a = solverAnalyzeDefend(s, { maxK: 2, maxWin: 2, history: 'free' });
        const b = fast.defend(s, { maxK: 2, maxWin: 2 });
        assert.deepEqual(b && { code: b.code, m: b.m, moves: b.moves }, a && { code: a.code, m: a.m, moves: a.moves });
        if (a) defends++;
      }
      const ms = legalMoves(s);
      if (!ms.length) break;
      s = applyMove(s, ms[Math.floor(rng() * ms.length)]);
    }
  }
  assert.ok(seen[0] > 20 && seen[1] > 5 && seen[2] + seen[3] > 3, JSON.stringify(seen));
  assert.ok(defends > 0, `${defends} Defend positions met`);
});

test('counted length: rule B after every saving move, rule C only after the last one', () => {
  const ok = { b: true, c: true };
  assert.equal(chainCountedLength([]), 0);
  assert.equal(chainCountedLength([ok, ok, ok]), 3);
  assert.equal(chainCountedLength([{ b: true, c: false }, ok]), 2, 'C may fail on the way');
  assert.equal(chainCountedLength([ok, ok, { b: true, c: false }]), 2, 'C fails at the end: the chain is counted to the step before');
  assert.equal(chainCountedLength([ok, { b: false, c: true }, ok]), 1, 'B fails on the way: nothing after it counts');
  assert.equal(chainCountedLength([{ b: false, c: true }, ok]), 0);
  assert.equal(chainCountedLength([{ b: true, c: false }]), 0);
});

test('forcing length: every reply inside the chain is a King threat; the first position needs none', () => {
  const ok = { b: true, c: true };
  assert.equal(chainForcingLength([{ ...ok, threat: false }]), 1);
  assert.equal(chainForcingLength([{ ...ok, threat: false }, { ...ok, threat: true }, { ...ok, threat: true }]), 3);
  assert.equal(chainForcingLength([{ ...ok, threat: true }, { ...ok, threat: true }, { ...ok, threat: false }]), 2);
  assert.equal(chainForcingLength([{ ...ok, threat: true }, { ...ok, threat: true, c: false }, { ...ok, threat: false }]), 1);
});

test('blunders: a drop of exactly 30 points is allowed, more is not; proved losses, game ends and repetitions are not', () => {
  const r = { chance: 0.4, bestChance: 0.7, score: 0, bestScore: 100 };
  assert.ok(chainReplyAllowed(r));
  assert.ok(!chainReplyAllowed({ ...r, chance: 0.399 }));
  assert.ok(!chainReplyAllowed(r, { blunderUnits: 30 }), 'the strict limit is in units of the search score');
  assert.ok(chainReplyAllowed({ ...r, score: 70 }, { blunderUnits: 30 }));
  for (const bad of ['over', 'repeats', 'losesByForce']) assert.ok(!chainReplyAllowed({ ...r, [bad]: true }), bad);
});

test('most testing reply: a Defend position first, then the best score, never a blunder', () => {
  const r = (move, score, chance, defend) => ({ move, score, chance, bestScore: 100, bestChance: 0.7, defend });
  const quiet = r('quiet best', 100, 0.7, false);
  const keepA = r('keeps, weaker', 10, 0.52, true);
  const keepB = r('keeps, better', 40, 0.6, true);
  const blunder = r('keeps, blunder', -200, 0.14, true);
  assert.equal(chainMostTesting([quiet, blunder, keepA, keepB]).move, 'keeps, better');
  assert.equal(chainMostTesting([quiet, blunder]).move, 'quiet best');
  assert.equal(chainMostTesting([blunder]), null);
  assert.equal(chainMostTesting([keepB, { ...keepB, move: 'same score, later' }]).move, 'keeps, better');
});

test('fixture chains: a chain of 2 (forcing), and one of 3 whose first reply is no threat', () => {
  const finder = new ChainFinder({ officialFrom: 99 }); // the official search takes seconds: the scripts run it
  const two = finder.study(puzzleState(puzzle('0b36af71f7')));
  assert.deepEqual([two.testing, two.testingForcing, two.best, two.bestForcing], [2, 2, 2, 2]);
  assert.deepEqual(chainLine(two.bestSteps), ['1b4-d3', '+b3', '2d3-b3']);

  const p = puzzle('598d778b8e');
  const three = finder.study(puzzleState(p));
  assert.deepEqual([three.testing, three.testingForcing, three.best, three.bestForcing], [3, 1, 3, 1]);
  assert.deepEqual(chainLine(three.bestSteps), ['c4-c3', 'c3-e2', '2b2-a3', '+d2', '2d5-d2']);
  // every step is a Defend position (rule A), and the threat marks are right
  let s = puzzleState(p);
  for (const step of three.bestSteps) {
    if (step.reply) s = applyMove(s, step.reply);
    const a = solverAnalyzeDefend(s);
    assert.deepEqual([a.save, a.m, chainThreat(s)], [step.move, step.m, step.threat]);
    s = applyMove(s, step.move);
  }
});

test('rules B and C at the end of a chain: the finder counts a line only as far as they hold', () => {
  const start = puzzleState(puzzle('598d778b8e'));
  const lengthWith = (change) => {
    const finder = new ChainFinder({ officialFrom: 99 });
    // the third position of the chain, then the rule's answer there changed
    let s = start;
    for (const m of ['c4-c3', 'c3-e2', '2b2-a3', '+d2']) s = applyMove(s, m);
    Object.assign(finder.after(s), change);
    return finder.study(start).best;
  };
  assert.equal(lengthWith({}), 3);
  assert.equal(lengthWith({ c: false }), 2, 'rule C fails after the third saving move');
  assert.equal(lengthWith({ b: false }), 2, 'rule B fails after the third saving move');
});

test('the official check confirms a short chain, and rule A holds for the reference solver too', () => {
  const p = puzzle('04e7fad924');
  const finder = new ChainFinder({ officialFrom: 2 });
  const r = finder.study(puzzleState(p));
  assert.equal(r.best, 2);
  assert.ok(finder.stats.official >= 2 && finder.stats.officialRefused === 0);
  let s = applyMove(applyMove(puzzleState(p), r.bestSteps[0].move), r.bestSteps[1].reply);
  assert.equal(referenceCheckDefend(s, r.bestSteps[1].move, r.bestSteps[1].m), null);
});

test('the finder uses the 30-point limit for the main numbers and the 30-unit limit only for `strict`', () => {
  const start = puzzleState(puzzle('0b36af71f7'));
  const study = (change) => {
    const finder = new ChainFinder({ officialFrom: 99 });
    // the only reply that keeps this chain of 2, its estimate changed: 50 units below the best one
    const r = finder.replies(start).find((x) => x.move === '+b3');
    Object.assign(r, { score: r.bestScore - 50 }, change(r));
    const s = finder.study(start);
    return [s.testing, s.best, s.bestForcing, s.strict];
  };
  assert.deepEqual(study((r) => ({ chance: r.bestChance - 0.2 })), [2, 2, 2, 1], 'within 30 points: only the strict variant refuses it');
  assert.deepEqual(study((r) => ({ chance: r.bestChance - 0.4 })), [1, 1, 1, 1], 'more than 30 points: a blunder for all');
});
