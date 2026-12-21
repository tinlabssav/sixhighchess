// The daily puzzle: the server's day (/api/daily, worker/daily-routes.js) and the page's clock (src/daily.js), with
// injected time.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DailyClock, dailyCountdownText, dailyInfo, dailyNumber, DAILY_LAUNCH_DAY } from '../src/daily.js';
import { dailyRouteResponse, isDailyRoute } from '../worker/daily-routes.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const SCHEDULE = read('puzzles/daily.json').days;
const POOL = read('puzzles/classic.json').puzzles.map((p) => ({ id: p.id, band: p.band }));
const SEC = 1000;
const HOUR = 3600 * SEC;

test('/api/daily: the UTC day, its number, its puzzle and the time left, rolling over at midnight UTC', async () => {
  const lastMs = Date.UTC(2026, 11, 22, 23, 59, 59, 500);
  const a = (await dailyRouteResponse({ method: 'GET', path: '/api/daily' }, { now: lastMs, schedule: SCHEDULE, pool: POOL })).body;
  assert.deepEqual(a, { day: '2026-12-22', number: 2, id: SCHEDULE['2026-12-22'], now: lastMs, msLeft: 500, secondsLeft: 1 });
  const b = dailyInfo(lastMs + 500, SCHEDULE, POOL);
  assert.equal(b.day, '2026-12-23');
  assert.equal(b.number, 3);
  assert.equal(b.id, SCHEDULE['2026-12-23']);
  assert.equal(b.msLeft, 24 * HOUR);
  assert.equal(b.secondsLeft, 86400);
  assert.equal(dailyInfo(Date.UTC(2026, 11, 21, 0, 0, 0), SCHEDULE, POOL).number, 1);
  assert.equal(dailyNumber('2026-12-20'), 0, 'the day before launch');
  // a day after the schedule ends still has a puzzle (the fallback pick)
  const far = dailyInfo(Date.UTC(2031, 0, 1, 12), SCHEDULE, POOL);
  assert.ok(POOL.some((p) => p.id === far.id));
  assert.equal((await dailyRouteResponse({ method: 'POST', path: '/api/daily' }, { now: lastMs, schedule: SCHEDULE, pool: POOL })).status, 405);
  assert.ok(isDailyRoute('/api/daily') && isDailyRoute('/api/daily/result') && !isDailyRoute('/api/dailyx'));
});

test('the page clock: the device clock until the server answers, then the server time on a monotonic clock', () => {
  let wall = Date.UTC(2020, 0, 1, 12); // a phone whose clock is years off
  let mono = 1000;
  const clock = new DailyClock({ wall: () => wall, mono: () => mono });
  assert.equal(clock.today(), '2020-01-01');
  assert.ok(!clock.synced);
  const server = Date.UTC(2026, 11, 22, 23, 59, 0);
  // the request took 400 ms: the answer is taken to be 200 ms old
  assert.ok(clock.sync(server, 600, 1000));
  assert.equal(clock.now(), server + 200);
  assert.equal(clock.today(), '2026-12-22');
  assert.equal(clock.msLeft(), 60 * SEC - 200);
  // the device clock jumps (the user changes it): nothing changes for the daily puzzle
  wall += 30 * 24 * HOUR;
  assert.equal(clock.today(), '2026-12-22');
  // midnight UTC passes on the monotonic clock: the next day, a full day left
  mono += 60 * SEC - 200;
  assert.equal(clock.today(), '2026-12-23');
  assert.equal(clock.msLeft(), 24 * HOUR);
  assert.ok(!clock.sync(NaN, 0, 1) && !clock.sync(server, 5, 1), 'a bad answer is ignored');
});

test('the offline file: the device clock, in UTC whatever the time zone', () => {
  // 00:30 on 23 December in Budapest (UTC+1) is still 22 December in UTC
  const clock = new DailyClock({ wall: () => Date.parse('2026-12-23T00:30:00+01:00'), mono: () => 0 });
  assert.equal(clock.today(), '2026-12-22');
  assert.equal(clock.msLeft(), 30 * 60 * SEC);
  assert.equal(DAILY_LAUNCH_DAY, '2026-12-21');
});

test('the countdown text', () => {
  assert.equal(dailyCountdownText(0), '0:00');
  assert.equal(dailyCountdownText(-5), '0:00');
  assert.equal(dailyCountdownText(59 * SEC + 1), '1:00');
  assert.equal(dailyCountdownText(42 * SEC), '0:42');
  assert.equal(dailyCountdownText(HOUR), '1:00:00');
  assert.equal(dailyCountdownText(23 * HOUR + 5 * 60 * SEC + 9 * SEC), '23:05:09');
});
