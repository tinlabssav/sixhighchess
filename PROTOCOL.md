# Turrifex online protocol

Version 1 (milestones 2 and 3), extended in milestone 4 (abort, claim victory, abandonment, rematch, limits),
milestone 5 (player names), milestone 6 (public games, the lobby and Play now: see the section Lobby), milestone 7
(finished games kept as replays: see the section Finished games and replays) and milestone 9 (reports, deleting a
finished game, the admin routes: see the section Reports, deletion and admin). Implemented by `server/room.js` (`GameRoom`, the server), `worker/game-host.js` and
`worker/index.js` (the Cloudflare host), `src/remote-session.js` (`RemoteSession`, the client) and `src/online.js` (the
browser's socket). Shared definitions and checks are in `src/protocol.js`, the name rule in `src/names.js`. `test/room.test.js` checks that every
message type and error code below is mentioned here, so keep this file in sync with the code.

## Addresses (milestone 3)
- `POST /api/games` with `Content-Type: application/json` and body
  `{config: {mode, winPoints, size, drawOnThreefold}, timeControl: {baseMs, incMs} | null, color: 'r' | 'w' | 'random', token}`
  creates a game. Values must be ones the game page offers (the time lists in `src/clock.js`, 1-12 points, 4 or 5 squares).
  Red always moves first online, so `color` decides who starts; `random` is drawn on the server. The creator's `token`
  reserves their seat. Answer `201 {id}`; errors `400 / 413 / 415 {error: 'BAD_REQUEST'}`, `405`, `503 {error: 'TRY_AGAIN'}`,
  and `429 {error: 'TOO_MANY_GAMES'}` with a `Retry-After` header (seconds).
- Public games (milestone 6): the body may also have `public: true`, `lobbyToken` (the browser's lobby token, see Lobby;
  it must differ from `token`) and `name` (the creator's name, which must pass the name rule). The game is then listed in
  the lobby, and the creator's seat gets that name at once. Without `public` (or with `false`) the game is link-only, as
  before, and `lobbyToken` and `name` are not allowed. Extra answers: `409 {error}` with `HAS_OPEN_GAME`, `IN_QUEUE`,
  `TOO_MANY_OPEN_GAMES` or `LOBBY_FULL` (see Lobby); nothing is created then.
- Limits (milestone 4): the body may be at most 1024 bytes (a longer one is refused with `413` without being read to the
  end). Each client may create at most 20 games in any hour; a client is an IPv4 address, or an IPv6 /64 network. The
  address is used only for this count: a separate counter (`CreateLimiter`) stores a keyed hash of it with the request
  times, deletes them an hour later, and nothing is logged. Games never contain an address.
- The game id is 12 characters from `abcdefghijkmnpqrstuvwxyz23456789` (60 random bits from `crypto.getRandomValues`).
- `GET /g/<id>` serves the normal game page; the page reads the id from the address and connects.
- `/ws/g/<id>` is the game's WebSocket. For a game that was never created or has been deleted, the server sends
  `{type: 'error', code: 'NO_SUCH_GAME', about: null}` and closes with code `4004`, reason `NO_SUCH_GAME`.
- Keep-alive: the exact text `{"type":"ping"}` is answered with `{"type":"pong"}` by Cloudflare without waking the game
  (so this pong has no `serverTime`). The browser sends it every 20 s and reconnects after 45 s of silence.
- Deletion (milestone 7; the periods are in `src/retention.js`): a game that has not ended is deleted 7 days after its
  last activity (join, move, resignation, take-back or rematch message, abort, claim, flag fall; disconnecting is not
  activity). A finished game (any result with a winner, a draw, or abandoned) is kept 365 days after it ended, an
  aborted one (`aborted`, `notStarted`) 24 hours after. Visits and rematch messages after the end do not extend this.
  After deletion the game is answered like one that never existed.
- Connections per game: at most 50 spectators (`ROOM_FULL`, then close `4029`); players always get in. At most 64
  open sockets per game: when that is reached, sockets that have not sent `join` within 10 s are closed (`4029`) to make
  room, otherwise the new socket is refused the same way.

## Basics
- One WebSocket per browser tab, JSON text messages, one object per message, each with a `type`.
- One room holds one game. Which game a socket belongs to comes from the URL (`/ws/g/<id>`), not from messages.
- Messages carry codes and data only, never text for people. The client translates codes.
- The server is the only judge: it replays every move through the engine, runs the clocks and decides flagging.
  Clients never send a position or a clock time.
- Times are milliseconds. `serverTime` is the server's clock when the message was made. A `clock` object is
  `{left: {r, w}, running}`: time left for each colour at `serverTime`, and the colour whose time is counting down
  (`null` before both players have made their first move, and after the game is over). A client counts down
  locally from these values; it never decides that a flag fell.
- A `ply` is a position in the move list: the number of moves played once the message's event has happened.

## Seats and tokens
- A token is a random string the client makes once and keeps (16-64 characters `A-Z a-z 0-9 _ -`). It is the key
  to a seat, so it is never shown to other clients. The browser makes 24 characters with `crypto.getRandomValues` and
  keeps them in localStorage under `turrifex.token.<id>`, one per game. A token is sent only in `join` and in the
  create request, never in an address, and no server message contains one (tested).
- The creator's token holds the host seat from the start (the colour chosen when the game was created). The next new
  token takes the other seat, every later token is a spectator. A seat belongs to its token for good.
- Nothing can be played until both seats are taken: `move` and `resign` are refused with `WAITING_FOR_OPPONENT`
  (`abort` is allowed).
- Reconnecting: a `join` with a token that already has a connection replaces it. The old connection is closed by
  the server with WebSocket close code `4000`, reason `REPLACED`, and the new one gets a fresh `snapshot`.

## Client to server

| Message | Fields | Meaning |
|---|---|---|
| `join` | `token`, `name` (optional) | First message on every connection. Answered with `snapshot`, then `presence` to everyone. `name`: see Names. |
| `move` | `notation`, `ply` | Play a move. `notation` as in the engine (`+c3`, `b2-b5`, `2b2-b5`), `ply` = number of moves after it (moves seen + 1). |
| `resign` | | The sender's colour gives up. |
| `takebackRequest` | | Ask the opponent to take back the sender's last move (see Take-back). |
| `takebackAnswer` | `accept` (boolean) | Answer the opponent's open request. |
| `sync` | | Ask for a fresh `snapshot`. |
| `ping` | `id` (optional, number or short string) | Answered with `pong`. |
| `abort` | | End the game without a result. Only before both players have moved (see Abort). |
| `claimVictory` | | Win because the opponent has left (see Claim victory). |
| `rematchOffer` | | After the game: offer a rematch (an open offer from the opponent is accepted instead). |
| `rematchAnswer` | `accept` (boolean) | Answer the opponent's open rematch offer. |

Fields other than those listed make a message malformed. There is no draw offer (decided).

## Server to client

| Message | Fields | Sent to | When |
|---|---|---|---|
| `snapshot` | `config`, `timeControl`, `moves`, `clock`, `result`, `you`, `seats`, `names`, `away`, `spectators`, `takeback`, `rematch`, `next`, `listed`, `endedAt`, `claimAfterMs`, `serverTime` | one connection | after `join`, `sync`, or `OUT_OF_SYNC` |
| `move` | `ply`, `notation`, `clock`, `serverTime` | all | a move was accepted. `notation` is the engine's canonical form (with `#` for a King). |
| `result` | `result`, `clock`, `serverTime` | all | the game ended: by the engine after a move (`king`, `points`, `repetition`, sent right after that `move`), or by `timeout`, `resignation`, `left`, `abandoned`, `aborted` or `notStarted` |
| `takebackOffered` | `by` | all | a player asked for a take-back |
| `takebackDeclined` | `by` | all | the opponent said no |
| `takeback` | `by`, `ply`, `clock`, `serverTime` | all | accepted: the move list is cut to `ply` moves and the clocks are as given |
| `presence` | `seats`, `names`, `away`, `spectators`, `serverTime` | all | someone joined or left |
| `error` | `code`, `about` | one connection | a message was refused; `about` is the refused message's `type` (or `null` if unreadable) |
| `pong` | `id` (if sent), `serverTime` | one connection | answer to `ping` |
| `rematchOffered` | `by` | all | a player offered a rematch |
| `rematchDeclined` | `by` | all | the opponent declined the offer made `by` this colour |
| `rematchExpired` | `reason` (`time` or `left`) | all | the offer ran out after 5 minutes, or a player disconnected |
| `rematch` | `id` | all | the rematch game exists at `/g/<id>`; players move there, spectators get a link |

Field details:
- `config`: the engine config `{size, disks, mode, winPoints, drawOnThreefold, firstPlayer}`. `timeControl`: `{baseMs, incMs}` or `null` (untimed).
- `moves`: notation of every move so far. The client rebuilds the position by replaying them with the engine.
- `result`: `null` or the engine's result object: `{winner: 'r' | 'w' | null, reason, ...}`. Reasons: `king`, `points`,
  `repetition` (draw), `timeout`, `resignation`, `left` (the winner claimed victory after the opponent left),
  `abandoned` (both players left an untimed game; no winner), `aborted` (a player aborted before the second move) and
  `notStarted` (the server aborted a game that did not start in time). `aborted` and `notStarted` have no winner, do not
  count as a draw, and allow no rematch.
- `you`: `'r'`, `'w'` or `'spectator'`. Everything else in a snapshot is the same for every client.
- `seats`: `{r, w}`, each `'empty'` (nobody has taken it), `'connected'` or `'away'` (taken, no open connection). `spectators`: number of connected spectators.
- `names`: `{r, w}`, each player's name, or `null` when the seat has none yet (nobody has joined it, or a game saved
  before milestone 5 whose player has not come back yet). The page shows the colour ("Red", "White") instead of `null`.
- `takeback`: `null` or `{by}` while a request is open.
- `away`: `{r, w}`, for each seat the `serverTime` since which it has had no open connection, or `null` (connected, or
  nobody has taken it). With `claimAfterMs` (the 2-minute limit) the client shows the claim-victory countdown.
- `rematch`: `null` or `{by}` while a rematch offer is open. `next`: `null`, or the id of the rematch game once it exists.
- `listed` (milestone 6): `true` for a public game (created with `public: true`), so the waiting screen can say that the
  game is in the lobby.
- `endedAt` (milestone 7): the server time the game ended, or `null` while it runs (for the date of an exported game).

## Names (milestone 5)
- Guests only: no accounts. The browser keeps the player's name in its saved settings (`name`) and sends it in every
  `join`. The first time someone plays online, the browser makes a guest name, `Guest` and 4 random digits (`Guest4821`).
- The server decides, with `checkName` in `src/names.js` (the page uses the same function for its own message):
  after Unicode NFC, trimming and collapsing runs of spaces, a name is 2-20 visible characters (grapheme clusters) of
  letters of any script (with up to 3 combining marks each), digits, single spaces and `_ - .`; it contains a letter;
  it is not reserved (compared without case, accents, spaces and punctuation: `turrifex`, `admin`, `administrator`,
  `moderator`, `mod`, `support`, `staff`, `system`, `server`, `anonymous`, `guest`, `official`, `root`); and it does not
  contain a blocked word (the list exists but is empty for now). Control, zero-width and text-direction characters,
  emoji and invisible letters are refused.
- The name is set once per seat, when the seat's token joins the first time, and is then fixed for the game (stored with
  the seats). Later joins with the same token (reconnecting, another tab) do not change it. A rematch carries both names
  over (with the colours swapped). Two players may have the same name. Spectators have no names: theirs is ignored.
