# Analysis board and engine analysis

The analysis board (milestones 15 and 16, December 2026) shows a finished or loaded game with any number of
variations, and for Classic games an engine: up to three lines, an estimated winning chance, proved forced Kings and
arrows on the board. Everything runs in the browser. Nothing about an analysis is sent to any server.
Code: ARCHITECTURE.md, "Analysis board and engine analysis".

## Fair-play rules
- The board is reached only through **Analyze** (finished online games, replays, local and computer games once they
  are over), **Analyze this position** (a puzzle that was solved or whose solution was shown), and **Load game**.
- Not reachable, and no button shown: during a live online game (as a player or as a spectator), during a local or
  computer game in progress, and on a puzzle that is not finished. `analysisAllowed` (`src/analysis-tree.js`) decides;
  `test/analysis-tree.test.js` checks it, and `test/analysis-guard.test.js` checks that the page has no other way in
  (every Analyze button and the engine go through it). The browser test checks that players and a spectator of a live
  game get no Analyze button and no engine.
- A running online game cannot be exported (Copy game and Download game appear only after the end), and the server
  answers a request for the record of a live game with `live` and no moves. A spectator still sees the moves on the
  board, as before: someone could copy them by hand into another tool; that cannot be prevented.
- Variations are never exported: Copy game and Download game save the game as loaded. The board says so.
- **Where it opens** (December 2026, second batch): a finished game (Analyze on the result card or the move panel, a
  replay) and a loaded game open at the start, move 0; the last button (and the move list) goes to the end. From a
  puzzle it opens at the puzzle position, the root.
