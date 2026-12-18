// Measures how responsive the page stays while the analysis board's engine runs (ANALYSIS.md). Not part of npm test.
//   node build.mjs && node scripts/analysis-perf.cjs
// Opens dist/index.html in Chromium, loads a Classic game, and while the engine analyses (and the user steps through
// the moves every 1.5 s) records the page's long tasks (main-thread work of 50 ms or more, PerformanceObserver
// 'longtask') and the delay of a 16 ms timer (how late the page could react to a tap). Runs at full speed and with the
// CPU slowed down 4x and 6x (Chrome DevTools throttling, roughly a mid-range and a slow phone).
const path = require('node:path');
const { chromium } = require('playwright');

const SECONDS = Number(process.env.SECONDS || 12);

(async () => {
  const { gameRecordFrom, exportGameText } = await import(path.join(__dirname, '../src/game-record.js'));
  const text = exportGameText(gameRecordFrom({ config: { mode: 'basic', size: 5 }, moves: ['+c3', '+c4', '+b2', '+d4', '+b4', '+d2', '+b3', '+d3'], result: null }));
  const browser = await chromium.launch();
  const rows = [];
  for (const [label, rate, touch] of [['desktop, full speed', 1, false], ['desktop, CPU 4x slower', 4, false], ['phone, CPU 6x slower', 6, true]]) {
    const ctx = await browser.newContext(touch ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(() => localStorage.setItem('turrifex.settings.v1', JSON.stringify({ settingsVersion: 2, nameSeen: true, name: 'T', language: 'en', analysis: { engine: true } })));
    const p = await ctx.newPage();
    await p.goto('file://' + path.join(__dirname, '../dist/index.html'));
    await p.click('[data-home="local"]');
    await p.evaluate(() => document.getElementById('btn-loadgame').click());
    await p.fill('#loadText', text);
    await p.click('#btn-load');
    await p.waitForSelector('#enginepanel .eline .pvm');
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const r = await p.evaluate(async (seconds) => {
      const long = [];
      const obs = new PerformanceObserver((list) => list.getEntries().forEach((e) => long.push(e.duration)));
      obs.observe({ type: 'longtask' });
      const lags = [];
      let stop = false;
      (function tick(t0) {
        setTimeout(() => {
          const now = performance.now();
          lags.push(now - t0 - 16);
          if (!stop) tick(now);
        }, 16);
      })(performance.now());
      const stepper = setInterval(() => document.getElementById('nav-prev').click(), 1500);
      await new Promise((res) => setTimeout(res, seconds * 1000));
      stop = true;
      clearInterval(stepper);
      obs.disconnect();
      lags.sort((a, b) => a - b);
      const depth = (document.querySelector('#enginepanel .engstats') || {}).textContent || '';
      return { long, p95: lags[Math.floor(lags.length * 0.95)], max: lags[lags.length - 1], depth };
    }, SECONDS);
    rows.push({ label, longTasks: r.long.length, longestMs: Math.round(Math.max(0, ...r.long)), timerDelayP95Ms: Math.round(r.p95), timerDelayMaxMs: Math.round(r.max), panel: r.depth });
    await ctx.close();
  }
  await browser.close();
  console.table(rows);
})();
