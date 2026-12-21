// The Beginner puzzle band in a real browser (PUZZLES.md, "Beginner puzzles"): a first visit opens the Puzzles screen
// in Beginner, the band selector (Beginner, Easy, Medium, Hard) fits phone screens in all six languages and switching
// bands does not move the board, a Beginner puzzle is solved with another King than the stored one, a wrong move says
// "That move does not build a King.", there is no Hint, Show solution says there may be other wins, a Beginner solve
// sends nothing to the server (while an Easy solve does), and after 10 Beginner solves the screen opens in Easy; a band
// the player chose is kept. Not part of `npm test` (needs a browser). Serves dist/ itself and records /api requests.
//   node build.mjs && npm run test:e2e:beginner
//   ENGINES=chromium,webkit   other engines, if installed (default: chromium)
//   SHOTS=<folder>            also save screenshots there
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium').split(',');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };
const readPuzzles = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', f), 'utf8')).puzzles;
const BEGINNER = readPuzzles('beginner.json').sort((a, b) => a.rank - b.rank);
const PUZZLES = Object.fromEntries(readPuzzles('classic.json').concat(BEGINNER).map((p) => [p.id, p]));
const LANGS = ['en', 'hu', 'de', 'fr', 'ru', 'es'];
const api = []; // every /api request the pages made: {method, path}

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/api/')) {
      api.push({ method: req.method, path: p });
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

const settings = (language) => JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language });

