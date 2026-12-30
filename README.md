# Turrifex (based on Six MaKING by József Dorsonczky)

A website for playing an abstract strategy game inspired by Six MaKING.

Rules engine, hot-seat web game and tests. The name "Six MaKING" is deliberately not used as a product name until the rights are cleared:
the game is called **Turrifex** and credits the original game. Modes are called **Classic** (engine mode `basic`) and **Points** (engine mode `sixth`).

Pure JavaScript (ES modules, no dependencies, Node >= 18 or any modern browser).

```
npm test        # runs every test in test/ with the built-in node:test runner
```

## Layout

```
src/engine.js            rules only: state, legal moves, applying moves, notation   (pure, no DOM)
src/session.js           LocalSession: hot-seat game with undo/redo; the interface the UI talks to
src/remote-session.js    RemoteSession: the same interface for an online game, driven by server messages
src/protocol.js          online protocol: message checks, error codes, rate limit (see PROTOCOL.md)
src/names.js             the rule for player names, shared by the server and the page
server/room.js           GameRoom: one online game on the server, the only judge of moves and clocks
server/create.js         checks "create game" requests, makes game ids
server/limits.js         limit on creating games (20 an hour per client address)
server/lobby.js          Lobby: open public games and Play now pairing (pure, time passed in)
src/lobby-protocol.js    lobby messages, limits and the Play now presets (shared by the lobby and the page)
src/lobby-client.js      browser side of the lobby: WebSocket while the Lobby window is open
src/new-game.js          the front page's game windows: rows per window, time presets, remembered values (pure)
src/front-page.js        the front page's boxes and the first-visit "Your name" rule (NAME_POPUP_FIRST_VISIT_ONLY)
src/clock-sync.js        estimates the server's clock so online clocks show what the server counts
src/online.js            browser side of online play: WebSocket, reconnecting, seat token
src/game-record.js       game records: export to text and import (FORMAT.md), replay through the engine
src/replay-session.js    ReplaySession: a finished or loaded game, read-only, with the LocalSession interface
src/bot.js               computer opponent: search and evaluation, four levels (pure, seeded; ARCHITECTURE.md)
src/bot-worker.js        the computer's Web Worker (in dist/index.html it runs the page's own script)
src/bot-session.js       BotSession: a local game against the computer (take-back removes your move and the reply)
src/solver.js            puzzles: exhaustive proof search (forced King in N, only move), shared by miner and page (PUZZLES.md)
src/puzzles.js           puzzles: format, ids, symmetry, move check, order and progress (pure)
src/puzzle-session.js    PuzzleSession: one puzzle on the board, with the LocalSession interface
src/rush.js              Puzzle Rush: quick-puzzle pool, seeded order, run clock and strikes, personal best, last run, share text (pure)
src/rush-board.js        Rush leaderboard: weeks, ranks, limits, request parsing, codes (pure, shared with the server)
src/warmup.js            Beginner puzzles (also the Rush warm-ups): the "obvious King in one" rule, the judge, order, patterns (pure)
src/daily.js             daily puzzle: UTC days, fallback pick, server-synced clock, stopwatch, streak, share text (pure)
src/daily-results.js     daily puzzle results on the server: request checks, minimum solve time, limits (pure)
puzzles/daily.json       the daily schedule, date -> puzzle id (npm run daily:schedule; append-only)
scripts/daily-schedule.mjs  makes and extends puzzles/daily.json (weekday bands, Defend cap, no repeats, 30-day source gap)
scripts/og-image.mjs     the link-preview picture static/og/turrifex-1200x630.png (npm run og:image; committed)
src/analysis-tree.js     analysis board: the variation tree, position keys and the fair-play guard (pure; ANALYSIS.md)
src/analysis-session.js  AnalysisSession: the analysis board's game, with the LocalSession interface
src/analysis-engine.js   analysis board: multi-line search, proof search, estimate curve, result cache (pure; ANALYSIS.md)
src/analysis-review.js   analysis board: game review, the review job and the classifier of the marks (pure; ANALYSIS.md)
src/analysis-review-constants.js  the game review's thresholds and limits, in one place
src/result-view.js       how a game's end is shown: RESULT_DELAY_MS, the pause before the result card (pure)
scripts/analysis-calibrate.mjs  fits the estimate curve on the stored self-play games (npm run analysis:calibrate)
scripts/analysis-consistency.mjs  checks that the analysis board's numbers and proofs agree (npm run analysis:consistency)
scripts/analysis-lines-time.mjs  how long the analysis board needs with 1, 2 and 3 lines (ANALYSIS.md, "What more lines cost")
scripts/analysis-tempo.mjs      measures the odd/even effect and evaluation jumps on stored games (ANALYSIS.md, "Tempo fights")
scripts/analysis-perf.cjs       measures how responsive the page stays while the engine analyses
scripts/analysis-review-check.mjs  the game review's rates on stored self-play games, against the threshold study
puzzles/classic.json     the shipped puzzles (npm run puzzles:build); puzzles/blocklist.json: withdrawn ids; puzzles/verified.json: what passed the audit
puzzles/beginner.json    the Beginner band (also the Rush warm-ups), kept apart from the proved set (npm run puzzles:warmup, scripts/warmup-mine.mjs)
scripts/puzzles-*.mjs    puzzles:mine (stored games -> candidates), puzzles:build, puzzles:verify (re-proves every puzzle),
                         puzzles:audit (every puzzle by every rule), puzzles:withdraw (takes a faulty one out)
scripts/expert-*.mjs     puzzles:expert:mine (stored games -> chains of 3 or more only moves), puzzles:expert:build (the Expert band)
scripts/bot-ladder.mjs   matches between the computer's levels (npm run bot:ladder, slow, not in CI)
scripts/bot-check.mjs    the computer plays legal moves inside its time budget (npm run bot:check, slow)
scripts/bot-scan.mjs     evaluation experiments: changed weights against the defaults, with error bars (npm run bot:scan; BOT.md)
scripts/bot-selfplay.mjs self-play positions with their final result, for tuning weights later (npm run bot:selfplay)
scripts/bot-match-lib.mjs shared by the two above: virtual clock, random openings, statistics
src/retention.js         how long the server keeps games and other data (one place, for the privacy policy)
worker/game-record-route.js  GET /api/games/<id>: the replay of a finished game
worker/game-host.js      what the game's Durable Object does (storage, alarms, sockets), testable without Cloudflare
worker/daily-routes.js   /api/daily and /api/daily/*: the day, open, result, stats, delete, visibility, report
worker/daily-host.js     what a day's Durable Object (DailyDO) does: results, counts, the fastest, retention alarm
worker/rush-routes.js    /api/rush/start, finish and board
worker/rush-host.js      what the Rush leaderboard's Durable Object (RushDO) does: runs, boards, limits, retention alarm
worker/preview.js        link previews: Open Graph and Twitter tags for / and /daily, written by the Worker
worker/create-limiter.js counts game creations per client without storing addresses
worker/lobby-host.js     what the lobby's Durable Object does (storage, alarm, sockets), testable without Cloudflare
worker/create-flow.js    the steps of creating a game (limits, the lobby listing), testable without Cloudflare
scripts/e2e-online.cjs   browser test of online play (npm run test:e2e, with npm run dev:e2e running)
scripts/e2e-mobile.cjs   browser test of the phone interface (npm run test:e2e:mobile, with npm run dev:e2e running)
scripts/mobile-shots.cjs contact sheets of the phone screens: docs/mobile/contact-<language>.jpg
scripts/e2e-layout.cjs   layout, keyboard and clarity checks in Chromium, Firefox and WebKit (npm run test:e2e:layout)
scripts/e2e-rush.cjs     browser test of Puzzle Rush: countdown, top bar, strikes, end screen, phones (npm run test:e2e:rush)
scripts/e2e-survival.cjs  browser test of the Survival mode: strikes, reload, two tabs, long runs, end of the pool, phones (npm run test:e2e:survival)
scripts/e2e-rush-board.cjs  browser test of the Rush leaderboard with the real server code (npm run test:e2e:rush-board)
scripts/e2e-rush-results.cjs  browser test of the Rush results in Chromium, Firefox and WebKit: boxes open new tabs, reload, Back (npm run test:e2e:rush-results)
scripts/e2e-beginner.cjs browser test of the Beginner band: first visit, band selector on phones, no server call (npm run test:e2e:beginner)
server/rush-check.js     checks a finished Puzzle Rush run by replaying it with the server's seed (pure)
server/reports.js        milestone 9: the rules for a report and for deleting a game (pure)
server/admin-auth.js     milestone 9: the admin token check (constant-time comparison)
worker/reports-host.js   milestone 9: what the reports Durable Object does (storage, limits, 90-day cleanup)
worker/moderation.js     milestone 9: the report, delete and admin HTTP routes (pure, testable)
worker/headers.js        milestone 9: security headers, noindex paths, _headers and robots.txt text
worker/log.js            milestone 9: the only server-side logging (fixed fields, never personal data)
src/admin.js             milestone 9: the admin page at /admin (reports, mark handled, take down)
src/legal.js             milestone 9: Privacy Policy, Terms of Use and Credits in six languages (DRAFTS)
src/site-config.js       milestone 9: your name, address, contact email (placeholders to fill in before launch)
scripts/check-launch.mjs milestone 9: lists placeholders and DRAFT markers left (npm run check:launch)
static/fonts/            self-hosted fonts (open licence, THIRD-PARTY.md); build.mjs copies them to dist/fonts/
src/storage.js           saved settings (turrifex.settings.v1, incl. your name; moves the old sixmaking.settings.v1 once)
src/ui.js                browser UI (SVG board, selection, move list, overlays)
src/style.css            styles (single dark theme, wooden board drawn with SVG noise filters)
src/index.template.html  page skeleton, setup dialog, rules dialog
build.mjs                inlines everything into one file:  node build.mjs  ->  dist/index.html
dist/index.html          the playable game (double-click to open; no server needed)
src/echo.html            WebSocket echo test page, copied to dist/echo.html
worker/                  Cloudflare Worker and the EchoRoom Durable Object (see ARCHITECTURE.md)
wrangler.jsonc           Cloudflare configuration: Worker name, static files from dist/, Durable Objects
test/                    engine tests (rules) and session tests
.github/workflows/test.yml  CI: runs npm test on every push and pull request, checks dist/ is rebuilt
```

