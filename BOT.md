# The computer opponent: evaluation experiments

How the bot's evaluation is tested, what was tried, and what was found. The bot itself is described in
ARCHITECTURE.md ("Computer opponent"); the code is `src/bot.js`.

## Weights in one place
Every weight of the evaluation is in `src/bot.js`. Since the Classic calibration (CALIBRATION.md) each mode has its own
set: `CLASSIC_WEIGHTS` and `MARATHON_WEIGHTS` (`defaultWeights(mode)`); every set has every key and a mode ignores the
keys of the other. Old defaults keep a name in `WEIGHT_SETS` (`shared-2026-12` = `EVAL_WEIGHTS`, the one shared set
before the calibration; `reserve6-2026-12`, the set before the reserve experiment). `chooseMove(state, {weights})`
takes another set, made with `evalWeights({name: value}, {mode, base})` (unknown names are refused). The game always
uses the defaults. `test/bot.test.js` replays 36 positions recorded with the bot as it was before the weights became
configurable and checks that `reserve6-2026-12` still gives the same moves, scores and search sizes.

| Weight | Default | What it counts (from the side to move, minus the same for the opponent) |
|---|---|---|
| `height` | 0, 4, 10, 18, 26, 34 | each tower by its height (1-5), for the colour on top |
| `mobility` | 3 | each tower a tower could land on |
| `near` | 22 | each move onto a tower one disk too short for a King |
| `reserve` | −2 (was 6) | each disk in hand |
| `reserveLow`, `reserveLowAt` | 0, 0 (off) | each disk a side has fewer than `reserveLowAt` in hand (a scarcity term) |
| `threat1`, `threat2` | 160, 450 | Classic: the opponent has one / two or more King moves ready |
| `point`, `urgency` | 1000, 200 | Marathon: score difference; one point from winning |
| `ownKingShare`, `threat1Share`, `threat2Share` | 0.85, 0.2, 0.6 | Marathon, in points: own King move; opponent's one / two or more |

## Tools
- `npm run bot:scan`: plays a changed weight set (the candidate) against the defaults, or against `--baseline '{...}'`,
  and prints the candidate's score with a 95 % error bar. Examples:
  `npm run bot:scan -- --weight mobility --values 0,1,5,8`,
  `npm run bot:scan -- --weight height --values 0.5,2 --scale` (multiplies the default),
  `npm run bot:scan -- --variant 'zero={"reserve":0}' --level hard --nodes 120000 --games 200`.
  Further options (added for the calibration): `--depth D` (fixed depth for both sides, no clock), `--stop` (end a
  value early once its result is clear), `--base NAME` (a `WEIGHT_SETS` name as the baseline), `--modes basic`.
- `npm run bot:selfplay -- --games 200 --out selfplay.jsonl`: self-play games, every position on one JSON line with
  the raw evaluation features and the game's final result for the side to move.
- `npm run bot:fit`: joint logistic fit of the Classic weights from the stored games (CALIBRATION.md).
- `node scripts/selfplay-features.mjs` and `node scripts/fit-learning-curve.mjs`: the same fit on large runs, with a
  fixed held-out split by seed, nested subsets and a bootstrap over games (CALIBRATION.md, "Round 7").
- `npm run bot:games -- --games 1000`: varied games for puzzle mining (strong pairs, mid-level bots with a softmax
  temperature, and strong against mid-level); PUZZLES.md.
- Every game these scripts play (and `bot:ladder`) is stored in `data/selfplay/` (DATA.md).

How a match is played, so that small differences can be trusted:
- **Same effort for both sides.** The search runs on a virtual clock that counts searched positions (500 per
  millisecond, measured on an idle machine), not real time. Both sides get exactly the same budget whatever else the
  machine is doing, and a run gives the same result when repeated.
