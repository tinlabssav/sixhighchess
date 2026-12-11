/**
 * LobbyHost: everything the Lobby Durable Object does (worker/index.js, LobbyDO), written against the shapes of
 * ctx.storage and hibernatable WebSockets without importing Cloudflare, like GameHost, so test/lobby-host.test.js runs
 * it with fakes. All lobby logic is in server/lobby.js.
 *
 *   storage      { get, put, setAlarm, deleteAlarm }                  (ctx.storage)
 *   sockets      () => WebSocket[]                                     (ctx.getWebSockets())
 *   makeId       () => string        a new connection id
 *   makeSeekId   () => string        a new seek / pairing id ([a-z0-9])
 *   random       () => [0, 1)        colours of Play now games, guest names
 *   limits       overrides for LOBBY_LIMITS (browser-test server only)
 *   reserveSeat  async (gameId, token, until) => boolean   ask a game to hold its empty seat for a claimant
 *   cancelGame   async (gameId)                            abort a listed game the creator cancelled
 *   createGame   async (options) => id | null              create a Play now game (another GameRoomDO)
 *   checkCreate  async (addr) => boolean                   count one game creation for this address key (the hourly
 *                                                          limit); false if over it
 *
 * Stored: the seeks under the key 'lobby' after every change. Each socket's attachment is {connId, info} with
 * info = Lobby.connectionInfo() (browser token, address key, queue entry), so after the object was unloaded the queue
 * comes back exactly as its sockets: a queue entry lives as long as its socket. Tokens and address keys never leave
 * the server. One alarm is kept at Lobby.wakeAt().
 */
import { Lobby } from '../server/lobby.js';
import { LOBBY_CLOSE_FULL } from '../src/lobby-protocol.js';

export const LOBBY_STORAGE_KEY = 'lobby';
/** Open lobby sockets at most (one global lobby; split it when this is ever reached). */
export const MAX_LOBBY_SOCKETS = 5000;

export class LobbyHost {
  constructor({ storage, sockets, makeId, makeSeekId, random, limits, rateLimit, reserveSeat, cancelGame, createGame, checkCreate } = {}) {
    this.storage = storage;
    this.sockets = sockets;
    this.makeId = makeId;
    this.options = { makeId: makeSeekId, random, limits, rateLimit };
    this.reserveSeat = reserveSeat || (async () => false);
    this.cancelGame = cancelGame || (async () => {});
    this.createGame = createGame || (async () => null);
    this.checkCreate = checkCreate || (async () => true);
    this.lobby = null;
    this.savedRevision = -1;
    this.alarmAt = undefined; // unknown after a wake-up: set again
  }

  async _load() {
    if (this.lobby) return this.lobby;
    const data = await this.storage.get(LOBBY_STORAGE_KEY);
    const lobby = Lobby.fromJSON(data, this.options);
    for (const ws of this.sockets()) {
      const att = attachment(ws);
      if (att.connId && !att.closed) lobby.restoreConnection(att.connId, att.info);
    }
    this.savedRevision = lobby.revision;
    this.lobby = lobby;
    return lobby;
  }

  /** A new socket. `addr` is the keyed hash of the client's address that the Worker passed in. */
  async accept(ws, addr, now) {
    const lobby = await this._load();
    const connId = this.makeId();
    ws.serializeAttachment({ connId, info: { token: null, addr: addr || null, queue: null } });
    const open = this.sockets().filter((s) => !attachment(s).closed);
    if (open.length > MAX_LOBBY_SOCKETS) {
      this._send(ws, { type: 'error', code: 'LOBBY_FULL', about: null });
      this._close(ws, LOBBY_CLOSE_FULL);
      return;
    }
    await this._handle(lobby.connect(connId, addr), now);
  }

  async message(ws, raw, now) {
    const lobby = await this._load();
    const att = attachment(ws);
    if (!att.connId || att.closed) return;
    await this._handle(lobby.receive(att.connId, raw, now), now);
  }

  async close(ws, now) {
    const lobby = await this._load();
    const att = attachment(ws);
    if (!att.connId || att.closed) return;
    ws.serializeAttachment({ connId: att.connId, closed: true });
    await this._handle(lobby.leave(att.connId, now), now);
  }

