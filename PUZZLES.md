# Puzzles

**Status: being built** (branch `claude/pensive-ride-qswm6m`). The design below is the proposal from the previous task;
this file is rewritten with what was actually built, the mining log and the open questions as the work goes on.

## Proposed design (previous task)

Plan for the next task: puzzles mined from stored bot games (DATA.md). Nothing of this exists yet; the data it needs
is being collected now (`npm run bot:games`, and every calibration game).

## What counts as a puzzle (Classic)
- **Forced King in N** ("win in N"): the side to move can build a King within N of its own moves against every
  defence. N = 1 is trivial (the page could show it, but it is not a puzzle); N = 2 and 3 are the useful range.
- **Only move** ("defend"): the opponent threatens a forced King within M plies, and exactly one move of the side to
  move does not lose by force within M plies; every other move does. The position must not already be lost.
- Not a puzzle: positions where the key move builds a King or where several first moves work.

## Proving it (deeper verification search)
A separate exhaustive search, not the bot's evaluation:
- **AND-OR search** with the engine's search interface (`searchRoot` / `searchMoves` / `searchApply`, the same rules
  as the game): at the solver's nodes it is enough that one move works, at the defender's nodes every legal move must
  fail. Depth 2N−1 plies for "King in N". No evaluation, no pruning that is not exact (alpha-beta on win/no-win values
  is exact; a transposition table must key on the position *and* the Ko and repetition state).
- **Uniqueness**: the key (first) move must be the only one that forces a King within N; for "only move", every other
  move must be proved losing within M. Later moves: the page accepts any move that still forces a King within the
  moves left (checked by the same search on the fly; small at N ≤ 3), so only the key move needs to be unique.
- **Mining**: replay the stored games; candidate positions are those a few plies before a King, and those where the
  played move changed the bot's own score sharply (a missed or allowed forced King: the noisy and mixed pairings of
  `bot:games` make these common). Each candidate is then proved or dropped. Duplicates (same position, same history
  state) are merged.

## Why a puzzle is stored as the move list from the start
The rules depend on history, not only on the board: Ko forbids recreating the position of two plies before, and the
threefold repetition draw needs every earlier position. A board diagram (or the engine's position string) loses both,
so a defender's escape by repetition, or a move forbidden by Ko, would be judged wrongly. So a puzzle is the game's
moves up to the puzzle position (FORMAT.md notation, from the empty board), replayed through the engine when loaded.

## Shipping and progress
- A static JSON file shipped with the site, e.g. `static/puzzles.json`:
  `{v: 1, puzzles: [{id, mode, config, moves (from the start), type ("king" | "defend"), n, key (the key move),
  line (one main line), difficulty, source (stored game id)}]}`. Built offline by a script; no server work.
- Progress (solved, attempts, last date) stays in the browser (`localStorage`), like the other settings. No account,
  nothing sent anywhere.
- All text in the six languages (puzzle types, hints, "solved").

## Estimating difficulty with the bot levels
- For each puzzle, the shallowest fixed search depth (1, 2, 3, ...) at which the bot finds the key move, and how often
  each level (Beginner, Easy, Medium, Hard) finds it over several seeds. A puzzle the Easy bot solves every time is
  easy; one only Hard finds is hard.
- Together with simple facts: N, the number of defender replies to consider, whether the key move is "quiet" (builds
  nothing, threatens nothing at once), and how many tempting first moves fail.
- Later, with accounts: a puzzle rating from players' attempts (Glicko, as planned for games).

## Is the data enough?
Almost every Classic game ends with a King, and the last few moves before it are often forced, so each stored game
gives at least one candidate; the noisy and mixed pairings add missed and allowed wins in the middle of games. Even if
only one candidate in ten survives the proof and uniqueness checks, a few thousand stored games give a few hundred
puzzles. The stored games keep everything needed: the full move list from the start, the seeds and the settings.

## Open questions
1. A position where the side to move has no legal move (pending rules question): how does the proof search score it?
   Until decided, puzzles whose proof passes through such a position should be dropped.
2. Marathon: is "a forced point in N" a puzzle, or only the last point (the win)?
3. The longest N worth showing (3? 4?) and whether "only move" puzzles are wanted at all.
4. Should the puzzle replay the history visibly (the last few moves), so the player can see why a move is forbidden by
   Ko?
5. 4×4 board puzzles, and games with the repetition draw switched off: include or not?
6. How many puzzles for a first release, and whether to add a daily puzzle (needs nothing but the date).
