// Browser test of the phone interface against a running local server. Not part of `npm test` (needs a browser).
//   once:        npm install --no-save playwright && npx playwright install chromium webkit
//   terminal 1:  npm run dev:e2e
//   terminal 2:  npm run test:e2e:mobile            (PROFILES=pixel5,phone360 to run some only; WEBKIT=required to fail
//                                                    when WebKit is not installed instead of skipping it)
// Profiles ("projects"), all with touch: a Chromium phone (Pixel 5), a WebKit iPhone (iPhone 13), a small Chromium
// phone at 360 x 640, and a landscape Chromium phone at 844 x 390.
// On every screen and window: no sideways scrolling (document.documentElement.scrollWidth <= window.innerWidth),
// windows and sheets no taller than the screen, every tap target at least 44 x 44 CSS px. Then, by touch: a full local
// move with the disk stepper, the Moves sheet, a result card, a game against the computer (the inline worker under
// the content security policy), a puzzle (its opening animation skipped by a tap) solved, the Home button, the lobby, an online game's waiting screen, Report and Delete.
// The name popup's text box has a font size of at least 16 px. The small phone also checks Russian, German and
// Hungarian (the longest texts), and that the board, both clocks and both reserves fit without scrolling.
const assert = require('node:assert/strict');
const playwright = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8787';
const { devices } = playwright;
const PIXEL_UA = devices['Pixel 5'].userAgent;
const ALL_PROFILES = [
  { name: 'pixel5', engine: 'chromium', device: devices['Pixel 5'], portrait: true },
  { name: 'iphone13', engine: 'webkit', device: devices['iPhone 13'], portrait: true },
  { name: 'phone360', engine: 'chromium', device: { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: PIXEL_UA }, portrait: true, langs: ['ru', 'de', 'hu'] },
  { name: 'landscape', engine: 'chromium', device: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: devices['Pixel 5 landscape'].userAgent }, portrait: false },
];
const wanted = process.env.PROFILES ? process.env.PROFILES.split(',') : null;
const PROFILES = ALL_PROFILES.filter((p) => !wanted || wanted.includes(p.name));
const PUZZLE = '15130b1802'; // easy, win in 2: 1c5-d3 (one disk of two: needs the stepper), +b1, c5-d5#

