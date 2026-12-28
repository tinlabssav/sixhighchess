// Cloudflare Worker entry point. Static files come from dist/ (see wrangler.jsonc); this script handles:
//   POST /api/games   create an online game, answers {id} (at most 20 an hour per client: CreateLimiter)
//   GET  /api/games/<id>  milestone 7: the replay of a finished game (worker/game-record-route.js)
//   GET  /g/<id>      the normal game page (dist/index.html); the page sees the id and connects
//   /ws/g/<id>        WebSocket to the game's Durable Object (GameRoomDO)
//   /ws/lobby         WebSocket to the lobby (LobbyDO, milestone 6): open public games and Play now
//   /ws/echo/<room>   WebSocket echo test (milestone 1)
//   POST /api/games/<id>/report, POST /api/games/<id>/delete   milestone 9: reports and deleting a finished game
//   /api/admin/*, /admin   milestone 9: the admin page and its API (404 unless the ADMIN_TOKEN secret is set)
//   /api/puzzles/*, /api/leaderboard   milestone 14: puzzle results (PuzzleDO, one per puzzle) and the leaderboard
//                     (LeaderboardDO, one for now); see worker/puzzle-routes.js
//   GET /api/daily, POST /api/daily/*   the daily puzzle: the server's UTC day, its number, puzzle id and time left,
//                     and the day's results (DailyDO, one per day); see worker/daily-routes.js
//   POST /api/rush/*   the Puzzle Rush leaderboard: runs started and checked by the server (RushDO, one); see
//                     worker/rush-routes.js
// Every response the Worker makes carries the security headers (worker/headers.js); static files get the same from
// dist/_headers. Errors are logged without tokens, names, game contents or addresses (worker/log.js).
import { DurableObject } from 'cloudflare:workers';
import { parseEchoPath, echoReply } from './echo.js';
import { GameHost } from './game-host.js';
import { CreateLimiterHost } from './create-limiter.js';
import { LobbyHost } from './lobby-host.js';
import { readLimited } from './read-body.js';
import { createGameFlow } from './create-flow.js';
import { gameRecordResponse } from './game-record-route.js';
import { ReportsHost } from './reports-host.js';
import { reportResponse, deleteResponse, adminResponse } from './moderation.js';
import { withSecurityHeaders } from './headers.js';
import { logEvent } from './log.js';
import { adminConfigured } from '../server/admin-auth.js';
import { REPORT_LIMITS } from '../server/reports.js';
import { CREATE_LIMIT } from '../server/limits.js';
import { GAME_ID_PATTERN, MAX_CREATE_LENGTH, makeGameId, parseCreateRequest } from '../server/create.js';
import { PuzzleHost } from './puzzle-host.js';
import { LeaderboardHost } from './leaderboard-host.js';
import { isPuzzleRoute, puzzleRouteBodyMax, puzzleRouteResponse } from './puzzle-routes.js';
import PUZZLE_FILE from '../puzzles/classic.json';
import { puzzleResultServerSet } from '../src/puzzle-results.js';
import BEGINNER_FILE from '../puzzles/beginner.json';
import DAILY_FILE from '../puzzles/daily.json';
import { isDailyRoute, dailyRouteBodyMax, dailyRouteResponse } from './daily-routes.js';
import { DailyHost } from './daily-host.js';
import { isRushRoute, rushRouteBodyMax, rushRouteResponse } from './rush-routes.js';
import { RushHost, rushHostModes } from './rush-host.js';
import { dailyIsDay, dailyDay, dailyNumber } from '../src/daily.js';
import { previewKind, previewLanguage, previewPage } from './preview.js';

