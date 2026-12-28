# Roadmap

Decisions taken: product name Turrifex (credit line "based on Six MaKING by József Dorsonczky"); Cloudflare Workers + Durable Objects (room logic kept host-agnostic); guest play first, accounts after the lobby;
no chat at launch; server is authoritative for rules and clocks.

| # | Milestone | Done when | Status |
|---|-----------|-----------|--------|
| 0 | Repo and process: docs, CI running `npm test` on every push | Tests run automatically | Done |
| 1 | Hello world deployed: static page plus WebSocket echo | A public URL works | Done |
| 2 | Protocol and room core: authoritative engine and clock on the server, tested with simulated clients | Passing tests without a browser | Done |
| 3 | Playable by link: create game, share `/g/<id>`, second visitor gets the other colour, others spectate | Two people play a timed game | Built; confirm on the live site |
| 4 | Robustness: reconnect, abandonment timeout, take-back by consent, rematch, validation, rate limits | Network loss mid-game recovers | Built; confirm on the live site |
| 5 | Identity: guest id and display name, accounts later (OAuth) | History tied to a player | Guest names built; confirm on the live site (accounts later) |
| 6 | Lobby and matchmaking: open games list, quick pairing by time control (ratings moved after accounts) | Strangers find each other | Built; confirm on the live site |
| 7 | Persistence and replay: stored finished games with links, export and import | Permanent game pages | Built; confirm on the live site |
| 8 | Computer opponent: a local game against the computer in the browser, four levels, works offline | One person can play alone | Done |
| 9 | Launch prep, part 1: reports and admin page, game deletion, draft legal pages, self-hosted font, security headers, logs | Problems can be reported and removed; no third-party requests | Built; confirm on the live site |
| 10 | Mobile layout | Comfortable on a phone | Built; confirm on a real phone |
| 11 | Launch prep, part 2: domain, legal review, spend alerts, name and font rights, profanity list | Safe to announce | |
| 12 | Puzzles (Classic): miner, proof solver, Puzzles screen, review mode (PUZZLES.md) | Players can solve proved puzzles, also offline | Built; confirm on the live site |
| 13 | Later: tournaments, Marathon puzzles | | |
| 14 | Puzzle results: who else solved a puzzle (shown after finishing), a puzzle leaderboard (This week, All time) | Players see each other's solves and points | Built; confirm on the live site |
| 15 | Analysis board, stage 1: variation tree, Analyze on finished games, replays and puzzles, Load game opens there (ANALYSIS.md) | A finished game can be explored with variations | Done |
| 16 | Analysis board, stage 2: engine analysis for Classic (up to three lines, estimate bar, proved forced Kings, arrows) | The engine explains a position, in the browser | Done |
| 17 | Analysis board, stage 3: game review: inaccuracies, mistakes, blunders and proven "allowed" / "missed a forced King" marks in a finished or loaded game (ANALYSIS.md) | Players see their decisive mistakes | Built; confirm on real phones |
| 19 | Puzzle Rush: 3 minutes, 3 strikes, quick puzzles only, difficulty ramps with the score, personal best in the browser, Share result; second mode Survival: no time limit, 3 strikes, every puzzle (PUZZLES.md "Puzzle Rush", "Survival") | Players have a fast, replayable puzzle mode | Built, with the leaderboard (weekly and all time per mode, runs started and checked by the server); confirm on the live site |
| 18 | Daily puzzle: one puzzle per UTC day for everybody, streak, daily stats with the 10 fastest first-try solvers, Share result, link previews for `/` and `/daily` (PUZZLES.md) | Players come back every day and share their result | Built; confirm on the live site and in real Discord, WhatsApp and Facebook posts |

Notes on milestone 1:
- Deployed on the `turrifex` Worker (workers.dev address); the game is at `/` and the WebSocket echo test at `/echo`.
- Cloudflare's automatic build ("Workers Builds: turrifex") fails for branches other than `main`: its preview build runs
  `wrangler preview`, which needs a `previews` block in `wrangler.jsonc`. Ignored for now; only the GitHub "Tests" checks count.

Notes on milestone 3:
- Guests only: a seat token per game in localStorage. Games are deleted 7 days after their last activity.
- Known gaps, for milestone 4: no abandonment timeout (a player who never moves or never comes back only loses on time,
  and an untimed game waits until it expires), no rematch, no limit on creating games, the clock display ignores network delay.

