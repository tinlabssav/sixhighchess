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
- **From a puzzle** ("Analyze this position", December 2026): only the puzzle position. It is the root of the tree,
  labelled "Puzzle position"; the move list starts there, stepping back stops there (the first and previous buttons
  are disabled), and neither the solution nor anything of the game the puzzle came from is shown. The game up to the
  position is kept only as the root's engine state (`AnalysisTree` option `hidden`), because Ko and the repetition
  draw depend on it: legal moves and the engine use it (a move that only the Ko rule forbids is refused and never
  analysed). Copy game, Download game, Back to the game and Play on from here are not offered there (a puzzle's game
  is not shared this way, and Play on would start a game with it). Imported games, replays and finished games still
  show the whole game.

## Variation tree
`AnalysisTree` keeps every position reached (as an engine state, so Ko and repetition are exact). The game line (the
moves as loaded) is never deleted. A move that was already played from this position (in any line) follows that line;
any other move starts a new variation. **Make main line** puts the variation shown first at every branch on the
way; **Delete from here** removes the move shown and everything after it (never the game line); **Back to the game**
goes to the nearest position of the game line. Every move has a small disk in its mover's colour; on a board opened from
a game against the computer the moves are labelled "You" and "Computer". A position where the side to move has no legal move (BOT.md, "A
position with no legal move") shows "No legal moves in this position"; stepping back works.

## Your own arrows and circles
Tester feedback (December 2026). Drawings are green, the engine's arrows gold; both are shown together.
- Mouse: drag with the right button from one square to another for an arrow; right click a square for a circle.
  Drawing the same arrow or circle again removes it. The right button never makes a move (the context menu is off on
  the board of the analysis board only).
- Touch: the pencil in the toolbar (the control bar under the board on phones, under the move list on a desktop) turns
  drawing on: drag between squares for an arrow, tap a square for a circle; moves are off while it is on, and the hint
  line says so. Tap the pencil again to play moves. It works with a mouse too (left button).
- **Clear drawings** (next to the pencil) removes the drawings of the position shown.
- Drawings belong to a position (the same key as the engine's cache) and stay while the board is open: stepping away
  and back shows them again. They are never exported and go when the board is left.
- Touch targets: the pencil and Clear drawings are 44 x 44 px on phones. `scripts/e2e-layout.cjs` check `draw`.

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
  400,000 or 150,000 (the memory this takes was not measured). The table is kept while the board is open (stepping back
  and forth finds the positions again) and dropped when the board is left.
- Results are kept per position for the session (`AnalysisCache`, at most 400 positions): stepping back to a position
  shows its analysis at once; a finished one is not searched again (press **Analyse** to search it again).
- The panel does not move anything (tester feedback, December 2026): its rows have fixed heights (the head with the
  engine switch, depth and speed, Analyse/Stop; one status row for the estimate, a proof or a message; room for three
  lines, each cut off after one row; the options), so its height never follows what the engine finds. On a desktop it
  stays above the move list at that fixed height; between 700 and 1100 px and on phones it comes after the move panel,
  so the step buttons (◀ ▶) sit directly under the board and the player rows. `scripts/e2e-layout.cjs` (check
  `engine`) feeds results of every size and checks that the board and the step buttons stay exactly in place.
- **Lines** (tester feedback, December 2026: choosing 2 or 3 often showed no new line). The cause: the result cache
  kept the deeper result of the earlier one-line search, and a result with more lines replaced it only once the new
  search was deeper still, which within the time limit it often never was (measured: one line reached depth 11 in
  4 s; three lines then reached depth 8 in the next 4 s, and the page kept showing the single line). The second line
  was searched; it was neither cut off nor a duplicate. Now a result asked for with more lines replaces one with fewer
  (`AnalysisCache.put`). Searching more lines costs time: to depth 6 on 8 open positions, 2 lines took 1.24 times and
  3 lines 1.69 times as long as one line (the search itself is unchanged).
  What is shown (`analysisLinesToShow`, `src/analysis-display.js`): different first moves only; never more lines than
  legal moves; when the side to move can build a King at once, only the moves that do (from the legal moves, about
  0.6 ms once per position); when the best line is a forced King (found or proved), only other forced Kings;
  otherwise a further line only if it is not a forced King for the opponent (unless every line is) and its estimated
  chance is at least **10 %** or its score at most **150 points** below the best line's (so the best defences in a lost
  position can still be compared). The Lines choice offers only what can be shown: none with one legal move; 2 and 3
  are disabled, with "No other lines in this position", when the position cannot show them (fewer legal moves, a
  single King in one, or fewer lines worth showing than were searched). The person's choice is kept and used again
  where it makes sense.
- With the engine off, nothing that needs it is shown (Lines, Show arrows, Analyse/Stop, the expand button on phones);
  the panel keeps its height, so the board and the step buttons do not move. (There is no "Show errors" option.)
, off with one line on a touch device; **Lines** (1, 2, 3), **Show
  arrows** and the engine switch are remembered (`settings.analysis`).
- Responsiveness (`node scripts/analysis-perf.cjs`, Chromium, 12 s of analysis while stepping every 1.5 s): no long
  tasks (main-thread work of 50 ms or more) at full speed, with the CPU slowed 4 times, or as a phone with the CPU
  slowed 6 times; a 16 ms timer was at most 6, 30 and 46 ms late.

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
shown with 100 %)? Does every move of the side to move let the opponent force a King within n moves ("Every move here
lets White force a King within n moves", 0 %)? It stops at the first answer.

- Limits: n up to 6; a budget of 4 million positions on a desktop and 1.5 million on a touch device, with 35 % of
  each time slice until it is done. When the budget runs out nothing is said: the page never claims "no forced win".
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

### Calibration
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
deepest fit: **k = 0.0136** (depth 5). A depth-6 run did not finish in 100 minutes.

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

## Tests
- `test/analysis-tree.test.js`: tree operations (add, branch, promote, delete, navigate), position keys, positions
  without legal moves, the session interface, `playLine`, the fair-play guard.
- `test/analysis-engine.test.js`: playing levels unchanged; every move of every line legal in sequence; multi-line
  moves distinct and the best line as in a one-line search; shipped puzzles (the search plays the stored solution and
  scores it as a King in n, the proof finds "King in n" with the solution's first move, defence puzzles); proofs of a
  lost position and silence when nothing is proved; Marathon never proved; the estimate (monotonic, antisymmetric,
  never certain) and its averaged score; the time limit; worker messages (replace, pause, resume, stop); the cache;
  the settings.
- `test/analysis-guard.test.js`: the guard in the page code.
- Browser tests (`npm run test:e2e`, `npm run test:e2e:mobile`): a loaded game, stepping, a variation, engine lines and
  arrows, a line's moves played into the tree, Stop, Lines and Show arrows, a Marathon game with the engine disabled,
  no Analyze during a live game; on phones the engine strip (off by default, one line and an arrow when switched on,
  expanded, the move tree in the Moves sheet), with no sideways scrolling and tap targets of at least 44 px.

## Next: game review (stage 3)
A pass over a finished game with the same proof search, marking each move that allowed a forced King ("allowed a
forced King in n") or missed one ("missed a forced win in n"), with the line, on the analysis board.
