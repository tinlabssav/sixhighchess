# Expert chains: mining output (data branch only, never merged into main)

Chains of 3 or more forced saving moves found in the stored self-play games, the raw material of the puzzle band "Expert"
(PUZZLES.md on main, "Expert puzzles"). Written by `npm run puzzles:expert:mine`; the same command goes on where it stopped.
- `expert/<folder>/<shard>.mined.jsonl.gz`: one line per chain, one `{"game", "stats", "ms"}` line per game.
- `expert/runs.jsonl`: one line per run (start, seconds, games, threads).
