// A fast forced-King search for scanning very many positions (docs/puzzles/defend-chains.md). Used by that study and by
// rule B of the Defend puzzles (scripts/puzzle-defend-rules.mjs); nothing in the page or the server uses it.
//
// The same question as src/solver.js: "does the attacker force a King within n of its moves?", answered by the same
// exhaustive AND-OR search, no evaluation and no unsafe pruning. Only the data structures differ: the board is changed in
// place in typed arrays, positions are recognised by a 64-bit hash in a table of fixed size, and the move that held (or
// won) last time in a position is tried first. test/defend-chains.test.js compares its answers with src/solver.js.
//
// Two kinds of history: without Ko (src/solver.js: 'free') and with Ko (`ko: true`). Ko forbids exactly one move, the one
// that takes the last move back, so it is kept as that one move code, and only when the board allows the move at all. The
// repetition draw is not known here; chains are checked with src/solver.js under all the rules (scripts/defend-chains-lib.mjs).
//
// A position where the side to move has no legal move (src/solver.js: unknown) counts here as "no King"; the proof with
// src/solver.js then decides.
import { reachTargets, KING_HEIGHT } from '../src/engine.js';

const MAX_PLY = 24;
const MOVE_BUF = 1100; // more than 25 placements + 25 towers x 8 directions x 5 disk counts

/** rays[square * 6 + height]: arrays of squares in slide order; the first tower on each can be landed on. */
const RAYS = new Map();
function raysFor(size) {
  let t = RAYS.get(size);
  if (t) return t;
  t = new Array(size * size * 6).fill(null);
  // read from the engine (reachTargets), so the movement rules are written down in one place only
  for (let i = 0; i < size * size; i++) {
    for (let h = 1; h <= 5; h++) {
      const cells = new Array(size * size).fill('');
      cells[i] = 'r'.repeat(h);
      const groups = new Map();
      for (let j = 0; j < size * size; j++) {
        if (j === i) continue;
        cells[j] = 'r';
        if (reachTargets(cells, size, i).includes(j)) {
          const df = (j % size) - (i % size);
          const dr = Math.floor(j / size) - Math.floor(i / size);
          const d = Math.max(Math.abs(df), Math.abs(dr));
          const dir = h === 3 ? `${df},${dr}` : `${Math.sign(df)},${Math.sign(dr)}`;
          if (!groups.has(dir)) groups.set(dir, []);
          groups.get(dir).push([d, j]);
        }
        cells[j] = '';
      }
      t[i * 6 + h] = [...groups.values()].map((g) => Int8Array.from(g.sort((a, b) => a[0] - b[0]).map((x) => x[1])));
    }
  }
  RAYS.set(size, t);
  return t;
}

// hash numbers (fixed seed, so runs are repeatable)
const rnd = (() => {
  let a = 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) | 0;
  };
})();
const Z1 = Int32Array.from({ length: 25 * 64 }, rnd);
const Z2 = Int32Array.from({ length: 25 * 64 }, rnd);
const K1 = Int32Array.from({ length: 25 * 512 }, rnd); // the forbidden (Ko) move
const K2 = Int32Array.from({ length: 25 * 512 }, rnd);
const T1 = rnd();
const T2 = rnd();
const M1 = rnd(); // marks results found with Ko: they are never read by a search without it
const M2 = rnd();
for (let i = 0; i < 25; i++) Z1[i * 64 + 1] = Z2[i * 64 + 1] = 0; // tower code 1: empty

/** The squares a move changes, as a bit mask. */
const touch = (code) => (1 << ((code >> 3) & 63)) | ((code & 7) === 0 ? 0 : 1 << (code >> 9));

export class FastBudget extends Error {
  constructor() {
    super('BUDGET');
    this.name = 'FastBudget';
  }
}

/**
 * Board: tower code per square, 1 = empty, else a leading 1 bit followed by the disks from bottom to top (0 red,
 * 1 white); so the height is 31 - clz32(code) and the top disk is the lowest bit.
 */
