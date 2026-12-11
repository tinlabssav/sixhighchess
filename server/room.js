/**
 * GameRoom: one online game, held by the server. The server is the only judge: it replays every move through the
 * rules engine, runs the clocks and decides flagging. Pure: no Cloudflare or Node imports, no timers, and no randomness
 * of its own (guest names use the injected `random`). The current time (ms) is passed into every call, as with Clock. A host adapter (a Cloudflare Durable Object in
 * milestone 3, or a Node server) owns the sockets: it passes each incoming message to `receive`, calls `leave`
 * when a socket closes, calls `tick` when `deadline()` is reached, and delivers what the methods return.
 *
 * Every method returns an outbox: a list of
 *   { to: connId, msg }        send `msg` (an object; JSON-encode it) to that connection
 *   { to: 'all', msg }         send it to every connection that has joined
 *   { to: connId, close }      close that connection with close = { code, reason }
 *   { create: options }        (for the host only, never sent) both players accepted a rematch: create a new game with
 *                              these GameRoom options, then call rematchCreated(id, now) or rematchFailed(now)
 * in the order they must be delivered. Messages carry codes and data only (see PROTOCOL.md).
 *
 * Timers (milestone 4, TIMERS in src/protocol.js): a game whose second seat stays empty, or whose players do not make
 * their first moves, is aborted; a player whose opponent has been disconnected long enough may claim victory; an
 * untimed game that both players have left is ended as abandoned; a rematch offer expires. All of these are decided
 * when a message arrives or when the host calls tick() at wakeAt().
 *
 * Names (milestone 5): each seat has the player's name, fixed for the game. It is set when the seat's token first
 * joins: the name in `join` if src/names.js accepts it, otherwise a guest name ("Guest" and 4 digits). A rematch
 * carries both names over. Spectators have no names. Names go only into this game's messages and stored data.
 *
 * Persistence: toJSON() gives plain data (config, seats, names, moves, clocks, result, open take-back, times) and
 * GameRoom.fromJSON(data) rebuilds an identical room, so a host can store it and reload it after being unloaded.
 * `revision` grows with every change that has to be stored. Connections are not stored: after a reload the host
 * calls restoreConnection(connId, token) for each socket that is still open.
 */
import { newGame, applyMove, finish, normalizeConfig, IllegalMoveError } from '../src/engine.js';
import { Clock } from '../src/clock.js';
import {
  parseClientMessage, checkClientMessage, rateLimit, isValidTimeControl, isAborted,
  TOKEN_PATTERN, RATE_LIMIT, TIMERS, MAX_SPECTATORS, CLOSE_REPLACED, CLOSE_ROOM_FULL, CLOSE_GAME_FINISHED,
} from '../src/protocol.js';
import { RETENTION } from '../src/retention.js';
import { checkName, guestName } from '../src/names.js';

const other = (c) => (c === 'r' ? 'w' : 'r');

/**
 * An unfinished game is deleted after this long without activity (joins, moves, resignations, take-back and rematch
 * messages). Finished and aborted games are kept for fixed periods after they ended (milestone 7). All periods are in
 * src/retention.js.
 */
export const EXPIRY_MS = RETENTION.unfinishedGameMs;

/**
 * Version of the stored data format (toJSON / fromJSON). Versions 1 (milestone 3), 2 (milestone 4), 3 (milestone 5)
 * and 4 (milestone 6, adds `id`, `listed` and `reserved`) are still read. Version 5 (milestone 7) adds `endedAt`.
 */
export const DATA_VERSION = 5;
const isToken = (t) => typeof t === 'string' && TOKEN_PATTERN.test(t);
const error = (to, code, about = null) => ({ to, msg: { type: 'error', code, about } });

