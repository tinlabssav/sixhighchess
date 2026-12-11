// Cloudflare Worker entry point. Static files come from dist/ (see wrangler.jsonc); this script handles:
//   POST /api/games   create an online game, answers {id} (at most 20 an hour per client: CreateLimiter)
//   GET  /g/<id>      the normal game page (dist/index.html); the page sees the id and connects
//   /ws/g/<id>        WebSocket to the game's Durable Object (GameRoomDO)
//   /ws/echo/<room>   WebSocket echo test (milestone 1)
import { DurableObject } from 'cloudflare:workers';
import { parseEchoPath, echoReply } from './echo.js';
import { GameHost } from './game-host.js';
import { CreateLimiterHost } from './create-limiter.js';
import { readLimited } from './read-body.js';
import { CREATE_LIMIT } from '../server/limits.js';
import { GAME_ID_PATTERN, MAX_CREATE_LENGTH, makeGameId, parseCreateRequest } from '../server/create.js';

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

/** Creates a game with GameRoom `options` under a fresh random id; the id, or null after 3 taken ids. */
async function createWithFreshId(env, options) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = makeGameId(randomBytes(12));
    const res = await env.GAME_ROOM.getByName(id).create(options);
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
  // at most 20 games an hour per client address; the address goes to the counter only (never stored or logged)
  const limit = await env.CREATE_LIMITER.getByName('global').check(request.headers.get('CF-Connecting-IP'));
  if (!limit.ok) {
    const res = json({ error: 'TOO_MANY_GAMES' }, 429);
    res.headers.set('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    return res;
  }
  const id = await createWithFreshId(env, parsed.options);
  return id ? json({ id }, 201) : json({ error: 'TRY_AGAIN' }, 503);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/games') return createGame(request, env);

    let m = /^\/g\/([^/]+)\/?$/.exec(path);
    if (m && GAME_ID_PATTERN.test(m[1])) {
      // the same page as "/", which reads the id from the address bar
      return env.ASSETS.fetch(new Request(new URL('/', url), { method: request.method, headers: request.headers }));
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
  },
};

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
    });
    // keep-alive pings are answered without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  /** Called (RPC) by the Worker, or by another game for a rematch, when the game is created. */
  async create(options) {
    return this.host.create(options, Date.now());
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

  async alarm() {
    await this.host.cleanup(Date.now());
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