/** Moves of a puzzle position, worked out with the game's own engine: King-making whole-tower moves and a wrong move. */
async function movesFor(p) {
  const { puzzleState } = await import('../src/puzzles.js');
  const { legalMoves, formatMove, squareIndex } = await import('../src/engine.js');
  const { warmupIsWin } = await import('../src/warmup.js');
  const s = puzzleState(p);
  const whole = (m) => m.type === 'move' && m.count === s.cells[squareIndex(m.from, s.config.size)].length;
  const all = legalMoves(s);
  const kings = all.filter((m) => warmupIsWin(s, m) && whole(m)).map((m) => formatMove(s, m).replace('#', ''));
  const wrong = all.find((m) => m.type === 'place') || all.find((m) => whole(m) && !warmupIsWin(s, m));
  return { kings, wrong: formatMove(s, wrong).replace('#', '') };
}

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
  for (const project of projects) {
    const tag = `${engine}/${project.name}`;
    const ctx = await browser.newContext({ viewport: project.viewport, hasTouch: project.touch, isMobile: project.touch && engine !== 'firefox' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const press = (sel) => (project.touch ? page.tap(sel) : page.click(sel));
    const sq = (s) => (project.touch ? page.tap(`.cell[data-sq="${s}"] rect.sq`, { force: true }) : page.click(`.cell[data-sq="${s}"] rect.sq`, { force: true }));
    const shot = (name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `beginner-${engine}-${project.name}-${name}.png`) });
    const current = () => page.evaluate(() => (/^#puzzle\/([0-9a-f]{10})$/.exec(location.hash) || [])[1]);
    const band = () => page.$eval('input[name="pzband"]:checked', (e) => e.value);
    /** Waits until the puzzle takes moves (after the opening animation). */
    const ready = async () => {
      await page.waitForFunction(() => document.querySelector('#board') && document.querySelector('#board').dataset.intro === '', null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(150);
    };
    /** A whole-tower move or a placement: the tower (on desktop its top disk, which takes the whole tower here), then the target. */
    const move = async (notation) => {
      if (notation[0] === '+') return sq(notation.slice(1));
      const [, , from, to] = /^(\d?)([a-f]\d)-([a-f]\d)$/.exec(notation);
      if (project.touch) await sq(from);
      else {
        const h = await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length);
        await page.click(`.cell[data-sq="${from}"] .disk[data-level="${h - 1}"]`, { force: true });
      }
      await sq(to);
    };
    const pickBand = (b) => press(`.pzbands label:has(input[value="${b}"])`);
    const boardBox = () => page.$eval('#board', (b) => { const r = b.getBoundingClientRect(); return [r.x, r.y + window.scrollY, r.width, r.height].map(Math.round); });

    // 1. a first visit: the Puzzles screen opens in Beginner, with its own progress and "No points"
    await page.addInitScript((s) => {
      if (!localStorage.getItem('turrifex.settings.v1')) localStorage.setItem('turrifex.settings.v1', s);
    }, settings('en'));
    await page.goto(`${base}/#puzzles`);
    await page.waitForSelector('.pzbands');
    assert.equal(await band(), 'beginner', `${tag}: a first visit is not in Beginner`);
    assert.deepEqual(await page.$$eval('input[name="pzband"]', (x) => x.map((e) => e.value)), ['beginner', 'easy', 'medium', 'hard'], `${tag}: band order`);
    const prog = await page.textContent('.pzprog');
    assert.match(prog, new RegExp(`0 of ${BEGINNER.length} solved`), `${tag}: Beginner progress`);
    assert.match(prog, /No points/, `${tag}: Beginner says it has no points`);
    const first = await current();
    assert.equal(first, BEGINNER[0].id, `${tag}: the most obvious puzzle first`);
    await ready();
    assert.match(await page.textContent('#status'), /any King counts/, `${tag}: the goal is shown at once`);
    assert.equal(await page.$('#mactions [data-pz="hint"]'), null, `${tag}: a Hint button in Beginner`);
    await shot('first');

    // 2. the band selector: fits the screen, no sideways scroll, and switching bands does not move the board
    const sel = await page.$$eval('.pzbands label', (x) => x.map((l) => { const r = l.getBoundingClientRect(); return { l: r.left, r: r.right, t: Math.round(r.top), h: r.height }; }));
    for (const s of sel) assert.ok(s.l >= 0 && s.r <= project.viewport.width + 0.5, `${tag}: a band button is off the screen (${s.l}..${s.r})`);
    assert.equal(new Set(sel.map((s) => s.t)).size, 1, `${tag}: the band buttons wrap onto two rows`);
    const b0 = await boardBox();
    await pickBand('easy');
    await page.waitForFunction(() => document.querySelector('input[name="pzband"]:checked').value === 'easy');
    await ready();
    assert.deepEqual(await boardBox(), b0, `${tag}: the board moved when the band changed`);
    await pickBand('beginner');
    await page.waitForFunction(() => document.querySelector('input[name="pzband"]:checked').value === 'beginner');
    await ready();
    assert.deepEqual(await boardBox(), b0, `${tag}: the board moved when the band changed back`);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= project.viewport.width, `${tag}: page wider than the screen (${sw})`);

    // 3. solve with a King-making move (another one than the stored move when there is one): no request to the server
    api.length = 0;
    const id1 = await current();
    const p1 = PUZZLES[id1];
    assert.equal(p1.band, 'beginner', `${tag}: not a Beginner puzzle`);
    const m1 = await movesFor(p1);
    const other = m1.kings.find((k) => k !== p1.line[0].replace('#', '')) || m1.kings[0];
    await move(other);
    await page.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 3000 });
    assert.match(await page.textContent('#banner'), /Solved/, `${tag}: solved with ${other}`);
    await page.waitForTimeout(400);
    assert.deepEqual(api, [], `${tag}: a Beginner puzzle sent ${JSON.stringify(api)}`);
    const stored = JSON.parse(await page.evaluate(() => localStorage.getItem('turrifex.puzzles.v1')));
    assert.equal(stored.solved[id1], true, `${tag}: the solve is kept in the browser`);
    await shot('solved');

    // 4. the next one: a wrong move gets the Beginner message; Show solution says there may be other wins
    await press('#banner [data-pz="next"]');
    await page.waitForFunction((old) => location.hash !== `#puzzle/${old}`, id1);
    await ready();
    const p2 = PUZZLES[await current()];
    await move((await movesFor(p2)).wrong);
    await page.waitForFunction(() => /does not build a King|ends the game/.test(document.querySelector('#status').textContent), null, { timeout: 5000 });
    await shot('wrong');
    await press('#mactions [data-pz="solution"]');
    await page.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 3000 });
    assert.match(await page.textContent('#banner'), /there may be others/, `${tag}: Show solution text`);
    assert.deepEqual(api, [], `${tag}: Show solution on a Beginner puzzle sent ${JSON.stringify(api)}`);

    // 5. after 10 Beginner solves (and no band chosen) the screen opens in Easy; an Easy solve is sent (the control)
    const ten = Object.fromEntries(BEGINNER.slice(0, 10).map((p) => [p.id, true]));
    await page.evaluate((solved) => localStorage.setItem('turrifex.puzzles.v1', JSON.stringify({ solved, attempts: {}, hints: {}, band: 'beginner', chosen: false, bad: {}, token: null, sent: {} })), ten);
    await page.goto(`${base}/?r=1#puzzles`);
    await page.waitForSelector('.pzbands');
    assert.equal(await band(), 'easy', `${tag}: not in Easy after 10 Beginner solves`);
    assert.doesNotMatch(await page.textContent('.pzprog'), /No points/, `${tag}: "No points" in Easy`);
    await ready();
    const pe = PUZZLES[await current()];
    const m = /^([a-f]\d)-([a-f]\d)#?$/.exec(pe.line[0]); // the first Easy puzzle: a whole tower, King in one
    assert.ok(pe.band === 'easy' && pe.n === 1 && m, `${tag}: the first Easy puzzle changed (${pe.id})`);
    {
      api.length = 0;
      {
        // a normal puzzle: the square, then (desktop) the number of disks, as in a game
        const n = await page.$$eval(`.cell[data-sq="${m[1]}"] .disk`, (x) => x.length);
        await sq(m[1]);
        if (!project.touch) await page.keyboard.press(String(n));
        await sq(m[2]);
        await page.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 5000 });
        await page.waitForTimeout(400);
        assert.ok(api.some((r) => r.path === `/api/puzzles/${pe.id}/result`), `${tag}: an Easy solve was not sent (${JSON.stringify(api)})`);
      }
    }

    // 6. a band the player chooses is kept, also back in Beginner after 10 solves
    if (await page.$('#banner:not([hidden]) [data-pz="view"]')) await press('#banner [data-pz="view"]'); // the result card covers the panel on phones
    await pickBand('medium');
    await page.waitForFunction(() => document.querySelector('input[name="pzband"]:checked').value === 'medium');
    await page.goto(`${base}/?r=2#puzzles`);
    await page.waitForSelector('.pzbands');
    assert.equal(await band(), 'medium', `${tag}: the chosen band was not kept`);
    await pickBand('beginner');
    await page.waitForFunction(() => document.querySelector('input[name="pzband"]:checked').value === 'beginner');
    await page.goto(`${base}/?r=3#puzzles`);
    await page.waitForSelector('.pzbands');
    assert.equal(await band(), 'beginner', `${tag}: Beginner chosen after 10 solves was not kept`);

    // 7. phones: the band selector in every language fits on one row and the page never scrolls sideways
    if (project.touch) {
      for (const lang of LANGS) {
        await page.evaluate((s) => localStorage.setItem('turrifex.settings.v1', s), settings(lang));
        await page.goto(`${base}/?l=${lang}#puzzles`);
        await page.waitForSelector('.pzbands');
        const ls = await page.$$eval('.pzbands label', (x) => x.map((l) => { const r = l.getBoundingClientRect(); const sp = l.querySelector('span'); return { l: r.left, r: r.right, t: Math.round(r.top), clip: sp.scrollWidth > sp.clientWidth + 1 }; }));
        for (const s of ls) assert.ok(s.l >= 0 && s.r <= project.viewport.width + 0.5, `${tag}/${lang}: a band button is off the screen`);
        assert.equal(new Set(ls.map((s) => s.t)).size, 1, `${tag}/${lang}: the band buttons wrap`);
        assert.ok(!ls.some((s) => s.clip), `${tag}/${lang}: a band name is cut off`);
        const w = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(w <= project.viewport.width, `${tag}/${lang}: page wider than the screen (${w})`);
        if (lang === 'hu') assert.match(await page.textContent('.pzbands'), /Kezdő/, `${tag}: Hungarian band name`);
      }
      await shot('ru');
    }
    assert.deepEqual(errors, [], `${tag}: page errors`);
    console.log(`ok ${tag}`);
    await ctx.close();
  }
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
