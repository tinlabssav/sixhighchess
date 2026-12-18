// Milestone 9: the Privacy Policy, Terms of Use and Credits, the operator config and the launch checker.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LEGAL_TEXTS, LEGAL_PAGES, legalBlocks, legalDuration, legalIsDraft } from '../src/legal.js';
import { SITE_CONFIG } from '../src/site-config.js';
import { LANGUAGES } from '../src/i18n.js';
import { RETENTION } from '../src/retention.js';
import { REPORT_LIMITS } from '../server/reports.js';
import { findLaunchIssues, LAUNCH_FILES } from '../scripts/check-launch.mjs';

const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const shape = (blocks) => blocks.map(([type, c]) => (type === 'ul' ? `ul${c.length}` : type));
const blockPlaceholders = (blocks) => blocks.map(([type, c]) => (c === undefined ? [] : placeholders(type === 'ul' ? c.join(' ') : c)));

test('every legal text exists in all six languages with the same blocks and placeholders', () => {
  for (const page of LEGAL_PAGES) {
    const en = LEGAL_TEXTS[page].en;
    for (const { code } of LANGUAGES) {
      const blocks = LEGAL_TEXTS[page][code];
      assert.ok(blocks, `${page}/${code} missing`);
      assert.deepEqual(shape(blocks), shape(en), `${page}/${code}: blocks differ from English`);
      assert.deepEqual(blockPlaceholders(blocks), blockPlaceholders(en), `${page}/${code}: placeholders differ`);
      for (const [, c] of blocks) for (const s of [c].flat().filter(Boolean)) assert.ok(s.trim() && !/<\w/.test(s), `${page}/${code}: empty or HTML`);
    }
  }
});

test('the texts credit Six MaKING by József Dorsonczky and never claim the name or any permission', () => {
  for (const page of LEGAL_PAGES) {
    for (const { code } of LANGUAGES) {
      const all = LEGAL_TEXTS[page][code].map(([, c]) => [c].flat().join(' ')).join(' ');
      if (page !== 'privacy') assert.match(all, /Six MaKING/, `${page}/${code}`);
      if (page !== 'privacy') assert.match(all, /József Dorsonczky|Dorsonczky József/, `${page}/${code}`);
      assert.doesNotMatch(all, /licen[cs]ed (by|from) .*Dorsonczky|official|permission of/i, `${page}/${code}`);
    }
  }
  const termsEn = LEGAL_TEXTS.terms.en.map(([, c]) => [c].flat().join(' ')).join(' ');
  assert.match(termsEn, /not made or endorsed by József Dorsonczky/);
});

test('the privacy policy quotes the retention periods from src/retention.js in every language', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(legalDuration(RETENTION.finishedGameMs, 'en'), `${RETENTION.finishedGameMs / day} days`);
  assert.equal(legalDuration(RETENTION.abortedGameMs, 'en'), '24 hours');
  assert.equal(legalDuration(RETENTION.lobbyListingMs, 'en'), '1 hour');
  assert.equal(legalDuration(RETENTION.reportMs, 'ru'), '90 дней');
  assert.equal(legalDuration(RETENTION.abortedGameMs, 'ru'), '24 часа');
  assert.equal(RETENTION.reportMs, REPORT_LIMITS.keepMs, 'reports are kept as long as the policy says');
  for (const { code } of LANGUAGES) {
    const text = legalBlocks('privacy', code).map(([, c]) => [c].flat().join(' ')).join(' ');
    for (const ms of [RETENTION.finishedGameMs, RETENTION.unfinishedGameMs, RETENTION.abortedGameMs, RETENTION.lobbyListingMs, RETENTION.reportMs, RETENTION.addressCountMs]) {
      assert.ok(text.includes(legalDuration(ms, code)), `${code}: ${legalDuration(ms, code)}`);
    }
    assert.doesNotMatch(text, /\{\w+\}/, `${code}: unfilled placeholder`);
    assert.ok(text.includes(SITE_CONFIG.contactEmail) && text.includes(SITE_CONFIG.operatorName));
  }
});

