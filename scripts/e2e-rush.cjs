// Puzzle Rush in a real browser (PUZZLES.md, "Puzzle Rush"): the entries (front page, Puzzles screen), the 3-2-1
// countdown over the board, the top bar (time, score, strikes) and that nothing moves while the clock ticks or between
// puzzles, a solve, a strike (the right move shown for at most a second, then the next puzzle), time up while the tab
// is hidden (the clock keeps running), three strikes, the end screen (score, personal best, accuracy, Play again,
// Share result) and 44 px targets on phones. Not part of `npm test` (needs a browser). Serves dist/ itself.
//   node build.mjs && npm run test:e2e:rush
//   ENGINES=chromium,webkit   other engines, if installed (default: chromium)
//   SHOTS=<folder>            also save screenshots there
//   SIZE=phone-360            one size only (several can run side by side)
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium').split(',');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };
const readPuzzles = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', f), 'utf8')).puzzles;
const WARMUPS = readPuzzles('beginner.json'); // the Beginner band: the first 3 puzzles of every run (src/warmup.js WARMUP_COUNT)
const PUZZLES = Object.fromEntries(readPuzzles('classic.json').concat(WARMUPS).map((p) => [p.id, p]));

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/api/')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"error":"NOT_FOUND"}');
    }
    const file = path.join(DIST, p === '/' ? 'index.html' : p);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// the page's settings, and a clock the test can move on (performance.now plus an offset): the rush clock is the
// monotonic clock, so moving it on is what a hidden tab does to it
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
  window.__shared = [];
  navigator.share = async (d) => void window.__shared.push(d); // the page uses it on touch screens only
};

const box = (p, sel) =>
  p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
  }, sel);

/** The boxes that must not move: the board, the top bar and its three parts. */
const frame = async (p) => ({
  board: await box(p, '#board'),
  bar: await box(p, '#rushbar'),
  time: await box(p, '#rushbar .rbtime'),
  score: await box(p, '#rushbar .rbscore'),
  strikes: await box(p, '#rushbar .rbstrikes'),
});

/** Visible buttons inside `sel` lower or narrower than 44 px. */
const smallTargets = (p, sel) =>
  p.evaluate((s) => {
    const out = [];
    for (const b of document.querySelectorAll(`${s} button`)) {
      const r = b.getBoundingClientRect();
      if (r.width && r.height && (r.height < 43.5 || r.width < 43.5)) out.push(`${b.dataset.rush || b.dataset.home || b.textContent}: ${r.width}x${r.height}`);
    }
    return out;
  }, sel);

