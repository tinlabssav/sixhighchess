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
| 6 | Lobby and matchmaking: open games list, quick pairing by time control, ratings (Glicko-2) | Strangers find each other | |
| 7 | Persistence and replay: stored finished games with links | Permanent game pages | |
| 8 | Launch prep: domain, privacy policy (EU), report button, monitoring, spend alerts, mobile UI, name and font rights | Safe to announce | |
| 9 | Later: AI opponent, tournaments, puzzles | | |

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
- Known gaps: no profanity list yet (`BLOCKED_WORDS` is empty, to be decided); no Report button (milestone 8); look-alike
  letters from other scripts (a Cyrillic "а" in "аdmin") are not caught; the zero-width non-joiner some Persian and
  Indic names use is refused; a name is not unique, and nothing stops someone choosing another player's name.

Open before public launch: rights to the name Six MaKING; Abolition font licence; privacy policy.
