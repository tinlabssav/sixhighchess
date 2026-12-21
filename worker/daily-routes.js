/**
 * The daily puzzle's HTTP side (PUZZLES.md, "Daily puzzle"). Pure: the Durable Objects are reached through injected
 * functions and the time is passed in, so test/daily.test.js and test/daily-results.test.js run every rule under Node.
 *
 *   GET  /api/daily              -> {day, number, id, now, msLeft, secondsLeft}
 *        The server's UTC day, so a phone with a wrong clock still gets the right puzzle. Not cached (no-store).
 *   POST /api/daily/open         {token, day}                                          -> {ok: true}
 *   POST /api/daily/result       {token, day, moves, firstTry, ms, name?, show}        -> {ok: true, stats}
 *   POST /api/daily/stats        {token?, day}                                         -> {stats}
 *   POST /api/daily/delete       {token, days}                                         -> {ok: true}
 *   POST /api/daily/visibility   {token, days, show, name?}                            -> {ok: true}
 *   POST /api/daily/report       {token, day, entry}                                   -> {ok: true}
 * Bodies are JSON, as for the other puzzle routes. Every POST first passes the same gate as the puzzle routes (the
 * LeaderboardDO's rate limits per token and per address; the token becomes its keyed hash there, and only the hash
 * goes on to the day's object). open and result take only today's day (or yesterday's in the first 30 minutes of
 * today); stats any day from the launch to today.
 *
 * deps: {
 *   now, addr (the client's address hash), schedule ({day: id} of puzzles/daily.json), pool ([{id, band}]),
 *   puzzleById(id) -> the full puzzle,
 *   gate(token, addr, now) -> {ok, hash} | {ok: false, code, retryAfterMs}                (LeaderboardDO)
 *   day(day) -> {open(hash, now), result(req, now), stats(hash), deleteToken(hash), setShow(hash, show, name), entryName(entry)}
 *   reports: {addNameReport(report, now)}                                                  (ReportsDO)
 * }
 */
import { dailyInfo, dailyNumber, dailyPuzzleId, dailyDay, dailyDaysBetween } from '../src/daily.js';
import { DAILY_RESULT_LIMITS, dailyResultDayOpen, dailyResultParse, dailyResultParseDays, dailyResultParseOpen, dailyResultParseReport, dailyResultParseStats } from '../src/daily-results.js';

const fail = (status, error, extra = {}) => ({ status, body: { error }, ...extra });
const ok = (body = { ok: true }) => ({ status: 200, body });

/** True for the paths this module answers. */
export const isDailyRoute = (path) => path === '/api/daily' || path.startsWith('/api/daily/');

/** The largest body any of these routes reads (the Worker reads no more). */
export const dailyRouteBodyMax = (path) => (/^\/api\/daily\/(delete|visibility)$/.test(path) ? DAILY_RESULT_LIMITS.daysBodyMax : DAILY_RESULT_LIMITS.bodyMax);

function jsonBody(contentType, text, max) {
  if (!(contentType || '').startsWith('application/json')) return null;
  if (typeof text !== 'string' || text.length > max) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

async function gated(deps, token) {
  const g = await deps.gate(token, deps.addr, deps.now);
  return g.ok ? { hash: g.hash } : { refused: fail(429, g.code || 'TOO_MANY_REQUESTS', { retryAfterMs: g.retryAfterMs }) };
}

/** A day whose results exist: from the launch day to today. */
const dayKnown = (day, now) => dailyNumber(day) >= 1 && dailyDaysBetween(day, dailyDay(now)) >= 0;

/** Answers one request: {status, body, retryAfterMs?}. */
export async function dailyRouteResponse({ method, path, contentType, text }, deps) {
  if (path === '/api/daily') {
    if (method !== 'GET' && method !== 'HEAD') return fail(405, 'METHOD_NOT_ALLOWED');
    return ok(dailyInfo(deps.now, deps.schedule, deps.pool));
  }
  const m = /^\/api\/daily\/(open|result|stats|delete|visibility|report)$/.exec(path);
  if (!m) return fail(404, 'NOT_FOUND');
  if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
  const body = jsonBody(contentType, text, dailyRouteBodyMax(path));
  if (body === null) return fail(400, 'BAD_REQUEST');
  const action = m[1];

  if (action === 'delete' || action === 'visibility') {
    const withShow = action === 'visibility';
    const req = dailyResultParseDays(body, { withShow });
    if (!req.ok) return fail(400, req.code);
    const g = await gated(deps, req.token);
    if (g.refused) return g.refused;
    for (const day of req.days.filter((d) => dayKnown(d, deps.now))) {
      if (withShow) await deps.day(day).setShow(g.hash, req.show, req.name);
      else await deps.day(day).deleteToken(g.hash);
    }
    return ok();
  }

  if (action === 'report') {
    const req = dailyResultParseReport(body);
    if (!req.ok) return fail(400, req.code);
    if (!dayKnown(req.day, deps.now)) return fail(404, 'NO_SUCH_ENTRY');
    const g = await gated(deps, req.token);
    if (g.refused) return g.refused;
    const name = await deps.day(req.day).entryName(req.entry);
    if (!name) return fail(404, 'NO_SUCH_ENTRY');
    const res = await deps.reports.addNameReport({ kind: 'daily', puzzleId: req.day, entry: req.entry, name, reporter: g.hash, addr: deps.addr }, deps.now);
    if (!res.ok) return fail(res.code === 'ALREADY_REPORTED' ? 409 : 429, res.code);
    return ok();
  }

  if (action === 'stats') {
    const req = dailyResultParseStats(body);
    if (!req.ok) return fail(400, req.code);
    if (!dayKnown(req.day, deps.now)) return fail(400, 'DAY_CLOSED');
    const g = await gated(deps, req.token);
    if (g.refused) return g.refused;
    return ok({ stats: await deps.day(req.day).stats(g.hash) });
  }

  const req = action === 'open' ? dailyResultParseOpen(body) : dailyResultParse(body);
  if (!req.ok) return fail(400, req.code);
  if (!dailyResultDayOpen(req.day, deps.now) || dailyNumber(req.day) < 1) return fail(400, 'DAY_CLOSED');
  const g = await gated(deps, req.token);
  if (g.refused) return g.refused;
  if (action === 'open') return ok(await deps.day(req.day).open(g.hash, deps.now));
  const puzzle = deps.puzzleById(dailyPuzzleId(req.day, deps.schedule, deps.pool));
  const res = await deps.day(req.day).result({ hash: g.hash, puzzle, moves: req.moves, firstTry: req.firstTry, ms: req.ms, name: req.name, show: req.show }, deps.now);
  if (!res.ok) return fail(res.code === 'ALREADY_SUBMITTED' ? 409 : res.code === 'BAD_TOKEN' ? 400 : 422, res.code);
  return ok({ ok: true, stats: res.stats });
}