```
npm test            # all tests
node build.mjs      # rebuild dist/ after changing anything in src/
npm install         # once, installs wrangler (Cloudflare's tool; needs Node 22.19+)
npm run dev         # build and run the site locally at http://localhost:8787 (try /echo.html)
npm run dev:e2e     # the same, with short limits for testing (claim victory after 3 s instead of 2 minutes) and a test admin token
npm run check:launch  # lists placeholders and DRAFT markers left in the legal texts (not part of CI)
npm run deploy      # build and publish to Cloudflare (logs you in the first time)
```

### The front page
Opening the site shows the board in its starting position (decoration only) and seven boxes: **Daily puzzle**, **Play Classic**,
**Play Marathon** (both online), **Puzzles**, **Puzzle Rush**, **Play against Computer** and **Play Local Game**. Each game box opens a
small window with only its own choices; time control is a row of presets (Unlimited, 1+0, 3+2, 5+3, 10+0, 15+10) and
**Custom**, which shows the base and increment controls. Each window remembers its last values. The header has
**Lobby**, **Settings** and **Rules**; the title **Turrifex** (or the key `N`) returns to the front page, asking first if
a local or computer game is in progress (an online game is just left; its link puts you back in your seat).
On the first visit a small **Your name** window offers a guest name to keep or change (Enter saves; X, Esc or a click
outside keep the guest name). It does not appear again, nor when the page is opened through a game, replay or puzzle
link. The offline file has no Lobby and no online boxes.

