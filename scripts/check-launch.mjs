// Milestone 9: lists what must still be done to the texts before launch: [PLACEHOLDERS] such as [YOUR NAME] or
// [CONTACT EMAIL], and the DRAFT marker of the Privacy Policy and Terms of Use; and warns when the daily puzzle's
// schedule (puzzles/daily.json) has fewer than 60 days left. Not part of `npm test` or CI.
//   npm run check:launch      (exit code 1 while anything is left)
import { isMain } from './is-main.mjs';
import fs from 'node:fs';
import { DAILY_MIN_DAYS_AHEAD, dailyDaysAhead, dailyPool } from './daily-schedule.mjs';
import { dailyDay } from '../src/daily.js';

/** Files whose text reaches the public page or describes the operator. */
export const LAUNCH_FILES = ['src/site-config.js', 'src/legal.js', 'src/i18n.js', 'src/index.template.html'];

/**
 * The issues in `files` ({path: text}): [{file, line, what}], one per placeholder and one for a DRAFT marker left on.
 * A placeholder is text in square brackets made of capital letters, digits and spaces, such as [YOUR NAME].
 */
export function findLaunchIssues(files) {
  const issues = [];
  for (const [file, text] of Object.entries(files)) {
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/\[([A-Z][A-Z0-9 ]{2,40})\]/g)) issues.push({ file, line: i + 1, what: `placeholder [${m[1]}]` });
      if (/^\s*legalDraft:\s*true\b/.test(line)) issues.push({ file, line: i + 1, what: 'DRAFT marker is on (legalDraft: true)' });
    });
  }
  return issues;
}

/**
 * The daily puzzle's schedule (puzzles/daily.json): a warning when fewer than DAILY_MIN_DAYS_AHEAD days are scheduled
 * from `today` on, and one for scheduled puzzles that have left the pool (those days use the fallback pick).
 */
export function findScheduleIssues(schedule, pool, today) {
  const issues = [];
  const days = (schedule && schedule.days) || {};
  const ahead = dailyDaysAhead(days, today);
  if (ahead < DAILY_MIN_DAYS_AHEAD) {
    issues.push({ file: 'puzzles/daily.json', line: 0, what: `warning: only ${ahead} day(s) of daily puzzles scheduled from ${today} (fewer than ${DAILY_MIN_DAYS_AHEAD}): run npm run daily:schedule and commit` });
  }
  const ids = new Set(pool.map((p) => p.id));
  const gone = Object.entries(days).filter(([d, id]) => d >= today && !ids.has(id));
  if (gone.length) issues.push({ file: 'puzzles/daily.json', line: 0, what: `warning: ${gone.length} scheduled puzzle(s) left the puzzle file (the fallback pick is used): ${gone.map(([d]) => d).join(', ')}` });
  return issues;
}

if (isMain(import.meta.url)) {
  const root = new URL('../', import.meta.url);
  const files = Object.fromEntries(LAUNCH_FILES.map((f) => [f, fs.readFileSync(new URL(f, root), 'utf8')]));
  const issues = findLaunchIssues(files);
  const readJson = (f) => JSON.parse(fs.readFileSync(new URL(f, root), 'utf8'));
  const schedule = fs.existsSync(new URL('puzzles/daily.json', root)) ? readJson('puzzles/daily.json') : null;
  issues.push(...findScheduleIssues(schedule, dailyPool(readJson('puzzles/classic.json'), readJson('puzzles/blocklist.json')), dailyDay(Date.now())));
  if (!issues.length) {
    console.log('Nothing left: no placeholders and no DRAFT markers. Have the texts been reviewed?');
  } else {
    console.log(`${issues.length} thing(s) to do before launch:`);
    for (const { file, line, what } of issues) console.log(`  ${file}${line ? `:${line}` : ''}  ${what}`);
  }
  process.exitCode = issues.length ? 1 : 0;
}
