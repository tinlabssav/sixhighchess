// The daily puzzle's schedule (PUZZLES.md, "Daily puzzle"): puzzles/daily.json maps each UTC day to a puzzle id.
//   npm run daily:schedule                 (appends days so that today and the next 364 days are scheduled)
//   npm run daily:schedule -- --today 2027-03-01 --days 365     (as if run on another day; for testing)
//   npm run daily:schedule -- --replace-withdrawn               (after puzzles were withdrawn: the days after today that
//                                                                use one get another puzzle, by the same rules; adds no day)
//
// Rules for every new day (dailyScheduleExtend below):
//  - the band by weekday: Monday and Tuesday Easy, Wednesday to Friday Medium, Saturday and Sunday Hard;
//  - at most DAILY_DEFEND_PER_WEEK Defend puzzles in a week (Monday to Sunday, UTC);
//  - no puzzle again until every puzzle of its band has been used (the least used ones are the candidates);
//  - never two puzzles from the same source game within DAILY_SOURCE_GAP_DAYS days;
//  - among the candidates, a pick by a hash of the fixed seed and the day, so the same file and pool always give the
//    same result.
// Only appends: a day already in the file is never changed (but for --replace-withdrawn, and then never today or a past
// day: people have played those), and days before tomorrow are never added (they were
// already shown, from the file or from the fallback pick by date). The pool is the current verified puzzle set
// (puzzles/classic.json) without the blocklisted ids.
import fs from 'node:fs';
import { isMain } from './is-main.mjs';
import {
  DAILY_LAUNCH_DAY, DAILY_SCHEDULE_VERSION, dailyAddDays, dailyBand, dailyEligible, dailyDay, dailyDaysBetween, dailyHash, dailyIsDay, dailyWeekStart,
} from '../src/daily.js';

export const DAILY_SCHEDULE_SEED = 'turrifex-daily-1';
export const DAILY_DEFEND_PER_WEEK = 2;
export const DAILY_SOURCE_GAP_DAYS = 30;
/** npm run check:launch warns when fewer days than this are scheduled from today. */
export const DAILY_MIN_DAYS_AHEAD = 60;

/** The source game of a puzzle: its `source` without the ply ('mine2/123@45' -> 'mine2/123'). */
export const dailySourceGame = (p) => String(p.source || p.id).split('@')[0];

/**
 * The pool: shipped puzzles that are not blocklisted and may be a daily (dailyEligible: never the Beginner band), as
 * {id, band, type, source}.
 */
export function dailyPool(puzzleFile, blocklist = { ids: [] }) {
  const blocked = new Set(blocklist.ids || []);
  return puzzleFile.puzzles.filter((p) => !blocked.has(p.id) && dailyEligible(p)).map((p) => ({ id: p.id, band: p.band, type: p.type, source: p.source }));
}

/**
 * Appends days to `days` ({day: id}) from `from` to `until` (both included; days already there are skipped and kept).
 * Returns a new object; `days` is not changed. Throws if no puzzle fits a day (never with the shipped pool).
 */
