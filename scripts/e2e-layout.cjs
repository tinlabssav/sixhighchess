// Layout-stability, keyboard and clarity checks in three browser engines (tester feedback, December 2026).
// Not part of `npm test` (needs browsers). Serves dist/ itself, so no local Worker is needed:
//   once:  npm install --no-save playwright && npx playwright install chromium firefox webkit
//   then:  node build.mjs && npm run test:e2e:layout
//          ENGINES=firefox,webkit   only some engines      PROJECTS=phone   only the phone (or desktop) projects
//          ONLY=home,sheet          only some checks       ENGINES_REQUIRED=1  fail instead of skipping a missing engine
// Projects: a desktop window (1280 x 800) and a phone (393 x 851, touch; Chromium and WebKit also emulate a mobile
// viewport, Firefox has no such mode). The keyboard and the browser address bar are simulated by changing the viewport
// height (Playwright fires resize on window and on window.visualViewport).
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const playwright = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const ENGINES = (process.env.ENGINES || 'chromium,firefox,webkit').split(',');
const PROJECTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone', viewport: { width: 393, height: 851 }, touch: true },
].filter((p) => !process.env.PROJECTS || process.env.PROJECTS.split(',').includes(p.name));
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const PUZZLE = '15130b1802'; // easy, win in 2: 1c5-d3, +b1, c5-d5# (PUZZLES.md, also used by e2e-mobile.cjs)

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

const box = (p, sel) =>
  p.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, top: r.top, bottom: r.bottom, cy: r.top + r.height / 2 };
  }, sel);

/** Changes the viewport height step by step (the keyboard or the address bar) and lets the page react. */
async function setHeight(p, width, height) {
  await p.setViewportSize({ width, height });
  await p.waitForTimeout(120);
}

const SETTINGS = () => {
  if (!/^https?:$/.test(location.protocol)) return; // about:blank has no storage
  if (!localStorage.getItem('turrifex.settings.v1')) {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
  }
};

const checks = {};

// 1. The home button beside the title: vertically centred on the title (box centres within 2 px), the same in every
// engine, at least 44 x 44 px.
checks.home = async ({ page, project, tag }) => {
  await page.goto(`${BASE}/#puzzles`);
  await page.waitForSelector('.app.puzzle');
  const sizes = project.name === 'phone' ? [project.viewport, { width: 844, height: 390 }] : [project.viewport, { width: 900, height: 800 }];
  for (const vp of sizes) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(150);
    const t = await box(page, '.wordmark');
    const b = await box(page, '#btn-gohome');
    assert.ok(Math.abs(t.cy - b.cy) <= 2, `${tag} ${vp.width}x${vp.height}: title centre ${t.cy.toFixed(1)}, home button centre ${b.cy.toFixed(1)}`);
    assert.ok(b.w >= 44 && b.h >= 44, `${tag}: home button ${b.w}x${b.h}`);
    // the drawn box is not taller than the title's capital letters plus a margin, and never a 44 px block on a 22 px word
    const drawn = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#btn-gohome'), '::before').height));
    assert.ok(drawn <= 44 && drawn >= 30, `${tag}: drawn box ${drawn}`);
  }
  await page.setViewportSize(project.viewport);
  return 'home button centred on the title';
};

// A stand-in window.visualViewport: the keyboard in "resizes-visual" mode (Chrome for Android, Safari), where only the
// visual viewport shrinks and the layout viewport stays. window.__kb(px) shows a keyboard of px pixels, __kb(0) hides it.
const FAKE_VISUAL_VIEWPORT = () => {
  const vv = new EventTarget();
  let kb = 0;
  const def = (k, f) => Object.defineProperty(vv, k, { get: f });
  def('height', () => innerHeight - kb);
  def('width', () => innerWidth);
  def('offsetTop', () => 0);
  def('offsetLeft', () => 0);
  def('pageTop', () => scrollY);
  def('pageLeft', () => scrollX);
  def('scale', () => 1);
  window.__kb = (px) => {
    kb = px;
    vv.dispatchEvent(new Event('resize'));
  };
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
};

/** Is the element inside the visible part of the screen and not covered (hit-tested at its middle)? */
const VISIBLE = (sel) => {
  const el = document.querySelector(sel);
  if (!el) return { sel, missing: true };
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const height = vv ? vv.height : innerHeight;
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + Math.min(r.width / 2, 20), r.top + r.height / 2);
  const inside = r.height > 0 && r.top >= top - 0.5 && r.bottom <= top + height + 0.5;
  return { sel, ok: inside && Boolean(hit) && (hit === el || el.contains(hit)), top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(height) };
};

