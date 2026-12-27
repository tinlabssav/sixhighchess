// Builds dist/index.html: one self-contained file (CSS + engine + session + UI inlined).
// A single file opens by double-click (browsers block ES-module imports from file://) and is easy to host anywhere.
//   node build.mjs
import fs from 'node:fs';
import crypto from 'node:crypto';
import { headersFile, robotsFile } from './worker/headers.js';
import { previewBlock } from './worker/preview.js';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

// Strip ES-module syntax so the three source files can share one script scope.
const stripModule = (src) =>
  src
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*\r?\n/gm, '')
    .replace(/^export\s+/gm, '');

// protocol.js, clock-sync.js, remote-session.js and online.js are the client side of online play (milestones 3 and 4);
// names.js (milestone 5) is the name rule shared with the server, and must come before protocol.js, which uses it.
// lobby-protocol.js (milestone 6, the presets and message lists) needs protocol.js; lobby-client.js needs online.js.
// Milestone 8: the computer opponent's Web Worker runs this same script (engine.js, bot.js and bot-worker.js are in it):
// ui.js starts it from a Blob URL of the script's own text, BOT_WORKER_SOURCE, so it works from disk too and the page
// carries no second copy of the engine. In the worker there is no document: bot-worker.js answers messages and ui.js
// does not start the page.
const workerPrelude = "const BOT_WORKER_SOURCE = typeof document !== 'undefined' && document.currentScript ? document.currentScript.textContent : null;";

// Puzzles (PUZZLES.md): the full set is served as a static file, dist/puzzles/classic.json, asked for with a version
// query (the file's hash), so a browser never keeps an old copy after an update. This page carries the easiest
// puzzles of each band (at most PUZZLE_EMBED_BYTES of JSON) so that the puzzle screen works offline too.
const PUZZLE_EMBED_BYTES = 50 * 1024;
// ... and the first Expert puzzles besides, so that the other bands keep what they had
const EXPERT_EMBED_BYTES = 12 * 1024;
const puzzleFileUrl = new URL('./puzzles/classic.json', import.meta.url);
let puzzlePrelude = 'const PUZZLES_EMBEDDED = null;\nconst PUZZLES_URL = undefined;\nconst PUZZLES_BAND_URLS = null;';
let puzzleText = null;
const puzzleBandFiles = {};
if (fs.existsSync(puzzleFileUrl)) {
  puzzleText = fs.readFileSync(puzzleFileUrl, 'utf8');
  const file = JSON.parse(puzzleText);
  const isDefault = (c) => !c || (c.size === 5 && c.firstPlayer === 'r' && c.drawOnThreefold === true);
  const compact = (p) => {
    const { id, type, side, n, m, line, band, rank, config, moves } = p; // (mSteps is for the checks only)
    return { id, type, side, ...(type === 'win' ? { n } : { m }), line, band, rank, ...(isDefault(config) ? {} : { config }), moves };
  };
  // the easiest first, taking one band after another in turn, until the size limit
  const bands = ['easy', 'medium', 'hard'].map((b) => file.puzzles.filter((p) => p.band === b).sort((a, b2) => a.rank - b2.rank));
  const chosen = [];
  let bytes = 0;
  for (let i = 0; bands.some((b) => i < b.length); i++) {
    for (const b of bands) {
      if (i >= b.length) continue;
      const size = JSON.stringify(compact(b[i])).length + 1;
      if (bytes + size > PUZZLE_EMBED_BYTES) continue;
      chosen.push(compact(b[i]));
      bytes += size;
    }
  }
  let expertBytes = 0;
  for (const p of file.puzzles.filter((x) => x.band === 'expert').sort((a, b) => a.rank - b.rank)) {
    const size = JSON.stringify(compact(p)).length + 1;
    if (expertBytes + size > EXPERT_EMBED_BYTES) break;
    chosen.push(compact(p));
    expertBytes += size;
  }
  const embedded = JSON.stringify({ v: file.v, puzzles: chosen });
  const hash = crypto.createHash('sha256').update(puzzleText).digest('hex').slice(0, 12);
  // one file per band (dist/puzzles/classic-<band>.json), loaded when that band is first needed, so a phone does not
  // fetch the whole set; the whole file stays too (pages still open from before ask for it, and the Worker bundles it)
  const bandUrls = {};
  for (const band of ['easy', 'medium', 'hard', 'expert']) {
    const text = JSON.stringify({ v: file.v, band, puzzles: file.puzzles.filter((p) => p.band === band) }).replace(/\},\{"id"/g, '},\n{"id"') + '\n';
    const h = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
    puzzleBandFiles[band] = text;
    bandUrls[band] = `/puzzles/classic-${band}.json?v=${h}`;
  }
  puzzlePrelude = `const PUZZLES_EMBEDDED = ${embedded};\nconst PUZZLES_URL = '/puzzles/classic.json?v=${hash}';\nconst PUZZLES_BAND_URLS = ${JSON.stringify(bandUrls)};`;
  console.log(`puzzles: ${chosen.length} of ${file.puzzles.length} embedded (${(embedded.length / 1024).toFixed(1)} KB)`);
}

