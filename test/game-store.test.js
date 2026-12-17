// Stored bot games (scripts/game-store.mjs, DATA.md): every line reads back, replays through the engine and gives the
// stored result. Also replays a sample of the games committed in data/selfplay/.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { evalWeights } from '../src/bot.js';
import { playGame } from '../scripts/bot-match-lib.mjs';
import { GameStore, gameLine, readStore, storeFiles, verifyStoredGame, weightsHash, storedStates, STORE_VERSION, DATA_DIR } from '../scripts/game-store.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'turrifex-store-'));

function sampleGames() {
  const a = { name: 'a', weights: evalWeights({}), depth: 2, noise: 15 };
  const b = { name: 'b', weights: evalWeights({ mobility: 5 }), depth: 1, noise: 0, temperature: 30 };
  const games = [];
  for (let seed = 1; seed <= 3; seed++) games.push({ game: playGame({ players: { r: a, w: b }, mode: 'basic', opening: 4, seed }), players: { r: a, w: b } });
  const m = { name: 'm', weights: evalWeights({}, { mode: 'sixth' }), depth: 1, noise: 15 };
  games.push({ game: playGame({ players: { r: m, w: m }, mode: 'sixth', opening: 2, seed: 9 }), players: { r: m, w: m } });
  return games;
}

test('stored games read back, replay through the engine and give the stored result', () => {
  const dir = tmp();
  const store = new GameStore('t', { dir, batch: 2 });
  const games = sampleGames();
  games.forEach(({ game, players }, i) => store.add(gameLine({ run: 't', index: i, game, players, engine: 'test' })));
  const saved = store.close();
  assert.equal(saved.games, games.length);
  const lines = readStore(saved.file);
  assert.equal(lines.length, games.length);
  for (const [i, l] of lines.entries()) {
    assert.equal(l.v, STORE_VERSION);
    assert.equal(l.plies, games[i].game.plies);
    assert.equal(l.red.weights, weightsHash(games[i].players.r.weights));
    assert.deepEqual(l.weights[l.red.weights], { ...games[i].players.r.weights });
    assert.equal(l.white.temperature, games[i].players.w.temperature ?? 0);
    assert.ok(l.record.startsWith('Turrifex game record\nFormat: 1\n'));
    const states = verifyStoredGame(l);
    assert.equal(states.length, l.plies + 1);
    assert.equal(storedStates(l).length, l.plies + 1);
  }
  // a changed result is caught
  const bad = { ...lines[0], result: lines[0].result === 'r' ? 'w' : 'r' };
  assert.throws(() => verifyStoredGame(bad));
  // a run cut off in the middle of a batch: the complete games stay readable
  fs.appendFileSync(saved.file, zlib.gzipSync('{"v":1,"id":"half"}\n{"v":1,"i').subarray(0, 20));
  const err = process.stderr.write;
  process.stderr.write = () => true;
  try {
    assert.equal(readStore(saved.file).length, games.length);
  } finally {
    process.stderr.write = err;
  }
  fs.rmSync(dir, { recursive: true });
});

test('the same game settings play the same game again (stored games can be regenerated)', () => {
  const p = { name: 'a', weights: evalWeights({}), depth: 2, noise: 15 };
  const g = (seed) => playGame({ players: { r: p, w: p }, mode: 'basic', opening: 4, seed });
  assert.deepEqual(g(5), g(5));
});

test('a sample of the committed games in data/selfplay replays to the stored results', () => {
  const files = storeFiles(DATA_DIR);
  if (!files.length) return; // nothing committed yet
  let checked = 0;
  for (const f of files) {
    const lines = readStore(f);
    const step = Math.max(1, Math.floor(lines.length / 10));
    for (let i = 0; i < lines.length && checked < 200; i += step) {
      verifyStoredGame(lines[i]);
      checked++;
    }
  }
  assert.ok(checked > 0);
});
