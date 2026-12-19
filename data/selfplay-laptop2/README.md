# Laptop run 2 (data branch only, never merged into main)

`npm run bot:games -- --games 30000 --seed 100001 --label laptop2` on the laptop: Classic, the same settings as the
cloud run in `../selfplay-cloud-1/`, seeds 100001 to 130000 (the cloud run uses 200001 to 230000, so no seed is shared).
One file, `<date>-laptop2.jsonl.gz`, written by the normal tool (DATA.md line format, version 1).

Checked (2026-12-19): 30,000 games, seeds 100001-130000 with no gaps or duplicates, all Classic, commit 9cc1dfe (same
bot, engine and game scripts as 3ad91d8), weights 1591485fef07 (as the cloud runs). All 30,000 replay through the
engine to their stored result. Results: Red 16,075, White 13,897, draws 28, no legal move 0, limit 0; 35.0 plies on
average. 20 seeds (117001-117020) played again in the cloud with commit 3ad91d8 gave the identical games.
SHA-256 of the file: e32448d06e2b047419f257a564dda0bb7465c8f1dd1e5f0e56c7d6cf44886bfa
