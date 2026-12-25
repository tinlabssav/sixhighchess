// Shows everything the checks know about a puzzle (PUZZLES.md, "Audit"), for a fault a player reports:
//   npm run puzzles:inspect -- 930c8df7f0 4a8d57328d
// The position, the rules it is played with, the stored line replayed, the moves the page's judge accepts, the moves the
// solver says do not lose (or win), the independent reference solver, and for a defence a forced King of the opponent
// after the saving move, with and without the Ko rule, played out by the engine. Also finds withdrawn puzzles.
import fs from 'node:fs';
import { applyMove, toAscii } from '../src/engine.js';
import { puzzleConfig, puzzleState, PuzzlePlay } from '../src/puzzles.js';
import { AnalysisSearch } from '../src/analysis-engine.js';
import { MATE_NEAR } from '../src/bot.js';
import { referenceCheckPuzzle } from './puzzle-reference.mjs';
import { judgeAccepts, solverAccepts, replayCheck } from './puzzle-judge.mjs';
import { defendLinePositions, defendProof, defendEstimate, DEFEND_PROOF_KINGS, WIN_CAP_DEFEND } from './puzzle-defend-rules.mjs';
import { FastSolver } from './defend-chain-solver.mjs';
import { PUZZLE_FILE, BLOCKLIST_FILE } from './puzzles-build.mjs';
import { BEGINNER_FILE } from './puzzles-verify.mjs';

const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const block = read(BLOCKLIST_FILE);
const all = [...read(PUZZLE_FILE).puzzles, ...read(BEGINNER_FILE).puzzles, ...(block.defendRemoved || []), ...(block.removed || [])];

for (const id of process.argv.slice(2)) {
  const p = all.find((x) => x.id === id);
  if (!p) {
    console.log(`${id}: unknown`);
    continue;
  }
  const s = puzzleState(p);
  const c = puzzleConfig(p);
  console.log(`\n=== ${id}: ${p.type} ${p.type === 'win' ? `in ${p.n}` : `(every other move loses within ${p.m} plies)`}, ${p.band}, ${p.side === 'r' ? 'Red' : 'White'} to move, from ${p.source}`);
  if (block.reasons[id]) console.log(`withdrawn: ${block.reasons[id]}`);
  console.log(toAscii(s));
  console.log(`disks in hand: Red ${s.reserve.r}, White ${s.reserve.w}`);
  console.log(`rules when played: mode ${c.mode} (Classic), repetition draw ${c.drawOnThreefold ? 'on' : 'off'}, Ko always on; most often a position occurred in the game so far: ${Math.max(...Object.values(s.seen))}`);
  console.log(`stored line: ${p.line.join(' ')}; replayed from the empty board: ${replayCheck(p) || 'legal, and the page shows the same position'}`);
  const play = new PuzzlePlay(p);
  console.log(`the page's judge accepts: ${judgeAccepts(play).join(' ')}`);
  console.log(`the solver (real rules) says right: ${solverAccepts(p, s, play.total).join(' ')}${p.type === 'defend' ? '  (no forced King for the opponent within 4 moves)' : ''}`);
  console.log(`reference solver: ${referenceCheckPuzzle(p, s) || 'confirms the stored claim'}`);
  if (p.type !== 'defend') continue;
  for (const after of defendLinePositions(s, p.line)) {
    const old = new AnalysisSearch(after, { lines: 1, ttMax: 200000 });
    while (!old.done && old.depth < 8) old.step(() => 0, Infinity, old.depth + 1);
    console.log(`rule B until December 2026 (search to 8 plies, table without Ko): ${old.lines[0].score > MATE_NEAR ? 'finds a King' : 'finds no King'}`);
    const free = new FastSolver({ bits: 22 }).minWin(after, DEFEND_PROOF_KINGS, { ko: false });
    const proof = defendProof(after);
    console.log(`forced King within ${DEFEND_PROOF_KINGS} after the saving move: without Ko ${free ? `in ${free}` : 'none'}; with Ko ${proof.king ? `in ${proof.king}, confirmed by the engine against every reply: ${proof.line.join(' ')}` : proof.unresolved ? 'unresolved' : 'none'}`);
    if (proof.king) {
      let at = after;
      for (const m of proof.line) at = applyMove(at, m);
      console.log(`  the end of that line: ${at.result.winner === 'r' ? 'Red' : 'White'} wins (${at.result.reason})`);
    }
    console.log(`rule C: the opponent's estimated chance ${(defendEstimate(after).chance * 100).toFixed(1)} % (cap ${WIN_CAP_DEFEND * 100} %)`);
  }
}
