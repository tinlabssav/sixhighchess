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
  const { rows } = playSelfGame({ game: 2, mode: 'basic', opening: 4, every: 1, level: 'easy', nodes: 3000 });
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

test('bot:scan smoke test: a few games at fixed depth, pairs, no-legal-move games kept apart', async () => {
  const { runScan, summarize, clearResult } = await import('../scripts/bot-scan.mjs');
  const out = await runScan({ variants: [{ label: 'm0', weights: { mobility: 0 } }], modes: ['basic'], games: 4, opening: 4, search: { depth: 1 }, noise: 15, threads: 2, stop: false, store: false }, () => {});
  assert.equal(out.games, 4);
  assert.equal(out.rows[0].pairs, 2);
  // a pair with a stuck game is not scored; the stuck game is listed
  const st = summarize([
    { seed: 1, score: 1, reason: 'king', candidateRed: true, plies: 30 },
    { seed: 1, score: 0.5, reason: 'no-moves', candidateRed: false, plies: 50, stuck: { position: 'x', turn: 'w' } },
    { seed: 2, score: 1, reason: 'king', candidateRed: true, plies: 30 },
    { seed: 2, score: 0, reason: 'king', candidateRed: false, plies: 30 },
  ]);
  assert.equal(st.pairs, 1);
  assert.equal(st.noMoves.length, 1);
  assert.equal(clearResult({ pairs: 10, mean: 0.9, err: 0.01 }), false); // too few pairs
  assert.equal(clearResult({ pairs: 40, mean: 0.6, err: 0.05 }), true);
  assert.equal(clearResult({ pairs: 40, mean: 0.55, err: 0.05 }), false);
});

test('bot:games smoke test: a handful of mixed games, repeatable specs, temperature only on the noisy side', async () => {
  const { gameSpec, runGames } = await import('../scripts/bot-games.mjs');
  assert.deepEqual(gameSpec(7), gameSpec(7));
  const kinds = new Set();
  for (let n = 1; n <= 60; n++) {
    const g = gameSpec(n, { modes: ['basic', 'sixth'] });
    kinds.add(g.pairing);
    assert.ok(g.opening >= 2 && g.opening <= 6);
    for (const p of [g.players.r, g.players.w]) assert.equal(p.temperature > 0, p.depth < 5);
  }
  assert.deepEqual([...kinds].sort(), ['mixed', 'noisy', 'strong']);
  const out = await runGames({ games: 3, options: { mix: 'noisy:1', depthStrong: 2, noisyDepths: [1] }, threads: 2, store: false }, () => {});
  assert.equal(out.games, 3);
  assert.equal(out.byPairing.noisy.games, 3);
});

test('bot:fit smoke test: the logistic fit recovers known coefficients; quiet positions come from stored games', async () => {
  const { logistic, asWeights, collectPositions, featureRow, FEATURES } = await import('../scripts/bot-fit.mjs');
  const rand = createRng(4);
  const X = [];
  const y = [];
  for (let i = 0; i < 4000; i++) {
    const x = [rand() * 4 - 2, rand() * 4 - 2];
    X.push(x);
    y.push(rand() < 1 / (1 + Math.exp(-(0.3 + 1.5 * x[0] - 0.75 * x[1]))) ? 1 : 0);
  }
  const fit = logistic(X, y);
  assert.ok(Math.abs(fit.beta[1] - 1.5) < 0.25 && Math.abs(fit.beta[2] + 0.75) < 0.2, JSON.stringify(fit.beta));
  // a stored game, fitted end to end (tiny: only checks the plumbing)
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { GameStore, gameLine } = await import('../scripts/game-store.mjs');
  const { playGame } = await import('../scripts/bot-match-lib.mjs');
  const { evalWeights } = await import('../src/bot.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turrifex-fit-'));
  const store = new GameStore('fit', { dir });
  const p = { name: 'p', weights: evalWeights({}), depth: 1, noise: 15 };
  for (let seed = 1; seed <= 6; seed++) store.add(gameLine({ run: 'fit', index: seed, game: playGame({ players: { r: p, w: p }, mode: 'basic', opening: 2, seed }), players: { r: p, w: p }, engine: 'test' }));
  const { file } = store.close();
  const { rows, games } = collectPositions({ files: [file], testShare: 0.5 });
  assert.equal(games, 6);
  assert.ok(rows.length > 20 && rows.every((r) => r.f.kingsMe === 0 && [0, 0.5, 1].includes(r.y)));
  assert.equal(featureRow(rows[0].f, [0, 4, 10, 18, 26, 34], 0).length, FEATURES.length);
  const w = asWeights({ beta: [0, 2, 1, 0, 0, 0, 0, 0], cov: Array.from({ length: 8 }, () => new Array(8).fill(0)) });
  assert.equal(w.mobility.value, 0.5);
  fs.rmSync(dir, { recursive: true });
});