- A `join` with a refused name is not refused: the player takes the seat under a guest name made by the server, and gets
  `snapshot` (with that name), `presence`, then `{type: 'error', code, about: 'join'}` with one of the name codes
  (`NAME_TOO_SHORT`, `NAME_TOO_LONG`, `NAME_BAD_CHARACTERS`, `NAME_NEEDS_LETTER`, `NAME_RESERVED`, `NAME_NOT_ALLOWED`),
  so the page can say why. A missing `name` (an older page) gets a guest name without an error. `name` may be any JSON
  value in `join`; only the 512-character message limit applies to it.
- Names are sent only to the connections of that game (players and spectators) and stored only in that game's data.
  They are never logged. The page writes them into the document as text only (never as HTML).

## Lobby (milestone 6)
Strangers find each other in two ways: a list of open public games, and Play now (quick pairing). Guests only: no
accounts, no ratings. Implemented by `server/lobby.js` (`Lobby`, pure), `worker/lobby-host.js` and `LobbyDO` in
`worker/index.js` (one global Durable Object), `src/lobby-protocol.js` (shared definitions and the message check) and
`src/lobby-client.js` (the browser's socket). `test/room.test.js` checks that every lobby message type, error code
and preset below is mentioned in this section.

### Connection
- `/ws/lobby` is the lobby's WebSocket. The page opens it only while the "Play online" window is open, and closes it
  with the window. Keep-alive as for games: `{"type":"ping"}` is answered with `{"type":"pong"}` without waking the
  lobby. At most 5000 open lobby sockets; beyond that: `{type: 'error', code: 'LOBBY_FULL', about: null}`, close
  `4029`, reason `LOBBY_FULL`.
- The Worker turns the client's address into the same keyed hash the creation limit uses (an HMAC whose key never leaves
  `CreateLimiter`) and passes only that hash to the lobby. The lobby never sees, stores or logs an address.
