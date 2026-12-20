// Settings, "Tower badge" (tester feedback, December 2026): the badge on each tower shows its number of disks or the
// chess piece it moves like. These tests tie the icons to the engine's movement table, so the two can never drift
// apart, and check the icons' contrast on every background a badge is drawn on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { KING_HEIGHT, pieceName, reachTargets, squareIndex, squareName } from '../src/engine.js';
import { TOWER_BADGE_MODES, TOWER_BADGE_ICONS, towerBadgeMode, towerBadgePiece, towerBadgeInner } from '../src/tower-badge.js';

const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const ui = fs.readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');

// How each chess piece moves, written down here independently of the engine: [file, rank] steps, and whether the
// piece slides (any number of steps) or not. The game's "pawn" moves one step orthogonally (README.md, the Rules page).
const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const CHESS = {
  pawn: { steps: ORTH, slide: false },
  rook: { steps: ORTH, slide: true },
  knight: { steps: [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]], slide: false },
  bishop: { steps: DIAG, slide: true },
  queen: { steps: [...ORTH, ...DIAG], slide: true },
};

/** The squares a piece on `from` reaches on an empty board of `size` (the reference). */
function chessReach(piece, from, size) {
  const f0 = from % size;
  const r0 = (from - f0) / size;
  const out = new Set();
  for (const [df, dr] of CHESS[piece].steps) {
    for (let k = 1; k < size; k++) {
      const f = f0 + df * k;
      const r = r0 + dr * k;
      if (f < 0 || r < 0 || f >= size || r >= size) break;
      out.add(r * size + f);
      if (!CHESS[piece].slide) break;
    }
  }
  return out;
}

/**
 * The squares the engine lets a tower of `height` on `from` reach: a move always ends on another tower, so each square
 * is probed with one other tower on it and nothing else on the board (sliders then reach it if it is on their line).
 */
function engineReach(height, from, size) {
  const out = new Set();
  for (let j = 0; j < size * size; j++) {
    if (j === from) continue;
    const cells = Array(size * size).fill('');
    cells[from] = 'r'.repeat(height);
    cells[j] = 'w';
    if (reachTargets(cells, size, from).includes(j)) out.add(j);
  }
  return out;
}

test('the badge shows the piece the engine moves the tower like: heights 1 to 5, on every square of both boards', () => {
  for (const size of [4, 5]) {
    for (let from = 0; from < size * size; from++) {
      for (let h = 1; h <= 5; h++) {
        const piece = towerBadgePiece(h);
        assert.ok(CHESS[piece], `height ${h}: ${piece} is not one of the moving pieces`);
        const got = [...engineReach(h, from, size)].sort((a, b) => a - b).map((i) => squareName(i, size));
        const want = [...chessReach(piece, from, size)].sort((a, b) => a - b).map((i) => squareName(i, size));
        assert.deepEqual(got, want, `${size}x${size}, ${squareName(from, size)}, height ${h}: the engine's moves are not a ${piece}'s`);
      }
    }
  }
  // and no two heights move alike, so each icon means one movement
  const c3 = squareIndex('c3', 5);
  const patterns = [1, 2, 3, 4, 5].map((h) => [...engineReach(h, c3, 5)].sort().join());
  assert.equal(new Set(patterns).size, 5);
});

test('a tower of 6 or more is a King: the King icon, and the engine gives it no moves', () => {
  assert.equal(KING_HEIGHT, 6);
  for (const h of [6, 7, 8, 12]) {
    assert.equal(towerBadgePiece(h), 'king');
    const cells = Array(25).fill('w');
    cells[12] = 'r'.repeat(h);
    assert.deepEqual(reachTargets(cells, 5, 12), [], `height ${h} moves`);
  }
  assert.equal(towerBadgePiece(5), 'queen');
});