/** Milestone 14: the shipped puzzles by id (the same file the page loads), for checking results on the server. */
// only puzzles whose results count (src/puzzle-results.js puzzleResultCounts): a Beginner puzzle sent by hand is unknown here
const PUZZLES_BY_ID = puzzleResultServerSet(PUZZLE_FILE.puzzles);
/** The daily puzzle: its schedule and the pool for the fallback pick (src/daily.js). */
const DAILY_SCHEDULE = DAILY_FILE.days || {};
const DAILY_POOL = (PUZZLE_FILE.puzzles || []).map((p) => ({ id: p.id, band: p.band }));
/** Puzzle Rush: the puzzles each mode draws from; made at start-up, outside the CPU time of any request. */
const RUSH_HOST_MODES = rushHostModes(PUZZLE_FILE.puzzles, BEGINNER_FILE.puzzles);

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
/** A number in [0, 1) from crypto.getRandomValues (for guest names). */
const randomUnit = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

/**
 * Test server (npm run dev:e2e passes TEST_SERVER=1 on the command line) for the browser test: shorter abandonment
 * limits, and many more games per hour. Never set TEST_SERVER on Cloudflare.
 */
const isTestServer = (env) => env.TEST_SERVER === '1';
const TEST_TIMERS = Object.freeze({ claimAfterMs: 3000, abandonAfterMs: 20000, noOpponentMs: 120000, noFirstMoveMs: 60000, rematchOfferMs: 20000 });
const timersFor = (env) => (isTestServer(env) ? TEST_TIMERS : undefined);
const TEST_LOBBY_LIMITS = Object.freeze({ claimHoldMs: 10000, hostAwayMs: 20000, waitLongMs: 5000 });

/** The one lobby (milestone 6). One object is enough for now; it can be split (by preset, by region) later. */
const lobbyOf = (env) => env.LOBBY.getByName('global');
const limiterOf = (env) => env.CREATE_LIMITER.getByName('global');
/** Milestone 9: the one reports object. */
const reportsOf = (env) => env.REPORTS.getByName('global');
/** Milestone 14: one object per puzzle, and the one leaderboard (it could be split later, see ARCHITECTURE.md). */
const puzzleOf = (env, id) => env.PUZZLE.getByName(id);
const leaderboardOf = (env) => env.LEADERBOARD.getByName('global');
/** The daily puzzle: one object per UTC day, named by the day ('YYYY-MM-DD'). */
const dailyOf = (env, day) => env.DAILY.getByName(day);
/** The Puzzle Rush leaderboard: one object for both modes. */
const rushOf = (env) => env.RUSH.getByName('global');
const clientHash = (request, env) => limiterOf(env).hash(request.headers.get('CF-Connecting-IP'));

/** A body of at most `max` bytes as text, or null. */
async function smallBody(request, max) {
  const read = await readLimited(request, max);
  return read.ok ? read.text : null;
}

/** Milestone 9: reports, player delete and the admin API. */
async function moderation(request, env, path) {
  const now = Date.now();
  const contentType = request.headers.get('Content-Type');
  let r = /^\/api\/games\/([^/]+)\/report$/.exec(path);
  if (r) {
    const text = request.method === 'POST' ? await smallBody(request, REPORT_LIMITS.bodyMax) : '';
    const res = await reportResponse(
      { method: request.method, gameId: r[1], contentType, text, addr: await clientHash(request, env) },
      { playerStatus: (id, token) => env.GAME_ROOM.getByName(id).playerStatus(token), reports: reportsOf(env), now },
    );
    return json(res.body, res.status);
  }
  r = /^\/api\/games\/([^/]+)\/delete$/.exec(path);
  if (r) {
    const text = request.method === 'POST' ? await smallBody(request, 1024) : '';
    const res = await deleteResponse(
      { method: request.method, gameId: r[1], contentType, text },
      { deleteByPlayer: (id, token) => env.GAME_ROOM.getByName(id).deleteByPlayer(token) },
    );
    return json(res.body, res.status);
  }
  if (path.startsWith('/api/admin/')) {
    if (!adminConfigured(env.ADMIN_TOKEN)) return json({ error: 'NOT_FOUND' }, 404);
    const text = request.method === 'POST' ? await smallBody(request, 1024) : '';
    const res = await adminResponse(
      { method: request.method, path, authorization: request.headers.get('Authorization'), contentType, text, addr: await clientHash(request, env) },
      {
        secret: env.ADMIN_TOKEN,
        reports: reportsOf(env),
        takedown: (id) => env.GAME_ROOM.getByName(id).takedown(),
        removeFromLobby: (id) => lobbyOf(env).roomUpdate(id, { open: false, hostConnected: false }),
        removePuzzleEntry: (kind, puzzleId, entry) =>
          (kind === 'puzzle'
            ? (PUZZLES_BY_ID.has(puzzleId) ? puzzleStub(env, puzzleId).removeEntry(entry) : false)
            : kind === 'daily'
              ? (dailyIsDay(puzzleId) ? dailyStub(env, puzzleId).removeEntry(entry) : false)
              : leaderboardOf(env).removeEntry(entry)),
        rush: rushOf(env),
        now,
      },
    );
    const answer = json(res.body, res.status);
    if (res.retryAfterMs) answer.headers.set('Retry-After', String(Math.ceil(res.retryAfterMs / 1000)));
    return answer;
  }
  return null;
}