- First message: `hello` with the browser's lobby token: 16-64 characters `A-Z a-z 0-9 _ -`, made once with
  `crypto.getRandomValues` and kept in localStorage under `turrifex.lobby`. It marks the browser's own games in the list
  and counts its open games. Like a seat token, it is a secret: sent only in `hello` and in the create request, never
  in an address, and no lobby message contains a token, an address hash or another player's game id (tested).
- Same message rules as games: JSON objects with a `type`, at most 512 characters, at most 20 messages in 5 seconds,
  unknown fields make a message malformed. Messages carry codes and data only.

### Client to lobby
| Message | Fields | Meaning |
|---|---|---|
| `hello` | `token` | First message. Answered with `list`. |
| `claim` | `seek`, `gameToken` | Join the listed game `seek`. `gameToken` is the new seat token the page will use in that game. |
| `cancel` | `seek` | Your own listed game: remove it from the list and abort the game (it has no opponent yet). |
| `queue` | `preset`, `gameToken`, `name` (optional) | Play now: wait for someone with the same preset. `gameToken`: the seat token for the game to come. |
| `unqueue` | | Leave the Play now queue. |
| `keepWaiting` | | After `waitLong`: wait on; asked again 2 minutes later. |
| `ping` | `id` (optional) | Answered with `pong`. |

### Lobby to client
| Message | Fields | Sent to | When |
|---|---|---|---|
| `list` | `games`, `mine`, `waiting`, `serverTime` | every connection that said hello | after `hello`, after a refused claim, and whenever the list or the waiting counts change |
| `claimed` | `seek`, `game` | the claimant | the claim won and the game holds the seat: open `/g/<game>` with `gameToken` |
| `queued` | `preset`, `serverTime` | one connection | you are in the Play now queue |
| `unqueued` | `reason` (`cancelled`, `replaced`, `failed`) | one connection | you left the queue: you asked (or claimed a game), the same browser queued in another tab, or the game could not be made |
| `waitLong` | `preset` | one connection | nobody else picked this preset in 2 minutes; the page offers "Keep waiting" or "Create a public game instead" |
| `paired` | `game`, `preset` | both players | your Play now game exists: open `/g/<game>` with your `gameToken` |
| `error` | `code`, `about` | one connection | a message was refused; `about` is its `type` |
| `pong` | `id` (if sent), `serverTime` | one connection | answer to `ping` |

Field details:
- `games`: at most 50 open public games, newest first, each `{seek, name, mode, winPoints, timeControl, color, at}`:
  `seek` the listing's own random id (not the game id, so the list cannot be used to watch games), `name` the creator's
  name, `mode` `basic` or `sixth` (Marathon, to `winPoints`), `timeControl` `{baseMs, incMs}` or `null` (untimed),
  `color` the creator's colour as chosen: `r`, `w` or `random`, `at` the server time it was listed. A game held for a
  claimant is not in anyone's list but its owner's. The connection's own games are always included, even beyond 50.
- `mine`: the `seek` ids of this browser's own games (shown with Cancel instead of Join).
- `waiting`: `{preset: count}` of players waiting in Play now (players being paired are not counted).
- Names in the list are text; the page puts them into the document with `textContent` only.