  async alarm(now) {
    const lobby = await this._load();
    this.alarmAt = undefined;
    await this._handle(lobby.tick(now), now);
  }

  // ---- calls from the Worker (creating a public game) and from the game rooms ---------------------

  async seekRefusal(owner, addr) {
    return (await this._load()).seekRefusal(owner, addr);
  }

  /** @returns {{ok:true, seek} | {ok:false, code}} */
  async openSeek(seek, now) {
    const res = (await this._load()).openSeek(seek, now);
    await this._handle(res.out, now);
    return res.ok ? { ok: true, seek: res.seek } : { ok: false, code: res.code };
  }

  async roomUpdate(gameId, status, now) {
    await this._handle((await this._load()).roomUpdate(gameId, status, now), now);
  }

  // ---- internals ---------------------------------------------------------------------------------

  /** Delivers an outbox, saves what changed, then carries out the effects (which may give more outboxes). */
  async _handle(out, now) {
    const lobby = this.lobby;
    this._deliver(out);
    await this._save();
    for (const item of out) {
      if (item.hold) {
        let ok = false;
        try {
          ok = !!(await this.reserveSeat(item.hold.game, item.hold.token, item.hold.until));
        } catch (e) {
          ok = false;
        }
        await this._handle(lobby.holdResult(item.hold.seek, ok, now), now);
      } else if (item.cancelGame) {
        try {
          await this.cancelGame(item.cancelGame);
        } catch (e) {
          /* the game ends by itself after an hour without an opponent */
        }
      } else if (item.pair) {
        await this._handle(await this._pair(item.pair, now), now);
      }
    }
  }

  async _pair({ id, options, addrs }, now) {
    const refused = [];
    for (const addr of addrs) {
      let ok = true;
      try {
        ok = await this.checkCreate(addr);
      } catch (e) {
        ok = true; // the counter is unreachable: do not punish the players
      }
      if (!ok) refused.push(addr);
    }
    if (refused.length) return this.lobby.pairFailed(id, refused, 'TOO_MANY_GAMES', now);
    let gameId = null;
    try {
      gameId = await this.createGame(options);
    } catch (e) {
      gameId = null;
    }
    return gameId ? this.lobby.paired(id, gameId, now) : this.lobby.pairFailed(id, null, 'PAIRING_FAILED', now);
  }

  async _save() {
    const lobby = this.lobby;
    const byConn = this._byConn();
    for (const id of lobby.takeDirty()) {
      const ws = byConn.get(id);
      if (ws) ws.serializeAttachment({ connId: id, info: lobby.connectionInfo(id) });
    }
    if (lobby.revision !== this.savedRevision) {
      await this.storage.put(LOBBY_STORAGE_KEY, lobby.toJSON());
      this.savedRevision = lobby.revision;
    }
    const at = lobby.wakeAt();
    if (at !== this.alarmAt) {
      if (at === null) await this.storage.deleteAlarm();
      else await this.storage.setAlarm(at);
      this.alarmAt = at;
    }
  }

  _byConn() {
    const map = new Map();
    for (const ws of this.sockets()) {
      const att = attachment(ws);
      if (att.connId && !att.closed) map.set(att.connId, ws);
    }
    return map;
  }

  _deliver(out) {
    const byConn = this._byConn();
    for (const item of out) {
      if (!('to' in item)) continue; // an effect, for _handle
      const ws = byConn.get(item.to);
      if (!ws) continue;
      if (item.close) this._close(ws, item.close);
      else this._send(ws, item.msg);
    }
  }

  _send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch (e) {
      /* closing; its close event follows */
    }
  }

  _close(ws, { code, reason }) {
    const att = attachment(ws);
    ws.serializeAttachment({ connId: att.connId, closed: true });
    try {
      ws.close(code, reason);
    } catch (e) {
      /* already closed */
    }
  }
}

function attachment(ws) {
  const a = ws.deserializeAttachment();
  return a && typeof a === 'object' ? a : {};
}
