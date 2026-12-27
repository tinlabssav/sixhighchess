// The Rush leaderboard in a real browser (PUZZLES.md, "Rush leaderboard"): runs started and checked by the real server code
// (worker/rush-host.js and its routes, in this process, with a fake storage), the end screen's place, the leaderboard window
// (ties, the own row, nothing moves when the data arrives, 44 px targets), the fallback to a local run ("Not ranked") when
// the server does not answer and in the offline file, that the new lines fit in all six languages, and the admin page.
// Not part of `npm test` (needs a browser). Serves dist/ itself.
//   node build.mjs && npm run test:e2e:rush-board
//   ENGINES=chromium,webkit   other engines, if installed (default: chromium)
//   SHOTS=<folder>            also save screenshots there
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const playwright = require('playwright');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ENGINES = (process.env.ENGINES || 'chromium').split(',');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png' };
const readPuzzles = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'puzzles', f), 'utf8')).puzzles;
const CLASSIC = readPuzzles('classic.json');
const WARMUPS = readPuzzles('beginner.json');
const PUZZLES = Object.fromEntries(CLASSIC.concat(WARMUPS).map((p) => [p.id, p]));
const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'phone-360', viewport: { width: 360, height: 740 }, touch: true },
];
const ADMIN = 'an-admin-token-for-this-test-only';
const LANGS = ['en', 'hu', 'de', 'fr', 'ru', 'es'];
// other players on both Survival boards: 1, 2, 2, 4, ... and a long and a hidden name
const OTHERS = [[60, 'Anna'], [41, 'Wwwwwwwwwwwwwwwwwwww'], [41, 'Béla'], [30, null], ...Array.from({ length: 14 }, (_, i) => [29 - i, 'Player' + i]), [1, 'Lena'], [1, 'Otto']];

/** The server: dist/ and /api/rush/* by the real code. control: {down, delay}; log: what was asked. */
async function serve() {
  const load = (f) => import(pathToFileURL(path.join(ROOT, f)).href);
  const [{ RushHost, rushHostModes }, { rushRouteResponse }, { LeaderboardHost }, { FakeStorage }, { rushBoardWeek }, { adminResponse }] = await Promise.all(
    ['worker/rush-host.js', 'worker/rush-routes.js', 'worker/leaderboard-host.js', 'test/helpers/cloud.js', 'src/rush-board.js', 'worker/moderation.js'].map(load),
  );
  const storage = new FakeStorage();
  const host = new RushHost({ storage, modes: rushHostModes(CLASSIC, WARMUPS) });
  const lb = new LeaderboardHost({ storage: new FakeStorage() });
  for (const period of [rushBoardWeek(Date.now()).key, 'all']) {
    OTHERS.forEach(([score, name], i) => storage.data.set(`b:survival:${period}:${String(i).padStart(32, '0')}`, { score, name, at: Date.now() }));
  }
  const s = { control: { down: false, delay: 0 }, log: [] };
  const server = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/api/rush/')) {
      let text = '';
      for await (const c of req) text += c;
      if (s.control.down) return req.socket.destroy();
      const now = Date.now();
      const out = await rushRouteResponse(
        { method: req.method, path: p, contentType: req.headers['content-type'], text },
        { now, addr: 'f'.repeat(32), gate: (t, a, n) => lb.gate(t, a, n), rush: { start: (r) => host.start(r, now), finish: (r) => host.finish(r, now), board: (r) => host.board(r, now) } },
      );
      s.log.push({ path: p, body: JSON.parse(text), status: out.status, answer: out.body });
      await new Promise((r) => setTimeout(r, s.control.delay));
      res.writeHead(out.status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(out.body));
    }
    if (p.startsWith('/api/admin/')) {
      let text = '';
      for await (const c of req) text += c;
      const now = Date.now();
      const out = await adminResponse(
        { method: req.method, path: p, authorization: req.headers.authorization, contentType: req.headers['content-type'], text, addr: 'f'.repeat(32) },
        { secret: ADMIN, now, reports: { adminAllowed: async () => ({ ok: true }), adminFailed: async () => {}, list: async () => [] }, rush: { adminList: (r) => host.adminList(r, now), adminRemove: (r) => host.adminRemove(r, now), deletePlayer: (h) => host.deletePlayer(h) } },
      );
      res.writeHead(out.status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(out.body));
    }
    const file = path.join(DIST, p === '/' || p === '/admin' ? 'index.html' : p);
    if (p.startsWith('/api/') || !file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"error":"NOT_FOUND"}');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  s.base = `http://127.0.0.1:${server.address().port}`;
  s.close = () => server.close();
  return s;
}

