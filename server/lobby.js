/**
 * Lobby (milestone 6): the list of open public games and the Play now queue. One lobby for everyone. Pure, like
 * GameRoom: no Cloudflare or Node imports, no timers, no randomness of its own (ids and colours come from the
 * injected `makeId` and `random`); the current time (ms) is passed into every call. The host (worker/lobby-host.js,
 * inside the Lobby Durable Object) owns the sockets, the storage and the calls to other objects.
 *
 * Two kinds of state:
 *  - seeks: open public games (a game created with "Anyone can join"). Stored: toJSON() / Lobby.fromJSON().
 *    A seek has its own random id; the game id is told only to the player who claims it (no spectating from the
 *    list). It holds the owner's browser token and a keyed hash of their address for the limits; neither is ever sent.
 *  - connections: one per lobby socket. After `hello` it has the browser token; a connection in the Play now queue
 *    has its queue entry. Connections are not stored here: the host keeps each one's connectionInfo() on its socket
 *    (hibernation attachment) and puts it back with restoreConnection(), so a queue entry lives exactly as long as
 *    its socket.
 *
 * Every method returns an outbox, a list of
 *   { to: connId, msg }                 send msg (JSON-encode it) to that connection
 *   { to: connId, close }               close that connection with close = { code, reason }
 *   { hold: {seek, game, token, until} } (host) ask the game to hold its empty seat for `token` until `until`, then
 *                                       call holdResult(seek, ok, now)
 *   { cancelGame: gameId }              (host) the creator cancelled: abort the game if it is still waiting
 *   { pair: {id, options, addrs} }      (host) create a Play now game with these GameRoom options; `addrs` are the
 *                                       two players' address keys for the hourly creation limit. Then call
 *                                       paired(id, gameId, now) or pairFailed(id, refusedAddrs, code, now)
 *
 * The game rooms tell the lobby about listed games with roomUpdate(gameId, {open, hostConnected}, now).
 */
import { parseLobbyMessage, lobbyPreset, presetGameOptions, LOBBY_LIMITS } from '../src/lobby-protocol.js';
import { rateLimit, RATE_LIMIT, TOKEN_PATTERN } from '../src/protocol.js';
import { checkName, guestName } from '../src/names.js';

export const LOBBY_DATA_VERSION = 1;

const error = (to, code, about = null) => ({ to, msg: { type: 'error', code, about } });

export class Lobby {
  /**
   * @param options.makeId     () => string, a new seek or pairing id ([a-z0-9], at most 24)
   * @param options.random     () => number in [0, 1): colours of Play now games, guest names
   * @param options.limits     overrides for LOBBY_LIMITS (tests, the browser-test server)
   * @param options.rateLimit  { max, windowMs } per connection
   */
  constructor(options = {}) {
    let n = 0;
    this.makeId = options.makeId || (() => `x${++n}`);
    this.random = options.random || Math.random;
    this.limits = { ...LOBBY_LIMITS, ...(options.limits || {}) };
    this.rateLimitConf = options.rateLimit || RATE_LIMIT;
    this.seeks = new Map(); // seek id -> seek (see openSeek)
    this.conns = new Map(); // connId -> { token, addr, queue }
    this.rates = new Map();
    this.pairs = new Map(); // pairing id -> { conns: [connId, connId] } while the host creates the game
    this.dirty = new Set(); // connections whose connectionInfo() changed (the host re-saves them on the socket)
    this.revision = 0; // grows with every change to the stored seeks
  }

  // ----------------------------------------------------------------------------------------------
  // Storage
  // ----------------------------------------------------------------------------------------------

  /** The seeks, as plain data. Contains browser tokens and address keys: keep it private. */
  toJSON() {
    return { v: LOBBY_DATA_VERSION, seeks: [...this.seeks.values()].map((s) => ({ ...s, hold: s.hold ? { ...s.hold } : null })) };
  }

  static fromJSON(data, options = {}) {
    const lobby = new Lobby(options);
    if (!data || data.v !== LOBBY_DATA_VERSION || !Array.isArray(data.seeks)) return lobby;
    for (const s of data.seeks) lobby.seeks.set(s.id, { ...s, hold: s.hold ? { ...s.hold } : null });
    return lobby;
  }

