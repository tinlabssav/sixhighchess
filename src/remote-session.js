import { newGame, applyMove, legalMoves, finish, IllegalMoveError } from './engine.js';

/**
 * Online game session: the same interface as LocalSession (see session.js), driven by the server.
 * No DOM and no WebSocket: messages go out through the injected `send(msgObject)` and come in through
 * `onMessage(msgObject, now)`. The host code (milestone 3) owns the socket and does the JSON encoding.
 *
 * No optimistic moves: submit() checks the move with the engine (so illegal moves are refused at once, with the
 * same codes as LocalSession), sends it, and the board changes only when the server's `move` message arrives.
 * That keeps one source of truth and avoids rolling back a move the server refused (out of turn, too late on
 * the clock, crossed by a take-back). A round trip is short enough for a turn-based game.
 *
 * Differences from LocalSession:
 *   localPlayer    'r' | 'w' for a player, 'spectator' otherwise (never null: this client never controls both)
 *   undo()         asks the opponent for a take-back (takebackRequest); redo is never possible
 *   tick()         always false: only the server decides flagging; a `result` message ends the game
 *   pause/resume   do nothing: online clocks cannot be paused
 *   ready          false until the first snapshot arrived (state is null until then)
 * Extra members: join(token), answerTakeback(accept), takeback ({by} | null), pending, lastError,
 * seats, spectators, sync(), connected / setConnected(bool) (while false nothing can be played or sent).
 */
export class RemoteSession {
  /** @param options { send: (msg) => void, now: () => ms, onEvent: (msg) => void (every server message, before subscribers run) } */
  constructor(options = {}) {
    if (typeof options.send !== 'function') throw new TypeError('RemoteSession needs a send function.');
    this._send = options.send;
    this._now = options.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this._onEvent = options.onEvent || null;
    this.connected = true; // the host adapter sets this to false while the socket is down
    this._subs = new Set();
    this.ready = false;
    this.states = [];
    this.index = 0;
    this._ended = null;
    this.role = 'spectator';
    this.timeControl = null;
    this._clock = null; // { left: {r, w}, running, at: local time the values were received }
    this.takeback = null; // { by } while a take-back request is open
    this.pending = false; // a move was sent and the server has not answered yet
    this.lastError = null; // code of the last error from the server
    this.seats = { r: 'empty', w: 'empty' };
    this.spectators = 0;
  }

  // ---------- connection ----------

  /** Sends `join`. The token is the seat key: keep it (e.g. in localStorage) to come back to the same seat. */
  join(token) {
    this._send({ type: 'join', token });
  }

  /** Asks the server for a fresh snapshot. */
  sync() {
    this._send({ type: 'sync' });
  }

  /** The host adapter reports whether the socket is open. A move waiting for confirmation is dropped when it closes. */
  setConnected(open) {
    this.connected = Boolean(open);
    if (!this.connected) this.pending = false;
    this._emit();
  }

  /** Feeds one message from the server. `now` is the local time it arrived. */
  onMessage(msg, now = this._now()) {
    if (!msg || typeof msg !== 'object') return;
    if (this._onEvent) this._onEvent(msg);
    switch (msg.type) {
      case 'snapshot': return this._onSnapshot(msg, now);
      case 'move': return this._onMove(msg, now);
      case 'result': return this._onResult(msg, now);
      case 'takebackOffered':
        this.takeback = { by: msg.by };
        return this._emit();
      case 'takebackDeclined':
        this.takeback = null;
        return this._emit();
      case 'takeback': return this._onTakeback(msg, now);
      case 'presence':
        this.seats = { ...msg.seats };
        this.spectators = msg.spectators;
        return this._emit();
      case 'error':
        this.lastError = msg.code;
        if (msg.about === 'move') this.pending = false;
        return this._emit();
      default:
        return undefined; // pong and unknown types: nothing to show
    }
  }

  _onSnapshot(msg, now) {
    let s = newGame(msg.config);
    const states = [s];
    for (const m of msg.moves) {
      s = applyMove(s, m);
      states.push(s);
    }
    this.states = states;
    this._ended = msg.result && !s.result ? finish(s, msg.result.winner, msg.result.reason) : null;
    this.index = states.length - 1;
    this.role = msg.you;
    this.timeControl = msg.timeControl;
    this._setClock(msg.clock, now);
    this.takeback = msg.takeback;
    this.seats = { ...msg.seats };
    this.spectators = msg.spectators;
    this.pending = false;
    this.ready = true;
    this._emit();
  }

  _onMove(msg, now) {
    if (!this.ready || msg.ply !== this.states.length) return this.sync(); // missed something: ask for everything
    const follow = this.index === this.states.length - 1;
    this.states.push(applyMove(this.states[this.states.length - 1], msg.notation));
    if (follow) this.index = this.states.length - 1;
    this._setClock(msg.clock, now);
    this.takeback = null;
    this.pending = false;
    this._emit();
  }

