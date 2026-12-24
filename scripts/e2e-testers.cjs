// The testers' requests of December 2026 (fourth batch), in a real browser: the solved daily puzzle opens solved, own
// arrows and circles on every board, choosing the disks of a tower by touch, and Play on from here against the computer.
// Not part of `npm test` (needs browsers). Serves dist/ itself with a small stand-in for /api/daily: no Worker needed.
//   node build.mjs && npm run test:e2e:testers
//   ENGINES=chromium,webkit   some engines (default: all three; a missing one is skipped and said so)
//   ONLINE=http://localhost:8787   also the online check, against a running local server (npm run dev:e2e)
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

// 2. Own arrows and circles on every board but Puzzle Rush: with the mouse and with the pencil, removed by the same again,
//    by Clear drawings, by a click or tap, and by a move; per position in the analysis; nothing moves and nothing is sent.
const GAME = ['Turrifex game record', 'Format: 1', 'Mode: Classic', 'Win points: 6', 'Board: 5x5', 'First move: Red', 'Repetition draw: yes', 'Time control: none',
  'Red: -', 'White: -', 'Result: Unfinished', 'Reason: -', 'Date: -', '', '1. +e3 +a2', '2. +d2 +c5', '3. +c2 +d3', '4. e3-d3 1d3-d2', '5. d2-d3 +d2', '6. c2-d2 1d2-d3', '7. +e3 +d5', '8. +e4'].join('\n');
async function loadGame(page) {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => document.querySelector('[data-home="local"]').click());
  await page.evaluate(() => document.getElementById('btn-loadgame').click());
  await page.fill('#loadText', GAME);
  await page.evaluate(() => document.getElementById('btn-load').click());
  await page.waitForSelector('.app.analysis');
  await page.evaluate(() => document.getElementById('nav-last').click());
  await page.evaluate(() => (document.getElementById('notice').textContent = '')); // "Game loaded." floats over a phone's screen
}
const startLocal = async (page, press) => {
  await page.goto(`${BASE}/`);
  await press(page, '[data-home="local"]');
  await press(page, '#btn-start');
};
const drawn = (page) =>
  page.evaluate(() => [...document.querySelectorAll('#andraw .uarrow, #andraw .ucircle')].map((e) => (e.dataset.move || e.dataset.sq) + (e.classList.contains('c2') ? '*' : '')).sort().join(' '));
