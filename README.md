# Defend chains: study output (data branch only, never merged into main)

Results of the study "chains of forced defensive moves" (docs/puzzles/defend-chains.md on main says what they mean).
- `puzzles.jsonl.gz`: study 1, one line per shipped Defend puzzle (`npm run puzzles:chains`).
- `sample/<folder>/<shard>.mined.jsonl.gz`: study 2, one line per Defend position of the sampled self-play games, and one
  `{"game", "stats", "ms"}` line per game (`npm run puzzles:chains:sample`).
