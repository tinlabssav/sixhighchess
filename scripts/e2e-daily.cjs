// Daily puzzle in a real browser: the front-page card in its states, the streak, the solve, "Share result" and its
// text, the daily stats box, and the layout on phone sizes (no jumps while the countdown ticks, 44 px targets).
// Not part of `npm test` (needs a browser). Serves dist/ itself with a small stand-in for /api/daily, so no Worker is
// needed, and the server's day is fixed (2027-01-04, a Monday), whatever the machine's clock says.
//   node build.mjs && npm run test:e2e:daily
//   ENGINES=chromium,webkit   other engines, if installed (default: chromium)
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium').split(',');
const PUZZLE = '15130b1802'; // easy, win in 2: 1c5-d3, +b1, c5-d5# (also used by e2e-layout.cjs)
const DAY = '2027-01-04';
const NOW = Date.parse(`${DAY}T12:00:00Z`);
const NUMBER = 15; // 2026-12-21 is Daily #1
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };

const STATS = {
  day: DAY,
  solvers: 3,
  firstTry: 2,
  top: [
    { entry: 'a1', name: 'Alice', ms: 20000 },
    { entry: 'b2', name: 'Tester', ms: 30000, me: true },
  ],
  me: { firstTry: true, ms: 30000, rank: 2 },
};

function serve(log) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/api/daily') {
      const now = NOW + (Date.now() - started);
      return json(res, 200, { day: DAY, number: NUMBER, id: PUZZLE, now, secondsLeft: Math.ceil((Date.parse(`${DAY}T24:00:00Z`) - now) / 1000) });
    }
    if (p.startsWith('/api/daily/')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        log.push({ path: p, body: JSON.parse(body || '{}') });
        if (p === '/api/daily/result') return json(res, 200, { ok: true, stats: STATS });
        if (p === '/api/daily/stats') return json(res, 200, { stats: STATS });
        return json(res, 200, { ok: true });
      });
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
const started = Date.now();

const SETTINGS = (record) => {
  if (!/^https?:$/.test(location.protocol)) return;
  if (!localStorage.getItem('turrifex.settings.v1')) {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
    if (record) localStorage.setItem('turrifex.daily.v1', JSON.stringify(record));
  }
};

const box = (p, sel) =>
  p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, sel);

/** Buttons inside `sel` (visible ones) lower than 44 px. */
const smallTargets = (p, sel) =>
  p.evaluate((s) => {
    const out = [];
    for (const b of document.querySelectorAll(`${s} button`)) {
      const r = b.getBoundingClientRect();
      if (r.width && r.height && r.height < 43.5) out.push(`${b.dataset.pz || b.id || b.className}: ${r.height}`);
    }
    return out;
  }, sel);

