# Puzzle mining output, round "mine2" (data branch only, never merged into main)

Classic puzzle candidates mined from the four large self-play runs on the data branch `data/selfplay-cloud-1`
(folders `selfplay-cloud-1`, `selfplay-cloud-2`, `selfplay-laptop2`, `selfplay-laptop3`; about 120,000 games, the same
shards as CALIBRATION.md round 7). See PUZZLES.md on main for what a candidate is and how the shipped set is built.

- `mine2/<folder>/<shard>.mined.jsonl.gz`: pass A, the last 8 positions of every game. Per source shard, a series of
  gzip members appended as the run goes on. Each member holds candidate lines (the format of `npm run puzzles:mine`)
  followed by one `{"game": id, "stats": {...}}` line per game looked at. A game counts as done only once its line is there.
- `mine2-deep/...`: pass B, the same for positions 9 to 16 before the end (`--window 16 --skip 8`), on as many games
  as time allows (most defend puzzles come from there; the last 8 positions give most win puzzles).
- Written by `scripts/puzzles-mine-shards.mjs` (commit 659c509 on the puzzle branch, later main) with `--nodes 100000`
  (100,000 positions per proof question, 200,000 for the check with history; a unique last step required).
  A first try with window 16 on 291 games (1.1 games per second on 3 threads) was dropped: positions 9-16 took most of
  the time, hence the two passes.

Restart (it continues where it stopped; a cut-off last batch is mined again):

    git fetch origin data/selfplay-cloud-1 && mkdir -p /tmp/sp && git archive FETCH_HEAD data/selfplay-cloud-1 \
      data/selfplay-cloud-2 data/selfplay-laptop2 data/selfplay-laptop3 | tar -x -C /tmp/sp
    node scripts/puzzles-mine-shards.mjs --dirs /tmp/sp/data/selfplay-cloud-1,/tmp/sp/data/selfplay-cloud-2,/tmp/sp/data/selfplay-laptop2,/tmp/sp/data/selfplay-laptop3 \
      --out <checkout of this branch>/mine2 --window 8 --nodes 100000 --threads 3 --push
    (pass B: the same with --out .../mine2-deep --window 16 --skip 8)

Funnel so far: `node scripts/puzzles-mine-shards.mjs --out <checkout of this branch>/mine2 --report`.

## Status (2026-12-20)
- Pass A: complete, 120,000 games (960,000 positions), 65,108 candidates (61,256 win, 3,852 defend).
- Pass B: stopped after 13,490 games (107,919 positions), 3,115 candidates (412 win, 2,703 defend); it can be continued
  with the command above. The container restarted once during the run; both passes went on from their files
  (pass A at 78,209 games), losing at most a minute.
