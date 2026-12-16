# The computer opponent: evaluation experiments

How the bot's evaluation is tested, what was tried, and what was found. The bot itself is described in
ARCHITECTURE.md ("Computer opponent"); the code is `src/bot.js`.

## Weights in one place
Every weight of the evaluation is in `EVAL_WEIGHTS` (`src/bot.js`). `chooseMove(state, {weights})` takes another set,
made with `evalWeights({name: value})` (unknown names are refused). The game always uses the defaults.
`test/bot.test.js` replays 36 positions recorded with the bot as it was before the weights became configurable and
checks that the defaults give the same moves, scores and search sizes.

| Weight | Default | What it counts (from the side to move, minus the same for the opponent) |
|---|---|---|
| `height` | 0, 4, 10, 18, 26, 34 | each tower by its height (1-5), for the colour on top |
| `mobility` | 3 | each tower a tower could land on |
| `near` | 22 | each move onto a tower one disk too short for a King |
| `reserve` | 6 | each disk in hand |
| `reserveLow`, `reserveLowAt` | 0, 0 (off) | each disk a side has fewer than `reserveLowAt` in hand (a scarcity term) |
| `threat1`, `threat2` | 160, 450 | Classic: the opponent has one / two or more King moves ready |
| `point`, `urgency` | 1000, 200 | Marathon: score difference; one point from winning |
| `ownKingShare`, `threat1Share`, `threat2Share` | 0.85, 0.2, 0.6 | Marathon, in points: own King move; opponent's one / two or more |

## Tools
- `npm run bot:scan`: plays a changed weight set (the candidate) against the defaults and prints the candidate's
  score with a 95 % error bar. Examples:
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
(filled in below)
