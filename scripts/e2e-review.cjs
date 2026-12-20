// Finding the game review (tester feedback, December 2026; ANALYSIS.md, "Game review", "Where it is on the page").
// Not part of `npm test` (needs browsers). Serves dist/ itself, so no local Worker is needed:
//   once:  npm install --no-save playwright && npx playwright install chromium firefox webkit
//   then:  node build.mjs && npm run test:e2e:review
//          ENGINES=firefox,webkit   only some engines      ONLY=find,card   only some checks
//          ENGINES_REQUIRED=1       fail instead of skipping a missing engine
//          SHOTS=<folder>           save before / after screenshots of every size there
// The review runs with the real engine in the worker on the stored game test/fixtures/review-game.txt.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');
const { playMove, presser } = require('./e2e-feedback.cjs');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium,firefox,webkit').split(',');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const SHOTS = process.env.SHOTS || '';
const GAME = fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'review-game.txt'), 'utf8');
// the same game's first ten moves as an unfinished Marathon game: the review is for Classic games only
const MARATHON = GAME.replace('Mode: Classic', 'Mode: Marathon').replace('Result: White wins', 'Result: Unfinished').replace('Reason: king', 'Reason: -').replace(/\n11\. [\s\S]*$/, '\n');
const RED_KING = '+b1 +a1 +b2 b1-b2 +c4 +b3 b2-b3 2b3-a1 a1-b3 3b3-c4 c4-b3 +b1 b3-b1#'.split(' '); // a finished local game
const PUZZLE = '15130b1802'; // easy, win in 2: 1c5-d3, +b1, c5-d5# (also in e2e-layout.cjs)

// The four sizes of the request: two laptops / desktops and two phones (touch; Chromium and WebKit also emulate a
// mobile viewport, Firefox has no such mode).
const SIZES = [
  { name: '1366x768', viewport: { width: 1366, height: 768 }, touch: false },
  { name: '1920x1080', viewport: { width: 1920, height: 1080 }, touch: false },
  { name: '390x844', viewport: { width: 390, height: 844 }, touch: true },
  { name: '360x740', viewport: { width: 360, height: 740 }, touch: true },
];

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

const SETTINGS = () => {
  if (!/^https?:$/.test(location.protocol)) return;
  if (!localStorage.getItem('turrifex.settings.v1')) {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
  }
};

/** An element's box in the viewport, and whether it lies completely inside it and is not covered at its middle. */
const VIEW_BOX = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    x: r.x, y: r.y, w: r.width, h: r.height,
    inside: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
    shown: Boolean(hit) && (hit === el || el.contains(hit)),
    scrollY: window.scrollY,
  };
};

async function loadGame(page, base, text) {
  await page.goto('about:blank');
  await page.goto(`${base}/`);
  await page.evaluate(() => document.querySelector('[data-home="local"]').click());
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('btn-loadgame').click());
  await page.fill('#loadText', text);
  await page.evaluate(() => document.getElementById('btn-load').click());
  await page.waitForSelector('.app.analysis');
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.getElementById('notice').textContent = ''; // "Game loaded." floats over the bottom of a phone's screen
  });
  await page.waitForTimeout(200);
}

const checks = {};

