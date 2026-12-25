// Milestone 14: puzzle results (who else solved a puzzle) and the puzzle leaderboard, through the real objects
// (PuzzleHost per puzzle, LeaderboardHost, ReportsHost) and the HTTP rules (worker/puzzle-routes.js), with fake
// storage and a fake clock. Objects can be "unloaded": a new host on the same storage, as after hibernation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FakeStorage } from './helpers/cloud.js';
import { PuzzleHost } from '../worker/puzzle-host.js';
import { LeaderboardHost } from '../worker/leaderboard-host.js';
import { ReportsHost } from '../worker/reports-host.js';
import { puzzleRouteResponse } from '../worker/puzzle-routes.js';
import { adminResponse } from '../worker/moderation.js';
import { puzzleResultValid } from '../server/puzzle-check.js';
import {
  PUZZLE_RESULT_LIMITS, LEADERBOARD_POINTS, leaderboardWeekStart, leaderboardPoints, puzzleResultParse, puzzleResultCompare,
  puzzleResultCounts, puzzleResultServerSet,
} from '../src/puzzle-results.js';
import { RETENTION } from '../src/retention.js';
import { puzzleProgress, puzzleState } from '../src/puzzles.js';
import { legalMoves, formatMove, applyMove, parseMove } from '../src/engine.js';

const FILE = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const BEGINNER_FILE = JSON.parse(fs.readFileSync(new URL('../puzzles/beginner.json', import.meta.url), 'utf8'));
// the server's set, built as worker/index.js builds it
const BY_ID = puzzleResultServerSet(FILE.puzzles);
const pick = (band, type = 'win', minLen = 2) => FILE.puzzles.find((p) => p.band === band && p.type === type && (type === 'win' ? p.n >= minLen : true));
const EASY = pick('easy');
const MEDIUM = pick('medium');
const HARD = pick('hard');
const DEFEND = pick('easy', 'defend');
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// a Wednesday, 12:00 UTC
const WED = Date.UTC(2026, 11, 16, 12, 0, 0);
const TOK = { a: 'aaaaaaaaaaaaaaaaaaaaaa', b: 'bbbbbbbbbbbbbbbbbbbbbb', c: 'cccccccccccccccccccccc' };
const ADDR = '0123456789abcdef0123456789abcdef';
const ADDR2 = 'fedcba9876543210fedcba9876543210';
const JSON_TYPE = 'application/json';

/** A wrong first move for a win puzzle (any legal move that is not the main line's). */
function wrongFirst(p) {
  const st = puzzleState(p);
  return legalMoves(st).map((mv) => formatMove(st, mv)).find((n) => n !== p.line[0]);
}

/** The Worker's wiring, with fake objects. */
function makeWorld({ limits = PUZZLE_RESULT_LIMITS, failNotify = 0 } = {}) {
  const w = { now: WED, storages: new Map(), hosts: new Map(), lbStorage: new FakeStorage(), repStorage: new FakeStorage(), notifyCalls: 0, failNotify };
  let seq = 0;
  const bytes = (n) => {
    seq++;
    return Uint8Array.from({ length: n }, (_, i) => (seq * 31 + i * 7) & 255);
  };
  w.newLeaderboard = () => (w.lb = new LeaderboardHost({ storage: w.lbStorage, limits, randomBytes: bytes }));
  w.newLeaderboard();
  let rid = 0;
  w.reports = new ReportsHost({ storage: w.repStorage, makeId: () => `00000000-0000-4000-8000-${String(++rid).padStart(12, '0')}` });
  w.puzzle = (id) => {
    if (!w.storages.has(id)) w.storages.set(id, new FakeStorage());
    if (!w.hosts.has(id)) {
      w.hosts.set(id, new PuzzleHost({
        storage: w.storages.get(id),
        puzzle: BY_ID.get(id),
        limits,
        randomBytes: bytes,
        notifyLeaderboard: async (award) => {
          w.notifyCalls++;
          if (w.failNotify > 0) {
            w.failNotify--;
            throw new Error('network');
          }
          return w.lb.award(award, w.now);
        },
      }));
    }
    return w.hosts.get(id);
  };
  /** Unloads every object (memory gone, storage kept). */
  w.unload = () => {
    w.hosts.clear();
    w.newLeaderboard();
  };
  w.call = (path, body, addr = ADDR) =>
    puzzleRouteResponse({ method: 'POST', path, contentType: JSON_TYPE, text: JSON.stringify(body) }, {
      now: w.now,
      addr,
      gate: (token, a, now) => w.lb.gate(token, a, now),
      puzzleExists: (id) => BY_ID.has(id),
      puzzle: (id) => {
        const h = w.puzzle(id);
        return {
          open: (hash, now) => h.open(hash, now),
          result: (req, now) => h.result(req, now),
          stats: (hash) => h.stats(hash),
          setShow: (hash, show, now) => h.setShow(hash, show, now),
          deleteToken: (hash) => h.deleteToken(hash),
          entryName: (entry) => h.entryName(entry),
          removeEntry: (entry) => h.removeEntry(entry),
        };
      },
      leaderboard: w.lb,
      reports: w.reports,
    });
  w.open = (p, token, addr) => w.call(`/api/puzzles/${p.id}/open`, { token }, addr);
  w.solve = (p, token, { name = 'Anna', show = true, hints = 0, attempts = 0, moves = p.line, addr } = {}) =>
    w.call(`/api/puzzles/${p.id}/result`, { token, outcome: 'solved', hints, attempts, moves, name, show }, addr);
  w.giveUp = (p, token, { name = 'Anna', show = true, hints = 0, attempts = 1 } = {}) =>
    w.call(`/api/puzzles/${p.id}/result`, { token, outcome: 'gaveUp', hints, attempts, moves: p.line, name, show });
  w.board = (period, token) => w.call('/api/leaderboard', token ? { token, period } : { period });
  w.records = (p) => [...w.storages.get(p.id).data].filter(([k]) => k.startsWith('r:')).map(([, v]) => v);
  return w;
}

