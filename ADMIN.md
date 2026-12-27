# The admin page

Turrifex has a hidden page at **/admin** (for example `https://<your site>/admin`). It is not linked from anywhere, and
search engines are told not to index it. On it you can:

- read the reports players have sent, newest first;
- open the reported game in a new tab;
- mark a report as handled (or not handled again);
- take a game down: its record is deleted for everyone, it leaves the lobby, and its link then says
  "This game no longer exists".
- see reports about **names in puzzle lists and on the puzzle leaderboard** (reason "Offensive name in a puzzle list")
  and remove such an entry;
- see and clean the **Puzzle Rush leaderboards**.

The page is locked with a secret word, the **admin token**, that only you know. Until you set it, the page and
everything behind it answer "Not found", as if they did not exist.

## 1. Make a token

Make a long random password, **at least 24 characters**, with no spaces. The easiest way is your password manager's
"generate password" button (choose 32 characters or more). Save it in the password manager: you will type or paste it
into the admin page later.

Never put the token in the code, in a file in the repository, in a chat or in an email.

## 2. Put the token into Cloudflare (once)

The token is stored by Cloudflare as a **secret** of the Worker. It is not a build setting and it is not in the
repository.

1. Sign in at <https://dash.cloudflare.com>.
2. In the left menu, open **Compute (Workers)** → **Workers & Pages** (the name may be just "Workers & Pages").
3. Click the Worker named **turrifex**.
4. Open the **Settings** tab.
5. Find the section **Variables and Secrets** and click **+ Add**.
6. For **Type**, choose **Secret** (not "Text").
7. For **Variable name**, type exactly: `ADMIN_TOKEN`
8. For **Value**, paste your token.
9. Click **Deploy** (or **Save and deploy**).

The secret takes effect within a minute. It stays in place when new versions of the game are deployed from GitHub.

Do not put it under **Settings → Build → Variables and secrets**: those are build variables, which the running game
cannot see.

## 3. Sign in

1. Open `https://<your site>/admin`.
2. Paste the token into the **Admin token** field and click **Sign in**.

The page keeps the token only in that browser tab (sessionStorage) and forgets it when you close the tab. It is sent
to the server in a request header, never in the address bar.

After **5 wrong tokens within 15 minutes** from the same connection, sign-in is locked for that connection for a
while (the page says how long). This also applies if you mistype it yourself; just wait.

## Changing or removing the token

- **Change it:** repeat step 2 with the same name `ADMIN_TOKEN` and a new value (Cloudflare offers to edit or replace
  the existing secret). Old tabs are signed out at their next action.
- **Turn the admin page off:** delete the `ADMIN_TOKEN` secret in the same place. The page and its API then answer
  "Not found" again.

## Reported names in puzzle lists and on the leaderboard

After finishing a puzzle, players see the names of others who solved it, and the Leaderboard window lists the top
players. Every shown name has a small **Report** link. Such a report appears on the admin page with the reason
**Offensive name in a puzzle list**, the reported name (as plain text), and where it was shown: **Puzzle <id>**,
**Leaderboard**, or **Daily puzzle <date>** (the list of the fastest solvers of that day's daily puzzle).

- **Remove entry** takes that name off the list at once: for a puzzle, that player's result on that puzzle is deleted;
  for the leaderboard, the player's entry and points are deleted (the puzzles that earned them do not earn them again);
  for a daily puzzle, that player's result of that day is deleted (and no longer counted among the day's solvers).
  All reports about the same entry are marked removed and handled.
- Removing is not a ban: without accounts, the same person can appear again with a new solve under the same name. If
  that becomes a problem, the pending profanity word list (src/names.js, `BLOCKED_WORDS`) is the place to block a
  word for every name.
- To remove someone's puzzle results on request (for example, they cleared their browser and cannot use "Delete my
  puzzle results" any more): ask for the name they used. Find it in a puzzle list or on the leaderboard, report it
  yourself from the page, then remove the entry here.

## Puzzle Rush leaderboards

Below the reports is **Puzzle Rush leaderboards**. Choose the **Mode** (3 minutes or Survival) and the **Period** (this
week, all time, or one of the earlier weeks that are still kept) and click **Show list**. You see every entry of that
board: rank, name, score, the time the run was finished, and a **player code**. The code is the start of a scrambled
form of the player's anonymous token: it tells you which entries are from the same browser, and nothing else.

- **Remove entry** deletes that one entry from the board you are looking at. The same run is usually on two boards (the
  week and all time), so look at both.
- **Remove all of this player** deletes everything that player has, in both modes and all periods. It asks first.
- Removing takes effect at once and cannot be undone. It is not a ban: the same person can play again.
- A name that is only offensive can be removed in the same way; there is no Report link in the Rush lists.

**What the server can and cannot catch.** The server hands out each run and checks every move, the order of the puzzles
and the times, so typing in a score, sending a run twice or solving faster than a person can move does not work. But there
are no accounts, and the game's own solver is in the page: someone who knows how can let it find the moves in the browser
console and send them at a believable pace. Nothing on the server can tell that from a very good player. So look at the
top of the boards now and then, and remove what cannot be true. Things to look for: a score far above everyone else's,
or several new names with very high scores within a short time.

## Good to know

- **Opening a reported game** opens its normal page. A finished game is shown as a replay. A game that is still
  running is shown to you as a spectator.
- **Reports are deleted automatically 90 days** after they were made, handled or not. Taking a game down does not
  delete its reports.
- **Players can delete their own finished games** themselves ("Delete this game" on the result card). If someone asks
  you to delete a game for privacy reasons and cannot do it themselves, ask for the game's link and take it down here.
- The report texts are written by players and may be rude. The page always shows them as plain text.