// 2. Windows with a text field and the keyboard: the name window (on the first visit) keeps its hint and Save button
// visible and inside the visible area while the keyboard opens and closes again and again, in both keyboard modes;
// the Settings name field and the Load game text area stay visible and their window inside the screen.
checks.sheet = async ({ newPage, project, tag }) => {
  const { width, height } = project.viewport;
  const steps = [80, 300, 150, 220, 120, 260];
  for (const mode of ['resize', 'visual']) {
    const page = await newPage({ fresh: true, init: mode === 'visual' ? FAKE_VISUAL_VIEWPORT : null });
    await page.goto(`${BASE}/`);
    await page.waitForSelector('#namepop:not([hidden])');
    await page.click('#popName');
    const expect = async (label, sels) => {
      for (const sel of sels) {
        const r = await page.evaluate(VISIBLE, sel);
        assert.ok(r.ok, `${tag} ${mode} ${label}: ${sel} not visible: ${JSON.stringify(r)}`);
      }
    };
    const names = ['#popName', '#popNameHint', '#namepop button[type="submit"]'];
    await expect('start', names);
    for (const d of steps) {
      if (mode === 'resize') await setHeight(page, width, height - d);
      else {
        await page.evaluate((px) => window.__kb(px), d);
        await page.waitForTimeout(120);
      }
      await expect(`keyboard ${d}px`, names);
      if (mode === 'resize') await setHeight(page, width, height);
      else {
        await page.evaluate(() => window.__kb(0));
        await page.waitForTimeout(120);
      }
      await expect(`keyboard ${d}px closed`, names);
    }
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(700);
    await expect('after blur', names);
    // the other windows with a text field
    await page.click('#popName');
    await page.keyboard.press('Enter'); // Save: closes the name window
    await page.waitForSelector('#namepop', { state: 'hidden' });
    for (const [open, field] of [
      [() => document.getElementById('btn-settings').click(), '#playerName'],
      [() => { document.getElementById('btn-settings').click(); document.getElementById('settings-close').click(); document.querySelector('[data-home="local"]').click(); document.getElementById('btn-loadgame').click(); }, '#loadText'],
    ]) {
      await page.evaluate(open);
      await page.waitForTimeout(150);
      await page.click(field);
      for (const d of steps) {
        if (mode === 'resize') await setHeight(page, width, height - d);
        else {
          await page.evaluate((px) => window.__kb(px), d);
          await page.waitForTimeout(120);
        }
        const r = await page.evaluate(VISIBLE, field);
        assert.ok(r.ok, `${tag} ${mode} keyboard ${d}px: ${field} not visible: ${JSON.stringify(r)}`);
        const card = await page.evaluate((f) => {
          const c = document.querySelector(f).closest('.card').getBoundingClientRect();
          const vv = window.visualViewport;
          return { top: c.top, bottom: c.bottom, vtop: vv.offsetTop, vbottom: vv.offsetTop + vv.height };
        }, field);
        assert.ok(card.top >= card.vtop - 0.5 && card.bottom <= card.vbottom + 0.5, `${tag} ${mode} ${field}: window outside the visible area ${JSON.stringify(card)}`);
        if (mode === 'resize') await setHeight(page, width, height);
        else await page.evaluate(() => window.__kb(0));
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
    }
  }
  return 'name window, Settings and Load game stay visible with the keyboard (both keyboard modes)';
};

/** Solves the test puzzle by mouse or touch (1c5-d3, the defender's reply, c5-d5#). */
async function solvePuzzle(page, project, query = '') {
  await page.goto('about:blank'); // a new address that differs only in its #part would not load the page again
  await page.goto(`${BASE}/${query}#puzzle/${PUZZLE}`);
  await page.waitForSelector('.puzzlepanel');
  const press = (sel) => (project.touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  const sq = (s) => press(`.cell[data-sq="${s}"] rect.sq`);
  await page.waitForFunction(() => document.querySelector('#board').dataset.intro === 'before');
  await sq('c5'); // skips the opening animation
  await page.waitForFunction(() => document.querySelector('#board').dataset.intro === '');
  const pick = async (from, n) => {
    await sq(from);
    if (!project.touch) return page.keyboard.press(String(n)); // keys 1-9 set the number of disks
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

// 3. After a puzzle: the result card appears once; after View board it stays away while stepping through the moves, and
// the result bar under the board (not over it) has Next, Try again, Analyze this position and Show result. Review mode too.
checks.puzzleResult = async ({ page, project, tag }) => {
  for (const query of ['', '?review']) {
    await solvePuzzle(page, project, query);
    const press = (sel) => (project.touch ? page.tap(sel) : page.click(sel));
    assert.ok(await page.isHidden('#resultbar'), `${tag}: the result bar while the card is shown`);
    await press('#banner [data-pz="view"]');
    for (const id of ['#nav-prev', '#nav-prev', '#nav-next', '#nav-prev', '#nav-next', '#nav-next']) {
      await press(id);
      await page.waitForTimeout(60);
      assert.ok(await page.isHidden('#banner .bcard'), `${tag} ${query}: the result card came back after ${id}`);
      assert.ok(await page.isVisible('#resultbar'), `${tag} ${query}: no result bar after ${id}`);
    }
    for (const what of ['next', 'retry', 'analyze', 'card']) assert.ok(await page.isVisible(`#resultbar [data-pz="${what}"]`), `${tag}: result bar without ${what}`);
    const bar = await box(page, '#resultbar');
    const board = await box(page, '.boardwrap');
    assert.ok(bar.top >= board.bottom - 0.5, `${tag}: the result bar overlaps the board`);
    await press('#resultbar [data-pz="card"]');
    assert.ok(await page.isVisible('#banner .bcard'), `${tag}: Show result does not reopen the card`);
    await press('#banner [data-pz="view"]');
    await press('#resultbar [data-pz="retry"]');
    await page.waitForTimeout(100);
    assert.ok((await page.isHidden('#resultbar')) && (await page.isHidden('#banner .bcard')), `${tag}: Try again keeps the result`);
  }
  return 'result card once, result bar under the board while stepping (normal and review mode)';
};

// 4. The board's size does not follow height changes (the address bar showing and hiding while scrolling, Chrome for
// Android): on a phone, changing the height by 50 to 150 px again and again leaves the board's box exactly as it was,
// on a game, a puzzle and the analysis board, upright and sideways; turning the phone does resize it. On the desktop
// (a mouse) the board follows the window's height as before.
checks.board = async ({ page, project, tag }) => {
  const sizes = project.name === 'phone' ? [{ width: 360, height: 640 }, project.viewport, { width: 844, height: 390 }] : [project.viewport];
  const screens = [
    ['game', async () => {
      await page.goto(`${BASE}/`);
      await page.click('[data-home="local"]');
      if (await page.isVisible('#btn-start')) await page.click('#btn-start');
    }],
    ['puzzle', async () => {
      await page.goto(`${BASE}/#puzzle/${PUZZLE}`);
      await page.waitForSelector('.puzzlepanel');
    }],
    ['analysis', async () => {
      await solvePuzzle(page, project);
      await page.click('#banner [data-pz="analyze"]', { force: true });
      await page.waitForSelector('.app.analysis');
    }],
  ];
  const deltas = [50, 150, 90, 120, 60, 140, 100];
  for (const vp of sizes) {
    await page.setViewportSize(vp);
    for (const [name, open] of screens) {
      await open();
      await page.waitForTimeout(250);
      const first = await box(page, '.boardwrap');
      for (const d of deltas) {
        await setHeight(page, vp.width, vp.height - d);
        const b = await box(page, '.boardwrap');
        if (project.name === 'phone') {
          for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(b[k] - first[k]) < 0.5, `${tag} ${vp.width}x${vp.height} ${name}: board ${k} ${first[k]} -> ${b[k]} with the height ${d} px smaller`);
        }
        await setHeight(page, vp.width, vp.height);
      }
      if (project.name === 'desktop') {
        await setHeight(page, vp.width, vp.height - 150);
        const b = await box(page, '.boardwrap');
        assert.ok(b.w < first.w - 100, `${tag} ${name}: on the desktop the board should follow the height (${first.w} -> ${b.w})`);
        await setHeight(page, vp.width, vp.height);
      }
    }
  }
  if (project.name === 'phone') {
    // turning the phone: the board is sized again
    await page.setViewportSize({ width: 360, height: 640 });
    await screens[0][1]();
    await page.waitForTimeout(200);
    const up = await box(page, '.boardwrap');
    await page.setViewportSize({ width: 640, height: 360 });
    await page.waitForTimeout(300);
    const side = await box(page, '.boardwrap');
    assert.ok(Math.abs(up.w - side.w) > 20, `${tag}: turning the phone did not resize the board (${up.w} -> ${side.w})`);
    await page.setViewportSize(project.viewport);
  }
  return project.name === 'phone' ? 'board box unchanged while the height changes (game, puzzle, analysis; upright and sideways)' : 'board follows the window height with a mouse';
};

// 6. Puzzles say which side the player plays: "You play Red" / "You play White" in words, the panel (desktop: on the
// right; phone: under the board) tinted with a stripe in that colour, the own row of disks in hand marked; no goal shown.
checks.side = async ({ page, project, tag }) => {
  // a5dc7b0ee1: the earlier White puzzle 070cd814ee was blocklisted by the Defend curation
  for (const [id, side, words] of [[PUZZLE, 'r', 'You play Red'], ['a5dc7b0ee1', 'w', 'You play White']]) {
    await page.goto('about:blank');
    await page.goto(`${BASE}/#puzzle/${id}`);
    await page.waitForSelector('.puzzlepanel');
    await page.waitForTimeout(200);
    const r = await page.evaluate(() => {
      const you = [...document.querySelectorAll('.pzyou')].filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none');
      const panel = you[0] && you[0].closest('.pside');
      const cs = panel && getComputedStyle(panel);
      const mine = document.querySelector('.pzhand.mine');
      return {
        n: you.length,
        text: you[0] && you[0].textContent,
        panel: panel && panel.className,
        stripe: cs && cs.borderLeftColor,
        bg: cs && cs.backgroundImage,
        mine: mine && mine.className,
        status: document.querySelector('#status').textContent,
      };
    });
    assert.equal(r.n, 1, `${tag}: "You play" shown ${r.n} times`);
    assert.equal(r.text, words, `${tag}: ${r.text}`);
    assert.match(r.panel, new RegExp(`side-${side}`), `${tag}: panel ${r.panel}`);
    assert.match(r.mine, new RegExp(`\\b${side}\\b`), `${tag}: own row ${r.mine}`);
    const red = side === 'r';
    assert.ok(red ? /220, 74, 85/.test(r.stripe) : /248, 245, 238/.test(r.stripe), `${tag}: stripe ${r.stripe}`);
    assert.ok(red ? /220, 74, 85/.test(r.bg) : /248, 245, 238/.test(r.bg), `${tag}: tint ${r.bg}`);
    assert.doesNotMatch(r.status + r.text, /King|only move/i, `${tag}: the goal is not given away`);
  }
  return '"You play Red/White", tinted panel with a stripe, own row marked';
};

// 7. Who played each move: a disk in the mover's colour before every move (move list, Moves strip, analysis tree), the
// chip tinted to match; against the computer the moves say "You" and "Computer"; the last move on the board stays
// marked in the neutral gold.
checks.moves = async ({ page, project, tag }) => {
  const press = (sel) => (project.touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  const list = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('#moves .mv')].map((b) => ({ cls: b.className, title: b.title, disc: (b.querySelector('.mdisc') || {}).className || '' })),
    );
  const strip = () => page.evaluate(() => ({ label: document.querySelector('#moves-toggle .mlabel').textContent, disc: (document.querySelector('#mcur .mdisc') || {}).className || '' }));
  // a game against the computer, the person playing Red
  await page.goto(`${BASE}/`);
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('turrifex.settings.v1'));
    Object.assign(s, { opponent: 'computer', botLevel: 'beginner', botColor: 'r' });
    localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
  });
  await page.reload();
  await press('[data-home="computer"]');
  await press('#btn-start');
  for (const sq of ['c3', 'a1']) {
    const n = (await list()).length;
    await press(`.cell[data-sq="${sq}"] rect.sq`);
    await page.waitForFunction((k) => document.querySelectorAll('#moves .mv').length >= k + 2, n, { timeout: 20000 });
  }
  const moves = await list();
  assert.equal(moves.length, 4, `${tag}: ${moves.length} moves`);
  moves.forEach((m, i) => {
    const c = i % 2 === 0 ? 'r' : 'w';
    assert.match(m.cls, new RegExp(`by-${c}`), `${tag}: move ${i + 1} chip ${m.cls}`);
    assert.match(m.disc, new RegExp(`mdisc ${c}`), `${tag}: move ${i + 1} disk ${m.disc}`);
    assert.equal(m.title, c === 'r' ? `You, move ${i + 1}` : `Computer, move ${i + 1}`, `${tag}: move ${i + 1}`);
  });
  if (project.name === 'phone') {
    assert.deepEqual(await strip(), { label: 'Computer', disc: 'mdisc w' }, `${tag}: Moves strip after the computer's move`);
    await press('#nav-prev');
    assert.deepEqual(await strip(), { label: 'You', disc: 'mdisc r' }, `${tag}: Moves strip after your move`);
    await press('#nav-next');
  }
  const ring = await page.evaluate(() => {
    const r = document.querySelector('.lastring');
    return r && getComputedStyle(r).stroke;
  });
  assert.match(ring || '', /255, 208, 110/, `${tag}: the last-move ring is ${ring}`);
  // resign, then Analyze: the analysis board still says who was who
  await press('#btn-resign');
  await press('[data-resign="r"]');
  await page.waitForSelector('#banner:not([hidden]) #bn-analyze');
  await press('#bn-analyze');
  await page.waitForSelector('.app.analysis');
  const an = await page.evaluate(() => [...document.querySelectorAll('#moves .amv')].map((b) => b.title));
  assert.deepEqual(an.slice(0, 2), ['You, move 1', 'Computer, move 2'], `${tag}: analysis of a computer game`);
  // a game on one screen: the colours name the movers
  await page.goto('about:blank');
  await page.goto(`${BASE}/`);
  await press('[data-home="local"]');
  if (await page.isVisible('#btn-start')) await press('#btn-start');
  await press('.cell[data-sq="c3"] rect.sq');
  await press('.cell[data-sq="c4"] rect.sq');
  const local = await list();
  assert.deepEqual(local.map((m) => m.title), ['Red, move 1', 'White, move 2'], `${tag}: local game titles`);
  if (project.name === 'phone') assert.deepEqual(await strip(), { label: 'Moves', disc: 'mdisc w' }, `${tag}: local Moves strip`);
  // the analysis board: the move tree has the disks too (a loaded game: from a puzzle the tree starts empty)
  await openLoadedGame(page);
  const tree = await page.evaluate(() => [...document.querySelectorAll('#moves .amv')].map((b) => [b.className, (b.querySelector('.mdisc') || {}).className]));
  assert.ok(tree.length > 0 && tree.every(([cls, disc]) => /by-(r|w)/.test(cls) && disc && disc.endsWith(cls.match(/by-(r|w)/)[1])), `${tag}: analysis tree ${JSON.stringify(tree.slice(0, 4))}`);
  return 'mover disks and tinted chips in the list, the strip and the analysis tree; You/Computer against the computer';
};

