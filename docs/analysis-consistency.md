# Analysis board: consistency check

Written by `npm run analysis:consistency` (scripts/analysis-consistency.mjs); do not edit by hand. What the numbers mean and what was changed: ANALYSIS.md, "How the numbers are produced".

360 positions from the stored, checked Classic self-play games, one per game: 90 opening, 90 middlegame, 90 endgame, 90 close to the end of the game (2 to 6 moves before it); Red to move in 180, White in 180. Fixed depth 5; the page simulated for 3 s per position (desktop, 3 lines). A **jump** is a change of more than 15 percentage points of winning chance.

## a) Playing the best move
The chance of the player who moves, before the best move and after it. A perfect engine would give 0.

| Fixed depth: the position after the move | before this fix | now |
|---|---|---|
| Same depth: jumps | **4.7 %** (17 of 360) | **4.7 %** (17 of 360) |
| Same depth: median / 75 % / 90 % / largest change, percentage points | 1.0 / 3.9 / 9.9 / 35.1 | 1.0 / 3.9 / 9.9 / 35.1 |
| Same depth: the same in score points (forced Kings left out) | 5.0 / 20.0 / 48.0 / 178.0 | 5.0 / 20.0 / 48.0 / 178.0 |
| One ply less (the same horizon): jumps | 3.3 % (12) | 3.3 % (12) |
| Mean time and positions searched for the first position | 851 ms, 203,429 | 846 ms, 203,429 |
| Jumps because: one ply more shows a forced King that was not seen before | 0 | 0 |
| Jumps because: a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other | 16 | 16 |
| Jumps because: another best move in the last two depths, so the mean mixes two moves | 0 | 0 |
| Jumps because: one more ply changes the ordinary evaluation | 1 | 1 |
| Same horizon, single depth, different score (table or history effect) | 0.9 % (3); more than 60 points: 0 | 0.9 % (3); more than 60 points: 0 |
| ... of these, changed by leaving out the game history (Ko, repetition) | 0 | 0 |

| As the page shows it | before this fix | now |
|---|---|---|
| First number shown after the move: jumps | **0.0 %** (0 of 358) | **0.0 %** (0 of 360) |
| After 3 s: jumps | **1.7 %** (6) | **1.7 %** (6) |
| First number: median / 75 % / 90 % / largest change | 0.0 / 0.0 / 0.0 / 0.0 | 0.0 / 0.0 / 0.0 / 0.0 |
| After 3 s: median / 75 % / 90 % / largest change | 0.1 / 1.7 / 4.8 / 25.1 | 0.1 / 1.7 / 4.8 / 25.1 |
| A proof appears after the move that was not known before it | 7 | 6 |
| Median depth before the move; of the first number after it; its time | 5; 4; 0 ms | 5; 4; 0 ms |

## b) Bar, label, lines and proofs

| Contradictions on the screen (positions, any moment of the visit) | before this fix | now |
|---|---|---|
| Positions with any | **13** (3.6 %) | **0** (0.0 %) |
| A label with a line that gives the side the label says loses more than 50 % | 0 | 0 |
| A label with any line that shows a percentage | 0 | 0 |
| A label with a line that promises the other side a King | 0 | 0 |
| Bar and label | 0 | 0 |
| A line says "King in n" while the bar is only an estimate (99 %) | 13 | 0 |
| Label and line 1 give a different n; 0 or 100 % without a proof; an estimate outside 1 to 99 % | 0; 0; 0 | 0; 0; 0 |
| Bar and line 1; a line ranked above a better one | 0; 0 | 0; 0 |

| Proofs | before this fix | now |
|---|---|---|
| Positions with a proof on the screen (forced King for the side to move / lost) | 93 (51 / 42) | 97 (53 / 44) |
| Independent reference solver: confirmed / refuted / too large for its budget | 80 / 0 / 13 | 80 / 0 / 17 |
| The search gave the losing side more than 50 % (more than 80 %) | 0 (0) | 0 (0) |
| Lines shown whose first move allows a forced King, not said (line 1) | 0 of 1018 (0) | 0 of 1020 (0) |
| Lines shown whose first move forces a King, not said | 1 | 1 |
| Lines that say "King in n"; of these false | 246; 0 | 248; 0 |

