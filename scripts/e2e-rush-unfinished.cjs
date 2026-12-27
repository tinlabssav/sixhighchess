// The grey box of the puzzle the time ran out on (PUZZLES.md, "Puzzle Rush", "End screen") in a real browser: when it
// appears and when not, its look, label and link, that nothing counts or sends it, the reload and "Last run", and that
// the other boxes stay where they are. Not part of `npm test` (needs a browser). Serves dist/ itself.
//   node build.mjs && npm run test:e2e:rush-unfinished
//   SHOTS=<folder>   also save screenshots there
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };
const readPuzzles = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', f), 'utf8')).puzzles;
const ALL = readPuzzles('classic.json').concat(readPuzzles('beginner.json'));
const PUZZLES = Object.fromEntries(ALL.map((p) => [p.id, p]));
const LABELS = { en: 'Puzzle 8, not finished', hu: '8. feladvány, nincs befejezve', de: 'Aufgabe 8, nicht beendet', fr: 'Problème 8, non terminé', ru: 'Задача 8, не закончена', es: 'Problema 8, sin terminar' };
const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'phone-360', viewport: { width: 360, height: 740 }, touch: true },
];
const BOX = '#banner .rushbox';
const KEY = 'turrifex.rush.v2';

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

// saved settings, and a clock the test can move on, or replace (window.__clock)
const INIT = (language) => {
  if (location.protocol === 'about:') return;
  if (!localStorage.getItem('turrifex.settings.v1')) localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language }));
  const real = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => (window.__clock ? window.__clock() : real() + skew);
  window.__advance = (ms) => {
    skew += ms;
  };
};

/** What a player does in a rush, on one page. */
function player(page, size) {
  const hit = (sel) => (size.touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  const square = (sq) => hit(`.cell[data-sq="${sq}"] rect.sq`);
  const current = () => page.$eval('#board', (b) => b.dataset.rushPuzzle);
  const other = (id) => page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, id);
  /** The King in one of the warm-up on the board: its tower in hand, the target square still to click. */
  const warmupInHand = async () => {
    const [, from, to] = /^\d?([a-f]\d)-([a-f]\d)$/.exec(PUZZLES[await current()].line[0].replace('#', ''));
    if (size.touch) await square(from);
    else await hit(`.cell[data-sq="${from}"] .disk[data-level="${(await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length)) - 1}"]`);
    return to;
  };
  return {
    current, other, square, warmupInHand,
    async start(base) {
      await page.goto('about:blank');
      await page.goto(`${base}/#rush/3min`);
      await page.waitForSelector('#rushcover:not([hidden])');
      await page.evaluate(() => window.__advance(3_000));
      await page.waitForSelector('#rushcover', { state: 'hidden' });
    },
    async solveWarmup() {
      const id = await current();
      await square(await warmupInHand());
      await other(id);
      return id;
    },
    /** A wrong move: a new disk on an empty square, which is not the solution of a warm-up. */
    async miss() {
      const id = await current();
      await square(await page.$eval('.cell.empty', (x) => x.dataset.sq));
      await page.waitForFunction(() => /The right move was/.test(document.querySelector('#status').textContent));
      return id;
    },
    async timeUp() {
      await page.evaluate(() => window.__advance(181_000));
      await page.waitForSelector('#banner:not([hidden]) .rushcard');
    },
  };
}

const boxes = (page) =>
  page.$$eval(BOX, (x) =>
    x.map((a) => {
      const r = a.getBoundingClientRect();
      return { kind: a.className.replace('rushbox ', ''), text: a.textContent, at: [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10) };
    }),
  );
const kinds = async (page) => (await boxes(page)).map((b) => b.kind);

