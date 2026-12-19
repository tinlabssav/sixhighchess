// Analysis board, stage 1: the variation tree (src/analysis-tree.js), the session the page draws
// (src/analysis-session.js) and the fair-play guard (analysisAllowed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, applyMove, parsePosition, positionKey } from '../src/engine.js';
import { AnalysisTree, analysisPositionKey, analysisAllowed } from '../src/analysis-tree.js';
import { AnalysisSession } from '../src/analysis-session.js';
import { gameRecordFrom } from '../src/game-record.js';

const GAME = ['+c3', '+c2', 'c3-c2', '+b2', '+c3', 'c2-b2'];
const config = { mode: 'basic', size: 5 };
const notations = (tree, ids) => ids.slice(1).map((id) => tree.nodes[id].state.last.notation);

test('a tree starts with the game line and shows its end (or the position asked for)', () => {
  const t = new AnalysisTree(config, GAME);
  assert.equal(t.gameLine.length, GAME.length + 1);
  assert.deepEqual(notations(t, t.mainLine()), GAME);
  assert.equal(t.current, t.gameLine[GAME.length]);
  assert.equal(t.depth(t.current), 6);
  const t2 = new AnalysisTree(config, GAME, 2);
  assert.equal(t2.depth(t2.current), 2);
  assert.deepEqual(notations(t2, t2.line()), GAME, 'the current line goes on to the end of the main line');
  assert.equal(new AnalysisTree(config, GAME, 99).depth(new AnalysisTree(config, GAME, 99).current), 6);
});

test('playing the next game move follows the line; another move makes a variation', () => {
  const t = new AnalysisTree(config, GAME, 2);
  const r1 = t.play('c3-c2');
  assert.deepEqual([r1.ok, r1.created], [true, false]);
  assert.equal(t.current, t.gameLine[3]);
  t.back();
  const r2 = t.play('+a1');
  assert.deepEqual([r2.ok, r2.created], [true, true]);
  assert.equal(t.nodes[t.gameLine[2]].children.length, 2);
  assert.equal(t.nodes[t.gameLine[2]].children[0], t.gameLine[3], 'the game move stays the main continuation');
  assert.equal(t.isOnMainLine(r2.id), false);
  // a move at the end of a variation continues it (no new branch)
  const r3 = t.play('+e5');
  assert.equal(r3.created, true);
  assert.equal(t.nodes[r2.id].children[0], r3.id);
  assert.deepEqual(t.movesTo(), ['+c3', '+c2', '+a1', '+e5']);
  // the same variation move again is followed, not doubled
  t.goto(t.gameLine[2]);
  assert.equal(t.play('+a1').created, false);
  assert.equal(t.nodes[t.gameLine[2]].children.length, 2);
});

test('illegal moves are refused with the engine code and change nothing', () => {
  const t = new AnalysisTree(config, GAME, 2);
  const before = t.nodes.length;
  assert.deepEqual(t.play('+c3'), { ok: false, code: 'SQUARE_OCCUPIED' });
  assert.equal(t.nodes.length, before);
  assert.equal(t.depth(t.current), 2);
});

test('navigation: back, forward, start, end, goto and back to the game line', () => {
  const t = new AnalysisTree(config, GAME, 3);
  t.back();
  const v = t.play('+a1').id;
  t.play('+e5');
  assert.equal(t.forward(), false);
  t.toStart();
  assert.equal(t.current, 0);
  assert.equal(t.back(), false);
  t.forward();
  t.forward();
  t.forward();
  assert.equal(t.current, t.gameLine[3], 'forward follows the main continuation');
  t.goto(v);
  t.toEnd();
  assert.deepEqual(t.movesTo(), ['+c3', '+c2', '+a1', '+e5'], 'the end of the shown variation');
  t.backToGameLine();
  assert.equal(t.current, t.gameLine[2], 'where the variation left the game');
  assert.equal(t.goto(9999), false);
});