Notes on milestone 4:
- Decided: claim victory after the opponent has been disconnected 2 minutes (timed games too; the clock is checked
  first); both away 30 minutes in an untimed game ends it as abandoned; abort before both players have moved, and
  automatically after 1 hour without a second player or 10 minutes without a first move; rematch with colours swapped,
  the offer lapses after 5 minutes or when a player leaves, none after an aborted game; at most 20 new games an hour per
  client and 50 spectators per game; every error code has a translated message; clocks shown on the server's time.
- Known gaps: no lag compensation (the server's clock decides as it sees it); the creation limit is per address, so
  people behind one shared address (a school, a company) share it; a rematch is not counted against that limit;
  no "cancel my rematch offer" button (it lapses); one global limiter object (enough until there is real traffic).

Notes on milestone 5:
- Decided: guest names only (no accounts, passwords, email or ratings). The browser makes `Guest` + 4 digits on the
  first online game and keeps the name in its settings; Settings → Your name changes it. The server checks every name
  with the shared `src/names.js` (2-20 visible characters; letters of any script, digits, single spaces, `_ - .`; a
  letter required; reserved names; no control, zero-width or bidi characters, no emoji). A refused name at join gets a
  guest name and an error code, never a refusal. A name is fixed per game and carried into a rematch; spectators have
  none (the players see a count). Shown only as text.
- Also decided here (to confirm): invisible "letters" (Hangul fillers, variation selectors) and other white space
  (tabs, no-break spaces) are refused; at most 3 combining marks per visible character; `administrator`, `official`
  and `root` are reserved too; a seat in a game saved before names gets its name when its player next joins.
- Known gaps: no profanity list yet (`BLOCKED_WORDS` is empty, to be decided); no Report button (milestone 9); look-alike
  letters from other scripts (a Cyrillic "а" in "аdmin") are not caught; the zero-width non-joiner some Persian and
  Indic names use is refused; a name is not unique, and nothing stops someone choosing another player's name.

Notes on milestone 6:
- Decided (by Bálint): public games are optional ("Who can join", link-only by default); a "Play online" window with
  the open games (at most 50, newest first, live) and Play now; eight fixed presets (Classic and Marathon to 6 points,
  times 3+2, 10+0, 15+10, unlimited); random colours; after 2 minutes "Keep waiting" or "Create a public game
  instead"; a claimed game is held 30 s for the claimant; a listing goes when the second player joins, the game ends,
  the creator cancels or has not been connected for 60 s; 1 open public game per browser, 3 per address, none while
  waiting in Play now; one global Lobby object; no ratings, no rated/casual choice, no list of running games.
- Also decided here (to confirm): the list shows a listing id, not the game id (so it cannot be used to watch games);
  Cancel in the lobby also aborts the waiting game; the lobby's Create game button preselects "Anyone" too; closing
  the "Play online" window leaves the Play now queue (the socket lives with the window); a Play now game counts
  against both players' hourly creation limit; at most 500 open public games and 5000 lobby connections in all; a
  game held for a claimant is hidden from the others' lists; queueing in a second tab of the same browser replaces
  the first; "players waiting" counts the Play now queue only.
- Known gaps: the whole list is re-sent to every lobby window on each change (fine at this size; send changes only
  when traffic grows); a creator who loses the connection for over 60 s loses the listing for good (the game stays
  reachable by its link); someone who opens a public game by its link during a 30 s hold only watches; the address
  limit uses the same hash as the creation limit, whose key is replaced after an hour without games, so a limit can
  in rare cases count one address twice; the lobby is one object in one place (latency for far-away players).

Notes on milestone 7:
- Decided (by Bálint): unfinished games 7 days after the last activity, finished games 365 days after they ended,
  aborted games 24 hours (all in `src/retention.js`); finished games stay in their game object (no D1, R2 or other new
  resource); `/g/<id>` of a finished game is a read-only replay for anyone with the link, its players also get the
  rematch; replays are rebuilt from the saved record through the engine; Copy game / Download game as plain text
  (FORMAT.md) and Load game with "Play on from here" (untimed, hot-seat); guests only, nothing in the lobby.
- Also decided here (to confirm): Load game sits in the New game window (a link next to the start button); a visitor
  who did not play gets the replay over HTTP and no socket at all (the server refuses them with `GAME_FINISHED`), so
  a late visitor no longer sees the link to the rematch game; spectators who were watching when the game ended keep
  their live view; nobody can take an empty seat after a game ended; an old finished game (stored before this
  milestone) is kept 365 days from its last activity; the file also records the board size, who moved first and the
  repetition-draw setting (needed to replay it); the file's date is the day the game ended (UTC) or, for local games,
  the day of export; loaded games never run clocks; at most 3000 moves and 100 000 characters per file; "Play on from
  here" only for loaded games (an online replay can be downloaded and loaded).
- Known gaps: `GET /api/games/<id>` has no rate limit of its own (it reads one object and changes nothing); a replay
  shows no clock times (the record has none); local games have no names in the file (`-`); there is no list of your
  own past games (needs accounts and a database index, see ARCHITECTURE.md); stored finished games keep their seat
  tokens for the year (server-side only, needed for the rematch while it lasts).

Notes on milestone 8:
- Decided: local games only, in the browser (also the offline file); no bot games online, no bots in the lobby, no
  ratings. The search runs in a Web Worker (the page's own script, started from a Blob URL). Four levels: Beginner,
  Easy, Medium, Hard (Hard thinks up to about 3 s a move). Take-back removes your last move and the computer's reply.
  An empty lobby has a "Play against the computer" button that opens New game with the computer chosen. Details:
  ARCHITECTURE.md, "Computer opponent".
- Ladder (`npm run bot:ladder`, 40 games per pairing and mode, 240 games in all, colours alternating, Marathon to 6
  points; stronger level first):

  | Pairing | Mode | Wins | Losses | Draws | Score |
  |---|---|---|---|---|---|
  | Easy - Beginner | Classic | 36 | 4 | 0 | 90% |
  | Easy - Beginner | Marathon | 40 | 0 | 0 | 100% |
  | Medium - Easy | Classic | 37 | 3 | 0 | 93% |
  | Medium - Easy | Marathon | 40 | 0 | 0 | 100% |
  | Hard - Medium | Classic | 37 | 3 | 0 | 93% |
  | Hard - Medium | Marathon | 40 | 0 | 0 | 100% |

  The stronger level won about equally often as red and as white; no game reached the 300-ply limit. Caveat: the
  ladder ran four games at once on four CPUs, and there Hard's longest move took 3.09 s against its budget of 2.8 s
  (2.95 s in Classic). `npm run bot:check` on an idle machine (300 positions per level, 50 for Hard, untimed and
  timed): every move legal, at most 6 ms over budget.
- The single-file page grew from 331.6 KB to 363.9 KB (+32 KB: the engine's search interface, the bot, its session,
  the page code and six languages of text).
- Known gaps: the evaluation weights are reasoned from the rules; a first calibration of the Classic weights by bot
  matches (CALIBRATION.md, December 2026) found no set that is better at every depth, so they are unchanged;
  the computer's strength is not calibrated against people; a game against the computer is not restored after a page
  reload (like hot-seat games); Hard can run a little over its budget on a busy machine.

Notes on milestone 9:
- Decided: reports only from a player of the game (seat token), once per game, reason code plus up to 500 characters,
  10 per client per hour and 300 per hour in all, at most 5000 stored, kept 90 days; the admin token must be at least
  24 characters, 5 wrong tokens per client in 15 minutes lock sign-in for the rest of that window (the right token
  too); a player can delete only a finished game; takedown works on any game and keeps its reports; Workers Logs
  without invocation logs; the title font is a renamed Latin subset of Saira Extra Condensed embedded in the page,
  IBM Plex is self-hosted and not embedded in the offline file (it uses system fonts there).
- Known gaps: Saira has no Cyrillic, so Russian headings use a system condensed font (as before); the legal texts are
  unreviewed drafts with placeholders; no word list for names yet; the admin sees one global list (no search); "Open
  game" on a running game joins it as a spectator.

Front page and dialog redesign (December 2026, after milestone 9):
- Decided: the site opens on a front page (decorative board, five boxes: Play Classic, Play Marathon, Puzzles, Play
  against Computer, Play Local Game) instead of the New game window; the header keeps Lobby, Settings and Rules; the
  title and `N` return to the front page (asking during a local or computer game). One compact window per box with
  only its own choices and time presets; each window remembers its last values (also "who can join"; link-only is
  still the first default). Board size moved from Settings into the windows. A first-visit "Your name" window
  (`NAME_POPUP_FIRST_VISIT_ONLY`). Arrow keys: Up = fewer disks by default (settings version 2 moved everyone).
  Puzzles hide their goal until the first Hint; Second hint shows the tower; the hint steps used are kept per puzzle.
- Measured: no game window is taller than the screen at 1280x720 or 1024x600 in any of the six languages (tallest:
  Russian Play against Computer with Marathon and Custom time, 544 px at 1024x600); on a phone that window's body
  scrolls when Custom is open.
- Decided: a wrong puzzle move is not taken back; the opponent's best answer (shared solver, in the bot's worker, 3 s
  limit) is played, with a neutral message and Try again (Enter). A slower win gets its own message and no answer.
  Measured: slowest answer 614 ms in Node, about 510 ms in the browser (PUZZLES.md, "Wrong moves").

Puzzle opening, Home button, Back button (December 2026):
- Decided (task): a puzzle opens one move earlier and animates the opponent's last move (0.7 s, then the drop-in),
  input waits for it, a tap or key skips it, Try again and reduced motion leave it out; no last-move highlight on the
  puzzle position; the "opened" time starts with input. A Home button next to the title on every screen but the front
  page, doing what the title does; the title is a real link.
- Built (optional part): the browser's and Android's Back button go to the previous screen (front page, game, puzzle,
  and the windows Lobby, Settings, Rules, New game, Leaderboard, Load game, Report, Delete, legal texts); a local or
  computer game in progress asks first; online games just leave (the seat stays).
- My choices, to confirm: the "existing move animation" is the drop-in of the changed squares (there is no flying-disk
  animation in the code); Next puzzle and a new game of the same kind replace the history entry instead of adding one
  (Back goes to the previous kind of screen, not through every puzzle); "Try again" after solving does not animate
  either; during the animation the status line says the opponent is to move; Back into a puzzle plays the animation.

Phone interface (December 2026, milestone 10):
- Built: phone layout below 700 px and for phones held sideways, touch stepper, Moves sheet, menu, bottom-sheet windows,
  lobby cards, screen wake lock, immediate reconnect on wake, Share link (ARCHITECTURE.md, "Phone interface").
- Cause of the sideways scroll on phones: the online waiting card (up to 52 px too wide at 320–360 px, Russian worst),
  the Marathon reserve row (1–8 px at 320 px in German, French, Spanish) and the lobby table (de, hu, ru). Fixed at
  each place; desktop from 1100 px pixel-identical.
- Not tested: real phones, Safari/WebKit (could not be installed here), real GPU speed. To confirm: the decisions listed
  in the pull request (stepper replaces the control bar while a tower is selected, a tap takes the whole tower, reserve
  dots hidden below 420 px, wood texture kept).

Puzzles, first batch (December 2026, milestone 12):
- Done: two mining rounds (4069 stored bot games, 2 h 12 min on 4 threads), 9972 candidates, 300 shipped puzzles, 50 of
  each type (win, defend) in each band (Easy, Medium, Hard); every one re-proved by `npm run puzzles:verify`. Numbers
  and the decisions to confirm: PUZZLES.md ("Mining log", "Decisions to confirm").
- Next: review the puzzles with `?review` and block bad ones; more games give more Medium wins (the scarcest kind).

Puzzles, second set (December 2026):
- Done: the four large Classic self-play runs (120,000 games) mined by a resumable shard miner that pushes its progress
  to the data branch `data/puzzles-mine-2`; 3000 puzzles shipped (the 300 of the first set unchanged, 2700 new), 500 of
  each type in each band; an independent reference check (separate code from the solver) confirms every puzzle, old
  ones included (none failed); duplicates up to 16 symmetries (board and colour swap); at most 3 per solution pattern;
  the page loads one band's file at a time. Funnel and numbers: PUZZLES.md ("Mining log").
- Next: review new puzzles with `?review`; more of pass B if more Hard defences are wanted (the thinnest pool).
- Done (December 2026, Defend curation): a Defend puzzle's saving move must really hold (the search to 8 plies finds no
  King for the opponent, and the opponent's estimated chance afterwards is at most 60 %). 1114 of the 1500 Defend
  puzzles failed and were blocklisted (ids kept); the bands were refilled from unused mined candidates that pass:
  Defend Easy 500, Medium 500, Hard 180 (2680 puzzles in all). PUZZLES.md.
- Done (December 2026, puzzle audit): two faulty Defend puzzles reported by a tester led to a stricter rule B (a proof with Ko
  that the opponent has no King within 6) and an audit of all 2,920 puzzles: 78 Defend puzzles withdrawn (Easy 33, Medium 27,
  Hard 18), no Win or Beginner puzzle. Left: Defend Easy 467, Medium 473, Hard 162, 2,602 puzzles in all and 240 Beginner.
  `docs/puzzles/audit-2026-12.md`; PUZZLES.md, "Audit" and "Withdrawing a puzzle".
- Open: the analysis board's and the bot's search table does not know Ko (in rare positions the evaluation is wrong). Not
  touched by the audit.
- Next: much more mining for Hard defences (Hard has 162 of 500).

Open before public launch: rights to the name Six MaKING; Abolition font licence; review of the Privacy Policy and Terms
of Use (drafts in src/legal.js) and the details in src/site-config.js.

Notes on milestone 14 (puzzle results and leaderboard):
- Decided (task): one Durable Object per puzzle, one leaderboard object; one record per browser per puzzle, best result
  kept, at most 200 per puzzle; results checked by replaying the moves; names shown only after finishing, never for
  players who gave up; Easy 1 / Medium 2 / Hard 3 (later Expert 5) points, once per puzzle, at most the first hint, fixed at solve time;
  This week from Monday 00:00 UTC and All time, top 50 plus your own rank; "Show my name in puzzle lists" (default on);
  "Delete my puzzle results"; 365 days retention; Report on every shown name; nothing in the offline file.
- My choices, to confirm: points only for the browser's first result on a puzzle (a give-up or a second-hint solve
  first means no points later for that puzzle); Report sends at once, without a confirmation step; "gave up" means Show
  solution (Skip is not a result); the admin's Remove entry deletes the record (puzzle) or the entry with its points
  (leaderboard); after "Delete my puzzle results" the browser gets a new puzzle token.