async function context(browser, size, language = 'en') {
  const ctx = await browser.newContext({ viewport: size.viewport, hasTouch: size.touch, isMobile: size.touch, deviceScaleFactor: 2 });
  ctx.setDefaultTimeout(15_000);
  await ctx.addInitScript(INIT, language);
  const page = await ctx.newPage();
  const errors = [];
  const sent = []; // every request that is not a plain GET, and every /api/ one
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.method() !== 'GET' || new URL(r.url()).pathname.startsWith('/api/')) sent.push(`${r.method()} ${r.url()} ${r.postData() || ''}`);
  });
  return { ctx, page, errors, sent };
}

/** Real runs: when the grey box appears and when not. */
async function play(browser, size, base) {
  const tag = size.name;
  const { ctx, page, errors, sent } = await context(browser, size);
  const p = player(page, size);

  // the time runs out in the middle of puzzle 3
  await p.start(base);
  const ids = [await p.solveWarmup()];
  ids.push(await p.miss());
  await p.other(ids[1]);
  ids.push(await p.current());
  const before = sent.length;
  await p.timeUp();
  assert.deepEqual((await boxes(page)).map((b) => [b.kind, b.text]), [['ok', '1✓'], ['bad', '2✗'], ['unfinished', '3']], `${tag}: boxes`);
  const links = () => page.$$eval(BOX, (x) => x.map((a) => [a.tagName, a.getAttribute('href'), a.target, a.rel]));
  const expected = ids.map((id) => ['A', `${base}/?from=rush#puzzle/${id}`, '_blank', 'noopener']);
  assert.deepEqual(await links(), expected, `${tag}: links`);
  const grey = `${BOX}.unfinished`;
  assert.deepEqual([await page.getAttribute(grey, 'aria-label'), await page.getAttribute(grey, 'title')], ['Puzzle 3, not finished', 'Puzzle 3, not finished'], `${tag}: label`);
  const card = await page.textContent('#banner .rushcard');
  assert.match(card, /1 puzzle solved/, `${tag}: score`);
  assert.match(card, /50% \(1 of 2\)/, `${tag}: accuracy`);
  assert.equal(await page.$$eval('#rushbar .rkx.on', (x) => x.length), 1, `${tag}: strikes`);
  const stored = JSON.parse(await page.evaluate((k) => localStorage.getItem(k), KEY));
  assert.deepEqual([stored.best.time.score, stored.last.answered, stored.last.puzzles.length, stored.last.unfinished.id], [1, 2, 2, ids[2]], `${tag}: stored`);
  assert.deepEqual(sent.slice(before), [], `${tag}: something was sent when the run ended`);

  // the share text (the share menu is replaced, so every size gives its text)
  await page.evaluate(() => {
    window.__shared = [];
    const keep = async (d) => void window.__shared.push(d.text || d);
    Object.defineProperty(navigator, 'share', { value: keep, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: keep }, configurable: true });
  });
  await page.click('#banner [data-rush="share"]');
  await page.waitForFunction(() => window.__shared.length);
  assert.equal(await page.evaluate(() => window.__shared[0]), `Turrifex Puzzle Rush: 1 solved in 3 minutes, 50% accuracy\n${base}/#rush`, `${tag}: share text`);

  // it opens like the others, in a new tab
  const opened = ctx.waitForEvent('page');
  await (size.touch ? page.tap(grey) : page.click(grey));
  const tab = await opened;
  await tab.waitForFunction((id) => location.hash === `#puzzle/${id}` && document.querySelector('.app').classList.contains('puzzle'), ids[2]);
  await tab.waitForSelector('.pzrushback [data-rush="results"]');
  await tab.close();

  // a reload and "Last run" show the same, over the same board
  const html = await page.innerHTML('#banner');
  const same = async (what) => {
    await page.waitForSelector(grey);
    assert.equal(await page.innerHTML('#banner'), html, `${tag}: the card after ${what}`);
    assert.equal(await p.current(), ids[2], `${tag}: the board behind the card after ${what}`);
  };
  await page.reload();
  await same('a reload');
  await page.click('#banner [data-rush="puzzles"]');
  await page.click('.pzlastrun [data-rush="results"]');
  await same('Last run');

  // the time runs out while the right move is shown after a strike: no grey box
  await p.start(base);
  await p.solveWarmup();
  await p.miss();
  await p.timeUp();
  assert.match(await page.textContent('#banner h2'), /Time's up/i, tag);
  assert.deepEqual(await kinds(page), ['ok', 'bad'], `${tag}: time up during the reveal`);

  // three strikes: none
  await p.start(base);
  for (let i = 0; i < 3; i++) {
    const id = await p.miss();
    if (i < 2) await p.other(id);
  }
  await page.waitForSelector('#banner:not([hidden]) .rushcard');
  assert.deepEqual(await kinds(page), ['bad', 'bad', 'bad'], `${tag}: three strikes`);

  // a solve in the last second, and the time runs out while the page draws it: it counts. The clock stands still just
  // before the end until the move is drawn (in the move list), then it is past the end.
  await p.start(base);
  const to = await p.warmupInHand();
  await page.evaluate((sq) => {
    const zero = performance.now();
    const shown = document.querySelector('#rush-time').textContent;
    const [m, s] = shown.split(':').map(Number);
    const startOfSecond = (m * 60 + s) * 1000; // the time left is at most this
    const moves = document.querySelector('#moves').innerHTML;
    const late = () => document.querySelector('#moves').innerHTML !== moves;
    window.__clock = () => zero + startOfSecond + (late() ? 2_000 : -1_050);
    document.querySelector(`.cell[data-sq="${sq}"] rect.sq`).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    if (!late()) throw new Error('the move was not made');
  }, to);
  await page.waitForSelector('#banner:not([hidden]) .rushcard');
  assert.match(await page.textContent('#banner .rushcard'), /1 puzzle solved/, `${tag}: a solve at the last moment`);
  assert.deepEqual(await kinds(page), ['ok'], `${tag}: boxes after a solve at the last moment`);

  // Survival: three strikes, no grey box
  await page.goto('about:blank');
  await page.goto(`${base}/#rush/survival`);
  await page.waitForFunction(() => document.querySelector('#board').dataset.rushPuzzle);
  for (let i = 0; i < 3; i++) {
    const id = await p.miss();
    if (i < 2) await p.other(id);
  }
  await page.waitForSelector('#banner:not([hidden]) .rushcard.survival');
  assert.deepEqual(await kinds(page), ['bad', 'bad', 'bad'], `${tag}: Survival`);
  assert.deepEqual(errors, [], `${tag}: page errors`);
  await ctx.close();
}

