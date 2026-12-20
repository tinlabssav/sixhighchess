// Settings, "Tower badge" (tester feedback, December 2026): the number of disks or the chess piece the tower moves like.
// Not part of `npm test` (needs browsers). Serves dist/ itself:
//   node build.mjs && npm run test:e2e:badge      (ENGINES=..., ENGINES_REQUIRED=1, SHOTS=<folder> as in e2e-review.cjs)
// The board: the last position of test/fixtures/badge-game.txt, with towers of 1, 2, 3, 4 and 5 disks and a King of 8.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');
const { serve, SETTINGS, loadGame } = require('./e2e-review.cjs');

const ENGINES = (process.env.ENGINES || 'chromium,firefox,webkit').split(',');
const SHOTS = process.env.SHOTS || '';
const GAME = fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'badge-game.txt'), 'utf8');
const PIECES = { 1: 'pawn', 2: 'rook', 3: 'knight', 4: 'bishop', 5: 'queen' }; // 6 or more: king
const LABELS = { pawn: 'Pawn', rook: 'Rook', knight: 'Knight', bishop: 'Bishop', queen: 'Queen', king: 'King' };
const SIZES = [
  { name: '1366x768', viewport: { width: 1366, height: 768 }, touch: false },
  { name: '360x740', viewport: { width: 360, height: 740 }, touch: true },
];

/** Every badge on the board: its height, what it shows, its label, and the boxes of the board, the circle and the icon. */
const BADGES = () =>
  [...document.querySelectorAll('#board .badge')].map((g) => {
    const c = g.querySelector('circle').getBoundingClientRect();
    const inner = g.querySelector('.bpiece, text');
    const i = inner.getBoundingClientRect();
    return {
      sq: g.closest('.cell').dataset.sq,
      h: Number(g.dataset.h),
      piece: inner.dataset.piece || null,
      text: inner.tagName === 'text' ? inner.textContent : null,
      label: g.getAttribute('aria-label'),
      circle: [c.x, c.y, c.width, c.height],
      icon: { w: i.width, h: i.height, cx: i.x + i.width / 2 - (c.x + c.width / 2), cy: i.y + i.height / 2 - (c.y + c.height / 2) },
      fill: getComputedStyle(inner).fill,
      tip: g.closest('.cell').dataset.rvtip || null,
    };
  });
const BOARD = () => { const r = document.querySelector('.boardwrap').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };

async function setBadge(page, value, touch) {
  // Settings: the menu button on phones, the header button on wide screens
  if (await page.isVisible('#btn-menu')) await page.click('#btn-menu');
  await page.click('#btn-settings');
  await page.waitForSelector('#settings:not([hidden])');
  await page.click(`input[name="towerBadge"][value="${value}"]`);
  await page.click('#settings-close');
  await page.waitForTimeout(150);
}