/** Milestone 14: puzzle results and the leaderboard (worker/puzzle-routes.js). */
async function puzzleApi(request, env, path) {
  const text = request.method === 'POST' ? await smallBody(request, puzzleRouteBodyMax(path)) : '';
  if (text === null) return json({ error: 'BAD_REQUEST' }, 413);
  const res = await puzzleRouteResponse(
    { method: request.method, path, contentType: request.headers.get('Content-Type'), text },
    {
      now: Date.now(),
      addr: await clientHash(request, env),
      gate: (token, addr, now) => leaderboardOf(env).gate(token, addr, now),
      puzzleExists: (id) => PUZZLES_BY_ID.has(id),
      puzzle: (id) => puzzleStub(env, id),
      leaderboard: leaderboardOf(env),
      rush: rushOf(env),
      reports: reportsOf(env),
    },
  );
  const answer = json(res.body, res.status);
  if (res.retryAfterMs) answer.headers.set('Retry-After', String(Math.ceil(res.retryAfterMs / 1000)));
  return answer;
}

/** The daily puzzle (worker/daily-routes.js). */
async function dailyApi(request, env, path) {
  const text = request.method === 'POST' ? await smallBody(request, dailyRouteBodyMax(path)) : '';
  if (text === null) return json({ error: 'BAD_REQUEST' }, 413);
  const post = request.method === 'POST';
  const res = await dailyRouteResponse(
    { method: request.method, path, contentType: request.headers.get('Content-Type'), text },
    {
      now: Date.now(),
      addr: post ? await clientHash(request, env) : null, // GET /api/daily needs no address
      schedule: DAILY_SCHEDULE,
      pool: DAILY_POOL,
      puzzleById: (id) => PUZZLES_BY_ID.get(id),
      gate: (token, addr, now) => leaderboardOf(env).gate(token, addr, now),
      day: (day) => dailyStub(env, day),
      reports: reportsOf(env),
    },
  );
  const answer = json(res.body, res.status);
  if (res.retryAfterMs) answer.headers.set('Retry-After', String(Math.ceil(res.retryAfterMs / 1000)));
  return answer;
}

/** The Puzzle Rush leaderboard (worker/rush-routes.js). The run is checked inside RushDO, not here. */
async function rushApi(request, env, path) {
  const text = request.method === 'POST' ? await smallBody(request, rushRouteBodyMax(path)) : '';
  if (text === null) return json({ error: 'BAD_REQUEST' }, 413);
  const res = await rushRouteResponse(
    { method: request.method, path, contentType: request.headers.get('Content-Type'), text },
    {
      now: Date.now(),
      addr: await clientHash(request, env),
      gate: (token, addr, now) => leaderboardOf(env).gate(token, addr, now),
      rush: rushOf(env),
    },
  );
  const answer = json(res.body, res.status);
  if (res.retryAfterMs) answer.headers.set('Retry-After', String(Math.ceil(res.retryAfterMs / 1000)));
  return answer;
}

