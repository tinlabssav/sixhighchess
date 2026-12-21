// The link-preview picture (worker/preview.js): static/og/turrifex-1200x630.png, 1200 x 630 px, committed.
// Made from the page's own board graphics (a puzzle position drawn by dist/index.html) and the self-hosted Turrifex
// title font (static/fonts/turrifex-title-600.woff2), with IBM Plex for the credit line. Nothing is fetched from
// other sites. Run it again only when the look of the board or the title changes:
//   node build.mjs && npm run og:image          (needs Playwright with Chromium, as for the browser tests)
//   OG_PUZZLE=<id>   another position (default below)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'static', 'og', 'turrifex-1200x630.png');
// 15130b1802: the example puzzle of PUZZLES.md, already public (a position only, never its solution)
const PUZZLE = process.env.OG_PUZZLE || '15130b1802';
const font = (f) => `data:font/woff2;base64,${fs.readFileSync(path.join(ROOT, 'static', 'fonts', f)).toString('base64')}`;

function serve() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(DIST, p);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    const type = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' }[path.extname(file)];
    res.writeHead(200, { 'content-type': type || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const server = await serve();
const browser = await chromium.launch();
try {
  // 1. the board, as the page draws it (no API: the stand-in server answers 404, the page works offline-style)
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/#puzzle/${PUZZLE}`);
  await page.waitForSelector('#board .cell');
  await page.waitForTimeout(500);
  const board = (await page.locator('#board').screenshot({ omitBackground: true })).toString('base64');

  // 2. the picture: title and credit on the left, the board on the right, the site's colours
  const card = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await card.setContent(`<!DOCTYPE html><html><head><style>
    @font-face { font-family: T; src: url(${font('turrifex-title-600.woff2')}) format('woff2'); font-weight: 600; }
    @font-face { font-family: P; src: url(${font('ibm-plex-sans-latin-400-normal.woff2')}) format('woff2'); font-weight: 400; }
    @font-face { font-family: P; src: url(${font('ibm-plex-sans-latin-600-normal.woff2')}) format('woff2'); font-weight: 600; }
    html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
    body { background: #111111; color: #ececec; font-family: P, sans-serif; display: flex; align-items: center; }
    .text { flex: 1; padding: 0 0 0 72px; }
    h1 { font-family: T, sans-serif; font-weight: 600; font-size: 132px; line-height: 1; letter-spacing: 2px; margin: 0; text-transform: uppercase; }
    .bar { width: 120px; height: 8px; background: #e0a526; margin: 28px 0 26px; }
    p { margin: 0; font-size: 30px; line-height: 1.35; color: #9a9a9a; max-width: 520px; }
    .board { width: 560px; height: 560px; margin-right: 36px; display: flex; align-items: center; justify-content: center; }
    .board img { max-width: 100%; max-height: 100%; }
  </style></head><body>
    <div class="text"><h1>Turrifex</h1><div class="bar"></div><p>based on Six MaKING<br>by József Dorsonczky</p></div>
    <div class="board"><img src="data:image/png;base64,${board}" alt=""></div>
  </body></html>`);
  await card.evaluate(() => document.fonts.ready);
  await card.waitForFunction(() => document.querySelector('.board img').complete);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await card.screenshot({ path: OUT, type: 'png' });
  console.log(`${path.relative(ROOT, OUT)} written (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
} finally {
  await browser.close();
  server.close();
}
