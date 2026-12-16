# The computer opponent: evaluation experiments

How the bot's evaluation is tested, what was tried, and what was found. The bot itself is described in
ARCHITECTURE.md ("Computer opponent"); the code is `src/bot.js`.

## Weights in one place
Every weight of the evaluation is in `EVAL_WEIGHTS` (`src/bot.js`). `chooseMove(state, {weights})` takes another set,
made with `evalWeights({name: value})` (unknown names are refused). The game always uses the defaults.
`test/bot.test.js` replays 36 positions recorded with the bot as it was before the weights became configurable and
checks that the old weights (today's defaults with `reserve: 6`) still give the same moves, scores and search sizes,
so the refactor itself changed nothing.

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
- `npm run bot:selfplay -- --games 200 --out selfplay.jsonl`: self-play games, every position on one JSON line with
  the raw evaluation features and the game's final result for the side to move. Data for tuning the weights later
  (a weight set is a linear model on these features in Classic); nothing is tuned yet.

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
(scans against the new defaults; filled in below)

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
Position string: `www,-,-,-,-/-,w,-,w,-/www,-,-,-,www/rwww,-,-,-,-/-,-,-,-,wrw w 14,0 4,4`.
The engine has no rule for this, so the game simply cannot continue. The engine was not changed (the rules are the
game author's); the experiment scripts stop such a game, count it as a draw and list it separately ("with no legal
move"). It happened once in about 9,000 Medium and Hard games. A rule for it is an open question for Bálint.
