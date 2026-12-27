// Board markers must be clearly visible on both square colours and over both disk colours (tester feedback, December
// 2026). Every marker is a bright core drawn over a dark halo (src/style.css, the --mk-* variables): on light squares the
// halo carries the contrast, on dark squares the core. This test takes the colours from the code itself (the CSS
// variables, the squares' wood filters and the disk colours in src/ui.js) and fails below 3:1 (WCAG 2 contrast ratio).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');

const MIN = 3;

const hex = (h) => {
  const m = /^#([0-9a-f]{6})$/i.exec(h.trim());
  assert.ok(m, `not a #rrggbb colour: ${h}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
};
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** `fg` drawn with opacity `a` over `bg` (sRGB blending, as browsers do). */
const over = (fg, a, bg) => fg.map((c, i) => a * c + (1 - a) * bg[i]);

/** A CSS custom property from :root. */
function cssVar(name) {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  assert.ok(m, `missing CSS variable ${name}`);
  return m[1].trim();
}

/** The squares: the colours the wood filters can produce (noise 0 and 1, the darkest and lightest grain). */
function squareColours() {
  const out = {};
  for (const id of ['woodDark', 'woodLight']) {
    const m = new RegExp(`<filter id="${id}"[\\s\\S]*?values="([^"]+)"`).exec(ui);
    assert.ok(m, `no colour matrix for ${id}`);
    const v = m[1].trim().split(/\s+/).map(Number);
    // R' = v0 * noise + v4, G' = v5 * noise + v9, B' = v10 * noise + v14
    for (const n of [0, 1]) out[`${id === 'woodDark' ? 'dark' : 'light'} square (grain ${n})`] = [v[0] * n + v[4], v[5] * n + v[9], v[10] * n + v[14]];
  }
  return out;
}

/** The disks (top and side of red and white). */
function diskColours() {
  const out = {};
  for (const c of ['r', 'w']) {
    const m = new RegExp(`${c}: \\{ top: '(#[0-9a-f]{6})', side: '(#[0-9a-f]{6})'`, 'i').exec(ui);
    assert.ok(m, `no disk colours for ${c}`);
    out[`${c === 'r' ? 'red' : 'white'} disk top`] = hex(m[1]);
    out[`${c === 'r' ? 'red' : 'white'} disk side`] = hex(m[2]);
  }
  return out;
}

// marker name -> [core colour variable, opacity variable or null]
const MARKERS = {
  'legal destination': ['--mk-move', null],
  'destination that builds a King': ['--mk-king', null],
  'selected tower': ['--mk-select', null],
  'last move': ['--mk-last', null],
  'blocked by Ko': ['--mk-ko', null],
  'hint (tower to move)': ['--mk-hint', null],
  'engine arrow, best line': ['--mk-arrow', '--mk-arrow-1'],
  'engine arrow, second line': ['--mk-arrow', '--mk-arrow-2'],
  'engine arrow, third line': ['--mk-arrow', '--mk-arrow-3'],
  'your own arrows and circles': ['--mk-draw', '--mk-draw-opacity'],
  'your own, second colour (Shift)': ['--mk-draw-2', '--mk-draw-opacity'],
};

test('every board marker reaches 3:1 against both square colours and both disk colours', () => {
  const halo = hex(cssVar('--mk-halo'));
  const backgrounds = { ...squareColours(), ...diskColours() };
  const report = [];
  for (const [name, [coreVar, opVar]] of Object.entries(MARKERS)) {
    const core = hex(cssVar(coreVar));
    const a = opVar ? Number(cssVar(opVar)) : 1;
    for (const [bgName, bg] of Object.entries(backgrounds)) {
      const best = Math.max(ratio(over(core, a, bg), bg), ratio(over(halo, a, bg), bg));
      report.push(`${name} on ${bgName}: ${best.toFixed(2)}`);
      assert.ok(best >= MIN, `${name} on ${bgName}: ${best.toFixed(2)} < ${MIN}`);
    }
  }
  // the dark squares need the core and the light squares need the halo: neither alone is enough, so both must be drawn
  const sq = squareColours();
  for (const [name, [coreVar]] of Object.entries(MARKERS)) {
    assert.ok(ratio(hex(cssVar(coreVar)), sq['dark square (grain 1)']) >= MIN, `${name}: core too dark for the dark squares`);
  }
  assert.ok(ratio(halo, sq['light square (grain 0)']) >= MIN, 'halo too light for the light squares');
});

