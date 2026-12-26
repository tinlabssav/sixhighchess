# Chains of forced defensive moves: a study (December 2026)

How often must a defender find not one but several "only moves" in a row? A study, not a feature: no puzzle, id, blocklist,
schedule, rush code, rule or page was changed.

Later the same month the Expert band was made from such chains (PUZZLES.md, "Expert puzzles"), with the stricter Ko-aware rule B.

## In short
- **Chains of 2 are common, chains of 3 or more are rare but minable, chains of 5 or more are very rare.** In 20,000
  self-play games 454 positions start a chain of 3 or more (22.7 per 1000 games), 118 one of 4 or more and 33 one of 5 or
  more. With one per game and no mirror images 389, 108 and 29 are left. The longest has 9 saving moves.
- **Forcing chains** (every reply a King threat) are about half as common at 3 or more (244 starts, 12.2 per 1000 games) and
  almost absent at 5 or more (3 starts).
- **The shipped puzzles**: of the 1,180 Defend puzzles 180 can be extended to 2 or more saving moves, 30 to 3 or more, 5 to 4
  or more.
- **Cost**: about 9 to 10 minutes per 1000 games on 4 threads. All 120,000 games of `data/selfplay-cloud-1` would take about
  18 to 20 hours on 4 threads and should give, at the rate of this sample, about 2,300 different chains of 3 or more, 650 of
  4 or more and 170 of 5 or more.
- **The attacker's side matters for a puzzle.** Where some reply keeps the chain after the first saving move, the
  attacker has 6.7 sensible replies on average and about half of them keep it. So a puzzle with several saving moves has to
  fix the attacker's replies; another sensible reply often ends the chain.
- **These are bot games.** The rates hold for the self-play games used (5,000 from each of four folders), not for games
  between people.

One shipped puzzle needs a decision (nothing was changed): after the saving move of `4a8d57328d` (easy, b3-a3) the attacker
still has a proven forced King in 5 moves, found by `src/solver.js` with the Ko rule and by the reference solver. The
official rule B search misses it because its table does not know Ko. It is the only one of the 1,180 with this fault within 5 moves. (Later, on 25 December 2026, it
was withdrawn with 77 others: `audit-2026-12.md`. The numbers here are of the set before that.)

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
### Study 1: the 1,180 shipped Defend puzzles

| Chain | Band | L = 1 | 2 | 3 | 4 | 5+ | at least 2 | at least 3 | at least 4 |
|---|---|---|---|---|---|---|---|---|---|
| **unique defence, most testing replies** | all | 1,007 | 148 | 20 | 4 | 0 | 172 | 24 | 4 |
|  | easy | 457 | 37 | 5 | 0 | 0 | 42 | 5 | 0 |
|  | medium | 416 | 71 | 10 | 3 | 0 | 84 | 13 | 3 |
|  | hard | 134 | 40 | 5 | 1 | 0 | 46 | 6 | 1 |
| **unique defence, best over all sensible replies** | all | 999 | 150 | 25 | 3 | 2 | 180 | 30 | 5 |
|  | easy | 455 | 38 | 5 | 0 | 1 | 44 | 6 | 1 |
|  | medium | 414 | 71 | 12 | 2 | 1 | 86 | 15 | 3 |
|  | hard | 130 | 41 | 8 | 1 | 0 | 50 | 9 | 1 |
| **forcing, most testing replies** | all | 1,051 | 118 | 9 | 1 | 0 | 128 | 10 | 1 |
|  | easy | 472 | 27 | 0 | 0 | 0 | 27 | 0 | 0 |
|  | medium | 435 | 59 | 5 | 1 | 0 | 65 | 6 | 1 |
|  | hard | 144 | 32 | 4 | 0 | 0 | 36 | 4 | 0 |
| **forcing, best over all sensible replies** | all | 1,044 | 122 | 12 | 0 | 1 | 135 | 13 | 1 |
|  | easy | 470 | 28 | 1 | 0 | 0 | 29 | 1 | 0 |
|  | medium | 433 | 61 | 5 | 0 | 1 | 67 | 6 | 1 |
|  | hard | 141 | 33 | 6 | 0 | 0 | 39 | 6 | 0 |