  /** What the host keeps on a socket: enough to rebuild the connection after the object was unloaded. */
  connectionInfo(connId) {
    const c = this.conns.get(connId);
    if (!c) return null;
    if (!c.queue) return { token: c.token, addr: c.addr, queue: null };
    const { pairing, ...queue } = c.queue; // a pairing in progress is not kept: the object cannot unload during it
    void pairing;
    return { token: c.token, addr: c.addr, queue };
  }

  /** After a reload: puts a still-open socket's connection back, with its queue entry. */
  restoreConnection(connId, info) {
    const queue = info && info.queue ? { ...info.queue, pairing: false } : null;
    this.conns.set(connId, { token: (info && info.token) || null, addr: (info && info.addr) || null, queue });
  }

  /** Ids of connections whose connectionInfo() changed since the last call. */
  takeDirty() {
    const ids = [...this.dirty].filter((id) => this.conns.has(id));
    this.dirty.clear();
    return ids;
  }

  // ----------------------------------------------------------------------------------------------
  // Connections
  // ----------------------------------------------------------------------------------------------

  /** A socket opened. `addr` is the keyed hash of the client's address (never the address itself). */
  connect(connId, addr) {
    this.conns.set(connId, { token: null, addr: addr || null, queue: null });
    this.dirty.add(connId);
    return [];
  }

  /** A socket closed: its queue entry goes with it. */
  leave(connId, now) {
    this.rates.delete(connId);
    const c = this.conns.get(connId);
    this.conns.delete(connId);
    this.dirty.delete(connId);
    if (!c || !c.queue) return [];
    const out = [];
    this._checkTimers(now, out);
    if (!c.queue.pairing) this._lists(now, out);
    return out;
  }

  receive(connId, raw, now) {
    const rate = rateLimit(this.rates.get(connId) || null, now, this.rateLimitConf);
    this.rates.set(connId, rate.state);
    if (!rate.ok) return [error(connId, 'RATE_LIMITED')];
    const parsed = parseLobbyMessage(typeof raw === 'string' ? raw : JSON.stringify(raw));
    if (!parsed.ok) return [error(connId, parsed.code, parsed.about)];
    const msg = parsed.msg;
    let conn = this.conns.get(connId);
    if (!conn) conn = this.conns.set(connId, { token: null, addr: null, queue: null }).get(connId);
    const out = [];
    this._checkTimers(now, out);
    if (msg.type === 'ping') {
      out.push({ to: connId, msg: 'id' in msg ? { type: 'pong', id: msg.id, serverTime: now } : { type: 'pong', serverTime: now } });
      return out;
    }
    if (msg.type === 'hello') {
      if (conn.token) return [...out, error(connId, 'ALREADY_JOINED', 'hello')];
      conn.token = msg.token;
      this.dirty.add(connId);
      out.push({ to: connId, msg: this.listFor(connId, now) });
      return out;
    }
    if (!conn.token) return [...out, error(connId, 'NOT_JOINED', msg.type)];
    switch (msg.type) {
      case 'claim': this._claim(connId, conn, msg, now, out); break;
      case 'cancel': this._cancel(connId, conn, msg, now, out); break;
      case 'queue': this._queue(connId, conn, msg, now, out); break;
      case 'unqueue': this._unqueue(connId, conn, 'cancelled', now, out); break;
      case 'keepWaiting': this._keepWaiting(connId, conn, now); break;
      default: out.push(error(connId, 'UNKNOWN_TYPE', msg.type));
    }
    return out;
  }

  /** Decides everything time-based: holds running out, creators away too long, seeks expiring, long waits. */
  tick(now) {
    const out = [];
    this._checkTimers(now, out);
    return out;
  }

  /** When the host must call tick() next (ms), or null. */
  wakeAt() {
    const L = this.limits;
    const times = [];
    for (const s of this.seeks.values()) {
      times.push(s.createdAt + L.seekLifetimeMs);
      if (s.hold) times.push(s.hold.until);
      if (s.hostAwaySince !== null) times.push(s.hostAwaySince + L.hostAwayMs);
    }
    for (const c of this.conns.values()) if (c.queue && !c.queue.asked) times.push(c.queue.waitFrom + L.waitLongMs);
    return times.length ? Math.min(...times) : null;
  }

  // ----------------------------------------------------------------------------------------------
  // Public games (seeks): from the create request and from the game rooms
  // ----------------------------------------------------------------------------------------------

