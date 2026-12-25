# Chains of forced defensive moves: a study (December 2026)

How often must a defender find not one but several "only moves" in a row? A study, not a feature: no puzzle, id, blocklist,
schedule, rush code, rule or page was changed.

RESULT_PLACEHOLDER

## Definitions
- **Defend position**: the defender is to move, exactly one move does not lose, and every other move loses to a
  solver-proven forced King within the puzzle horizon N = 4 moves of the attacker (rule A of PUZZLES.md, "Defend puzzles").
  As for the shipped puzzles, the defender must have no King move of its own, the saving move must not itself be a forced
  King within 4, and the answer must be the same with and without Ko.
- **Unique-defence chain**: from a Defend position play the unique saving move d1, let the attacker reply, and ask whether
  the new position is again a Defend position (saving move d2), and so on. The **length L** is the number of consecutive
  Defend positions. After every saving move **rule B** must hold (no forced King for the attacker: the analysis search to
  `DEFEND_HOLD_DEPTH` = 8 plies). There is no constant called M in the code; that depth is the M of the task. After the
  **last** one **rule C** must hold (the attacker's estimated chance at most `WIN_CAP_DEFEND` = 60 %). A line is counted up to
  the last step where this is true, so rule C may fail on the way but not at the end.
- **Sensible reply** (not a blunder): it loses at most **30 percentage points** of the attacker's estimated winning chance
  against its best reply (depth 5, the estimate of rule C), does not give the defender a proven forced King within 4, does
  not end the game, and brings back no earlier position (else a chain could go round in circles). "30 points" could also
  mean 30 units of the raw search score, which is much stricter (about 7 percentage points); that count is the row "strict
  blunder limit".
- **Most testing reply**: among the sensible replies one that keeps a Defend position (rule A), then the engine's best.
- **Best chain**: the longest over *all* sensible replies (a tree of at most 300 Defend positions per start, 12 steps deep).
- **Forcing chain**: a unique-defence chain in which every attacker's reply makes an immediate King threat. A subset of the
  above. The move *before* the first position does not count, so at L = 1 the two kinds are the same.

## Results
<!-- tables: npm run puzzles:chains:report -->
<!-- end of tables -->

## How it was done
- `scripts/defend-chain-solver.mjs`: a fast version of the puzzle solver (same exhaustive search, other data structures,
  about 25 ms per game position for rule A at N = 4). It gave the same answers as `src/solver.js` on 24,124 questions about
  game positions (King within 3, with and without Ko); `npm test` repeats a small part of this.
- `scripts/defend-chains-lib.mjs`: the definitions above as code. `test/defend-chains.test.js` tests them.
- **What is checked how.** Rule A and "no King within 5 attacker moves" (with and without Ko) are proved for every position.
  The official rule B search takes about 10 s for such a position, so it runs for every position of a chain of 3 or more
  (study 1: of 2 or more), for every chain in the candidate file, and for one start in 20 as a control. CONTROL_PLACEHOLDER
- The candidate file is confirmed separately: every move replayed from the start of the game, every position of the chain by
  the independent reference solver (`scripts/puzzle-reference.mjs`), rules B and C by the official search.

## Running it again
The results are on the branch `data/defend-chains-1` (never merged into main): `puzzles.jsonl.gz`, `sample/`,
`summary.json` (all numbers above), `candidates-top50.json` (the 50 longest chains, with the moves from the start of the
game). Every command goes on where it stopped.

    git worktree add ../chain-data data/defend-chains-1
    git fetch origin data/selfplay-cloud-1 && mkdir -p /tmp/sp && git archive FETCH_HEAD data | tar -x -C /tmp/sp
    npm run puzzles:chains -- --out ../chain-data --threads 4
    npm run puzzles:chains:sample -- --out ../chain-data/sample --games 20000 --threads 4 --push \
      --dirs /tmp/sp/data/selfplay-cloud-1,/tmp/sp/data/selfplay-cloud-2,/tmp/sp/data/selfplay-laptop2,/tmp/sp/data/selfplay-laptop3
    npm run puzzles:chains:report -- --data ../chain-data --threads 4