test('promote makes a variation the main line; the game line itself never changes', () => {
  const t = new AnalysisTree(config, GAME, 2);
  const v1 = t.play('+a1').id;
  const v1b = t.play('+e5').id;
  t.goto(v1);
  const v2 = t.play('+e4').id; // a variation inside the variation
  assert.equal(t.isOnMainLine(v2), false);
  assert.equal(t.promote(v2), true);
  assert.equal(t.isOnMainLine(v2), true);
  assert.equal(t.isOnMainLine(v1), true);
  assert.equal(t.isOnMainLine(v1b), false);
  assert.deepEqual(notations(t, t.mainLine()), ['+c3', '+c2', '+a1', '+e4']);
  assert.deepEqual(notations(t, t.gameLine), GAME, 'game line unchanged');
  assert.equal(t.promote(v2), false, 'already the main line');
  // promoting the game line back
  assert.equal(t.promote(t.gameLine[6]), true);
  assert.deepEqual(notations(t, t.mainLine()), GAME);
});

test('delete removes a variation from a node on; the game line cannot be deleted', () => {
  const t = new AnalysisTree(config, GAME, 2);
  const v1 = t.play('+a1').id;
  const v2 = t.play('+e5').id;
  t.play('+e4');
  assert.equal(t.variationCount, 3);
  t.goto(v2);
  assert.equal(t.canDelete(), true);
  assert.equal(t.deleteFrom(), true);
  assert.equal(t.current, v1, 'the parent is shown');
  assert.equal(t.variationCount, 1);
  assert.equal(t.node(v2), null);
  assert.equal(t.goto(v2), false);
  for (const id of t.gameLine) assert.equal(t.canDelete(id), false);
  assert.equal(t.deleteFrom(t.gameLine[3]), false);
  t.deleteFrom(v1);
  assert.equal(t.variationCount, 0);
  assert.equal(t.current, t.gameLine[2]);
  assert.deepEqual(t.nodes[t.gameLine[2]].children, [t.gameLine[3]]);
});

test('the move list shows the main line with variations nested after the move they replace', () => {
  const t = new AnalysisTree(config, ['+c3', '+c2', 'c3-c2'], 1);
  t.play('+a1'); // alternative to +c2
  t.play('+e5');
  t.goto(t.gameLine[2]);
  t.play('+a2'); // alternative to c3-c2
  const text = t.listItems().map((x) => (x.type === 'move' ? x.notation : x.type === 'open' ? '(' : ')')).join(' ');
  assert.equal(text, '+c3 +c2 ( +a1 +e5 ) c3-c2 ( +a2 )');
  const items = t.listItems().filter((x) => x.type === 'move');
  assert.deepEqual(items.map((x) => x.depth), [1, 2, 2, 3, 3, 3]);
  assert.deepEqual(items.map((x) => x.main), [true, true, false, false, true, false]);
  // an alternative first move
  t.toStart();
  t.play('+e4');
  assert.equal(t.listItems().map((x) => (x.type === 'move' ? x.notation : x.type === 'open' ? '(' : ')')).slice(0, 4).join(' '), '+c3 ( +e4 )');
});

test('position keys: the same position by the same history gives the same key; Ko and history count', () => {
  const t = new AnalysisTree(config, GAME);
  const s = t.state;
  assert.equal(analysisPositionKey(s), analysisPositionKey(applyMove(t.nodes[t.gameLine[5]].state, 'c2-b2')));
  assert.ok(analysisPositionKey(s).startsWith(positionKey(s)));
  // the same board reached by a different order has another Ko history: not the same key
  const a = ['+c3', '+b2', '+a1', '+e5'].reduce(applyMove, newGame(config));
  const b = ['+a1', '+e5', '+c3', '+b2'].reduce(applyMove, newGame(config));
  assert.equal(positionKey(a), positionKey(b));
  assert.notEqual(analysisPositionKey(a), analysisPositionKey(b));
  // every node of a tree has a key, and different positions differ
  const keys = new Set(t.gameLine.map((id) => analysisPositionKey(t.nodes[id].state)));
  assert.equal(keys.size, t.gameLine.length);
});

