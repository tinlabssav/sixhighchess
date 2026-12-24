// Browser test of online play against a running local server. Not part of `npm test` (needs a browser).
//   once:        npm install --no-save playwright && npx playwright install chromium
//   terminal 1:  npm run dev:e2e     (the local server with TEST_SERVER=1: claim victory after 3 s instead of 2 minutes,
//                                     the Play now question after 5 s instead of 2 minutes)
//   terminal 2:  npm run test:e2e
// Separate browser contexts play the roles of a normal window, a private window and a spectator. Milestone 7: a
// finished game opened in a fresh private window (replay), Copy/Download game, and Load game in the offline page.
// Puzzles: the puzzle screen, a solved puzzle, a wrong move answered by the opponent, Try again, a slower win, hint,
// solution, progress after a reload, review mode. Milestone 14: two profiles see each other's puzzle results after
// finishing (never before), the leaderboard, Show my name off, Report, Delete my puzzle results.
// Front page: the first-visit "Your name" window (and that links skip it), the five boxes and their windows (rows,
// closing by X, Esc and a click outside, remembered values, heights in German and Russian), the title and N returning
// to the front page (with a confirmation during a local game), the puzzles' hint steps and the arrow key default.
// December 2026: the puzzles' opening animation (with motion; other pages use reduced motion), skipping it by a tap or
// key, Try again without it, the Home button, and the browser's Back and Forward buttons.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8787';
// Milestone 9: the admin token of the local test server (package.json, dev:e2e). A test value, not a real secret.
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'e2e-local-admin-token-not-a-secret-0123';

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const contexts = [];
  // reduced motion by default, so the puzzles' opening animation does not delay the other checks; motion: true plays it
  const page = async (name, { motion = false } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 }, reducedMotion: motion ? 'no-preference' : 'reduce' });
    contexts.push(ctx);
    if (BASE.startsWith('http://localhost')) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    // milestone 9: the content security policy must not block anything (a blocked script, style, font, worker or
    // connection is reported as a console error), and the page must not contact any other host
    p.on('console', (m) => {
      if (m.type() === 'error' && !/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) errors.push(`${name} console: ${m.text()}`);
    });
    p.on('request', (r) => {
      const u = new URL(r.url());
      if ((u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'ws:' || u.protocol === 'wss:') && u.host !== new URL(BASE).host) errors.push(`${name}: request to another host: ${u.host}`);
    });
    p.on('websocket', (ws) => {
      if (new URL(ws.url()).host !== new URL(BASE).host) errors.push(`${name}: socket to another host`);
    });
    return p;
  };
  const click = (p, sq) => p.click(`.cell[data-sq="${sq}"] rect.sq`, { force: true });
  const moves = (p) => p.$$eval('#moves .mv:not(.pzlast)', (els) => els.map((e) => e.textContent).join(' '));
  const moveCount = (p, n) => p.waitForFunction((k) => document.querySelectorAll('#moves .mv:not(.pzlast)').length === k, n);
  const step = (s) => console.log('ok -', s);
  const names = (p) => p.$$eval('#side-top .pname, #side-bottom .pname', (els) => els.map((e) => e.textContent));
  /** Closes the first-visit "Your name" window if it is open (X), keeping the guest name it shows. */
  const dismissName = async (p) => {
    if (await p.isVisible('#namepop')) await p.click('#namepop-close');
  };
  /** Opens a front page box's window (from the front page). */
  const openBox = async (p, kind) => {
    await dismissName(p);
    await p.click(`[data-home="${kind}"]`);
    await p.waitForSelector('#newgame:not([hidden])');
  };
  const visibleRows = (p) => p.$$eval('#ngbody .ngrow', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.field));
  /** Sets "Your name" in Settings, as a person would (the first-visit name window is closed first). */
  const setName = async (p, name) => {
    await dismissName(p);
    await p.click('#btn-settings');
    await p.fill('#playerName', name);
    await p.press('#playerName', 'Tab');
    await p.click('#settings-close');
  };

  // offline single-file page: local only
  const F = await page('file');
  await F.goto('file://' + path.resolve(__dirname, '../dist/index.html'));
  await F.waitForSelector('#namepop:not([hidden])');
  assert.match(await F.inputValue('#popName'), /^Guest\d{4}$/); // the generated guest name, ready to edit
  await F.keyboard.press('Escape');
  assert.ok(await F.isHidden('#namepop'));
  assert.ok(await F.isHidden('#newgame')); // the New game window no longer opens by itself
  assert.match(await F.getAttribute('.app', 'class'), /\bhome\b/);
  assert.deepEqual(await F.$$eval('[data-home]', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.home)), ['puzzles', 'computer', 'local']);
  assert.ok(await F.isHidden('#btn-lobby'));
  assert.ok(await F.isHidden('#status'));
  assert.ok(await F.isHidden('.movespanel'));
  await F.reload();
  await F.waitForSelector('.app.home');
  assert.ok(await F.isHidden('#namepop')); // dismissed once: not again
  await openBox(F, 'local');
  assert.equal(await F.textContent('#newgame-title'), 'Play Local Game');
  assert.deepEqual(await visibleRows(F), ['mode', 'time', 'size']);
  assert.ok(await F.isVisible('#btn-loadgame'));
  await F.click('#btn-start');
  assert.doesNotMatch(await F.getAttribute('.app', 'class'), /\bhome\b/);
  await click(F, 'a1');
  await click(F, 'b1');
  assert.equal(await moves(F), '+a1 +b1');
  step('the offline page: the name window once, a front page without the online boxes, a local game from its window');

  // the title and N go back to the front page; during a local game they ask first
  await F.click('#btn-home');
  await F.waitForSelector('#leavegame:not([hidden])');
  await F.click('#leavegame-cancel');
  assert.equal(await moves(F), '+a1 +b1');
  await F.keyboard.press('n');
  await F.waitForSelector('#leavegame:not([hidden])');
  await F.click('#btn-leavegame');
  await F.waitForSelector('.app.home');
  await F.keyboard.press('n'); // already there: nothing happens
  assert.ok(await F.isHidden('#leavegame'));
  step('the title and N return to the front page, after "Leave this game?" while a local game is in progress');

  // the windows remember their values (per window); Custom shows the base and increment
  await openBox(F, 'local');
  await F.check('input[name="mode"][value="sixth"]', { force: true });
  assert.deepEqual(await visibleRows(F), ['mode', 'points', 'time', 'size']);
  await F.fill('#winPoints', '4');
  await F.check('input[name="tpreset"][value="custom"]', { force: true });
  assert.ok(await F.isVisible('#customTime'));
  await F.fill('#baseText', '7');
  await F.press('#baseText', 'Tab');
  await F.check('input[name="size"][value="4"]', { force: true });
  await F.click('#btn-start');
  assert.equal(await F.$$eval('.cell', (els) => els.length), 16);
  assert.match(await F.textContent('#side-top'), /0 \/ 4/);
  await F.click('#btn-home'); // no move yet: no question
  await F.waitForSelector('.app.home');
  await openBox(F, 'local');
  assert.ok(await F.isChecked('input[name="mode"][value="sixth"]'));
  assert.equal(await F.inputValue('#winPoints'), '4');
  assert.ok(await F.isChecked('input[name="tpreset"][value="custom"]'));
  assert.equal(await F.inputValue('#baseText'), '7');
  assert.ok(await F.isChecked('input[name="size"][value="4"]'));
  await F.click('#newgame-close');
  await openBox(F, 'computer'); // another window keeps its own values
  assert.ok(await F.isChecked('input[name="mode"][value="basic"]'));
  assert.ok(await F.isChecked('input[name="tpreset"][value="unlimited"]'));
  await F.keyboard.press('Escape');
  assert.ok(await F.isHidden('#newgame'));
  step('each window remembers its own last values, including a custom time control');

  // milestone 8: against the computer, in the offline page (the bot's Web Worker comes from the page's own code)
  const CB = await page('computer');
  await CB.goto('file://' + path.resolve(__dirname, '../dist/index.html'));
  await openBox(CB, 'computer');
  assert.equal(await CB.textContent('#newgame-title'), 'Play against Computer');
  assert.deepEqual(await visibleRows(CB), ['mode', 'level', 'color', 'time', 'size']);
  assert.ok(await CB.isHidden('#btn-loadgame'));
  await CB.check('input[name="botLevel"][value="beginner"]', { force: true });
  await CB.check('input[name="color"][value="r"]', { force: true });
  await CB.click('#btn-start');
  assert.deepEqual(await names(CB), ['Computer (Beginner)', 'Red']);
  for (let i = 0; i < 3; i++) {
    // an empty square (the computer's replies are random, so a fixed list could hit one of its disks)
    const sq = await CB.$$eval('.cell', (els) => els.find((e) => !e.querySelector('.disk')).dataset.sq);
    await click(CB, sq);
    await CB.waitForSelector('#bot-thinking'); // "Computer is thinking…"
    await moveCount(CB, 2 * i + 2); // the computer's reply arrives
    await CB.waitForSelector('#bot-thinking', { state: 'detached' });
  }
  await CB.click('#btn-takeback'); // takes back the last move and the computer's reply
  await moveCount(CB, 4);
  const saved = await CB.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')));
  assert.equal(saved.newGame.computer.level, 'beginner');
  assert.equal(saved.newGame.computer.color, 'r');
  step('a game against the computer (Beginner): the thinking indicator shows, replies arrive, take-back removes two moves');

  // settings saved by the old page: moved to version 2 once (Up = fewer disks), a typed name counts as confirmed,
  // and the old New game choices become the windows' first values
  const O = await page('old-settings');
  await O.goto('file://' + path.resolve(__dirname, '../dist/index.html'));
  await O.evaluate(() => localStorage.setItem('turrifex.settings.v1', JSON.stringify({ arrowUpMore: true, name: 'Régi', mode: 'sixth', winPoints: 5, size: 4, unlimited: false, baseMin: 3, incSec: 2 })));
  await O.reload();
  await O.waitForSelector('.app.home');
  assert.ok(await O.isHidden('#namepop'));
  const up = await O.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')));
  assert.equal(up.settingsVersion, 2);
  assert.equal(up.arrowUpMore, false);
  await O.click('#btn-settings');
  await O.click('#btn-gamesettings');
  assert.ok(await O.isChecked('input[name="arrows"][value="fewer"]'));
  assert.match(await O.textContent('#gamesettings'), /Up: fewer disks, Down: more/);
  await O.keyboard.press('Escape');
  await openBox(O, 'local');
  assert.ok(await O.isChecked('input[name="mode"][value="sixth"]'));
  assert.equal(await O.inputValue('#winPoints'), '5');
  assert.ok(await O.isChecked('input[name="size"][value="4"]'));
  assert.ok(await O.isChecked('input[name="tpreset"][value="3+2"]'));
  await O.keyboard.press('Escape');
  await O.click('#btn-rules');
  assert.match(await O.textContent('#rules-body'), /↓ adds a disk and ↑ takes one away/);
  step('old saved settings: moved to "Up: fewer disks" once, the name kept as confirmed, the old choices carried into the windows');

  // Puzzles: a wrong move is answered, Try again, solve it, hint, show solution, progress survives a reload, review mode,
  // and the offline page has puzzles of its own
  {
    const { puzzleState, puzzleRefutation } = await import('../src/puzzles.js');
    const { legalMoves, formatMove } = await import('../src/engine.js');
    const file = JSON.parse(require('node:fs').readFileSync(path.resolve(__dirname, '../puzzles/classic.json'), 'utf8'));
    const winP = file.puzzles.find((x) => x.type === 'win' && x.n >= 2) || file.puzzles.find((x) => x.type === 'win');
    const other = file.puzzles.find((x) => x.id !== winP.id);
    /** Plays a move by clicking, as a person would: a tower (or some of its disks), then the target; or an empty square. */
    const playMove = async (p, notation) => {
      const pl = /^\+([a-h][1-8])$/.exec(notation);
      if (pl) return p.click(`.cell[data-sq="${pl[1]}"] rect.sq`, { force: true });
      const mm = /^(\d+)?([a-h][1-8])-([a-h][1-8])#?$/.exec(notation);
      const h = await p.$$eval(`.cell[data-sq="${mm[2]}"] .disk`, (els) => els.length);
      const k = mm[1] ? Number(mm[1]) : h;
      // the whole tower: click its square beside the stack; part of it: click the lowest disk to lift
      if (k === h) await p.click(`.cell[data-sq="${mm[2]}"] rect.sq`, { force: true, position: { x: 30, y: 8 } });
      else await p.click(`.cell[data-sq="${mm[2]}"] .disk[data-level="${h - k}"] path`, { force: true });
      await p.click(`.cell[data-sq="${mm[3]}"] rect.sq`, { force: true });
    };
    const P = await page('puzzles');
    await P.goto(BASE + '/');
    await dismissName(P);
    await P.click('[data-home="puzzles"]');
    await P.waitForFunction(() => /#puzzle\/[0-9a-f]{10}$/.test(location.href));
    assert.match(await P.innerText('#status'), /^(Red|White) to move$/); // only whose turn it is: the goal is a hint
    assert.ok(!/King|lose/.test(await P.innerText('.puzzlepanel')));
    assert.ok(await P.isVisible('.movespanel')); // the usual game panels instead of the front page boxes
    assert.ok(await P.isHidden('#home'));
    step('the Puzzles box opens a puzzle showing only whose turn it is, at an address with the puzzle id');

    await P.goto(`${BASE}/#puzzle/${winP.id}`);
    await P.waitForFunction((id) => location.hash === '#puzzle/' + id, winP.id);
    await P.waitForFunction(() => /to move$/.test(document.querySelector('#status').textContent));
    const start = puzzleState(winP);
    // arrow keys (settings version 2): Up takes a disk away from the selection, Down adds it back
    const tall = legalMoves(start).find((m) => m.type === 'move' && m.count >= 2); // a tower of two or more disks
    if (tall) {
      const h = await P.$$eval(`.cell[data-sq="${tall.from}"] .disk`, (els) => els.length);
      await P.click(`.cell[data-sq="${tall.from}"] rect.sq`, { force: true, position: { x: 30, y: 8 } });
      assert.equal(await P.$$eval('.disk.sel', (els) => els.length), h);
      await P.keyboard.press('ArrowUp');
      assert.equal(await P.$$eval('.disk.sel', (els) => els.length), h - 1);
      await P.keyboard.press('ArrowDown');
      assert.equal(await P.$$eval('.disk.sel', (els) => els.length), h);
      await P.keyboard.press('Escape');
      step('arrow keys by default: Up selects one disk fewer, Down one more');
    }
    // a wrong move (one the opponent can answer): it stays, the answer is played, the goal is still not given away
    const wrong = legalMoves(start).map((m) => formatMove(start, m))
      .find((n) => n !== winP.line[0] && puzzleRefutation(winP, [], n).kind === 'reply');
    const answer = puzzleRefutation(winP, [], wrong).move;
    await playMove(P, wrong);
    await P.waitForFunction(() => document.querySelector('#status').textContent === 'That move has a good answer.');
    await moveCount(P, 2); // the wrong move and the answer stay on the board
    assert.equal(await P.$$eval('#moves .mv:not(.pzlast)', (els) => els[els.length - 1].textContent), answer.replace('#', '♚︎'));
    assert.ok(!/King|lose/.test(await P.innerText('#status') + await P.innerText('.puzzlepanel')));
    assert.ok(await P.isVisible('[data-pz="again"].primary'));
    assert.equal(await P.textContent('[data-pz="again"]'), 'Try again');
    assert.ok(!(await P.isDisabled('[data-pz="hint"]')) && !(await P.isDisabled('[data-pz="solution"]')));
    await P.mouse.move(2, 2); // off the board (the square under the mouse is described there otherwise)
    await P.waitForFunction(() => document.querySelector('#hint').textContent === 'Press Try again (or Enter) to start the puzzle again.');
    const refuteMs = [Number(await P.$eval('#board', (e) => e.dataset.refuteMs))];
    await P.keyboard.press('ArrowLeft'); // the history controls still step through the moves
    await P.waitForFunction(() => /^Viewing an earlier position/.test(document.querySelector('#hint').textContent));
    await P.keyboard.press('ArrowRight');
    await P.keyboard.press('Enter'); // Try again
    await moveCount(P, 0);
    assert.match(await P.innerText('#status'), /^(Red|White) to move$/);
    assert.equal(await P.evaluate((id) => JSON.parse(localStorage.getItem('turrifex.puzzles.v1')).attempts[id], winP.id), 1);
    step(`a wrong move stays, the opponent's answer is played (${refuteMs[0]} ms), Enter (Try again) starts the puzzle again`);
    assert.equal(await P.textContent('[data-pz="hint"]'), 'Hint');
    await P.click('[data-pz="hint"]');
    await P.waitForFunction(() => /to move: build a King in \d moves?$/.test(document.querySelector('#status').textContent));
    assert.match(await P.innerText('.puzzlepanel'), /build a King in/);
    assert.equal(await P.$$eval('.hintring', (e) => e.length), 0);
    assert.equal(await P.textContent('[data-pz="hint"]'), 'Second hint');
    assert.equal(await P.evaluate((id) => JSON.parse(localStorage.getItem('turrifex.puzzles.v1')).hints[id], winP.id), 1);
    await P.click('[data-pz="hint"]');
    assert.match(await P.innerText('#notice'), /^Hint: (move the tower on [a-e][1-5]|place a disk from your hand)\.$/);
    assert.ok(await P.isDisabled('[data-pz="hint"]'));
    if (/tower/.test(await P.innerText('#notice'))) assert.equal(await P.$$eval('.hintring', (e) => e.length), 1);
    for (let i = 0; i < winP.line.length; i += 2) {
      await playMove(P, winP.line[i]);
      await moveCount(P, Math.min(i + 2, winP.line.length)); // the defender's reply follows on its own
    }
    await P.waitForFunction(() => document.querySelector('#status').textContent === 'Solved');
    assert.ok(await P.isVisible('#banner [data-pz="next"]'));
    step('after Try again: the hint shows where to start, the right moves get replies, then "Solved"');

    // the slowest answer measured in Node (a defend puzzle of 8 plies): timed in the browser too, and the waiting sign
    const slow = file.puzzles.find((x) => x.id === '45263a9ae1');
    if (slow) {
      await P.goto(`${BASE}/#puzzle/${slow.id}`);
      await P.waitForFunction((id) => location.hash === '#puzzle/' + id, slow.id);
      await P.waitForFunction(() => /to move$/.test(document.querySelector('#status').textContent));
      const r = puzzleRefutation(slow, [], '+b1');
      await playMove(P, '+b1');
      await P.waitForFunction(() => document.querySelector('#status').textContent === 'That move has a good answer.');
      await moveCount(P, 2);
      refuteMs.push(Number(await P.$eval('#board', (e) => e.dataset.refuteMs)));
      assert.equal(r.kind, 'reply');
      await P.click('[data-pz="again"]');
      await moveCount(P, 0);
      step(`the slowest known answer took ${refuteMs[1]} ms in the browser (limit 3000 ms); Try again by button`);
    }
    // a worker that never answers: after 3 s the page gives up and offers Try again with a plain message
    {
      const Q = await page('puzzles-timeout');
      await Q.addInitScript(() => {
        window.Worker = class {
          postMessage() {}
          terminate() {}
        };
      });
      await Q.goto(`${BASE}/#puzzle/${winP.id}`);
      await Q.waitForFunction(() => /to move$/.test(document.querySelector('#status').textContent));
      const t0 = Date.now();
      await playMove(Q, wrong);
      await Q.waitForFunction(() => document.querySelector('#status').textContent === 'Looking for the opponent\'s answer…');
      assert.ok(await Q.isVisible('#status .spinner'));
      await Q.waitForFunction(() => document.querySelector('#status').textContent === 'That is not it. Try again.', null, { timeout: 6000 });
      const waited = Date.now() - t0;
      assert.ok(waited >= 2900 && waited < 5000, `gave up after ${waited} ms`);
      await moveCount(Q, 1); // the wrong move stays, no answer
      await Q.click('[data-pz="again"]');
      await moveCount(Q, 0);
      await Q.close();
      step('no answer within 3 s: a waiting sign after half a second, then a plain message and Try again');
    }
    // a move that wins, but not in the fewest moves: its own message, no answer, Try again
    const slowerP = file.puzzles.filter((x) => x.type === 'win' && x.n <= 2).map((x) => {
      const st = puzzleState(x);
      const m = legalMoves(st).map((mv) => formatMove(st, mv)).find((n) => n !== x.line[0] && puzzleRefutation(x, [], n).kind === 'slower');
      return m ? { p: x, m } : null;
    }).find(Boolean);
    if (slowerP) {
      await P.goto(`${BASE}/#puzzle/${slowerP.p.id}`);
      await P.waitForFunction((id) => location.hash === '#puzzle/' + id, slowerP.p.id);
      await P.waitForFunction(() => /to move$/.test(document.querySelector('#status').textContent));
      await playMove(P, slowerP.m);
      await P.waitForFunction(() => document.querySelector('#status').textContent === 'That move wins too, but not in the fewest moves.');
      await moveCount(P, 1);
      assert.ok(await P.isVisible('[data-pz="again"]'));
      await P.keyboard.press('Enter');
      await moveCount(P, 0);
      step('a slower win: its own message, no answer, Try again');
    }

    await P.goto(`${BASE}/#puzzle/${winP.id}`);
    await P.waitForFunction((id) => location.hash === '#puzzle/' + id, winP.id);
    await P.reload();
    await P.waitForFunction((id) => location.hash === '#puzzle/' + id, winP.id, { timeout: 5000 }).catch(async (e) => {
      console.log('hash is', await P.evaluate(() => location.href), 'want', winP.id);
      throw e;
    });
    const prog = await P.evaluate(() => JSON.parse(localStorage.getItem('turrifex.puzzles.v1')));
    assert.equal(prog.solved[winP.id], true);
    assert.equal(prog.attempts[winP.id], 1);
    assert.equal(prog.hints[winP.id], 2); // the goal, then the tower
    assert.match(await P.innerText('.pzprog'), /^[1-9]\d* of \d+ solved/);
    step('progress (solved puzzles, attempts and hint steps) is kept in the browser and survives a reload');

    await P.goto(`${BASE}/#puzzle/${other.id}`);
    await P.waitForFunction((id) => location.hash === '#puzzle/' + id, other.id);
    await P.click('[data-pz="solution"]');
    await moveCount(P, other.line.length);
    await P.waitForFunction(() => document.querySelector('#status').textContent === 'Solution shown');
    assert.equal(await P.evaluate((id) => Boolean(JSON.parse(localStorage.getItem('turrifex.puzzles.v1')).solved[id]), other.id), false);
    assert.equal(await P.evaluate((id) => JSON.parse(localStorage.getItem('turrifex.puzzles.v1')).hints[id], other.id), 3);
    await P.click('#banner [data-pz="next"]');
    await P.waitForFunction((id) => !location.hash.endsWith(id), other.id);
    step('Show solution plays the solution through and the puzzle does not count as solved; Next opens another');

    await P.goto(`${BASE}/?review#puzzle/${other.id}`);
    await P.waitForSelector('.pzreview');
    assert.ok((await P.innerText('.pzreview')).includes(other.id));
    assert.ok((await P.innerText('.pzreview')).includes('Solution:'));
    await P.click('[data-pz="bad"]');
    await P.waitForFunction(() => /Export 1 marked id/.test(document.querySelector('.pzreview').textContent));
    assert.equal(await P.evaluate((id) => JSON.parse(localStorage.getItem('turrifex.puzzles.v1')).bad[id], other.id), true);
    step('review mode (?review) shows the id and solution and keeps a "bad" mark in the browser');

    const FP = await page('file-puzzles');
    await FP.goto('file://' + path.resolve(__dirname, '../dist/index.html') + '#puzzles');
    await FP.waitForFunction(() => /#puzzle\/[0-9a-f]{10}$/.test(location.href));
    assert.match(await FP.innerText('#status'), /to move/);
    assert.ok(await FP.isHidden('#namepop')); // opened through a puzzle link: no name window, though it is a first visit
    step('the offline page opens puzzles of its own (embedded); a puzzle link skips the name window');
    assert.equal(await FP.$$eval('[data-pz="leaderboard"]', (e) => e.length), 0);
    assert.equal(await FP.innerText('#pzstats'), '');
    assert.ok(await FP.isHidden('#puzzlesettings'));
    step('milestone 14: the offline page shows no Leaderboard button, no stats and no puzzle settings');

    // Milestone 14: two browser profiles solve the same puzzle; each sees the other's name only after finishing, and
    // the leaderboard shows both. A medium win (2 points), not one of the puzzles used above.
    const soc = file.puzzles.find((x) => x.type === 'win' && x.band === 'medium' && x.id !== winP.id && x.id !== other.id);
    const stamp = String(Date.now() % 100000).padStart(5, '0');
    const nameA = `Anna${stamp}`;
    const nameB = `Bela${stamp}`;
    const solveIn = async (p) => {
      for (let i = 0; i < soc.line.length; i += 2) {
        await playMove(p, soc.line[i]);
        await moveCount(p, Math.min(i + 2, soc.line.length));
      }
      await p.waitForFunction(() => document.querySelector('#status').textContent === 'Solved');
      await p.waitForFunction(() => /solved this puzzle|first to solve this puzzle/.test(document.querySelector('#pzstats').textContent), null, { timeout: 15000 });
    };
    const SA = await page('social-a');
    await SA.goto(`${BASE}/#puzzle/${soc.id}`);
    await SA.waitForFunction((id) => location.hash === '#puzzle/' + id, soc.id);
    await setName(SA, nameA);
    assert.equal(await SA.innerText('#pzstats'), '', 'nothing before finishing');
    await solveIn(SA);
    step(`first profile (${nameA}) solves the puzzle and gets the stats box`);

    const SB = await page('social-b');
    await SB.goto(`${BASE}/#puzzle/${soc.id}`);
    await SB.waitForFunction((id) => location.hash === '#puzzle/' + id, soc.id);
    await setName(SB, nameB);
    await SB.click('#btn-settings');
    assert.ok(await SB.isChecked('#puzzleNames'), 'Show my name in puzzle lists is on by default');
    await SB.click('#settings-close');
    await SB.waitForTimeout(800);
    assert.equal(await SB.innerText('#pzstats'), '');
    assert.ok(!(await SB.evaluate(() => document.body.innerText)).includes(nameA), 'no other name before finishing');
    await solveIn(SB);
    const statsB = await SB.innerText('#pzstats');
    assert.match(statsB, /You and \d+ (other player|others) solved this puzzle/);
    assert.ok(statsB.includes(nameA), `the other profile's name after finishing: ${statsB}`);
    assert.match(statsB, /of them solved it without a hint/);
    step('second profile sees nothing before finishing, then "You and N others solved this puzzle" with the first name');

    await SB.click('#pzstats [data-leaderboard]');
    await SB.waitForSelector('#leaderboard:not([hidden])');
    const lbHas = (p, n) => p.waitForFunction((x) => [...document.querySelectorAll('#lb-body .pname')].some((e) => e.textContent === x), n, { timeout: 10000 });
    await lbHas(SB, nameA);
    await lbHas(SB, nameB);
    await SB.click('label:has(input[name="lbperiod"][value="all"])');
    await lbHas(SB, nameA);
    await lbHas(SB, nameB);
    assert.equal(await SB.$$eval('#lb-body tr.me .pname', (e) => e.map((x) => x.textContent).join()), nameB, 'own row highlighted');
    await SB.keyboard.press('Escape');
    await SA.click('[data-pz="leaderboard"]');
    await lbHas(SA, nameB);
    await SA.keyboard.press('Escape');
    step('the leaderboard (This week and All time) shows both profiles; the Leaderboard button on the puzzle screen opens it');

    // "Show my name" off: gone from the other's leaderboard, the player still sees their own rank
    await SA.click('#btn-settings');
    await SA.click('#puzzleNames');
    await SA.click('#settings-close');
    await SA.waitForTimeout(500);
    await SB.click('[data-pz="leaderboard"]');
    await lbHas(SB, nameB);
    assert.ok(!(await SB.innerText('#lb-body')).includes(nameA), 'hidden name not listed');
    await SB.keyboard.press('Escape');
    await SA.click('[data-pz="leaderboard"]');
    await SA.waitForFunction(() => [...document.querySelectorAll('#lb-body tr.me td')].some((td) => td.textContent === 'You') && /only you see/i.test(document.querySelector('#lb-body').textContent));
    await SA.keyboard.press('Escape');
    step('"Show my name in puzzle lists" off hides the name from others; the player still sees their own rank');

    // Report a name, then the first profile deletes its results
    const rep = await SB.$('#pzstats .pzreport');
    assert.ok(rep, 'a Report button next to the name');
    await rep.click();
    await SB.waitForFunction(() => document.querySelector('#pzstats .pzreport').textContent === 'Reported');
    step('Report next to a name sends a name report ("Reported")');
    // the admin page lists it with the name as text, and removes the entry from the puzzle's list
    const PA = await page('puzzle-admin');
    await PA.goto(BASE + '/admin');
    await PA.waitForSelector('#admin-login:not([hidden])');
    await PA.fill('#adminToken', ADMIN_TOKEN);
    await PA.click('#admin-login button[type="submit"]');
    await PA.waitForSelector('#admin-main:not([hidden])');
    const nameItem = PA.locator('.areport', { hasText: nameA }).first();
    assert.match(await nameItem.locator('.ahead b').textContent(), /^Offensive name in a puzzle list$/);
    assert.match(await nameItem.locator('.ahead code').textContent(), new RegExp(`^Puzzle ${soc.id}$`));
    await nameItem.locator('button[data-action="remove-entry"]').click();
    await PA.waitForFunction(() => document.querySelector('#admin-msg').textContent === 'Entry removed');
    const afterRemoval = await SB.evaluate(async (id) => {
      const token = JSON.parse(localStorage.getItem('turrifex.puzzles.v1')).token;
      const r = await fetch(`/api/puzzles/${id}/stats`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      return r.json();
    }, soc.id);
    assert.ok(!JSON.stringify(afterRemoval).includes(nameA), 'the entry is gone from the list');
    await PA.click('#admin-signout');
    step('the admin page lists the name report (name as text, the puzzle) and Remove entry takes it off the list');
    await SA.click('#btn-settings');
    await SA.click('#btn-pzdel');
    await SA.click('#btn-pzdel-yes');
    await SA.waitForFunction(() => /deleted from the server/.test(document.querySelector('#pzdel-msg').textContent));
    await SA.click('#settings-close');
    await SA.click('[data-pz="leaderboard"]');
    await SA.waitForFunction(() => !document.querySelector('#lb-msg').textContent);
    assert.equal(await SA.$$eval('#lb-body tr.me', (e) => e.length), 0);
    await SA.keyboard.press('Escape');
    step('Delete my puzzle results removes the leaderboard entry');

    // ---------- the puzzles' opening animation (with motion; the other pages here have reduced motion) ----------
    {
      const { puzzleMoves } = await import('../src/puzzles.js');
      const { newGame, applyMove } = await import('../src/engine.js');
      const disks = (st) => st.cells.reduce((n, c) => n + (c ? c.length : 0), 0);
      const earlier = (p) => puzzleMoves(p).slice(0, -1).reduce((st, m) => applyMove(st, m), newGame(puzzleState(p).config));
      const M = await page('intro', { motion: true });
      // a timeline of the board (data-intro, disks, last-move rings, drop-ins) and of the "puzzle opened" requests
      await M.addInitScript(() => {
        window.__intro = [];
        window.__opened = [];
        const f = window.fetch;
        window.fetch = (url, o) => {
          if (/\/api\/puzzles\/[0-9a-f]+\/open$/.test(String(url))) window.__opened.push(performance.now());
          return f(url, o);
        };
        // the whole document from the start (the page draws its first board before DOMContentLoaded)
        new MutationObserver(() => {
          const b = document.getElementById('board');
          if (!b || !b.querySelector('svg')) return;
          const v = b.dataset.intro || '';
          const l = window.__intro;
          const e = { v, t: performance.now(), disks: b.querySelectorAll('.disk').length, rings: b.querySelectorAll('.lastring').length, pulse: b.querySelectorAll('.cell.pulse').length };
          if (!l.length || l[l.length - 1].v !== v) l.push(e);
        }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-intro'] });
      });
      await M.goto(`${BASE}/#puzzle/${winP.id}`);
      await dismissName(M);
      await M.waitForFunction(() => document.querySelector('#board').dataset.intro === 'before');
      const opp = puzzleState(winP).turn === 'r' ? 'White' : 'Red';
      assert.equal(await M.innerText('#status'), `${opp} to move`); // the opponent's move is coming
      await M.waitForFunction(() => {
        const l = window.__intro;
        const i = l.findIndex((e) => e.v === 'before');
        return i >= 0 && l.length >= i + 3;
      });
      const tl = await M.evaluate(() => window.__intro);
      const iBefore = tl.findIndex((e) => e.v === 'before');
      const before = tl[iBefore];
      const move = tl[iBefore + 1];
      const ready = tl[iBefore + 2];
      assert.equal(before.disks, disks(earlier(winP))); // one move earlier
      assert.equal(before.rings, 0);
      assert.equal(move.v, 'move');
      assert.equal(move.disks, disks(puzzleState(winP)));
      assert.ok(move.pulse >= 1); // the move's drop-in
      assert.equal(move.rings, 0);
      assert.ok(move.t - before.t >= 600 && move.t - before.t < 2000, `earlier position shown for ${Math.round(move.t - before.t)} ms`);
      assert.equal(ready.v, '');
      assert.equal(await M.$$eval('.lastring', (e) => e.length), 0); // no square highlighted at the puzzle start
      assert.match(await M.innerText('#status'), new RegExp(`^${puzzleState(winP).turn === 'r' ? 'Red' : 'White'} to move$`));
      const opened = await M.evaluate(() => window.__opened);
      assert.equal(opened.length, 1);
      assert.ok(opened[0] >= ready.t - 5, '"puzzle opened" is sent when input starts, not on page load');
      await playMove(M, winP.line[0]); // input works
      await moveCount(M, Math.min(2, winP.line.length));
      assert.equal(await M.$$eval('.lastring', (e) => e.length) > 0, true); // after a move the last move is marked again
      step(`a puzzle opens one move earlier (${Math.round(move.t - before.t)} ms), animates the opponent's move, then takes input with no square highlighted; "opened" is sent then`);

      // a tap on the board skips the animation (and is not taken as a move); a key does too
      // a puzzle of its own, with a wrong move that the opponent answers (for Try again below)
      let wrong2 = null;
      const other2 = file.puzzles.find((x) => {
        if (x.id === winP.id || x.id === other.id || x.type !== 'win' || puzzleMoves(x).length < 2) return false;
        const st = puzzleState(x);
        wrong2 = legalMoves(st).map((m) => formatMove(st, m)).find((n) => n !== x.line[0] && puzzleRefutation(x, [], n).kind === 'reply');
        return Boolean(wrong2);
      });
      await M.goto(`${BASE}/#puzzle/${other2.id}`);
      await M.waitForFunction(() => document.querySelector('#board').dataset.intro === 'before');
      // the square of the solution's first move: a click there would select the tower (or place a disk) if it got through
      const sq2 = /([a-h][1-8])/.exec(other2.line[0])[1];
      await M.click(`.cell[data-sq="${sq2}"] rect.sq`, { force: true });
      assert.equal(await M.$eval('#board', (b) => b.dataset.intro), '');
      assert.equal(await M.$$eval('.disk', (e) => e.length), disks(puzzleState(other2)));
      assert.equal(await M.$$eval('.disk.sel, .selring', (e) => e.length), 0);
      assert.equal(await M.$$eval('#moves .mv:not(.pzlast)', (e) => e.length), 0);
      assert.equal(await M.$$eval('.lastring', (e) => e.length), 0);
      await M.reload();
      await M.waitForFunction(() => document.querySelector('#board').dataset.intro === 'before');
      await M.keyboard.press('x');
      assert.equal(await M.$eval('#board', (b) => b.dataset.intro), '');
      step('a tap (not taken as a move) or a key skips the animation straight to the puzzle position');

      // Try again after a wrong move: no animation
      await playMove(M, wrong2);
      await M.waitForSelector('[data-pz="again"]');
      const t0 = await M.evaluate(() => performance.now());
      await M.click('[data-pz="again"]');
      await moveCount(M, 0);
      await M.waitForTimeout(900);
      assert.equal(await M.evaluate((t) => window.__intro.filter((e) => e.t > t && e.v !== '').length, t0), 0);
      assert.equal(await M.$$eval('.lastring', (e) => e.length), 0);
      step('Try again resets the puzzle at once, without the animation');

      // ---------- the Home button and the browser's Back button ----------
      const H = await page('home-back');
      await H.goto(`${BASE}/`);
      await dismissName(H);
      assert.ok(await H.isHidden('#btn-gohome')); // not on the front page
      assert.equal(await H.getAttribute('#btn-home', 'href'), '/');
      assert.equal(await H.$eval('#btn-home', (a) => getComputedStyle(a).cursor), 'pointer');
      await H.click('[data-home="puzzles"]');
      await H.waitForFunction(() => /#puzzle\/[0-9a-f]{10}$/.test(location.href));
      assert.ok(await H.isVisible('#btn-gohome'));
      assert.equal(await H.getAttribute('#btn-gohome', 'aria-label'), 'Home');
      assert.equal(await H.getAttribute('#btn-gohome', 'title'), 'Home');
      await H.goBack(); // Back: the front page again
      await H.waitForSelector('.app.home');
      assert.equal(new URL(H.url()).hash, '');
      await H.goForward();
      await H.waitForFunction(() => /#puzzle\/[0-9a-f]{10}$/.test(location.href) && !document.querySelector('.app.home'));
      await H.click('#btn-gohome');
      await H.waitForSelector('.app.home');
      assert.equal(new URL(H.url()).hash, '');
      step('Home button: hidden on the front page, labelled "Home", returns to it; Back and Forward move between front page and puzzle');

      // a local game: Home and Back ask first; Cancel stays, Leave goes to the front page
      await openBox(H, 'local');
      await H.goBack(); // Back closes the window, nothing else
      await H.waitForSelector('#newgame', { state: 'hidden' });
      assert.match(await H.getAttribute('.app', 'class'), /\bhome\b/);
      await openBox(H, 'local');
      await H.click('#btn-start');
      await click(H, 'a1');
      await click(H, 'b1');
      await H.click('#btn-gohome');
      await H.waitForSelector('#leavegame:not([hidden])');
      await H.click('#leavegame-cancel');
      await H.goBack();
      await H.waitForSelector('#leavegame:not([hidden])');
      await H.click('#leavegame-cancel');
      assert.equal(await moves(H), '+a1 +b1');
      await H.click('#btn-settings');
      await H.goBack(); // closes Settings, the game stays
      await H.waitForSelector('#settings', { state: 'hidden' });
      assert.equal(await moves(H), '+a1 +b1');
      await H.goBack();
      await H.waitForSelector('#leavegame:not([hidden])');
      await H.click('#btn-leavegame');
      await H.waitForSelector('.app.home');
      step('a local game in progress: Home and Back ask "Leave this game?" first; Back closes an open window first');

      // a link straight to a puzzle: reload keeps it; Home, then Back returns to it, and one more Back leaves the site
      const D = await page('deep');
      await D.goto('about:blank');
      await D.goto(`${BASE}/#puzzle/${winP.id}`);
      await D.waitForSelector('.puzzlepanel');
      await D.reload();
      await D.waitForFunction((id) => location.hash === '#puzzle/' + id && document.querySelector('.puzzlepanel'), winP.id);
      await D.click('#btn-home');
      await D.waitForSelector('.app.home');
      await D.goBack();
      await D.waitForFunction((id) => location.hash === '#puzzle/' + id && !document.querySelector('.app.home'), winP.id);
      await D.goBack();
      await D.waitForURL('about:blank');
      step('a puzzle link survives a reload; Back from the front page returns to it, and Back never traps (it then leaves the site)');
    }
  }

  // names: the first-visit window refuses a reserved name with a message and saves a valid one on Enter
  const A = await page('A');
  await A.goto(BASE + '/');
  await A.waitForSelector('#namepop:not([hidden])');
  assert.equal(await A.evaluate(() => document.activeElement.id), 'popName');
  await A.fill('#popName', 'Admin');
  await A.press('#popName', 'Enter');
  assert.equal(await A.textContent('#popNameMsg'), 'This name is reserved. Choose another one.');
  assert.ok(await A.isVisible('#namepop'));
  await A.fill('#popName', '  Bálint ');
  await A.press('#popName', 'Enter');
  await A.waitForSelector('#namepop', { state: 'hidden' });
  const savedA = await A.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')));
  assert.equal(savedA.name, 'Bálint');
  assert.equal(savedA.nameSeen, true);
  await A.reload();
  await A.waitForSelector('.app.home');
  assert.ok(await A.isHidden('#namepop'));
  await A.click('#btn-settings');
  assert.equal(await A.inputValue('#playerName'), 'Bálint');
  assert.equal(await A.textContent('#nameHint'), 'Your name is visible to your opponent and to spectators.');
  assert.ok(await A.isHidden('input[name="size"]')); // board size is chosen in the game windows only
  await A.fill('#playerName', 'Admin');
  await A.press('#playerName', 'Tab');
  assert.equal(await A.textContent('#nameMsg'), 'This name is reserved. Choose another one.');
  await A.click('#settings-close');
  step('"Your name" on the first visit: a reserved name is refused, Enter saves a valid one, the window does not return; Settings still changes it');

  // the four game windows: their rows, and closing by X, Esc and a click outside
  const expectRows = {
    classic: ['time', 'size', 'who', 'color'],
    marathon: ['points', 'time', 'size', 'who', 'color'],
    computer: ['mode', 'level', 'color', 'time', 'size'],
    local: ['mode', 'time', 'size'],
  };
  const closers = ['x', 'esc', 'outside'];
  let ci = 0;
  for (const [kind, rows] of Object.entries(expectRows)) {
    for (let k = 0; k < 3; k++) {
      await openBox(A, kind);
      assert.deepEqual(await visibleRows(A), rows, kind);
      const how = closers[ci++ % 3];
      if (how === 'x') await A.click('#newgame-close');
      else if (how === 'esc') await A.keyboard.press('Escape');
      else await A.mouse.click(5, 5); // the dimmed page outside the window
      await A.waitForSelector('#newgame', { state: 'hidden' });
    }
  }
  assert.ok(await A.isVisible('.app.home'));
  step('the four game windows show their own rows and close with X, Esc and a click outside');

  // no window is taller than the screen, at 1024x600 in German and Russian (the longest texts), nor needs scrolling
  for (const lang of ['de', 'ru']) {
    await A.setViewportSize({ width: 1024, height: 600 });
    await A.click('#btn-settings');
    await A.check(`input[name="lang"][value="${lang}"]`, { force: true });
    await A.click('#settings-close');
    for (const kind of Object.keys(expectRows)) {
      await openBox(A, kind);
      if (kind !== 'classic') await A.check('input[name="mode"][value="sixth"]', { force: true }).catch(() => {});
      await A.check('input[name="tpreset"][value="custom"]', { force: true }); // the tallest form: custom time shown
      const m = await A.evaluate(() => {
        const card = document.querySelector('#newgame .card');
        const body = document.querySelector('#ngbody');
        return { h: card.getBoundingClientRect().height, vh: innerHeight, scroll: body.scrollHeight - body.clientHeight };
      });
      assert.ok(m.h <= m.vh - 32, `${lang} ${kind}: ${m.h}px in ${m.vh}px`);
      assert.ok(m.scroll <= 1, `${lang} ${kind}: the window's body scrolls by ${m.scroll}px`);
      await A.keyboard.press('Escape');
    }
  }
  await A.setViewportSize({ width: 1200, height: 820 });
  await A.click('#btn-settings');
  await A.check('input[name="lang"][value="en"]', { force: true });
  await A.click('#settings-close');
  step('every game window fits a 1024x600 screen in German and Russian without scrolling');

  // create
  await openBox(A, 'classic');
  assert.equal(await A.textContent('#newgame-title'), 'Play Classic');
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

  // the title leaves an online game without asking; the seat stays, so the link puts the player back in it
  await A.click('#btn-home');
  await A.waitForSelector('.app.home');
  assert.ok(await A.isHidden('#leavegame'));
  assert.equal(new URL(A.url()).pathname, '/');
  await A.goto(url);
  await A.waitForFunction(() => /You play Red/.test(document.querySelector('#netbar').textContent));
  await moveCount(A, 2);
  step('the title leaves an online game at once and the seat is kept');
  // Back leaves it the same way (no question), Forward returns to it with the seat
  await A.goBack();
  await A.waitForSelector('.app.home');
  assert.ok(await A.isHidden('#leavegame'));
  await A.goForward();
  await A.waitForFunction(() => /You play Red/.test(document.querySelector('#netbar').textContent));
  await moveCount(A, 2);
  assert.ok(await A.isVisible('#btn-gohome'));
  step('Back leaves an online game without asking; Forward returns to it with the seat');

  const C = await page('C');
  await C.goto(url);
  await C.waitForSelector('.board');
  assert.match(await C.textContent('#netbar'), /You are watching/);
  assert.ok(await C.isHidden('#namepop')); // a first visit through a game link: no name window
  assert.equal(await C.innerHTML('#mactions'), '');
  assert.deepEqual(await names(C), ['Ελένη', 'Bálint']);
  await A.waitForFunction(() => document.querySelector('#netbar').textContent.includes('1 spectator'));
  // fair play (ANALYSIS.md): no Analyze button and no engine while the game is live, for players and spectators
  for (const P of [A, B, C]) {
    assert.equal(await P.$('#btn-analyze, #bn-analyze'), null);
    assert.ok(await P.isHidden('#enginepanel'));
    assert.equal(await P.$$eval('#anarrows .anarrow', (els) => els.length), 0);
  }
  step('a third visitor is a spectator without controls; they see the names, the players see "1 spectator"; nobody gets Analyze during the game');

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
  const B2 = await B.context().newPage(); // the same browser profile as B (its seat token)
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
  await openBox(E1, 'classic'); // the name window was closed with X: its guest name stays
  await E1.click('#btn-start');
  await E1.waitForURL(/\/g\//);
  const E2 = await page('E2');
  await E2.goto(E1.url());
  await E2.waitForSelector('.board');
  // nobody chose a name here: the guest name the first-visit window showed was saved and is used
  await E1.waitForFunction(() => /^Guest\d{4}$/.test(document.querySelector('#side-bottom .pname').textContent));
  const guest = await E1.textContent('#side-bottom .pname');
  assert.equal((await E1.evaluate(() => JSON.parse(localStorage.getItem('turrifex.settings.v1')))).name, guest);
  assert.equal(await E2.textContent('#side-top .pname'), guest);
  step('without a chosen name, online games use the saved guest name such as Guest4821');
  await E1.waitForSelector('#banner', { state: 'hidden' });
  await E1.click('#btn-abort');
  await E1.click('[data-abort="yes"]');
  await E2.waitForSelector('#banner:not([hidden])');
  assert.equal(await E2.textContent('#banner .bcard h2'), 'Game aborted');
  assert.equal(await E2.$('#banner [data-rm]'), null);
  step('abort before the second move: "Game aborted" for both, no rematch');

  const D = await page('D');
  await D.goto(BASE + '/g/aaaaaaaaaaaa');
  await D.waitForFunction(() => document.querySelector('#netbar').textContent.includes('This game no longer exists.'));
  step('an unknown game says so');

  // ---------- finished games: replay, export and import (milestone 7) ----------
  // the first game (Bálint red, Ελένη white, +c3 +c4, red resigned) opened in a fresh private window
  const V = await page('V');
  const sockets = [];
  V.on('websocket', (ws) => sockets.push(ws.url()));
  await V.goto(url);
  await V.waitForSelector('#banner:not([hidden])');
  assert.ok(await V.isHidden('#namepop')); // a replay link: no name window
  assert.match(await V.textContent('#netbar'), /^Replay\s*Classic · Unlimited · \d{4}-\d{2}-\d{2}$/);
  assert.equal(await V.textContent('#banner .bcard h2'), 'White wins');
  assert.equal(await V.textContent('#banner .bcard p'), 'Red resigned.');
  assert.equal(await V.textContent('#banner .winner'), 'Ελένη');
  assert.deepEqual(await names(V), ['Ελένη', 'Bálint']);
  assert.equal(await moves(V), '+c3 +c4');
  assert.ok(await V.isVisible('#banner #bn-new'));
  assert.ok(await V.isVisible('#banner #bn-lobby'));
  assert.equal(await V.$('#banner [data-rm]'), null); // no rematch for a visitor
  assert.equal(await V.$$eval('.clock', (els) => els.length), 0); // no clocks
  assert.equal(await V.$('#mactions #btn-resign, #mactions #btn-takeback, #mactions #btn-abort'), null);
  assert.deepEqual(sockets.filter((u) => u.includes('/ws/g/')), []); // the replay needs no socket
  assert.deepEqual(await V.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('turrifex.token.'))), []);
  assert.ok(!/spectator|connected|away|watching/i.test(await V.innerText('.app')));
  // navigate: View board, arrow keys, the buttons
  await V.click('#banner #bn-view');
  await V.keyboard.press('ArrowLeft');
  assert.equal(await V.textContent('#moves .mv.cur'), '+c3');
  assert.match(await V.textContent('#status'), /White to move/);
  await V.click('#nav-first');
  assert.equal(await V.$('#moves .mv.cur'), null);
  await click(V, 'a1'); // nothing can be played
  assert.equal(await moves(V), '+c3 +c4');
  await V.click('#nav-next');
  await V.keyboard.press('ArrowRight');
  assert.equal(await V.textContent('#moves .mv.cur'), '+c4');
  assert.match(await V.textContent('#status'), /White wins/);
  step('a finished game\'s link in a fresh private window: a read-only replay with names, result and navigation, no socket');

  // export from the replay: copy and download give the same text, with nothing that is not on screen
  await V.click('#mactions #btn-copygame');
  await V.waitForFunction(() => document.querySelector('#notice').textContent === 'Game copied.');
  const copied = await V.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /^Turrifex game record\nFormat: 1\nMode: Classic\n/);
  assert.match(copied, /\nRed: Bálint\nWhite: Ελένη\nResult: White wins\nReason: resignation\n/);
  assert.match(copied, /\n\n1\. \+c3 \+c4\n$/);
  const [dl] = await Promise.all([V.waitForEvent('download'), V.click('#mactions #btn-download')]);
  assert.match(dl.suggestedFilename(), /^turrifex-\d{4}-\d{2}-\d{2}-[a-z2-9]{12}\.txt$/);
  const downloaded = require('node:fs').readFileSync(await dl.path(), 'utf8');
  assert.equal(downloaded, copied);
  const tokenA = await A.evaluate((id) => localStorage.getItem('turrifex.token.' + id), url.split('/').pop());
  assert.ok(tokenA && !copied.includes(tokenA));
  step('Copy game and Download game give the same text: settings, names, result, date and moves only');

  // a player of that game sees the same replay over the socket (A has its seat token)
  const A2 = await A.context().newPage(); // the same browser profile as A
  await A2.goto(url);
  await A2.waitForSelector('#banner:not([hidden])');
  assert.match(await A2.textContent('#netbar'), /You play Red\s*Classic · Unlimited · \d{4}-/);
  assert.equal(await A2.textContent('#banner .bcard h2'), 'You lost');
  assert.equal(await moves(A2), '+c3 +c4');
  assert.ok(await A2.isVisible('#banner #bn-copygame'));
  assert.ok(await A2.isVisible('#banner #bn-analyze')); // over: Analyze is offered
  await A2.close();
  step('a player opening the finished game sees the same result and moves, with export');

  // import in the offline single-file page (Play Local Game, "Load game from text or file"): refused texts change
  // nothing; a good one opens as a replay
  await openBox(F, 'local');
  await F.click('#btn-loadgame');
  await F.fill('#loadText', '<html><body><script>window.__pwned=1</script></body></html>');
  await F.click('#btn-load');
  assert.equal(await F.textContent('#load-error'), 'This is not a Turrifex game record.');
  await F.fill('#loadText', copied.replace('1. +c3 +c4', '1. +c3 +c3'));
  await F.click('#btn-load');
  assert.equal(await F.textContent('#load-error'), 'Move 1 by White is not allowed in that position. Nothing was loaded.');
  await F.fill('#loadText', copied.replace('Format: 1', 'Format: 9'));
  await F.click('#btn-load');
  assert.match(await F.textContent('#load-error'), /newer version/);
  await F.setInputFiles('#loadFile', { name: 'evil.txt', mimeType: 'text/plain', buffer: Buffer.from(copied.replace('Red: Bálint', 'Red: <img src=x onerror=alert(1)>')) });
  await F.waitForFunction(() => document.querySelector('#load-error').textContent.includes('missing or damaged'));
  await F.click('#loadgame-close');
  assert.match(await F.getAttribute('.app', 'class'), /\bhome\b/); // still the front page: nothing was loaded
  await openBox(F, 'local');
  await F.click('#btn-loadgame');
  await F.setInputFiles('#loadFile', { name: 'game.txt', mimeType: 'text/plain', buffer: Buffer.from(copied) });
  await F.waitForSelector('#loadgame', { state: 'hidden' });
  // a loaded game opens on the analysis board (ANALYSIS.md): no result card, the result is in the line above the board
  assert.match(await F.textContent('#netbar'), /^Analysis board\s*Loaded game · .* · White wins$/);
  assert.ok(await F.isHidden('#banner'));
  assert.deepEqual(await names(F), ['Ελένη', 'Bálint']);
  assert.equal(await moves(F), '+c3 +c4');
  assert.equal(await F.$('#banner #bn-lobby'), null); // offline: no online play
  assert.equal(await F.evaluate(() => window.__pwned), undefined);
  assert.ok(await F.isDisabled('#nav-prev'), 'a loaded game opens at move 0');
  await F.click('#nav-last');
  step('Load game in the offline page: bad, too new, illegal and hostile texts are refused with a message; a good one opens on the analysis board');

  // engine analysis (ANALYSIS.md): on by default on a desktop, three lines, an estimate, arrows; a line's move plays into
  // the tree; Stop; Lines and Show arrows
  await F.waitForFunction(() => document.querySelectorAll('#enginepanel:not([hidden]) .eline').length === 3);
  assert.ok(await F.isVisible('#evalbar'));
  assert.match(await F.innerText('#enginepanel .engest'), /^\d+ %[\s\S]*\d+ %[\s\S]*estimate$/);
  assert.ok((await F.$$eval('#anarrows .anarrow', (els) => els.length)) >= 1);
  if ((await F.textContent('#an-run')) === 'Stop') await F.click('#an-run'); // stopped: the lines stay as they are
  assert.equal(await F.textContent('#an-run'), 'Analyse');
  const firstLine = await F.$$eval('#enginepanel .eline.l1 .pvm', (els) => els.map((e) => e.textContent));
  assert.ok(firstLine.length >= 2, 'a line of several moves');
  await F.click('#enginepanel .eline.l1 .pvm >> nth=1'); // its first two moves go into the tree
  assert.equal(await moves(F), `+c3 +c4 ${firstLine[0]} ${firstLine[1]}`);
  await F.click('#nav-first');
  await F.click('#nav-next');
  await click(F, 'a1'); // a variation instead of +c4
  assert.match(await F.innerText('#moves .atree'), /\(\s*1…\s*\+a1\s*\)/);
  assert.equal(await F.$$eval('#moves .amv.var', (els) => els.length), 3);
  await F.waitForFunction(() => document.querySelector('#an-run') && document.querySelector('#an-run').textContent === 'Stop');
  await F.click('#an-run');
  assert.equal(await F.textContent('#an-run'), 'Analyse');
  await F.click('#btn-angame');
  await F.click('#enginepanel [data-lines="1"]');
  await F.waitForFunction(() => document.querySelectorAll('#enginepanel .eline').length === 1);
  await F.uncheck('#an-arrows');
  assert.equal(await F.$$eval('#anarrows .anarrow', (els) => els.length), 0);
  await F.check('#an-arrows');
  await F.click('#enginepanel [data-lines="3"]');
  step('engine analysis: three lines with an estimate and arrows; a line\'s moves play into the tree; a variation; Stop, Lines, Show arrows');

  // a Marathon game opens on the analysis board for stepping and variations, without the engine
  const { gameRecordFrom, exportGameText } = await import(path.join(__dirname, '../src/game-record.js'));
  const marathon = exportGameText(gameRecordFrom({ config: { mode: 'sixth', size: 5, firstPlayer: 'r', drawOnThreefold: true, winPoints: 6 }, moves: ['+c3', '+c4', '+b2'], result: null }));
  const loadText = async (text) => {
    await F.click('#btn-home');
    await openBox(F, 'local');
    await F.click('#btn-loadgame');
    await F.fill('#loadText', text);
    await F.click('#btn-load');
    await F.waitForSelector('#loadgame', { state: 'hidden' });
    assert.ok(await F.isDisabled('#nav-prev'), 'a loaded game opens at move 0');
    await F.click('#nav-last');
  };
  await loadText(marathon);
  assert.equal(await F.textContent('#an-block'), 'Engine analysis is available for Classic games only');
  assert.ok(await F.isHidden('#evalbar'));
  assert.equal(await F.$$eval('#anarrows .anarrow, #enginepanel .eline', (els) => els.length), 0);
  await click(F, 'a1');
  assert.equal(await moves(F), '+c3 +c4 +b2 +a1');
  step('a Marathon game opens on the analysis board; the engine says it is for Classic games only');
  await loadText(copied);

  // play on from the position after move 1, as an untimed game on this screen
  await F.click('#nav-first');
  await F.click('#nav-next');
  await F.click('#mactions #btn-playon');
  await F.click('#btn-playon-two');
  assert.equal(await moves(F), '+c3');
  assert.equal(await F.$$eval('.clock', (els) => els.length), 0);
  assert.equal(await F.isHidden('#netbar'), true);
  await click(F, 'a1');
  assert.equal(await moves(F), '+c3 +a1');
  step('"Play on from here" continues a loaded game from the shown position as an untimed local game');

  // timed game lost on time by the server alarm, with nobody sending anything
  const T1 = await page('T1');
  await T1.goto(BASE + '/');
  await openBox(T1, 'classic');
  await T1.check('input[name="color"][value="r"]', { force: true });
  assert.ok(await T1.isHidden('#customTime'));
  await T1.check('input[name="tpreset"][value="custom"]', { force: true }); // Custom shows base and increment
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

  // ---------- lobby (milestone 6) ----------
  const openLobby = async (p) => {
    await dismissName(p);
    if (await p.isVisible('#newgame')) await p.click('#newgame-close');
    await p.click('#btn-lobby');
    await p.waitForSelector('#lobby:not([hidden])');
  };
  const rowOf = (p, name) => p.locator('#seeks tr', { has: p.locator('bdi', { hasText: name }) });

  // milestone 8: an empty lobby offers a game against the computer
  const E = await page('E');
  await E.goto(BASE + '/');
  await openLobby(E);
  await E.waitForSelector('#lobby-bot');
  assert.equal(await E.textContent('#lobby-bot'), 'Play against the computer');
  await E.click('#lobby-bot');
  await E.waitForSelector('#newgame:not([hidden])');
  assert.equal(await E.textContent('#newgame-title'), 'Play against Computer');
  assert.ok(await E.isHidden('#lobby'));
  step('an empty lobby has a "Play against the computer" button that opens the Play against Computer window');

  // P creates a public game from the lobby's Create game button
  const P = await page('P');
  await P.goto(BASE + '/');
  await setName(P, 'Pál');
  await openLobby(P);
  await P.click('#lobby-create');
  assert.equal(await P.textContent('#newgame-title'), 'Play Classic');
  assert.ok(await P.isChecked('input[name="who"][value="public"]'));
  assert.equal(await P.textContent('#btn-start'), 'Create and list');
  await P.click('#btn-start');
  await P.waitForURL(/\/g\/[a-z2-9]{12}$/);
  const pUrl = P.url();
  await P.waitForSelector('.bcard.wait');
  assert.match(await P.textContent('#banner'), /Your game is listed in the lobby/);
  // the creator, still on the game page, sees the game marked as theirs, with Cancel
  await openLobby(P);
  await P.waitForSelector('#seeks tr.mine');
  assert.match(await rowOf(P, 'Pál').textContent(), /Your game/);
  assert.equal(await rowOf(P, 'Pál').locator('button').textContent(), 'Cancel');
  await P.click('#lobby-close');
  step('a public game: created from the lobby, listed, marked as the creator\'s own with Cancel');

  // R opens the lobby too, but from now on its list is not updated (a stale list), until R clicks Join
  const R = await page('R');
  let stale = false;
  await R.routeWebSocket(/\/ws\/lobby$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (String(m).includes('"claim"')) stale = false;
      server.send(m);
    });
    server.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (msg.type === 'list' && stale) return;
      ws.send(m);
    });
  });
  await R.goto(BASE + '/');
  await openLobby(R);
  await rowOf(R, 'Pál').waitFor();
  stale = true;

  // Q joins it from the lobby and lands in the game as the second player
  const Q = await page('Q');
  await Q.goto(BASE + '/');
  await setName(Q, 'Quentin');
  await openLobby(Q);
  const qRow = rowOf(Q, 'Pál');
  await qRow.waitFor();
  const cells = await qRow.locator('td').allTextContents();
  assert.deepEqual(cells.slice(1, 4), ['Classic', 'Unlimited', 'Random']);
  await qRow.locator('button[data-join]').click();
  await Q.waitForURL(pUrl);
  await Q.waitForSelector('.board');
  await P.waitForSelector('#banner', { state: 'hidden' });
  await Q.waitForFunction(() => document.querySelector('#side-top .pname').textContent === 'Pál');
  await P.waitForFunction(() => document.querySelector('#side-top .pname').textContent === 'Quentin');
  step('a second window joins the listed game from the lobby and plays it');

  // R still shows the game; Join is refused with a message, and the list is refreshed without it
  assert.equal(await rowOf(R, 'Pál').count(), 1);
  await rowOf(R, 'Pál').locator('button[data-join]').click();
  await R.waitForFunction(() => document.querySelector('#lobby-msg').textContent === 'That game is no longer available.');
  await rowOf(R, 'Pál').waitFor({ state: 'detached' });
  assert.equal(new URL(R.url()).pathname, '/');
  step('a third window with a stale list is told "That game is no longer available." and its list refreshes');

  // Play now: two windows pick the same preset and are paired into one game with random colours
  const S1 = await page('S1');
  const S2 = await page('S2');
  for (const s of [S1, S2]) {
    await s.goto(BASE + '/');
    await openLobby(s);
  }
  await S1.click('#quick button[data-preset="classic-3+2"]');
  await S1.waitForFunction(() => document.querySelector('#quick').textContent.includes('Looking for an opponent: Classic · 3+2'));
  await S2.waitForFunction(() => {
    const b = document.querySelector('#quick button[data-preset="classic-3+2"]');
    return b && b.textContent.includes('1 waiting');
  });
  await S2.click('#quick button[data-preset="classic-3+2"]');
  await S1.waitForURL(/\/g\/[a-z2-9]{12}$/);
  await S2.waitForURL(S1.url());
  await S1.waitForSelector('.board');
  await S2.waitForSelector('.board');
  const you = [await S1.textContent('#netbar'), await S2.textContent('#netbar')].join(' ');
  assert.match(you, /You play Red/);
  assert.match(you, /You play White/);
  step('Play now: two windows choosing Classic 3+2 are paired into the same game, one red and one white');

  // the 2-minute question (5 s on the test server): create a public game instead
  const S3 = await page('S3');
  await S3.goto(BASE + '/');
  await openLobby(S3);
  await S3.click('#quick button[data-preset="marathon-unlimited"]');
  await S3.waitForSelector('#quick [data-q="keep"]', { timeout: 15000 });
  assert.match(await S3.textContent('#quick'), /Nobody has picked this game/);
  await S3.click('#quick [data-q="keep"]');
  await S3.waitForSelector('#quick [data-q="instead"]', { timeout: 15000 });
  await S3.click('#quick [data-q="instead"]');
  await S3.waitForURL(/\/g\/[a-z2-9]{12}$/);
  await S3.waitForSelector('.bcard.wait');
  assert.match(await S3.textContent('#banner'), /listed in the lobby/);
  await openLobby(S2);
  assert.match(await rowOf(S2, 'Guest').filter({ hasText: 'Marathon, 6 points' }).first().textContent(), /Marathon, 6 points/);
  step('Play now: after the long wait, "Keep waiting" asks again later; "Create a public game instead" lists one');

  // ---------- milestone 9: security headers, reports, the admin page, deleting a finished game ----------
  const res = await fetch(BASE + '/');
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'none'.*connect-src 'self'.*worker-src blob:/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-robots-tag'), null);
  assert.equal((await fetch(url)).headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(await (await fetch(BASE + '/robots.txt')).text(), /Disallow: \/g\//);
  const home = await page('home');
  await home.goto(BASE + '/');
  assert.ok((await home.getAttribute('meta[name="description"]', 'content')).length > 50);
  assert.equal(await home.evaluate(() => document.fonts.check('600 20px "Turrifex Title"', 'TURRIFEX')), true);
  await openBox(home, 'computer');
  await home.check('input[name="botLevel"][value="beginner"]', { force: true });
  await home.check('input[name="color"][value="r"]', { force: true });
  await home.click('#btn-start');
  await click(home, 'c3');
  await moveCount(home, 2); // the computer's Web Worker (from a blob: URL) answered under the security policy
  step('security headers on the served page; the computer opponent\'s Web Worker runs under the policy; robots.txt and noindex');

  // footer: Privacy, Terms and Credits (DRAFT marked), also from the Play online window, in the chosen language
  await home.click('.app .foot [data-legal="privacy"]');
  await home.waitForSelector('#legal:not([hidden])');
  assert.equal(await home.textContent('#legal-title'), 'Privacy Policy');
  assert.match(await home.textContent('#legal-draft'), /^DRAFT/);
  assert.match(await home.textContent('#legal-body'), /Finished games are deleted 365 days after they end/);
  await home.click('#legal-close');
  await home.click('#btn-lobby');
  await home.click('#lobby .foot [data-legal="credits"]');
  assert.equal(await home.textContent('#legal-title'), 'Credits');
  assert.ok(await home.isHidden('#legal-draft'));
  assert.equal((await fetch(BASE + (await home.getAttribute('#legal-body a', 'href')))).status, 200); // /fonts/OFL.txt
  await home.click('#legal-close');
  assert.ok(await home.isVisible('#lobby')); // back to the window it was opened from
  await home.click('#lobby-close');
  step('footer links open the draft Privacy Policy and Terms, and the Credits with the font licence');

  // a fresh game between RP (red) and RQ (white)
  const RP = await page('RP');
  await RP.goto(BASE + '/');
  await openBox(RP, 'classic');
  await RP.check('input[name="color"][value="r"]', { force: true });
  await RP.click('#btn-start');
  await RP.waitForURL(/\/g\/[a-z2-9]{12}$/);
  const url3 = RP.url();
  const RQ = await page('RQ');
  await RQ.goto(url3);
  await RQ.waitForSelector('.board');
  await RP.waitForSelector('#banner', { state: 'hidden' });
  await click(RP, 'c3');
  await moveCount(RQ, 1);
  // Report (a player, during the game): reason required, text limited, sent once
  await RQ.click('#mactions #btn-report');
  await RQ.waitForSelector('#report:not([hidden])');
  await RQ.click('#btn-sendreport');
  assert.equal(await RQ.textContent('#report-error'), 'Choose a reason.');
  await RQ.check('input[name="reportReason"][value="abuse"]', { force: true });
  await RQ.fill('#reportText', '<img src=x onerror=alert(1)> rude\nsecond line');
  assert.equal(await RQ.getAttribute('#reportText', 'maxlength'), '500');
  await RQ.click('#btn-sendreport');
  await RQ.waitForFunction(() => document.querySelector('#notice').textContent === 'Thank you. Your report has been sent.');
  assert.ok(await RQ.isHidden('#report'));
  assert.equal(await RQ.$('#mactions #btn-report'), null); // reported: no second report from this page
  const spectator = await page('spectator');
  await spectator.goto(url3);
  await spectator.waitForFunction(() => document.querySelector('#netbar').textContent.includes('You are watching'));
  assert.equal(await spectator.$('#btn-report, #bn-report'), null); // only players can report
  const again = await RQ.evaluate(async (id) => {
    const r = await fetch(`/api/games/${id}/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: localStorage.getItem('turrifex.token.' + id), reason: 'other' }) });
    return [r.status, (await r.json()).error];
  }, url3.split('/').pop());
  assert.deepEqual(again, [409, 'ALREADY_REPORTED']);
  step('Report: a player picks a reason and sends it once; spectators get no Report button; a second report is refused');

  // the admin page: wrong token refused, right token shows the report as plain text; mark handled; take down
  const ADM = await page('admin');
  await ADM.goto(BASE + '/admin');
  await ADM.waitForSelector('#admin-login:not([hidden])');
  assert.ok(await ADM.isHidden('.app'));
  assert.equal(await ADM.getAttribute('meta[name="robots"]', 'content'), 'noindex, nofollow');
  await ADM.fill('#adminToken', 'not-the-right-token-but-long-enough');
  await ADM.click('#admin-login button[type="submit"]');
  await ADM.waitForFunction(() => document.querySelector('#admin-login-msg').textContent === 'Wrong token.');
  await ADM.fill('#adminToken', ADMIN_TOKEN);
  await ADM.click('#admin-login button[type="submit"]');
  await ADM.waitForSelector('#admin-main:not([hidden])');
  assert.ok(!ADM.url().includes(ADMIN_TOKEN));
  assert.equal(await ADM.evaluate(() => sessionStorage.getItem('turrifex.admin')), ADMIN_TOKEN);
  assert.deepEqual(await ADM.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('admin'))), []);
  const item = ADM.locator('.areport', { hasText: url3.split('/').pop() }).first();
  assert.equal(await item.locator('.atext').textContent(), '<img src=x onerror=alert(1)> rude\nsecond line');
  assert.equal(await ADM.$('.atext img'), null);
  assert.match(await item.locator('.ahead b').textContent(), /^Abusive behaviour$/);
  assert.equal(await item.locator('a').getAttribute('href'), '/g/' + url3.split('/').pop());
  await item.locator('button[data-action="handled"]').click();
  await ADM.waitForFunction((id) => ![...document.querySelectorAll('.areport')].some((li) => li.textContent.includes(id)), url3.split('/').pop()); // handled reports are hidden
  await ADM.check('#admin-showHandled');
  const handled = ADM.locator('.areport.handled', { hasText: url3.split('/').pop() }).first();
  await handled.locator('button[data-action="takedown"]').click();
  await handled.locator('button[data-action="takedown-yes"]').click();
  await ADM.waitForFunction(() => document.querySelector('#admin-msg').textContent === 'The game has been taken down.');
  await RP.waitForFunction(() => document.querySelector('#netbar').textContent.includes('This game no longer exists.'));
  await RQ.waitForFunction(() => document.querySelector('#netbar').textContent.includes('This game no longer exists.'));
  const gone = await page('gone');
  await gone.goto(url3);
  await gone.waitForFunction(() => document.querySelector('#netbar').textContent.includes('This game no longer exists.'));
  await ADM.reload(); // the token stays in this tab
  await ADM.waitForSelector('#admin-main:not([hidden])');
  await ADM.click('#admin-signout');
  await ADM.waitForSelector('#admin-login:not([hidden])');
  assert.equal(await ADM.evaluate(() => sessionStorage.getItem('turrifex.admin')), null);
  step('the admin page: wrong token refused, report text shown as text, mark handled, take down (players and visitors see it is gone), sign out');

  // a player deletes the first finished game (url): confirmation, then the link says it no longer exists for everyone
  const A3 = await A.context().newPage();
  await A3.goto(url);
  await A3.waitForSelector('#banner #bn-delgame');
  await A3.click('#banner #bn-delgame');
  await A3.waitForSelector('#delgame:not([hidden])');
  await A3.click('#delgame-close'); // Cancel changes nothing
  assert.ok(await A3.isHidden('#delgame'));
  assert.equal((await fetch(BASE + '/api/games/' + url.split('/').pop())).status, 200);
  await A3.click('#banner #bn-delgame');
  await A3.click('#btn-delgame');
  await A3.waitForFunction(() => document.querySelector('#netbar').textContent.includes('This game no longer exists.'));
  assert.equal((await fetch(BASE + '/api/games/' + url.split('/').pop())).status, 404);
  await V.goto(url);
  await V.waitForFunction(() => document.querySelector('#netbar').textContent.includes('This game no longer exists.'));
  await A3.close();
  step('Delete this game: a player confirms, the record is gone, and the link says it no longer exists');

  assert.deepEqual(errors, []);
  await browser.close();
  console.log('all browser checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
