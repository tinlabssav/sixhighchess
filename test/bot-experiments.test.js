// Bot experiments (scripts/bot-scan.mjs, scripts/bot-selfplay.mjs): the helpers they share, quickly. The experiments
// themselves are slow and not part of npm test (BOT.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, applyMove, legalMoves, searchRoot } from '../src/engine.js';
import { evaluate, EVAL_WEIGHTS, createRng } from '../src/bot.js';
import { virtualClock, randomOpening, playMatchGame, scoreStats, elo } from '../scripts/bot-match-lib.mjs';
import { evalFeatures, playSelfGame } from '../scripts/bot-selfplay.mjs';

test('the virtual clock counts the search, not milliseconds: a game gives the same result every time', () => {
  const c = virtualClock();
  assert.equal(c(), 0);
  assert.ok(c() > 0);
  const job = { weights: { reserve: 0 }, mode: 'basic', candidateRed: true, opening: 4, seed: 3, level: 'easy', nodes: 3000 };
  assert.deepEqual(playMatchGame(job), playMatchGame(job));
  // identical weights: the same game whichever side the candidate plays, so a pair always scores 1/2
  const same = (red) => playMatchGame({ ...job, weights: {}, candidateRed: red }).score;
  assert.equal(same(true) + same(false), 1);
});

test('random openings are repeatable and legal', () => {
  const a = randomOpening('sixth', 6, 5);
  assert.deepEqual(a, randomOpening('sixth', 6, 5));
  assert.equal(a.plies, 6);
  assert.notDeepEqual(randomOpening('basic', 6, 1).cells, randomOpening('basic', 6, 2).cells);
});

test('scoreStats and elo', () => {
  const st = scoreStats([1, 0, 0.5, 0.5]);
  assert.equal(st.mean, 0.5);
  assert.ok(Math.abs(st.err - 1.96 * Math.sqrt(1 / 6 / 4)) < 1e-12);
  assert.equal(Math.abs(elo(0.5)), 0);
  assert.ok(Math.abs(elo(0.64) - 100) < 1);
});

test('evalFeatures with the default weights reproduce the evaluation (Classic, no King move for the side to move)', () => {
  const rand = createRng(11);
  let checked = 0;
  for (let g = 0; g < 30; g++) {
    let s = newGame({ mode: 'basic' });
    for (let i = 0; i < 60 && !s.result; i++) {
      const node = searchRoot(s);
      const f = evalFeatures(node);
      if (f.kingsMe === 0) {
        const w = EVAL_WEIGHTS;
        let v = f.towers.reduce((a, n, h) => a + w.height[h] * n, 0) + w.mobility * f.mobility + w.near * f.near + w.reserve * f.reserve;
        if (f.kingsOpp >= 2) v -= w.threat2;
        else if (f.kingsOpp === 1) v -= w.threat1;
        assert.equal(v, evaluate(node, 0));
        checked++;
      }
      const moves = legalMoves(s);
      s = applyMove(s, moves[Math.floor(rand() * moves.length)]);
    }
  }
  assert.ok(checked > 500, `${checked} positions checked`);
});

test('self-play rows carry the position, the features and the final result from the side to move', () => {
  const rows = playSelfGame({ game: 2, mode: 'basic', opening: 4, every: 1, level: 'easy', nodes: 3000 });
  assert.ok(rows.length > 4);
  const last = rows[rows.length - 1];
  for (const r of rows) {
    assert.equal(typeof r.position, 'string');
    assert.equal(r.opening, r.ply <= 4);
    assert.equal(r.result, r.winner === null ? 0 : r.winner === r.toMove ? 1 : -1);
    assert.equal(r.plies, last.plies);
  }
  assert.ok(rows.some((r) => r.result === 1) && rows.some((r) => r.result === -1));
});
