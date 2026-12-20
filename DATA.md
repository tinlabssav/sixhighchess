# Stored bot games

Every game played by the bot experiment scripts (`bot:scan`, `bot:games`, `bot:selfplay`, `bot:ladder`) is stored, so
that no game is lost and later tools (the weight fit in CALIBRATION.md, the puzzle miner in PUZZLES.md) can use them.
Written and read by `scripts/game-store.mjs`; `test/game-store.test.js` replays a sample of the committed games.

## Files
- `data/selfplay/<run>.jsonl.gz`: one file per run. `<run>` is the start time (UTC) and a label, e.g.
  `20261217-150102-r1-height`.
- A file is a series of gzip members, each a batch of complete lines (50 by default), appended as the run goes on.
  A run that is stopped loses at most one unwritten batch; `zcat`, `gunzip` and Node's zlib read it as one stream.
- One JSON object per line, one game per line, UTF-8.

## Line format, version 1
| Field | Meaning |
|---|---|
| `v` | `1`: version of this line format. A reader refuses versions it does not know. |
| `id` | `<run>/<n>`: unique game id. |
| `date` | `YYYY-MM-DD` (UTC) when the game was played. |
| `engine` | git commit of the code that played it (`+dirty` when `src/` had uncommitted changes). |
| `mode` | `basic` (Classic) or `sixth` (Marathon, to 6 points). |
| `result` | `r` or `w` (that colour won), `draw` (repetition), `no-moves` (the side to move had no legal move: see BOT.md, a pending rules question; never counted as a draw), `limit` (stopped at 400 plies). |
| `reason` | `king`, `points`, `repetition`, `no-moves`, `limit`. |
| `plies` | number of moves, the opening included. |
| `red`, `white` | the players: `name` (weight-set name or candidate label), `weights` (hash, see below), and the search: `depth` (fixed depth) or `level` + `nodes` (positions per move on the virtual clock) or `level` + `timeMs` (real time, `bot:ladder` only); `noise` (root noise), `temperature` (softmax temperature, 0 = off). |
| `weights` | the full weight sets used in this game, by hash: `{hash: {height: [...], mobility: ..., ...}}`. The hash is the first 12 hex digits of SHA-256 over the set's JSON with sorted keys. |
| `seed` | the game's seed: the bot's move `k` uses seed `seed * 1000 + k`. |
| `opening` | `{plies, seed}`: the first `plies` moves were random (seeded with `seed`), the rest are the bots' own. |
| `stuck` | only for `no-moves`: `{position, turn}` (engine position string). |
| `experiment` | optional, script-specific, e.g. `{candidate, candidateRed}` for scans, `{pairing}` for `bot:games`. |
| `record` | the game as text in the format of FORMAT.md (header lines and the numbered move list). Names are `-`. A game that ended on the board has its result and reason; `no-moves` and `limit` games are `Unfinished` with reason `-`. |

The `record` alone is enough to replay the game in the page ("Load game") or through the engine. With the seed and
the player settings, a game can also be played again exactly (the bot is deterministic for a given seed).

## Checking
`verifyStoredGame(line)` reads the record back with the page's own importer, replays every move through the engine,
and checks that the final state gives the stored result (for `no-moves`: that the side to move has no legal move) and
that the weight hashes match the stored sets.

## Size
See CALIBRATION.md ("Stored games") for the sizes measured per 1000 games and what is committed.

## Large runs (not on main)
Large self-play runs are kept on the branch `data/selfplay-cloud-1` only, never merged into main (main stays small;
CALIBRATION.md, "Stored games"). On that branch: `data/selfplay-cloud-1/` (cloud, seeds 200001-230000),
`data/selfplay-cloud-2/` (cloud, seeds 500001-530000), `data/selfplay-laptop2/` (laptop, seeds 100001-130000), all
Classic with the default `bot:games` settings, and `data/selfplay-laptop1/` (1000 games, Classic and Marathon, seeds
1-1000; 285 of its Classic games repeat `games-puzzles-1` here). `data/selfplay-round7/` holds the match games of CALIBRATION.md round 7 (labels `r7-*`). Each folder has a README; the tools that wrote and
checked the cloud runs are in `tools/` there. Use a new seed range for every new run (each seed gives the same game).