// A stand-in Web Worker for the analysis checks: the page's engine requests are recorded and answered only by the test,
// with window.__feed(snapshot) (an AnalysisJob snapshot, src/analysis-engine.js). window.__jobs counts the requests.
const FAKE_WORKER = () => {
  window.__jobs = [];
  window.Worker = class {
    constructor() {
      this.onmessage = null;
      window.__worker = this;
    }
    postMessage(msg) {
      if (msg && msg.type === 'analyse') window.__jobs.push({ id: msg.id, lines: msg.lines, plies: msg.state.plies, prevKey: msg.state.prevKey });
    }
    terminate() {}
  };
  window.__feed = (data) => {
    const job = window.__jobs[window.__jobs.length - 1];
    if (job && window.__worker && window.__worker.onmessage) window.__worker.onmessage({ data: { type: 'analysis', id: job.id, data: { id: job.id, ...data } } });
  };
};

// A loaded Classic game (Load game): 15 moves, White to move, many legal moves.
const GAME_TEXT = [
  'Turrifex game record', 'Format: 1', 'Mode: Classic', 'Win points: 6', 'Board: 5x5', 'First move: Red', 'Repetition draw: yes',
  'Time control: none', 'Red: -', 'White: -', 'Result: Unfinished', 'Reason: -', 'Date: -', '',
  '1. +e3 +a2', '2. +d2 +c5', '3. +c2 +d3', '4. e3-d3 1d3-d2', '5. d2-d3 +d2', '6. c2-d2 1d2-d3', '7. +e3 +d5', '8. +e4',
].join('\n');

async function openLoadedGame(page, text = GAME_TEXT) {
  await page.goto('about:blank');
  await page.goto(`${BASE}/`);
  await page.evaluate(() => document.querySelector('[data-home="local"]').click());
  await page.waitForTimeout(200);
  await page.evaluate(() => document.getElementById('btn-loadgame').click());
  await page.fill('#loadText', text);
  await page.evaluate(() => document.getElementById('btn-load').click());
  await page.waitForSelector('.app.analysis');
  // a loaded game opens at its start (December 2026); these checks look at its last position
  await page.evaluate(() => document.getElementById('nav-last').click());
  await page.evaluate(() => {
    const n = document.getElementById('notice');
    if (n) n.textContent = ''; // "Game loaded." floats over the bottom of a phone's screen
  });
}

/** An engine snapshot as the worker sends it: `n` lines of `len` moves, at depth `depth`. */
function snapshot({ depth = 6, n = 3, len = 8, score = 40, stopped = null, proof = null, elapsedMs = 5000 } = {}) {
  const pvs = [
    ['+c2', 'e4-e3', '3d3-c2', '2c2-d3', 'c5-d5', '+b4', '2d3-c3', '+a1'],
    ['1d3-e4', '1e4-e3', '+a3', 'd5-c5', '+c2', '+b1', '2c5-b4', '+a5'],
    ['+e2', 'e3-e4', '2d3-e2', '+d4', 'd4-d3', '+b2', '+b3', '+a4'],
  ];
  const lines = pvs.slice(0, n).map((pv, i) => ({ code: i, notation: pv[0], score: score - i * 15, pv: pv.slice(0, len) }));
  return { depth, nodes: 1e6, nps: 400000, elapsedMs, lines, estimateScore: score, proof, proofDone: Boolean(proof), stopped, noMoves: false, linesAsked: 3, history: lines.length ? [{ depth: depth - 1, move: lines[0].notation }, { depth, move: lines[0].notation }] : [] };
}

// 5. The engine panel never moves the step buttons or the board: results of different lengths and line counts, a proof,
// the engine switched off and on, and (phones) the strip expanded; the boxes of the board and the step buttons stay
// exactly where they were. With a mouse the panel's own height does not change either.
checks.engine = async ({ newPage, project, tag }) => {
  const page = await newPage({ init: FAKE_WORKER });
  await page.addInitScript(() => {
    if (!/^https?:$/.test(location.protocol)) return;
    const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
    s.analysis = { engine: true, lines: 3, arrows: true };
    localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
  });
  await openLoadedGame(page);
  const watch = project.name === 'phone' ? ['.boardwrap', '#nav-prev', '#nav-next', '#moves-toggle'] : ['.boardwrap', '#nav-first', '#nav-prev', '#nav-next', '#nav-last', '#enginepanel'];
  const boxes = () => Promise.all(watch.map((s) => box(page, s)));
  const same = (a, b, label) => {
    watch.forEach((sel, i) => {
      for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(a[i][k] - b[i][k]) < 0.5, `${tag} ${label}: ${sel} ${k} ${a[i][k]} -> ${b[i][k]}`);
    });
  };
  const feeds = [
    snapshot({ depth: 1, n: 1, len: 1 }),
    snapshot({ depth: 3, n: 3, len: 8 }),
    snapshot({ depth: 4, n: 2, len: 3 }),
    snapshot({ depth: 9, n: 3, len: 8, score: 900 }),
    snapshot({ depth: 12, n: 1, len: 8, stopped: 'limit' }),
    snapshot({ depth: 2, n: 0, len: 0 }),
    snapshot({ depth: 7, n: 3, len: 8, proof: { kind: 'win', n: 3, side: 'w', line: ['+c2', 'e4-e3', '3d3-c2', '2c2-d3', 'c5-d5'] }, stopped: 'proof' }),
  ];
  for (const expanded of project.name === 'phone' ? [false, true] : [false]) {
    if (expanded) {
      await page.tap('#an-expand');
      await page.waitForTimeout(100);
    }
    const first = await boxes();
    for (const [i, f] of feeds.entries()) {
      await page.evaluate((d) => window.__feed(d), f);
      await page.waitForTimeout(60);
      same(first, await boxes(), `${expanded ? 'expanded, ' : ''}feed ${i + 1}`);
      const rows = await page.evaluate(() => [...document.querySelectorAll('#enginepanel .eline, #enginepanel .epend')].filter((l) => l.getClientRects().length).map((l) => Math.round(l.getBoundingClientRect().height)));
      assert.ok(new Set(rows).size <= 1, `${tag}: engine lines of different heights ${rows}`);
      // three lines chosen: three rows, the ones still being searched as placeholders; (feed 5 stops the engine)
      const count = await page.evaluate(() => ['.eline', '.epend'].map((c) => document.querySelectorAll(`#enginepanel ${c}`).length));
      if (!expanded && i < 4) assert.equal(count[0] + count[1], 3, `${tag}: rows after feed ${i + 1}: ${count}`);
    }
    // the engine switched off and on again
    await page.click('label:has(> #an-engine)');
    await page.waitForTimeout(80);
    same(first, await boxes(), `${expanded ? 'expanded, ' : ''}engine off`);
    await page.click('label:has(> #an-engine)');
    await page.waitForTimeout(80);
    if (expanded && !(await page.evaluate(() => document.getElementById('enginepanel').classList.contains('open')))) await page.tap('#an-expand');
    await page.evaluate((d) => window.__feed(d), feeds[1]);
    await page.waitForTimeout(60);
    same(first, await boxes(), `${expanded ? 'expanded, ' : ''}engine on again`);
  }
  // phones: the address bar and the keyboard (height changes) while results keep coming
  if (project.name === 'phone') {
    const { width, height } = project.viewport;
    const first = await boxes();
    for (const [i, d] of [80, 150, 300, 120, 60].entries()) {
      await setHeight(page, width, height - d);
      await page.evaluate((x) => window.__feed(x), feeds[i % feeds.length]);
      await page.waitForTimeout(40);
      same(first, await boxes(), `height -${d} px`);
      await setHeight(page, width, height);
      same(first, await boxes(), `height restored after -${d} px`);
    }
  }
  return 'board and step buttons unchanged by engine results of every size, a proof, the engine switched off and on, and (phone) height changes';
};

