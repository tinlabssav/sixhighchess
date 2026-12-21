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
 * The fallback for a day missing from the schedule: a puzzle of the day's band picked by a hash of the date, from
 * `pool` ([{id, band}], any order: it is sorted by id first). Any band if that band is empty; null for an empty pool.
 */
export function dailyFallbackId(day, pool) {
  const all = [...pool].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
  if (id && pool.some((p) => p.id === id)) return id;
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