test('the privacy policy describes what the code really keeps', () => {
  const en = legalBlocks('privacy', 'en').map(([, c]) => [c].flat().join(' ')).join(' ');
  // in the browser: settings (incl. name), the per-game seat codes, the lobby code; no cookies, no analytics
  for (const key of ['turrifex.settings.v1', 'turrifex.token.', 'turrifex.lobby', 'turrifex.puzzles.v1']) {
    assert.ok(['storage.js', 'online.js', 'lobby-client.js', 'puzzles.js'].some((f) => fs.readFileSync(`src/${f}`, 'utf8').includes(key)), key);
  }
  assert.match(en, /puzzle progress/);
  assert.match(en, /settings, including the language and the name/);
  assert.match(en, /seat code for each online game/);
  assert.match(en, /no accounts, no cookies, no analytics and no advertising/);
  for (const f of fs.readdirSync('src').filter((n) => n.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(`src/${f}`, 'utf8'), /document\.cookie/, `${f} uses cookies`);
  }
  assert.match(en, /Cloudflare/);
  assert.match(en, /Delete this game/);
  assert.match(en, /salted hash of the reporter’s seat code/);
  assert.match(en, /keyed hash, not the address itself/);
});

test('the DRAFT marker is on for privacy and terms until the config turns it off', () => {
  assert.equal(legalIsDraft('privacy'), SITE_CONFIG.legalDraft);
  assert.equal(legalIsDraft('terms'), SITE_CONFIG.legalDraft);
  assert.equal(legalIsDraft('credits'), false);
  assert.equal(legalIsDraft('privacy', { legalDraft: false }), false);
});

test('the launch checker lists placeholders and the DRAFT marker, and is quiet when all is done', () => {
  const issues = findLaunchIssues({
    'a.js': "name: '[YOUR NAME]',\nemail: '[CONTACT EMAIL]', // fine: [lowercase] and arrays [1, 2]\n  legalDraft: true,\n",
  });
  assert.deepEqual(issues, [
    { file: 'a.js', line: 1, what: 'placeholder [YOUR NAME]' },
    { file: 'a.js', line: 2, what: 'placeholder [CONTACT EMAIL]' },
    { file: 'a.js', line: 3, what: 'DRAFT marker is on (legalDraft: true)' },
  ]);
  assert.deepEqual(findLaunchIssues({ 'b.js': "name: 'Vass Bálint',\n  legalDraft: false,\nconst x = [A];\n" }), []);
  // the real files: today the operator's details are still placeholders
  const real = Object.fromEntries(LAUNCH_FILES.map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const found = findLaunchIssues(real).map((i) => i.what);
  for (const p of ['[YOUR NAME]', '[CONTACT EMAIL]']) assert.ok(found.includes(`placeholder ${p}`) || !Object.values(SITE_CONFIG).includes(p));
  assert.ok(JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts['check:launch']);
});

test('milestone 14: the privacy policy describes puzzle results and the leaderboard in every language', async () => {
  const { t } = await import('../src/i18n.js');
  for (const { code } of LANGUAGES) {
    const text = legalBlocks('privacy', code).map(([, c]) => [c].flat().join(' ')).join(' ');
    for (const ms of [RETENTION.puzzleRecordMs, RETENTION.leaderboardEntryMs, RETENTION.puzzleOpenedMs]) {
      assert.ok(text.includes(legalDuration(ms, code)), `${code}: ${legalDuration(ms, code)}`);
    }
    // the policy names the real Settings switch and button, in the page's own words
    assert.ok(text.includes(t('set.puzzleNames', {}, code)), `${code}: the "Show my name" switch`);
    assert.ok(text.includes(t('btn.deletePuzzleResults', {}, code)), `${code}: the delete button`);
    assert.ok(text.includes('200') && text.includes('10') && text.includes('50'), `${code}: the numbers shown and kept`);
  }
  const en = legalBlocks('privacy', 'en').map(([, c]) => [c].flat().join(' ')).join(' ');
  assert.match(en, /keyed hash of your puzzle code \(never the code itself\)/);
  assert.match(en, /names of players who gave up are never shown/);
  assert.match(en, /If you have already cleared this site’s data/);
  assert.doesNotMatch(en, /It is never sent anywhere/, 'puzzle results are sent now');
  assert.equal(legalIsDraft('privacy'), SITE_CONFIG.legalDraft, 'the DRAFT banner stays');
});
