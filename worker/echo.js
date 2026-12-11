// Pure helpers for the echo room (milestone 1). No Cloudflare APIs, no clock: time is passed in,
// so these run under `node --test` and a Node adapter could reuse them.

/** Longest text message the echo room accepts, in characters. */
export const MAX_MESSAGE_LENGTH = 4096;

const ROOM_PATH = /^\/ws\/echo\/([A-Za-z0-9_-]{1,64})\/?$/;

/** Room name from a URL path like `/ws/echo/<room>`, or null if the path is not an echo room. */
export function parseEchoPath(pathname) {
  const m = ROOM_PATH.exec(pathname);
  return m ? m[1] : null;
}

/**
 * Reply object for one incoming WebSocket message. Replies carry codes, never translated text.
 * @param {string|ArrayBuffer} message  what the client sent
 * @param {number} now                  server time in ms since the epoch
 * @param {number} connections          sockets currently open in this room
 */
export function echoReply(message, now, connections) {
  if (typeof message !== 'string') return { type: 'error', code: 'binary_not_supported', serverTime: now };
  if (message.length > MAX_MESSAGE_LENGTH) return { type: 'error', code: 'message_too_long', serverTime: now };
  return { type: 'echo', text: message, serverTime: now, connections };
}