- **From a puzzle** ("Analyze this position", December 2026): only the puzzle position. It is the root of the tree,
  labelled "Puzzle position"; the move list starts there, stepping back stops there (the first and previous buttons
  are disabled), and neither the solution nor anything of the game the puzzle came from is shown. The game up to the
  position is kept only as the root's engine state (`AnalysisTree` option `hidden`), because Ko and the repetition
  draw depend on it: legal moves and the engine use it (a move that only the Ko rule forbids is refused and never
  analysed). Copy game, Download game and Back to the game are not offered there (a puzzle's game is not shared this
  way); Play on from here is, since December 2026 (below). Imported games, replays and finished games still
  show the whole game. **Back to puzzles** (December 2026, second batch; also the browser's Back button) returns to
  the puzzle screen it came from as it was (result bar, progress, moves): `analyzePuzzle` keeps the puzzle's session
  and `puzzleView` in `analysisView.prev` (`kind: 'puzzle'`) and `analysisBackToPuzzle` puts them back.

## Play on from here (against the computer)
Tester request (December 2026). Before it, the button was on the analysis board of finished games, replays and loaded games
(not of puzzles), always started a two-player game on one screen, and on a phone was hidden in the Moves sheet.
- **Where:** first in the actions of every Classic analysis board (finished local, computer and online games, replays,
  loaded games, puzzles), on the first screen of a 1366 x 768 laptop and a 390 x 844 phone. It is always there; where the
  position shown is the end of a game (a King, a draw, no legal moves) it is disabled. Nothing changes for running
  games: they have no analysis board.
- **The window** asks for the colour (the side to move is chosen) and the level (as last chosen in Play against
  Computer). No clock. **Two players on this screen** is the old way; it is not offered from a puzzle. In Marathon the
  button starts that two-player game at once, as before.
- **The game** starts at the position shown, inside a variation too, with the moves from the board's root listed before it.
  Every earlier move is in its history, so Ko and the repetition draw behave as if the game had been played there. From a
  puzzle the source game's moves are history only (`LocalSession` option `before`): never listed, stepped to, copied or
  downloaded, and when that game is analysed the board starts at the puzzle position again, without Review game.
  Taking back stops at the position the game started from.
- **Back to analysis** (control bar and result card; also the browser's Back) returns to the board as it was left:
  position, variations, a finished review, own drawings. No question is asked, because the browser's Forward button
  returns to the game; it is gone when another game or screen is opened, or the page is reloaded.
- On a phone a puzzle's analysis board has two buttons in the control bar (Play on from here, Back to puzzles). The
  Review game strip, which only said that a puzzle cannot be reviewed, is not shown there to make room.
- Code: `playOn`, `startPlayOn`, `playOnStash`, `playOnBack`, `playOnResume` in `src/ui.js`. Tests: `test/play-on.test.js`,
  `npm run test:e2e:testers` (`playon`).

## Variation tree
`AnalysisTree` keeps every position reached (as an engine state, so Ko and repetition are exact). The game line (the
moves as loaded) is never deleted. A move that was already played from this position (in any line) follows that line;
any other move starts a new variation. **Make main line** puts the variation shown first at every branch on the
way; **Delete from here** removes the move shown and everything after it (never the game line); **Back to the game**
goes to the nearest position of the game line. Every move has a small disk in its mover's colour; on a board opened from
a game against the computer the moves are labelled "You" and "Computer". A position where the side to move has no legal move (BOT.md, "A
position with no legal move") shows "No legal moves in this position"; stepping back works.

## Your own arrows and circles
Tester feedback (December 2026). First on the analysis board only; since the fourth batch on every board: local, online
and computer games, puzzles with the daily, analysis and replays. Not on the front page and not in Puzzle Rush. Drawings
are violet, the engine's arrows gold; both are shown together.
- Mouse: drag with the right button from one square to another for an arrow; right click a square for a circle.
  Drawing the same arrow or circle again removes it. With **Shift** (or Alt) held the drawing is cyan. Firefox opens its
  own menu on Shift + right click whatever a page says; use Alt there. The right button never makes a move. The browser's
  menu is switched off on the board only.
- Touch: the pencil at the right end of the status line above the board, in the same place on every board, turns drawing
  on: drag between squares for an arrow, tap a square for a circle; moves are off while it is on, and the hint line says
  so. Tap the pencil again to play moves. It works with a mouse too (left button).
- **Clear drawings** (next to the pencil), and a left click or a tap anywhere on the board with the pencil off, remove the
  drawings of the position shown. The click still does what it does (it selects a tower, or plays to a marked one), with
  one exception: on an empty square it only clears and places no disk, so nobody plays a move by clearing. The next click
  places the disk.
- In a game or a puzzle a move by anyone, or a take-back, drops all drawings. On the analysis board drawings belong to a
  position (the same key as the engine's cache) and stay while the board is open: stepping away and back shows them again.
- They are kept in one variable of the page (`drawings` in `src/ui.js`): never stored, exported or sent to the server or
  the opponent. `test/analysis-guard.test.js` checks the code, `npm run test:e2e:testers` the network messages.
- Colours: `--mk-draw` (violet) and `--mk-draw-2` (cyan), each over a dark halo; at least 3:1 on both square colours and
  both disk colours, and a hue no other marker has (`test/marker-contrast.test.js`).
- Touch targets: the pencil and Clear drawings are 44 x 44 px on touch screens; they use the gaps around the status line.

## Engine
- Search: the computer player's own search and evaluation (`Searcher` and `evaluate` in `src/bot.js`), iterative
  deepening without the playing levels' 3 s limit. With 2 or 3 lines, the best k root moves get exact scores and every
  other root move is only shown to be no better than the k-th (a null-window search); line 1 then scores exactly as a
  one-line search. The playing levels are unchanged: `test/fixtures/bot-levels-2026-12.json` (recorded before the
  change) holds what every level chose in 48 positions and 3 games with fixed seeds, and the test replays them.
- It runs in the computer player's Web Worker in 50 ms slices: a stop or a new position takes effect within one
  slice. It stops by itself when it finds a forced King for the side to move, when every line ends in a King, at depth
  40, or at the safety limit: 60 s of searching on a desktop, 30 s on a touch device. The time counts only while the
  tab is visible (the worker pauses when the tab is hidden).
- Memory caps: the search table is cleared at 300,000 entries (desktop) or 100,000 (touch), the proof tables at
  400,000 or 150,000 (the memory this takes was not measured). Every position starts with an empty search table ("Jumps
  after playing the best move"); the proofs found are kept while the board is open.
- Results are kept per position for the session (`AnalysisCache`, at most 400 positions): stepping back to a position
  shows its analysis at once; a finished one is not searched again (press **Analyse** to search it again).
- The panel does not move anything (tester feedback, December 2026): its rows have fixed heights (the head with the
  engine switch, depth and speed, Analyse/Stop; one status row for the estimate, a proof or a message; room for three
  lines, each cut off after one row; the options), so its height never follows what the engine finds. On a desktop it
  stays above the move list at that fixed height; between 700 and 1100 px and on phones it comes after the move panel,
  so the step buttons (◀ ▶) sit directly under the board and the player rows. `scripts/e2e-layout.cjs` (check
  `engine`) feeds results of every size and checks that the board and the step buttons stay exactly in place.
- The hint under the board describes the square under the mouse, so its length changes all the time. It always has room
  for two rows, and on the analysis board (except on phones, where it is the last thing on the page) for its longest text
  in the language and width at hand (`hintRest`, up to 4 rows), so the step buttons beside or below the board stay in
  place. Check `hint` of `scripts/e2e-layout.cjs`.
- **Lines** (tester feedback, December 2026: choosing 2 or 3 often showed no new line). The cause: the result cache
  kept the deeper result of the earlier one-line search, and a result with more lines replaced it only once the new
  search was deeper still, which within the time limit it often never was (measured: one line reached depth 11 in
  4 s; three lines then reached depth 8 in the next 4 s, and the page kept showing the single line). The second line
  was searched; it was neither cut off nor a duplicate. Now a result asked for with more lines replaces one with fewer
  (`AnalysisCache.put`). Searching more lines costs time: to depth 6 on 8 open positions, 2 lines took 1.24 times and
  3 lines 1.69 times as long as one line (the search itself is unchanged).
  What is shown (`analysisLinesToShow`, `src/analysis-display.js`): **as many lines as the person chose, limited only by
  the number of legal moves**, each with a different first move, best first, however bad the later ones are (the owner's
  decision, December 2026). An earlier version hid lines that were clearly worse (below 10 % and more than 150 points
  behind, or anything but winning moves beside a forced King) and said "The other moves are much worse"; that rule, its
  thresholds and the text are gone. The order: moves that force a King (the proved line, then the fastest), moves with
  an estimate, moves proved to allow the opponent a King (the longest resistance first; no arrow).
  The Lines choice offers 2 and 3 whenever there are at least 2 or 3 legal moves. "No other lines in this position"
  appears only with a single legal move, with 2 and 3 disabled. A line still being searched keeps its row ("…", the
  same height) until it is filled in; when the engine is not running there is no such row.
- With the engine off, nothing that needs it is shown (Lines, Show arrows, Analyse/Stop, the expand button on phones);
  the panel keeps its height, so the board and the step buttons do not move. (There is no "Show errors" option.)
, off with one line on a touch device; **Lines** (1, 2, 3), **Show
  arrows** and the engine switch are remembered (`settings.analysis`).
- Responsiveness (`node scripts/analysis-perf.cjs`, Chromium, 12 s of analysis while stepping every 1.5 s): no long
  tasks (main-thread work of 50 ms or more) at full speed, with the CPU slowed 4 times, or as a phone with the CPU
  slowed 6 times; a 16 ms timer was at most 6, 30 and 46 ms late.

## How the numbers are produced
Since December 2026 (consistency fix). **One result object** per position and search (`AnalysisJob.snapshot()`): the
number of the search and the position it belongs to, the score, the lines, every refuted move, and the proof if there is
one. `analysisScreen` (`src/analysis-display.js`, pure) turns it into everything on the screen at once: the bar, the
label, the lines with their evaluations, and the arrows. `src/ui.js` only draws that. So they cannot disagree, and the
consistency harness and the tests check the same function the page uses.

**A proof always wins over the estimate, everywhere at once:**
1. *The position is proved* (forced King for the side to move, or every move loses): the bar is 100 or 0 %, the label
   says it, and line 1 says "King in n" for the proved side (when every move loses, every line does). When every
   move loses, the longest defence comes first; when the side to move wins, the proved line comes first, then the other
   lines with their own results ("Lines 2 and 3 after a proof").
2. *A line's first move is proved to allow a forced King* (**new**): after each finished depth from depth 2 on, the
   first move of every line on the screen is given to the solver: "can the opponent force a King within n moves after
   it?", n = 1, 2, ... up to 6, always as far as the question about the whole position has got (win n, **lines n**, loss
   n). Same budget as before (4 million positions, touch 1.5 million, 35 % of the time), plus 25 % of it for lines that
   appear only after it is spent. A refuted move leaves the running: the lines are
   sorted again at once and the bar follows the best line that is left (with one line, or when all of them are
   refuted, the search first repeats its last depth without them). If there is room the refuted line stays at
   the end as "White: King in n" (its title says "This move allows White to force a King in n moves"), without an
   arrow; as soon as the search has a better move for its place, that one is shown instead.
3. *No proof:* the bar is the chance of line 1, the very same number, 1 to 99 %. A King that only the search has found
   is an estimate like any other: 99 % in the bar **and** in the line, never "King in n" ("A King found by the search").

What holds in every render: with a proof the bar is exactly 100 % for one side and 0 % for the other, the word beside it
is "Forced win in N" instead of "estimate" (the longer sentence is its tooltip and its text for screen readers), and
line 1 says "King in N" with the same N. Without a proof none of the three says so.

### A King found by the search
Tester report (December 2026, after the consistency fix): 1 % against 99 % "estimate" beside "White: King in 6"
(puzzle 930c8df7f0, Red to move, depth 11).
- **Cause.** Two parts of the engine can find a forced King. The search (the computer player's) found this one; its score
  is not a proof, because its table ignores Ko and repetition. So the bar rightly kept it at 99 %, but the line printed it
  in the same words as a proof. The solver was expected to confirm it "a moment later". It asks n = 1, 2, 3, ... from
  scratch, and here it had used up its 4 million positions at n = 5, so the confirmation never came.
- **Why the consistency fix missed it.** The rule "99 % in the bar, King in n in the line" was written down as intended, and
  the check for contradictions allowed it (99 % and "King" differ by one point). It was not the smoothing, not a delay
  and not two different result objects.
- **Now.** (1) As soon as the search finds a King, the solver checks exactly that claim, before its other questions and
  with a budget of its own (half of the proof budget on top; `AnalysisProof.setClaim`). It tries the search's own moves
  first (`AnalysisGuidedSolver`: only the order changes, every defence is still examined, with Ko and repetition).
  The King in 6 above takes 1,771 positions (2 ms). It happens in the same time slice, so the 99 % is normally never
  seen. A finished search leaves its share of the time to the solver. (2) Until it is proved, nothing says "King in n".
- N is the search's number of moves. "Forced win in N" means within N; a shorter one was not found, but the solver
  has excluded it only as far as its own questions had got.
- **Measured** (consistency harness, 360 positions, now also looking for exactly this; docs/analysis-consistency.md):
  positions with a contradiction at any moment **13 (3.6 %) before, 0 after**; proofs on the screen within 3 s 93 before,
  97 after, none lost. The four new ones (two in 4, two in 5) were proved again by the solver without the search's help;
  the independent reference solver confirmed one, the other three were too large for 3 million positions. Jumps after the
  best move are unchanged (6 of 360 after 3 s), and so is the search. The colour-swap check had compared two fields of
  the screen (`worse`, `volatile`) that it did not carry over; repaired, it finds 0 differences.
- A proof passes the smoothing at once, is never averaged, and an estimate that comes later never replaces it.

**Lines 2 and 3 after a proof.** *A loss:* every move loses, so the lines compare the defences, each with its own N.
*A win:* the proved line stays first; the others are the best of the other moves, with their own results
(`AnalysisJob.stepOthers`). Three things happen in the same slices, and only when more than one line is chosen:
- other moves that force a King as well are looked for, each with a proof of its own (every legal move at the proof's N,
  the search's lines also at N + 1 and N + 2 and at the number the search claims; at most 100,000 positions per move and
  a quarter of the proof budget in all). They come before the estimates;
- the search, which used to stop at the win, goes on for the other lines up to **depth 6** (`extraDepth`). Their
  estimate is the mean of two depths too (`othersScore`). Until depth 4 their rows wait;
- a **shallow** proof for these lines: does the move allow the opponent a King within **3** moves (`extraProofN`), or
  within the number the search has seen? Then the line says "White: King in 2". A longer one that nobody has seen stays
  an estimate (often 1 %). Without a proved win the lines are asked up to 6 moves, as before.

All of this ends after **1.5 s** of searching at the latest (`extraMs`). Choosing more lines than were searched searches
again; the proof itself is remembered.

**What more lines cost** (`node scripts/analysis-lines-time.mjs --runs 3`, median, December 2026, one fast computer, desktop
limits; milliseconds):

| Position | Measured until | 1 line | 2 lines | 3 lines |
|---|---|---|---|---|
| quiet, 4 disks | depth 6 | 293 | 394 | 546 |
| tactical | depth 6 | 449 | 1174 | 1074 |
| tempo-rich | depth 6 | 910 | 894 | 1473 |
| tempo-rich, two of the lines lose | depth 6 | 190 | 242 | 244 |
| forced King in 1 | finished | 1 | 8 | 13 |
| forced King in 2 | finished | 1 | 17 | 26 |
| forced King in 3 | finished | 3 | 99 | 96 |
| forced King in 4 | finished | 7 | 29 | 35 |

With three lines, 62 shipped puzzles with a forced King (in 2 to 4) finished in 36 ms (median) and 545 ms (slowest). A
position without a proof goes on searching to its time limit as before; its first numbers still wait for the settling
rule (0.7 to 2.5 s, or until depth 4, if that takes longer).

**Proofs are remembered** (`AnalysisMemory`, in the worker, while the board is open): a proof also holds for the
positions along its line, so after playing a move of a proved line the proof is there at once instead of an estimate;
and a forced King found after a move refutes that move in the position before (stepping back shows it).

**A move of a line on the screen** starts with what that line already said (`analysisCarry`): the same chance, now seen
from the other side, instead of the first shallow depths of a new search. It stays until the new search is as deep as
the line was after its first move, or has taken as long; a proof replaces it at once, and so does a proof that its move
loses. Lines 2 and 3 come from the new search from depth 4 on, never above the line carried over
(`analysisCarryLines`).

**Smoothing** still delays an ordinary change of the best move, but it holds or replaces a whole result object, and it
never holds a result whose line has been refuted meanwhile.

**Stale results:** every result carries its search number and its position. `analysisAccept` takes only an answer of the
search the page is waiting for, about its position; `analysisScreen` refuses a result of another position a second time.

The game review is not affected: it asks the solver only the two questions about whole positions, with its own limits.

## Consistency harness
`npm run analysis:consistency` (scripts/analysis-consistency.mjs; not part of `npm test`; result:
[docs/analysis-consistency.md](docs/analysis-consistency.md)). It runs the page's own code on positions of the stored
self-play games (every phase, both colours, some close to the end so that proofs occur) with a simulated clock that
counts searched positions, so it can be repeated exactly. It compares the evaluation before and after the best move
(at a fixed depth, and as the page shows it), looks for contradictions between bar, label and lines at every moment,
checks the proofs with the independent reference solver (of the 94 proofs before the fix it confirmed 80 at once and 12
more with a larger budget, 2 were too large for it, none was wrong), delivers answers late and out of order, and swaps the colours.
`--parts fixed`, `mirror` or `page` with `--reuse earlier.json` measures one part again.

## Jumps after playing the best move
Tester report: "playing the first move of the best line often changes the evaluation drastically at once". What the
harness found (a jump: more than 15 percentage points; December 2026):

| Suspected cause | Found | What was done |
|---|---|---|
| **The search table kept from the position before** | **the main cause**: about four of five jumps that were still there after 3 s | every position starts with an empty table |
| **The first number came from a much shallower search** (depth mismatch) | 34 of 200 jumped already in the first number shown | the line's evaluation is carried over (`analysisCarry`) |
| Fixed penalties for a standing King threat (160 / 450 points) at the end of a line | 16 of the 17 jumps (of 360) at a fixed depth of 5, mostly in endgames; these remain | tried, not kept (below) |
| Missing Ko or repetition history | none: the page passes the whole history | – |
| Table bounds in the multi-line search | at the same horizon 3 of 360 scores differed, none by more than 60 points | – |
| The curve fitted at depth 5, used for deeper scores | not a cause of jumps: a visit of 3 s ends at depth 5 (median) | – |

**Result** (360 positions, the page simulated for 3 s; docs/analysis-consistency.md): jumps in the first number shown
after the move **56 (15.6 %) before, 0 after** (it is the line's own number now); after 3 s **52 (14.4 %) before,
6 (1.7 %) after**. With 12 s per position (60 positions): 5 before, 2 after. The time per position did not change (the
search itself is the same). The jumps at a fixed depth of 5 (17 of 360, 4.7 %) are a property of the search and its
evaluation, and did not change.

**Why the kept table did harm.** The evaluation leans towards the side to play at the end of the line, so the estimate
is the mean of two neighbouring depths ("Odd and even depths"). After the best move, the kept table already held
results one ply deeper than the new search asked for, and a deeper result is always accepted. So "depth 4" and
"depth 5" of the new search both returned depth-5 results, the lean no longer cancelled, and the evaluation moved
towards one side. Measured on the same 200 positions after 3 s: 33 jumps with the kept table, 7 with an empty one. The
mean depth reached after the move did not fall (4.6 with, 4.75 without).

The same mixing happened inside one position when a refuted line was dropped and the last depth repeated; the repeated
depth now starts with an empty table (`AnalysisSearch.refute`).

**Tried and not kept: searching on while a King is threatened** (up to 4 plies more, for the analysis only). At a fixed
depth of 5 the jumps fell from 17 to 7 of 360 positions for 12 % more searched positions, but the score then predicted
the results of the stored games worse (log-loss 0.534 against 0.516, each with its own fitted curve; paired difference
0.017, 95 % interval 0.004 to 0.033; 1,011 positions of 130 games), it would need a new curve, and the live engine
and the game review would no longer agree. On the page, with the kept table, it only helped from 32 to 23 of 200.
Smaller penalties for the threat instead of the extension cost 1.7 to 2.7 times the searched positions and did not
give fewer jumps.

**The computer player** also keeps its table between its moves. Two plies lie between two of its searches, and it uses
the score of its last depth, not a mean, so the effect above does not reach it: on 70 positions (Hard, about 215,000
searched positions per move) the search with the kept and with an empty table reached the same depth in 63; there the
scores differed by 0.3 points on average and never by more than 60, and it chose another, equally scored move in 5.
Nothing was changed there.

## Data flow: what produced each number before the consistency fix
Mapped in December 2026 after two tester reports ("99 % in one place, a forced King for the other side in another" and
"playing the best move changes the evaluation at once"). This table describes the code **as it was then**; "How the
numbers are produced" says how it works now.

| On the screen | Produced by | Depth / budget | Updated |
|---|---|---|---|
| Bar and "64 % / 36 %" row | `analysisRedChance`: the proof if there is one (0 or 100 %), else the curve at `estimateScore`, the mean of the best scores of the last two finished depths; a King found by the search counts as 99 % / 1 % | the search's depth | with the smoothed snapshot |
| A line's percentage | `analysisLineEval`: the curve at the line's own score, moved by the same amount as line 1; or "White: King in n" when the **search** found a King. It never looked at the proof, except on the proof's own line | the search's depth | with the smoothed snapshot |
| Arrows | the first moves of the lines shown | – | with the smoothed snapshot (fade 0.35 s) |
| Label "Red can force a King in n moves" / "Every move here lets White force a King within n moves" | `AnalysisProof` (the solver) | n = 1..6; 4 million positions (touch: 1.5 million); 35 % of every 50 ms slice | once, at once (a proof is never delayed) |
| Depth and speed | the newest snapshot | – | at least every 0.4 s, never smoothed |

- **Two separate engines, one time budget.** The search (heuristic, depth 1, 2, 3, ...) and the solver (exhaustive,
  n = 1, 2, ...) run side by side in the worker and know nothing of each other. A snapshot carries both; the page put
  them together when drawing.
- **Which proofs existed:** (1) the side to move forces a King within n of its own moves; (2) the side to move is lost:
  every move lets the opponent force a King within n moves. Order: win 1, loss 1, win 2, loss 2, ... up to n = 6, one
  shared budget (above), the first answer ends the analysis. **There was no proof about a single displayed line**: a
  line whose first move allows a forced King showed the search's estimate as long as some other move held.
- **Smoothing** (`AnalysisSmoother`, below) keeps or replaces a whole snapshot, so bar, lines, arrows and label always
  came from the same moment. It cannot by itself make them contradict each other; the drawing code could.
- **Stale results:** each job has an id and the position's key; an answer with another id is dropped, and a result is
  filed under the key of the job's position, not of the position on the screen.
- **Playing a move** starts from nothing for the new position (depth 1, solver n = 1); only the search's table is kept.
  What was proved before the move was forgotten.

## What is shown while the engine works
Tester feedback (December 2026): the arrows jumped around in the first seconds. In open positions the search's best
move often changes at every depth (recorded on 8 positions 8 plies before shipped puzzles: 21 changes in 6 s, 18 of
them in the first 3 s; `test/fixtures/analysis-updates-2026-12.json`). `AnalysisSmoother` (`src/analysis-display.js`,
pure) decides what the page shows; one per position and number of lines, kept for the session.

- Nothing (no arrows, no percentages, no estimate bar, no lines) until the analysis has settled: at least **depth 4
  and 0.7 s** of searching on a desktop (**depth 5 and 1.5 s** on a touch device), and the same best move in the last
  two finished depths (each snapshot carries the best move of the last four depths, `history`). If it never settles,
  it is shown after **2.5 s** (touch: **4 s**) anyway. Meanwhile the status row says "Thinking…". A proof or a finished
  search is shown at once; a position seen before shows its analysis again at once.
- Afterwards the move shown changes only when another move has been best in **two finished depths in a row**, or is
  clearly better: a King found by the search, or (with 2 or 3 lines, where the shown move's own score at the same
  depth is known) at least **100 points** higher. Until then the last accepted snapshot (its lines, percentages and the
  bar) stays; depth and speed in the head row are always the newest.
- Arrows fade in and out (0.35 s) instead of snapping; the estimate bar moves over 0.6 s. With reduced motion, no
  animation.
- On the recordings: the move shown changed 3 times (desktop thresholds) or twice (touch) instead of 21 times.
  `test/analysis-display.test.js` replays them and checks the rules; `scripts/e2e-layout.cjs` check `settle` feeds
  snapshots to the page (arrows only after settling, "Thinking…" before, no flicker on alternating best moves).

## Proved results
The proof search is the puzzle solver (`src/solver.js`: exhaustive, no evaluation, exact repetition and Ko). For
n = 1, 2, ... it asks: can the side to move force a King within n of its own moves ("Red can force a King in n moves",
shown as 100 % and "Forced win in n")? Does every move of the side to move let the opponent force a King within n moves ("Every move here
lets White force a King within n moves", 0 %, also "Forced win in n")? It stops at the first answer.

- Limits: n up to 6; a budget of 4 million positions on a desktop and 1.5 million on a touch device, with 35 % of
  each time slice until it is done (Kings found by the search are checked apart from this, with any n). When the budget runs out nothing is said: the page never claims "no forced win".
- What that reaches (20 middlegame positions of stored games, no forced King in them): on a desktop every position was
  checked completely up to n = 4 and the budget ran out during n = 5; on a touch device during n = 5 (17) or n = 4 (3).
  Forced Kings up to n = 6 can be proved in narrower positions; the shipped puzzles (wins in 1 to 4) were each proved
  in under a second.
- A proved line replaces the search's first line when they differ, so the line shown is the forced one.

## Winning chance estimate
The estimate is a logistic curve of the search score s (from the side to move): P = 1 / (1 + exp(−k·s)), clamped to
1 %..99 % (only a proof shows 0 % or 100 %). It has no constant term, so it is antisymmetric: P(−s) = 1 − P(s), and
the two players' chances always add up to 100 %. A line ending in a King found by the search shows "Red: King in n".

### Odd and even depths
The evaluation favours the player whose turn it is at the end of the search: at depth 4 positions with a score near 0
were won by the side to move 59 % of the time, at depth 3 only 43 %. The estimate therefore uses the mean of the best
scores of the last two finished depths (`AnalysisSearch.estimateScore`); each line's percentage is moved by the same
amount, so line 1 agrees with the bar.

### Tempo fights: does the verdict depend on the depth? (December 2026)
**The report.** Puzzle `0b36af71f7`, played on to 12. +b3 2d3-b3 13. 2d3-b4, White to move: White 88 % at depth 9, and
after the best move (+a4) Red 80 % at depth 8. Three waiting moves (+a4, +b5, +c4) had the same score and line.

**What happened.** Two things, one on top of the other:
1. The score of a single depth zig-zags: -147, +219, -155 at depths 8, 9, 10 (21 %, 88 %, 20 % for White). The mean of
   two neighbouring depths ("Odd and even depths" above) is there to cancel this, and gives 58 %.
2. **The mean was switched off by the search table.** The worker keeps the table while one steps through a game. The
   bot's rule takes any stored score at least as deep as asked, so after looking at neighbouring positions "depth 5",
   "6", "7" and "8" all returned the same stored deeper score, and the mean was the mean of one number with itself: 88 % at
   every depth. Now every position starts with an empty table ("Jumps after playing the best move" above), and the same
   steps show White 58 % before and after +a4.

**Measured** with `node scripts/analysis-tempo.mjs --positions 300 --depth 5 --nodes 2000000` (full tables:
`docs/analysis-tempo.txt`; 255 positions of stored games, one per game; "jump": more than 15 points of chance between a
position and the position after its best move, **both at the same depth**, ± 95 %):

| | Jumps |
|---|---|
| One depth only | 63 ± 6 % |
| **Mean of two depths, fresh table (the board now)** | **6 ± 3 %** |
| Mean of two depths, table kept while stepping, old rule | 31 ± 6 % |
| Mean of two depths, table kept, only stored scores deeper by an even number of plies (tried, not used) | 7 ± 3 % |

**The parity effect is real and universal.** From an even to the next odd depth the score of the side to move goes up,
from odd to even it goes down, in every one of the 255 positions at every step (+154 ± 10 points from depth 4 to 5).

**But waiting moves are not its cause.** A placement is called harmless if it blocks no line and changes no King move and
no near-King move of either colour; the tempo count is the smaller of the two sides' numbers (never more than the disks in
hand); "tempo-rich" is 8 or more. Tempo-rich positions jump *less* at one depth (50 ± 8 % against 89 ± 7 %). That is
partly the phase, but within the middlegame the direction is the same (count 9 or more: 55 ± 10 %, fewer: 86 ± 10 %; rank
correlation of the count with the last step -0.41), and in the endgame there is none (0.00). What does explain most of it
is **who makes the last threat**: the side that moves last can nearly always threaten a King, and the evaluation charges
160 or 450 points for a threat that the next move often answers. Searching such leaves one ply further shrinks the step
from 154 to 40 points.

**Is the evaluation aware of whose turn it is?** Half of it. A side to move with a King move is already scored as a won
game (`evaluate`), not with a bonus. A side to move that *faces* a King move is charged 160 (one) or 450 (two or more),
whether it can stop it or not. Two experiments, in the script only:

| Search (mean of two depths; each with its own best curve) | Jumps > 15 | Log-loss of the game result | Positions | Time |
|---|---|---|---|---|
| As it is | 6 ± 3 % | 0.6169 | x1 | x1 |
| "lost": a leaf where no move stops the King is a lost game | 7 ± 3 % (2 gone, 4 new) | +0.011 ± 0.018 | x1.7 | x1.8 |
| "extend": a leaf under a King threat is searched one ply further (at most 4 in a row) | 3 ± 2 % (14 gone, 7 new, p = 0.19) | -0.013 ± 0.030 | x1.4 | x1.8 |

"lost" does not help: one more ply finds the same thing. "extend" gives no proven gain here, and the larger test above
("Tried and not kept", 1,011 positions) found that it predicts the results **worse** (by 0.017, 95 % 0.004 to 0.033); it costs nearly twice the time (about half a ply), and it needs a new
curve (its scores are about 4 times smaller for the same chance) and then new review thresholds. **Neither is used.**
(The experiments' code is not tuned for speed; the count of positions is the fairer cost.)

**The "volatile" marker.** Shown beside the estimate when the last two depths differ by more than
**`ANALYSIS_VOLATILE_POINTS` = 40 points** (`analysisVolatile`, `src/analysis-display.js`), with a tooltip that a click or
tap also opens. The number, their mean, stays. Never with a proof or a King found by the search,
nor when the number shown is not their mean (just after a line was refuted). After playing a move of a shown line the
marker is carried over together with the evaluation. Why not 15: the
zig-zag is so common that 15 marks half of all positions and 81 % of the endgames, and a marker that is nearly always on
says nothing. 40 marks 22 % (opening 0 %, middlegame 17 %, endgame 46 %); the tester's position differs by 67.

**Would "extend" help the bot?** Unknown, and that larger test speaks against it; it is not in the bot. To find out: put it behind an option of `Searcher` that
is off by default (`test/analysis-engine.test.js` checks that the levels still play the same moves), let
`scripts/bot-scan.mjs` take it as a variant, and play paired games against today's bot (same openings, colours swapped)
**with the same number of positions per move** (`--level hard --nodes N`), never at a fixed depth, where the extension
would get its extra work for free. `--stop` ends early on a clear result; about 2,000 games give ± 2 points. Then once
more on fresh openings (`--seed-offset`) and at Medium. Adopt it only if both runs win by more than their error bars.
The threat weights (160 / 450) should be fitted again with it, because the extension takes over part of their work.

### Calibration
**Refit (December 2026): k = 0.0091**, one curve for every phase. The first fit (k = 0.0136, below under "The first
fit") is superseded.

**Data and method.** The 120,000 checked Classic self-play games on `data/selfplay-cloud-1` (CALIBRATION.md, "Round 7",
lists the shards), current weights. Only **held-out** games (seed divisible by 5: never used for the weight fit), the
first 4,000 in the order of SHA-256 of their seed. `node scripts/analysis-review-data.mjs --games 4000 --depth 5
--proof-n 3` scores every position after the random opening with the analysis search at **depth 5** (the
`estimateScore` of the page: the mean of the best scores of depths 4 and 5, the depth of the first fit) and runs the
proof search on it (forced Kings up to 3 moves, 200,000 positions each). `node scripts/analysis-curve-fit.mjs` fits k
by maximum likelihood (draws 1/2, positions where the search sees a King left out), on half of the games (split by a
hash of the seed), checks it on the other half, and bootstraps over games for the error bars. 64 minutes on 4 CPUs.

**Which games: players of equal strength.** The data has three pairings, and the curve depends on them far more than on
anything else:

| Pairing | Games | Positions | k (95 %) |
|---|---|---|---|
| strong (depth 5 against depth 5) | 1,241 | 29,998 | 0.0130 (0.0120-0.0144) |
| noisy (depth 3-4 with a softmax temperature, both sides) | 1,957 | 54,935 | 0.0078 (0.0070-0.0083) |
| mixed (depth 5 against a noisy bot) | 802 | 14,997 | 0.050 (0.039-0.074) |

In the mixed games the result mostly says which side was the strong bot, which the position does not show; they make
the curve far too steep for "two equal players" and are left out. The fit uses the strong and noisy games together
(3,198 games, 84,933 positions): **k = 0.0091 (95 %: 0.0085-0.0096)**; on the checking half log-loss 0.6043 against
0.6126 with the old k (coin flip 0.6931). The strong games alone give 0.0130, close to the old 0.0136 (which came from
games between equal bots at depth 4-5): stronger players convert an advantage more reliably, so the right curve for a
game depends on how well its players play. The page does not know that; 0.0091 is a middle value for bots between
about depth 3 and depth 5, and it is less confident than before.

Checking half (43,039 positions; k = 0.0087 fitted on the other half):

| Score (side to move) | Positions | Actual result ± 95 % | New estimate | Old estimate (k = 0.0136) |
|---|---|---|---|---|
| below −400 | 8 | 0.0 % | 2.2 % | 1.0 % |
| −400..−250 | 1,211 | 5.4 ± 1.3 % | 7.7 % | 2.1 % |
| −250..−150 | 1,447 | 13.7 ± 1.8 % | 14.1 % | 5.8 % |
| −150..−75 | 2,234 | 17.0 ± 1.6 % | 28.9 % | 19.9 % |
| −75..−25 | 3,579 | 29.4 ± 1.5 % | 39.9 % | 34.6 % |
| −25..25 | 20,096 | 47.1 ± 0.7 % | 50.5 % | 50.8 % |
| 25..75 | 6,199 | 60.0 ± 1.2 % | 59.9 % | 65.0 % |
| 75..150 | 3,342 | 72.7 ± 1.5 % | 70.9 % | 79.8 % |
| 150..250 | 2,583 | 81.5 ± 1.5 % | 85.9 % | 94.2 % |
| 250..400 | 2,312 | 92.3 ± 1.1 % | 92.5 % | 98.0 % |
| above 400 | 28 | 96.4 ± 6.9 % | 97.6 % | 99.0 % |

The new curve fits the positive side well; the old one was clearly too confident above +75 (94 % shown, 82 % won). On
the negative side both are too high: see "Lean against the side to move" below.

**Phases** (disks in hand, both players together; Classic starts with 32 and they only go down): opening 24-32,
middlegame 15-23, endgame 0-14.

| Phase | Positions | Games | k (95 %) | Positions within ±25 points | Log-loss, own k | Log-loss, common k | Side to move's chance at score 0 (curve with a constant) |
|---|---|---|---|---|---|---|---|
| Opening | 19,551 | 3,198 | 0.0186 (0.0146-0.0232) | 94 % | 0.6847 | 0.6868 | 48 % |
| Middlegame | 53,692 | 3,196 | 0.0096 (0.0090-0.0103) | 37 % | 0.5999 | 0.6000 | 45 % |
| Endgame | 11,690 | 1,284 | 0.0079 (0.0073-0.0087) | 11 % | 0.5102 | 0.5126 | 41 % |

Within one pairing middlegame and endgame do not differ (strong 0.0127 and 0.0148, noisy 0.0079 and 0.0075, error bars
overlapping): their difference above comes from the mix (endgames are mostly noisy games, which last longer). The
opening is steeper in both pairings (strong 0.022, noisy 0.016), but 94 % of opening positions score within ±25 points,
where any curve says about 50 %, and a separate curve would improve the opening's log-loss by 0.002. **So one curve.**
A separate opening curve would change what the page shows in a few percent of opening positions, by up to about
10 points.

**Lean against the side to move.** With a constant term the fit gives the side to move only 47 % at score 0 (45 % in
the middlegame, 41 % in the endgame), from Red's view almost none (+0.05): it is the side to move,
not the first move. The mean of two depths (see "Odd and even depths") does not cancel it completely, and the
symmetric curve cannot show it, which is why the negative side of the table is too high. The curve stays symmetric
(both players' chances add up to 100 % and an equal score is 50 %, as `test/analysis-curve.test.js` checks). A later
correction could subtract about 15-20 points (more in the endgame) from the side to move's score before the curve;
not done here.

**Depth.** The page usually reaches depth 6-7 after a few seconds. A depth-6 run (the mean of depths 5 and 6) on the
same held-out games was cut short by a restart of the machine after 231 games (25 minutes per 100 games on 4 CPUs).
On the same 177 equal-strength games: depth 6 k = 0.0089 (95 %: 0.0071-0.0112), depth 5 k = 0.0091 (0.0072-0.0114).
No flattening is visible at this size (the first fit saw 0.0185 at depth 4 against 0.0136 at depth 5), so the depth-5
curve is used as it is; a longer depth-6 run would settle it.

**What the new curve changes on the page:** every percentage shown (lower for the side ahead: +100 points is now 71 %,
was 80 %; +250 is 91 %, was 97 %), and the rule for showing a second or third line (at least 10 % estimated chance)
now lets through lines down to about −240 points (was about −160) below even. The playing levels are unchanged.

Limits: as before, computer self-play; the right steepness depends on the players' strength (above); human players
make other mistakes; scores beyond ±400 are rare.

#### The first fit (December 2026, superseded)
`npm run analysis:calibrate` (scripts/analysis-calibrate.mjs): the stored Classic self-play games in `data/selfplay/`
(DATA.md) that ended with a King or a repetition draw (1/2), every 3rd (depth 4) or 6th position after the random opening, scored with
the analysis search (`estimateScore` at the depth given; positions where the search already sees a forced King are
left out), k by maximum likelihood on half of the games (split by game id), checked on the other half.

Fits (k on all positions; the table is the checking half, with k from the fitting half):

| Depth (mean of) | Games | Positions | k | Log-loss, checking half (coin flip 0.693) | Score near 0: side to move won |
|---|---|---|---|---|---|
| 4 (3 and 4) | 996 | 12,000 | 0.0185 | 0.571 | 50.1 % |
| 5 (4 and 5) | 659 | 4,000 | 0.0136 | 0.574 | 45.5 % |
| 3 alone, no mean | 622 | 4,000 | 0.0063 | 0.635 | 43.3 % |
| 4 alone, no mean | 996 | 12,000 | 0.0072 | 0.627 | 59.1 % |

The curve gets flatter with depth (deeper scores are larger for the same chance). In middlegame positions the page
reaches depth 5-6 after 5 s and 6-7 after 20 s (measured on this machine, three lines or one alike), so it uses the
deepest fit: k = 0.0136 (depth 5). A depth-6 run did not finish in 100 minutes.

Depth 5, checking half (1,933 positions, k = 0.0129 from the fitting half):

| Score (side to move) | Positions | Actual result | Estimate |
|---|---|---|---|
| −600..−400 | 2 | 0.0 % | 1.0 % |
| −400..−250 | 42 | 2.4 % | 2.2 % |
| −250..−150 | 56 | 8.9 % | 6.6 % |
| −150..−75 | 75 | 14.7 % | 20.5 % |
| −75..−25 | 118 | 19.5 % | 35.0 % |
| −25..25 | 1040 | 45.5 % | 52.8 % |
| 25..75 | 269 | 59.9 % | 63.5 % |
| 75..150 | 141 | 89.4 % | 78.2 % |
| 150..250 | 98 | 88.3 % | 93.4 % |
| 250..400 | 91 | 98.9 % | 97.7 % |
| 400..600 | 1 | 100.0 % | 99.0 % |

Depth 4, checking half (5,632 positions, k = 0.0196 from the fitting half):

| Score (side to move) | Positions | Actual result | Estimate |
|---|---|---|---|
| −600..−400 | 6 | 0.0 % | 1.0 % |
| −400..−250 | 200 | 1.5 % | 1.0 % |
| −250..−150 | 218 | 7.8 % | 1.9 % |
| −150..−75 | 277 | 15.0 % | 12.1 % |
| −75..−25 | 414 | 23.7 % | 29.9 % |
| −25..25 | 3445 | 50.1 % | 50.5 % |
| 25..75 | 468 | 74.9 % | 69.5 % |
| 75..150 | 281 | 85.6 % | 87.9 % |
| 150..250 | 183 | 94.3 % | 98.1 % |
| 250..400 | 138 | 97.1 % | 99.0 % |
| 400..600 | 2 | 100.0 % | 99.0 % |

Limits of this estimate: the games are computer self-play (players of equal strength, both sides played by the same
program), so "winning chance" means "between two equal players of that strength"; after a long search the page shows
depth 6-7 and more (in simpler positions much more), where the right curve is flatter still, so late estimates are a
little too confident; positions with large scores are few. It is labelled "estimate".

## Game review thresholds (suggestions, December 2026)
Suggestions for stage 3, measured before it was built; the game review now uses the proposed thresholds and rules
("Game review" below, where the "Consistency check" compares the two). Same data as "Calibration" above (3,198
held-out games between equal bots, every position scored at depth 5, proofs up to 3 moves), with the refitted curve.

**Lichess's scale.** Lichess (source: `lila`, `modules/tree/src/main/Advice.scala`, with `WinPercent.winningChances` in
`scalachess`, read December 2026) computes "winning chances" on a **−1 to +1 scale**, 2 / (1 + exp(−0.00368208 · cp)) − 1,
and marks a move whose drop on that scale is at least 0.3 as a Blunder, 0.2 a Mistake, 0.1 an Inaccuracy. On a 0-100 %
scale of winning chance (what our estimate shows) that is **15, 10 and 5 percentage points**, half of "30, 20, 10".
Moves into or out of a forced mate are judged separately there ("Checkmate is now unavoidable", "Lost forced
checkmate sequence"), not on the percentage scale.

**How a move is measured here.** For every move after the random opening that does not end the game: the mover's
estimated chance before the move (the curve at the score of the position before) minus the mover's chance after it
(100 % minus the curve at the score of the position after, from the opponent's side), in percentage points. A
search-found King counts as 99 % / 1 % (as on the page). **Proved forced-King events**, kept apart: "allowed a forced
King" (after the move the opponent can force a King within 3 moves, proved, and the mover was not already proved
lost) and "missed a forced King" (the mover could force one, proved, and after the move the opponent is no longer
proved lost). 100,947 moves; for 4 of them a proof ran out of budget.

Lichess thresholds on our curve (15 / 10 / 5 points); per game = both players together:

| Moves of | Moves | Blunders per 100 moves (per game) | Mistakes | Inaccuracies | Mover lost the game after: blunder / mistake / inaccuracy / no label | Labels on a proved forced-King move (B / M / I) |
|---|---|---|---|---|---|---|
| All | 100,947 | 15.8 (4.97) | 7.1 (2.25) | 11.5 (3.62) | 61 % / 55 % / 53 % / 48 % | 5 % / 3 % / 6 % |
| Opening | 19,553 | 0.5 (0.03) | 1.2 (0.07) | 4.6 (0.28) | 70 % / 59 % / 57 % / 49 % | 2 % / 0 % / 0 % |
| Middlegame | 62,572 | 18.2 (3.57) | 9.5 (1.86) | 14.8 (2.90) | 61 % / 55 % / 52 % / 47 % | 4 % / 1 % / 4 % |
| Endgame | 18,822 | 23.3 (1.37) | 5.5 (0.32) | 7.4 (0.44) | 60 % / 55 % / 58 % / 48 % | 7 % / 11 % / 25 % |
| Strong games only | 36,207 | 4.3 (1.26) | 3.7 (1.07) | 6.9 (2.03) | 82 % / 69 % / 58 % / 48 % | 0 % / 0 % / 0 % |
| Noisy games only | 64,740 | 22.2 (7.33) | 9.1 (3.01) | 14.0 (4.62) | 59 % / 52 % / 51 % / 47 % | 6 % / 3 % / 7 % |

Proposed (35 / 25 / 15 points):

| Moves of | Moves | Blunders per 100 moves (per game) | Mistakes | Inaccuracies | Mover lost the game after: blunder / mistake / inaccuracy / no label | Labels on a proved forced-King move (B / M / I) |
|---|---|---|---|---|---|---|
| All | 100,947 | 2.6 (0.82) | 3.7 (1.17) | 9.4 (2.98) | 67 % / 61 % / 59 % / 49 % | 16 % / 6 % / 2 % |
| Opening | 19,553 | 0.0 (0.00) | 0.0 (0.00) | 0.5 (0.03) | 67 % / 86 % / 69 % / 50 % | 22 % / 0 % / 0 % |
| Middlegame | 62,572 | 2.4 (0.46) | 4.0 (0.79) | 11.8 (2.31) | 67 % / 62 % / 60 % / 48 % | 16 % / 6 % / 1 % |
| Endgame | 18,822 | 6.1 (0.36) | 6.4 (0.38) | 10.9 (0.64) | 66 % / 60 % / 57 % / 49 % | 15 % / 5 % / 4 % |
| Strong games only | 36,207 | 0.2 (0.05) | 0.8 (0.23) | 3.4 (0.98) | 66 % / 84 % / 83 % / 49 % | 0 % / 0 % / 0 % |
| Noisy games only | 64,740 | 4.0 (1.32) | 5.3 (1.77) | 12.8 (4.25) | 67 % / 59 % / 56 % / 49 % | 16 % / 6 % / 2 % |

Threshold sets compared (all 100,947 moves):

| Thresholds (percentage points) | Blunders per 100 moves | Mistakes | Inaccuracies | Labels per game | Labels per game, strong games | Lost after B / M / I / no label | Proved forced-King moves that get a label |
|---|---|---|---|---|---|---|---|
| 15 / 10 / 5 (Lichess) | 15.8 | 7.1 | 11.5 | 10.8 | 4.4 | 61 % / 55 % / 53 % / 48 % | 84 % |
| 30 / 20 / 10 (Lichess read literally) | 4.0 | 6.1 | 12.8 | 7.2 | 2.3 | 65 % / 61 % / 57 % / 48 % | 50 % |
| **35 / 25 / 15 (proposed)** | 2.6 | 3.7 | 9.4 | 5.0 | 1.3 | 67 % / 61 % / 59 % / 49 % | 41 % |
| 40 / 30 / 20 | 1.7 | 2.3 | 6.1 | 3.2 | 0.6 | 68 % / 62 % / 61 % / 49 % | 37 % |

Proved forced-King events: "allowed" 1.5 per 100 moves (0.47 per game; middlegame 1.2, endgame 4.0 per 100 moves,
opening almost never), "missed" 0.5 per 100 moves (0.16 per game). After an "allowed" move the mover lost 93 % of the
games (the opponent, often a noisy bot, does not always find the King): **a better sign of a lost game than any
percentage label** (Lichess thresholds: 61 % after a "blunder"). Between the strong bots (depth 5) both events almost
never happen (they see 3-move Kings themselves).

**What this shows.**
- **The Lichess thresholds flag far too many moves**: about 16 "blunders" per 100 moves, 5 per game, 11 labels per game
  in all; even between the strong bots 4.4 labels per game. A labelled move is only a little more often followed by a
  loss (61 % against 48 % for an unlabelled move). The reason: our estimate moves much more from move to move than
  Stockfish's in chess (the median drop is 1.9 points, but a tenth of all moves drop 20 points or more), especially in
  the endgame (23 "blunders" per 100 endgame moves), where scores are large.
- **Read literally (30 / 20 / 10)** the Lichess numbers still give 7 labels per game, 13 inaccuracies per 100 moves.
- **Proved forced Kings must stay their own category.** With the Lichess thresholds 84 % of them also get a label
  (often only "inaccuracy" in the endgame, where the position was already bad on the scale); with the proposed ones only
  41 %. In both cases the label understates them.

**Target rates (my choice, to confirm):** in games between equal players of this kind, about 2-3 blunders, 3-4
mistakes and 8-10 inaccuracies per 100 moves, so that a review of a 32-move game marks about 5 moves in all (one of
them a blunder), and close to none in games between strong players; each label must be followed by a loss clearly more
often than an unlabelled move, more often for the worse label.

**Proposed thresholds: Blunder 35, Mistake 25, Inaccuracy 15 percentage points** (0.70, 0.50 and 0.30 on Lichess's
−1 to +1 scale, a bit more than twice Lichess's). They give 2.6 / 3.7 / 9.4 per 100 moves (5.0 labels per game, 1.3
in the strong games), and the mover lost 67 % / 61 % / 59 % of the games after the label against 49 % without one.
Opening moves are almost never labelled (scores there stay small), endgame moves about twice as often as middlegame
moves.

**Proposed rules for the review:**
1. A move that **allowed a proved forced King** ("allowed a forced King in n") or **missed one** ("missed a forced win
   in n") gets that mark, not a percentage label, and it is listed first. Proofs as on the board (up to 6 moves).
2. Every other move: the drop in estimated chance, with the thresholds above.
3. No label when the mover was already proved lost before the move (there was nothing left to lose; on Lichess's scale
   such moves rarely count either, the chance being near zero already).
4. To check once the review exists: the rates on real (human) games, and whether the endgame needs higher thresholds
   than the middlegame. The drops depend on the curve: if k changes, these thresholds must be measured again.

Limits: bot games only (humans make other mistakes, and the noisy bot's errors are random); proofs only up to 3 moves
here (the review would look further, so it would find more "allowed" and "missed" events); one search depth (5).

## Game review (stage 3, December 2026)
**Review game** on the analysis board marks the inaccuracies, mistakes and blunders of a game, and the moves that
allowed or missed a forced King that the solver can prove. Code: `src/analysis-review.js` (pure),
`src/analysis-review-constants.js` (every threshold and limit, in one file), the worker messages in
`src/bot-worker.js`, the panel in `src/ui.js` (ARCHITECTURE.md).

**Where.** Classic games on the analysis board: finished games (Analyze), replays and loaded games. Not on a board
opened from a puzzle (its root is the puzzle position; there is no game to review), not in Marathon (no panel), never
during a live game (the board itself is not reachable then: "Fair-play rules"). Everything runs in the browser's worker;
nothing is sent to or stored on a server, and the marks are not exported (Copy game and Download game save the game as
loaded, as before). The marks stay while the board is open and go when it is left.

**How it runs.** The positions of the game line (the moves as loaded; variations are not reviewed) go to the computer
player's worker, which reviews them one after the other and reports each as soon as it is done:
- the analysis search (`AnalysisSearch`, as the live engine) to **depth 5**, the depth the estimate curve was fitted at
  (the estimate is the mean of the best scores of depths 4 and 5, as in "Calibration"), with **3 lines**;
- the proof search (`AnalysisProof`, the puzzle solver) for forced Kings **within 3 moves** of the side that builds it
  (**the solver depth limit**; the same as in the threshold study, so its event rates apply; a limit of 4 would cost
  about 0.35 s more per position), with a budget of **300,000 positions per position**: when it runs out, nothing is
  claimed for that position.
- The search table starts empty with each review and is kept from position to position (cap 200,000 entries, then
  cleared); it belongs to the review alone. Every position is searched to exactly depth 5, so the table never holds the
  deeper results that made the live evaluation jump ("Jumps after playing the best move"). Each position is searched in one piece, not in 50 ms slices,
  so the result does not depend on timing: the same game gives the same marks on every device
  (`test/analysis-review.test.js` checks that the slice length changes nothing; the browser test gets the same marks on
  a desktop and a phone). A Cancel takes effect after the position being searched (about 0.1-0.2 s).
- **Time budget per position:** the search to depth 5 plus the solver's 300,000 positions, with a safety limit of 15 s
  (a position that needs longer gets no estimate, and its move no percentage label; never seen in the measurements).
- **Timings** (this machine): in Chromium a stored 38-move game took **4.3 s** and a 65-move game **7.9 s** (about
  0.11-0.12 s per position). In Node, the 200 games of the consistency check took 179 ms per position (4 games at a time
  on 4 cores; 129 ms in the strong games, 205 ms in the noisy ones, which have more tactics and longer proofs), 6.6 s
  per game. Chromium's "CPU slowed 4x / 6x" setting does not slow the worker (the same times came out), so the time on
  a real phone was not measured; a phone's CPU is typically 2 to 4 times slower, so about 10-20 s for a 40-move game.
- A progress bar counts the positions; **Cancel** stops the worker and drops the partial result. The marks and the
  graph fill in from the start while the review runs. The live engine is paused meanwhile (its panel says so) and
  starts again when the review is over or cancelled; a hidden tab pauses the review like the engine.

**How a move is judged** (`analysisClassifyReview`), for the move from position A to position B:
1. The mover's estimated chance before (the curve at A's score) and after (100 % minus the curve at B's score, which is
   from the opponent's side; a King built by the move counts as 100 %, a repetition draw as 50 %). The **drop** is the
   difference in percentage points, as in the threshold study.
2. **Proven marks first** (their own category and wording, shown with a crown):
   - **Missed a forced King**: the mover could force a King within 3 moves (proved in A), and after the move the
     solver settles B with no forced King for the mover within its limit (or finds one for the opponent). A slower
     move that still forces a King is not "missed" (and gets no percentage label either). If the move also allowed a
     forced King, the mark says so ("..., and allowed one in n moves").
   - **Allowed a forced King**: after the move the opponent can force a King within 3 moves (proved in B), and before
     it the mover was not lost within that many moves (A was settled that far without a loss).
3. **The already-lost rule**: when A was a proven loss for the mover (every move lets the opponent force a King within
   3 moves), that move and all of that player's later moves get no percentage label; proven marks are still given.
4. **Never labelled**: the engine's best move (the search's first line, or a proven winning move); a move among the
   engine's 3 lines that the search itself scores less than the Inaccuracy threshold (15 points) below the best line
   (my reading of "within the engine's top lines": a line the engine scores 40 points worse is not a good alternative,
   so a move there can still be labelled); a move that keeps a proven forced King.
5. Otherwise the drop decides: **Inaccuracy from 15, Mistake from 25, Blunder from 35 percentage points** (a drop
   exactly at a threshold gets that label): the values proposed in "Game review thresholds". They belong to the curve
   (k = 0.0091) and to depth 5; if either changes they must be measured again.

**What is shown** (on phones and desktops; fixed heights, so nothing moves when the results arrive, which the browser
test checks):
- In the move list and the phones' Moves strip, a symbol after each marked move: **?!** inaccuracy (yellow), **?**
  mistake (orange), **??** blunder (red), a **crown** for the proven marks (violet). The colour always comes with the
  symbol; each colour has at least 3:1 contrast on every background it is drawn on (the panel, the current move, the
  movers' tints, the legend, the badge: `test/marker-contrast.test.js`). Titles, labels and a long press on a touch
  screen (shown in the notice line) say the mark in words ("Blunder: the estimated chance fell 38 points", "Allowed a
  forced King in 2 moves"). The **?** button opens the legend (the thresholds and the solver's limit).
- On a marked move: a badge with its symbol on the move's destination square, its words in the panel, **Show better
  move** (goes back one move and draws the engine's preferred move as an arrow in the engine arrow colour; the panel
  says "The engine prefers ... here") and, for the proven marks, **Show the line** (the solver's line becomes a
  variation in the tree, from the position after the move for "allowed", before it for "missed"; the board shows its
  first move and the right arrow steps along it).
- A graph of Red's estimated chance over the game (Red from below, as the estimate bar; a proof counts as 0 or 100 %),
  with the marked moves on it as their symbols and the move shown as a line; a click goes to that move, hovering shows
  the move and the estimate. A fixed 64 px box.
- When the review is done, a summary in the panel's head: for each side the number of inaccuracies, mistakes, blunders
  and proven marks; **Previous mistake** / **Next mistake** jump between marked moves. No accuracy percentage (not yet).
- Place (tester feedback, December 2026: the review must be found without scrolling):
  - **Wider than 1100 px:** a column of its own left of the board (220 to 280 px wide), on every analysis board. Its
    rows have fixed heights: the title with **?** (the legend); Review game, or the progress and Cancel, or the
    summary (one line per side); the graph (96 px); the mark of the move shown (two lines); Previous / Next mistake
    with Show better move between them, and Show the line. Where this board cannot be reviewed, the panel shows the
    button disabled with the reason ("Only Classic games can be reviewed.", "A puzzle position cannot be reviewed.").
    The column is always there, so the board never shifts sideways when the results arrive; on the analysis board the
    board is narrower than before by that column (at 1366 x 768 it is sized by the height anyway). The right column
    keeps the engine, the step buttons and the move list.
  - **1100 px and narrower (phones, phones held sideways, tablets):** the review strip, one row of fixed height (48 px)
    directly above the step buttons (after the bottom player's row): Review game with "Marks the mistakes" and a
    details button; while it runs the progress ("12 / 38") and Cancel; after it the counts for each side as two lines
    of chips (a button that opens the details) and Previous / Next mistake. The details (the panel above: graph, the
    mark of the move shown, Show better move, Show the line, the legend) open as a bottom sheet over the lower part of
    the page, without dimming the board; ×, Esc or a tap outside closes it. On phones the analysis board's width now
    reserves the strip's row (`--stable-h` minus 434 px instead of 380 px), so the strip and the step buttons are on
    the first screen at 360 x 740 (the board is then 306 px instead of 344 px; at 390 x 844 it is unchanged).
  - The result card of a finished Classic game (local, against the computer, online, replay) has **Review game** next
    to **Analyze**: it opens the analysis board at the start of the game and starts the review. Not on a puzzle's card.
  - On the analysis board the phones' Moves strip has one fixed width (132 px), so a symbol (or a longer move) never
    moves the step buttons.

### Consistency check (200 self-play games)
`node scripts/analysis-review-check.mjs --scores scores-depth5-heldout4000.jsonl.gz --games 200 <the four runs>`
(the files are on the data branch `data/selfplay-cloud-1`; 5.5 minutes on 4 cores): the first 200 held-out games in
the threshold study's order, equal-strength pairings only (72 strong, 128 noisy; 6,234 moves after the random
opening, not counting the move that ends the game, as in the study). Three ways, to separate the causes of a
difference:

| Way | Labels per game (?! / ? / ??) | Proven marks per game (allowed / missed) | Marked moves per game | Strong games | Noisy games |
|---|---|---|---|---|---|
| A: the study's rule on its stored scores | 4.72 (2.75 / 1.10 / 0.87) | 0.62 (0.45 / 0.17) | 5.33 | 1.17 | 7.67 |
| B: the review's classifier on the stored scores (no top lines there) | 4.43 (2.68 / 1.04 / 0.71) | 0.61 (0.44 / 0.17) | 5.04 | 1.17 | 7.22 |
| C: the review as the page runs it | 3.61 (2.06 / 0.89 / 0.67) | 0.61 (0.44 / 0.17) | **4.21** | **0.06** | 6.55 |

- **A reproduces the study** for these games (study, all 3,198 games: 5.0 labels per game, 1.3 in the strong games;
  here 4.7 and 1.2), so the sample is representative.
- **A to B** (5.33 to 5.04): a move with a percentage label and a proven event now has one mark, not two; the
  already-lost rule and "keeps a proven forced King" remove a few more labels.
- **B to C** (5.04 to 4.21; strong games 1.17 to 0.06): the scores are the same (the stored depth-5 scores and the
  review's own scores, with its kept table and three lines, give a different mark on only 20 of the 6,234 moves, by a
  point or so at a threshold). The cause is **the rule that the best move and close top lines are never labelled**:
  171 moves, of which 119 were the engine's own best move (81 in the strong games) and 52 a top line within 15 points
  of it. In the strong games both players are this depth-5 search, so they play the review's best move nearly every
  time: the study's 1.2-1.3 labels per game there were the estimate moving from one position to the next (depth 5 sees
  more one move later), not errors of the move. A review cannot blame a move it would have played itself.
- **Proven marks** are unchanged by the classifier (0.61 per game; the study: 0.47 allowed and 0.16 missed per game),
  and there are none in the strong games, as in the study.
- So the review marks about **4.2 moves per game** between bots of this kind (the target was "about 5"), almost none
  between strong (depth-5) players (the study's 1.3 was noise, see above), and about 6.5 per game in the noisy games.
  If testers find too few marks in human games, the Inaccuracy threshold is the one to lower first.

Not verified: real human games (their rates are unknown) and the time on a real phone.

## Tests
- `test/analysis-tree.test.js`: tree operations (add, branch, promote, delete, navigate), position keys, positions
  without legal moves, the session interface, `playLine`, the fair-play guard.
- `test/analysis-engine.test.js`: playing levels unchanged; every move of every line legal in sequence; multi-line
  moves distinct and the best line as in a one-line search; shipped puzzles (the search plays the stored solution and
  scores it as a King in n, the proof finds "King in n" with the solution's first move, defence puzzles); proofs of a
  lost position and silence when nothing is proved; Marathon never proved; the estimate (monotonic, antisymmetric,
  never certain) and its averaged score; the time limit; worker messages (replace, pause, resume, stop); the cache;
  the settings.
- `test/analysis-consistency.test.js`: bar, label and lines agree on fixed positions (a proof wins everywhere, whatever
  the estimate says, 99 % for the other side included); a refuted line goes down, also in a real position where the
  estimate likes it (90 %) and Red forces a King in 4; late answers and answers about another position are dropped;
  proofs are remembered; swapped colours give the mirror image, also after a move; what was analysed before does not
  change the numbers; the evaluation carried over after playing a line's move.
- `test/analysis-curve.test.js`: the refitted estimate curve: 50 % at equal evaluation, increasing, both sides add up to
  100 %, the fitted steepness.
- `test/analysis-guard.test.js`: the guard in the page code.
- `test/analysis-review.test.js`: the game review's classifier with fixed fake evaluations (each threshold exactly at
  and just below the boundary, the real curve, the best move and close top lines never labelled, "allowed" and
  "missed" overriding the percentage labels and needing settled proofs, the already-lost rule, a King and a
  repetition draw, positions without an estimate, the counts and Previous / Next), the review job on a short real game
  (depth 5, the lines in the moves' own notation), its independence of the slice length, and the worker messages.
- `test/marker-contrast.test.js`: also the review colours (3:1 on every background they are drawn on).
- Browser tests (`npm run test:e2e:review`): at 1366 x 768, 1920 x 1080, 390 x 844 and 360 x 740 the Review button
  is completely inside the first screen without scrolling (on phones the step buttons too), the board and the step
  buttons keep their boxes while the review runs and after it; the strip's targets are 44 px; the phones' details
  sheet, its legend and Esc; Review game on a finished game's result card starts the review; a Marathon game and a
  board from a puzzle show the disabled button with the reason. `SHOTS=<folder>` saves the screenshots.
- Browser tests (`npm run test:e2e:layout`, check `review`): a stored game reviewed with the real engine on a desktop
  and a phone: Cancel, the paused engine, the exact marks and summary, the jumps, the badge, the Moves strip, Show
  better move, Show the line, the legend, a click on the graph, 44 px targets, no sideways scrolling, and nothing
  moving while the results arrive.
- Browser tests (`npm run test:e2e`, `npm run test:e2e:mobile`): a loaded game, stepping, a variation, engine lines and
  arrows, a line's moves played into the tree, Stop, Lines and Show arrows, a Marathon game with the engine disabled,
  no Analyze during a live game; on phones the engine strip (off by default, one line and an arrow when switched on,
  expanded, the move tree in the Moves sheet), with no sideways scrolling and tap targets of at least 44 px.