The 10 longest (saving moves in bold, `!`: the reply makes a King threat):

| Puzzle | Band | L | L, most testing | L, forcing | Line |
|---|---|---|---|---|---|
| `8ed87515e5` | medium | 5 | 4 | 5 | **1c1-b3** b3-c3! **1c3-a5** 1c1-c3! **3c3-e5** e5-c3! **1c3-e1** 1c3-e1! **c3-e4** |
| `2bf35a32c2` | easy | 5 | 3 | 1 | **c5-e3** 2e3-d3 **d3-b2** +b4 **2e3-d1** d1-e3 **b2-e5** 1e5-b5 **2b5-a4** |
| `93b145fb86` | hard | 4 | 4 | 1 | **a4-a5** b5-a3! **1a3-b2** +a4 **+a2** +b3 **1b4-a2** |
| `9b0fa42a71` | medium | 4 | 4 | 1 | **1a1-a2** b1-a1! **1e5-a1** 1c2-a2 **1a2-b4** 1a2-a4! **1b4-e4** |
| `9efe6c94cd` | medium | 4 | 4 | 1 | **3d1-e2** 2e2-d1 **2d1-b2** 1e2-b2! **1b2-d4** b2-d1 **e3-e2** |
| `0998f37d07` | medium | 3 | 3 | 3 | **2d5-c3** 2c3-d4! **1c4-d5** 1c3-c4! **1c4-d5** |
| `1dde9fba1d` | hard | 3 | 3 | 3 | **1b3-d3** 1d3-b5! **2e1-a5** d3-e1! **a5-b3** |
| `2fa492f12f` | hard | 3 | 3 | 3 | **c1-b1** 1b1-a2! **1b1-d3** d3-d4! **1d4-e5** |
| `317919c403` | hard | 3 | 3 | 3 | **1c2-d1** 1c1-c2! **1c2-d1** c1-c2! **2c2-b1** |
| `542e3f74d0` | medium | 3 | 3 | 3 | **1c3-d4** 1e3-c3! **1c3-d2** d2-d4! **2d4-e3** |

### Study 2: 20,000 self-play games

698,595 game positions, of which **15,466 are Defend positions by rule A** (773 per 1000 games). 5,580 of them count with rules B and C, on their own or as the start of a chain.

Computing time: 2,145 thread-seconds per 1000 games, so 9 minutes on 4 threads.

Number of starting positions (in brackets: per 1000 games). Every position of a chain counts as a start of its own, so a chain of 3 also gives one of 2 and one of 1.

| Chain | L at least 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| unique defence, most testing replies | 5,379 (269) | 1,213 (60.6) | 330 (16.5) | 73 (3.65) | 15 (0.750) |
| unique defence, best over all sensible replies | 5,580 (279) | 1,421 (71.0) | 454 (22.7) | 118 (5.90) | 33 (1.65) |
| forcing, most testing replies | 5,218 (261) | 922 (46.1) | 183 (9.15) | 27 (1.35) | 1 (0.050) |
| forcing, best over all sensible replies | 5,358 (268) | 1,073 (53.6) | 244 (12.2) | 37 (1.85) | 3 (0.150) |
| unique defence, best, strict blunder limit | 5,105 (255) | 814 (40.7) | 180 (9.00) | 38 (1.90) | 9 (0.450) |

Near duplicates (unique-defence chains, best over all sensible replies):

| L | Starts | Mirror images or repeats of another | More from the same game | Left: one per game, no mirror images | Left per 1000 games |
|---|---|---|---|---|---|
| at least 1 | 5,580 | 77 | 1,817 | 3,743 | 187 |
| at least 2 | 1,421 | 10 | 261 | 1,155 | 57.8 |
| at least 3 | 454 | 3 | 62 | 389 | 19.4 |
| at least 4 | 118 | 2 | 8 | 108 | 5.40 |
| at least 5 | 33 | 1 | 3 | 29 | 1.45 |