test('validation replays a real solution and rejects bogus move lists', () => {
  for (const p of [EASY, MEDIUM, HARD, DEFEND]) assert.equal(puzzleResultValid(p, 'solved', p.line), true, p.id);
  assert.equal(puzzleResultValid(EASY, 'solved', []), false, 'no moves');
  assert.equal(puzzleResultValid(EASY, 'solved', EASY.line.slice(0, -1)), false, 'not finished');
  assert.equal(puzzleResultValid(EASY, 'solved', [wrongFirst(EASY), ...EASY.line.slice(1)]), false, 'a wrong first move');
  assert.equal(puzzleResultValid(EASY, 'solved', [...EASY.line, EASY.line[0]]), false, 'moves after the end');
  assert.equal(puzzleResultValid(EASY, 'solved', ['zz9', 'nonsense']), false, 'unreadable moves');
  const after = applyMove(puzzleState(EASY), parseMove(puzzleState(EASY), EASY.line[0]));
  const otherReply = legalMoves(after).map((mv) => formatMove(after, mv)).find((n) => n !== EASY.line[1]);
  assert.equal(puzzleResultValid(EASY, 'solved', [EASY.line[0], otherReply, ...EASY.line.slice(2)]), false, 'a defender move that is not the best defence');
  assert.equal(puzzleResultValid(DEFEND, 'solved', [wrongFirst(DEFEND)]), false, 'defend: another move');
  // gave up: the moves only have to be legal
  assert.equal(puzzleResultValid(EASY, 'gaveUp', EASY.line), true);
  assert.equal(puzzleResultValid(EASY, 'gaveUp', []), true);
  assert.equal(puzzleResultValid(EASY, 'gaveUp', ['zz9']), false);
  assert.equal(puzzleResultValid(null, 'solved', EASY.line), false);
});

test('an invalid result is ignored: nothing is stored and no stats are shown', async () => {
  const w = makeWorld();
  const res = await w.solve(EASY, TOK.a, { moves: [wrongFirst(EASY)] });
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'RESULT_INVALID');
  assert.equal(w.records(EASY).length, 0);
  assert.equal((await w.call(`/api/puzzles/${EASY.id}/stats`, { token: TOK.a })).body.error, 'NOT_FINISHED');
  assert.equal((await w.solve({ id: '0000000000' }, TOK.a)).status, 404, 'unknown puzzle');
});

test('the request checks: fields, sizes, methods and content type', async () => {
  const w = makeWorld();
  assert.equal(puzzleResultParse({ token: TOK.a, outcome: 'solved', hints: 3, attempts: 0, moves: [], show: true }).ok, false, 'hints 0-2');
  assert.equal(puzzleResultParse({ token: 'short', outcome: 'solved', hints: 0, attempts: 0, moves: [], show: true }).code, 'BAD_TOKEN');
  assert.equal(puzzleResultParse({ token: TOK.a, outcome: 'won', hints: 0, attempts: 0, moves: [], show: true }).ok, false);
  assert.equal(puzzleResultParse({ token: TOK.a, outcome: 'solved', hints: 0, attempts: 0, moves: Array(17).fill('+a1'), show: true }).ok, false, 'at most 16 moves');
  assert.equal(puzzleResultParse({ token: TOK.a, outcome: 'solved', hints: 0, attempts: 0, moves: [], show: true, extra: 1 }).ok, false, 'no other fields');
  const big = await puzzleRouteResponse({ method: 'POST', path: `/api/puzzles/${EASY.id}/result`, contentType: JSON_TYPE, text: 'x'.repeat(PUZZLE_RESULT_LIMITS.bodyMax + 1) }, {});
  assert.equal(big.status, 400, 'payload size cap');
  assert.equal((await puzzleRouteResponse({ method: 'GET', path: '/api/leaderboard', contentType: JSON_TYPE, text: '' }, {})).status, 405);
  assert.equal((await puzzleRouteResponse({ method: 'POST', path: '/api/leaderboard', contentType: 'text/plain', text: '{"period":"all"}' }, {})).status, 400);
  assert.equal((await w.call('/api/leaderboard', { period: 'month' })).status, 400);
});

