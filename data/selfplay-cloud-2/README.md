# Cloud self-play run 2 (data branch only, never merged into main)

Same as `../selfplay-cloud-1/` (Classic, the default `npm run bot:games` settings, commit 3ad91d8), seeds 500001 to
530000. Seed ranges of the runs: laptop2 100001-130000, cloud1 200001-230000, laptop3 300001-330000, cloud2
500001-530000 (400001-430000 left free: the tool retries a random opening that ended the game with seed + 100000).
Restart (continues after the last complete shard):

    node tools/cloud-shards.mjs --repo <path to a checkout of 3ad91d8> --out data/selfplay-cloud-2 \
      --seed 500001 --games 30000 --shard 1000 --threads 4 --label cloud2 --max-mb 300 \
      --expect-commit 3ad91d8ca95cecfb5579f6fb173b514913eface2 --push
