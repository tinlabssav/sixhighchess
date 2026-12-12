/**
 * GameHost: everything the game's Durable Object does, written against the shapes of the Cloudflare APIs but without
 * importing them, so it runs under `node --test` with a fake storage and fake sockets. The Durable Object class in
 * worker/index.js only passes its ctx through. All game logic stays in server/room.js.
 *
 *   storage  { get(key), put(key, value), deleteAll(), setAlarm(ms), deleteAlarm() }   (ctx.storage)
 *   sockets  () => WebSocket[]   the open hibernatable sockets (ctx.getWebSockets())
 *            each with send(text), close(code, reason), serializeAttachment(v), deserializeAttachment()
 *   makeId   () => string        a new connection id (crypto.randomUUID())
 *   createGame  async (options) => id | null   creates another game (a rematch) with GameRoom options; null if it failed
 *   timers   overrides for the room's TIMERS (the TEST_SERVER browser-test server only)
 *   random   () => number in [0, 1) for guest names (in the Worker: from crypto.getRandomValues)
 *   notifyLobby  async (gameId, {open, hostConnected})   milestone 6: a listed (public) game reports every change of
 *            GameRoom.lobbyStatus() to the lobby: the second player joined or the game ended (open: false), the
 *            creator connected or left. Repeating a report is harmless; after a wake-up the first change is re-sent.
 *
 * The room is kept in memory while the object is loaded and stored under the key 'room' after every change.
 * When the object wakes up again (a message, a closing socket or the alarm), the room is rebuilt from storage and the
 * still-open sockets are put back from their attachments ({connId, token}); the token never leaves the server.
 * The players' names are part of the stored room (with the seats); they are sent only to this game's connections and
 * never logged.
 * One alarm is always set, at GameRoom.wakeAt(): a flag fall, an abort or abandonment limit, a rematch offer running
 * out, or the deletion (src/retention.js: 7 days after the last activity of an unfinished game, 365 days after a
 * finished game ended, 24 hours after an aborted one), whichever comes first.
 * Milestone 7: record(now) gives the replay of a finished game for GET /api/games/<id>.
 * Milestone 9: playerStatus(token) for reports, deleteByPlayer(token) and takedown() remove the stored game.
 *
 * Connection limit: at most MAX_SOCKETS open sockets per game. When a new one would exceed it, sockets that have not
 * joined within JOIN_WITHIN_MS are closed first; if there is still no room, the new socket is closed with 4029.
 * (The room itself admits at most 50 spectators; players always get in.)
 */
import { GameRoom } from '../server/room.js';
import { CLOSE_REPLACED, CLOSE_ROOM_FULL } from '../src/protocol.js';

export const STORAGE_KEY = 'room';
/** Close code and reason when the game does not exist (never created, or deleted after expiring). */
export const CLOSE_NO_SUCH_GAME = Object.freeze({ code: 4004, reason: 'NO_SUCH_GAME' });
/** Open sockets per game: 2 players + 50 spectators + room for a few still joining. */
export const MAX_SOCKETS = 64;
/** A socket that has not sent `join` this long after opening may be closed to make room. */
export const JOIN_WITHIN_MS = 10000;

export class GameHost {
  constructor({ storage, sockets, makeId, rateLimit, createGame, timers, random, notifyLobby } = {}) {
    this.storage = storage;
    this.sockets = sockets;
    this.makeId = makeId;
    this.rateLimit = rateLimit;
    this.createGame = createGame || (async () => null);
    this.timers = timers;
    this.random = random;
    this.notifyLobby = notifyLobby || (async () => {});
    this.lobbyReported = null; // the last lobbyStatus() sent (as JSON), in memory only
    this.room = null;
    this.loaded = false;
    this.savedRevision = -1;
  }

  async _load(now) {
    if (this.loaded) return this.room;
    const data = await this.storage.get(STORAGE_KEY);
    this.room = data ? GameRoom.fromJSON(data, { rateLimit: this.rateLimit, timers: this.timers, random: this.random }) : null;
    if (this.room) {
      for (const ws of this.sockets()) {
        const att = attachment(ws);
        if (att.connId && att.token) this.room.restoreConnection(att.connId, att.token);
      }
      this.savedRevision = this.room.revision;
      this.room.reconcile(now); // sockets that closed while the object was not loaded count as disconnected from now
    }
    this.loaded = true;
    return this.room;
  }