// Ids of withdrawn puzzles (puzzles/blocklist.json), 10 hex digits each, one after another: an old link to one shows a
// page that says so (also offline), instead of "not found". The reasons and the puzzles themselves are not served.
const blockFileUrl = new URL('./puzzles/blocklist.json', import.meta.url);
const blockFile = fs.existsSync(blockFileUrl) ? JSON.parse(fs.readFileSync(blockFileUrl, 'utf8')) : { ids: [] };
puzzlePrelude += `\nconst PUZZLES_WITHDRAWN = '${blockFile.ids.slice().sort().join('')}';`;
// Shorter puzzles replaced by a longer one that contains them (old id -> new id): the old link opens the longer one.
puzzlePrelude += `\nconst PUZZLES_REPLACED = ${JSON.stringify(blockFile.replaced || {})};`;

// The daily puzzle (PUZZLES.md, "Daily puzzle"): on the site the page asks /api/daily for the day and its puzzle (the
// server's clock); the schedule is embedded as well, for the offline file (device clock) and if that request fails.
// Only the last two years of the file (counted back from its last day, so the build does not depend on the date).
let dailyPrelude = 'const DAILY_SCHEDULE_DAYS = null;';
const dailyFileUrl = new URL('./puzzles/daily.json', import.meta.url);
if (fs.existsSync(dailyFileUrl)) {
  const days = JSON.parse(fs.readFileSync(dailyFileUrl, 'utf8')).days || {};
  const keys = Object.keys(days).sort();
  const cut = keys.length ? new Date(Date.parse(keys[keys.length - 1]) - 730 * 864e5).toISOString().slice(0, 10) : '';
  const kept = Object.fromEntries(keys.filter((d) => d >= cut).map((d) => [d, days[d]]));
  dailyPrelude = `const DAILY_SCHEDULE_DAYS = ${JSON.stringify(kept)};`;
  console.log(`daily: ${Object.keys(kept).length} scheduled days embedded`);
}

// Beginner puzzles (PUZZLES.md, "Beginner puzzles"): the band "beginner" of the Puzzles screen and the first puzzles of
// every Puzzle Rush run. Embedded whole in a compact form (small, and needed at once, also offline); no file of their
// own on the site. Never part of puzzles/classic.json, so never in the daily schedule or the server's puzzle set.
let beginnerPrelude = 'const BEGINNER_PUZZLES = null;';
const beginnerFileUrl = new URL('./puzzles/beginner.json', import.meta.url);
if (fs.existsSync(beginnerFileUrl)) {
  const file = JSON.parse(fs.readFileSync(beginnerFileUrl, 'utf8'));
  const def = (c) => !c || (c.size === 5 && c.firstPlayer === 'r' && c.drawOnThreefold === true);
  const compact = file.puzzles
    .slice()
    .sort((a, b) => a.rank - b.rank)
    .map(({ id, rank, side, line, config, moves }) => ({ id, type: 'win', n: 1, band: 'beginner', rank, anyWin: true, side, line, ...(def(config) ? {} : { config }), moves }));
  const text = JSON.stringify({ v: file.v, puzzles: compact });
  beginnerPrelude = `const BEGINNER_PUZZLES = ${text};`;
  console.log(`beginner: ${compact.length} puzzles embedded (${(text.length / 1024).toFixed(1)} KB)`);
}

const js = [workerPrelude, puzzlePrelude, dailyPrelude, beginnerPrelude].concat(['./src/engine.js', './src/clock.js', './src/session.js', './src/i18n.js', './src/storage.js', './src/new-game.js', './src/front-page.js', './src/names.js', './src/protocol.js', './src/retention.js', './src/lobby-protocol.js', './src/clock-sync.js', './src/remote-session.js', './src/game-record.js', './src/replay-session.js', './src/analysis-tree.js', './src/analysis-session.js', './src/bot.js', './src/solver.js', './src/analysis-engine.js', './src/analysis-display.js', './src/analysis-review-constants.js', './src/analysis-review.js', './src/warmup.js', './src/puzzles.js', './src/puzzle-results.js', './src/daily.js', './src/puzzle-session.js', './src/rush.js', './src/rush-board.js', './src/bot-worker.js', './src/bot-session.js', './src/online.js', './src/lobby-client.js', './src/site-config.js', './src/legal.js', './src/admin.js', './src/puzzle-social.js', './src/viewport.js', './src/result-view.js', './src/tower-badge.js', './src/ui.js'].map((f) => stripModule(read(f)))).join('\n');
const script = `(function () {\n'use strict';\n${js}\n})();`;
if (script.includes('</script>')) throw new Error('script contains </script>');