/** Creates a game with GameRoom `options` under a fresh random id; the id, or null after 3 taken ids. */
async function createWithFreshId(env, options) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = makeGameId(randomBytes(12));
    const res = await env.GAME_ROOM.getByName(id).create({ ...options, id });
    if (res.ok) return id;
  }
  return null;
}

async function createGame(request, env) {
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  // JSON only: a plain cross-site form cannot send this content type without the browser asking first
  if (!(request.headers.get('Content-Type') || '').startsWith('application/json')) return json({ error: 'BAD_REQUEST' }, 415);
  const read = await readLimited(request, MAX_CREATE_LENGTH);
  if (!read.ok) return json({ error: 'BAD_REQUEST' }, 413);
  let body;
  try {
    body = JSON.parse(read.text);
  } catch (e) {
    return json({ error: 'BAD_REQUEST' }, 400);
  }
  const parsed = parseCreateRequest(body, randomBytes(1)[0]);
  if (!parsed.ok) return json({ error: parsed.code }, 400);
  const limiter = limiterOf(env);
  // the address goes to the counter only, which turns it into a keyed hash (never stored or logged)
  const addr = await limiter.hash(request.headers.get('CF-Connecting-IP'));
  const res = await createGameFlow(parsed, addr, {
    limiter,
    lobby: lobbyOf(env),
    create: (options) => createWithFreshId(env, options),
    cancelOpen: (id) => env.GAME_ROOM.getByName(id).cancelOpen(),
  });
  const answer = json(res.body, res.status);
  if (res.retryAfterMs) answer.headers.set('Retry-After', String(Math.ceil(res.retryAfterMs / 1000)));
  return answer;
}

/** /ws/lobby: the address is turned into its keyed hash here; the lobby object never sees the address. */
async function openLobby(request, env) {
  if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
  const addr = await limiterOf(env).hash(request.headers.get('CF-Connecting-IP'));
  const headers = new Headers(request.headers);
  for (const h of ['CF-Connecting-IP', 'X-Forwarded-For', 'X-Real-IP', 'True-Client-IP']) headers.delete(h);
  headers.set(LOBBY_ADDR_HEADER, addr);
  return lobbyOf(env).fetch(new Request(request.url, { method: 'GET', headers }));
}

/** Set by the Worker on the request it passes to the lobby (any value the client sent is replaced). */
const LOBBY_ADDR_HEADER = 'X-Turrifex-Addr';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let res;
    try {
      res = await route(request, env, url);
    } catch (e) {
      logEvent('error', { where: 'worker.fetch', route: routeName(url.pathname), code: 'UNHANDLED' });
      res = json({ error: 'SERVER_ERROR' }, 500);
    }
    if (res.status >= 500) logEvent('error', { where: 'worker.fetch', route: routeName(url.pathname), status: res.status });
    return withSecurityHeaders(res, url.pathname);
  },
};

/** A fixed name for a path (never the game id or anything else from the address) for the logs. */
function routeName(path) {
  if (path === '/api/games') return 'create';
  if (/^\/api\/games\/[^/]+\/report$/.test(path)) return 'report';
  if (/^\/api\/games\/[^/]+\/delete$/.test(path)) return 'delete';
  if (/^\/api\/games\/[^/]+$/.test(path)) return 'record';
  if (path.startsWith('/api/admin/')) return 'admin-api';
  if (path === '/api/leaderboard') return 'leaderboard';
  if (path.startsWith('/api/puzzles/')) return 'puzzle-api';
  if (path === '/api/daily' || path.startsWith('/api/daily/')) return 'daily-api';
  if (path.startsWith('/api/rush/')) return 'rush-api';
  if (path === '/admin') return 'admin-page';
  if (path.startsWith('/ws/g/')) return 'game-socket';
  if (path === '/ws/lobby') return 'lobby-socket';
  if (path.startsWith('/g/')) return 'game-page';
  if (path === '/' || path === '/index.html' || /^\/daily\/?$/.test(path)) return 'page';
  return 'other';
}

/**
 * The page (dist/index.html) for "/", "/daily", game pages and the admin page, with its link-preview block made to fit
 * (worker/preview.js): absolute addresses and the visitor's language for "/" and "/daily", none for the others.
 * A HEAD request gets the static file's answer as it is.
 */