// 5b. The bar, the label, the lines and the arrows always agree (tester feedback, December 2026: "99 %" in one place, a
// forced King for the other side in another): a refuted line goes down at once, a proof wins everywhere, and a late
// answer about another position is not drawn.
checks.agree = async ({ newPage, tag }) => {
  const page = await newPage({ init: FAKE_WORKER });
  await page.addInitScript(() => {
    if (!/^https?:$/.test(location.protocol)) return;
    const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
    s.analysis = { engine: true, lines: 3, arrows: true };
    localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
  });
  await openLoadedGame(page);
  const seen = () =>
    page.evaluate(() => ({
      bar: document.getElementById('evalbar').firstChild.style.height,
      row: (document.querySelector('#enginepanel .engest .pr') || {}).textContent || null,
      label: (document.getElementById('an-proof') || {}).textContent || null,
      about: (document.querySelector('#enginepanel .engest') || {}).title || null,
      lines: [...document.querySelectorAll('#enginepanel .eline')].map((l) => `${l.querySelector('.pvm').textContent}|${l.querySelector('.eev').textContent}`),
      why: [...document.querySelectorAll('#enginepanel .eline.lost')].map((l) => l.title),
      arrows: [...document.querySelectorAll('#anarrows .anarrow:not(.gone)')].map((g) => g.dataset.move),
    }));
  const feed = async (d) => {
    await page.evaluate((x) => window.__feed(x), d);
    await page.waitForTimeout(60);
    return seen();
  };
  // White to move; the first line looks won for White (99 %)
  const first = { ...snapshot({ score: 700 }), refuted: [] };
  let s = await feed(first);
  assert.equal(s.row, '1 %', `${tag}: Red has 1 %`);
  assert.equal(s.lines[0].split('|')[1], '99 %');
  // its first move is proved to allow Red a King: at once at the end, the bar follows line 2
  s = await feed({ ...first, estimateScore: null, refuted: [{ notation: first.lines[0].notation, n: 4, was: 700, pv: first.lines[0].pv }], lines: [{ ...first.lines[1], score: 40 }, { ...first.lines[2], score: 10 }] });
  assert.deepEqual(s.lines.map((l) => l.split('|')[1]), ['59 %', '52 %', 'Red: King in 4'], `${tag}: ${s.lines}`);
  assert.equal(s.row, '41 %');
  assert.deepEqual(s.why, ['This move allows Red to force a King in 4 moves']);
  assert.equal(s.arrows.length, 2, `${tag}: no arrow for the refuted move`);
  // the whole position is proved lost while the search still gives White 99 %
  s = await feed({ ...first, proof: { kind: 'loss', n: 5, side: 'r', line: first.lines[1].pv }, stopped: 'proof' });
  assert.equal(parseFloat(s.bar), 100);
  assert.deepEqual([s.row, s.label], ['100 %', 'Forced win in 5'], `${tag}: the label instead of "estimate"`);
  assert.match(s.about, /Every move here lets Red force a King within 5 moves/);
  assert.ok(s.lines.length === 3 && s.lines.every((l) => l.endsWith('Red: King in 5')), `${tag}: ${s.lines}`);
  // step back, and an answer of the old search arrives late: nothing of it is drawn
  await page.evaluate(() => document.getElementById('nav-prev').click());
  await page.waitForTimeout(80);
  await page.evaluate((d) => {
    const old = window.__jobs[window.__jobs.length - 2];
    window.__worker.onmessage({ data: { type: 'analysis', id: old.id, data: d } });
    window.__feed({ ...d, posKey: 'another position' });
  }, first);
  await page.waitForTimeout(80);
  s = await seen();
  assert.deepEqual([s.label, s.row, s.lines], [null, null, []], `${tag}: nothing of another position`);
  return 'a refuted line goes down with its reason, a proof wins in the bar, the label and every line, late answers are dropped';
};

// 8. The engine's arrows and percentages wait until the analysis has settled ("Thinking…" meanwhile), and alternating
// best moves afterwards do not make the arrow flicker.
checks.settle = async ({ newPage, project, tag }) => {
  const page = await newPage({ init: FAKE_WORKER });
  await page.addInitScript(() => {
    if (!/^https?:$/.test(location.protocol)) return;
    const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
    s.analysis = { engine: true, lines: 1, arrows: true };
    localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
  });
  await openLoadedGame(page);
  const state = () =>
    page.evaluate(() => ({
      arrows: [...document.querySelectorAll('#anarrows .anarrow:not(.gone)')].map((g) => g.dataset.move),
      thinking: Boolean(document.querySelector('#an-thinking')) && document.querySelector('#an-thinking').getClientRects().length > 0,
      lines: document.querySelectorAll('#enginepanel .eline').length,
      est: Boolean(document.querySelector('#enginepanel .engest')),
      bar: !document.getElementById('evalbar').hidden,
    }));
  const one = (depth, elapsedMs, bests, score = 30) => {
    const best = bests[bests.length - 1];
    return {
      depth, nodes: 1e5, nps: 200000, elapsedMs, estimateScore: score, proof: null, proofDone: false, stopped: null, noMoves: false, linesAsked: 1,
      lines: [{ code: 0, notation: best, score, pv: [best, '+a1'] }],
      history: bests.slice(-4).map((m, i, a) => ({ depth: depth - a.length + 1 + i, move: m, score })),
    };
  };
  const early = [one(1, 20, ['+c2']), one(2, 60, ['+c2', '+e2']), one(3, 200, ['+c2', '+e2', '+c2']), one(4, 500, ['+c2', '+e2', '+c2', '+e2']), one(5, 900, ['+c2', '+e2', '+c2', '+e2', '+c2'])];
  for (const f of early) {
    await page.evaluate((d) => window.__feed(d), f);
    await page.waitForTimeout(40);
    const s = await state();
    assert.deepEqual([s.arrows.length, s.lines, s.est, s.bar], [0, 0, false, false], `${tag}: shown before settling at depth ${f.depth}: ${JSON.stringify(s)}`);
    assert.ok(s.thinking, `${tag}: no "Thinking…" at depth ${f.depth}`);
  }
  const bests = ['+c2', '+e2', '+c2', '+e2', '+c2', '+e2', '+e2'];
  await page.evaluate((d) => window.__feed(d), one(7, 1800, bests));
  await page.waitForTimeout(500);
  let s = await state();
  assert.deepEqual(s.arrows, ['+e2'], `${tag}: settled: ${JSON.stringify(s)}`);
  assert.ok(s.est && s.bar && !s.thinking && s.lines === 1, `${tag}: settled panel ${JSON.stringify(s)}`);
  for (let d = 8; d <= 13; d++) {
    bests.push(d % 2 ? '+e2' : '+c2');
    await page.evaluate((x) => window.__feed(x), one(d, 1800 + d * 300, bests));
    await page.waitForTimeout(40);
    s = await state();
    assert.deepEqual(s.arrows, ['+e2'], `${tag}: the arrow flickered at depth ${d}: ${JSON.stringify(s)}`);
  }
  return 'arrows and percentages only after settling ("Thinking…" before), no flicker on alternating best moves';
};

// 9b. The "volatile" marker: the last two depths far apart; its explanation as a tooltip and on a tap; the number stays;
// the board and the panel do not move; in every language it fits beside the number.
checks.volatile = async ({ newPage, project, tag }) => {
  const open = async (language) => {
    const p = await newPage({ init: FAKE_WORKER });
    await p.addInitScript((l) => {
      if (!/^https?:$/.test(location.protocol)) return;
      const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
      localStorage.setItem('turrifex.settings.v1', JSON.stringify({ ...s, language: l, analysis: { engine: true, lines: 1, arrows: true } }));
    }, language);
    await openLoadedGame(p);
    return p;
  };
  const page = await open('en');
  const feed = (a, b, depth = 9) =>
    page.evaluate((d) => window.__feed(d), { ...snapshot({ depth, score: (a + b) / 2 }), history: [{ depth: depth - 1, move: '+c2', score: a }, { depth, move: '+c2', score: b }] });
  await feed(-20, 30, 7);
  await page.waitForSelector('#enginepanel .engest');
  assert.equal(await page.$('#an-volatile'), null, `${tag}: calm`);
  // measured from the top of the page: a tap may scroll it
  const places = () => page.evaluate(() => ['#enginepanel', '.cell'].map((q) => document.querySelector(q).getBoundingClientRect()).map((r) => [r.x, r.y + scrollY, r.width, r.height].map(Math.round)));
  const before = await places();
  await feed(-147, 219);
  await page.waitForSelector('#an-volatile');
  assert.match(await page.textContent('#enginepanel .engest .pr'), /^\d+ %$/, `${tag}: the number is still there`);
  assert.match(await page.getAttribute('#an-volatile', 'title'), /depends on the search depth/);
  const press = () => (project.touch ? page.tap('#an-volatile') : page.click('#an-volatile'));
  await press();
  assert.match(await page.textContent('#an-volnote'), /tempo fights/);
  const note = await box(page, '#an-volnote');
  assert.ok(note.x >= 0 && note.x + note.w <= project.viewport.width && note.bottom <= project.viewport.height, `${tag}: the explanation is on the screen`);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `volatile-${tag.replace(/\W/g, '-')}.png`) });
  assert.deepEqual(await places(), before, `${tag}: nothing moved`);
  await press();
  assert.equal(await page.$('#an-volnote'), null);
  for (const lang of ['hu', 'de', 'fr', 'ru', 'es']) {
    const other = await open(lang);
    await other.evaluate((d) => window.__feed(d), { ...snapshot({ depth: 9, score: 36 }), history: [{ depth: 8, move: '+c2', score: -147 }, { depth: 9, move: '+c2', score: 219 }] });
    await other.waitForSelector('#an-volatile');
    const fit = await other.evaluate(() => {
      const v = document.getElementById('an-volatile');
      return { left: v.getBoundingClientRect().left, est: document.querySelector('#enginepanel .engest small').getBoundingClientRect().right, right: v.getBoundingClientRect().right, panel: document.getElementById('enginepanel').getBoundingClientRect().right, bar: document.querySelector('#enginepanel .hbar').getBoundingClientRect().width };
    });
    assert.ok(fit.est <= fit.left && fit.right <= fit.panel && fit.bar >= 30, `${tag}/${lang}: ${JSON.stringify(fit)}`);
    await other.close();
  }
  return 'shown when the last two depths are far apart, with its explanation on a tap, nothing moves, fits in six languages';
};

