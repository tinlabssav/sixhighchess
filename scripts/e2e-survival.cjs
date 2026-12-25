// Puzzle Rush, Survival mode, in a real browser (PUZZLES.md, "Survival"): the choice of the mode, the old 3-minute best
// kept, a strike (the right move for STRIKE_REVEAL_MS, then the next puzzle by itself; a click, tap or key skips it), a
// reload at any point (same puzzle, strikes and time), two tabs, dropping a run, a win in 3 or 4, the results of a long
// run, the end of the pool, and that the board never moves. Desktop and phone sizes. Not part of `npm test` (needs a
// browser). Serves dist/ itself; every size runs at the same time.
//   node build.mjs && npm run test:e2e:survival
//   ENGINES=chromium,webkit   other engines, if installed (default: chromium)
//   SHOTS=<folder>            also save screenshots there
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium').split(',');
const REVEAL = 1500; // src/rush.js STRIKE_REVEAL_MS
const KEY = 'turrifex.rush.survival.v1';
const TYPES = { '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };
const readPuzzles = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', f), 'utf8')).puzzles;
const CLASSIC = readPuzzles('classic.json');
const BEGINNER = readPuzzles('beginner.json');
const PUZZLES = Object.fromEntries(CLASSIC.concat(BEGINNER).map((p) => [p.id, p]));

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

const INIT = () => {
  if (location.protocol === 'about:') return;
  if (!localStorage.getItem('turrifex.settings.v1')) {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
    // a browser that played before Survival: its best of the 3-minute mode
    localStorage.setItem('turrifex.rush.v1', JSON.stringify({ v: 1, best: { score: 7, accuracy: 0.9, day: '2026-12-20' }, runs: 3 }));
  }
};

const PROJECTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone-320', viewport: { width: 320, height: 568 }, touch: true },
  { name: 'phone-393', viewport: { width: 393, height: 851 }, touch: true },
  { name: 'phone-landscape', viewport: { width: 740, height: 360 }, touch: true },
];

/** A saved run with n answers, all right but those in `wrong`: the shape RushRun.save() gives. */
function savedRun(n, wrong = []) {
  const list = BEGINNER.slice(0, 3).map((p) => [p.id, 'warmup']).concat(CLASSIC.map((p) => [p.id, p.band])).slice(0, n);
  return { v: 1, mode: 'survival', seed: 5, ms: n * 10_000, cur: null, shownAt: n * 10_000, answers: list.map(([id, band], i) => [id, band, wrong.includes(i) ? 0 : 1, (i + 1) * 10_000, 9_000]) };
}

