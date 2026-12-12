// Builds dist/index.html: one self-contained file (CSS + engine + session + UI inlined).
// A single file opens by double-click (browsers block ES-module imports from file://) and is easy to host anywhere.
//   node build.mjs
import fs from 'node:fs';
import { headersFile, robotsFile } from './worker/headers.js';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

// Strip ES-module syntax so the three source files can share one script scope.
const stripModule = (src) =>
  src
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*\r?\n/gm, '')
    .replace(/^export\s+/gm, '');

// protocol.js, clock-sync.js, remote-session.js and online.js are the client side of online play (milestones 3 and 4);
// names.js (milestone 5) is the name rule shared with the server, and must come before protocol.js, which uses it.
// lobby-protocol.js (milestone 6, the presets and message lists) needs protocol.js; lobby-client.js needs online.js.
// Milestone 8: the computer opponent's Web Worker runs this same script (engine.js, bot.js and bot-worker.js are in it):
// ui.js starts it from a Blob URL of the script's own text, BOT_WORKER_SOURCE, so it works from disk too and the page
// carries no second copy of the engine. In the worker there is no document: bot-worker.js answers messages and ui.js
// does not start the page.
const workerPrelude = "const BOT_WORKER_SOURCE = typeof document !== 'undefined' && document.currentScript ? document.currentScript.textContent : null;";

const js = [workerPrelude].concat(['./src/engine.js', './src/clock.js', './src/session.js', './src/i18n.js', './src/storage.js', './src/names.js', './src/protocol.js', './src/retention.js', './src/lobby-protocol.js', './src/clock-sync.js', './src/remote-session.js', './src/game-record.js', './src/replay-session.js', './src/bot.js', './src/bot-worker.js', './src/bot-session.js', './src/online.js', './src/lobby-client.js', './src/site-config.js', './src/legal.js', './src/admin.js', './src/ui.js'].map((f) => stripModule(read(f)))).join('\n');
const script = `(function () {\n'use strict';\n${js}\n})();`;
if (script.includes('</script>')) throw new Error('script contains </script>');

// Optional: if you own a web licence for Abolition, put the file at fonts/Abolition-Regular.woff2 (or .woff / .otf / .ttf)
// and it is embedded into dist/index.html. Without it the page uses a locally installed Abolition, else a free fallback.
let abolitionSrc = '';
for (const [ext, fmt, mime] of [['woff2', 'woff2', 'font/woff2'], ['woff', 'woff', 'font/woff'], ['otf', 'opentype', 'font/otf'], ['ttf', 'truetype', 'font/ttf']]) {
  const url = new URL(`./fonts/Abolition-Regular.${ext}`, import.meta.url);
  if (fs.existsSync(url)) {
    abolitionSrc = `url(data:${mime};base64,${fs.readFileSync(url).toString('base64')}) format('${fmt}'), `;
    console.log(`embedding fonts/Abolition-Regular.${ext}`);
    break;
  }
}

// Milestone 9: the title font (a renamed 17 KB subset of Saira Extra Condensed, open licence) is embedded so the page needs no
// other site and the offline file looks the same. IBM Plex (body text) is served from /fonts/ only (see THIRD-PARTY.md).
const sairaSrc = `url(data:font/woff2;base64,${fs.readFileSync(new URL('./static/fonts/turrifex-title-600.woff2', import.meta.url)).toString('base64')}) format('woff2')`;

const html = read('./src/index.template.html')
  .replace('/*__CSS__*/', () =>
    read('./src/style.css')
      .replace('/*__ABOLITION_SRC__*/', () => abolitionSrc)
      .replace('/*__SAIRA_SRC__*/', () => sairaSrc))
  .replace('/*__JS__*/', () => script);

fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./dist/index.html', import.meta.url), html);
console.log(`dist/index.html written (${(html.length / 1024).toFixed(1)} KB)`);

// Small standalone test pages, copied as they are (milestone 1: WebSocket echo test at /echo.html).
for (const page of ['echo.html']) {
  fs.copyFileSync(new URL(`./src/${page}`, import.meta.url), new URL(`./dist/${page}`, import.meta.url));
  console.log(`dist/${page} copied`);
}

// Milestone 9: the self-hosted fonts (IBM Plex; Saira is embedded above), and the static-file headers and robots.txt,
// written from worker/headers.js so the Worker and the static files say the same.
fs.mkdirSync(new URL('./dist/fonts/', import.meta.url), { recursive: true });
for (const f of fs.readdirSync(new URL('./static/fonts/', import.meta.url))) {
  if (f.startsWith('turrifex-title')) continue; // embedded into index.html
  fs.copyFileSync(new URL(`./static/fonts/${f}`, import.meta.url), new URL(`./dist/fonts/${f}`, import.meta.url));
}
fs.writeFileSync(new URL('./dist/_headers', import.meta.url), headersFile());
fs.writeFileSync(new URL('./dist/robots.txt', import.meta.url), robotsFile());
console.log('dist/fonts, dist/_headers and dist/robots.txt written');
