// "Play on from here" (analysis board): a game that starts at a position reached by earlier moves. Every earlier move is
// in the game's history, listed (a game, an import) or hidden (a puzzle's source game), so Ko and repetition see it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, applyMove } from '../src/engine.js';
import { LocalSession } from '../src/session.js';
import { BotSession } from '../src/bot-session.js';
import { AnalysisSession } from '../src/analysis-session.js';

const KO = ['+b1', '+b3', '+b5', '+b4', 'b4-b5', '1b5-b3']; // now Red may not take one disk from b3 back to b5 (Ko)
const at = (moves) => moves.reduce((s, m) => applyMove(s, m), newGame({}));

test('the Ko rule holds from the first move, with listed and with hidden moves before it', () => {
  for (const from of [{ moves: KO }, { before: KO }, { before: KO.slice(0, 3), moves: KO.slice(3) }]) {
    for (const s of [new LocalSession({}, from), new BotSession({}, { ...from, human: 'r', level: 'easy' })]) {
      assert.deepEqual(s.state, at(KO), 'the same engine state, history included');
      assert.equal(s.state.turn, 'r');
      const r = s.submit('1b3-b5');
      assert.equal(r.ok, false);
      assert.equal(r.code, 'KO');
      assert.equal(s.submit('+a1').ok, true);
    }
  }
});

test('hidden moves are never listed or stepped to; the visible ones are', () => {
  const s = new BotSession({}, { before: KO.slice(0, 4), moves: KO.slice(4), human: 'r', level: 'easy' });
  assert.deepEqual(s.moves.map((m) => m.notation), KO.slice(4));
  assert.equal(s.index, 2);
  assert.equal(s.base, 2);
  s.goto(0);
  assert.equal(s.state.plies, 4, 'the first position is the one after the hidden moves');
});

test('a take-back stops where the game started', () => {
  const s = new BotSession({}, { moves: KO, human: 'r', level: 'easy' });
  assert.equal(s.canUndo, false);
  assert.equal(s.undo(), false);
  s.submit('+a1');
  s.submitBot('+a5');
  assert.equal(s.canUndo, true);
  assert.equal(s.undo(), true);
  assert.equal(s.moves.length, KO.length);
  assert.equal(s.canUndo, false);
  // the person takes the side that is not to move: the computer starts
  const w = new BotSession({}, { moves: KO, human: 'w', level: 'easy' });
  assert.equal(w.botToMove, true);
  assert.equal(w.submit('+a1').code, 'NOT_YOUR_TURN');
  assert.equal(w.submitBot('+a1').ok, true);
  assert.equal(w.canUndo, false);
});

test('an ordinary game starts as before', () => {
  const s = new LocalSession({});
  assert.deepEqual([s.base, s.index, s.before, s.moves], [0, 0, [], []]);
  const timed = new LocalSession({}, { clock: { baseMs: 60000, incMs: 0 }, now: () => 0 });
  timed.submit('+a1');
  assert.equal(timed.undo(), true);
  assert.equal(timed.canUndo, false);
});

test('the analysis board keeps the hidden moves for the game played on from it, and shows none of them', () => {
  const record = { config: {}, moves: KO, result: null };
  const s = new AnalysisSession(record, { source: 'puzzle', hidden: 4 });
  assert.deepEqual(s.hiddenMoves, KO.slice(0, 4));
  assert.equal(s.record.moves.length, 2);
  s.goto(0);
  s.submit('+a1'); // a variation
  const g = new BotSession(s.config, { before: s.hiddenMoves, moves: s.moves.slice(0, s.index).map((m) => m.notation), human: 'w', level: 'easy' });
  assert.deepEqual(g.state, s.state);
  assert.deepEqual(new AnalysisSession(record).hiddenMoves, []);
});
