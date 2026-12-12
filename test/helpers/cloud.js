// Test harness: the lobby object (LobbyHost), game objects (GameHost) and the create request (createGameFlow) wired
// together as the Worker wires them, with fake storage, fake hibernatable sockets, a fake creation limiter and a
// fake clock. Objects can be "unloaded" (evicted from memory): storage and open sockets survive, memory does not.
import { GameHost } from '../../worker/game-host.js';
import { LobbyHost } from '../../worker/lobby-host.js';
import { createGameFlow } from '../../worker/create-flow.js';
import { parseCreateRequest } from '../../server/create.js';
import { fakeRandom } from './net.js';

export class FakeStorage {
  constructor() {
    this.data = new Map();
    this.alarm = null;
    this.puts = 0;
  }
  async get(k) {
    return this.data.has(k) ? structuredClone(this.data.get(k)) : undefined;
  }
  async put(k, v) {
    this.puts++;
    this.data.set(k, structuredClone(v));
  }
  async delete(k) {
    return this.data.delete(k);
  }
  async list({ prefix = '' } = {}) {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(prefix)).sort();
    return new Map(keys.map((k) => [k, structuredClone(this.data.get(k))]));
  }
  async deleteAll() {
    this.data.clear();
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(t) {
    this.alarm = t;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

export class FakeSocket {
  constructor(label) {
    this.label = label;
    this.sent = [];
    this.closed = null;
    this.att = null;
  }
  send(text) {
    if (this.closed) throw new Error('closed');
    this.sent.push(text);
  }
  close(code, reason) {
    this.closed = { code, reason };
  }
  serializeAttachment(v) {
    const text = JSON.stringify(v);
    if (text.length > 2048) throw new Error('attachment over 2 KB'); // Cloudflare's limit
    this.att = JSON.parse(text);
  }
  deserializeAttachment() {
    return structuredClone(this.att);
  }
  msgs(type) {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => !type || m.type === type);
  }
  last(type) {
    return this.msgs(type).at(-1);
  }
  errors() {
    return this.msgs('error').map((m) => m.code);
  }
}

const pad = (n) => String(n).padStart(8, '0');
/** A valid game id (GAME_ID_PATTERN: 12 characters of a-z without l and o, and 2-9) made from a counter. */
const ID_ABC = 'abcdefghijkmnpqrstuvwxyz23456789';
const gameIdFor = (n) => {
  let s = '';
  for (let i = 0; i < 8; i++, n = Math.floor(n / 32)) s = ID_ABC[n % 32] + s;
  return 'game' + s;
};

export function makeCloud({ limit = 20 } = {}) {
  const cloud = { now: 1000, games: new Map(), created: [], limiterCounts: new Map(), limit, allSockets: [] };
  let gameN = 0;
  let seekN = 0;
  let connN = 0;

  // ---- the lobby object
  const lobbyObj = { storage: new FakeStorage(), sockets: [] };
  const random = fakeRandom();
  const newLobbyHost = () =>
    new LobbyHost({
      storage: lobbyObj.storage,
      sockets: () => lobbyObj.sockets.filter((s) => !s.closed),
      makeId: () => `L${++connN}`,
      makeSeekId: () => `seek${++seekN}`,
      random,
      reserveSeat: async (gameId, token, until) => {
        const g = cloud.games.get(gameId);
        return g ? g.current.reserveSeat(token, until, cloud.now) : false;
      },
      cancelGame: async (gameId) => {
        const g = cloud.games.get(gameId);
        if (g) await g.current.cancelOpen(cloud.now);
      },
      createGame: (options) => cloud.createGame(options),
      checkCreate: async (addr) => cloud.count(addr),
    });
  cloud.lobbyObj = lobbyObj;
  cloud.lobby = newLobbyHost();
  cloud.unloadLobby = () => {
    cloud.lobby = newLobbyHost();
  };

  /** The fake creation limiter: at most `limit` games per address key. */
  cloud.count = (addr) => {
    const n = (cloud.limiterCounts.get(addr) || 0) + 1;
    if (n > cloud.limit) return false;
    cloud.limiterCounts.set(addr, n);
    return true;
  };

  // ---- game objects
  const makeGameObject = (id) => {
    const obj = { id, storage: new FakeStorage(), sockets: [] };
    obj.host = () =>
      new GameHost({
        storage: obj.storage,
        sockets: () => obj.sockets.filter((s) => !s.closed),
        makeId: () => `${id}-c${++connN}`,
        random,
        notifyLobby: (gameId, status) => cloud.lobby.roomUpdate(gameId, status, cloud.now),
      });
    obj.current = obj.host();
    obj.unload = () => {
      obj.current = obj.host();
    };
    return obj;
  };

  /** What createWithFreshId does in the Worker. */
  cloud.createGame = async (options) => {
    const id = gameIdFor(++gameN);
    const obj = makeGameObject(id);
    cloud.games.set(id, obj);
    const res = await obj.current.create({ ...options, id }, cloud.now);
    if (!res.ok) return null;
    cloud.created.push({ id, options });
    return id;
  };

  /** POST /api/games, as the Worker handles it. */
  cloud.post = async (body, addr) => {
    const parsed = parseCreateRequest(body, 0);
    if (!parsed.ok) return { status: 400, body: { error: parsed.code } };
    return createGameFlow(parsed, addr, {
      limiter: { checkKey: async (a) => (cloud.count(a) ? { ok: true } : { ok: false, retryAfterMs: 1000 }) },
      lobby: { seekRefusal: (o, a) => cloud.lobby.seekRefusal(o, a), openSeek: (s) => cloud.lobby.openSeek(s, cloud.now) },
      create: (options) => cloud.createGame(options),
      cancelOpen: async (id) => cloud.games.get(id).current.cancelOpen(cloud.now),
    });
  };

  /** A public game from the New game window ("Anyone"). */
  cloud.createPublic = (gameToken, lobbyToken, addr, extra = {}) =>
    cloud.post({ config: { mode: 'basic' }, timeControl: null, color: 'random', token: gameToken, public: true, lobbyToken, name: 'Bálint', ...extra }, addr);

  /** Opens /ws/lobby from address key `addr`; with `token`, says hello. */
  cloud.lobbySocket = async (label, token, addr = 'addr-' + label) => {
    const ws = new FakeSocket(label);
    lobbyObj.sockets.push(ws);
    cloud.allSockets.push(ws);
    await cloud.lobby.accept(ws, addr, cloud.now);
    ws.say = (msg) => cloud.lobby.message(ws, JSON.stringify(msg), cloud.now);
    ws.games = () => ws.last('list').games;
    ws.hangUp = async () => {
      ws.closed = { code: 1001, reason: '' };
      await cloud.lobby.close(ws, cloud.now);
    };
    if (token) await ws.say({ type: 'hello', token });
    return ws;
  };

  /** Opens /ws/g/<id> and joins with `token`. */
  cloud.gameSocket = async (id, token, name) => {
    const obj = cloud.games.get(id);
    const ws = new FakeSocket(id);
    obj.sockets.push(ws);
    cloud.allSockets.push(ws);
    await obj.current.accept(ws, cloud.now);
    ws.hangUp = async () => {
      ws.closed = { code: 1001, reason: '' };
      await obj.current.close(ws, cloud.now);
    };
    await obj.current.message(ws, JSON.stringify({ type: 'join', token, ...(name ? { name } : {}) }), cloud.now);
    return ws;
  };

  cloud.room = (id) => cloud.games.get(id).current.room;
  cloud.advance = (ms) => {
    cloud.now += ms;
  };
  /** The lobby's alarm, if it is due. */
  cloud.lobbyAlarm = async () => {
    if (lobbyObj.storage.alarm !== null && cloud.now >= lobbyObj.storage.alarm) await cloud.lobby.alarm(cloud.now);
  };
  return cloud;
}
