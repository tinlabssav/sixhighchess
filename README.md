# Puzzle mining output, round "mine2" (data branch only, never merged into main)

Classic puzzle candidates mined from the four large self-play runs on the data branch `data/selfplay-cloud-1`
(folders `selfplay-cloud-1`, `selfplay-cloud-2`, `selfplay-laptop2`, `selfplay-laptop3`; about 120,000 games, the same
shards as CALIBRATION.md round 7). See PUZZLES.md on main for what a candidate is and how the shipped set is built.

- `mine2/<folder>/<shard>.mined.jsonl.gz`: per source shard, a series of gzip members appended as the run goes on. Each
  member holds candidate lines (the format of `npm run puzzles:mine`) followed by one `{"game": id, "stats": {...}}`
  line per game looked at. A game counts as done only once its line is there.
- Written by `scripts/puzzles-mine-shards.mjs` (commit 98d5f8f on the puzzle branch, later main), with
  `--window 16 --nodes 100000` (the last 16 positions of each game; 100,000 positions per proof question, 200,000 for the
  check with history; a unique last step required).

Restart (it continues where it stopped; a cut-off last batch is mined again):

    git fetch origin data/selfplay-cloud-1 && mkdir -p /tmp/sp && git archive FETCH_HEAD data/selfplay-cloud-1 \
      data/selfplay-cloud-2 data/selfplay-laptop2 data/selfplay-laptop3 | tar -x -C /tmp/sp
    node scripts/puzzles-mine-shards.mjs --dirs /tmp/sp/data/selfplay-cloud-1,/tmp/sp/data/selfplay-cloud-2,/tmp/sp/data/selfplay-laptop2,/tmp/sp/data/selfplay-laptop3 \
      --out <checkout of this branch>/mine2 --window 16 --nodes 100000 --threads 3 --push

Funnel so far: `node scripts/puzzles-mine-shards.mjs --out <checkout of this branch>/mine2 --report`.