export class FastSolver {
  constructor({ maxNodes = Infinity, bits = 16 } = {}) {
    const SIZE = 1 << bits;
    this.mask = SIZE - 1;
    this.k1 = new Int32Array(SIZE);
    this.k2 = new Int32Array(SIZE);
    this.bounds = new Uint16Array(SIZE); // 4 bits each: red lo, red hi, white lo, white hi (hi stored as 15 - hi)
    this.best = new Int16Array(SIZE); // the move that decided the node last time, -1 none
    this.bufs = Array.from({ length: MAX_PLY }, () => new Int16Array(MOVE_BUF));
    this.killers = new Int16Array(64).fill(-1);
    this.t = new Uint8Array(25);
    this.res = new Int32Array(2);
    this.nodes = 0;
    this.maxNodes = maxNodes;
  }

  clear() {
    this.k1.fill(0);
    this.k2.fill(0);
    this.bounds.fill(0);
    this.best.fill(-1);
  }

  /** Loads an engine state; with `ko`, its Ko restriction too. */
  set(state, ko = false) {
    this.size = state.config.size;
    this.n = this.size * this.size;
    this.rays = raysFor(this.size);
    this.h1 = this.h2 = 0;
    for (let i = 0; i < this.n; i++) {
      let c = 1;
      for (const d of state.cells[i]) c = (c << 1) | (d === 'w' ? 1 : 0);
      this.t[i] = c;
      this.h1 ^= Z1[i * 64 + c];
      this.h2 ^= Z2[i * 64 + c];
    }
    this.turn = state.turn === 'w' ? 1 : 0;
    if (this.turn) {
      this.h1 ^= T1;
      this.h2 ^= T2;
    }
    this.res[0] = state.reserve.r;
    this.res[1] = state.reserve.w;
    this.useKo = ko;
    if (ko) {
      this.h1 ^= M1;
      this.h2 ^= M2;
    }
    this.ko = -1;
    if (ko && state.prevKey) {
      const [turn, board] = state.prevKey.split(':');
      if (turn !== state.turn) {
        const before = board.split('|');
        const diff = [];
        for (let i = 0; i < this.n; i++) if (before[i] !== state.cells[i]) diff.push(i);
        if (diff.length === 2) {
          const [from, to] = before[diff[0]].length > state.cells[diff[0]].length ? diff : [diff[1], diff[0]];
          this.setKo(from, to, before[from].length - state.cells[from].length);
        }
      }
    }
  }

  /** After a move of k disks from -> to: the move back, if the board allows it, is forbidden for one turn. */
  setKo(from, to, k) {
    const { t } = this;
    if (t[from] === 1) return; // nothing left there to land on
    const rs = this.rays[to * 6 + 31 - Math.clz32(t[to])];
    for (let a = 0; a < rs.length; a++) {
      const ray = rs[a];
      for (let b = 0; b < ray.length; b++) {
        if (t[ray[b]] === 1) continue;
        if (ray[b] === from) {
          this.ko = (to << 9) | (from << 3) | k;
          this.h1 ^= K1[this.ko];
          this.h2 ^= K2[this.ko];
          return;
        }
        break;
      }
    }
  }

  clearKo() {
    if (this.ko === -1) return;
    this.h1 ^= K1[this.ko];
    this.h2 ^= K2[this.ko];
    this.ko = -1;
  }

  hasKing(colour) {
    const { t, n, rays } = this;
    for (let i = 0; i < n; i++) {
      const c = t[i];
      if (c === 1 || (c & 1) !== colour) continue;
      const h = 31 - Math.clz32(c);
      const rs = rays[i * 6 + h];
      for (let a = 0; a < rs.length; a++) {
        const ray = rs[a];
        for (let b = 0; b < ray.length; b++) {
          const d = t[ray[b]];
          if (d !== 1) {
            if (31 - Math.clz32(d) + h >= KING_HEIGHT) return true;
            break;
          }
        }
      }
    }
    return false;
  }

