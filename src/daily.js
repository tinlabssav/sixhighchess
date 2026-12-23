/**
 * The daily puzzle (PUZZLES.md, "Daily puzzle"): one puzzle per UTC day, the same for everybody. Pure: no DOM, no
 * storage, no real clock; time is passed in as a number (ms since 1970, UTC). Shared by the schedule script
 * (scripts/daily-schedule.mjs), the Worker (/api/daily) and the page. Every top-level name starts with daily / DAILY,
 * because the page puts every source file into one scope.
 *
 * A day is written as its UTC date, 'YYYY-MM-DD'. The schedule (puzzles/daily.json) maps days to puzzle ids; a day
 * that is missing from it, or whose puzzle has left the puzzle file, gets a deterministic pick by a hash of the date
 * (dailyFallbackId), so the feature never breaks.
 */

/** Daily #1. The number of a day counts from here (changing it changes only the numbers shown, never the puzzles). */
export const DAILY_LAUNCH_DAY = '2026-12-21';

/** The schedule file's version. */
export const DAILY_SCHEDULE_VERSION = 1;

const DAILY_DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Difficulty by weekday (0 Monday ... 6 Sunday): Monday and Tuesday Easy, Wednesday to Friday Medium, the weekend Hard. */
export const DAILY_WEEKDAY_BAND = Object.freeze(['easy', 'easy', 'medium', 'medium', 'medium', 'hard', 'hard']);

/** The UTC day of a time: 'YYYY-MM-DD'. The device's time zone never matters. */
export function dailyDay(ms) {
  return new Date(Math.floor(ms / DAILY_DAY_MS) * DAILY_DAY_MS).toISOString().slice(0, 10);
}

/** True for a well-formed day string of a real date. */
export function dailyIsDay(day) {
  const m = DAILY_DAY_RE.exec(typeof day === 'string' ? day : '');
  if (!m) return false;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) && dailyDay(ms) === day;
}