- Known gaps: without accounts a cleared browser starts as a new player (old results can only be removed by name, by
  writing in); a player whose record was evicted from a busy puzzle (over 200) and who had given up could earn the
  points by solving later; the per-address limit is shared by people behind one address; one leaderboard object (can
  be split later, ARCHITECTURE.md); no profanity list yet.

Notes on milestones 15 and 16 (analysis board, ANALYSIS.md):
- Decided (task): entry points (Analyze on finished games and replays, after local and computer games, "Analyze this
  position" after a puzzle; Load game opens on the board; no front page box); never during a live online game (also
  not for spectators), a game in progress or an unsolved puzzle; engine for Classic only; variations are not exported;
  the engine runs in the existing worker without the 3 s limit (60 s desktop, 30 s touch), on by default on a desktop
  and off on a touch device; nothing is sent to a server.
- My choices, to confirm: proofs up to 6 moves of the winning side, with node budgets of 4 million (desktop) and
  1.5 million (touch); the estimate curve has no constant term (no first-move advantage) so it stays antisymmetric;
  export on the board saves the game as loaded, even after "Make main line"; "Play on from here" is offered on the
  board for every source; after a puzzle, Hint gives way to "Analyze this position".
- Stage 3: built (December 2026), see "Notes on milestone 17" below.