test('one record per browser per puzzle; the best outcome is kept; the counts follow it', async () => {
  const w = makeWorld();
  await w.giveUp(EASY, TOK.a);
  let r = w.records(EASY);
  assert.equal(r.length, 1);
  assert.equal(r[0].outcome, 'gaveUp');
  w.now += 1000;
  let res = await w.solve(EASY, TOK.a, { hints: 2, attempts: 3, name: 'Anna2' });
  r = w.records(EASY);
  assert.equal(r.length, 1, 'still one record');
  assert.deepEqual([r[0].outcome, r[0].hints, r[0].attempts, r[0].name], ['solved', 2, 3, 'Anna2']);
  w.now += 1000;
  await w.solve(EASY, TOK.a, { hints: 1, attempts: 0, name: 'Anna3' });
  assert.deepEqual([w.records(EASY)[0].hints, w.records(EASY)[0].name], [1, 'Anna3'], 'better: fewer hints');
  w.now += 1000;
  res = await w.giveUp(EASY, TOK.a, { name: 'Worse' });
  r = w.records(EASY);
  assert.deepEqual([r[0].outcome, r[0].hints, r[0].name], ['solved', 1, 'Anna3'], 'a worse result does not replace it');
  assert.deepEqual(res.body.stats.me, { outcome: 'solved', hints: 1, attempts: 0, ms: null });
  assert.deepEqual(await w.storages.get(EASY.id).get('counts'), { clean: 0, hinted: 1, gaveUp: 0 });
  assert.ok(puzzleResultCompare({ outcome: 'solved', hints: 0, attempts: 2, ms: 9 }, { outcome: 'solved', hints: 1, attempts: 0, ms: 1 }) < 0);
});

test('stats after finishing: others, recent names (at most 10), share without hints, gave-up count without names', async () => {
  const w = makeWorld();
  // nothing before finishing
  assert.equal((await w.call(`/api/puzzles/${EASY.id}/stats`, { token: TOK.a })).status, 404);
  const tok = (i) => `player${String(i).padStart(16, '0')}`;
  for (let i = 0; i < 13; i++) {
    w.now += 60000;
    await w.solve(EASY, tok(i), { name: `Solver${String.fromCharCode(65 + i)}`, hints: i % 3 === 0 ? 1 : 0 });
  }
  await w.solve(EASY, tok(20), { name: 'Hidden', show: false });
  await w.giveUp(EASY, tok(21), { name: 'Quitter' });
  await w.giveUp(EASY, tok(22), { name: 'Quitter2' });
  w.now += 60000;
  const res = await w.solve(EASY, TOK.a, { name: 'Me' });
  const s = res.body.stats;
  assert.equal(s.solved, 15);
  assert.equal(s.solvedOthers, 14, 'you and 14 others');
  assert.equal(s.gaveUp, 2);
  assert.equal(s.names.length, 10);
  assert.deepEqual(s.names.map((n) => n.name), ['SolverM', 'SolverL', 'SolverK', 'SolverJ', 'SolverI', 'SolverH', 'SolverG', 'SolverF', 'SolverE', 'SolverD'], 'most recent first');
  assert.equal(s.more, 4, 'and 4 more (one of them hidden)');
  assert.ok(!JSON.stringify(s).includes('Hidden') && !JSON.stringify(s).includes('Quitter') && !JSON.stringify(s).includes('"Me"'));
  assert.equal(Math.round(s.cleanShare * 15), 10, '5 of the 15 used a hint');
  for (const n of s.names) assert.match(n.entry, /^[0-9a-f]{16}$/);
  // one who gave up sees the counts too, but is not counted as a solver
  const q = (await w.call(`/api/puzzles/${EASY.id}/stats`, { token: tok(21) })).body.stats;
  assert.equal(q.solvedOthers, 15);
  assert.equal(q.me.outcome, 'gaveUp');
});

test('names that fail the name rule are stored as no name and never shown', async () => {
  const w = makeWorld();
  await w.solve(EASY, TOK.b, { name: '<img src=x onerror=alert(1)>' });
  await w.solve(EASY, TOK.c, { name: 'admin' });
  const s = (await w.solve(EASY, TOK.a)).body.stats;
  assert.equal(s.names.length, 0);
  assert.equal(s.more, 2);
  assert.ok(w.records(EASY).every((r) => r.name === null || r.name === 'Anna'));
});

