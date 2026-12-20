# Calibration round 7: match games (data branch only, never merged into main)

The games of CALIBRATION.md, "Round 7" (pull request "Classic: learning curve, weight recalibration, analysis curve
refit"): candidate `fit7` (mobility 4, near 12, reserve -1, threat1 33, threat2 45; heights unchanged) and, once,
`fitstrong` (mobility 3, near 14, reserve -7, threat1 38, threat2 53) against the Classic defaults (`1591485fef07`),
written by `npm run bot:scan` (DATA.md line format, version 1), commit of main at the time (bot and engine unchanged).

| File | Setting | Games |
|---|---|---|
| `*-r7-medium-fit` | fixed depth 4, noise 15 (Medium), seeds from 110001 | 124 (stopped early) |
| `*-r7-hard-d5-fit` | fixed depth 5, noise 4 (Hard), seeds from 120001 | 400 |
| `*-r7-d4-noise0-fit` | fixed depth 4, noise 0, seeds from 130001 | 84 (stopped early) |
| `*-r7-easy-fit` | Easy's settings, seeds from 140001 | 124 (stopped early) |
| `*-r7-beginner-fit` | Beginner's settings, seeds from 150001 | 400 |
| `*-r7-hard120k-fit` | Hard's settings, 120,000 positions per move, seeds from 160001 | 400 |
| `*-r7-medium-fitstrong` | fixed depth 4, noise 15, seeds from 170001 | 84 (stopped early) |

1,616 games; all replay through the engine to their stored result (`verifyStoredGame`). No game with no legal move.
The player line says `noise: 0` for the Easy, Beginner and Hard* games: the store writes 0 when the level's own noise
is used (50, 160, 4), which it was.