export class GameRoom {
  /**
   * @param options.config       engine config: { size, mode, winPoints, firstPlayer, drawOnThreefold }
   * @param options.timeControl  { baseMs, incMs } or null for an untimed game
   * @param options.hostColor    seat of the game's creator ('r' default); the other seat goes to the next new token
   * @param options.hostToken    the creator's token: the host seat is reserved for it. Without one, the first token
   *                             to join takes the host seat.
   * @param options.tokens       { r, w }: both seats reserved (a rematch); replaces hostToken
   * @param options.names        { r, w }: the players' names for reserved seats (a rematch, a lobby game); each a valid
   *                             name or null
   * @param options.id           the game id (stored, so the host can tell the lobby which game changed); may be null
   * @param options.listed       true for a public game listed in the lobby (milestone 6): the host reports
   *                             lobbyStatus() changes to the lobby
   * @param options.random       () => number in [0, 1), for guest names (the host passes a crypto-based one); not stored
   * @param options.rateLimit    { max, windowMs } per connection
   * @param options.timers       overrides for TIMERS (tests and the TEST_SERVER browser-test server); not stored
   * @param options.maxSpectators
   * @param now                  creation time, ms
   * @throws {RangeError} on an invalid config or time control
   */
  constructor(options = {}, now = 0) {
    const { config = {}, timeControl = null, hostColor = 'r', hostToken = null, tokens = null, rateLimit: limit = RATE_LIMIT } = options;
    this.config = normalizeConfig(config);
    if (!isValidTimeControl(timeControl)) throw new RangeError('Invalid time control.');
    if (hostColor !== 'r' && hostColor !== 'w') throw new RangeError(`Invalid hostColor: ${hostColor}`);
    if (hostToken !== null && !isToken(hostToken)) throw new RangeError('Invalid hostToken.');
    if (tokens !== null && !(tokens && isToken(tokens.r) && isToken(tokens.w) && tokens.r !== tokens.w)) throw new RangeError('Invalid tokens.');
    const names = options.names || { r: null, w: null };
    for (const c of ['r', 'w']) if (names[c] != null && !checkName(names[c]).ok) throw new RangeError('Invalid name.');
    this.random = options.random || Math.random;
    this.timeControl = timeControl ? { baseMs: timeControl.baseMs, incMs: timeControl.incMs } : null;
    this.hostColor = hostColor;
    this.limit = limit;
    this.timers = { ...TIMERS, ...(options.timers || {}) };
    this.maxSpectators = options.maxSpectators ?? MAX_SPECTATORS;
    this.states = [newGame(this.config)]; // engine state after each move; states[0] is the start
    this.ended = null; // the newest state with a result decided off the board (timeout, resignation)
    this.clock = this.timeControl ? new Clock(this.timeControl, now) : null;
    this.snaps = this.clock ? [this.clock.snapshot(now)] : []; // clock after each move, for take-backs
    this.seats = { r: null, w: null }; // token holding each seat; a seat is kept for good once taken
    if (tokens) this.seats = { r: tokens.r, w: tokens.w };
    else if (hostToken) this.seats[hostColor] = hostToken;
    // each seat's player name; null until the seat's token first joins (then a name is always set)
    this.names = { r: names.r != null ? checkName(names.r).name : null, w: names.w != null ? checkName(names.w).name : null };
    // server time since when each taken seat has had no open connection (null: connected, or seat empty)
    this.awaySince = { r: this.seats.r ? now : null, w: this.seats.w ? now : null };
    this.conns = new Map(); // connId -> { token, role: 'r' | 'w' | 'spectator' }
    this.rates = new Map(); // connId -> rate-limit state
    this.takebackBy = null; // colour with an open take-back request
    this.rematch = null; // { by, at, creating } while a rematch offer is open (creating: accepted, game being made)
    this.next = null; // id of the rematch game, once it exists
    this.id = typeof options.id === 'string' ? options.id : null;
    this.listed = options.listed === true;
    // milestone 6: the empty seat is held for a lobby claimant's token until `until` (ms); other new tokens spectate
    this.reserved = null;
    this.createdAt = now;
    this.endedAt = null; // milestone 7: when the game ended (the retention period counts from here)
    this.turnStartedAt = this.bothSeated ? now : null; // when the player to move got the turn (for the first-move limit)
    this.lastActivity = now;
    this.revision = 0; // grows with every change that must be stored
  }

  /** Plain data to store; GameRoom.fromJSON(data) rebuilds the same room. Contains the seat tokens: keep it private. */
  toJSON() {
    const c = this.clock;
    return {
      v: DATA_VERSION,
      config: { ...this.config },
      timeControl: this.timeControl ? { ...this.timeControl } : null,
      hostColor: this.hostColor,
      moves: this.moves,
      ended: this.ended ? { winner: this.ended.result.winner, reason: this.ended.result.reason } : null,
      clock: c ? { left: { ...c.left }, moved: { ...c.moved }, running: c.running, since: c.since, paused: c.paused, stopped: c.stopped } : null,
      snaps: this.snaps.map((s) => ({ left: { ...s.left }, moved: { ...s.moved }, running: s.running })),
      seats: { ...this.seats },
      names: { ...this.names },
      awaySince: { ...this.awaySince },
      takebackBy: this.takebackBy,
      rematch: this.rematch ? { ...this.rematch } : null,
      next: this.next,
      id: this.id,
      listed: this.listed,
      reserved: this.reserved ? { ...this.reserved } : null,
      createdAt: this.createdAt,
      endedAt: this.endedAt,
      turnStartedAt: this.turnStartedAt,
      lastActivity: this.lastActivity,
    };
  }