- **Openings.** Each game starts with 4 random plies (seeded), so games differ even at the tiny noise of Hard.
- **Pairs.** Every opening is played twice, the candidate once as red and once as white; this cancels the
  first-move advantage. Identical weights therefore score exactly 50 %.
- **Error bars.** 95 % (1.96 standard errors), computed from the pair averages, since the two games of a pair are
  not independent. A change counts as better or worse only when its whole error bar is above or below 50 %.
- **Score** is the candidate's share of points (win 1, draw 1/2, loss 0). Elo difference is shown as well.
- Levels: "Medium" is Medium's settings (up to 4 plies) with its normal budget (1 s = 500,000 positions; it nearly
  always finishes depth 4 well before that). "Hard" in these experiments is Hard's settings with a budget of
  120,000 positions per move (about 0.24 s; average depth 5.5), not its real 2.8 s: at the real budget one pairing of
  400 games would take about 7 hours on 4 CPUs. Hard at the real 2.8 s reached depth 7.0 on average (about a million
  positions per move), so it searches about 1.5 plies deeper than in these tests.

## Results

### Reserve (disks in hand)
Question (from Bálint): rewarding disks in hand seems wrong, since in Classic reserves only go down, so the term
discourages placing. (In Marathon reserves also come back: a removed King's disks return to their owners.)

Candidate against the old default `reserve: 6`. Score = candidate's share, ± 95 %:

| Candidate | Medium Classic | Medium Marathon | Hard* Classic | Hard* Marathon |
|---|---|---|---|---|
| reserve 0 | 58.6 ± 4.6 % | 80.6 ± 3.7 % | 62.7 ± 6.1 % | 79.5 ± 5.0 % |
| reserve +2 | 61.6 ± 4.4 % | 74.9 ± 4.1 % | 59.8 ± 6.4 % | 75.8 ± 6.1 % |
| reserve −2 | 61.3 ± 4.6 % | **83.0 ± 3.6 %** | **75.5 ± 5.8 %** | **82.8 ± 5.2 %** |
| scarcity 20 below 3 (reserve 0) | 59.4 ± 4.6 % | 79.0 ± 3.9 % | 62.7 ± 6.1 % | 80.5 ± 5.0 % |
| scarcity 10 below 6 (reserve 0) | 57.6 ± 4.6 % | 79.9 ± 4.1 % | – | – |

Medium: 400 games per cell; Hard*: 200 games per cell, at 120,000 positions per move (see "Levels" above).

Then −2 and others directly against `reserve: 0`:

| Candidate | Medium Classic | Medium Marathon | Hard* Classic | Hard* Marathon |
|---|---|---|---|---|
| reserve −2 | 48.1 ± 4.6 % | 58.0 ± 4.7 % | 51.0 ± 6.4 % | 64.0 ± 6.4 % |
| reserve −4 | 48.8 ± 4.8 % | 58.3 ± 4.7 % | – | – |
| reserve +2 | 48.0 ± 4.2 % | 42.8 ± 4.7 % | – | – |

What this shows:
- The observation was right. Every candidate with a smaller reserve weight beats the old +6, by a lot: about
  +60 to +200 Elo in Classic and +200 to +270 Elo in Marathon. Rewarding disks in hand made the bot hold back disks
  it should have played.
- Below zero is better still in Marathon (−2 and −4 both beat 0 by about 8 points); in Classic 0, −2 and −4 are
  equal within the error bars. A small negative weight means "a disk on the board is worth a little more than one in
  hand".
- The scarcity term (counting only disks below a threshold, relative to the opponent's) adds nothing measurable on
  top of reserve 0: same scores within the error bars. It stays in the code, switched off (`reserveLow: 0`).
- **Decision: `reserve` changed from 6 to −2.** It is clearly better than the old default in all four cells and never
  worse than 0. Not tested at Hard's real 2.8 s budget (see "Levels"); the effect is so large at both tested depths
  that it is very unlikely to reverse there.

### Board presence: mobility, tower heights, near-Kings
`npm run bot:scan` against the new defaults (reserve −2), Medium, 200 games per cell:

| Candidate | Classic | Marathon |
|---|---|---|
| mobility 0 | 34.8 ± 6.7 % worse | 32.3 ± 6.6 % worse |
| mobility 1 | 45.3 ± 6.6 % | 37.3 ± 7.2 % worse |
| mobility 6 | 34.5 ± 6.6 % worse | 50.7 ± 6.7 % |
| mobility 10 | 34.3 ± 6.5 % worse | 52.5 ± 6.4 % |
| height ×0.5 | 38.5 ± 6.5 % worse | 37.0 ± 6.8 % worse |
| height ×1.5 | 57.8 ± 6.7 % better | 55.0 ± 6.9 % |
| height ×2 | 62.0 ± 6.6 % better | 60.8 ± 7.2 % better |
| height ×3 | 65.5 ± 7.0 % better | 66.8 ± 6.4 % better |
| height ×4 | 55.0 ± 6.3 % | 65.5 ± 6.7 % better |
| near 0 | 30.0 ± 6.1 % worse | 43.5 ± 6.7 % |
| near 11 | 42.5 ± 6.1 % worse | 50.5 ± 6.3 % |
| near 33 | 57.3 ± 6.4 % better | 55.8 ± 7.3 % |
| near 44 | 65.0 ± 5.7 % better | 46.3 ± 6.6 % |

Hard* check of the most promising one, 200 games per cell: height ×2: Classic 52.8 ± 6.4 %, Marathon 56.8 ± 6.5 %
(better).

What this shows:
- **Mobility** (3 per reachable tower) is at or near its best: less is clearly worse in both modes, more is clearly
  worse in Classic and no better in Marathon. Keep.
- **Tower heights** want to count more. At Medium, ×2 to ×3 the current values win clearly in both modes (×3 by about
  +110 Elo). At Hard*, ×2 is only slightly better in Marathon and level in Classic, so the gain shrinks with depth
  (plausible: a deeper search finds the value of tall towers by itself). Not changed: it is not clearly better at Hard
  in both modes. The best next experiment: height ×3 at Hard*, and the combination with mobility, because scaling the
  heights also changes their balance with every other term.
- **Near-Kings** (22 per move onto a tower one disk short of a King): more helps in Classic (44: +108 Elo), but not
  in Marathon (44 is level, 33 not clearly better). Not changed. A separate value per mode could be worth trying.
- These scans change one weight at a time from one baseline; the weights interact, so the next step is tuning from
  data (`npm run bot:selfplay`) or a joint search, then confirming the result with `bot:scan` at Medium and Hard.

### A position with no legal move
README says the side to move always has a legal move. A Medium bot game in Marathon reached this position, with White
to move, no disks in White's hand, and no White tower able to reach another tower:

```
5  www  .    .    .    .
4  .    w    .    w    .
3  www  .    .    .    www
2  rwww .    .    .    .
1  .    .    .    .    wrw
   a    b    c    d    e      White to move; in hand: Red 14, White 0; score 4-4
```
Position string: `www,-,-,-,-/-,w,-,w,-/www,-,-,-,www/rwww,-,-,-,-/-,-,-,-,wrw w 14,0 4,4`. A second game (scan of
mobility 6, also Marathon) reached `-,www,-,-,-/wwr,-,-,-,-/-,-,-,-,rrw/rrr,-,-,rww,rwr/wwww,-,-,-,www w 7,0 2,3`:
again White to move with an empty hand.
The engine has no rule for this, so the game simply cannot continue. The engine was not changed (the rules are the
game author's); the experiment scripts stop such a game, count it as a draw and list it separately ("with no legal
move"). It happened twice in about 14,500 Medium and Hard games, both times in Marathon. A rule for it is an open question
for Bálint. In the app, the player who is stuck would have nothing to click; if the computer is stuck, its search
returns an error instead of a move.
