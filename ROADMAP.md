# Roadmap

Decisions taken: product name Turrifex (credit line "based on Six MaKING by József Dorsonczky"); Cloudflare Workers + Durable Objects (room logic kept host-agnostic); guest play first, accounts after the lobby;
no chat at launch; server is authoritative for rules and clocks.

| # | Milestone | Done when | Status |
|---|-----------|-----------|--------|
| 0 | Repo and process: docs, CI running `npm test` on every push | Tests run automatically | Done |
| 1 | Hello world deployed: static page plus WebSocket echo | A public URL works | Done |
| 2 | Protocol and room core: authoritative engine and clock on the server, tested with simulated clients | Passing tests without a browser | Done |
| 3 | Playable by link: create game, share `/g/<id>`, second visitor gets the other colour, others spectate | Two people play a timed game | Built; confirm on the live site |
| 4 | Robustness: reconnect, abandonment timeout, take-back by consent, rematch, validation, rate limits | Network loss mid-game recovers | |
| 5 | Identity: guest id and display name, accounts later (OAuth) | History tied to a player | |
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

Open before public launch: rights to the name Six MaKING; Abolition font licence; privacy policy.