test('at most 200 records per puzzle: the oldest are evicted and the counts are kept', async () => {
  const limits = { ...PUZZLE_RESULT_LIMITS, recordsMax: 5 };
  const w = makeWorld({ limits });
  for (let i = 0; i < 8; i++) {
    w.now += 1000;
    if (i === 7) await w.giveUp(EASY, `player${String(i).padStart(16, '0')}`);
    else await w.solve(EASY, `player${String(i).padStart(16, '0')}`, { name: `P${'abcdefgh'[i]}x` });
  }
  assert.equal(w.records(EASY).length, 5);
  assert.deepEqual(await w.storages.get(EASY.id).get('counts'), { clean: 7, hinted: 0, gaveUp: 1 });
  assert.ok(!w.records(EASY).some((r) => r.name === 'Pax' || r.name === 'Pbx' || r.name === 'Pcx'), 'the three oldest went');
  assert.equal(PUZZLE_RESULT_LIMITS.recordsMax, 200);
});

test('points: once per puzzle, by band, only with at most the first hint, only for the first result', async () => {
  assert.deepEqual(LEADERBOARD_POINTS, { beginner: 0, easy: 1, medium: 2, hard: 3, expert: 5 });
  assert.equal(leaderboardPoints('beginner', 'solved', 0), 0);
  assert.equal(leaderboardPoints('hard', 'solved', 1), 3);
  assert.equal(leaderboardPoints('hard', 'solved', 2), 0);
  assert.equal(leaderboardPoints('hard', 'gaveUp', 0), 0);
  const w = makeWorld();
  await w.solve(EASY, TOK.a); // 1
  await w.solve(EASY, TOK.a); // again: nothing
  w.now += 1000;
  await w.solve(MEDIUM, TOK.a, { hints: 1 }); // 2
  await w.solve(HARD, TOK.a, { hints: 2 }); // second hint: 0, and never later
  w.now += 1000;
  await w.solve(HARD, TOK.a, { hints: 0 });
  await w.giveUp(DEFEND, TOK.a); // gave up first: never
  await w.solve(DEFEND, TOK.a);
  const b = (await w.board('all', TOK.a)).body;
  assert.deepEqual(b.me && [b.me.rank, b.me.points, b.me.solved], [1, 3, 2]);
  assert.deepEqual(b.top.map((r) => [r.rank, r.name, r.points, r.solved]), [[1, 'Anna', 3, 2]]);
});

test('points are fixed at solve time, and a solve counts for the week it was made in', async () => {
  const w = makeWorld();
  const changed = { ...EASY, band: 'hard' };
  await w.solve(EASY, TOK.a);
  // the band changes in a later puzzle file: the points already given stay
  w.hosts.set(EASY.id, new PuzzleHost({ storage: w.storages.get(EASY.id), puzzle: changed, notifyLeaderboard: (a) => w.lb.award(a, w.now) }));
  await w.solve(EASY, TOK.a);
  assert.equal((await w.board('all', TOK.a)).body.me.points, 1);
  // a notification that arrives after the week ended counts for all time only
  const sunday = Date.UTC(2026, 11, 20, 23, 59, 0);
  await w.lb.award({ hash: 'f'.repeat(32), puzzleId: MEDIUM.id, points: 2, at: sunday, name: 'Late', show: true }, sunday + 5 * 60000);
  w.now = sunday + 5 * 60000;
  const week = (await w.board('week')).body;
  const all = (await w.board('all')).body;
  assert.ok(!week.top.some((r) => r.name === 'Late'));
  assert.ok(all.top.some((r) => r.name === 'Late' && r.points === 2));
});

test('weekly rollover on Monday 00:00 UTC (fake time)', async () => {
  assert.equal(leaderboardWeekStart(WED), Date.UTC(2026, 11, 14));
  assert.equal(leaderboardWeekStart(Date.UTC(2026, 11, 14)), Date.UTC(2026, 11, 14), 'Monday midnight starts the week');
  assert.equal(leaderboardWeekStart(Date.UTC(2026, 11, 13, 23, 59, 59)), Date.UTC(2026, 11, 7), 'Sunday night is the week before');
  assert.equal(leaderboardWeekStart(Date.UTC(2027, 0, 1)), Date.UTC(2026, 11, 28), 'across a year');
  const w = makeWorld();
  await w.solve(EASY, TOK.a);
  await w.solve(MEDIUM, TOK.b, { name: 'Bela' });
  let week = (await w.board('week', TOK.a)).body;
  assert.deepEqual(week.top.map((r) => [r.rank, r.name, r.points]), [[1, 'Bela', 2], [2, 'Anna', 1]]);
  assert.equal(week.weekStart, Date.UTC(2026, 11, 14));
  w.now = Date.UTC(2026, 11, 20, 23, 59, 59);
  assert.equal((await w.board('week')).body.top.length, 2, 'still this week on Sunday night');
  w.now = Date.UTC(2026, 11, 21, 0, 0, 0);
  week = (await w.board('week', TOK.a)).body;
  assert.equal(week.top.length, 0, 'Monday 00:00 UTC: a new week');
  assert.equal(week.me, null);
  assert.equal((await w.board('all', TOK.a)).body.me.points, 1, 'all time keeps it');
  await w.solve(HARD, TOK.a);
  week = (await w.board('week', TOK.a)).body;
  assert.deepEqual([week.me.points, week.me.solved], [3, 1]);
  assert.deepEqual((await w.board('all', TOK.a)).body.me && (await w.board('all', TOK.a)).body.me.points, 4);
});

