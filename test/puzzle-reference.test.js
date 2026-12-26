// The independent reference check (scripts/puzzle-reference.mjs) against the shared solver (src/solver.js), and the
// stored puzzles' lines (PUZZLES.md, "Verification"). Kept fast: the full check of every puzzle is
// npm run puzzles:verify (its result: docs/puzzles/verify.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { legalMoves, applyMove } from '../src/engine.js';
import { Solver, SolverError } from '../src/solver.js';
import { puzzleState, puzzleMoves, puzzleId } from '../src/puzzles.js';
import { readStore, storedStates } from '../scripts/game-store.mjs';
import { ReferenceSolver, ReferenceStuck, referenceCheckPuzzle } from '../scripts/puzzle-reference.mjs';

const FILE = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const byId = new Map(FILE.puzzles.map((p) => [p.id, p]));

test('the reference and the shared solver agree on a fixed sample of game positions (fewest moves to a King, up to 3)', () => {
  // the last positions of the first stored games: close to the end, so forced Kings are common
  const games = readStore(new URL('../data/selfplay/20261217-184927-games-puzzles-1.jsonl.gz', import.meta.url).pathname).slice(0, 12);
  let compared = 0;
  let found = 0;
  for (const g of games) {
    const states = storedStates(g);
    for (let i = Math.max(0, states.length - 7); i < states.length - 1; i++) {
      const s = states[i];
      if (s.result || legalMoves(s).length === 0) continue;
      let mine;
      try {
        const solver = new Solver();
        mine = solver.minWin(solver.root(s), 3);
      } catch (e) {
        if (e instanceof SolverError) continue;
        throw e;
      }
      let ref;
      try {
        ref = new ReferenceSolver().minWin(s, 3);
      } catch (e) {
        if (e instanceof ReferenceStuck) continue;
        throw e;
      }
      assert.equal(ref, mine, `${g.id} ply ${i}`);
      compared++;
      if (mine !== Infinity) found++;
    }
  }
  assert.ok(compared >= 50 && found >= 15, `${compared} positions compared, ${found} with a forced King`);
});

// a small fixed sample of shipped puzzles that the reference confirms quickly (one of each kind that is cheap)
const SAMPLE = ['226e1c6e47', '0b595e8813', '07f1a35559'];

test('the reference confirms a fixed sample of shipped puzzles', () => {
  for (const id of SAMPLE) {
    const p = byId.get(id);
    assert.ok(p, `puzzle ${id} is shipped`);
    assert.equal(referenceCheckPuzzle(p, puzzleState(p)), null, id);
  }
});

test('the reference rejects wrong claims: a wrong N, a changed line, a wrong saving move', () => {
  const win = byId.get(SAMPLE[0]);
  const s = puzzleState(win);
  assert.match(referenceCheckPuzzle({ ...win, n: win.n + 1, line: [...win.line, ...win.line.slice(0, 2)] }, s), /already within/);
  if (win.n > 1) assert.match(referenceCheckPuzzle({ ...win, n: win.n - 1, line: win.line.slice(0, -2) }, s), /no forced King/);
  const other = legalMoves(s).map((m) => applyMove(s, m).last.notation).find((x) => x !== win.line[0]);
  assert.match(referenceCheckPuzzle({ ...win, line: [other, ...win.line.slice(1)] }, s), /winning move is/);
  const def = byId.get(SAMPLE[2]);
  const ds = puzzleState(def);
  const wrong = legalMoves(ds).map((m) => applyMove(ds, m).last.notation).find((x) => x !== def.line[0]);
  assert.ok(referenceCheckPuzzle({ ...def, line: [wrong] }, ds));
  assert.match(referenceCheckPuzzle({ ...def, m: def.m + 2 }, ds), /stored/);
});

test('every shipped puzzle: the moves replay from the start and stop exactly at the puzzle position; the line has the stated N', () => {
  for (const p of FILE.puzzles) {
    const moves = puzzleMoves(p);
    const ply = Number(p.source.split('@')[1]);
    assert.equal(moves.length, ply, `${p.id}: the moves stop at the puzzle's ply (nothing of the game after it)`);
    let s = puzzleState(p);
    assert.ok(!s.result && s.turn === p.side, `${p.id}: the side to move is the puzzle's side`);
    if (p.type === 'win') {
      assert.ok(Number.isInteger(p.n) && p.n >= 1 && p.n <= 4, `${p.id}: n`);
      assert.equal(p.line.length, 2 * p.n - 1, `${p.id}: a King in ${p.n} has ${2 * p.n - 1} plies`);
      p.line.forEach((m, i) => {
        assert.ok(!s.result, `${p.id}: the game is not over before ply ${i + 1} of the line`);
        s = applyMove(s, m);
      });
      assert.ok(s.result && s.result.reason === 'king' && s.result.winner === p.side, `${p.id}: the line ends with the solver's King`);
    } else {
      const ms = p.mSteps || [p.m];
      assert.ok(p.band === 'expert' ? ms.length >= 3 : !p.mSteps, `${p.id}: one saving move, or 3 or more in Expert`);
      assert.equal(p.line.length, 2 * ms.length - 1, `${p.id}: ${ms.length} saving moves and the replies between them`);
      assert.equal(ms[0], p.m, `${p.id}: m is that of the first step`);
      assert.ok(ms.every((m) => [1, 2, 4, 6, 8].includes(m)), `${p.id}: m`);
      for (const m of p.line) {
        s = applyMove(s, m);
        assert.ok(!s.result, `${p.id}: ${m} does not end the game`);
      }
    }
  }
});

test('every puzzle of the first set is still shipped with the same moves, or blocked', () => {
  const first = JSON.parse(fs.readFileSync(new URL('./fixtures/puzzle-ids-2026-12-18.json', import.meta.url), 'utf8')).ids;
  const blocked = new Set(JSON.parse(fs.readFileSync(new URL('../puzzles/blocklist.json', import.meta.url), 'utf8')).ids);
  assert.equal(first.length, 300);
  for (const id of first) {
    if (blocked.has(id)) continue;
    const p = byId.get(id);
    assert.ok(p, `${id} is shipped`);
    assert.equal(puzzleId(p.config, p.moves), id, `${id}: the moves are unchanged`);
  }
});
