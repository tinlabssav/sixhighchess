// The daily puzzle's schedule (scripts/daily-schedule.mjs, puzzles/daily.json) and the shared day logic (src/daily.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DAILY_DEFEND_PER_WEEK, DAILY_MIN_DAYS_AHEAD, DAILY_SOURCE_GAP_DAYS, DAILY_SCHEDULE_SEED, dailyDaysAhead, dailyPool, dailyReplaceWithdrawn, dailyScheduleExtend,
  dailyScheduleStart, dailyScheduleText, dailySourceGame,
} from '../scripts/daily-schedule.mjs';
import { findScheduleIssues } from '../scripts/check-launch.mjs';
import {
  DAILY_LAUNCH_DAY, dailyAddDays, dailyBand, dailyDay, dailyDaysBetween, dailyFallbackId, dailyIsDay, dailyNumber, dailyPuzzleId, dailyWeekStart, dailyWeekday,
} from '../src/daily.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const FILE = read('puzzles/daily.json');
const POOL = dailyPool(read('puzzles/classic.json'), read('puzzles/blocklist.json'));
const BLOCK = read('puzzles/blocklist.json');
// the puzzles of days gone by may have been withdrawn since: the days stay as they were played
const POOL_THEN = POOL.concat((BLOCK.removed || []).concat(BLOCK.defendRemoved).filter((p) => Object.entries(FILE.days).some(([d, id]) => id === p.id && d <= ((BLOCK.withdrawn || {})[id] || ''))));
const BY_ID = new Map(POOL.map((p) => [p.id, p]));

/** Checks the weekday ramp, the Defend cap, no repeats while unused puzzles remain, and the source gap. */
function checkRules(days, pool) {
  const byId = new Map(pool.map((p) => [p.id, p]));
  const list = Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1));
  const defendsPerWeek = new Map();
  const seen = new Map(); // band -> Set
  for (const [i, [day, id]] of list.entries()) {
    const p = byId.get(id);
    assert.ok(p, `${day}: ${id} is not in the pool`);
    assert.equal(p.band, dailyBand(day), `${day}: band`);
    if (p.type === 'defend') defendsPerWeek.set(dailyWeekStart(day), (defendsPerWeek.get(dailyWeekStart(day)) || 0) + 1);
    const inBand = seen.get(p.band) || new Set();
    if (inBand.has(id)) assert.ok(inBand.size >= pool.filter((q) => q.band === p.band).length - 2 * DAILY_SOURCE_GAP_DAYS, `${day}: ${id} repeated early`);
    inBand.add(id);
    seen.set(p.band, inBand);
    for (const [d2, id2] of list.slice(Math.max(0, i - DAILY_SOURCE_GAP_DAYS + 1), i)) {
      assert.notEqual(dailySourceGame(byId.get(id2)), dailySourceGame(p), `${day} and ${d2} come from the same game`);
    }
  }
  for (const [week, n] of defendsPerWeek) assert.ok(n <= DAILY_DEFEND_PER_WEEK, `week of ${week}: ${n} defences`);
}

test('days are UTC dates: the device time zone never matters, and midnight UTC is the rollover', () => {
  const t = Date.UTC(2026, 11, 31, 23, 59, 59, 999);
  assert.equal(dailyDay(t), '2026-12-31');
  assert.equal(dailyDay(t + 1), '2027-01-01');
  // a time written with a +14:00 or -12:00 offset is the same instant, so the same day
  assert.equal(dailyDay(Date.parse('2027-01-01T13:00:00+14:00')), '2026-12-31');
  assert.equal(dailyDay(Date.parse('2026-12-31T11:59:59-12:00')), '2026-12-31');
  assert.equal(dailyAddDays('2028-02-28', 1), '2028-02-29');
  assert.equal(dailyAddDays('2027-03-01', -1), '2027-02-28');
  assert.equal(dailyDaysBetween('2026-12-21', '2027-12-21'), 365);
  assert.ok(dailyIsDay('2028-02-29') && !dailyIsDay('2027-02-29') && !dailyIsDay('2027-1-01') && !dailyIsDay(20270101));
  assert.equal(dailyWeekday('2026-12-21'), 0, '21 December 2026 is a Monday');
  assert.equal(dailyNumber(DAILY_LAUNCH_DAY), 1);
  assert.equal(dailyNumber(dailyAddDays(DAILY_LAUNCH_DAY, 122)), 123);
});

test('the weekday ramp: Monday and Tuesday Easy, Wednesday to Friday Medium, the weekend Hard', () => {
  const bands = [0, 1, 2, 3, 4, 5, 6].map((k) => dailyBand(dailyAddDays('2026-12-21', k)));
  assert.deepEqual(bands, ['easy', 'easy', 'medium', 'medium', 'medium', 'hard', 'hard']);
});