test('the notification to the leaderboard is retried and never counts twice', async () => {
  const w = makeWorld({ failNotify: 2 });
  await w.solve(HARD, TOK.a);
  assert.equal((await w.board('all', TOK.a)).body.me, null, 'not yet: the first try failed');
  const st = w.storages.get(HARD.id);
  const pending = [...st.data].filter(([k]) => k.startsWith('n:'));
  assert.equal(pending.length, 1);
  assert.ok(st.alarm <= w.now + 60000 + 1000, 'the alarm comes back soon');
  w.now += 60000;
  await w.puzzle(HARD.id).alarm(w.now); // fails again
  assert.equal([...st.data].filter(([k]) => k.startsWith('n:')).length, 1);
  w.now += 2 * 60000;
  w.unload(); // a retry after the objects were unloaded
  await w.puzzle(HARD.id).alarm(w.now);
  assert.equal([...st.data].filter(([k]) => k.startsWith('n:')).length, 0);
  assert.equal((await w.board('all', TOK.a)).body.me.points, 3);
  // the same award again (a retry whose answer was lost) changes nothing
  const hash = (await w.lb.gate(TOK.a, ADDR, w.now)).hash;
  const again = await w.lb.award({ hash, puzzleId: HARD.id, points: 3, at: WED, name: 'Anna', show: true }, w.now);
  assert.deepEqual(again, { ok: true, duplicate: true });
  assert.equal((await w.board('all', TOK.a)).body.me.points, 3);
  assert.equal(w.notifyCalls, 3);
});

test('"Show my name" off: hidden from the public lists, but the player still sees their own rank', async () => {
  const w = makeWorld();
  await w.solve(HARD, TOK.b, { name: 'Bela' });
  await w.solve(MEDIUM, TOK.a, { show: false });
  let b = (await w.board('all', TOK.a)).body;
  assert.deepEqual(b.top.map((r) => r.name), ['Bela']);
  assert.deepEqual([b.me.rank, b.me.points, b.me.shown], [2, 2, false]);
  assert.equal((await w.board('all', TOK.b)).body.me.shown, true);
  // the switch also hides names already stored
  await w.call('/api/puzzles/visibility', { token: TOK.b, ids: [HARD.id], show: false, name: 'Bela' });
  b = (await w.board('all', TOK.b)).body;
  assert.equal(b.top.length, 0);
  assert.equal(b.me.rank, 1);
  const s = (await w.solve(HARD, TOK.c, { name: 'Cili' })).body.stats;
  assert.equal(s.names.length, 0);
  assert.equal(s.more, 1);
  await w.call('/api/puzzles/visibility', { token: TOK.b, ids: [HARD.id], show: true, name: 'Bela' });
  assert.deepEqual((await w.call(`/api/puzzles/${HARD.id}/stats`, { token: TOK.c })).body.stats.names.map((n) => n.name), ['Bela']);
});

test('the top 50, and your own rank outside it', async () => {
  const w = makeWorld();
  const tok = (i) => `player${String(i).padStart(16, '0')}`;
  for (let i = 0; i < 55; i++) {
    const hash = (await w.lb.gate(tok(i), ADDR, w.now)).hash;
    await w.lb.award({ hash, puzzleId: EASY.id, points: 2 + (i % 7), at: w.now, name: `Player${'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabc'[i]}${i}`, show: true }, w.now);
  }
  await w.solve(EASY, TOK.a, { show: true });
  const b = (await w.board('all', TOK.a)).body;
  assert.equal(b.top.length, 50);
  assert.ok(b.top.every((r, i) => i === 0 || r.points <= b.top[i - 1].points));
  assert.equal(b.top[0].rank, 1);
  const sevens = b.top.filter((r) => r.points === 8);
  assert.ok(sevens.every((r) => r.rank === 1), 'equal points share a rank');
  assert.equal(b.me.points, 1);
  assert.ok(b.me.rank > 50, `own rank ${b.me.rank} outside the top 50`);
  assert.ok(!b.top.some((r) => r.name === 'Anna'));
  assert.equal((await w.board('all')).body.me, null, 'without a token, no own rank');
});

