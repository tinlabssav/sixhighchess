// Browser checks for the tester feedback batch of December 2026 (pull request "Tester feedback: result delay, You won /
// You lost, puzzle retries, Ko note, Back to puzzles, analysis from move 0, marker contrast"). Not part of `npm test`.
//   once:  npm install --no-save playwright && npx playwright install chromium firefox webkit
//   then:  node build.mjs && npm run test:e2e:feedback
//          ENGINES=chromium        only some engines (a missing engine is skipped unless ENGINES_REQUIRED=1)
//          PROJECTS=phone          only the phone (or desktop) project      ONLY=resultBot,koNote   only some checks
//          ONLINE=http://localhost:8787   also the online checks, against `npm run dev:e2e` running in another terminal
// The page is served from dist/ by this script. Games against the computer use a stand-in Web Worker that plays a
// fixed list of moves, and Playwright's fake clock (page.clock), so the result delay is checked without waiting.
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
const ONLINE = process.env.ONLINE || '';
const RESULT_DELAY_MS = 2500; // src/result-view.js

// Short Classic games (5x5, Red first) found by a random search with the engine:
const RED_KING = '+b1 +a1 +b2 b1-b2 +c4 +b3 b2-b3 2b3-a1 a1-b3 3b3-c4 c4-b3 +b1 b3-b1#'.split(' '); // Red's 7th move builds a red King
const WHITE_KING = '+e1 +a1 +b1 +b5 +d3 a1-b1 b1-e1 +b3 e1-d3 +a2 d3-b5 b5-b3#'.split(' '); // White's 6th move builds a white King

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

const SETTINGS = () => {
  if (!/^https?:$/.test(location.protocol)) return;
  if (!localStorage.getItem('turrifex.settings.v1')) {
    localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: 'en' }));
  }
};

// The computer's moves come from window.__botLine (notation by ply), answered at once.
const FAKE_BOT = () => {
  window.__botLine = [];
  window.Worker = class {
    constructor() {
      this.onmessage = null;
    }
    postMessage(msg) {
      if (!msg || msg.type !== 'think') return;
      const move = window.__botLine[msg.state.plies];
      setTimeout(() => this.onmessage && this.onmessage({ data: { type: 'move', id: msg.id, move } }), 0);
    }
    terminate() {}
  };
};

/** Clicks (desktop) or taps (phone). */
const presser = (page, project) => (sel, opts = {}) => (project.touch ? page.tap(sel, { force: true, ...opts }) : page.click(sel, { force: true, ...opts }));

/** Plays a move as a person does: the tower (beside its disks, so the whole tower), the number of disks, the target. */
async function playMove(page, project, notation) {
  const press = presser(page, project);
  const pl = /^\+([a-h][1-8])$/.exec(notation);
  if (pl) return press(`.cell[data-sq="${pl[1]}"] rect.sq`);
  const mm = /^(\d+)?([a-h][1-8])-([a-h][1-8])#?$/.exec(notation);
  await press(`.cell[data-sq="${mm[2]}"] rect.sq`, { position: { x: 12, y: 8 } });
  if (mm[1]) await page.keyboard.press(mm[1]);
  await press(`.cell[data-sq="${mm[3]}"] rect.sq`, { position: { x: 12, y: 8 } });
}

const cardShown = (page) => page.evaluate(() => Boolean(document.querySelector('#banner:not([hidden]) .bcard')));
const statusText = (page) => page.textContent('#status');

/** Opens a game against the computer (Beginner, the person plays `color`) with the computer's moves from `line`. */
async function computerGame(page, project, base, line, color = 'r') {
  const press = presser(page, project);
  await page.goto(`${base}/`);
  await page.evaluate(
    ([c]) => {
      const s = JSON.parse(localStorage.getItem('turrifex.settings.v1'));
      s.newGame = { ...(s.newGame || {}), computer: { level: 'beginner', color: c, time: 'unlimited' } };
      localStorage.setItem('turrifex.settings.v1', JSON.stringify(s));
    },
    [color],
  );
  await page.reload();
  await page.evaluate((l) => (window.__botLine = l), line);
  await press('[data-home="computer"]');
  await press('#btn-start');
  await page.waitForSelector('.app:not(.home)');
}