Classic recalibration and estimate refit (December 2026, CALIBRATION.md "Round 7", ANALYSIS.md "Calibration"):
- Data: the 120,000 checked Classic self-play games on `data/selfplay-cloud-1` (current weights). The fitted weights
  have converged by 10,000 games; more self-play of the same kind is not worth generating for the weights.
- No default weight changed: the converged fit loses clearly at Medium and Easy and is level at Hard.
- The analysis estimate uses a refitted curve, k = 0.0091 (was 0.0136; depth 5, games between equal bots, one curve for
  all phases): the page's percentages are less confident than before.
- Suggested for the game review (stage 3, to confirm): Blunder 35, Mistake 25, Inaccuracy 15 percentage points, and
  proved forced Kings as their own mark (ANALYSIS.md, "Game review thresholds").

Notes on milestone 17 (game review, ANALYSIS.md "Game review"):
- Decided (task): Classic only, finished and loaded games only (not from a puzzle, never during a live game); everything
  in the browser's worker, nothing stored on a server, marks not exported; depth 5 (the curve's depth), thresholds
  Inaccuracy 15, Mistake 25, Blunder 35 percentage points in one constants file; proven "Allowed a forced King" and
  "Missed a forced King" override the percentage labels; no labels after a proven loss for that player; the best move
  and moves among the top lines that the search scores close to it are never labelled; no accuracy percentage yet.