### Public games (seeks)
- A public game is an ordinary game (`/g/<id>`, `GameRoomDO`) plus a listing. It is listed when the create request
  succeeds, and leaves the list when the second player joins (through the lobby or by the link), when the game ends
  without one (aborted, or the 1-hour limit), when its creator cancels it, or when its creator has not been connected
  to the game for 60 seconds (from creation on: the creator's page opens the game right after creating it). The lobby
  also drops a listing 1 hour after it was made in any case.
- The game reports to the lobby: whenever `open` (second seat empty and no result) or `hostConnected` (the creator has
  an open connection) changes, the game's host calls the lobby with `{open, hostConnected}`.
- Limits: at most 1 open public game per browser (lobby token) and 3 per client address (its keyed hash);
  at most 500 in the whole lobby. A browser waiting in Play now cannot create one, and one with an open public game
  cannot queue. The hourly creation limit (20 per address) counts public games like any other.
- Joining is race-safe. The first `claim` that reaches the lobby marks the listing held at once, before anything else
  is handled, so every later claim gets `NOT_AVAILABLE` and a fresh `list`. The lobby then asks the game to hold its
  empty seat for the claimant's `gameToken` for 30 seconds: anyone else who opens the game in that time becomes a
  spectator. When the game agrees, the claimant gets `claimed` and the page opens the game. If the game says no (it
  filled up by its link meanwhile, or ended), the claimant gets `NOT_AVAILABLE`. If the claimant never arrives, the hold
  runs out after 30 seconds and the game is listed again; a later claim replaces the hold.
- `cancel` by anyone but the owner: `NOT_AVAILABLE`. A claimant who was on the way to a cancelled game gets
  `NOT_AVAILABLE` too.

### Play now (quick pairing)
- Eight presets: two modes times four time controls. Board 5 × 5, repetition draw on, red moves first.
  `classic-3+2`, `classic-10+0`, `classic-15+10`, `classic-unlimited` (Classic) and `marathon-3+2`, `marathon-10+0`,
  `marathon-15+10`, `marathon-unlimited` (Marathon to 6 points). `3+2` is 3 minutes plus 2 seconds a move.
- A player waits for exactly their preset. When a second browser queues the same preset, the lobby pairs it with the
  one that has waited longest, creates the game with both seats reserved for the two `gameToken`s and both names, and
  random colours, and sends both `paired`. The game is not listed. The game counts against both players' hourly
  creation limit; a player over it gets `TOO_MANY_GAMES` and leaves the queue, and the other waits on.
- One queue entry per browser: queueing in a second tab replaces the first (`unqueued` with `replaced`). Never paired
  with yourself. A claim takes you out of the queue.
- A queue entry lives exactly as long as its socket: closing the window or the page leaves the queue. After 2 minutes
  the lobby sends `waitLong` once; `keepWaiting` starts another 2 minutes. You stay in the queue either way.
- A refused name in `queue` becomes a guest name (no error). A missing name too.

### Lobby error codes
| Code | Meaning |
|---|---|
| `NOT_AVAILABLE` | `claim`: the game is gone, or someone else claimed it first (a fresh `list` follows); `cancel`: not your game |
| `OWN_GAME` | `claim`: that is your own game |
| `IN_QUEUE` | create request (409): you are waiting in Play now |
| `HAS_OPEN_GAME` | create request (409) or `queue`: you already have an open public game |
| `TOO_MANY_OPEN_GAMES` | create request (409): 3 open public games from your address already |
| `LOBBY_FULL` | create request (409): the lobby holds 500 open games; or no room for another lobby socket (close `4029`) |
| `PAIRING_FAILED` | Play now: the game could not be created; you have left the queue |

The lobby also uses these game codes: `MESSAGE_TOO_LONG`, `MALFORMED_MESSAGE` (also an unknown preset),
`UNKNOWN_TYPE`, `RATE_LIMITED`, `NOT_JOINED` (send `hello` first), `ALREADY_JOINED` (`hello` twice), `BAD_TOKEN`, and
`TOO_MANY_GAMES` (Play now, the hourly creation limit).

## Finished games and replays (milestone 7)
A finished game stays at its link `/g/<id>` as a read-only replay until it is deleted (365 days after it ended; 24 hours
for an aborted one, see Addresses). Still guests only. Implemented by `GameRoom.publicRecord()` in `server/room.js`,
`GameHost.record()` in `worker/game-host.js`, `worker/game-record-route.js` and, in the page, `src/game-record.js` and
`src/replay-session.js`.

- `GET /api/games/<id>` (also `HEAD`) answers, with `Cache-Control: no-store`:
  - `200 {status: 'finished', game: {config, timeControl, names, moves, result, endedAt}}` for a finished (or aborted)
    game. `config`, `timeControl`, `names`, `moves` and `result` as in `snapshot`; `endedAt` the server time it ended.
    That is all: no seat tokens, no seats or presence, no away times, no spectator count, no rematch or `next`.
  - `200 {status: 'live'}` for a game that has not ended, and nothing else about it. The page then connects to it.
  - `404 {error: 'NO_SUCH_GAME'}` for an id that was never created, a deleted game, or text that is not a game id.
  - `405 {error: 'METHOD_NOT_ALLOWED'}` for other methods.
  Reading changes nothing and stores nothing (not activity). The id is the only key: anyone who has the link can see
  the replay, nobody else can find it (games are never listed after they end; there is no list of finished games).
- The page replays the moves through the same engine and checks that they lead to `result` (a finished position for
  `king`, `points` and `repetition`; for `timeout`, `resignation`, `left`, `abandoned`, `aborted`, `notStarted` the
  last position ended off the board). No clock is shown and nothing can be played.
- A `join` to a finished game with a token that does not hold a seat gets `{type: 'error', code: 'GAME_FINISHED', about:
  'join'}` and the socket is closed with `4010`, reason `GAME_FINISHED`. Nobody takes an empty seat after the end, and a
  visitor never gets a `snapshot`, `presence` or anything else, so the replay never shows who is connected. The players
  still join as before (their snapshot has the presence they need for a rematch); the page shows them the same replay
  plus the rematch controls. Spectators who were connected when the game ended keep their connection as before.
- The exported text form of a game (players and visitors can copy or download it; local games too) is described in
  FORMAT.md. It holds only what the page shows: settings, names, result, date and moves.

## Reports, deletion and admin (milestone 9)
HTTP only (no socket messages). Bodies are JSON (`Content-Type: application/json`); answers are JSON with
`Cache-Control: no-store`. Implemented by `worker/moderation.js` (the rules), `server/reports.js`,
`server/admin-auth.js`, `worker/reports-host.js` (the `ReportsDO` object) and `worker/game-host.js`.

- `POST /api/games/<id>/report` with `{token, reason, text?}`: a player reports the game. `token` is the browser's seat
  token for that game; only a token holding one of the two seats may report (spectators may not), once per game per
  token. `reason` is one of `offensiveName`, `abuse`, `cheating`, `other`. `text` is optional, at most 500 characters
  (Unicode code points) after cleaning: control characters and text-direction controls are removed, line ends become
  `\n`, spaces at both ends are trimmed. The body may be at most 4096 bytes. Running and finished games can be reported.
  Answers: `200 {ok: true}`; `400 {error}` with `BAD_REQUEST`, `BAD_TOKEN`, `BAD_REASON` or `TEXT_TOO_LONG`;
  `403 {error: 'NOT_A_PLAYER'}`; `404 {error: 'NO_SUCH_GAME'}`; `409 {error: 'ALREADY_REPORTED'}`;
  `429 {error: 'TOO_MANY_REPORTS'}` (at most 10 reports an hour per client address, 300 an hour from everyone, and
  5000 kept in all). What is stored: the game id, the reason, the text, the time and a salted SHA-256 hash of
  (game id, token) for "once per game"; deleted 90 days later. Never the token, an address or a name. The address is
  used only as a keyed hash (made by `CreateLimiter`) for the per-client count, kept an hour.
- `POST /api/games/<id>/delete` with `{token}`: a player of a finished game deletes it for everyone (for example after
  a privacy request). The stored game is removed at once; open sockets get `NO_SUCH_GAME` and close `4004`; afterwards
  `GET /api/games/<id>` answers `404` and the link says the game no longer exists. Answers: `200 {ok: true}`;
  `400 {error}` with `BAD_REQUEST` or `BAD_TOKEN`; `403 {error: 'NOT_A_PLAYER'}`; `404 {error: 'NO_SUCH_GAME'}`;
  `409 {error: 'GAME_NOT_FINISHED'}` (a running game cannot be deleted; it can be resigned or aborted). Reports about the
  game are kept.
- Admin routes, each with the header `Authorization: Bearer <ADMIN_TOKEN>` (a Worker secret set in the Cloudflare
  dashboard, at least 24 characters; see ADMIN.md). Without a configured `ADMIN_TOKEN` every admin route, and the page
  `/admin`, answers `404` as if it did not exist. A wrong or missing token: `401 {error: 'UNAUTHORIZED'}`. After 5
  failures within 15 minutes from one client address, every attempt from it is refused for the rest of those 15 minutes
  with `429 {error: 'TOO_MANY_ATTEMPTS'}` and a `Retry-After` header, even with the right token. The token is compared
  in constant time and never logged.
  - `GET /api/admin/check`: `200 {ok: true}` (the admin page uses it to test the token).
  - `GET /api/admin/reports`: `200 {reports: [{id, gameId, reason, text, at, handled}]}`, newest first.
  - `POST /api/admin/reports/<rid>/handled` with `{handled: true | false}`: `200 {ok: true}`, or
    `404 {error: 'NO_SUCH_REPORT'}`.
  - `POST /api/admin/games/<id>/takedown`: deletes the game whatever its state (as a player's delete does, plus it is
    removed from the lobby list): `200 {ok: true, existed}`.
  - `POST /api/admin/puzzle-entries/remove` with `{kind: 'puzzle', puzzleId, entry}` or `{kind: 'leaderboard', entry}`
    (milestone 14): removes a reported name's record from that puzzle's list, or the entry from the leaderboard, and
    marks its name reports `removed` and handled: `200 {ok: true, existed}`; `400 {error: 'BAD_REQUEST'}`.
  - Name reports (milestone 14) appear in `GET /api/admin/reports` with `reason: 'puzzleName'`, `gameId: null` and
    `{kind, puzzleId, entry, name, removed}`.
  - Anything else under `/api/admin/`: `404 {error: 'NOT_FOUND'}`; a wrong method `405 {error: 'METHOD_NOT_ALLOWED'}`.

## Puzzle results and the leaderboard (milestone 14)
HTTP only, every route `POST` with a JSON body (`Content-Type: application/json`), answers JSON with
`Cache-Control: no-store`. Rules in `src/puzzle-results.js` (shared with the page) and `worker/puzzle-routes.js`; objects
`PuzzleDO` (one per puzzle id, `worker/puzzle-host.js`) and `LeaderboardDO` (one, `worker/leaderboard-host.js`). Bodies
at most 2048 bytes (16384 for `delete` and `visibility`). Not available in the offline single file.

`token` is the browser's **puzzle token** (16-64 characters of `A-Z a-z 0-9 _ -`; the page makes 24 with
`crypto.getRandomValues` and keeps it in the puzzle progress, `turrifex.puzzles.v1`). Every request first passes the
leaderboard's gate: the token becomes a keyed hash (HMAC-SHA-256, a random key that never leaves the object) and the
request is counted, at most 240 an hour per token hash and 1200 an hour per client address hash (the `CreateLimiter`'s
keyed hash, as for games and reports): else `429 {error: 'TOO_MANY_REQUESTS'}` with `Retry-After`. Only the hash goes
on to the puzzle objects; the token and the address are never stored.