// 10. "Analyze this position" after a puzzle shows only the puzzle position: the move list starts there (labelled
// "Puzzle position"), stepping back stops there, no solution and nothing of the game appear, Copy and Download are not
// offered, and a move that only the Ko rule (the hidden history) forbids is refused and not given to the engine as a
// position without history. A loaded game still shows the whole game.
checks.puzzleRoot = async ({ newPage, project, tag }) => {
  const page = await newPage({ init: FAKE_WORKER });
  const press = (sel) => (project.touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  await solvePuzzle(page, project);
  await press('#banner [data-pz="analyze"]');
  await page.waitForSelector('.app.analysis');
  const moves = () => page.evaluate(() => [...document.querySelectorAll('#moves .amv:not(.aroot)')].map((b) => b.textContent));
  const text = () =>
    page.evaluate(() => {
      const c = document.body.cloneNode(true);
      c.querySelectorAll('script').forEach((x) => x.remove());
      return c.innerHTML;
    });
  assert.deepEqual(await moves(), [], `${tag}: moves after the puzzle position are listed`);
  assert.equal(await page.textContent('#moves .aroot'), 'Puzzle position');
  assert.ok((await page.isDisabled('#nav-prev')) && (await page.isDisabled('#nav-first')), `${tag}: stepping back from the root`);
  // the solution (1c5-d3 +b1 c5-d5#) and the game's last moves (+d3 2b2-d1) appear nowhere on the page
  for (const m of ['1c5-d3', 'c5-d5', '2b2-d1', 'a2-d5', '1d5-c5']) assert.ok(!(await text()).includes(m), `${tag}: "${m}" is on the page`);
  assert.equal(await page.$$eval('#btn-copygame, #btn-download, #bn-copygame, #bn-download', (x) => x.length), 0, `${tag}: Copy or Download offered`);
  assert.equal(await page.$$eval('#btn-playon', (x) => x.length), 1, `${tag}: Play on from here (against the computer) is offered`);
  // the engine gets the position with its history (Ko, repetition)
  const job = await page.evaluate(() => window.__jobs[window.__jobs.length - 1]);
  if (project.name === 'desktop') assert.ok(job, `${tag}: the engine did not start`);
  if (job) assert.ok(job.plies === 30 && job.prevKey, `${tag}: engine position without history ${JSON.stringify(job)}`);
  // 2d1-b2 would undo White's last move: forbidden by Ko, so not played
  const sq = (s) => press(`.cell[data-sq="${s}"] rect.sq`);
  const pick = async (from, n) => {
    await sq(from);
    if (!project.touch) return page.keyboard.press(String(n));
    for (let i = 0; i < 6; i++) {
      const c = await page.evaluate(() => (document.querySelector('#step-count b') || {}).textContent);
      if (c === undefined || Number(c) === n) break;
      await press(Number(c) > n ? '#step-down' : '#step-up');
    }
  };
  await pick('d1', 2);
  await sq('b2');
  await page.waitForTimeout(150);
  assert.deepEqual(await moves(), [], `${tag}: the Ko move was played`);
  if (await page.isVisible('#step-cancel')) await press('#step-cancel');
  await page.keyboard.press('Escape');
  // explore from the root: a move, then back to the root
  await pick('c5', 1);
  await sq('d3');
  await page.waitForFunction(() => document.querySelectorAll('#moves .amv:not(.aroot)').length === 1);
  assert.ok(!(await page.isDisabled('#nav-prev')), `${tag}: no step back after a move`);
  await press('#nav-prev');
  await page.waitForTimeout(80);
  assert.ok(await page.isDisabled('#nav-prev'), `${tag}: stepping back went past the root`);
  // a loaded game still shows the whole game, with Copy and Download
  await openLoadedGame(page);
  assert.equal((await moves()).length, 15, `${tag}: loaded game`);
  assert.equal(await page.$$eval('#moves .aroot', (x) => x.length), 0);
  return 'only the puzzle position: root label, no solution or game moves, no export, Ko from the hidden history';
};

/** A Classic 5x5 game record (Red first, repetition draw on) with these moves, for Load game. */
function gameText(moves) {
  const rows = [];
  for (let i = 0; i < moves.length; i += 2) rows.push(`${i / 2 + 1}. ${moves.slice(i, i + 2).join(' ')}`);
  return GAME_TEXT.split('\n').slice(0, 14).join('\n') + '\n' + rows.join('\n');
}
// found by a search over random games: Red to move with exactly two legal moves (a2-a1, b5-a5), and with one (e2-e1)
const TWO_MOVES = '+c1 +e2 +b3 +e4 +a2 +d5 +a4 +d3 +c4 +b5 +e1 +a1 +b2 a2-b2 +e5 b2-e2 e2-c1 +a2 +c2 e5-e4 +e2 e4-c4 +e4 +a5 c2-c1 1c1-a1 b5-a5 e1-e2 +c5 2c4-a5 +e3 e3-e2 a2-a1 c5-d5 1d5-d3 +a3 1e2-c1 +a2 1c1-a1 a3-b3 +b1 b3-b1 e2-e4 1d3-d5 +b3 +d4 d4-d5 +e2 +c2 +b5 c2-c1 1c1-c4 c4-a4 +c4'.split(' ');
const ONE_MOVE = '+d2 +e4 +e5 +b5 +e1 +b1 +a4 +b3 +c1 +a2 +c2 c2-d2 d2-a2 +d3 a2-c1 +a2 +c2 +c4 c2-c1 1c1-e1 +c2 e1-e4 +e2 +d1 +a1 +d5 +c3 c3-d3 +b2 b2-b1 a1-b1 +e1 d3-d1 +c5 +a5 e4-c5 +d3 a5-a4 +e4 1a4-a2 a2-c2 c2-e1 e5-d5 +b4 +d2 b4-a4 d2-e2 a4-c4 1e2-e4 e4-c4 2c4-b5 +a2 1d5-d3 d3-d5'.split(' ');

// 11. Engine controls and Lines: with the engine off no engine-only control is shown; as many lines as chosen, whatever
// they are worth (a King in one: that move and two others), limited only by the legal moves (two: two lines, 3 disabled;
// one: one line, 2 and 3 disabled with "No other lines in this position"); the board, the step buttons and the panel
// stay in place from one choice to the next. Real engine.
checks.lines = async ({ newPage, project, tag }) => {
  const page = await newPage();
  await page.addInitScript(() => {
    if (!/^https?:$/.test(location.protocol)) return;
    const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
    s.analysis = { engine: true, lines: 3, arrows: true };
    localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
  });
  const press = (sel) => (project.touch ? page.tap(sel, { force: true }) : page.click(sel, { force: true }));
  const offered = () =>
    page.evaluate(() => ({
      buttons: [...document.querySelectorAll('#enginepanel [data-lines]')].map((b) => (b.disabled ? 'off' : 'on')),
      note: (document.querySelector('#an-nolines') || {}).textContent || '',
      lines: [...document.querySelectorAll('#enginepanel .eline')].map((l) => (l.querySelector('.pvm') || {}).textContent),
    }));
  const visibleEngineControls = () =>
    page.evaluate(() => ['[data-lines]', '#an-arrows', '#an-run', '#an-expand', '#an-nolines', '.eline'].filter((sel) => [...document.querySelectorAll(`#enginepanel ${sel}`)].some((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')));
  // the puzzle, then Analyze: 1c5-d3 +b1 leaves Red a single King in one (c5-d5#)
  await solvePuzzle(page, project);
  await press('#banner [data-pz="analyze"]');
  await page.waitForSelector('.app.analysis');
  if (project.touch) await press('#an-expand');
  const sq = (x) => press(`.cell[data-sq="${x}"] rect.sq`);
  const pick = async (from, n) => {
    await sq(from);
    if (!project.touch) return page.keyboard.press(String(n));
    for (let i = 0; i < 6; i++) {
      const c = await page.evaluate(() => (document.querySelector('#step-count b') || {}).textContent);
      if (c === undefined || Number(c) === n) break;
      await press(Number(c) > n ? '#step-down' : '#step-up');
    }
  };
  await pick('c5', 1);
  await sq('d3');
  await page.waitForFunction(() => document.querySelectorAll('#moves .amv:not(.aroot)').length === 1);
  // White to move after 1c5-d3: every move loses, the best defences can be compared
  await page.waitForFunction(() => document.querySelector('#an-proof'), null, { timeout: 20000 });
  let o = await offered();
  assert.deepEqual(o.buttons, ['on', 'on', 'on'], `${tag}: White to move ${JSON.stringify(o)}`);
  await sq('b1');
  await page.waitForFunction(() => document.querySelectorAll('#moves .amv:not(.aroot)').length === 2);
  await page.waitForFunction(() => document.querySelector('#an-proof') && document.querySelectorAll('#enginepanel .eline').length, null, { timeout: 20000 });
  o = await offered();
  const lines = (n) => page.waitForFunction((k) => document.querySelectorAll('#enginepanel .eline').length === k && !document.querySelector('#enginepanel .epend'), n, { timeout: 20000 });
  await lines(3);
  o = await offered();
  assert.deepEqual([o.buttons, o.note], [['on', 'on', 'on'], ''], `${tag}: King in one ${JSON.stringify(o)}`);
  assert.equal(new Set(o.lines).size, 3, `${tag}: King in one: three different moves ${o.lines}`);
  assert.ok(!/much worse/.test(await page.textContent('#enginepanel')));
  // choosing 1, 2 and 3 lines moves nothing (page coordinates: a tap may scroll)
  const places = () => page.evaluate(() => ['.boardwrap', '#nav-prev', '#nav-next', '#enginepanel'].map((q) => document.querySelector(q).getBoundingClientRect()).map((r) => [r.x, r.y + scrollY, r.width, r.height].map(Math.round)));
  // off the board first: there the hint below it describes the square under the mouse, in one row instead of two
  if (!project.touch) await page.hover('#enginepanel [data-lines="3"]');
  const before = await places();
  for (const n of [1, 2, 3]) {
    await press(`#enginepanel [data-lines="${n}"]`);
    assert.deepEqual(await places(), before, `${tag}: ${n} lines, at once`);
    await lines(n);
    assert.deepEqual(await places(), before, `${tag}: ${n} lines`);
  }
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `lines-${tag.replace(/\W/g, '-')}.png`) });
  // the engine off: no engine-only control at all; on again: back
  await press('label:has(> #an-engine)');
  await page.waitForTimeout(100);
  assert.deepEqual(await visibleEngineControls(), [], `${tag}: engine off`);
  await press('label:has(> #an-engine)');
  await page.waitForSelector('#enginepanel [data-lines]', { state: 'attached' });
  await openLoadedGame(page, gameText(TWO_MOVES));
  await lines(2);
  o = await offered();
  assert.deepEqual([o.buttons, o.note, new Set(o.lines).size], [['on', 'on', 'off'], '', 2], `${tag}: two legal moves ${JSON.stringify(o)}`);
  await openLoadedGame(page, gameText(ONE_MOVE));
  await lines(1);
  o = await offered();
  assert.deepEqual([o.buttons, o.note], [['on', 'off', 'off'], 'No other lines in this position'], `${tag}: one legal move ${JSON.stringify(o)}`);
  return 'engine off hides its controls; as many lines as chosen (King in one, two and one legal moves), nothing moves';
};

// 9. The person's own arrows and circles: mouse right-drag and right click on a desktop, the pencil (drag, tap) on a
// phone; the same again removes it; kept per position while stepping away and back; shown together with the engine's
// arrows; Clear drawings; no moves while drawing; touch targets of 44 px.
checks.draw = async ({ newPage, project, tag }) => {
  const page = await newPage({ init: FAKE_WORKER });
  await page.addInitScript(() => {
    if (!/^https?:$/.test(location.protocol)) return;
    const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
    s.analysis = { engine: true, lines: 1, arrows: true };
    localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
  });
  await openLoadedGame(page);
  await page.evaluate((d) => window.__feed(d), snapshot({ depth: 8, n: 1, stopped: 'done' }));
  const centre = (sq) => page.evaluate((x) => {
    const r = document.querySelector(`.cell[data-sq="${x}"] rect.sq`).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sq);
  const drawn = () => page.evaluate(() => ({
    arrows: [...document.querySelectorAll('#andraw .uarrow')].map((e) => e.dataset.move).sort(),
    circles: [...document.querySelectorAll('#andraw .ucircle')].map((e) => e.dataset.sq).sort(),
    engine: document.querySelectorAll('#anarrows .anarrow:not(.gone)').length,
    moves: document.querySelectorAll('#moves .amv').length,
    selecting: document.querySelector('.app').classList.contains('selecting'),
  }));
  // a gesture as the page sees it: pointerdown on the board, pointerup where it ends (touch or the right mouse button)
  const gesture = (from, to, { touch = false } = {}) =>
    page.evaluate(([a, b, t]) => {
      const opt = (p) => ({ bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: t ? 7 : 1, pointerType: t ? 'touch' : 'mouse', button: t ? 0 : 2, buttons: t ? 1 : 2, isPrimary: true });
      document.elementFromPoint(a.x, a.y).dispatchEvent(new PointerEvent('pointerdown', opt(a)));
      document.elementFromPoint(b.x, b.y).dispatchEvent(new PointerEvent('pointerup', opt(b)));
      if (t) document.elementFromPoint(b.x, b.y).dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: b.x, clientY: b.y }));
    }, [from, to, touch]);
  const c3 = await centre('c3');
  const d4 = await centre('d4');
  const e5 = await centre('e5');
  const before = (await drawn()).moves;
  if (project.name === 'desktop') {
    // real mouse: drag with the right button, then a right click
    await page.mouse.move(c3.x, c3.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(d4.x, d4.y, { steps: 4 });
    await page.mouse.up({ button: 'right' });
    await page.mouse.click(e5.x, e5.y, { button: 'right' });
  } else {
    const pen = await box(page, '#btn-anpen');
    assert.ok(pen.w >= 44 && pen.h >= 44, `${tag}: pencil ${pen.w}x${pen.h}`);
    await page.tap('#btn-anpen');
    assert.match(await page.textContent('#hint'), /^Drawing:/, `${tag}: drawing hint`);
    await gesture(c3, d4, { touch: true });
    await page.tap('.cell[data-sq="e5"] rect.sq', { force: true });
  }
  await page.waitForTimeout(80);
  let d = await drawn();
  assert.deepEqual([d.arrows, d.circles], [['c3>d4'], ['e5']], `${tag}: drawn ${JSON.stringify(d)}`);
  assert.equal(d.engine, 1, `${tag}: the engine's arrow is not shown with the drawings`);
  assert.equal(d.moves, before, `${tag}: drawing made a move`);
  assert.ok(!d.selecting, `${tag}: drawing selected a tower`);
  const colours = await page.evaluate(() => [getComputedStyle(document.querySelector('#andraw .uarrow')).stroke, getComputedStyle(document.querySelector('#anarrows .anarrow line:not(.ahalo), #anarrows .anarrow path:not(.ahalo)')).stroke]);
  assert.notEqual(colours[0], colours[1], `${tag}: same colour as the engine's arrows`);
  // the same circle again removes it
  if (project.name === 'desktop') await page.mouse.click(e5.x, e5.y, { button: 'right' });
  else await page.tap('.cell[data-sq="e5"] rect.sq', { force: true });
  await page.waitForTimeout(60);
  assert.deepEqual((await drawn()).circles, [], `${tag}: the circle was not removed`);
  // stepping away and back keeps them
  if (project.name === 'phone') await page.tap('#btn-anpen'); // pencil off: normal again
  const press = (sel) => (project.touch ? page.tap(sel) : page.click(sel));
  await press('#nav-prev');
  await page.waitForTimeout(60);
  assert.deepEqual((await drawn()).arrows, [], `${tag}: drawings shown on another position`);
  await press('#nav-next');
  await page.waitForTimeout(60);
  assert.deepEqual((await drawn()).arrows, ['c3>d4'], `${tag}: drawings lost after stepping back`);
  const clear = await box(page, '#btn-anclear');
  if (project.name === 'phone') assert.ok(clear.w >= 44 && clear.h >= 44, `${tag}: clear ${clear.w}x${clear.h}`);
  await press('#btn-anclear');
  await page.waitForTimeout(60);
  d = await drawn();
  assert.deepEqual([d.arrows, d.circles], [[], []], `${tag}: Clear drawings`);
  assert.ok(await page.isDisabled('#btn-anclear'), `${tag}: Clear drawings enabled with nothing drawn`);
  // the pencil on a desktop too (touch screens on laptops): a left drag draws, a click on a tower does not select it
  if (project.name === 'desktop') {
    await page.click('#btn-anpen');
    await page.mouse.move(d4.x, d4.y);
    await page.mouse.down();
    await page.mouse.move(c3.x, c3.y, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(60);
    d = await drawn();
    assert.deepEqual(d.arrows, ['d4>c3'], `${tag}: pencil with the mouse ${JSON.stringify(d)}`);
    assert.ok(!d.selecting && d.moves === before, `${tag}: the pencil let a move through`);
    await page.click('#btn-anpen');
  }
  return 'own arrows and circles (green), toggled, per position, with the engine arrows, Clear drawings, no moves while drawing';
};

// 12. The hint under the board changes with the square under the mouse: the board, the step buttons and the engine panel
// stay exactly in place when the mouse goes onto the board and off it, on both kinds of analysis board, in every language;
// on the desktop in narrower windows too, where the texts need more rows.
checks.hint = async ({ newPage, project, tag }) => {
  const sizes = project.name === 'desktop' ? [project.viewport, { width: 1101, height: 700 }, { width: 900, height: 800 }] : [project.viewport];
  let moves = 0;
  let rows = 0;
  for (const language of ['en', 'hu', 'de', 'fr', 'ru', 'es']) {
    const page = await newPage({ init: FAKE_WORKER });
    await page.addInitScript((l) => {
      if (!/^https?:$/.test(location.protocol)) return;
      const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
      localStorage.setItem('turrifex.settings.v1', JSON.stringify({ ...s, language: l, analysis: { engine: true, lines: 3, arrows: true } }));
    }, language);
    const check = async (where, watch) => {
      for (const size of sizes) {
        await page.setViewportSize(size);
        await page.mouse.move(1, 1);
        await page.waitForTimeout(80);
        // in page coordinates: hovering may scroll, which is not a layout change
        const look = () => page.evaluate((sels) => ({
          boxes: sels.map((q) => document.querySelector(q).getBoundingClientRect()).map((r) => [r.x + scrollX, r.y + scrollY, r.width, r.height]),
          text: document.getElementById('hint').textContent,
          height: document.getElementById('hintbox').getBoundingClientRect().height,
          fits: document.getElementById('hint').getBoundingClientRect().height,
        }), watch);
        const off = await look();
        assert.ok(off.height >= 40, `${tag}/${language} ${where}: two rows, ${off.height} px`);
        if (project.name === 'desktop') assert.ok(off.fits <= off.height + 0.5, `${tag}/${language}: the text fits`);
        rows = Math.max(rows, Math.round(off.fits / 20.3));
        const at = `${tag}/${language} ${where} ${size.width} px`;
        for (const sq of ['a1', 'd3', 'c5']) {
          const cell = page.locator(`.cell[data-sq="${sq}"] rect.sq`);
          await cell.scrollIntoViewIfNeeded();
          const r = await cell.boundingBox();
          await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
          const on = await look();
          assert.notEqual(on.text, off.text, `${at}: ${sq} is described`);
          assert.deepEqual(on.boxes, off.boxes, `${at}: mouse on ${sq}`);
          await page.mouse.move(1, 1);
          const back = await look();
          assert.equal(back.text, off.text, `${at}: the mouse is off the board`);
          assert.deepEqual(back.boxes, off.boxes, `${at}: mouse off ${sq}`);
          moves++;
        }
      }
    };
    await openLoadedGame(page);
    const step = project.name === 'phone' ? ['#nav-prev', '#nav-next'] : ['#nav-first', '#nav-prev', '#nav-next', '#nav-last'];
    await check('loaded game', ['.boardwrap', ...step, '#enginepanel']);
    // opened from a puzzle the right column is shorter than the board's and centred beside it (the 9 px of the report)
    await page.setViewportSize(project.viewport);
    await solvePuzzle(page, project);
    await (project.touch ? page.tap('#banner [data-pz="analyze"]', { force: true }) : page.click('#banner [data-pz="analyze"]', { force: true }));
    await page.waitForSelector('.app.analysis');
    await check('from a puzzle', ['.boardwrap', ...step, '#enginepanel']);
    await page.close();
  }
  return `${moves} times onto the board and off it in six languages (up to ${rows} rows of text): nothing moves`;
};

// 9. Game review (ANALYSIS.md, "Game review"), with the real engine in the worker: a stored self-play game
// (test/fixtures/review-game.txt) is reviewed; the symbols in the move list (and the phones' Moves strip), the summary,
// the badge, Previous / Next mistake, Show better move, Show the line, Cancel; and the board, the step buttons and
// the panels do not move while the results arrive. The review is deterministic, so the marks are known.
const REVIEW_GAME = fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'review-game.txt'), 'utf8');
// the marked moves of that game (ply: kind), as the review gives them on every device
const REVIEW_MARKS = { 15: 'inaccuracy', 16: 'inaccuracy', 19: 'inaccuracy', 20: 'blunder', 25: 'mistake', 27: 'blunder', 33: 'allowed' };
checks.review = async ({ newPage, project, tag }) => {
  const page = await newPage({
    init: () => {
      if (!/^https?:$/.test(location.protocol)) return;
      const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
      s.analysis = { engine: true, lines: 1, arrows: true };
      localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
    },
  });
  await openLoadedGame(page, REVIEW_GAME);
  await page.evaluate(() => document.getElementById('nav-prev').click()); // the last position is over: no engine there
  const phone = project.name === 'phone';
  // phones: the review strip under the board (Review game, then the counts and the jumps); the panel opens from it as a
  // bottom sheet. Desktop: the panel in its own column left of the board.
  const watch = phone ? ['.boardwrap', '#nav-prev', '#nav-next', '#moves-toggle', '#enginepanel', '#reviewstrip'] : ['.boardwrap', '#nav-first', '#nav-prev', '#nav-next', '#nav-last', '#enginepanel', '#moves', '#reviewpanel'];
  const R = phone ? 'rs' : 'rv'; // the strip's buttons on phones, the panel's on the desktop
  // in page coordinates: clicking a button below the screen scrolls the page, which is not a layout change
  const boxes = () =>
    page.evaluate((sels) =>
      sels.map((sel) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { x: r.x + window.scrollX, y: r.y + window.scrollY, w: r.width, h: r.height };
      }), watch);
  const same = (a, b, label) => {
    watch.forEach((sel, i) => {
      for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(a[i][k] - b[i][k]) < 0.5, `${tag} ${label}: ${sel} ${k} ${a[i][k]} -> ${b[i][k]}`);
    });
  };
  const noSideways = async (label) => {
    const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(o <= 0, `${tag} ${label}: ${o} px of sideways scrolling`);
  };
  const before = await boxes();
  await noSideways('before');
  // Cancel first: the button comes back, nothing is marked, the engine runs again
  await page.evaluate((r) => document.getElementById(`${r}-run`).click(), R);
  await page.waitForSelector(`#${R}-cancel`);
  assert.equal(await page.evaluate(() => (document.getElementById('an-block') || {}).textContent || ''), 'The engine is paused during the game review');
  await page.evaluate((r) => document.getElementById(`${r}-cancel`).click(), R);
  await page.waitForSelector(`#${R}-run`);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#moves .rvsym').count(), 0, `${tag}: marks after Cancel`);
  assert.equal(await page.locator('#an-block').count(), 0, `${tag}: the engine did not come back after Cancel`);
  same(before, await boxes(), 'after Cancel');
  // the review: the layout stays while the results arrive
  const t0 = Date.now();
  await page.evaluate((r) => document.getElementById(`${r}-run`).click(), R);
  let polls = 0;
  while (await page.locator(`#${R}-cancel`).count()) {
    same(before, await boxes(), `while reviewing (${polls})`);
    polls++;
    await page.waitForTimeout(150);
    assert.ok(Date.now() - t0 < 120000, `${tag}: the review did not finish in 2 minutes`);
  }
  const ms = Date.now() - t0;
  await page.waitForSelector(phone ? '#rs-sum' : '#rv-sum');
  same(before, await boxes(), 'after the review');
  await noSideways('after the review');
  // the symbols in the move list: exactly the known marks
  const marked = await page.evaluate(() =>
    [...document.querySelectorAll('#moves .amv.rvmarked')].map((b) => ({ node: Number(b.dataset.node), kind: [...b.querySelector('.rvsym').classList].find((c) => c.startsWith('rv-')), sym: b.querySelector('.rvsym').textContent, title: b.title })),
  );
  const want = Object.entries(REVIEW_MARKS).map(([ply, kind]) => ({ node: Number(ply), kind: kind === 'allowed' ? 'rv-king' : `rv-${kind}` }));
  assert.deepEqual(marked.map(({ node, kind }) => ({ node, kind })), want, `${tag}: marked moves`);
  for (const m of marked) {
    if (m.kind === 'rv-king') assert.equal(m.sym, '', `${tag}: the crown is an icon`);
    else assert.equal(m.sym, { 'rv-inaccuracy': '?!', 'rv-mistake': '?', 'rv-blunder': '??' }[m.kind]);
    assert.match(m.title, /Inaccuracy|Mistake|Blunder|forced King/, `${tag}: no words in the title`);
  }
  assert.equal(await page.evaluate((sel) => document.querySelector(sel).textContent.replace(/\s+/g, ''), phone ? '#rs-sum .rvsum' : '#rv-sum'), '?!2?1??11?!1?0??10');
  // Next mistake from the start, then Previous
  await page.evaluate(() => document.getElementById('nav-first').click());
  const at = () => page.evaluate(() => Number(document.querySelector('#moves .amv.cur') ? document.querySelector('#moves .amv.cur').dataset.node : 0));
  await page.click(`#${R}-next`);
  assert.equal(await at(), 15);
  await page.click(`#${R}-next`);
  assert.equal(await at(), 16);
  await page.click(`#${R}-next`);
  await page.click(`#${R}-next`);
  assert.equal(await at(), 20);
  await page.click(`#${R}-prev`);
  assert.equal(await at(), 19);
  // phones: the rest is in the details sheet, opened from the counts in the strip
  if (phone) {
    await page.click('#rs-sum');
    await page.waitForSelector('#reviewpanel.open #rv-mark');
  }
  // on a marked move: the badge on its destination square, its words in the panel; on phones the symbol in the strip
  assert.equal(await page.evaluate(() => document.querySelector('#anreview .rvbadge').dataset.kind), 'inaccuracy');
  assert.match(await page.textContent('#rv-mark'), /Inaccuracy: the estimated chance fell \d+ points/);
  if (phone) assert.equal(await page.evaluate(() => document.querySelector('#mcur .rvsym').textContent), '?!');
  same(before, await boxes(), 'on a marked move');
  // Show better move: one move back, the engine's preferred move as the only arrow
  await page.click('#rv-better');
  assert.equal(await at(), 18);
  const arrows = await page.evaluate(() => [...document.querySelectorAll('#anarrows g.anarrow:not(.gone)')].map((g) => g.dataset.move));
  assert.equal(arrows.length, 1, `${tag}: arrows ${arrows}`);
  assert.match(await page.textContent('#rv-mark'), new RegExp(`The engine prefers ${arrows[0].replace(/[+]/g, '\\+')}`));
  // the proven mark: the crown, Show the line adds a variation
  await page.click('#rv-next');
  await page.click('#rv-next');
  await page.click('#rv-next');
  assert.equal(await at(), 25);
  await page.click('#rv-next');
  assert.equal(await at(), 27);
  await page.click('#rv-next');
  assert.equal(await at(), 33);
  assert.equal(await page.evaluate(() => document.querySelector('#anreview .rvbadge').dataset.kind), 'allowed');
  assert.match(await page.textContent('#rv-mark'), /Allowed a forced King in \d moves?/);
  assert.equal(await page.locator('#rv-next').isDisabled(), true, `${tag}: no mark after the last`);
  const vars = () => page.locator('#moves .amv.var').count();
  const v0 = await vars();
  await page.click('#rv-line');
  await page.waitForTimeout(100);
  assert.ok((await vars()) > v0 || (await at()) === 34, `${tag}: Show the line added nothing`);
  // the legend
  await page.click('#rv-help');
  assert.match(await page.textContent('#rv-legend'), /Inaccuracy.*15 to 24 points.*Mistake.*25 to 34.*Blunder.*35 points or more.*Allowed a forced King.*Missed a forced King.*up to 3 moves/s);
  await page.click('#rv-legclose');
  assert.equal(await page.locator('#rv-legend').count(), 0);
  // a click on the graph goes to that move
  const g = await box(page, '#rv-graph');
  await page.mouse.click(g.x + g.w * 0.5, g.y + g.h / 2);
  assert.equal(await at(), 19, `${tag}: graph click`);
  same(before, await boxes(), 'at the end');
  // touch targets on phones
  if (phone) {
    for (const sel of ['#rv-prev', '#rv-next', '#rv-better', '#rv-line', '#rv-help', '#rv-close', '#rs-sum', '#rs-prev', '#rs-next']) {
      const b = await box(page, sel);
      assert.ok(b.w >= 44 && b.h >= 44, `${tag}: ${sel} is ${b.w}x${b.h}`);
    }
  }
  return `reviewed in ${ms} ms, ${polls} checks while it ran; marks, summary, jumps, badge, better move, line, legend, graph`;
};

