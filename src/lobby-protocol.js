/**
 * Lobby protocol (milestone 6): shared by the lobby server (server/lobby.js) and the page (src/lobby-client.js).
 * Pure: no DOM, no network, no clock. See PROTOCOL.md, section "Lobby".
 *
 * The page keeps one WebSocket to /ws/lobby while the "Play online" window is open. Messages are JSON objects with a
 * `type`; they carry codes and data only, never text for people. All top-level names here start with LOBBY_ (or
 * are clearly lobby names), because the page inlines every source file into one script scope.
 */
import { MAX_MESSAGE_LENGTH, TOKEN_PATTERN } from './protocol.js';
import { RETENTION } from './retention.js';

/** Message types the page may send to the lobby. */
export const LOBBY_CLIENT_TYPES = Object.freeze(['hello', 'claim', 'cancel', 'queue', 'unqueue', 'keepWaiting', 'ping']);

/** Message types the lobby sends. */
export const LOBBY_SERVER_TYPES = Object.freeze(['list', 'claimed', 'queued', 'unqueued', 'waitLong', 'paired', 'error', 'pong']);

/** Error codes only the lobby sends (it also uses some of the game's: see LOBBY_SHARED_CODES). */
export const LOBBY_ERROR_CODES = Object.freeze([
  'NOT_AVAILABLE', // claim: the game is gone or someone else claimed it first; a fresh list follows
  'OWN_GAME', // claim: that is your own game
  'IN_QUEUE', // creating a public game while waiting in Play now
  'HAS_OPEN_GAME', // a second open public game, or Play now while you have one open
  'TOO_MANY_OPEN_GAMES', // more than 3 open public games from one client address
  'LOBBY_FULL', // the lobby holds as many open games as it can
  'PAIRING_FAILED', // Play now: the game could not be created; you have left the queue
]);

/** Game codes the lobby also sends (their texts already exist). */
export const LOBBY_SHARED_CODES = Object.freeze([
  'MESSAGE_TOO_LONG', 'MALFORMED_MESSAGE', 'UNKNOWN_TYPE', 'RATE_LIMITED', 'NOT_JOINED', 'ALREADY_JOINED', 'BAD_TOKEN',
  'TOO_MANY_GAMES',
]);

/** Limits and times (ms). The browser-test server shortens some of them (worker/index.js, TEST_SERVER). */
export const LOBBY_LIMITS = Object.freeze({
  claimHoldMs: 30 * 1000, // a claimed game is held this long for the claimant, then listed again if they never arrive
  hostAwayMs: 60 * 1000, // a public game leaves the list when its creator has not been connected to it this long
  waitLongMs: 2 * 60 * 1000, // Play now: after this long, the page offers "Keep waiting" or "Create a public game"
  seekLifetimeMs: RETENTION.lobbyListingMs, // 1 hour, as the game's own limit for a missing opponent (src/retention.js)
  shown: 50, // at most this many games in the list, newest first
  perToken: 1, // open public games per browser
  perAddress: 3, // open public games per client address
  maxSeeks: 500, // open public games in the lobby altogether
});

/** WebSocket close code when the lobby has no room for another connection. */
export const LOBBY_CLOSE_FULL = Object.freeze({ code: 4029, reason: 'LOBBY_FULL' });

const LOBBY_MINUTE = 60000;
/**
 * Play now: two modes (Classic; Marathon to 6 points) times four time controls. Board 5 × 5, repetition draw on, red
 * moves first, colours random. A player waits for someone with exactly the same preset.
 */
export const LOBBY_PRESETS = Object.freeze(
  [
    ['basic', 'classic'],
    ['sixth', 'marathon'],
  ].flatMap(([mode, word]) =>
    [
      ['3+2', { baseMs: 3 * LOBBY_MINUTE, incMs: 2000 }],
      ['10+0', { baseMs: 10 * LOBBY_MINUTE, incMs: 0 }],
      ['15+10', { baseMs: 15 * LOBBY_MINUTE, incMs: 10000 }],
      ['unlimited', null],
    ].map(([tc, timeControl]) => Object.freeze({ id: `${word}-${tc}`, mode, winPoints: 6, timeControl })),
  ),
);

/** The preset with this id, or null. */
export function lobbyPreset(id) {
  return LOBBY_PRESETS.find((p) => p.id === id) || null;
}

/** GameRoom options for a Play now game (without tokens and names). */
export function presetGameOptions(preset) {
  return {
    config: { mode: preset.mode, winPoints: preset.winPoints, size: 5, drawOnThreefold: true, firstPlayer: 'r' },
    timeControl: preset.timeControl ? { ...preset.timeControl } : null,
  };
}

const lobbyIsId = (v) => typeof v === 'string' && /^[a-z0-9]{1,24}$/.test(v);
const lobbyIsToken = (v) => typeof v === 'string' && TOKEN_PATTERN.test(v);
// Allowed fields per message type; unknown fields make a message malformed. Tokens are checked here: a bad one is
// BAD_TOKEN, not MALFORMED_MESSAGE (see parseLobbyMessage).
const LOBBY_SHAPES = {
  hello: { token: 'token' },
  claim: { seek: lobbyIsId, gameToken: 'token' },
  cancel: { seek: lobbyIsId },
  queue: { preset: (v) => typeof v === 'string' && !!lobbyPreset(v), gameToken: 'token', name: () => true },
  unqueue: {},
  keepWaiting: {},
  ping: { id: (v) => Number.isInteger(v) || (typeof v === 'string' && v.length <= 32) },
};
const LOBBY_OPTIONAL = { ping: ['id'], queue: ['name'] };

/**
 * Parses and checks one raw message from a lobby client.
 * @returns {{ok:true, msg:object} | {ok:false, code:string, about:string|null}}
 */
export function parseLobbyMessage(raw) {
  if (typeof raw !== 'string') return { ok: false, code: 'MALFORMED_MESSAGE', about: null };
  if (raw.length > MAX_MESSAGE_LENGTH) return { ok: false, code: 'MESSAGE_TOO_LONG', about: null };
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (e) {
    return { ok: false, code: 'MALFORMED_MESSAGE', about: null };
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
    return { ok: false, code: 'MALFORMED_MESSAGE', about: null };
  }
  if (!Object.prototype.hasOwnProperty.call(LOBBY_SHAPES, msg.type)) return { ok: false, code: 'UNKNOWN_TYPE', about: null };
  const shape = LOBBY_SHAPES[msg.type];
  const optional = LOBBY_OPTIONAL[msg.type] || [];
  for (const key of Object.keys(msg)) {
    if (key === 'type') continue;
    const check = shape[key];
    if (!check) return { ok: false, code: 'MALFORMED_MESSAGE', about: msg.type };
    if (check === 'token') {
      if (!lobbyIsToken(msg[key])) return { ok: false, code: typeof msg[key] === 'string' ? 'BAD_TOKEN' : 'MALFORMED_MESSAGE', about: msg.type };
    } else if (!check(msg[key])) return { ok: false, code: 'MALFORMED_MESSAGE', about: msg.type };
  }
  for (const key of Object.keys(shape)) {
    if (!(key in msg) && !optional.includes(key)) return { ok: false, code: 'MALFORMED_MESSAGE', about: msg.type };
  }
  return { ok: true, msg };
}
