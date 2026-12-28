/**
 * Milestone 9: the HTTP side of reports, deleting a finished game, and the admin routes. Pure: the Durable Objects are
 * reached through injected functions, so test/moderation.test.js runs every rule under Node.
 *
 *   POST /api/games/<id>/report   {token, reason, text?}  -> 200 {ok: true} | 4xx {error}
 *   POST /api/games/<id>/delete   {token}                 -> 200 {ok: true} | 4xx {error}
 *   GET  /api/admin/reports                              -> 200 {reports: [...]}  (newest first)
 *   POST /api/admin/reports/<rid>/handled  {handled}     -> 200 {ok: true}
 *   POST /api/admin/games/<id>/takedown                  -> 200 {ok: true, existed}
 *   GET  /api/admin/check                                -> 200 {ok: true}   (the admin page's sign-in test)
 *   POST /api/admin/puzzle-entries/remove  {kind, puzzleId?, entry}  -> 200 {ok: true, existed}  (milestone 14: a
 *        reported name in a puzzle list (kind 'puzzle'), on the leaderboard (kind 'leaderboard') or in a daily puzzle's
 *        list (kind 'daily', puzzleId: the day) is removed)
 *   POST /api/admin/rush/list    {mode, period}            -> 200 {weeks, entries}  (a whole Puzzle Rush board)
 *   POST /api/admin/rush/remove  {mode, period, player}    -> 200 {ok: true, existed}  (one entry)
 *   POST /api/admin/rush/remove-player  {player}           -> 200 {ok: true, removed}  (every entry of that player)
 * Admin routes need `Authorization: Bearer <ADMIN_TOKEN>` (server/admin-auth.js); without a configured ADMIN_TOKEN they
 * answer 404. Request bodies are JSON (a cross-site form cannot send that content type without the browser asking).
 */
import { GAME_ID_PATTERN } from '../server/create.js';
import { parseReportRequest, parseDeleteRequest, REPORT_LIMITS } from '../server/reports.js';
import { adminConfigured, bearerToken, tokenMatches } from '../server/admin-auth.js';
import { PUZZLE_RESULT_ENTRY, PUZZLE_RESULT_ID } from '../src/puzzle-results.js';
import { rushBoardIsPlayer, rushBoardParseAdmin } from '../src/rush-board.js';
import { dailyIsDay } from '../src/daily.js';

const fail = (status, error, extra = {}) => ({ status, body: { error }, ...extra });

