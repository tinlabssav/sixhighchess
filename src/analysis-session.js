import { parseMove } from './engine.js';
import { AnalysisTree } from './analysis-tree.js';

/**
 * AnalysisSession (analysis board, stage 1): a game on the analysis board, with the session interface of
 * LocalSession (see session.js), so the page draws it and takes moves the usual way. Built from a game record
 * (src/game-record.js) whose moves the caller has already replayed through the engine.
 *
 * Moves are entered exactly as in a game; a move continues the current line or makes a variation (AnalysisTree.play).
 * There are no clocks, take-backs or resignations: undo / redo step back and forward along the current line, and
 * goto(i) jumps to the i-th position of the current line (0 = the start). `moves`, `states` and `index` describe the
 * current line, so the history buttons, the arrow keys and "Play on from here" work as on any other screen.
 *
 * Extra members: tree, record (the game as loaded: what Copy game and Download game save; variations are never
 * saved), names, timeControl, source ('replay' | 'imported' | 'online' | 'local' | 'computer' | 'puzzle'),
 * gotoNode(id), promote(), deleteVariation(), backToGameLine(), playLine(notations), noMoves.
 */
export class AnalysisSession {
  /**
   * @param record  a game record (config, names, moves, result, ...)
   * @param o       {at: moves into the game to show first (default: the end), source, hidden: the first `hidden` moves
   *                 are history only (AnalysisTree): a puzzle's position is the root; its game is not kept in `record`}
   */
  constructor(record, { at = null, source = 'imported', hidden = 0 } = {}) {
    this.tree = new AnalysisTree(record.config, record.moves, at, { hidden });
    this.hiddenMoves = record.moves.slice(0, hidden); // for "Play on from here" only: never listed, shown or exported
    this.record = hidden ? { ...record, moves: record.moves.slice(hidden) } : record;
    this.names = { r: (record.names && record.names.r) || null, w: (record.names && record.names.w) || null };
    this.timeControl = record.timeControl || null;
    this.source = source;
    this.readOnly = false;
    this.analysis = true;
    this._subs = new Set();
  }

  get state() {
    return this.tree.state;
  }

  get config() {
    return this.tree.root.state.config;
  }

  /** The game's own last position with its result (for the record; the board itself never ends off the board here). */
  get finalState() {
    const last = this.tree.nodes[this.tree.gameLine[this.tree.gameLine.length - 1]].state;
    return this.record.result && !last.result ? { ...last, result: this.record.result } : last;
  }

  get localPlayer() {
    return null;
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

  timeLeft() {
    return null;
  }

  /** Node ids of the current line. */
  get lineIds() {
    return this.tree.line();
  }

  get states() {
    return this.lineIds.map((id) => this.tree.nodes[id].state);
  }

  get moves() {
    return this.lineIds.slice(1).map((id) => this.tree.nodes[id].state.last);
  }

  get index() {
    return this.tree.depth(this.tree.current);
  }

  set index(i) {
    this.goto(i);
  }

  get viewing() {
    return this.tree.nodes[this.tree.current].children.length > 0;
  }

  get canUndo() {
    return this.tree.current !== 0;
  }

  get canRedo() {
    return this.tree.nodes[this.tree.current].children.length > 0;
  }

  get noMoves() {
    return this.tree.noMoves;
  }

  canMove(color) {
    const st = this.state;
    return !st.result && st.turn === color;
  }

  legalMoves() {
    return this.tree.legalMoves();
  }

  submit(move) {
    const r = this.tree.play(move);
    if (!r.ok) return { ok: false, code: r.code, error: r.code };
    this._emit();
    return { ok: true, created: r.created };
  }

  /**
   * Plays moves given in notation (an engine line, from its first move up to the one clicked) into the tree from the
   * position shown, as one change. Stops at the first move that does not parse or is not legal; returns how many
   * were played.
   */
  playLine(notations) {
    let played = 0;
    for (const text of notations) {
      let r;
      try {
        r = this.tree.play(parseMove(this.tree.state, text));
      } catch (e) {
        break;
      }
      if (!r.ok) break;
      played++;
    }
    if (played) this._emit();
    return played;
  }

  undo() {
    if (!this.tree.back()) return false;
    this._emit();
    return true;
  }

  redo() {
    if (!this.tree.forward()) return false;
    this._emit();
    return true;
  }

  goto(i) {
    const line = this.lineIds;
    const j = Math.max(0, Math.min(line.length - 1, i));
    if (line[j] === this.tree.current) return;
    this.tree.current = line[j];
    this._emit();
  }

  gotoNode(id) {
    if (id === this.tree.current || !this.tree.goto(id)) return false;
    this._emit();
    return true;
  }

  promote() {
    if (!this.tree.promote()) return false;
    this._emit();
    return true;
  }

  deleteVariation() {
    if (!this.tree.deleteFrom()) return false;
    this._emit();
    return true;
  }

  backToGameLine() {
    const before = this.tree.current;
    this.tree.backToGameLine();
    if (before === this.tree.current) return false;
    this._emit();
    return true;
  }

  tick() {
    return false;
  }

  resign() {
    return false;
  }

  pause() {}

  resume() {}

  subscribe(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  }

  _emit() {
    for (const fn of this._subs) fn(this);
  }
}