/** Everything about the screen as it is now: overflow, the open window's size, the tap targets that are too small. */
function inspect() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01;
  };
  // the topmost layer: an open window, else the result card or waiting screen, else the Moves sheet, else the page
  const layer = document.querySelector('.overlay:not([hidden])') || document.querySelector('.banner:not([hidden])') || document.querySelector('.movespanel.open') || document.body;
  const sheet = layer === document.body ? null : layer.matches('.overlay, .banner') ? layer.querySelector('.card, .bcard') : layer;
  const box = sheet ? sheet.getBoundingClientRect() : null;
  const small = [];
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().replace(/\s+/g, '.') : '') + ` "${(el.textContent || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 24)}"`;
  const targets = layer.querySelectorAll('button, a[href], input:not([type="radio"]):not([type="checkbox"]), textarea, select, .seg label, label.check, label.opt, label.filebtn');
  for (const el of targets) {
    if (!visible(el)) continue;
    if (el.matches('a') && el.closest('p, li, td')) continue; // a link inside a sentence (WCAG's inline exception)
    if (layer === document.body && el.closest('.overlay, .banner, .movespanel.open')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) small.push(`${name(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return { vw, vh, sw: document.documentElement.scrollWidth, sheet: box && { top: box.top, bottom: box.bottom, height: box.height }, small };
}

async function main() {
  const errors = [];
  const step = (s) => console.log('ok -', s);
  const { gameRecordFrom, exportGameText } = await import('../src/game-record.js');
  const gameText = exportGameText(gameRecordFrom({ config: { mode: 'sixth', size: 5 }, moves: ['+c3', '+c4', 'c3-c4', '+c1', '1c4-c1'], result: null, date: '2026-12-18' }));
  const classicText = exportGameText(gameRecordFrom({ config: { mode: 'basic', size: 5 }, moves: ['+c3', '+c4', '+b2'], result: null, date: '2026-12-18' }));
  const skipped = [];

  for (const prof of PROFILES) {
    let browser;
    try {
      browser = await playwright[prof.engine].launch();
    } catch (e) {
      if (process.env.WEBKIT === 'required' || prof.engine !== 'webkit') throw e;
      skipped.push(`${prof.name}: ${prof.engine} is not installed (npx playwright install ${prof.engine})`);
      console.log(`SKIPPED - ${prof.name}: ${prof.engine} is not installed`);
      continue;
    }
    const contexts = [];
    const page = async (who, lang, { fresh = false } = {}) => {
      const ctx = await browser.newContext({ ...prof.device });
      contexts.push(ctx);
      // record Screen Wake Lock requests and releases (a stand-in where the browser has none), and the Share sheet
      await ctx.addInitScript(() => {
        window.__wake = { held: 0, requests: 0 };
        const sentinel = () => {
          const listeners = [];
          const s = {
            released: false,
            release() { if (!s.released) { s.released = true; window.__wake.held--; listeners.forEach((f) => f()); } return Promise.resolve(); },
            addEventListener(type, f) { if (type === 'release') listeners.push(f); },
          };
          return s;
        };
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request() { window.__wake.requests++; window.__wake.held++; return Promise.resolve(sentinel()); } } });
        navigator.share = (data) => { window.__shared = data; return Promise.resolve(); };
      });
      if (!fresh) {
        await ctx.addInitScript((l) => {
          if (!localStorage.getItem('turrifex.settings.v1')) localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: l }));
        }, lang);
      }
      const p = await ctx.newPage();
      const tag = `${prof.name}/${who}`;
      p.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
      p.on('console', (m) => {
        if (m.type() === 'error' && !/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) errors.push(`${tag} console: ${m.text()}`);
      });
      p.on('request', (r) => {
        const u = new URL(r.url());
        if (/^(https?|wss?):$/.test(u.protocol) && u.host !== new URL(BASE).host) errors.push(`${tag}: request to another host: ${u.host}`);
      });
      return p;
    };
    /** No sideways scrolling, the open window or sheet fits the screen, tap targets of at least 44 px. */
    const check = async (p, label) => {
      await p.waitForTimeout(80);
      const r = await p.evaluate(inspect);
      const where = `${prof.name} ${label}`;
      assert.ok(r.sw <= r.vw, `${where}: page is ${r.sw} px wide on a ${r.vw} px screen`);
      if (r.sheet) assert.ok(r.sheet.height <= r.vh + 0.5 && r.sheet.top >= -0.5 && r.sheet.bottom <= r.vh + 0.5, `${where}: window ${Math.round(r.sheet.height)} px high on a ${r.vh} px screen`);
      assert.deepEqual(r.small, [], `${where}: tap targets smaller than 44 x 44 px`);
    };
    const tapSq = (p, sq) => p.tap(`.cell[data-sq="${sq}"]`);
    const tapRadio = (p, name, value) => p.tap(`label:has(> input[name="${name}"][value="${value}"])`);
    const moves = (p) => p.$$eval('#moves .mv:not(.pzlast)', (els) => els.map((e) => e.textContent).join(' '));
    const menu = async (p, id) => {
      await p.tap('#btn-menu');
      await p.tap(id);
    };
    /** The disk stepper to `n` disks (the tower is selected). */
    const stepTo = async (p, n) => {
      for (let k = 0; k < 9; k++) {
        const now = Number(await p.textContent('#step-count b'));
        if (now === n) return;
        await p.tap(now > n ? '#step-down' : '#step-up');
      }
      throw new Error('stepper did not reach ' + n);
    };

    // ---- first visit: the name popup (16 px text box, so iOS does not zoom in)
    const N = await page('first', 'en', { fresh: true });
    await N.goto(BASE + '/');
    await N.waitForSelector('#namepop:not([hidden])');
    assert.ok(parseFloat(await N.$eval('#popName', (el) => getComputedStyle(el).fontSize)) >= 16, 'name box font size');
    await check(N, 'name popup');
    await N.tap('#namepop-close');
    step(`${prof.name}: the name popup fits, its text box is 16 px`);

    for (const lang of ['en', ...(prof.langs || [])]) {
      const P = await page('main-' + lang, lang);
      await P.goto(BASE + '/');
      await P.waitForSelector('.app.home');
      await check(P, `${lang} front page`);
      if (prof.portrait) assert.ok(await P.isHidden('.boardwrap'), 'no decorative board on the phone front page');
      await P.tap('#btn-menu');
      await check(P, `${lang} menu`);
      await P.tap('#btn-menu');
      for (const kind of ['classic', 'marathon', 'computer', 'local']) {
        await P.tap(`[data-home="${kind}"]`);
        await P.waitForSelector('#newgame:not([hidden])');
        await check(P, `${lang} window ${kind}`);
        await P.tap('#newgame-close');
      }
      await P.tap('[data-home="local"]');
      await tapRadio(P, 'tpreset', 'custom');
      await check(P, `${lang} custom time`);
      await P.tap('#btn-loadgame');
      await check(P, `${lang} load game`);
      await P.fill('#loadText', gameText);
      await P.tap('#btn-load');
      await P.waitForSelector('.app.analysis'); // a loaded game opens on the analysis board
      await check(P, `${lang} analysis board`);
      assert.ok(await P.isVisible('#an-block'), 'Marathon: the engine is for Classic games only');
      await menu(P, '#btn-settings');
      await check(P, `${lang} settings`);
      await P.tap('#btn-gamesettings');
      await check(P, `${lang} game settings`);
      await P.tap('#gamesettings-back');
      await P.tap('#settings-close');
      await menu(P, '#btn-rules');
      await check(P, `${lang} rules`);
      await P.tap('#rules-close');
      if (lang === 'en') {
        // the engine on a phone (ANALYSIS.md): off by default; switched on, a strip under the board with one line and
        // its arrow; expanded, all of it; a line's move goes into the move tree in the Moves sheet
        await P.tap('#btn-home');
        await P.tap('[data-home="local"]');
        await P.tap('#btn-loadgame');
        await P.fill('#loadText', classicText);
        await P.tap('#btn-load');
        await P.waitForSelector('.app.analysis');
        assert.equal(await P.isChecked('#an-engine'), false, 'touch device: the engine is off by default');
        assert.equal(await P.$$eval('#enginepanel .eline', (els) => els.length), 0);
        assert.equal(await P.textContent('#an-block'), 'The engine is off');
        await P.tap('label:has(> #an-engine)');
        await P.waitForSelector('#enginepanel .eline.l1 .pvm');
        assert.equal(await P.$$eval('#enginepanel .eline', (els) => els.length), 1);
        assert.equal(await P.$$eval('#anarrows .anarrow', (els) => els.length), 1);
        await check(P, 'en engine strip');
        await P.tap('#an-expand');
        await check(P, 'en engine strip expanded');
        if ((await P.textContent('#an-run')) === 'Stop') await P.tap('#an-run'); // the lines stay as they are now
        assert.equal(await P.textContent('#an-run'), 'Analyse');
        const first = await P.textContent('#enginepanel .eline.l1 .pvm');
        await P.tap('#enginepanel .eline.l1 .pvm >> nth=0');
        await P.tap('#moves-toggle');
        await P.waitForSelector('.movespanel.open');
        const treeText = await P.innerText('#moves .atree');
        assert.ok(treeText.includes(first), `the line's move ${first} is in the tree: ${treeText}`);
        await check(P, 'en analysis Moves sheet');
        await P.tap('#sheetback', { position: { x: 20, y: 20 } });
        await P.waitForSelector('#enginepanel .eline.l1 .pvm'); // the new position is analysed at once
        step(`${prof.name}: the engine on a phone: off by default, one line and an arrow when on, Stop, its move into the tree`);
      }

      // a timed local game: everything that matters is on screen without scrolling
      await P.tap('#btn-home');
      await P.tap('[data-home="local"]');
      await tapRadio(P, 'mode', 'sixth');
      await tapRadio(P, 'tpreset', '5+3');
      await P.tap('#btn-start');
      await P.waitForSelector('.clock');
      await check(P, `${lang} game`);
      await P.waitForFunction(() => window.__wake.held === 1); // a timed game keeps the screen on
      const fit = await P.evaluate(() => {
        const vh = window.innerHeight;
        const els = [document.querySelector('.boardwrap'), ...document.querySelectorAll('.pside.prow .clock'), ...document.querySelectorAll('.pside.prow .rrow')];
        return els.map((el) => el.getBoundingClientRect()).every((r) => r.top >= 0 && r.bottom <= vh + 0.5) && els.length === 5;
      });
      assert.ok(fit, `${prof.name} ${lang}: board, both clocks and both reserves fit on the screen`);

      // a full move by touch: tap a tower, the stepper, tap the destination
      await tapSq(P, 'c3');
      await tapSq(P, 'c4');
      await tapSq(P, 'c3');
      await tapSq(P, 'c4');
      await tapSq(P, 'c1');
      await tapSq(P, 'c4');
      await P.waitForSelector('#stepbar:not([hidden])');
      assert.equal((await P.textContent('#step-count')).replace(/\s/g, ''), '2/2');
      assert.ok(await P.isDisabled('#step-up'));
      await check(P, `${lang} stepper`);
      if (prof.portrait) assert.ok(await P.isHidden('.movespanel'), 'the stepper takes the control bar\'s place');
      await P.tap('#step-down');
      assert.equal(await P.$$eval('.disk.sel', (els) => els.length), 1);
      await tapSq(P, 'c1');
      assert.equal(await moves(P), '+c3 +c4 c3-c4 +c1 1c4-c1');
      assert.ok(await P.isHidden('#stepbar'));
      // Put down cancels; tapping the selected tower again does too
      await tapSq(P, 'c1');
      await P.tap('#step-cancel');
      assert.equal(await P.$$eval('.disk.sel', (els) => els.length), 0);
      // the Moves sheet: the whole list, a move to look at, closed by the backdrop
      assert.match(await P.textContent('#mcur'), /3\. 1c4-c1/);
      await P.tap('#moves-toggle');
      await P.waitForSelector('.movespanel.open');
      await check(P, `${lang} moves sheet`);
      await P.tap('#moves .mv[data-i="2"]');
      assert.match(await P.textContent('#mcur'), /1\. \+c4/);
      await P.tap('#nav-last');
      await P.tap('#sheetback', { position: { x: 20, y: 20 } });
      assert.ok(await P.isHidden('#sheetback'));
      // "Leave this game?" and the result card
      await P.tap('#btn-home');
      await P.waitForSelector('#leavegame:not([hidden])');
      await check(P, `${lang} leave game`);
      await P.tap('#leavegame-cancel');
      await P.tap('#btn-resign');
      await check(P, `${lang} resign question`);
      await P.tap('[data-resign="w"]');
      await P.waitForSelector('#banner:not([hidden]) .bcard');
      await check(P, `${lang} result card`);
      await P.waitForFunction(() => window.__wake.held === 0); // released when the game is over
      await P.tap('#bn-view');
      step(`${prof.name} ${lang}: a local game by touch (stepper, Moves sheet, result card), everything fits`);

      // a puzzle, solved by touch
      await P.goto(`${BASE}/#puzzle/${PUZZLE}`);
      await P.waitForFunction((id) => location.hash === '#puzzle/' + id && document.querySelector('.puzzlepanel'), PUZZLE);
      // the opening animation (the position one move earlier, then the opponent's move): a tap skips it, and is not a move
      await P.waitForFunction(() => document.querySelector('#board').dataset.intro === 'before');
      await P.tap('.cell[data-sq="c5"] rect.sq', { force: true }); // at once (no waiting for the disks to stand still)
      assert.equal(await P.$eval('#board', (b) => b.dataset.intro), '');
      assert.equal(await P.$$eval('.disk.sel', (e) => e.length), 0);
      assert.equal(await P.$$eval('.lastring', (e) => e.length), 0); // no square highlighted at the puzzle start
      assert.ok(await P.isVisible('#btn-gohome'));
      await check(P, `${lang} puzzle`);
      await tapSq(P, 'c5');
      await stepTo(P, 1);
      await tapSq(P, 'd3');
      await P.waitForFunction(() => document.querySelectorAll('#moves .mv:not(.pzlast)').length === 2); // the defender's reply
      await tapSq(P, 'c5');
      await tapSq(P, 'd5');
      await P.waitForSelector('#banner:not([hidden]) .bcard');
      await check(P, `${lang} puzzle solved`);
      if (lang === 'en') {
        await P.tap('#banner [data-pz="leaderboard"]');
        await P.waitForFunction(() => !/…/.test(document.querySelector('#lb-msg').textContent));
        await check(P, `${lang} leaderboard`);
        await P.tap('#lb-close');
      }
      await P.tap('#banner [data-pz="next"]'); // the result card off; the Home button in the header goes to the front page
      await P.tap('#btn-gohome');
      await P.waitForSelector('.app.home');
      assert.ok(await P.isHidden('#btn-gohome'));
      step(`${prof.name} ${lang}: a puzzle by touch (the opening animation skipped by a tap, solved, Home button)`);

      // the lobby, and a text window from its footer
      await P.goto(BASE + '/');
      await menu(P, '#btn-lobby');
      await P.waitForSelector('#quick button[data-preset]:not([disabled])');
      await check(P, `${lang} lobby`);
      const qb = await P.$$eval('#quick button[data-preset]', (els) => els.slice(0, 3).map((e) => e.getBoundingClientRect().top));
      assert.ok(qb[0] === qb[1] && qb[2] > qb[1], 'Play now in two columns');
      await P.tap('#lobby [data-legal="privacy"]');
      await check(P, `${lang} privacy`);
      await P.tap('#legal-close');
      await P.tap('#lobby-close');
      step(`${prof.name} ${lang}: the lobby`);
    }

    // a game against the computer: the inline worker must run under the content security policy
    const B = await page('bot', 'en');
    await B.goto(BASE + '/');
    await B.tap('[data-home="computer"]');
    await tapRadio(B, 'botLevel', 'beginner');
    await tapRadio(B, 'color', 'r');
    await tapRadio(B, 'tpreset', 'unlimited');
    await B.tap('#btn-start');
    await tapSq(B, 'c3');
    await B.waitForFunction(() => document.querySelectorAll('#moves .mv').length === 2, null, { timeout: 15000 });
    await check(B, 'vs computer');
    step(`${prof.name}: a game against the computer (its move came from the worker)`);

    // online: the waiting screen, a second player, abort, Report and Delete
    const H = await page('host', 'en');
    await H.goto(BASE + '/');
    await H.tap('[data-home="classic"]');
    await tapRadio(H, 'who', 'link');
    await H.tap('#btn-start');
    await H.waitForSelector('.bcard.wait');
    await check(H, 'waiting screen');
    const url = H.url();
    await H.tap('#bn-share');
    assert.equal(await H.evaluate(() => window.__shared && window.__shared.url), url);
    const G = await page('guest', 'en');
    await G.goto(url);
    await H.waitForSelector('#banner', { state: 'hidden' });
    await check(G, 'online game (guest)');
    // a phone back from sleep or back online: a new socket at once, and the game as before
    let sockets = 0;
    G.on('websocket', () => sockets++);
    await G.context().setOffline(true);
    await G.context().setOffline(false);
    await G.waitForFunction(() => !/Reconnect|Connect/.test(document.querySelector('#netbar').textContent), null, { timeout: 5000 });
    assert.ok(sockets >= 1, 'reconnected when the network came back');
    await G.waitForSelector('.pside.prow .stag.you');
    assert.ok(await G.evaluate(() => window.__wake.held === 1), 'an online game keeps the screen on');
    await H.tap('#btn-abort');
    await H.tap('[data-abort="yes"]');
    await H.waitForSelector('#banner:not([hidden]) #bn-report');
    await check(H, 'online result card');
    await H.tap('#bn-report');
    await check(H, 'report window');
    await H.tap('#report-close');
    await H.tap('#bn-delgame');
    await check(H, 'delete window');
    await H.tap('#delgame-close');
    step(`${prof.name}: online waiting screen, a game aborted, Report and Delete windows`);

    for (const c of contexts) await c.close();
    await browser.close();
  }
  assert.deepEqual(errors, [], 'page errors');
  console.log(skipped.length ? `mobile browser test passed; skipped: ${skipped.join('; ')}` : 'mobile browser test passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