  /**
   * The squares of one King move that `colour` could make if it were its turn (from, to and the empty squares between), as
   * a bit mask; 0 if it has none. A move of the other side that touches none of them leaves that King move possible.
   */
  threatMask(colour) {
    const { t, n, rays } = this;
    for (let i = 0; i < n; i++) {
      const c = t[i];
      if (c === 1 || (c & 1) !== colour) continue;
      const h = 31 - Math.clz32(c);
      const rs = rays[i * 6 + h];
      for (let a = 0; a < rs.length; a++) {
        const ray = rs[a];
        for (let b = 0; b < ray.length; b++) {
          const d = t[ray[b]];
          if (d === 1) continue;
          if (31 - Math.clz32(d) + h >= KING_HEIGHT) {
            let mask = 1 << i;
            for (let e = 0; e <= b; e++) mask |= 1 << ray[e];
            return mask;
          }
          break;
        }
      }
    }
    return 0;
  }

  /** Move codes as in the engine's search interface (from << 9 | to << 3 | disks; disks 0: a placement). */
  gen(buf) {
    const { t, n, rays, turn } = this;
    let m = 0;
    for (let i = 0; i < n; i++) {
      const c = t[i];
      if (c === 1) continue;
      const h = 31 - Math.clz32(c);
      const rs = rays[i * 6 + h];
      for (let a = 0; a < rs.length; a++) {
        const ray = rs[a];
        for (let b = 0; b < ray.length; b++) {
          const j = ray[b];
          if (t[j] !== 1) {
            const base = (i << 9) | (j << 3);
            for (let k = 1; k <= h; k++) buf[m++] = base | k;
            break;
          }
        }
      }
    }
    if (this.ko !== -1) {
      let j = 0;
      for (let i = 0; i < m; i++) if (buf[i] !== this.ko) buf[j++] = buf[i];
      m = j;
    }
    if (this.res[turn] > 0) for (let i = 0; i < n; i++) if (t[i] === 1) buf[m++] = i << 3;
    return m;
  }

  /** +1: the move builds the mover's King, -1: the other side's, 0: no King. */
  sign(code) {
    const k = code & 7;
    if (k === 0) return 0;
    if (31 - Math.clz32(this.t[(code >> 3) & 63]) + k < KING_HEIGHT) return 0;
    return (this.t[code >> 9] & 1) === this.turn ? 1 : -1;
  }

  put(i, c) {
    const o = this.t[i];
    this.h1 ^= Z1[i * 64 + o] ^ Z1[i * 64 + c];
    this.h2 ^= Z2[i * 64 + o] ^ Z2[i * 64 + c];
    this.t[i] = c;
  }

  /** Plays a move that builds no King. Returns what undo needs. */
  play(code) {
    if (++this.nodes > this.maxNodes) throw new FastBudget();
    const k = code & 7;
    const to = (code >> 3) & 63;
    const { t, turn } = this;
    this.clearKo();
    let saved;
    if (k === 0) {
      saved = 0;
      this.put(to, 2 | turn);
      this.res[turn]--;
    } else {
      const from = code >> 9;
      const a = t[from];
      const b = t[to];
      saved = (a << 8) | b;
      this.put(from, a >> k);
      this.put(to, (b << k) | (a & ((1 << k) - 1)));
      if (this.useKo) this.setKo(from, to, k);
    }
    this.turn = turn ^ 1;
    this.h1 ^= T1;
    this.h2 ^= T2;
    return saved;
  }

  /** Takes a move back; `ko` is the forbidden move from before it. */
  undo(code, saved, ko) {
    this.clearKo();
    this.turn ^= 1;
    this.h1 ^= T1;
    this.h2 ^= T2;
    const to = (code >> 3) & 63;
    if ((code & 7) === 0) {
      this.put(to, 1);
      this.res[this.turn]++;
    } else {
      this.put(code >> 9, saved >> 8);
      this.put(to, saved & 255);
    }
    if (ko !== -1) {
      this.ko = ko;
      this.h1 ^= K1[ko];
      this.h2 ^= K2[ko];
    }
  }