- `POST /api/puzzles/<id>/open` `{token}`: the puzzle was opened (the time is kept at most 24 hours, to measure the time
  to the result). `200 {ok: true}`.
- `POST /api/puzzles/<id>/result` `{token, outcome, hints, attempts, moves, name, show}`: a finished puzzle. `outcome`
  `solved` or `gaveUp` (Show solution); `hints` 0-2 (the most hint steps used on this puzzle in this browser); `attempts`
  wrong moves; `moves` (at most 16, FORMAT.md notation) the moves from the puzzle position: for `solved` the player's
  moves and the defender's replies in order. The server replays them (`server/puzzle-check.js`): every player move
  must be accepted by the page's own check (`PuzzlePlay.check`), every reply must be the reply `PuzzlePlay.reply`
  gives, and the last move must finish the puzzle; for `gaveUp` the moves must be legal. Otherwise
  `422 {error: 'RESULT_INVALID'}` and nothing is stored. `name` is checked with `src/names.js`; a refused name is
  stored as none (counted, never shown). `show`: "Show my name in puzzle lists". Answer `200 {ok: true, stats}`.
  One record per token hash and puzzle, the best result kept (solved before gave up, then fewer hints, fewer wrong
  moves, less time). Points (below) only for the token's first result on the puzzle.
