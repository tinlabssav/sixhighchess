/**
 * The HTTP side of the Puzzle Rush leaderboard (PROTOCOL.md, "Rush leaderboard"). Pure: the Durable Objects are reached
 * through injected functions and the time is passed in, so the tests run every rule under Node. JSON bodies, POST only.
 *
 *   POST /api/rush/start    {mode}                           -> {run, seed, config}
 *   POST /api/rush/finish   {token, run, name?, answers}     -> {ok: true, score, accuracy, week, all}
 *   POST /api/rush/board    {token?, mode, period}           -> {mode, period, now, weekEnd, top, me}
 *
 * deps: {
 *   now, addr (the client's address hash),
 *   gate(token, addr, now) -> {ok, hash} | {ok: false, code, retryAfterMs}     (LeaderboardDO: the token becomes its hash)
 *   rush: {start({mode, addr}), finish({run, answers, name, hash, addr}), board({mode, period, hash})}   (RushDO)
 * }
 */
import { RUSH_BOARD_LIMITS, rushBoardParseBoard, rushBoardParseFinish, rushBoardParseStart } from '../src/rush-board.js';

const fail = (status, error, extra = {}) => ({ status, body: { error }, ...extra });
const tooMany = (r) => fail(429, r.code || 'TOO_MANY_REQUESTS', { retryAfterMs: r.retryAfterMs });

/** True for the paths this module answers. */
export const isRushRoute = (path) => path.startsWith('/api/rush/');

/** The largest body a route reads (the Worker reads no more). */
export const rushRouteBodyMax = (path) => (path === '/api/rush/finish' ? RUSH_BOARD_LIMITS.finishBodyMax : RUSH_BOARD_LIMITS.startBodyMax);

function jsonBody(contentType, text, max) {
  if (!(contentType || '').startsWith('application/json')) return null;
  if (typeof text !== 'string' || text.length > max) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/** Answers one request: {status, body, retryAfterMs?}. */
export async function rushRouteResponse({ method, path, contentType, text }, deps) {
  const m = /^\/api\/rush\/(start|finish|board)$/.exec(path);
  if (!m) return fail(404, 'NOT_FOUND');
  if (method !== 'POST') return fail(405, 'METHOD_NOT_ALLOWED');
  const body = jsonBody(contentType, text, rushRouteBodyMax(path));
  if (body === null) return fail(400, 'BAD_REQUEST');

  if (m[1] === 'finish') {
    const req = rushBoardParseFinish(body);
    if (!req.ok) return fail(400, req.code);
    const g = await deps.gate(req.token, deps.addr, deps.now);
    if (!g.ok) return tooMany(g);
    const { ok, code, ...res } = await deps.rush.finish({ run: req.run, answers: req.answers, name: req.name, hash: g.hash, addr: deps.addr });
    if (ok) return { status: 200, body: { ok, ...res } };
    if (code === 'TOO_MANY_REQUESTS') return tooMany({ code, ...res });
    return fail({ NO_SUCH_RUN: 404, RUN_USED: 409, RUN_EXPIRED: 410 }[code] || 422, code);
  }

  if (m[1] === 'board') {
    const req = rushBoardParseBoard(body);
    if (!req.ok) return fail(400, req.code);
    const g = await deps.gate(req.token, deps.addr, deps.now);
    if (!g.ok) return tooMany(g);
    return { status: 200, body: await deps.rush.board({ mode: req.mode, period: req.period, hash: g.hash }) };
  }

  const req = rushBoardParseStart(body);
  if (!req.ok) return fail(400, req.code);
  const res = await deps.rush.start({ mode: req.mode, addr: deps.addr });
  if (!res.ok) return tooMany(res);
  return { status: 200, body: { run: res.run, seed: res.seed, config: res.config } };
}