## c) Quick stepping, d) colours swapped

| Check | before this fix | now |
|---|---|---|
| Answers delivered late or out of order; dropped; shown on the wrong position | 182; 165; **0** | 182; 165; **0** |
| Positions whose colour-swapped twin differs (also after the best move) | **0** of 360 | **0** of 360 |

## The 20 largest jumps at fixed depth: before this fix

| Position | Best move | Before | After | Cause |
|---|---|---|---|---|
| `rww,w,w,r,r/-,w,w,r,r/w,w,r,r,r/w,w,r,r,r/w,w,r,r,r r 2,4 0,0` (20261217-163904-r5-base-near66/1710@28) | c2-c3 | 54 % (17) | 19 % (-162) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,r,rr,r/rr,r,r,r,wr/r,r,r,-,w/-,ww,w,w,w/w,w,w,w,w w 3,4 0,0` (20261217-144457-r1-threat1/881@33) | b2-c2 | 49 % (-4) | 16 % (-181) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,ww,-,-,-/wr,wwr,-,-,-/-,rww,-,-,r/-,r,-,-,-/-,r,rrw,r,rr r 5,8 0,0` (20261217-151327-r2b-threat2/1102@36) | 1b3-c1 | 19 % (-161) | 47 % (-13) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `w,w,r,r,-/w,w,r,r,-/w,r,r,-,-/w,w,r,wrr,-/w,w,r,-,- w 6,6 0,0` (20261217-153753-r3-near-noise0/494@23) | d2-b3 | 45 % (-22) | 17 % (-173) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `w,w,r,r,r/w,w,r,r,w/rw,-,r,-,w/-,rrr,r,wrw,w/-,-,-,wr,w w 3,4 0,0` (20261217-161944-r4-near-high/689@33) | b5-b4 | 44 % (-24) | 20 % (-151) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,wrr,-,-,-/-,-,-,r,-/-,w,-,w,-/rwr,w,rrr,-,wwr/-,w,-,w,- w 7,7 0,0` (20261217-151327-r2b-threat2/351@27) | d4-d3 | 30 % (-94) | 8 % (-264) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,rr,-,r,-/r,r,w,w,w/r,r,-,w,w/r,rr,rw,w,w/-,r,-,wr,w w 3,6 0,0` (20261217-144457-r1-threat1/2050@31) | d3-d4 | 50 % (-1) | 29 % (-100) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,rw,-,-/r,wrw,-,-,rww/-,-,-,-,www/-,-,-,rr,rrwr/-,-,-,-,w w 7,6 0,0` (20261217-163904-r5-base-near66/748@37) | e4-d2 | 32 % (-85) | 51 % (3) | one more ply changes the ordinary evaluation |
| `r,r,rw,r,r/w,w,w,r,r/w,w,ww,-,r/w,w,w,r,r/w,r,r,r,r r 2,4 0,0` (20261217-163904-r5-base-near66/679@28) | c1-c2 | 49 % (-5) | 30 % (-95) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `rw,rr,-,rw,rw/w,-,-,-,rww/wrrw,w,-,w,r/r,-,-,-,rr/-,r,r,w,w r 2,4 0,0` (20261217-163904-r5-base-near66/341@44) | 1e2-a2 | 31 % (-90) | 12 % (-221) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `rrw,-,r,rr,-/-,-,-,-,wrw/wrw,w,-,r,-/w,-,-,-,-/-,-,-,rr,- r 6,9 0,0` (20261217-144457-r1-threat1/404@28) | +d4 | 54 % (20) | 36 % (-61) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `r,r,r,w,w/r,r,w,w,w/r,r,w,w,w/rrr,r,r,w,w/-,r,r,w,w w 2,4 0,0` (20261217-163904-r5-base-near66/21@29) | c3-c2 | 43 % (-31) | 25 % (-118) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,w,-,wwr/rr,r,ww,w,-/w,-,r,-,-/r,-,r,w,w/r,r,rr,w,w w 5,5 0,0` (20261217-144457-r1-threat1/1157@31) | e1-e2 | 48 % (-7) | 32 % (-84) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `wwr,-,rrr,-,rww/-,rw,-,-,-/-,-,rrw,-,w/r,r,-,w,w/-,r,r,w,w r 4,5 0,0` (20261217-163904-r5-base-near66/1433@36) | +b3 | 60 % (47) | 44 % (-25) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `r,-,-,r,r/r,rwr,-,-,r/-,-,-,w,ww/-,w,r,rwww,w/w,w,r,r,r r 4,5 0,0` (20261217-151327-r2b-threat2/1245@30) | 1d2-e3 | 27 % (-110) | 11 % (-227) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,-,-,wr/r,r,w,w,w/r,w,w,w,r/-,w,w,r,r/rrw,-,-,r,- r 6,6 0,0` (20261217-144457-r1-threat1/580@26) | a4-a3 | 49 % (-5) | 34 % (-74) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,-,wr,r/-,-,-,-,-/-,-,wrwr,w,-/-,-,-,-,-/-,-,-,-,- w 12,12 0,0` (20261217-180355-c1-pool-depth5/135@13) | +d4 | 28 % (-103) | 13 % (-207) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `www,-,-,-,w/-,-,-,r,rrww/rrr,-,rww,-,r/-,r,r,r,rr/w,w,w,w,w r 3,3 0,0` (20261217-173523-r6-fit-check/1335@42) | c2-c3 | 23 % (-133) | 8 % (-268) | – |
| `-,w,-,-,rw/rwr,w,wrw,-,-/-,-,-,rw,r/rr,r,-,r,rr/-,ww,w,w,- r 4,5 0,0` (20261217-151327-r2b-threat2/842@36) | d2-d3 | 30 % (-94) | 15 % (-189) | – |
| `-,-,-,wwr,-/-,w,-,r,-/rw,wrr,ww,-,-/rww,wr,w,-,-/r,-,-,r,r w 6,5 0,0` (20261217-144457-r1-threat1/443@35) | +c5 | 30 % (-91) | 16 % (-183) | – |