async function check(browser, engine, project, base) {
  const tag = `${engine}/${project.name}`;
  const touch = Boolean(project.touch);
  const ctx = await browser.newContext({ viewport: project.viewport, hasTouch: touch, isMobile: touch && engine !== 'firefox' });
  ctx.setDefaultTimeout(15_000);
  await ctx.addInitScript(INIT);
  const errors = [];
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  const page = await ctx.newPage();
  const press = (sel) => (touch ? page.tap(sel) : page.click(sel));
  const sq = (s, p = page) => (touch ? p.tap(`.cell[data-sq="${s}"] rect.sq`, { force: true }) : p.click(`.cell[data-sq="${s}"] rect.sq`, { force: true }));
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `survival-${engine}-${project.name}-${name}.png`) });
  const current = (p = page) => p.$eval('#board', (b) => b.dataset.rushPuzzle);
  const nextAfter = (id, p = page, timeout = 5000) => p.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old, id, { timeout });
  const stored = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  const strikes = (p = page) => p.$$eval('#rushbar .rkx.on', (x) => x.length);
  const at = (sel) => page.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y + window.scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10); });
  const frame = async () => ({ board: await at('#board'), bar: await at('#rushbar'), time: await at('.rbtime'), score: await at('.rbscore'), strikes: await at('.rbstrikes'), strip: (await at('#rushstrip'))[3] });
  const play = async (notation) => {
    const m = notation.replace('#', '');
    if (m[0] === '+') return sq(m.slice(1));
    const [, count, from, to] = /^(\d?)([a-f]\d)-([a-f]\d)$/.exec(m);
    const n = count ? Number(count) : await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length);
    await sq(from);
    if (!touch) await page.keyboard.press(String(n));
    else {
      for (let i = 0; i < 6; i++) {
        const c = Number(await page.textContent('#step-count b'));
        if (c === n) break;
        await press(c > n ? '#step-down' : '#step-up');
      }
    }
    await sq(to);
  };
  /** Solves the puzzle on the board by its stored line, however many moves it has. */
  const solve = async () => {
    const id = await current();
    const { line } = PUZZLES[id];
    for (let i = 0; i < line.length; i += 2) {
      if (i) await page.waitForTimeout(350); // the defender's reply
      await play(line[i]);
    }
    await page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old || !document.querySelector('#banner').hidden, id);
  };
  /** A wrong move: a disk on an empty square that is not the solution. */
  const blunder = async (p = page) => {
    const right = PUZZLES[await current(p)].line[0].replace('#', '');
    const empty = await p.$$eval('.cell.empty', (x) => x.map((e) => e.dataset.sq));
    await sq(empty.find((s) => `+${s}` !== right), p);
    await p.waitForFunction(() => /The right move was/.test(document.querySelector('#status').textContent));
  };

  // 1. the start screen: the old best belongs to "3 minutes"
  await page.goto(`${base}/#rush`);
  await page.waitForSelector('.rushstart');
  assert.match(await page.textContent('.rushmode[data-mode="time"]'), /Best: 7/, `${tag}: the old best`);
  assert.doesNotMatch(await page.textContent('.rushmode[data-mode="survival"]'), /Best/, `${tag}: no Survival best yet`);
  await press('.rushmode[data-mode="survival"]');
  await page.waitForFunction(() => location.hash === '#rush/survival');
  assert.ok(await page.isHidden('#rushcover'), `${tag}: a countdown in Survival`);
  assert.equal(PUZZLES[await current()].band, 'beginner', `${tag}: a warm-up first`);
  const f0 = await frame();
  await page.waitForFunction(() => /^0:0[1-9]$/.test(document.querySelector('#rush-time').textContent)); // counts up
  await solve();
  assert.deepEqual(await frame(), f0, `${tag}: something moved after a solve`);
  await shot('play');

  // 2. a strike: the right move stays for STRIKE_REVEAL_MS, then the next puzzle comes with no button
  const a = await current();
  await page.evaluate(() => {
    const seen = {};
    const board = document.querySelector('#board');
    const old = board.dataset.rushPuzzle;
    window.__reveal = seen;
    const look = () => {
      if (!seen.from && /The right move was/.test(document.querySelector('#status').textContent)) seen.from = performance.now();
      if (board.dataset.rushPuzzle !== old) seen.to = performance.now();
      else requestAnimationFrame(look);
    };
    look();
  });
  await blunder();
  assert.deepEqual(await frame(), f0, `${tag}: something moved during the reveal`);
  await shot('strike');
  await nextAfter(a);
  const shown = await page.waitForFunction(() => window.__reveal.to && window.__reveal.to - window.__reveal.from).then((h) => h.jsonValue());
  assert.ok(shown > REVEAL - 150 && shown < REVEAL + 600, `${tag}: the right move was shown for ${shown} ms`);
  assert.equal(await strikes(), 1, `${tag}: one strike`);
  assert.deepEqual(await frame(), f0, `${tag}: something moved after a strike`);

  // 3. a reload: the same puzzle, strikes, score and time
  const b = await current();
  const before = await stored();
  await page.reload();
  await page.waitForFunction((id) => document.querySelector('#board').dataset.rushPuzzle === id, b);
  assert.equal(await strikes(), 1, `${tag}: strikes after a reload`);
  assert.match(await page.textContent('.rbscore'), /1/, `${tag}: score after a reload`);
  assert.deepEqual((await stored()).answers, before.answers, `${tag}: answers after a reload`);
  assert.ok((await stored()).ms >= before.ms, `${tag}: the time went back`);

  // 4. a reload while the right move is shown: the strike stays, the missed puzzle does not come back
  await blunder();
  await page.reload();
  await page.waitForFunction((id) => { const p = document.querySelector('#board').dataset.rushPuzzle; return p && p !== id; }, b);
  assert.equal(await strikes(), 2, `${tag}: the reload took the strike back`);

  // 5. leaving and coming back: the start screen offers to go on; dropping the run asks first
  const c = await current();
  await page.goto(`${base}/`);
  await press('[data-home="rush"]');
  await page.waitForSelector('.rushstart');
  assert.match(await page.textContent('.rushmode[data-mode="survival"]'), /Go on: 1 solved, strikes: 2 of 3/, `${tag}: go on`);
  await shot('go-on');
  await press('.rushmode[data-mode="survival"]');
  await page.waitForFunction((id) => document.querySelector('#board').dataset.rushPuzzle === id, c);
  await page.goBack(); // the front page
  await press('[data-home="rush"]');
  await press('[data-rush="drop"]');
  assert.match(await page.textContent('[data-rush="drop-yes"]'), /will be lost/, `${tag}: asks first`);
  assert.ok(await stored(), `${tag}: dropped without asking`);
  await press('[data-rush="drop-yes"]');
  await page.waitForFunction(() => location.hash === '#rush/survival');
  assert.equal(await strikes(), 0, `${tag}: a new run`);

  // 6. a click or tap (or a key) skips the right move, and is not a move on the next board
  const d = await current();
  await blunder();
  await page.waitForTimeout(300);
  const t0 = Date.now();
  await sq('c3');
  await nextAfter(d, page, 800);
  assert.ok(Date.now() - t0 < 900, `${tag}: the tap did not skip`);
  await page.waitForTimeout(200);
  assert.deepEqual([(await stored()).answers.length, await page.$$eval('.disk.sel', (x) => x.length)], [1, 0], `${tag}: the skipping tap played a move`);
  if (!touch) {
    const e = await current();
    await blunder();
    await page.waitForTimeout(300);
    await page.keyboard.press('n'); // not "home" either
    await nextAfter(e, page, 800);
    assert.equal(new URL(page.url()).hash, '#rush/survival', `${tag}: the key did more than skip`);
  }

  // 7. two tabs with the same run: a strike in one is not undone by a move in the other
  const n = (await stored()).answers.length;
  const tab = await ctx.newPage();
  await tab.goto(`${base}/#rush/survival`);
  await tab.waitForFunction(() => document.querySelector('#board').dataset.rushPuzzle);
  if (touch) {
    const e = await current(tab);
    await blunder(tab);
    await nextAfter(e, tab);
    await page.bringToFront();
    await play(PUZZLES[await current()].line[0]);
    await page.waitForFunction((k) => document.querySelectorAll('#rushbar .rkx.on').length === k, 2);
    assert.equal((await stored()).answers.length, n + 1, `${tag}: the other tab's strike`);
    await nextAfter(e);
  }
  await tab.close();

  // 8. the third strike: the end screen, with the times; also after a reload while the right move is shown
  while ((await strikes()) < 2) {
    const e = await current();
    await blunder();
    await nextAfter(e);
  }
  await blunder();
  await page.reload();
  await page.waitForSelector('#banner:not([hidden]) .rushcard');
  const card = await page.textContent('#banner .rushcard');
  assert.match(card, /Three strikes\s*Survival/i, `${tag}: the end screen`);
  assert.match(card, /Time played\s*\d+:\d\d/, `${tag}: the time`);
  assert.match(card, /Average per puzzle\s*\d+:\d\d/, `${tag}: the average`);
  assert.equal(await stored(), null, `${tag}: the ended run is still stored`);
  await page.waitForFunction(() => location.hash === '#rush/results');

  // 9. a long run (a stored one, with two strikes and a win in 3 or 4 next): the strip and the results panel scroll inside
  const put = (run) => page.evaluate(([k, r]) => localStorage.setItem(k, JSON.stringify(r)), [KEY, run]);
  const leave = () => page.goto('about:blank');
  const long = savedRun(400, [100, 200]);
  long.cur = CLASSIC.slice(400).find((p) => p.band === 'hard' && p.type === 'win' && p.n >= 3).id;
  await put(long);
  await leave();
  await page.goto(`${base}/#rush/survival`);
  await page.waitForFunction((id) => document.querySelector('#board').dataset.rushPuzzle === id, long.cur);
  const f1 = await frame();
  assert.deepEqual([f1.board, f1.strip], [f0.board, f0.strip], `${tag}: a long run moves the board`);
  assert.deepEqual([f1.time, f1.score, f1.strikes], [f0.time, f0.score, f0.strikes], `${tag}: a long run moves the bar`);
  const newestIn = (sel) =>
    page.$eval(sel, (el) => {
      const r = el.getBoundingClientRect();
      const x = el.lastElementChild.getBoundingClientRect();
      return x.left >= r.left - 1 && x.right <= r.right + 1 && x.top >= r.top - 1 && x.bottom <= r.bottom + 1;
    });
  assert.ok(await newestIn('#rushstrip'), `${tag}: the newest box is not in view`);
  const inScreen = await page.$eval('#rushstrip', (el) => el.getBoundingClientRect().bottom <= window.innerHeight);
  assert.ok(inScreen, `${tag}: the strip is below the screen`);
  assert.equal(await page.$('#rushstrip a'), null, `${tag}: links during a run`);
  await shot('long');
  await solve(); // three or four own moves
  assert.equal((await stored()).answers.length, 401, `${tag}: the long win was not solved`);
  assert.ok(await newestIn('#rushstrip'), `${tag}: the newest box after a solve`);
  assert.deepEqual(await frame(), f1, `${tag}: something moved in a long run`);
  await blunder();
  await page.waitForSelector('#banner:not([hidden]) .rushcard');
  await page.waitForFunction(() => location.hash === '#rush/results');
  const grid = await page.$eval('#banner .rbgrid', (g) => {
    const boxes = [...g.querySelectorAll('a.rushbox')].map((x) => x.getBoundingClientRect());
    return { n: boxes.length, w: [...new Set(boxes.map((r) => Math.round(r.width)))], h: Math.min(...boxes.map((r) => r.height)), high: g.clientHeight, side: g.scrollWidth - g.clientWidth };
  });
  assert.equal(grid.n, 402, `${tag}: boxes`);
  assert.deepEqual([grid.w.length, grid.w[0] >= 44, grid.h >= 44, grid.high <= 150, grid.side], [1, true, true, true, 0], `${tag}: the results panel ${JSON.stringify(grid)}`);
  assert.ok(await newestIn('#banner .rbgrid'), `${tag}: the newest result is not in view`);
  assert.deepEqual(await at('#board'), f1.board, `${tag}: the end screen moved the board`);
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= project.viewport.width, `${tag}: wider than the screen`);
  if (!touch) assert.ok(await page.evaluate(() => { const c = document.querySelector('.rushcard').getBoundingClientRect(); return c.top >= 0 && c.bottom <= innerHeight; }), `${tag}: the card does not fit`);
  await shot('end');
  const opened = ctx.waitForEvent('page');
  await press('#banner .rushbox:last-child');
  const pz = await opened;
  await pz.waitForURL(/\?from=rush#puzzle\/[0-9a-f]{10}$/);
  await pz.waitForSelector('.pzrushback');
  await pz.close();

  // 10. the bests are kept apart, on the start screen, the Puzzles screen and in "Last run"
  const rec = await page.evaluate(() => JSON.parse(localStorage.getItem('turrifex.rush.v2')));
  assert.deepEqual([rec.best.time.score, rec.best.survival.score, rec.runs.time], [7, 399, 3], `${tag}: the bests`);
  await press('#banner [data-rush="puzzles"]');
  await page.waitForSelector('.pzrushrow');
  assert.match(await page.textContent('.pzrushrow'), /Best: 7 \(3 minutes\) · 399 \(Survival\)/, `${tag}: Puzzles screen`);
  assert.equal(await page.textContent('.pzlastrun'), 'Last run (Survival): 399', `${tag}: Last run`);

  // 10b. the puzzle files do not load: the run is kept, not continued with other puzzles
  const kept = savedRun(20, [5]);
  await put(kept);
  await leave();
  await page.route('**/puzzles/*.json*', (r) => r.abort());
  await page.goto(`${base}/#rush/survival`);
  await page.waitForFunction(() => /could not be loaded/.test(document.querySelector('#notice').textContent));
  assert.ok(await page.isVisible('.rushstart'), `${tag}: the start screen after a failed load`);
  assert.deepEqual((await stored()).answers, kept.answers, `${tag}: the run changed`);
  await page.unroute('**/puzzles/*.json*');
  await press('.rushmode[data-mode="survival"]');
  await page.waitForFunction(() => /^#rush.survival$/.test(location.hash) && document.querySelector('#board').dataset.rushPuzzle);

  // 11. the end of the pool: every puzzle answered but one, solve it
  const all = savedRun(3 + CLASSIC.length);
  const left = CLASSIC.find((p) => p.band === 'easy' && p.type === 'defend' && p.line[0][0] === '+');
  all.answers = all.answers.filter((x) => x[0] !== left.id);
  all.cur = left.id;
  await put(all);
  await leave();
  await page.goto(`${base}/#rush/survival`);
  await page.waitForFunction((id) => document.querySelector('#board').dataset.rushPuzzle === id, left.id);
  await solve();
  await page.waitForSelector('#banner:not([hidden]) .rushcard');
  assert.match(await page.textContent('#banner .rushcard'), new RegExp(`You cleared the whole pool!\\s*Survival\\s*${3 + CLASSIC.length}(?!\\d)`, 'i'), `${tag}: the whole pool`);
  await shot('cleared');

  assert.deepEqual(errors, [], `${tag}: page errors`);
  await ctx.close();
}

/** The start screen, a run, a strike and the end screen fit in every language on the narrowest phone. */
async function languages(browser, engine, base) {
  await Promise.all(
    ['hu', 'de', 'fr', 'ru', 'es'].map(async (lang) => {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: engine !== 'firefox' });
      await ctx.addInitScript(([l, k, run]) => {
        localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: l }));
        if (!localStorage.getItem('seeded')) localStorage.setItem(k, JSON.stringify(run));
        localStorage.setItem('seeded', '1');
      }, [lang, KEY, savedRun(30, [4, 9, 20])]);
      const page = await ctx.newPage();
      const fits = async (what) => assert.ok((await page.evaluate(() => Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll('.rushcard, .rushcard *, #rushbar, #rushbar > *')].map((e) => e.getBoundingClientRect().right)))) <= 320.5, `${engine}/${lang}: ${what} is wider than the screen`);
      await page.goto(`${base}/#rush`);
      await page.waitForSelector('.rushstart [data-rush="drop"]');
      await fits('the start screen');
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `survival-${engine}-${lang}-start.png`) });
      await page.tap('.rushmode[data-mode="survival"]'); // three strikes already: the end screen
      await page.waitForSelector('#banner .rushcard.survival .rushbox');
      await fits('the end screen');
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `survival-${engine}-${lang}-end.png`) });
      await ctx.close();
    }),
  );
  console.log(`ok ${engine}/languages`);
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  let failed = 0;
  for (const engine of ENGINES) {
    const browser = await playwright[engine].launch();
    const jobs = PROJECTS.map((p) => [p.name, () => check(browser, engine, p, base).then(() => console.log(`ok ${engine}/${p.name}`))]);
    jobs.push(['languages', () => languages(browser, engine, base)]);
    await Promise.all(jobs.map(([name, job]) => job().catch((e) => {
      failed++;
      console.error(`FAILED ${engine}/${name}\n  ${e.stack}`);
    })));
    await browser.close();
  }
  server.close();
  if (failed) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