- Chosen here: the solver's limit is 3 moves (as in the threshold study; 4 moves would cost about 0.35 s more per
  position) with 300,000 positions per position; the review is deterministic (a fresh table, the same caps on every
  device, positions searched in one piece), so a game shows the same marks on a phone and a desktop.
- Open: the rates on human games; the time on real phones; whether the endgame needs higher thresholds.

Notes on milestone 18 (daily puzzle, PUZZLES.md "Daily puzzle"):
- Decided (task): one puzzle per UTC day; schedule in `puzzles/daily.json`, append-only, Easy Monday and Tuesday,
  Medium Wednesday to Friday, Hard Saturday and Sunday, at most two Defend puzzles a week, no repeats until the band is
  used up, no source game twice within 30 days; `/api/daily` gives the day so a wrong phone clock does not matter;
  streak in the browser (`turrifex.daily.v1`); stats and the 10 fastest first-try solvers on the server, kept 400 days;
  Share result without moves; link previews with one static picture (no per-puzzle pictures).
- Chosen here: Daily #1 is 2026-12-21; a new small Durable Object per day (DailyDO) instead of the per-puzzle one, so a
  day has its own counts, its own 400-day lifetime and no 200-solver cap; minimum solve time 3 s plus 1.5 s per further
  move, checked against the page's time and the server's own open-to-result time; results accepted until 30 minutes
  after the day; the solving time runs only while the puzzle is visible and playable; "first try" is the browser's
  claim (the server cannot see wrong moves made before the solve); on phones Share opens the share menu, on computers
  it copies; the preview language follows the crawler's Accept-Language (most send none: English).