  /**
   * Rebuilds a room from toJSON() data: moves are replayed through the engine, clocks are put back exactly.
   * Version 1 data (milestone 3) has no disconnection times, rematch or first-move time; they start empty
   * (call reconcile(now) after restoring the connections). Versions 1 and 2 have no names: the seats start without
   * one (clients show the colour), and a seat gets its name the next time its player joins.
   * @param options  { rateLimit, timers, maxSpectators, random } (not stored)
   * @throws if the data is not a valid stored room
   */
  static fromJSON(data, options = {}) {
    if (!data || ![1, 2, 3, 4, DATA_VERSION].includes(data.v)) throw new RangeError('Unknown stored room version.');
    const { rateLimit: limit, timers, maxSpectators, random } = options;
    const room = new GameRoom({ config: data.config, timeControl: data.timeControl, hostColor: data.hostColor, rateLimit: limit, timers, maxSpectators, random }, data.createdAt);
    for (const m of data.moves) room.states.push(applyMove(room.states[room.states.length - 1], m));
    if (data.ended) room.ended = finish(room.states[room.states.length - 1], data.ended.winner, data.ended.reason);
    if (room.clock) {
      const c = data.clock;
      Object.assign(room.clock, { left: { ...c.left }, moved: { ...c.moved }, running: c.running, since: c.since, paused: c.paused, stopped: c.stopped });
      room.snaps = data.snaps.map((s) => ({ left: { ...s.left }, moved: { ...s.moved }, running: s.running }));
      if (room.snaps.length !== room.states.length) throw new RangeError('Stored clocks do not match the moves.');
    }
    room.seats = { r: data.seats.r, w: data.seats.w };
    const storedName = (n) => (typeof n === 'string' && checkName(n).ok ? n : null);
    room.names = data.v >= 3 && data.names ? { r: storedName(data.names.r), w: storedName(data.names.w) } : { r: null, w: null };
    room.takebackBy = data.takebackBy;
    room.lastActivity = data.lastActivity;
    if (data.v === 1) {
      room.awaySince = { r: null, w: null };
      room.turnStartedAt = room.bothSeated ? data.lastActivity : null;
    } else {
      room.awaySince = { r: data.awaySince.r, w: data.awaySince.w };
      room.rematch = data.rematch ? { ...data.rematch } : null;
      room.next = data.next;
      room.turnStartedAt = data.turnStartedAt;
    }
    if (data.v >= 4) {
      room.id = typeof data.id === 'string' ? data.id : null;
      room.listed = data.listed === true;
      room.reserved = data.reserved ? { token: data.reserved.token, until: data.reserved.until } : null;
    }
    // version 5 stores when the game ended; for an older finished game its last activity is the best guess
    if (data.v >= 5 && Number.isFinite(data.endedAt)) room.endedAt = data.endedAt;
    else room.endedAt = room.result ? data.lastActivity : null;
    return room;
  }

  /**
   * After a reload and restoreConnection(): makes the stored disconnection times agree with the open connections
   * (a socket may have closed while the room was not loaded, e.g. when the server restarted). Changes are stored.
   */
  reconcile(now) {
    for (const color of ['r', 'w']) {
      if (this.seats[color] === null) continue;
      const here = this._seatConnected(color);
      if (here && this.awaySince[color] !== null) {
        this.awaySince[color] = null;
        this.revision++;
      } else if (!here && this.awaySince[color] === null) {
        this.awaySince[color] = now;
        this.revision++;
      }
    }
  }

  /**
   * After a reload: a socket that was joined before is still open. Puts it back without sending anything.
   * A token without a seat comes back as a spectator.
   */
  restoreConnection(connId, token) {
    const role = this.seats.r === token ? 'r' : this.seats.w === token ? 'w' : 'spectator';
    this.conns.set(connId, { token, role });
  }

  /** The token a joined connection used (for the host to remember on the socket), or null. Never send it to anyone. */
  tokenOf(connId) {
    const c = this.conns.get(connId);
    return c ? c.token : null;
  }

