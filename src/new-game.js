// The front page's game windows: Play Classic and Play Marathon (online), Play against Computer, Play Local Game.
// Which fields each window shows, the time control presets, defaults, and cleaning of the values each window remembers
// (saved settings, `newGame.<kind>`). Pure: no DOM, so it is tested under plain Node.
import { BASE_MINUTES, INCREMENT_SECONDS } from './clock.js';
import { opponentSettings } from './storage.js';

/** The four windows, in the order of the front page boxes (Puzzles, the third box, has no window). */
export const NEW_GAME_KINDS = ['classic', 'marathon', 'computer', 'local'];

/** Online windows: they create a game on the server (red always moves first there). */
export const NEW_GAME_ONLINE = { classic: true, marathon: true, computer: false, local: false };

/**
 * The rows of each window, in the order shown. mode: Classic or Marathon; points: the Marathon target score (shown only
 * while Marathon is chosen); level: the computer's; color: my colour; time: presets or custom; size: board size; who:
 * who can join; load: the "Load game from text or file" link. Rarely used options stay in Settings, Game settings.
 */
export const NEW_GAME_FIELDS = {
  classic: ['time', 'size', 'who', 'color'],
  marathon: ['points', 'time', 'size', 'who', 'color'],
  computer: ['mode', 'points', 'level', 'color', 'time', 'size'],
  local: ['mode', 'points', 'time', 'size', 'load'],
};

/** Time control presets (a row of buttons), then "Custom", which shows the base and increment controls. */
export const TIME_PRESETS = [
  { id: 'unlimited', baseMin: null, incSec: null },
  { id: '1+0', baseMin: 1, incSec: 0 },
  { id: '3+2', baseMin: 3, incSec: 2 },
  { id: '5+3', baseMin: 5, incSec: 3 },
  { id: '10+0', baseMin: 10, incSec: 0 },
  { id: '15+10', baseMin: 15, incSec: 10 },
];
export const TIME_CUSTOM = 'custom';

const NEW_GAME_LEVELS = ['beginner', 'easy', 'medium', 'hard'];

/** Default values of a window (also the shape of what it remembers). */
export function newGameDefaults(kind) {
  return {
    mode: kind === 'marathon' ? 'sixth' : 'basic',
    winPoints: 6,
    size: 5,
    time: 'unlimited',
    baseMin: 5, // the custom time control (used when time is 'custom')
    incSec: 3,
    color: 'random', // my colour: 'random' | 'r' | 'w' (online and against the computer)
    who: 'link', // online: 'link' (only people with the link) | 'public' (anyone, listed in the lobby)
    level: 'easy', // against the computer
  };
}

const nearestValue = (list, v) => list.reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best), list[0]);

/** The preset id for a time control (null: unlimited), or 'custom' when no preset matches. */
export function timePresetId(baseMin, incSec, unlimited = false) {
  if (unlimited) return 'unlimited';
  const p = TIME_PRESETS.find((x) => x.baseMin === baseMin && x.incSec === incSec);
  return p ? p.id : TIME_CUSTOM;
}

/** A window's values, cleaned (anything missing or out of range takes the default). Mode is fixed for Classic and Marathon. */
export function cleanNewGame(kind, raw) {
  const d = newGameDefaults(kind);
  const v = raw && typeof raw === 'object' ? raw : {};
  const out = { ...d };
  if (kind === 'computer' || kind === 'local') out.mode = v.mode === 'sixth' ? 'sixth' : 'basic';
  const wp = parseInt(v.winPoints, 10);
  out.winPoints = Number.isInteger(wp) ? Math.max(1, Math.min(12, wp)) : d.winPoints;
  out.size = Number(v.size) === 4 ? 4 : 5;
  out.time = v.time === TIME_CUSTOM || TIME_PRESETS.some((p) => p.id === v.time) ? v.time : d.time;
  if (Number.isFinite(Number(v.baseMin)) && v.baseMin !== null && v.baseMin !== '') out.baseMin = nearestValue(BASE_MINUTES, Number(v.baseMin));
  if (Number.isFinite(Number(v.incSec)) && v.incSec !== null && v.incSec !== '') out.incSec = nearestValue(INCREMENT_SECONDS, Number(v.incSec));
  if (out.baseMin === 0 && out.incSec === 0) out.incSec = 1; // 0 + 0 is not a time control
  out.color = ['random', 'r', 'w'].includes(v.color) ? v.color : d.color;
  out.who = v.who === 'public' ? 'public' : 'link';
  out.level = NEW_GAME_LEVELS.includes(v.level) ? v.level : d.level;
  return out;
}

/** The time control a window's values choose: null (unlimited) or {baseMin, incSec}. */
export function newGameTime(v) {
  if (v.time === 'unlimited') return null;
  if (v.time === TIME_CUSTOM) return { baseMin: v.baseMin, incSec: v.incSec };
  const p = TIME_PRESETS.find((x) => x.id === v.time);
  return p && p.baseMin !== null ? { baseMin: p.baseMin, incSec: p.incSec } : null;
}

/**
 * The engine config for a window's values. firstPlayer and drawOnThreefold come from Settings, Game settings;
 * online games always start with red (the server's rule), so firstPlayer is left out for them.
 */
export function newGameConfig(kind, v, { firstPlayer = 'r', drawOnThreefold = true } = {}) {
  const mode = kind === 'classic' ? 'basic' : kind === 'marathon' ? 'sixth' : v.mode;
  const cfg = { mode, size: v.size, winPoints: v.winPoints, drawOnThreefold };
  if (!NEW_GAME_ONLINE[kind]) cfg.firstPlayer = firstPlayer;
  return cfg;
}

/**
 * The first values of each window for settings saved before the windows existed (one New game window): the old mode,
 * target score, board size and time control, the online colour, and the computer's level and colour carry over.
 */
export function newGameFromLegacy(kind, old) {
  const s = old && typeof old === 'object' ? old : {};
  const opp = opponentSettings(s);
  const raw = {
    mode: s.mode,
    winPoints: s.winPoints,
    size: s.size,
    baseMin: s.baseMin,
    incSec: s.incSec,
    level: opp.botLevel,
    color: kind === 'computer' ? opp.botColor : s.onlineColor,
  };
  const v = cleanNewGame(kind, raw);
  v.time = s.unlimited === false ? timePresetId(v.baseMin, v.incSec) : 'unlimited';
  return v;
}

/** Every window's remembered values, from saved settings (`newGame`), or from the old settings the first time. */
export function newGameSettings(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  const saved = s.newGame && typeof s.newGame === 'object' ? s.newGame : null;
  const out = {};
  for (const kind of NEW_GAME_KINDS) out[kind] = saved && saved[kind] ? cleanNewGame(kind, saved[kind]) : newGameFromLegacy(kind, s);
  return out;
}