- Open: real link previews in Discord, WhatsApp, Facebook and others can only be checked with real posts on the live
  site; how the share menu looks on real phones; whether 3 s is the right minimum for easy puzzles.

Notes on milestone 19 (Puzzle Rush, PUZZLES.md "Puzzle Rush"):
- Decided (task): quick puzzles only (a Win in at most 2 own moves, a one-move Defend), at least 150 per band without
  lowering the standard (Easy 772, Medium 500, Hard 180); 3 minutes, 3 strikes; the right move shown for at most a
  second after a strike; no hints, no skip, no pause; a 3-2-1 countdown; the personal best in `turrifex.rush.v1`.
- Chosen here: Easy for the first 5 correct answers, Medium for answers 6 to 14, Hard from the 15th; the order is a
  per-band shuffle by a 32-bit seed (so a later server can hand out the seed and replay the run); a strike shows the
  right move for 0.9 s; the goal is shown at once (no hints in a rush); no opening animation, 0.2 s for the defender's
  reply and 0.25 s to the next puzzle; accuracy rounded down; the share link is `/#rush`.
- Open: Medium and Hard rushes are all Defend puzzles (there are no quick wins in those bands); more quick Hard
  puzzles need more mining. Stage 2, the leaderboard, is built (notes below).
- Survival (December 2026, PUZZLES.md "Survival"). Decided (task): a second mode chosen on a start screen, bests per mode, no
  time limit, 3 strikes, the right move for `STRIKE_REVEAL_MS` = 1500 (a click, tap or key skips it), the whole pool (2,602 and
  3 warm-ups: at most 2,605 in a run), long puzzles drawn with `LONG_PUZZLE_WEIGHT` = 1.5, a reload resumes the run.
- Survival, chosen here: Easy until the 10th correct answer after the warm-ups, Medium until the 25th, then Hard; no
  countdown; the time counts only while the page is in view; leaving keeps the run, dropping it asks first; `#rush` is the
  start screen now, `#rush/3min` and `#rush/survival` the runs; a mistake later in a long win shows the right move there.
- Survival, open: whether the ramp feels right.
- Rush leaderboard (December 2026, PUZZLES.md "Rush leaderboard"). Decided (task): a list per mode for the UTC week and for all time; one entry
  per anonymous token with its best run and that run's name; the rank by the score only, shared by equal scores, no tie-break;
  every player of rank 20 or better, at most 100 rows; runs started and checked by the server; a local run is "Not ranked".
