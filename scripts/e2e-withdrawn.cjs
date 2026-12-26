// An old link to a withdrawn puzzle in a real browser (PUZZLES.md, "Withdrawing a puzzle"): in each of the six
// languages the window says that the puzzle was withdrawn, it fits a phone screen, and its button leads to the Puzzles
// screen with a puzzle to solve; an id that never existed still gets "not found". Not part of `npm test`.
//   node build.mjs && npm run test:e2e:withdrawn
//   SHOTS=<folder>            also save screenshots there
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const DIST = path.join(__dirname, '..', 'dist');
const { ids, replaced = {} } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'puzzles', 'blocklist.json'), 'utf8'));
const BLOCKED = ids.filter((id) => !replaced[id]);
const LANGS = ['en', 'hu', 'de', 'fr', 'ru', 'es'];

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(DIST, p === '/' ? 'index.html' : p);
  if (p.startsWith('/api/') || !file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end('{"error":"NOT_FOUND"}');
  }
  res.writeHead(200, { 'content-type': { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2' }[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const { STRINGS } = await import('../src/i18n.js');
  const browser = await chromium.launch();
  const id = BLOCKED[BLOCKED.length - 1];
  for (const lang of LANGS) {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 568 } });
    await ctx.addInitScript((l) => localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: l })), lang);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}#puzzle/${id}`);
    const box = page.locator('#withdrawn .card');
    await box.waitFor();
    const text = await page.locator('#withdrawn-text').innerText();
    assert.equal(text, STRINGS[lang]['pz.withdrawn.text']);
    console.log(`${lang}: ${text}`);
    const r = await box.boundingBox();
    assert.ok(r.x >= 0 && r.x + r.width <= 320 && r.y >= 0 && r.y + r.height <= 568, `${lang}: fits 320 x 568`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `withdrawn-${lang}.png`) });
    await page.click('#btn-withdrawn');
    await box.waitFor({ state: 'hidden' });
    await page.waitForFunction((x) => /^#puzzle\/[0-9a-f]{10}$/.test(location.hash) && !location.hash.includes(x), id);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  const page = await browser.newPage();
  await page.goto(`${base}#puzzle/0000000000`);
  await page.waitForFunction(() => /not found/.test(document.body.innerText));
  assert.ok(await page.locator('#withdrawn').isHidden());
  // a puzzle that became a part of a longer one: its old link opens the longer one, with no window
  for (const [old, by] of Object.entries(replaced).slice(0, 3)) {
    const p = await browser.newPage();
    await p.goto(`${base}#puzzle/${old}`);
    await p.waitForFunction((x) => location.hash === `#puzzle/${x}`, by);
    assert.ok(await p.locator('#withdrawn').isHidden());
    await p.close();
    console.log(`${old} -> ${by}`);
  }
  await browser.close();
  server.close();
  console.log('ok');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
