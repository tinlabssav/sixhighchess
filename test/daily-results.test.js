// The daily puzzle's results on the server: the routes (worker/daily-routes.js), one object per day (DailyHost), the
// gate and rate limits (LeaderboardHost), name reports (ReportsHost) and the admin removal, with fake storage and a
// fake clock. Objects can be "unloaded": a new host on the same storage, as after hibernation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeStorage } from './helpers/cloud.js';
import { DailyHost } from '../worker/daily-host.js';
import { LeaderboardHost } from '../worker/leaderboard-host.js';
import { ReportsHost } from '../worker/reports-host.js';
import { dailyRouteResponse } from '../worker/daily-routes.js';
import { adminResponse } from '../worker/moderation.js';
import { DAILY_RESULT_LIMITS, DAILY_RESULT_MIN_MS, dailyResultMinMs, dailyResultDayOpen, dailyResultParse } from '../src/daily-results.js';
import { PUZZLE_RESULT_LIMITS } from '../src/puzzle-results.js';
import { RETENTION } from '../src/retention.js';
import { dailyPuzzleId } from '../src/daily.js';
import { legalMoves, formatMove } from '../src/engine.js';
import { puzzleState } from '../src/puzzles.js';
import { legalBlocks, legalDuration } from '../src/legal.js';

const FILE = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const SCHEDULE = JSON.parse(fs.readFileSync(new URL('../puzzles/daily.json', import.meta.url), 'utf8')).days;
const BY_ID = new Map(FILE.puzzles.map((p) => [p.id, p]));
const POOL = FILE.puzzles.map((p) => ({ id: p.id, band: p.band }));
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TODAY = '2026-12-23'; // a Wednesday: Medium
const NOON = Date.UTC(2026, 11, 23, 12, 0, 0);
const TOK = { a: 'aaaaaaaaaaaaaaaaaaaaaa', b: 'bbbbbbbbbbbbbbbbbbbbbb', c: 'cccccccccccccccccccccc' };
const ADDR = '0123456789abcdef0123456789abcdef';
const JSON_TYPE = 'application/json';
const PUZZLE = BY_ID.get(dailyPuzzleId(TODAY, SCHEDULE, POOL));

function makeWorld({ limits = PUZZLE_RESULT_LIMITS } = {}) {
  const w = { now: NOON, storages: new Map(), hosts: new Map(), lbStorage: new FakeStorage(), repStorage: new FakeStorage() };
  let seq = 0;
  const bytes = (n) => {
    seq++;
    return Uint8Array.from({ length: n }, (_, i) => (seq * 31 + i * 7) & 255);
  };
  w.lb = new LeaderboardHost({ storage: w.lbStorage, limits, randomBytes: bytes });
  let rid = 0;
  w.reports = new ReportsHost({ storage: w.repStorage, makeId: () => `00000000-0000-4000-8000-${String(++rid).padStart(12, '0')}` });
  w.host = (day) => {
    if (!w.storages.has(day)) w.storages.set(day, new FakeStorage());
    if (!w.hosts.has(day)) w.hosts.set(day, new DailyHost({ storage: w.storages.get(day), randomBytes: bytes }));
    return w.hosts.get(day);
  };
  w.unload = () => w.hosts.clear();
  w.stub = (day) => {
    const h = w.host(day);
    return {
      open: (hash, now) => h.open(day, hash, now),
      result: (req, now) => h.result(day, req, now),
      stats: (hash) => h.stats(day, hash),
      setShow: (hash, show, name) => h.setShow(hash, show, name),
      deleteToken: (hash) => h.deleteToken(hash),
      entryName: (entry) => h.entryName(entry),
      removeEntry: (entry) => h.removeEntry(entry),
    };
  };
  w.call = (path, body, { method = 'POST', addr = ADDR } = {}) =>
    dailyRouteResponse({ method, path, contentType: JSON_TYPE, text: JSON.stringify(body) }, {
      now: w.now,
      addr,
      schedule: SCHEDULE,
      pool: POOL,
      puzzleById: (id) => BY_ID.get(id),
      gate: (token, a, now) => w.lb.gate(token, a, now),
      day: (day) => w.stub(day),
      reports: w.reports,
    });
  w.open = (token, day = TODAY) => w.call('/api/daily/open', { token, day });
  w.solve = (token, { day = TODAY, moves = PUZZLE.line, firstTry = true, ms = 42 * SEC, name = 'Anna', show = true } = {}) =>
    w.call('/api/daily/result', { token, day, moves, firstTry, ms, name, show });
  w.stats = (token, day = TODAY) => w.call('/api/daily/stats', token ? { token, day } : { day });
  return w;
}

