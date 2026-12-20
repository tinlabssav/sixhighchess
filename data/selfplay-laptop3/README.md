# Laptop run 3 (data branch only, never merged into main)

`npm run bot:games -- --games 30000 --seed 300001` on the laptop: Classic, the same settings as laptop2 and the cloud
runs, seeds 300001 to 330000. One file, `<date>-<label>.jsonl.gz`, written by the normal tool (DATA.md line format, version 1).

Checked (2026-12-20): 30,000 games, seeds 300001-330000 with no gaps or duplicates, all Classic, commit 9cc1dfe (same
bot, engine and game scripts as 3ad91d8), weights 1591485fef07 (as the other runs). All 30,000 replay through the
engine to their stored result. Results: Red 16,066, White 13,903, draws 31, no legal move 0, limit 0; 35.0 plies on
average. 20 seeds (321001-321020) played again in the cloud with commit 3ad91d8 gave the identical games.
SHA-256 of the file: b05f5e798afde6fe57b175849d64a7bd49f915967c69f367ed639d2a15d1450f
