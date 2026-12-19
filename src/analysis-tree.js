import { newGame, applyMove, legalMoves, positionKey } from './engine.js';

/**
 * Analysis board (stage 1): the variation tree, pure (no DOM, no timers). The page shares one script scope, so every
 * top-level name here starts with `analysis` / `Analysis` / `ANALYSIS_`.
 *
 * A tree holds the main line of a game plus any number of variations. Node 0 is the start of the game (the empty
 * board). Every other node is the position after one move, with its engine state (rules, Ko and repetition all come
 * from the engine: applyMove). A node's children are its continuations; the first child is the main continuation, so
 * the main line is "always the first child" from the root. The game line (`gameLine`) is the list of nodes of the game
 * as it was loaded; it never changes, even when a variation is promoted, and its nodes cannot be deleted.
 *
 * `current` is the node shown. The "current line" is the path from the root to `current`, continued by first children
 * to the end: the history buttons and the left and right arrow keys step along it.
 */
export class AnalysisTree {
  /**
   * @param {object} config  engine config of the game
   * @param {string[]} moves  the game's moves (notation), played from the start; they must be legal (an imported or
   *                          recorded game has already been replayed through the engine)
   * @param {number} [at]     the node shown first: this many moves into the game (default: the end)
   * @param {object} [o]      {hidden: the first `hidden` moves are history only (a puzzle's game before its position):
   *                          the root is the position after them, with their Ko and repetition history in its engine
   *                          state, and they are never listed, stepped to or exported}
   */
  constructor(config, moves = [], at = null, { hidden = 0 } = {}) {
    let start = newGame(config);
    for (const m of moves.slice(0, hidden)) start = applyMove(start, m);
    this.nodes = [{ id: 0, parent: -1, children: [], state: start }];
    this.gameLine = [0];
    this.hidden = hidden;
    let id = 0;
    for (const m of moves.slice(hidden)) {
      const state = applyMove(this.nodes[id].state, m);
      const node = { id: this.nodes.length, parent: id, children: [], state };
      this.nodes.push(node);
      this.nodes[id].children.push(node.id);
      id = node.id;
      this.gameLine.push(id);
    }
    this.current = at === null ? id : this.gameLine[Math.max(0, Math.min(this.gameLine.length - 1, at))];
    this.version = 0; // grows with every change of the tree's shape (the page redraws the move list then)
  }

  node(id) {
    const n = this.nodes[id];
    return n && !n.deleted ? n : null;
  }

  get state() {
    return this.nodes[this.current].state;
  }

  get root() {
    return this.nodes[0];
  }

  /** Depth of a node: the number of moves from the start. */
  depth(id) {
    return this.nodes[id].state.plies - this.nodes[0].state.plies;
  }

  /** The path from the root to `id` (both included). */
  path(id = this.current) {
    const out = [];
    for (let n = id; n >= 0; n = this.nodes[n].parent) out.push(n);
    return out.reverse();
  }

  /** The current line: the path to `current`, continued by main continuations to the end. */
  line(id = this.current) {
    const out = this.path(id);
    let n = this.nodes[id];
    while (n.children.length) {
      n = this.nodes[n.children[0]];
      out.push(n.id);
    }
    return out;
  }

  /** The main line: first children from the root. */
  mainLine() {
    return this.line(0);
  }

  isOnMainLine(id) {
    for (let n = id; this.nodes[n].parent >= 0; n = this.nodes[n].parent) {
      if (this.nodes[this.nodes[n].parent].children[0] !== n) return false;
    }
    return true;
  }

  isOnGameLine(id) {
    return this.gameLine.includes(id);
  }

  /** The deepest node of the game line on the path to `id` (where a variation left the game). */
  gameLineAncestor(id = this.current) {
    let n = id;
    while (!this.isOnGameLine(n)) n = this.nodes[n].parent;
    return n;
  }

  /** The legal moves where `current` is shown (an empty list for a finished position or one with no legal move). */
  legalMoves() {
    return legalMoves(this.state);
  }

  /** The side to move has no legal move although the game is not over (a rules question pending; never crash). */
  get noMoves() {
    return !this.state.result && legalMoves(this.state).length === 0;
  }

  /**
   * Plays a move where `current` is shown: an existing continuation with the same move is followed, otherwise a new
   * child is made (the main continuation if there is none yet, else a variation). Returns {ok: true, id, created}, or
   * {ok: false, code} for a move the engine refuses (IllegalMoveError code).
   */
  play(move) {
    const parent = this.nodes[this.current];
    let state;
    try {
      state = applyMove(parent.state, move);
    } catch (e) {
      if (e && e.code) return { ok: false, code: e.code };
      throw e;
    }
    const notation = state.last.notation;
    for (const c of parent.children) {
      if (this.nodes[c].state.last.notation === notation) {
        this.current = c;
        return { ok: true, id: c, created: false };
      }
    }
    const node = { id: this.nodes.length, parent: parent.id, children: [], state };
    this.nodes.push(node);
    parent.children.push(node.id);
    this.current = node.id;
    this.version++;
    return { ok: true, id: node.id, created: true };
  }

  /** Shows node `id`. False if there is no such node. */
  goto(id) {
    if (!this.node(id)) return false;
    this.current = id;
    return true;
  }

  back() {
    const p = this.nodes[this.current].parent;
    if (p < 0) return false;
    this.current = p;
    return true;
  }