async function pageResponse(request, env, url) {
  const headers = new Headers(request.headers);
  for (const h of ['If-None-Match', 'If-Modified-Since', 'Range']) headers.delete(h); // the body is rewritten: always a whole 200
  const asset = await env.ASSETS.fetch(new Request(new URL('/', url), { method: request.method, headers }));
  if (request.method !== 'GET' || asset.status !== 200) return asset;
  const kind = previewKind(url.pathname);
  const html = previewPage(await asset.text(), {
    kind,
    origin: url.origin,
    lang: previewLanguage(request.headers.get('Accept-Language')),
    number: dailyNumber(dailyDay(Date.now())),
  });
  const out = new Response(html, asset);
  out.headers.delete('ETag');
  out.headers.delete('Content-Length');
  out.headers.set('Content-Type', 'text/html; charset=utf-8');
  out.headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  if (kind) out.headers.set('Vary', 'Accept-Language');
  return out;
}

async function route(request, env, url) {
    const path = url.pathname;

    // the front page and /daily (which opens the daily puzzle): the page with its link-preview tags
    if (previewKind(path)) return pageResponse(request, env, url);

    if (path === '/admin' || path === '/admin/') {
      // milestone 9: the admin page is the normal page (it shows the admin view at /admin), only when a token is set
      if (!adminConfigured(env.ADMIN_TOKEN)) return new Response('Not found', { status: 404 });
      return pageResponse(request, env, url);
    }
    const mod = await moderation(request, env, path);
    if (mod) return mod;
    if (isPuzzleRoute(path)) return puzzleApi(request, env, path);
    if (isDailyRoute(path)) return dailyApi(request, env, path);
    if (isRushRoute(path)) return rushApi(request, env, path);
    if (path === '/api/games') return createGame(request, env);
    let r = /^\/api\/games\/([^/]+)$/.exec(path);
    if (r) {
      const res = await gameRecordResponse(request.method, r[1], (id) => env.GAME_ROOM.getByName(id).record());
      return json(res.body, res.status);
    }
    if (path === '/ws/lobby') return openLobby(request, env);

    let m = /^\/g\/([^/]+)\/?$/.exec(path);
    if (m && GAME_ID_PATTERN.test(m[1])) {
      // the same page as "/", which reads the id from the address bar; no link-preview tags (as before), still noindex
      return pageResponse(request, env, url);
    }

    m = /^\/ws\/g\/([^/]+)$/.exec(path);
    if (m) {
      if (!GAME_ID_PATTERN.test(m[1])) return new Response('Not found', { status: 404 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
      return env.GAME_ROOM.getByName(m[1]).fetch(request);
    }

    const room = parseEchoPath(path);
    if (room !== null) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
      return env.ECHO_ROOM.getByName(room).fetch(request);
    }

    // anything else the Worker sees (e.g. /g/<bad id>): let the static files answer, usually with 404
    return env.ASSETS.fetch(request);
}

/**
 * One online game. A thin wrapper: GameHost (worker/game-host.js) does the work, GameRoom (server/room.js) holds the
 * game. WebSocket Hibernation API: idle sockets stay open while the object is unloaded; any message, closing socket or
 * alarm wakes it, and GameHost reloads the room from storage.
 */
export class GameRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new GameHost({
      storage: ctx.storage,
      sockets: () => ctx.getWebSockets(),
      makeId: () => crypto.randomUUID(),
      createGame: (options) => createWithFreshId(env, options), // a rematch: another GameRoomDO
      timers: timersFor(env),
      random: randomUnit,
      notifyLobby: (gameId, status) => lobbyOf(env).roomUpdate(gameId, status), // listed games only
    });
    // keep-alive pings are answered without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  /** Called (RPC) by the Worker, or by another game for a rematch, when the game is created. */
  async create(options) {
    return this.host.create(options, Date.now());
  }

  /** Called (RPC) by the Worker for GET /api/games/<id> (milestone 7): the replay of a finished game. */
  async record() {
    return this.host.record(Date.now());
  }

  /** Milestone 9 (RPC from the Worker): is `token` a player of this game? */
  async playerStatus(token) {
    return this.host.playerStatus(token, Date.now());
  }

  /** Milestone 9 (RPC from the Worker): a player deletes the finished game. */
  async deleteByPlayer(token) {
    return this.host.deleteByPlayer(token, Date.now());
  }

  /** Milestone 9 (RPC from the Worker, admin): take the game down. */
  async takedown() {
    return this.host.takedown(Date.now());
  }

  /** Called (RPC) by the lobby: hold the empty seat for a claimant's token until `until`. */
  async reserveSeat(token, until) {
    return this.host.reserveSeat(token, until, Date.now());
  }

  /** Called (RPC) by the lobby or the Worker: the listing was cancelled; abort the game if it is still waiting. */
  async cancelOpen() {
    await this.host.cancelOpen(Date.now());
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    await this.host.accept(server, Date.now());
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    await this.host.message(ws, message, Date.now());
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch {}
    await this.host.close(ws, Date.now());
  }

  async webSocketError(ws) {
    await this.host.close(ws, Date.now());
  }

  async alarm() {
    await this.host.alarm(Date.now());
  }
}

