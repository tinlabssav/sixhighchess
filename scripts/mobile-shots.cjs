// Contact sheets of the phone interface: docs/mobile/contact-<lang>.jpg (en, hu, de, ru). Each sheet shows the front
// page, a game, the Moves sheet, a result card, a puzzle, the lobby, Settings and the Play Local Game window at
// 360 x 640 and 390 x 844, and a game on a landscape phone (844 x 390). Not part of npm test; needs a browser.
//   terminal 1:  npm run dev:e2e
//   terminal 2:  node scripts/mobile-shots.cjs           (LANGS=en,hu to make some only)
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { chromium } = require('playwright');

const BASE = process.env.BASE || 'http://localhost:8787';
const OUT = path.resolve(__dirname, '../docs/mobile');
const LANGS = (process.env.LANGS || 'en,hu,de,ru').split(',');
const SIZES = [[360, 640], [390, 844]];
const PUZZLE = '15130b1802';

async function screens(browser, lang, [w, h], dir, landscape) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  await ctx.addInitScript((l) => {
    if (!localStorage.getItem('turrifex.settings.v1')) localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'Tester', language: l }));
  }, lang);
  const p = await ctx.newPage();
  const shot = async (n) => {
    await p.waitForTimeout(450);
    await p.screenshot({ path: path.join(dir, `${w}x${h} ${n}.png`), animations: 'disabled', caret: 'hide' });
  };
  const sq = (s) => p.tap(`.cell[data-sq="${s}"]`);
  const radio = (name, value) => p.tap(`label:has(> input[name="${name}"][value="${value}"])`);
  await p.goto(BASE + '/');
  await p.waitForSelector('.app.home');
  await p.evaluate(() => document.fonts.ready);
  if (!landscape) await shot('1 front page');
  await p.tap('[data-home="local"]');
  await radio('mode', 'sixth');
  await radio('tpreset', '5+3');
  if (!landscape) await shot('8 window');
  await p.tap('#btn-start');
  for (const s of ['c3', 'c4', 'c3', 'c4', 'c1', 'c4']) await sq(s); // ends with the tower on c4 selected (the stepper shows)
  await shot(landscape ? 'landscape game' : '2 game');
  if (landscape) return ctx.close();
  await p.tap('#step-cancel');
  await p.tap('#moves-toggle');
  await shot('3 moves sheet');
  await p.tap('#moves-toggle');
  await p.tap('#btn-resign');
  await p.tap('[data-resign="w"]');
  await shot('4 result card');
  await p.goto(`${BASE}/#puzzle/${PUZZLE}`);
  await p.waitForSelector('.puzzlepanel');
  await shot('5 puzzle');
  await p.goto(BASE + '/');
  await p.tap('#btn-menu');
  await p.tap('#btn-lobby');
  await p.waitForSelector('#quick button[data-preset]:not([disabled])');
  await shot('6 lobby');
  await p.tap('#lobby-close');
  await p.tap('#btn-menu');
  await p.tap('#btn-settings');
  await shot('7 settings');
  await ctx.close();
}

async function sheet(browser, dir, out, title) {
  const files = fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const fig = (f) => `<figure><img src="data:image/png;base64,${fs.readFileSync(path.join(dir, f)).toString('base64')}"><figcaption>${f.replace(/\.png$/, '')}</figcaption></figure>`;
  const row = (prefix) => `<div class="row">${files.filter((f) => f.startsWith(prefix)).map(fig).join('')}</div>`;
  const html = `<body><h1>${title}</h1>${row('360x640')}${row('390x844')}${row('844x390')}</body>
    <style>body{margin:0;padding:12px;background:#3a3a3a;color:#eee;font:15px sans-serif}h1{font-size:20px;margin:0 0 10px}
    .row{display:flex;gap:12px;align-items:flex-start;margin-bottom:14px}figure{margin:0}img{display:block;outline:1px solid #666}figcaption{padding-top:4px}</style>`;
  const p = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await p.setContent(html);
  await p.screenshot({ path: out, fullPage: true, type: 'jpeg', quality: 70 });
  await p.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  for (const lang of LANGS) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turrifex-shots-'));
    for (const size of SIZES) await screens(browser, lang, size, dir, false);
    await screens(browser, lang, [844, 390], dir, true);
    const out = path.join(OUT, `contact-${lang}.jpg`);
    await sheet(browser, dir, out, `Turrifex on phones (${lang})`);
    fs.rmSync(dir, { recursive: true });
    console.log(`${path.relative(process.cwd(), out)} (${Math.round(fs.statSync(out).size / 1024)} KB)`);
  }
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