Does the chain go on? On the line with the most testing replies, after each saving move for which rule B holds:

| After saving move | Positions | Some sensible reply keeps the chain | Sensible replies there (mean) | Share of them that keep it (mean) | Only one sensible reply |
|---|---|---|---|---|---|
| 1 | 7,695 | 3,414 (44.4 %) | 6.7 | 47 % | 25 % |
| 2 | 2,220 | 823 (37.1 %) | 5.9 | 51 % | 29 % |
| 3 | 532 | 169 (31.8 %) | 5.6 | 54 % | 34 % |
| 4 | 111 | 36 (32.4 %) | 4.4 | 61 % | 36 % |
| 5 | 21 | 7 (33.3 %) | 5.6 | 53 % | 43 % |
| 6 | 5 | 3 (60.0 %) | 3.7 | 47 % | 33 % |
| 7 | 2 | 0 (0.0 %) | 0.0 | 0 % | - |

The 5 longest of the candidate file:

| Source | L | L, forcing | Line |
|---|---|---|---|
| `20261219-121556-laptop3/399@18` | 9 | 0 | **1b2-c3** +a2 **+b3** +a4 **2b2-a4** a2-a3! **1a3-b4** 1a4-b2 **1c3-c5** 1a4-b4! **1b4-c5** 1c5-b3 **1b3-b2** a4-a3! **b3-a3** 2a3-c3 **+b3** |
| `20261219-013305-laptop2/3793@20` | 7 | 2 | **1c1-b2** c1-a2! **b1-a3** b2-d1 **+b4** +d5 **+d2** a2-d5! **2d5-d2** 1a3-b4 **+c4** +e2 **2d1-e2** |
| `cloud1-s219001-220000/98@19` | 7 | 0 | **2e1-a5** 2c2-e1! **+c3** c3-c2! **+c3** c2-c3! **+d2** +c2 **2c3-a2** e2-e1! **2e1-d2** c2-d2! **1d2-c3** |
| `cloud2-s515001-516000/156@25` | 7 | 0 | **1e3-e5** b4-b5! **3b3-c2** c2-b3! **2b3-a3** +c4 **2b3-d2** d2-b3! **+b4** b5-e5! **1e5-a1** a1-a3! **2a3-b4** |
| `20261219-121556-laptop3/1151@30` | 6 | 0 | **2a1-c3** 2e3-c5 **+b4** d5-c5! **2c5-b4** b5-c5! **1c5-e3** 1e3-c4 **+b3** 1e3-c3! **1c3-d2** |
<!-- end of tables -->

## How it was done
- `scripts/defend-chain-solver.mjs`: a fast version of the puzzle solver (same exhaustive search, other data structures,
  about 25 ms per game position for rule A at N = 4). It gave the same answers as `src/solver.js` on 24,124 questions about
  game positions (King within 3, with and without Ko); `npm test` repeats a small part of this.
- `scripts/defend-chains-lib.mjs`: the definitions above as code. `test/defend-chains.test.js` tests them.
- **What is checked how.** Rule A and "no King within 5 attacker moves" (with and without Ko) are proved for every position.
  The official rule B search takes about 10 s for such a position, so it runs for every position of a chain of 3 or more
  (study 1: of 2 or more), for every chain in the candidate file, and for one start in 20 as a control. Of the
  381 control positions 378 were confirmed; for the other 3 the official search ran out of its budget without an answer (no
  King was found), and they are not counted. So a chain of exactly 1 or 2 rests on the quick proof, with about 1 % that the
  official search would leave open.
- A first run used the strict blunder limit for all rows by mistake. The 2,988 games it could matter for were studied again;
  1000 games run afresh with the corrected code gave the same 752 records. The times per game are from the first run (2,145
  thread-seconds per 1000 games); the fresh 1000 games took 2,319.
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
