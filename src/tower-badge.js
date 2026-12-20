// The small badge on each tower (tester feedback, December 2026): its number of disks (the default), or the chess
// piece it moves like. Pure: strings only, no DOM, so Node tests read it directly.
//
// The piece comes from the engine's own pieceName(height) (src/engine.js: 1 pawn, 2 rook, 3 knight, 4 bishop,
// 5 queen, 6 or more a King), which test/tower-badge.test.js ties to the engine's movement table, so the icons can never
// drift from the rules. The icons are silhouettes drawn for this project (no font, no emoji, no third-party file):
// 20 x 20 units, filled with one colour, simple enough to read at the badge's size on a phone (about 10 px high).
import { pieceName } from './engine.js';

/** The choices in Settings, "Tower badge" (`settings.towerBadge`); the first is the default. */
export const TOWER_BADGE_MODES = ['number', 'piece'];

/** The saved choice, cleaned: anything unknown is the default, the number. */
export function towerBadgeMode(stored) {
  const v = stored && typeof stored === 'object' ? stored.towerBadge : null;
  return TOWER_BADGE_MODES.includes(v) ? v : TOWER_BADGE_MODES[0];
}

/** The piece a tower of `height` disks moves like: the engine's own names. */
export const towerBadgePiece = (height) => pieceName(height);

/** The silhouettes (SVG path data in a 20 x 20 box, the piece standing on y = 18), one per piece name. */
export const TOWER_BADGE_ICONS = Object.freeze({
  // a round head on a collar, a flared body, a wide foot
  pawn: 'M10 1.8a3 3 0 1 1 0 6a3 3 0 1 1 0-6z M6.8 8.4h6.4v1.6h-1.3l1.9 4.6H6.2l1.9-4.6H6.8z M4.6 15.2h10.8V18H4.6z',
  // three battlements, a straight body, a wide foot
  rook: 'M4.6 2h2.8v2.2h1.2V2h2.8v2.2h1.2V2h2.8v4.4l-1.8 1.4v6.8H6.4V7.8L4.6 6.4z M4.2 15.2h11.6V18H4.2z',
  // a horse's head facing left: ears, forehead, muzzle, jaw, throat, the arched neck behind
  knight:
    'M14.9 15C16.3 11.2 16.1 6.4 12.6 3.6L11.6 1.6 10.4 3.4C8 3.6 5.6 5.8 3.6 8.8L3.2 10.4C3.6 11.6 4.8 12 5.8 11.4L8.4 10.2 9.8 10.2C8.4 11.6 7.4 13 6.6 15z M4.2 15.4h11.6V18H4.2z',
  // a ball on a pointed mitre with a slit, a collar, a flared stem, a wide foot
  bishop:
    'M10 .9a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z M10 4.2C13 5.8 14 8.4 13 10.6H7C6 8.4 7 5.8 10 4.2z M11.9 5.9l-2.6 2.6.9.9 2.6-2.6z M6.8 11.2h6.4v1.4H6.8z M8.4 12.6h3.2l1.8 2.6H6.6z M4.2 15.4h11.6V18H4.2z',
  // five points with balls, a crown, a band, a wide foot
  queen:
    'M2.6 4.6a1.4 1.4 0 1 1 2.8 0a1.4 1.4 0 1 1-2.8 0z M5.8 2.8a1.4 1.4 0 1 1 2.8 0a1.4 1.4 0 1 1-2.8 0z M8.6 2.1a1.4 1.4 0 1 1 2.8 0a1.4 1.4 0 1 1-2.8 0z M11.4 2.8a1.4 1.4 0 1 1 2.8 0a1.4 1.4 0 1 1-2.8 0z M14.6 4.6a1.4 1.4 0 1 1 2.8 0a1.4 1.4 0 1 1-2.8 0z M3.6 5.8l3.4 3.4.2-4.8 2.2 4.4.6-4.6.6 4.6 2.2-4.4.2 4.8 3.4-3.4-2.2 7H5.8z M5.6 13.4h8.8v1.4H5.6z M4.2 15.4h11.6V18H4.2z',
  // a cross on top, a rounded crown, a band, a wide foot
  king: 'M9.1.6h1.8v1.6h1.6v1.7h-1.6v2.2H9.1V3.9H7.5V2.2h1.6z M10 8.2C11.4 6 14.2 5.4 16 7.2c1 1.6-.4 4-1.6 5.8H5.6C4.4 11.2 3 8.8 4 7.2 5.8 5.4 8.6 6 10 8.2z M5.4 13.6h9.2V15H5.4z M4.2 15.6h11.6V18H4.2z',
});

/**
 * The inside of a tower's badge, centred on (cx, cy): the number of disks (a King, 6 or more, keeps its crown sign
 * in number mode, as before), or the piece's silhouette scaled to `size` units high (`classIcon` on its path).
 */
export function towerBadgeInner(height, cx, cy, mode, { size = 15, kingSign = '♚︎' } = {}) {
  const piece = towerBadgePiece(height);
  if (mode !== 'piece' || !piece) {
    return `<text x="${cx}" y="${cy + 0.5}">${piece === 'king' ? kingSign : height}</text>`;
  }
  const s = size / 20;
  const x = +(cx - 10 * s).toFixed(2);
  const y = +(cy - 10 * s).toFixed(2);
  return `<path class="bpiece" data-piece="${piece}" transform="translate(${x} ${y}) scale(${+s.toFixed(4)})" d="${TOWER_BADGE_ICONS[piece]}"/>`;
}