/** 00:00 UTC of a day, in ms. */
export function dailyDayStart(day) {
  const m = DAILY_DAY_RE.exec(day);
  if (!m) throw new Error(`not a day: ${day}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** The day `n` days after `day` (n may be negative). */
export function dailyAddDays(day, n) {
  return dailyDay(dailyDayStart(day) + n * DAILY_DAY_MS);
}

/** Whole days from a to b (b - a). */
export function dailyDaysBetween(a, b) {
  return Math.round((dailyDayStart(b) - dailyDayStart(a)) / DAILY_DAY_MS);
}

/** 0 Monday ... 6 Sunday. */
export function dailyWeekday(day) {
  return (new Date(dailyDayStart(day)).getUTCDay() + 6) % 7;
}

/** The Monday of the week (Monday to Sunday, UTC) that holds `day`. */
export function dailyWeekStart(day) {
  return dailyAddDays(day, -dailyWeekday(day));
}

/** The difficulty band of a day's puzzle. */
export function dailyBand(day) {
  return DAILY_WEEKDAY_BAND[dailyWeekday(day)];
}

/** The daily number of a day: 1 on DAILY_LAUNCH_DAY. */
export function dailyNumber(day, launch = DAILY_LAUNCH_DAY) {
  return dailyDaysBetween(launch, day) + 1;
}

/** A 53-bit string hash (cyrb53), for the fallback pick and the schedule's seeded choices. */
export function dailyHash(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * May puzzle p be a daily puzzle? Only one of the proved set's bands (Easy, Medium, Hard): never the Beginner band
 * (puzzles/beginner.json, `anyWin`), which the schedule script never sees either.
 */
export function dailyEligible(p) {
  return Boolean(p && typeof p.id === 'string' && ['easy', 'medium', 'hard'].includes(p.band) && p.anyWin !== true);
}

/**
 * The fallback for a day missing from the schedule: a puzzle of the day's band picked by a hash of the date, from
 * `pool` ([{id, band}], any order: it is sorted by id first; puzzles that may not be a daily are left out). Any of those
 * bands if that band is empty; null for an empty pool.
 */
export function dailyFallbackId(day, pool) {
  const all = [...pool].filter(dailyEligible).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!all.length) return null;
  const band = dailyBand(day);
  const inBand = all.filter((p) => p.band === band);
  const list = inBand.length ? inBand : all;
  return list[dailyHash('daily|' + day) % list.length].id;
}

/**
 * The puzzle id of a day: the schedule's entry if that puzzle is in `pool` ([{id, band}]), else the fallback.
 * `schedule` is the `days` object of puzzles/daily.json ({day: id}), or null.
 */
export function dailyPuzzleId(day, schedule, pool) {
  const id = schedule && Object.prototype.hasOwnProperty.call(schedule, day) ? schedule[day] : null;
  if (id && pool.some((p) => p.id === id && dailyEligible(p))) return id;
  return dailyFallbackId(day, pool);
}

/**
 * What /api/daily answers for time `now`: the UTC day, its number, its puzzle id and how long until the next one.
 * `pool`: the shipped puzzles as [{id, band}].
 */
export function dailyInfo(now, schedule, pool, launch = DAILY_LAUNCH_DAY) {
  const day = dailyDay(now);
  const msLeft = dailyDayStart(day) + DAILY_DAY_MS - now;
  return { day, number: dailyNumber(day, launch), id: dailyPuzzleId(day, schedule, pool), now, msLeft, secondsLeft: Math.ceil(msLeft / 1000) };
}

/**
 * The page's idea of the current time for the daily puzzle. Until it hears from the server it uses the device clock
 * (the offline file always does). After sync() it counts from the server's time with a monotonic clock
 * (performance.now in the page), so a phone whose clock is wrong, or changed while the page is open, still gets the
 * right day and countdown. Both clocks are injected: { wall: () => ms since 1970, mono: () => ms, only differences count }.
 */
export class DailyClock {
  constructor({ wall, mono }) {
    this.wall = wall;
    this.mono = mono;
    this.base = null; // {server, mono}: the server's time at mono time `mono`
  }

  /** The server said `serverNow`; the request left at mono time `sentAt` and the answer came at `receivedAt`. */
  sync(serverNow, sentAt, receivedAt) {
    if (!Number.isFinite(serverNow) || !(receivedAt >= sentAt)) return false;
    this.base = { server: serverNow + (receivedAt - sentAt) / 2, mono: receivedAt };
    return true;
  }

  get synced() {
    return this.base !== null;
  }

  /** The current time, ms since 1970 (UTC). */
  now() {
    return this.base ? this.base.server + (this.mono() - this.base.mono) : this.wall();
  }

  /** The current UTC day. */
  today() {
    return dailyDay(this.now());
  }

  /** Ms until the next day starts. */
  msLeft() {
    const now = this.now();
    return dailyDayStart(dailyDay(now)) + DAILY_DAY_MS - now;
  }
}

/** A countdown as h:mm:ss (or m:ss under an hour), from ms; never negative. */
export function dailyCountdownText(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The browser's daily puzzle record, in localStorage under this key (PUZZLES.md, "Daily puzzle"). */
export const DAILY_STORAGE_KEY = 'turrifex.daily.v1';
/** At most this many days are kept (the most recent dates; by count, never by the clock, which may be wrong). Longer streaks are carried (dailyPrune). */
export const DAILY_KEEP_DAYS = 400;

const dailyNum = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * A clean record from whatever was stored: {v: 1, days: {day: {spentMs, solved, firstTry, ms, shown, spoiled, sent}}, best}.
 *   spentMs  time the puzzle was on screen with the tab visible, that day, before it was finished (see DailyStopwatch)
 *   solved   solved that day (without having shown the solution first); ms: spentMs at the solve
 *   firstTry solved without a wrong move, without the second hint and without the solution (the first hint is allowed)
 *   shown    the solution was shown before it was solved: the day does not count as solved
 *   spoiled  a wrong move or the second hint was used: a later solve is not on the first try
 *   sent     the solve was accepted by the server (online only)
 *   best     the longest streak seen
 *   carry    {day, n}: a streak through days no longer kept (dailyPrune)
 */
export function dailyProgress(raw) {
  const out = { v: 1, days: {}, best: 0, carry: null };
  if (!raw || typeof raw !== 'object' || raw.v !== 1) return out;
  const days = raw.days && typeof raw.days === 'object' ? raw.days : {};
  const c = raw.carry;
  if (c && typeof c === 'object' && dailyIsDay(c.day) && Number.isInteger(c.n) && c.n > 0) out.carry = { day: c.day, n: c.n };
  const keys = Object.keys(days).filter(dailyIsDay).sort();
  for (const d of keys) {
    const r = days[d] && typeof days[d] === 'object' ? days[d] : {};
    out.days[d] = {
      spentMs: dailyNum(r.spentMs),
      solved: r.solved === true,
      firstTry: r.solved === true && r.firstTry === true,
      ms: r.solved === true && Number.isFinite(r.ms) && r.ms >= 0 ? r.ms : null,
      shown: r.shown === true && r.solved !== true,
      spoiled: r.spoiled === true,
      sent: r.sent === true,
    };
  }
  out.best = Number.isInteger(raw.best) && raw.best > 0 ? raw.best : 0;
  dailyPrune(out);
  return out;
}

/**
 * Keeps the most recent DAILY_KEEP_DAYS days. A streak that runs through the removed days is kept as `carry`
 * ({day, n}: n solved days in a row ending on `day`, the last removed day), so a streak can be longer than the days kept.
 */
export function dailyPrune(pr) {
  const keys = Object.keys(pr.days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - DAILY_KEEP_DAYS))) {
    const before = pr.carry && dailyDaysBetween(pr.carry.day, k) === 1 ? pr.carry.n : 0;
    pr.carry = pr.days[k].solved ? { day: k, n: before + 1 } : null;
    delete pr.days[k];
  }
  return pr;
}

/** The record of one day, made if missing. */
export function dailyRecord(pr, day) {
  if (!pr.days[day]) {
    pr.days[day] = { spentMs: 0, solved: false, firstTry: false, ms: null, shown: false, spoiled: false, sent: false };
    dailyPrune(pr);
  }
  return pr.days[day];
}

/** True once the day's puzzle is solved or its solution was shown: nothing about the day changes any more. */
export const dailyFinished = (r) => Boolean(r && (r.solved || r.shown));

/** Adds time spent on the day's puzzle (ignored once it is finished). */
export function dailyAddTime(pr, day, ms) {
  const r = dailyRecord(pr, day);
  if (!dailyFinished(r) && Number.isFinite(ms) && ms > 0) r.spentMs += ms;
  return r;
}

/** A wrong move or the second hint: a later solve is no longer on the first try. */
export function dailySpoil(pr, day) {
  const r = dailyRecord(pr, day);
  if (!dailyFinished(r)) r.spoiled = true;
  return r;
}

/** Show solution before solving: the day stays unsolved. */
export function dailyShown(pr, day) {
  const r = dailyRecord(pr, day);
  if (!dailyFinished(r)) r.shown = true;
  return r;
}

/** Solved (firstTry: the session's own judgement, see PuzzleSession.firstTry). Only the first finish counts. */
export function dailySolved(pr, day, { firstTry }) {
  const r = dailyRecord(pr, day);
  if (dailyFinished(r)) return r;
  r.solved = true;
  r.firstTry = Boolean(firstTry) && !r.spoiled;
  r.ms = r.spentMs;
  return r;
}

/**
 * The server knows a solve of `day` by this browser's token (`me` of its stats: {firstTry, ms}) that the browser's own
 * record lacks (the record was lost, the token was not): the record is made from it. Never over a finished day.
 * Returns true when the record changed.
 */
export function dailyAdopt(pr, day, me) {
  if (!me || typeof me !== 'object' || !Number.isFinite(me.ms) || me.ms < 0 || dailyFinished(pr.days[day])) return false;
  const r = dailyRecord(pr, day);
  r.solved = true;
  r.firstTry = me.firstTry === true;
  r.ms = me.ms;
  r.sent = true;
  return true;
}

/** The state shown on the card: 'new' (never opened), 'started', 'solved', 'first' (solved on the first try) or 'shown'. */
export function dailyStatus(pr, day) {
  const r = pr.days[day];
  if (!r) return 'new';
  if (r.solved) return r.firstTry ? 'first' : 'solved';
  if (r.shown) return 'shown';
  return 'started'; // opened (the record is made when the puzzle is first shown)
}

/**
 * Measures how long the daily puzzle is on screen with the tab visible. The page calls start() when the puzzle is
 * shown and the player may move (after the opening animation), stop() when the tab is hidden, the screen is left or
 * the puzzle is finished; stop() returns the time since start(). `mono` is a monotonic clock (performance.now in the
 * page), so a change of the device clock does not count.
 */
export class DailyStopwatch {
  constructor(mono) {
    this.mono = mono;
    this.since = null;
  }

  get running() {
    return this.since !== null;
  }

  start() {
    if (this.since === null) this.since = this.mono();
  }

  /** Stops; the ms since start() (0 if it was not running). */
  stop() {
    if (this.since === null) return 0;
    const ms = Math.max(0, this.mono() - this.since);
    this.since = null;
    return ms;
  }

  /** The ms since start() without stopping (0 if not running). */
  peek() {
    return this.since === null ? 0 : Math.max(0, this.mono() - this.since);
  }
}

/** A solving time as m:ss (h:mm:ss from an hour), rounded down to whole seconds. */
export function dailyTimeText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * The spoiler-free share text of a solved daily puzzle: number, first try or not, time and streak, then the link on its
 * own line (none in the offline file, which has no address to share). No moves, no goal, no position. `tr(key, vars)`
 * is the page's translator; null when the day is not solved (the button is not shown then).
 */
export function dailyShareText(tr, { number, record, streak, url }) {
  if (!record || !record.solved) return null;
  const text = tr(record.firstTry ? 'dl.share.first' : 'dl.share.solved', {
    num: number,
    time: dailyTimeText(record.ms || 0),
    n: Math.max(1, streak | 0),
  });
  return url ? `${text}\n${url}` : text;
}

/**
 * The streak on `today`: consecutive UTC days with the daily puzzle solved, ending today, or yesterday while today's
 * puzzle is still open (the streak is not lost before today ends). A missed day resets it. Records of days after
 * `today` (a device clock that was set ahead and back again) are ignored, and the order the days were played in does
 * not matter, so a clock that jumps cannot raise the streak. best: the longest run among the kept days or stored.
 * @returns {{current: number, best: number}}
 */
export function dailyStreak(pr, today) {
  const solved = (d) => Boolean(pr.days[d] && pr.days[d].solved);
  let current = 0;
  let day = solved(today) ? today : dailyAddDays(today, -1);
  for (;;) {
    if (solved(day)) {
      current++;
      day = dailyAddDays(day, -1);
    } else {
      if (pr.carry && pr.carry.day === day && dailyDaysBetween(day, today) > 0) current += pr.carry.n; // older days, no longer kept
      break;
    }
  }
  let best = Math.max(pr.best || 0, current);
  let run = pr.carry && dailyDaysBetween(pr.carry.day, today) > 0 ? pr.carry.n : 0;
  let prev = run ? pr.carry.day : null;
  for (const d of Object.keys(pr.days).sort()) {
    if (!solved(d) || dailyDaysBetween(d, today) < 0) continue;
    run = prev && dailyDaysBetween(prev, d) === 1 ? run + 1 : 1;
    prev = d;
    best = Math.max(best, run);
  }
  return { current, best };
}

/** Keeps the longest streak in the record (the days themselves are kept for DAILY_KEEP_DAYS only). */
export function dailyKeepBest(pr, today) {
  pr.best = dailyStreak(pr, today).best;
  return pr.best;
}