  /** Called once, right after a new id was picked (by the Worker, or by another game for a rematch). */
  async create(options, now) {
    if (await this._load(now)) return { ok: false, code: 'EXISTS' };
    this.room = new GameRoom({ ...options, rateLimit: this.rateLimit, timers: this.timers, random: this.random }, now);
    this.savedRevision = -1;
    await this._persist();
    return { ok: true };
  }

  /** A new socket was accepted. */
  async accept(ws, now) {
    ws.serializeAttachment({ connId: this.makeId(), at: now });
    if (!(await this._load(now))) return this._refuse(ws);
    let open = this.sockets().filter((s) => !attachment(s).closed);
    if (open.length <= MAX_SOCKETS) return;
    for (const s of open) {
      const att = attachment(s);
      if (s !== ws && !att.token && now - (att.at ?? 0) >= JOIN_WITHIN_MS) this._closeSocket(s, att.connId, CLOSE_ROOM_FULL);
    }
    open = this.sockets().filter((s) => !attachment(s).closed);
    if (open.length > MAX_SOCKETS) {
      this._send(ws, { type: 'error', code: CLOSE_ROOM_FULL.reason, about: null });
      this._closeSocket(ws, attachment(ws).connId, CLOSE_ROOM_FULL);
    }
  }

  async message(ws, raw, now) {
    const room = await this._load(now);
    if (!room) return this._refuse(ws);
    const att = attachment(ws);
    if (att.closed) return;
    const connId = att.connId || this.makeId();
    const out = room.receive(connId, raw, now);
    const token = room.tokenOf(connId);
    if (token && att.token !== token) ws.serializeAttachment({ connId, token });
    else if (!att.connId) ws.serializeAttachment({ connId, at: now });
    await this._handle(out, now);
  }

  /** Delivers an outbox, stores the room, and creates a rematch game if the room asked for one. */
  async _handle(out, now) {
    this._deliver(out);
    await this._persist();
    for (const item of out) {
      if (!item.create) continue;
      let id = null;
      try {
        id = await this.createGame(item.create);
      } catch (e) {
        id = null;
      }
      const room = this.room;
      if (!room) return;
      this._deliver(id ? room.rematchCreated(id, now) : room.rematchFailed(now));
      await this._persist();
    }
  }

  /**
   * The lobby gave the empty seat to a claimant (milestone 6): hold it for `token` until `until`.
   * @returns {boolean} false if the game is not waiting for an opponent any more
   */
  async reserveSeat(token, until, now) {
    const room = await this._load(now);
    if (!room) return false;
    const ok = room.reserveSeat(token, until, now);
    await this._handle(room.tick(now), now);
    return ok;
  }

  /** The creator cancelled the listing in the lobby: abort the game if it is still waiting for an opponent. */
  async cancelOpen(now) {
    const room = await this._load(now);
    if (!room) return;
    await this._handle(room.cancelOpen(now), now);
  }

  /**
   * Milestone 7: what GET /api/games/<id> answers. A finished game: {status: 'finished', game: room.publicRecord()}
   * (settings, names, moves, result, end time; never tokens or presence). A running one: {status: 'live'} and
   * nothing else. None, or one past its retention period that the alarm has not deleted yet: {status: 'none'}.
   * Changes and stores nothing.
   */
  async record(now) {
    const room = await this._load(now);
    if (!room || room.isExpired(now)) return { status: 'none' };
    if (!room.result) return { status: 'live' };
    return { status: 'finished', game: room.publicRecord() };
  }

  /**
   * Milestone 9: is `token` a player of this game? {status: 'none'} (no game, or past its retention period),
   * {status: 'player', finished} or {status: 'other', finished}. Changes and stores nothing.
   */
  async playerStatus(token, now) {
    const room = await this._load(now);
    if (!room || room.isExpired(now)) return { status: 'none' };
    const player = typeof token === 'string' && (room.seats.r === token || room.seats.w === token);
    return { status: player ? 'player' : 'other', finished: Boolean(room.result) };
  }

  /**
   * Milestone 9: a player deletes the finished game (a privacy request). The stored game is removed for everyone.
   * @returns {{ok: true} | {ok: false, code: 'NO_SUCH_GAME' | 'NOT_A_PLAYER' | 'GAME_NOT_FINISHED'}}
   */
  async deleteByPlayer(token, now) {
    const st = await this.playerStatus(token, now);
    if (st.status === 'none') return { ok: false, code: 'NO_SUCH_GAME' };
    if (st.status !== 'player') return { ok: false, code: 'NOT_A_PLAYER' };
    if (!st.finished) return { ok: false, code: 'GAME_NOT_FINISHED' };
    await this.wipe(now);
    return { ok: true };
  }

