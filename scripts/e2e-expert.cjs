// The Expert puzzle band in a real browser (PUZZLES.md, "Expert puzzles"): a puzzle with several saving moves is played on
// the page. At each step only the saving move is accepted and the stored reply follows; a wrong move at a later step shows
// the opponent's answer and "Try this move again" goes back to that step; the status line counts the right moves and never
// says how many are needed; the board does not move; the solve is sent to the server; the band has its own count; its
// name fits in six languages. Not part of `npm test` (needs a browser). Serves dist/ itself.
//   node build.mjs && npm run test:e2e:expert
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
const EXPERT = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', 'classic.json'), 'utf8')).puzzles.filter((p) => p.band === 'expert').sort((a, b) => a.rank - b.rank);
const LANGS = ['en', 'hu', 'de', 'fr', 'ru', 'es'];
const sent = []; // the bodies of the results the pages sent

function serve() {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/api/')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (p.endsWith('/result')) sent.push({ path: p, body: JSON.parse(body) });
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":"NOT_FOUND"}');
      });
      return;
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

/** A legal move that is not `right` in the position after `plies` plies of p's line. */
async function wrongMove(p, plies) {
  const { puzzleState } = await import('../src/puzzles.js');
  const { legalMoves, applyMove, formatMove } = await import('../src/engine.js');
  let s = puzzleState(p);
  for (const m of p.line.slice(0, plies)) s = applyMove(s, m);
  const all = legalMoves(s).map((m) => formatMove(s, m)).filter((m) => m !== p.line[plies] && !m.includes('#'));
  return all.find((m) => m[0] === '+') || all[0];
}

/** The tower heights {square: disks} after `plies` plies of p's line. */
async function heights(p, plies) {
  const { puzzleState } = await import('../src/puzzles.js');
  const { applyMove, squareName } = await import('../src/engine.js');
  let s = puzzleState(p);
  for (const m of p.line.slice(0, plies)) s = applyMove(s, m);
  return Object.fromEntries(s.cells.map((t, i) => [squareName(i, s.config.size), t.length]).filter(([, n]) => n));
}