test('a position with no legal move does not crash: noMoves is true and the person can step back', () => {
  const t = new AnalysisTree(config, ['+c3']);
  // replace the shown position by one where White has no disk in hand and nothing can move
  t.nodes[t.current].state = parsePosition('-,-,-,-,-/-,-,-,-,-/-,-,r,-,-/-,-,-,-,- /-,-,-,-,-'.replace(' /', '/') + ' w 0,0', config);
  assert.equal(t.noMoves, true);
  assert.deepEqual(t.legalMoves(), []);
  assert.deepEqual(t.play('+a1'), { ok: false, code: 'NO_DISKS' });
  assert.equal(t.back(), true);
  assert.equal(t.noMoves, false);
});

test('AnalysisSession has the session interface the page uses', () => {
  const record = gameRecordFrom({ config: { mode: 'basic', size: 5, firstPlayer: 'r', drawOnThreefold: true, winPoints: 6 }, moves: GAME, result: { winner: 'r', reason: 'resignation' }, names: { r: 'Anna', w: null } });
  const s = new AnalysisSession(record, { source: 'replay' });
  let calls = 0;
  s.subscribe(() => calls++);
  assert.equal(s.index, 6);
  assert.equal(s.moves.length, 6);
  assert.equal(s.states.length, 7);
  assert.equal(s.timed, false);
  assert.equal(s.localPlayer, null);
  assert.equal(s.names.r, 'Anna');
  assert.equal(s.state.result, null, 'a resignation does not end the board: the position can be analysed');
  assert.deepEqual(s.finalState.result, { winner: 'r', reason: 'resignation' });
  assert.equal(s.canMove(s.state.turn), true);
  assert.equal(s.canRedo, false);
  assert.equal(s.undo(), true);
  assert.equal(s.index, 5);
  assert.equal(s.redo(), true);
  s.goto(2);
  assert.equal(s.index, 2);
  assert.equal(s.moves.length, 6, 'the current line still goes to the end');
  const r = s.submit('+a1');
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  assert.equal(s.index, 3);
  assert.equal(s.moves.length, 3);
  assert.equal(s.promote(), true);
  assert.equal(s.backToGameLine(), true);
  assert.equal(s.index, 2);
  s.goto(3);
  assert.equal(s.deleteVariation(), true, 'the promoted variation is still not the game line, so it can go');
  assert.equal(s.tree.variationCount, 0);
  assert.deepEqual(s.submit('+c3'), { ok: false, code: 'SQUARE_OCCUPIED', error: 'SQUARE_OCCUPIED' });
  assert.ok(calls >= 8);
  assert.equal(s.record, record, 'the record (what export saves) is the game as loaded');
});

test('AnalysisSession.playLine plays an engine line into the tree as one change, up to the first bad move', () => {
  const record = gameRecordFrom({ config: { mode: 'basic', size: 5, firstPlayer: 'r', drawOnThreefold: true, winPoints: 6 }, moves: GAME, result: null });
  const s = new AnalysisSession(record, { source: 'imported' });
  s.goto(2);
  let calls = 0;
  s.subscribe(() => calls++);
  assert.equal(s.playLine(['+a1', '+e5']), 2);
  assert.equal(calls, 1, 'one redraw');
  assert.equal(s.index, 4);
  assert.deepEqual(s.moves.slice(2).map((m) => m.notation), ['+a1', '+e5']);
  assert.equal(s.tree.variationCount, 2, 'two moves off the game line');
  assert.equal(s.playLine(['+b5', '+a1', '+d4']), 1, 'stops at an occupied square');
  assert.equal(s.playLine(['zz']), 0);
  assert.equal(calls, 2);
});

