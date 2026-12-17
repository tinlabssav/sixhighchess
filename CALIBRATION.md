# Calibrating the Classic evaluation weights: running log

Task (Bálint, December 2026): calibrate the Classic-mode weights of the evaluation (`src/bot.js`), store every bot
game. Marathon weights are not touched. This file is the running log: what was guessed, measured and decided, round by
round. The method and tools are in BOT.md; the stored games in DATA.md.

## Result in short
- **No default weight changed.** No candidate is clearly better than the current defaults at the confirmation depths:
  the gains found at depth 4 (and at Medium, which searches at most 4 plies) vanish at depth 3, depth 5 and Hard*.
- **Where the eight weights stand** (heights as the unit):

| Weight | Default (unchanged) | What the scans found |
|---|---|---|
| `height` | 0, 4, 10, 18, 26, 34 | the unit (a common factor changes nothing, except through the root noise: see below) |
| `mobility` | 3 | 6 clearly worse; 1.5 level; the joint fit wants 0.3 |
| `near` | 22 | **depth 4: 33 to 200 all clearly better (+30 to +140 Elo; the largest numbers come from early stops, which overstate); Medium: +108 Elo; depth 3, depth 5, Hard\*: level** |
| `reserve` | −2 | 0 level (as in BOT.md) |
| `reserveLow`, `reserveLowAt` | 0, 0 (off) | 5 below 6: level; the fit gains less than 0.001 log-loss. Stays off |
| `threat1` | 160 | flat from 0 to 400 |
| `threat2` | 450 | flat above 300; 150 clearly worse |

- **Two findings that matter more than any single weight:**
  1. *The root noise is in absolute units.* Multiplying every weight by 3 (same evaluation, relatively less noise)
     wins by +117 Elo at depth 4 with Medium's noise. So the earlier "height ×3 is better" was mostly "less
     randomness", and any weight set with a wider spread looks better at Medium. Scans were therefore run at noise 0.
  2. *The best weights depend on the search depth*: near 66 is a large gain at depth 4 and nothing at depths 3, 5 and
     Hard\*. The threat terms are read at the leaves from the side to move, which alternates with the depth.
- **Joint fit (step c):** the logistic fit (mobility 0.3, near 7, reserve −1.4, threat1 26, threat2 34) beat near 66
  at depth 4 (+40 Elo) but loses clearly at real Medium (−108 Elo, the noise again) and is level at depths 3, 5 and
  Hard\*. A good predictor of the result is not automatically a good guide for the search.
- **Games stored:** see "Stored games" at the end.

## Which weights
The Classic evaluation has eight weights (the first rows of the table in BOT.md): `height` (the tower values, one
weight: its scale), `mobility`, `near`, `reserve`, `reserveLow` with `reserveLowAt` (scarcity term, off), `threat1`,
`threat2`. The height values are the unit: a common factor on all weights changes nothing, so `height` stays
`0, 4, 10, 18, 26, 34` and the others are tuned against it. (The earlier result "height ×3 is better" is, in these
units, "all the other weights ÷ 3 is better".)

Classic and Marathon now have separate sets (`CLASSIC_WEIGHTS`, `MARATHON_WEIGHTS`); the shared set from before is kept
as `WEIGHT_SETS['shared-2026-12']` (= `EVAL_WEIGHTS`).

## How a match is played
- `npm run bot:scan -- --modes basic --depth 4 --stop ...`: candidate against a baseline, **fixed depth 4** for both
  sides (no clock at all: identical on any machine), Medium's root noise (15) so that games differ, 4 random opening
  plies, every opening played twice with colours swapped. Score = the candidate's share of points; 95 % error bar from
  the pair averages.
- Depth 4 because it is what Medium plays (Medium nearly always finishes depth 4) and because a game takes about 2 s,
  so about 7000 games an hour fit on this machine's 4 CPUs. The final candidate is confirmed at depth 5 and 6 and with
  the real Medium and Hard budgets (virtual clock: 500,000 and 1,400,000 positions per move).
