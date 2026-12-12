/**
 * Reports (milestone 9): the rules for a report, shared by the Worker and the page. Pure: no storage, no time.
 *
 * A report names a game, a reason code and an optional text. Only a player of that game may report it (the Worker asks
 * the game's object with the seat token), once per game per seat token. The text comes from a stranger: it is stored
 * and shown only as plain text (never as HTML) on the admin page.
 */
import { RETENTION } from '../src/retention.js';
import { REPORT_REASONS } from '../src/protocol.js';

/** Reason codes (defined in src/protocol.js, which the page shares). The page and the admin page translate them. */
export { REPORT_REASONS };

export const REPORT_LIMITS = Object.freeze({
  textMax: 500, // characters (Unicode code points) of the optional text
  bodyMax: 4096, // bytes of the request body
  perAddress: Object.freeze({ max: 10, windowMs: RETENTION.reportAddressMs }), // reports per client address an hour
  global: Object.freeze({ max: 300, windowMs: 60 * 60 * 1000 }), // reports from everyone together an hour
  keepMs: RETENTION.reportMs, // a report is deleted 90 days after it was made
  maxStored: 5000, // at most this many reports are kept; above that, new reports are refused (TOO_MANY_REPORTS)
});

/** Refusal codes of POST /api/games/<id>/report (also in PROTOCOL.md). */
export const REPORT_ERROR_CODES = Object.freeze([
  'BAD_REQUEST', // not JSON, too large, or a field of the wrong type
  'BAD_TOKEN', // the seat token is missing or not a token
  'BAD_REASON', // not one of REPORT_REASONS
  'TEXT_TOO_LONG', // more than 500 characters
  'NO_SUCH_GAME', // the game does not exist (never created, deleted or taken down)
  'NOT_A_PLAYER', // the token does not hold a seat in this game
  'ALREADY_REPORTED', // this seat token has already reported this game
  'TOO_MANY_REPORTS', // the per-address or overall limit was reached, or the store is full
]);

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
// control characters other than line feed and tab, and the Unicode direction controls (they could disguise the text)
const STRIP = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g;

/** Cleans a report text: NFC, no control characters, CR LF -> LF, trimmed. */
export function cleanReportText(text) {
  return String(text).replace(/\r\n?/g, '\n').normalize('NFC').replace(STRIP, '').trim();
}

/**
 * Checks the body of a report request: {token, reason, text?}.
 * @returns {{ok: true, token, reason, text} | {ok: false, code}}
 */
export function parseReportRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, code: 'BAD_REQUEST' };
  for (const k of Object.keys(body)) if (!['token', 'reason', 'text'].includes(k)) return { ok: false, code: 'BAD_REQUEST' };
  if (typeof body.token !== 'string' || !TOKEN_PATTERN.test(body.token)) return { ok: false, code: 'BAD_TOKEN' };
  if (!REPORT_REASONS.includes(body.reason)) return { ok: false, code: 'BAD_REASON' };
  if (body.text !== undefined && body.text !== null && typeof body.text !== 'string') return { ok: false, code: 'BAD_REQUEST' };
  const text = body.text ? cleanReportText(body.text) : '';
  if ([...text].length > REPORT_LIMITS.textMax) return { ok: false, code: 'TEXT_TOO_LONG' };
  return { ok: true, token: body.token, reason: body.reason, text };
}

/** Checks the body of a delete request: {token}. */
export function parseDeleteRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'token')) return { ok: false, code: 'BAD_REQUEST' };
  if (typeof body.token !== 'string' || !TOKEN_PATTERN.test(body.token)) return { ok: false, code: 'BAD_TOKEN' };
  return { ok: true, token: body.token };
}

/** Refusal codes of POST /api/games/<id>/delete (also in PROTOCOL.md). */
export const DELETE_ERROR_CODES = Object.freeze(['BAD_REQUEST', 'BAD_TOKEN', 'NO_SUCH_GAME', 'NOT_A_PLAYER', 'GAME_NOT_FINISHED']);
