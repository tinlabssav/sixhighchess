# Architecture

## Today (hot-seat, single file)
- `src/engine.js`: pure rules engine. State and moves are plain JSON; `applyMove` returns a new state; `finish` ends a game from outside (timeout, resignation).
- `src/clock.js`: chess clocks, time is always passed in. First moves are free, clocks start after both players moved, base 0 starts with the increment.
- `src/session.js`: `LocalSession` wraps engine and clock, history navigation, take-back, resign, tick. This is the interface the UI uses.
- `src/i18n.js`: six languages, tests check all keys and placeholders. The product name is the key `app.name` ("Turrifex").
- `src/storage.js`: saved settings under `turrifex.settings.v1`. Settings saved before the rename (`sixmaking.settings.v1`) are read once, copied to the new key and the old key is removed.
- `src/ui.js`, `src/style.css`, `src/index.template.html`: the browser UI. `build.mjs` inlines everything into `dist/index.html`.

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
  running clock's flag fall or the expiry 7 days after the last activity, whichever is first.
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
- `scripts/e2e-online.cjs` (`npm run test:e2e`): browser test against `npm run dev` with three browser contexts.

## Later (milestone 4 onward)
- Abandonment: a player who never moves or stays away; today the game simply waits (and is deleted after 7 days).
- Rematch, limits on creating games, network-delay compensation for the clock display.
