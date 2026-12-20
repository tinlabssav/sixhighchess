# Puzzles (Classic)

Puzzles mined from stored bot games (DATA.md), proved by an exhaustive solver, and shipped as a static file. Built in
the puzzle task (pull request "Puzzles: miner, proof solver and a Puzzles screen"). Classic only.

- `src/solver.js`: the proof search (shared by the miner, the verifier and the page).
- `src/puzzles.js`: shared puzzle logic: replaying a puzzle, ids, the symmetry key, checking a player's move, order and
  progress. `src/puzzle-session.js`: one puzzle on the board, with the session interface the page uses.
- `scripts/puzzles-mine.mjs` (`npm run puzzles:mine`), `scripts/puzzles-build.mjs` (`npm run puzzles:build`),
  `scripts/puzzles-verify.mjs` (`npm run puzzles:verify`).
- `puzzles/classic.json`: the shipped puzzles. `puzzles/blocklist.json`: ids to leave out.
- `data/puzzles/`: the mined candidates (`<run>.jsonl.gz`), the games each round looked at (`<run>.games.txt`) and the
  cached difficulty ratings (`ratings.json`).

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
For each stored Classic game, the last 24 positions before the end are examined:
1. a win in N ≤ 4 for the side to move, without history first (fast), stopping at the first step with two winning
   moves; budget 400 000 positions per question (positions over budget are skipped);
2. if there is none, a defence (deepening one opponent move at a time, so positions with several safe moves are
   dropped cheaply);
3. a candidate is then proved again with history (twice the budget) and must agree;
4. the "after a mistake" check, the canonical key and the move list from the start are written to
   `data/puzzles/<run>.jsonl`.

Rounds skip games an earlier round looked at (`<run>.games.txt`). Options: `--minutes`, `--games`, `--threads`,
`--window`, `--nodes`, `--files`.

## How puzzles are shipped (`npm run puzzles:build`)
1. Read every candidate; drop the ids in `puzzles/blocklist.json`.
2. Drop wins whose last step has more than one King move (`--any-last` keeps them).
3. One forced sequence gives one puzzle: a candidate lying on the main line of an earlier candidate of the same game
   is dropped; at most 2 puzzles per game (`--per-game`), preferring those after a mistake, then the longer ones.
4. Remove duplicates up to symmetry (preferring the one after a mistake).
5. Rate the difficulty (below); cached in `data/puzzles/ratings.json`. Rating is quick (all 3811 candidates of the first
   batch took under a minute on 4 threads: the lower levels search only 1, 2 or 4 moves deep); `--rate-max N` rates
   only N of them, the same number from each type and length.
6. Bands and order (below), choose `--target` puzzles (default 300): a third per band, alternating the two types
   within a band as far as the data allows, and within a type taking the lengths in turn (N = 1, 2, 3, ... or
   M = 2, 4, 6, ...), those after a mistake first.
7. Write `puzzles/classic.json`.

Then `node build.mjs` copies the file to `dist/puzzles/classic.json` and embeds the easiest puzzles of each band in
`dist/index.html` (at most 50 KB of JSON, taking one band after another in turn), so the puzzle screen works offline.
The site asks for `/puzzles/classic.json?v=<first 12 hex digits of the file's SHA-256>`: a new file has a new address,
so a browser never shows an old file after an update; a page still open from before keeps working with the old
address.

### Stored form (`puzzles/classic.json`, version 1)
`{v: 1, solver: 1, mode: "basic", built, count, puzzles: [...]}`, one puzzle per line:

| Field | Meaning |
|---|---|
| `id` | 10 hex digits of a 53-bit hash (cyrb53) of the configuration and the move list (`puzzleId`): stable, and the address `#puzzle/<id>` |
| `type` | `win` or `defend` |
| `side` | `r` or `w`: the side to solve (to move) |
| `n` / `m` | win: King in `n` moves; defend: every other move loses within `m` plies |
| `line` | the main solution in FORMAT.md notation: the solver's moves and the defender's best replies (defend: the saving move) |
| `band`, `rank` | `easy` / `medium` / `hard`, and the order within the band (0 = easiest) |
| `level` | the lowest bot level that solved it (0 Beginner … 3 Hard, 4 none) |
| `config` | `{size, firstPlayer, drawOnThreefold}` of the game |
| `moves` | the game's moves from the start up to the puzzle position, space-separated (FORMAT.md notation) |
| `source` | stored game id and ply, `<run>/<n>@<ply>` (DATA.md) |
| `engine` | git commit (12 hex digits) of the code that built and proved the file |