### Playing against the computer
On the front page choose **Play against Computer**: mode, a level (Beginner, Easy, Medium, Hard), your colour, time
control and board size (and the target score in Marathon). The computer thinks in your browser (also in the offline file);
Hard takes up to about 3 seconds a move. Take-back removes your last move and the computer's reply.

**The end of a game** (online and against the computer): when a move builds the King, the final position stays on screen
for 1 second with the last move marked, and then the result appears; a click, a tap, Enter or Esc shows it at once.
A resignation, a lost time or an abort shows the result at once, as do games on one screen, replays and loaded games.
The result says **You won** or **You lost** (a draw: Draw), with its reason (a King, on time, resignation), a gold cup
or a muted red arrow, and the same words in the page title; spectators and games on one screen still read "Red wins".

### Daily puzzle
The first box on the front page, **Daily puzzle**, shows today's number (Daily #1 was 21 December 2026), whether you
solved it (on the first try, and in what time), your streak of days in a row and the time until the next one (at
midnight UTC, the same puzzle for everybody). It opens the puzzle with a "Daily" label and unlimited attempts. After the
solve: **Share result** (a line like "Turrifex Daily #12: solved on the first try in 0:42, streak 7" and the link,
no moves) and, on the site, how many solved it and the fastest first-try solvers. Opened again that day it shows the solved state (the solution on the
board, your result, the leaderboard, the countdown); **Try again** is practice and changes nothing. The address `/daily` opens it
directly (`#daily` in the offline file), and pasting the site link into a chat shows a preview card.
`npm run daily:schedule` extends the schedule; `npm run check:launch` warns when fewer than 60 days are left
(PUZZLES.md "Daily puzzle").