/** Stored runs drawn by #rush/results: the look and the layout of the boxes. */
async function layout(browser, size, base) {
  const tag = size.name;
  const { ctx, page, errors } = await context(browser, size);
  const ids = ALL.filter((p) => p.band === 'easy').map((p) => p.id);
  const show = async (n, unfinished) => {
    const puzzles = ids.slice(0, n).map((id, i) => ({ id, band: 'easy', right: i !== 4 && i !== 5 }));
    const score = puzzles.filter((p) => p.right).length;
    const last = { mode: 'time', score, strikes: n - score, answered: n, accuracy: n ? score / n : 1, puzzles, reason: 'time', ms: 180000, best: false, ...(unfinished ? { unfinished: { id: ids[n], band: 'easy' } } : {}) };
    await page.goto(`${base}/`);
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify({ v: 2, best: { time: { score: 8, accuracy: 1, day: null }, survival: null }, runs: { time: 3, survival: 0 }, last })]);
    await page.goto('about:blank');
    await page.goto(`${base}/#rush/results`);
    await page.waitForSelector('#banner:not([hidden]) .rushcard');
    await page.evaluate(() => document.fonts.ready);
    const card = await page.$eval('#banner .rushcard', (c) => [c.getBoundingClientRect().x, c.getBoundingClientRect().y, c.getBoundingClientRect().width, c.getBoundingClientRect().height].map(Math.round));
    return { list: await boxes(page), card };
  };

  let perRow = 0;
  for (const n of [7, 1, 5, 6, 11, 12, 19]) {
    // the grey box takes exactly the place an answered puzzle would: the card and every box are where they would be
    const grey = await show(n, true);
    if (n === 7 && process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `unfinished-${tag}.png`) });
    const answered = await show(n + 1, false);
    assert.equal(grey.list.length, n + 1, `${tag}: ${n} + 1 boxes`);
    assert.deepEqual([grey.list[n].kind, grey.list[n].text], ['unfinished', String(n + 1)], `${tag}: the last box`);
    assert.deepEqual(grey.list.map((b) => b.at), answered.list.map((b) => b.at), `${tag}: boxes moved (${n} + 1)`);
    assert.deepEqual(grey.card, answered.card, `${tag}: the card (${n} + 1)`);
    // it wraps: every box inside the card and as large as the first
    for (const b of grey.list) {
      assert.deepEqual(b.at.slice(2), grey.list[0].at.slice(2), `${tag}: box size`);
      assert.ok(b.at[0] >= grey.card[0] && b.at[0] + b.at[2] <= grey.card[0] + grey.card[2], `${tag}: a box outside the card`);
    }
    if (n === 7) {
      perRow = grey.list.filter((b) => b.at[1] === grey.list[0].at[1]).length;
      // against the run without it (as before this box existed): a full row stays exactly where it was
      const old = await show(n, false);
      if (n % perRow) assert.deepEqual(grey.list.slice(0, perRow).map((b) => b.at), old.list.slice(0, perRow).map((b) => b.at), `${tag}: the full row moved`);
      if (n % perRow) assert.deepEqual(grey.card, old.card, `${tag}: the card changed`);
      assert.deepEqual(old.list.map((b) => b.kind), ['ok', 'ok', 'ok', 'ok', 'bad', 'bad', 'ok'], `${tag}: a run stored before the grey box`);
    }
  }
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= size.viewport.width, `${tag}: wider than the screen`);
  // the run's only puzzle was not finished: one grey box, no accuracy
  const only = await show(0, true);
  assert.deepEqual(only.list.map((b) => [b.kind, b.text]), [['unfinished', '1']], `${tag}: only a grey box`);
  assert.match(await page.textContent('#banner .rushcard'), /Accuracy–/, `${tag}: no accuracy`);
  assert.deepEqual(errors, [], `${tag}: page errors`);
  await ctx.close();
  console.log(`ok ${tag} layout (${perRow} boxes in a row)`);
}