- **Early stop**: at most 400 games (200 pairs) per value; from 40 pairs on, after every 20 pairs, a value stops when
  its score is more than 2.58 standard errors from 50 % (stricter than 1.96 because the result is looked at up to 9
  times; that keeps the overall false-alarm rate near 5 %). The table shows the usual 95 % error bar.
- **No legal move**: such a game is not a draw; its pair is left out of the score and the game is counted below.
- Every game is stored (`data/selfplay/`, DATA.md).

## Rounds

### Round 1: threat1
**Guess.** The worst-chosen weight is `threat1` (160, the penalty when the opponent has one King move ready). Reasons:
- BOT.md found height ×3 about +110 Elo better at Medium. In height units that is "every other weight ÷ 3". But
  `mobility` ÷ 3 (= 1) was not better, `near` smaller was clearly worse, and `reserve` was already scanned flat. What
  is left to carry the gain are the two threat terms.
- Of the two, `threat1` is the one that matters more often, and its value is hard to justify: the evaluation is read
  with the side to move, which can usually answer a single threat (cap the tower, move the target, block); the real
  cost is about a tempo. 160 is the value of about five tall towers. A double threat (`threat2`) usually cannot be
  answered, so 450 is less suspect.

Scan at depth 4 against the defaults (threat1 160), Classic, up to 400 games per value:

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| threat1 = 0 | 400 | 195-0-205 | 48.8 ± 4.6 % | −9 (−41..23) | equal within error |
| threat1 = 40 | 400 | 214-1-185 | 53.6 ± 4.4 % | 25 (−5..56) | equal within error |
| threat1 = 80 | 120 (stopped) | 73-0-47 | 60.8 ± 7.4 % | 76 (24..133) | better |
| threat1 = 120 | 400 | 202-2-196 | 50.7 ± 3.7 % | 5 (−21..31) | equal within error |
| threat1 = 240 | 400 | 197-1-202 | 49.4 ± 2.8 % | −4 (−24..15) | equal within error |
| threat1 = 400 | 400 | 202-0-198 | 50.5 ± 3.7 % | 3 (−22..29) | equal within error |

No game with no legal move. 2120 games stored (`r1-threat1`, 206 KB).

**What this shows.** `threat1` hardly matters: from 0 to 400 every value is level with 160 except 80, which stopped
early at 60.8 ± 7.4 %. Its neighbours (40 and 120) are level, and a value that stops early after few games
overstates its result (it stopped because it happened to be ahead). So 80 is re-tested on 400 fresh openings without
early stopping. My guess was wrong in its premise: `threat1` is not badly chosen, it is just weakly relevant at depth 4
(a single threat at a leaf is answered one ply later by the search anyway).

**A confound found on the way.** The root noise (Medium: 15) is in absolute evaluation units. Scaling every weight by 3
does not change the evaluation's ranking of positions, but makes the noise relatively three times smaller, so the bot
plays its best move more often. BOT.md's "height ×3 is +110 Elo at Medium, less at Hard" fits this: Hard has noise 4.
So "a common scale factor has no effect" holds only without noise. Round 2 tests it directly with "all weights ×3".

### Round 2: threat2, and the noise check
**Guess.** Next most suspect: `threat2` (450, two or more King moves ready for the opponent). A double threat usually
cannot be answered, so it might be worth more. Also "all weights ×3" (identical ranking, relatively less noise).

Depth 4, noise 15, against the defaults:

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| threat2 = 150 | 80 (stopped) | 31-0-49 | 38.8 ± 7.4 % | −80 (−136..−27) | worse |
| threat2 = 300 | 400 | 202-0-198 | 50.5 ± 1.6 % | 3 (−7..14) | equal within error |
| threat2 = 900 | 400 | 201-0-199 | 50.2 ± 0.5 % | 2 (−2..5) | equal within error |
| threat2 = 1500 | 400 | 201-0-199 | 50.2 ± 0.5 % | 2 (−2..5) | equal within error |
| all ×3 (noise relatively ÷3) | 80 (stopped) | 53-0-27 | 66.3 ± 10.8 % | 117 (38..210) | better |