### Puzzles
Press **Puzzles** on the front page. Each puzzle is a position from a real (computer) game: either build a King in a given
number of moves against every defence, or find the only move that does not lose. Pick a difficulty (Beginner, Easy,
Medium, Hard, Expert). In **Expert** you must find the only saving move three or more times in a row; the page does not say how
often. **Beginner** has 240 easy "build a King in one move" puzzles where any King counts: the goal is shown at
once, there are no hints, and they are worth no points (they never go to the server). A first visit starts in Beginner and
moves on to Easy after 10 Beginner puzzles are solved; a band you choose yourself is kept. In the other bands, at first only whose turn it is is shown: **Hint** reveals the goal (for example "build a King in 4 moves"),
**Second hint** shows which tower to move, **Show solution** plays it through (the puzzle then does not count as
solved), **Skip** and **Next** go on. After a wrong move the opponent's best answer is played on the board ("That move has a
good answer", which does not give the goal away); **Try this move again** (or Enter) goes back to just before that
move, keeping your right moves, and **Restart puzzle** starts it again (a puzzle solved after a wrong move is not
"solved at the first try"). A line in the puzzle panel says "Correct so far" while you are on the right track, and
"Not the right move" after a mistake. A move that also wins, only more slowly, is told so. The move list starts with the opponent's last move.
A square you may not move to only because of the Ko rule is marked with a dashed red frame and a "no entry" sign, and
tapping it says why (in games too).
Which puzzles you solved, and how many hint steps you used on each (0, 1, 2, or 3 for the solution; the most ever
used), stays in your browser; **Reset progress** forgets it.
A puzzle has its own address (`#puzzle/<id>`). The offline file carries the easiest puzzles; the site loads all of
them. Adding `?review` to the address shows the solutions and lets you mark bad puzzles (PUZZLES.md).

