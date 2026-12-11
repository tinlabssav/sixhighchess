# Architecture

## Today (hot-seat, single file)
- `src/engine.js`: pure rules engine. State and moves are plain JSON; `applyMove` returns a new state; `finish` ends a game from outside (timeout, resignation).
- `src/clock.js`: chess clocks, time is always passed in. First moves are free, clocks start after both players moved, base 0 starts with the increment.
- `src/session.js`: `LocalSession` wraps engine and clock, history navigation, take-back, resign, tick. This is the interface the UI uses.
- `src/i18n.js`: six languages, tests check all keys and placeholders.
- `src/ui.js`, `src/style.css`, `src/index.template.html`: the browser UI. `build.mjs` inlines everything into `dist/index.html`.

## Online (planned)
- The server holds one room per game: config, move list, clock, result, which token plays which colour. It replays moves through the same engine; clients never send state.
- `RemoteSession` implements the same interface as `LocalSession`, so the UI barely changes. Online, local undo is replaced by a take-back request the opponent accepts.
- Room logic is a plain class (`GameRoom`) that receives messages, a send callback and a timer interface. Adapters: Cloudflare Durable Object first, Node optional.
- A snapshot is `config + moves + clock + result`, which the client replays with the engine.
- Clock: the server is the only judge of flagging. Clients display from server times and an estimated offset.