- `POST /api/puzzles/<id>/stats` `{token}`: `200 {stats}` for a browser that has a result on the puzzle, else
  `404 {error: 'NOT_FINISHED'}` (no spoilers). `stats` = `{solved, solvedOthers, gaveUp, cleanShare, names: [{entry,
  name}], more, me: {outcome, hints, attempts, ms}}`: `names` the up to 10 most recent solvers who show their name
  (never the asking browser, never players who gave up), `more` the other solvers not named, `cleanShare` the share
  solved without hints (0-1). `entry` is a random public id per record, used only for reports.
- `POST /api/puzzles/visibility` `{token, ids, show, name}`: the Settings switch, for the puzzles in `ids` (at most
  1000) and the leaderboard entry. `200 {ok: true}`.
- `POST /api/puzzles/delete` `{token, ids}`: deletes this token's records for those puzzles and its leaderboard entry
  with every award key. `200 {ok: true}`.
- `POST /api/puzzles/report` `{token, kind: 'puzzle', puzzleId, entry}` or `{token, kind: 'leaderboard', entry}`: a
  name report (reason `puzzleName`), stored by `ReportsDO` with the name as shown, once per entry per token (salted
  hash), the same limits as game reports. `200 {ok: true}`; `404 {error: 'NO_SUCH_ENTRY'}`; `409 ALREADY_REPORTED`;
  `429 TOO_MANY_REPORTS`.
- `POST /api/leaderboard` `{token?, period: 'week' | 'all'}`: `200 {period, weekStart, top: [{rank, entry, name, points,
  solved}], me: {rank, points, solved, shown, entry} | null}`. `top`: the best 50 who show their name, by points (equal
  points share a rank), then puzzles solved, then who got there first. `me`: the asking browser's own row, also outside
  the top 50 or with its name hidden (its rank as if it were listed). The week starts on Monday 00:00 UTC.

Points: Easy 1, Medium 2, Hard 3, Expert 5 (the band in the puzzle file at solve time), once per puzzle, for a solve with at most
the first hint. The puzzle object sends them to the leaderboard after storing the result; a failed send is retried by
its alarm (1, 2, 4 ... minutes, at most an hour apart). The leaderboard keeps `a:<hash>:<puzzle id>` for every award,
so a repeated send never counts twice, and it counts a solve for the week of its solve time.

Refusal codes: `BAD_REQUEST`, `BAD_TOKEN`, `NO_SUCH_PUZZLE`, `RESULT_INVALID`, `NOT_FINISHED`, `NO_SUCH_ENTRY`,
`ALREADY_REPORTED`, `TOO_MANY_REQUESTS`, `TOO_MANY_REPORTS` (`PUZZLE_RESULT_ERROR_CODES`); the page shows none of them
(a refused or unreachable request simply shows nothing).

## Daily puzzle (milestone 18)
HTTP only, JSON answers with `Cache-Control: no-store`. Rules in `src/daily.js`, `src/daily-results.js` and
`worker/daily-routes.js`; one `DailyDO` per UTC day (`worker/daily-host.js`). Not available in the offline single file
(it uses the device clock and the embedded schedule). A day is a `YYYY-MM-DD` string in UTC.

- `GET /api/daily`: `200 {day, number, id, now, msLeft, secondsLeft}`: today's UTC day, its daily number (Daily #1 is
  2026-12-21), the puzzle id (from `puzzles/daily.json`, else the fallback pick), the server's time in ms and the time
  until the next day. The page uses `now` to set its clock, so the device clock does not decide the day.

Every `POST` (JSON body, at most 2048 bytes; 8192 for `delete` and `visibility`) uses the same puzzle `token` and passes
the same gate as the milestone-14 puzzle requests (keyed token hash, 240 requests an hour per token hash and 1200 per
address hash, else `429 TOO_MANY_REQUESTS` with `Retry-After`). Only the hash reaches the day's object.

- `POST /api/daily/open` `{token, day}`: the daily puzzle was shown. Only the first open is kept (deleted 48 hours
  after the day). `200 {ok: true}`.
- `POST /api/daily/result` `{token, day, moves, firstTry, ms, name?, show}`: a solve. `moves` as for puzzle results
  (the player's moves and the replies); `firstTry` the browser's own claim (no wrong move, no second hint before the
  solve); `ms` the solving time measured by the page. Refused with `422 RESULT_INVALID` when the moves do not solve the
  day's puzzle (`puzzleResultValid`), `422 TOO_FAST` when `ms`, or the server's own time from open to result, is below
  the minimum (3 s plus 1.5 s per further player move, `dailyResultMinMs`), `409 ALREADY_SUBMITTED` for a second result
  of the same token hash and day. The time kept is at most the server's measurement plus 5 s (none without an open:
  counted, not ranked). `name` is checked with `src/names.js`. `200 {ok: true, stats}`.
- `POST /api/daily/stats` `{token?, day}`: `200 {stats}`, `stats` = `{day, solvers, firstTry, top: [{entry, name, ms,
  me?}], me: {firstTry, ms, rank} | null}`. `top`: the 10 fastest first-try solvers who show their name; `rank` the
  asker's place among the first-try solvers. The page asks only after finishing the puzzle (no spoilers).
- `POST /api/daily/visibility` `{token, days, show, name?}` and `POST /api/daily/delete` `{token, days}` (at most 400
  days): the Settings switch and "Delete my puzzle results". `200 {ok: true}`.
- `POST /api/daily/report` `{token, day, entry}`: a name report, as for puzzle names (kind `daily`). `200 {ok: true}`;
  `404 NO_SUCH_ENTRY`; `409 ALREADY_REPORTED`; `429 TOO_MANY_REPORTS`.