  /** Milestone 9: the admin takes the game down (any state). @returns {boolean} false if there was no game */
  async takedown(now) {
    const room = await this._load(now);
    await this.wipe(now);
    return Boolean(room);
  }

  /**
   * Removes the game for good: open sockets get NO_SUCH_GAME (close 4004), storage and alarm are cleared, and a listed
   * game is reported closed to the lobby. Afterwards the game's link says it no longer exists.
   */
  async wipe(now) {
    const room = await this._load(now);
    for (const ws of this.sockets()) this._refuse(ws);
    if (room && room.listed && room.id) {
      try {
        await this.notifyLobby(room.id, { open: false, hostConnected: false });
      } catch (e) {
        /* the lobby also drops a seek whose creator is away */
      }
    }
    await this.storage.deleteAlarm();
    await this.storage.deleteAll();
    this.room = null;
    this.lobbyReported = null;
  }

  async close(ws, now) {
    const room = await this._load(now);
    if (!room) return;
    const { connId } = attachment(ws);
    ws.serializeAttachment({ connId, closed: true });
    if (connId) this._deliver(room.leave(connId, now));
    await this._persist();
  }

  async alarm(now) {
    const room = await this._load(now);
    if (!room || room.isExpired(now)) {
      for (const ws of this.sockets()) this._refuse(ws);
      await this.storage.deleteAlarm();
      await this.storage.deleteAll();
      this.room = null;
      return;
    }
    this._deliver(room.tick(now));
    await this._persist(true);
  }

  _refuse(ws) {
    this._send(ws, { type: 'error', code: CLOSE_NO_SUCH_GAME.reason, about: null });
    this._closeSocket(ws, attachment(ws).connId, CLOSE_NO_SUCH_GAME);
  }

  _send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch (e) {
      /* already closed */
    }
  }

  /** Closes a socket and forgets its token: it no longer holds a seat. */
  _closeSocket(ws, connId, { code, reason }) {
    ws.serializeAttachment({ connId, closed: true });
    try {
      ws.close(code, reason);
    } catch (e) {
      /* already closed */
    }
  }

  async _persist(alwaysSetAlarm = false) {
    const room = this.room;
    if (!room) return;
    await this._reportLobby();
    const changed = room.revision !== this.savedRevision;
    if (changed) {
      await this.storage.put(STORAGE_KEY, room.toJSON());
      this.savedRevision = room.revision;
    }
    if (changed || alwaysSetAlarm) await this.storage.setAlarm(room.wakeAt());
  }

  /** A listed game tells the lobby when its lobbyStatus() changed. A failed report is tried again on the next change. */
  async _reportLobby() {
    const room = this.room;
    if (!room || !room.listed || !room.id) return;
    const status = room.lobbyStatus();
    const key = JSON.stringify(status);
    if (key === this.lobbyReported) return;
    this.lobbyReported = key;
    try {
      await this.notifyLobby(room.id, status);
    } catch (e) {
      this.lobbyReported = null; // the lobby also drops a seek by itself after its creator is away 60 s, or after 1 hour
    }
  }

  _deliver(out) {
    if (!out.length) return;
    const byConn = new Map();
    for (const ws of this.sockets()) {
      const att = attachment(ws);
      if (att.connId && !att.closed) byConn.set(att.connId, ws);
    }
    for (const item of out) {
      if (item.create) continue; // for _handle, never sent
      if (item.close) {
        const ws = byConn.get(item.to);
        if (!ws) continue;
        byConn.delete(item.to);
        this._closeSocket(ws, item.to, item.close);
        continue;
      }
      const ids = item.to === 'all' ? this.room.connectionIds() : [item.to];
      const text = JSON.stringify(item.msg);
      for (const id of ids) {
        const ws = byConn.get(id);
        if (!ws) continue;
        try {
          ws.send(text);
        } catch (e) {
          /* the socket is closing; its close event will call leave() */
        }
      }
    }
  }
}

function attachment(ws) {
  const a = ws.deserializeAttachment();
  return a && typeof a === 'object' ? a : {};
}

export { CLOSE_REPLACED, CLOSE_ROOM_FULL };
