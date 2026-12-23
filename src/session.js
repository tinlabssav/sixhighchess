import { newGame, applyMove, legalMoves, finish, IllegalMoveError } from './engine.js';
import { Clock } from './clock.js';

/**
 * Local (hot-seat) game session: both colours are played from the same screen.
 *
 * This is the interface the UI talks to. A future RemoteSession (online play) will expose the same members,
 * so the UI does not change:
 *   state            current engine state (immutable)
 *   config           game configuration
 *   localPlayer      null = this client controls both colours, otherwise 'r' or 'w'
 *   moves            [{player, notation, move, king}] for every move played so far (up to the newest one)
 *   index            which position is shown (0 = start, moves.length = newest)
 *   canMove(color)   may this client move `color` right now?
 *   legalMoves()     legal moves in the shown position
 *   submit(move)     -> {ok:true} | {ok:false, code, error}; move = object or notation string
 *   undo/redo/goto   history navigation (local sessions only). In a timed game "undo" is a real take-back that
 *                    restores both clocks, and moves can only be played from the newest position.
 *   clock, timed     the Clock (or null) and whether the game is timed
 *   timeLeft(color)  milliseconds left, or null in an untimed game
 *   tick()           ends the game if a clock has run out; returns true when it did
 *   resign(color)    `color` gives up
 *   pause/resume     freeze the clocks (while a dialog is open)
 *   subscribe(fn)    fn(session) is called after every change; returns an unsubscribe function
 */
export class LocalSession {
  /**
   * @param config   engine config
   * @param options  { clock: {baseMs, incMs} | null, now: () => ms,
   *                   before: notations of moves that are history only ("Play on from here" from a puzzle's position):
   *                           states[0] is the position after them, with their Ko and repetition history in its engine
   *                           state; they are never listed, stepped to or exported,
   *                   moves:  notations of moves already on the board when the game starts, listed as usual }
   */
  constructor(config = {}, options = {}) {
    this.before = (options.before || []).slice();
    this.states = [this.before.reduce((s, m) => applyMove(s, m), newGame(config))];
    for (const m of options.moves || []) this.states.push(applyMove(this.states[this.states.length - 1], m));
    this.index = this.states.length - 1;
    this.base = this.index; // moves already there at the start: none of them is this game's own
    this._subs = new Set();
    this._now = options.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.clock = options.clock ? new Clock(options.clock, this._now()) : null;
    this._snaps = this.clock ? this.states.map(() => this.clock.snapshot(this._now())) : [];
    this._ended = null; // state with an externally decided result (timeout, resignation) for the newest position
  }

  get timed() {
    return this.clock !== null;
  }

  /** {baseMs, incMs} of a timed game, or null (milestone 7: for the exported record). */
  get timeControl() {
    return this.clock ? { baseMs: this.clock.config.baseMs, incMs: this.clock.config.incMs } : null;
  }

  /** The newest position with the game's result, whichever position is shown (milestone 7: for export). */
  get finalState() {
    return this._ended || this.states[this.states.length - 1];
  }

  get state() {
    return this.index === this.states.length - 1 && this._ended ? this._ended : this.states[this.index];
  }

  /** True while an earlier position is shown. */
  get viewing() {
    return this.index !== this.states.length - 1;
  }

  timeLeft(color) {
    return this.clock ? this.clock.timeLeft(color, this._now()) : null;
  }

  pause() {
    if (this.clock) this.clock.pause(this._now());
  }

  resume() {
    if (this.clock) this.clock.resume(this._now());
  }

  _end(winner, reason) {
    const live = this._ended || this.states[this.states.length - 1];
    this._ended = finish(live, winner, reason);
    this.index = this.states.length - 1;
    if (this.clock) this.clock.stop(this._now());
    this._emit();
  }

  tick() {
    if (!this.clock || this._ended || this.states[this.states.length - 1].result) return false;
    const flagged = this.clock.flagged(this._now());
    if (!flagged) return false;
    this._end(flagged === 'r' ? 'w' : 'r', 'timeout');
    return true;
  }

  resign(color) {
    const live = this._ended || this.states[this.states.length - 1];
    if (live.result) return false;
    this._end(color === 'r' ? 'w' : 'r', 'resignation');
    return true;
  }

  get config() {
    return this.state.config;
  }

  get localPlayer() {
    return null;
  }

  get moves() {
    return this.states.slice(1).map((s) => s.last);
  }

  get canUndo() {
    if (this._ended) return true;
    return this.timed ? this.states.length > 1 : this.index > 0;
  }

  get canRedo() {
    return !this.timed && this.index < this.states.length - 1;
  }

  canMove(color) {
    const st = this.state;
    if (this.timed && this.viewing) return false;
    return !st.result && st.turn === color && (this.localPlayer === null || this.localPlayer === color);
  }

  legalMoves() {
    return legalMoves(this.state);
  }

  submit(move) {
    if (this.timed && this.viewing) return { ok: false, code: 'VIEWING', error: 'Return to the latest position to play.' };
    if (this.tick()) return { ok: false, code: 'GAME_OVER', error: 'The game is over.' };
    try {
      const mover = this.state.turn;
      const next = applyMove(this.state, move);
      this.states = this.states.slice(0, this.index + 1);
      this.states.push(next);
      this._ended = null;
      this.index++;
      if (this.clock) {
        const now = this._now();
        this.clock.onMove(mover, now);
        if (next.result) this.clock.stop(now);
        this._snaps.length = this.states.length - 1;
        this._snaps.push(this.clock.snapshot(now));
      }
      this._emit();
      return { ok: true };
    } catch (e) {
      if (e instanceof IllegalMoveError) return { ok: false, code: e.code, error: e.message };
      throw e;
    }
  }

  undo() {
    if (!this.canUndo) return false;
    if (this._ended) {
      // the game was ended from outside the board (timeout, resignation): take that back, keep the moves
      this._ended = null;
      this.index = this.states.length - 1;
      if (this.clock) {
        const now = this._now();
        this.clock.restore(this._snaps[this._snaps.length - 1], now);
        if (this.states[this.index].result) this.clock.stop(now);
      }
      this._emit();
      return true;
    }
    if (this.timed) {
      // take-back: drop the newest move and put both clocks back as they were before it
      this.states.pop();
      this._snaps.pop();
      this._ended = null;
      this.index = this.states.length - 1;
      this.clock.restore(this._snaps[this._snaps.length - 1], this._now());
      if (this.states[this.index].result) this.clock.stop(this._now());
      this._emit();
      return true;
    }
    this._ended = null;
    this.index--;
    this._emit();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.index++;
    this._emit();
    return true;
  }

  goto(i) {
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
