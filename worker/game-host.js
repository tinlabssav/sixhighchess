/**
 * GameHost: everything the game's Durable Object does, written against the shapes of the Cloudflare APIs but without
 * importing them, so it runs under `node --test` with a fake storage and fake sockets. The Durable Object class in
 * worker/index.js only passes its ctx through. All game logic stays in server/room.js.
 *
 *   storage  { get(key), put(key, value), deleteAll(), setAlarm(ms), deleteAlarm() }   (ctx.storage)
 *   sockets  () => WebSocket[]   the open hibernatable sockets (ctx.getWebSockets())
 *            each with send(text), close(code, reason), serializeAttachment(v), deserializeAttachment()
 *   makeId   () => string        a new connection id (crypto.randomUUID())
 *
 * The room is kept in memory while the object is loaded and stored under the key 'room' after every change.
 * When the object wakes up again (a message, a closing socket or the alarm), the room is rebuilt from storage and the
 * still-open sockets are put back from their attachments ({connId, token}); the token never leaves the server.
 * One alarm is always set: at the running clock's flag fall or at the 7-day expiry, whichever comes first.
 */
import { GameRoom } from '../server/room.js';
import { CLOSE_REPLACED } from '../src/protocol.js';

export const STORAGE_KEY = 'room';
/** Close code and reason when the game does not exist (never created, or deleted after expiring). */
export const CLOSE_NO_SUCH_GAME = Object.freeze({ code: 4004, reason: 'NO_SUCH_GAME' });

export class GameHost {
  constructor({ storage, sockets, makeId, rateLimit } = {}) {
    this.storage = storage;
    this.sockets = sockets;
    this.makeId = makeId;
    this.rateLimit = rateLimit;
    this.room = null;
    this.loaded = false;
    this.savedRevision = -1;
  }

  async _load() {
    if (this.loaded) return this.room;
    const data = await this.storage.get(STORAGE_KEY);
    this.room = data ? GameRoom.fromJSON(data, { rateLimit: this.rateLimit }) : null;
    if (this.room) {
      for (const ws of this.sockets()) {
        const att = attachment(ws);
        if (att.connId && att.token) this.room.restoreConnection(att.connId, att.token);
      }
      this.savedRevision = this.room.revision;
    }
    this.loaded = true;
    return this.room;
  }

  /** Called once by the Worker right after it picked a new id. */
  async create(options, now) {
    if (await this._load()) return { ok: false, code: 'EXISTS' };
    this.room = new GameRoom({ ...options, rateLimit: this.rateLimit }, now);
    this.savedRevision = -1;
    await this._persist();
    return { ok: true };
  }

  /** A new socket was accepted. */
  async accept(ws, now) {
    ws.serializeAttachment({ connId: this.makeId() });
    if (!(await this._load())) this._refuse(ws);
    void now;
  }

  async message(ws, raw, now) {
    const room = await this._load();
    if (!room) return this._refuse(ws);
    const att = attachment(ws);
    const connId = att.connId || this.makeId();
    const out = room.receive(connId, raw, now);
    const token = room.tokenOf(connId);
    if (token && att.token !== token) ws.serializeAttachment({ connId, token });
    else if (!att.connId) ws.serializeAttachment({ connId });
    this._deliver(out);
    await this._persist();
  }

  async close(ws, now) {
    const room = await this._load();
    if (!room) return;
    const { connId } = attachment(ws);
    ws.serializeAttachment({ connId, closed: true });
    if (connId) this._deliver(room.leave(connId, now));
    await this._persist();
  }

  async alarm(now) {
    const room = await this._load();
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
    try {
      ws.send(JSON.stringify({ type: 'error', code: CLOSE_NO_SUCH_GAME.reason, about: null }));
      ws.close(CLOSE_NO_SUCH_GAME.code, CLOSE_NO_SUCH_GAME.reason);
    } catch (e) {
      /* already closed */
    }
  }

  async _persist(alwaysSetAlarm = false) {
    const room = this.room;
    if (!room) return;
    const changed = room.revision !== this.savedRevision;
    if (changed) {
      await this.storage.put(STORAGE_KEY, room.toJSON());
      this.savedRevision = room.revision;
    }
    if (changed || alwaysSetAlarm) await this.storage.setAlarm(room.wakeAt());
  }

  _deliver(out) {
    if (!out.length) return;
    const byConn = new Map();
    for (const ws of this.sockets()) {
      const att = attachment(ws);
      if (att.connId && !att.closed) byConn.set(att.connId, ws);
    }
    for (const item of out) {
      if (item.close) {
        const ws = byConn.get(item.to);
        if (!ws) continue;
        ws.serializeAttachment({ connId: item.to, closed: true }); // forget the token: this socket no longer holds the seat
        byConn.delete(item.to);
        try {
          ws.close(item.close.code, item.close.reason);
        } catch (e) {
          /* already closed */
        }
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

export { CLOSE_REPLACED };