test('the committed schedule follows every rule and starts at the launch day', () => {
  const days = FILE.days;
  assert.equal(FILE.v, 1);
  assert.equal(FILE.seed, DAILY_SCHEDULE_SEED);
  assert.ok(Object.keys(days).every(dailyIsDay));
  assert.equal(Object.keys(days).sort()[0], DAILY_LAUNCH_DAY);
  const keys = Object.keys(days).sort();
  for (let i = 1; i < keys.length; i++) assert.equal(dailyDaysBetween(keys[i - 1], keys[i]), 1, `gap after ${keys[i - 1]}`);
  assert.ok(keys.length >= 365);
  assert.equal(new Set(Object.values(days)).size, keys.length, 'no puzzle twice within the first year');
  checkRules(days, POOL_THEN);
  assert.equal(fs.readFileSync(new URL('../puzzles/daily.json', import.meta.url), 'utf8'), dailyScheduleText(FILE), 'the file is written by the script');
});

test('the schedule is deterministic and regenerating only appends: earlier days never change', () => {
  const a = dailyScheduleExtend({}, POOL, { from: '2026-12-21', until: '2027-12-20' });
  const b = dailyScheduleExtend({}, POOL, { from: '2026-12-21', until: '2027-12-20' });
  assert.deepEqual(a, b);
  // the next run, a month later: the existing days are kept exactly, new ones follow the rules with them
  const today = '2027-01-21';
  const from = dailyScheduleStart(a, today);
  assert.equal(from, '2027-12-21');
  const more = dailyScheduleExtend(a, POOL, { from, until: dailyAddDays(today, 364) });
  for (const [d, id] of Object.entries(a)) assert.equal(more[d], id, d);
  assert.equal(Object.keys(more).length, 365 + 31);
  checkRules(more, POOL);
  // a pool that changed (puzzles removed) changes nothing already scheduled
  const smaller = POOL.filter((p, i) => i % 3);
  const more2 = dailyScheduleExtend(a, smaller, { from, until: dailyAddDays(today, 364) });
  for (const [d, id] of Object.entries(a)) assert.equal(more2[d], id, d);
  // the start: never before tomorrow once the file has days (today and earlier were already shown)
  assert.equal(dailyScheduleStart({ '2027-01-01': 'x' }, '2027-03-10'), '2027-03-11');
  assert.equal(dailyScheduleStart({}, '2026-12-01'), DAILY_LAUNCH_DAY);
  assert.equal(dailyScheduleStart({}, '2027-02-01'), '2027-02-01');
});

test('withdrawn puzzles: only days after today get another one, by the same rules; today and past days never change', () => {
  const days = dailyScheduleExtend({}, POOL, { from: '2026-12-21', until: '2027-12-20' });
  const today = '2027-01-10';
  const gone = ['2026-12-30', today, '2027-01-11', '2027-03-04', '2027-12-20'];
  const pool = POOL.filter((p) => !gone.some((d) => days[d] === p.id));
  const { days: after, changed } = dailyReplaceWithdrawn(days, pool, { today });
  assert.deepEqual(changed.map((c) => c.day), gone.slice(2));
  assert.deepEqual(Object.keys(after), Object.keys(days));
  for (const [d, id] of Object.entries(days)) assert.equal(after[d] !== id, gone.slice(2).includes(d), d);
  assert.equal(new Set(Object.values(after)).size, 365, 'no puzzle twice');
  checkRules(after, POOL);
  assert.deepEqual(dailyReplaceWithdrawn(after, pool, { today }).changed, [], 'a second run changes nothing');
  assert.deepEqual(dailyReplaceWithdrawn(FILE.days, POOL, { today: Object.keys(FILE.days)[0] }).changed.filter((c) => c.day > dailyDay(Date.now())), [], 'the committed file has no withdrawn puzzle to come');
});

test('a small pool: no repeat until the band is used up, at most two Defend puzzles a week, 30 days between games', () => {
  const pool = [];
  for (const band of ['easy', 'medium', 'hard']) {
    for (let i = 0; i < 40; i++) pool.push({ id: `${band[0]}${String(i).padStart(9, '0')}`, band, type: i % 2 ? 'defend' : 'win', source: `run/${band}${i}@3` });
  }
  const days = dailyScheduleExtend({}, pool, { from: '2027-01-04', until: '2027-12-31' });
  const easyDays = Object.entries(days).filter(([d]) => dailyBand(d) === 'easy');
  // 40 easy puzzles: the first 40 easy days use each once
  assert.equal(new Set(easyDays.slice(0, 40).map(([, id]) => id)).size, 40);
  const defends = new Map();
  for (const [d, id] of Object.entries(days)) {
    if (pool.find((p) => p.id === id).type === 'defend') defends.set(dailyWeekStart(d), (defends.get(dailyWeekStart(d)) || 0) + 1);
  }
  assert.ok([...defends.values()].every((n) => n <= 2));
  assert.ok([...defends.values()].some((n) => n === 2));
  // the same game twice within 30 days is refused, even if that leaves nothing
  const oneGame = [{ id: 'a000000000', band: 'easy', type: 'win', source: 'g/1@1' }, { id: 'a000000001', band: 'easy', type: 'win', source: 'g/1@5' }];
  assert.throws(() => dailyScheduleExtend({}, oneGame, { from: '2027-01-04', until: '2027-01-05' }), /no puzzle fits 2027-01-05/);
});