// the game of puzzle 930c8df7f0 up to its position: Red to move, White forces a King in 6
const KING_IN_6 = '+b4 +b3 +a1 +b5 +d5 b3-b4 +a4 b4-a4 +a2 +a5 +b4 b5-b4 +c4 a5-a4 1b4-c4 +c2 b4-c4 +b4 2a4-c2 +c3 +b2 1c2-b4 1a4-b4 c3-c4 2b4-c2 2c2-a4 +c3 a4-c3'.split(' ');

// 13. A forced King (tester report, December 2026: 1 % / 99 % "estimate" beside "White: King in 6"). Real engine: in every
// state of the page, "King in n" on line 1, 0 / 100 % and "Forced win in n" appear together or not at all; the label fits
// into the panel in all six languages.
checks.king = async ({ newPage, project, tag }) => {
  if (project.touch) return kingLabelFits(newPage, tag); // a phone's shorter limits need not reach this King
  const page = await newPage();
  await openLoadedGame(page, gameText(KING_IN_6));
  await page.evaluate(() => {
    if (!document.getElementById('an-engine').checked) document.getElementById('an-engine').click();
    window.__seen = new Set();
    const look = () => {
      const row = document.querySelector('#enginepanel .engest');
      if (!row) return;
      const line = document.querySelector('#enginepanel .eline:not(.lost) .eev');
      window.__seen.add([row.querySelector('.pr').textContent, row.querySelector('small').textContent, line ? line.textContent : '-', document.getElementById('evalbar').firstChild.style.height].join('|'));
    };
    new MutationObserver(look).observe(document.getElementById('enginepanel'), { childList: true, subtree: true });
  });
  await page.waitForSelector('#an-proof', { timeout: 60000, state: 'attached' });
  const seen = await page.evaluate(() => [...window.__seen]);
  for (const x of seen) {
    const [red, word, line, bar] = x.split('|');
    if (word === 'estimate') assert.ok(/^\d+ %$/.test(line) && red !== '0 %' && red !== '100 %', `${tag}: ${x}`);
    else assert.deepEqual([red, word, line, parseFloat(bar)], ['0 %', 'Forced win in 6', 'White: King in 6', 0], `${tag}: ${x}`);
  }
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `king-${tag.replace(/\W/g, '-')}.png`) });
  return `${seen.length} states of the row, one proof; ${await kingLabelFits(newPage, tag)}`;
};