async function solve(page, touch) {
  const press = (sel) => (touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  const sq = (s) => press(`.cell[data-sq="${s}"] rect.sq`);
  // with reduced motion there is no opening animation; otherwise a click skips it (the stopwatch starts after it)
  await page.waitForSelector('.cell[data-sq="c5"]');
  if ((await page.$eval('#board', (b) => b.dataset.intro)) === 'before') await sq('c5');
  await page.waitForFunction(() => document.querySelector('#board').dataset.intro === '');
  await page.waitForTimeout(2200); // a human pace (the server's minimum is 3 s for this puzzle; the stand-in does not check)
  const pick = async (from, n) => {
    await sq(from);
    if (!touch) return page.keyboard.press(String(n));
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
  const h = await page.$$eval('.cell[data-sq="c5"] .disk', (x) => x.length);
  await pick('c5', h);
  await sq('d5');
  await page.waitForSelector('#banner:not([hidden]) .bcard');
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
  ];
  // two earlier days solved: today's solve makes a streak of 3
  const earlier = {
    v: 1,
    days: {
      '2027-01-02': { spentMs: 50000, solved: true, firstTry: true, ms: 50000, shown: false, spoiled: false, sent: true },
      '2027-01-03': { spentMs: 70000, solved: true, firstTry: false, ms: 70000, shown: false, spoiled: true, sent: true },
    },
  };
  for (const project of projects) {
    const tag = `${engine}/${project.name}`;
    const log = base.log;
    log.length = 0;
    const ctx = await browser.newContext({
      viewport: project.viewport,
      hasTouch: project.touch,
      isMobile: project.touch && engine !== 'firefox',
      reducedMotion: 'reduce',
      ...(engine === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
    });
    await ctx.addInitScript(SETTINGS, earlier);
    // the share menu stand-in: records what the page would share (phones), and the clipboard (desktop)
    await ctx.addInitScript(() => {
      window.__shared = [];
      if (matchMedia('(pointer: coarse)').matches) navigator.share = async (d) => void window.__shared.push(d);
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base.url}/`);
    await page.waitForSelector('#dailybox');
    await page.waitForFunction(() => /#15/.test(document.querySelector('#dl-num').textContent));

    // 1. the card before: number, "Not started yet", the streak so far (2), the countdown; no jump while it ticks
    assert.match(await page.textContent('#dl-state'), /Not started yet/, `${tag}: state new`);
    assert.match(await page.textContent('#dl-streak'), /2 days/, `${tag}: streak before`);
    assert.match(await page.textContent('#dl-next'), /\d+:\d\d:\d\d/, `${tag}: countdown`);
    const b1 = await box(page, '#dailybox');
    const t1 = await page.textContent('#dl-next');
    await page.waitForTimeout(2100);
    const b2 = await box(page, '#dailybox');
    assert.notEqual(await page.textContent('#dl-next'), t1, `${tag}: the countdown does not tick`);
    assert.deepEqual(b2, b1, `${tag}: the card moved while the countdown ticked`);
    if (project.touch) {
      assert.ok(b1.h >= 44, `${tag}: card height ${b1.h}`);
      const sw = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(sw <= project.viewport.width, `${tag}: page wider than the screen (${sw})`);
    }

    // 2. open it: Daily label, unlimited attempts (no Skip), the goal hidden; the server hears "open"
    await (project.touch ? page.tap('#dailybox') : page.click('#dailybox'));
    await page.waitForSelector('.pzdaily .dltag');
    assert.match(await page.textContent('.pzdaily .dltag'), /Daily #15/, `${tag}: label`);
    assert.equal(await page.$('#mactions [data-pz="skip"]'), null, `${tag}: Skip in the daily`);
    assert.equal(new URL(page.url()).pathname, '/daily', `${tag}: address`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '.pzdaily'), [], `${tag}: small targets in the daily row`);
    await solve(page, project.touch);
    assert.ok(log.some((x) => x.path === '/api/daily/open' && x.body.day === DAY), `${tag}: no open`);
    await page.waitForFunction(() => document.querySelector('#banner .bcard h2').textContent.includes('#15'));

    // 3. the result: first try, the time (from the board shown to the last move, about 2-5 s here), streak 3
    const card = await page.textContent('#banner .bcard');
    assert.match(card, /Daily #15 solved/, `${tag}: title`);
    const m = card.match(/On the first try, in (\d+):(\d\d)\./);
    assert.ok(m, `${tag}: ${card}`);
    const secs = Number(m[1]) * 60 + Number(m[2]);
    assert.ok(secs >= 2 && secs <= 8, `${tag}: solve time ${secs}`);
    assert.match(card, /Streak: 3 days/, `${tag}: streak after`);
    const sent = log.find((x) => x.path === '/api/daily/result');
    assert.ok(sent && sent.body.firstTry === true && sent.body.moves.length === 3, `${tag}: result sent ${JSON.stringify(sent)}`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '#banner'), [], `${tag}: small targets on the result card`);

    // 4. Share result: phones use the share menu, desktops the clipboard; the text has no moves
    await (project.touch ? page.tap('#banner [data-pz="share"]') : page.click('#banner [data-pz="share"]'));
    await page.waitForTimeout(300);
    let text;
    if (project.touch) {
      const shared = await page.evaluate(() => window.__shared);
      assert.equal(shared.length, 1, `${tag}: share menu`);
      text = shared[0].text;
    } else if (engine === 'chromium') {
      text = await page.evaluate(() => navigator.clipboard.readText());
      assert.match(await page.textContent('#notice'), /Result copied/, `${tag}: notice`);
    }
    if (text) {
      const want = `Turrifex Daily #15: solved on the first try in ${m[1]}:${m[2]}, streak 3\n${base.url}/daily`;
      assert.equal(text, want, `${tag}: share text`);
      assert.ok(!/c5|d3|d5|b1/.test(text), `${tag}: a move in the share text`);
    }

    // 5. the stats box under the board, after the solve: solvers, first-try solvers, fastest, my place
    await page.waitForFunction(() => /3 players solved/.test(document.querySelector('#dlstats').textContent));
    const stats = await page.textContent('#dlstats');
    assert.match(stats, /2 on the first try/, `${tag}: first-try count`);
    assert.match(stats, /Alice/, `${tag}: fastest`);
    assert.match(stats, /place among the first-try solvers: 2/, `${tag}: rank`);

    // 6. the result bar (View board) keeps Share result; back home the card says solved on the first try, streak 3
    await (project.touch ? page.tap('#banner [data-pz="view"]') : page.click('#banner [data-pz="view"]'));
    assert.ok(await page.isVisible('#resultbar [data-pz="share"]'), `${tag}: share in the result bar`);
    if (project.touch) assert.deepEqual(await smallTargets(page, '#resultbar'), [], `${tag}: small targets in the result bar`);
    await page.goto(`${base.url}/`);
    await page.waitForFunction(() => /first try/.test(document.querySelector('#dl-state').textContent));
    assert.match(await page.textContent('#dl-streak'), /3 days/, `${tag}: streak on the card`);
    assert.ok(await page.$('#dailybox.done'), `${tag}: done mark`);
    const b3 = await box(page, '#dailybox');
    assert.equal(b3.h, b1.h, `${tag}: the card changed height when solved (${b1.h} -> ${b3.h})`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `daily-${engine}-${project.name}.png`) });

    assert.deepEqual(errors, [], `${tag}: page errors`);
    console.log(`ok ${tag}`);
    await ctx.close();
  }
  await browser.close();
}

(async () => {
  const log = [];
  const server = await serve(log);
  const base = { url: `http://127.0.0.1:${server.address().port}`, log };
  try {
    for (const engine of ENGINES) await run(engine, base);
  } finally {
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
