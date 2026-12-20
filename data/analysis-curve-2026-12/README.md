# Analysis estimate refit and review thresholds (data branch only, never merged into main)

ANALYSIS.md, "Calibration" and "Game review thresholds (suggestions)".

- `scores-depth5-heldout4000.jsonl.gz`: `node scripts/analysis-review-data.mjs --games 4000 --depth 5 --proof-n 3
  --proof-nodes 200000` on the four current runs (selfplay-cloud-1, selfplay-cloud-2, selfplay-laptop2,
  selfplay-laptop3): the first 4,000 held-out games (seed divisible by 5) in SHA-256-of-seed order, every position after
  the random opening with its estimate score, whether the search sees a King, a proof result (W<n>, L<n>, -, ?) and the
  disks in hand. Line format: see the top of the script.
- `scores-depth6-heldout231.jsonl.gz`: the same at depth 6 without proofs, the first 231 of those games (the run was cut
  short by a machine restart).
- `curve-equal-strength.json`: `node scripts/analysis-curve-fit.mjs --pairings strong,noisy --boot 200
  --extra '40/30/20;35/25/15'` (the numbers in ANALYSIS.md); `curve-all-pairings.json`: all pairings, review with k 0.0091.
