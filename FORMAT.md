# Turrifex game text format

Version 1 (milestone 7). A Turrifex game as plain text, for "Copy game" and "Download game" and for reading back with
"Load game". Written by `exportGameText` and read by `parseGameText` in `src/game-record.js`; `test/game-record.test.js`
checks that this file mentions every header line and every import error.

The text holds only what the page shows: the game's settings, the players' names, the result, the date and the moves.
Never a seat token, an address, connection or presence data, or anything else about the people who played.

## Example

```
Turrifex game record
Format: 1
Mode: Marathon
Win points: 6
Board: 5x5
First move: Red
Repetition draw: yes
Time control: 10+5
Red: Anna
White: Guest4821
Result: White wins
Reason: points
Date: 2026-12-11

1. +c3 +b2
2. +d4 c3-b2
3. 2b2-d2 +a1
...
```

## Layout
- Plain UTF-8 text. Line ends `\n` (`\r\n` and `\r` are read too); spaces at the start and end of a line do not matter.
  A byte-order mark at the start is ignored.
- Line 1: exactly `Turrifex game record` (any letter case).
- Then the header: one `Key: value` line for each of the keys below, in any order, each exactly once. Keys are read
  without regard to letter case. An unknown key, a key twice or a missing key makes the file invalid.
- An empty line ends the header.
- Then the moves, numbered as in the page's move list: `1. <move> <move>`, `2. <move> <move>`, ... Two moves a line
  (the first is the move of whoever moved first, see `First move`); only the last line may have one move. Numbers start
  at 1 and go up by one. Empty lines between move lines are ignored.

## Header lines
| Key | Values | Meaning |
|---|---|---|
| `Format:` | `1` | Version of this format. A reader refuses versions it does not know. |
| `Mode:` | `Classic`, `Marathon` | Classic: the first King wins. Marathon: each King scores a point. |
| `Win points:` | `1` to `12` | Points to win a Marathon game (written for Classic too, and ignored there). |
| `Board:` | `5x5`, `4x4` | Board size (16 or 12 disks each). |
| `First move:` | `Red`, `White` | Who moved first (online games: always Red). |
| `Repetition draw:` | `yes`, `no` | Whether the same position three times is a draw. |
| `Time control:` | `none`, or `<minutes>+<seconds>` | As chosen when the game was made, e.g. `5+3`, `¼+2` (a quarter of a minute), `0+10`. Only the values the page offers. A loaded game never runs a clock. |
| `Red:` / `White:` | a name, or `-` | The players' names (online games), checked with the same rule as names typed into the page (`src/names.js`). In a game against the computer (milestone 8), the computer's side is `<name> (<level>)` in the page's language, e.g. `Computer (Medium)` or `Számítógép (Közepes)`: two parts that each follow the name rule. `-`: no name (local games and the person playing the computer); the page shows the colour. |
| `Result:` | `Red wins`, `White wins`, `Draw`, `No result`, `Unfinished` | `Draw` is a draw by repetition. `No result`: abandoned or aborted. `Unfinished`: the game had not ended when it was exported. |
| `Reason:` | `king`, `points`, `repetition`, `timeout`, `resignation`, `left`, `abandoned`, `aborted`, `notStarted`, or `-` | How the game ended, as the engine and server report it (see PROTOCOL.md): a King, enough points, repetition, a clock ran out, resignation, the opponent left, both players left an untimed game, aborted by a player, not started in time. `-` for an unfinished game. |
| `Date:` | `YYYY-MM-DD`, or `-` | The day the game ended (online games, UTC), or the day a local game was exported. |

## Moves
In the engine's notation (`src/engine.js`): `+c3` places a disk on c3; `c3-b2` moves the whole tower on c3 onto b2;
`2c3-b2` moves its top 2 disks. A move that builds a King ends with `#`. The page shows `#` as a crown.

## Reading a file ("Load game")
Nothing in a file is trusted. A file is read only if all of this holds, otherwise the page shows a translated error and
nothing changes:
- at most 100 000 characters and at most 3000 moves (`IMPORT_TOO_BIG`); not empty (`IMPORT_EMPTY`);
- the first line is the title (`IMPORT_NOT_A_GAME`) and `Format:` is a version the page knows (`IMPORT_VERSION`);
- every header line is present once with an allowed value, and `Result:` fits `Reason:` (`IMPORT_BAD_HEADER`);
- the moves are numbered lines as above (`IMPORT_BAD_MOVES`);
- every move is legal in the position where it is played, replayed through the engine from the start
  (`IMPORT_ILLEGAL_MOVE`: the page says which move number and which colour);
- the moves lead to the result: a King, points or repetition must be reached by the last move; the other reasons need
  a winner (`timeout`, `resignation`, `left`) or none (`abandoned`, `aborted`, `notStarted`), `timeout` a time control,
  `left` and `abandoned` at least two moves, `aborted` and `notStarted` fewer than two (`IMPORT_RESULT`: often a file
  that was cut off).

A loaded game opens on the analysis board (it works offline, in the single-file page too). "Play on from here" starts an
untimed game from the position shown, with the moves up to there: against the computer or for two players on one screen.

## Versions
- 1 (milestone 7): this description.
