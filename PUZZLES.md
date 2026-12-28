# Puzzles (Classic)

Puzzles mined from stored bot games (DATA.md), proved by an exhaustive solver, and shipped as a static file. Built in
the puzzle task (pull request "Puzzles: miner, proof solver and a Puzzles screen"). Classic only.

- `src/solver.js`: the proof search (shared by the miner, the verifier and the page).
- `src/puzzles.js`: shared puzzle logic: replaying a puzzle, ids, the symmetry key, checking a player's move, order and
  progress. `src/puzzle-session.js`: one puzzle on the board, with the session interface the page uses.
- `scripts/puzzles-mine.mjs` (`npm run puzzles:mine`), `scripts/puzzles-build.mjs` (`npm run puzzles:build`),
  `scripts/puzzles-verify.mjs` (`npm run puzzles:verify`).
- `scripts/puzzles-mine-shards.mjs`: the resumable miner for the large self-play runs on the data branch (December 2026,
  second set); `scripts/puzzles-mined.mjs` reads its output.
- `scripts/puzzle-reference.mjs`: the independent reference check (written separately from `src/solver.js`).
- `puzzles/classic.json`: the shipped puzzles. `puzzles/blocklist.json`: ids to leave out.
- `data/puzzles/`: the mined candidates of the first set (`<run>.jsonl.gz`), the games each round looked at
  (`<run>.games.txt`), the cached difficulty ratings and proof sizes (`ratings.json`) and reference results
  (`reference.json`). The second set's candidates are on the data branch `data/puzzles-mine-2` (below).
- `docs/puzzles/build.json` (the last build's funnel and counts) and `docs/puzzles/verify.json` (the last full check).

## What counts as a puzzle
- **Win** ("build a King in N"): the side to move builds a King with its own colour on top within N of its own moves
  against every defence, and N is the fewest. N = 1 to 4. N = 1 only when the winning move is not obvious by simple
  heuristics (`puzzleObviousKingInOne`): kept only if another move would also make a tower of six or more with the
  opponent's colour on top (a trap), or the winning tower is a knight (a jump), or it slides two squares or more.
- **Defend** ("find the only move that does not lose"): exactly one legal move avoids a forced King of the opponent
  within 4 of the opponent's moves, and every other move loses by force within M plies (M counts the defender's move,
  so M = 2 × the opponent's moves, or 1 when the move itself builds the opponent's King). The position must not be
  lost anyway, the side to move must not have a King move of its own, and the saving move must not itself be a forced
  King within 4 (that would be a win puzzle).

  Since December 2026 a defence must also **really hold** (rules B and C, next section).

### Defend puzzles: does the saving move really hold? (December 2026)
Some defences had exactly one move that avoided a forced King within the horizon, but the defender still lost by force
a little later (the "only move" delayed the loss from move 4 to move 6). Finding such a move is pointless, so a Defend
puzzle must now pass all three rules (`scripts/puzzle-defend-rules.mjs`):
- **A. Uniqueness** (as before): every other legal move loses to a solver-proven forced King within the horizon (4
  opponent moves), and exactly one move does not. Proved by `src/solver.js` and the reference check.
- **B. The saving line really saves**: after each defender move of the stored line (one move, or every saving move of an Expert puzzle) the opponent
  has **no forced King within `DEFEND_PROOF_KINGS` = 6 of its moves**. This is an exhaustive proof with the Ko rule and
  the game's history (`defendProof`: `FastSolver`, scripts/defend-chain-solver.mjs). It leaves out the repetition draw,
  which can only help the defender, so "no King" is always right; a King it finds counts only when the game engine plays
  it out against every legal reply (`verifyForcedKing`). Until 25 December 2026 B was the analysis search to 8 plies,
  which saw no further than a King in 5 and did not know Ko: see "Audit" below.
- **C. Not lost anyway**: after the defender's last move of the line, the opponent's estimated winning chance is at
  most **`WIN_CAP_DEFEND` = 60 %** (65 % in the first re-check, lowered by Bálint on 21 December 2026): `analysisWinChance` (the curve of ANALYSIS.md, k = 0.0091) of
  `AnalysisSearch.estimateScore` at **depth 5** (`DEFEND_EVAL_DEPTH`, the depth the curve was fitted at), from the
  opponent's side. A chance exactly at the cap passes. The search keeps its results in a table that knows Ko and the
  repetition counts (`koAwareSearch`), unlike the bot's own.
- A proof that does not finish within **`DEFEND_PROOF_NODES` = 400 million positions** is **unresolved** and rejected.
  The budget counts positions, so every machine gets the same answer.

The horizon of 6 is a choice: a position can pass B and still be lost by force in 7 or more. Each further move costs
several times the time of the one before.

The results below up to "Where the rules run" are the history of the set; they used the old rule B.

**Result of the first re-check** (20 December 2026, `docs/puzzles/defend-rules.json`): of the **1,500** Defend
puzzles, **568 failed B** (567 with a King for the opponent in 5 moves after the saving move, 1 in 6), **484 failed C**
(B passed, but the opponent's chance was above 65 %), **0 unresolved**; **448 remain**. 29 min on 4 threads; median
1.5 s and 0.44 million positions per puzzle, slowest 59 s and 17.5 million positions (under the 20 million budget).

| Band | Before | Failed B | Failed C | Remain (cap 65 %) | Remain at 60 % | Remain at 70 % |
|---|---|---|---|---|---|---|
| Easy | 500 | 137 | 151 | 212 (M = 2: 92, 4: 74, 6: 21, 8: 25) | 185 | 248 |
| Medium | 500 | 183 | 169 | 148 (M = 4: 60, 6: 46, 8: 42) | 128 | 174 |
| Hard | 500 | 248 | 164 | 88 (M = 6: 26, 8: 62) | 73 | 109 |
| All | 1,500 | 568 | 484 | 448 | 386 | 531 |

The puzzle file then had 1,948 puzzles (1,500 wins, 448 defences). `npm run puzzles:verify -- --threads 4` then proved
all 1,948 again (solver, reference check, and rules B and C for the defences): 21 min on 4 threads, slowest 59 s. A test
run of the miner on 300 games (window 8) found 9 defences that pass rule A: 4 failed B, 4 failed C, 1 was kept.

**Cap lowered to 60 %** (21 December 2026): 62 more defences failed C and were blocklisted the same way; 386 remained
(Easy 185, Medium 128, Hard 73).

**Refill from unused candidates** (21 December 2026): the build (`--no-fill`, so a short Defend type is not topped up
with wins) checked rules B and C on all 6,799 Defend candidates of the mined pool (mine2 and mine2-deep) that were not
shipped: **1,794 failed B, 2,494 failed C, 6 unresolved**, about 2,500 passed (2.1 hours on 4 threads, cached in
`data/puzzles/defend-rules.json`). 6 chosen candidates failed the reference check (a position with no legal move) and
were replaced. No shipped puzzle was removed or moved and no win was added.

| Band | Defences kept | New | Defences now | Wins |
|---|---|---|---|---|
| Easy | 185 | 315 | 500 (M = 2: 170, 4: 154, 6: 106, 8: 70) | 500 |
| Medium | 128 | 372 | 500 (M = 4: 115, 6: 319, 8: 66) | 500 |
| Hard | 73 | 107 | 180 (M = 6: 26, 8: 154) | 500 |
| All | 386 | 794 | 1,180 | 1,500 |

The puzzle file then had 2,680 puzzles. Hard defences are short: every Hard candidate in the pool that passes the
rules is used, and the standard was not lowered to fill them. More need new mining (pass B on the about 106,000 games
not yet searched, about 10 hours on 4 threads) and probably new games.

**The stricter rule B** (25 December 2026, `docs/puzzles/audit-2026-12.md`): 76 of the 1,180 failed B, 2 failed C with the
Ko-aware search, and were withdrawn. The puzzle file then had **2,602 puzzles**:

| Band | Defences before | Withdrawn | Defences now | Wins |
|---|---|---|---|---|
| Easy | 500 | 33 | 467 | 500 |
| Medium | 500 | 27 | 473 | 500 |
| Hard | 180 | 18 | 162 | 500 |
| All | 1,180 | 78 | 1,102 | 1,500 |

Where the rules run: the miner (`mineGame`: a defence that fails is counted as `defendB`, `defendC` or
`defendUnresolved` and not written; an accepted one records `chance`), the build (a chosen new defence that fails is
replaced; a kept one that fails is blocklisted; results cached in `data/puzzles/defend-rules.json`), and
`npm run puzzles:verify` (every Defend puzzle; `--no-defend-rules` skips them). The numbers are curation data only: the
page shows none of them and still does not tell the goal before a hint.

To re-check every shipped Defend puzzle by B and C only (the full check is "Audit" below):

    node scripts/puzzles-defend-curate.mjs --threads 4            (report: docs/puzzles/defend-rules.json)
    node scripts/puzzles-defend-curate.mjs --threads 4 --apply    (also blocklist the failures)

The report counts failures per rule and band, the survivors at caps of 60, 65 and 70 %, and the time. `--apply` adds
each failure to `puzzles/blocklist.json` with its reason (`reasons`), keeps the whole puzzle there (`defendRemoved`,
so nothing is lost and a later change of the cap can bring it back), and takes it out of `puzzles/classic.json`
(the ranks within a band close up; the order stays). The ids are never reused. Saved progress of a removed puzzle stays
in the browser and does no harm; the server forgets its results when its puzzle object next wakes up (as for any
puzzle that leaves the file). To change the cap or the depth: edit the constant, raise `DEFEND_RULES_VERSION` (so the
cache is made again), run the two commands above, then `node build.mjs`.

**Chains of forced defences** (several "only moves" in a row): how common they are, and what mining them would cost, is
measured in `docs/puzzles/defend-chains.md`. The Expert band ("Expert puzzles" below) is made
from such chains; in every other band a defence is one move.

Quality rules:
- **Unique at every step.** Along the main line (the defender always plays its best defence, below), the solver's side
  has exactly one move that wins within the moves left, at every step, the last one included. Moves that differ only
  in the number of disks count as different moves. (Several King moves at the last step would also be accepted by the
  page; the build drops such puzzles, see "Decisions to confirm".)
- **Best defence**: the reply after which the solver's side needs the most moves; among those, the one that leaves it
  the fewest winning moves; then the first in the engine's move order.
- **No Ko, no repetition.** Every puzzle is proved twice: under the real rules (Ko and the repetition draw, with the
  game's history) and with both switched off. Both must give the same answer (the same N or M, the same main line, the
  same uniqueness); otherwise the puzzle is dropped. So neither rule changes anything along the solution.
- **No stuck positions.** A position where the side to move has no legal move (a pending rules question, BOT.md)
  counts as "unknown" in the search (neither a win nor a loss). If a puzzle's answer depends on such a position, the
  puzzle is dropped; positions far off the solution do not matter.
- **From real games, preferably after a mistake.** Every puzzle is a position of a stored bot game. For a win, the
  miner records whether the previous mover had a move that did not allow the forced King (`mistake`); for a defence,
  whether the bot in the game failed to find the saving move. The build prefers these (below).
- **No duplicates**, also up to the board's symmetries: `test/solver.test.js` replays random games under all 8
  rotations and reflections (on 5×5 and 4×4, over 2500 positions, Ko and repetition included) and checks that the
  legal moves and results map exactly. So a position and its mirror image are the same puzzle, and only one is kept.
  The key is the smallest of the 8 mapped boards with the side to move (in Classic the disks in hand follow from the
  board).

## Proof search (`src/solver.js`)
An AND-OR search over the engine's search interface (`searchRoot` / `searchMoves` / `searchApply`: the game's rules):
at the attacker's nodes one move that works is enough, at the defender's nodes every legal move must fail. No
evaluation and no pruning other than the exact AND-OR cut-offs; a move that wins at once is found without making it.
A transposition table stores proven bounds per position ("wins within n", "does not win within n").