  /** True once both seats have been taken (the game can start). */
  get bothSeated() {
    return this.seats.r !== null && this.seats.w !== null;
  }

  /**
   * When the game is deleted (ms), by the periods in src/retention.js: an unfinished game 7 days after its last
   * activity; a finished game 365 days after it ended; an aborted one (no result, fewer than two moves) 24 hours after.
   */
  expiresAt() {
    if (!this.result) return this.lastActivity + RETENTION.unfinishedGameMs;
    const end = this.endedAt ?? this.lastActivity;
    return end + (isAborted(this.result) ? RETENTION.abortedGameMs : RETENTION.finishedGameMs);
  }

  isExpired(now) {
    return now >= this.expiresAt();
  }

  /**
   * When the host must wake the room next (call tick then): the flag fall, an abort or abandonment limit, a rematch
   * offer expiring, or the expiry, whichever comes first.
   */
  wakeAt() {
    const times = [this.expiresAt(), this.deadline(), this._timerDeadline()].filter((t) => t !== null);
    return Math.min(...times);
  }

  /** Number of moves played. */
  get plies() {
    return this.states.length - 1;
  }

  /** True once both players have made a move: from then on the game can no longer be aborted. */
  get started() {
    return this.plies >= 2;
  }

  /** The next time one of the abort / abandonment / rematch-offer limits runs out, or null. */
  _timerDeadline() {
    const T = this.timers;
    if (this.result) return this.rematch ? this.rematch.at + T.rematchOfferMs : null;
    if (!this.bothSeated) return this.createdAt + T.noOpponentMs;
    if (!this.started) return this.turnStartedAt + T.noFirstMoveMs;
    if (!this.clock && this.awaySince.r !== null && this.awaySince.w !== null) {
      return Math.max(this.awaySince.r, this.awaySince.w) + T.abandonAfterMs;
    }
    return null;
  }

  /** A change that must be stored and counts as activity (pushes the expiry back). */
  _touch(now) {
    this.lastActivity = now;
    this.revision++;
  }

  _seatConnected(color) {
    for (const c of this.conns.values()) if (c.role === color) return true;
    return false;
  }

  /** Current engine state. */
  get state() {
    return this.ended || this.states[this.states.length - 1];
  }

  get result() {
    return this.state.result;
  }

  /** Notation of every move played so far. */
  get moves() {
    return this.states.slice(1).map((s) => s.last.notation);
  }

  /**
   * When `color`'s opponent became claimable, i.e. when the player `color` may claim victory (server ms), or null:
   * the game is running and started, and the opponent has had no connection since awaySince.
   */
  claimableAt(color) {
    const opp = other(color);
    if (this.result || !this.started || this.awaySince[opp] === null || this._seatConnected(opp)) return null;
    return this.awaySince[opp] + this.timers.claimAfterMs;
  }

  /** Ids of all joined connections (the receivers of `to: 'all'`). */
  connectionIds() {
    return [...this.conns.keys()];
  }

  /** When the running clock will run out (ms), or null. The adapter should call tick() then (e.g. an alarm). */
  deadline() {
    const c = this.clock;
    if (!c || this.result || !c.running || c.stopped) return null;
    return c.since + c.left[c.running];
  }

  // ----------------------------------------------------------------------------------------------
  // Entry points
  // ----------------------------------------------------------------------------------------------

  /**
   * One message from a connection: the raw text from the socket (or an already parsed object, for tests).
   * Rate limit, size and shape are checked first; the clock is checked before the message is handled,
   * so anything arriving after a flag fall finds the game already lost on time.
   */
  receive(connId, raw, now) {
    const rate = rateLimit(this.rates.get(connId) || null, now, this.limit);
    this.rates.set(connId, rate.state);
    if (!rate.ok) return [error(connId, 'RATE_LIMITED')];
    const parsed = typeof raw === 'string' ? parseClientMessage(raw) : checkClientMessage(raw);
    if (!parsed.ok) return [error(connId, parsed.code, parsed.about)];
    const msg = parsed.msg;
    const out = [];
    this._checkTimers(now, out);
    if (msg.type === 'join') {
      this._join(connId, msg, now, out);
      return out;
    }
    const conn = this.conns.get(connId);
    if (!conn) {
      out.push(error(connId, 'NOT_JOINED', msg.type));
      return out;
    }
    switch (msg.type) {
      case 'move': this._move(connId, conn, msg, now, out); break;
      case 'resign': this._resign(connId, conn, now, out); break;
      case 'takebackRequest': this._takebackRequest(connId, conn, now, out); break;
      case 'takebackAnswer': this._takebackAnswer(connId, conn, msg.accept, now, out); break;
      case 'abort': this._abort(connId, conn, now, out); break;
      case 'claimVictory': this._claimVictory(connId, conn, now, out); break;
      case 'rematchOffer': this._rematchOffer(connId, conn, now, out); break;
      case 'rematchAnswer': this._rematchAnswer(connId, conn, msg.accept, now, out); break;
      case 'sync': out.push({ to: connId, msg: this.snapshot(connId, now) }); break;
      case 'ping': out.push({ to: connId, msg: 'id' in msg ? { type: 'pong', id: msg.id, serverTime: now } : { type: 'pong', serverTime: now } }); break;
      default: out.push(error(connId, 'UNKNOWN_TYPE', msg.type));
    }
    return out;
  }

