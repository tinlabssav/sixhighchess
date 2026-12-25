// The Expert band (PUZZLES.md, "Expert puzzles"): Defend puzzles of 3 or more saving moves in a row, with the attacker's
// replies scripted. Finding one, and choosing the band from all that were found. Used by scripts/expert-mine.mjs (the
// miner) and scripts/expert-build.mjs (the band); the definitions of a chain and of the most testing reply are those of
// the study (scripts/defend-chains-lib.mjs, docs/puzzles/defend-chains.md).
import { ChainFinder, chainCountedLength, chainMostTesting, chainLine } from './defend-chains-lib.mjs';

/** Fewest saving moves of an Expert puzzle. */
export const EXPERT_MIN = 3;
/** At most this share of the band has exactly EXPERT_MIN saving moves. */
export const EXPERT_SHORT_SHARE = 0.5;
/**
 * Before the full proof of rule A (about 24 ms) a game position gets a quick look (0.5 ms): how many of its moves are not
 * refuted within 2 moves of the opponent? With more than this many it is skipped. In the study's 330 chains of 3 or more
 * 98 % of the starting positions have at most 20. Only starting positions are skipped this way, never a reply in a line.
 */
export const EXPERT_LOOK = { kings: 2, most: 20 };

/** Is it worth proving rule A here? 0 moves left: lost; too many: hardly ever a Defend position. */
export function expertLook(fast, state) {
  if (state.result) return false;
  fast.set(state, false);
  if (fast.hasKing(fast.turn)) return false;
  const buf = fast.bufs[0];
  const len = fast.gen(buf);
  let left = 0;
  for (let i = 0; i < len; i++) {
    if (fast.sign(buf[i]) !== 0) continue;
    const undo = fast.play(buf[i]);
    const loses = fast.aw(EXPERT_LOOK.kings, 1);
    fast.undo(buf[i], undo, -1);
    if (!loses && ++left > EXPERT_LOOK.most) return false;
  }
  return left > 0;
}

/**
 * The unique-defence chain from `state` against the most testing replies, by today's rules, or null if it is shorter than
 * EXPERT_MIN: {steps: [{move, reply, m, chance, threat, drop}], raw}. Every position is a Defend position (rule A, with and without Ko, proved
 * again by src/solver.js under all the rules), rule B (the Ko-aware proof) holds after every saving move and rule C after
 * the last. The same line as ChainFinder.testingLine gives; only the order of the work differs (cheap questions first).
 */
export function expertChain(finder, state) {
  if (!finder.defend(state)) return null;
  const steps = [];
  let s = state;
  let reply = null;
  while (steps.length < finder.rules.maxLength) {
    const d = finder.defend(s);
    const r = reply;
    steps.push({ state: s, move: d.save, m: d.m, reply: r ? r.move : null, threat: r ? r.threat : null, drop: r ? r.bestChance - r.chance : 0 });
    // cheap questions first: does any reply keep the chain, then the quick test of rule B (no King within 5), then the estimates
    if (!finder.keeping(s).length || !finder.holdsQuick(s)) break;
    reply = chainMostTesting(finder.replies(s), finder.rules);
    if (!reply || !reply.defend) break;
    s = reply.state;
  }
  if (steps.length < EXPERT_MIN) return null;
  // the official proof takes seconds: only for a line that can still count, step by step up to the first refusal
  for (const x of steps) Object.assign(x, { b: finder.holdsQuick(x.state), chance: finder.after(x.state).chance, c: finder.after(x.state).c });
  for (const x of steps) {
    if (chainCountedLength(steps) < EXPERT_MIN) return null;
    if (x.b) x.b = finder.official(x.state);
  }
  const n = chainCountedLength(steps);
  return n < EXPERT_MIN ? null : { steps: steps.slice(0, n), raw: steps.length };
}

/** A found chain as the miner writes it. */
export function expertRecord({ steps }) {
  const round = (x) => Math.round(x * 1000) / 1000;
  return {
    length: steps.length,
    line: chainLine(steps),
    mSteps: steps.map((x) => x.m),
    chances: steps.map((x) => round(x.chance)),
    threats: steps.slice(1).map((x) => x.threat),
    drops: steps.slice(1).map((x) => round(x.drop)),
  };
}

/** The best chain of each game: the longest, then the one that starts earliest. records: [{source, length, ...}] */
export function expertPerGame(records) {
  const ply = (r) => Number(r.source.split('@')[1]);
  const best = new Map();
  for (const r of records) {
    const g = r.source.split('@')[0];
    const b = best.get(g);
    if (!b || r.length > b.length || (r.length === b.length && ply(r) < ply(b))) best.set(g, r);
  }
  return [...best.values()];
}

/** How large the band can be with `short` chains of EXPERT_MIN and `long` longer ones (all the longer ones are kept). */
export const expertBandSize = (short, long) => long + Math.min(short, Math.floor((long * EXPERT_SHORT_SHARE) / (1 - EXPERT_SHORT_SHARE)));

export const newExpertFinder = () => new ChainFinder();