`open` and `result` accept the day itself and the previous day for 30 minutes after midnight UTC; `stats`, `delete`,
`visibility` and `report` any day from 2026-12-21 to today. Else `400 DAY_CLOSED`. Refusal codes: `BAD_REQUEST`,
`BAD_TOKEN`, `DAY_CLOSED`, `RESULT_INVALID`, `TOO_FAST`, `ALREADY_SUBMITTED`, `NO_SUCH_ENTRY`, `ALREADY_REPORTED`,
`TOO_MANY_REQUESTS`, `TOO_MANY_REPORTS` (`DAILY_RESULT_ERROR_CODES` lists the three new ones). The page
shows only `TOO_FAST` ("not counted on the server").

Pages: `GET /` and `GET /daily` are answered by the Worker with the page and its link-preview tags
(`worker/preview.js`); `/daily` opens the daily puzzle.

## Puzzle Rush leaderboard
One Durable Object (`RushDO`, `worker/rush-host.js`) for both modes: a finished run touches one mode only, but the limits, "Delete
my puzzle results" and the admin's list concern both, and the data is small. The rules are in PUZZLES.md, "Rush leaderboard". Three
routes, JSON over POST, same origin only; limits per address hash and hour (240 starts, 240 finishes; the token's own limit of the
puzzle routes applies too). `mode`: `time` (3 minutes) or `survival`.

- `POST /api/rush/start` `{mode}`: `200 {run, seed, config}`. `run`: 32 hex digits, single use; `seed`: a whole number below 2^32;
  `config` = `{mode, durationMs (null: no limit), countdownMs, strikes, warmups, sequence}`, `sequence` a fingerprint of the rules and
  puzzles: a page whose own differs plays a local run. The server keeps the mode, the seed and its own time.
- `POST /api/rush/finish` `{token, run, name?, answers}`: `answers` = `[[puzzle id, 'move move ...', ms, 1 | 0], ...]`, in order: the
  moves of both sides (FORMAT.md; the wrong move last), the time on the puzzle, solved or missed. At most 256 KB. `name`: the guest
  name, or null to be listed as hidden. `200 {ok, score, accuracy, week, all}`; `week`, `all` = `{rank, tied, score}`, the player's
  place by their best run, or null (a score of 0). The page's own score is never sent.
- `POST /api/rush/board` `{token?, mode, period: 'week' | 'all'}`: `200 {mode, period, now, weekEnd, top: [{rank, tied, name, score, me?}],
  me}`: every player of rank 20 or better (at most 100 rows), and the asker's own place, or null.

Refusals `{error}`: 400 `BAD_REQUEST`, `BAD_TOKEN`; 404 `NO_SUCH_RUN`; 409 `RUN_USED`; 429 `TOO_MANY_REQUESTS` (with Retry-After); 422 for a
run that fails the check: `RUN_EXPIRED`, `RUN_TOO_LONG`, `RUN_NOT_OVER`, `RUN_AFTER_END`, `WRONG_SEQUENCE`, `BAD_MOVES`, `NOT_SOLVED`,
`NOT_MISSED`, `TOO_FAST` (each explained in `RUSH_BOARD_ERROR_CODES`, src/rush-board.js). The page says only "Not ranked".

`/api/puzzles/delete` also deletes the token's Rush entries, and `/api/puzzles/visibility` with `show: false` takes the name off them.
Admin (the same sign-in as above): `POST /api/admin/rush/list` `{mode, period}` (period also a kept week's Monday, `2026-12-21`):
`200 {weeks, entries: [{player, rank, tied, name, score, at}]}`; `POST /api/admin/rush/remove` `{mode, period, player}`: `200 {ok, existed}`;
`POST /api/admin/rush/remove-player` `{player}`: `200 {ok, removed}`.

## Rules the server enforces
- A move is checked in this order: sender is a player (`NOT_A_PLAYER`), game not over (`GAME_OVER`), `ply` follows the
  server's move list (`OUT_OF_SYNC`, followed by a fresh `snapshot`), sender's turn (`NOT_YOUR_TURN`), then the engine
  (its codes, below). A refused move changes nothing.
- Clocks follow `src/clock.js` exactly, as in the hot-seat game: no clock runs until both players have made their first
  move, first moves are free, later moves deduct the time used and add the increment.
- Flagging: the server checks the clock whenever a message arrives, and the host calls `tick` when the running clock
  runs out (`GameRoom.deadline()` says when). A move arriving after the flag fell finds the game lost on time.
- Take-back: only while the game is running, one open request at a time, only by a player who has moved. It removes the
  requester's last move, and the opponent's reply too if there is one, so the requester is to move again. Both clocks go
  back to what they were before the removed moves, and counting resumes from the moment of acceptance (as in the hot-seat
  game). Any move cancels an open request; so does the end of the game.
- Rate limit: at most 20 messages per connection in any 5 seconds; more are dropped with `RATE_LIMITED`.
- Everything time-based (flag fall, the limits below, a rematch offer running out) is decided when any message arrives
  and when the host's alarm calls `tick` at `GameRoom.wakeAt()`. The limits are `TIMERS` in `src/protocol.js`.

## Abandoned games and games that never start (milestone 4)
- A game counts as started once both players have made a move (2 plies). A take-back can make it not started again.
- Abort: before that, either player can send `abort`; the game ends with `{winner: null, reason: 'aborted'}`. After it,
  `abort` is refused with `TOO_LATE_TO_ABORT`. A player alone in a game (waiting for the opponent) can abort it too.
- The server aborts by itself, with `{winner: null, reason: 'notStarted'}`, when the second seat is still empty 1 hour
  after the game was created, or when the player to move has not made their first move within 10 minutes (counted from
  when both seats were taken, from the first move for white, or from a take-back). This applies with or without clocks.
- Claim victory: in a started game, once a player's seat has had no open connection for 2 minutes (`away` says since
  when), the opponent may send `claimVictory` and wins with reason `left`. Refused with `GAME_NOT_STARTED`,
  `OPPONENT_CONNECTED` (also when the player came back) or `CLAIM_TOO_EARLY`. The server checks the times itself. This
  works in timed games too; the clock is still checked first, so a flag that fell earlier decides.