A puzzle is the move list from the start because Ko and repetition depend on history; the page replays it through the
engine.

## Verification (`npm run puzzles:verify`)
Re-proves every puzzle in the file and fails otherwise: the moves replay, the id is the hash, it is not blocked, ids and
positions (up to symmetry) are unique, and the solver gives the same answer under both kinds of history (the same N or
M, the same main line, unique steps). `--sample N` checks a random sample (seeded by the date, or `--seed`); CI runs
20 a day.

## Difficulty
Each bot level (Beginner, Easy, Medium, Hard; `src/bot.js`) plays the solver's side with the same budget, 100 000
positions per move on the virtual clock (BOT.md), with seeds 1, 2 and 3. A move counts when the page's own check
accepts it, and the defender answers as on the page. The puzzle's `level` is the lowest level that solves it with at
least 2 of the 3 seeds, or 4 if none does.

Score = level + 0.75 × (N − 1) for a win, level + 0.5 × (⌈M/2⌉ − 1) for a defence (the player finds one move
there; the horizon makes it harder, but less than finding several moves). Bands: **Easy** up to 1.5,
**Medium** up to 3, **Hard** above. Within a band: by score, then fewer legal moves first.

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
Next, Try again. Difficulty choice (Easy, Medium, Hard); puzzles come easiest first, unsolved ones first.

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
Medium 2, Hard 3) need a solve with at most the first hint and count only the browser's first result on the puzzle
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
moves}, hints: {id: steps}, band, bad: {id: true}}`; hints is the most hint steps ever used on the puzzle (0 none, 1 the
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
Easy 1, Medium 2, Hard 3 points, once per puzzle, for a solve with at most the first hint, and only for the browser's
first result on the puzzle (so a puzzle whose solution was seen, or which was solved with the second hint, never gives
points later). Settings: "Show my name in puzzle lists", "Delete my puzzle results". Server side: ARCHITECTURE.md and
PROTOCOL.md. Addresses: `#puzzles` opens the screen, `#puzzle/<id>` one puzzle (works with static hosting and the
offline file).

### Review mode (`?review`)
Add `?review` to the address (for example `https://<site>/?review#puzzles`). The panel then shows the puzzle's id, the
solution, its kind, band, level and source game, a "Mark as bad" button (marks are kept in the browser, under
`bad` in the same key), and "Export marked ids", which copies and downloads `{"ids": [...]}`. To leave puzzles out:
put the ids into `puzzles/blocklist.json`, run `npm run puzzles:build` and `node build.mjs`, and commit.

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

## Decisions to confirm
These were my choices where the task left room; each is easy to change.
1. **Last step unique too.** A win whose last move can be made in two ways (two different King moves) is dropped,
   although the page would accept either. Keeping them (`--any-last`) gives more puzzles, mostly short ones.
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
8. **Symmetry**: the test found the rules symmetric under all 8 rotations and reflections, so mirrored positions count
   as duplicates.
9. **Show solution** and **Skip** leave the puzzle unsolved; Next goes on to the next unsolved puzzle of the band, so
   it comes back once the band has been gone through.

## Open questions
1. A position where the side to move has no legal move (pending rules question): such puzzles are dropped for now.
2. Marathon puzzles: is "a forced point in N" a puzzle, or only the last point?
3. Should the puzzle screen show more of the game before the puzzle position? Since December 2026 it animates the last
   move (see "The page") and no square is highlighted.
4. 4×4 puzzles and games with the repetition draw off: none of the stored games are like that, so none are shipped.
5. A daily puzzle (needs nothing but the date).