No game with no legal move. 1360 games stored (`r2b-threat2`, 96 KB).

Re-test of round 1's "threat1 = 80" on 400 fresh openings (seeds 10001-10200), no early stop, noise 15:

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| threat1 = 80 (fresh openings) | 400 | 211-1-188 | 52.9 ± 4.1 % | 20 (−8..49) | equal within error |

400 games stored (`r2a-threat1-80-fresh`, 55 KB).

**What this shows.**
- Round 1's "threat1 = 80 is better" was luck of an early stop: on fresh openings it is level. `threat1` stays 160.
- `threat2` above about 300 changes almost nothing (900 and 1500 give nearly the same games as 450: the error bar is
  ±0.5 %). Below that it hurts (150 clearly worse). 450 is fine; no change.
- **All weights ×3 wins clearly** (+117 Elo). The bot's evaluation is the same, only the root noise is relatively
  smaller. So the earlier "height ×3" gain was mostly less randomness, not better weights, and any candidate that makes
  the evaluation's spread larger gets an unfair advantage at noise 15.

**Decision.** From round 3 on, scans run at **noise 0** (`--noise 0`): then a common factor really changes nothing
and only the ratios between the weights (with the heights as the unit) are measured. Games still differ through the
random openings. The final candidate is confirmed at the real Medium and Hard settings, noise included. Medium's noise
is a question of level design (how beatable Medium should be), not of weights; it is noted at the end, not changed.

### Round 3: near (noise 0 from here on)
**Guess.** Third suspect: `near` (22, per move that makes a tower one disk short of a King). Such a move makes a
5-high tower, and a 5-high tower becomes a King by landing on any tower it reaches: it is the step before a threat,
usually several threats. BOT.md already saw 44 better at noise 15. Also `threat1` 40 and 80 again, now at noise 0.

Depth 4, noise 0, against the defaults:

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| near = 11 | 400 | 197-0-203 | 49.3 ± 4.6 % | −5 (−38..27) | equal within error |
| near = 33 | 400 | 218-2-180 | 54.8 ± 4.7 % | 33 (1..66) | better |
| near = 44 | 400 | 223-0-177 | 55.8 ± 4.8 % | 40 (6..75) | better |
| near = 66 | 80 (stopped) | 55-2-23 | 70.0 ± 10.8 % | 147 (64..250) | better |
| threat1 = 40 | 400 | 219-0-181 | 54.8 ± 4.1 % | 33 (4..62) | better (just) |
| threat1 = 80 | 400 | 211-3-186 | 53.1 ± 4.5 % | 22 (−9..53) | equal within error |

No game with no legal move. 2080 games stored (`r3-near-noise0`, 251 KB).

**What this shows.** `near` is the badly chosen weight: the score rises steadily with it, and 66 (three times the
default) wins by a lot. 66 is the edge of the scan and stopped early, so round 4 re-tests it on fresh openings and goes
higher. `threat1` 40 is just better here and was 53.6 ± 4.4 % in round 1: a small gain from a lower `threat1`, kept in
mind for the rescan once `near` is settled.

**Side note: the joint fit disagrees.** `npm run bot:fit` on the 3880 games of rounds 1-2 gives (heights as the unit)
mobility 0.7, near 7, reserve −1.8, threat1 29, threat2 33: `near` *smaller*, not larger. A fit predicts the final
result from a static position; the bot needs weights that steer a 4-ply search. "Can make a 5-high tower" predicts
little by itself (the opponent can often answer) but guides the search towards threats it cannot yet see. Step c tests
the fitted set in matches.