  /** Why this browser token / address may not open a public game now, or null. Checked again by openSeek. */
  seekRefusal(owner, addr) {
    const L = this.limits;
    let mine = 0;
    let sameAddr = 0;
    for (const s of this.seeks.values()) {
      if (s.owner === owner) mine++;
      if (addr && s.addr === addr) sameAddr++;
    }
    if (mine >= L.perToken) return 'HAS_OPEN_GAME';
    for (const c of this.conns.values()) if (c.queue && c.token === owner) return 'IN_QUEUE';
    if (sameAddr >= L.perAddress) return 'TOO_MANY_OPEN_GAMES';
    if (this.seeks.size >= L.maxSeeks) return 'LOBBY_FULL';
    return null;
  }

  /**
   * A public game was created: list it. `owner` is the creator's browser token, `addr` their address key, `name` the
   * creator's (valid) name, `color` what they chose ('random', 'r' or 'w'). The creator has 60 s to connect to it.
   * @returns {{ok:true, seek, out} | {ok:false, code, out:[]}}
   */
  openSeek({ gameId, owner, addr, name, config, timeControl, color }, now) {
    if (typeof owner !== 'string' || !TOKEN_PATTERN.test(owner)) return { ok: false, code: 'BAD_TOKEN', out: [] };
    const code = this.seekRefusal(owner, addr);
    if (code) return { ok: false, code, out: [] };
    const checked = checkName(name);
    const id = this.makeId();
    this.seeks.set(id, {
      id,
      gameId,
      owner,
      addr: addr || null,
      name: checked.ok ? checked.name : guestName(this.random),
      mode: config.mode,
      winPoints: config.winPoints,
      timeControl: timeControl ? { baseMs: timeControl.baseMs, incMs: timeControl.incMs } : null,
      color: ['r', 'w'].includes(color) ? color : 'random',
      createdAt: now,
      hostAwaySince: now, // not connected yet: the page opens the game right after creating it
      hold: null,
    });
    this.revision++;
    const out = [];
    this._lists(now, out);
    return { ok: true, seek: id, out };
  }

  /**
   * A listed game reports its state (the host calls this on every change; repeating one is harmless):
   * `open` false = the second player has joined, or the game ended (aborted, expired): it leaves the list.
   * `hostConnected` = the creator has an open connection to the game.
   */
  roomUpdate(gameId, status, now) {
    const out = [];
    this._checkTimers(now, out);
    const seek = this._seekByGame(gameId);
    if (!seek) return out;
    if (!status || !status.open) {
      this._removeSeek(seek, now, out);
      return out;
    }
    if (status.hostConnected && seek.hostAwaySince !== null) {
      seek.hostAwaySince = null;
      this.revision++;
    } else if (!status.hostConnected && seek.hostAwaySince === null) {
      seek.hostAwaySince = now;
      this.revision++;
    }
    return out;
  }

  /** The game answered a hold request: on success the claimant is sent to the game, otherwise it is dropped. */
  holdResult(seekId, ok, now) {
    const out = [];
    const seek = this.seeks.get(seekId);
    const conn = seek && seek.hold ? seek.hold.conn : null;
    if (!seek || !seek.hold) return out; // cancelled or timed out meanwhile; the claimant was told then
    if (ok) {
      if (this.conns.has(conn)) out.push({ to: conn, msg: { type: 'claimed', seek: seek.id, game: seek.gameId } });
      return out;
    }
    if (this.conns.has(conn)) out.push(error(conn, 'NOT_AVAILABLE', 'claim'));
    this._removeSeek(seek, now, out);
    return out;
  }

  // ----------------------------------------------------------------------------------------------
  // Play now: the result of creating a paired game
  // ----------------------------------------------------------------------------------------------

  /** The paired game exists: both players are sent to it. */
  paired(pairId, gameId, now) {
    const pair = this.pairs.get(pairId);
    if (!pair) return [];
    this.pairs.delete(pairId);
    const out = [];
    for (const id of pair.conns) {
      const c = this.conns.get(id);
      if (!c || !c.queue) continue;
      const preset = c.queue.preset;
      c.queue = null;
      this.dirty.add(id);
      out.push({ to: id, msg: { type: 'paired', game: gameId, preset } });
    }
    this._lists(now, out);
    return out;
  }