  slot() {
    const i = this.h1 & this.mask;
    return this.k1[i] === this.h1 && this.k2[i] === this.h2 ? i : -1;
  }

  store(attacker, n, win, move) {
    const i = this.h1 & this.mask;
    if (this.k1[i] !== this.h1 || this.k2[i] !== this.h2) {
      this.k1[i] = this.h1;
      this.k2[i] = this.h2;
      this.bounds[i] = 0;
      this.best[i] = -1;
    }
    const sh = attacker * 8;
    let b = this.bounds[i];
    if (win) {
      if (15 - n > ((b >> (sh + 4)) & 15)) b = (b & ~(15 << (sh + 4))) | ((15 - n) << (sh + 4));
    } else if (n > ((b >> sh) & 15)) b = (b & ~(15 << sh)) | (n << sh);
    this.bounds[i] = b;
    if (move !== -1) this.best[i] = move;
  }

  /** The side to move (the attacker) forces a King within n of its moves. */
  aw(n, ply) {
    const a = this.turn;
    if (this.hasKing(a)) return true;
    if (n === 1) return false;
    const s = this.slot();
    let first = -1;
    if (s >= 0) {
      const b = this.bounds[s] >> (a * 8);
      if (((b >> 4) & 15) >= 15 - n) return true;
      if ((b & 15) >= n) return false;
      first = this.best[s];
    }
    const buf = this.bufs[ply];
    const len = this.gen(buf);
    this.front(buf, len, this.killers[n * 2]);
    this.front(buf, len, first);
    for (let i = 0; i < len; i++) {
      const m = buf[i];
      if (this.sign(m) !== 0) continue; // it can only be the other colour's King here: loses
      const was = this.ko;
      const u = this.play(m);
      const r = this.dl(n - 1, ply + 1);
      this.undo(m, u, was);
      if (r) {
        this.killers[n * 2] = m;
        this.store(a, n, true, m);
        return true;
      }
    }
    this.store(a, n, false, -1);
    return false;
  }

  /** Is this move code legal here? (To try a remembered move before all moves are listed.) */
  legal(code) {
    const { t } = this;
    const k = code & 7;
    const to = (code >> 3) & 63;
    if (k === 0) return t[to] === 1 && this.res[this.turn] > 0;
    const from = code >> 9;
    const h = 31 - Math.clz32(t[from]);
    if (h < k || t[to] === 1 || code === this.ko) return false;
    const rs = this.rays[from * 6 + h];
    for (let a = 0; a < rs.length; a++) {
      const ray = rs[a];
      for (let b = 0; b < ray.length; b++) {
        if (t[ray[b]] === 1) continue;
        if (ray[b] === to) return true;
        break;
      }
    }
    return false;
  }

  /** The defender plays m: does it hold for n more attacker moves? */
  holdsWith(m, n, a, ply) {
    if (this.sign(m) !== 0) return false; // builds the attacker's King (its own is handled by the caller)
    const was = this.ko;
    const u = this.play(m);
    const r = n === 1 ? this.hasKing(a) : this.aw(n, ply + 1);
    this.undo(m, u, was);
    return !r;
  }

