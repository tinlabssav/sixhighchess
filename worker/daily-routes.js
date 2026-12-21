/**
 * The daily puzzle's HTTP side (PUZZLES.md, "Daily puzzle"). Pure: the Durable Objects are reached through injected
 * functions and the time is passed in, so test/daily.test.js runs every rule under Node.
 *
 *   GET /api/daily   -> {day, number, id, now, msLeft, secondsLeft}
 *       The server's UTC day, so a phone with a wrong clock still gets the right puzzle. Not cached (no-store).
 *
 * deps: { now, schedule ({day: id} of puzzles/daily.json), pool ([{id, band}] of the shipped puzzles) }
 */
import { dailyInfo } from '../src/daily.js';

const fail = (status, error, extra = {}) => ({ status, body: { error }, ...extra });
const ok = (body = { ok: true }) => ({ status: 200, body });

/** True for the paths this module answers. */
export const isDailyRoute = (path) => path === '/api/daily' || path.startsWith('/api/daily/');

/** Answers one request: {status, body, retryAfterMs?}. */
export async function dailyRouteResponse({ method, path }, deps) {
  if (path === '/api/daily') {
    if (method !== 'GET' && method !== 'HEAD') return fail(405, 'METHOD_NOT_ALLOWED');
    return ok(dailyInfo(deps.now, deps.schedule, deps.pool));
  }
  return fail(404, 'NOT_FOUND');
}
