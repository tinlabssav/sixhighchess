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

## Online (planned)
- The server holds one room per game: config, move list, clock, result, which token plays which colour. It replays moves through the same engine; clients never send state.
- `RemoteSession` implements the same interface as `LocalSession`, so the UI barely changes. Online, local undo is replaced by a take-back request the opponent accepts.
- Room logic is a plain class (`GameRoom`) that receives messages, a send callback and a timer interface. Adapters: Cloudflare Durable Object first, Node optional.
- A snapshot is `config + moves + clock + result`, which the client replays with the engine.
- Clock: the server is the only judge of flagging. Clients display from server times and an estimated offset.