### Puzzle Rush
**Puzzle Rush** (front page, or the button on the Puzzles screen, or `#rush`) has two modes, chosen on its start screen.
**3 minutes** (`#rush/3min`): solve as many quick puzzles as you can
in 3 minutes; the third wrong move ends the run early. After a 3-2-1 countdown the clock runs without a pause (also
when you switch tabs). Every run starts with three warm-ups: a King in one move that is easy to see (a whole tower
one step onto another tower), from the Beginner band; they count in the score (one constant, `WARMUP_COUNTS_IN_RUSH_SCORE`). Then the first five
correct answers are Easy puzzles, then Medium, and from the 15th Hard. A wrong
move is a strike: the right move is shown for a moment, then the next puzzle comes. No hints, no skip. The bar above
the board shows the time left, the score and the strikes. At the end: the score, your personal best (kept in this
browser), the accuracy, one box per puzzle of the run (each opens that puzzle's page in a new tab), **Play again** and **Share result** (a spoiler-free line such as "Turrifex Puzzle Rush: 12
solved in 3 minutes, 86% accuracy"). Browser check: `node build.mjs && npm run test:e2e:rush` (PUZZLES.md "Puzzle Rush").
The results have their own address, `#rush/results`: they survive a reload and the Back button, **Last run** on the
Puzzles screen opens them again, and a puzzle opened from a box has **Back to rush results**. This browser keeps the last
run only, and a personal best for each mode.

**Survival** (`#rush/survival`): no time limit, the run ends at the third strike. It uses all 3,003 puzzles, also the
wins in 3 and 4: three warm-ups, then Easy until the 10th correct answer, Medium until the 25th, Hard until the 40th, then Expert. After a strike
the right move is shown for 1.5 s (a click, tap or key skips it) and the next puzzle comes. The time counts up, as
information. A reload or leaving the page keeps the run: the start screen offers to go on.
Browser check: `node build.mjs && npm run test:e2e:survival` (PUZZLES.md "Survival").

**Rush leaderboard** (button on the start and end screens): this week (Monday to Sunday, UTC) and all time, for each mode. The
server starts each run and checks it; ranks depend on the score only, equal scores share a rank. Without the server, and in the
offline file, a run is "Not ranked" and only the personal best counts. No accounts: another browser is another player. The checks
stop casual cheating, not a determined cheater (PUZZLES.md "Rush leaderboard"; cleaning the boards: ADMIN.md). Browser check:
`node build.mjs && npm run test:e2e:rush-board`; CPU cost of a check: `npm run rush:cost`.

```
npm run puzzles:mine -- --minutes 60   # find puzzle candidates in the stored bot games (data/selfplay/)
npm run puzzles:build                  # rate them with the bot levels and write puzzles/classic.json
npm run puzzles:verify -- --threads 4  # re-prove every shipped puzzle, with the independent reference check (CI: a sample of 20 a day)
```

### Analysis board
Press **Analyze** on a finished game (its result card or the move panel), on a replay, after a local game or a game
against the computer is over, or **Analyze this position** after finishing or giving up a puzzle. A game opened with
**Load game** opens there directly. A finished or loaded game opens at its start (move 0); the last button goes to the end. From a puzzle it shows only the puzzle position (labelled "Puzzle position"; the
solution and the game it came from are not shown, and Copy game and Download game are not offered); **Back to puzzles**
returns to the puzzle as you left it. Any legal move starts a variation; the move list shows them in parentheses;
**Make main line**, **Delete from here** and **Back to the game** sit under the list. Variations are not saved (Copy
game and Download game save the game itself). In Classic games the engine shows up to three lines with an estimated
winning chance, "can force a King in N moves" when it proves one, and arrows on the board; click a move in a line to
play the line up to it. Your own arrows and circles (see Controls)
work here too, one set per position. **Review game** (Classic, not from a puzzle) goes over the whole game in the browser
and marks inaccuracies (?!), mistakes (?), blunders (??) and proven forced Kings that were allowed or missed (a
crown), with a graph, a summary per side, Previous / Next mistake, Show better move and Show the line; the **?**
button explains the marks. On a wide screen the review has its own column left of the board; on a phone or a narrower
window it is the row just above the step buttons (Review game, then the counts and Previous / Next mistake; tap the
counts for the graph and the details). A finished Classic game's result card also has **Review game** next to
**Analyze**: it opens the analysis board and starts the review at once. Lines (1, 2 or 3) shows that many different
first moves, best first, also when the others are much worse; only a position with fewer legal moves has fewer. On a phone the engine is off until you switch it on (the strip under the board). Never
available while a game is being played or a puzzle is unsolved; everything runs in the browser (ANALYSIS.md).

### Playing online
On the front page choose **Play Classic** or **Play Marathon**, pick time control, board size, who can join and your
colour (red always moves first; random by default) and press **Create and copy link**.
The game lives at `/g/<id>`; send the link to your opponent. You wait until they open it; anyone who opens the link
after that watches. Your seat is remembered in this browser, so reloading the page or coming back later puts you back
in your seat. Online play needs the server; the offline single file (`dist/index.html` opened directly) plays locally only.

When someone disappears or never starts (milestone 4):
- Until both players have made a move, either can **Abort game** (the flag button becomes a cross). An aborted game has
  no winner and does not count. The server also aborts a game nobody joins within an hour, or where a player does not
  make their first move within 10 minutes.
- If your opponent disconnects after that, you see "you can claim victory in 1:59"; after 2 minutes a **Claim victory**
  button appears (it goes away if they come back). With clocks, the clock may decide first.
- An untimed game that both players have left for 30 minutes ends without a winner ("Game abandoned").
- After a game, either player can **Offer rematch**; if the other accepts, both are moved to a new game with the same
  settings and colours swapped. The offer lapses after 5 minutes or when a player leaves. Spectators get a link.
- One browser can create at most 20 games an hour.

Names (milestone 5):
- Online, both players see each other's names next to the colour dots, and spectators see both. The first online game
  gives you a guest name such as Guest4821; change it in **Settings → Your name** (2-20 characters: letters of any
  language, digits, single spaces and `_ - .`; some names such as "admin" are reserved). The new name is used from your
  next online game: a name is fixed for a game, and a rematch keeps both names. Spectators have no names; the players
  see how many are watching. Local games still say Red and White.

Finding strangers (milestone 6):
- **Lobby** in the header opens the lobby: **Play now** pairs you with the next player who picks the same game
  (Classic or Marathon to 6 points; 3+2, 10+0, 15+10 or unlimited; colours random). Keep the window open while you
  wait; after 2 minutes you can keep waiting or create a public game instead.
- **Open games** lists public games: press **Join**. To list your own, choose **Create game** there, or in Play Classic or Play Marathon
  choose Online and "Who can join: Anyone". Your own game is marked and has **Cancel**. Link-only stays the default.

Finished games (milestone 7):
- A finished game's link keeps working for a year (an aborted one for a day) as a read-only **replay**: names, result,
  how it ended, mode, time control, date and the moves, with the move list's arrows and the arrow keys. The players
  see the same, plus **Offer rematch** while that is still possible. Nobody can find a game without its link.
- **Copy game** / **Download game** (on the result card, in a replay, and as icons in the move panel of local games)
  give the game as plain text (FORMAT.md). **Play Local Game → Load game from text or file** reads such a text back (paste it or choose the
  file) and shows it on the analysis board, offline too. **Play on from here** on the analysis board (any Classic game or
  puzzle position, a variation too) starts a game without a clock from the position shown, against the computer (you
  choose colour and level) or for two on one screen; **Back to analysis** returns to the board as you left it.

#### Testing online play on your computer
1. `npm install` (once), then `npm run dev`. Wait for "Ready on http://localhost:8787".
2. Open http://localhost:8787 in a normal browser window and create an online game. The link is copied.
3. Open a **private window** (Chrome: Ctrl+Shift+N, Firefox and Edge: Ctrl+Shift+P, Safari: Cmd+Shift+N) and paste the link.
   A private window has its own storage, so it gets its own token and takes the second seat. Two normal windows of the
   same browser share the token: the second one would take over the first one's seat ("opened in another tab").
4. A third window (another private window in a different browser, or a second browser profile) becomes a spectator.
   To see names, set a different name in each window first (Settings → Your name).
5. To test a lost connection, stop `npm run dev` (Ctrl+C) and start it again: both windows show "Reconnecting…" and come back.

The limits of milestone 4 take minutes; to try them quickly, use `npm run dev:e2e` instead of `npm run dev` (claim
victory after 3 s, abandoned after 20 s, first move within 60 s, a rematch offer lapses after 20 s):
- Claim victory: play one move each, then close the private window. The normal window counts down, then shows the button.
- Abort: in a new game, press the cross in the move panel before the second move.
- Rematch: finish a game (for example resign), press **Offer rematch** in one window and **Accept** in the other.
- Lobby: a claimed game is held 10 s instead of 30, a creator may be away 20 s instead of 60, and Play now asks after
  5 s instead of 2 minutes.

Optional browser test: `npm install --no-save playwright && npx playwright install chromium` once, then with
`npm run dev:e2e` running, `npm run test:e2e`.

### How online play plugs in
The UI only uses the session interface documented in `src/session.js`. The online `RemoteSession` exposes the same
members (`state`, `submit`, `canMove`, `subscribe`, ...) with `localPlayer` set to the colour this browser controls,
and the server (`server/room.js`, hosted by a Cloudflare Durable Object per game) runs the same `engine.js` and
`clock.js` to validate every move. Matchmaking and accounts will sit on top of the same server later. See ARCHITECTURE.md.

### Title font (Abolition)
The title is set in Abolition (Fort Foundry), a commercial font that is not bundled. The page uses it when it is installed
on the viewer's computer, and otherwise falls back to the free Saira Extra Condensed (embedded in the page as a renamed
subset, "Turrifex Title"; see THIRD-PARTY.md). To ship Abolition with the page, buy a web
licence, put the file at `fonts/Abolition-Regular.woff2` (or `.woff`, `.otf`, `.ttf`) and run `node build.mjs`;
the build embeds it automatically. Do not publish the page with a font file you are not licensed to distribute.

