import { gameRecordReplay } from './game-record.js';

/**
 * ReplaySession (milestone 7): a finished online game, or an imported one, shown read-only. The same interface as
 * LocalSession (see session.js), so the page draws it the same way, but nothing can be played: canMove is always
 * false, submit is refused, there are no clocks (timed is false) and undo/redo only step through the moves.
 * Built from a record alone (src/game-record.js): the moves are replayed through the engine, and a record whose moves
 * do not lead to its result is refused (the constructor throws the record error).
 *
 * Extra members: record, names ({r, w}: a name or null; show the colour then), timeControl (as played), readOnly.
 */
export class ReplaySession {
  constructor(record) {
    const { states, final } = gameRecordReplay(record);
    this.record = record;
    this.states = states;
    this._ended = final === states[states.length - 1] ? null : final;
    this.index = states.length - 1;
    this.names = { r: record.names.r, w: record.names.w };
    this.timeControl = record.timeControl;
    this.readOnly = true;
    this._subs = new Set();
  }

  get state() {
    return this.index === this.states.length - 1 && this._ended ? this._ended : this.states[this.index];
  }

  /** The last position with the game's result (whatever position is shown). */
  get finalState() {
    return this._ended || this.states[this.states.length - 1];
  }

  get config() {
    return this.states[0].config;
  }

  /** Nobody plays a replay. */
  get localPlayer() {
    return 'viewer';
  }

  get ready() {
    return true;
  }

  get timed() {
    return false;
  }

  get clock() {
    return null;
  }

  get viewing() {
    return this.index !== this.states.length - 1;
  }

  get moves() {
    return this.states.slice(1).map((s) => s.last);
  }

  get canUndo() {
    return false;
  }

  get canRedo() {
    return false;
  }

  timeLeft() {
    return null;
  }

  canMove() {
    return false;
  }

  /** Read-only: no highlighted moves. */
  legalMoves() {
    return [];
  }

  submit() {
    return { ok: false, code: 'REPLAY', error: 'This is a replay.' };
  }

  undo() {
    return false;
  }

  redo() {
    return false;
  }

  tick() {
    return false;
  }

  resign() {
    return false;
  }

  pause() {}

  resume() {}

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