/** Opens at `now`, waits `wait`, solves with page time `ms`. */
async function openAndSolve(w, token, { wait = MIN, ms = 42 * SEC, ...rest } = {}) {
  assert.equal((await w.open(token)).status, 200);
  w.now += wait;
  return w.solve(token, { ms, ...rest });
}

test('the minimum solving time: 3 s for one move, 1.5 s more for each further move of the player', () => {
  assert.equal(DAILY_RESULT_MIN_MS, 3000);
  const win = (n) => ({ type: 'win', n });
  assert.equal(dailyResultMinMs({ type: 'defend', m: 8 }), 3000);
  assert.equal(dailyResultMinMs(win(1)), 3000);
  assert.equal(dailyResultMinMs(win(2)), 4500);
  assert.equal(dailyResultMinMs(win(4)), 7500);
});

test('a right solve is counted; the day shows solvers, first-try solvers and the fastest names', async () => {
  const w = makeWorld();
  const r = await openAndSolve(w, TOK.a, { ms: 42 * SEC });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.stats, { day: TODAY, solvers: 1, firstTry: 1, top: [{ entry: r.body.stats.top[0].entry, name: 'Anna', ms: 42 * SEC, me: true }], me: { firstTry: true, ms: 42 * SEC, rank: 1 } });
  // a second browser, faster; a third, not on the first try
  await openAndSolve(w, TOK.b, { ms: 20 * SEC, name: 'Béla' });
  await openAndSolve(w, TOK.c, { ms: 10 * SEC, name: 'Cili', firstTry: false });
  const s = (await w.stats(TOK.a)).body.stats;
  assert.equal(s.solvers, 3);
  assert.equal(s.firstTry, 2);
  assert.deepEqual(s.top.map((x) => [x.name, x.ms]), [['Béla', 20 * SEC], ['Anna', 42 * SEC]]);
  assert.deepEqual(s.me, { firstTry: true, ms: 42 * SEC, rank: 2 });
  // without a token: the same numbers, no "me"
  const anon = (await w.stats(null)).body.stats;
  assert.equal(anon.me, null);
  assert.ok(anon.top.every((x) => !x.me));
  // after unloading (hibernation) nothing is lost
  w.unload();
  assert.equal((await w.stats(null)).body.stats.solvers, 3);
  // stored: keyed hashes only, never a token or an address
  const dump = JSON.stringify([...w.storages.get(TODAY).data]);
  for (const tok of Object.values(TOK)) assert.ok(!dump.includes(tok));
  assert.ok(!dump.includes(ADDR));
});

test('verification: wrong moves, an unfinished line and a defender reply that is not the best are refused', async () => {
  const w = makeWorld();
  const st = puzzleState(PUZZLE);
  const wrong = legalMoves(st).map((mv) => formatMove(st, mv)).find((n) => n !== PUZZLE.line[0]);
  for (const moves of [[wrong, ...PUZZLE.line.slice(1)], PUZZLE.line.slice(0, -1).length ? PUZZLE.line.slice(0, -1) : [wrong], ['zz9']]) {
    await w.open(TOK.a);
    w.now += MIN;
    const r = await w.solve(TOK.a, { moves });
    assert.equal(r.status, 422, JSON.stringify(moves));
    assert.equal(r.body.error, 'RESULT_INVALID');
  }
  // a refused solve leaves nothing behind: the right one is still taken
  assert.equal((await w.solve(TOK.a)).status, 200);
  // a solve for another day's puzzle is checked against today's: refused
  const other = BY_ID.get(SCHEDULE['2026-12-24']);
  assert.equal((await w.solve(TOK.b, { moves: other.line })).body.error, 'RESULT_INVALID');
});