/**
 * Counts game creations per client address (worker/create-limiter.js). One instance ('global'): creating a game is
 * rare, so one object is plenty. Stores only keyed hashes of addresses, for at most an hour.
 */
export class CreateLimiter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new CreateLimiterHost({ storage: ctx.storage, limit: isTestServer(env) ? { max: 1000, windowMs: CREATE_LIMIT.windowMs } : CREATE_LIMIT });
  }

  async check(ip) {
    return this.host.check(ip, Date.now());
  }

  /** The keyed hash of an address (the lobby keeps this, never the address). Counts nothing. */
  async hash(ip) {
    return this.host.hash(ip);
  }

  /** As check(), for a hash from hash(). */
  async checkKey(addr) {
    return this.host.checkKey(addr, Date.now());
  }

  async alarm() {
    await this.host.cleanup(Date.now());
  }
}

/**
 * The lobby (milestone 6): the list of open public games and the Play now queue. One global instance for now (it can
 * be split later). A thin wrapper: LobbyHost (worker/lobby-host.js) does the work, Lobby (server/lobby.js) holds the
 * state. WebSocket Hibernation API, as GameRoomDO.
 */
export class LobbyDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new LobbyHost({
      storage: ctx.storage,
      sockets: () => ctx.getWebSockets(),
      makeId: () => crypto.randomUUID(),
      makeSeekId: () => makeGameId(randomBytes(12)),
      random: randomUnit,
      limits: isTestServer(env) ? TEST_LOBBY_LIMITS : undefined,
      reserveSeat: (gameId, token, until) => env.GAME_ROOM.getByName(gameId).reserveSeat(token, until),
      cancelGame: (gameId) => env.GAME_ROOM.getByName(gameId).cancelOpen(),
      createGame: (options) => createWithFreshId(env, options),
      checkCreate: async (addr) => isTestServer(env) || (await limiterOf(env).checkKey(addr)).ok,
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
    const addr = request.headers.get(LOBBY_ADDR_HEADER);
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    await this.host.accept(server, /^[0-9a-f]{32}$/.test(addr || '') ? addr : null, Date.now());
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    await this.host.message(ws, message, Date.now());
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch {}
    await this.host.close(ws, Date.now());
  }

  async webSocketError(ws) {
    await this.host.close(ws, Date.now());
  }

  async alarm() {
    await this.host.alarm(Date.now());
  }

  /** RPC from the Worker: may this browser / address open a public game now? A code, or null. */
  async seekRefusal(owner, addr) {
    return this.host.seekRefusal(owner, addr);
  }

  /** RPC from the Worker: a public game was created; list it. */
  async openSeek(seek) {
    return this.host.openSeek(seek, Date.now());
  }

  /** RPC from a listed game: its state changed (see GameRoom.lobbyStatus). */
  async roomUpdate(gameId, status) {
    await this.host.roomUpdate(gameId, status, Date.now());
  }
}

