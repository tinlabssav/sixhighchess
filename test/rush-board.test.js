// The Rush leaderboard's ranking and weeks (src/rush-board.js): pure, no storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rushBoardCountdown, rushBoardRanked, rushBoardView, rushBoardWeek, rushBoardIsWeek, RUSH_BOARD_RANKS_SHOWN, RUSH_BOARD_ROWS_MAX } from '../src/rush-board.js';

const entry = (player, score, name = 'P' + player, more = {}) => ({ player, score, name, ...more });
const ranks = (list) => list.map((e) => e.rank);

test('standard competition ranking: 8, 6, 6, 4 gives 1, 2, 2, 4', () => {
  const list = rushBoardRanked([entry('a', 4), entry('b', 6), entry('c', 8), entry('d', 6)]);
  assert.deepEqual(list.map((e) => e.score), [8, 6, 6, 4]);
  assert.deepEqual(ranks(list), [1, 2, 2, 4]);
  assert.deepEqual(list.map((e) => e.tied), [false, true, true, false]);
});

test('the rank depends on the score only: accuracy, time and the way the run ended change nothing', () => {
  const list = rushBoardRanked([
    entry('a', 9, 'A', { accuracy: 0.5, ms: 180000, reason: 'time', at: 5 }),
    entry('b', 9, 'B', { accuracy: 1, ms: 60000, reason: 'strikes', at: 1 }),
    entry('c', 9, 'C', { accuracy: 0.9, ms: 1, reason: 'pool', at: 9 }),
    entry('d', 2),
  ]);
  assert.deepEqual(ranks(list), [1, 1, 1, 4]);
});

test('tied rows come in the same order whatever order they were stored in', () => {
  const all = [entry('c', 5, 'Same'), entry('a', 5, 'Same'), entry('b', 5, 'Ann'), entry('d', 5, null)];
  const want = ['d', 'b', 'a', 'c'];
  for (const list of [all, all.slice().reverse(), [all[2], all[0], all[3], all[1]]]) assert.deepEqual(rushBoardRanked(list).map((e) => e.player), want);
});

test('a tie at the edge of the list is never cut, except by the safety cap', () => {
  const many = Array.from({ length: 19 }, (_, i) => entry('x' + i, 100 - i));
  const tied = Array.from({ length: 7 }, (_, i) => entry('t' + i, 10));
  const view = rushBoardView([...many, ...tied, entry('low', 9)], 'low');
  assert.equal(view.top.length, 26);
  assert.equal(view.top.at(-1).rank, RUSH_BOARD_RANKS_SHOWN);
  assert.deepEqual(view.me, { rank: 27, tied: false, score: 9 }); // my rank, outside the list
  assert.equal(rushBoardView(Array.from({ length: 300 }, (_, i) => entry('t' + i, 3)), null).top.length, RUSH_BOARD_ROWS_MAX);
});

test('a view marks my row and holds no player hash', () => {
  const view = rushBoardView([entry('a', 5), entry('b', 5)], 'b');
  assert.deepEqual(view.top, [{ rank: 1, tied: true, name: 'Pa', score: 5 }, { rank: 1, tied: true, name: 'Pb', score: 5, me: true }]);
  assert.deepEqual(rushBoardView([], null), { top: [], me: null });
});

test('the week is Monday 00:00 to Sunday 24:00 UTC', () => {
  const monday = Date.UTC(2026, 11, 28);
  assert.deepEqual(rushBoardWeek(monday), { key: '2026-12-28', start: monday, end: Date.UTC(2027, 0, 4) });
  assert.equal(rushBoardWeek(monday - 1).key, '2026-12-21');
  assert.equal(rushBoardWeek(Date.UTC(2027, 0, 3, 23, 59, 59, 999)).key, '2026-12-28');
  assert.ok(rushBoardIsWeek('2026-12-28'));
  for (const bad of ['2026-12-27', '2026-13-40', 'week', null, '2026-02-30']) assert.equal(rushBoardIsWeek(bad), false);
});

test('the countdown to the reset: whole days and the rest', () => {
  assert.deepEqual(rushBoardCountdown(7 * 86_400_000), { days: 7, rest: 0 });
  assert.deepEqual(rushBoardCountdown(2 * 86_400_000 + 3_600_001), { days: 2, rest: 3_601_000 });
  assert.deepEqual(rushBoardCountdown(-5), { days: 0, rest: 0 });
});
