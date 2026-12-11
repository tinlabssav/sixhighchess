# Turrifex online protocol

Version 1 (milestones 2 and 3). Implemented by `server/room.js` (`GameRoom`, the server), `worker/game-host.js` and
`worker/index.js` (the Cloudflare host), `src/remote-session.js` (`RemoteSession`, the client) and `src/online.js` (the
browser's socket). Shared definitions and checks are in `src/protocol.js`. `test/room.test.js` checks that every
message type and error code below is mentioned here, so keep this file in sync with the code.

## Addresses (milestone 3)
- `POST /api/games` with `Content-Type: application/json` and body
  `{config: {mode, winPoints, size, drawOnThreefold}, timeControl: {baseMs, incMs} | null, color: 'r' | 'w' | 'random', token}`
  creates a game. Values must be ones the game page offers (the time lists in `src/clock.js`, 1-12 points, 4 or 5 squares).
  Red always moves first online, so `color` decides who starts; `random` is drawn on the server. The creator's `token`
  reserves their seat. Answer `201 {id}`; errors `400 / 413 / 415 {error: 'BAD_REQUEST'}`, `405`, `503 {error: 'TRY_AGAIN'}`.
- The game id is 12 characters from `abcdefghijkmnpqrstuvwxyz23456789` (60 random bits from `crypto.getRandomValues`).
- `GET /g/<id>` serves the normal game page; the page reads the id from the address and connects.
- `/ws/g/<id>` is the game's WebSocket. For a game that was never created or has been deleted, the server sends
  `{type: 'error', code: 'NO_SUCH_GAME', about: null}` and closes with code `4004`, reason `NO_SUCH_GAME`.
- Keep-alive: the exact text `{"type":"ping"}` is answered with `{"type":"pong"}` by Cloudflare without waking the game
  (so this pong has no `serverTime`). The browser sends it every 20 s and reconnects after 45 s of silence.
- A game is deleted 7 days after its last activity (join, move, resignation, take-back message, flag fall).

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
- Nothing can be played until both seats are taken: `move` and `resign` are refused with `WAITING_FOR_OPPONENT`.
- Reconnecting: a `join` with a token that already has a connection replaces it. The old connection is closed by
  the server with WebSocket close code `4000`, reason `REPLACED`, and the new one gets a fresh `snapshot`.

## Client to server

| Message | Fields | Meaning |
|---|---|---|
| `join` | `token` | First message on every connection. Answered with `snapshot`, then `presence` to everyone. |
| `move` | `notation`, `ply` | Play a move. `notation` as in the engine (`+c3`, `b2-b5`, `2b2-b5`), `ply` = number of moves after it (moves seen + 1). |
| `resign` | | The sender's colour gives up. |
| `takebackRequest` | | Ask the opponent to take back the sender's last move (see Take-back). |
| `takebackAnswer` | `accept` (boolean) | Answer the opponent's open request. |
| `sync` | | Ask for a fresh `snapshot`. |
| `ping` | `id` (optional, number or short string) | Answered with `pong`. |

Fields other than those listed make a message malformed. There is no draw offer (decided), and rematch comes later.

## Server to client

| Message | Fields | Sent to | When |
|---|---|---|---|
| `snapshot` | `config`, `timeControl`, `moves`, `clock`, `result`, `you`, `seats`, `spectators`, `takeback`, `serverTime` | one connection | after `join`, `sync`, or `OUT_OF_SYNC` |
| `move` | `ply`, `notation`, `clock`, `serverTime` | all | a move was accepted. `notation` is the engine's canonical form (with `#` for a King). |
| `result` | `result`, `clock`, `serverTime` | all | the game ended: by the engine after a move (`king`, `points`, `repetition`, sent right after that `move`), or by `timeout` or `resignation` |
| `takebackOffered` | `by` | all | a player asked for a take-back |
| `takebackDeclined` | `by` | all | the opponent said no |
| `takeback` | `by`, `ply`, `clock`, `serverTime` | all | accepted: the move list is cut to `ply` moves and the clocks are as given |
| `presence` | `seats`, `spectators` | all | someone joined or left |
| `error` | `code`, `about` | one connection | a message was refused; `about` is the refused message's `type` (or `null` if unreadable) |
| `pong` | `id` (if sent), `serverTime` | one connection | answer to `ping` |

Field details:
- `config`: the engine config `{size, disks, mode, winPoints, drawOnThreefold, firstPlayer}`. `timeControl`: `{baseMs, incMs}` or `null` (untimed).
- `moves`: notation of every move so far. The client rebuilds the position by replaying them with the engine.
- `result`: `null` or the engine's result object: `{winner: 'r' | 'w' | null, reason: 'king' | 'points' | 'repetition' | 'timeout' | 'resignation', ...}`.
- `you`: `'r'`, `'w'` or `'spectator'`. Everything else in a snapshot is the same for every client.
- `seats`: `{r, w}`, each `'empty'` (nobody has taken it), `'connected'` or `'away'` (taken, no open connection). `spectators`: number of connected spectators.
- `takeback`: `null` or `{by}` while a request is open.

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

Engine codes, passed through unchanged (from `IllegalMoveError` in `src/engine.js`):
`GAME_OVER`, `MALFORMED` (unreadable notation or unknown square), `SQUARE_OCCUPIED`, `NO_DISKS`, `EMPTY_SOURCE`,
`BAD_COUNT`, `UNREACHABLE`, `KO`.

## WebSocket close codes
| Code | Reason | Meaning | The browser |
|---|---|---|---|
| `4000` | `REPLACED` | the same token joined on a newer connection (another tab or window) | stops; offers "Reconnect" |
| `4004` | `NO_SUCH_GAME` | no such game | stops; says the game does not exist |
| other | | network loss, server restart | reconnects by itself (0.5 s, 1 s, 2 s ... up to 15 s) |

## Planned later
- Milestone 4: abandonment timeout (a player who never makes a first move, or stays away), rematch, limits on creating games.