/**
 * Milestone 1 test room: echoes every message back with a server timestamp.
 * Uses the WebSocket Hibernation API (ctx.acceptWebSocket): while sockets are idle the object can be evicted
 * from memory, so an open but quiet connection costs no duration charges.
 */
export class EchoRoom extends DurableObject {
  async fetch(request) {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const connections = this.ctx.getWebSockets().length;
    ws.send(JSON.stringify(echoReply(message, Date.now(), connections)));
  }

  async webSocketClose(ws, code, reason) {
    // Complete the closing handshake. Newer runtimes do this automatically; then close() throws and is ignored.
    try { ws.close(code, reason); } catch {}
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch {}
  }
}

/**
 * Milestone 9: reports (worker/reports-host.js). One global instance: reports are rare. Stores the reports for
 * 90 days, a salted hash per report for "once per game", and per-address-hash counts for an hour; never an address.
 */
export class ReportsDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new ReportsHost({ storage: ctx.storage });
  }

  async add(report, now) {
    return this.host.add(report, now ?? Date.now());
  }

  async list() {
    return this.host.list();
  }

  async setHandled(id, handled) {
    return this.host.setHandled(id, handled);
  }

  /** Milestone 14: a report about a name in a puzzle list or on the leaderboard. */
  async addNameReport(report, now) {
    return this.host.addNameReport(report, now ?? Date.now());
  }

  /** Milestone 14: the admin removed a reported entry. */
  async markEntryRemoved(kind, puzzleId, entry) {
    return this.host.markEntryRemoved(kind, puzzleId, entry);
  }

  async adminAllowed(addr, now) {
    return this.host.adminAllowed(addr, now ?? Date.now());
  }

  async adminFailed(addr, now) {
    return this.host.adminFailed(addr, now ?? Date.now());
  }

  async alarm() {
    await this.host.cleanup(Date.now());
  }
}

/**
 * Milestone 14: one puzzle's results (worker/puzzle-host.js): one object per puzzle id. Stores at most 200 records
 * (keyed hashes of puzzle tokens, never a token or an address), each deleted 365 days after its last update.
 * Every call names the puzzle id (the object's name); the object keeps it under `id` for its alarm.
 */
export class PuzzleDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.hosts = new Map();
  }

  async _host(id) {
    if (!PUZZLES_BY_ID.has(id)) throw new Error('unknown puzzle');
    if ((await this.ctx.storage.get('id')) !== id) await this.ctx.storage.put('id', id);
    if (!this.hosts.has(id)) {
      this.hosts.set(id, new PuzzleHost({
        storage: this.ctx.storage,
        puzzle: PUZZLES_BY_ID.get(id),
        notifyLeaderboard: (award) => leaderboardOf(this.env).award(award, Date.now()),
      }));
    }
    return this.hosts.get(id);
  }

  async open(id, hash) {
    return (await this._host(id)).open(hash, Date.now());
  }

  async result(id, req) {
    return (await this._host(id)).result(req, Date.now());
  }

  async stats(id, hash) {
    return (await this._host(id)).stats(hash);
  }

  async setShow(id, hash, show) {
    return (await this._host(id)).setShow(hash, show, Date.now());
  }

  async deleteToken(id, hash) {
    return (await this._host(id)).deleteToken(hash);
  }

  async entryName(id, entry) {
    return (await this._host(id)).entryName(entry);
  }

  async removeEntry(id, entry) {
    return (await this._host(id)).removeEntry(entry);
  }

  async alarm() {
    const id = await this.ctx.storage.get('id');
    if (PUZZLES_BY_ID.has(id)) await (await this._host(id)).alarm(Date.now());
    else await this.ctx.storage.deleteAll(); // the puzzle left the file: nothing to show any more
  }
}