async function run(engine, base) {
  let browser;
  try {
    browser = await playwright[engine].launch();
  } catch (e) {
    console.log(`skip ${engine}: ${e.message.split('\n')[0]}`);
    return;
  }
  const projects = [
    { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
    { name: 'phone-320', viewport: { width: 320, height: 568 }, touch: true },
    { name: 'phone-360', viewport: { width: 360, height: 740 }, touch: true },
    { name: 'phone-393', viewport: { width: 393, height: 851 }, touch: true },
    { name: 'phone-landscape', viewport: { width: 740, height: 360 }, touch: true },
  ];
  for (const project of projects.filter((p) => !process.env.SIZE || p.name === process.env.SIZE)) {
    const tag = `${engine}/${project.name}`;
    const ctx = await browser.newContext({
      viewport: project.viewport,
      hasTouch: project.touch,
      isMobile: project.touch && engine !== 'firefox',
      ...(engine === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
    });
    await ctx.addInitScript(INIT);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const press = (sel) => (project.touch ? page.tap(sel) : page.click(sel));
    const sq = (s) => (project.touch ? page.tap(`.cell[data-sq="${s}"] rect.sq`, { force: true }) : page.click(`.cell[data-sq="${s}"] rect.sq`, { force: true }));
    const shot = (name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `rush-${engine}-${project.name}-${name}.png`) });
    const current = () => page.$eval('#board', (b) => b.dataset.rushPuzzle);
    /** Plays one move in FORMAT.md notation ("+b1", "c5-d3", "2c5-d3", "c5-c2#"), choosing the number of disks. */
    const play = async (notation) => {
      const m = notation.replace('#', '');
      if (m[0] === '+') return sq(m.slice(1));
      const [, count, from, to] = /^(\d?)([a-f]\d)-([a-f]\d)$/.exec(m);
      const n = count ? Number(count) : await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length);
      await sq(from);
      if (!project.touch) await page.keyboard.press(String(n));
      else {
        for (let i = 0; i < 6; i++) {
          const c = await page.evaluate(() => (document.querySelector('#step-count b') || {}).textContent);
          if (c === undefined || Number(c) === n) break;
          await press(Number(c) > n ? '#step-down' : '#step-up');
        }
      }
      await sq(to);
    };
    /** Solves the puzzle on the board (its stored line) and waits for the next one. */
    const solve = async () => {
      const id = await current();
      const p = PUZZLES[id];
      await play(p.line[0]);
      if (p.line.length > 1) {
        await page.waitForFunction((n) => document.querySelectorAll('#moves .mv:not(.pzlast)').length === n || window.__noMoves, 2).catch(() => {});
        await page.waitForTimeout(300);
        await play(p.line[2]);
      }
      await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old || !document.querySelector('#banner').hidden, id);
    };
    /** A wrong move: placing a disk on an empty square that is not the solution (or a tower move that is not). */
    const blunder = async () => {
      const p = PUZZLES[await current()];
      const right = p.line[0].replace('#', '');
      const empty = await page.$$eval('.cell.empty', (x) => x.map((e) => e.dataset.sq));
      const sqr = empty.find((s) => `+${s}` !== right);
      const reserve = await page.evaluate(() => document.querySelector('.pzhand.mine') && document.querySelector('.pzhand.mine').textContent);
      assert.ok(sqr && !/\b0 in reserve/.test(reserve || ''), `${tag}: no blunder available (${reserve})`);
      await sq(sqr);
    };

    // 1. the front page box (and 44 px on phones); it opens the rush
    await page.goto(`${base}/`);
    await page.waitForSelector('[data-home="rush"]');
    assert.match(await page.textContent('[data-home="rush"]'), /Puzzle Rush/, `${tag}: home box`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '#home'), [], `${tag}: small targets on the front page`);
    await press('[data-home="rush"]');

    // 1b. the start screen: two modes; "3 minutes" starts the run
    await page.waitForSelector('#banner:not([hidden]) .rushstart');
    assert.equal(new URL(page.url()).hash, '#rush', `${tag}: address of the start screen`);
    assert.deepEqual(await page.$$eval('.rushmode b', (x) => x.map((b) => b.textContent)), ['3 minutes', 'Survival'], `${tag}: the modes`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '#banner'), [], `${tag}: small targets on the start screen`);
    await shot('start');
    const startBoard = await box(page, '#board');
    await press('.rushmode[data-mode="time"]');

    // 2. the countdown: the board covered, nothing of the puzzle in the move list, 3:00 on the clock
    await page.waitForSelector('#rushcover:not([hidden])');
    assert.equal(new URL(page.url()).hash, '#rush/3min', `${tag}: address`);
    assert.match(await page.textContent('#rush-count'), /^[123]$/, `${tag}: countdown number`);
    assert.match(await page.textContent('#rush-time'), /^3:00$/, `${tag}: clock before the start`);
    const cover = await box(page, '#rushcover');
    const wrap = await box(page, '.boardwrap');
    assert.deepEqual(cover, wrap, `${tag}: the cover does not cover the board`);
    assert.equal(await page.$$eval('#moves .mv', (x) => x.length), 0, `${tag}: moves shown during the countdown`);
    await shot('countdown');
    assert.deepEqual(await box(page, '#board'), startBoard, `${tag}: the board moved when the run started`);
    const f0 = await frame(page);

    // 3. the clock starts; the top bar and the board stay put while it ticks
    await page.waitForSelector('#rushcover', { state: 'hidden', timeout: 5000 });
    const f1 = await frame(page);
    assert.deepEqual(f1, f0, `${tag}: something moved when the countdown ended`);
    await page.waitForTimeout(1300);
    assert.match(await page.textContent('#rush-time'), /^2:5\d$/, `${tag}: the clock does not tick`);
    assert.deepEqual(await frame(page), f0, `${tag}: something moved while the clock ticked`);
    assert.equal(await page.$('#mactions [data-pz="hint"], #mactions [data-pz="skip"]'), null, `${tag}: hint or skip in a rush`);
    assert.equal(await page.$eval('#board', (b) => b.dataset.intro), '', `${tag}: opening animation in a rush`);

    // 4. two solves: the score goes up, the board and the bar stay put. The first puzzles are warm-ups (a King in one);
    // the first is solved in one step: the source tower (on desktop: its top disk, which takes the whole tower in a
    // warm-up), then the target, no disk count to choose
    const w1 = await current();
    assert.equal(PUZZLES[w1] && PUZZLES[w1].band, 'beginner', `${tag}: the first puzzle is not a warm-up`);
    {
      const [, , from, to] = /^(\d?)([a-f]\d)-([a-f]\d)$/.exec(PUZZLES[w1].line[0].replace('#', ''));
      if (project.touch) await sq(from);
      else {
        const h = await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length);
        await page.click(`.cell[data-sq="${from}"] .disk[data-level="${h - 1}"]`, { force: true });
      }
      await sq(to);
      await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, w1);
    }
    assert.equal(PUZZLES[await current()].band, 'beginner', `${tag}: the second puzzle is not a warm-up`);
    await solve();
    assert.match(await page.textContent('#rushbar .rbscore'), /2/, `${tag}: score after two solves`);
    assert.deepEqual(await frame(page), f0, `${tag}: something moved between puzzles`);
    await shot('play');

    // 5. a strike: the right move is shown, then within a second the next puzzle; one strike in the bar (mark + number)
    const before = await current();
    await blunder();
    await page.waitForFunction(() => /The right move was/.test(document.querySelector('#status').textContent));
    const t0 = Date.now();
    await shot('strike');
    await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, before, { timeout: 3000 });
    const shown = Date.now() - t0;
    assert.ok(shown <= 1300, `${tag}: the right move was shown for ${shown} ms`);
    assert.equal(await page.$$eval('#rushbar .rkx.on', (x) => x.length), 1, `${tag}: strike marks`);
    assert.match(await page.textContent('#rushbar .rbstrikes'), /1\/3/, `${tag}: strike number`);
    assert.match(await page.getAttribute('#rushbar .rbstrikes', 'aria-label'), /Strikes: 1 of 3/, `${tag}: strikes in words`);
    assert.deepEqual(await frame(page), f0, `${tag}: something moved after a strike`);

    // 6. the tab is hidden for three minutes: the time ran on, the run ends by time
    await page.evaluate(() => window.__advance(181_000));
    await page.waitForSelector('#banner:not([hidden]) .rushcard', { timeout: 3000 });
    assert.match(await page.textContent('#banner .rushcard h2'), /Time's up/i, `${tag}: time up`);
    assert.match(await page.textContent('#rush-time'), /^0:00$/, `${tag}: clock at the end`);
    const card = await page.textContent('#banner .rushcard');
    assert.match(card, /2 puzzles solved/, `${tag}: score on the card`);
    assert.match(card, /New personal best/, `${tag}: first best`);
    assert.match(card, /Accuracy\s*66% \(2 of 3\)/, `${tag}: accuracy`);
    const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('turrifex.rush.v2')));
    assert.equal(stored.best.time.score, 2, `${tag}: best stored`);
    assert.equal(stored.runs.time, 1, `${tag}: runs stored`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '#banner'), [], `${tag}: small targets on the end screen`);
    // the results boxes: one per puzzle in order (two warm-ups solved, one strike, and the one the
    // time ran out on), each a link to its puzzle page
    const boxes = await page.$$eval('#banner .rushbox', (x) => x.map((a) => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel, kind: a.className.replace('rushbox ', ''), w: a.getBoundingClientRect().width, h: a.getBoundingClientRect().height })));
    assert.deepEqual(boxes.map((b) => b.kind), ['ok', 'ok', 'bad', 'unfinished'], `${tag}: result boxes`);
    assert.equal(boxes[0].href, `${base}/?from=rush#puzzle/${w1}`, `${tag}: the first box links to the first warm-up's page`);
    for (const b of boxes) assert.deepEqual([b.target, b.rel], ['_blank', 'noopener'], `${tag}: a result box does not open a new tab`);
    for (const b of boxes) assert.ok(b.w >= 44 && b.h >= 44, `${tag}: a result box is smaller than 44 px`);
    await shot('end-time');

    // 7. Share result: the share menu on phones, the clipboard on desktops; no puzzle id or move in it
    await press('#banner [data-rush="share"]');
    await page.waitForTimeout(300);
    let text = null;
    if (project.touch) {
      const shared = await page.evaluate(() => window.__shared);
      assert.equal(shared.length, 1, `${tag}: share menu`);
      text = shared[0].text;
    } else if (engine === 'chromium') text = await page.evaluate(() => navigator.clipboard.readText());
    if (text) {
      assert.equal(text, `Turrifex Puzzle Rush: 2 solved in 3 minutes, 66% accuracy\n${base}/#rush`, `${tag}: share text`);
      assert.ok(!/\b[a-e][1-5]\b|[0-9a-f]{10}/.test(text.split('\n')[0]), `${tag}: a move or a puzzle in the share text`);
    }

    // 8. Play again: three strikes end it; the best stays 2 (not beaten), shown on the card
    await press('#banner [data-rush="again"]');
    await page.waitForSelector('#rushcover:not([hidden])');
    assert.match(await page.textContent('#rushbar .rbscore'), /0/, `${tag}: score reset`);
    await page.waitForSelector('#rushcover', { state: 'hidden', timeout: 5000 });
    for (let i = 0; i < 3; i++) {
      const id = await current();
      await blunder();
      if (i < 2) await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, id, { timeout: 3000 });
    }
    await page.waitForSelector('#banner:not([hidden]) .rushcard', { timeout: 3000 });
    const card2 = await page.textContent('#banner .rushcard');
    assert.match(card2, /Three strikes/i, `${tag}: three strikes`);
    assert.match(card2, /Personal best\s*2/, `${tag}: best on the card`);
    assert.match(card2, /0 puzzles solved/, `${tag}: score 0`);
    assert.ok(!/New personal best/.test(card2), `${tag}: no new best`);
    assert.equal(await page.$$eval('#rushbar .rkx.on', (x) => x.length), 3, `${tag}: three strike marks`);
    await shot('end-strikes');

    // 9. All puzzles: the Puzzles screen, with its way back to Puzzle Rush and the best
    await press('#banner [data-rush="puzzles"]');
    await page.waitForSelector('.pzrushrow [data-rush="open"]');
    assert.match(await page.textContent('.pzrushrow'), /Best: 2 \(3 minutes\)/, `${tag}: best on the Puzzles screen`);
    assert.ok(await page.isHidden('#rushbar'), `${tag}: the top bar stays after leaving`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '.pzrushrow'), [], `${tag}: small targets in the Puzzles row`);
    await page.goto(`${base}/`);
    await page.waitForSelector('#rush-homebest');
    assert.match(await page.textContent('#rush-homebest'), /Best: 2 \(3 minutes\)/, `${tag}: best on the front page`);

    // 10. a result box opens the normal puzzle page of that puzzle in a new tab, a warm-up too (the Beginner band); a
    // fresh load (more about the boxes: e2e-rush-results.cjs)
    await page.goto(`${base}/?again#rush/3min`);
    await page.waitForSelector('#rushcover:not([hidden])'); // the page asks the server for a run first
    await page.waitForSelector('#rushcover', { state: 'hidden', timeout: 6000 });
    const first = await current();
    for (let i = 0; i < 3; i++) {
      const id = await current();
      await blunder();
      if (i < 2) await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, id, { timeout: 3000 });
    }
    await page.waitForSelector('#banner:not([hidden]) .rushcard .rushbox', { timeout: 3000 });
    const opened = ctx.waitForEvent('page');
    await press('#banner .rushbox');
    const tab = await opened;
    tab.on('pageerror', (e) => errors.push(e.message));
    await tab.waitForFunction((id) => location.hash === `#puzzle/${id}`, first, { timeout: 5000 });
    await tab.waitForSelector('#rushbar', { state: 'hidden' });
    assert.ok(await tab.isChecked('input[name="pzband"][value="beginner"]'), `${tag}: the warm-up opened in the Beginner band`);
    await tab.waitForFunction(() => /any King counts/.test(document.querySelector('#status').textContent), null, { timeout: 5000 }); // after the opening animation
    await tab.close();
    assert.ok(await page.isVisible('#banner .rushcard'), `${tag}: the end screen went away`);

    if (project.touch) {
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(sw <= project.viewport.width, `${tag}: page wider than the screen (${sw})`);
    }
    assert.deepEqual(errors, [], `${tag}: page errors`);
    console.log(`ok ${tag}`);
    await ctx.close();
  }
  // Hungarian: the top bar and the end screen in another language (all six are checked for parity by npm test)
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: engine !== 'firefox' });
  await ctx.addInitScript(() => localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'hu' })));
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  await page.goto(`${base}/#rush/3min`);
  await page.waitForSelector('#rushcover:not([hidden])');
  assert.match(await page.textContent('#rushbar'), /Pont/, `${engine}/hu: top bar`);
  await page.evaluate(() => window.__advance(200_000));
  await page.waitForSelector('#banner:not([hidden]) .rushcard', { timeout: 5000 });
  assert.match(await page.textContent('#banner .rushcard'), /Lejárt az idő/, `${engine}/hu: end screen`);
  console.log(`ok ${engine}/hu`);
  await ctx.close();
  await browser.close();
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const engine of ENGINES) await run(engine, base);
  } finally {
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
