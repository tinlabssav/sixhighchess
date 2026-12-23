// The testers' requests of December 2026 (fourth batch), in a real browser: the solved daily puzzle opens solved, own
// arrows and circles on every board, choosing the disks of a tower by touch, and Play on from here against the computer.
// Not part of `npm test` (needs browsers). Serves dist/ itself with a small stand-in for /api/daily: no Worker needed.
//   node build.mjs && npm run test:e2e:testers
//   ENGINES=chromium,webkit   some engines (default: all three; a missing one is skipped and said so)
//   ENGINES_REQUIRED=1        fail instead of skipping      ONLY=daily,draw,select,playon      PROJECTS=desktop,phone
// Projects: a laptop (1366 x 768) and an iPhone (Playwright's iPhone 14 profile at 390 x 844; Firefox has no mobile mode
// and gets the size and touch only). WebKit with that profile is the closest there is here to Safari on an iPhone.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const list = (v, d) => (v || d).split(',');
const ENGINES = list(process.env.ENGINES, 'chromium,firefox,webkit');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const PROJECTS = list(process.env.PROJECTS, 'desktop,phone');
const PUZZLE = '15130b1802'; // easy, win in 2: 1c5-d3, +b1, c5-d5# (also used by e2e-layout.cjs and e2e-daily.cjs)
const DAY = '2027-01-04';
const NOW = Date.parse(`${DAY}T12:00:00Z`);
const started = Date.now();
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const KNOWN_TOKEN = 'k'.repeat(32); // the stand-in server knows a solve of this browser

/** What the server's day object answers: `me` only for a browser it has a result of. */
const stats = (solved) => ({
  day: DAY, solvers: 3, firstTry: 2,
  top: [{ entry: 'a1', name: 'Alice', ms: 20000 }, solved ? { entry: 'b2', name: 'Tester', ms: 30000, me: true } : { entry: 'b2', name: 'Tester', ms: 30000 }],
  me: solved ? { firstTry: true, ms: 30000, rank: 2 } : null,
});

function serve() {
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/api/daily') {
      const now = NOW + (Date.now() - started);
      return json(res, 200, { day: DAY, number: 15, id: PUZZLE, now, secondsLeft: 43200 });
    }
    if (p.startsWith('/api/daily/')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => json(res, 200, { ok: true, stats: stats(p.endsWith('/result') || JSON.parse(body || '{}').token === KNOWN_TOKEN) }));
      return;
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'NOT_FOUND' });
    const file = path.join(DIST, p === '/' || p === '/daily' ? 'index.html' : p);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** First visit of a context: settings and any other stored records ({key: value}). */
const STORE = (records) => {
  if (!/^https?:$/.test(location.protocol) || localStorage.getItem('turrifex.settings.v1')) return;
  localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
  for (const [k, v] of Object.entries(records || {})) localStorage.setItem(k, JSON.stringify(v));
};

const box = (page, sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10);
  }, sel);
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const count = (page, sel) => page.$$eval(sel, (x) => x.length);
const moves = (page) => page.$$eval('#moves .mv:not(.pzlast):not(.aroot)', (x) => x.map((e) => e.textContent.replace(/^\d+[.…]/, '').trim()));

/** Nothing around the board moves: remembers the boxes, and compares them later. */
async function still(page, sels) {
  const before = {};
  for (const s of sels) before[s] = await box(page, s);
  return async (what) => {
    for (const s of sels) assert.deepEqual(await box(page, s), before[s], `${s} moved: ${what}`);
  };
}

/** Is all of the element on the screen without scrolling, and on top where it is? */
const inView = (page, sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el || scrollY !== 0) return false;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && Boolean(hit) && el.contains(hit);
  }, sel);

const checks = {};

