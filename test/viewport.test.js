// The visible area used by windows and bottom sheets with a text field (src/viewport.js, tester feedback December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { visibleArea, stableHeight } from '../src/viewport.js';

test('visibleArea: the visual viewport when there is one, the window otherwise; pinch zoom ignored', () => {
  assert.deepEqual(visibleArea(null, 800), { height: 800, top: 0 });
  assert.deepEqual(visibleArea({ height: 520, offsetTop: 0, scale: 1 }, 800), { height: 520, top: 0 }); // keyboard shown
  assert.deepEqual(visibleArea({ height: 520, offsetTop: 140, scale: 1 }, 800), { height: 520, top: 140 }); // panned down
  assert.deepEqual(visibleArea({ height: 400, offsetTop: 90, scale: 2 }, 800), { height: 800, top: 0 }); // pinch zoom
  assert.deepEqual(visibleArea({ height: 0, offsetTop: 0 }, 800), { height: 800, top: 0 });
});

test('windows follow the visible area and never squeeze their content; the page starts the watcher', () => {
  const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  assert.match(css, /\.overlay \{[^}]*top: var\(--vvtop, 0px\);[^}]*height: var\(--vvh, 100%\);/);
  assert.match(css, /\.card \{[^}]*max-height: calc\(var\(--vvh, 100vh\) - 32px\);/);
  assert.match(css, /\.card > :not\(\.ngbody\) \{ flex-shrink: 0; \}/);
  assert.match(ui, /watchViewport\(window, document\)/);
  // interactive-widget is not set: it could not be verified in Firefox (see ARCHITECTURE.md)
  const html = fs.readFileSync(new URL('../src/index.template.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /interactive-widget/);
});

test('stableHeight: on touch devices only a width or orientation change resizes the board; with a mouse every change', () => {
  const up = { w: 360, h: 640, landscape: false };
  assert.equal(stableHeight(null, up, true), up);
  // the address bar hides (taller) and shows again, the keyboard opens: ignored
  for (const h of [700, 590, 340]) assert.equal(stableHeight(up, { w: 360, h, landscape: false }, true), up);
  const side = { w: 640, h: 360, landscape: true };
  assert.equal(stableHeight(up, side, true), side); // turned
  const wider = { w: 400, h: 640, landscape: false };
  assert.equal(stableHeight(up, wider, true), wider); // split screen made wider
  const mouse = { w: 360, h: 500, landscape: false };
  assert.equal(stableHeight(up, mouse, false), mouse); // a desktop window resized
});