test('too fast: under the minimum by the page’s time or by the server’s own clock', async () => {
  const w = makeWorld();
  const min = dailyResultMinMs(PUZZLE);
  // the page claims less than the minimum
  let r = await openAndSolve(w, TOK.a, { ms: min - 1 });
  assert.deepEqual([r.status, r.body.error], [422, 'TOO_FAST']);
  // the page claims a plausible time, but the server saw the puzzle opened only a second ago
  await w.open(TOK.b);
  w.now += SEC;
  r = await w.solve(TOK.b, { ms: 30 * SEC });
  assert.deepEqual([r.status, r.body.error], [422, 'TOO_FAST']);
  // exactly the minimum passes
  w.now += min;
  r = await w.solve(TOK.b, { ms: min });
  assert.equal(r.status, 200);
  // a page time longer than the server's (impossible) is cut to the server's
  await w.open(TOK.c);
  w.now += 10 * SEC;
  r = await w.solve(TOK.c, { ms: 5 * MIN });
  assert.equal(r.body.stats.me.ms, 10 * SEC + DAILY_RESULT_LIMITS.toleranceMs);
  // without "opened" the solve is counted, but has no time and is not ranked
  const w2 = makeWorld();
  r = await w2.solve(TOK.a, { ms: 30 * SEC });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stats.me, { firstTry: true, ms: null, rank: null });
  assert.equal(r.body.stats.top.length, 0);
  assert.equal(r.body.stats.solvers, 1);
});

test('one entry per browser and day: a second solve is refused and changes nothing', async () => {
  const w = makeWorld();
  assert.equal((await openAndSolve(w, TOK.a, { ms: 60 * SEC })).status, 200);
  const again = await openAndSolve(w, TOK.a, { ms: 5 * SEC });
  assert.deepEqual([again.status, again.body.error], [409, 'ALREADY_SUBMITTED']);
  const s = (await w.stats(TOK.a)).body.stats;
  assert.equal(s.solvers, 1);
  assert.equal(s.me.ms, 60 * SEC);
  // the open after a solve does not start a new time
  assert.equal(w.storages.get(TODAY).data.has('o:' + (await w.lb.tokenHash(TOK.a))), false);
});

test('the day: today, or yesterday in the first 30 minutes; nothing before the launch or in the future', async () => {
  assert.ok(dailyResultDayOpen(TODAY, NOON));
  const midnight = Date.UTC(2026, 11, 24);
  assert.ok(dailyResultDayOpen(TODAY, midnight + 29 * MIN));
  assert.ok(!dailyResultDayOpen(TODAY, midnight + 30 * MIN));
  assert.ok(!dailyResultDayOpen('2026-12-24', NOON), 'tomorrow');
  assert.ok(!dailyResultDayOpen('2026-12-22', NOON), 'yesterday, too late');
  const w = makeWorld();
  // opened just before midnight, solved just after: counts for the puzzle's day
  w.now = midnight - 20 * SEC;
  assert.equal((await w.open(TOK.a)).status, 200);
  w.now = midnight + 40 * SEC;
  const r = await w.solve(TOK.a, { ms: 55 * SEC });
  assert.equal(r.status, 200);
  assert.equal(r.body.stats.day, TODAY);
  w.now = midnight + HOUR;
  assert.deepEqual([(await w.solve(TOK.b)).status, (await w.solve(TOK.b)).body.error], [400, 'DAY_CLOSED']);
  assert.equal((await w.open(TOK.b, '2026-12-25')).body.error, 'DAY_CLOSED');
  assert.equal((await w.stats(null, '2026-12-25')).body.error, 'DAY_CLOSED', 'no stats for a future day');
  assert.equal((await w.stats(null, '2026-12-01')).body.error, 'DAY_CLOSED', 'none before the launch');
  assert.equal((await w.stats(null, TODAY)).status, 200, 'yesterday’s stats are still there');
});

