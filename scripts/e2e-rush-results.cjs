// The Puzzle Rush results boxes in a real browser (PUZZLES.md, "Puzzle Rush"): finish a rush, click a box, and check
// that the puzzle opens in a new tab while the tab with the results stays as it is. Desktop and phone sizes. Not part
// of `npm test` (needs a browser). Serves dist/ itself; every engine and size runs at the same time.
//   node build.mjs && npm run test:e2e:rush-results
//   ENGINES=chromium,firefox,webkit   the engines (default: all three; one that is not installed is skipped and said so)
//   SHOTS=<folder>                    also save screenshots there
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium,firefox,webkit').split(',');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };
const readPuzzles = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', f), 'utf8')).puzzles;
const PUZZLES = Object.fromEntries(readPuzzles('classic.json').concat(readPuzzles('beginner.json')).map((p) => [p.id, p]));

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(DIST, p === '/' ? 'index.html' : p);
    if (p.startsWith('/api/') || !file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"error":"NOT_FOUND"}');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// saved settings, and a clock the test can move on (performance.now plus an offset), as in e2e-rush.cjs
const INIT = () => {
  if (location.protocol === 'about:') return; // a new tab before its page has loaded: no storage there
  if (!localStorage.getItem('turrifex.settings.v1')) {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
  }
  const real = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => real() + skew;
  window.__advance = (ms) => {
    skew += ms;
  };
};

const PROJECTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone-393', viewport: { width: 393, height: 851 }, touch: true },
  { name: 'phone-320', viewport: { width: 320, height: 568 }, touch: true },
];

/** Plays a short rush (the first warm-up solved, the second missed, then the time runs out). Returns the ids, in order:
 * the last one is the puzzle the time ran out on (the grey box). */
async function finishRush(page, project) {
  const hit = (sel) => (project.touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  const current = () => page.$eval('#board', (b) => b.dataset.rushPuzzle);
  await page.waitForSelector('#rushcover:not([hidden])');
  await page.evaluate(() => window.__advance(3_000));
  await page.waitForSelector('#rushcover', { state: 'hidden' });
  const first = await current();
  const [, from, to] = /^\d?([a-f]\d)-([a-f]\d)$/.exec(PUZZLES[first].line[0].replace('#', ''));
  if (project.touch) await hit(`.cell[data-sq="${from}"] rect.sq`);
  else {
    const h = await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length);
    await hit(`.cell[data-sq="${from}"] .disk[data-level="${h - 1}"]`);
  }
  await hit(`.cell[data-sq="${to}"] rect.sq`);
  await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, first);
  const second = await current();
  await hit(`.cell[data-sq="${await page.$eval('.cell.empty', (x) => x.dataset.sq)}"] rect.sq`); // a disk there makes no King
  await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, second);
  const third = await current();
  await page.evaluate(() => window.__advance(181_000));
  await page.waitForSelector('#banner:not([hidden]) .rushcard .rushbox');
  return [first, second, third];
}

/** What must not change in the tab with the results: its address, the card and where everything is. */
const endScreen = (page) =>
  page.evaluate(() => {
    const at = (s) => {
      const el = document.querySelector(s);
      const r = el && el.getBoundingClientRect();
      return r && [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10);
    };
    const card = document.querySelector('#banner:not([hidden]) .rushcard');
    return { url: location.href, card: card && card.innerHTML, bar: document.querySelector('#rushbar').textContent, at: ['#board', '#rushbar', '#banner .rushcard', '#banner .rushbox'].map(at) };
  });

