# Defend chains: study output (data branch only, never merged into main)

Results of the study "chains of forced defensive moves" (docs/puzzles/defend-chains.md on main says what they mean).
- `puzzles.jsonl.gz`: study 1, one line per shipped Defend puzzle (`npm run puzzles:chains`).
- `sample/<folder>/<shard>.mined.jsonl.gz`: study 2, one line per Defend position of the sampled self-play games, and one
  `{"game", "stats", "ms"}` line per game (`npm run puzzles:chains:sample`).
- `candidates-top50.json`: the 50 longest chains of the sample, one per game, with all moves from the start of the game; each
  confirmed by the reference solver and by the official rules B and C. `checks.json`: the cached results of these checks.
- `summary.json`: every number of the tables (`npm run puzzles:chains:report`).

Version 2 of the rules (CHAIN_RULES.version). The first commits of `sample/` and `puzzles.jsonl.gz` used the strict blunder
limit for all lengths by mistake; do not use them. The `ms` times are from that first run.
