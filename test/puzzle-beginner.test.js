// The Beginner band (PUZZLES.md, "Beginner puzzles"): the menu's band order and counts, the any-winning-move judge on
// the normal puzzle page, and the first-visit default (Beginner, then Easy after PUZZLE_BEGINNER_GRADUATE solves).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { legalMoves, formatMove, applyMove } from '../src/engine.js';
import {
  PUZZLE_BANDS, PUZZLE_MENU_BANDS, PUZZLE_BEGINNER, PUZZLE_BEGINNER_GRADUATE, puzzleAnyWin, puzzleProgress, puzzleStartBand,
  puzzleQueue, puzzleState, PuzzlePlay, puzzleRefutation,
} from '../src/puzzles.js';
import { PuzzleSession } from '../src/puzzle-session.js';
import { warmupIsWin, warmupWinningMoves } from '../src/warmup.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../puzzles/${f}`, import.meta.url), 'utf8'));
const BEGINNER = read('beginner.json').puzzles;
const CLASSIC = read('classic.json').puzzles;
const IDS = BEGINNER.map((p) => p.id);

test('the menu: Beginner first, then Easy, Medium, Hard, Expert; each band has its own count', () => {
  assert.deepEqual([...PUZZLE_MENU_BANDS], ['beginner', 'easy', 'medium', 'hard', 'expert']);
  assert.deepEqual([...PUZZLE_BANDS], ['easy', 'medium', 'hard', 'expert'], 'the proved set');
  assert.equal(PUZZLE_BEGINNER, 'beginner');
  const all = CLASSIC.concat(BEGINNER);
  const counts = Object.fromEntries(PUZZLE_MENU_BANDS.map((b) => [b, all.filter((p) => p.band === b).length]));
  assert.equal(counts.beginner, BEGINNER.length);
  assert.equal(counts.beginner, 240);
  assert.equal(counts.easy + counts.medium + counts.hard + counts.expert, CLASSIC.length);
  // the queue of the band is its rank order (most obvious first), solved ones last
  const q = puzzleQueue(all, 'beginner', { [IDS[0]]: true });
  assert.equal(q.length, BEGINNER.length);
  assert.deepEqual(q.slice(0, 3).map((p) => p.rank), [1, 2, 3], 'the most obvious unsolved first');
  for (let i = 1; i < q.length - 1; i++) assert.ok(q[i - 1].rank < q[i].rank, 'rank order');
  assert.equal(q.at(-1).id, IDS[0]);
});

test('the flag: every Beginner puzzle accepts any winning move; no proved puzzle does', () => {
  for (const p of BEGINNER) assert.equal(puzzleAnyWin(p), true, p.id);
  for (const p of CLASSIC) assert.equal(puzzleAnyWin(p), false, p.id);
  assert.equal(puzzleAnyWin({ anyWin: true, type: 'win', n: 2 }), false, 'only for a win in one');
  assert.equal(puzzleAnyWin(null), false);
});

test('the judge on the normal puzzle page: every King-making move is right, every other move is wrong', () => {
  for (const p of BEGINNER) {
    const s = puzzleState(p);
    for (const m of legalMoves(s)) {
      const play = new PuzzlePlay(p);
      const r = play.check(m);
      assert.equal(r.ok, warmupIsWin(s, m), `${p.id} ${formatMove(s, m)}`);
      if (r.ok) assert.equal(play.solved, true);
    }
  }
  // through the page's session: another winning move than the stored one solves it, at the first try
  const p = BEGINNER.find((x) => x.wins > 1);
  const s = puzzleState(p);
  const other = warmupWinningMoves(s).map((m) => formatMove(s, m)).find((n) => `${n}#` !== p.line[0] && n !== p.line[0]);
  assert.ok(other, p.id);
  const session = new PuzzleSession(p);
  assert.deepEqual(session.submit(other), { ok: true, right: true });
  assert.equal(session.solved, true);
  assert.equal(session.firstTry, true);
  // a wrong move: phase 'wrong', the opponent's answer comes from the shared refutation and is legal
  const wrong = legalMoves(s).find((m) => !warmupIsWin(s, m));
  const s2 = new PuzzleSession(p);
  const res = s2.submit(wrong);
  assert.equal(res.right, false);
  assert.equal(s2.phase, 'wrong');
  const answer = puzzleRefutation(p, s2.wrongMove.played, s2.wrongMove.move);
  s2.refute(answer);
  assert.equal(s2.phase, 'refuted');
  // Show solution plays the stored winning move (one of possibly several)
  const s3 = new PuzzleSession(p);
  assert.equal(s3.revealStep(), p.line[0]);
  assert.equal(s3.phase, 'shown');
  assert.equal(s3.revealMore, false);
  assert.ok(applyMove(s, s3.states[1].last.notation.replace('#', '')).result);
});