/** Plays `line` up to (not including) ply `upto` in a game against the computer: the person's moves by hand. */
async function playAgainstComputer(page, project, line, upto, me = 'r') {
  for (let i = 0; i < upto; i++) {
    const mine = (i % 2 === 0) === (me === 'r');
    if (mine) await playMove(page, project, line[i]);
    // the computer answers after BOT_MIN_DELAY_MS (fake clock)
    await page.clock.runFor(mine ? 50 : 600);
    await page.waitForFunction((n) => document.querySelectorAll('#moves .mv').length >= n, i + 1, { timeout: 5000 });
  }
}

/** The result card, the status line and the page title say the result from the person's side. */
async function expectPov(page, tag, pov, words) {
  assert.equal(await page.textContent('#banner h2'), words, `${tag}: card title`);
  assert.match(await page.getAttribute('#banner .bcard', 'class'), new RegExp(`\\bpov ${pov}\\b`), `${tag}: card tone`);
  assert.equal(await page.$$eval(`#banner .resicon.${pov} svg, #status .resicon.${pov} svg`, (x) => x.length), 2, `${tag}: ${pov} icons`);
  assert.match(await statusText(page), new RegExp(words), `${tag}: status line`);
  assert.ok(/King/.test(await page.textContent('#banner .bcard p')), `${tag}: reason line`);
  assert.equal(await page.title(), `${words} · Turrifex`, `${tag}: page title`);
  // a different accent colour for a win and a loss (and words and icons too)
  return page.$eval('#banner .bcard', (el) => getComputedStyle(el).borderTopColor);
}

const checks = {};

// 1. The pause before the result. Against the computer, with the fake clock: no card right after the move that builds a
// King (either side's), the last move is highlighted and the status says "Last move"; the card after RESULT_DELAY_MS;
// a click or tap on the board, Enter or Esc shows it at once; a resignation and a local game show it at once.
checks.resultBot = async ({ page, project, tag, base }) => {
  const press = presser(page, project);
  await page.clock.install();
  // the person (Red) builds the King
  await computerGame(page, project, base, RED_KING);
  await playAgainstComputer(page, project, RED_KING, RED_KING.length);
  assert.ok(!(await cardShown(page)), `${tag}: the result card came at once`);
  assert.match(await statusText(page), /Last move: b3-b1/, `${tag}: status during the pause`);
  assert.equal(await page.$$eval('.lastring', (r) => r.length), 2, `${tag}: last move not highlighted`);
  await page.clock.runFor(RESULT_DELAY_MS - 200);
  assert.ok(!(await cardShown(page)), `${tag}: the card before ${RESULT_DELAY_MS} ms`);
  await page.clock.runFor(300);
  assert.ok(await cardShown(page), `${tag}: no card after ${RESULT_DELAY_MS} ms`);
  await expectPov(page, tag, 'won', 'You won');
  // the computer (White) builds the King; skipped by a click or tap on the board
  await computerGame(page, project, base, WHITE_KING);
  await playAgainstComputer(page, project, WHITE_KING, WHITE_KING.length);
  assert.ok(!(await cardShown(page)), `${tag}: the card came at once after the computer's King`);
  await press('.cell[data-sq="c3"] rect.sq');
  assert.ok(await cardShown(page), `${tag}: a ${project.touch ? 'tap' : 'click'} did not skip the pause`);
  await expectPov(page, tag, 'lost', 'You lost');
  // Enter and Esc skip it too
  for (const key of ['Enter', 'Escape']) {
    await computerGame(page, project, base, RED_KING);
    await playAgainstComputer(page, project, RED_KING, RED_KING.length);
    assert.ok(!(await cardShown(page)), `${tag}: card at once (${key})`);
    await page.keyboard.press(key);
    assert.ok(await cardShown(page), `${tag}: ${key} did not skip the pause`);
  }
  // resignation: at once
  await computerGame(page, project, base, RED_KING);
  await playAgainstComputer(page, project, RED_KING, 4);
  await press('#btn-resign');
  await press('[data-resign="r"]');
  assert.ok(await cardShown(page), `${tag}: resignation did not show the result at once`);
  // a local game on one screen: at once
  await page.goto(`${base}/`);
  await press('[data-home="local"]');
  if (await page.isVisible('#btn-start')) await press('#btn-start');
  for (const m of RED_KING) await playMove(page, project, m);
  assert.ok(await cardShown(page), `${tag}: a local game waited`);
  assert.equal(await page.textContent('#banner h2'), 'Red wins', `${tag}: local game wording`);
  assert.match(await statusText(page), /Red wins/);
  assert.equal(await page.$$eval('#banner .resicon, #banner .pov', (x) => x.length), 0, `${tag}: local game card marked as yours`);
  assert.equal(await page.title(), 'Turrifex');
  return 'no card for 2.5 s after a King (yours or the computer\'s), then the card; click/tap, Enter, Esc skip; resignation and local games at once';
};