## The 20 largest jumps at fixed depth: now

| Position | Best move | Before | After | Cause |
|---|---|---|---|---|
| `rww,w,w,r,r/-,w,w,r,r/w,w,r,r,r/w,w,r,r,r/w,w,r,r,r r 2,4 0,0` (20261217-163904-r5-base-near66/1710@28) | c2-c3 | 54 % (17) | 19 % (-162) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,r,rr,r/rr,r,r,r,wr/r,r,r,-,w/-,ww,w,w,w/w,w,w,w,w w 3,4 0,0` (20261217-144457-r1-threat1/881@33) | b2-c2 | 49 % (-4) | 16 % (-181) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,ww,-,-,-/wr,wwr,-,-,-/-,rww,-,-,r/-,r,-,-,-/-,r,rrw,r,rr r 5,8 0,0` (20261217-151327-r2b-threat2/1102@36) | 1b3-c1 | 19 % (-161) | 47 % (-13) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `w,w,r,r,-/w,w,r,r,-/w,r,r,-,-/w,w,r,wrr,-/w,w,r,-,- w 6,6 0,0` (20261217-153753-r3-near-noise0/494@23) | d2-b3 | 45 % (-22) | 17 % (-173) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `w,w,r,r,r/w,w,r,r,w/rw,-,r,-,w/-,rrr,r,wrw,w/-,-,-,wr,w w 3,4 0,0` (20261217-161944-r4-near-high/689@33) | b5-b4 | 44 % (-24) | 20 % (-151) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,wrr,-,-,-/-,-,-,r,-/-,w,-,w,-/rwr,w,rrr,-,wwr/-,w,-,w,- w 7,7 0,0` (20261217-151327-r2b-threat2/351@27) | d4-d3 | 30 % (-94) | 8 % (-264) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,rr,-,r,-/r,r,w,w,w/r,r,-,w,w/r,rr,rw,w,w/-,r,-,wr,w w 3,6 0,0` (20261217-144457-r1-threat1/2050@31) | d3-d4 | 50 % (-1) | 29 % (-100) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,rw,-,-/r,wrw,-,-,rww/-,-,-,-,www/-,-,-,rr,rrwr/-,-,-,-,w w 7,6 0,0` (20261217-163904-r5-base-near66/748@37) | e4-d2 | 32 % (-85) | 51 % (3) | one more ply changes the ordinary evaluation |
| `r,r,rw,r,r/w,w,w,r,r/w,w,ww,-,r/w,w,w,r,r/w,r,r,r,r r 2,4 0,0` (20261217-163904-r5-base-near66/679@28) | c1-c2 | 49 % (-5) | 30 % (-95) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `rw,rr,-,rw,rw/w,-,-,-,rww/wrrw,w,-,w,r/r,-,-,-,rr/-,r,r,w,w r 2,4 0,0` (20261217-163904-r5-base-near66/341@44) | 1e2-a2 | 31 % (-90) | 12 % (-221) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `rrw,-,r,rr,-/-,-,-,-,wrw/wrw,w,-,r,-/w,-,-,-,-/-,-,-,rr,- r 6,9 0,0` (20261217-144457-r1-threat1/404@28) | +d4 | 54 % (20) | 36 % (-61) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `r,r,r,w,w/r,r,w,w,w/r,r,w,w,w/rrr,r,r,w,w/-,r,r,w,w w 2,4 0,0` (20261217-163904-r5-base-near66/21@29) | c3-c2 | 43 % (-31) | 25 % (-118) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,w,-,wwr/rr,r,ww,w,-/w,-,r,-,-/r,-,r,w,w/r,r,rr,w,w w 5,5 0,0` (20261217-144457-r1-threat1/1157@31) | e1-e2 | 48 % (-7) | 32 % (-84) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `wwr,-,rrr,-,rww/-,rw,-,-,-/-,-,rrw,-,w/r,r,-,w,w/-,r,r,w,w r 4,5 0,0` (20261217-163904-r5-base-near66/1433@36) | +b3 | 60 % (47) | 44 % (-25) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `r,-,-,r,r/r,rwr,-,-,r/-,-,-,w,ww/-,w,r,rwww,w/w,w,r,r,r r 4,5 0,0` (20261217-151327-r2b-threat2/1245@30) | 1d2-e3 | 27 % (-110) | 11 % (-227) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,-,-,wr/r,r,w,w,w/r,w,w,w,r/-,w,w,r,r/rrw,-,-,r,- r 6,6 0,0` (20261217-144457-r1-threat1/580@26) | a4-a3 | 49 % (-5) | 34 % (-74) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `-,-,-,wr,r/-,-,-,-,-/-,-,wrwr,w,-/-,-,-,-,-/-,-,-,-,- w 12,12 0,0` (20261217-180355-c1-pool-depth5/135@13) | +d4 | 28 % (-103) | 13 % (-207) | a standing King threat (the fixed 160 or 450 points) at the end of one of the two lines, none at the other |
| `www,-,-,-,w/-,-,-,r,rrww/rrr,-,rww,-,r/-,r,r,r,rr/w,w,w,w,w r 3,3 0,0` (20261217-173523-r6-fit-check/1335@42) | c2-c3 | 23 % (-133) | 8 % (-268) | – |
| `-,w,-,-,rw/rwr,w,wrw,-,-/-,-,-,rw,r/rr,r,-,r,rr/-,ww,w,w,- r 4,5 0,0` (20261217-151327-r2b-threat2/842@36) | d2-d3 | 30 % (-94) | 15 % (-189) | – |
| `-,-,-,wwr,-/-,w,-,r,-/rw,wrr,ww,-,-/rww,wr,w,-,-/r,-,-,r,r w 6,5 0,0` (20261217-144457-r1-threat1/443@35) | +c5 | 30 % (-91) | 16 % (-183) | – |