### Reports, deleting games, the admin page (milestone 9)
- A player of an online game can **Report** it (the warning-sign button in the move panel, or Report on the result card):
  pick a reason, optionally write up to 500 characters. One report per game per player. Reports are kept 90 days.
- After the game, a player can **Delete this game** (the bin button, or on the result card). It is removed for
  everyone; the link then says "This game no longer exists". This is also the answer to privacy deletion requests:
  people can do it themselves, and the admin can take any game down.
- The admin page is at `/admin`, not linked anywhere. It only works once the Worker secret `ADMIN_TOKEN` is set in
  Cloudflare: see **ADMIN.md** for the steps.
- Footer links open the **Privacy Policy**, **Terms of Use** and **Credits** (src/legal.js), marked DRAFT for now.

### Before launch
- Fill in your details in `src/site-config.js` (name, postal address, contact email, date), have the Privacy Policy
  and Terms of Use reviewed, then set `legalDraft: false`. `npm run check:launch` lists what is still to do.
- Set `ADMIN_TOKEN` (ADMIN.md). The page loads nothing from other sites; fonts and their licences: THIRD-PARTY.md.

### Controls in the game
Click an empty square to place a disk. Click a tower to pick it up, or one of its disks to take that disk and those
above it (keys `1`-`9` also set the number). Click a highlighted tower to move. `Esc` cancels, `U` undo, `R` redo,
`N` front page, arrow keys step through the game, `?` rules.

On a touch screen: tap an empty square to place a disk, tap a tower to pick it all up. Tap the same tower again to take
only its top disk, again for the top 2, and so on up to the whole tower and round again; the number shows on the square
("2 / 4": the top 2 of 4). **−** and **+** under the board do the same (**+** always means one more, whatever the arrow
key setting). Tap a highlighted tower to move; **Put down**, or a tap on an empty square that is not highlighted, cancels.
Rules → Controls shows this text on touch screens.

