/**
 * GameRoom: one online game, held by the server. The server is the only judge: it replays every move through the
 * rules engine, runs the clocks and decides flagging. Pure: no Cloudflare or Node imports, no timers, no randomness.
 * The current time (ms) is passed into every call, as with Clock. A host adapter (a Cloudflare Durable Object in
 * milestone 3, or a Node server) owns the sockets: it passes each incoming message to `receive`, calls `leave`
 * when a socket closes, calls `tick` when `deadline()` is reached, and delivers what the methods return.
 *
 * Every method returns an outbox: a list of
 *   { to: connId, msg }        send `msg` (an object; JSON-encode it) to that connection
 *   { to: 'all', msg }         send it to every connection that has joined
 *   { to: connId, close }      close that connection with close = { code, reason }
 * in the order they must be delivered. Messages carry codes and data only (see PROTOCOL.md).
 */
import { newGame, applyMove, finish, normalizeConfig, IllegalMoveError } from '../src/engine.js';
import { Clock } from '../src/clock.js';
import { parseClientMessage, checkClientMessage, rateLimit, isValidTimeControl, TOKEN_PATTERN, RATE_LIMIT, CLOSE_REPLACED } from '../src/protocol.js';

const other = (c) => (c === 'r' ? 'w' : 'r');
const error = (to, code, about = null) => ({ to, msg: { type: 'error', code, about } });

export class GameRoom {
  /**
   * @param options.config       engine config: { size, mode, winPoints, firstPlayer, drawOnThreefold }
   * @param options.timeControl  { baseMs, incMs } or null for an untimed game
   * @param options.hostColor    seat given to the first token that joins ('r' default); the second token gets the other
   * @param options.rateLimit    { max, windowMs } per connection
   * @param now                  creation time, ms
   * @throws {RangeError} on an invalid config or time control
   */
  constructor(options = {}, now = 0) {
    const { config = {}, timeControl = null, hostColor = 'r', rateLimit: limit = RATE_LIMIT } = options;
    this.config = normalizeConfig(config);
    if (!isValidTimeControl(timeControl)) throw new RangeError('Invalid time control.');
    if (hostColor !== 'r' && hostColor !== 'w') throw new RangeError(`Invalid hostColor: ${hostColor}`);
    this.timeControl = timeControl ? { baseMs: timeControl.baseMs, incMs: timeControl.incMs } : null;
    this.hostColor = hostColor;
    this.limit = limit;
    this.states = [newGame(this.config)]; // engine state after each move; states[0] is the start
    this.ended = null; // the newest state with a result decided off the board (timeout, resignation)
    this.clock = this.timeControl ? new Clock(this.timeControl, now) : null;
    this.snaps = this.clock ? [this.clock.snapshot(now)] : []; // clock after each move, for take-backs
    this.seats = { r: null, w: null }; // token holding each seat; a seat is kept for good once taken
    this.conns = new Map(); // connId -> { token, role: 'r' | 'w' | 'spectator' }
    this.rates = new Map(); // connId -> rate-limit state
    this.takebackBy = null; // colour with an open take-back request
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
    this._checkFlag(now, out);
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
      case 'takebackRequest': this._takebackRequest(connId, conn, out); break;
      case 'takebackAnswer': this._takebackAnswer(connId, conn, msg.accept, now, out); break;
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
    this._checkFlag(now, out);
    this._join(connId, parsed.msg, now, out);
    return out;
  }

  /** The socket closed. The seat stays with its token, so the player can come back. */
  leave(connId, now) {
    this.rates.delete(connId);
    if (!this.conns.delete(connId)) return [];
    const out = [];
    this._checkFlag(now, out);
    out.push({ to: 'all', msg: this.presence() });
    return out;
  }

  /** Decides flagging: ends the game on time if the running clock has run out. */
  tick(now) {
    const out = [];
    this._checkFlag(now, out);
    return out;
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
      spectators: this._spectatorCount(),
      takeback: this.takebackBy ? { by: this.takebackBy } : null,
      serverTime: now,
    };
  }

  presence() {
    return { type: 'presence', seats: this._seatInfo(), spectators: this._spectatorCount() };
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
      else info[color] = [...this.conns.values()].some((c) => c.role === color) ? 'connected' : 'away';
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
    else {
      for (const color of [this.hostColor, other(this.hostColor)]) {
        if (this.seats[color] === null) {
          this.seats[color] = token;
          role = color;
          break;
        }
      }
    }
    this.conns.set(connId, { token, role });
    out.push({ to: connId, msg: this.snapshot(connId, now) });
    out.push({ to: 'all', msg: this.presence() });
  }

  _move(connId, conn, msg, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'move'));
    const st = this.state;
    if (st.result) return void out.push(error(connId, 'GAME_OVER', 'move'));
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
    this._end(other(conn.role), 'resignation', now, out);
  }

  /** Plies a take-back for `color` removes: their own last move, and the opponent's reply if there is one. */
  _takebackPlies(color) {
    const n = this.states.length - 1;
    if (n >= 1 && this.states[n].last.player === color) return 1;
    if (n >= 2 && this.states[n - 1].last.player === color) return 2;
    return 0;
  }

  _takebackRequest(connId, conn, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'takebackRequest'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'takebackRequest'));
    if (this.takebackBy) return void out.push(error(connId, 'TAKEBACK_PENDING', 'takebackRequest'));
    if (this._takebackPlies(conn.role) === 0) return void out.push(error(connId, 'NOTHING_TO_TAKE_BACK', 'takebackRequest'));
    this.takebackBy = conn.role;
    out.push({ to: 'all', msg: { type: 'takebackOffered', by: conn.role } });
  }

  _takebackAnswer(connId, conn, accept, now, out) {
    if (conn.role === 'spectator') return void out.push(error(connId, 'NOT_A_PLAYER', 'takebackAnswer'));
    if (this.result) return void out.push(error(connId, 'GAME_OVER', 'takebackAnswer'));
    const by = this.takebackBy;
    if (!by || by === conn.role) return void out.push(error(connId, 'NO_TAKEBACK_PENDING', 'takebackAnswer'));
    this.takebackBy = null;
    if (!accept) return void out.push({ to: 'all', msg: { type: 'takebackDeclined', by } });
    // as LocalSession.undo in a timed game: drop the moves and put both clocks back as they were before them
    const plies = this._takebackPlies(by);
    this.states.length -= plies;
    if (this.clock) {
      this.snaps.length -= plies;
      this.clock.restore(this.snaps[this.snaps.length - 1], now);
    }
    out.push({ to: 'all', msg: { type: 'takeback', by, ply: this.moves.length, clock: this._clockInfo(now), serverTime: now } });
  }

  _checkFlag(now, out) {
    if (!this.clock || this.result) return;
    const flagged = this.clock.flagged(now);
    if (flagged) this._end(other(flagged), 'timeout', now, out);
  }

  _end(winner, reason, now, out) {
    this.ended = finish(this.state, winner, reason);
    this.takebackBy = null;
    if (this.clock) this.clock.stop(now);
    out.push({ to: 'all', msg: { type: 'result', result: this.result, clock: this._clockInfo(now), serverTime: now } });
  }
}
