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
import { adminResponse } from '../worker/moderation.js';
import { puzzleRouteResponse } from '../worker/puzzle-routes.js';
import { RETENTION } from '../src/retention.js';
import { playRun } from './helpers/rush-run.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8')).puzzles;
const PUZZLES = read('classic.json');
const WARMUP = read('beginner.json');
const MODES = rushHostModes(PUZZLES, WARMUP);
const SEC = 1000;
const HOUR = 3600 * SEC;
const DAY = 24 * HOUR;
const NOON = Date.UTC(2026, 11, 23, 12); // a Wednesday
const TOK = { a: 'a'.repeat(24), b: 'b'.repeat(24), c: 'c'.repeat(24) };
const ADDR = { a: '1'.repeat(32), b: '2'.repeat(32) };

function makeWorld() {
  const w = { now: NOON, storage: new FakeStorage(), lb: new LeaderboardHost({ storage: new FakeStorage() }) };
  w.load = () => (w.host = new RushHost({ storage: w.storage, modes: MODES }));
  w.load();
  w.call = (path, body, { method = 'POST', addr = ADDR.a, contentType = 'application/json' } = {}) =>
    rushRouteResponse({ method, path, contentType, text: typeof body === 'string' ? body : JSON.stringify(body) }, {
      now: w.now,
      addr,
      gate: (token, a, now) => w.lb.gate(token, a, now),
      rush: { start: (req) => w.host.start(req, w.now), finish: (req) => w.host.finish(req, w.now), board: (req) => w.host.board(req, w.now) },
    });
  w.board = async (token, period = 'week', mode = 'survival') => (await w.call('/api/rush/board', { token, mode, period })).body;
  w.hash = (token) => w.lb.tokenHash(token);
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

test('one entry per player with the best result; a better run replaces it, an equal or worse one changes nothing', async () => {
  const w = makeWorld();
  assert.deepEqual((await w.play(TOK.a, 5, { name: 'First' })).body.week, { rank: 1, tied: false, score: 5 });
  await w.play(TOK.a, 5, { name: 'Equal' });
  const worse = await w.play(TOK.a, 3, { name: 'Worse' });
  assert.deepEqual(worse.body.week, { rank: 1, tied: false, score: 5 }); // the place is the player's best
  assert.deepEqual((await w.board(TOK.b)).top, [{ rank: 1, tied: false, name: 'First', score: 5 }]);
  await w.play(TOK.a, 7, { name: 'Better' });
  assert.deepEqual((await w.board(TOK.a)).top, [{ rank: 1, tied: false, name: 'Better', score: 7, me: true }]);
  assert.equal([...w.storage.data.keys()].filter((k) => k.startsWith('b:')).length, 2); // this week, all time
  assert.deepEqual((await w.board(TOK.a, 'week', 'time')).top, []); // the modes are apart
  const e = w.storage.data.get(`b:survival:all:${await w.hash(TOK.a)}`);
  assert.deepEqual(Object.keys(e).sort(), ['at', 'name', 'score']); // nothing else is kept
  assert.ok(![...w.storage.data].some(([k, v]) => (k + JSON.stringify(v)).includes(TOK.a)), 'never the token');
});

test('equal scores share a rank whatever the times and misses were; the order is the same at every request', async () => {
  const w = makeWorld();
  await w.play(TOK.a, 6, { name: 'Zoe', spent: 9000 });
  await w.play(TOK.b, 6, { name: 'Bob', spent: 1500 });
  const c = await w.play(TOK.c, 4, { name: 'Cat' });
  assert.equal(c.body.week.rank, 3);
  const { top } = await w.board(null);
  assert.deepEqual(top.map((r) => [r.rank, r.tied, r.name]), [[1, true, 'Bob'], [1, true, 'Zoe'], [3, false, 'Cat']]);
  w.load(); // the object was unloaded meanwhile
  assert.deepEqual((await w.board(null)).top, top);
  assert.deepEqual((await w.board(TOK.a)).me, { rank: 1, tied: true, score: 6 });
});

test('a refused run and a score of 0 are not on any board; a bad or missing name is shown as hidden', async () => {
  const w = makeWorld();
  await w.play(TOK.a, 5, { change: (a) => a.slice(1) });
  const zero = await w.play(TOK.a, 0);
  assert.equal(zero.status, 200);
  assert.equal(zero.body.week, null);
  assert.deepEqual((await w.board(TOK.a)), { mode: 'survival', period: 'week', now: w.now, weekEnd: Date.UTC(2026, 11, 28), top: [], me: null });
  await w.play(TOK.a, 1, { name: '<b>' });
  await w.play(TOK.b, 1, { name: null });
  assert.deepEqual((await w.board(null)).top.map((r) => r.name), [null, null]);
});

test('an error in the middle of a check changes nothing on the boards', async () => {
  const w = makeWorld();
  const s = await w.start('survival');
  const { answers } = playRun({ mode: 'survival', seed: s.seed, puzzles: PUZZLES, warmup: WARMUP, right: (i) => i < 4 });
  w.now += HOUR;
  const before = [...w.storage.data].filter(([k]) => k.startsWith('b:'));
  w.host.modes = { survival: { get pool() { throw new Error('cut off'); } } };
  await assert.rejects(w.call('/api/rush/finish', { token: TOK.a, run: s.run, answers }));
  assert.deepEqual([...w.storage.data].filter(([k]) => k.startsWith('b:')), before);
  w.load();
  assert.equal((await w.call('/api/rush/finish', { token: TOK.a, run: s.run, answers })).body.error, 'RUN_USED');
});

test('the week turns on Monday 00:00 UTC: a run counts for the week it ends in; all time stays', async () => {
  const w = makeWorld();
  await w.play(TOK.a, 6);
  w.now = Date.UTC(2026, 11, 27, 23, 59, 59);
  assert.equal((await w.board(TOK.a)).me.rank, 1);
  const s = await w.start('survival');
  const { answers } = playRun({ mode: 'survival', seed: s.seed, puzzles: PUZZLES, warmup: WARMUP, right: (i) => i < 2 });
  w.now += 60 * SEC;
  const res = await w.call('/api/rush/finish', { token: TOK.a, run: s.run, name: 'Ann', answers });
  assert.deepEqual(res.body.week, { rank: 1, tied: false, score: 2 });
  assert.deepEqual(res.body.all, { rank: 1, tied: false, score: 6 });
  assert.equal((await w.board(TOK.a)).weekEnd, Date.UTC(2027, 0, 4));
});

test('retention: runs a day, weekly boards 8 weeks after their week, all time the first 100 places', async () => {
  const w = makeWorld();
  await w.play(TOK.a, 6);
  await w.start('time');
  const has = (p) => [...w.storage.data.keys()].filter((k) => k.startsWith(p)).length;
  assert.equal(has('run:'), 2);
  assert.ok(w.storage.alarm);
  w.now += RETENTION.rushRunMs;
  await w.host.cleanup(w.now);
  assert.equal(has('run:') + has('s:') + has('f:'), 0);
  assert.ok(w.storage.alarm > w.now);
  const gone = Date.UTC(2026, 11, 28) + RETENTION.rushWeekMs;
  assert.equal(RETENTION.rushWeekMs, 56 * DAY);
  await w.host.cleanup(gone - 1);
  assert.equal(has('b:survival:2026-12-21:'), 1);
  await w.host.cleanup(gone);
  assert.equal(has('b:survival:2026-12-21:'), 0);
  assert.equal(has('b:survival:all:'), 1);
  // 99 better players, three tied on rank 100, and one below
  const at = w.now;
  for (let i = 0; i < 98; i++) w.storage.data.set('b:survival:all:' + String(i).padStart(32, '0'), { score: 100 + i, name: null, at });
  for (const k of ['c', 'd', 'e']) w.storage.data.set('b:survival:all:' + k.repeat(32), { score: 5, name: null, at });
  w.storage.data.set('b:survival:all:' + 'f'.repeat(32), { score: 4, name: null, at });
  w.load();
  await w.host.cleanup(gone + HOUR);
  assert.equal(has('b:survival:all:'), 102);
  assert.ok(!w.storage.data.has('b:survival:all:' + 'f'.repeat(32)));
});

test('finish is limited per address hash, too', async () => {
  const w = makeWorld();
  const body = { token: TOK.a, run: 'f'.repeat(32), answers: [] };
  w.host.limits = { ...RUSH_BOARD_LIMITS, finishesPerAddress: { max: 2, windowMs: HOUR } };
  assert.equal((await w.call('/api/rush/finish', body)).status, 404);
  assert.equal((await w.call('/api/rush/finish', body)).status, 404);
  const res = await w.call('/api/rush/finish', body);
  assert.equal(res.status, 429);
  assert.ok(res.retryAfterMs > 0);
  assert.equal((await w.call('/api/rush/finish', body, { addr: ADDR.b })).status, 404);
});

test('delete my puzzle results and the name switch reach the Rush boards', async () => {
  const w = makeWorld();
  await w.play(TOK.a, 6, { name: 'Ann' });
  await w.play(TOK.b, 6, { name: 'Bob' });
  const settings = (path, body) => puzzleRouteResponse({ method: 'POST', path, contentType: 'application/json', text: JSON.stringify(body) }, {
    now: w.now, addr: ADDR.a, gate: (tok, a, now) => w.lb.gate(tok, a, now), puzzleExists: () => false, leaderboard: w.lb, rush: w.host,
  });
  await settings('/api/puzzles/visibility', { token: TOK.a, ids: [], show: true, name: 'New name' });
  assert.deepEqual((await w.board(null)).top.map((r) => r.name), ['Ann', 'Bob']); // names are not rewritten
  await settings('/api/puzzles/visibility', { token: TOK.a, ids: [], show: false, name: 'Ann' });
  assert.deepEqual((await w.board(null)).top.map((r) => r.name), [null, 'Bob']);
  assert.equal((await settings('/api/puzzles/delete', { token: TOK.a, ids: [] })).status, 200);
  for (const period of ['week', 'all']) assert.deepEqual((await w.board(TOK.a, period)).top.map((r) => r.name), ['Bob']);
});

test('admin: list a board, remove one entry, remove a player everywhere; only with the token', async () => {
  const w = makeWorld();
  const secret = 'an-admin-token-for-this-test-only';
  const reports = { adminAllowed: async () => ({ ok: true }), adminFailed: async () => {} };
  const rush = { adminList: (r) => w.host.adminList(r, w.now), adminRemove: (r) => w.host.adminRemove(r, w.now), deletePlayer: (h) => w.host.deletePlayer(h) };
  const call = (path, body, token = secret) => adminResponse({ method: 'POST', path: '/api/admin/rush/' + path, authorization: 'Bearer ' + token, contentType: 'application/json', text: JSON.stringify(body), addr: ADDR.a }, { secret, reports, rush, now: w.now });
  await w.play(TOK.a, 6, { name: 'Ann' });
  await w.play(TOK.b, 4, { name: 'Bob' });
  assert.equal((await call('list', { mode: 'survival', period: 'week' }, 'wrong')).status, 401);
  const { body } = await call('list', { mode: 'survival', period: 'week' });
  assert.deepEqual(body.weeks, ['2026-12-21']);
  assert.deepEqual(body.entries.map((e) => [e.rank, e.name, e.score]), [[1, 'Ann', 6], [2, 'Bob', 4]]);
  assert.deepEqual((await call('list', { mode: 'survival', period: '2026-12-21' })).body.entries, body.entries);
  const [ann, bob] = body.entries.map((e) => e.player);
  assert.deepEqual((await call('remove', { mode: 'survival', period: 'week', player: ann })).body, { ok: true, existed: true });
  assert.deepEqual((await call('remove', { mode: 'survival', period: 'week', player: ann })).body, { ok: true, existed: false });
  assert.deepEqual((await w.board(null)).top.map((r) => r.name), ['Bob']);
  assert.deepEqual((await w.board(null, 'all')).top.map((r) => r.name), ['Ann', 'Bob']);
  assert.deepEqual((await call('remove-player', { player: bob })).body, { ok: true, removed: 2 });
  assert.deepEqual((await w.board(null, 'all')).top.map((r) => r.name), ['Ann']);
  for (const [path, bad] of [['list', { mode: 'x', period: 'week' }], ['list', { mode: 'time', period: '2026-12-22' }], ['remove', { mode: 'time', period: 'all', player: 'x' }], ['remove-player', {}], ['remove-player', { player: 'b:' }]]) {
    assert.equal((await call(path, bad)).status, 400);
  }
});