// 1. The Review button is on the first screen, without scrolling, at all four sizes; the board and the step buttons
// keep their boxes while the review runs and after its results arrive; nothing scrolls sideways; on phones the strip's
// buttons are at least 44 px. Screenshots before and after (SHOTS).
checks.find = async ({ newPage, engine, base }) => {
  const out = [];
  for (const size of SIZES) {
    const tag = `${engine}/${size.name}`;
    const page = await newPage(size);
    await loadGame(page, base, GAME);
    const phone = size.viewport.width < 1100;
    const run = phone ? '#rs-run' : '#rv-run';
    const b = await page.evaluate(VIEW_BOX, run);
    assert.ok(b, `${tag}: no ${run}`);
    assert.equal(b.scrollY, 0, `${tag}: the page is scrolled`);
    assert.ok(b.inside, `${tag}: ${run} is not inside the first screen: ${JSON.stringify(b)}`);
    assert.ok(b.shown, `${tag}: ${run} is covered`);
    assert.equal(await page.evaluate((s) => document.querySelector(s).textContent, run), 'Review game');
    if (phone) {
      // the step buttons stay on the first screen too, and the touch targets are big enough
      for (const sel of ['#nav-prev', '#nav-next', '#moves-toggle']) {
        const s = await page.evaluate(VIEW_BOX, sel);
        assert.ok(s.inside, `${tag}: ${sel} is not on the first screen: ${JSON.stringify(s)}`);
      }
      for (const sel of ['#rs-run', '#rs-more']) {
        const s = await page.evaluate(VIEW_BOX, sel);
        assert.ok(s.w >= 44 - 0.5 || sel === '#rs-run', `${tag}: ${sel} is ${s.w} wide`);
        assert.ok(s.h >= 40 - 0.5, `${tag}: ${sel} is ${s.h} high`);
      }
    }
    const watch = phone ? ['.boardwrap', '#nav-prev', '#nav-next', '#moves-toggle', '#reviewstrip'] : ['.boardwrap', '#nav-first', '#nav-prev', '#nav-next', '#nav-last', '#reviewpanel', '.rightcol'];
    const boxes = () => page.evaluate((sels) => sels.map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }), watch);
    const same = (a, c, label) => watch.forEach((sel, i) => a[i].forEach((v, k) => assert.ok(Math.abs(c[i][k] - v) < 0.5, `${tag} ${label}: ${sel} moved: ${a[i]} -> ${c[i]}`)));
    const noSideways = async (label) => assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${tag} ${label}: sideways scrolling`);
    const before = await boxes();
    await noSideways('before');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `review-${size.name}-${engine}-before.png`) });
    const t0 = Date.now();
    await page.click(run);
    await page.waitForSelector(phone ? '#rs-cancel' : '#rv-cancel');
    let polls = 0;
    while (await page.locator(phone ? '#rs-cancel' : '#rv-cancel').count()) {
      same(before, await boxes(), `while reviewing (${polls})`);
      polls++;
      await page.waitForTimeout(120);
      assert.ok(Date.now() - t0 < 120000, `${tag}: the review did not finish in 2 minutes`);
    }
    await page.waitForSelector(phone ? '#rs-sum' : '#rv-sum');
    same(before, await boxes(), 'after the review');
    await noSideways('after the review');
    assert.equal(await page.evaluate((s) => document.querySelector(s).textContent.replace(/\s+/g, ''), phone ? '#rs-sum .rvsum' : '#rv-sum'), '?!2?1??11?!1?0??10', `${tag}: the counts`);
    if (phone) {
      // the strip after the review: the counts (a button that opens the details) and the jumps, all on the first screen
      for (const sel of ['#rs-sum', '#rs-prev', '#rs-next']) {
        const s = await page.evaluate(VIEW_BOX, sel);
        assert.ok(s.inside, `${tag}: ${sel} is not on the first screen`);
        assert.ok(s.h >= 44 - 0.5 && s.w >= 44 - 0.5, `${tag}: ${sel} is ${s.w}x${s.h}`);
      }
      await page.click('#rs-next'); // the first marked move
      assert.equal(await page.evaluate(() => document.querySelector('#anreview .rvbadge').dataset.kind), 'inaccuracy', `${tag}: Next mistake`);
      same(before, await boxes(), 'on a marked move');
      // the details: a bottom sheet with the graph, the mark in words and the legend; Esc closes it
      await page.click('#rs-sum');
      await page.waitForSelector('#reviewpanel.open #rv-graph');
      const sheet = await page.evaluate(VIEW_BOX, '#reviewpanel');
      assert.ok(sheet.inside, `${tag}: the sheet is not inside the screen: ${JSON.stringify(sheet)}`);
      assert.match(await page.textContent('#rv-mark'), /Inaccuracy: the estimated chance fell \d+ points/);
      same(before, await boxes(), 'with the sheet open');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `review-${size.name}-${engine}-sheet.png`) });
      await page.click('#rv-help');
      assert.match(await page.textContent('#rv-legend'), /Inaccuracy.*Mistake.*Blunder/s);
      await page.keyboard.press('Escape'); // the legend first
      assert.equal(await page.locator('#rv-legend').count(), 0);
      assert.ok(await page.isVisible('#reviewpanel'), `${tag}: Esc on the legend closed the sheet`);
      await page.keyboard.press('Escape');
      assert.ok(await page.isHidden('#reviewpanel'), `${tag}: Esc did not close the sheet`);
      await page.evaluate(() => document.getElementById('nav-first').click());
    }
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `review-${size.name}-${engine}-after.png`) });
    out.push(`${size.name} ${Date.now() - t0} ms`);
    await page.context().close();
  }
  return `Review button on the first screen, board and step buttons unmoved (${out.join(', ')})`;
};

// 2. Review game on a finished game's result card opens the analysis board at the start and starts the review at once.
checks.card = async ({ newPage, engine, base }) => {
  const out = [];
  for (const size of [SIZES[0], SIZES[2]]) {
    const tag = `${engine}/${size.name}`;
    const page = await newPage(size);
    const project = { touch: size.touch };
    const press = presser(page, project);
    await page.goto(`${base}/`);
    await press('[data-home="local"]');
    if (await page.isVisible('#btn-start')) await press('#btn-start');
    for (const m of RED_KING) await playMove(page, project, m);
    await page.waitForSelector('#banner:not([hidden]) #bn-review');
    // next to Analyze
    assert.equal(await page.evaluate(() => document.getElementById('bn-analyze').nextElementSibling.id), 'bn-review', `${tag}: not next to Analyze`);
    await press('#bn-review');
    await page.waitForSelector('.app.analysis');
    const phone = size.viewport.width < 1100;
    await page.waitForSelector(phone ? '#rs-cancel, #rs-sum' : '#rv-cancel, #rv-sum', { timeout: 10000 });
    assert.equal(await page.evaluate(() => document.querySelector('#moves .amv.cur')), null, `${tag}: not at the start of the game`);
    await page.waitForSelector(phone ? '#rs-sum' : '#rv-sum', { timeout: 60000 });
    out.push(size.name);
    await page.context().close();
  }
  // no Review game for a game in Marathon or a puzzle's result card (Analyze is there)
  return `the result card's Review game starts the review (${out.join(', ')})`;
};