test('Delete my puzzle results removes every record, the leaderboard entry and its award keys', async () => {
  const w = makeWorld({ failNotify: 0 });
  await w.open(EASY, TOK.a);
  await w.solve(EASY, TOK.a);
  await w.solve(MEDIUM, TOK.a);
  await w.giveUp(HARD, TOK.a);
  await w.open(DEFEND, TOK.a);
  await w.solve(EASY, TOK.b, { name: 'Bela' });
  const res = await w.call('/api/puzzles/delete', { token: TOK.a, ids: [EASY.id, MEDIUM.id, HARD.id, DEFEND.id, '0000000000'] });
  assert.equal(res.status, 200);
  const hash = (await w.lb.gate(TOK.a, ADDR, w.now)).hash;
  for (const [id, st] of w.storages) {
    for (const k of st.data.keys()) assert.ok(!k.includes(hash), `${id}: ${k} left`);
  }
  for (const k of w.lbStorage.data.keys()) assert.ok(!k.startsWith('e:' + hash) && !k.startsWith('a:' + hash), `leaderboard: ${k} left`);
  assert.equal((await w.board('all', TOK.a)).body.me, null);
  assert.deepEqual((await w.board('all')).body.top.map((r) => r.name), ['Bela']);
  assert.deepEqual(await w.storages.get(EASY.id).get('counts'), { clean: 1, hinted: 0, gaveUp: 0 }, 'the counts lose the deleted result');
  assert.equal((await w.call(`/api/puzzles/${EASY.id}/stats`, { token: TOK.a })).status, 404);
});

test('retention: records and leaderboard entries go 365 days after their last update; opened times after a day', async () => {
  assert.equal(RETENTION.puzzleRecordMs, 365 * DAY);
  assert.equal(RETENTION.leaderboardEntryMs, 365 * DAY);
  const w = makeWorld();
  await w.solve(EASY, TOK.a);
  await w.open(MEDIUM, TOK.a);
  w.now += 200 * DAY;
  await w.solve(MEDIUM, TOK.a); // the opened time was too old to count
  assert.equal(w.records(MEDIUM)[0].ms, null);
  w.now = WED + 365 * DAY - 1000;
  await w.puzzle(EASY.id).alarm(w.now);
  await w.lb.cleanup(w.now);
  assert.equal(w.records(EASY).length, 1, 'not yet');
  w.now = WED + 365 * DAY;
  await w.puzzle(EASY.id).alarm(w.now);
  await w.lb.cleanup(w.now);
  assert.equal(w.records(EASY).length, 0);
  assert.deepEqual(await w.storages.get(EASY.id).get('counts'), { clean: 1, hinted: 0, gaveUp: 0 }, 'counts stay');
  assert.equal((await w.board('all', TOK.a)).body.me.points, 3, 'the entry was updated 200 days later: kept');
  w.now = WED + 565 * DAY;
  await w.lb.cleanup(w.now);
  assert.equal([...w.lbStorage.data.keys()].filter((k) => k.startsWith('e:') || k.startsWith('a:')).length, 0);
  // the opened time on its own goes after a day
  await w.open(HARD, TOK.b);
  assert.ok(w.storages.get(HARD.id).alarm !== null);
  w.now += DAY;
  await w.puzzle(HARD.id).alarm(w.now);
  assert.equal(w.storages.get(HARD.id).data.size, 0, 'nothing left');
});

test('time spent: from "puzzle opened" to the result, measured by the server', async () => {
  const w = makeWorld();
  await w.open(EASY, TOK.a);
  w.now += 42000;
  const res = await w.solve(EASY, TOK.a);
  assert.equal(res.body.stats.me.ms, 42000);
  assert.equal(w.storages.get(EASY.id).data.has('o:' + (await w.lb.tokenHash(TOK.a))), false, 'the opened time is used up');
});

test('rate limits per token hash and per address hash', async () => {
  const limits = { ...PUZZLE_RESULT_LIMITS, perToken: { max: 3, windowMs: HOUR }, perAddress: { max: 5, windowMs: HOUR } };
  const w = makeWorld({ limits });
  for (let i = 0; i < 3; i++) assert.equal((await w.open(EASY, TOK.a)).status, 200);
  const r = await w.open(EASY, TOK.a);
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'TOO_MANY_REQUESTS');
  assert.ok(r.retryAfterMs > 0);
  assert.equal((await w.open(EASY, TOK.b)).status, 200, 'another browser');
  assert.equal((await w.open(EASY, TOK.c)).status, 200, '5th from this address');
  assert.equal((await w.open(EASY, TOK.c)).status, 429, 'the address limit');
  assert.equal((await w.open(EASY, TOK.c, ADDR2)).status, 200, 'another address');
  w.now += HOUR;
  assert.equal((await w.open(EASY, TOK.a)).status, 200, 'an hour later');
  await w.lb.cleanup(w.now + HOUR);
  assert.equal([...w.lbStorage.data.keys()].filter((k) => k.startsWith('t:') || k.startsWith('d:')).length, 0, 'counts deleted after an hour');
  assert.deepEqual(PUZZLE_RESULT_LIMITS.perToken.windowMs, HOUR);
});

