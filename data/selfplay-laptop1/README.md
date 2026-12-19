# Laptop run 1 (data branch only, never merged into main)

`npm run bot:games` on the laptop with `--modes basic,sixth` (label laptop1): **1000 games**, seeds 1 to 1000,
480 Classic and 520 Marathon, played by commit 9cc1dfe (same bot, engine and game scripts as 3ad91d8). Kept apart from
the Classic-only runs (`../selfplay-cloud-*`, `../selfplay-laptop2/`), which share one set of settings.
All 1000 replay through the engine to their stored result. One Marathon game ended with no legal move:
id `20261219-002549-laptop1/733`, seed 721.
Note: seeds 1-600 were also used by the Classic-only run `games-puzzles-1` on main; with `--modes basic,sixth` the
same seed gives a different game, so these are not duplicates.
