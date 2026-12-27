// The Rush leaderboard on the server: runs started there, their check, the boards, limits and retention (worker/rush-*.js,
// server/rush-check.js), with fake storage and a fake clock, and the real puzzle files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeStorage } from './helpers/cloud.js';
import { RushHost, rushHostModes } from '../worker/rush-host.js';
import { LeaderboardHost } from '../worker/leaderboard-host.js';
import { rushRouteResponse } from '../worker/rush-routes.js';
import { RUSH_MODES, rushModePool } from '../src/rush.js';
import { RUSH_BOARD_LIMITS, rushBoardSequence, rushBoardStartUsable } from '../src/rush-board.js';
import { RETENTION } from '../src/retention.js';
import { playRun } from './helpers/rush-run.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
const PUZZLES = read('classic.json');
const WARMUP = read('beginner.json');
const MODES = rushHostModes(PUZZLES, WARMUP);
const SEC = 1000;
const HOUR = 3600 * SEC;
const NOON = Date.UTC(2026, 11, 23, 12); // a Wednesday
const TOK = { a: 'a'.repeat(24), b: 'b'.repeat(24), c: 'c'.repeat(24) };
const ADDR = { a: 'a'.repeat(32), b: 'b'.repeat(32) };

function makeWorld() {
  const w = { now: NOON, storage: new FakeStorage(), lb: new LeaderboardHost({ storage: new FakeStorage() }) };
  w.load = () => (w.host = new RushHost({ storage: w.storage, modes: MODES }));
  w.load();
  w.call = (path, body, { method = 'POST', addr = ADDR.a, contentType = 'application/json' } = {}) =>
    rushRouteResponse({ method, path, contentType, text: typeof body === 'string' ? body : JSON.stringify(body) }, {
      now: w.now,
      addr,
      gate: (token, a, now) => w.lb.gate(token, a, now),
      rush: { start: (req) => w.host.start(req, w.now), finish: (req) => w.host.finish(req, w.now) },
    });
  w.start = async (mode, opts) => (await w.call('/api/rush/start', { mode }, opts)).body;
  /** A whole Survival run: started, played for `score` solves and 3 strikes, finished. The answer {status, body}. */
  w.play = async (token, score, { name = 'Ann', spent = 3000, change = (a) => a, addr, late = 0 } = {}) => {
    const s = await w.start('survival', { addr });
    const { answers, ms } = playRun({ mode: 'survival', seed: s.seed, puzzles: PUZZLES, warmup: WARMUP, right: (i) => i < score, spent });
    w.now += ms + late;
    w.last = { token, run: s.run, name, answers: change(answers) };
    return w.call('/api/rush/finish', w.last, { addr });
  };
  return w;
}

test('start: a random run id and seed, the config, and the server keeps them with its own time', async () => {
  const w = makeWorld();
  const a = await w.start('time');
  const b = await w.start('survival');
  assert.notEqual(a.run, b.run);
  assert.notEqual(a.seed, b.seed);
  assert.equal(a.config.durationMs, 180000);
  assert.equal(b.config.durationMs, null);
  assert.deepEqual(w.storage.data.get('run:' + a.run), { mode: 'time', seed: a.seed, at: NOON });
  for (const [mode, res] of [['time', a], ['survival', b]]) {
    // the page works its own fingerprint out from the same files, loaded in another order
    const own = rushBoardSequence(mode, rushModePool(mode, PUZZLES.slice().reverse()), WARMUP.slice().reverse());
    assert.ok(rushBoardStartUsable(res, mode, own));
    const old = rushBoardSequence(mode, rushModePool(mode, PUZZLES.filter((p) => p.id !== rushModePool(mode, PUZZLES).easy[0].id)), WARMUP);
    assert.ok(!rushBoardStartUsable(res, mode, old), 'a page with other puzzles plays unranked');
  }
});

test('start: bad requests, and the limit per address hash with nothing but the hash stored', async () => {
  const w = makeWorld();
  for (const body of [{}, { mode: 'x' }, { mode: 'toString' }, { mode: 'time', seed: 1 }, 'nonsense', []]) assert.equal((await w.call('/api/rush/start', body)).status, 400);
  assert.equal((await w.call('/api/rush/start', { mode: 'time' }, { contentType: 'text/plain' })).status, 400);
  assert.equal((await w.call('/api/rush/start', '', { method: 'GET' })).status, 405);
  assert.equal((await w.call('/api/rush/other', {})).status, 404);
  for (let i = 0; i < RUSH_BOARD_LIMITS.startsPerAddress.max; i++) assert.equal((await w.call('/api/rush/start', { mode: 'time' })).status, 200);
  const res = await w.call('/api/rush/start', { mode: 'time' });
  assert.equal(res.status, 429);
  assert.equal(res.body.error, 'TOO_MANY_REQUESTS');
  assert.ok(res.retryAfterMs > 0);
  assert.equal((await w.call('/api/rush/start', { mode: 'time' }, { addr: ADDR.b })).status, 200);
  w.now += HOUR;
  assert.equal((await w.call('/api/rush/start', { mode: 'time' })).status, 200);
});

test('finish: the server\'s own score comes back, and a run id works once, whatever the result was', async () => {
  const w = makeWorld();
  const res = await w.play(TOK.a, 5);
  assert.equal(res.status, 200);
  assert.equal(res.body.score, 5);
  assert.equal(res.body.accuracy, 5 / 8);
  assert.deepEqual(await w.call('/api/rush/finish', w.last), { status: 409, body: { error: 'RUN_USED' } });
  assert.equal(w.storage.data.get('run:' + w.last.run).seed, undefined);
  // a refused run uses its id up too: no second try with better answers
  let good;
  const bad = await w.play(TOK.a, 5, { change: (a) => ((good = a), a.slice(1)) });
  assert.deepEqual(bad, { status: 422, body: { error: 'WRONG_SEQUENCE' } });
  assert.equal((await w.call('/api/rush/finish', { ...w.last, answers: good })).body.error, 'RUN_USED');
  assert.deepEqual(await w.call('/api/rush/finish', { ...w.last, run: 'f'.repeat(32) }), { status: 404, body: { error: 'NO_SUCH_RUN' } });
  assert.deepEqual(await w.play(TOK.a, 5, { late: 3 * HOUR }), { status: 410, body: { error: 'RUN_EXPIRED' } });
});