**Your own arrows and circles**, on every board except Puzzle Rush: drag with the right mouse button from square to
square for an arrow, right click a square for a circle, the same again removes it, Shift (or Alt) gives a second colour.
On a touch screen switch on the pencil above the board, then drag or tap. A click or tap on the board clears them, and
so does any move in a game or puzzle. They stay on your screen: nothing is stored or sent.

### Playing on a phone
Below 700 px width (and on phones held sideways) the page switches to a phone layout: a compact header with a menu
button for Lobby, Settings and Rules; the board as wide as the screen with a player row above and below (name, clock,
reserve); a control bar under the board (last move, history arrows, take back, resign, report, abort) whose
**Moves** button opens the whole game as a sheet from the bottom. Every move, in the list and on the Moves button, has a
small disk in the colour of the player who made it; against the computer the Moves button says "You" or "Computer". Windows and the result card open as bottom sheets.
Sideways the board fills the height on the left and everything else is on the right. The board keeps its size while the browser's address bar shows and hides; only turning the phone resizes it. Between 700 and 1100 px the
stacked layout stays, with the − / + buttons under the board. From 1100 px up nothing changed.

During an online game, or a timed game on this device, the screen is kept awake (Screen Wake Lock, where the browser
has it). When the phone wakes up or the network comes back, an online game reconnects at once. The waiting screen of
an online game has **Share link** where the phone offers sharing.

To try it on your phone:
- After a pull request is merged, open the site (its workers.dev address) on the phone. Reload once to get the new page.
- Before merging, on the same Wi-Fi: `npm run dev -- --ip 0.0.0.0`, find your computer's address (Windows: `ipconfig`,
  Mac: System Settings → Wi-Fi → Details) and open `http://<that address>:8787` on the phone. Screen wake and Share
  link need https, so they only appear on the real site.
- On the computer, Chrome's device toolbar (F12, then Ctrl+Shift+M) shows phone sizes; this is how the layout was built.
- Browser test: with `npm run dev:e2e` running, `npm run test:e2e:mobile` (Pixel 5 and iPhone 13 sizes, 360x640 in
  Russian, German and Hungarian, a phone held sideways). The iPhone profile needs WebKit
  (`npx playwright install webkit`); without it that profile is skipped. `PROFILES=pixel5 npm run test:e2e:mobile`
  runs one profile. `node scripts/mobile-shots.cjs` (also with the server running) remakes the contact sheets in
  docs/mobile/.
- Layout test in three engines: `npx playwright install chromium firefox webkit` once, then `node build.mjs` and
  `npm run test:e2e:layout` (no server needed: it serves `dist/` itself). A desktop window and a phone in Chromium,
  Firefox and WebKit: the home button centred on the title, the name window with the keyboard opening and closing,
  the board not changing size when the address bar shows or hides, the puzzle result bar, the puzzle side and move
  colours, the engine panel not moving the board or the step buttons. `ENGINES=firefox`, `PROJECTS=phone` or `ONLY=home,sheet` run a part.