/** "Forced win in N" beside the bar, in the six languages, with a proof from a stand-in worker. */
async function kingLabelFits(newPage, tag) {
  for (const lang of ['hu', 'de', 'fr', 'ru', 'es', 'en']) {
    const page = await newPage({ init: FAKE_WORKER });
    await page.addInitScript((language) => {
      if (!/^https?:$/.test(location.protocol)) return;
      const s = JSON.parse(localStorage.getItem('turrifex.settings.v1') || '{}');
      localStorage.setItem('turrifex.settings.v1', JSON.stringify({ ...s, language, analysis: { engine: true, lines: 3, arrows: true } }));
    }, lang);
    await openLoadedGame(page, GAME_TEXT);
    const d = snapshot({ score: -700 });
    await page.evaluate((x) => window.__feed(x), { ...d, refuted: [], stopped: 'proof', proof: { kind: 'loss', n: 6, side: 'r', line: d.lines[0].pv } });
    await page.waitForSelector('#an-proof', { state: 'attached' });
    const fit = await page.evaluate(() => {
      const box = (sel) => document.querySelector(sel).getBoundingClientRect();
      const e = document.getElementById('an-proof');
      return { right: box('#enginepanel').right - box('#an-proof').right, bar: box('#enginepanel .hbar').width, height: box('#an-proof').height, text: e.textContent, cut: e.scrollWidth > e.clientWidth + 1 };
    });
    assert.ok(fit.right >= 0 && fit.bar >= 20 && fit.height <= 24 && !fit.cut, `${tag}: ${lang} ${JSON.stringify(fit)}`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `king-${lang}-${tag.replace(/\W/g, '-')}.png`) });
  }
  return 'the label fits in six languages';
}