test('no token or address is stored or logged', async () => {
  const w = makeWorld();
  const IP = '203.0.113.77';
  await w.open(EASY, TOK.a);
  await w.solve(EASY, TOK.a);
  await w.solve(HARD, TOK.b, { name: 'Bela' });
  const entry = (await w.board('all')).body.top[0].entry;
  await w.call('/api/puzzles/report', { token: TOK.a, kind: 'leaderboard', entry });
  const all = [w.lbStorage, w.repStorage, ...w.storages.values()].map((st) => JSON.stringify([...st.data])).join('\n');
  for (const t of Object.values(TOK)) assert.ok(!all.includes(t), 'a token is stored');
  assert.ok(!all.includes(IP));
  // the address hash is only kept as a count key (the existing rule for scrambled addresses)
  assert.ok(![...w.storages.values()].some((st) => JSON.stringify([...st.data]).includes(ADDR)), 'no address hash with a result');
  // what the browser gets never holds a token hash
  const hash = await w.lb.tokenHash(TOK.a);
  const answers = JSON.stringify([(await w.board('all', TOK.a)).body, (await w.call(`/api/puzzles/${EASY.id}/stats`, { token: TOK.b })).body]);
  assert.ok(!answers.includes(hash));
  // no new file logs anything
  for (const f of ['worker/puzzle-host.js', 'worker/leaderboard-host.js', 'worker/puzzle-routes.js', 'server/puzzle-check.js', 'src/puzzle-results.js']) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /console\.|logEvent/, f);
  }
});

test('wake-up: after the objects were unloaded, records, counts, hashes and the board are the same', async () => {
  const w = makeWorld();
  await w.open(EASY, TOK.a);
  await w.solve(EASY, TOK.b, { name: 'Bela' });
  const before = (await w.board('all', TOK.b)).body;
  w.unload();
  w.now += 5000;
  const s = (await w.solve(EASY, TOK.a)).body.stats;
  assert.equal(s.me.ms, 5000, 'the opened time survived');
  assert.deepEqual(s.names.map((n) => n.name), ['Bela']);
  assert.deepEqual((await w.board('all', TOK.b)).body.me, before.me, 'the same hash after a wake-up');
  assert.equal(w.records(EASY).length, 2);
});

test('name reports: once per entry, then the admin lists and removes the entry', async () => {
  const w = makeWorld();
  await w.solve(EASY, TOK.b, { name: 'Rudename' });
  const s = (await w.solve(EASY, TOK.a)).body.stats;
  const entry = s.names[0].entry;
  let r = await w.call('/api/puzzles/report', { token: TOK.a, kind: 'puzzle', puzzleId: EASY.id, entry });
  assert.equal(r.status, 200);
  r = await w.call('/api/puzzles/report', { token: TOK.a, kind: 'puzzle', puzzleId: EASY.id, entry });
  assert.equal(r.body.error, 'ALREADY_REPORTED');
  assert.equal((await w.call('/api/puzzles/report', { token: TOK.a, kind: 'puzzle', puzzleId: EASY.id, entry: '0123456789abcdef' })).body.error, 'NO_SUCH_ENTRY');
  const lbEntry = (await w.board('all')).body.top.find((x) => x.name === 'Rudename').entry;
  assert.equal((await w.call('/api/puzzles/report', { token: TOK.a, kind: 'leaderboard', entry: lbEntry })).status, 200);
  const list = await w.reports.list();
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => x.reason === 'puzzleName' && x.name === 'Rudename' && x.gameId === null));
  // the admin removes both
  const SECRET = 'a-long-admin-secret-for-tests-0123456789';
  const admin = (body) => adminResponse(
    { method: 'POST', path: '/api/admin/puzzle-entries/remove', authorization: `Bearer ${SECRET}`, contentType: JSON_TYPE, text: JSON.stringify(body), addr: ADDR },
    {
      secret: SECRET, reports: w.reports, now: w.now, takedown: async () => false, removeFromLobby: async () => {},
      removePuzzleEntry: (kind, puzzleId, e) => (kind === 'puzzle' ? w.puzzle(puzzleId).removeEntry(e) : w.lb.removeEntry(e)),
    },
  );
  assert.deepEqual((await admin({ kind: 'puzzle', puzzleId: EASY.id, entry })).body, { ok: true, existed: true });
  assert.deepEqual((await admin({ kind: 'leaderboard', entry: lbEntry })).body, { ok: true, existed: true });
  assert.equal((await admin({ kind: 'puzzle', entry })).status, 400);
  assert.equal((await w.call(`/api/puzzles/${EASY.id}/stats`, { token: TOK.a })).body.stats.names.length, 0);
  assert.ok(!(await w.board('all')).body.top.some((x) => x.name === 'Rudename'));
  assert.ok((await w.reports.list()).every((x) => x.removed && x.handled));
});