  /** The side to move (the defender) cannot stop the other side from building a King within n of its moves. */
  dl(n, ply) {
    const d = this.turn;
    const a = d ^ 1;
    if (this.hasKing(d)) return false;
    const last = this.killers[n * 2 + 1];
    // moves that leave a standing King threat alone lose at once, so they are skipped
    const mask = this.threatMask(a) || -1;
    if (n === 1) {
      // the most frequent question by far: answered without the table, and often without listing the moves
      if (last !== -1 && (mask & touch(last)) !== 0 && this.legal(last) && this.holdsWith(last, 1, a, ply)) return false;
      const buf = this.bufs[ply];
      const len = this.gen(buf);
      if (len === 0) return false; // stuck: see the head of the file
      for (let i = 0; i < len; i++) {
        if ((mask & touch(buf[i])) !== 0 && buf[i] !== last && this.holdsWith(buf[i], 1, a, ply)) {
          this.killers[3] = buf[i];
          return false;
        }
      }
      return true;
    }
    const s = this.slot();
    let first = -1;
    if (s >= 0) {
      const b = this.bounds[s] >> (a * 8);
      if (((b >> 4) & 15) >= 15 - n) return true;
      if ((b & 15) >= n) return false;
      first = this.best[s];
    }
    const buf = this.bufs[ply];
    const len = this.gen(buf);
    if (len === 0) return false;
    this.front(buf, len, last);
    this.front(buf, len, first);
    for (let i = 0; i < len; i++) {
      if ((mask & touch(buf[i])) !== 0 && this.holdsWith(buf[i], n, a, ply)) {
        this.killers[n * 2 + 1] = buf[i];
        this.store(a, n, false, buf[i]);
        return false;
      }
    }
    this.store(a, n, true, -1);
    return true;
  }

  front(buf, len, m) {
    if (m === -1) return;
    for (let i = 0; i < len; i++) {
      if (buf[i] === m) {
        for (; i > 0; i--) buf[i] = buf[i - 1];
        buf[0] = m;
        return;
      }
    }
  }

  /**
   * A move (code) with which the side to move at `state` forces a King within n of its moves, or -1. Not for a King move
   * at once. Uses the table of the searches before, so it is quick after a proof that such a move exists.
   */
  winningMove(state, n, { ko = false } = {}) {
    this.set(state, ko);
    const buf = this.bufs[0];
    const len = this.gen(buf);
    this.front(buf, len, this.killers[n * 2]);
    const s = this.slot();
    if (s >= 0) this.front(buf, len, this.best[s]);
    for (let i = 0; i < len; i++) {
      const m = buf[i];
      if (this.sign(m) !== 0) continue;
      const was = this.ko;
      const u = this.play(m);
      const wins = this.dl(n - 1, 1);
      this.undo(m, u, was);
      if (wins) return m;
    }
    return -1;
  }

  /** The fewest moves (1..max) in which the side to move forces a King, or 0 if not within max. */
  minWin(state, max, { ko = false } = {}) {
    this.set(state, ko);
    for (let n = 1; n <= max; n++) if (this.aw(n, 0)) return n;
    return 0;
  }

  /**
   * Rule A: if exactly one move of the side to move avoids a forced King of the opponent within maxK of
   * its moves (and it is not a win of its own within maxWin), returns {code, m, moves}; else null. Stops at the second
   * move that holds.
   */
  defend(state, { maxK = 4, maxWin = 4, ko = false } = {}) {
    if (state.result) return null;
    this.set(state, ko);
    const d = this.turn;
    if (this.hasKing(d)) return null;
    const buf = this.bufs[0];
    const len = this.gen(buf);
    let saver = -1;
    let worst = 0;
    // moves the last searches of this position's neighbours liked first: a second holding move ends the question
    this.front(buf, len, this.killers[3]);
    const s = this.slot();
    if (s >= 0) this.front(buf, len, this.best[s]);
    for (let i = 0; i < len; i++) {
      const m = buf[i];
      if (this.sign(m) !== 0) {
        worst = Math.max(worst, 0.5);
        continue;
      }
      const was = this.ko;
      const u = this.play(m);
      let k = 0;
      for (let n = 1; n <= maxK && !k; n++) if (this.aw(n, 1)) k = n;
      this.undo(m, u, was);
      if (k) worst = Math.max(worst, k);
      else if (saver !== -1) return null;
      else saver = m;
    }
    if (saver === -1 || worst === 0) return null; // every move loses, or the only legal move
    const was = this.ko;
    const u = this.play(saver);
    const wins = maxWin > 1 && this.dl(maxWin - 1, 1);
    this.undo(saver, u, was);
    return wins ? null : { code: saver, m: Math.round(worst * 2), moves: len };
  }
}
