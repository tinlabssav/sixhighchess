// The phone interface (December 2026): cheap checks of the page source. The real checks run in a browser
// (scripts/e2e-mobile.cjs, npm run test:e2e:mobile).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../src/index.template.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');

test('the viewport tag fits phones and never disables pinch zoom', () => {
  const meta = html.match(/<meta name="viewport" content="([^"]+)">/);
  assert.ok(meta);
  assert.match(meta[1], /width=device-width/);
  assert.match(meta[1], /viewport-fit=cover/); // env(safe-area-inset-*) for notches
  assert.doesNotMatch(meta[1], /user-scalable|maximum-scale/);
});

test('sideways overflow is fixed at its causes, not hidden on the page', () => {
  assert.doesNotMatch(css, /(html|body)[^{}]*\{[^}]*overflow-x\s*:\s*hidden/);
  assert.match(css, /touch-action: manipulation/);
  assert.match(css, /overscroll-behavior-y: contain/);
});

test('the phone-only parts are hidden on desktop', () => {
  assert.match(css, /^\.menubtn, \.stepbar, \.mnav \.mtoggle, \.sheetback \{ display: none; \}$/m);
  for (const id of ['btn-menu', 'stepbar', 'moves-toggle', 'sheetback', 'step-down', 'step-up', 'step-cancel']) assert.match(html, new RegExp(`id="${id}"`));
});

test('the stepper always adds a disk with "+" (the arrow-key setting is for the keys only)', () => {
  assert.match(ui, /byId\('step-up'\)\.addEventListener\('click', \(\) => selection && setCount\(selection\.count \+ 1\)\)/);
  assert.match(ui, /byId\('step-down'\)\.addEventListener\('click', \(\) => selection && setCount\(Math\.max\(1, selection\.count - 1\)\)\)/);
});

test('the Home button: a link to the front page with a translated label, hidden on the front page itself', () => {
  assert.match(html, /<a href="\/" id="btn-gohome" class="homebtn" data-i18n-title="btn\.home">/);
  assert.match(html, /<a href="\/" id="btn-home" data-i18n="app\.name">/); // the title is a link too
  assert.match(css, /^\.app\.home \.homebtn \{ display: none; \}$/m);
  assert.match(ui, /for \(const id of \['btn-home', 'btn-gohome'\]\)/); // both do what the title does
});