- Tester feedback checks (December 2026): `node build.mjs` and `npm run test:e2e:feedback` (serves `dist/` itself; the
  same `ENGINES`, `PROJECTS` and `ONLY` options). The pause before the result (against the computer, with a stand-in
  computer and Playwright's fake clock), "You won" / "You lost", "Try this move again" and the puzzle status line, the opponent's last move in the puzzle move list, the Ko note, Back to puzzles, the analysis board opening at move 0. With `npm run dev:e2e` running, `ONLINE=http://localhost:8787 npm run
  test:e2e:feedback` adds the online checks.

## Using the engine

```js
import { newGame, legalMoves, applyMove, formatMove, parsePosition } from './src/engine.js';

let s = newGame({ mode: 'sixth' });           // or { size: 4 }, { mode: 'basic' } ...
s = applyMove(s, '+c3');                       // notation string ...
s = applyMove(s, { type: 'place', to: 'a1' }); // ... or move object
legalMoves(s);                                 // [{type:'place',to:'a1'}, {type:'move',from,to,count}, ...]
s.turn, s.reserve, s.score, s.result, s.last   // everything the UI needs
```

* States and moves are plain JSON and are never mutated (`applyMove` returns a new state), so undo = keep old states.
* Illegal moves throw `IllegalMoveError` with `code`: `GAME_OVER MALFORMED SQUARE_OCCUPIED NO_DISKS EMPTY_SOURCE BAD_COUNT UNREACHABLE KO`.
* `state.result` is `null` or `{winner:'r'|'w'|null, reason:'king'|'points'|'repetition'}`.
* `state.last` = `{player, notation, move, king}`; `king` (if a King was built) holds square, stack, top colour, disk counts. Use it for animations and logs.
* A game is fully determined by its config plus the list of moves: `replay(newGame(config), moves)`.

### Config
`size` 5|4, `disks` (default 16 / 12), `mode` 'basic'|'sixth', `winPoints` (default 6), `drawOnThreefold` (default true), `firstPlayer` 'r'|'w'.

### Notation
`+c3` place a disk on c3; `b2-b5` move the whole tower; `2b2-b5` move the top 2 disks; trailing `#` = the move builds a King.
Squares a1..e5 (a1 bottom-left). Colours: `r` red, `w` white.

### Position strings
`<rank5>/.../<rank1> <turn> <reserveR>,<reserveW> <scoreR>,<scoreW>`; cells are comma-separated, `-` = empty, a stack is written bottom -> top.
Everything after the board is optional (reserves default to disks minus disks on board).
`-,-,wrwr,-,-/-,-,-,-,-/-,-,rw,-,-/-,-,-,-,-/-,-,-,-,- r 13,13`

## Rule decisions implemented

* A tower of height 1..5 moves as pawn / rook / knight / bishop / queen; this depends on the **original** height even when only the top k <= h disks are moved.
* A move always ends on top of another tower; sliders stop on the first tower in their path; the moved group keeps its order.
* Either colour's towers may be moved; the top disk only decides who wins/scores if it becomes a King.
* Each count k that makes a tower of >= 6 disks is a separate move (`2c3-c5#`, `3c3-c5#`, ...). The King's top disk is always the top disk of the moved group.
* **Basic:** the first King ends the game; the colour on top wins.
* **Sixth:** the King is removed from the board, **all** its disks return to the reserves of their owners, the colour on top scores a point, play continues with the opponent of the mover; first to `winPoints` wins. Ko / repetition history restarts.
* **Ko:** a move may not produce the position (board + side to move) that existed two plies earlier.
* **Repetition (optional rule, on by default):** the same position (board + side to move) three times is a draw.
* No stalemate rule is needed: a player to move always has a legal move (checked on 600 random games per mode in the tests, and argued by the author). **Open question:** a bot game in Marathon found a position where the side to move has no legal move (BOT.md, "A position with no legal move"); the engine was not changed.

## Languages and settings

`src/i18n.js` holds the dictionaries (en, hu, de, fr, ru, es). To add a language, add it to `LANGUAGES` and `STRINGS`;
`test/i18n.test.js` checks that every key and placeholder exists. The translations are machine-written and the rules text
should be checked by native speakers. Settings (language, tower badge, your name, board size, first move, repetition draw) live in the
Settings dialog and are saved in localStorage under `turrifex.settings.v1` (one JSON object; the name is its `name`
field, added in milestone 5 without changing the key); mode, target score, board size and time control are chosen in each
front page window, which remembers its own last values (`newGame` in the same object).

**Tower badge** (Settings): the small round badge on each tower shows its number of disks (**Number**, the default) or
the chess piece it moves like (**Chess piece**): 1 pawn, 2 rook, 3 knight, 4 bishop, 5 queen, 6 or more a King, the
mapping of the rules and the engine (`pieceName` in `src/engine.js`; `test/tower-badge.test.js` checks it against the
engine's moves). It applies to every board (games, puzzles, the analysis board, replays, the front page) and is saved
as `towerBadge`. The icons are our own inline SVG silhouettes (`src/tower-badge.js`), the same size as the number; the
badge's label (and the square's tooltip, or a long press on a touch screen) still says "Queen, 5 disks". There is no
"Both" choice: at the badge's size on a phone (about 13 px) a number and an icon together are not legible.

## Clocks, layout and controls

- `src/clock.js` holds the clock rules (no DOM, time is passed in, so a server can reuse it): base times 0, ¼, ½, ¾, 1–20, 25–60 step 5,
  75–180 step 15 minutes; increments 0–20, 25–60 step 5, 90, 120, 150, 180 seconds; "unlimited" is the default. Clocks start after both
  players' first moves, first moves are free, base 0 starts with the increment, 0+0 is refused. Running out of time ends the game
  (`finish()` in the engine, reason `timeout`); resigning uses reason `resignation`.
- In timed games history browsing is view-only and "take back" restores both clocks; clocks pause while a dialog is open.
- Layout (desktop, 1100 px and wider; phones: "Playing on a phone" above): selection panel on the left, board in the middle, on the right the Red/White reserve rows, clocks, names and the move list
  (two moves per line). Controls: ↓ selects one disk more and ↑ one fewer (the default since settings version 2; Settings → Game settings swaps them), as do number keys and clicking a disk. Going below one disk, or pressing 0, puts the tower down. Settings → Game settings holds the rarely needed options (first move, repetition draw, arrow direction); time control lives in the game windows.