### Round 4: near, higher values
Depth 4, noise 0, against the defaults, fresh openings (seeds from 20001):

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| near = 66 | 80 (stopped) | 55-0-25 | 68.8 ± 10.3 % | 137 (59..231) | better |
| near = 99 | 362 (stopped) | 207-2-153 | 57.5 ± 4.9 % | 52 (18..88) | better |
| near = 132 | 80 (stopped) | 52-0-28 | 65.0 ± 10.0 % | 108 (35..191) | better |
| near = 200 | 322 (stopped) | 185-1-136 | 57.6 ± 5.2 % | 53 (17..91) | better |

No game with no legal move. 846 games stored (`r4-near-high`, 97 KB).

**What this shows.** 66 wins clearly again on fresh openings, and so does everything up to 200: the optimum is broad,
somewhere around 66-132. Against the old default the differences between these values are inside the error bars.

**Decision.** New baseline for the next rounds: **near 66** (the smallest value that won clearly twice). Round 5
plays near 44, 99, 132 directly against it, and continues with the next weights against it: `mobility` (the fit
suggests smaller), `threat1` 40 (just better in round 3) and `reserve` 0.

### Round 5: everything against the new baseline (near 66)
**Guess.** With `near` settled roughly, the next suspects in order: `near` itself (where in 66-132?), `mobility`
(the fit wants it much smaller; BOT.md found 6 worse at noise 15), `threat1` 40 (just better in round 3), `reserve` 0.

Depth 4, noise 0, against **near 66** (otherwise the defaults), fresh openings (seeds from 30001):

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| near = 44 | 400 | 186-2-212 | 46.8 ± 4.3 % | −23 (−53..7) | equal within error |
| near = 99 | 400 | 213-1-186 | 53.4 ± 4.1 % | 23 (−5..52) | equal within error |
| near = 132 | 400 | 211-1-188 | 52.9 ± 3.9 % | 20 (−7..47) | equal within error |
| mobility = 1.5 | 400 | 214-0-186 | 53.5 ± 4.4 % | 24 (−6..55) | equal within error |
| mobility = 6 | 80 (stopped) | 24-0-56 | 30.0 ± 11.5 % | −147 (−258..−59) | worse |
| threat1 = 40 | 400 | 195-2-203 | 49.0 ± 4.2 % | −7 (−36..22) | equal within error |
| reserve = 0 | 400 | 204-1-195 | 51.1 ± 4.3 % | 8 (−22..38) | equal within error |

No game with no legal move. 2480 games stored (`r5-base-near66`, 295 KB).

**What this shows.** Around near 66 nothing is clearly better any more: the one-at-a-time search has converged at
depth 4 within what 400 games can resolve (about ±4 %, ±30 Elo). Weak hints: `near` a little higher (99-132) and
`mobility` a little lower (1.5), each about +20 Elo, inside the error bars. `mobility` 6 is clearly worse.
`threat1` 40's small gain from round 3 is gone with near 66. `reserve` 0 and −2 are equal (as in BOT.md).

**Decision.** Round 6 is step c: the jointly fitted weights in a match, plus the two weak hints together.

### Round 6: the joint fit (step c), and the weak hints together
**The fit.** `npm run bot:fit` on all Classic games stored up to round 4 (6806 games, 262,000 quiet positions; 80 %
of the games for training, 20 % held out). Logistic regression of the final result on the features, heights as the
unit, ± 95 %:

| reserveLowAt | test log-loss | mobility | near | reserve | reserveLow | threat1 | threat2 |
|---|---|---|---|---|---|---|---|
| off | 0.58795 | 0.29 ± 0.04 | 6.77 ± 0.31 | −1.42 ± 0.17 | – | 25.7 ± 1.1 | 34.0 ± 1.6 |
| 6 | 0.58719 | 0.31 ± 0.04 | 6.69 ± 0.31 | −4.00 ± 0.25 | 5.17 ± 0.35 | 26.2 ± 1.1 | 34.0 ± 1.5 |
| 4 | 0.58839 | 0.31 ± 0.04 | 6.73 ± 0.31 | −2.40 ± 0.20 | 3.68 ± 0.40 | 26.0 ± 1.1 | 34.0 ± 1.5 |
| 3 | 0.58813 | 0.30 ± 0.04 | 6.73 ± 0.31 | −1.83 ± 0.18 | 3.17 ± 0.59 | 25.8 ± 1.1 | 33.9 ± 1.5 |

Held-out log-loss of whole sets (only a common scale and the intercept refitted): defaults 0.6314, near 66 0.6209,
the joint fit 0.5880. Free height shape, for information only (not one of the eight): −13.6, 24.9, 24.3, 46.1, 13.0
for heights 1-5 (default 4, 10, 18, 26, 34), test log-loss 0.5447: the data would like a different shape (a lone disk
worth nothing, height 5 worth little), a question for later.

The scarcity term improves the log-loss by less than 0.001: not worth a term. So the fitted set is
**mobility 0.3, near 7, reserve −1.4, threat1 26, threat2 34** (rounded). Everything is much smaller than the defaults
relative to the heights, `near` included.

Matches, depth 4, noise 0, against **near 66**, fresh openings (seeds from 40001):

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| fitted (joint fit) | 400 | 223-0-177 | 55.8 ± 4.9 % | 40 (6..75) | better |
| fitted, but near 66 | 320 (stopped) | 137-1-182 | 43.0 ± 5.3 % | −49 (−87..−12) | worse |
| near 99 + mobility 1.5 | 400 | 208-0-192 | 52.0 ± 4.9 % | 14 (−20..48) | equal within error |
| scarcity 5 below 6 | 400 | 202-2-196 | 50.7 ± 3.2 % | 5 (−17..28) | equal within error |

No game with no legal move. 1520 games stored (`r6-fit-check`, 208 KB).

**What this shows.**
- **The fitted set is at least as good as near 66, probably better** (+40 Elo, just outside the error bar). That is a
  surprise after round 3, where `near` was the weight that wanted to go *up*. The two agree once you look at ratios:
  what the defaults had wrong is `near` relative to the threats and to mobility. Near 66 with threat1 160 has
  near/threat1 = 0.41; the fit has 7/26 = 0.27 and the old default 22/160 = 0.14. Both winners also have mobility
  small relative to `near` (3/66 and 0.3/7, against 3/22 in the old default).
- Mixing them is clearly worse: the fit's small threats and mobility with near 66 overweight `near`.
- The two weak hints of round 5 together are still level; the scarcity term is level (as the fit said).

**Decision.** Two candidates go to the confirmation stage: **near 66** (one weight changed) and **the fitted set**.
Confirmation: a pool at depth 5 (near 66 against the old default, the older reserve +6 default, the fitted set and
near 132), then both candidates against the old default at the real Medium budget (noise 15), at Hard* (120,000
positions per move, noise 4) and at depth 6.

## Confirmation

### C1: pool at depth 5 (noise 0)
Near 66 against four other sets, fresh openings (seeds from 50001), at most 300 games each. The table gives **near
66's** score (100 % minus the pool member's):

| Near 66 against | Games | Near 66's score ± 95 % | Elo | Verdict |
|---|---|---|---|---|
| old default (`shared-2026-12`) | 300 | 45.3 ± 5.0 % | −33 | equal within error (just) |
| older default (`reserve6-2026-12`) | 120 (stopped) | 60.8 ± 8.1 % | +76 | better |
| fitted (joint fit) | 300 | 53.3 ± 5.7 % | +23 | equal within error |
| near 132 | 300 | 54.3 ± 5.4 % | +30 | equal within error |