async function check(browser, engine, project, base) {
  const tag = `${engine}/${project.name}`;
  const ctx = await browser.newContext({ viewport: project.viewport, hasTouch: project.touch, isMobile: project.touch && engine !== 'firefox' });
  ctx.setDefaultTimeout(15_000);
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const errors = [];
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  page.on('pageerror', (e) => errors.push(e.message));
  const press = (p, sel) => (project.touch ? p.tap(sel) : p.click(sel));

  const puzzleUrl = (id) => `${base}/?from=rush#puzzle/${id}`;

  await page.goto(`${base}/#rush/3min`);
  const ids = await finishRush(page, project);
  const before = await endScreen(page);

  // a plain click (a tap) on a box: a new page opens, the original page does not change
  const opened = ctx.waitForEvent('page', { timeout: 10_000 }).catch(() => null);
  await press(page, '#banner .rushbox');
  const tab = await opened;
  const after = await endScreen(page);
  assert.ok(tab, `${tag}: no new page; the original page went from ${before.url} to ${after.url}, end screen ${after.card ? 'still there' : 'gone'}`);
  assert.equal(tab.url() === 'about:blank' ? await tab.waitForURL(/puzzle/).then(() => tab.url()) : tab.url(), puzzleUrl(ids[0]), `${tag}: the new page's address`);
  await tab.waitForFunction(() => document.querySelector('.app').classList.contains('puzzle'));
  assert.deepEqual(after, before, `${tag}: the original page changed`);

  // the new tab has "Back to rush results"; it goes there, and Back returns to the puzzle with its button
  const back = '.pzrushback [data-rush="results"]';
  const boardAt = (p) => p.$eval('#board', (b) => Math.round(b.getBoundingClientRect().y + window.scrollY));
  await tab.waitForSelector(back);
  assert.match(await tab.textContent(back), /Back to rush results/, `${tag}: the button`);
  if (project.touch) assert.ok((await tab.locator(back).boundingBox()).height >= 43.5, `${tag}: the button is lower than 44 px`);
  assert.ok((await tab.evaluate(() => document.documentElement.scrollWidth)) <= project.viewport.width, `${tag}: wider than the screen`);
  await press(tab, back);
  await tab.waitForSelector('#banner:not([hidden]) .rushcard');
  assert.deepEqual(await endScreen(tab), before, `${tag}: the results in the new tab`);
  await tab.goBack();
  await tab.waitForSelector(back);
  assert.equal(tab.url(), puzzleUrl(ids[0]), `${tag}: Back to the puzzle`);
  // a reload keeps it; the next puzzle is a normal one: no button, no mark in the address, the board stays where it is
  await tab.reload();
  await tab.waitForSelector(back);
  const y = await boardAt(tab);
  await tab.waitForSelector('#mactions [data-pz="skip"]');
  await press(tab, '#mactions [data-pz="skip"]');
  await tab.waitForSelector(back, { state: 'detached' });
  assert.match(tab.url(), /^[^?]*#puzzle\/[0-9a-f]{10}$/, `${tag}: the next puzzle's address`);
  assert.equal(await boardAt(tab), y, `${tag}: the board moved`);
  await tab.close();

  // Ctrl (Cmd) click and middle click: a new tab too, the original page unchanged; every box has the full address
  // (what a long press or "copy link" uses)
  if (!project.touch) {
    for (const [how, options] of [['Ctrl click', { modifiers: ['ControlOrMeta'] }], ['middle click', { button: 'middle' }]]) {
      const next = ctx.waitForEvent('page', { timeout: 10_000 }).catch(() => null);
      await page.click('#banner .rushbox:nth-child(2)', options);
      const t = await next;
      assert.ok(t, `${tag}: ${how}: no new page`);
      await t.waitForURL(puzzleUrl(ids[1]));
      assert.deepEqual(await endScreen(page), before, `${tag}: the original page changed after ${how}`);
      await t.close();
    }
  }
  assert.deepEqual(await page.$$eval('#banner .rushbox', (x) => x.map((a) => [a.tagName, a.getAttribute('href'), a.target, a.rel])), ids.map((id) => ['A', puzzleUrl(id), '_blank', 'noopener']), `${tag}: the links`);

  // the end screen's own address: stored when the run ended; a reload keeps the results
  assert.equal(before.url, `${base}/#rush/results`, `${tag}: the end screen's address`);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('turrifex.rush.v2')));
  assert.deepEqual(stored.last.puzzles.map((p) => [p.id, p.right]), [[ids[0], true], [ids[1], false]], `${tag}: the stored run`);
  const same = async (what) => {
    await page.waitForSelector('#banner:not([hidden]) .rushcard');
    assert.deepEqual(await endScreen(page), before, `${tag}: the results changed after ${what}`);
  };
  await page.reload();
  await same('a reload');

  // Back to it: from the Puzzles screen (in the page), and from a puzzle opened in this very tab (a page load)
  await press(page, '#banner [data-rush="puzzles"]');
  await page.waitForSelector('.pzrushrow');
  await page.goBack();
  await same('Back from the Puzzles screen');
  await page.goto('about:blank');
  await page.goto(puzzleUrl(ids[1]));
  await page.goBack();
  await page.goBack();
  await same('Back after a page load');

  // the "Last run" entry on the Puzzles screen
  await page.goto('about:blank');
  await page.goto(`${base}/`);
  await press(page, '[data-home="puzzles"]'); // from the menu: a normal puzzle, no button
  await page.waitForSelector('.pzrushrow');
  assert.equal(await page.$(back), null, `${tag}: the button on a puzzle from the menu`);
  assert.equal(await page.textContent('.pzlastrun [data-rush="results"]'), 'Last run (3 minutes): 1', `${tag}: Last run`);
  await press(page, '.pzlastrun [data-rush="results"]');
  await same('Last run');
  await page.goBack();
  await page.waitForSelector('.pzlastrun [data-rush="results"]');

  // a window open while the time runs out: closing it shows the results, not a new rush
  await page.goto('about:blank');
  await page.goto(`${base}/#rush/3min`);
  await page.waitForSelector('#rushcover:not([hidden])');
  await page.evaluate(() => document.querySelector('#btn-settings').click());
  await page.waitForSelector('#settings:not([hidden])');
  await page.evaluate(() => window.__advance(200_000));
  await page.waitForSelector('#banner:not([hidden]) .rushcard', { state: 'attached' });
  await page.goBack();
  await page.waitForFunction(() => location.hash === '#rush/results');
  assert.ok(await page.isVisible('#banner .rushcard'), `${tag}: the results after closing a window`);
  assert.ok(await page.isHidden('#rushcover'), `${tag}: a new rush started by closing a window`);

  // nothing stored: the Puzzles screen says so
  await page.evaluate(() => localStorage.removeItem('turrifex.rush.v2'));
  await page.goto('about:blank');
  await page.goto(`${base}/#rush/results`);
  await page.waitForSelector('.pznote');
  assert.match(await page.textContent('.pznote'), /No finished rush/, `${tag}: no stored run`);
  assert.equal(await page.$('[data-rush="results"]'), null, `${tag}: Last run without a run`);
  // a box's link opened by somebody without a rush of their own: the puzzle, and no button that leads nowhere
  await page.goto(puzzleUrl(ids[0]));
  await page.waitForSelector('.pzrushrow');
  assert.equal(await page.$(back), null, `${tag}: the button without a run`);

  assert.deepEqual(errors, [], `${tag}: page errors`);
  await ctx.close();
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  await Promise.all(
    ENGINES.map(async (engine) => {
      let browser;
      try {
        browser = await playwright[engine].launch();
      } catch (e) {
        if (process.env.ENGINES) throw e; // asked for by name
        return console.log(`skip ${engine}: ${e.message.split('\n')[0]}`);
      }
      await Promise.all(
        PROJECTS.map(async (project) => {
          try {
            await check(browser, engine, project, base);
            console.log(`ok ${engine}/${project.name}`);
          } catch (e) {
            failed++;
            console.error(`FAILED ${engine}/${project.name}\n  ${e.stack}`);
          }
        }),
      );
      await browser.close();
    }),
  );
  server.close();
  if (failed) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
