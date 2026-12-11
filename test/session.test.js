import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalSession } from '../src/session.js';

test('submit, undo, redo, goto', () => {
  const s = new LocalSession({ mode: 'sixth' });
  assert.equal(s.canUndo, false);
  assert.deepEqual(s.submit('+a1'), { ok: true });
  assert.deepEqual(s.submit('+b1'), { ok: true });
  assert.equal(s.index, 2);
  assert.deepEqual(s.moves.map((m) => m.notation), ['+a1', '+b1']);
  assert.ok(s.undo());
  assert.equal(s.state.turn, 'w');
  assert.ok(s.canRedo);
  s.goto(0);
  assert.equal(s.state.plies, 0);
  s.goto(99);
  assert.equal(s.index, 2);
});

test('a new move after undo discards the redo branch', () => {
  const s = new LocalSession();
  s.submit('+a1');
  s.submit('+b1');
  s.undo();
  s.submit('+c1');
  assert.equal(s.canRedo, false);
  assert.deepEqual(s.moves.map((m) => m.notation), ['+a1', '+c1']);
});

test('illegal moves are reported, not thrown', () => {
  const s = new LocalSession();
  s.submit('+a1');
  const r = s.submit('+a1');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'SQUARE_OCCUPIED');
  assert.equal(s.index, 1);
});

test('subscribers are notified and can unsubscribe', () => {
  const s = new LocalSession();
  let n = 0;
  const off = s.subscribe(() => n++);
  s.submit('+a1');
  s.undo();
  off();
  s.redo();
  assert.equal(n, 2);
});

test('canMove respects the side to move and the end of the game', () => {
  const s = new LocalSession();
  assert.equal(s.canMove('r'), true);
  assert.equal(s.canMove('w'), false);
  s.submit('+a1');
  assert.equal(s.canMove('w'), true);
});