// 1b. Resign after the end (December 2026 fix). A finished game, "View board", stepping back: the Resign button is disabled
// in the DOM at every position, and a click or tap on it does nothing (no "Resign?" question, the moves and the result
// stay as they were). Against the computer and in a local game; online in resignAfterEndOnline.
const resignState = (page) =>
  page.evaluate(() => {
    const b = document.getElementById('btn-resign');
    return {
      resign: b ? (b.disabled ? 'disabled' : 'live') : 'none',
      asks: document.querySelectorAll('#mactions .ask, #mactions [data-resign], #mactions [data-abort], #mactions [data-tb]').length,
      moves: document.querySelectorAll('#moves .mv').length,
    };
  });

async function expectNoResignAfterEnd(page, project, tag, finalStatus) {
  const press = presser(page, project);
  await press('#bn-view');
  const total = (await resignState(page)).moves;
  for (let step = 0; step <= 3; step++) {
    const at = `${tag} (${step} back)`;
    const s = await resignState(page);
    assert.equal(s.asks, 0, `${at}: a question of a running game is shown`);
    assert.notEqual(s.resign, 'live', `${at}: Resign is clickable`);
    if (s.resign === 'disabled') {
      await press('#btn-resign');
      const after = await resignState(page);
      assert.deepEqual(after, s, `${at}: a ${project.touch ? 'tap' : 'click'} on the disabled Resign changed something`);
    }
    await press('#nav-prev');
  }
  for (let step = 0; step < 4; step++) {
    await press('#nav-next');
    assert.notEqual((await resignState(page)).resign, 'live', `${tag}: Resign clickable stepping forward`);
  }
  assert.equal((await resignState(page)).moves, total, `${tag}: moves changed`);
  assert.match(await statusText(page), finalStatus, `${tag}: the result changed`);
  assert.equal(await page.isVisible('#banner .bcard'), false, `${tag}: the result card came back`);
}

checks.resignAfterEnd = async ({ page, project, tag, base }) => {
  await page.clock.install();
  await computerGame(page, project, base, RED_KING);
  await playAgainstComputer(page, project, RED_KING, RED_KING.length);
  await page.keyboard.press('Escape'); // skip the pause before the result
  assert.ok(await cardShown(page), `${tag}: no result card`);
  await expectNoResignAfterEnd(page, project, `${tag}/computer`, /You won/);
  // a local game on one screen
  const press = presser(page, project);
  await page.goto(`${base}/`);
  await press('[data-home="local"]');
  if (await page.isVisible('#btn-start')) await press('#btn-start');
  for (const m of RED_KING) await playMove(page, project, m);
  assert.ok(await cardShown(page), `${tag}: no result card in the local game`);
  await expectNoResignAfterEnd(page, project, `${tag}/local`, /Red wins/);
  return 'after the end, View board and stepping back: Resign disabled at every position, a click or tap changes nothing (computer, local)';
};

