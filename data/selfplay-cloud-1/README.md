# Cloud self-play run 1 (data branch only, never merged into main)

Classic games with exactly the settings of `npm run bot:games` (defaults: mix strong:3,noisy:5,mixed:2, modes basic,
depth-strong 5), seeds 200001 to 230000, played by commit 3ad91d8 (bot code unchanged). The laptop run
(`--seed 100001 --label laptop2`) uses seeds 100001 to 130000, so the two sets never share a seed.

- `cloud1-s<first>-<last>.jsonl.gz`: one shard per 1000 seeds, line format of DATA.md (version 1), lines sorted by seed,
  id `<shard>/<seed - first>`.
- `<shard>.meta.json`: commit, command, seed range, settings, dates, statistics and SHA-256 of the shard.
- `MANIFEST.json`: all complete shards and totals. `no-moves.jsonl`: games that stopped with no legal move (if any).
- Written by `tools/cloud-shards.mjs` (a resumable wrapper that uses bot-games.mjs's own workers and GameStore).
  Restart (continues after the last complete shard):

      node tools/cloud-shards.mjs --repo <path to a checkout of 3ad91d8> --out data/selfplay-cloud-1 \
        --seed 200001 --games 30000 --shard 1000 --threads 4 --label cloud1 --max-mb 300 \
        --expect-commit 3ad91d8ca95cecfb5579f6fb173b514913eface2 --push
