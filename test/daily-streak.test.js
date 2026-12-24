// The daily puzzle's record in the browser (turrifex.daily.v1) and the streak (src/daily.js), with injected days.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAILY_KEEP_DAYS, DAILY_STORAGE_KEY, DailyStopwatch, dailyAddDays, dailyAddTime, dailyAdopt, dailyDay, dailyKeepBest, dailyProgress, dailyRecord, dailyShown,
  dailySolved, dailySpoil, dailyStatus, dailyStreak, dailyTimeText,
} from '../src/daily.js';

const solveOn = (pr, days, opts = { firstTry: true }) => {
  for (const d of days) dailySolved(pr, d, opts);
  return pr;
};

test('the key is versioned, and a broken or foreign record becomes an empty one', () => {
  assert.equal(DAILY_STORAGE_KEY, 'turrifex.daily.v1');
  for (const raw of [null, 'x', 7, { v: 2, days: { '2027-01-01': { solved: true } } }, { v: 1, days: 'no' }]) {
    assert.deepEqual(dailyProgress(raw), { v: 1, days: {}, best: 0, carry: null });
  }
  const pr = dailyProgress({ v: 1, best: -3, days: { '2027-01-01': { solved: true, firstTry: 'yes', ms: -5, spentMs: 'a' }, 'not a day': { solved: true }, '2027-02-30': {} } });
  assert.deepEqual(Object.keys(pr.days), ['2027-01-01']);
  assert.deepEqual(pr.days['2027-01-01'], { spentMs: 0, solved: true, firstTry: false, ms: null, shown: false, spoiled: false, sent: false });
  assert.equal(pr.best, 0);
  // a round trip through JSON keeps everything
  const full = solveOn(dailyProgress(null), ['2027-01-01', '2027-01-02']);
  dailyKeepBest(full, '2027-01-02');
  assert.deepEqual(dailyProgress(JSON.parse(JSON.stringify(full))), full);
});

test('streak: consecutive UTC days, alive until today ends, reset by a missed day', () => {
  const pr = solveOn(dailyProgress(null), ['2027-01-01', '2027-01-02', '2027-01-03']);
  assert.deepEqual(dailyStreak(pr, '2027-01-03'), { current: 3, best: 3 });
  // the next day, before solving it: still 3 (today is not over)
  assert.equal(dailyStreak(pr, '2027-01-04').current, 3);
  // a missed day: 0, the best stays
  assert.deepEqual(dailyStreak(pr, '2027-01-05'), { current: 0, best: 3 });
  solveOn(pr, ['2027-01-05']);
  assert.deepEqual(dailyStreak(pr, '2027-01-05'), { current: 1, best: 3 });
  // only opened, or the solution shown: not solved
  dailyAddTime(pr, '2027-01-06', 5000);
  assert.equal(dailyStreak(pr, '2027-01-07').current, 0);
  dailyShown(pr, '2027-01-07');
  dailySolved(pr, '2027-01-07', { firstTry: true }); // solved after the solution was shown: does not count
  assert.equal(dailyStatus(pr, '2027-01-07'), 'shown');
  assert.equal(dailyStreak(pr, '2027-01-07').current, 0);
});

test('streak: the same day solved twice counts once, and its first solve is kept', () => {
  const pr = dailyProgress(null);
  dailyAddTime(pr, '2027-01-01', 42000);
  dailySolved(pr, '2027-01-01', { firstTry: true });
  dailyAddTime(pr, '2027-01-01', 99000); // a replay after solving adds nothing
  dailySolved(pr, '2027-01-01', { firstTry: false });
  assert.deepEqual(pr.days['2027-01-01'], { spentMs: 42000, solved: true, firstTry: true, ms: 42000, shown: false, spoiled: false, sent: false });
  assert.deepEqual(dailyStreak(pr, '2027-01-01'), { current: 1, best: 1 });
  assert.equal(dailyStatus(pr, '2027-01-01'), 'first');
});

test('first try: a wrong move or the second hint earlier that day spoils it, also after Try again', () => {
  const pr = dailyProgress(null);
  dailyAddTime(pr, '2027-01-01', 3000);
  dailySpoil(pr, '2027-01-01');
  dailyAddTime(pr, '2027-01-01', 4000);
  dailySolved(pr, '2027-01-01', { firstTry: true }); // a new session after Try again knows nothing of the wrong move
  assert.equal(dailyStatus(pr, '2027-01-01'), 'solved');
  assert.equal(pr.days['2027-01-01'].ms, 7000);
  assert.equal(dailyTimeText(pr.days['2027-01-01'].ms), '0:07');
  assert.equal(dailyStatus(pr, '2027-01-02'), 'new');
  dailyRecord(pr, '2027-01-02');
  assert.equal(dailyStatus(pr, '2027-01-02'), 'started');
});