// 3. Where the review is not available the button is disabled and says why: a Marathon game, a board from a puzzle.
checks.unavailable = async ({ newPage, engine, base }) => {
  for (const size of [SIZES[0], SIZES[3]]) {
    const tag = `${engine}/${size.name}`;
    const phone = size.viewport.width < 1100;
    const page = await newPage(size);
    await loadGame(page, base, MARATHON);
    const why = (sel) => page.evaluate((s) => document.querySelector(s).textContent, sel);
    assert.ok(await page.isDisabled(phone ? '#rs-run' : '#rv-run'), `${tag}: Marathon: the button is not disabled`);
    assert.equal(await why(phone ? '#rs-why' : '#rv-why'), 'Only Classic games can be reviewed.');
    const b = await page.evaluate(VIEW_BOX, phone ? '#rs-why' : '#rv-why');
    assert.ok(b.inside, `${tag}: the reason is not on the first screen`);
    // a puzzle, solved, then Analyze this position
    await page.goto('about:blank');
    await page.goto(`${base}/#puzzle/${PUZZLE}`);
    await page.waitForSelector('.puzzlepanel');
    const press = presser(page, { touch: size.touch });
    const sq = (s) => press(`.cell[data-sq="${s}"] rect.sq`);
    await page.waitForFunction(() => document.querySelector('#board').dataset.intro === 'before');
    await sq('c5');
    await page.waitForFunction(() => document.querySelector('#board').dataset.intro === '');
    const pick = async (from, n) => {
      await sq(from);
      if (!size.touch) return page.keyboard.press(String(n));
      for (let i = 0; i < 6; i++) {
        const c = await page.evaluate(() => (document.querySelector('#step-count b') || {}).textContent);
        if (c === undefined || Number(c) === n) break;
        await press(Number(c) > n ? '#step-down' : '#step-up');
      }
    };
    await pick('c5', 1);
    await sq('d3');
    await page.waitForFunction(() => document.querySelectorAll('#moves .mv:not(.pzlast)').length === 2);
    await page.waitForTimeout(400);
    await pick('c5', await page.$$eval('.cell[data-sq="c5"] .disk', (x) => x.length));
    await sq('d5');
    await page.waitForSelector('#banner:not([hidden]) .bcard');
    assert.equal(await page.locator('#bn-review').count(), 0, `${tag}: Review game on a puzzle's result card`);
    await press('#banner [data-pz="analyze"]');
    await page.waitForSelector('.app.analysis');
    assert.ok(await page.isDisabled(phone ? '#rs-run' : '#rv-run'), `${tag}: puzzle: the button is not disabled`);
    assert.equal(await why(phone ? '#rs-why' : '#rv-why'), 'A puzzle position cannot be reviewed.');
    await page.context().close();
  }
  return 'disabled with the reason for a Marathon game and a board from a puzzle; no Review game on a puzzle card';
};

let BASE = '';
async function main() {
  const server = await serve();
  BASE = `http://127.0.0.1:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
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
    for (const [name, fn] of Object.entries(checks)) {
      if (ONLY && !ONLY.includes(name)) continue;
      const errors = [];
      const newPage = async (size) => {
        const ctx = await browser.newContext({
          viewport: size.viewport,
          hasTouch: size.touch,
          ...(size.touch && engine !== 'firefox' ? { isMobile: true, deviceScaleFactor: 2 } : {}),
        });
        await ctx.addInitScript(SETTINGS);
        const p = await ctx.newPage();
        p.on('pageerror', (e) => errors.push(e.message));
        return p;
      };
      const tag = `${engine}/${name}`;
      try {
        const what = await fn({ newPage, engine, base: BASE });
        assert.deepEqual(errors, [], `${tag}: page errors: ${errors.join(' | ')}`);
        console.log(`ok - ${tag}: ${what}`);
        results.push(tag);
      } catch (e) {
        console.log(`not ok - ${tag}: ${e.message}`);
        failures.push(`${tag}: ${e.message}`);
      }
    }
    await browser.close();
  }
  server.close();
  console.log(`\n${results.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

module.exports = { checks, serve, SETTINGS, loadGame, VIEW_BOX };
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
