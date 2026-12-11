/**
 * Online protocol: shared by the server room (server/room.js) and the client (src/remote-session.js).
 * Pure: no DOM, no network, no clock. Time is always passed in. See PROTOCOL.md for the full description.
 *
 * Messages are JSON objects with a `type`. They carry codes and data only, never text meant for people.
 */

/** Longest message the server accepts, in characters of the JSON text. Real messages are well under 200. */
export const MAX_MESSAGE_LENGTH = 512;

/** Default rate limit: at most `max` messages per connection in any window of `windowMs`. */
export const RATE_LIMIT = Object.freeze({ max: 20, windowMs: 5000 });

/** A seat token: chosen by the client (random), kept secret, proves which seat a connection holds. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Message types a client may send. */
export const CLIENT_TYPES = Object.freeze(['join', 'move', 'resign', 'takebackRequest', 'takebackAnswer', 'sync', 'ping']);

/** Message types the server sends. */
export const SERVER_TYPES = Object.freeze(['snapshot', 'move', 'result', 'takebackOffered', 'takebackDeclined', 'takeback', 'presence', 'error', 'pong']);

/**
 * Error codes the server sends in `{type:'error', code, about}` (besides the engine's own move codes).
 * The engine's IllegalMoveError codes are passed through unchanged:
 *   GAME_OVER, MALFORMED, SQUARE_OCCUPIED, NO_DISKS, EMPTY_SOURCE, BAD_COUNT, UNREACHABLE, KO
 */
export const ERROR_CODES = Object.freeze([
  'MESSAGE_TOO_LONG', // the raw message is longer than MAX_MESSAGE_LENGTH
  'MALFORMED_MESSAGE', // not JSON, not an object, unknown fields or wrong field types
  'UNKNOWN_TYPE', // `type` is not one of CLIENT_TYPES
  'RATE_LIMITED', // too many messages; this one was dropped
  'NOT_JOINED', // the connection must send `join` first
  'ALREADY_JOINED', // `join` sent twice on the same connection
  'BAD_TOKEN', // the token does not match TOKEN_PATTERN
  'NOT_A_PLAYER', // spectators cannot move, resign or ask for take-backs
  'NOT_YOUR_TURN',
  'WAITING_FOR_OPPONENT', // the second seat is still empty: no moves, take-backs or resignation yet
  'OUT_OF_SYNC', // the move's `ply` does not follow the server's move list; a fresh snapshot follows
  'NOTHING_TO_TAKE_BACK', // the requester has not moved yet
  'TAKEBACK_PENDING', // a take-back request is already open
  'NO_TAKEBACK_PENDING', // there is no request from the opponent to answer
  'NO_SUCH_GAME', // sent by the host (worker/game-host.js) before closing with 4004: the game was never created or has expired
]);

/** WebSocket close code and reason the server uses when a newer connection takes over the same token. */
export const CLOSE_REPLACED = Object.freeze({ code: 4000, reason: 'REPLACED' });

const isInt = (v) => Number.isInteger(v);

// Allowed fields per client message type: field -> check. Unknown fields make a message malformed.
const SHAPES = {
  join: { token: (v) => typeof v === 'string' },
  move: { notation: (v) => typeof v === 'string' && v.length <= 16, ply: (v) => isInt(v) && v >= 1 },
  resign: {},
  takebackRequest: {},
  takebackAnswer: { accept: (v) => typeof v === 'boolean' },
  sync: {},
  ping: { id: (v) => isInt(v) || (typeof v === 'string' && v.length <= 32) },
};
const OPTIONAL = { ping: ['id'] };

/**
 * Parses and checks one raw message from a client.
 * @returns {{ok:true, msg:object} | {ok:false, code:string, about:string|null}}
 */
export function parseClientMessage(raw) {
  if (typeof raw !== 'string') return { ok: false, code: 'MALFORMED_MESSAGE', about: null };
  if (raw.length > MAX_MESSAGE_LENGTH) return { ok: false, code: 'MESSAGE_TOO_LONG', about: null };
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (e) {
    return { ok: false, code: 'MALFORMED_MESSAGE', about: null };
  }
  return checkClientMessage(msg);
}

/** Checks an already parsed client message object (see parseClientMessage). */
export function checkClientMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
    return { ok: false, code: 'MALFORMED_MESSAGE', about: null };
  }
  const shape = SHAPES[msg.type];
  if (!Object.prototype.hasOwnProperty.call(SHAPES, msg.type)) return { ok: false, code: 'UNKNOWN_TYPE', about: null };
  const optional = OPTIONAL[msg.type] || [];
  for (const key of Object.keys(msg)) {
    if (key === 'type') continue;
    if (!shape[key] || !shape[key](msg[key])) return { ok: false, code: 'MALFORMED_MESSAGE', about: msg.type };
  }
  for (const key of Object.keys(shape)) {
    if (!(key in msg) && !optional.includes(key)) return { ok: false, code: 'MALFORMED_MESSAGE', about: msg.type };
  }
  return { ok: true, msg };
}

/**
 * Sliding-window rate limit, pure. Keep the returned `state` for the next call (start with null).
 * @param {number[]|null} state  times of the recently accepted messages
 * @param {number} now           ms
 * @returns {{ok:boolean, state:number[]}}
 */
export function rateLimit(state, now, limit = RATE_LIMIT) {
  const recent = (state || []).filter((t) => now - t < limit.windowMs);
  if (recent.length >= limit.max) return { ok: false, state: recent };
  recent.push(now);
  return { ok: true, state: recent };
}

/** True if `tc` is a valid time control ({baseMs, incMs}, not both 0) or null (untimed). */
export function isValidTimeControl(tc) {
  if (tc === null) return true;
  return (
    !!tc && typeof tc === 'object' &&
    isInt(tc.baseMs) && isInt(tc.incMs) && tc.baseMs >= 0 && tc.incMs >= 0 &&
    tc.baseMs + tc.incMs > 0 &&
    Object.keys(tc).length === 2
  );
}