  /** Same as receive(connId, {type:'join', token}, now), without the rate limit. */
  join(connId, msg, now) {
    const parsed = checkClientMessage({ ...msg, type: 'join' });
    if (!parsed.ok) return [error(connId, parsed.code, 'join')];
    const out = [];
    this._checkTimers(now, out);
    this._join(connId, parsed.msg, now, out);
    return out;
  }

  /**
   * The socket closed. The seat stays with its token, so the player can come back. If it was the seat's last
   * connection, the disconnection time is noted (stored, but not activity) and an open rematch offer is withdrawn.
   */
  leave(connId, now) {
    this.rates.delete(connId);
    const conn = this.conns.get(connId);
    if (!conn) return [];
    this.conns.delete(connId);
    const out = [];
    this._checkTimers(now, out);
    if (conn.role !== 'spectator' && !this._seatConnected(conn.role)) this._seatLeft(conn.role, now, out);
    out.push({ to: 'all', msg: this.presence(now) });
    return out;
  }

  /** Decides everything time-based: flag fall, aborts, abandonment, rematch offers running out. */
  tick(now) {
    const out = [];
    this._checkTimers(now, out);
    return out;
  }

  /** The host created the rematch game `id`: everyone is told where it is. */
  rematchCreated(id, now) {
    if (this.next) return [];
    this.next = id;
    this.rematch = null;
    this._touch(now);
    return [{ to: 'all', msg: { type: 'rematch', id } }];
  }

  /** The host could not create the rematch game: the offer is cancelled and the players are told. */
  rematchFailed(now) {
    if (!this.rematch) return [];
    this.rematch = null;
    this._touch(now);
    const out = [];
    for (const [id, c] of this.conns) if (c.role !== 'spectator') out.push(error(id, 'REMATCH_FAILED', 'rematchAnswer'));
    return out;
  }

  // ----------------------------------------------------------------------------------------------
  // Lobby (milestone 6): what the host reports to the lobby, and what the lobby asks of the room
  // ----------------------------------------------------------------------------------------------

  /**
   * What the lobby needs to know about a listed game: `open` while the second seat is empty and the game has not ended
   * (abort, expiry), `hostConnected` while the creator has an open connection. The host reports every change.
   */
  lobbyStatus() {
    return { open: !this.bothSeated && !this.result, hostConnected: this._seatConnected(this.hostColor) };
  }

  /** False while the empty seat is held for another token (a lobby claim that has not run out). */
  _heldFor(token, now) {
    return !this.reserved || now >= this.reserved.until || this.reserved.token === token;
  }

  /**
   * The lobby gave this game's empty seat to a claimant: hold it for `token` until `until` (ms). Any other new token
   * that joins before then becomes a spectator. A newer hold replaces an older one (the lobby decides who claims).
   * @returns {boolean} false if the game is no longer waiting for an opponent (then the lobby drops it)
   */
  reserveSeat(token, until, now) {
    if (!isToken(token) || !Number.isFinite(until)) return false;
    if (!this.lobbyStatus().open || this.seats.r === token || this.seats.w === token) return false;
    this.reserved = { token, until };
    this.revision++; // stored; not activity
    return true;
  }

  /** The creator cancelled the listing in the lobby: a game still waiting for its opponent is aborted. */
  cancelOpen(now) {
    const out = [];
    this._checkTimers(now, out);
    if (this.lobbyStatus().open) this._end(null, 'aborted', now, out);
    return out;
  }