test('requests are checked: JSON only, known fields, sizes, a token, a real day', async () => {
  const w = makeWorld();
  const bad = [
    { token: 'short', day: TODAY },
    { token: TOK.a, day: '2026-02-30' },
    { token: TOK.a, day: TODAY, extra: 1 },
  ];
  for (const body of bad) assert.equal((await w.call('/api/daily/open', body)).status, 400);
  assert.equal(dailyResultParse({ token: TOK.a, day: TODAY, moves: [], firstTry: true, ms: 1, show: true }).ok, false, 'no moves');
  assert.equal(dailyResultParse({ token: TOK.a, day: TODAY, moves: ['a1'], firstTry: 'yes', ms: 1, show: true }).ok, false);
  assert.equal(dailyResultParse({ token: TOK.a, day: TODAY, moves: ['a1'], firstTry: true, ms: 2 * DAY, show: true }).ok, false, 'over a day');
  assert.equal((await dailyRouteResponse({ method: 'POST', path: '/api/daily/open', contentType: 'text/plain', text: '{}' }, {})).status, 400);
  assert.equal((await w.call('/api/daily/open', { token: TOK.a, day: TODAY }, { method: 'GET' })).status, 405);
  assert.equal((await w.call('/api/daily/nothing', {})).status, 404);
});

test('rate limits: the same gate as the other puzzle requests, per browser and per address', async () => {
  const limits = { ...PUZZLE_RESULT_LIMITS, perToken: { max: 3, windowMs: HOUR }, perAddress: { max: 5, windowMs: HOUR } };
  const w = makeWorld({ limits });
  for (let i = 0; i < 3; i++) assert.equal((await w.stats(TOK.a)).status, 200);
  const r = await w.open(TOK.a);
  assert.deepEqual([r.status, r.body.error], [429, 'TOO_MANY_REQUESTS']);
  assert.ok(r.retryAfterMs > 0);
  assert.equal((await w.stats(TOK.b)).status, 200); // the refused request was not counted for the address: 4
  assert.equal((await w.stats(TOK.c)).status, 200); // 5
  assert.equal((await w.stats(TOK.c)).status, 429, 'the address limit (5) is reached');
  w.now += HOUR;
  assert.equal((await w.open(TOK.a)).status, 200, 'the window passed');
  assert.equal(PUZZLE_RESULT_LIMITS.perToken.windowMs, HOUR);
});

test('names follow the name rule; hidden names are counted, never listed; at most 10 listed', async () => {
  const w = makeWorld();
  const tokens = Array.from({ length: 14 }, (_, i) => `token${String(i).padStart(2, '0')}xxxxxxxxxxxxx`);
  for (const [i, tok] of tokens.entries()) {
    const name = i === 0 ? 'admin' : i === 1 ? 'Hidden One' : `Player ${i}`; // 'admin' is reserved: no name
    assert.equal((await openAndSolve(w, tok, { ms: (10 + i) * SEC, name, show: i !== 1 })).status, 200);
  }
  const s = (await w.stats(tokens[13])).body.stats;
  assert.equal(s.solvers, 14);
  assert.equal(s.top.length, 10);
  assert.ok(!s.top.some((x) => x.name === 'admin' || x.name === 'Hidden One'));
  assert.deepEqual(s.top.map((x) => x.name), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => `Player ${i}`));
  assert.equal(s.me.rank, 14, 'the own place counts every first-try solver, named or not');
  // the Settings switch hides a listed name and shows a hidden one
  assert.equal((await w.call('/api/daily/visibility', { token: tokens[2], days: [TODAY], show: false })).status, 200);
  assert.equal((await w.call('/api/daily/visibility', { token: tokens[1], days: [TODAY], show: true, name: 'Now Shown' })).status, 200);
  const s2 = (await w.stats(null)).body.stats;
  assert.ok(!s2.top.some((x) => x.name === 'Player 2'));
  assert.equal(s2.top[0].name, 'Now Shown');
});

