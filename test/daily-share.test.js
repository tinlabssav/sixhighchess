// "Share result" of the daily puzzle (src/daily.js dailyShareText): spoiler-free, in all six languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyShareText, dailyProgress, dailySolved, dailyAddTime, dailyShown, dailyStreak } from '../src/daily.js';
import { LANGUAGES, t } from '../src/i18n.js';

const langs = LANGUAGES.map((l) => (typeof l === 'string' ? l : l.code));

test('the share text has the number, the time, first try and the streak, and the link on its own line', () => {
  const pr = dailyProgress(null);
  for (const d of ['2027-01-01', '2027-01-02']) dailySolved(pr, d, { firstTry: true });
  dailyAddTime(pr, '2027-01-03', 42_900);
  dailySolved(pr, '2027-01-03', { firstTry: true });
  const tr = (k, v) => t(k, v, 'en');
  const streak = dailyStreak(pr, '2027-01-03').current;
  const text = dailyShareText(tr, { number: 123, record: pr.days['2027-01-03'], streak, url: 'https://example.test/daily' });
  assert.equal(text, 'Turrifex Daily #123: solved on the first try in 0:42, streak 3\nhttps://example.test/daily');
  // not on the first try; no link in the offline file
  const pr2 = dailyProgress(null);
  dailyAddTime(pr2, '2027-01-03', 75_000);
  dailySolved(pr2, '2027-01-03', { firstTry: false });
  assert.equal(dailyShareText(tr, { number: 7, record: pr2.days['2027-01-03'], streak: 1, url: '' }), 'Turrifex Daily #7: solved in 1:15, streak 1');
});

test('nothing to share before the day is solved, or after the solution was shown', () => {
  const pr = dailyProgress(null);
  const tr = (k, v) => t(k, v, 'en');
  assert.equal(dailyShareText(tr, { number: 1, record: pr.days['2027-01-03'], streak: 0, url: '' }), null);
  dailyShown(pr, '2027-01-03');
  dailySolved(pr, '2027-01-03', { firstTry: false });
  assert.equal(dailyShareText(tr, { number: 1, record: pr.days['2027-01-03'], streak: 0, url: '' }), null);
});

test('in every language: Turrifex, the values filled in, no placeholder left, and no move or square of the puzzle', () => {
  assert.equal(langs.length, 6);
  const moveLike = /\b[a-f][1-6]\b|[+#]|\d-[a-f]/;
  for (const lang of langs) {
    for (const firstTry of [true, false]) {
      const text = dailyShareText((k, v) => t(k, v, lang), { number: 123, record: { solved: true, firstTry, ms: 42_000 }, streak: 7, url: '' });
      assert.match(text, /^Turrifex/, lang);
      assert.ok(text.includes('123') && text.includes('0:42') && text.includes('7'), `${lang}: ${text}`);
      assert.ok(!/[{}]/.test(text), `${lang}: ${text}`);
      assert.ok(!moveLike.test(text.replace('#123', '')), `${lang}: ${text}`);
    }
    assert.notEqual(t('dl.share.first', { num: 1, time: '0:01', n: 1 }, lang), t('dl.share.solved', { num: 1, time: '0:01', n: 1 }, lang), lang);
  }
});