  /**
   * Milestone 7: what anyone with the link may see of a finished game, for its replay page: the settings, the players'
   * names, the moves and the result, and when it ended. Never tokens, presence or connections. null while the game is
   * running (it is not a replay yet).
   */
  publicRecord() {
    if (!this.result) return null;
    return {
      config: { ...this.config },
      timeControl: this.timeControl ? { ...this.timeControl } : null,
      names: { ...this.names },
      moves: this.moves,
      result: { ...this.result },
      endedAt: this.endedAt,
    };
  }

  // ----------------------------------------------------------------------------------------------
  // Outgoing message bodies
  // ----------------------------------------------------------------------------------------------

  /** Full state for one connection: everything a client needs to rebuild the game by replaying `moves`. */
  snapshot(connId, now) {
    const conn = this.conns.get(connId);
    return {
      type: 'snapshot',
      config: { ...this.config },
      timeControl: this.timeControl ? { ...this.timeControl } : null,
      moves: this.moves,
      clock: this._clockInfo(now),
      result: this.result,
      you: conn ? conn.role : 'spectator',
      seats: this._seatInfo(),
      names: { ...this.names },
      spectators: this._spectatorCount(),
      takeback: this.takebackBy ? { by: this.takebackBy } : null,
      away: { ...this.awaySince },
      rematch: this.rematch ? { by: this.rematch.by } : null,
      next: this.next,
      listed: this.listed,
      endedAt: this.endedAt,
      claimAfterMs: this.timers.claimAfterMs,
      serverTime: now,
    };
  }

  presence(now) {
    return { type: 'presence', seats: this._seatInfo(), names: { ...this.names }, away: { ...this.awaySince }, spectators: this._spectatorCount(), serverTime: now };
  }

  _clockInfo(now) {
    if (!this.clock) return null;
    const c = this.clock;
    return {
      left: { r: c.timeLeft('r', now), w: c.timeLeft('w', now) },
      running: this.result || c.stopped ? null : c.running,
    };
  }

  /** 'empty' (nobody has taken it), 'connected' or 'away' (taken, no open connection) per seat. */
  _seatInfo() {
    const info = {};
    for (const color of ['r', 'w']) {
      if (this.seats[color] === null) info[color] = 'empty';
      else info[color] = this._seatConnected(color) ? 'connected' : 'away';
    }
    return info;
  }

  _spectatorCount() {
    let n = 0;
    for (const c of this.conns.values()) if (c.role === 'spectator') n++;
    return n;
  }

  // ----------------------------------------------------------------------------------------------
  // Handlers
  // ----------------------------------------------------------------------------------------------

  _join(connId, msg, now, out) {
    if (this.conns.has(connId)) {
      out.push(error(connId, 'ALREADY_JOINED', 'join'));
      return;
    }
    const { token } = msg;
    if (!TOKEN_PATTERN.test(token)) {
      out.push(error(connId, 'BAD_TOKEN', 'join'));
      return;
    }
    // milestone 7: a finished game is a replay for everyone who did not play in it. They get it over HTTP
    // (publicRecord), never a seat, a snapshot or anyone's presence. Players still come back for the rematch.
    if (this.result && this.seats.r !== token && this.seats.w !== token) {
      out.push(error(connId, 'GAME_FINISHED', 'join'));
      out.push({ to: connId, close: { ...CLOSE_GAME_FINISHED } });
      return;
    }
    // reconnect: a newer connection with the same token replaces the old one
    for (const [id, c] of this.conns) {
      if (c.token !== token) continue;
      this.conns.delete(id);
      this.rates.delete(id);
      out.push({ to: id, close: { ...CLOSE_REPLACED } });
    }
    let role = 'spectator';
    if (this.seats.r === token) role = 'r';
    else if (this.seats.w === token) role = 'w';
    else if (!this._heldFor(token, now)) {
      // the empty seat is held for a lobby claimant: anyone else watches (until the hold runs out)
    } else {
      for (const color of [this.hostColor, other(this.hostColor)]) {
        if (this.seats[color] === null) {
          this.seats[color] = token;
          role = color;
          this.reserved = null;
          if (this.bothSeated) this.turnStartedAt = now; // the game can start: the first player's time begins
          break;
        }
      }
    }
    if (role === 'spectator' && this._spectatorCount() >= this.maxSpectators) {
      out.push(error(connId, 'ROOM_FULL', 'join'));
      out.push({ to: connId, close: { ...CLOSE_ROOM_FULL } });
      return;
    }
    this.conns.set(connId, { token, role });
    // the seat's name is set once, by its player's first join; later joins (reconnects) do not change it
    let nameRefused = null;
    if (role !== 'spectator' && this.names[role] === null) {
      const checked = checkName(msg.name);
      this.names[role] = checked.ok ? checked.name : guestName(this.random);
      if (!checked.ok && msg.name !== undefined) nameRefused = checked.code;
    }
    if (role !== 'spectator') this.awaySince[role] = null;
    this._touch(now);
    out.push({ to: connId, msg: this.snapshot(connId, now) });
    out.push({ to: 'all', msg: this.presence(now) });
    // the player is in, under a guest name: tell them why their own name was not used
    if (nameRefused) out.push(error(connId, nameRefused, 'join'));
  }

