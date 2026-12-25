// The Expert band (PUZZLES.md, "Expert puzzles"): Defend puzzles of 3 or more saving moves with scripted replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { expertPerGame, expertBandSize, EXPERT_MIN } from '../scripts/expert-lib.mjs';
import { expertCandidates, expertChoose } from '../scripts/expert-build.mjs';
import { servedIssues } from '../scripts/puzzles-verify.mjs';
import { puzzleId, puzzleMoves, puzzleReplacement } from '../src/puzzles.js';

const FILE = JSON.parse(fs.readFileSync(new URL('./fixtures/expert.json', import.meta.url), 'utf8'));
const FIXTURE = FILE.puzzles || FILE;

test('mining: one chain per game, the longest, then the earliest; at most half of the band has 3 saving moves', () => {
  const r = (source, length) => ({ source, length });
  assert.deepEqual(expertPerGame([r('a/1@30', 3), r('a/1@20', 4), r('a/1@18', 4), r('a/2@9', 3)]).map((x) => x.source), ['a/1@18', 'a/2@9']);
  assert.equal(EXPERT_MIN, 3);
  assert.equal(expertBandSize(300, 100), 200, 'as many short ones as long ones');
  assert.equal(expertBandSize(50, 100), 150);
  assert.equal(expertBandSize(50, 0), 0);
});

test('overlaps: the longer puzzle stays, a shorter served one is replaced only for a candidate that is chosen', () => {
  const p = FIXTURE.find((x) => x.mSteps.length > 3);
  const n = p.mSteps.length;
  const rec = { ...p, length: n, played: 0 };
  // the single defence at saving move `step` of p, from another game
  const part = (step, count = 1) => {
    const moves = puzzleMoves(p).concat(p.line.slice(0, 2 * step)).join(' ');
    return { id: puzzleId(p.config, moves), type: 'defend', side: p.side, band: 'medium', config: p.config, moves, line: p.line.slice(2 * step, 2 * step + 2 * count - 1), source: `other/1@${step}` };
  };
  const cands = (served, more = {}) => expertCandidates([rec], { served, ...more });
  assert.deepEqual(cands([part(1), part(2)]).list[0].replaces, [part(1).id, part(2).id]);
  assert.deepEqual(cands([part(0)]).list[0].replaces, [p.id], 'the same start: the same id');
  assert.deepEqual(cands([]).list[0].replaces, []);
  for (const [served, more] of [[[part(1)], { fixed: new Set([part(1).id]) }], [[{ ...part(1), band: 'expert' }], {}], [[part(0, n)], {}]]) {
    const { list, drop } = cands(served, more);
    assert.equal(list.length, 0, 'a daily puzzle of the past or of today, a shipped Expert puzzle or one as long stays');
    assert.equal(drop.sameAsServed, 1);
  }
  const c = (id, length, replaces) => ({ p: { id }, length, played: 0, gameUsed: false, replaces });
  assert.deepEqual(expertChoose([c('a', 3, ['x']), c('b', 3, []), c('l', 4, ['y'])]).map((x) => x.p.id), ['l', 'b'], 'short ones that replace nothing go first');
});

test('an old link to a replaced puzzle leads to the longer one; verify sees a dead replacement', () => {
  assert.equal(puzzleReplacement('aaaaaaaaaa', { aaaaaaaaaa: 'bbbbbbbbbb' }), 'bbbbbbbbbb');
  assert.equal(puzzleReplacement('cccccccccc', { aaaaaaaaaa: 'bbbbbbbbbb' }), 'cccccccccc');
  assert.equal(puzzleReplacement(null, {}), null);
  assert.equal(puzzleReplacement('toString', {}), 'toString');
  const issues = (replaced, ids) => servedIssues({ classic: [], beginner: [], block: { ids, replaced }, days: {}, record: null }).map((x) => x.why);
  assert.ok(issues({ a: 'b' }, ['a']).some((w) => /not served/.test(w)));
  assert.ok(issues({ a: 'b' }, ['b']).some((w) => /not on the blocklist/.test(w)));
  assert.equal(issues({ a: 'b' }, ['a', 'b']).filter((w) => /replaced/.test(w)).length, 0);
});