test('a day missing from the schedule, or whose puzzle left the file, gets a deterministic pick by date', () => {
  const day = '2030-06-05'; // a Wednesday: Medium
  const id = dailyPuzzleId(day, FILE.days, POOL);
  assert.equal(id, dailyPuzzleId(day, null, [...POOL].reverse()), 'the pool order does not matter');
  assert.equal(BY_ID.get(id).band, 'medium');
  assert.notEqual(dailyFallbackId('2030-06-04', POOL), dailyFallbackId('2030-06-05', POOL));
  const first = Object.keys(FILE.days)[0];
  assert.equal(dailyPuzzleId(first, FILE.days, POOL), FILE.days[first]);
  const without = POOL.filter((p) => p.id !== FILE.days[first]);
  assert.equal(dailyPuzzleId(first, FILE.days, without), dailyFallbackId(first, without));
  assert.equal(dailyFallbackId(first, []), null);
});

test('npm run check:launch warns when fewer than 60 days are scheduled', () => {
  const last = Object.keys(FILE.days).sort().at(-1);
  assert.deepEqual(findScheduleIssues(FILE, POOL, DAILY_LAUNCH_DAY), []);
  const late = dailyAddDays(last, -(DAILY_MIN_DAYS_AHEAD - 2));
  assert.equal(dailyDaysAhead(FILE.days, late), DAILY_MIN_DAYS_AHEAD - 1);
  const issues = findScheduleIssues(FILE, POOL, late);
  assert.equal(issues.length, 1);
  assert.match(issues[0].what, /only 59 day\(s\).*npm run daily:schedule/);
  assert.equal(findScheduleIssues(FILE, POOL, dailyAddDays(late, -1)).length, 0);
  assert.match(findScheduleIssues(null, POOL, late)[0].what, /only 0 day/);
  const gone = POOL.filter((p) => p.id !== FILE.days[DAILY_LAUNCH_DAY]);
  assert.match(findScheduleIssues(FILE, gone, DAILY_LAUNCH_DAY)[0].what, /1 scheduled puzzle\(s\) left/);
});

test('the Beginner band is never a daily puzzle: not in the schedule, the script\'s pool or the fallback pick; Easy days stay Easy', () => {
  const beginner = read('puzzles/beginner.json').puzzles;
  const ids = new Set(beginner.map((p) => p.id));
  for (const [day, id] of Object.entries(FILE.days)) {
    assert.ok(!ids.has(id), `${day}: a Beginner puzzle`);
    assert.notEqual(BY_ID.get(id) && BY_ID.get(id).band, 'beginner', day);
  }
  // Mondays and Tuesdays stay Easy
  for (const [day, id] of Object.entries(FILE.days)) if (['easy'].includes(dailyBand(day))) assert.equal(BY_ID.get(id).band, 'easy', day);
  // even if Beginner puzzles were put into the file the script reads, its pool leaves them out
  const classic = read('puzzles/classic.json');
  const mixed = dailyPool({ puzzles: classic.puzzles.concat(beginner) }, read('puzzles/blocklist.json'));
  assert.equal(mixed.length, POOL.length);
  assert.ok(mixed.every((p) => !ids.has(p.id)));
  // the fallback pick (the page passes every puzzle it knows, Beginner included) never picks one, on any weekday
  const known = POOL.concat(beginner.map((p) => ({ id: p.id, band: p.band, anyWin: true })));
  for (let i = 0; i < 60; i++) {
    const day = dailyAddDays('2027-01-04', i);
    const id = dailyFallbackId(day, known);
    assert.ok(!ids.has(id), `${day}: fallback ${id}`);
    assert.equal(BY_ID.get(id).band, dailyBand(day), day);
  }
  // a pool of Beginner puzzles alone has no daily at all, and a scheduled Beginner id is not used
  assert.equal(dailyFallbackId('2027-01-04', beginner), null);
  assert.equal(dailyPuzzleId('2027-01-04', { '2027-01-04': beginner[0].id }, known) === beginner[0].id, false);
});