test('every marker draws its dark halo (the CSS uses the variables, the page draws the halo shapes)', () => {
  for (const cls of ['mkh-tgt', 'mkh-sel', 'mkh-last', 'mkh-hint', 'mkh-ko']) assert.ok(ui.includes(cls), `ui.js draws no ${cls}`);
  for (const [coreVar] of Object.values(MARKERS)) assert.ok(css.split(`var(${coreVar})`).length > 1, `${coreVar} is not used`);
  assert.ok(/\.mkh\s*\{[^}]*stroke:\s*var\(--mk-halo\)/.test(css), 'halo shapes do not use --mk-halo');
  assert.ok(/class="ahalo"/.test(ui) && /class="uhalo/.test(ui), 'arrows without a halo');
});

/** The hue of a colour in degrees. */
const hue = ([r, g, b]) => {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

test('your own drawings have a hue no other marker has', () => {
  for (const mine of ['--mk-draw', '--mk-draw-2']) {
    for (const [name, [other]] of Object.entries(MARKERS)) {
      if (other === mine) continue;
      const d = Math.abs(hue(hex(cssVar(mine))) - hue(hex(cssVar(other))));
      // the puzzle hint's pale blue ring is the nearest to the second colour; its frame is square and dashed
      assert.ok(Math.min(d, 360 - d) >= (other === '--mk-hint' ? 15 : 30), `${mine} is too close to ${name}`);
    }
  }
});

// Game review (ANALYSIS.md, "Game review"): the marks' colours (always with their symbol) on every background they are
// drawn on: the panel (move list, Moves strip, review panel), the current move, the movers' tints and hover, the
// legend, the graph, and the board badge's dark disk.
test('every review mark colour reaches 3:1 on the move list, the review panel and the board badge', () => {
  const panel = hex(cssVar('--panel'));
  const rgba = (r, g, b) => [r / 255, g / 255, b / 255];
  const backgrounds = {
    panel,
    'panel 2 (legend)': hex(cssVar('--panel-2')),
    'current move': hex('#3a3220'),
    'hovered move': hex('#292929'),
    "Red's move (tint)": over(rgba(220, 74, 85), 0.18, panel),
    "White's move (tint)": over(rgba(248, 245, 238), 0.12, panel),
    'board badge': hex(cssVar('--mk-halo')),
  };
  const report = [];
  for (const kind of ['inaccuracy', 'mistake', 'blunder', 'king']) {
    const fg = hex(cssVar(`--rv-${kind}`));
    for (const [bg, c] of Object.entries(backgrounds)) {
      const r = ratio(fg, c);
      if (r < MIN) report.push(`${kind} on ${bg}: ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(report, []);
  for (const kind of ['inaccuracy', 'mistake', 'blunder', 'king']) assert.ok(new RegExp(`\\.rv-${kind}\\s*\\{[^}]*var\\(--rv-${kind}\\)`).test(css), `.rv-${kind} does not use --rv-${kind}`);
});

test('the grey box of an unfinished rush puzzle: border at least 3:1, number at least 4.5:1 on the end screen', () => {
  const rule = /\.rushcard \.rushbox\.unfinished \{ color: (#[0-9a-f]{6}); border-color: var\((--[a-z]+)\); \}/.exec(css);
  assert.ok(rule, 'the rule of the grey box');
  const card = hex(cssVar('--panel')); // .bcard's background
  assert.ok(ratio(hex(rule[1]), card) >= 4.5, `number ${ratio(hex(rule[1]), card)}`);
  assert.ok(ratio(hex(cssVar(rule[2])), card) >= 3, `border ${ratio(hex(cssVar(rule[2])), card)}`);
});