// 3. Multi-step puzzles (15130b1802, win in 2: 1c5-d3, +b1, c5-d5#). After a right move the panel's status line says
// "Correct so far" (a check mark, one right move, never how many are needed) and stays; a wrong move at the second step
// turns it red ("Not the right move"); "Try this move again" goes back to the position before it with 1c5-d3 +b1 kept,
// next to "Restart puzzle"; solving then is not "at the first try". A wrong first move offers only Try again.
checks.puzzleRetry = async ({ newPage, project, tag, base }) => {
  const page = await newPage();
  const press = presser(page, project);
  await page.goto(`${base}/#puzzle/15130b1802`);
  await page.waitForSelector('.app.puzzle');
  const line = () => page.evaluate(() => [...document.querySelectorAll('.pzline')].filter((e) => e.offsetParent).map((e) => `${e.className}|${e.textContent}`));
  const moves = () => page.$$eval('#moves .mv:not(.pzlast)', (els) => els.map((e) => e.textContent.trim()));
  assert.deepEqual(await line(), [], `${tag}: a status line before any move`);
  await playMove(page, project, '1c5-d3');
  assert.deepEqual(await line(), ['pzline ok|✓Correct so farYour right moves: 1'], `${tag}: after a right move ${JSON.stringify(await line())} ${await page.textContent('#status')}`);
  await page.waitForFunction(() => document.querySelectorAll('#moves .mv:not(.pzlast)').length === 2); // the reply +b1
  await page.waitForTimeout(3000); // the old message faded after 3.5 s; the line stays
  assert.deepEqual(await line(), ['pzline ok|✓Correct so farYour right moves: 1'], `${tag}: the line went away`);
  assert.ok(!/in 2|2 moves/.test(await page.textContent('.app')), `${tag}: the puzzle's length is shown`);
  await playMove(page, project, '+c1'); // wrong
  await page.waitForSelector('[data-pz="retrymove"]', { timeout: 6000 });
  assert.deepEqual(await line(), ['pzline bad|✗Not the right move'], `${tag}: after a wrong move`);
  assert.equal(await page.textContent('[data-pz="retrymove"]'), 'Try this move again');
  assert.equal(await page.textContent('[data-pz="again"]'), 'Restart puzzle');
  await press('[data-pz="retrymove"]');
  await page.waitForTimeout(150);
  assert.deepEqual(await moves(), ['1c5-d3', '+b1'], `${tag}: Try this move again did not keep the right moves`);
  assert.deepEqual(await line(), ['pzline ok|✓Correct so farYour right moves: 1'], `${tag}: line after Try this move again`);
  await playMove(page, project, 'c5-d5#');
  await page.waitForSelector('#banner:not([hidden]) .bcard');
  assert.notEqual(await page.textContent('#banner .bcard p'), 'Solved at the first try.', `${tag}: counted as the first try`);
  const pr = await page.evaluate(() => JSON.parse(localStorage.getItem('turrifex.puzzles.v1')));
  assert.equal(pr.attempts['15130b1802'], 1);
  assert.equal(pr.solved['15130b1802'], true);
  // a wrong first move: nothing to keep, only Try again (Enter)
  await press('#banner [data-pz="retry"]');
  await playMove(page, project, '+c1');
  await page.waitForSelector('[data-pz="again"]', { timeout: 6000 });
  assert.equal(await page.$$eval('[data-pz="retrymove"]', (x) => x.length), 0, `${tag}: Try this move again on the first step`);
  assert.equal(await page.textContent('[data-pz="again"]'), 'Try again');
  return 'Correct so far (lasting, count only), Not the right move, Try this move again keeps the right moves, not a first-try solve';
};