/** Parses a small JSON body; null if it is not JSON or too large. */
function jsonBody(contentType, text, max) {
  if (!(contentType || '').startsWith('application/json')) return null;
  if (typeof text !== 'string' || text.length > max) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/**
 * POST /api/games/<id>/report.
 * deps: { playerStatus(gameId, token) -> {status, finished}, reports: {add(report, now)}, now }
 */
export async function reportResponse({ method, gameId, contentType, text, addr }, deps) {
  if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
  if (!GAME_ID_PATTERN.test(gameId || '')) return fail(404, 'NO_SUCH_GAME');
  const body = jsonBody(contentType, text, REPORT_LIMITS.bodyMax);
  if (body === null) return fail(400, 'BAD_REQUEST');
  const req = parseReportRequest(body);
  if (!req.ok) return fail(400, req.code);
  const st = await deps.playerStatus(gameId, req.token);
  if (!st || st.status === 'none') return fail(404, 'NO_SUCH_GAME');
  if (st.status !== 'player') return fail(403, 'NOT_A_PLAYER');
  const res = await deps.reports.add({ gameId, token: req.token, reason: req.reason, text: req.text, addr }, deps.now);
  if (!res.ok) return fail(res.code === 'ALREADY_REPORTED' ? 409 : 429, res.code);
  return { status: 200, body: { ok: true } };
}

/**
 * POST /api/games/<id>/delete: a player removes the finished game.
 * deps: { deleteByPlayer(gameId, token) -> {ok} | {ok: false, code} }   (the game object takes itself off the lobby)
 */
export async function deleteResponse({ method, gameId, contentType, text }, deps) {
  if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
  if (!GAME_ID_PATTERN.test(gameId || '')) return fail(404, 'NO_SUCH_GAME');
  const body = jsonBody(contentType, text, 1024);
  if (body === null) return fail(400, 'BAD_REQUEST');
  const req = parseDeleteRequest(body);
  if (!req.ok) return fail(400, req.code);
  const res = await deps.deleteByPlayer(gameId, req.token);
  if (!res.ok) return fail({ NO_SUCH_GAME: 404, NOT_A_PLAYER: 403, GAME_NOT_FINISHED: 409 }[res.code] || 400, res.code);
  return { status: 200, body: { ok: true } };
}

/**
 * Every /api/admin/* request.
 * deps: { secret (env.ADMIN_TOKEN), reports: {list, setHandled, adminAllowed, adminFailed, markEntryRemoved},
 *         takedown(gameId) -> bool, removeFromLobby(gameId), removePuzzleEntry(kind, puzzleId, entry) -> bool, now,
 *         rush: {adminList, adminRemove, deletePlayer} }
 */
export async function adminResponse({ method, path, authorization, contentType, text, addr }, deps) {
  if (!adminConfigured(deps.secret)) return fail(404, 'NOT_FOUND'); // as if the admin pages did not exist
  const gate = await deps.reports.adminAllowed(addr, deps.now);
  if (!gate.ok) return fail(429, 'TOO_MANY_ATTEMPTS', { retryAfterMs: gate.retryAfterMs });
  if (!(await tokenMatches(bearerToken(authorization), deps.secret))) {
    await deps.reports.adminFailed(addr, deps.now);
    return fail(401, 'UNAUTHORIZED');
  }
  if (path === '/api/admin/check') return method === 'GET' ? { status: 200, body: { ok: true } } : fail(405, 'METHOD_NOT_ALLOWED');
  if (path === '/api/admin/reports') {
    if (method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED');
    return { status: 200, body: { reports: await deps.reports.list() } };
  }
  let m = /^\/api\/admin\/reports\/([0-9a-f-]{8,64})\/handled$/.exec(path);
  if (m) {
    if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
    const body = jsonBody(contentType, text, 256);
    const handled = body && typeof body.handled === 'boolean' ? body.handled : true;
    return (await deps.reports.setHandled(m[1], handled)) ? { status: 200, body: { ok: true } } : fail(404, 'NO_SUCH_REPORT');
  }
  if (path === '/api/admin/puzzle-entries/remove') {
    if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
    const body = jsonBody(contentType, text, 256);
    const kind = body && body.kind;
    // the daily puzzle's lists (kind 'daily') name the day in puzzleId
    const puzzleId = kind === 'puzzle' || kind === 'daily' ? body.puzzleId : null;
    if ((kind !== 'puzzle' && kind !== 'leaderboard' && kind !== 'daily') || !PUZZLE_RESULT_ENTRY.test(String(body.entry)) ||
      (kind === 'puzzle' && !PUZZLE_RESULT_ID.test(String(puzzleId))) || (kind === 'daily' && !dailyIsDay(puzzleId))) {
      return fail(400, 'BAD_REQUEST');
    }
    const existed = await deps.removePuzzleEntry(kind, puzzleId, body.entry);
    await deps.reports.markEntryRemoved(kind, puzzleId, body.entry);
    return { status: 200, body: { ok: true, existed: Boolean(existed) } };
  }
  m = /^\/api\/admin\/rush\/(list|remove|remove-player)$/.exec(path);
  if (m) {
    if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
    const body = jsonBody(contentType, text, 256);
    if (m[1] === 'remove-player') {
      if (!body || !rushBoardIsPlayer(body.player)) return fail(400, 'BAD_REQUEST');
      return { status: 200, body: { ok: true, removed: await deps.rush.deletePlayer(body.player) } };
    }
    const req = rushBoardParseAdmin(body, { withPlayer: m[1] === 'remove' });
    if (!req.ok) return fail(400, req.code);
    if (m[1] === 'list') return { status: 200, body: await deps.rush.adminList(req) };
    return { status: 200, body: { ok: true, existed: await deps.rush.adminRemove(req) } };
  }
  m = /^\/api\/admin\/games\/([^/]+)\/takedown$/.exec(path);
  if (m) {
    if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
    if (!GAME_ID_PATTERN.test(m[1])) return fail(404, 'NO_SUCH_GAME');
    const existed = await deps.takedown(m[1]);
    await deps.removeFromLobby(m[1]);
    return { status: 200, body: { ok: true, existed: Boolean(existed) } };
  }
  return fail(404, 'NOT_FOUND');
}
