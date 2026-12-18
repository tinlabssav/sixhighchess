// Puzzles: the opening animation (the position one move earlier, then the opponent's last move) and its rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PuzzleSession } from '../src/puzzle-session.js';
import { puzzleMoves, puzzleState } from '../src/puzzles.js';
import { newGame } from '../src/engine.js';

const file = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const p = file.puzzles[0];

test('intro: the earlier position first, no move allowed, then the puzzle position', () => {
  const s = new PuzzleSession(p);
  const final = puzzleState(p);
  assert.equal(s.introState.plies, final.plies - 1);
  assert.equal(s.intro, null);
  assert.equal(s.startIntro(), true);
  assert.equal(s.intro, 'before');
  assert.equal(s.state.plies, final.plies - 1);
  assert.notEqual(s.state.turn, p.side); // the opponent is to move in the earlier position
  assert.equal(s.canMove(p.side), false);
  assert.deepEqual(s.legalMoves(), []);
  assert.equal(s.submit(p.line[0]).ok, false);
  assert.equal(s.introMove(), true);
  assert.equal(s.state, s.states[0]); // the puzzle position, its last move is the animated one
  assert.equal(s.state.turn, p.side);
  assert.equal(s.canMove(p.side), false); // still animating
  assert.equal(s.endIntro(), true);
  assert.equal(s.canMove(p.side), true);
  assert.equal(s.submit(p.line[0]).ok, true);
});

test('intro: skip goes straight to the puzzle position; Try again does not replay it', () => {
  const s = new PuzzleSession(p);
  s.startIntro();
  s.skipIntro();
  assert.equal(s.intro, null);
  assert.equal(s.state.plies, puzzleState(p).plies);
  s.submit(p.line[0]);
  assert.equal(s.startIntro(), false); // not at the start any more
  s.restart();
  assert.equal(s.intro, null);
  assert.equal(s.canMove(p.side), true);
});

test('intro: a stored game of one move starts from the empty board; none without moves', () => {
  const one = { ...p, moves: puzzleMoves(p)[0] };
  const s = new PuzzleSession(one);
  assert.deepEqual(s.introState, newGame(s.config));
  const none = new PuzzleSession({ ...p, moves: '' });
  assert.equal(none.introState, null);
  assert.equal(none.startIntro(), false);
});