// 4. Puzzles show the opponent's last move as the first entry of the move list (labelled, with its colour), and keep it
// while the puzzle goes on; nothing earlier of the game. A destination forbidden only by Ko gets its own marker and a
// note when tapped (tester's puzzle 385e999b8c: Red's last move 1d3-c1 (the player has White), so 1c1-d3 is forbidden; 2c1-d3 is not).
checks.koNote = async ({ newPage, project, tag, base }) => {
  const page = await newPage();
  const press = presser(page, project);
  await page.goto(`${base}/#puzzle/385e999b8c`);
  await page.waitForSelector('.app.puzzle');
  const entries = () => page.$$eval('#moves .mv', (els) => els.map((e) => `${e.className.match(/by-[rw]/)[0]}${e.classList.contains('pzlast') ? '*' : ''} ${e.textContent.replace(/^\d+[.\u2026]/, '')}`));
  assert.deepEqual(await entries(), ['by-r* 1d3-c1'], `${tag}: move list at the start ${await entries()}`);
  assert.equal(await page.textContent('.pzlastlbl'), "Opponent's last move");
  if (project.touch) {
    assert.match(await page.textContent('#mcur'), /1d3-c1/, `${tag}: the Moves strip at the start`);
  }
  // the one disk back to d3 is forbidden only by Ko: a marker, and a note when tapped
  await press('.cell[data-sq="c1"] rect.sq', { position: { x: 12, y: 8 } });
  await page.keyboard.press('1');
  assert.equal(await page.$$eval('.cell[data-sq="d3"] .kotgt', (x) => x.length), 1, `${tag}: no Ko marker on d3`);
  assert.equal(await page.$$eval('.cell[data-sq="d3"] .tgt', (x) => x.length), 0);
  await press('.cell[data-sq="d3"] rect.sq', { position: { x: 12, y: 8 } });
  assert.match(await page.textContent('#notice'), /Ko rule forbids/, `${tag}: no note for the Ko move`);
  assert.deepEqual(await entries(), ['by-r* 1d3-c1'], `${tag}: the Ko move was played`);
  // two disks may go: no Ko marker there; the solution keeps the opponent's move in the list
  await page.keyboard.press('2');
  assert.equal(await page.$$eval('.kotgt', (x) => x.length), 0, `${tag}: Ko marker for two disks`);
  await press('.cell[data-sq="d3"] rect.sq', { position: { x: 12, y: 8 } });
  await page.waitForSelector('#banner:not([hidden]) .bcard');
  const after = await entries();
  assert.deepEqual(after.slice(0, 2), ['by-r* 1d3-c1', 'by-w 2c1-d3'], `${tag}: move list after the move ${after}`);
  // the same note in a game: a local game where Red could undo White's last move
  await page.goto(`${base}/`);
  await press('[data-home="local"]');
  if (await page.isVisible('#btn-start')) await press('#btn-start');
  // found with the engine: after these moves Red may not take one disk from b3 back to b5 (Ko)
  for (const m of ['+b1', '+b3', '+b5', '+b4', 'b4-b5', '1b5-b3']) await playMove(page, project, m);
  await press('.cell[data-sq="b3"] rect.sq', { position: { x: 12, y: 8 } });
  await page.keyboard.press('1');
  assert.equal(await page.$$eval('.cell[data-sq="b5"] .kotgt', (x) => x.length), 1, `${tag}: no Ko marker in a local game`);
  await press('.cell[data-sq="b5"] rect.sq', { position: { x: 12, y: 8 } });
  assert.match(await page.textContent('#notice'), /Ko rule forbids/, `${tag}: no note in a local game`);
  return "opponent's last move first in the list (and the strip), kept after moves; Ko-only destinations marked, a note on tap, in puzzles and games";
};

// 5. "Back to puzzles" on the analysis board opened from a solved puzzle returns to the same puzzle screen as it was
// (result bar, progress, moves; no opening animation, no front page); the browser's Back button does the same.
checks.backToPuzzles = async ({ newPage, project, tag, base }) => {
  const page = await newPage();
  const press = presser(page, project);
  await page.goto(`${base}/#puzzle/15130b1802`);
  await page.waitForSelector('.app.puzzle');
  for (const m of ['1c5-d3']) await playMove(page, project, m);
  await page.waitForFunction(() => document.querySelectorAll('#moves .mv:not(.pzlast)').length === 2);
  await playMove(page, project, 'c5-d5#');
  await page.waitForSelector('#banner:not([hidden]) .bcard');
  const screen = () =>
    page.evaluate(() => ({
      hash: location.hash,
      puzzle: document.querySelector('.app').classList.contains('puzzle'),
      bar: !document.getElementById('resultbar').hidden,
      card: Boolean(document.querySelector('#banner:not([hidden]) .bcard')),
      progress: document.querySelector('.pzprog span').textContent,
      moves: [...document.querySelectorAll('#moves .mv')].map((b) => b.textContent),
      intro: document.getElementById('board').dataset.intro,
    }));
  const want = { hash: '#puzzle/15130b1802', puzzle: true, bar: true, card: false, progress: '1 of 100 solved', intro: '' };
  for (const how of ['button', 'back', 'button']) {
    // from the card the first time, from the result bar after that
    await press(how === 'back' ? '#resultbar [data-pz="analyze"]' : await page.isVisible('#banner [data-pz="analyze"]') ? '#banner [data-pz="analyze"]' : '#resultbar [data-pz="analyze"]');
    await page.waitForSelector('.app.analysis');
    assert.ok(await page.isVisible('#btn-anpuzzles'), `${tag}: no Back to puzzles button`);
    assert.equal(await page.textContent('#btn-anpuzzles'), 'Back to puzzles');
    await playMove(page, project, '1c5-d3'); // a variation on the analysis board
    if (how === 'back') await page.goBack();
    else await press('#btn-anpuzzles');
    await page.waitForSelector('.app.puzzle:not(.analysis)');
    await page.waitForTimeout(100);
    const got = await screen();
    assert.deepEqual({ ...got, moves: undefined }, { ...want, moves: undefined }, `${tag} (${how}): ${JSON.stringify(got)}`);
    assert.equal(got.moves.length, 4, `${tag} (${how}): moves ${got.moves}`);
  }
  return 'Back to puzzles (button and browser Back) returns to the same puzzle: result bar, progress, moves, no animation';
};