const INIT = (language) => {
  if (location.protocol === 'about:') return;
  if (!localStorage.getItem('turrifex.settings.v1')) localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language }));
  const real = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => real() + skew;
  window.__advance = (ms) => (skew += ms);
};

const boxes = (page, list) =>
  page.evaluate((sels) => sels.map((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return [s, ...[r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10)];
  }), list);
const small = (page, sel) =>
  page.evaluate((s) => [...document.querySelectorAll(s)].map((b) => [b.textContent, b.getBoundingClientRect()]).filter(([, r]) => r.width && (r.height < 43.5 || r.width < 43.5)).map(([n, r]) => `${n}: ${r.width}x${r.height}`), sel);
const WINDOW = ['#rushboard .card', '#rushboard-reset', '#rushboard-list', '#rushboard-me', '#rushboard .card > p:last-child'];
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function check(engine, browser, size) {
  const { STRINGS } = await import(pathToFileURL(path.join(ROOT, 'src/i18n.js')).href);
  const s = await serve();
  const tag = `${engine}/${size.name}`;
  const context = async (language = 'en') => {
    const ctx = await browser.newContext({ viewport: size.viewport, hasTouch: size.touch, isMobile: size.touch && engine !== 'firefox', deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
    ctx.setDefaultTimeout(15_000);
    await ctx.addInitScript(INIT, language);
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message));
    return page;
  };
  const page = await context();
  const press = (sel) => (size.touch ? page.tap(sel) : page.click(sel));
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `rush-board-${engine}-${size.name}-${name}.png`) });
  const sq = (q) => (size.touch ? page.tap(`.cell[data-sq="${q}"] rect.sq`, { force: true }) : page.click(`.cell[data-sq="${q}"] rect.sq`, { force: true }));
  const current = () => page.$eval('#board', (b) => b.dataset.rushPuzzle);
  const moved = (id) => page.waitForFunction((old) => document.querySelector('#board').dataset.rushPuzzle !== old || !document.querySelector('#banner').hidden, id);
  const solveWarmup = async () => {
    const id = await current();
    await page.waitForTimeout(700); // faster than a person would be refused
    const [, from, to] = /^\d?([a-f]\d)-([a-f]\d)/.exec(PUZZLES[id].line[0]);
    await sq(from);
    if (!size.touch) await page.keyboard.press(String(await page.$$eval(`.cell[data-sq="${from}"] .disk`, (x) => x.length)));
    await sq(to);
    await moved(id);
  };
  const miss = async () => {
    const id = await current();
    const right = PUZZLES[id].line[0].replace('#', '');
    await sq((await page.$$eval('.cell.empty', (x) => x.map((e) => e.dataset.sq))).find((q) => `+${q}` !== right));
    await moved(id);
  };
  const place = () => page.textContent('#rush-place');
  const label = () => page.$eval('.rushpanel .pzprog', (e) => e.textContent);
  const reset = (delay = 0, down = false) => {
    s.control.delay = delay;
    s.control.down = down;
    s.log.length = 0;
  };

  // 1. the start screen's button; the window keeps its layout while the data is on its way and after it arrived
  await page.goto(`${s.base}/#rush`);
  await page.waitForSelector('.rushstart [data-rush="board"]');
  if (size.touch) assert.deepEqual(await small(page, '#banner button'), [], `${tag}: small targets on the start screen`);
  reset(700);
  await press('.rushstart [data-rush="board"]');
  await page.waitForSelector('#rushboard:not([hidden])');
  const loading = await boxes(page, WINDOW);
  await page.waitForFunction(() => /No results yet/.test(document.querySelector('#rushboard-list').textContent)); // 3 minutes: nobody yet
  assert.deepEqual(await boxes(page, WINDOW), loading, `${tag}: the window moved when an empty board arrived`);
  await page.click('#rushboard label:has(input[value="survival"])');
  await page.waitForSelector('.rktable');
  assert.deepEqual(await boxes(page, WINDOW), loading, `${tag}: the window moved when the board arrived`);
  assert.match(await page.textContent('#rushboard-reset'), /^Resets in (\d d )?(\d+:)?\d+:\d\d$/, `${tag}: countdown`);
  const rows = await page.$$eval('.rktable tbody tr', (x) => x.map((r) => ({
    rank: [...r.cells[0].children].filter((c) => !c.classList.contains('sr')).map((c) => c.textContent).join(''),
    sr: r.querySelector('.sr').textContent, name: r.querySelector('bdi').textContent, score: r.cells[2].textContent, h: r.getBoundingClientRect().height, x: r.cells[1].getBoundingClientRect().x,
  })));
  assert.equal(rows.length, OTHERS.length, `${tag}: rows`);
  assert.deepEqual(rows.slice(0, 5).map((r) => r.rank), ['1', '2', '', '4', '5'], `${tag}: the rank stands on the first row of a tie`);
  assert.deepEqual(rows.slice(0, 4).map((r) => r.sr), ['Rank 1', 'Rank 2, tied', 'Rank 2, tied', 'Rank 4'], `${tag}: ranks for screen readers`);
  assert.equal(rows[3].name, 'Name hidden');
  assert.deepEqual([...new Set(rows.map((r) => r.h))], [40], `${tag}: row heights`);
  assert.equal(new Set(rows.map((r) => r.x)).size, 1, `${tag}: aligned`);
  assert.ok(await page.$eval('#rushboard-list', (e) => e.scrollHeight > e.clientHeight && e.scrollWidth <= e.clientWidth), `${tag}: the list scrolls down only`);
  assert.equal(await sideways(page), 0, `${tag}: the page scrolls sideways`);
  assert.equal(await page.textContent('#rushboard-me'), 'You have no result on this list yet.');
  if (size.touch) assert.deepEqual(await small(page, '#rushboard button, #rushboard .seg span'), [], `${tag}: small targets in the window`);
  await shot('window');
  await press('#rushboard-close');
  await page.waitForSelector('#rushboard', { state: 'hidden' });

  // 2. a Survival run the server started: played, sent, ranked; the end screen does not move when the answer arrives
  reset(300);
  await press('.rushmode[data-mode="survival"]');
  await page.waitForSelector('#rushbar.survival');
  assert.equal(s.log[0].path, '/api/rush/start');
  assert.doesNotMatch(await label(), /Not ranked/, `${tag}: a ranked run is called not ranked`);
  await solveWarmup();
  await miss();
  await page.reload(); // the run goes on, and is still the server's
  await page.waitForSelector('#rushbar.survival');
  await page.waitForFunction(() => document.querySelectorAll('#rushbar .rkx.on').length === 1);
  await page.waitForTimeout(300);
  await miss();
  s.control.delay = 900;
  await miss();
  await page.waitForSelector('#rush-place');
  assert.equal(await place(), 'Sending the result…');
  const end = await boxes(page, ['#banner .rushcard', '#rush-place', '#banner .rbgrid', '#board']);
  await page.waitForFunction(() => /number/.test(document.querySelector('#rush-place').textContent));
  assert.equal(await place(), 'You share number 19 this week', `${tag}: the place`);
  assert.deepEqual(await boxes(page, ['#banner .rushcard', '#rush-place', '#banner .rbgrid', '#board']), end, `${tag}: the end screen moved`);
  if (size.touch) assert.deepEqual(await small(page, '#banner button'), [], `${tag}: small targets on the end screen`);
  const sent = s.log.filter((r) => r.path === '/api/rush/finish');
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].status, sent[0].answer.score, sent[0].body.name, sent[0].body.answers.map((a) => a[3])], [200, 1, 'Tester', [1, 0, 0, 0]]);
  await shot('end');

  // 3. its Leaderboard button: the same mode, the own row marked, the own place below
  await press('#banner [data-rush="board"]');
  await page.waitForSelector('.rktable tr.me');
  assert.match(await page.textContent('.rktable tr.me'), /You · Tester/);
  assert.equal(await page.textContent('#rushboard-me'), 'Your best rank: 19, tied · Score: 1');
  await page.click('#rushboard label:has(input[value="all"])');
  await page.waitForFunction(() => /since the start/.test(document.querySelector('#rushboard-reset').textContent) && document.querySelector('.rktable tr.me'));
  await page.goBack();
  await page.waitForSelector('#rushboard', { state: 'hidden' });

  // 4. a reload of the results asks the board
  await page.reload();
  await page.waitForFunction(() => /You share number 19/.test((document.querySelector('#rush-place') || {}).textContent));

  // 5. a run the server refuses (more time claimed than has passed): "Not ranked", no reason
  reset();
  await page.goto(`${s.base}/#rush/3min`);
  await page.waitForSelector('#rushcover:not([hidden])');
  await page.waitForSelector('#rushcover', { state: 'hidden' });
  await solveWarmup();
  await page.evaluate(() => window.__advance(30_000));
  await solveWarmup();
  await page.evaluate(() => window.__advance(181_000));
  await page.waitForFunction(() => /^Not ranked$/.test((document.querySelector('#rush-place') || {}).textContent));
  assert.deepEqual(s.log.map((r) => r.status), [200, 422]);

  // 6. no server: a local run after the wait, called not ranked at once and at the end; nothing is sent, the best is kept
  reset(0, true);
  await press('#banner [data-rush="again"]');
  await page.waitForSelector('#rushcover:not([hidden])');
  assert.match(await label(), /Not ranked/, `${tag}: the local run has no label`);
  await page.waitForSelector('#rushcover', { state: 'hidden' });
  for (let i = 0; i < 3; i++) await solveWarmup();
  s.control.down = false;
  await page.evaluate(() => window.__advance(181_000));
  await page.waitForSelector('#rush-place');
  assert.equal(await place(), 'Not ranked');
  assert.match(await page.textContent('#banner .rushcard'), /New personal best/);
  await page.waitForTimeout(200);
  assert.deepEqual(s.log, [], `${tag}: a local run was sent`);
  // a server that answers too late is no server
  reset(4000);
  await press('#banner [data-rush="again"]');
  await page.waitForSelector('#rushcover:not([hidden])', { timeout: 3800 });
  assert.match(await label(), /Not ranked/);
  assert.deepEqual(page.errors, [], `${tag}: page errors`);

  // 7. the offline file: no Leaderboard button, "Not ranked"
  const off = await context();
  await off.goto(pathToFileURL(path.join(DIST, 'index.html')).href + '#rush');
  await off.waitForSelector('.rushstart');
  assert.equal(await off.$('[data-rush="board"]'), null, `${tag}: a Leaderboard button in the offline file`);
  await off.click('.rushmode[data-mode="survival"]');
  await off.waitForSelector('#rushbar.survival');
  assert.match(await off.$eval('.rushpanel .pzprog', (e) => e.textContent), /Not ranked/);
  assert.deepEqual(off.errors, []);

  // 8. the texts fit in every language
  reset();
  await Promise.all(LANGS.map(async (lang) => {
    const p = await context(lang);
    await p.goto(`${s.base}/#rush`);
    await p.click('.rushstart [data-rush="board"]');
    await p.click('#rushboard label:has(input[value="survival"])');
    await p.waitForSelector('.rktable');
    const cut = await p.evaluate(() => [...document.querySelectorAll('.rkline, .rktable th')].filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent));
    assert.deepEqual(cut, [], `${tag}/${lang}: cut off`);
    assert.equal(await sideways(p), 0, `${tag}/${lang}: sideways`);
    // the longest texts of the two places: big numbers, shared
    const long = ['rb.place', 'rb.placeTied', 'rb.week', 'rb.weekTied', 'rb.sending', 'rb.unranked'].map((k) => [k, STRINGS[lang][k].replace('{rank}', '12345').replace('{score}', '1234')]);
    const over = await p.evaluate((list) => {
      const me = document.querySelector('#rushboard-me');
      const line = document.createElement('p'); // the end screen's line, in a card as narrow as there
      line.className = 'rushplace';
      const card = document.querySelector('.rushcard');
      card.appendChild(line);
      const out = list.filter(([k, text]) => {
        const el = k.startsWith('rb.place') ? me : line;
        el.textContent = text;
        return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth;
      });
      line.remove();
      return out;
    }, long);
    assert.deepEqual(over, [], `${tag}/${lang}: too long`);
    if (size.touch) assert.deepEqual(await small(p, '#banner button, #rushboard button'), [], `${tag}/${lang}: small targets`);
    if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `rush-board-${engine}-${size.name}-${lang}.png`) });
    assert.deepEqual(p.errors, []);
    await p.context().close();
  }));

  // 9. the admin page: a board, one entry removed, then everything of a player after a question
  const a = await context();
  await a.goto(`${s.base}/admin`);
  await a.fill('#adminToken', ADMIN);
  await a.press('#adminToken', 'Enter');
  await a.waitForSelector('#admin-main:not([hidden])');
  await a.selectOption('#admin-rush-mode', 'survival');
  const listed = (n) => a.waitForFunction((k) => document.querySelectorAll('#admin-rush-list > li').length === k, n);
  await listed(OTHERS.length + 1);
  assert.match(await a.textContent('#admin-rush-list > li'), /1\. Anna · Score: 60 · .* · Player code 00000000/);
  await a.click('#admin-rush-list [data-rush-action="remove"]');
  await listed(OTHERS.length);
  await a.click('#admin-rush-list [data-rush-action="all"]'); // Béla: both boards
  assert.match(await a.textContent('#admin-rush-list .ask'), /both modes and all periods/);
  await a.click('#admin-rush-list [data-rush-action="all-yes"]');
  await listed(OTHERS.length - 1);
  assert.equal(await a.textContent('#admin-rush-msg'), 'Entries removed: 2');
  await a.selectOption('#admin-rush-period', 'all');
  await listed(OTHERS.length); // Anna's all-time entry is still there
  assert.equal(await sideways(a), 0, `${tag}: the admin page scrolls sideways`);
  assert.deepEqual(a.errors, []);
  s.close();
  console.log(`ok ${tag}`);
}

(async () => {
  for (const engine of ENGINES) {
    let browser;
    try {
      browser = await playwright[engine].launch();
    } catch (e) {
      console.log(`skip ${engine}: ${e.message.split('\n')[0]}`);
      continue;
    }
    const res = await Promise.allSettled(SIZES.map((size) => check(engine, browser, size))); // each with its own server
    await browser.close();
    const bad = res.filter((r) => r.status === 'rejected');
    for (const b of bad) console.error(b.reason);
    if (bad.length) process.exit(1);
  }
  process.exit(0);
})();
