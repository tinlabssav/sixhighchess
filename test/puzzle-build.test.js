// The puzzle build's filters (scripts/puzzles-build.mjs, PUZZLES.md "How puzzles are shipped"): pure parts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { puzzlePattern, filterCandidates, chooseBand } from '../scripts/puzzles-build.mjs';

const { puzzles } = JSON.parse(fs.readFileSync(new URL('../puzzles/classic.json', import.meta.url), 'utf8'));
const byId = new Map(puzzles.map((p) => [p.id, p]));

test('solution pattern: type, length and the shape of each of the solver\'s moves', () => {
  assert.equal(puzzlePattern(byId.get('226e1c6e47')), 'w3:41s2,22o5,44o6');
  assert.equal(puzzlePattern(byId.get('0b595e8813')), 'w2:21s4,22o6');
  assert.equal(puzzlePattern(byId.get('07f1a35559')), 'd2:52s3|o5s4');
});

/** A shipped puzzle as a mined candidate. */
const asCandidate = (p, extra = {}) => ({ ...p, steps: p.type === 'win' ? Array(p.n).fill(1) : undefined, legal: 10, mistake: true, ...extra });

test('filters: wins in one, a last step with two King moves, the same position up to symmetry or colours, per game', () => {
  const win2 = byId.get('0b595e8813');
  const win1 = puzzles.find((p) => p.type === 'win' && p.n === 1);
  const def = byId.get('07f1a35559');
  // the colour-swapped game: the same moves from a game White starts (another id, the same puzzle)
  const swapped = asCandidate(win2, { config: { ...win2.config, firstPlayer: 'w' }, side: win2.side === 'r' ? 'w' : 'r', source: 'x/1@' + win2.source.split('@')[1] });
  const all = [
    asCandidate(win2),
    swapped,
    asCandidate(win1, { source: 'y/1@' + win1.source.split('@')[1] }),
    asCandidate(def, { source: 'z/1@' + def.source.split('@')[1] }),
    { ...asCandidate(def, { source: 'z/2@' + def.source.split('@')[1] }), type: 'win', n: 2, steps: [1, 2] },
  ];
  const { candidates, drop } = filterCandidates(all.map((c) => ({ ...c })), { kept: [] });
  assert.deepEqual(candidates.map((c) => c.id).sort(), [win2.id, def.id].sort());
  assert.equal(drop.trivial, 1);
  assert.equal(drop.duplicate, 1, 'the colour-swapped game is a duplicate');
  assert.equal(drop.sameId, 1);
  // against the kept puzzles: a shipped id is never a new candidate, nor its colour-swapped image
  const r = filterCandidates([asCandidate(win2), { ...swapped }], { kept: [win2] });
  assert.equal(r.candidates.length, 0);
  assert.equal(r.drop.shipped, 1);
  assert.equal(r.drop.duplicate, 1);
});

test('choice: at most N per pattern and per game, kept puzzles counted, half of each type', () => {
  const mk = (i, type, pattern, game) => ({ id: `c${String(i).padStart(3, '0')}`, type, n: 2, m: 4, side: i % 2 ? 'r' : 'w', moves: 'a b c', _pattern: pattern, _game: game });
  const pool = [];
  for (let i = 0; i < 40; i++) pool.push(mk(i, i % 2 ? 'win' : 'defend', `${i % 2 ? 'w2' : 'd4'}:${i % 5 === 0 ? 'P' : `${(i % 5) + 1}1s2`}`, `g${i % 15}`));
  const kept = [{ id: 'k1', type: 'win', _pattern: 'w2:21s2', _game: 'g1' }];
  const patternCount = new Map([['w2:21s2', 1]]);
  const gameCount = new Map([['g1', 1]]);
  const chosen = chooseBand(kept, pool, 12, { perPattern: 2, perGame: 2, patternCount, gameCount, rejected: new Set(['c003']) });
  assert.ok(chosen.length <= 11);
  assert.ok(!chosen.some((c) => c.id === 'c003'));
  const per = (key) => {
    const m = new Map();
    for (const c of chosen) m.set(c[key], (m.get(c[key]) || 0) + 1);
    return m;
  };
  per('_pattern').forEach((n, k) => assert.ok(n + (k === 'w2:21s2' ? 1 : 0) <= 2, `pattern ${k}`));
  per('_game').forEach((n, k) => assert.ok(n + (k === 'g1' ? 1 : 0) <= 2, `game ${k}`));
  assert.ok(chosen.filter((c) => c.type === 'defend').length >= 4);
});
