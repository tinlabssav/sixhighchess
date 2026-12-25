// Chains of forced defensive moves: the definitions of docs/puzzles/defend-chains.md as code. Data study only (used by
// scripts/defend-chains.mjs and scripts/defend-chains-sample.mjs); nothing in the page or the server imports it.
//
// Words: the DEFENDER is the side to move in a Defend position, the ATTACKER the other side. A chain is
//   Defend position 1, d1, a1, Defend position 2, d2, a2, ... : d = the unique saving move, a = the attacker's reply.
// A step is one Defend position with its saving move: {move, b, c, ...}; b = rule B holds after the move, c = rule C.
import { applyMove, legalMoves, formatMove, positionKey, searchMoveObject } from '../src/engine.js';
import { solverAnalyzeDefend, solverHasKingMove, SolverError } from '../src/solver.js';
import { AnalysisSearch, analysisWinChance } from '../src/analysis-engine.js';
import { MATE_NEAR } from '../src/bot.js';
import { PUZZLE_MAX_N, PUZZLE_MAX_K } from '../src/puzzles.js';
import { defendSearch, defendEstimate, WIN_CAP_DEFEND, DEFEND_EVAL_DEPTH } from './puzzle-defend-rules.mjs';
import { FastSolver } from './defend-chain-solver.mjs';

export const CHAIN_RULES = Object.freeze({
  version: 2,
  /** a reply is a blunder when it gives away more than this much of the attacker's estimated winning chance (0.3 = 30 points) */
  blunderDrop: 0.3,
  /** the strict variant (reported next to it, never used for the main numbers): also more than this many units of the search score */
  strictUnits: 30,
  /** search depth of the replies' estimates, the attacker's move included: the depth of rule C */
  evalDepth: DEFEND_EVAL_DEPTH,
  /** longest chain looked for */
  maxLength: 12,
  /** Defend positions the search tree under one starting position may open before it stops (counted as `cut`) */
  treeNodes: 300,
  /** chains at least this long get the official check (rules A and B) at every position */
  officialFrom: 3,
  /** budget of the proof of rule A under the real rules (src/solver.js), positions */
  proofNodes: 5000000,
});

// ---------------------------------------------------------------------------------------------
// The rules, as plain functions (test/defend-chains.test.js)
// ---------------------------------------------------------------------------------------------

/**
 * The length a line counts for: the most steps from its start such that rule B holds after every saving move so far and
 * rule C holds after the last one. steps: [{b, c}], each already a Defend position (rule A). 0: not even the first.
 */
export function chainCountedLength(steps) {
  let len = 0;
  for (let i = 0; i < steps.length && steps[i].b; i++) if (steps[i].c) len = i + 1;
  return len;
}

/** The same for a forcing chain: only up to the first attacker's reply that makes no King threat. */
export function chainForcingLength(steps) {
  const end = steps.findIndex((s, i) => i > 0 && !s.threat);
  return chainCountedLength(end < 0 ? steps : steps.slice(0, end));
}

/**
 * May the attacker sensibly play this reply? r: {chance, bestChance (the attacker's, after this and after its best
 * reply), losesByForce (a proved King for the defender), over (it ends the game), repeats (a position of the game or the
 * line comes back)}. A drop of exactly the limit is still allowed.
 */
export function chainReplyAllowed(r, { blunderDrop = CHAIN_RULES.blunderDrop, blunderUnits = Infinity } = {}) {
  if (r.over || r.repeats || r.losesByForce) return false;
  if (r.bestChance - r.chance > blunderDrop + 1e-12) return false;
  return !(r.bestScore - r.score > blunderUnits);
}

