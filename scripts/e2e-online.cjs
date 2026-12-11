// Browser test of online play against a running local server. Not part of `npm test` (needs a browser).
//   once:        npm install --no-save playwright && npx playwright install chromium
//   terminal 1:  npm run dev:e2e     (the local server with TEST_SERVER=1: claim victory after 3 s instead of 2 minutes)
//   terminal 2:  npm run test:e2e
// Three separate browser contexts play the roles of a normal window, a private window and a spectator.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8787';

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const contexts = [];
  const page = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 } });
    contexts.push(ctx);
    if (BASE.startsWith('http://localhost')) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    return p;
  };
  const click = (p, sq) => p.click(`.cell[data-sq="${sq}"] rect.sq`, { force: true });
  const moves = (p) => p.$$eval('#moves .mv', (els) => els.map((e) => e.textContent).join(' '));
  const moveCount = (p, n) => p.waitForFunction((k) => document.querySelectorAll('#moves .mv').length === k, n);
  const step = (s) => console.log('ok -', s);
  const names = (p) => p.$$eval('#side-top .pname, #side-bottom .pname', (els) => els.map((e) => e.textContent));
  /** Sets "Your name" in Settings, as a person would (the New game window, open at the start, is closed first). */
  const setName = async (p, name) => {
    if (await p.isVisible('#newgame')) await p.click('#newgame-close');
    await p.click('#btn-settings');
    await p.fill('#playerName', name);
    await p.press('#playerName', 'Tab');
    await p.click('#settings-close');
  };

  // offline single-file page: local only
  const F = await page('file');
  await F.goto('file://' + path.resolve(__dirname, '../dist/index.html'));
  await F.waitForSelector('#newgame:not([hidden])');
  assert.ok(await F.isHidden('#whereSet'));
  await F.click('#btn-start');
  await click(F, 'a1');
  await click(F, 'b1');
  assert.equal(await moves(F), '+a1 +b1');
  step('the offline page plays locally and offers no online game');

  // names: a refused name is explained and not saved; a valid one is saved
  const A = await page('A');
  await A.goto(BASE + '/');
  await A.waitForSelector('#newgame:not([hidden])');
  await A.click('#newgame-close');
  await A.click('#btn-settings');
  assert.equal(await A.textContent('#nameHint'), 'Your name is visible to your opponent and to spectators.');
  await A.fill('#playerName', 'Admin');
  await A.press('#playerName', 'Tab');
  assert.equal(await A.textContent('#nameMsg'), 'This name is reserved. Choose another one.');
  await A.fill('#playerName', '  Bálint ');
  await A.press('#playerName', 'Tab');
  assert.match(await A.textContent('#nameMsg'), /^Saved/);
  assert.equal(await A.inputValue('#playerName'), 'Bálint');
  await A.click('#settings-close');
  const savedA = await A.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')));
  assert.equal(savedA.name, 'Bálint');
  step('Settings: "Your name" refuses a reserved name with a message and saves a valid one');

  // create
  await A.click('#btn-new');
  await A.check('input[name="where"][value="online"]', { force: true });
  await A.check('input[name="color"][value="r"]', { force: true });
  assert.equal(await A.textContent('#btn-start'), 'Create and copy link');
  await A.click('#btn-start');
  await A.waitForURL(/\/g\/[a-z2-9]{12}$/);
  const url = A.url();
  await A.waitForSelector('.bcard.wait');
  assert.match(await A.textContent('#netbar'), /You play Red/);
  step('creating a game opens /g/<id> with the waiting screen');

  // join (the "private window" has set its own name first)
  const B = await page('B');
  await B.goto(BASE + '/');
  await setName(B, 'Ελένη');
  await B.goto(url);
  await B.waitForSelector('.board');
  await A.waitForSelector('#banner', { state: 'hidden' });
  await A.waitForFunction(() => document.querySelector('#side-top .pname').textContent === 'Ελένη');
  assert.deepEqual(await names(A), ['Ελένη', 'Bálint']); // opponent at the top, you at the bottom
  assert.deepEqual(await names(B), ['Bálint', 'Ελένη']);
  step('both players see each other\'s names next to the colour dots');
  assert.match(await B.textContent('#netbar'), /You play White/);
  assert.match(await A.getAttribute('#side-bottom', 'class'), /\br\b/);
  assert.match(await B.getAttribute('#side-bottom', 'class'), /\bw\b/);
  step('the second visitor gets white; each player sees their own colour at the bottom');

  await click(A, 'c3');
  await moveCount(B, 1);
  await click(A, 'd3');
  assert.equal(await A.textContent('#notice'), 'It is not your turn.');
  await click(B, 'c4');
  await moveCount(A, 2);
  step('moves reach the other player; moving out of turn is refused');

  const C = await page('C');
  await C.goto(url);
  await C.waitForSelector('.board');
  assert.match(await C.textContent('#netbar'), /You are watching/);
  assert.equal(await C.innerHTML('#mactions'), '');
  assert.deepEqual(await names(C), ['Ελένη', 'Bálint']);
  await A.waitForFunction(() => document.querySelector('#netbar').textContent.includes('1 spectator'));
  step('a third visitor is a spectator without controls; they see the names, the players see "1 spectator"');

  await click(A, 'a1');
  await moveCount(B, 3);
  await A.click('#btn-takeback');
  await B.click('[data-tb="no"]');
  await A.waitForFunction(() => document.querySelector('#notice').textContent.includes('declined'));
  await A.click('#btn-takeback');
  await B.click('[data-tb="yes"]');
  await moveCount(C, 2);
  step('take-back: declined, then accepted');

  await B.close();
  await A.waitForFunction(() => document.querySelector('#netbar').textContent.includes('Your opponent is disconnected'));
  const B2 = await contexts[2].newPage();
  await B2.goto(url);
  await B2.waitForSelector('.board');
  assert.match(await B2.textContent('#netbar'), /You play White/);
  assert.equal(await moves(B2), '+c3 +c4');
  step('a player who leaves is shown as away and gets the seat back on return');

  await A.click('#btn-resign');
  await A.click('[data-resign="r"]');
  await C.waitForSelector('#banner:not([hidden])');
  assert.equal(await C.textContent('#banner .bcard h2'), 'White wins');
  assert.equal(await C.textContent('#banner .winner'), 'Ελένη');
  step('resignation reaches everyone; the winner\'s name is shown below the result');

  // rematch: declined, then accepted; both players move to the new game with colours swapped
  const bannerText = (p) => p.textContent('#banner');
  await B2.waitForSelector('#banner [data-rm="offer"]');
  await A.click('#banner [data-rm="offer"]');
  await B2.waitForSelector('#banner [data-rm="no"]');
  assert.match(await bannerText(B2), /Bálint offers a rematch/);
  await B2.click('#banner [data-rm="no"]');
  await A.waitForFunction(() => document.querySelector('#notice').textContent === 'Ελένη declined the rematch.');
  await B2.click('#banner [data-rm="offer"]');
  await A.waitForSelector('#banner [data-rm="yes"]');
  await A.click('#banner [data-rm="yes"]');
  await A.waitForURL((u) => u.href !== url && /\/g\/[a-z2-9]{12}$/.test(u.href));
  const url2 = A.url();
  await B2.waitForURL(url2);
  await A.waitForSelector('.board');
  await A.waitForFunction(() => document.querySelector('#netbar').textContent.includes('You play White'));
  await B2.waitForFunction(() => document.querySelector('#netbar').textContent.includes('You play Red'));
  await A.waitForFunction(() => document.querySelector('#side-top .pname').textContent === 'Ελένη');
  assert.deepEqual(await names(A), ['Ελένη', 'Bálint']);
  await C.waitForSelector('#banner #bn-watch');
  await C.click('#banner #bn-watch');
  await C.waitForURL(url2);
  await C.waitForFunction(() => document.querySelector('#netbar').textContent.includes('You are watching'));
  step('rematch: declined, then accepted; players move to the new game with colours swapped and names kept; the spectator follows a link');

  // a name that is markup is only ever shown as text: a spectator whose server messages are altered to carry one
  const X = await page('X');
  const evil = '<img src=x onerror="window.__pwned=1">';
  await X.routeWebSocket(/\/ws\/g\//, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((text) => {
      const msg = JSON.parse(text);
      if (msg.names) msg.names.r = evil;
      ws.send(JSON.stringify(msg));
    });
  });
  await X.goto(url2);
  await X.waitForSelector('.board');
  await X.waitForFunction((e) => [...document.querySelectorAll('.pname')].some((el) => el.textContent === e), evil);
  assert.equal(await X.$$eval('#side-top img, #side-bottom img, #netbar img, #banner img', (els) => els.length), 0);
  assert.equal(await X.evaluate(() => window.__pwned), undefined);
  await X.close();
  step('a name containing HTML is displayed as harmless text');

  // claim victory: white (A) waits for red (B2), who has left
  await click(B2, 'c3');
  await moveCount(A, 1);
  await click(A, 'c4');
  await moveCount(B2, 2);
  await B2.close();
  await A.waitForFunction(() => /claim victory in 0:0\d/.test(document.querySelector('#netbar').textContent));
  await A.waitForSelector('#netbar [data-net="claim"]', { timeout: 10000 });
  await A.click('#netbar [data-net="claim"]');
  await C.waitForFunction(() => document.querySelector('#banner .bcard p') && document.querySelector('#banner .bcard p').textContent === 'Red left the game.');
  assert.equal(await C.textContent('#banner .bcard h2'), 'White wins');
  step('claim victory: a countdown, then a button; the result reaches the spectator');

  // abort before the second move: no result, no rematch
  const E1 = await page('E1');
  await E1.goto(BASE + '/');
  await E1.check('input[name="where"][value="online"]', { force: true });
  await E1.click('#btn-start');
  await E1.waitForURL(/\/g\//);
  const E2 = await page('E2');
  await E2.goto(E1.url());
  await E2.waitForSelector('.board');
  // nobody set a name here: the first online game made a guest name and saved it
  await E1.waitForFunction(() => /^Guest\d{4}$/.test(document.querySelector('#side-bottom .pname').textContent));
  const guest = await E1.textContent('#side-bottom .pname');
  assert.equal((await E1.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')))).name, guest);
  assert.equal(await E2.textContent('#side-top .pname'), guest);
  step('without a chosen name, the first online game uses a saved guest name such as Guest4821');
  await E1.waitForSelector('#banner', { state: 'hidden' });
  await E1.click('#btn-abort');
  await E1.click('[data-abort="yes"]');
  await E2.waitForSelector('#banner:not([hidden])');
  assert.equal(await E2.textContent('#banner .bcard h2'), 'Game aborted');
  assert.equal(await E2.$('#banner [data-rm]'), null);
  step('abort before the second move: "Game aborted" for both, no rematch');

  const D = await page('D');
  await D.goto(BASE + '/g/aaaaaaaaaaaa');
  await D.waitForFunction(() => document.querySelector('#netbar').textContent.includes('does not exist'));
  step('an unknown game says so');

  // timed game lost on time by the server alarm, with nobody sending anything
  const T1 = await page('T1');
  await T1.goto(BASE + '/');
  await T1.check('input[name="where"][value="online"]', { force: true });
  await T1.check('input[name="color"][value="r"]', { force: true });
  await T1.uncheck('#unlimited', { force: true });
  await T1.fill('#baseText', '1/4');
  await T1.press('#baseText', 'Tab');
  await T1.fill('#incText', '0');
  await T1.press('#incText', 'Tab');
  await T1.click('#btn-start');
  await T1.waitForURL(/\/g\//);
  const T2 = await page('T2');
  await T2.goto(T1.url());
  await T2.waitForSelector('.board');
  await T1.waitForSelector('#banner', { state: 'hidden' });
  await click(T1, 'c3');
  await moveCount(T2, 1);
  await click(T2, 'd3');
  await moveCount(T1, 2);
  await T2.waitForSelector('#banner:not([hidden])', { timeout: 30000 });
  assert.equal(await T2.textContent('#banner .bcard p'), 'Red ran out of time.');
  step('a flag falls on the server and ends the game for both');

  assert.deepEqual(errors, []);
  await browser.close();
  console.log('all browser checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
