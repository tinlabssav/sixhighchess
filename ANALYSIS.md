# Analysis board and engine analysis

Work in progress (December 2026). This file will describe how the evaluation estimate is calibrated, the proof
limits and the integrity rules once they are built.

## Plan
- Stage 1: analysis board. A variation tree (main line of the loaded game plus any number of variations), stepping,
  moves entered as in normal play, promote / delete / back to the game line. Entry points: Analyze on finished games,
  replays and imported games, and "Analyze this position" after a puzzle.
- Stage 2: engine analysis (Classic only) in the existing Web Worker: iterative deepening without the 3 s limit, up to
  three lines, an estimated winning chance (logistic curve fitted on stored self-play games), exact "can force a King in
  N moves" results from the proof solver, arrows on the board.
- Integrity: nothing of this is reachable during a live online game, a computer or local game in progress, or an
  unsolved puzzle. Nothing is sent to any server.
- Stage 3 (next): game review that flags "allowed a forced King" and "missed a forced win".