test('the mapping is the engine\'s own and matches the Rules page', () => {
  for (let h = 1; h <= 12; h++) assert.equal(towerBadgePiece(h), pieceName(h));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(towerBadgePiece), ['pawn', 'rook', 'knight', 'bishop', 'queen', 'king']);
  // the Rules page's table and the board's badge both take the piece from towerBadgePiece
  assert.match(ui, /const rows = \[1, 2, 3, 4, 5, KING_HEIGHT\]\n    \.map\(\(h\) => \{\n      const p = towerBadgePiece\(h\);/);
  assert.match(ui, /towerBadgeInner\(h, x \+ CELL - 16, y \+ 17, settings\.towerBadge, \{ size: 17 \}\)/);
});

test('one icon per piece, inline path data only (no font, no emoji, no file)', () => {
  assert.deepEqual(Object.keys(TOWER_BADGE_ICONS).sort(), ['bishop', 'king', 'knight', 'pawn', 'queen', 'rook']);
  for (const [name, d] of Object.entries(TOWER_BADGE_ICONS)) {
    assert.match(d, /^M[MmLlHhVvCcSsQqAaZz0-9 .,-]+$/, `${name}: not plain path data`);
    // inside the 20 x 20 box
    const nums = d.match(/-?\d*\.?\d+/g).map(Number);
    assert.ok(nums.every((n) => n > -20 && n < 20.5), `${name}: a number outside the box`);
  }
  for (let h = 1; h <= 7; h++) {
    const inner = towerBadgeInner(h, 84, 17, 'piece');
    assert.match(inner, new RegExp(`^<path class="bpiece" data-piece="${pieceName(h)}" transform="translate\\([\\d. ]+\\) scale\\([\\d.]+\\)" d="[^"]+"/>$`));
    assert.ok(!/<text/.test(inner), 'no text in piece mode');
  }
});

test('number mode is as before: the number of disks, a King keeps its crown sign', () => {
  for (let h = 1; h <= 5; h++) assert.equal(towerBadgeInner(h, 84, 17, 'number'), `<text x="84" y="17.5">${h}</text>`);
  assert.equal(towerBadgeInner(7, 84, 17, 'number'), '<text x="84" y="17.5">♚︎</text>');
});

test('the setting: number by default, anything unknown is the default', () => {
  assert.deepEqual(TOWER_BADGE_MODES, ['number', 'piece']);
  assert.equal(towerBadgeMode(null), 'number');
  assert.equal(towerBadgeMode({}), 'number');
  assert.equal(towerBadgeMode({ towerBadge: 'piece' }), 'piece');
  assert.equal(towerBadgeMode({ towerBadge: 'both' }), 'number');
  assert.equal(towerBadgeMode({ towerBadge: 7 }), 'number');
  // saved with the other settings and read back at start
  assert.match(ui, /s\.towerBadge = towerBadgeMode\(s\);/);
  assert.match(ui, /settings\.towerBadge = towerBadgeMode\(\{ towerBadge: el\.value \}\);\n      saveSettings\(\);/);
});

test('the badge keeps its size in both modes and carries a label with the piece and the number', () => {
  // one circle of radius 11 for every badge, whatever is inside
  assert.match(ui, /<g class="badge" role="img" aria-label="\$\{escapeAttr\(label\)\}" data-h="\$\{h\}"><title>\$\{escapeAttr\(label\)\}<\/title><circle cx="\$\{x \+ CELL - 16\}" cy="\$\{y \+ 17\}" r="11"\/>/);
  assert.match(ui, /const badgeLabel = \(h\) => t\('badge\.label', \{ piece: /);
  // the icon is drawn 17 units high in the 22-unit circle (the browser test compares the boxes in both modes)
  assert.match(towerBadgeInner(5, 84, 17, 'piece', { size: 17 }), /translate\(75\.5 8\.5\) scale\(0\.85\)/);
});

// --- contrast (WCAG 2 ratio), as test/marker-contrast.test.js ---
const hex = (h) => [0, 2, 4].map((i) => parseInt(h.slice(1 + i, 3 + i), 16) / 255);
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const over = (fg, a, bg) => fg.map((c, i) => a * c + (1 - a) * bg[i]);

test('the piece icons reach 3:1 against the badge on both square colours and over both disk colours', () => {
  // the badge's circle: black at some opacity (style.css .badge circle), drawn over the square (or a tall tower's disks)
  const m = /\.badge circle \{ fill: rgba\(0, 0, 0, ([\d.]+)\); \}/.exec(css);
  assert.ok(m, 'the badge circle colour');
  const alpha = Number(m[1]);
  const icon = /\.badge \.bpiece \{ fill: (#[0-9a-f]{6}|#fff); \}/i.exec(css);
  assert.ok(icon, 'the icon colour');
  const fg = hex(icon[1] === '#fff' ? '#ffffff' : icon[1]);
  const backgrounds = {};
  for (const id of ['woodDark', 'woodLight']) {
    const f = new RegExp(`<filter id="${id}"[\\s\\S]*?values="([^"]+)"`).exec(ui);
    const v = f[1].trim().split(/\s+/).map(Number);
    for (const n of [0, 1]) backgrounds[`${id} (grain ${n})`] = [v[0] * n + v[4], v[5] * n + v[9], v[10] * n + v[14]];
  }
  for (const c of ['r', 'w']) {
    const d = new RegExp(`${c}: \\{ top: '(#[0-9a-f]{6})', side: '(#[0-9a-f]{6})'`, 'i').exec(ui);
    backgrounds[`${c} disk top`] = hex(d[1]);
    backgrounds[`${c} disk side`] = hex(d[2]);
  }
  const report = [];
  for (const [name, bg] of Object.entries(backgrounds)) {
    const badge = over([0, 0, 0], alpha, bg);
    const r = ratio(fg, badge);
    report.push(`${name}: ${r.toFixed(2)}`);
    assert.ok(r >= 3, `icon on the badge over ${name}: ${r.toFixed(2)}:1`);
  }
  assert.equal(report.length, 8);
  console.log(`# badge icon contrast: ${report.join(', ')}`);
});