  /**
   * The paired game could not be created. Players whose address key is in `refusedAddrs` leave the queue with
   * `code` (TOO_MANY_GAMES: the hourly creation limit); the others wait on and may be paired again.
   * With `refusedAddrs` null, both leave (PAIRING_FAILED).
   */
  pairFailed(pairId, refusedAddrs, code, now) {
    const pair = this.pairs.get(pairId);
    if (!pair) return [];
    this.pairs.delete(pairId);
    const out = [];
    const back = [];
    for (const id of pair.conns) {
      const c = this.conns.get(id);
      if (!c || !c.queue) continue;
      if (refusedAddrs === null || refusedAddrs.includes(c.addr)) {
        c.queue = null;
        this.dirty.add(id);
        out.push(error(id, code, 'queue'));
        out.push({ to: id, msg: { type: 'unqueued', reason: 'failed' } });
      } else {
        c.queue.pairing = false;
        back.push(id);
      }
    }
    for (const id of back) this._tryPair(id, out);
    this._lists(now, out);
    return out;
  }

  // ----------------------------------------------------------------------------------------------
  // The list
  // ----------------------------------------------------------------------------------------------

  /** Number of players waiting in Play now, per preset id. */
  waitingCounts() {
    const counts = {};
    for (const c of this.conns.values()) if (c.queue && !c.queue.pairing) counts[c.queue.preset] = (counts[c.queue.preset] || 0) + 1;
    return counts;
  }

  /** The public part of a seek: no game id, no token, no address. */
  _entry(s) {
    return { seek: s.id, name: s.name, mode: s.mode, winPoints: s.winPoints, timeControl: s.timeControl ? { ...s.timeControl } : null, color: s.color, at: s.createdAt };
  }

  /** Games anyone can claim: not held for a claimant; newest first, at most `shown`. */
  _shown() {
    return [...this.seeks.values()]
      .filter((s) => !s.hold)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .slice(0, this.limits.shown);
  }

  /** The `list` message for one connection: the shown games plus its own (marked in `mine`), and the waiting counts. */
  listFor(connId, now, shown = this._shown(), waiting = this.waitingCounts()) {
    const c = this.conns.get(connId);
    const token = c && c.token;
    const own = token ? [...this.seeks.values()].filter((s) => s.owner === token) : [];
    const games = shown.map((s) => this._entry(s));
    for (const s of own) if (!shown.includes(s)) games.unshift(this._entry(s));
    return { type: 'list', games, mine: own.map((s) => s.id), waiting, serverTime: now };
  }

  /** Sends a fresh list to every connection that has said hello. */
  _lists(now, out) {
    const shown = this._shown();
    const waiting = this.waitingCounts();
    for (const [id, c] of this.conns) if (c.token) out.push({ to: id, msg: this.listFor(id, now, shown, waiting) });
  }

  // ----------------------------------------------------------------------------------------------
  // Handlers
  // ----------------------------------------------------------------------------------------------

  _seekByGame(gameId) {
    for (const s of this.seeks.values()) if (s.gameId === gameId) return s;
    return null;
  }

  _removeSeek(seek, now, out) {
    this.seeks.delete(seek.id);
    this.revision++;
    this._lists(now, out);
  }

  /**
   * Join a listed game. Race-safe: the first claim marks the seek held right away (before anything else can run), so
   * every later claim finds it gone and gets NOT_AVAILABLE. The game is then asked to hold its seat for the
   * claimant's token for 30 s; anyone else who opens it meanwhile only watches. If the claimant never arrives, the
   * hold runs out and the game is listed again.
   */
  _claim(connId, conn, msg, now, out) {
    const seek = this.seeks.get(msg.seek);
    if (seek && seek.owner === conn.token) return void out.push(error(connId, 'OWN_GAME', 'claim'));
    if (seek && seek.hold && seek.hold.conn === connId) return; // a double click: the first claim is under way
    if (!seek || seek.hold) {
      out.push(error(connId, 'NOT_AVAILABLE', 'claim'));
      out.push({ to: connId, msg: this.listFor(connId, now) });
      return;
    }
    if (conn.queue && !conn.queue.pairing) this._unqueue(connId, conn, 'cancelled', now, out, false);
    const until = now + this.limits.claimHoldMs;
    seek.hold = { until, conn: connId, token: msg.gameToken };
    this.revision++;
    out.push({ hold: { seek: seek.id, game: seek.gameId, token: msg.gameToken, until } });
    this._lists(now, out);
  }