With history ('strict'), Ko and repetition make results depend on the path. The table key includes the previous
position (Ko), and a result is stored or used only where no position of the line, the game's history included, has
occurred twice. Then a repetition draw (three occurrences) cannot happen inside a stored subtree under any path that is
allowed to use it, so stored results are exact. `test/solver.test.js` compares the solver with a naive minimax (plain
`legalMoves` / `applyMove`, no table) on random positions with Ko, and on positions whose history was edited so that
lines run into repetition draws.

Speed: about 300 positions per millisecond with history, 600 without (Node 22, one core).

## How puzzles are mined (`npm run puzzles:mine`)
For each stored Classic game, the last 24 positions before the end are examined (the second set: see "Mining the large
self-play runs" below for its window and budget):
1. a win in N ≤ 4 for the side to move, without history first (fast), stopping at the first step with two winning
   moves; budget 400 000 positions per question (positions over budget are skipped);
2. if there is none, a defence (deepening one opponent move at a time, so positions with several safe moves are
   dropped cheaply);
3. a candidate is then proved again with history (twice the budget) and must agree;
4. the "after a mistake" check, the canonical key and the move list from the start are written to
   `data/puzzles/<run>.jsonl`.

Rounds skip games an earlier round looked at (`<run>.games.txt`). Options: `--minutes`, `--games`, `--threads`,
`--window`, `--nodes`, `--files`. Each candidate records `nodes`, the positions the solver needed for its proof without
history (since the second set).

### Mining the large self-play runs (`scripts/puzzles-mine-shards.mjs`)
The four Classic runs of CALIBRATION.md round 7 (about 120,000 games, on the data branch `data/selfplay-cloud-1`:
folders `selfplay-cloud-1` and `selfplay-cloud-2`, 30 shards of 1000 games each, and `selfplay-laptop2`,
`selfplay-laptop3`, one file of 30,000 each; their READMEs say how they were made and checked) are mined with the same
proof work per game (`mineGame`), by a wrapper made for long cloud runs:
- **Resumable.** Progress is kept per source shard, in `<out>/<folder>/<shard>.mined.jsonl.gz`: gzip members appended
  as the run goes on, each holding candidates followed by one `{"game": id, "stats": {...}}` line per game. A game
  counts as done only when its line is there, so a stopped run loses at most its last minute; a restart with the same
  `--out` goes on from there.
- **Even coverage.** One game from each folder in turn, and within a folder one from each shard in turn, so a run
  stopped early has looked at every folder alike.
- **Pushed to a data branch.** With `--push` the output folder is committed and pushed every 20 minutes. It must be a
  `data/...` branch (the script refuses main); the second set's is `data/puzzles-mine-2` (folders `mine2`, `mine2-deep`).
- **Funnel.** `--report` counts games, positions, candidates and why positions were dropped, per folder.

Two passes, because the positions far from the end cost most of the time and give mostly defences:
- pass A (`mine2`): the last 8 positions of every game (`--window 8`), all 120,000 games;
- pass B (`mine2-deep`): positions 9 to 16 before the end (`--window 16 --skip 8`), as many games as time allowed.
Both with `--nodes 100000` (100,000 positions per question, 200,000 for the check with history: a quarter of the first
set's budget, about half the time for 13 % fewer candidates in a test on 20 games) and a unique last step required.

To continue or re-run (in a cloud session; the README on the data branch has the same):

    git fetch origin data/selfplay-cloud-1 && mkdir -p /tmp/sp && git archive FETCH_HEAD data/selfplay-cloud-1 \
      data/selfplay-cloud-2 data/selfplay-laptop2 data/selfplay-laptop3 | tar -x -C /tmp/sp
    git worktree add ../mine-data data/puzzles-mine-2      (a checkout of the data branch)
    node scripts/puzzles-mine-shards.mjs --dirs /tmp/sp/data/selfplay-cloud-1,/tmp/sp/data/selfplay-cloud-2,/tmp/sp/data/selfplay-laptop2,/tmp/sp/data/selfplay-laptop3 \
      --out ../mine-data/mine2 --window 8 --nodes 100000 --threads 3 --push
    (pass B: --out ../mine-data/mine2-deep --window 16 --skip 8)
    node scripts/puzzles-mine-shards.mjs --out ../mine-data/mine2 --report

## How puzzles are shipped (`npm run puzzles:build`)
Since the second set (December 2026):

    npm run puzzles:build -- --mined ../mine-data/mine2,../mine-data/mine2-deep --threads 4

1. **Shipped puzzles are kept.** Every puzzle already in `puzzles/classic.json` stays exactly as it is (id, moves,
   line, type, N or M, side, band, level), so saved progress, links and leaderboard entries stay valid. Only one that
   the reference check (below) proves wrong is left out, and its id is added to `puzzles/blocklist.json` with the
   reason (`reasons`). `test/fixtures/puzzle-ids-2026-12-18.json` lists the first set's ids; a test fails if one of them
   disappears without being blocked.
2. **Candidates**: every `data/puzzles/*.jsonl.gz` and the `--mined` folders. Dropped: blocked ids; wins in one (the
   best move is a King at once: trivial; the 17 of the first set stay); wins whose last step has two King moves;
   positions with no legal move. One forced sequence gives one candidate (a candidate on an earlier one's main line is
   dropped), at most `--per-game` (2) per stored game, kept puzzles counted, preferring those after a mistake, then
   the longer ones.
3. **Duplicates up to symmetry**: the board has 16 symmetries that keep the rules: the 8 rotations and reflections
   (test/solver.test.js) and swapping the colours, with the other side to move (test/puzzle-symmetry.test.js plays the
   same moves from a game Red starts and from one White starts and gets exactly the colour-swapped game: legal moves,
   Ko, results). `puzzleSymmetryKey` is the smallest of the 16 images; one puzzle per key, kept puzzles included.
4. **Difficulty** (below), cached in `data/puzzles/ratings.json`; `--rate-only` stops here.
5. **Choice per band**, up to `--per-band` (1000) puzzles, kept ones included: half win and half defend as far as the
   data allows (the other type fills up). Within a type, the candidates are grouped by length, side to move, game phase
   (puzzle ply under 20, 20-29, 30-39, 40 and more) and the piece that makes the first solving move (a placement or a
   tower of height 1-5), and the groups are taken in turn (in a group: after a mistake first, then by id), so the set
   spreads over all of them.
   **Solution pattern limit**: at most `--per-pattern` (3) puzzles with the same pattern (`puzzlePattern`): for a win,
   N and, for each of the solver's moves, the height of the tower it starts from, the disks moved, whether it lands on
   an own or an opponent's tower, and the height it makes (e.g. `w2:31o2,22s6`); for a defence, M, the same for the
   saving move, and the position's towers of height 3 or more with whose colour is on top (e.g. `d4:41s3|o3o4s5`; a
   defence is one move, so its shape alone puts too many different positions together: with the shape only, Medium
   and Hard got fewer than 100 defences each).
6. **Reference check** of every chosen new puzzle (cached in `data/puzzles/reference.json`); a failure is replaced by
   the next candidate and reported.
7. **Order** within a band: difficulty score, then `nodes` (the shared solver's proof size without history, from a
   fresh table: a finer key), then fewer legal moves. Write `puzzles/classic.json` and `docs/puzzles/build.json`
   (funnel, pool, counts, size).

The first set (300 puzzles) was built with the earlier rules: a target of 300, a third per band, the 8 board
symmetries only, no pattern limit, wins in one kept when not obvious.

Then `node build.mjs` copies the file to `dist/puzzles/classic.json`, writes one file per band
(`dist/puzzles/classic-easy.json`, `-medium`, `-hard`), and embeds the easiest puzzles of each band in
`dist/index.html` (at most 50 KB of JSON, taking one band after another in turn), so the puzzle screen works offline.
The site loads a band's file when that band is first needed (the chosen band when the puzzle screen opens, another
when the player switches; a `#puzzle/<id>` link to a puzzle not known yet loads all three), as
`/puzzles/classic-<band>.json?v=<first 12 hex digits of its SHA-256>`: a new file has a new address, so a browser never
shows an old file after an update. The whole file stays at `/puzzles/classic.json` (a page still open from before asks
for it, and the Worker bundles it to check results; ARCHITECTURE.md).

### Stored form (`puzzles/classic.json`, version 1)
`{v: 1, solver: 1, mode: "basic", built, count, puzzles: [...]}`, one puzzle per line:

| Field | Meaning |
|---|---|
| `id` | 10 hex digits of a 53-bit hash (cyrb53) of the configuration and the move list (`puzzleId`): stable, and the address `#puzzle/<id>` |
| `type` | `win` or `defend` |
| `side` | `r` or `w`: the side to solve (to move) |
| `n` / `m` | win: King in `n` moves; defend: every other move loses within `m` plies |
| `line` | the main solution in FORMAT.md notation: the solver's moves and the defender's best replies (defend: the saving move) |
| `band`, `rank` | `easy` / `medium` / `hard` (`beginner` only in `puzzles/beginner.json`), and the order within the band (0 = easiest) |
| `anyWin` | optional, `true` only for the Beginner band (`puzzles/beginner.json`, a win in one): every move that builds the player's King is right, and `line` holds one of them; the page shows the goal at once, offers no hints, says "That move does not build a King." after a wrong move, and after Show solution "This is one winning move; there may be others." (`puzzleAnyWin` in src/puzzles.js) |
| `level` | the lowest bot level that solved it (0 Beginner … 3 Hard, 4 none) |
| `nodes` | positions the shared solver visits to prove it without history (fresh table): the finer order within a band |
| `config` | `{size, firstPlayer, drawOnThreefold}` of the game |
| `moves` | the game's moves from the start up to the puzzle position, space-separated (FORMAT.md notation) |
| `source` | stored game id and ply, `<run>/<n>@<ply>` (DATA.md) |
| `engine` | git commit (12 hex digits) of the code that built and proved the file |

A puzzle is the move list from the start because Ko and repetition depend on history; the page replays it through the
engine.