No game with no legal move. 1020 games stored (`c1-pool-depth5`, 123 KB). Games are shorter at depth 5 (34-35 plies
against 45 at depth 4).

**What this shows. The gain of near 66 does not carry over to depth 5**: there it is level with the old default, if
anything a little behind. It still beats the older reserve +6 default, as the old default does. One explanation worth
testing: the threat terms are read from the side to move at the leaves, and which side that is alternates with the
parity of the depth. At depth 4 (even) the leaves have the root side to move; at depth 5 the opponent. A weight that
corrects an even-depth bias can be wrong at odd depth. Depth 6 (even) is in the queue and will tell.

### C2: real Medium settings; C5: depth 3
Both candidates against the old default (`shared-2026-12`).

| Candidate | Setting | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|---|
| near 66 | Medium (500,000 positions per move, noise 15) | 126 (stopped) | 82-0-44 | 65.1 ± 9.3 % | 108 (40..185) | better |
| fitted | Medium (500,000 positions per move, noise 15) | 80 (stopped) | 28-0-52 | 35.0 ± 10.0 % | −108 (−191..−35) | worse |
| near 66 | depth 3, noise 0 | 400 | 207-0-193 | 51.7 ± 4.8 % | 12 (−21..46) | equal within error |
| fitted | depth 3, noise 0 | 400 | 196-1-203 | 49.1 ± 5.0 % | −6 (−41..29) | equal within error |

Seeds from 60001 (Medium) and 90001 (depth 3). No game with no legal move. Stored: `c2-medium-real` (206 games),
`c5-depth3` (800 games).

**What this shows.**
- At **Medium as it is played** (noise 15) near 66 wins clearly, and the fitted set loses just as clearly. The noise
  explains the difference: the fitted set's terms are small next to the heights, so the evaluation's differences
  between moves are smaller and the fixed noise of 15 scrambles more of them; near 66 widens the differences and so
  makes Medium relatively less random (the round-2 effect). Part of near 66's gain at Medium is therefore "less
  randomness", which is a level-design matter as much as a weight matter.
- At **depth 3** (odd, like 5) neither candidate gains: the depth-4 gains are tied to even depth (or to depth 4).

### C3: Hard* (120,000 positions per move, noise 4)
Both candidates against the old default, seeds from 70001. Hard's settings with the budget used in BOT.md's earlier
Hard experiments (about depth 5-6); the real Hard (about 1.4 million positions per move, depth about 7) would take
about two minutes a game per CPU, too slow for a few hundred games in this budget.

| Candidate | Games | W-D-L | Score ± 95 % | Elo | Verdict |
|---|---|---|---|---|---|
| near 66 | 400 | 210-0-190 | 52.5 ± 4.7 % | 17 (−16..51) | equal within error |
| fitted | 400 | 193-1-206 | 48.4 ± 5.0 % | −11 (−47..24) | equal within error |

No game with no legal move. 800 games stored (`c3-hard120k`, 99 KB).

**What this shows.** With a deeper search neither candidate is better than the old default: the gains seen at
depth 4 fade with depth, as the height gain did in BOT.md.

### C4: depth 6 (stopped early for time)
Both candidates against the old default, depth 6, noise 0, seeds from 80001. Depth 6 is far slower than expected
(about one game a minute on 4 CPUs, 3 GB of transposition tables), so the run was stopped after the first 50 games were
stored (47 minutes): too few to decide anything.

| Candidate | Games | Score ± 95 % (pairs) | Verdict |
|---|---|---|---|
| near 66 | 26 | 65.4 ± 17.1 % | too few games |
| fitted | 24 | 59.1 ± 22.2 % | too few games |

50 games stored (`c4-depth6`), all replayed and verified. Games at depth 6 last 46 plies on average, like depth 4
(45), while depth 3 and 5 games last 34: the parity of the depth shapes the games themselves.