async function run(engine, base) {
  let browser;
  try {
    browser = await playwright[engine].launch();
  } catch (e) {
    console.log(`skip ${engine}: ${e.message.split('\n')[0]}`);
    return;
  }
  const project = async ({ name, viewport, touch }, index) => {
    const tag = `${engine}/${name}`;
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch && engine !== 'firefox', deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const press = (sel) => (touch ? page.tap(sel) : page.click(sel));
    const shot = (what) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `expert-${engine}-${name}-${what}.png`) });
    /** Plays a move: the tower, the number of disks (a key, or the buttons on phones), the target. */
    const move = async (notation) => {
      const sq = (s) => (touch ? page.tap(`.cell[data-sq="${s}"] rect.sq`, { force: true }) : page.click(`.cell[data-sq="${s}"] rect.sq`, { force: true }));
      if (notation[0] === '+') return sq(notation.slice(1));
      const [, count, from, to] = /^(\d?)([a-f]\d)-([a-f]\d)$/.exec(notation);
      const n = count ? Number(count) : await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length);
      await sq(from);
      if (!touch) await page.keyboard.press(String(n));
      for (let i = 0; touch && i < 6; i++) {
        const c = Number(await text('#step-count b'));
        if (c === n) break;
        await press(c > n ? '#step-down' : '#step-up');
      }
      await sq(to);
    };
    const text = (sel) => page.$eval(sel, (e) => e.textContent);
    const boardBox = () => page.$eval('#board', (b) => { const r = b.getBoundingClientRect(); return [r.x, r.y + window.scrollY, r.width, r.height].map(Math.round); });
    const board = () => page.$$eval('.cell', (cs) => cs.map((c) => `${c.dataset.sq}${c.querySelectorAll('.disk').length}`).join(' '));
    const p = EXPERT[Math.floor((index * EXPERT.length) / 5)]; // another one on each screen, from the shortest to longer ones
    const steps = (p.line.length + 1) / 2;

    await page.addInitScript((s) => {
      if (!localStorage.getItem('turrifex.settings.v1')) localStorage.setItem('turrifex.settings.v1', s);
    }, settings('en'));
    // 1. the band is after Hard and has its own count
    await page.goto(`${base}/#puzzles`);
    await page.waitForSelector('.pzbands');
    assert.deepEqual(await page.$$eval('input[name="pzband"]', (x) => x.map((e) => e.value)), ['beginner', 'easy', 'medium', 'hard', 'expert'], tag);
    await press('.pzbands label:has(input[value="expert"])');
    await page.waitForFunction(() => document.querySelector('input[name="pzband"]:checked').value === 'expert');
    await page.waitForFunction((n) => document.querySelector('.pzprog').textContent.includes(String(n)), EXPERT.length);
    await shot('band');

    // 2. every step: a wrong move, its answer, back to the same step, the right move, the stored reply
    await page.goto(`${base}/?p=1#puzzle/${p.id}`);
    await page.waitForFunction(() => document.querySelector('#board') && document.querySelector('#board').dataset.intro === '');
    await page.waitForTimeout(1500);
    const box = await boardBox();
    for (let i = 0; i < steps; i++) {
      const before = await board();
      await move(await wrongMove(p, 2 * i));
      await page.waitForSelector('.pzrefuted', { timeout: 8000 });
      assert.equal(await text('.pzrefuted'), 'That move has a good answer.', `${tag}: step ${i + 1}`);
      assert.notEqual(await board(), before);
      if (i === 1) await shot('refuted');
      await press(`[data-pz="${i ? 'retrymove' : 'again'}"]`);
      await page.waitForFunction(() => !document.querySelector('.pzrefuted'));
      assert.equal(await board(), before, `${tag}: back at step ${i + 1}`);
      await move(p.line[2 * i]);
      if (i === steps - 1) break;
      await page.waitForFunction((n) => { const e = document.querySelector('.pzcount'); return e && e.textContent.match(/\d+/)[0] === String(n); }, i + 1, { timeout: 5000 });
      const line = await text('.pzline');
      assert.deepEqual(line.match(/\d+/g), [String(i + 1)], `${tag}: the status line has only the right moves so far ("${line}")`);
      if (i === 0) await shot('step');
      await page.waitForTimeout(1100); // the reply: then the board is the stored position, however slow the machine
      const want = await heights(p, 2 * i + 2);
      await page.waitForFunction((w) => [...document.querySelectorAll('.cell')].every((c) => c.querySelectorAll('.disk').length === (w[c.dataset.sq] || 0)), want);
      await page.waitForTimeout(400);
      assert.deepEqual(await boardBox(), box, `${tag}: the board moved`);
    }
    await page.waitForFunction(() => /Solved/.test(document.querySelector('#status').textContent));
    await page.waitForTimeout(600);
    await shot('solved');
    const mine = () => sent.find((x) => x.path.includes(p.id) && x.body.name === 'Tester' && x.body.outcome === 'solved');
    for (let k = 0; k < 20 && !mine(); k++) await page.waitForTimeout(100);
    assert.ok(mine(), `${tag}: the solve was sent`);
    assert.deepEqual(mine().body.moves, p.line, `${tag}: with the whole line`);

    // 3. the band buttons in every language: one row, no name cut off, the page never wider than the screen
    for (const lang of LANGS) {
      await page.evaluate((s) => localStorage.setItem('turrifex.settings.v1', s), settings(lang));
      await page.goto(`${base}/?l=${lang}#puzzles`);
      await page.waitForSelector('.pzbands');
      const ls = await page.$$eval('.pzbands label', (x) => x.map((l) => { const r = l.getBoundingClientRect(); const sp = l.querySelector('span'); return { l: r.left, r: r.right, t: Math.round(r.top), clip: sp.scrollWidth > sp.clientWidth + 1 }; }));
      assert.ok(ls.length === 5 && ls.every((s) => s.l >= 0 && s.r <= viewport.width + 0.5 && !s.clip) && new Set(ls.map((s) => s.t)).size === 1, `${tag}/${lang}: ${JSON.stringify(ls)}`);
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= viewport.width, `${tag}/${lang}: page wider than the screen`);
      if (lang !== 'en') await shot(lang);
    }
    assert.deepEqual(errors, [], `${tag}: page errors`);
    console.log(`ok ${tag} (${p.id}, ${steps} saving moves)`);
    await ctx.close();
  };
  const projects = [
    { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
    { name: 'phone-320', viewport: { width: 320, height: 568 }, touch: true },
    { name: 'phone-360', viewport: { width: 360, height: 740 }, touch: true },
    { name: 'phone-393', viewport: { width: 393, height: 851 }, touch: true },
    { name: 'phone-landscape', viewport: { width: 740, height: 360 }, touch: true },
  ];
  await Promise.all(projects.map(project));
  await browser.close();
}

(async () => {
  assert.ok(EXPERT.length, 'no Expert puzzles in puzzles/classic.json');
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
