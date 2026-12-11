// Cloudflare Worker entry point. Static files come from dist/ (see wrangler.jsonc); this script handles:
//   POST /api/games   create an online game, answers {id} (at most 20 an hour per client: CreateLimiter)
//   GET  /api/games/<id>  milestone 7: the replay of a finished game (worker/game-record-route.js)
//   GET  /g/<id>      the normal game page (dist/index.html); the page sees the id and connects
//   /ws/g/<id>        WebSocket to the game's Durable Object (GameRoomDO)
//   /ws/lobby         WebSocket to the lobby (LobbyDO, milestone 6): open public games and Play now
//   /ws/echo/<room>   WebSocket echo test (milestone 1)
import { DurableObject } from 'cloudflare:workers';
import { parseEchoPath, echoReply } from './echo.js';
import { GameHost } from './game-host.js';
import { CreateLimiterHost } from './create-limiter.js';
import { LobbyHost } from './lobby-host.js';
import { readLimited } from './read-body.js';
import { createGameFlow } from './create-flow.js';
import { gameRecordResponse } from './game-record-route.js';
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
const TEST_LOBBY_LIMITS = Object.freeze({ claimHoldMs: 10000, hostAwayMs: 20000, waitLongMs: 5000 });

/** The one lobby (milestone 6). One object is enough for now; it can be split (by preset, by region) later. */
const lobbyOf = (env) => env.LOBBY.getByName('global');
const limiterOf = (env) => env.CREATE_LIMITER.getByName('global');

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
    const path = url.pathname;

    if (path === '/api/games') return createGame(request, env);
    let r = /^\/api\/games\/([^/]+)$/.exec(path);
    if (r) {
      const res = await gameRecordResponse(request.method, r[1], (id) => env.GAME_ROOM.getByName(id).record());
      return json(res.body, res.status);
    }
    if (path === '/ws/lobby') return openLobby(request, env);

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