  _move(connId, conn, msg, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'move'));
    const st = this.state;
    if (st.result) return void out.push(error(connId, 'GAME_OVER', 'move'));
    if (!this.bothSeated) return void out.push(error(connId, 'WAITING_FOR_OPPONENT', 'move'));
    if (msg.ply !== this.states.length) {
      // the client saw a different move list (e.g. a take-back crossed its move): refuse and resend the truth
      out.push(error(connId, 'OUT_OF_SYNC', 'move'));
      out.push({ to: connId, msg: this.snapshot(connId, now) });
      return;
    }
    if (st.turn !== conn.role) return void out.push(error(connId, 'NOT_YOUR_TURN', 'move'));
    let next;
    try {
      next = applyMove(st, msg.notation);
    } catch (e) {
      if (e instanceof IllegalMoveError) return void out.push(error(connId, e.code, 'move'));
      throw e;
    }
    this.states.push(next);
    this.takebackBy = null; // a move cancels an open take-back request
    this.turnStartedAt = now;
    if (next.result) this.endedAt = now;
    this._touch(now);
    if (this.clock) {
      this.clock.onMove(conn.role, now);
      if (next.result) this.clock.stop(now);
      this.snaps.push(this.clock.snapshot(now));
    }
    const clock = this._clockInfo(now);
    out.push({ to: 'all', msg: { type: 'move', ply: this.moves.length, notation: next.last.notation, clock, serverTime: now } });
    if (next.result) out.push({ to: 'all', msg: { type: 'result', result: next.result, clock, serverTime: now } });
  }

  _resign(connId, conn, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'resign'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'resign'));
    if (!this.bothSeated) return void out.push(error(connId, 'WAITING_FOR_OPPONENT', 'resign'));
    this._end(other(conn.role), 'resignation', now, out);
  }

  /** Plies a take-back for `color` removes: their own last move, and the opponent's reply if there is one. */
  _takebackPlies(color) {
    const n = this.states.length - 1;
    if (n >= 1 && this.states[n].last.player === color) return 1;
    if (n >= 2 && this.states[n - 1].last.player === color) return 2;
    return 0;
  }

  _takebackRequest(connId, conn, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'takebackRequest'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'takebackRequest'));
    if (this.takebackBy) return void out.push(error(connId, 'TAKEBACK_PENDING', 'takebackRequest'));
    if (this._takebackPlies(conn.role) === 0) return void out.push(error(connId, 'NOTHING_TO_TAKE_BACK', 'takebackRequest'));
    this.takebackBy = conn.role;
    this._touch(now);
    out.push({ to: 'all', msg: { type: 'takebackOffered', by: conn.role } });
  }

  _takebackAnswer(connId, conn, accept, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'takebackAnswer'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'takebackAnswer'));
    const by = this.takebackBy;
    if (!by || by === conn.role) return void out.push(error(connId, 'NO_TAKEBACK_PENDING', 'takebackAnswer'));
    this.takebackBy = null;
    this._touch(now);
    if (!accept) return void out.push({ to: 'all', msg: { type: 'takebackDeclined', by } });
    // as LocalSession.undo in a timed game: drop the moves and put both clocks back as they were before them
    const plies = this._takebackPlies(by);
    this.states.length -= plies;
    this.turnStartedAt = now;
    if (this.clock) {
      this.snaps.length -= plies;
      this.clock.restore(this.snaps[this.snaps.length - 1], now);
    }
    out.push({ to: 'all', msg: { type: 'takeback', by, ply: this.moves.length, clock: this._clockInfo(now), serverTime: now } });
  }

  _abort(connId, conn, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'abort'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'abort'));
    if (this.started) return void out.push(error(connId, 'TOO_LATE_TO_ABORT', 'abort'));
    this._end(null, 'aborted', now, out);
  }

  _claimVictory(connId, conn, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'claimVictory'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'claimVictory'));
    if (!this.started) return void out.push(error(connId, 'GAME_NOT_STARTED', 'claimVictory'));
    const at = this.claimableAt(conn.role);
    if (at === null) return void out.push(error(connId, 'OPPONENT_CONNECTED', 'claimVictory'));
    if (now < at) return void out.push(error(connId, 'CLAIM_TOO_EARLY', 'claimVictory'));
    this._end(conn.role, 'left', now, out);
  }

  /** Why `role` cannot offer or accept a rematch now, or null. */
  _rematchRefusal(role) {
    if (role === 'spectator') return 'NOT_A_PLAYER';
    if (!this.result) return 'GAME_NOT_OVER';
    if (isAborted(this.result)) return 'GAME_ABORTED';
    if (this.next) return 'REMATCH_STARTED';
    return null;
  }

  _rematchOffer(connId, conn, now, out) {
    const refusal = this._rematchRefusal(conn.role);
    if (refusal) return void out.push(error(connId, refusal, 'rematchOffer'));
    const rm = this.rematch;
    if (rm && rm.creating) return void out.push(error(connId, 'REMATCH_PENDING', 'rematchOffer'));
    if (rm && rm.by === conn.role) return void out.push(error(connId, 'REMATCH_PENDING', 'rematchOffer'));
    if (rm) return void this._rematchAccepted(now, out); // both offered: that is an agreement
    if (!this._seatConnected(other(conn.role))) return void out.push(error(connId, 'OPPONENT_AWAY', 'rematchOffer'));
    this.rematch = { by: conn.role, at: now, creating: false };
    this._touch(now);
    out.push({ to: 'all', msg: { type: 'rematchOffered', by: conn.role } });
  }

  _rematchAnswer(connId, conn, accept, now, out) {
    const refusal = this._rematchRefusal(conn.role);
    if (refusal) return void out.push(error(connId, refusal, 'rematchAnswer'));
    const rm = this.rematch;
    if (!rm || rm.by === conn.role) return void out.push(error(connId, 'NO_REMATCH_PENDING', 'rematchAnswer'));
    if (rm.creating) return void out.push(error(connId, 'REMATCH_PENDING', 'rematchAnswer'));
    if (accept) return void this._rematchAccepted(now, out);
    this.rematch = null;
    this._touch(now);
    out.push({ to: 'all', msg: { type: 'rematchDeclined', by: rm.by } });
  }

  /**
   * Same settings, colours swapped: whoever played white now plays red and moves first. Both seats are reserved, and
   * both names carried over.
   */
  _rematchAccepted(now, out) {
    this.rematch.creating = true;
    this._touch(now);
    out.push({
      create: {
        config: { ...this.config },
        timeControl: this.timeControl ? { ...this.timeControl } : null,
        tokens: { r: this.seats.w, w: this.seats.r },
        names: { r: this.names.w, w: this.names.r },
      },
    });
  }

  /** The last connection of a player's seat closed. */
  _seatLeft(color, now, out) {
    this.awaySince[color] = now;
    this.revision++; // stored, but not activity: it does not delay the expiry
    if (this.rematch && !this.rematch.creating) {
      this.rematch = null;
      out.push({ to: 'all', msg: { type: 'rematchExpired', reason: 'left' } });
    }
  }

  _checkTimers(now, out) {
    if (this.clock && !this.result) {
      const flagged = this.clock.flagged(now);
      if (flagged) return void this._end(other(flagged), 'timeout', now, out);
    }
    const due = this._timerDeadline();
    if (due === null || now < due) return;
    if (this.result) {
      // the rematch offer ran out (also one that was accepted but never created, e.g. after a server restart)
      this.rematch = null;
      this._touch(now);
      out.push({ to: 'all', msg: { type: 'rematchExpired', reason: 'time' } });
    } else if (!this.started) {
      this._end(null, 'notStarted', now, out);
    } else {
      this._end(null, 'abandoned', now, out);
    }
  }

  _end(winner, reason, now, out) {
    this.ended = finish(this.state, winner, reason);
    this.endedAt = now;
    this.takebackBy = null;
    this._touch(now);
    if (this.clock) this.clock.stop(now);
    out.push({ to: 'all', msg: { type: 'result', result: this.result, clock: this._clockInfo(now), serverTime: now } });
  }
}