// Optional: if you own a web licence for Abolition, put the file at fonts/Abolition-Regular.woff2 (or .woff / .otf / .ttf)
// and it is embedded into dist/index.html. Without it the page uses a locally installed Abolition, else a free fallback.
let abolitionSrc = '';
for (const [ext, fmt, mime] of [['woff2', 'woff2', 'font/woff2'], ['woff', 'woff', 'font/woff'], ['otf', 'opentype', 'font/otf'], ['ttf', 'truetype', 'font/ttf']]) {
  const url = new URL(`./fonts/Abolition-Regular.${ext}`, import.meta.url);
  if (fs.existsSync(url)) {
    abolitionSrc = `url(data:${mime};base64,${fs.readFileSync(url).toString('base64')}) format('${fmt}'), `;
    console.log(`embedding fonts/Abolition-Regular.${ext}`);
    break;
  }
}

// Milestone 9: the title font (a renamed 17 KB subset of Saira Extra Condensed, open licence) is embedded so the page needs no
// other site and the offline file looks the same. IBM Plex (body text) is served from /fonts/ only (see THIRD-PARTY.md).
const sairaSrc = `url(data:font/woff2;base64,${fs.readFileSync(new URL('./static/fonts/turrifex-title-600.woff2', import.meta.url)).toString('base64')}) format('woff2')`;

const html = read('./src/index.template.html')
  .replace('/*__CSS__*/', () =>
    read('./src/style.css')
      .replace('/*__ABOLITION_SRC__*/', () => abolitionSrc)
      .replace('/*__SAIRA_SRC__*/', () => sairaSrc))
  .replace('/*__JS__*/', () => script)
  // link previews (worker/preview.js): English, relative addresses; the Worker rewrites the block for "/" and "/daily"
  .replace('<!--__PREVIEW__-->', () => previewBlock({ kind: 'home', origin: '', lang: 'en' }));

fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./dist/index.html', import.meta.url), html);
console.log(`dist/index.html written (${(html.length / 1024).toFixed(1)} KB)`);

// Small standalone test pages, copied as they are (milestone 1: WebSocket echo test at /echo.html).
for (const page of ['echo.html']) {
  fs.copyFileSync(new URL(`./src/${page}`, import.meta.url), new URL(`./dist/${page}`, import.meta.url));
  console.log(`dist/${page} copied`);
}

// Milestone 9: the self-hosted fonts (IBM Plex; Saira is embedded above), and the static-file headers and robots.txt,
// written from worker/headers.js so the Worker and the static files say the same.
fs.mkdirSync(new URL('./dist/fonts/', import.meta.url), { recursive: true });
for (const f of fs.readdirSync(new URL('./static/fonts/', import.meta.url))) {
  if (f.startsWith('turrifex-title')) continue; // embedded into index.html
  fs.copyFileSync(new URL(`./static/fonts/${f}`, import.meta.url), new URL(`./dist/fonts/${f}`, import.meta.url));
}
// the link-preview picture (worker/preview.js), made by scripts/og-image.mjs and committed under static/og/
fs.mkdirSync(new URL('./dist/og/', import.meta.url), { recursive: true });
for (const f of fs.existsSync(new URL('./static/og/', import.meta.url)) ? fs.readdirSync(new URL('./static/og/', import.meta.url)) : []) {
  fs.copyFileSync(new URL(`./static/og/${f}`, import.meta.url), new URL(`./dist/og/${f}`, import.meta.url));
}
fs.writeFileSync(new URL('./dist/_headers', import.meta.url), headersFile());
fs.mkdirSync(new URL('./dist/puzzles/', import.meta.url), { recursive: true });
if (puzzleText !== null) {
  fs.writeFileSync(new URL('./dist/puzzles/classic.json', import.meta.url), puzzleText);
  for (const [band, text] of Object.entries(puzzleBandFiles)) fs.writeFileSync(new URL(`./dist/puzzles/classic-${band}.json`, import.meta.url), text);
  console.log(`dist/puzzles/classic.json copied (${(puzzleText.length / 1024).toFixed(0)} KB) and split by band: ${Object.entries(puzzleBandFiles).map(([b, t]) => `${b} ${(t.length / 1024).toFixed(0)} KB`).join(', ')}`);
}
fs.writeFileSync(new URL('./dist/robots.txt', import.meta.url), robotsFile());
console.log('dist/fonts, dist/_headers and dist/robots.txt written');