- Abandoned: if both seats of a started untimed game have had no connection for 30 minutes, the game ends with
  `{winner: null, reason: 'abandoned'}`. A timed game is left to its clock.
- A disconnection is noted when the last connection of a seat closes (a second tab of the same player keeps the seat
  connected). It is stored, but it is not activity for the 7-day expiry.

## Rematch (milestone 4)
- After a game has ended (not after `aborted` or `notStarted`: `GAME_ABORTED`), either player can send `rematchOffer`.
  Everyone gets `rematchOffered`. The opponent answers with `rematchAnswer`; if both send `rematchOffer`, that is an
  agreement. Refusals: `GAME_NOT_OVER`, `OPPONENT_AWAY` (the opponent is not connected), `REMATCH_PENDING` (you already
  offered, or the game is being created), `NO_REMATCH_PENDING`, `REMATCH_STARTED`.
- Declined: `rematchDeclined`. The offer also expires (`rematchExpired`) after 5 minutes (`time`) or as soon as either
  player disconnects (`left`).
- Accepted: the server creates a new game with the same settings and colours swapped (so the former white now moves
  first as red), both seats reserved for the two players' tokens, and sends `rematch` with the new id to everyone. The
  browser keeps the same token for the new game and moves players there; spectators get a link. If the game cannot be
  created, the players get `REMATCH_FAILED` and may offer again.
- Size limit: 512 characters per message (`MESSAGE_TOO_LONG`).

## Error codes

Protocol codes:

| Code | Meaning |
|---|---|
| `MESSAGE_TOO_LONG` | longer than 512 characters |
| `MALFORMED_MESSAGE` | not JSON, not an object, missing or unknown fields, wrong field types |
| `UNKNOWN_TYPE` | `type` is not a client message type |
| `RATE_LIMITED` | too many messages; this one was dropped |
| `NOT_JOINED` | send `join` first (also after the connection was replaced) |
| `ALREADY_JOINED` | `join` twice on one connection |
| `BAD_TOKEN` | the token is not 16-64 characters of `A-Z a-z 0-9 _ -` |
| `NOT_A_PLAYER` | spectators cannot move, resign or use take-backs |
| `NOT_YOUR_TURN` | |
| `WAITING_FOR_OPPONENT` | the second seat is still empty: no moves, take-backs or resignation yet |
| `OUT_OF_SYNC` | the move's `ply` does not fit; a fresh `snapshot` follows |
| `NOTHING_TO_TAKE_BACK` | the requester has not moved yet |
| `TAKEBACK_PENDING` | a request is already open |
| `NO_TAKEBACK_PENDING` | there is no request from the opponent to answer |
| `NO_SUCH_GAME` | sent by the host before closing with `4004`: the game was never created or has expired |
| `TOO_LATE_TO_ABORT` | both players have moved |
| `GAME_NOT_STARTED` | claim victory needs both players to have moved; abort instead |
| `OPPONENT_CONNECTED` | claim victory: the opponent is connected |
| `CLAIM_TOO_EARLY` | claim victory: the opponent has not been away for 2 minutes yet |
| `GAME_NOT_OVER` | a rematch only after the game |
| `GAME_ABORTED` | no rematch after an aborted game |
| `OPPONENT_AWAY` | a rematch cannot be offered to a disconnected opponent |
| `REMATCH_PENDING` | you already offered, or the rematch is being created |
| `NO_REMATCH_PENDING` | there is no rematch offer from the opponent to answer |
| `REMATCH_STARTED` | the rematch already exists (`next` in the snapshot) |
| `REMATCH_FAILED` | the server could not create the rematch game; offer again |
| `ROOM_FULL` | 50 spectators are already watching; sent before closing with `4029` |
| `GAME_FINISHED` | `join`: the game is over and this token did not play in it; sent before closing with `4010` (see Finished games and replays) |
| `NAME_TOO_SHORT` | `join`: the name has fewer than 2 visible characters (or is not text); you play under a guest name |
| `NAME_TOO_LONG` | `join`: more than 20 visible characters; guest name |
| `NAME_BAD_CHARACTERS` | `join`: a character other than letters, digits, single spaces and `_ - .`; guest name |
| `NAME_NEEDS_LETTER` | `join`: only digits or punctuation; guest name |
| `NAME_RESERVED` | `join`: a reserved name such as `admin`; guest name |
| `NAME_NOT_ALLOWED` | `join`: contains a blocked word (the list is empty for now); guest name |

Engine codes, passed through unchanged (from `IllegalMoveError` in `src/engine.js`):
`GAME_OVER`, `MALFORMED` (unreadable notation or unknown square), `SQUARE_OCCUPIED`, `NO_DISKS`, `EMPTY_SOURCE`,
`BAD_COUNT`, `UNREACHABLE`, `KO`.

## WebSocket close codes
| Code | Reason | Meaning | The browser |
|---|---|---|---|
| `4000` | `REPLACED` | the same token joined on a newer connection (another tab or window) | stops; offers "Reconnect" |
| `4004` | `NO_SUCH_GAME` | no such game | stops; says the game does not exist |
| `4029` | `ROOM_FULL` | no room for another connection | stops; says the game is full |
| `4010` | `GAME_FINISHED` | the game is over and you did not play in it | stops; shows the game as a replay (`GET /api/games/<id>`) |
| other | | network loss, server restart | reconnects by itself (0.5 s, 1 s, 2 s ... up to 15 s) |

## Planned later
- Accounts (after the lobby), then ratings and rated games; lag compensation for the clocks is not planned yet.