test('first visit: no progress starts in Beginner; Easy after PUZZLE_BEGINNER_GRADUATE solves; a chosen band always wins', () => {
  assert.equal(PUZZLE_BEGINNER_GRADUATE, 10);
  const fresh = puzzleProgress(null);
  assert.equal(fresh.chosen, false);
  assert.equal(puzzleStartBand(fresh, IDS), 'beginner');
  // nine Beginner solves: still Beginner; the tenth switches the default to Easy
  const pr = puzzleProgress(null);
  for (const id of IDS.slice(0, PUZZLE_BEGINNER_GRADUATE - 1)) pr.solved[id] = true;
  pr.solved[CLASSIC[0].id] = true; // an Easy solve does not count towards it
  assert.equal(puzzleStartBand(pr, IDS), 'beginner');
  pr.solved[IDS[PUZZLE_BEGINNER_GRADUATE - 1]] = true;
  assert.equal(puzzleStartBand(pr, IDS), 'easy');
  // the player's own choice is kept, in any direction, also after it is saved and read back
  for (const band of PUZZLE_MENU_BANDS) {
    const back = puzzleProgress(JSON.parse(JSON.stringify({ ...pr, band, chosen: true })));
    assert.equal(puzzleStartBand(back, IDS), band);
  }
  const chosenBeginner = puzzleProgress({ ...pr, band: 'beginner', chosen: true });
  assert.equal(puzzleStartBand(chosenBeginner, IDS), 'beginner', 'staying in Beginner after 10 solves is allowed');
  // progress stored before the Beginner band: a returning player keeps the band; one who never played starts in Beginner
  assert.equal(puzzleStartBand(puzzleProgress({ solved: { [CLASSIC[5].id]: true }, band: 'medium' }), IDS), 'medium');
  assert.equal(puzzleStartBand(puzzleProgress({ attempts: { [CLASSIC[5].id]: 1 }, band: 'easy' }), IDS), 'easy');
  assert.equal(puzzleStartBand(puzzleProgress({ solved: {}, band: 'easy', token: null }), IDS), 'beginner');
  // the same storage key as before (no version bump: the new field is optional)
  assert.equal(fs.readFileSync(new URL('../src/puzzles.js', import.meta.url), 'utf8').includes("PUZZLE_STORAGE_KEY = 'turrifex.puzzles.v1'"), true);
});

test('npm run puzzles:verify checks every Beginner puzzle: all pass; a missing flag, a wrong move or bad moves fail', async () => {
  const { verifyBeginnerFile, verifyBeginnerPuzzle } = await import('../scripts/puzzles-verify.mjs');
  const file = read('beginner.json');
  const classicIds = new Set(CLASSIC.map((p) => p.id));
  const blocked = new Set(read('blocklist.json').ids);
  const r = verifyBeginnerFile(file, blocked, classicIds);
  assert.equal(r.checked, BEGINNER.length);
  assert.deepEqual(r.failed, []);
  const p = BEGINNER[0];
  const s = puzzleState(p);
  const notKing = legalMoves(s).map((m) => formatMove(s, m)).find((n) => !warmupWinningMoves(s).some((w) => formatMove(s, w) === n));
  assert.match(verifyBeginnerPuzzle({ ...p, anyWin: undefined }), /anyWin/);
  assert.match(verifyBeginnerPuzzle({ ...p, band: 'easy' }), /band/);
  assert.match(verifyBeginnerPuzzle({ ...p, line: [notKing] }), /does not build the King/);
  assert.match(verifyBeginnerPuzzle({ ...p, moves: 'a9-z1 ' + p.moves }), /do not replay|id/);
  assert.match(verifyBeginnerPuzzle(p, new Set(), new Set([p.id])), /classic/);
  assert.match(verifyBeginnerPuzzle(p, new Set([p.id])), /blocklist/);
  const twice = verifyBeginnerFile({ ...file, count: file.count + 1, puzzles: file.puzzles.concat([file.puzzles[0]]) });
  assert.ok(twice.failed.some((f) => /id twice/.test(f.why)));
});

test('six languages: every new text of the Beginner band and the Rush result boxes exists, with the same placeholders', async () => {
  const { LANGUAGES: L, STRINGS } = await import('../src/i18n.js');
  const LANGUAGES = L.map((l) => l.code);
  assert.deepEqual([...LANGUAGES].sort(), ['de', 'en', 'es', 'fr', 'hu', 'ru']);
  const keys = ['pz.band.beginner', 'pz.task.any.r', 'pz.task.any.w', 'pz.any.wrong', 'pz.any.others', 'pz.any.shownSub', 'pz.noPoints', 'rush.yourPuzzles', 'rush.boxOk', 'rush.boxBad'];
  const holes = (v) => (String(v).match(/\{\w+\}/g) || []).sort().join();
  for (const lang of LANGUAGES) {
    for (const k of keys) {
      assert.equal(typeof STRINGS[lang][k], 'string', `${lang} ${k}`);
      assert.ok(STRINGS[lang][k].length > 0, `${lang} ${k}`);
      assert.equal(holes(STRINGS[lang][k]), holes(STRINGS.en[k]), `${lang} ${k}`);
    }
  }
  assert.equal(STRINGS.hu['pz.band.beginner'], 'Kezdő');
});