let BASE = '';

async function main() {
  const server = await serve();
  BASE = `http://127.0.0.1:${server.address().port}`;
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
    for (const project of PROJECTS) {
      for (const [name, fn] of Object.entries(checks)) {
        if (ONLY && !ONLY.includes(name)) continue;
        const ctxOptions = {
          viewport: project.viewport,
          hasTouch: project.touch,
          ...(project.touch && engine !== 'firefox' ? { isMobile: true, deviceScaleFactor: 2 } : {}),
        };
        const ctx = await browser.newContext(ctxOptions);
        await ctx.addInitScript(SETTINGS);
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const tag = `${engine}/${project.name}/${name}`;
        const extra = [];
        // a page in a context of its own: fresh (first visit, the name window opens) and/or with an init script
        const newPage = async ({ fresh = false, init = null } = {}) => {
          const c = await browser.newContext(ctxOptions);
          extra.push(c);
          if (!fresh) await c.addInitScript(SETTINGS);
          if (init) await c.addInitScript(init);
          const p = await c.newPage();
          p.on('pageerror', (e) => errors.push(e.message));
          return p;
        };
        try {
          const what = await fn({ page, ctx, newPage, engine, project, tag });
          assert.deepEqual(errors, [], `${tag}: page errors: ${errors.join(" | ")}`);
          console.log(`ok - ${tag}: ${what}`);
          results.push(tag);
        } catch (e) {
          console.log(`not ok - ${tag}: ${e.message}`);
          failures.push(`${tag}: ${e.message}`);
        }
        for (const c of extra) await c.close();
        await ctx.close();
      }
    }
    await browser.close();
  }
  server.close();
  console.log(`\n${results.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

module.exports = { checks, setHeight, box };
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