  _cancel(connId, conn, msg, now, out) {
    const seek = this.seeks.get(msg.seek);
    if (!seek || seek.owner !== conn.token) return void out.push(error(connId, 'NOT_AVAILABLE', 'cancel'));
    const claimant = seek.hold && seek.hold.conn;
    if (claimant && this.conns.has(claimant)) out.push(error(claimant, 'NOT_AVAILABLE', 'claim'));
    out.push({ cancelGame: seek.gameId });
    this._removeSeek(seek, now, out);
  }

  _queue(connId, conn, msg, now, out) {
    if (conn.queue && conn.queue.pairing) return; // too late: this player's game is being created
    for (const s of this.seeks.values()) if (s.owner === conn.token) return void out.push(error(connId, 'HAS_OPEN_GAME', 'queue'));
    // one queue entry per browser: another tab's entry is replaced
    for (const [id, c] of this.conns) {
      if (id === connId || c.token !== conn.token || !c.queue || c.queue.pairing) continue;
      c.queue = null;
      this.dirty.add(id);
      out.push({ to: id, msg: { type: 'unqueued', reason: 'replaced' } });
    }
    const checked = checkName(msg.name);
    conn.queue = {
      preset: msg.preset,
      gameToken: msg.gameToken,
      name: checked.ok ? checked.name : guestName(this.random),
      since: now,
      waitFrom: now,
      asked: false,
      pairing: false,
    };
    this.dirty.add(connId);
    out.push({ to: connId, msg: { type: 'queued', preset: msg.preset, serverTime: now } });
    this._tryPair(connId, out);
    this._lists(now, out);
  }

  _unqueue(connId, conn, reason, now, out, lists = true) {
    if (!conn.queue || conn.queue.pairing) return; // nothing to leave, or too late (the game is being created)
    conn.queue = null;
    this.dirty.add(connId);
    out.push({ to: connId, msg: { type: 'unqueued', reason } });
    if (lists) this._lists(now, out);
  }

  /** After waitLong: the player waits another 2 minutes before being asked again. */
  _keepWaiting(connId, conn, now) {
    if (!conn.queue) return;
    conn.queue.waitFrom = now;
    conn.queue.asked = false;
    this.dirty.add(connId);
  }

  /** Pairs this waiting connection with the longest-waiting other browser in the same preset, if there is one. */
  _tryPair(connId, out) {
    const me = this.conns.get(connId);
    if (!me || !me.queue || me.queue.pairing) return;
    let best = null;
    for (const [id, c] of this.conns) {
      if (id === connId || !c.queue || c.queue.pairing || c.queue.preset !== me.queue.preset || c.token === me.token) continue;
      if (!best || c.queue.since < best[1].queue.since) best = [id, c];
    }
    if (!best) return;
    const [otherId, other] = best;
    me.queue.pairing = true;
    other.queue.pairing = true;
    const pairId = this.makeId();
    this.pairs.set(pairId, { conns: [otherId, connId] });
    const first = this.random() < 0.5; // random colours
    const [r, w] = first ? [other, me] : [me, other];
    const preset = lobbyPreset(me.queue.preset);
    out.push({
      pair: {
        id: pairId,
        options: { ...presetGameOptions(preset), tokens: { r: r.queue.gameToken, w: w.queue.gameToken }, names: { r: r.queue.name, w: w.queue.name } },
        addrs: [other.addr, me.addr],
      },
    });
  }

  _checkTimers(now, out) {
    const L = this.limits;
    let changed = false;
    for (const s of [...this.seeks.values()]) {
      if (now >= s.createdAt + L.seekLifetimeMs || (s.hostAwaySince !== null && now >= s.hostAwaySince + L.hostAwayMs)) {
        this.seeks.delete(s.id);
        changed = true;
      } else if (s.hold && now >= s.hold.until) {
        s.hold = null; // the claimant never arrived: listed again
        changed = true;
      }
    }
    if (changed) {
      this.revision++;
      this._lists(now, out);
    }
    for (const [id, c] of this.conns) {
      if (!c.queue || c.queue.asked || c.queue.pairing || now < c.queue.waitFrom + L.waitLongMs) continue;
      c.queue.asked = true;
      this.dirty.add(id);
      out.push({ to: id, msg: { type: 'waitLong', preset: c.queue.preset } });
    }
  }
}