  _onResult(msg, now) {
    if (!this.ready) return;
    const live = this.states[this.states.length - 1];
    if (!live.result) this._ended = finish(live, msg.result.winner, msg.result.reason);
    this.index = this.states.length - 1;
    this._setClock(msg.clock, now);
    this.takeback = null;
    this.pending = false;
    this._emit();
  }

  _onTakeback(msg, now) {
    if (!this.ready || msg.ply > this.states.length - 1) return this.sync();
    this.states.length = msg.ply + 1;
    this.index = this.states.length - 1;
    this._ended = null;
    this._setClock(msg.clock, now);
    this.takeback = null;
    this.pending = false;
    this._emit();
  }

  _setClock(info, now) {
    this._clock = info ? { left: { ...info.left }, running: info.running, at: now } : null;
  }

  // ---------- the LocalSession interface ----------

  get state() {
    if (!this.ready) return null;
    return this.index === this.states.length - 1 && this._ended ? this._ended : this.states[this.index];
  }

  get config() {
    return this.ready ? this.states[0].config : null;
  }

  get localPlayer() {
    return this.role;
  }

  get timed() {
    return this.timeControl !== null;
  }

  get viewing() {
    return this.ready && this.index !== this.states.length - 1;
  }

  get moves() {
    return this.states.slice(1).map((s) => s.last);
  }

  /** Clock-like view for the UI: running colour, never paused, stopped when the game is over. */
  get clock() {
    if (!this._clock) return null;
    const over = !!this._live().result;
    return { running: over ? null : this._clock.running, paused: false, stopped: over };
  }

  /** Server time minus what has passed locally since it was received (counted for the running side only). */
  timeLeft(color) {
    if (!this._clock) return null;
    const c = this._clock;
    const used = c.running === color && !this._live().result ? this._now() - c.at : 0;
    return Math.max(0, c.left[color] - used);
  }

  _live() {
    return this._ended || this.states[this.states.length - 1];
  }

  canMove(color) {
    if (!this.ready || !this.connected || this.pending || this.viewing) return false;
    const st = this.state;
    return !st.result && st.turn === color && this.role === color;
  }

  legalMoves() {
    return this.ready ? legalMoves(this.state) : [];
  }

  /** Checks the move locally and sends it; the board changes when the server confirms. */
  submit(move) {
    if (!this.ready) return { ok: false, code: 'NOT_READY', error: 'Not connected to a game yet.' };
    if (!this.connected) return { ok: false, code: 'OFFLINE', error: 'Not connected.' };
    if (this.viewing) return { ok: false, code: 'VIEWING', error: 'Return to the latest position to play.' };
    if (this.role === 'spectator') return { ok: false, code: 'NOT_A_PLAYER', error: 'Spectators cannot move.' };
    if (this.pending) return { ok: false, code: 'PENDING', error: 'Waiting for the server.' };
    const st = this.state;
    if (!st.result && st.turn !== this.role) return { ok: false, code: 'NOT_YOUR_TURN', error: 'It is not your turn.' };
    let next;
    try {
      next = applyMove(st, move);
    } catch (e) {
      if (e instanceof IllegalMoveError) return { ok: false, code: e.code, error: e.message };
      throw e;
    }
    this.pending = true;
    this._send({ type: 'move', notation: next.last.notation, ply: this.states.length });
    this._emit();
    return { ok: true, pending: true };
  }

  get canUndo() {
    if (!this.ready || !this.connected || this.role === 'spectator' || this.takeback || this._live().result) return false;
    return this.moves.some((m) => m.player === this.role);
  }

  get canRedo() {
    return false;
  }

  /** Online "undo" = ask the opponent to take back. Returns true if the request was sent. */
  undo() {
    if (!this.canUndo) return false;
    this._send({ type: 'takebackRequest' });
    return true;
  }

  redo() {
    return false;
  }

  /** Answers the opponent's take-back request. */
  answerTakeback(accept) {
    if (!this.connected || !this.takeback || this.takeback.by === this.role || this.role === 'spectator') return false;
    this._send({ type: 'takebackAnswer', accept: Boolean(accept) });
    return true;
  }

  resign(color) {
    if (!this.ready || !this.connected || color !== this.role || this._live().result) return false;
    this._send({ type: 'resign' });
    return true;
  }

  tick() {
    return false;
  }

  pause() {}

  resume() {}

  goto(i) {
    if (!this.ready) return;
    const j = Math.max(0, Math.min(this.states.length - 1, i));
    if (j === this.index) return;
    this.index = j;
    this._emit();
  }

  subscribe(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  }

  _emit() {
    for (const fn of this._subs) fn(this);
  }
}