// 1. The solved daily puzzle opens solved; Try again is practice; the server's record is used when the browser's is lost;
//    nothing is shown to a browser that has not solved it.
checks.daily = async ({ open, press, square }) => {
  const day = (o) => ({ 'turrifex.daily.v1': { v: 1, best: 1, days: { [DAY]: { spentMs: 42000, solved: true, firstTry: true, ms: 42000, shown: false, spoiled: false, sent: true, ...o } } }, 'turrifex.puzzles.v1': { v: 1, token: KNOWN_TOKEN } });
  const page = await open(day());
  await page.goto(`${BASE}/daily`);
  await page.waitForSelector('#resultbar:not([hidden])');
  assert.deepEqual(await moves(page), ['1c5-d3', '+b1', 'c5-d5♚︎'], 'the solution in the move list');
  assert.equal(await count(page, '.cell[data-sq="d5"] .disk'), 6, 'the final position');
  assert.ok(await page.$eval('#banner', (e) => e.hidden), 'no card over the board');
  const bar = await text(page, '#resultbar');
  for (const part of [/Daily #15 solved/, /On the first try, in 0:42\./, /Streak: 1 day/, /Next puzzle in \d+:\d\d:\d\d/, /Try again/, /Share result/, /Analyze this position/]) assert.match(bar, part);
  await page.waitForSelector('#dlstats .dltop');
  assert.match(await text(page, '#dlstats .dltop li.me'), /Tester/, 'own entry');
  assert.notEqual(await page.$eval('#dlstats li.me', (e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'own entry highlighted');
  const same = await still(page, ['.boardwrap', '#resultbar', '[data-pz="share"]']);
  const c1 = await text(page, '.dlnext');
  await page.waitForTimeout(1200);
  assert.notEqual(await text(page, '.dlnext'), c1, 'the countdown ticks');
  await same('the countdown ticked');
  // Try again: the start position, nothing recorded, nothing sent as a result
  const stored = () => page.evaluate((d) => JSON.stringify([JSON.parse(localStorage.getItem('turrifex.daily.v1')).days[d], JSON.parse(localStorage.getItem('turrifex.daily.v1')).best]), DAY);
  const before = await stored();
  const sent = [];
  page.on('request', (r) => sent.push(new URL(r.url()).pathname));
  await press(page, '#resultbar [data-pz="retry"]');
  assert.deepEqual(await moves(page), [], 'practice starts at the puzzle position');
  assert.match(await text(page, '.pznote'), /^Practice/);
  assert.equal(await text(page, '#dlstats'), '', 'no leaderboard during practice');
  await square(page, 'a5'); // a wrong move
  await page.waitForSelector('[data-pz="again"]', { timeout: 6000 });
  await press(page, '[data-pz="solution"]');
  await page.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 6000 });
  assert.match(await text(page, '#banner .bcard'), /On the first try, in 0:42\./, 'the card keeps the recorded result');
  assert.equal(await stored(), before, 'practice changed the record');
  assert.ok(!sent.includes('/api/daily/result') && !sent.includes('/api/daily/open'), `practice was sent: ${sent}`);
  // the analysis board and back
  await press(page, '#banner [data-pz="view"]');
  await press(page, '#resultbar [data-pz="analyze"]');
  await page.waitForSelector('.app.analysis');
  await press(page, '#btn-anpuzzles');
  await page.waitForSelector('#resultbar:not([hidden])');
  // the solution was shown: the finished state too, but not solved, and nothing to share
  const shown = await open(day({ solved: false, firstTry: false, ms: null, shown: true, sent: false }));
  await shown.goto(`${BASE}/daily`);
  await shown.waitForSelector('#resultbar:not([hidden])');
  assert.match(await text(shown, '#resultbar'), /Solution shown.*counts as not solved/);
  assert.equal(await count(shown, '[data-pz="share"]'), 0);
  // the browser's record is gone, the token is not: the server's answer brings the solved state back
  const lost = await open({ 'turrifex.puzzles.v1': { v: 1, token: KNOWN_TOKEN } });
  await lost.goto(`${BASE}/daily`);
  await lost.waitForSelector('#resultbar:not([hidden])', { timeout: 5000 });
  assert.match(await text(lost, '#resultbar'), /On the first try, in 0:30\./);
  // not solved (also with a token the server has no result of): the puzzle, no solution, no leaderboard
  for (const rec of [{}, { 'turrifex.puzzles.v1': { v: 1, token: 'n'.repeat(32) } }]) {
    const fresh = await open(rec);
    await fresh.goto(`${BASE}/daily`);
    await fresh.waitForSelector('.pzdaily');
    await fresh.waitForTimeout(300);
    assert.ok(await fresh.$eval('#resultbar', (e) => e.hidden));
    assert.deepEqual(await moves(fresh), []);
    assert.equal(await text(fresh, '#dlstats'), '', 'the leaderboard is hidden before the solve');
  }
  return 'opens solved, practice changes nothing, the server record, no spoilers';
};

let BASE = '';
async function main() {
  const server = await serve();
  BASE = `http://127.0.0.1:${server.address().port}`;
  const failures = [];
  await Promise.all(
    ENGINES.map(async (engine) => {
      let browser;
      try {
        browser = await playwright[engine].launch();
      } catch (e) {
        if (process.env.ENGINES_REQUIRED) throw e;
        console.log(`SKIPPED - ${engine} is not installed (npx playwright install ${engine})`);
        return;
      }
      for (const project of PROJECTS) {
        const phone = project === 'phone';
        const { defaultBrowserType, ...iphone } = playwright.devices['iPhone 14'];
        if (engine === 'firefox') delete iphone.isMobile;
        const options = { ...(phone ? iphone : {}), viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 768 }, reducedMotion: 'reduce' };
        const run = async ([name, fn]) => {
          const contexts = [];
          const errors = [];
          const open = async (records) => {
            const ctx = await browser.newContext(options);
            contexts.push(ctx);
            await ctx.addInitScript(STORE, records);
            const page = await ctx.newPage();
            page.setDefaultTimeout(8000);
            page.on('pageerror', (e) => errors.push(e.message));
            return page;
          };
          const press = (page, sel) => (phone ? page.tap(sel) : page.click(sel));
          const square = (page, sq) => (phone ? page.tap(`.cell[data-sq="${sq}"] rect.sq`, { force: true }) : page.click(`.cell[data-sq="${sq}"] rect.sq`, { force: true, position: { x: 4, y: 4 } }));
          const tag = `${engine}/${project}/${name}`;
          try {
            const what = await fn({ open, press, square, phone, engine });
            assert.deepEqual(errors, [], 'page errors');
            console.log(`ok - ${tag}: ${what}`);
          } catch (e) {
            console.log(`not ok - ${tag}: ${e.stack}`);
            failures.push(tag);
          }
          for (const c of contexts) await c.close();
        };
        await Promise.all(Object.entries(checks).filter(([n]) => !ONLY || ONLY.includes(n)).map(run));
      }
      await browser.close();
    }),
  );
  server.close();
  if (failures.length) {
    console.log(`\n${failures.length} failed: ${failures.join(', ')}`);
    process.exit(1);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