test('fair-play guard: analysis only after the game or puzzle is over', () => {
  assert.equal(analysisAllowed({ kind: 'online', over: false }), false, 'live online game, player or spectator');
  assert.equal(analysisAllowed({ kind: 'online', over: true }), true);
  assert.equal(analysisAllowed({ kind: 'computer', over: false }), false, 'computer game in progress');
  assert.equal(analysisAllowed({ kind: 'computer', over: true }), true);
  assert.equal(analysisAllowed({ kind: 'local', over: false }), false, 'local game in progress');
  assert.equal(analysisAllowed({ kind: 'local', over: true }), true);
  for (const phase of ['play', 'reply', 'wrong', 'refuted']) assert.equal(analysisAllowed({ kind: 'puzzle', phase }), false, `unsolved puzzle (${phase})`);
  assert.equal(analysisAllowed({ kind: 'puzzle', phase: 'solved' }), true);
  assert.equal(analysisAllowed({ kind: 'puzzle', phase: 'shown' }), true);
  assert.equal(analysisAllowed({ kind: 'replay' }), true);
  assert.equal(analysisAllowed({ kind: 'imported' }), true);
  assert.equal(analysisAllowed({ kind: 'home' }), false);
  assert.equal(analysisAllowed({}), false);
});

// Analysis opened from a puzzle ("Analyze this position"): the puzzle position is the root; the game before it is
// history only (Ko and repetition), never listed or stepped to. Puzzle 15130b1802 (shipped, easy): at its position the
// move 2d1-b2 would undo White's last move 2b2-d1, so only the Ko rule (that is, the hidden history) forbids it.
test('puzzle root: the puzzle position is the root, its history stays for Ko', async () => {
  const fs = await import('node:fs');
  const { legalMoves, formatMove } = await import('../src/engine.js');
  const { AnalysisSearch } = await import('../src/analysis-engine.js');
  const { searchMoves } = await import('../src/engine.js');
  const p = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8')).puzzles.find((x) => x.id === '15130b1802');
  const before = p.moves.split(' ');
  const cfg = { mode: 'basic', ...p.config, winPoints: 6 };
  const record = gameRecordFrom({ config: cfg, moves: before, result: null });
  const s = new AnalysisSession(record, { source: 'puzzle', hidden: before.length });
  assert.equal(s.index, 0, 'shown: the root');
  assert.equal(s.canUndo, false, 'nothing before the root');
  assert.equal(s.undo(), false);
  assert.deepEqual(s.moves, [], 'no moves after the root: no solution, nothing of the game');
  assert.deepEqual(s.tree.listItems(), []);
  assert.deepEqual(s.record.moves, [], 'the record keeps nothing of the game');
  let full = newGame(cfg);
  for (const m of before) full = applyMove(full, m);
  assert.equal(analysisPositionKey(s.state), analysisPositionKey(full), 'the root is the puzzle position, with its history');
  const legal = legalMoves(s.state).map((m) => formatMove(s.state, m));
  assert.ok(!legal.includes('2d1-b2'), 'Ko: 2d1-b2 is not legal at the root');
  assert.ok(legalMoves({ ...s.state, prevKey: null }).some((m) => formatMove(s.state, m) === '2d1-b2'), 'it would be without the history');
  assert.equal(s.submit({ type: 'move', from: 'd1', to: 'b2', count: 2 }).ok, false, 'refused on the board');
  const search = new AnalysisSearch(s.state, { lines: 3 });
  const codes = searchMoves(search.root);
  assert.equal(codes.length, legal.length, 'the engine analyses the same legal moves');
  // explore from the root: moves, a variation, stepping back stops at the root
  assert.ok(s.submit('1c5-d3').ok);
  s.goto(0);
  const other = legal.find((m) => m !== '1c5-d3');
  assert.ok(s.submit(other).ok);
  const items = s.tree.listItems().filter((x) => x.type === 'move');
  assert.deepEqual(items.map((x) => x.notation), ['1c5-d3', other]);
  assert.equal(items[0].ply, before.length + 1, 'move numbers continue the game');
  assert.equal(s.index, 1);
  s.undo();
  assert.equal(s.index, 0);
  assert.equal(s.undo(), false, 'stops at the root');
  s.goto(-5);
  assert.equal(s.tree.current, 0);
});