  forward() {
    const c = this.nodes[this.current].children[0];
    if (c === undefined) return false;
    this.current = c;
    return true;
  }

  toStart() {
    this.current = 0;
  }

  toEnd() {
    const l = this.line();
    this.current = l[l.length - 1];
  }

  /** Back to the game line: the node where the shown variation left it (the shown node if it is on the game line). */
  backToGameLine() {
    this.current = this.gameLineAncestor();
  }

  /**
   * Makes the line through `id` the main line: at every node on its path the child leading to it becomes the first.
   * False when it already is the main line.
   */
  promote(id = this.current) {
    if (!this.node(id) || this.isOnMainLine(id)) return false;
    for (let n = id; this.nodes[n].parent >= 0; n = this.nodes[n].parent) {
      const kids = this.nodes[this.nodes[n].parent].children;
      const i = kids.indexOf(n);
      if (i > 0) {
        kids.splice(i, 1);
        kids.unshift(n);
      }
    }
    this.version++;
    return true;
  }

  /** The node from which `deleteFrom(id)` would cut: refused for the root and for any node of the game line. */
  canDelete(id = this.current) {
    return id > 0 && Boolean(this.node(id)) && !this.isOnGameLine(id);
  }

  /** Deletes `id` and everything after it. If the shown node goes, its parent is shown. */
  deleteFrom(id = this.current) {
    if (!this.canDelete(id)) return false;
    const parent = this.nodes[this.nodes[id].parent];
    parent.children.splice(parent.children.indexOf(id), 1);
    const gone = new Set();
    const stack = [id];
    while (stack.length) {
      const n = stack.pop();
      gone.add(n);
      this.nodes[n].deleted = true;
      stack.push(...this.nodes[n].children);
    }
    if (gone.has(this.current)) this.current = parent.id;
    this.version++;
    return true;
  }

  /** Number of nodes outside the game line (the variations the person made). */
  get variationCount() {
    let n = 0;
    for (const node of this.nodes) if (!node.deleted && !this.isOnGameLine(node.id)) n++;
    return n;
  }

  /**
   * The move list as rows for the page: the main line, with each variation in its own nested group right after the
   * move it is an alternative to. Returns a list of items: {type: 'move', id, depth, notation, player, main},
   * {type: 'open'} and {type: 'close'} around a variation. Readable as "1. +c3 +b2 2. c3-b2 ( 2. +a1 b2-a1 ) ...".
   */
  listItems() {
    const out = [];
    const walk = (startId) => {
      // startId: the first node of a line; follow main continuations, inserting siblings as variations
      let id = startId;
      while (id !== undefined) {
        const node = this.nodes[id];
        out.push(this.item(id));
        const parent = this.nodes[node.parent];
        if (parent.children[0] === id) {
          for (const alt of parent.children.slice(1)) {
            out.push({ type: 'open' });
            walk(alt);
            out.push({ type: 'close' });
          }
        }
        id = node.children[0];
      }
    };
    const first = this.nodes[0].children[0];
    if (first !== undefined) walk(first);
    // variations at the very first move (siblings of the first main move) are handled inside walk
    return out;
  }

  item(id) {
    const n = this.nodes[id];
    return { type: 'move', id, depth: this.depth(id), ply: n.state.plies, notation: n.state.last.notation, player: n.state.last.player, main: this.isOnMainLine(id), game: this.isOnGameLine(id) };
  }

  /** The moves (notation) from the root to `id` (without hidden history). */
  movesTo(id = this.current) {
    return this.path(id).slice(1).map((n) => this.nodes[n].state.last.notation);
  }
}

/**
 * A key for a position as the engine sees it: board, side to move, Ko (the position before the last move) and the
 * repetition history (a hash of the positions seen so far). Two nodes with equal keys get the same analysis, so
 * results are cached by it.
 */
export function analysisPositionKey(state) {
  let h1 = 0x9e3779b9;
  let h2 = 0x85ebca6b;
  const seen = state.seen || {};
  const text = Object.keys(seen).sort().map((k) => `${k}=${seen[k]}`).join(';');
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const hist = (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
  return `${positionKey(state)}|${state.prevKey || ''}|${hist}|${state.reserve.r},${state.reserve.w}|${state.score.r},${state.score.w}`;
}

/**
 * Fair-play guard (integrity rules, ANALYSIS.md): may the analysis board, and with it the engine, be opened now?
 * context: {kind, over, phase}
 *   kind  'online' (a game at /g/<id>, as player or spectator) | 'replay' (a finished game's replay) | 'imported'
 *         (Load game) | 'local' (hot-seat) | 'computer' | 'puzzle' | 'home' | 'analysis' (already open)
 *   over  the game has a result (online, local, computer)
 *   phase the puzzle's phase (PuzzleSession.phase): only 'solved' or 'shown' (Show solution) allow it
 * Not a security boundary (another tab can always be opened), only a guard that keeps the buttons away from games
 * and puzzles in progress.
 */
export function analysisAllowed({ kind, over = false, phase = null } = {}) {
  switch (kind) {
    case 'replay':
    case 'imported':
    case 'analysis':
      return true;
    case 'online':
    case 'local':
    case 'computer':
      return Boolean(over);
    case 'puzzle':
      return phase === 'solved' || phase === 'shown';
    default:
      return false;
  }
}