**What this shows.** Only a hint, but in the same direction as the parity idea: even depths (4, and perhaps 6) like
near 66, odd depths (3, 5) do not. Hard (iterative deepening, stops at whatever depth the budget allows) is level.

## bot:games (data for puzzles)
`npm run bot:games -- --games 600 --threads 2` (run `games-puzzles-1`): 600 Classic games, 2 to 6 random opening
plies, both sides with the Classic defaults.

| Pairing | Games | Red wins | White wins | Draws | Avg plies |
|---|---|---|---|---|---|
| strong (depth 5 against depth 5, noise 4) | 170 | 99 | 71 | 0 | 34 |
| noisy (depth 3 or 4, temperature 20-60, both sides) | 307 | 145 | 161 | 1 | 38 |
| mixed (depth 5 against a noisy bot) | 123 | 63 | 60 | 0 | 28 |

No game with no legal move. 80 KB (130 KB per 1000 games: the noisy games are longer). 17 minutes on 2 threads.
More games: `npm run bot:games -- --games 5000 --seed 601` continues with new games (each game number gives the same
game again, so use a new `--seed` range for new games).

## Decision
**No default weight changes.** Rule: change only for a candidate that is clearly better beyond the error bars at the
confirmation depths. Near 66 is clearly better at depth 4 and at the real Medium budget, but level at depth 3, depth 5
and Hard\*; the fitted set is clearly worse at Medium and level elsewhere. `CLASSIC_WEIGHTS` therefore stays equal to
the old shared set (`shared-2026-12`); Classic and Marathon are separate sets from now on, so a later Classic change
will not touch Marathon.

## Stored games
- **14,282 games** in 13 files (`data/selfplay/`, all committed), **1.6 MB** in all: about **112 KB per 1000
  games** on average, 130 KB for the longer `bot:games` games (a game is about 115 bytes). 13,682 Classic games from
  the calibration (rounds 1-6, C1-C5) and 600
  from `bot:games`. Every one replays through the engine to its stored result (checked for all; `npm test` checks a
  sample).
- **Games with no legal move: 0** (all games here are Classic; the two known cases in BOT.md were Marathon).
- At this size the whole set fits in the repository (the 10 MB limit is about 80,000 games). If it grows past that:
  keep a sample of a few hundred games in the repository (for the test) and put the full set in a Cloudflare R2
  bucket (the site's host already; or GitHub release assets), one file per run, with a list of files and their
  SHA-256 in the repository so a download can be checked. Every game can also be played again from its stored settings
  and seed (the bot is deterministic), as long as the engine and bot code of the stored commit is used.

## What I propose next
1. **Medium only, if wanted:** near 66 makes Medium clearly stronger (+108 Elo at its real settings). Medium always
   searches at most 4 plies, exactly where near 66 helps. But a stronger Medium is a level-design question (how
   beatable should Medium be?), and part of the gain is "less randomness" (point 3). Your call; it would need a weight
   set per level, which the code now allows easily.
2. **Make the evaluation depth-independent before tuning further.** The threat terms count King moves only for the
   opponent of the side to move at a leaf (the side to move's own King move is scored as a win). Which side that is
   alternates with the depth, and the best weights alternate with it. A small quiescence step (at a leaf where either
   side has a King move or a near-King move, search those moves a little further) should remove most of the parity
   effect. Then a new calibration has a chance to find weights that are good at every depth.
3. **Root noise relative to the evaluation.** The noise is a fixed number of evaluation units, so any change of the
   weights' overall size changes how random Medium and Easy play. Expressing the noise relative to the spread of the
   root scores would separate "how strong the weights are" from "how random the level is".
4. **The height shape.** The joint fit would like a quite different tower-value shape (a lone disk worth nothing,
   height 4 worth most, height 5 little). Not one of the eight weights; worth a scan once point 2 is done.
5. **Puzzles** (PUZZLES.md): the stored games are enough to start; more varied games with `npm run bot:games`.