test('Delete my puzzle results deletes the day’s entry; a report goes to the admin, who can remove the name', async () => {
  const w = makeWorld();
  await openAndSolve(w, TOK.a, { name: 'Rude Name' });
  await openAndSolve(w, TOK.b, { name: 'Béla', ms: 50 * SEC });
  const entry = (await w.stats(null)).body.stats.top.find((x) => x.name === 'Rude Name').entry;
  const rep = await w.call('/api/daily/report', { token: TOK.b, day: TODAY, entry });
  assert.equal(rep.status, 200);
  assert.equal((await w.call('/api/daily/report', { token: TOK.b, day: TODAY, entry })).body.error, 'ALREADY_REPORTED');
  assert.equal((await w.call('/api/daily/report', { token: TOK.b, day: TODAY, entry: '0123456789abcdef' })).status, 404);
  const list = await w.reports.list();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].kind, list[0].puzzleId, list[0].name], ['daily', TODAY, 'Rude Name']);
  // the admin removes it
  const secret = 'a-test-admin-token-that-is-long-enough-1234';
  const res = await adminResponse(
    { method: 'POST', path: '/api/admin/puzzle-entries/remove', authorization: `Bearer ${secret}`, contentType: JSON_TYPE, text: JSON.stringify({ kind: 'daily', puzzleId: TODAY, entry }), addr: ADDR },
    { secret, reports: w.reports, removePuzzleEntry: (kind, day, e) => (kind === 'daily' ? w.stub(day).removeEntry(e) : false), now: w.now },
  );
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = (await w.stats(null)).body.stats;
  assert.equal(after.solvers, 1);
  assert.deepEqual(after.top.map((x) => x.name), ['Béla']);
  assert.ok((await w.reports.list())[0].removed);
  // a bad day is refused by the admin route
  const bad = await adminResponse(
    { method: 'POST', path: '/api/admin/puzzle-entries/remove', authorization: `Bearer ${secret}`, contentType: JSON_TYPE, text: JSON.stringify({ kind: 'daily', puzzleId: 'x', entry }), addr: ADDR },
    { secret, reports: w.reports, removePuzzleEntry: () => true, now: w.now },
  );
  assert.equal(bad.status, 400);
  // Delete my puzzle results
  assert.equal((await w.call('/api/daily/delete', { token: TOK.b, days: [TODAY, '2026-12-22', '2030-01-01'] })).status, 200);
  const gone = (await w.stats(TOK.b)).body.stats;
  assert.equal(gone.solvers, 0);
  assert.equal(gone.me, null);
  assert.equal([...w.storages.get(TODAY).data.keys()].filter((k) => k.startsWith('r:') || k.startsWith('o:')).length, 0);
});

test('retention: opened times go after 48 hours, a day’s results 400 days after the day', async () => {
  assert.equal(RETENTION.dailyResultMs, 400 * DAY);
  assert.equal(RETENTION.dailyOpenedMs, 48 * HOUR);
  assert.equal(DAILY_RESULT_LIMITS.recordMs, RETENTION.dailyResultMs);
  const w = makeWorld();
  await openAndSolve(w, TOK.a);
  await w.open(TOK.b); // never solved
  const st = w.storages.get(TODAY);
  const end = Date.UTC(2026, 11, 24);
  assert.equal(st.alarm, end + 48 * HOUR);
  await w.host(TODAY).alarm(st.alarm);
  assert.ok(![...st.data.keys()].some((k) => k.startsWith('o:')), 'the opened time is gone');
  assert.equal(st.data.size > 0, true, 'the results stay');
  assert.equal(st.alarm, end + 400 * DAY);
  await w.host(TODAY).alarm(end + 400 * DAY - 1); // early wake-up: nothing goes
  assert.ok([...st.data.keys()].some((k) => k.startsWith('r:')));
  await w.host(TODAY).alarm(end + 400 * DAY);
  assert.equal(st.data.size, 0);
  // the privacy policy quotes both periods in every language
  for (const lang of ['en', 'hu', 'de', 'fr', 'ru', 'es']) {
    const text = legalBlocks('privacy', lang).map(([, c]) => [c].flat().join(' ')).join(' ');
    assert.ok(text.includes(legalDuration(RETENTION.dailyResultMs, lang)), lang);
    assert.ok(text.includes(legalDuration(RETENTION.dailyOpenedMs, lang)), lang);
  }
  assert.match(legalBlocks('privacy', 'en').map(([, c]) => [c].flat().join(' ')).join(' '), /Daily puzzle results.*400 days after that day/);
});