test('the puzzle token lives in the puzzle progress and survives a cleaning', () => {
  const p = puzzleProgress({ token: TOK.a, sent: { [EASY.id]: true, bad: true } });
  assert.equal(p.token, TOK.a);
  assert.deepEqual(p.sent, { [EASY.id]: true });
  assert.equal(puzzleProgress({ token: '<script>' }).token, null);
});

test('the Durable Object wrappers in worker/index.js offer every method the routes call', () => {
  const src = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  const body = (cls) => {
    const start = src.indexOf(`export class ${cls} extends DurableObject`);
    assert.ok(start >= 0, cls);
    const next = src.indexOf('\nexport class ', start + 1);
    return src.slice(start, next < 0 ? undefined : next);
  };
  const wants = {
    PuzzleDO: ['open', 'result', 'stats', 'setShow', 'deleteToken', 'entryName', 'removeEntry', 'alarm'],
    LeaderboardDO: ['gate', 'award', 'board', 'setShow', 'deleteToken', 'entryName', 'removeEntry', 'alarm'],
    ReportsDO: ['add', 'addNameReport', 'markEntryRemoved', 'list', 'setHandled', 'adminAllowed', 'adminFailed'],
  };
  for (const [cls, methods] of Object.entries(wants)) {
    for (const m of methods) assert.match(body(cls), new RegExp(`\\n  async ${m}\\(`), `${cls}.${m}`);
  }
  assert.match(fs.readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'), /"tag": "v6", "new_sqlite_classes": \["PuzzleDO", "LeaderboardDO"\]/);
});

test('Beginner: worth 0 points, and a result sent by hand is ignored: nothing stored, no points, no stats', async () => {
  const B = BEGINNER_FILE.puzzles[0];
  assert.equal(B.band, 'beginner');
  assert.equal(puzzleResultCounts(B), false);
  assert.equal(puzzleResultCounts({ ...B, band: 'easy' }), false, 'anyWin alone is enough');
  assert.equal(puzzleResultCounts(EASY), true);
  // the server's set has every proved puzzle and no Beginner one, even if one were put into the file
  assert.equal(BY_ID.size, FILE.puzzles.length);
  const mixed = puzzleResultServerSet(FILE.puzzles.concat(BEGINNER_FILE.puzzles));
  assert.equal(mixed.size, FILE.puzzles.length);
  for (const p of BEGINNER_FILE.puzzles) assert.equal(mixed.has(p.id), false);
  const w = makeWorld();
  const opened = await w.open(B, TOK.a);
  const solved = await w.solve(B, TOK.a, { moves: B.line });
  const stats = await w.call(`/api/puzzles/${B.id}/stats`, { token: TOK.a });
  for (const r of [opened, solved, stats]) {
    assert.equal(r.status, 404);
    assert.equal(r.body.error, 'NO_SUCH_PUZZLE');
  }
  assert.equal(w.storages.has(B.id), false, 'no puzzle object was even made');
  assert.equal(w.notifyCalls, 0);
  const board = (await w.board('all', TOK.a)).body;
  assert.equal(board.top.length, 0);
  assert.equal(board.me, null);
  // a puzzle object that somehow got a Beginner puzzle stores nothing either
  const host = new PuzzleHost({ storage: new FakeStorage(), puzzle: B, notifyLeaderboard: async () => assert.fail('no award') });
  const hash = '0123456789abcdef0123456789abcdef';
  assert.equal((await host.open(hash, WED)).ok, false);
  assert.equal((await host.result({ hash, outcome: 'solved', hints: 0, attempts: 0, moves: B.line, name: 'Anna', show: true }, WED)).ok, false);
  assert.equal(host.storage.data.size, 0);
});

test('the page never sends a Beginner result: open and result return early, the progress ids leave Beginner out', () => {
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  for (const fn of ['puzzleResultOpened', 'puzzleResultSend']) {
    const body = new RegExp(`function ${fn}[\\s\\S]*?\\n}`).exec(ui)[0];
    assert.match(body, /if \(!onlineAvailable\(\) \|\| !puzzleResultCounts\([^)]*\)\) return;/, fn);
  }
  const ids = /function puzzleIdsOfProgress[\s\S]*?\n}/.exec(ui)[0];
  assert.match(ids, /filter\(\(id\) => !beginner\.has\(id\)\)/);
});