/** The most testing reply: allowed; then one that keeps a Defend position; then the engine's best; then move order. */
export function chainMostTesting(replies, limits) {
  let best = null;
  for (const r of replies) {
    if (!chainReplyAllowed(r, limits)) continue;
    if (!best || (r.defend && !best.defend) || (Boolean(r.defend) === Boolean(best.defend) && r.score > best.score)) best = r;
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Positions
// ---------------------------------------------------------------------------------------------

const other = (c) => (c === 'r' ? 'w' : 'r');
/** Can the side NOT to move build its King if it were its turn: an immediate King threat. */
export const chainThreat = (state) => solverHasKingMove({ cells: state.cells, config: state.config }, other(state.turn));
const occurredBefore = (state) => (state.seen[positionKey(state)] || 0) > 1;

export class ChainFinder {
  constructor(o = {}) {
    this.rules = { ...CHAIN_RULES, ...o };
    this.fast = new FastSolver();
    this.reset();
  }

  /** Forgets everything kept from position to position (call it between games: the memory then stays small). */
  reset() {
    this.memo = new Map();
    this.stats = { positions: 0, koDiffers: 0, official: 0, officialRefused: 0, trees: 0, cut: 0 };
  }

  /** What is known about a position. The key holds the Ko information; a repetition is handled by `repeats`. */
  entry(state) {
    const k = `${positionKey(state)}/${state.prevKey || ''}`;
    let e = this.memo.get(k);
    if (!e) this.memo.set(k, (e = {}));
    return e;
  }

  /**
   * Rule A: null, or {save, m, moves} when `state` is a Defend position. As for the shipped puzzles, the answer must be
   * the same with and without Ko.
   */
  defend(state) {
    const e = this.entry(state);
    if (e.defend !== undefined) return e.defend;
    this.stats.positions++;
    e.defend = null;
    if (state.result) return null;
    const limits = { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N };
    const f = this.fast.defend(state, limits);
    if (!f) return null;
    const k = this.fast.defend(state, { ...limits, ko: true });
    if (!k || k.code !== f.code || k.m !== f.m) {
      this.stats.koDiffers++;
      return null;
    }
    e.defend = { save: formatMove(state, searchMoveObject({ config: state.config }, f.code)), m: f.m, moves: k.moves };
    return e.defend;
  }

  /** The position after the saving move: {state, chance, c} (rule C), without rule B. */
  after(state) {
    const e = this.entry(state);
    if (e.after) return e.after;
    const s = applyMove(state, this.defend(state).save);
    // rule C, exactly as for the shipped puzzles; estimated only when somebody asks (it takes about 0.1 s)
    let chance;
    let c;
    return (e.after = {
      state: s,
      get chance() {
        return (chance ??= defendEstimate(s).chance);
      },
      get c() {
        return (c ??= this.chance <= WIN_CAP_DEFEND + 1e-12);
      },
      set c(v) {
        c = v;
      },
    });
  }

  /**
   * Rule B, the quick test: no King for the attacker within 5 of its moves, with or without Ko (proved by the fast
   * solver). The study was made with the official rule B of that time (a search to 8 plies without Ko in its table), which
   * could miss a King that depends on Ko; since then rule B is a proof with Ko to 6 moves (puzzle-defend-rules.mjs), so
   * official() below is now stricter than when the study ran.
   */
  holdsQuick(state) {
    const a = this.after(state);
    if (a.quick === undefined) {
      a.king = this.fast.minWin(a.state, 5) || this.fast.minWin(a.state, 5, { ko: true });
      a.quick = a.king === 0;
    }
    return a.quick;
  }

  /** Rule B: the official answer where it is known, else the quick one. */
  holds(state) {
    const a = this.after(state);
    return a.b !== undefined ? a.b : this.holdsQuick(state);
  }

  /**
   * The official check: rule A proved again by src/solver.js under all the rules (Ko and the repetition draw with the
   * game's history), and rule B by defendSearch, exactly as for the shipped puzzles. It takes seconds per position, so
   * study() asks it only for the positions of the chains it reports.
   */
  official(state) {
    const a = this.after(state);
    if (a.b !== undefined) return a.b;
    if (!this.holdsQuick(state)) return (a.b = false);
    this.stats.official++;
    const d = this.defend(state);
    try {
      const p = solverAnalyzeDefend(state, { maxK: PUZZLE_MAX_K, maxWin: PUZZLE_MAX_N, history: 'strict', maxNodes: this.rules.proofNodes });
      a.proved = Boolean(p && p.save === d.save && p.m === d.m);
    } catch (err) {
      if (!(err instanceof SolverError)) throw err;
      a.proved = false;
    }
    const r = defendSearch(a.state);
    a.king = r.king;
    a.unresolved = r.king === 0 && r.unresolved;
    if (!a.proved || a.king || a.unresolved) this.stats.officialRefused++;
    return (a.b = a.proved && r.king === 0 && !r.unresolved);
  }

  /**
   * The attacker's replies after the saving move that keep a Defend position: [] when there is none, and then nothing
   * is evaluated. Otherwise every legal reply with its estimate (this.replies).
   */
  keeping(state) {
    const a = this.after(state);
    if (a.keeping) return a.keeping;
    a.keeping = [];
    if (a.state.result) return a.keeping;
    a.all = legalMoves(a.state).map((m) => {
      const next = applyMove(a.state, m);
      const r = { move: formatMove(a.state, m), state: next, over: Boolean(next.result), repeats: false, defend: false };
      if (r.over) return r;
      r.repeats = occurredBefore(next);
      if (!r.repeats && this.defend(next)) {
        r.defend = true;
        r.threat = chainThreat(next);
        r.repeats = occurredBefore(this.after(next).state);
      }
      return r;
    });
    a.keeping = a.all.filter((r) => r.defend && !r.repeats);
    return a.keeping;
  }

  /** Every reply with the attacker's estimated chance and score after it, and whether the defender then has a King. */
  replies(state) {
    const a = this.after(state);
    this.keeping(state);
    if (a.rated) return a.all;
    a.rated = true;
    const search = new AnalysisSearch(a.state, { lines: Infinity, ttMax: 200000 });
    search.step(() => 0, Infinity, this.rules.evalDepth);
    const before = new Map(search.prevLines.map((l) => [l.notation, l.score]));
    const score = new Map();
    for (const l of search.lines) {
      const p = before.get(l.notation);
      // the mean of the last two depths, as AnalysisSearch.estimateScore takes it; a King is taken as it is
      score.set(l.notation, p === undefined || Math.abs(l.score) > MATE_NEAR || Math.abs(p) > MATE_NEAR ? l.score : (l.score + p) / 2);
    }
    const bestScore = Math.max(...score.values());
    for (const r of a.all) {
      r.score = score.get(r.move);
      r.bestScore = bestScore;
      r.chance = analysisWinChance(r.score);
      r.bestChance = analysisWinChance(bestScore);
      if (!r.over && !r.defend && chainReplyAllowed(r, this.rules)) r.losesByForce = this.fast.minWin(r.state, PUZZLE_MAX_N, { ko: true }) > 0;
    }
    return a.all;
  }

  step(state, reply = null) {
    const d = this.defend(state);
    const a = this.after(state);
    return { state, reply, threat: chainThreat(state), move: d.save, m: d.m, chance: a.chance, b: this.holds(state), c: a.c, king: a.king };
  }

  /** The line in which the attacker always plays the most testing reply. share[i]: [keeping, allowed] after step i. */
  testingLine(state) {
    const steps = [this.step(state)];
    const share = [];
    let s = state;
    while (steps.length < this.rules.maxLength && steps[steps.length - 1].b) {
      if (!this.keeping(s).length) break;
      const all = this.replies(s);
      const allowed = all.filter((r) => chainReplyAllowed(r, this.rules));
      share.push([allowed.filter((r) => r.defend).length, allowed.length]);
      const r = chainMostTesting(all, this.rules);
      if (!r || !r.defend) break;
      s = r.state;
      steps.push({ ...this.step(s, r.move), drop: r.bestChance - r.chance, units: r.bestScore - r.score });
    }
    return { steps, share };
  }

  /**
   * The longest counted chain over every allowed reply (depth first, the better replies first). limits: what counts as
   * a blunder; forcing: only replies that make a King threat. The result's steps end at the counted length.
   */
  longest(state, { limits = this.rules, forcing = false } = {}) {
    let best = [];
    let opened = 0;
    let cut = false;
    const go = (s, steps) => {
      if (++opened > this.rules.treeNodes) {
        cut = true;
        return;
      }
      const last = steps[steps.length - 1];
      if (steps.length > best.length && last.c && this.holds(s)) best = steps;
      if (steps.length >= this.rules.maxLength || !this.keeping(s).length || !this.holds(s)) return;
      const next = this.replies(s).filter((r) => r.defend && (!forcing || r.threat) && chainReplyAllowed(r, limits));
      for (const r of next.sort((x, y) => y.score - x.score)) {
        go(r.state, steps.concat({ state: r.state, reply: r.move, threat: r.threat, move: this.defend(r.state).save, m: this.defend(r.state).m, chance: this.after(r.state).chance, c: this.after(r.state).c, drop: r.bestChance - r.chance, units: r.bestScore - r.score }));
      }
    };
    const d = this.defend(state);
    go(state, [{ state, reply: null, threat: chainThreat(state), move: d.save, m: d.m, chance: this.after(state).chance, c: this.after(state).c }]);
    this.stats.trees++;
    if (cut) this.stats.cut++;
    return { steps: best, cut };
  }

  /**
   * Everything the study records about one starting position, or null if it is not a Defend position. `testing`, `best`,
   * `strict`: counted lengths of the unique-defence chain (most testing replies; best over all allowed replies; best with
   * the strict blunder limit); `testingForcing`, `bestForcing`: the same for forcing chains. why: the rule that refuses
   * the first position (B, C) or null. Chains from officialFrom steps are checked officially at every position; shorter
   * ones only with `control` (the result's `control`: did the official check agree with the quick one). Lines are flat move lists d1 a1 d2 ...
   */
  study(state, { control = false } = {}) {
    const d = this.defend(state);
    if (!d) return null;
    const a = this.after(state);
    const out = { save: d.save, m: d.m, moves: d.moves, threat: chainThreat(state), chance: round(a.chance) };
    const none = { testing: 0, testingForcing: 0, best: 0, bestForcing: 0, strict: 0 };
    const goesOn = this.keeping(state).length > 0;
    // after a failed rule C a chain can still count if it goes on; without a reply that keeps it there is nothing to count
    if (!a.c && !goesOn) return { ...out, why: 'C', ...none };
    if (!this.holds(state)) return { ...out, why: 'B', ...none };
    if (!goesOn) {
      const checked = control ? { control: this.official(state) } : {};
      if (checked.control === false) return { ...out, ...checked, why: a.unresolved ? 'unresolved' : 'B', ...none };
      return { ...out, ...checked, why: null, testing: 1, testingForcing: 1, best: 1, bestForcing: 1, strict: 1 };
    }
    // The chains are found with the quick test, then the official check goes over the lines found; a refusal changes the
    // tree, so they are looked for again until every line that has to be checked is.
    let refused = 0;
    for (;;) {
      const t = this.testingLine(state);
      const b = this.longest(state);
      const f = this.longest(state, { forcing: true });
      const s = this.longest(state, { limits: { ...this.rules, blunderUnits: this.rules.strictUnits } });
      const counted = [t.steps.slice(0, chainCountedLength(t.steps)), b.steps, f.steps, s.steps];
      const todo = counted.filter((x) => control ? x.length : x.length >= this.rules.officialFrom)
        .flat().map((x) => x.state).filter((x) => this.after(x).b === undefined);
      if (todo.length) {
        const bad = todo.find((x) => !this.official(x));
        if (bad) refused++;
        continue;
      }
      return {
        ...out,
        why: b.steps.length ? null : !this.holds(state) ? 'B' : 'C',
        ...(control ? { control: refused === 0 } : {}),
        ...(refused ? { refused } : {}),
        testing: counted[0].length,
        testingForcing: chainForcingLength(t.steps),
        best: b.steps.length,
        bestForcing: f.steps.length,
        strict: s.steps.length,
        keeping: this.keeping(state).length,
        share: t.share,
        ...(b.cut || f.cut || s.cut ? { cut: true } : {}),
        testingSteps: t.steps.map(packStep),
        bestSteps: b.steps.map(packStep),
        ...(f.steps.length > 1 ? { forcingSteps: f.steps.map(packStep) } : {}),
      };
    }
  }
}

const round = (x) => Math.round(x * 1000) / 1000;
const packStep = (s) => ({
  ...(s.reply ? { reply: s.reply, drop: round(s.drop), units: Math.round(s.units) } : {}),
  threat: s.threat,
  move: s.move,
  m: s.m,
  chance: round(s.chance),
  ...(s.b === false ? { b: false, king: s.king } : {}),
  c: s.c,
});

/** The flat move list of packed steps: d1 a1 d2 a2 ... */
export const chainLine = (steps) => steps.flatMap((s) => (s.reply ? [s.reply, s.move] : [s.move]));