## Verification (`npm run puzzles:verify`)
Every run first checks the served set as a whole (`servedIssues`; no solving, so always complete, and `npm test` does it
too). It fails if:
- a served puzzle (all bands) is not in `puzzles/verified.json`, the record of the full audit, or was changed since, or the
  record was made by other rules than today's (`auditRules`: raise `DEFEND_RULES_VERSION` or `AUDIT_VERSION` with a rule);
- a withdrawn puzzle is still served, in a rush pool, or the daily puzzle of a day after its withdrawal;
- a scheduled daily puzzle does not exist.

Then it checks every Beginner puzzle (`puzzles/beginner.json`; see "Beginner puzzles", "Verification").
Then it re-proves every puzzle in `puzzles/classic.json` and fails otherwise: the moves replay, the id is the hash, it is not blocked, ids and
positions (up to the board symmetries) are unique, the stored moves stop exactly at the puzzle position (their number
is the source ply), a win's line has 2N − 1 plies, and the solver gives the same answer under both kinds of history
(the same N or M, the same main line, unique steps). Then the **reference check** (next section) must confirm it too.
A Defend puzzle must also pass the Defend rules B and C (above); `--no-defend-rules` skips them. For every puzzle it
checks, the **judge** must agree with the solver (`scripts/puzzle-judge.mjs`): at every step of the line the page's own
code (`PuzzlePlay`) accepts exactly the solver's correct moves, and the game and the line replay with the rules settings
a player gets.
`--threads T` runs on several threads; a full run writes `docs/puzzles/verify.json`. `--sample N` checks a random
sample (seeded by the date, or `--seed`); CI runs 20 a day on 4 threads. `--no-reference` skips the reference check.
Positions that are the same only up to the colour swap are reported, not failed (the first set may hold such pairs;
the build never adds one).

`npm test` checks only what is fast: every shipped puzzle's moves replay from the start and stop at the puzzle's ply
(nothing of the game after it is stored), its side is to move, a win's line has 2N − 1 plies and ends with the
solver's King on its last ply and not before, a defence is one move (in Expert 3 or more, each proved by itself); the reference and the solver agree on a fixed
sample of game positions; the reference confirms three fixed puzzles and rejects wrong claims (a wrong N, a changed
line, a wrong saving move); the first set's ids are all still shipped or blocked (test/puzzle-reference.test.js). The
Defend rules (test/puzzle-defend-rules.test.js): a fixture whose only move still loses by force in 5 is rejected under
B (the solver proves the King in 5), a held fixture at 53 % is accepted, a cap exactly at its chance passes and just
under fails C, every removed Defend puzzle is blocklisted with a reason, and a sample of three shipped defences passes.

## Audit (`npm run puzzles:audit`)
The check of **every** puzzle by **every** rule, for when a rule or a check changes, or puzzles are added. What it found in
December 2026: `docs/puzzles/audit-2026-12.md`. Per puzzle, in this order (the first failure counts):

| Rule | Puzzles | What must hold |
|---|---|---|
| data | all | fields, id = hash of rules and moves, not withdrawn |
| replay | all | the game and the line are legal from the empty board with the player's rules (Ko, repetition draw), the game stops at the puzzle position, the scripted replies are legal |
| win | Win | a King in exactly N, one winning move at every step, the replies are the best defence: solver (with and without history) and reference |
| A | Defend | exactly one move avoids a forced King within 4: solver and reference |
| B, C | Defend | "does the saving move really hold?" above |
| beginner | Beginner | at least one King-making move, the stored one among them, "obvious" |
| judge | all | the page accepts exactly the solver's moves at every step (Beginner: every King-making move) |

It takes long, so it is resumable: results go to a folder in a checkout of a `data/...` branch, pushed every 10 minutes
with `--push`; the same command goes on where it stopped. A result counts only for the same puzzle data and rules.

    git worktree add ../audit-data data/puzzle-audit-1
    npm run puzzles:audit -- --out ../audit-data/audit --threads 4 --push
    npm run puzzles:audit -- --out ../audit-data/audit --pass shared --threads 4    (optional: src/solver.js, no King within 5)
    npm run puzzles:audit -- --out ../audit-data/audit --report     (numbers, docs/puzzles/audit.json)
    npm run puzzles:audit -- --out ../audit-data/audit --apply      (withdraws the failures, writes puzzles/verified.json)

One puzzle, with everything about it: `npm run puzzles:inspect -- <id>`.

## Withdrawing a puzzle
A faulty puzzle is withdrawn, never just deleted: its id, the reason (`reasons`), the day (`withdrawn`) and the whole puzzle
(`defendRemoved`, `removed`) stay in `puzzles/blocklist.json`, and the id is never used again.

    npm run puzzles:withdraw -- --ids <id>,<id> --reason "why"      (by hand; the audit's --apply does this itself)
    npm run daily:schedule -- --replace-withdrawn                   (days after today get another puzzle; today and past stay)
    node build.mjs
    npm test
    npm run puzzles:verify -- --sample 20

What it means for players:
- **Menu, bands, rush pools, server**: all are made from `puzzles/classic.json` and `puzzles/beginner.json`, so the puzzle is
  gone from each. A stored Survival run that stood on it goes on with another puzzle and keeps its score.
- **Old links** (`#puzzle/<id>`): a window says "This puzzle was withdrawn because it was faulty" and its button leads to the
  Puzzles screen (`puzzleWithdrawn`; the page carries the withdrawn ids, so it works offline; `npm run test:e2e:withdrawn`).
- **Leaderboard**: points already earned stay (they were added up when the puzzle was solved). A new solve is refused
  (`NO_SUCH_PUZZLE`). The puzzle's own records go when its puzzle object next wakes up.
- **Progress** ("solved x of y"): counts only puzzles that exist, so both numbers get smaller by the withdrawn ones.
- **Daily**: streaks count days, not puzzles, and stay. A past day whose puzzle is withdrawn opens the fallback pick.

## Independent reference check (`scripts/puzzle-reference.mjs`)
Why: the miner, the build, the verifier and the page all use `src/solver.js`, so a bug there would be agreed with
everywhere (the task mentioned an earlier "King in 4" that was really in 5 and had a step with alternatives). The
reference shares no code with it: no search interface, no move codes, no Ko or repetition logic of its own. It takes
every move from the engine's `legalMoves` and runs a plain exhaustive minimax. Since the Expert band it makes the moves with a
short copy of its own (the engine checks each move against all legal moves again, which cost most of the time) and compares the
result with the engine's `applyMove` on the first 64 moves of a check and on every 64th after that; a difference stops it. Its only speed-ups never change an answer: a memo whose key holds everything the game
tree depends on (board, side to move, the position before the last move for Ko, and the repetition counts that can
still matter: no disk leaves the board in Classic, so only earlier positions with the same number of disks can come
back), playing only moves that make a tower of six or more when looking for a King at once, and trying first the move
that decided the last node of the same kind (first the one after the same move). About 5 times faster than before, with the same
answer on all 3,716 positions compared.

What it confirms:
- **Win**: the side to move forces its King within N and not within N − 1; at every one of its turns along the stored
  line exactly one legal move wins within the moves left, and it is the stored one (the last turn too); every stored
  reply is legal and a longest defence (after it the solver still needs all its moves); the line ends with the King on
  its last ply.
- **Defend**: the side to move has no King of its own at once; after the stored move the opponent has no forced King
  within 4 of its moves, and that move is not itself a forced King of the defender within 4; every other move loses
  within 4 opponent moves, and the slowest loss takes exactly M plies. In an Expert puzzle: at every step.
A position with no legal move stops it (the puzzle is then not confirmed); if the fast move order met one, the check is made once
more in the engine's own order, which decides. It takes about 0.01 s for a short win and
1 to 40 s for a defence of 8 plies.

## Difficulty
Each bot level (Beginner, Easy, Medium, Hard; `src/bot.js`) plays the solver's side with the same budget, 100 000
positions per move on the virtual clock (BOT.md), with seeds 1, 2 and 3. A move counts when the page's own check
accepts it, and the defender answers as on the page. The puzzle's `level` is the lowest level that solves it with at
least 2 of the 3 seeds, or 4 if none does.

Score = level + 0.75 × (N − 1) for a win, level + 0.5 × (⌈M/2⌉ − 1) for a defence (the player finds one move
there; the horizon makes it harder, but less than finding several moves). Bands: **Easy** up to 1.5,
**Medium** up to 3, **Hard** above. Within a band: by score, then by `nodes` (the solver's proof size: a bigger proof
tree means more to see), then fewer legal moves first.

## The page
"Puzzles" on the front page opens the puzzle screen on the normal board, with the normal move input.
Opening animation (December 2026): a puzzle opened from the front page, Next, a link or Back first shows the position
one move earlier ("White to move"), then after 0.7 s the opponent's last move with the usual move animation (the
disks drop in), and only then takes input; a tap or a key skips it, reduced motion leaves it out, and Try again
(after a wrong move or after solving) never plays it. The puzzle position itself has no last-move highlight (players
took the highlighted square for a hint); after the first move the last move is marked as in games. The "puzzle
opened" time for the leaderboard starts when input starts.
At first only whose turn it is is shown ("Red to move"); the goal ("build a King in 2 moves", "find the only move that
does not lose") appears after the first **Hint**, or once the puzzle is solved or its solution shown. A right move stays and the defender's best reply follows after a short pause; after the last move, "Solved".
**Move list** (December 2026, second batch): the list starts with the opponent's last move, labelled "Opponent's last
move", with its colour disk and its move number in the game; selecting it shows the puzzle position. It stays at the
top while the puzzle goes on, and the puzzle's moves follow, numbered as in the game. Earlier moves of the source game
are not shown. On phones the Moves strip shows it at the start.
**Ko note**: a destination that only the Ko rule forbids (for example taking the one disk the opponent just moved
straight back) gets a dashed red frame with a "no entry" sign, and tapping it says "Not allowed: the Ko rule forbids
going back to the position before your opponent's last move." The page finds these by comparing the legal moves with
the moves that would be legal without the Ko information; the rules are unchanged (also in games and on the analysis
board).
**Status line** (December 2026, second batch): instead of a message that faded after a few seconds, the puzzle panel
(on phones the panel under the board) has a line that stays until the next action: "✓ Correct so far" with "Your right
moves: N" (green) after a right move, "✗ Not the right move" (red) after a wrong one. A mark and words, not colour alone.
It never says how many moves the puzzle needs (the goal stays hidden until a hint).
A wrong move stays on the board and the opponent's best answer is played, with "That move has a good answer." (neutral:
it does not give the goal away); see "Wrong moves" below. Hint, two steps: the first shows the goal; **Second hint** highlights the tower the solution starts from (or says
to place a disk). "Solved at the first try" allows the first hint (the goal used to be shown from the start) but not
the second hint or the solution. Show solution: plays it through; the puzzle then does not count as solved. Skip,
Next, Try again. Difficulty choice (Beginner, Easy, Medium, Hard, Expert; Beginner: see "Beginner puzzles"); puzzles come easiest first, unsolved ones first.