const centre = async (page, sq) => {
  const [x, y, w, h] = await box(page, `.cell[data-sq="${sq}"] rect.sq`);
  return [x + w / 2, y + h / 2];
};
/** A drawing gesture: the right mouse button; on a touch screen the finger, with the pencil on. */
async function draw(page, phone, from, to = from, shift = false) {
  const [a, b] = [await centre(page, from), await centre(page, to)];
  if (!phone) {
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(...a);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(...b, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    if (shift) await page.keyboard.up('Shift');
  } else if (from === to) await page.touchscreen.tap(...a);
  else {
    // Playwright has no touch drag in every engine: the pointer events a finger makes
    await page.evaluate(([p, q]) => {
      const send = (type, [x, y]) => document.elementFromPoint(x, y).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7, pointerType: 'touch', button: 0, isPrimary: true }));
      send('pointerdown', p);
      send('pointerup', q);
    }, [a, b]);
  }
}
checks.draw = async ({ open, press, square, phone, engine }) => {
  const pencil = async (page, on) => {
    if (phone && (await page.getAttribute('#btn-anpen', 'aria-pressed')) !== String(on)) await press(page, '#btn-anpen');
  };
  const frame = ['.boardwrap', '#btn-anpen', '#btn-anclear', '#mactions'];
  const both = async (page) => {
    await pencil(page, true);
    await draw(page, phone, 'a5', 'c4');
    await draw(page, phone, 'e1');
    await pencil(page, false);
    assert.equal(await drawn(page), 'a5>c4 e1');
  };
  // a local game
  const page = await open();
  await startLocal(page, press);
  const same = await still(page, frame);
  assert.ok(await page.isDisabled('#btn-anclear'));
  await both(page);
  await same('drawings appeared');
  assert.deepEqual(await moves(page), [], 'drawing never moves');
  // the browser menu: off on the board, on elsewhere
  const menu = (sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), sel);
  assert.equal(await menu('.cell[data-sq="c3"] rect.sq'), false);
  assert.equal(await menu('#side-top'), true);
  // the same again removes it
  await pencil(page, true);
  if (phone) {
    assert.match(await text(page, '#hint'), /^Drawing:/);
    for (const b of ['#btn-anpen', '#btn-anclear']) {
      const [, , w, h] = await box(page, b);
      assert.ok(w >= 44 && h >= 44, `${b} ${w}x${h}`);
    }
  }
  await draw(page, phone, 'a5', 'c4');
  assert.equal(await drawn(page), 'e1');
  await pencil(page, false);
  if (!phone && engine !== 'firefox') {
    // Shift: the second colour (Firefox keeps Shift + right click for its own menu; Alt works there)
    await draw(page, phone, 'b2', 'b4', true);
    assert.equal(await drawn(page), 'b2>b4* e1');
  }
  await press(page, '#btn-anclear');
  assert.equal(await drawn(page), '', 'Clear drawings');
  await same('drawings cleared');
  // a click or tap on the board clears them; on an empty square it places no disk, the next one does
  await both(page);
  await square(page, 'c3');
  assert.equal(await drawn(page), '', 'click clears');
  assert.deepEqual(await moves(page), [], 'the clearing click placed a disk');
  await square(page, 'c3');
  assert.deepEqual(await moves(page), ['+c3']);
  // on a tower it clears and selects; a move clears
  await square(page, 'c4');
  await both(page);
  await square(page, 'c3');
  assert.equal(await drawn(page), '');
  assert.equal(await count(page, '.disk.sel'), 1, 'the click also selected the tower');
  await pencil(page, true); // also puts the tower down
  await draw(page, phone, 'a1', 'a3');
  await pencil(page, false);
  await page.keyboard.press('u'); // a take-back changes the position too
  assert.equal(await drawn(page), '', 'a take-back clears');
  // against the computer: its move clears them (Red moves first; the person plays White)
  const bot = await open();
  await bot.goto(`${BASE}/`);
  await press(bot, '[data-home="computer"]');
  await bot.evaluate(() => [...document.querySelectorAll('input[name="color"][value="r"], input[name="botLevel"][value="beginner"]')].forEach((e) => e.click()));
  await press(bot, '#btn-start');
  await square(bot, 'c3');
  // while the computer thinks: drawn and read back in one step, so its answer cannot come in between
  const thinking = await bot.evaluate(() => {
    const send = (type, sq) => {
      const r = document.querySelector(`.cell[data-sq="${sq}"] rect.sq`).getBoundingClientRect();
      const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
      document.elementFromPoint(x, y).dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 9, pointerType: 'mouse', button: 2 }));
    };
    send('pointerdown', 'a5');
    send('pointerup', 'c4');
    return [document.querySelectorAll('#moves .mv').length, document.querySelectorAll('#andraw .uarrow').length];
  });
  assert.deepEqual(thinking, [1, 1], 'an arrow while the computer thinks');
  await bot.waitForFunction(() => document.querySelectorAll('#moves .mv').length === 2);
  assert.equal(await drawn(bot), '', "the computer's move clears");
  await both(bot);
  assert.equal(await count(bot, '#moves .mv'), 2);
  // a puzzle (the daily): drawing sends nothing; the opponent's reply clears
  const pz = await open();
  await pz.goto(`${BASE}/daily`);
  await pz.waitForSelector('.app.puzzle');
  await pz.waitForTimeout(300);
  const requests = [];
  pz.on('request', (r) => requests.push(r.url()));
  const samePz = await still(pz, frame);
  await both(pz);
  await samePz('drawings on a puzzle');
  await pz.waitForTimeout(200);
  assert.deepEqual(requests, [], 'a request while drawing');
  assert.ok(!(await pz.evaluate(() => JSON.stringify({ ...localStorage }))).includes('a5>c4'), 'drawings stored');
  // the analysis: per position, with the engine's arrows; a click clears those shown only
  const an = await open();
  await loadGame(an);
  const sameAn = await still(an, ['.boardwrap', '#nav-prev', '#nav-next', '#btn-anpen']);
  await both(an);
  await press(an, '#nav-prev');
  assert.equal(await drawn(an), '');
  await pencil(an, true);
  await draw(an, phone, 'b1');
  await pencil(an, false);
  await press(an, '#nav-next');
  assert.equal(await drawn(an), 'a5>c4 e1', 'kept with its position');
  await square(an, 'a4');
  assert.equal(await drawn(an), '');
  await press(an, '#nav-prev');
  assert.equal(await drawn(an), 'b1', 'the other position keeps its own');
  await sameAn('drawings in the analysis');
  // Puzzle Rush and the front page: untouched
  const rush = await open();
  await rush.goto(`${BASE}/#rush/3min`);
  await rush.waitForSelector('.app.rush');
  assert.ok(await rush.$eval('#drawtools', (e) => e.hidden), 'no pencil in Puzzle Rush');
  await rush.waitForFunction(() => document.querySelector('#rushcover').hidden, null, { timeout: 9000 });
  if (!phone) await draw(rush, phone, 'a5', 'c4');
  assert.equal(await drawn(rush), '');
  return 'local, computer, puzzle, analysis; toggle, clear, click, move; nothing moves or is sent; not in Rush';
};