export function dailyScheduleExtend(days, pool, { from, until, seed = DAILY_SCHEDULE_SEED }) {
  const out = { ...days };
  const byId = new Map(pool.map((p) => [p.id, p]));
  const used = new Map(); // id -> times scheduled
  for (const id of Object.values(out)) used.set(id, (used.get(id) || 0) + 1);
  for (let day = from; dailyDaysBetween(day, until) >= 0; day = dailyAddDays(day, 1)) {
    if (out[day]) continue;
    const band = dailyBand(day);
    // sources of the last DAILY_SOURCE_GAP_DAYS - 1 days (and any later day already in the file)
    const near = new Set();
    for (let k = -(DAILY_SOURCE_GAP_DAYS - 1); k < DAILY_SOURCE_GAP_DAYS; k++) {
      const id = out[dailyAddDays(day, k)];
      if (k !== 0 && id && byId.has(id)) near.add(dailySourceGame(byId.get(id)));
    }
    const monday = dailyWeekStart(day);
    let defends = 0;
    for (let k = 0; k < 7; k++) {
      const id = out[dailyAddDays(monday, k)];
      if (id && byId.has(id) && byId.get(id).type === 'defend') defends++;
    }
    let cands = pool.filter((p) => p.band === band && !near.has(dailySourceGame(p)) && (defends < DAILY_DEFEND_PER_WEEK || p.type !== 'defend'));
    if (!cands.length) throw new Error(`no puzzle fits ${day} (band ${band})`);
    const least = Math.min(...cands.map((p) => used.get(p.id) || 0));
    cands = cands.filter((p) => (used.get(p.id) || 0) === least).sort((a, b) => (a.id < b.id ? -1 : 1));
    const pick = cands[dailyHash(`${seed}|${day}`) % cands.length];
    out[day] = pick.id;
    used.set(pick.id, least + 1);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Gives every day after `today` whose puzzle is not in the pool any more (withdrawn: PUZZLES.md, "Withdrawing a puzzle")
 * another puzzle by the rules above; every other day stays. Returns {days, changed: [{day, from, to}]}.
 */
export function dailyReplaceWithdrawn(days, pool, { today, seed = DAILY_SCHEDULE_SEED }) {
  const ids = new Set(pool.map((p) => p.id));
  const gone = Object.keys(days).filter((d) => dailyDaysBetween(today, d) > 0 && !ids.has(days[d])).sort();
  let out = Object.fromEntries(Object.entries(days).filter(([d]) => !gone.includes(d)));
  for (const day of gone) out = dailyScheduleExtend(out, pool, { from: day, until: day, seed });
  return { days: out, changed: gone.map((day) => ({ day, from: days[day], to: out[day] })) };
}

/** The first day the script may add: the launch day for an empty file, else tomorrow (or the day after the last entry). */
export function dailyScheduleStart(days, today, launch = DAILY_LAUNCH_DAY) {
  const keys = Object.keys(days).sort();
  if (!keys.length) return dailyDaysBetween(launch, today) > 0 ? today : launch;
  const afterLast = dailyAddDays(keys[keys.length - 1], 1);
  const tomorrow = dailyAddDays(today, 1);
  return dailyDaysBetween(afterLast, tomorrow) > 0 ? tomorrow : afterLast;
}

/** Days scheduled from `today` on (today included). */
export function dailyDaysAhead(days, today) {
  return Object.keys(days).filter((d) => dailyDaysBetween(today, d) >= 0).length;
}

/** The file's text: one day per line, so a diff shows exactly the days added. */
export function dailyScheduleText(file) {
  const entries = Object.entries(file.days).map(([d, id]) => `    ${JSON.stringify(d)}: ${JSON.stringify(id)}`);
  return (
    '{\n' +
    `  "about": ${JSON.stringify(file.about)},\n` +
    `  "v": ${file.v},\n` +
    `  "seed": ${JSON.stringify(file.seed)},\n` +
    `  "days": {\n${entries.join(',\n')}\n  }\n}\n`
  );
}

export const DAILY_SCHEDULE_ABOUT =
  'The daily puzzle: UTC day -> puzzle id. Written by npm run daily:schedule, which only appends (or, with --replace-withdrawn, replaces withdrawn puzzles of days to come); never edit a past day. See PUZZLES.md, "Daily puzzle".';

if (isMain(import.meta.url)) {
  const root = new URL('../', import.meta.url);
  const arg = (name, dflt) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : dflt;
  };
  const today = arg('--today', dailyDay(Date.now()));
  const ahead = Number(arg('--days', '365'));
  if (!dailyIsDay(today) || !(ahead > 0)) throw new Error('usage: --today YYYY-MM-DD --days N');
  const fileUrl = new URL('puzzles/daily.json', root);
  const file = fs.existsSync(fileUrl)
    ? JSON.parse(fs.readFileSync(fileUrl, 'utf8'))
    : { about: DAILY_SCHEDULE_ABOUT, v: DAILY_SCHEDULE_VERSION, seed: DAILY_SCHEDULE_SEED, days: {} };
  const pool = dailyPool(
    JSON.parse(fs.readFileSync(new URL('puzzles/classic.json', root), 'utf8')),
    JSON.parse(fs.readFileSync(new URL('puzzles/blocklist.json', root), 'utf8')),
  );
  const replaceOnly = process.argv.includes('--replace-withdrawn');
  if (replaceOnly) {
    const { days, changed } = dailyReplaceWithdrawn(file.days, pool, { today, seed: file.seed });
    file.days = days;
    for (const c of changed) console.log(`${c.day}: ${c.from} -> ${c.to}`);
    console.log(`${changed.length} day(s) after ${today} got another puzzle.`);
  }
  const from = dailyScheduleStart(file.days, today);
  const until = dailyAddDays(today, ahead - 1); // today and the next ahead - 1 days
  const before = Object.keys(file.days).length;
  const days = !replaceOnly && dailyDaysBetween(from, until) >= 0 ? dailyScheduleExtend(file.days, pool, { from, until, seed: file.seed }) : file.days;
  const added = Object.keys(days).length - before;
  fs.writeFileSync(fileUrl, dailyScheduleText({ ...file, about: DAILY_SCHEDULE_ABOUT, days }));
  const missing = Object.entries(days).filter(([, id]) => !pool.some((p) => p.id === id));
  console.log(`puzzles/daily.json: ${added ? `${added} day(s) added (${from} to ${until})` : 'nothing to add'}, ${Object.keys(days).length} in all, ${dailyDaysAhead(days, today)} from today on.`);
  if (missing.length) console.log(`warning: ${missing.length} scheduled puzzle(s) are no longer in the pool; those days use the fallback pick: ${missing.map(([d]) => d).join(', ')}`);
}