/** The label and the tooltip in the six languages. */
async function language(browser, lang, base) {
  const { ctx, page } = await context(browser, SIZES[2], lang);
  await page.goto(`${base}/`);
  const last = { mode: 'time', score: 7, strikes: 0, answered: 7, accuracy: 1, puzzles: ALL.slice(0, 7).map((p) => ({ id: p.id, band: 'easy', right: true })), unfinished: { id: ALL[7].id, band: 'easy' }, reason: 'time', ms: 180000, best: false };
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify({ v: 2, best: {}, runs: {}, last })]);
  await page.goto('about:blank');
  await page.goto(`${base}/#rush/results`);
  await page.waitForSelector(`${BOX}.unfinished`);
  for (const a of ['aria-label', 'title']) assert.equal(await page.getAttribute(`${BOX}.unfinished`, a), LABELS[lang], `${lang}: ${a}`);
  await ctx.close();
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  let failed = 0;
  const run = (name, job) =>
    job.then(
      () => console.log(`ok ${name}`),
      (e) => {
        failed++;
        console.error(`FAILED ${name}\n  ${e.stack}`);
      },
    );
  await Promise.all(SIZES.map((s) => run(`${s.name} runs`, play(browser, s, base))));
  await Promise.all(SIZES.map((s) => run(`${s.name} boxes`, layout(browser, s, base))).concat(run('languages', Promise.all(Object.keys(LABELS).map((l) => language(browser, l, base))))));
  await browser.close();
  server.close();
  if (failed) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