// 6. The analysis board opens a finished game or a loaded one at the start (move 0); the step buttons still go to the
// end. From a puzzle it still opens at the puzzle position (checked in e2e-layout.cjs, puzzleRoot).
checks.analysisStart = async ({ newPage, project, tag, base }) => {
  const page = await newPage();
  const press = presser(page, project);
  const cur = () => page.evaluate(() => (document.querySelector('#moves .cur') || {}).textContent || null);
  // the last button (phones: it is in the Moves sheet; the bar under the board has the previous and next buttons)
  const toEnd = async () => {
    if (await page.isVisible('#nav-last')) return press('#nav-last');
    for (let i = 0; i < 40 && !(await page.isDisabled('#nav-next')); i++) await press('#nav-next');
  };
  // a finished local game, Analyze on its result card
  await page.goto(`${base}/`);
  await press('[data-home="local"]');
  if (await page.isVisible('#btn-start')) await press('#btn-start');
  for (const m of RED_KING) await playMove(page, project, m);
  await page.waitForSelector('#banner:not([hidden]) #bn-analyze');
  await press('#bn-analyze');
  await page.waitForSelector('.app.analysis');
  assert.equal(await cur(), null, `${tag}: a finished game opens at ${await cur()}`);
  assert.equal(await page.$$eval('.cell .disk', (x) => x.length), 0, `${tag}: the board is not the starting position`);
  assert.ok(await page.isDisabled('#nav-first'));
  await toEnd();
  assert.match(await cur(), /b3-b1/, `${tag}: the last button`);
  // a loaded game (Load game)
  await page.goto(`${base}/`);
  await press('[data-home="local"]');
  if (await page.isVisible('#btn-start')) await press('#btn-start');
  await page.evaluate(() => document.getElementById('btn-loadgame').click());
  const rows = [];
  for (let i = 0; i < RED_KING.length; i += 2) rows.push(`${i / 2 + 1}. ${RED_KING.slice(i, i + 2).join(' ')}`);
  const text = ['Turrifex game record', 'Format: 1', 'Mode: Classic', 'Win points: 6', 'Board: 5x5', 'First move: Red', 'Repetition draw: yes',
    'Time control: none', 'Red: -', 'White: -', 'Result: Red wins', 'Reason: king', 'Date: -', '', ...rows].join('\n');
  await page.fill('#loadText', text);
  await page.evaluate(() => document.getElementById('btn-load').click());
  await page.waitForSelector('.app.analysis');
  assert.equal(await cur(), null, `${tag}: a loaded game opens at ${await cur()}`);
  assert.equal(await page.$$eval('.cell .disk', (x) => x.length), 0);
  await toEnd();
  assert.match(await cur(), /b3-b1/);
  return 'a finished game and a loaded game open at move 0 on the analysis board; the last button goes to the end';
};

const ONLINE_CHECKS = new Set(['resultOnline', 'resignAfterEndOnline']);

