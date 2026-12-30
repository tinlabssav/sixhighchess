# Architecture

## Today (hot-seat, single file)
- `src/engine.js`: pure rules engine. State and moves are plain JSON; `applyMove` returns a new state; `finish` ends a game from outside (timeout, resignation).
- `src/clock.js`: chess clocks, time is always passed in. First moves are free, clocks start after both players moved, base 0 starts with the increment.
- `src/session.js`: `LocalSession` wraps engine and clock, history navigation, take-back, resign, tick. This is the interface the UI uses.
- `src/i18n.js`: six languages, tests check all keys and placeholders. The product name is the key `app.name` ("Turrifex").
- `src/storage.js`: saved settings under `turrifex.settings.v1`, one JSON object (language, first move, repetition draw, arrow direction, `towerBadge` (`number` or `piece`), `name`: the player's name for online games, `nameSeen`, and `newGame`: each front page window's remembered values). `settingsVersion` (now 2) and `upgradeSettings()` bring older objects up to date once: version 2 sets the Up arrow to "fewer disks" for everyone and marks a typed (non-guest) name as confirmed. The old single New game window's fields (`mode`, `size`, `unlimited`, `baseMin`, `incSec`, `onlineColor`, `botLevel`, `botColor`) are read only to give the windows their first values. Settings saved before the rename (`sixmaking.settings.v1`) are read once, copied to the new key and the old key is removed.
- `src/ui.js`, `src/style.css`, `src/index.template.html`: the browser UI. `build.mjs` inlines everything into `dist/index.html`.

## Front page and game windows (December 2026)
This replaces the single New game window that the milestone sections below still describe.
- `src/front-page.js` (pure): `HOME_BOXES` (Play Classic, Play Marathon, Puzzles, Play against Computer, Play Local
  Game; the two online ones are hidden in the offline file) and the first-visit name rule: `NAME_POPUP_FIRST_VISIT_ONLY`
  and `namePopupWanted({nameSeen, deepLink, gameInProgress})`. The page calls it once at start; a deep link (`/g/<id>`,
  `#puzzle/...`, `#puzzles`, `/admin`) or a restored game never shows it.
- `src/new-game.js` (pure): `NEW_GAME_FIELDS` (the rows of each window, in order), `TIME_PRESETS` plus `custom`,
  `cleanNewGame` (remembered values, cleaned), `newGameTime`, `newGameConfig` (online games leave the first move to the
  server: red), `newGameSettings` (from saved settings, or the first time from the old New game fields).
- `src/ui.js`: `homeView` marks the front page: a plain `LocalSession` on a non-interactive board, the class `home` on
  `.app` hides the status line, the square line and the game panels and shows `#home`. Every way into a game or puzzle
  goes through `leaveOnline()`, which clears `homeView`. `goHome()` (title, Home button, `N`, the result card's New game for online
  games and replays) asks with the `leavegame` window when `localGameInProgress()`. One `newgame` window element
  serves the four kinds (`openNewGame(kind)`): rows not in the kind are hidden and the rest re-ordered; its values live
  in `ngForm` until Start saves them under `settings.newGame[kind]`. The `namepop` window: Enter saves through the
  shared name rule (`checkName`); closing it any other way marks the name as seen. All windows close on Esc and a
  click outside except Load game (a pasted text would be lost).
