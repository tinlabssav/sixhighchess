/**
 * Milestone 14: the HTTP side of puzzle results and the leaderboard. Pure: the Durable Objects are reached through
 * injected functions, so test/puzzle-results.test.js runs every rule under Node. Bodies are JSON (a cross-site form
 * cannot send that content type without the browser asking first), at most PUZZLE_RESULT_LIMITS.bodyMax bytes (delete
 * and visibility requests idsBodyMax). Every request first passes the gate (rate limits; the token becomes its keyed
 * hash there, and only the hash goes on to the puzzle objects).
 *
 *   POST /api/puzzles/<id>/open    {token}                                          -> {ok: true}
 *   POST /api/puzzles/<id>/result  {token, outcome, hints, attempts, moves, name, show} -> {ok: true, stats}
 *   POST /api/puzzles/<id>/stats   {token}                                          -> {stats}  (only after finishing)
 *   POST /api/puzzles/delete       {token, ids}                                     -> {ok: true}
 *   POST /api/puzzles/visibility   {token, ids, show, name}                         -> {ok: true}
 *   POST /api/puzzles/report       {token, kind, puzzleId?, entry}                  -> {ok: true}
 *   POST /api/leaderboard          {token?, period}                                 -> {period, weekStart, top, me}
 *
 * deps: {
 *   now, addr (the client's address hash),
 *   gate(token, addr, now) -> {ok, hash} | {ok: false, code, retryAfterMs}      (LeaderboardDO)
 *   puzzleExists(id) -> boolean
 *   puzzle(id) -> {open(hash, now), result(req, now), stats(hash), deleteToken(hash), setShow(hash, show, now), entryName(entry)}
 *   leaderboard: {board(hash, period, now), deleteToken(hash), setShow(hash, show, name, now), entryName(entry)}
 *   rush?: {deletePlayer(hash), hideName(hash)}                                   (RushDO: the Rush leaderboard's entries go too)
 *   reports: {addNameReport(report, now)}                                         (ReportsDO)
 * }
 */
import {
  PUZZLE_RESULT_LIMITS, PUZZLE_RESULT_ID, puzzleResultParse, puzzleResultParseToken, puzzleResultParseIds, puzzleResultParseReport, leaderboardParse,
} from '../src/puzzle-results.js';

const fail = (status, error, extra = {}) => ({ status, body: { error }, ...extra });
const ok = (body = { ok: true }) => ({ status: 200, body });

function jsonBody(contentType, text, max) {
  if (!(contentType || '').startsWith('application/json')) return null;
  if (typeof text !== 'string' || text.length > max) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/** The largest body any of these routes reads (the Worker reads no more). */
export const puzzleRouteBodyMax = (path) => (/^\/api\/puzzles\/(delete|visibility)$/.test(path) ? PUZZLE_RESULT_LIMITS.idsBodyMax : PUZZLE_RESULT_LIMITS.bodyMax);

/** True for the paths this module answers. */
export const isPuzzleRoute = (path) => path === '/api/leaderboard' || path.startsWith('/api/puzzles/');

async function gated(deps, token) {
  const g = await deps.gate(token, deps.addr, deps.now);
  return g.ok ? { hash: g.hash } : { refused: fail(429, g.code || 'TOO_MANY_REQUESTS', { retryAfterMs: g.retryAfterMs }) };
}

/** Answers one request: {status, body, retryAfterMs?}. */
export async function puzzleRouteResponse({ method, path, contentType, text }, deps) {
  if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
  const body = jsonBody(contentType, text, puzzleRouteBodyMax(path));
  if (body === null) return fail(400, 'BAD_REQUEST');

  if (path === '/api/leaderboard') {
    const req = leaderboardParse(body);
    if (!req.ok) return fail(400, req.code);
    const g = await gated(deps, req.token);
    if (g.refused) return g.refused;
    return ok(await deps.leaderboard.board(g.hash, req.period, deps.now));
  }

  if (path === '/api/puzzles/delete' || path === '/api/puzzles/visibility') {
    const withShow = path.endsWith('visibility');
    const req = puzzleResultParseIds(body, { withShow });
    if (!req.ok) return fail(400, req.code);
    const g = await gated(deps, req.token);
    if (g.refused) return g.refused;
    const ids = req.ids.filter((id) => deps.puzzleExists(id));
    if (withShow) {
      for (const id of ids) await deps.puzzle(id).setShow(g.hash, req.show, deps.now);
      await deps.leaderboard.setShow(g.hash, req.show, req.name, deps.now);
      if (!req.show && deps.rush) await deps.rush.hideName(g.hash); // the Rush leaderboard keeps the scores, without the name
    } else {
      for (const id of ids) await deps.puzzle(id).deleteToken(g.hash);
      await deps.leaderboard.deleteToken(g.hash);
      if (deps.rush) await deps.rush.deletePlayer(g.hash);
    }
    return ok();
  }

  if (path === '/api/puzzles/report') {
    const req = puzzleResultParseReport(body);
    if (!req.ok) return fail(400, req.code);
    if (req.kind === 'puzzle' && !deps.puzzleExists(req.puzzleId)) return fail(404, 'NO_SUCH_PUZZLE');
    const g = await gated(deps, req.token);
    if (g.refused) return g.refused;
    const name = req.kind === 'puzzle' ? await deps.puzzle(req.puzzleId).entryName(req.entry) : await deps.leaderboard.entryName(req.entry);
    if (!name) return fail(404, 'NO_SUCH_ENTRY');
    const res = await deps.reports.addNameReport({ kind: req.kind, puzzleId: req.puzzleId, entry: req.entry, name, reporter: g.hash, addr: deps.addr }, deps.now);
    if (!res.ok) return fail(res.code === 'ALREADY_REPORTED' ? 409 : 429, res.code);
    return ok();
  }

  const m = /^\/api\/puzzles\/([^/]+)\/(open|result|stats)$/.exec(path);
  if (!m) return fail(404, 'NOT_FOUND');
  const [, id, action] = m;
  if (!PUZZLE_RESULT_ID.test(id) || !deps.puzzleExists(id)) return fail(404, 'NO_SUCH_PUZZLE');
  const req = action === 'result' ? puzzleResultParse(body) : puzzleResultParseToken(body);
  if (!req.ok) return fail(400, req.code);
  const g = await gated(deps, req.token);
  if (g.refused) return g.refused;
  const target = deps.puzzle(id);
  if (action === 'open') {
    await target.open(g.hash, deps.now);
    return ok();
  }
  if (action === 'stats') {
    const stats = await target.stats(g.hash);
    return stats ? ok({ stats }) : fail(404, 'NOT_FINISHED');
  }
  const res = await target.result({ hash: g.hash, outcome: req.outcome, hints: req.hints, attempts: req.attempts, moves: req.moves, name: req.name, show: req.show }, deps.now);
  if (!res.ok) return fail(res.code === 'RESULT_INVALID' ? 422 : 400, res.code);
  return ok({ ok: true, stats: res.stats });
}
