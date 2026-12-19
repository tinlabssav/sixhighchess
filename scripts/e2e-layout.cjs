// Layout-stability, keyboard and clarity checks in three browser engines (tester feedback, December 2026).
// Not part of `npm test` (needs browsers). Serves dist/ itself, so no local Worker is needed:
//   once:  npm install --no-save playwright && npx playwright install chromium firefox webkit
//   then:  node build.mjs && npm run test:e2e:layout
//          ENGINES=firefox,webkit   only some engines      PROJECTS=phone   only the phone (or desktop) projects
//          ONLY=home,sheet          only some checks       ENGINES_REQUIRED=1  fail instead of skipping a missing engine
// Projects: a desktop window (1280 x 800) and a phone (393 x 851, touch; Chromium and WebKit also emulate a mobile
// viewport, Firefox has no such mode). The keyboard and the browser address bar are simulated by changing the viewport
// height (Playwright fires resize on window and on window.visualViewport).
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium,firefox,webkit').split(',');
const PROJECTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone', viewport: { width: 393, height: 851 }, touch: true },
].filter((p) => !process.env.PROJECTS || process.env.PROJECTS.split(',').includes(p.name));
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const PUZZLE = '15130b1802'; // easy, win in 2: 1c5-d3, +b1, c5-d5# (PUZZLES.md, also used by e2e-mobile.cjs)

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain' };
function serve() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(DIST, p);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const box = (p, sel) =>
  p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, top: r.top, bottom: r.bottom, cy: r.top + r.height / 2 };
  }, sel);

/** Changes the viewport height step by step (the keyboard or the address bar) and lets the page react. */
async function setHeight(p, width, height) {
  await p.setViewportSize({ width, height });
  await p.waitForTimeout(120);
}

const checks = {};

// 1. The home button beside the title: vertically centred on the title (box centres within 2 px), the same in every
// engine, at least 44 x 44 px.
checks.home = async ({ page, project, tag }) => {
  await page.goto(`${BASE}/#puzzles`);
  await page.waitForSelector('.app.puzzle');
  const sizes = project.name === 'phone' ? [project.viewport, { width: 844, height: 390 }] : [project.viewport, { width: 900, height: 800 }];
  for (const vp of sizes) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(150);
    const t = await box(page, '.wordmark');
    const b = await box(page, '#btn-gohome');
    assert.ok(Math.abs(t.cy - b.cy) <= 2, `${tag} ${vp.width}x${vp.height}: title centre ${t.cy.toFixed(1)}, home button centre ${b.cy.toFixed(1)}`);
    assert.ok(b.w >= 44 && b.h >= 44, `${tag}: home button ${b.w}x${b.h}`);
    // the drawn box is not taller than the title's capital letters plus a margin, and never a 44 px block on a 22 px word
    const drawn = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#btn-gohome'), '::before').height));
    assert.ok(drawn <= 44 && drawn >= 30, `${tag}: drawn box ${drawn}`);
  }
  await page.setViewportSize(project.viewport);
  return 'home button centred on the title';
};

let BASE = '';

async function main() {
  const server = await serve();
  BASE = `http://127.0.0.1:${server.address().port}`;
  const failures = [];
  const results = [];
  for (const engine of ENGINES) {
    let browser;
    try {
      browser = await playwright[engine].launch();
    } catch (e) {
      if (process.env.ENGINES_REQUIRED) throw e;
      console.log(`SKIPPED - ${engine} is not installed (npx playwright install ${engine})`);
      continue;
    }
    for (const project of PROJECTS) {
      for (const [name, fn] of Object.entries(checks)) {
        if (ONLY && !ONLY.includes(name)) continue;
        const ctx = await browser.newContext({
          viewport: project.viewport,
          hasTouch: project.touch,
          ...(project.touch && engine !== 'firefox' ? { isMobile: true, deviceScaleFactor: 2 } : {}),
        });
        await ctx.addInitScript(() => {
          if (!localStorage.getItem('turrifex.settings.v1')) {
            localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
          }
        });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const tag = `${engine}/${project.name}/${name}`;
        try {
          const what = await fn({ page, ctx, engine, project, tag });
          assert.deepEqual(errors, [], `${tag}: page errors`);
          console.log(`ok - ${tag}: ${what}`);
          results.push(tag);
        } catch (e) {
          console.log(`not ok - ${tag}: ${e.message}`);
          failures.push(`${tag}: ${e.message}`);
        }
        await ctx.close();
      }
    }
    await browser.close();
  }
  server.close();
  console.log(`\n${results.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

module.exports = { checks, setHeight, box };
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