// 1 (online). Two players, a real local server, real time: after the King neither player gets the card at once, both
// get it after the pause; a reload of the finished game shows it at once.
checks.resultOnline = async ({ newPage, project, tag }) => {
  const A = await newPage({ base: ONLINE });
  const B = await newPage({ base: ONLINE });
  const pa = presser(A, project);
  await A.goto(`${ONLINE}/`);
  await pa('[data-home="classic"]');
  await A.check('input[name="color"][value="r"]', { force: true });
  await pa('#btn-start');
  await A.waitForURL(/\/g\/[a-z2-9]{12}$/);
  const url = A.url();
  await B.goto(url);
  await A.waitForSelector('#banner', { state: 'hidden' });
  for (let i = 0; i < RED_KING.length; i++) {
    const P = i % 2 === 0 ? A : B;
    await playMove(P, project, RED_KING[i]);
    for (const X of [A, B]) await X.waitForFunction((n) => document.querySelectorAll('#moves .mv').length >= n, i + 1);
  }
  const t0 = Date.now();
  await A.waitForTimeout(800);
  for (const [who, X] of [['winner', A], ['loser', B]]) assert.ok(!(await cardShown(X)), `${tag}: the ${who} got the card at once`);
  await B.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 6000 });
  await A.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 6000 });
  const waited = Date.now() - t0;
  assert.ok(waited >= RESULT_DELAY_MS - 900, `${tag}: the card after ${waited} ms`);
  await expectPov(A, tag, 'won', 'You won');
  await expectPov(B, tag, 'lost', 'You lost');
  await A.reload();
  await A.waitForSelector('#banner:not([hidden]) .bcard', { timeout: 1500 });
  return `online: no card for both players right after the King, the card ${waited} ms later; a reload shows it at once`;
};

// 1b (online). A finished game between two players: for both, View board and stepping back never shows a live Resign,
// Abort or take-back button, and the result stays.
checks.resignAfterEndOnline = async ({ newPage, project, tag }) => {
  const A = await newPage();
  const B = await newPage();
  const pa = presser(A, project);
  await A.goto(`${ONLINE}/`);
  await pa('[data-home="classic"]');
  await A.check('input[name="color"][value="r"]', { force: true });
  await pa('#btn-start');
  await A.waitForURL(/\/g\/[a-z2-9]{12}$/);
  await B.goto(A.url());
  await A.waitForSelector('#banner', { state: 'hidden' });
  for (let i = 0; i < RED_KING.length; i++) {
    await playMove(i % 2 === 0 ? A : B, project, RED_KING[i]);
    for (const X of [A, B]) await X.waitForFunction((n) => document.querySelectorAll('#moves .mv').length >= n, i + 1);
  }
  for (const [who, X, words] of [['winner', A, /You won/], ['loser', B, /You lost/]]) {
    await X.keyboard.press('Escape');
    await X.waitForSelector('#banner:not([hidden]) .bcard');
    await expectNoResignAfterEnd(X, project, `${tag}/${who}`, words);
    assert.equal(await X.$$eval('#mactions #btn-abort:not([disabled]), #mactions #btn-takeback:not([disabled])', (x) => x.length), 0, `${tag}/${who}: abort or take-back live`);
  }
  return 'online, both players: after the end, View board and stepping back show no live Resign, Abort or take-back';
};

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
        const tag = `${engine}/${project.name}/${name}`;
        if (ONLINE_CHECKS.has(name) && !ONLINE) {
          console.log(`SKIPPED - ${tag}: set ONLINE=http://localhost:8787 with npm run dev:e2e running`);
          continue;
        }
        const ctxOptions = {
          viewport: project.viewport,
          hasTouch: project.touch,
          reducedMotion: 'reduce',
          ...(project.touch && engine !== 'firefox' ? { isMobile: true, deviceScaleFactor: 2 } : {}),
        };
        const errors = [];
        const contexts = [];
        const newPage = async ({ init = null } = {}) => {
          const c = await browser.newContext(ctxOptions);
          contexts.push(c);
          await c.addInitScript(SETTINGS);
          if (init) await c.addInitScript(init);
          const p = await c.newPage();
          p.on('pageerror', (e) => errors.push(e.message));
          return p;
        };
        try {
          const page = await newPage({ init: FAKE_BOT });
          const what = await fn({ page, newPage, engine, project, tag, base: BASE });
          assert.deepEqual(errors, [], `${tag}: page errors: ${errors.join(' | ')}`);
          console.log(`ok - ${tag}: ${what}`);
          results.push(tag);
        } catch (e) {
          console.log(`not ok - ${tag}: ${e.message}`);
          failures.push(`${tag}: ${e.message}`);
        }
        for (const c of contexts) await c.close();
      }
    }
    await browser.close();
  }
  server.close();
  console.log(`\n${results.length} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

module.exports = { checks, playMove, presser };
if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