/** The calls the routes make on one puzzle's object, with its id filled in. */
function puzzleStub(env, id) {
  const stub = puzzleOf(env, id);
  return {
    open: (hash) => stub.open(id, hash),
    result: (req) => stub.result(id, req),
    stats: (hash) => stub.stats(id, hash),
    setShow: (hash, show) => stub.setShow(id, hash, show),
    deleteToken: (hash) => stub.deleteToken(id, hash),
    entryName: (entry) => stub.entryName(id, entry),
    removeEntry: (entry) => stub.removeEntry(id, entry),
  };
}

/**
 * Milestone 14: the puzzle leaderboard and the gate for puzzle requests (worker/leaderboard-host.js). One instance
 * ('global') for now; it could be split later (ARCHITECTURE.md). Stores keyed hashes of puzzle tokens, never a token
 * or an address; entries are deleted 365 days after their last update.
 */
export class LeaderboardDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new LeaderboardHost({ storage: ctx.storage });
  }

  async gate(token, addr, now) {
    return this.host.gate(token, addr, now ?? Date.now());
  }

  async award(award, now) {
    return this.host.award(award, now ?? Date.now());
  }

  async board(hash, period, now) {
    return this.host.board(hash, period, now ?? Date.now());
  }

  async setShow(hash, show, name, now) {
    return this.host.setShow(hash, show, name, now ?? Date.now());
  }

  async deleteToken(hash) {
    return this.host.deleteToken(hash);
  }

  async entryName(entry) {
    return this.host.entryName(entry);
  }

  async removeEntry(entry) {
    return this.host.removeEntry(entry);
  }

  async alarm() {
    await this.host.cleanup(Date.now());
  }
}

/**
 * The daily puzzle's results for one UTC day (worker/daily-host.js): one object per day, named by the day. Stores keyed
 * hashes of puzzle tokens, never a token or an address; everything is deleted 400 days after the day ended
 * (RETENTION.dailyResultMs). Every call names the day (the object's name).
 */
export class DailyDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new DailyHost({ storage: ctx.storage });
  }

  async open(day, hash) {
    return this.host.open(day, hash, Date.now());
  }

  async result(day, req) {
    return this.host.result(day, req, Date.now());
  }

  async stats(day, hash) {
    return this.host.stats(day, hash);
  }

  async setShow(hash, show, name) {
    return this.host.setShow(hash, show, name);
  }

  async deleteToken(hash) {
    return this.host.deleteToken(hash);
  }

  async entryName(entry) {
    return this.host.entryName(entry);
  }

  async removeEntry(entry) {
    return this.host.removeEntry(entry);
  }

  async alarm() {
    await this.host.alarm(Date.now());
  }
}

/** The calls the routes make on one day's object, with the day filled in. */
function dailyStub(env, day) {
  const stub = dailyOf(env, day);
  return {
    open: (hash) => stub.open(day, hash),
    result: (req) => stub.result(day, req),
    stats: (hash) => stub.stats(day, hash),
    setShow: (hash, show, name) => stub.setShow(hash, show, name),
    deleteToken: (hash) => stub.deleteToken(hash),
    entryName: (entry) => stub.entryName(entry),
    removeEntry: (entry) => stub.removeEntry(entry),
  };
}

/**
 * The Puzzle Rush leaderboard (worker/rush-host.js): the runs the server started and the boards of both modes. One
 * instance ('global'). Stores keyed hashes of puzzle tokens and of addresses, never a token or an address.
 */
export class RushDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.host = new RushHost({ storage: ctx.storage, modes: RUSH_HOST_MODES });
  }

  async start(req) {
    return this.host.start(req, Date.now());
  }

  async finish(req) {
    return this.host.finish(req, Date.now());
  }

  async board(req) {
    return this.host.board(req, Date.now());
  }

  async deletePlayer(hash) {
    return this.host.deletePlayer(hash);
  }

  async hideName(hash) {
    return this.host.hideName(hash);
  }

  async adminList(req) {
    return this.host.adminList(req, Date.now());
  }

  async adminRemove(req) {
    return this.host.adminRemove(req, Date.now());
  }

  async alarm() {
    await this.host.cleanup(Date.now());
  }
}