**Your side** (December 2026): the puzzle panel (on the right; on phones the panel under the board with the disks in
hand) is tinted in the colour the player plays, reddish for Red and whitish for White, with a stripe of that colour, and
says it in words: "You play Red" / "You play White". The player's own row of disks in hand is marked the same way, with
a "You" tag. The colour is never the only sign (the words are there), the tints are light enough to keep the text's
contrast, and none of it tells the goal.

**The result** (December 2026): when a puzzle is solved, or its solution has been shown to the end, the result card
("Solved", "Solved at the first try.", "Solution shown") appears over the board once. **View board** closes it for this
puzzle: stepping through the moves never brings it back. Instead a compact result bar under the board (beside it on a
phone held sideways; never over the board) shows the result and keeps the card's actions: **Next**, **Try again**,
**Analyze this position**, **Leaderboard** (on the site) and **Show result**, which reopens the card. While the puzzle is
over the move panel keeps only the step buttons (on phones they replace the puzzle's buttons in the control bar). Try
again starts afresh, so the card shows once more after the next solve. **Analyze this position** opens the analysis
board on the puzzle position only (ANALYSIS.md, "From a puzzle"): no solution and nothing of the source game. There,
**Back to puzzles** (and the browser's Back button) returns to the same puzzle screen as it was: the result bar (the
card is not shown again), the progress and the moves, without the opening animation. Review mode (`?review`) behaves the same.
On that board **Play on from here** starts a game against the computer from the puzzle position or a variation; the source
game stays hidden (ANALYSIS.md).

A move is checked with the shared solver: any move that still wins within the moves left is right (with the
uniqueness rule above that is the main line's move except at the last step), and off the main line the defender's
reply is the solver's best defence. Measured: median 0.3 ms per check, slowest 176 ms (Node 22 on a loaded 4-core
machine, every legal first move of every win puzzle); a check stops after 3 million positions and then counts as wrong
("could not be checked in time"), which never happened in the measurement.

### Wrong moves
A move that is not accepted is not taken back. `puzzleRefutation` (src/puzzles.js, the shared solver) finds the
opponent's answer, which is played on the board as usual:
- **Win puzzle** (the player has `left` moves): a reply after which the puzzle's side has no forced King within
  `left - 1` moves. Preferred, in this order: a reply that builds the opponent's King at once; one after which the
  opponent forces a King itself (within 2 of its moves, fewest first); one after which the puzzle's side cannot win even
  within `left` moves (when `left + 1 <= 4`); else the first refuting reply in move order. The search first finds one
  refuting reply (the whole budget may go to this), then spends at most a quarter of the budget on each of the better
  choices, so a hard position still gets a good answer quickly.
- **Defend puzzle**: the first move of the opponent's shortest forced King (within 4 of its moves).
- A move that **wins, but not in the fewest moves** (checked when `left + 1 <= 4`): no answer; "That move wins too, but
  not in the fewest moves."
- A move that **ends the game** (builds the opponent's King, or a repetition draw): "That move ends the game."

Then **Try this move again** (also Enter; December 2026) goes back to the position before the wrong move with the
right moves before it kept (`PuzzleSession.backToPlay`), so a mistake at the third step does not mean replaying the first
two; **Restart puzzle** starts the puzzle from its position again. On the first step there is nothing to keep, so only
**Try again** (also Enter) is offered, as before. Either way the wrong move still counts in `attempts` and against
"Solved at the first try"; nothing else changes. The scoring rules, unchanged: "Solved at the first try" means no wrong
move, no second hint and no solution (the first hint, the goal, is allowed); the progress keeps the puzzle as solved
(unless its solution was shown), the wrong moves (`attempts`) and the most hint steps; leaderboard points (Easy 1,
Medium 2, Hard 3, Expert 5) need a solve with at most the first hint and count only the browser's first result on the puzzle
(wrong moves do not take points away; they only rank results and fill the statistics). There is no streak. Hint, Second hint and Show solution stay available (the second hint and the
solution first go back to the position before the wrong move), and the history buttons step through the moves.

The page runs the search in the bot's Web Worker (message `refute`), so it never freezes: a small waiting sign after
0.5 s; after 3 s the worker is stopped and the page shows "That is not it. Try again." with Try again. Without workers
it runs on the page with a budget of 200,000 positions. Measured (every puzzle, about four wrong moves at each of the
player's steps of the main line, 2,084 moves): an answer for all of them, median 0.7 ms, 99% under 110 ms, slowest 614 ms
(Node 22, a defend puzzle of 8 plies); the same move took about 510 ms in headless Chromium. `test/puzzle-refute.test.js`
checks a sample of answers independently (legal by the engine, refuting by a naive minimax for one move ahead, else by a
separate solver).

Progress stays in the browser: `turrifex.puzzles.v1` in localStorage, `{solved: {id: true}, attempts: {id: wrong
moves}, hints: {id: steps}, band, chosen, bad: {id: true}}` (`chosen`: the player picked the band; see "First visit" in
"Beginner puzzles"); hints is the most hint steps ever used on the puzzle (0 none, 1 the
goal, 2 the tower, 3 the solution shown; `PUZZLE_HINT_STEPS` in src/puzzles.js), and a solved puzzle without hints gets 0,
for later features. "Reset progress" forgets solved puzzles, attempts and hints. No account, no analytics.
Milestone 14 adds `token` (the browser's random puzzle token) and `sent` (puzzles whose result went to the server);
Reset progress keeps both.

### Who else solved it, and the leaderboard (milestone 14)
On the site (not in the offline file) the page tells the server when a puzzle is opened and when it is finished
(solved, or Show solution), with the moves; the server replays them through the same check the page uses and ignores
anything else. Only after finishing does the panel show "You and N others solved this puzzle", the names of up to 10
recent solvers (each with Report), the share who solved it without a hint and how many gave up (a number, no names).
The Leaderboard (button in the puzzle panel and on the result card) has This week (from Monday 00:00 UTC) and All time:
Easy 1, Medium 2, Hard 3, Expert 5 points (Beginner 0: `LEADERBOARD_POINTS` in src/puzzle-results.js is the one table), once per puzzle, for a solve with at most the first hint, and only for the browser's
first result on the puzzle (so a puzzle whose solution was seen, or which was solved with the second hint, never gives
points later). Settings: "Show my name in puzzle lists", "Delete my puzzle results". Server side: ARCHITECTURE.md and
PROTOCOL.md. Addresses: `#puzzles` opens the screen, `#puzzle/<id>` one puzzle (works with static hosting and the
offline file).

## Daily puzzle (milestone 18)
One puzzle per UTC day, the same for everybody: the front-page card "Daily puzzle" (number, state, streak, countdown),
the "Daily puzzle" button on the Puzzles screen, `/daily` on the site and `#daily` in the offline file. Daily #1 is
2026-12-21 (`DAILY_LAUNCH_DAY` in src/daily.js). The puzzle opens on the normal puzzle screen with a "Daily #N" label,
unlimited attempts (no Skip), the usual hints and result rules (the goal stays hidden until the first hint).

**Schedule** (`puzzles/daily.json`, `npm run daily:schedule`, scripts/daily-schedule.mjs). `{v, seed, days: {date: id}}`,
made from the current verified set without blocklisted puzzles, deterministic (seed `turrifex-daily-1`):
- difficulty by weekday: Monday and Tuesday Easy, Wednesday to Friday Medium, Saturday and Sunday Hard;
- at most two Defend puzzles in a Monday-to-Sunday week;
- no puzzle again before every puzzle of its band has been used once;
- never two puzzles from the same source game within 30 days.
- never a Beginner puzzle (`dailyEligible` in src/daily.js: Easy, Medium and Hard only; the script reads only
  `puzzles/classic.json` anyway, and the fallback pick below skips Beginner too). The Easy days stay Easy.
Running the script only appends days after the last entry (and never for today or earlier): published days never
change. It fills up to 365 days ahead (`--days`, `--today` for tests). `npm run check:launch` warns when fewer than 60
days are left, and when a scheduled puzzle has left the set. If a date is missing, or its puzzle is not in the set any
more, the day falls back to a pick by a hash of the date within the weekday's band (`dailyFallbackId`), so the feature
never breaks.

**The day.** `GET /api/daily` gives `{day, number, id, now, secondsLeft}`. The page takes the server's time once and
then counts on the browser's monotonic clock, so a phone with a wrong clock, a wrong time zone or a clock that jumps
still gets the right puzzle and countdown. The offline file uses the device clock (UTC) and the schedule embedded at
build time (the last 730 days of the file); a puzzle that is not in the offline set falls back as above.

**Solving time.** From the moment the puzzle can be played (after the opening animation, or right away with reduced
motion) to the winning move, on the monotonic clock, paused while the tab is hidden, while the puzzle is not on screen
(another screen, the analysis board) and after the end; time spent on Try again on the same day adds up. Only the
first finish of the day counts. "First try": no wrong move, no second hint and no Show solution before the solve.
Solved after Show solution counts as not solved.

**Opening it again** (December 2026, fourth batch). Once the day is finished in this browser, the daily puzzle opens in its
finished state instead of at the start (`PuzzleSession.showFinished`): the stored solution line on the board at its last
position and in the move list, the result bar (solved, first try or not, the time, the streak, the countdown to the next
puzzle), the fastest solvers with the own row highlighted, Share result, Try again and Analyze this position. The same after
Show solution, as "Solution shown". The line shown is the stored solution, also when the player won another way.
- **Try again** is practice (the panel says so): the board goes back to the puzzle position; the recorded result, the
  streak and the day's leaderboard stay, and nothing of it is sent as a daily result (`puzzleView.practice`).
- Somebody who has not finished the day sees neither the solution nor the leaderboard.
- The state comes from `turrifex.daily.v1`. If that record is missing but the browser still has its puzzle token, the page
  asks `POST /api/daily/stats` once and takes over the browser's own result (`dailyAdopt`: first try and time; at most
  1.5 s of waiting).
- **Cleared browser data** removes the token too. The server cannot recognise the browser then: the puzzle opens as new,
  the streak is 0, and a solve counts as another player's (the old entry stays on the day's list, not highlighted).
- Own arrows and circles work on puzzles too, not in Puzzle Rush (ANALYSIS.md); a move clears them.
- Ordinary puzzles still open at their start position even when they were solved before (only Next skips solved ones).

**Streak** (browser only, `turrifex.daily.v1`): consecutive UTC days with the daily solved. Today unsolved does not
break it until the day ends; a missed day resets it. The day comes from the server's clock (above), so changing the
phone's clock or time zone neither breaks nor fakes it. Records older than 400 days are dropped; a streak running
through them is kept as one number. Longest streak is kept too.

**Stats and fastest solvers** (on the site, after finishing): solvers of the day, first-try solvers, the 10 fastest
first-try solvers who show their name (names.js rules, Report next to each), and your place. The server replays the
moves with the shared solver and refuses wrong solutions, a second result from the same browser that day, and solves
faster than 3 s plus 1.5 s per further move of the player (`DAILY_RESULT_MIN_MS` in src/daily-results.js), measured
by the page and by the server (open to result, with 5 s of tolerance; the time shown is at most the server's own
measurement plus 5 s).
Results are accepted for the day itself and 30 minutes after it. Server side: ARCHITECTURE.md, PROTOCOL.md.

**Share result.** After the solve, "Share result" opens the phone's share menu (Web Share API) or copies to the
clipboard on computers: "Turrifex Daily #123: solved on the first try in 0:42, streak 7" and the `/daily` link. No
moves, no goal.

**Link previews.** The page has Open Graph and Twitter card tags; the Worker fills them in for `/` and `/daily`
(absolute addresses, the visitor's language, "Turrifex Daily puzzle #N"), worker/preview.js. The picture
`static/og/turrifex-1200x630.png` is made by `npm run og:image` (the page's board and the Turrifex title font) and
committed. Game pages `/g/<id>` have no preview tags and stay noindex.

Browser check: `node build.mjs && npm run test:e2e:daily` (card states, solve, share text, stats, phone sizes).

## Puzzle Rush
Leaderboards: "Rush leaderboard" below. Two modes (src/rush.js): **3 minutes**, as many quick puzzles as possible against the clock, described first, and **Survival**,
no time limit (its own section below).

**Pool.** Only quick puzzles: a Win with at most 2 of the player's own moves (`n` ≤ 2, `RUSH_MAX_WIN_N`) and a Defend
puzzle (always one move). Ordered by id within a band, so the page and a server get the same pool from the same file.
In the current file (2,593 puzzles without Expert, which is never in the 3-minute mode):

| Band | Win (n ≤ 2) | Defend | Rush pool |
|---|---|---|---|
| Easy | 272 (n = 1: 17, n = 2: 255) | 466 | 738 |
| Medium | 0 | 466 | 466 |
| Hard | 0 | 161 | 161 |

Every band has at least 150, so the standard was not lowered. Medium and Hard have no quick wins at all (their wins
are wins in 3 and 4), so in those bands a rush is all Defend puzzles. Hard is the thinnest (161).
`test/rush-pool.test.js` checks these numbers.

**A run** (`RUSH_RULES`, `RushRun`):
- **3 minutes, 3 strikes.** The clock is the monotonic clock (`performance.now`) and has no pause: it runs on while the
  tab is hidden or another app is in front. A move after the time is up does not count.
- **3-2-1 countdown** first (3 s). The first puzzle is already drawn, under an opaque cover, and the move list stays
  empty, so it cannot be studied before the clock starts.
- **Ramp** (by correct answers, not by puzzles seen): the first 5 correct answers are Easy, answers 6 to 14 Medium, and
  from the 15th on Hard (`mediumFrom` 5, `hardFrom` 14: the band of the next puzzle after that many correct answers).
  A strike does not move the ramp. Before the ramp come the warm-ups ("Beginner puzzles" below), which it does not count.
- **Order and no repeats.** Each band's pool (ordered by id) is shuffled with the run's seed (mulberry32, Fisher-Yates,
  one generator per band) and taken from the front, so a puzzle never comes twice in a run. If a band runs out the run
  goes on with the next band (Easy → Medium → Hard, Hard → Medium → Easy); with every band used up it ends ("No more
  puzzles"). The sequence depends only on the seed and on which answers were right, so a server could replay it.
- **A move**: the shared solver checks it, as on the Puzzles screen. A win in 2: after a right first move the
  defender's best reply comes after 0.2 s, then the second move. A solve scores 1 and the next puzzle comes after
  0.25 s. A wrong move is a **strike**: the wrong move is not shown; the right move is played on the board with the
  last-move frame and named in the status line ("Strike! The right move was c5-c2") for 0.9 s (`revealMs`), then the
  next puzzle. The third strike shows the right move too, then the end screen.
- **No hints, no skip, no pause, no Analyze.** No opening animation (the opponent's last move is in the move list, on
  wide screens), the drop-in of a move lasts 0.12 s instead of 0.28 s (none with reduced motion).
- **The goal is shown at once** ("Red to move: find the only move that does not lose"): a rush has no Hint button, and
  a guess at what is asked would cost seconds. The Puzzles screen still hides it until the first hint.
- **The top bar**: the time left (a clock icon and m:ss, underlined and red in the last 10 seconds), the score and the
  strikes (one circle per strike, filled with ✗ when used, and "1/3"; for screen readers "Strikes: 1 of 3"). Fixed
  height, tabular digits and fixed widths: the browser test checks that the bar and the board do not move while the
  clock ticks, between puzzles or after a strike. On phones the status line keeps the height of three lines (the
  longest goal, in Hungarian or Spanish on a 320 px screen), so the board stays put there too.
- The screen stays on during a run (Screen Wake Lock, where the browser offers it).

**End screen**: why it ended ("Time's up", "Three strikes", "No more puzzles"), the score, "New personal best!" or the
personal best, the accuracy (correct answers of all answered puzzles, rounded down: "66% (2 of 3)"), **Play again**,
**Share result** and **All puzzles**. Under the numbers, **Your puzzles**: one box per puzzle of the run, in order
(warm-ups included), with its number and ✓ or ✗; each box is a plain link to that puzzle's normal page (the full
address, `<site>/?from=rush#puzzle/<id>`) that opens a **new tab**, so the results stay where they are and the puzzle can
be studied, tried again and shared (44 px boxes; the row scrolls after about three rows). No click handler touches the
boxes: Ctrl or middle click, a long press and "copy link" are the browser's own. Share result uses the phone's share menu (Web Share API) or the clipboard:
"Turrifex Puzzle Rush: 12 solved in 3 minutes, 86% accuracy" and the link `/#rush`; no puzzle, no move.

**The puzzle the time ran out on** gets one more box after the last result: grey, with its number and no mark ("Puzzle 8,
not finished" as label and tooltip), the same size and the same kind of link. It is `unfinished: {id, band}` in the result
and in the stored last run, apart from `puzzles`, so it counts nowhere: not in the score, the accuracy, the strikes, the
best, the number of runs or the share text (and it is never sent to the server). When:
- only if the run ended by time while a puzzle was on screen without an answer (also after right moves of a longer one);
- not after three strikes, not when the time ran out while the right move was shown after a strike or in the pause after a
  solve (no new puzzle was shown), not if the page slept from the countdown to the end, never in Survival (no time limit).

**Solved before the time ran out**: the run's clock is read at the moment the last move of the solution is made (the click or
tap that completes it), before the page checks and draws it. Less than 3:00.000 since the end of the countdown: solved, even
if the end screen comes a moment later. At 3:00.000 or later: too late, the puzzle is unfinished. A wrong move follows the
same rule (before: a strike; after: unfinished).

**Back to the results**: the end screen has its own address, `#rush/results`. The run is stored when it ends (`last`
below), and the address draws the end screen from it, so the results are still there after a reload, with the Back
button and in another tab. Ways to it:
- **Last run (mode): N** on the Puzzles screen, once there is a run (on phones below the board). The mode is in
  the words: "Last run (Survival): 30".
- **Back to rush results** on a puzzle page opened from a box. The mark `?from=rush` in the address decides it, nothing
  remembered, so it works in a new tab. It stands in place of the Puzzle Rush row, so the board does not move. The next
  puzzle, and any puzzle from the menu, has no mark and no button; neither has a browser without a stored run (somebody
  who was sent the link).

Only the last run is kept: after another rush, every way leads to the newer one. Behind the card is the run's last puzzle
that the page knows without loading a file. Without a stored run, `#rush/results` opens the Puzzles screen with a note.

**Personal best and last run**: in the browser only, `turrifex.rush.v2` ("Survival" below), each best
`{score, accuracy, day} | null`; `last` = `{mode, score, strikes, answered, accuracy, puzzles: [{id, band, right}], unfinished?: {id, band}, reason, ms, best}`
(`rushKeepLast`, `rushLast`; the record is read again when another tab changed it) (`rushRecord`, `rushKeepBest`): a higher score replaces it, a tie keeps the earlier one, a score of 0 is no best.
A run the server started also has `run` (its id) and `ranked`. A local run is never sent (the Privacy Policy lists the key).

**Entries**: the front page box **Puzzle Rush** (with the bests once there are any: "Best: 12 (3 minutes) · 30 (Survival)"), the **Puzzle Rush** button on the
Puzzles screen (the same bests), and the address `#rush`: all lead to the start screen (also in the offline file, which has
only the embedded puzzles: 128 of its 191 are quick, Easy 65 and Medium 63, no Hard, so an offline rush stays in
Medium after the 15th correct answer and could end with "No more puzzles").
The site loads all three band files before a run starts.

Tests: `test/rush.test.js` (the ramp, the seeded generator and order, no repeats and the same sequence from the same
seed and answers, the countdown, the clock with injected time and no pause, time up, strikes, the end-screen numbers,
the personal best, the share text and six-language parity), `test/rush-pool.test.js`; in a browser
`npm run test:e2e:rush` (`scripts/e2e-rush.cjs`: entries, countdown cover, the top bar and the board not moving, a
strike shown under a second, time up while the clock is moved on as by a hidden tab, three strikes, the end screen,
Share result, 44 px targets, phones at 320, 360, 393 px and sideways, Hungarian), and `npm run test:e2e:rush-results`
(`scripts/e2e-rush-results.cjs`: Chromium, Firefox and WebKit, desktop and phones: a box opens a new tab, Ctrl and middle
click, the results tab unchanged, a reload, Back, Last run, Back to rush results only on pages opened from a rush), and
`npm run test:e2e:rush-unfinished` (`scripts/e2e-rush-unfinished.cjs`: the grey box, when it appears and when not, a solve
at the last moment, nothing sent, the layout of the boxes on desktop, 390 and 360 px, six languages).

### Survival (the second mode)
No time limit; the run ends after 3 strikes. Rules in `RUSH_SURVIVAL_RULES`, the same `RushRun` as the 3-minute mode,
whose rules, pool, order and score are unchanged (a recorded run in `test/rush-survival.test.js` guards them).

**Choosing.** `#rush` is a start screen with two buttons, "3 minutes" and "Survival", each with its personal best. The runs
have addresses of their own: `#rush/3min` (its countdown starts at once, as `#rush` did before) and `#rush/survival`.

**Pool.** The whole proved file, since nothing is too slow without a clock:

| Band | Puzzles | Long ones | Share in the pool | Share when drawn (weight 1.5) |
|---|---|---|---|---|
| Easy | 966 | 228 | 23.6% | 31.7% |
| Medium | 966 | 500 | 51.8% | 61.7% |
| Hard | 661 | 500 | 75.6% | 82.3% |
| Expert | 410 | 410 | 100% | 100% |

Long (`rushIsLong`): a Win with 3 or 4 own moves, or a Defend puzzle with more than one own move. The Defend
puzzles of the second kind are the Expert band, all of them; in the other bands (1,093 defences of one move) every long
puzzle is a Win.

**Longest possible run**: 3 warm-ups + 3,003 = **3,006 puzzles**. Then the run ends with "You cleared the whole pool!" (also
if one or two were missed on the way).

**Ramp** (correct answers after the warm-ups, as in the 3-minute mode): Easy until the 10th, Medium until the 25th
(`mediumFrom` 10, `hardFrom` 25), Hard until the 40th (`expertFrom` 40), then Expert; with the 3 warm-ups that is a score of
13, 28 and 43. When Expert is used up the run goes on with Hard, then Medium, then Easy. A run stored before the Expert phase
existed keeps the puzzle on its board and then follows the new ramp. Warm-ups score by `WARMUP_COUNTS_IN_RUSH_SCORE`.

**Weighted draw** (`rushWeightedOrder`). At every draw a long puzzle has the weight `LONG_PUZZLE_WEIGHT` = 1.5, a short one 1,
without replacement, from the run's seed (one generator per band). The weight is on the **odds** against a short puzzle, so
the share grows by less than 1.5 times (table: "share when drawn"). Only +, * and < are used, no logarithm, so every browser
and a server get the same order from the same seed. Simulated runs (1,000 seeds per line; a player who solves every puzzle
with the same chance):

| Chance to solve | Average score | Long puzzles in the run |
|---|---|---|
| 70% | 7.0 | 24% |
| 80% | 11.9 | 32% |
| 90% | 26.9 | 49% |
| 95% | 56.3 | 63% |

**A strike.** The run goes on by itself: the right move is shown for `STRIKE_REVEAL_MS` = 1500 ms, then the next puzzle comes. A
click, tap or key skips it and does nothing else; the second click of a double click (within 0.25 s) does not skip. After a
mistake later in a long win the move shown is the right one in that position, not the first move of the solution.

**Time.** Counted up, as information: only while the page is in view (not with the tab hidden or the page closed). The end
screen shows the time played, the average per puzzle and the time of each one; the time a right move is shown after a strike
counts as played, not for a puzzle. No countdown, no hint, no skip, no pause.

**Reload and leaving.** The run is stored in this browser (`turrifex.rush.survival.v1`: seed, time, puzzle on screen, answers;
`RushRun.save`, `rushSavedRun`, `RushRun.restore`) when it starts, after every answer and **before** the right move is shown, so
a reload resumes the same puzzle with the same strikes. A long win starts again from its first move. Leaving for another
screen keeps the run: the start screen offers "Go on: 12 solved, strikes: 1 of 3", and "Drop this run and start a new one",
which asks first; a dropped run counts nowhere. With the run open in two tabs, the tab that is behind takes over the stored
run instead of overwriting it. Somebody who edits the browser's storage can still cheat; it is only their own best.

**Results.** During the run a strip shows a box per puzzle (three rows beside the board, one row under it on phones, fixed
height, scrolls inside, newest in view). The boxes are not links until the run is over; then the end screen's boxes are.

**Stored**: `turrifex.rush.v2` = `{v: 2, best: {time, survival}, runs: {time, survival}, last?}`, `last` with its `mode`. As long as
there is no version 2, version 1 is read and its best becomes the 3-minute best; the old key is left as it is.

**Leaderboard**: "Rush leaderboard" below. A Survival run counts if it ends within 3 hours of its start.

Tests: `test/rush-survival.test.js` and `npm run test:e2e:survival` (`scripts/e2e-survival.cjs`: desktop and phones, all
languages at 320 px).

### Rush leaderboard
Four boards: each mode has **This week** and **All time**. `src/rush-board.js` holds the rules shared by the page and the server,
`server/rush-check.js` the check of a run, `worker/rush-host.js` what the Durable Object does (PROTOCOL.md, "Puzzle Rush
leaderboard"). The way a run is played and scored on the page is the same as before.

**The week** is the UTC week, Monday 00:00 to Sunday 24:00; the window counts down to its end. A run counts for the week in
which its result reaches the server.

**Who is a player.** A browser's anonymous puzzle token (the one of the puzzle results). There are no accounts: somebody who
clears the browser's data or plays on another device is a new player. The server keeps only a keyed hash of the token. Every
player is on a board once, with the best result of that period and the guest name used in that run; an equal or worse run
changes nothing, the name included. The one exception: turning off "Show my name in puzzle lists" takes the name off the
player's entries (shown as "Name hidden"; the score stays), and turning it on again does not bring it back.

**The rank depends on the score only.** There is no tie-break of any kind: not the accuracy, not the time, not who was first,
not how the run ended. Equal scores share a rank and the next ranks are skipped (1, 2, 2, 4). Within a tied group the rows are
in alphabetical order, then by the player's hash, only so that the list looks the same at every request: **that order carries
no meaning**. The list has every player of rank 20 or better, so a tie at the edge is never cut, with a safety cap of
`RUSH_BOARD_ROWS_MAX` = 100 rows. A score of 0 is not listed.

**A run.** The page asks the server for a run; the server makes a random run id and the seed, notes its own time, and keeps
them. The page waits at most 2.5 s (`RUSH_BOARD_START_WAIT_MS`). Without an answer, in the offline file, or when the page has
other puzzles than the server (an old tab after an update: the two compare a fingerprint, `rushBoardSequence`), the run is
played locally, says **Not ranked** from the start, and only the personal best is updated. At the end the page sends the run id
and every answer (puzzle, moves, time, solved or missed); the puzzle the time ran out on is never sent.

**What the server checks** (`rushCheckRun`): it plays the same `RushRun` with its own seed. A run id works once, whatever the
result of the check. The puzzles must be exactly the first ones of that sequence (warm-ups, ramp, long-puzzle weight and Expert
band included). A solve must be the puzzle's stored solution, move by move: every shipped Win puzzle has exactly one right move at
every step ("Unique at every step"), so no solver is needed; the engine judges only the wrong moves and the Beginner
warm-ups, which accept any King. A miss must be a legal move that is wrong. The run must have ended, and nothing may follow the
third strike or the end of the time. The server counts the score and the accuracy itself.

| Time check | Value |
| --- | --- |
| 3 minutes: from the start to the result, by the server's clock | at most 180 s + 3 s countdown + 5 s grace = 188 s |
| Shortest solve (`rushBoardMinMs`) | 0.25 s + 0.25 s for each own move: 0.5 s for one move, 1.25 s for four |
| Times claimed in the run | not more than has really passed, with 1 s of tolerance |
| Survival | finished within 3 hours of its start |

The shortest solve is far below what a person needs, on purpose: a fast player must never be refused. A miss has no minimum (a
double click is an accident and gains nothing). A refused run stores nothing; the page says only "Not ranked".

**What this does not stop.** Without accounts, and with the solver in the page, a determined cheater can let the solver find the
moves in the browser's console and send them at a believable pace; or start again and again as a new player. The checks
stop casual cheating (typing in a score, sending a run twice, changing the puzzles, playing on after three strikes) and
impossible results, and nothing more. So the boards are for fun, not proof, and they are easy to clean: ADMIN.md, "Puzzle Rush
leaderboards".

**Cost.** CPU time of one check (`npm run rush:cost`; Node on a cloud machine in December 2026, the first check after a start /
later ones, reading the request not included): 3 minutes with 20 puzzles 6.7 / 0.7 ms, Survival with 100 puzzles 11.9 / 1.9 ms, all 3,006
puzzles 18.6 / 3.2 ms (its request: 140 KB, 6.5 ms to read). Cloudflare's machines may be slower. Limits assumed: 10 ms of CPU per
request on the [Workers Free plan](https://developers.cloudflare.com/workers/platform/limits/), 30 s by default in a
[Durable Object](https://developers.cloudflare.com/durable-objects/platform/limits/); whether the free plan's 10 ms also holds inside a
Durable Object is not clear from those pages. If a limit is hit, the request ends with an error: the run id is used up at most, no
board has changed (the check writes nothing, the boards are written after it), and the page says "Not ranked".

**Kept** (`src/retention.js`): weekly boards until 8 weeks after their week, all time the first 100 ranks (ties included), run ids
24 hours, the request counts per address hash an hour.

Tests: `test/rush-board.test.js` (weeks, ranks, the list), `test/rush-check.test.js` (the check, the page and the server get the same
sequence), `test/rush-server.test.js` (routes, limits, boards, retention, admin) and, in a browser with the real server code,
`npm run test:e2e:rush-board` (`scripts/e2e-rush-board.cjs`: the window and the end screen at 1280, 390 and 360 px, nothing moves
when the data arrives, all languages, the local run without a server, the offline file, the admin page).

## Expert puzzles
The band **Expert** (after Hard in the menu, with its own count) has defences in which **3 or more saving moves** have to be
found one after another (`PUZZLE_EXPERT_MIN`). They come from the chains of `docs/puzzles/defend-chains.md`: at each step one
move only avoids a forced King, the attacker answers, and the next step is again such a position.

**What is accepted.** Rule A at every step, with and without the Ko rule; rule B (Ko-aware, no forced King within 6 attacker
moves) after every saving move; rule C (the attacker's estimated chance at most 60 %) after the last one. The attacker's reply
is the "most testing" one of the study: of its sensible moves one that leaves the defender such a position again, the engine's
best of those. All of it is checked again by the audit, and every step by the independent reference solver.

**Stored form.** In `puzzles/classic.json` like every defence, with `band: "expert"`, the whole `line` (saving move, reply, saving
move, ...) as a multi-step win has it, `m` for the first step and `mSteps` with the M of every step.

**On the page.** As a win in several moves: only the saving move is right at each step, the stored reply follows, a wrong move
gets the opponent's answer, "Try this move again" goes back to that step. The panel counts the right moves so far and never says
how many are needed; the goal ("find the only move that does not lose") does not either.

**Where they are used.** 5 points (Hard 3); the server replays the whole line. Survival from the 40th correct answer. Not in the
3-minute rush, never a daily puzzle. The page carries the first ones offline (at most 12 KB, apart from the 50 KB of the other
bands).

**The current band**: 410 puzzles from 120,000 self-play games (`docs/puzzles/expert-build.json`); the chains of 20,000 of them were
known from the study and were proved again by today's rules. The mining took 6 h 25 min on 4 threads. Nine shorter puzzles were
replaced (1 Easy, 7 Medium, 1 Hard; 2 of them keep their id). Two candidates failed the audit and were left out.
The full check (`docs/puzzles/verify.json`) ran on 3,001 puzzles; the last two (`3dcf4956ab`, `2238ae5405`) were added after it and
checked by the same command on their own.

| Saving moves | Found (after overlaps) | In the band |
|---|---|---|
| 3 | 910 | 205 |
| 4 | 178 | 176 |
| 5 | 22 | 22 |
| 6 | 7 | 7 |

One puzzle per game at most (the longest chain of the game), no withdrawn one, and none that shares a position with another
puzzle, mirror images and swapped colours counted as the same. **Of two overlapping puzzles the longer one stays**, also when the
shorter one was already served: it leaves its band once the longer one has passed every check and is in the band (`replaced` in
`puzzles/blocklist.json`: old id -> new id; `replacedShorter` in the build report). Its old link opens the longer puzzle
(`puzzleReplacement`), without the "faulty" window. If both start at the same position they have the same id, so the puzzle
just gets longer, and who solved the short one keeps it as solved. The daily puzzles of the past and of today are never
replaced; for later days run `npm run daily:schedule -- --replace-withdrawn`. Defences of 3 saving moves that overlap nothing are
taken first, so a served puzzle leaves only for one the band needs. Defences of 3 saving moves are at most half of the band; every longer one
found is in it, except the two that failed. 15 of them come from a game that also gives a puzzle of another band, from another part of it.
Order: fewer saving moves first, then the smaller proof.

**Making more.** The mined chains and the results of the checks are on the branch `data/expert-chains-1` (never merged into main).
Every command goes on where it stopped.

    git worktree add ../expert-data data/expert-chains-1
    git fetch origin data/selfplay-cloud-1 && mkdir -p /tmp/sp && git archive FETCH_HEAD data | tar -x -C /tmp/sp
    npm run puzzles:expert:mine -- --out ../expert-data/expert --threads 4 --push --dirs /tmp/sp/data/selfplay-cloud-1,...
    npm run puzzles:expert:build -- --mined ../expert-data/expert --audit ../expert-data/audit --threads 4
    npm run puzzles:audit -- --out ../expert-data/audit --apply
    npm run daily:schedule -- --replace-withdrawn

Checks: `test/expert.test.js`, `test/expert-judge.test.js`, `test/expert-band.test.js`, `test/expert-audit.test.js`, and in a
browser `npm run test:e2e:expert`.

## Beginner puzzles
The band **Beginner** (formerly the Puzzle Rush "warm-ups", December 2026): a King in one move that is easy to see, and
**any** move that builds the player's King is right. It is the first band of the Puzzles screen (Beginner, Easy,
Medium, Hard), worth **0 points**, and the first `WARMUP_COUNT` puzzles of every Puzzle Rush run come from it.

**On the Puzzles screen.** Its own progress ("0 of 240 solved", with "No points" beside it), normal ids, the normal page
and address `#puzzle/<id>` (it can be opened, shared and linked like any puzzle; the Rush end screen links to it).
Because the data has `anyWin: true` (see "Stored form"), the page:
- shows the goal at once ("Red to move: build a King in one move (any King counts)");
- offers **no hints** (decided here: the first hint would only repeat the goal, which is already shown, and the second
  would point at the tower, which on these quiet boards is the answer itself; Show solution is still there);
- accepts every King-making move (`warmupIsWin`, no search) and after any other move says "That move does not build a
  King." (or "That move ends the game." if it builds the opponent's King), with the opponent's answer played as usual;
- after Show solution plays the stored winning move and says "This is one winning move; there may be others.";
- on desktop, a click on any disk of a tower takes the whole tower (as in Rush; the obvious King is a whole tower).

**Points and the server.** `LEADERBOARD_POINTS` (src/puzzle-results.js) is the one points table: Beginner 0, Easy 1,
Medium 2, Hard 3, Expert 5. A Beginner solve is kept in the browser only (the existing key `turrifex.puzzles.v1`, no version bump):
the page sends no "opened", result or visibility request for it (`puzzleResultCounts`), so it never reaches the
leaderboard, the puzzle statistics or "who else solved it". The Worker builds its puzzle set with
`puzzleResultServerSet`, which leaves out any Beginner (`anyWin`) puzzle, so a result sent by hand gets
`NO_SUCH_PUZZLE` and nothing is stored; `PuzzleHost` refuses one too (test/puzzle-results.test.js). Beginner puzzles are
never the daily puzzle (`dailyEligible`), so they never count for the daily streak.

**First visit.** A player who has not chosen a band yet starts in Beginner, and in Easy once 10 Beginner puzzles are
solved (`PUZZLE_BEGINNER_GRADUATE` in src/puzzles.js, `puzzleStartBand`); the switch happens when the Puzzles screen is
opened (Next stays in the band on screen). Choosing a band in the menu sets `chosen` in the progress, and from then on
the screen opens in that band. Progress saved before the Beginner band with any solved, tried or helped puzzle counts as
chosen, so returning players keep their band.

**Order within the band** (`rank`, `warmupRank` in src/warmup.js): most obvious first, by the things the "obvious" rule
itself looks at: fewer towers on the board first (the rule's quiet board), then more King-making moves (more ways to
find one), then a straight step before a diagonal one (for the stored move), then by id.

**King in one in the existing set** (counted 21 December 2026): **17** of the then 2,680 puzzles are Win puzzles with N = 1,
all of them Easy and all from the first set (the second set ships no wins in one: they were dropped as trivial; see
"How puzzles are shipped"). They are the ones `puzzleObviousKingInOne` did *not* call obvious (a trap, a knight jump or
a long slide), so they are poor Beginner puzzles. They stay in Easy with their ids (`test/rush-pool.test.js` lists them);
the Beginner band is a separate file.

**The "obvious" rule** (`src/warmup.js`, `WARMUP_RULES`, `warmupObvious`). A position is a warm-up when all of these hold:
1. the side to move can build its own King at once (a tower of 6 or more with its colour on top);
2. one of those moves takes a **whole tower** (what a tap, or a click on the square, picks up, so no disk count has to
   be chosen) **one step** (straight or diagonal, to a neighbouring square) onto another tower, making **exactly 6**;
3. **no trap**: no legal move of the side to move builds a King for the opponent, so a careless move cannot lose at once;
4. a **quiet board**: at most 10 towers.

Any move that builds the King is a right answer, not only the stored one (`warmupIsWin`; on the page the shared solver
accepts every winning move of a win in one anyway). The stored answer is the obvious move of rule 2. A tower of 3 moves
like a knight, so it never reaches a neighbouring square: there are no height-3 warm-ups.

**The band's file** (`puzzles/beginner.json`, format 2, built by `npm run puzzles:warmup`, `scripts/warmup-mine.mjs`; the report is
`docs/puzzles/warmup-build.json`). Mined from the verified Classic self-play games of `data/selfplay-cloud-1`
(30,000 games, 868,540 positions):

| Step | Positions |
|---|---|
| No King in one | 838,574 dropped |
| More than 10 towers | 4,716 dropped |
| A trap | 943 dropped |
| No whole-tower one-step move to exactly 6 | 16,325 dropped |
| Passed the rule (one per game: the latest such position) | 7,982 |
| After left-right mirror duplicates are removed | 7,976 |
| **Chosen** | **240** |

Variety: at most one position per source game; a position and its left-right mirror (side to move included) count as
one; the **pattern** of a warm-up is the height of the tower that moves (1, 2, 4 or 5), straight or diagonal, and the
area of the King's square (corner, edge or centre), and no pattern may have more than **10%** of the pool (24 of 240).
The build takes the patterns in turn (and both colours in turn), so the 15 patterns that occur have 13 to 17 positions
each. Red to move 123, White 117; the King on a corner 78, an edge 81, the centre 81; 4 to 10 towers on the board; 1 to
13 winning moves per position. Ids are `puzzleId` of the position, as for normal puzzles; none of them is in
`puzzles/classic.json`, the blocklist or the daily schedule.

**Kept apart.** Every Beginner puzzle has `band: "beginner"`, a `rank` and `anyWin: true` (format 1, `puzzles/warmup.json`,
had `warmup: true` and no band; the ids are the same). They are in their own file, never in `puzzles/classic.json`, so
they are never in the daily schedule or the server's puzzle set. `build.mjs` embeds the whole band in the page as
`BEGINNER_PUZZLES` (about 69 KB; no band file of its own), so the band and a rush start at once, also offline.

**In Puzzle Rush.** The first `WARMUP_COUNT` = **3** puzzles of every run are warm-ups from this band (one constant in
`src/warmup.js`; set it to 2 for two). They count in the score like any other puzzle, and a wrong move is a strike as
usual (`WARMUP_COUNTS_IN_RUSH_SCORE` = `true` in `src/warmup.js`; set to `false`, a solved warm-up scores nothing and
warm-ups are left out of the accuracy, on the top bar, the end screen, the personal best and the share text alike, since
all of them read the run's own result; a wrong warm-up is still a strike; there is no server check of a run yet, so
nothing else reads it; test/rush.test.js runs both values). Their order is shuffled with the run's seed by a generator of their own, so the same seed gives the same
warm-ups and the band orders are the same as without them; no warm-up comes twice in a run. After them the ramp starts
from Easy exactly as before: it counts only correct answers after the warm-ups (5 Easy, then Medium, Hard from the
15th). With fewer warm-ups in the pool than `WARMUP_COUNT` the run uses what there is. On the board a warm-up needs one
move: tap or click the tower (on desktop a click on any of its disks takes the whole tower, as a tap does on a phone),
then the target square; the short Rush pauses and animations apply.

**Re-mining.** To rebuild the band from stored games (the ids of the positions that stay chosen do not change; the
ranks follow the order rule):
`node scripts/warmup-mine.mjs --dirs <data/selfplay-cloud-1 checkout> --target 240 --share 0.1`
(`git fetch origin data/selfplay-cloud-1` and `git archive FETCH_HEAD data/selfplay-cloud-1 | tar -x -C /tmp/sp` give the
checkout). To change only the order or the format without mining: `node scripts/warmup-mine.mjs --rerank`. Then
`npm run puzzles:verify -- --beginner-only`, `node build.mjs`, and commit.

**Verification.** Every run of `npm run puzzles:verify` checks every Beginner puzzle (about 0.3 s, never sampled;
`--beginner-only` checks only them; `verifyBeginnerPuzzle`): the moves replay legally from the start and stop at the
source ply, the id is their hash, the side to move has at least one King-making move and the stored one is among them
(and their number is `wins`), the flag and the fields are there (`band` beginner, `anyWin`, a win in one, a unique
`rank`), it passes the "obvious" rule, it is not in `puzzles/classic.json` or the blocklist, and the independent
reference solver (`scripts/puzzle-reference.mjs`, no code shared with the judge) finds exactly the same King-making
moves as the page's judge. `npm test` runs the same check on the whole file (test/puzzle-beginner.test.js).

Tests: `test/puzzle-beginner.test.js` (the menu's band order and counts, the flag, the judge on the normal page with
another winning move than the stored one, a wrong move and Show solution, the first-visit default and its switch, the
verification, six-language parity of the new texts), `npm run test:e2e:beginner` (`scripts/e2e-beginner.cjs`: a
first visit in Beginner, the band selector on one row and the board not moving at 320 to 393 px and sideways in all six
languages, a solve with another King, the wrong-move and solution texts, no request to the server for Beginner while
an Easy solve is sent, Easy after 10 Beginner solves, a chosen band kept), `test/warmup.test.js` (every position replays and has a King-making move, the stored one among them, and passes
the rule; the judge accepts every King-making move and rejects every other legal move, also through `PuzzlePlay` and
`PuzzleSession`; no mirror duplicates, one per game, both colours, the 10% pattern share; not in the normal set, the
daily schedule or the blocklist), `test/rush.test.js` (the first `WARMUP_COUNT` from the pool, then the same ramp and
the same puzzles as without warm-ups, a warm-up strike, deterministic from the seed, no repeats, a short or empty pool,
`WARMUP_COUNT` = 2, the real files over 50 seeds), and `npm run test:e2e:rush` (the first two puzzles are warm-ups, the
first solved with the tower and the target only, a strike on the third).

### Review mode (`?review`)
Add `?review` to the address (for example `https://<site>/?review#puzzles`). The panel then shows the puzzle's id, the
solution, its kind, band, level and source game, a "Mark as bad" button (marks are kept in the browser, under
`bad` in the same key), and "Export marked ids", which copies and downloads `{"ids": [...]}`. To leave puzzles out:
withdraw them ("Withdrawing a puzzle" above).

## Mining log
Candidates are in `data/puzzles/<run>.jsonl.gz`, the games each round looked at in `<run>.games.txt`.

| Round | Wall clock | Games | Candidates (win / defend) | After a mistake (win / defend) | Notes |
|---|---|---|---|---|---|
| 1 | 32 min, 4 threads | 946 | 2182 (1480 / 702) | 312 / 59 | Stopped early by a container restart; everything written was kept. Win N = 1/2/3/4: 444/437/367/232; defend M = 2/4/6/8: 155/164/205/178. Per 100 positions: about 6 win and 3 defend candidates; 5 not unique, 2 obvious, 1.5 differing with history, 14 over budget. |
| 2 | 100 min, 4 threads | 3123 | 7790 (5227 / 2563) | | The same rates as round 1 (no stuck position met). |

**First batch** (built from rounds 1 and 2, 9972 candidates, 4069 games). The build dropped 4407 wins whose last step
had two King moves, 1052 lying on an earlier candidate's line, 636 over 2 per game and 66 symmetric duplicates: 3811
left. Their lowest solving bot level (0 beginner .. 3 hard, 4 none): 1824 / 436 / 1097 / 371 / 83. Pool per band:
Easy 522 win, 1347 defend; Medium 134 win, 547 defend; Hard 772 win, 489 defend.

Shipped: **300 puzzles, 50 of each type in each band**, 226 of them right after a mistake in the game.

| Band | Win | Defend |
|---|---|---|
| Easy | 50 (N = 1: 17, 2: 17, 3: 16) | 50 (M = 2: 13, 4: 13, 6: 12, 8: 12) |
| Medium | 50 (N = 3: 40, 4: 10) | 50 (M = 4: 17, 6: 17, 8: 16) |
| Hard | 50 (N = 3: 25, 4: 25) | 50 (M = 6: 25, 8: 25) |

Longest solution: 7 plies (a win in 4). The beginner bot solved every win in 1 or 2, so those are all Easy, and Medium
wins are wins in 3 and 4. Only 19 wins in 1 survived the "not obvious" rule and the build (17 are shipped).
`npm run puzzles:verify` re-proved all 300 in 78 s (slowest 1.4 s). The page's check of a
player's move, measured on every legal first move of every puzzle (10 872 checks): median under 0.1 ms, 99 % under
19 ms, worst 201 ms (a wrong move in a win in 4), on this container's CPU.

**Second set** (December 2026, this task): mined from the four large Classic self-play runs (about 120,000 games),
built from those candidates and the unused ones of the first set. Build report: `docs/puzzles/build.json`; full check:
`docs/puzzles/verify.json`.

Mining funnel (`scripts/puzzles-mine-shards.mjs --report`; a candidate has passed the solver, uniqueness at every step,
a unique last step for a win, and the same answer with and without Ko and repetition):

| | Pass A (last 8 positions) | Pass B (positions 9-16) |
|---|---|---|
| Games scanned | 120,000 (all) | 13,490 |
| Positions looked at | 960,000 | 107,919 |
| Over the budget (skipped) | 252,425 | 87,456 |
| A forced King, but a step with two or more winning moves | 301,839 | 1,229 |
| An obvious King in one | 9,031 | 0 |
| A different answer with history (Ko, repetition) | 14,682 | 125 |
| A position with no legal move met | 25 | 2 |
| **Candidates** (win / defend) | **65,108** (61,256 / 3,852) | **3,115** (412 / 2,703) |
| Wall clock | about 4.5 h on 3 threads (7.4 games per second) | about 4.6 h on 1 thread (0.8 games per second) |

Pass A's wins by N: 1: 1,214 (all dropped by the build), 2: 31,146, 3: 25,476, 4: 3,420; defences by M: 2: 716, 4: 826,
6: 1,723, 8: 587. The
container restarted once during the run (pass A at 78,209 games); both passes went on from their files, losing at most
a minute. Pass B was stopped when the pool had enough defences for every band; it can be continued.

Build funnel (78,195 candidates read: 68,223 from this round and 9,972 from the first set's rounds):

| Step | Win | Defend |
|---|---|---|
| Read | 68,375 | 9,820 |
| Already shipped, or mined twice | −215 | −178 |
| Win in one (trivial) | −3,039 | |
| Last step with two King moves | −2,561 | |
| On an earlier candidate's forced line (one per sequence) | −18,993 | −803 |
| Over 2 per game | −321 | −782 |
| Duplicate up to the 16 symmetries | −520 | −41 |
| **Left, rated** | **42,726** | **8,016** |

Pool after rating, by band (win / defend): Easy 19,939 / 5,030, Medium 5,096 / 1,940, Hard 17,691 / 1,046.
Chosen: 450 new puzzles per band and type (with the 50 kept of each, 500), at most 3 per solution pattern. The
reference check rejected 7 of the 2,683 new puzzles it checked (6 defend, 1 win: its exhaustive search met a position
with no legal move, which the shared solver's proof never needed; they were replaced). None of the 300 kept puzzles
failed it.

Shipped: **3000 puzzles, 500 of each type in each band** (300 of the first set, 2,700 new: 616 from `selfplay-cloud-1`,
593 from `selfplay-cloud-2`, 606 from `selfplay-laptop2`, 587 from `selfplay-laptop3`, 298 from the first set's games).

| Band | Win | Defend | Lowest solving bot level |
|---|---|---|---|
| Easy | 500 (N = 1: 17 of the first set, 2: 255, 3: 228) | 500 (M = 2: 157, 4: 135, 6: 107, 8: 101) | Beginner 971, Easy 29 |
| Medium | 500 (N = 3: 313, 4: 187) | 500 (M = 4: 205, 6: 175, 8: 120) | Beginner 187, Easy 495, Medium 318 |
| Hard | 500 (N = 3: 265, 4: 235) | 500 (M = 6: 237, 8: 263) | Easy 40, Medium 528, Hard 402, none 30 |

Variety: Red to move 1,566, White 1,434; puzzle ply under 20: 738, 20-29: 975, 30-39: 738, 40 and more: 549; the first
solving move is a placement 381 times, a tower of height 1 to 5: 523, 556, 511, 571, 458; 2,248 different solution
patterns (1,737 occur once; only first-set puzzles exceed 3: 15 wins in one of the same shape and 4 placements); 78
games give two puzzles, every other game one.

The thinnest pool is Hard defend (1,046 for 450 places), then Medium defend (1,940): more Hard defences need more of
pass B. No standard was lowered for any band.

`npm run puzzles:verify -- --threads 4` re-proved all 3000 with the shared solver (both kinds of history) and
confirmed all 3000 with the reference check: 47 min on 4 threads, slowest 66 s (a defence of 8 plies); no failure, no
two the same up to symmetry (`docs/puzzles/verify.json`).

Size: `puzzles/classic.json` 1,227 KB (243 KB gzipped); the band files 407, 414 and 406 KB (80 to 82 KB gzipped
each). The page loads one band at a time; the offline file still embeds 50 KB (190 puzzles). The Worker bundle (which
imports the whole file to check results) went from 311 KB to 1,439 KB (295 KB gzipped), well under Cloudflare's limits;
the puzzle results and the leaderboard need no change (they know a puzzle by its id from that file).

## Decisions to confirm
These were my choices where the task left room; each is easy to change.
1. **Last step unique too.** A win whose last move can be made in two ways (two different King moves) is dropped,
   although the page would accept either. (The second set's build has no option to keep them.)
2. **"After a mistake" for a defence** means: the bot in the game did not play the saving move. For a win it means the
   previous mover had a move that did not allow the forced King.
3. **Defence horizon**: the saving move must hold off a forced King for 4 opponent moves, and every other move must
   lose within 4 opponent moves. A move that only holds longer than that is not checked further.
4. **"Obvious" King in one** (dropped): a single tower can become a King with own colour on top by sliding one square
   or stepping as a pawn, and no other move makes a tower of six or more with the opponent's colour on top. Everything
   else (a trap, a knight jump, a slide of two squares or more) is kept.
5. **No legal move** counts as "unknown" (see above), not as a loss or a draw.
6. **Difficulty**: the bot gets 100 000 positions per move (about 0.2 s on the virtual clock), the same for all levels;
   the score adds 0.75 per further move (win) or 0.5 per further opponent move (defence) to the lowest level that
   solves it. Bands: Easy ≤ 1.5, Medium ≤ 3, Hard above.
7. **Offline page**: the embedded 50 KB holds the easiest puzzles of each band (not only Easy ones), so every band
   works offline.
8. **Symmetry**: the tests found the rules symmetric under all 8 rotations and reflections and under the colour swap,
   so all 16 images of a position count as one puzzle (second set; the first set used the 8 board symmetries).
10. **Second set, size and balance**: 1000 per band, half win and half defend, at most 2 per game and 3 per solution
   pattern (`--per-band`, `--per-game`, `--per-pattern`). More would be possible for wins (the pool has 40,000), not
   for Hard defences without more mining.
11. **No new wins in one**: the task called a one-move King trivial; the 17 of the first set stay (their ids are kept).
12. **Reference check strictness**: a puzzle whose exhaustive check meets a position with no legal move anywhere is
   not shipped, even if the solver's proof did not need that position (7 candidates).
13. **Solution pattern** (the rule for near-duplicates): see "How puzzles are shipped", step 5.
14. **Defend rules** (December 2026): B is a proof with Ko that the opponent has no King within 6 (first an analysis
   search to 8 plies; see "Defend puzzles: does the saving move really hold?"). Cap 60 % at depth 5 (65 % at first).
   Failed puzzles are taken out of the file and listed in the blocklist (`reasons`, `defendRemoved`); their ids are
   never reused.
9. **Show solution** and **Skip** leave the puzzle unsolved; Next goes on to the next unsolved puzzle of the band, so
   it comes back once the band has been gone through.

## Open questions
1. A position where the side to move has no legal move (pending rules question): such puzzles are dropped for now.
2. Marathon puzzles: is "a forced point in N" a puzzle, or only the last point?
3. Should the puzzle screen show more of the game before the puzzle position? Since December 2026 it animates the last
   move (see "The page") and no square is highlighted.
4. 4×4 puzzles and games with the repetition draw off: none of the stored games are like that, so none are shipped.
5. A daily puzzle (needs nothing but the date).
6. Puzzle Rush (3 minutes) in Medium and Hard is all Defend puzzles (no quick wins there); Hard has 180. More quick Hard puzzles need
   more mining.