async function check({ browser, engine, base }) {
  const out = [];
  for (const size of SIZES) {
    const tag = `${engine}/${size.name}`;
    const ctx = await browser.newContext({ viewport: size.viewport, hasTouch: size.touch, ...(size.touch && engine !== 'firefox' ? { isMobile: true, deviceScaleFactor: 3 } : {}) });
    await ctx.addInitScript(SETTINGS);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await loadGame(page, base, GAME);
    await page.evaluate(() => document.getElementById('nav-last').click());
    await page.waitForTimeout(200);
    // number mode (the default): the numbers, the King's crown sign, the labels with both
    const num = await page.evaluate(BADGES);
    const heights = num.map((b) => b.h).sort((a, b) => a - b);
    for (const h of [1, 2, 3, 4, 5]) assert.ok(heights.includes(h), `${tag}: no tower of ${h}`);
    assert.ok(heights.some((h) => h > 6), `${tag}: no tower above 6`);
    for (const b of num) {
      const piece = b.h >= 6 ? 'king' : PIECES[b.h];
      assert.equal(b.piece, null, `${tag}: an icon in number mode`);
      assert.equal(b.text, b.h >= 6 ? '♚︎' : String(b.h), `${tag}: ${b.sq}`);
      assert.equal(b.label, `${LABELS[piece]}, ${b.h} disk${b.h > 1 ? 's' : ''}`, `${tag}: ${b.sq} label`);
      assert.equal(b.tip, null);
    }
    const board0 = await page.evaluate(BOARD);
    if (SHOTS) await page.locator('.boardwrap').screenshot({ path: path.join(SHOTS, `badge-${size.name}-${engine}-number.png`) });
    // chess-piece mode: the piece the tower moves like, the same circles, the board unmoved
    await setBadge(page, 'piece', size.touch);
    const pc = await page.evaluate(BADGES);
    assert.equal(pc.length, num.length);
    for (const b of pc) {
      const piece = b.h >= 6 ? 'king' : PIECES[b.h];
      const was = num.find((x) => x.sq === b.sq);
      assert.equal(b.piece, piece, `${tag}: ${b.sq} (${b.h} disks) shows ${b.piece}`);
      assert.equal(b.text, null);
      assert.equal(b.label, was.label, `${tag}: ${b.sq} label changed`);
      b.circle.forEach((v, k) => assert.ok(Math.abs(v - was.circle[k]) < 0.01, `${tag}: ${b.sq} badge moved or changed size: ${was.circle} -> ${b.circle}`));
      // legible: the icon fills most of the circle's height and is centred in it
      assert.ok(b.icon.h >= 0.55 * b.circle[3] && b.icon.h <= b.circle[3], `${tag}: ${b.sq} icon ${b.icon.h.toFixed(1)} px in a ${b.circle[3].toFixed(1)} px badge`);
      assert.ok(Math.abs(b.icon.cx) < 1.5 && Math.abs(b.icon.cy) < 1.5, `${tag}: ${b.sq} icon off centre ${JSON.stringify(b.icon)}`);
      assert.equal(b.fill, 'rgb(255, 255, 255)');
      // the number stays available: the long press on a touch screen and the tooltip of the square
      assert.match(b.tip, new RegExp(`${b.sq}: .*${b.h} disks?`), `${tag}: ${b.sq} long-press text ${b.tip}`);
    }
    const board1 = await page.evaluate(BOARD);
    board1.forEach((v, k) => assert.ok(Math.abs(v - board0[k]) < 0.01, `${tag}: the board moved: ${board0} -> ${board1}`));
    if (size.touch) {
      // the real badge size on a 360 px phone: the circle and the icon in CSS pixels
      const small = pc[0];
      assert.ok(small.circle[3] >= 12, `${tag}: the badge is only ${small.circle[3]} px`);
      out.push(`badge ${small.circle[3].toFixed(1)} px, icon ${small.icon.h.toFixed(1)} px high at 360 px`);
      // a long press on a tower says it in words, the number included
      const sq = pc.find((b) => b.h === 5).sq;
      const r = await page.evaluate((s) => { const b = document.querySelector(`.cell[data-sq="${s}"] rect.sq`).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, sq);
      await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y }));
      }, r);
      await page.waitForTimeout(650);
      assert.match(await page.textContent('#notice'), new RegExp(`${sq}: queen, 5 disks`), `${tag}: long press`);
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: x, clientY: y })), r);
    } else {
      assert.match(await page.evaluate((s) => document.querySelector(`.cell[data-sq="${s}"] > title`).textContent, pc[0].sq), /\d disks?/, `${tag}: the tooltip`);
    }
    if (SHOTS) await page.locator('.boardwrap').screenshot({ path: path.join(SHOTS, `badge-${size.name}-${engine}-piece.png`) });
    // saved: after a reload the board still shows the pieces, and the setting is checked in Settings
    await loadGame(page, base, GAME);
    await page.evaluate(() => document.getElementById('nav-last').click());
    await page.waitForTimeout(200);
    const again = await page.evaluate(BADGES);
    assert.deepEqual(again.map((b) => b.piece), pc.map((b) => b.piece), `${tag}: not kept after a reload`);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')).towerBadge), 'piece');
    // and the other boards: the front page and a puzzle
    await page.goto(`${base}/#puzzles`);
    await page.waitForSelector('.app.puzzle');
    await page.waitForTimeout(300);
    const pz = await page.evaluate(BADGES);
    assert.ok(pz.length && pz.every((b) => b.piece), `${tag}: a puzzle board shows numbers`);
    // back to numbers
    await page.goto(`${base}/`);
    await page.waitForTimeout(200);
    await loadGame(page, base, GAME);
    await setBadge(page, 'number', size.touch);
    await page.evaluate(() => document.getElementById('nav-last').click());
    await page.waitForTimeout(150);
    assert.ok((await page.evaluate(BADGES)).every((b) => b.text !== null), `${tag}: back to numbers`);
    assert.deepEqual(errors, [], `${tag}: page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }
  return `numbers and pieces for heights 1-5 and a King of 8, same boxes, labels, long press, kept after a reload, puzzles (${out.join('; ')})`;
}

async function main() {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let failed = 0;
  let passed = 0;
  for (const engine of ENGINES) {
    let browser;
    try {
      browser = await playwright[engine].launch();
    } catch (e) {
      if (process.env.ENGINES_REQUIRED) throw e;
      console.log(`SKIPPED - ${engine} is not installed (npx playwright install ${engine})`);
      continue;
    }
    try {
      console.log(`ok - ${engine}/badge: ${await check({ browser, engine, base })}`);
      passed++;
    } catch (e) {
      console.log(`not ok - ${engine}/badge: ${e.message}`);
      failed++;
    }
    await browser.close();
  }
  server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