// 2b. Online (needs ONLINE): drawings of the players and of a spectator stay on their own board, in no message; the
//     opponent's move clears them; no way to the analysis board or Play on from here while the game is live.
if (process.env.ONLINE) {
  checks.online = async ({ open, press, square, phone }) => {
    const frames = [];
    const people = [];
    for (let i = 0; i < 3; i++) {
      const page = await open();
      page.on('websocket', (ws) => ws.on('framesent', (f) => frames.push(String(f.payload))));
      people.push(page);
    }
    const [A, B, C] = people;
    await A.goto(`${process.env.ONLINE}/`);
    await press(A, '[data-home="classic"]');
    await A.evaluate(() => document.querySelectorAll('input[name="color"][value="r"], input[name="who"][value="link"]').forEach((e) => e.click()));
    await press(A, '#btn-start');
    await A.waitForURL(/\/g\//);
    for (const p of [B, C]) {
      await p.goto(A.url());
      await p.waitForFunction(() => /You (play White|are watching)/.test(document.querySelector('#netbar').textContent));
    }
    await A.waitForSelector('#banner', { state: 'hidden' });
    const pencil = async (page, on) => phone && (await page.getAttribute('#btn-anpen', 'aria-pressed')) !== String(on) && press(page, '#btn-anpen');
    await A.waitForTimeout(300);
    const before = frames.filter((f) => !/ping/.test(f)).length;
    for (const p of people) {
      await pencil(p, true);
      await draw(p, phone, 'a5', 'c4');
      await draw(p, phone, 'e1');
      await pencil(p, false);
      assert.equal(await drawn(p), 'a5>c4 e1');
      if (p === A) await press(p, '#btn-anclear');
    }
    await A.waitForTimeout(400);
    assert.equal(await drawn(A), '', "the others' drawings are not on my board");
    assert.equal(frames.filter((f) => !/ping/.test(f)).length, before, `a message was sent while drawing: ${frames}`);
    await square(A, 'c3');
    for (const p of [B, C]) {
      await p.waitForFunction(() => document.querySelectorAll('#moves .mv').length === 1);
      assert.equal(await drawn(p), '', 'a move clears');
      assert.equal(await count(p, '#btn-analyze, #bn-analyze, #btn-playon'), 0);
    }
    assert.ok(frames.some((f) => /\+?c3/.test(f)), 'the recorder sees the messages');
    assert.ok(!frames.some((f) => /arrow|circle|draw|a5/i.test(f)), 'a message mentions the drawings');
    return 'players and spectator: own board only, nothing sent, a move clears';
  };
}

// 3. Choosing how many disks move. Touch: the first tap takes the whole tower, every further tap goes 1, 2, ... whole, 1;
//    the number shows on the square and in the stepper. Mouse: a disk takes itself and those above, the same again puts down.
checks.select = async ({ open, press, square, phone }) => {
  const page = await open();
  await loadGame(page);
  const [sq, h] = await page.evaluate(() => {
    const t = [...document.querySelectorAll('.cell.tower.actionable')].map((c) => [c.dataset.sq, Number(c.querySelector('.badge').dataset.h)]);
    return t.sort((a, b) => b[1] - a[1])[0];
  });
  assert.ok(h >= 3, `a tower of 3 or more: ${sq} ${h}`);
  const before = await moves(page);
  const shown = () =>
    page.evaluate(() => {
      const pill = document.querySelector('.selcount text');
      const n = document.querySelector('#step-count b');
      return { n: document.getElementById('stepbar').hidden ? null : n.textContent, pill: pill ? pill.textContent : null, rings: document.querySelectorAll('.selring').length };
    });
  const nothing = { n: null, pill: null, rings: 0 };
  const same = await still(page, ['.boardwrap']);
  if (phone) {
    const want = [h];
    for (let n = 1; n <= h; n++) want.push(n);
    want.push(1);
    for (const n of want) {
      await square(page, sq);
      assert.deepEqual(await shown(), { n: String(n), pill: `${n} / ${h}`, rings: 1 }, `tap ${n}`);
      assert.match(await text(page, '#hint'), /Tap this tower again/);
      assert.ok(await inView(page, '#stepbar'));
    }
    await same('tower in hand');
    // a tap on a disk counts like a tap anywhere else on the tower
    const at = await page.evaluate((s) => {
      const b = document.querySelector(`.cell[data-sq="${s}"] .disk`).getBoundingClientRect();
      return [b.x + b.width / 2, b.bottom - 3];
    }, sq);
    await page.touchscreen.tap(...at);
    assert.equal((await shown()).n, '2');
    // the stepper and the taps agree
    await press(page, '#step-down');
    assert.equal((await shown()).pill, `1 / ${h}`);
    await press(page, '#step-up');
    assert.equal((await shown()).pill, `2 / ${h}`);
    await press(page, '#step-cancel');
    assert.deepEqual(await shown(), nothing, 'Put down');
    assert.deepEqual(await moves(page), before, 'choosing never moves');
    // the move takes the number shown
    await square(page, sq);
    let target = null;
    let n = 0;
    while (!target && n < h) {
      await square(page, sq);
      n += 1;
      target = await page.evaluate(() => {
        const t = document.querySelector('.tgt');
        return t ? t.closest('.cell').dataset.sq : null;
      });
    }
    assert.ok(target, 'a destination');
    await square(page, target);
    await page.waitForFunction((m) => [...document.querySelectorAll('#moves .mv')].some((e) => e.textContent.includes(m)), `${n === h ? '' : n}${sq}-${target}`);
  } else {
    const disk = (level) =>
      page.evaluate(([s, l]) => document.querySelector(`.cell[data-sq="${s}"] .disk[data-level="${l}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true })), [sq, level]);
    const number = () => page.evaluate(() => document.querySelector('#step-count b').textContent);
    await square(page, sq);
    assert.equal(await number(), String(h), 'the square takes the whole tower');
    await disk(h - 1);
    assert.equal(await number(), '1', 'the top disk');
    await disk(h - 2);
    assert.equal(await number(), '2', 'the second disk');
    assert.equal((await shown()).pill, null, 'no number on the square with a mouse');
    await disk(h - 2);
    assert.equal((await shown()).rings, 0, 'the same disk again puts the tower down');
    await square(page, sq);
    await page.keyboard.press('2');
    assert.equal(await number(), '2', 'the key 2');
    await square(page, sq);
    assert.equal(await number(), String(h));
    await square(page, sq);
    assert.equal((await shown()).rings, 0);
    await same('tower in hand');
    assert.deepEqual(await moves(page), before);
  }
  // a single disk: the second tap (or click) puts it down, on a new game's board
  await startLocal(page, press);
  await square(page, 'b3');
  await square(page, 'c3');
  await square(page, 'b3');
  assert.equal((await shown()).rings, 1);
  await square(page, 'b3');
  assert.deepEqual(await shown(), nothing, 'a single disk is put down');
  return `${sq}, ${h} disks: ${phone ? 'taps go round, the number on the square, the stepper agrees, the move takes that many' : 'disk, square and keys as before'}`;
};

// 4. "Play on from here" on the analysis board: against the computer, from the position shown (a variation too), from a
//    finished game, an import and a puzzle; the Ko rule holds; Back to analysis (button, browser Back) restores the board.
const KO_GAME = GAME.slice(0, GAME.indexOf('1. ')) + '1. +b1 +b3\n2. +b5 +b4\n3. b4-b5 1b5-b3';
async function loadText(page, value) {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => document.querySelector('[data-home="local"]').click());
  await page.evaluate(() => document.getElementById('btn-loadgame').click());
  await page.fill('#loadText', value);
  await page.evaluate(() => document.getElementById('btn-load').click());
  await page.waitForSelector('.app.analysis');
}
checks.playon = async ({ open, press, square, phone }) => {
  const page = await open();
  const screen = () =>
    page.evaluate(() => ({
      cur: (document.querySelector('#moves .cur') || { textContent: '' }).textContent.trim(),
      list: document.getElementById('moves').textContent,
      board: [...document.querySelectorAll('#board .cell.tower')].map((c) => c.dataset.sq + c.querySelector('.badge').dataset.h).join(' '),
    }));
  const visible = async (sel) => {
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.ok(await inView(page, sel), `${sel} is on the first screen: ${await box(page, sel)}`);
    const [, , w, h] = await box(page, sel);
    if (phone) assert.ok(h >= 44 && w >= 44, `${sel} ${w}x${h}`);
  };
  const start = async ({ color = null, level = null, side }) => {
    await visible('#btn-playon');
    await press(page, '#btn-playon');
    await page.waitForSelector('#playon:not([hidden])');
    assert.equal(await page.$eval('input[name="playonColor"]:checked', (e) => e.value), side, 'the side to move is chosen');
    for (const [name, value] of [['playonColor', color], ['playonLevel', level]]) if (value) await press(page, `label:has(input[name="${name}"][value="${value}"])`);
    await press(page, '#btn-playon-start');
    await page.waitForSelector('.app:not(.analysis)');
    assert.ok(await page.$eval('#playon', (e) => e.hidden));
    assert.equal(await count(page, '.clock'), 0, 'no clock');
    await visible('#btn-toanalysis');
  };
  const mv = async (from, to, n) => {
    await square(page, from);
    if (to) {
      if (n) await page.keyboard.press(String(n));
      await square(page, to);
    }
  };

  // an import, in a variation: at the end of the game Red may not undo White's move (Ko)
  await loadText(page, KO_GAME);
  await visible('#btn-playon');
  await page.evaluate(() => document.getElementById('nav-last').click());
  await mv('a1');
  await mv('e1'); // a variation of two moves: Red to move again, and now b3-b5 is allowed; so go back one position first
  const same = await still(page, ['.boardwrap', '#btn-playon', '#nav-prev', '#nav-next']);
  await page.evaluate(() => document.getElementById('nav-prev').click());
  await page.evaluate(() => document.getElementById('nav-prev').click());
  await same('stepping');
  const before = await screen();
  await start({ side: 'r', level: 'beginner' });
  assert.deepEqual(await moves(page), ['+b1', '+b3', '+b5', '+b4', 'b4-b5', '1b5-b3']);
  await mv('b3');
  await page.keyboard.press('1');
  assert.equal(await count(page, '.cell[data-sq="b5"] .kotgt'), 1, 'the Ko rule sees the moves before the game');
  assert.equal(await count(page, '.cell[data-sq="b5"] .tgt'), 0);
  await page.keyboard.press('Escape');
  await mv('a5');
  await page.waitForFunction(() => document.querySelectorAll('#moves .mv').length === 8); // and the computer's answer
  await press(page, '#btn-toanalysis');
  await page.waitForSelector('.app.analysis');
  assert.deepEqual(await screen(), before, 'the board as it was left, the variation too');
  // Forward: the game again; Back: the board again, without a question
  await page.goForward();
  await page.waitForSelector('.app:not(.analysis)');
  assert.equal((await moves(page)).length, 8);
  await page.goBack();
  await page.waitForSelector('.app.analysis');
  assert.deepEqual(await screen(), before);

  // from inside the variation, the other colour: the computer moves first
  await page.evaluate(() => document.getElementById('nav-next').click());
  await page.evaluate(() => document.getElementById('nav-next').click());
  assert.match((await screen()).cur, /\+e1/);
  await start({ side: 'r', color: 'w', level: 'easy' });
  assert.deepEqual((await moves(page)).slice(0, 8), ['+b1', '+b3', '+b5', '+b4', 'b4-b5', '1b5-b3', '+a1', '+e1']);
  await page.waitForFunction(() => document.querySelectorAll('#moves .mv').length === 9);
  await press(page, '#btn-toanalysis');
  await page.waitForSelector('.app.analysis');
  // two players on this screen, as before
  await press(page, '#btn-playon');
  await press(page, '#btn-playon-two');
  await mv('c1');
  await mv('d1');
  assert.equal((await moves(page)).length, 10);
  await press(page, '#btn-toanalysis');
  await page.waitForSelector('.app.analysis');

  // a finished game (resigned): Analyze, a step, play on, Back to analysis, and Back to the finished game
  await startLocal(page, press);
  for (const s of ['a1', 'b2', 'c3']) await mv(s);
  await press(page, '#btn-resign');
  await press(page, '[data-resign="w"]');
  await press(page, '#bn-analyze');
  await page.waitForSelector('.app.analysis');
  await page.evaluate(() => document.getElementById('nav-next').click());
  const fin = await screen();
  await start({ side: 'w', level: 'beginner' });
  assert.deepEqual(await moves(page), ['+a1']);
  await mv('e5');
  await page.waitForFunction(() => document.querySelectorAll('#moves .mv').length === 3);
  // that game over: the result card has Back to analysis too, and Analyze and Back keep it
  await press(page, '#btn-resign');
  await press(page, '[data-resign="w"]');
  await page.waitForSelector('#bn-toanalysis');
  await press(page, '#bn-analyze');
  await page.waitForSelector('.app.analysis');
  await page.goBack();
  await page.waitForSelector('#bn-toanalysis');
  await press(page, '#bn-toanalysis');
  await page.waitForSelector('.app.analysis');
  assert.deepEqual(await screen(), fin);
  await page.goBack();
  await page.waitForSelector('.app:not(.analysis)');
  assert.deepEqual(await moves(page), ['+a1', '+b2', '+c3'], 'the finished game');

  // a puzzle's position, in a variation: the source game stays hidden, the numbering goes on
  await page.goto(`${BASE}/#puzzle/${PUZZLE}`);
  await page.waitForSelector('.app.puzzle');
  await press(page, '[data-pz="show"], #btn-pzshow, [data-pz="solution"]').catch(() => {});
  await page.waitForSelector('[data-pz="analyze"]', { state: 'attached', timeout: 15000 });
  await page.evaluate(() => document.querySelector('[data-pz="analyze"]').click());
  await page.waitForSelector('.app.analysis');
  await visible('#btn-anpuzzles');
  const free = await page.evaluate(() => document.querySelector('#board .cell.empty.actionable').dataset.sq);
  await mv(free);
  const pz = await screen();
  await start({ side: 'w', level: 'easy' });
  const shown = await page.evaluate(() => document.getElementById('moves').textContent);
  assert.match(shown.replace(/\s/g, ''), new RegExp(`^\\d+\\+${free}$`), `only the moves since the puzzle position: ${shown}`);
  assert.equal(await count(page, '#btn-copygame, #btn-download'), 0, 'a game from a puzzle is not exported');
  await press(page, '#btn-resign');
  await press(page, '[data-resign="w"]');
  assert.equal(await count(page, '#bn-review'), 0);
  await press(page, '#bn-analyze');
  await page.waitForSelector('.app.analysis');
  assert.equal(await count(page, '#moves .mv:not(.aroot)'), 1, 'the source moves stay hidden on its analysis board');
  await page.goBack();
  await press(page, '#bn-toanalysis');
  await page.waitForSelector('.app.analysis');
  assert.deepEqual(await screen(), pz);
  await press(page, '#btn-anpuzzles');
  await page.waitForSelector('.app.puzzle:not(.analysis)');

  // a Marathon game: the two-player game only, as before
  await loadText(page, GAME.slice(0, GAME.indexOf('1. ')).replace('Mode: Classic', 'Mode: Marathon') + '1. +c3 +c4');
  if (phone) await press(page, '#moves-toggle');
  await press(page, '#btn-playon');
  assert.ok(await page.$eval('#playon', (e) => e.hidden));
  await page.waitForSelector('.app:not(.analysis)');
  return 'import, variation, finished game, puzzle: right position and side, Ko, hidden moves, Back to analysis (button, Back, Forward)';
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
