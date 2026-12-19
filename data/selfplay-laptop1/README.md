# Laptop run 1 (data branch only, never merged into main)

`npm run bot:games` on the laptop with `--modes basic,sixth` (label laptop1): **1000 games**, seeds 1 to 1000,
480 Classic and 520 Marathon, played by commit 9cc1dfe (same bot, engine and game scripts as 3ad91d8). Kept apart from
the Classic-only runs (`../selfplay-cloud-*`, `../selfplay-laptop2/`), which share one set of settings.
All 1000 replay through the engine to their stored result. One Marathon game ended with no legal move:
id `20261219-002549-laptop1/733`, seed 721.
**Duplicates:** seeds 1-600 were also used by the Classic-only run `games-puzzles-1` on main
(`data/selfplay/20261217-184927-games-puzzles-1.jsonl.gz`). The mode choice uses the same random draw either way, so
a Classic game here with a seed of 600 or less is the same game as on main: **285 games are identical** (only the
date differs). Count them once when combining. The other 195 Classic games here (seeds 601-1000) and all Marathon games are new.
