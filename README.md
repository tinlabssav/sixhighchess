# Puzzle audit (data only, never merged into main)

Results of `npm run puzzles:audit` (PUZZLES.md, "Audit"): `audit/audit.jsonl.gz`, one JSON line per puzzle and pass
(`main`: every current rule; `shared`: the page's solver, no King within 5; `deep`: information, a King within 7).
The run is resumable; to go on or repeat it:

    git worktree add ../audit-data data/puzzle-audit-1
    npm run puzzles:audit -- --out ../audit-data/audit --threads 4 --push
    npm run puzzles:audit -- --out ../audit-data/audit --report