- Opening animation (December 2026): `PuzzleSession` has `introState` (the position one move before the puzzle
  position; the empty board for a one-move game) and `intro` (`null`, `'before'`, `'move'`): `startIntro()`,
  `introMove()`, `endIntro()` / `skipIntro()`; while `intro` is set no move is allowed, and in `'before'` `state` is
  the earlier position. The timing is the page's (`startPuzzle`: 700 ms, then `PUZZLE_INTRO_MOVE_MS` for the drop-in);
  a capture-phase click or keydown listener skips it (a tap on the board is then not passed on), reduced motion and
  Try again (`restart()`, `puzzleRetry`) leave it out. `puzzleResultOpened` (the server's "opened" time) is sent at
  `puzzleIntroEnd`. `renderBoard` draws no last-move ring at a puzzle's index 0; `#board[data-intro]` is for the test.
- Home button (`#btn-gohome`, next to the title, hidden by `.app.home`): an `<a href="/">` like the title (`#btn-home`;
  offline its address is the file itself). A plain click calls `goHome()`; a middle click or Ctrl+click opens a tab.
- Back button: `ui.js` "Browser history". Every history entry of the page carries `{s, back, overlay?}` (screen:
  `home`, `local`, `game`, `puzzle`; the screen below; an open window). `navGo()` after a screen opens pushes an entry
  when the kind of screen changes and replaces it otherwise (Next puzzle, rematch, New game); a window from
  `NAV_OVERLAYS` gets its own entry (`navOverlay`), and closing it by the page goes back (`navOverlayClosed`). Going
  back is asynchronous, so `navPending` holds what runs at its popstate and `navRun` queues navigation behind it.
  `navHome()` goes back when the front page is the entry below, so the history stays short. `onPopState` shows the
  entry's screen (`openGame`, `openPuzzles`, `showHome`); leaving a local game in progress puts its entry back and
  shows "Leave this game?" (`navLeaveBack`; Leave then goes back for real with `navForce`). `navStart` writes the first
  entry at boot (a reload forgets an open window); `/g/<id>` and `#puzzle/<id>` links work as before. `leaveOnline()`
  no longer changes the address, and there is no `hashchange` listener (popstate covers a changed `#puzzle/<id>`).
- Puzzles: `PuzzleSession.hint()` has two steps (goal, then tower); `goalShown` decides whether the status line and
  panel show the goal or only whose turn it is. `recordPuzzleHints` keeps the most steps per puzzle in the progress.

## Tester feedback, December 2026 (second batch)
- The pause before the result: `src/result-view.js` (pure) holds `RESULT_DELAY_MS` (1000 ms, the one place it is set; 2500 ms before December 2026)
  and `resultDelayWanted({kind, sawLive, result})`. `src/ui.js` ("The pause before the result"): `resultHoldSync()` runs
  on every render; `resultLive` is the session last drawn without a result, so a finished game that is opened or
  reloaded never waits. When a move ends a game against an opponent (online, as player or spectator, or against the
  computer: results `king`, `points`, `repetition`), `resultHold` keeps the result card and the result in the status line
  back for `RESULT_DELAY_MS`; the status line says "Last move: ..." and the board keeps the last-move ring. A
  capture-phase click or keydown (Enter, Esc) listener ends it at once (`resultHoldEnd`); a tap on the board then does
  nothing else. Local games, replays, imports, the analysis board, puzzles, resignation, time-out, abandonment and abort
  show the result at once. Browser test: `scripts/e2e-feedback.cjs`.
- Actions after the end (December 2026 fix): `renderActionsInner` decides "the game is over" from
  `session.finalState.result`, never from the shown position, so "View board" and stepping back to an earlier move
  keep Resign disabled in the DOM (and its "Resign?" question closed); online, a finished game's bar has only the
  rematch and result actions, the claim line in the status bar also reads `finalState`. Take back stays in a finished
  game against the computer or on one screen (it is a result action there, also on the result card). The server
  answers a resign for a finished game with the error `GAME_OVER` and changes nothing (`test/room.test.js`). Browser
  test: `resignAfterEnd` and `resignAfterEndOnline` in `scripts/e2e-feedback.cjs`.
- "You won" / "You lost": `resultPerspective({kind, me, result})` (src/result-view.js) gives `won`, `lost`, `draw` or
  null. In the person's own online game or game against the computer, the result card, the status line and the page
  title (`renderTitle`: "You won · Turrifex") say it from their side (`res.you.won`, `res.you.lost`, `res.draw`), with
  the reason line kept. The card gets `pov won|lost|draw` (accent `--won` gold, `--lost` muted red, draw grey) and an
  icon (`RESULT_ICONS`: a cup, a down arrow, an equals sign), so the words, the icon and the colour all differ. Local
  games on one screen, spectators, replays and the analysis board keep "Red wins"; aborted and abandoned games keep
  their own words.
- Puzzle move list: `renderPuzzleMoves()` (src/ui.js) puts `states[0].last` (the opponent's last move) first, as
  `.mv.pzlast` with the label `pz.oppLast` and `data-i="0"`, then the puzzle's moves with their game move numbers;
  `renderMovesSheet` shows it at index 0 on phones.
- Ko note: `koBlocked(state, from, count)` compares `legalNow` with `legalMoves({...state, prevKey: null})` (UI only; the
  engine is unchanged), `computeDerived` keeps the result in `koTargets`, `renderBoard` draws `.kotgt`, and a click on
  one keeps the selection and shows `ko.blocked`; a tower whose only moves are Ko-blocked gets the same note instead of
  "No legal moves". Every game mode (the session decides whether a move is possible).
- Board markers: every marker is a bright core over a dark halo (`.mkh`, drawn first by `markRing` in `ui.js`; arrows get
  `.ahalo`/`.uhalo` and halo arrow heads). The colours are CSS variables in `style.css` (`--mk-halo`, `--mk-move`, `--mk-king`,
  `--mk-select`, `--mk-last`, `--mk-ko`, `--mk-hint`, `--mk-arrow`, `--mk-draw`). `test/marker-contrast.test.js` reads them,
  rebuilds the wood square colours from the board's SVG filters and the disk colours from `ui.js`, and fails if a marker
  falls below 3:1 against any of them (WCAG contrast, opacity blended).
- Tower badge (Settings, December 2026): `src/tower-badge.js` (pure) holds `TOWER_BADGE_MODES` (`number`, the
  default, and `piece`), `towerBadgeMode(settings)`, `towerBadgePiece(h)` (the engine's `pieceName`), the six
  silhouettes `TOWER_BADGE_ICONS` (SVG path data in a 20 x 20 box, drawn for this project) and `towerBadgeInner` (the
  inside of the badge: the number, or the icon 17 units high in the same 11-unit circle). `renderBoard` draws every
  board, so the setting applies everywhere; each badge has `role="img"` and the label "Queen, 5 disks"
  (`badgeLabel`), and in piece mode a tower's square carries `data-rvtip` (its tower text), so a long press on a touch
  screen says the number (the same long press as the game review's marks). The Rules page's table takes its pieces
  from `towerBadgePiece` and shows the icons. `test/tower-badge.test.js` checks the icons against the engine's moves
  (`reachTargets`, every square of both boards) and their 3:1 contrast; `scripts/e2e-badge.cjs` the boards.

## Hosting (milestone 1: hello world on Cloudflare)
- `wrangler.jsonc`: one Worker, `turrifex`. Everything in `dist/` is served as static files (`/` is the game,
  `/echo.html` the echo test page; Cloudflare shortens it to `/echo`). Only `/ws/*` runs the Worker script.
- `worker/index.js`: Worker entry. `/ws/echo/<room>` (room: letters, digits, `-`, `_`, at most 64) is forwarded to the
  Durable Object for that room name; anything else under `/ws/` is 404, a plain HTTP request is 426.
- `EchoRoom` (same file): a SQLite-backed Durable Object (migration `v1`, `new_sqlite_classes`, the kind the free plan allows)
  using the WebSocket Hibernation API (`ctx.acceptWebSocket` plus `webSocketMessage`/`webSocketClose` handlers), so idle
  sockets do not keep the object in memory. It replies to each text message with
  `{"type":"echo","text":...,"serverTime":<ms>,"connections":<n>}`; errors are codes: `binary_not_supported`, `message_too_long`.
- `worker/echo.js`: the pure part (path parsing, reply), tested by `test/echo.test.js` under plain Node. The same split is
  planned for `GameRoom`: the Durable Object stays a thin adapter.
- `src/echo.html`: standalone test page in six languages; `build.mjs` copies it to `dist/`.
- Commands: `npm run dev` (build, then local server at http://localhost:8787, no account needed), `npm run deploy`
  (build, then publish; `wrangler` asks you to log in to Cloudflare in the browser the first time). Both need Node 22.19 or newer;
  the engine and tests still run on Node 18. No secrets in the repository: local ones go in `.dev.vars` (git-ignored).
- CI also runs `wrangler deploy --dry-run`, which bundles the Worker and checks the config without deploying.

## Online room core (milestone 2)
Pure modules, no Cloudflare or Node imports, no timers: everything is tested under `npm test` with simulated clients and a fake clock.
- `src/protocol.js`: shared by server and client. Message types, error codes, the message checker (`parseClientMessage`:
  size, JSON, allowed fields), the pure sliding-window `rateLimit(state, now)`, and the time-control check.
- `server/room.js`: `GameRoom`, one game. Holds the engine config and time control, every engine state since the start,
  the `Clock` and its snapshot after each move (for take-backs), the seats by token, the connections and their role, and an
  open take-back request. Entry points `receive(connId, raw, now)`, `join(connId, msg, now)`, `leave(connId, now)`,
  `tick(now)`; each returns an outbox `[{to: connId | 'all', msg} | {to, close}]`. `deadline()` says when to call `tick`.
  Moves go through `applyMove`, clocks through `Clock`, exactly as `LocalSession` does, so a game replayed in a
  `LocalSession` at the same times gives the identical state and clocks (tested).
  It lives in `server/` rather than `worker/` because it is not Cloudflare code: `worker/` holds the Cloudflare adapter
  (milestone 3 wraps `GameRoom` in a Durable Object there), and a Node adapter could import `server/room.js` unchanged.
- `src/remote-session.js`: `RemoteSession`, the client side, with the same interface as `LocalSession` (what `ui.js` uses),
  driven by an injected `send(msg)` and `onMessage(msg, now)`. No optimistic moves: `submit` checks the move with the
  engine and sends it; the board changes when the server's `move` arrives. `undo` asks for a take-back; `tick` never flags.
- Neither `server/room.js`, `src/protocol.js` nor `src/remote-session.js` is inlined into `dist/index.html` (a test checks this);
  milestone 3 adds `RemoteSession` and `protocol.js` to the page when the UI goes online.
- `test/room.test.js` with `test/helpers/net.js`: in-memory network of a room and `RemoteSession` clients; every message
  goes through JSON as over a socket.

## Playable by link (milestone 3)
- `server/create.js`: checks the create request (`parseCreateRequest`, red always starts online, `random` colour drawn
  from a byte the Worker passes in) and makes game ids (`makeGameId`: 12 characters, 60 random bits). Pure, tested.
- `server/room.js` additions: `hostToken` reserves the creator's seat; `WAITING_FOR_OPPONENT` until both seats are taken;
  `toJSON()` / `GameRoom.fromJSON()` for storage (moves are replayed through the engine, clocks are restored exactly);
  `restoreConnection` and `tokenOf` for the host; `revision` (grows with every change to store); `wakeAt()` = the
  running clock's flag fall or the expiry 7 days after the last activity, whichever is first (milestone 7: finished
  and aborted games have their own periods, see Retention).
- `worker/game-host.js`: `GameHost`, everything the game's Durable Object does, written against the shapes of
  `ctx.storage` and hibernatable WebSockets but importing nothing from Cloudflare, so `test/game-host.test.js` runs it
  with a fake storage and fake sockets. It stores the room under the key `room` after every change, rebuilds it after the
  object was unloaded (sockets come back from their attachments `{connId, token}`), keeps one alarm at `wakeAt()`, calls
  `tick` when it fires, and deletes the game when it has expired.
- `worker/index.js`: `GameRoomDO`, a thin Durable Object around `GameHost` (WebSocket Hibernation API; keep-alive pings
  answered by `setWebSocketAutoResponse` without waking it), and the routes `POST /api/games`, `GET /g/<id>` (serves
  `dist/index.html` through the `ASSETS` binding) and `/ws/g/<id>`. `wrangler.jsonc` migration `v2` adds the
  SQLite-backed `GameRoomDO`; `EchoRoom` stays.
- `src/online.js`: the browser side: `OnlineConnection` (the WebSocket, automatic reconnect with back-off, keep-alive),
  the seat token (`crypto.getRandomValues`, localStorage `turrifex.token.<id>`), `createOnlineGame`.
- `src/ui.js`: the New game window has Local / Online (shown only when the page is served over http(s), so the offline
  single file stays local-only). An online game swaps `LocalSession` for `RemoteSession` and adds the status bar, the
  waiting screen, the take-back prompt and a resign confirmation. Your colour is always at the bottom of the side panel;
  the board itself is never turned (a1 stays bottom-left for everyone), because no piece has a direction in this game
  and both players then read the same coordinates. The first-player setting is hidden while an online game is open.
- `build.mjs` now inlines `protocol.js`, `remote-session.js` and `online.js` too; no server code goes into the page (tested).
- `scripts/e2e-online.cjs` (`npm run test:e2e`): browser test against a local server with three browser contexts.

## Robustness (milestone 4)
- `server/room.js` (still pure, time passed in): the limits are `TIMERS` in `src/protocol.js`. The room notes per seat
  since when it has had no connection (`awaySince`, set when the seat's last connection closes, cleared on `join`), and
  when the player to move got the turn (`turnStartedAt`). From these it decides, on every message and in `tick`:
  aborting a game whose second seat stays empty (1 hour) or whose first moves are not made (10 minutes each), claim
  victory (`claimVictory` once the opponent has been away 2 minutes in a started game) and abandonment (both away
  30 minutes, untimed only). `wakeAt()` includes all of these and an open rematch offer's 5 minutes, so the host's one
  alarm covers them. `abort` is allowed before both players have moved. New result reasons: `left`, `abandoned`,
  `aborted`, `notStarted` (the last two count as aborted: `isAborted()`).
- Rematch: the room cannot create games, so when both players agree it returns an outbox item `{create: options}`
  (same settings, colours swapped, both seats reserved with the players' tokens). `GameHost` creates the game through its
  `createGame` function (in the Worker: another `GameRoomDO` under a fresh id, the same code as `POST /api/games`) and
  calls `room.rematchCreated(id)` or `room.rematchFailed()`. The new id is stored (`next`), so late visitors see it.
- Stored data is version 2 (adds `awaySince`, `turnStartedAt`, `rematch`, `next`); version 1 rooms still load. After a
  reload `GameHost` calls `room.reconcile(now)`, so a socket that closed while the object was unloaded counts as away.
- Limits: at most 50 spectators per game (`ROOM_FULL`, close 4029; players always get in) and 64 open sockets per game in
  `GameHost` (sockets that have not joined within 10 s are closed first). Game creation: at most 20 an hour per client
  (IPv4 address or IPv6 /64), counted by the `CreateLimiter` Durable Object (`worker/create-limiter.js`, migration `v3`).
  Cloudflare's own rate-limiting binding only counts over 10 or 60 seconds, so it cannot express an hourly limit. The
  limiter stores an HMAC of the address with a random key that never leaves it, plus the request times; entries go after
  an hour and the key is replaced once none are left. Addresses are never stored with a game or logged, and the Worker
  has no `observability` (Workers Logs) block. The create request body is read up to 1024 bytes (`worker/read-body.js`).
- Clock display: `src/clock-sync.js` (`ClockSync`, pure) estimates the server clock: pings with an id give the round trip
  (three after connecting, then one a minute while the game runs), every other stamped message bounds the offset.
  `RemoteSession.timeLeft` counts from the message's `serverTime` on that estimate, so the shown clocks match the
  server's to within half the round trip's asymmetry. The server stays the only judge and gets no lag compensation.
- UI: the status bar shows the claim countdown and button; the move panel's flag becomes "Abort game" before the second
  move; the result card offers a rematch (or Accept / Decline), moves players to the new game, and gives spectators a
  link. `errorKey()` in `src/i18n.js` maps every error code to a translated message (tested).
- `TEST_SERVER=1` (only on the command line: `npm run dev:e2e`) shortens the limits and lifts the creation limit for the
  browser test, which now also covers rematch, claim victory and abort.

## Guest names (milestone 5)
- `src/names.js`: the one rule for names (`checkName`, pure, imported by the server and inlined into the page before
  `protocol.js`). Cleaning (NFC, spaces trimmed and collapsed), length in grapheme clusters (`Intl.Segmenter`, with a
  code-point fallback), allowed characters by Unicode property (letters, marks on letters, decimal digits, space, `_ - .`),
  a letter required, reserved names compared by a key without case, accents, spaces and punctuation, and `BLOCKED_WORDS`,
  the empty place for a future word list. Its error codes (`NAME_*`) are protocol error codes. `guestName(random)`
  makes `Guest` + 4 digits from an injected random number.
- `server/room.js`: `names {r, w}` next to `seats`, set when a seat's token first joins (a refused or missing name
  becomes a guest name from the injected `random`, which `GameHost` takes from `crypto.getRandomValues`; a refused one
  also gets an error code after the snapshot), sent in `snapshot` and `presence`, carried into the rematch options
  (`names`, swapped like the tokens). Stored data is version 3 (adds `names`); versions 1 and 2 load with no names, and a
  seat without a name gets one at its player's next join. Spectators' names are ignored.
- `src/remote-session.js`: `join(token, name)` and `names` (from snapshots and presence). `src/online.js` sends the
  name with every join. `src/ui.js`: `myName()` makes and saves the guest name on the first online game; Settings has
  "Your name" (checked with `checkName`, saved when the field is left or Settings is closed). Names are shown only as
  text: HTML built as strings contains an empty `<bdi class="pname" data-c="r|w">`, and `fillNames()` sets its
  `textContent` (the `<bdi>` also keeps right-to-left names from reordering the line); notices use `textContent`.
  `test/names-page.test.js` checks the source for this, and the browser test feeds a page a name made of markup.
- Where names appear: the player rows (online only; local games keep Red/White), the winner's name under the
  colour-based result, the rematch offer, the "declined the rematch" notice and the opponent-away line. Players see the
  spectator count. Names never go to logs or to anyone outside the game.

## Lobby and quick pairing (milestone 6)
- `src/lobby-protocol.js` (shared, inlined into the page): lobby message types and codes, `LOBBY_LIMITS` (30 s claim
  hold, 60 s creator away, 2-minute wait question, 50 shown, 1 per browser, 3 per address, 500 in all), the eight Play now
  presets and `parseLobbyMessage`. Every top-level name starts with `LOBBY_`/`lobby` because the page shares one scope.
- `server/lobby.js`: `Lobby`, the whole lobby as a pure class (time and randomness injected, like `GameRoom`).
  Seeks (open public games: game id, owner's browser token, address hash, name, settings, `hostAwaySince`, `hold`)
  are its stored state (`toJSON` / `fromJSON`). Connections (browser token, address hash, Play now entry) are not
  stored by the lobby: `connectionInfo(connId)` is what the host keeps on the socket, `restoreConnection` puts it back.
  Its methods return an outbox of messages plus effects for the host: `hold` (ask a game to hold its seat), `cancelGame`
  and `pair` (create a Play now game); the host answers with `holdResult`, `paired` or `pairFailed`. Race safety comes
  from this split: a claim marks the seek held synchronously, before the host awaits anything, so a second claim that
  arrives while the first is being confirmed finds it held. `wakeAt()` gives the next time-based decision.
- `worker/lobby-host.js`: `LobbyHost`, the Durable Object's logic against fake-able shapes (as `GameHost`). It stores the
  seeks under `lobby`, writes each changed connection's info into its socket attachment (so the Play now queue survives
  hibernation and dies with its socket), keeps one alarm at `wakeAt()`, and carries out the effects through injected
  functions. `worker/index.js`: `LobbyDO` (migration `v4`, one global instance `global`), the route `/ws/lobby` (the
  Worker swaps the client address for its keyed hash from `CreateLimiter.hash` and strips the address headers before
  the request reaches the lobby), and RPC methods `seekRefusal`, `openSeek` (from the create request) and `roomUpdate`
  (from games). One object is enough for now; it can be split later (for example one per preset for Play now and one
  for the list) if it ever gets busy.
- Room -> lobby interface: `GameRoom` stores `id` and `listed` (data version 4; versions 1-3 still load, as not listed)
  and `lobbyStatus()` = `{open, hostConnected}`. `GameHost` (option `notifyLobby`) sends it to the lobby after every
  stored change in which it differs from the last one sent (kept in memory; after a wake-up the next change is re-sent;
  a failed send is retried on the next change, and the lobby's own 60 s and 1-hour rules cover a lost one). Lobby ->
  room: `GameRoomDO.reserveSeat(token, until)` (`GameRoom.reserveSeat`: while the hold lasts, other new tokens become
  spectators; stored as `reserved`) and `GameRoomDO.cancelOpen()` (`GameRoom.cancelOpen`: abort if still waiting).
- `worker/create-flow.js`: the steps of `POST /api/games` after parsing (lobby limits, hourly limit, create, list or
  abort), shared by the Worker and the tests. `server/create.js` accepts `public`, `lobbyToken` and `name`.
- `worker/create-limiter.js`: `hash(ip)` (the keyed hash, now also used by the lobby) and `checkKey(hash)`; `check(ip)`
  is both together. Play now games are counted with `checkKey` against both players.
- Page: `src/lobby-client.js` (`LobbyConnection`: socket, hello, reconnect, keep-alive; `lobbyToken()`). `src/ui.js`:
  the "Play online" header button opens the `lobby` window; its socket lives exactly as long as the window
  (`syncLobby`). Play now buttons, the waiting state with the 2-minute question, and the open games, which
  `renderSeeks` builds with `createElement`/`textContent` only (names never go through HTML; tested). The New game
  window has "Who can join" (link-only by default every time; the lobby's Create game button preselects Online and
  Anyone). The waiting screen of a public game says it is listed (`listed` in the snapshot).
- Tests: `test/lobby.test.js` (the pure lobby with simulated clients and fake time, `test/helpers/lobby-net.js`),
  `test/lobby-host.test.js` (lobby object, real game objects and the create flow wired together with fake storage and
  sockets, `test/helpers/cloud.js`: claim race, holds, presence, cancel, limits, Play now, hibernation, token privacy),
  `test/lobby-room.test.js` (the room side). The browser test covers a listed game with three windows (create, join,
  a stale list told the game is gone) and Play now with two windows (and the long-wait question with a third).

## Finished games, replays, export and import (milestone 7)
- No new Cloudflare resource: a finished game stays in its own `GameRoomDO` storage, as before, only for longer.
- `server/room.js`: stores `endedAt` (data version 5; older versions load, and an old finished game counts from its
  last activity). `expiresAt()` follows the retention periods below; visits and rematch messages after the end do not
  extend them. `publicRecord()` is what anyone with the link may see: config, time control, names, moves, result and
  `endedAt`. A `join` to a finished game by a token without a seat gets `GAME_FINISHED` and close `4010`: nobody takes
  an empty seat after the end, and visitors never get presence. Players still join (rematch).
- `worker/game-host.js`: `record(now)` (`finished` with the record, `live`, or `none`, also for a game past its period
  that the alarm has not deleted yet). Reads only. `worker/game-record-route.js`: `GET /api/games/<id>`, pure, copies
  the record field by field so nothing else stored with a game can leak. `worker/index.js` routes it to the object's
  `record()` RPC.
- `src/game-record.js` (shared, inlined into the page): the record shape, `gameRecordReplay` (replays the moves through
  the engine and checks that they lead to the result), `exportGameText` / `parseGameText` (FORMAT.md; every value is
  checked, names with `src/names.js`, every move by the engine; limits 100 000 characters and 3000 moves), and
  `gameRecordOfSession` (the moves as they stand, after take-backs). `src/replay-session.js`: `ReplaySession`, the
  `LocalSession` interface, read-only, no clocks. `LocalSession` and `RemoteSession` gained `finalState` (and
  `timeControl`, `endedAt`) for export.
- Page (`src/ui.js`): `openGame(id)` at `/g/<id>`: a browser with a seat token for the game connects as before (a player
  sees the finished game and the rematch; anyone else is told `GAME_FINISHED` and gets the replay); without a token it
  asks `GET /api/games/<id>` first, and a finished game opens as a replay with no socket and no token stored. `replayView`
  is set while a `ReplaySession` is shown. Copy game / Download game (a `Blob`, works offline) on result cards, replays
  and in the move panel (local games always, online games once they are over). Load game is in the New game window
  (paste or choose a `.txt` file, at most 400 000 bytes read); errors are translated and shown as text, the current game
  is untouched. "Play on from here" (the analysis board, ANALYSIS.md) starts an untimed `BotSession` (or a two-player
  `LocalSession`) with the moves up to the shown position (session options `before`, hidden, and `moves`, listed).
- Tests: `test/replay-server.test.js` (retention with fake time for every case, the record, the route, deleted and
  unknown ids, `GAME_FINISHED`, old stored records, wake-up), `test/game-record.test.js` (every way a saved game can
  end replays to the server's final state and result; Classic and Marathon round trips; take-backs; malformed and
  hostile imports; no tokens in records or exports), and the browser test.

## Computer opponent (milestone 8)
Local games only: the bot runs in the browser (also in the offline single file). The server knows nothing about it:
no bot games online, no bots in the lobby, no ratings.

- `src/engine.js`, search interface: `searchRoot` / `searchMoves` / `searchApply` give the same moves and results as
  `legalMoves` / `applyMove` (the rules stay in the engine) but about 20 times faster (measured: `applyMove` about
  63,000 calls a second; generating and playing every child with the search interface about 1.3 million a second;
  on average 38.5 legal moves a position, at most 94). Moves are small integers, nothing is validated or written in
  notation, Ko is checked against the position two plies back (only the two squares a move changes can recreate it),
  and the repetition history is a chain of parent links instead of a copied `seen` object. `reachTargets` lists the
  towers a tower can land on. `test/engine-search.test.js` plays 240 random games (both modes, both sizes, with and
  without the repetition draw, steered towards Ko and repeated positions) and compares every move list and every
  resulting state (board, turn, reserves, score, Ko key, repetition count, result) with the rules engine.
- `src/bot.js` (pure: the time comes from a `now` function passed in, randomness from a seed): `chooseMove(state,
  {level, clock, seed, now, table})`.
  1. If a move wins at once (a King of its own colour in Classic, the last point in Marathon), it is played.
  2. Iterative deepening negamax with alpha-beta (principal variation search), a transposition table (kept between
     moves of one game, cleared at 400,000 entries; Marathon keys include the score), move ordering (table move,
     King-building moves of the mover first and of the opponent last, two killer moves per ply, history counts).
     The first two plies are always searched completely with a full window and are never cut short: every King the
     opponent could build in reply is seen, so an immediate loss is avoided whenever a move can avoid it.
  3. Root randomness: each root move gets a fixed random amount (seeded, at most the level's `noise`), so near-equal
     moves are chosen at random but forced wins and losses are not touched. Beginner also plays, with the chance
     `blunder`, a random move that the two-ply search did not see losing.
- Evaluation (from the side to move), designed from the rules (see `evaluate` in `src/bot.js`). All its numbers are
  in weight sets, one per mode: `CLASSIC_WEIGHTS` and `MARATHON_WEIGHTS` (`defaultWeights(mode)`); old defaults keep
  a name in `WEIGHT_SETS`. `chooseMove` takes another set as `options.weights` and, for experiments only, a softmax
  `temperature` (BOT.md, CALIBRATION.md, `npm run bot:scan`, `bot:fit`, `bot:games`). Every game the experiment
  scripts play is stored in `data/selfplay/` (DATA.md), as data for tuning and for puzzles (PUZZLES.md, not built):
  - King moves: a tower whose top disk is colour c that can land on a tower with (its height + target height) >= 6
    builds a King for c (the moved disks' top disk decides). For the side to move this is a win in one (Classic) or a
    point (Marathon, a win when it is the last one). For the other side it is a threat: one costs 160, two or more 450
    (Classic); in Marathon a share of a point, weighted more when that player needs only one more point.
  - Near threats: c-topped towers that can land on a tower one disk short of a King (22 each).
  - Towers: for the colour on top, a value by height (4, 10, 18, 26, 34 for heights 1-5: taller towers are closer to
    a King and move differently) plus 3 for every tower it can land on (mobility).
  - Reserves: −2 per disk in hand, i.e. a disk on the board is worth a little more than one in hand (was +6 until the
    experiments in BOT.md showed −2 is clearly stronger).
  - Marathon: 1000 per point of score difference, plus 200 for being one point from `winPoints`.
  - Repetition and Ko come from the engine's search interface: a threefold repetition is a draw (0) inside the
    search, and Ko-refused moves are never generated.
- Levels (`BOT_LEVELS`): Beginner (two plies, large noise, 35 % random safe moves), Easy (two plies, noise 50),
  Medium (up to 4 plies, 1 s), Hard (as deep as 2.8 s allows, usually 5-7 plies; tiny noise). Hard gets its strength
  from depth only: it sees nothing the player cannot see.
- Time budget (`moveBudget`): untimed games use the level's time. In timed games the bot plans
  `remaining / 25 + 0.6 * increment`, never more than the level's time and never more than 20 % of its remaining
  clock (at least 20 ms). A new iteration starts only while less than 45 % of the budget is used, and the search
  stops at the budget (it reads the clock every 1024 positions). The page adds a pause so that a move appears at the
  earliest 400 ms after the request (none when the computer has less than 10 s), counted on the computer's clock.
- `src/bot-worker.js`: the Web Worker's message handler (`think` -> `move`; for the Puzzles screen `refute` -> `refutation`). In `dist/index.html` the worker runs the
  page's own script, started from a Blob URL of its text (`BOT_WORKER_SOURCE`, set by `build.mjs` from
  `document.currentScript`): no second copy of the engine, and it works from `file://`. Without a document the script
  only answers worker messages. If workers are unavailable the page thinks itself with at most 300 ms.
- `src/bot-session.js`: `BotSession` extends `LocalSession`: `localPlayer` is the person's colour, only they can
  move (`submit` refuses the computer's turn with `NOT_YOUR_TURN`), the computer's move goes in with `submitBot`,
  moves are played only from the newest position, and take-back (`undo`) removes the person's last move together
  with the computer's reply (clocks put back as before the person's move); no redo.
- `src/ui.js`: New game: Opponent (another person on this screen / Computer), Level, Your colour (random, red,
  white; who moves first follows the Settings, as for every local game). `botSync()` after every render starts the
  worker when the computer is to move and drops the job when the position changes (new game, take-back,
  resignation); a worker still searching is terminated so the next search starts at once. The status line shows
  "Computer is thinking…". Names show as "Computer (Medium)" (translated) and exported games record them (FORMAT.md).
  An empty lobby has a "Play against the computer" button that opens the Play against Computer window. Saved
  settings: `opponent`, `botLevel`, `botColor` (`opponentSettings` in `src/storage.js`).
- Tests: `test/bot.test.js` (immediate win, avoiding an immediate loss on random positions, legal moves, repeatable
  with a seed, time budget, level settings, `BotSession` and take-back, saved opponent choice, computer names in game
  records, and the built page running as the worker). Slow checks, not in CI: `npm run bot:ladder` (matches between
  levels, colours alternating, both modes) and `npm run bot:check` (legal moves inside the budget on several hundred
  random positions).

## Launch preparation, part 1 (milestone 9)
- **Reports.** `POST /api/games/<id>/report` with `{token, reason, text?}` (PROTOCOL.md). Rules in `server/reports.js`
  (reason codes in `src/protocol.js`, text at most 500 code points, control characters removed); the HTTP side in
  `worker/moderation.js` (pure, tested). The game's object answers `playerStatus(token)`: only a seat holder may report.
  Reports are stored by **`ReportsDO`**, one global SQLite-backed Durable Object (migration `v5`, binding `REPORTS`),
  whose logic is the plain class `ReportsHost` (`worker/reports-host.js`). Keys: `r:<time>:<id>` (the report),
  `d:<hash>` (salted SHA-256 of game id and seat token, for "once per game"), `a:<addr hash>` (report times per client),
  `f:<addr hash>` (failed admin sign-ins), `global`, `salt`. An hourly alarm deletes what is past its period. Limits:
  10 reports per client per hour, 300 per hour in all, at most 5000 stored.
- **Player delete.** `POST /api/games/<id>/delete` with `{token}`: a player of a finished game removes it for everyone
  (`GameHost.deleteByPlayer` → `wipe`: open sockets get `NO_SUCH_GAME` and close 4004, storage and alarm are cleared,
  a listed game is reported closed to the lobby). The page offers "Delete this game" on the result card and in the
  move panel. This is also how privacy deletion requests are met.
- **Admin.** `/admin` is the normal page in admin mode (`src/admin.js`); the Worker serves it, and `/api/admin/*`
  (`check`, `reports`, `reports/<id>/handled`, `games/<id>/takedown`), only when the Worker secret `ADMIN_TOKEN` is set
  (at least 24 characters), otherwise 404. The token travels in `Authorization: Bearer`, is compared in constant time
  (SHA-256 of both, then a byte loop: `server/admin-auth.js`), and 5 failures per client within 15 minutes lock that
  client out for the rest of the window. Takedown wipes the game like a player's delete and removes the lobby listing.
  Setup steps for the dashboard: ADMIN.md.
- **Legal texts.** `src/legal.js` (Privacy Policy, Terms of Use, Credits in six languages, plain-text blocks),
  `src/site-config.js` (the operator's name, address, contact email, date and the DRAFT switch, as placeholders),
  footer links on the main page and in Play online. `npm run check:launch` (`scripts/check-launch.mjs`) lists the
  placeholders and DRAFT markers left; it is not part of CI.
- **No other sites.** Fonts are our own files: the title font "Turrifex Title" (a renamed Latin subset of Saira Extra
  Condensed, 17 KB) is embedded in `dist/index.html`; IBM Plex Sans and Mono are in `static/fonts/` and served from
  `/fonts/` with `fonts.css`, loaded by a small script in `<head>` only when the page is served (the offline file uses
  system fonts for body text). Licences and credits: THIRD-PARTY.md, and the font licence at `/fonts/OFL.txt`.
- **Security headers** (`worker/headers.js`, one source): the Worker adds them to its responses, and `build.mjs` writes
  the same into `dist/_headers` for static files, plus `dist/robots.txt`.

  | Header | Value |
  |---|---|
  | `Content-Security-Policy` | `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; worker-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; manifest-src 'self'` |
  | `X-Content-Type-Options` | `nosniff` |
  | `Referrer-Policy` | `no-referrer` |
  | `X-Frame-Options` | `DENY` |
  | `Cross-Origin-Opener-Policy` | `same-origin` |
  | `Permissions-Policy` | camera, microphone, geolocation, payment, usb all off |
  | `X-Robots-Tag: noindex, nofollow` | on `/g/*`, `/admin`, `/admin/*`, `/ws/*`, `/api/*` (also disallowed in robots.txt) |

  Inline script and style are needed because the page is one file; the computer opponent's worker starts from a
  `blob:` URL. The browser test checks that the policy causes no console errors and that the page contacts no other host.
- **Logs.** Cloudflare Workers Logs are on (`observability` in `wrangler.jsonc`) without invocation logs, so only our
  own lines are kept. `worker/log.js` is the only server-side code that logs: one JSON line with allowlisted fields
  (`where`, `route`, `code`, `status`, `count`) whose values are checked; `test/logging.test.js` scans the server code.
- **First visit.** With no saved language, the page picks the browser's language if it is one of the six, else
  English (`detectLanguage`, since milestone 1).

## Puzzles (Classic)
Details, rules and the mining log: PUZZLES.md.
- `src/solver.js`: exhaustive proof search (AND-OR over the engine's search interface, transposition table, no
  evaluation). "Win in n", "only move", best defence, and the puzzle analyses used by the miner and the verifier. Two
  kinds of history: 'strict' (the real rules, Ko and repetition with the game's history; table entries keyed with the
  previous position and used only where no position has occurred twice) and 'free' (no Ko, no repetition draw). A
  puzzle must give the same answer under both. Positions with no legal move stop the search (`NO_MOVES`), and an
  optional node budget stops it with `BUDGET`. Pure; every top-level name starts with `Solver`/`solver`/`SOLVER_` (the
  page shares one script scope).
- `src/puzzles.js`: puzzle format and helpers (pure): replay from the move list, id (cyrb53 hash of configuration and
  moves), the 8 board symmetries and the canonical key, the "obvious King in 1" filter, `PuzzlePlay` (checks a player's
  move with the solver, the defender's reply: the stored main line, or the solver's best defence off it),
  `puzzleRefutation` (the opponent's answer to a move that is not accepted, PUZZLES.md "Wrong moves"), order within
  a band and the cleaned progress object. `PUZZLE_STORAGE_KEY` = `turrifex.puzzles.v1`.
- `src/puzzle-session.js`: `PuzzleSession`, one puzzle with the session interface (like `ReplaySession`), so the page
  draws it and takes moves as usual. Phases: play, reply (the page plays the reply after 450 ms), wrong (the move stays while the
  page works out the answer), refuted (the answer is on the board: `refute(result)`; `restart()` is Try again,
  `backToPlay()` goes back to before the wrong move), solved, shown (Show solution). No timers inside: the page
  drives them. The page asks the bot's worker for the answer (`src/bot-worker.js`, message `refute`), with a 3 s limit.
- `src/ui.js`, section "Puzzles": the Puzzles button, `#puzzles` / `#puzzle/<id>` addresses, the panel in the right
  column (task, difficulty, progress, disks in hand, review tools with `?review`), the actions under the move list,
  the Solved / Solution shown card, progress in localStorage.
- `build.mjs`: copies `puzzles/classic.json` to `dist/puzzles/`, writes one file per band
  (`dist/puzzles/classic-<band>.json`), embeds the easiest puzzles (at most 50 KB, and 12 KB of Expert) as `PUZZLES_EMBEDDED`, and sets
  `PUZZLES_BAND_URLS` (and `PUZZLES_URL`, the whole file) with version queries (each file's hash). On http(s) the page
  loads a band's file when that band is first needed, and all bands for a `#puzzle/<id>` it does not know yet.
- Scripts (not in `npm test`): `puzzles:mine` (stored games → candidates), `scripts/puzzles-mine-shards.mjs` (the
  resumable miner for the large runs on a data branch), `puzzles:build` (candidates → the shipped file, with bot-level
  difficulty; keeps every shipped puzzle), `puzzles:verify` (re-proves the file with the shared solver and the
  independent reference check, `scripts/puzzle-reference.mjs`; CI runs a daily sample of 20),
  `scripts/puzzles-defend-curate.mjs` (re-checks the Defend puzzles against the rules in `scripts/puzzle-defend-rules.mjs`:
  the saving move must really hold; PUZZLES.md), `puzzles:audit` (every puzzle by every rule, resumable; writes
  `puzzles/verified.json`, the record without which `puzzles:verify` and `npm test` refuse a served puzzle),
  `puzzles:withdraw` (takes a faulty puzzle out of the served files, its id stays in `puzzles/blocklist.json`).
- `build.mjs` puts the withdrawn ids into the page (`PUZZLES_WITHDRAWN`): an old link opens the window `#withdrawn`.

## Puzzle results and the leaderboard (milestone 14)
After a puzzle is finished on the site (solved, or Show solution) the page shows who else solved it; a leaderboard
counts points. Details of the requests: PROTOCOL.md, "Puzzle results and the leaderboard". Not in the offline file.
- `src/puzzle-results.js` (shared, pure): outcomes, `LEADERBOARD_POINTS` (the one points table: Beginner 0, Easy 1, Medium 2, Hard 3, Expert 5),
  `puzzleResultCounts` / `puzzleResultServerSet` (a Beginner puzzle never counts: the page sends nothing for it and the
  Worker's puzzle set leaves it out, so a hand-sent result is refused as `NO_SUCH_PUZZLE`; `PuzzleHost` refuses it too), the limits
  (`PUZZLE_RESULT_LIMITS`: 200 records per puzzle, 10 names, top 50, request counts), `leaderboardWeekStart` (Monday
  00:00 UTC), `leaderboardPoints` (only a solve with at most the first hint), `puzzleResultCompare` (best result first)
  and the request checks.
- `server/puzzle-check.js`: `puzzleResultValid` replays a reported move list through the engine and the page's own
  `PuzzlePlay` (src/puzzles.js): player moves must be accepted, defender moves must be exactly `PuzzlePlay.reply`'s
  (deterministic, so the page and the server agree), and the last move must finish the puzzle. Show solution needs
  legal moves only. No rule is changed or duplicated: the same engine and solver decide.
- `worker/puzzle-host.js`: `PuzzleHost`, one per puzzle (`PuzzleDO`, named by the puzzle id; every call passes the id,
  which the object stores under `id` for its alarm). Records keyed by the token hash (`r:<hash>`), the best result
  kept; anonymous `counts` (clean / hinted / gave up) that survive eviction (least recently updated first, above 200)
  and expiry; `o:<hash>` the time the puzzle was opened (time to result); `n:<hash>` a points notification not yet
  delivered. Points are decided here: only the token's first result on the puzzle can earn them, so seeing the solution
  and solving again later earns nothing. Stats are given only to a token that has a record.
- `worker/leaderboard-host.js`: `LeaderboardHost` (`LeaderboardDO`, one instance `global`): the gate every puzzle
  request passes (keyed token hash: HMAC with a random key that is kept, so a browser has the same hash in every
  puzzle object; rate limits per token hash and per address hash, with `rateLimit` from `src/protocol.js`), `award`
  (idempotent by `a:<hash>:<puzzle id>`; the points and the solve time come from the puzzle object, so points are fixed
  at solve time and a late delivery counts for the week of the solve), `board` (top 50 of those who show their name,
  equal points share a rank, plus the asker's own row), delete, visibility, admin removal and an hourly cleanup.
  **One object for now**: every puzzle request and every board passes it, and a board sorts all entries (kept in
  memory between requests). If it ever gets busy it can be split: the gate (hash and limits) into its own object, or
  sharded by token hash, and the board into per-week objects with a cached top list.
- `worker/puzzle-routes.js` (pure HTTP side, like `worker/moderation.js`); `worker/index.js` wires it (`/api/puzzles/*`,
  `/api/leaderboard`), imports `puzzles/classic.json` to know each puzzle, and adds `PuzzleDO`, `LeaderboardDO`
  (migration `v6`) and the name-report methods of `ReportsDO`. Reports: `ReportsHost.addNameReport` (reason
  `puzzleName`, with the name as shown and the entry's public id; "once per entry" by a salted hash of target and token
  hash), `markEntryRemoved`; admin route `POST /api/admin/puzzle-entries/remove`.
- Page: `src/puzzle-social.js` (requests; the stats box and the leaderboard table, built with `createElement` and
  `textContent` only: names never go through HTML, `test/names-page.test.js`). `src/ui.js`, section "Milestone 14":
  the token in the puzzle progress (`token`, and `sent`: puzzles whose result was sent; both survive Reset progress),
  "opened" on every puzzle start, the result on solving or Show solution (hints = the most ever used on the puzzle,
  at most 2), the box under the disks in hand once the puzzle is finished, the Leaderboard button (panel and result
  card) and window, Settings "Show my name in puzzle lists" (`settings.puzzleNames`, default on; sent for the puzzles
  in the progress) and "Delete my puzzle results" (deletes, then forgets the token). `src/admin.js` lists name reports
  and removes entries.
- Tests: `test/puzzle-results.test.js` (validation, best result, eviction, points and their rules, weeks with fake time,
  retried and repeated notifications, visibility, top 50 and own rank, delete, retention, time spent, rate limits,
  nothing secret stored or returned, wake-up, name reports and removal, the DO wrappers' methods), the policy test, and
  the browser test (two profiles).

## Analysis board and engine analysis (December 2026, milestones 15 and 16)
Details, limits, calibration and the fair-play rules: ANALYSIS.md. Everything runs in the browser; the server is not
involved.

- `src/analysis-tree.js` (pure): `AnalysisTree`, the variation tree. Nodes hold engine states; the game line (the moves
  as loaded) is never deleted; option `hidden`: the first moves are history only (a puzzle's game), the root is the
  position after them; `play` continues the current line or adds a variation; `promote`, `deleteFrom`,
  `backToGameLine`, `listItems` (the move list with nested variations). `analysisPositionKey(state)` identifies a
  position for the cache (board, side to move, Ko, repetition history, reserves, score). `analysisAllowed(context)`
  is the fair-play guard.
- `src/analysis-session.js`: `AnalysisSession`, the `LocalSession` interface over the tree, so the board, the history
  buttons, the arrow keys and "Play on from here" work unchanged; `record` is the game as loaded (what export saves);
  `playLine(notations)` plays an engine line into the tree.
- `src/analysis-engine.js` (pure, time passed in as a function): `AnalysisSearch` (the computer player's `Searcher`
  and evaluation from `src/bot.js`, iterative deepening with up to three exact lines, resumable in time slices),
  `AnalysisProof` (`src/solver.js`: a forced King for the side to move within N moves, or a forced King for the
  opponent against every move, N = 1..6; the same after each displayed line's first move; a King found by the search is
  checked first, `setClaim`; after a proof, the other winning moves, `stepOthers`, and
  a shallow check of the lines that do not win, `stepUnproved`), `AnalysisJob` (both in one
  time budget; its `snapshot()` is the one result object, with the search's id and the position's key),
  `AnalysisMemory` (the proofs found, kept while the board is open; the search table is not), `analysisAccept` (drops
  an answer of another search or position), `AnalysisCache`, and the estimate curve `analysisWinChance`. `src/bot.js`
  only gained exports (`Searcher`, `MATE`, ...) and a table size parameter;
  `test/fixtures/bot-levels-2026-12.json` checks that every playing level still chooses the same moves.
- `src/analysis-display.js` (pure): `AnalysisSmoother`, what the page shows of a running analysis (shown only once it
  has settled, then the best move changes only after two depths in a row or when clearly better); `ANALYSIS_STABLE`
  holds the thresholds (ANALYSIS.md, "What is shown while the engine works"). `analysisScreen` turns a result into the
  bar, the label, the lines and the arrows, the only source of all four; `analysisCarry` gives the first result after
  playing a move of a shown line. `npm run analysis:consistency` checks all of this on stored games.
  `analysisVolatile`: the "volatile" marker (ANALYSIS.md, "Tempo fights").
- `src/bot-worker.js`: messages `analyse` / `analysisStop` / `analysisPause` / `analysisResume` in, `analysis`
  (snapshots) out. The job runs in 50 ms slices (`setTimeout(0)` between them), so a stop or a new position is read
  within one slice; a snapshot goes out when the lines change (a new depth, a proof), otherwise every 400 ms (for
  the speed shown), and at the end.
- `src/ui.js`: `analysisView` while the board is shown; `openAnalysis`, `analyzeCurrent`, `analyzePuzzle`;
  `analysisEngineSync()` after every render starts, keeps or stops the job for the position shown;
  `renderDrawings()` draws the person's own arrows and circles (`#andraw`, on every board but Puzzle Rush; kept per
  position in `drawings`; right button or the pencil `#drawtools`, `onDrawPointer`; `drawingsSync` drops them on a move);
  `renderEngine()` draws the panel (`#enginepanel`), the estimate bar (`#evalbar`) and the arrows (`#anarrows`, an
  SVG over the board with the board's coordinates). Settings: `settings.analysis` holds only the user's choices
  (`analysisSettings` in `src/storage.js` adds the device defaults).
- Game review (stage 3, ANALYSIS.md "Game review"): `src/analysis-review-constants.js` (`ANALYSIS_REVIEW`: the
  thresholds 15 / 25 / 35 points, depth 5, 3 lines, the solver's limit of 3 moves and its budget, the table cap, the
  safety limit; the one place for them), `src/analysis-review.js` (pure: `AnalysisReviewJob` reviews the game line's
  positions one by one, each in one piece, with a table kept between them; `analysisClassifyReview` turns the records
  into marks: proven "allowed" / "missed" first, the already-lost rule, the best move and close top lines never
  labelled; `analysisReviewCounts`, `analysisReviewStep`). Worker messages `review` / `reviewStop` in,
  `reviewPosition` (in order) / `reviewDone` / `reviewError` out; a review has its own search table and replaces
  any analysis. In `src/ui.js`: `analysisReview` (the state while the board is open), `analysisReviewBlock()` (why
  this board cannot be reviewed: a translation key, or null), `renderReview()` (the panel `#reviewpanel`, a direct
  child of `.stage`: the title row with the legend and, as a sheet, a close button; Review game, progress and Cancel or
  the summary; the graph, the mark of the move shown, Previous / Next mistake, Show better move, Show the line, the
  legend; from 1100 px the first column of the analysis board's three-column grid), `renderReviewStrip()` (`#reviewstrip`
  in `.boardcol`, below 1100 px: Review game, progress, or the counts and the jumps; `analysisReviewSheet` opens the
  panel as a bottom sheet over the shared `#sheetback`, class `rvback`: no dimming), `reviewCurrent()` (the result
  card's Review game: `analyzeCurrent()`, then `analysisReviewStart()`), `renderReviewBadge()` (`#anreview`, the
  symbol on the board), the symbols in the move tree and the Moves strip, and the long-press labels
  (`data-rvtip`). `analysisEngineBlock()` pauses the live engine while a review runs.
  `scripts/analysis-review-check.mjs` compares the review's rates with the threshold study on stored self-play games.
- Tests: `test/analysis-tree.test.js`, `test/analysis-engine.test.js` (playing levels unchanged, lines legal, shipped
  puzzles found and proved, proofs, cancellation, cache, settings), `test/analysis-guard.test.js` (the guard in the
  page code), `test/analysis-proof-display.test.js` (a forced King in the bar, the label and the lines), `test/analysis-consistency.test.js` (bar, label and lines agree; proofs win; stale answers; colours swapped), `test/analysis-review.test.js` (the classifier with fixed fake evaluations, the review job and its worker
  messages), and the browser tests (`scripts/e2e-layout.cjs` check `review`).

## Phone interface (December 2026, milestone 10)
Only `src/style.css`, `src/index.template.html`, `src/ui.js`, `src/i18n.js` and the two socket clients changed; engine,
bot, clock, server and protocol did not.

- Widths. From 1100 px up the desktop layout is untouched (proved by pixel-identical screenshots at 1100, 1280 and
  1600 px, English and Hungarian, nine screens each). 700–1100 px keeps the older stacked layout. The phone layout
  ("compact") applies to `(max-width: 699.98px)` and to phones held sideways, `(orientation: landscape) and
  (max-height: 499.98px) and (max-width: 1099.98px)`; a second block for the sideways case puts the board in the left
  column, sized by the height.
- Layout without new markup: `.boardcol` and `.rightcol` become `display: contents`, so the header, the two player rows
  (`.pside.prow`), the board, the stepper and the move panel are grid items placed with `order`. The board width is
  `min(100%, 100dvh − the rows around it)` so at 360x640 both clocks and reserves fit without scrolling.
- The move panel (`#moves`) has two states: closed it is the control bar (last move as the **Moves** button, history
  arrows, the action buttons); `.open` turns it into a bottom sheet with the full list, Copy and Download, over a
  backdrop (`#sheetback`). Overlays (windows, result card) are bottom sheets with a sticky title row, the body scrolls.
- Stepper (`#stepbar`): − / count / + / Put down under the board, shown below 1100 px and on coarse pointers whenever a
  tower is selected; it calls the same `setCount` as the keys. In portrait phones it replaces the control bar while a
  tower is selected (`.app.selecting`). A touch tap on a tower takes the whole tower, whichever disk it
  hits; more taps on it go 1, 2, ... whole, 1 (`nextCount`), and a single disk is put down by the second tap. While the
  last press on the board was a touch (`lastPointer`), the count is also drawn on the square (`.selcount`, inside the
  board's picture, so nothing moves). Before December 2026 the second tap put the tower down, and the stepper was the only
  way to a part of a tower: testers did not find it. Tapping a disk itself is not offered: a disk shows about 7 px of its
  height on a phone and stays below 28 px on any tablet. A mouse or a pen still picks by the disk clicked.
  `touchFirst()` (`pointer: coarse`) picks the
  touch texts for the hint line and Rules → Controls.
- Header: `#btn-menu` shows Lobby, Settings and Rules as a dropdown (`.top.menuopen`); Esc and an outside tap close it.
- Home button (`#btn-gohome`): a 44 x 44 px tap target centred on the title's capital letters, not on its line box: the
  title row aligns baselines and the button is moved by `calc(22px - 0.5cap)` (`cap` = the title font's cap height), so
  font metrics, a fallback font or text scaling cannot move it; the box drawn (`::before`) is 1.4 cap heights (30 to
  44 px). `scripts/e2e-layout.cjs` checks the centres in Chromium, Firefox and WebKit.
- Lobby: below 700 px the open games table becomes cards (`tr` as a grid; the Colour cell labels itself with
  `data-label`); the eight Play now buttons are a two-column grid.
- No `overflow-x: hidden` on the page: the overflow seen on phones had three causes, each fixed where it was (the waiting
  card's link row now wraps, the Marathon reserve row wraps, the lobby table becomes cards). `html` has
  `touch-action: manipulation` (no double-tap zoom delay; pinch zoom stays), `html.ingame` stops pull-to-refresh with
  `overscroll-behavior-y: contain`, tap targets are at least 44 px and inputs 16 px in the compact layout, the viewport
  tag has `viewport-fit=cover` for `env(safe-area-inset-*)` padding.
- Windows and the keyboard (`src/viewport.js`): the page keeps `--vvh` and `--vvtop` on `<html>` from
  `window.visualViewport` (updated on its resize and scroll, on window resize and rotation, and 0, 250 and 600 ms after
  focus enters or leaves a field; pinch zoom ignored). Every window (`.overlay`) covers exactly that area, so a bottom
  sheet sits above the on-screen keyboard in both keyboard modes ("resizes-content": the layout viewport shrinks;
  "resizes-visual": only the visual viewport does). A card is as tall as its content and at most the visible height;
  its children never shrink (it scrolls instead), and the focused field is scrolled into view inside it. `100dvh` is
  only the fallback without the script: it does not follow the keyboard. The viewport tag does not set
  `interactive-widget=resizes-content`: Chrome for Android documents it, but its behaviour in Firefox for Android could
  not be verified here (no real phone; desktop engines have no on-screen keyboard), and the script works in either mode.
  `scripts/e2e-layout.cjs` opens the name window and shrinks and grows the viewport repeatedly in both modes (the second
  with a stand-in `visualViewport`), also for the Settings name field and the Load game text area.
- Board size and the address bar: the board's width never follows a change of the height alone. Its height terms use
  `--stable-h` (`src/viewport.js`, `stableHeight`): on touch devices the window height measured at load and again only
  when the width or the device's orientation (`screen.orientation`) changes; the address bar showing and hiding while
  scrolling (Chrome for Android) and the keyboard are ignored. With a mouse it follows the window. Without the script:
  `100svh` (the height with the browser's bars shown), else `100vh`. Portrait phones are then sized by the width
  (tall phones) or by that stable height (short phones, so the board and both player rows still fit at 360 x 640).
  `scripts/e2e-layout.cjs` changes the height by 50 to 150 px again and again on a game, a puzzle and the analysis board
  (upright and sideways) and checks that the board's box does not move.
- Engine panel (analysis board): fixed row heights in CSS (`grid-template-rows` from `--eng-head`, `--eng-row`,
  `--eng-line`, `--eng-opts`), every line one row with an ellipsis; on phones and between 700 and 1100 px it is ordered
  after the move panel (control bar), so the step buttons never depend on it. `scripts/e2e-layout.cjs` check `engine`
  answers the page's engine requests with a stand-in Worker and compares the boxes.
- Who moved (`moverWho`, `moveTitle`, `moverDisc` in ui.js): every move in the move list, the Moves strip and the
  analysis tree starts with a small disk in the mover's colour, and its chip is tinted lightly in that colour (the
  current move keeps its highlight, with a stripe in the mover's colour). Against the computer, and on the analysis
  board opened from such a game, the tooltips and labels say "You, move 3" / "Computer, move 3", and the Moves strip's
  label says "You" or "Computer". The last move on the board keeps its neutral gold ring: a red or white ring would
  vanish on red or white disks and on the light squares, and the mover is now shown next to the move itself.
- Screen Wake Lock (`syncWakeLock` in ui.js): held while this browser plays an unfinished online game, or a timed local
  or computer game, and the page is visible; released otherwise. Missing API or a refusal is ignored silently.
- Waking up: `RemoteSession` and `LobbyClient` listen to `visibilitychange` and `online`. A socket waiting to reconnect
  tries at once; an open socket silent for 25 s (or after `online`) is reopened, otherwise it is probed with a ping
  and reopened if nothing comes back within 3 s. Reopening sends the usual join, and the server answers with the full state.
- Share link (`#bn-share` on the waiting card) only when `navigator.share` exists; otherwise only Copy.
- Performance: the wood texture (SVG filters) kept. Measured in Chromium with Pixel 5 emulation and 4x CPU slow-down:
  no dropped frames while selecting and moving (longest frame gap 17 ms), a tap shows its result in about 30 ms. CPU
  slow-down does not slow the GPU, so a real cheap phone may differ.
- Tests: `test/mobile.test.js` (quick source checks in `npm test`) and `scripts/e2e-mobile.cjs` (`npm run
  test:e2e:mobile`): no sideways overflow on every screen and window, windows no taller than 360x640, tap targets,
  a full move by touch with the stepper, the Moves sheet, a game against the computer, a puzzle solved by touch, the
  lobby, an online game with Share link, going offline and back, the wake lock, the name window's 16 px input.
  Contact sheets: `docs/mobile/contact-{en,hu,de,ru}.jpg` (`scripts/mobile-shots.cjs`).

## Puzzle Rush (milestone 19, stage 1)
Client only (PUZZLES.md "Puzzle Rush"). `src/rush.js` (pure, time passed in): the pool (`rushPool`: quick puzzles,
ordered by id), `RUSH_RULES`, the seeded order (`rushRandom`, `rushOrder`), `RushRun` (countdown, clock, ramp, answers,
strikes, end), the browser record `turrifex.rush.v2` (`rushRecord`, `rushKeepBest`, `rushKeepLast`) and `rushShareText`. The page
(ui.js, "Puzzle Rush") puts each puzzle in a normal `PuzzleSession` (the shared solver checks moves) and draws the top
bar (`#rushbar`) and the countdown cover (`#rushcover`); `rushView` is set while it is on screen (screen kind `rush`,
addresses `#rush` for the start screen, whose run stays `idle`, and `#rush/3min` or `#rush/survival` for a run). When a run ends its history entry becomes `#rush/results` (`navRushEnded`), which `openRushResults()`
draws from the stored last run (`rushEndedRun`). `RushRun.unfinished` is the puzzle the time ran out on (a grey box, counted nowhere);
`submitMove` reads the run's time before it checks and draws a move, and passes it to `rushAfterMove`. A puzzle page opened from a results box has `?from=rush` in its address
(`rushSearch`, `rushIsFrom`, `puzzleView.fromRush`); `navBase()` drops the mark for every other screen. The leaderboard is below.
Survival (PUZZLES.md "Survival") is the same `RushRun` with `RUSH_SURVIVAL_RULES` (`RUSH_MODES`): `rushModePool`, the weighted
`rushWeightedOrder`, and `save` / `rushSavedRun` / `RushRun.restore` for a reload. The page stores the run
(`rushSurvivalStore`) at its start, after every answer, every 5 s and when it is hidden; `rushSurvivalStale` notices that
another tab played on; `rushView.away` leaves the hidden time out of the clock; `renderRushStrip` draws the boxes of the run.
Beginner band and warm-ups (PUZZLES.md "Beginner puzzles"): `src/warmup.js` (pure) has the "obvious King in one" rule,
the judge (`warmupIsWin`), the order (`warmupObviousKey`, `warmupRank`), the mirror key and the patterns, `WARMUP_COUNT`
and `WARMUP_COUNTS_IN_RUSH_SCORE`; `scripts/warmup-mine.mjs` builds `puzzles/beginner.json` (band "beginner", `rank`,
`anyWin`); build.mjs embeds it whole as `BEGINNER_PUZZLES`, and the page adds it to the known puzzles (no band file).
src/puzzles.js: `PUZZLE_MENU_BANDS` (Beginner first), `puzzleAnyWin` (PuzzlePlay then accepts any King-making move),
`PUZZLE_BEGINNER_GRADUATE` and `puzzleStartBand` (the first-visit default). `RushRun` takes the band as `warmup`
(`rushWarmupPool`), hands out the first `WARMUP_COUNT` from their own seeded order, leaves them out of the ramp, scores
them by `rules.warmupsScore`, and its result lists every puzzle for the end screen's boxes (links to `?from=rush#puzzle/<id>`, in a new tab).
On a puzzle with `anyWin`, ui.js `puzzleWholeTowerNow()` makes a click on any disk take the whole tower.

## Daily puzzle (milestone 18)
One puzzle per UTC day for everybody (PUZZLES.md "Daily puzzle"; requests in PROTOCOL.md "Daily puzzle").
- `src/daily.js` (pure, shared by the schedule script, the Worker and the page): UTC day strings, `dailyNumber` (from
  `DAILY_LAUNCH_DAY`), the weekday band, `dailyFallbackId` (a hash of the date when the schedule has no usable entry),
  `dailyInfo(now, ...)` for `GET /api/daily`; `DailyClock` (takes the server's time once, then counts on the monotonic
  clock: a wrong or jumping device clock changes nothing); `DailyStopwatch`; the browser record (`turrifex.daily.v1`,
  `dailyProgress` and the update functions, at most 400 days, an older streak kept as `carry`); `dailyStreak`;
  `dailyShareText`. Time is always passed in.
- `scripts/daily-schedule.mjs` writes `puzzles/daily.json` (append-only); `scripts/check-launch.mjs` warns below 60
  days. build.mjs embeds the last 730 days of the schedule into the offline file (`DAILY_SCHEDULE_DAYS`).
- `src/daily-results.js` (server side, pure): request checks, `DAILY_RESULT_LIMITS`, the minimum solve time
  (`dailyResultMinMs`: 3 s plus 1.5 s per further player move), `dailyResultDayOpen` (today, and yesterday for 30 more
  minutes).
- `worker/daily-host.js`: `DailyHost`, **one Durable Object per UTC day** (`DailyDO`, named by the date, migration `v7`).
  A new class rather than the per-puzzle `PuzzleDO`, because a day needs its own counts (a puzzle can be the daily once
  and an ordinary puzzle on other days), no 200-record cap, its own lifetime (the whole object is deleted 400 days after
  the day) and cheap deletion. Storage: `o:<hash>` the time the browser opened the day's puzzle (deleted 48 hours after
  the day), `r:<hash>` the result (a random public entry id, the name at the time or none, the show flag, first try,
  the time), `counts` (solvers, first-try solvers). The result is replayed with `puzzleResultValid` (the same check as
  milestone 14), and refused when wrong, already sent, or faster than the minimum by the page's time or by the server's
  own open-to-result time; the time kept is at most the server's measurement plus 5 s. `stats` returns the counts, the
  10 fastest first-try solvers who show a name, and the asker's own place.
- `worker/daily-routes.js` (pure HTTP side): `GET /api/daily`, `POST /api/daily/{open,result,stats,delete,visibility,
  report}`; every POST passes the same `LeaderboardDO` gate as the puzzle requests (token hash and rate limits, no
  address stored). Name reports go to `ReportsDO` with kind `daily`; the admin removes an entry like a puzzle entry.
- Link previews: `worker/preview.js`. The Worker now answers `/` and `/daily` itself (`run_worker_first`) and rewrites
  the page's Open Graph and Twitter block (absolute addresses, language from Accept-Language, the daily number). Game
  pages and `/admin` get the page without the block, exactly as before. The picture `static/og/turrifex-1200x630.png`
  (made by `scripts/og-image.mjs`, committed) is copied to `dist/og/` and served as a static file.
- Page: `src/ui.js` section "Daily puzzle": the front-page card, the daily mode of the puzzle screen, the stopwatch
  (only while the puzzle is visible and playable), sending open and result, the stats box (`puzzleSocialRenderDaily`
  in `src/puzzle-social.js`, `textContent` only), Share result. Settings "Show my name" and "Delete my puzzle results"
  cover the daily results too.
- Tests: `test/daily-schedule.test.js`, `test/daily.test.js`, `test/daily-streak.test.js`, `test/daily-results.test.js`,
  `test/daily-share.test.js`, `test/preview.test.js`; browser: `npm run test:e2e:daily`.

## Rush leaderboard
PUZZLES.md "Rush leaderboard" has the rules, PROTOCOL.md the routes. `src/rush-board.js` (pure, shared): weeks, ranks, the list, limits,
request parsing, codes, the sequence fingerprint. `server/rush-check.js` (pure): replays a run with `RushRun` and the server's seed.
`worker/rush-host.js` (`RushHost`, in the single `RushDO`, tested with a fake storage): the runs, the boards, limits, cleanup by an
hourly alarm. `worker/rush-routes.js`: the HTTP routes; the token goes through `LeaderboardDO.gate` and becomes a keyed hash. The
puzzle pools are made once when the Worker starts (`rushHostModes`). A run id is marked used before the check, the check writes nothing,
and the boards are written after it, so a run that is cut off changes no board. On the page (ui.js): `rushAskServer`,
`rushSubmit` (from `rushRecordRun`, where every ended run passes), `rushAskPlace`, `openRushBoard`; names are drawn by
`puzzleSocialRenderRush` with textContent only.

## Retention
Every period is in `src/retention.js` (`RETENTION`), the one place the privacy policy should quote:

| What | Kept | Constant |
|---|---|---|
| An online game that has not ended (settings, moves, clocks, names, seat tokens) | 7 days after its last activity | `unfinishedGameMs` |
| A finished game (won, lost on time, resigned, drawn, left, abandoned) | 365 days after it ended | `finishedGameMs` |
| An aborted game (aborted by a player, or not started in time) | 24 hours after it was aborted | `abortedGameMs` |
| Game creations per client: a keyed hash of the address and the request times (`CreateLimiter`) | 1 hour | `addressCountMs` (also `CREATE_LIMIT.windowMs`) |
| A public game's listing in the lobby (creator's name, settings, address hash) | at most 1 hour, usually far less | `lobbyListingMs` (also `LOBBY_LIMITS.seekLifetimeMs`) |
| A report (game id, reason code, text, time, handled flag; `ReportsDO`) | 90 days after it was made | `reportMs` (also `REPORT_LIMITS.keepMs`) |
| "Once per game" check for reports: a salted SHA-256 of game id and seat token | 90 days, like the report | `reportMs` |
| Report and failed admin sign-in counts per client: a keyed hash of the address and the times | 1 hour | `reportAddressMs` |
| A puzzle result: keyed hash of the puzzle token, name at the time, show flag, outcome, hint steps, wrong moves, time, dates (`PuzzleDO`) | 365 days after its last update | `puzzleRecordMs` |
| A leaderboard entry and the list of puzzles that earned its points (`LeaderboardDO`) | 365 days after its last update | `leaderboardEntryMs` |
| The time a puzzle was opened (to measure the time to the result) | at most 24 hours (used up by the result) | `puzzleOpenedMs` |
| Puzzle request counts per token hash and per address hash | 1 hour | `puzzleRequestCountMs` |
| A daily puzzle result: keyed hash of the puzzle token, public entry id, name at the time, show flag, first try, time (`DailyDO`, one per day), and the counts of the day | 400 days after the day | `dailyResultMs` |
| The time the daily puzzle was opened (to check the solve time) | 48 hours after the day | `dailyOpenedMs` |
| A Puzzle Rush run started by the server: mode, seed, start time (`RushDO`); once its result was sent, only that it is used | 24 hours after its start | `rushRunMs` |
| A weekly Rush leaderboard entry: keyed hash of the puzzle token, score, name in that run, finish time (`RushDO`) | 8 weeks after the week ended | `rushWeekMs` |
| An all-time Rush leaderboard entry (the same fields) | while it is among the first 100 ranks | `rushAllTimeRanks` |
| Rush start and finish counts per address hash | 1 hour | `rushRequestCountMs` |

Not on a timer, for completeness: the lobby's per-socket data (browser token, address hash, Play now entry) lives in the
socket's attachment and goes when the socket closes. In the browser (not on the server), settings and seat tokens
and puzzle progress (`turrifex.puzzles.v1`, with the puzzle token since milestone 14) and the daily record and streak
(`turrifex.daily.v1`, at most 400 days) stay in localStorage until the person clears them; the admin token stays in sessionStorage until its tab closes.
No addresses are stored with games, reports or puzzle results. The anonymous per-puzzle totals (how many solved, solved
without hints, gave up) are kept when records are evicted or expire; a player's own delete takes their result out of
them. Logs hold only our own error lines (see milestone 9), never tokens,
names, game ids, game contents or addresses. A stored finished game still holds the seat tokens (needed for the
rematch, reports and deletion); they never leave the server. A game is deleted earlier when a player deletes it
(finished games only) or the admin takes it down. The Privacy Policy (`src/legal.js`) fills its periods in from
`RETENTION`.

Later, with accounts: a game's own object cannot answer "all games of this player" or statistics. That will need a
database index (for example D1) written when a game ends: game id, players' account ids, result, date. Not built now.

## Later
- Accounts (OAuth) after the lobby, then ratings (Glicko-2) and rated games. Game history per player and statistics
  need the database index described under Retention.
- Possible: lag compensation for the clocks (the server would credit part of each move's round trip).