test('midnight UTC: a puzzle opened before midnight and solved after counts for its own day', () => {
  const pr = solveOn(dailyProgress(null), ['2027-01-01']);
  const before = Date.UTC(2027, 0, 2, 23, 59, 50);
  const day = dailyDay(before); // the page keeps the day it opened the puzzle for
  dailyAddTime(pr, day, 30000);
  const after = before + 30000;
  assert.equal(dailyDay(after), '2027-01-03');
  dailySolved(pr, day, { firstTry: true });
  assert.ok(pr.days['2027-01-02'].solved && !pr.days['2027-01-03']);
  assert.equal(dailyStreak(pr, dailyDay(after)).current, 2, 'alive on the new day');
  assert.equal(dailyStreak(pr, dailyDay(after + 24 * 3600 * 1000)).current, 0, 'gone a day later');
});

test('a device with a wrong time zone or a jumping clock: UTC days, future records ignored', () => {
  // 01:00 in Tokyo on 2 January is 16:00 UTC on 1 January: the same UTC day as for everybody
  assert.equal(dailyDay(Date.parse('2027-01-02T01:00:00+09:00')), '2027-01-01');
  assert.equal(dailyDay(Date.parse('2026-12-31T20:00:00-05:00')), '2027-01-01');
  const pr = solveOn(dailyProgress(null), ['2027-01-01', '2027-01-02']);
  // the clock was set a week ahead, a puzzle was solved, the clock went back
  solveOn(pr, ['2027-01-09']);
  assert.deepEqual(dailyStreak(pr, '2027-01-02'), { current: 2, best: 2 });
  // a clock set back by a year: no streak, nothing lost
  assert.deepEqual(dailyStreak(pr, '2026-01-02'), { current: 0, best: 0 });
  assert.equal(Object.keys(pr.days).length, 3);
  // the stopwatch runs on the monotonic clock only
  let mono = 1000;
  const w = new DailyStopwatch(() => mono);
  assert.equal(w.stop(), 0);
  w.start();
  mono += 2500;
  w.start(); // already running: no restart
  assert.equal(w.peek(), 2500);
  mono += 500;
  assert.equal(w.stop(), 3000);
  assert.ok(!w.running);
});

test('a streak longer than the days kept: at most DAILY_KEEP_DAYS days stored, the rest carried', () => {
  const pr = dailyProgress(null);
  const days = [];
  for (let k = 0; k < DAILY_KEEP_DAYS + 20; k++) days.push(dailyAddDays('2027-01-01', k));
  solveOn(pr, days);
  const last = days.at(-1);
  assert.equal(Object.keys(pr.days).length, DAILY_KEEP_DAYS);
  assert.deepEqual(pr.carry, { day: days[19], n: 20 });
  assert.deepEqual(dailyStreak(pr, last), { current: DAILY_KEEP_DAYS + 20, best: DAILY_KEEP_DAYS + 20 });
  assert.deepEqual(dailyStreak(dailyProgress(JSON.parse(JSON.stringify(pr))), last).current, DAILY_KEEP_DAYS + 20, 'after a reload');
  dailyKeepBest(pr, last);
  assert.equal(pr.best, DAILY_KEEP_DAYS + 20);
  // a later break: 1, the best stays
  solveOn(pr, [dailyAddDays(last, 2)]);
  assert.deepEqual(dailyStreak(pr, dailyAddDays(last, 2)), { current: 1, best: DAILY_KEEP_DAYS + 20 });
  // a gap among the removed days ends the carry
  const gap = dailyProgress(null);
  solveOn(gap, [dailyAddDays('2027-01-01', 0)]);
  dailyRecord(gap, dailyAddDays('2027-01-01', 1)); // opened, not solved
  solveOn(gap, days.slice(2));
  assert.equal(dailyStreak(gap, last).current, DAILY_KEEP_DAYS + 18);
});

test("the server's record of this browser fills in a lost one, and never changes a finished day", () => {
  const d = '2027-01-04';
  const pr = dailyProgress(null);
  assert.equal(dailyAdopt(pr, d, null), false); // the server knows no solve
  assert.deepEqual(pr.days, {});
  assert.equal(dailyAdopt(pr, d, { firstTry: true, ms: 30000, rank: 2 }), true);
  assert.equal(dailyStatus(pr, d), 'first');
  assert.equal(pr.days[d].ms, 30000);
  assert.equal(pr.days[d].sent, true); // never sent again
  assert.equal(dailyAdopt(pr, d, { firstTry: false, ms: 1, rank: null }), false);
  assert.equal(pr.days[d].ms, 30000);
  const shown = dailyProgress(null);
  dailyShown(shown, d);
  assert.equal(dailyAdopt(shown, d, { firstTry: true, ms: 30000 }), false);
  assert.equal(dailyStatus(shown, d), 'shown');
});