- Rush leaderboard, chosen here: one Durable Object for both modes; shortest solve 0.25 s + 0.25 s per own move; 5 s of grace after
  countdown and 3 minutes; a run counts for the week it ends in; a score of 0 is not listed; hidden names are listed as "Name hidden".
- Rush leaderboard, open: the CPU time on Cloudflare's machines (measured only locally); whether the limits suit fast players; a
  determined cheater can only be removed by hand (/admin) until there are accounts.
- Warm-ups (December 2026, PUZZLES.md "Warm-up puzzles"): every run starts with `WARMUP_COUNT` = 3 warm-ups, a
  King in one that is easy to see, from a separate pool (`puzzles/warmup.json`, 240 positions mined from the Classic
  self-play games of `data/selfplay-cloud-1`; 7,976 passed the rule). The existing set had only 17 Win puzzles with
  N = 1, none obvious, so they were left as they are. Chosen here: the "obvious" rule (a whole tower one step onto a
  tower making exactly 6, no trap, at most 10 towers), at most 10% of the pool per pattern (tower height, straight or
  diagonal, the King's area), warm-ups count in the score and a wrong one is a strike, the ramp after them starts from
  Easy as before, and on desktop a click on any disk takes the whole tower in a warm-up. Open: whether 3 or 2 warm-ups
  feel right (one constant). Stage 2 (the top 20) must replay the warm-ups from the same file; it is not built.

Puzzles, Expert band (December 2026, PUZZLES.md "Expert puzzles"):
- Decided (task): defences of 3 or more saving moves, each the only one, with the "most testing" reply; at most half of the band
  with 3; after Hard in the menu; not in the 3-minute rush, not a daily puzzle; late in Survival.
- Chosen here: 5 points; Survival reaches Expert after 40 correct answers; order by the number of saving moves; "one puzzle per
  game" is counted within the band, and of two overlapping puzzles the longer one stays. Result: 410 puzzles
  (205 of 3 saving moves, 176 of 4, 22 of 5, 7 of 6) from 120,000 games; 9 shorter puzzles replaced, 3,003 in all.
- Decided (Bálint), next, in a pull request of its own after Expert: defences of exactly 2 saving moves go into Hard (which has 161
  Defend and 500 Win puzzles), at Hard's 3 points, from new positions; no existing id changes. An
  existing one-move defence leaves only by the overlap rule (next line).
- Decided (Bálint): of two overlapping puzzles the shorter one is dropped, also if it is already served. Its old link opens the
  longer one; daily puzzles of the past and of today stay, later days get another one (PUZZLES.md, "Expert puzzles").
- For that pull request: the daily puzzle of 1 January 2027 (`33a53498d8`, Medium, one saving move) goes on to a second only move
  (b5-b1, then c2-c4; rule B only quickly tested so far), so it can become a 2-move defence with the same id.
- Open: whether 5 points and 40 are right; the Rush leaderboard's server uses the same ramp (`RushRun`).

Puzzles, Beginner band (December 2026, PUZZLES.md "Beginner puzzles"):
- Decided (task): the 240 warm-ups become the band Beginner, first in the Puzzles menu, normal ids, page and
  `#puzzle/<id>`, any King-making move is right (`anyWin` in the data), worth 0 points (one table,
  `LEADERBOARD_POINTS`), never sent to the server (the server ignores a hand-sent one), never the daily puzzle, no
  daily streak; Rush still starts with `WARMUP_COUNT` of them and `WARMUP_COUNTS_IN_RUSH_SCORE` = true; a first visit
  starts in Beginner and in Easy after 10 Beginner solves; the 17 existing wins in one stay in Easy.
- Chosen here: no hints in Beginner (the goal is shown at once and the tower would be the answer); order by how obvious
  (fewer towers, more Kings to choose from, straight before diagonal); the default switches when the Puzzles screen is
  opened, not on Next; old progress with any solved, tried or helped puzzle keeps its band; the Rush end screen got the
  results boxes (there was no results panel before); on phones the puzzle screen's status line keeps three lines, so
  the board does not move when the band changes or a hint shows the goal; a band button pressed during a puzzle's
  opening animation now works (it was lost before).
- Open: whether 10 is the right number of Beginner solves before Easy; whether Next should also move on to Easy.
