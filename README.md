# BuzzOff

A self-hosted quiz show for a room full of friends. One person hosts from a
laptop, the game goes up on the TV, and everyone else plays from their phone by
typing a four-letter room code. No accounts, no app.

It plays a full show out of the box: two trivia boards with a hidden wager on
each, a written final everyone bets on, and a head-to-head Fast Money decider.
The format is modelled on the episode structure of Ludwig Ahgren's *Mogul
Money* (see [docs/RESEARCH.md](docs/RESEARCH.md) for what was verified and what
is BuzzOff's own choice), but nothing is hard-coded to it: rounds, buzzer rules
and scoring are all configuration.

## Run it

```sh
cp .env.example .env && chmod 600 .env
# set POSTGRES_PASSWORD and BUZZOFF_ADMIN_PASSWORD in .env  (openssl rand -hex 24)
docker compose up -d --build
```

Open `http://<server>:3210/host`, sign in with `BUZZOFF_ADMIN_PASSWORD`, and
press **New game → Create game**. A starter pack (14 categories, 12 surveys) is
installed on first boot so there is something to play immediately.

`.env` holds only what the server needs before it can read its own settings:

| Variable | Default | What it does |
|---|---|---|
| `POSTGRES_PASSWORD` | required | Database password. Letters and digits only; it is embedded in a URL. |
| `BUZZOFF_ADMIN_PASSWORD` | empty | The host password a **new** server starts with. Read once; after that the password is changed in Settings. **Empty means the server starts open: anyone who can reach it can host, read every answer and set the password.** |
| `BUZZOFF_PORT` | `3210` | Port published on the Docker host. |
| `TRUST_PROXY` | `1` | Reverse proxies in front of the app: `0` if exposed directly, `1` behind one proxy, `2` behind Cloudflare *and* a local proxy. Rate limits are per client address, so a value that is too low lumps every player together. |

Everything else is under **Settings** in the app (`/host/settings`) and takes
effect the moment it is saved, with no restart:

| Setting | Default | What it does |
|---|---|---|
| Players' address | empty | Address players type, e.g. `https://buzz.example.com`. Shown in the lobby and in the QR code. Empty uses whatever address the TV was opened with. |
| Default format | last played | The format the New game page opens on. |
| Keep idle / finished games | 24 h / 6 h | How long a game nobody is touching stays on the server. |
| Largest file | 25 MB | Largest image, audio or video file a question may use. |
| Let players see the leaderboard | off | Off: only the host sees the standings. On: a Leaderboard link appears on the join screen and anyone who can open the address can see players' names, results and statistics. |
| Host password | from `.env` | Changing it needs the current one and signs every device out. |
| Sign-in lasts | 30 days | How long a device stays signed in as host. |

The same page lists the devices signed in as host and keeps an activity log of
sign-ins, password changes and settings changes.

**Upgrading from a version configured through `.env`:** nothing to do. On the
first start, `BUZZOFF_ADMIN_PASSWORD`, `PUBLIC_URL`, `ROOM_TTL_HOURS` and
`MAX_UPLOAD_MB` are copied into the database; from then on they are ignored and
can be deleted from `.env`. Hosts sign in once more, because sessions changed.

**Lost the host password?** Run
`docker compose exec buzzoff node apps/server/dist/index.js reset-admin-password`,
then `docker compose restart buzzoff`. The password is removed (or goes back to
`BUZZOFF_ADMIN_PASSWORD` if that is set) and every device is signed out.

**Behind a reverse proxy** (Nginx Proxy Manager, Caddy, Traefik): forward to
port 3210 and enable WebSocket support. BuzzOff uses WebSockets only. It does
not fall back to long-polling, because polling adds jitter to buzz timing, so
the proxy must pass `Upgrade` requests through.

## Play a game

1. **Host:** `/host` on a laptop. Pick a format and a pack, create the game.
   The console opens with the room code.
2. **TV:** open `/tv/CODE` on the screen everyone can see (the console has an
   *Open TV* button) and press **Full screen** in its bottom corner, or F. The
   button hides itself once nobody is at the mouse. Clicking it also turns the
   sound on: browsers will not play any until someone has interacted with the
   page. Behind the game the TV draws a lit studio floor that follows the show:
   the lights change with each part of it, and a buzz, a right answer or a new
   arrival sends a ripple out from under that player. A screen that cannot
   keep up with it draws it smaller, then holds it still; **Stage lights**
   beside the full-screen button, or L, turns it off. The TV then plays
   BuzzOff's theme between rounds, a quiet pulse while a question is live and
   thinking music during the written final, and falls silent whenever someone
   is answering. **Background music** in the console's sound panel turns it
   off and on.
3. **Players:** go to the address on the TV, enter the code (or scan the QR),
   pick a name and avatar, and tap **I'm ready**. The show can start once
   everyone whose phone is connected has; a phone that has dropped out does
   not hold the room up.
4. **Introduce the round.** The TV shows the round's title card and its
   categories. On the console, hold a category's title to read its
   description, and press **Reroll** beside one the room does not fancy: it is
   swapped for another from the pack at random and the rest stay put. **Or
   choose from the list** swaps it for one you name instead. Undo takes a swap
   back. Space begins the round.
5. **Roll for the first pick.** When the first board begins, every phone shows
   a die. Players tap to roll, the dice land on their phones and on the TV, and
   the highest roll gets the board; tied players roll again on their own. The
   roll is not timed: it waits for everyone, and **Roll for everyone still to
   roll** on the console (or Space) rolls for anyone who is not going to.
6. **Players call the question, you select it.** Whoever has the board says a
   category and a value out loud ("Movies for 300") and you click it on the
   console. Phones show the board and whose pick it is, but only the host can
   put a question in play. A player can hold a category on their phone, on the
   board or while a question is up, to read its description; nothing is sent,
   so the game carries on. A correct answer takes the board. Buzzers open the
   moment you select it, with a 30-second question timer; **+10 s** and
   **Stop clock** are next to it if you need longer. When someone buzzes in,
   the question disappears from the TV and every phone while you judge the
   answer (you still see it, with the answer). If they are wrong it comes
   back for everyone else, with the timer carrying on where it stopped.
   If an answer is disputed, **Check answer** looks it up without leaving the
   console: it shows what Wikipedia says about the answer on the card, or any
   answer you type in, with a link to search the web for the question. (The
   server asks Wikipedia, so it needs to be able to reach the internet.)
7. **Run the show from the keyboard.** The next step is always on the space
   bar: start, begin round, back to the board. It is never anything else, so
   pressing it out of habit cannot repeat whatever you last clicked. `C` and
   `X` rule an answer correct or incorrect, `R` reveals an answer nobody got,
   `U` undoes the last step, `P` pauses, `?` lists the shortcuts.
8. **Reveal Fast Money a question at a time.** When the contestants have
   answered, check the matches on the console, then press Space once per
   question. Each answer goes up, its points follow a beat later, and then the
   next contestant's answer to the same question, on the TV, the phones and
   the console together. It stops before the next question so you set the
   pace. Space again skips a wait, `P` holds the reveal where it is, and `U`
   takes the whole question back.
9. **Play again.** When the show is over, **Play again** on the console starts
   the next game in the same room: the same code, the same players in the same
   seats, scores back to zero and new questions. Every phone goes straight
   back to the lobby, so nobody scans or joins again; they tap **I'm ready**
   and you start. **Change format or packs** does the same after a stop at the
   setup page. Hosting a brand-new game instead makes a new room that everyone
   has to join from scratch, so the dashboard and the New game page offer the
   room you already have first.

Questions do not come round again until they have to. The server remembers
when each category, question and survey was last played, in any room, and deals a
new game (or a reroll) what has never been played first, then what has rested
longest. A category that holds several questions at the same value is dealt one of
them, the one that has rested longest, so the same category comes back with
different questions. A category you swap out waits its turn like one that was
played. What you hand-pick is dealt whatever its history.

Things that go wrong at a party, and what to do:

| Situation | What to do |
|---|---|
| Wrong ruling, wrong question, fat-fingered anything | **Undo** (`U`). The last 40 host steps can be unwound. |
| The dice roll is taking too long, or you want to skip it | **Space** rolls for everyone who has not. Or click a player and *Give control of the board*. |
| Start is greyed out | Someone has not tapped ready; the console names them. Remove them from the player list if they are not playing after all. |
| A buzz is disputed | **Re-do the buzz** discards it and opens the buzzers again for everyone still in. |
| A question was bad | **Cancel question** takes back any points from it and puts it back on the board, as if it had never been picked. It is not a hint: questions have none. |
| A score needs correcting | `−` / `+` next to the player, or click the player to type a score. After the game has ended this corrects History and the leaderboard too, including who won (unless a Fast Money decider settled that). |
| Someone forgot to save their final answer | Nothing to do. Answers are saved as they are typed, within half a second, so what they had written when the clock stopped is what counts. |
| A phone dies or a browser closes | Reopening the page puts them straight back in their seat. So does opening the site's front page: it shows the room they are in. |
| Someone switches to a different phone | They join again under the same name; you get a prompt to let them take over the seat. |
| The server restarts mid-game | The game comes back **paused** with scores and seats intact. Resume when ready. |

## The leaderboard

Every finished game is kept in **History**. The **Leaderboard** page adds
those games up into all-time standings: games played, wins and win rate, total,
average and best score, how many judged answers were right, and how each
player does on the buzzer. Tap a player for their full record and latest
games.

- **Nobody registers.** The first time a phone joins a game the server gives
  it a cookie, and from then on that phone is the same player whatever name or
  avatar is typed. The cookie holds a random key and nothing else; it is not
  readable by scripts and is only ever sent to this server.
- **New phone, cleared browser, private window?** That starts a new entry.
  Open either entry on the host's Leaderboard page and merge them; a merge can
  be undone from the same place. Games from before this feature are matched by
  name, and can be separated the same way if two people shared one.
- **What counts.** Any finished game with two or more players in which
  something was played. Playing alone is practice. A win needs someone to
  beat: when everyone finishes level, nobody is credited with one. Every
  member of a winning team gets the win.
- **How it is ranked.** By wins, with win rate breaking ties, and players who
  are level share a rank. The other orders are win rate, points, accuracy and
  buzzer. Rates only rank players with enough behind them (3 games, 10 judged
  answers, 10 buzzes, or as many as the busiest player has while the league
  is new); everyone else is listed underneath. Points are shown but formats
  score differently, so they say more about how much someone plays than how
  well.
- **Corrections.** The standings are worked out from History, not stored.
  Remove a game from History and it stops counting; undo the end of a game and
  it never counted.

Only the host sees the leaderboard unless *Let players see the leaderboard* is
switched on in Settings.

## On phones

The join screen and the controller are fixed, single-screen layouts: the page
itself never scrolls. Each screen is sized from the part of the display that
is actually visible, so it adapts to browser bars appearing and disappearing,
notches and home indicators, a phone turned on its side, and the on-screen
keyboard (the field you are typing in and its button stay above it). The only
things that scroll are long lists, such as a scoreboard with many players, and
they scroll inside their own area with your row pinned in view.

Adding BuzzOff to the Home Screen (Share → *Add to Home Screen*) opens it as a
full-screen app with no browser bars at all, which gives the buzzer the most
room. Every page, the host's console and dashboard included, keeps its bars and
buttons clear of the status bar, the Dynamic Island and the home indicator, in
either orientation. On iPhone the buzzer gives a light haptic tick where Safari allows it;
Android phones vibrate.

## Buzz timing: what the numbers mean

After each buzz the screens show a line per player, for example:

```
Matthew   327 ms   first
Daniel    355 ms   +28 ms
Jake      411 ms   +84 ms
```

These are **server-recorded times**: the milliseconds between the server opening
the buzzers and the server receiving each buzz, on the server's monotonic
clock. They are not reaction times. Each one includes the time the "open"
signal took to reach that phone and the time the buzz took to travel back, so
a player on a slow connection is at a real disadvantage that the number cannot
separate from slow thumbs.

- The winner is the first buzz the server receives. Exact ties (same
  millisecond) go to the one processed first.
- The first buzz takes the floor at once. For a short **grace period** after
  it (300 ms unless the rules say otherwise) the other buzzers stay live, so
  that anyone a split second behind is recorded and ranked with their gap
  instead of being shut out. A buzz in the grace period never wins.
- Phones never send a timestamp, so there is nothing for a client to forge.
- Each player's **ping** is shown separately, on their own phone and on the
  host console. It is the round trip measured *by the server*; a client can
  make it look worse by answering slowly but never better.
- For remote games the host can have buzzes **adjusted for ping**: they
  are collected for a short window (150 ms by default) and ranked after
  subtracting half of each player's measured ping, capped at 150 ms. This
  narrows the gap between good and bad connections. It is an estimate, because pings
  fluctuate and are not symmetric, and the screens label adjusted times as
  adjusted. On a shared Wi-Fi network, leave it off.

## Formats and rules

Built-in formats: **The Full Show**, **Classic Trivia**, **Quick Play**,
**Jackpot Finale** and **Survey Night**. Any of them can be customised on the
New game page and saved as your own format. The options:

- **Rounds:** any sequence of *trivia board*, *final* (everyone wagers on one
  written-answer question) and *Fast Money* (survey questions against the clock).
- **Buzzers:** they open by themselves when a question is selected. The rules
  cover the question timer (30 seconds by default) and the answer timer;
  whether a wrong answer opens them again for steals; whether the same player
  may buzz again; and the penalty as a percentage of the question's value.
- **Fast Money:** who plays (leader, top two, everybody at once), time per
  turn, duplicate blocking, reveal between turns or side by side at the end,
  and what is at stake: points added to scores (optionally with a target and
  bonus) or a *decider* in which the higher survey total wins the game outright.
- **Teams, late joining, eliminations** at the end of a round.

## Question packs

`/host/packs` is the editor. A pack is a pool of trivia categories and survey
questions with no rules attached, so the same pack works for any format; the
New game page tells you whether the packs you picked have enough content.
Trivia questions can carry an image, audio or video (uploaded or by URL), accepted
alternative answers and private host notes. A question may run to 600 characters
and its answer to 300: the TV sets a long one in smaller type so that all of
it is on the screen, and a phone lets it scroll inside its card. Packs export
to and import from a single JSON file (`*.buzzoff.json`).

A category is a pool, not a fixed column. It can hold up to 60 questions, several
at each value, and a board takes one question at each of its lowest values. Write
four 100s, four 200s and so on, and the category plays four games before a
question repeats. A pack holds up to 400 categories and 400 surveys. (A pack file
and the code call a trivia question a `clue`; on screen it is always a question.)

**Packs kept as files.** Every `*.buzzoff.json` in the `packs/` folder is part
of the Docker image, and the server loads each one when it starts, under an id
taken from the file's name. It is written to the database again only when the
file has changed, so to change what is played you edit the file and run
`docker compose up -d --build`. Such a pack is the file's, not the editor's:
the Packs page shows it, exports it and duplicates it, but will not save over
it or delete it (duplicate it to work on a copy). Remove the file and the pack
stays, as an ordinary editable one. Games already created keep the questions
they were dealt. Outside Docker, set `PACKS_DIR` to the folder to get the same.

`packs/buzzoff-the-lot.buzzoff.json` is every question BuzzOff has, in one
pack, loaded that way: 110 categories, each with at least
twenty questions and four at every value, over 2,200 questions in all, and 71
surveys. That is ten full shows before a category comes round again, about
forty before a question does, and fourteen before a survey does.

Every survey stands for a hundred people: its answers add up to 100 points,
and an answer's points are how many of the hundred gave it. Where a published
poll asks the same thing (YouGov, Gallup, Ipsos and the like), the points
follow it; where none does, they are an estimate of how people would answer.
They are not the results of a poll BuzzOff ran. A survey asks what people do,
like, think or say. Questions whose answers are settled by facts or by the
language (the five largest of something, the rest of a phrase, a rhyme) belong
on a trivia board instead, and are not in the pack's surveys.

Typed Fast Money answers are matched against the survey after normalising case,
accents, punctuation, filler words and plurals, then allowing a small typo, then
looking for an accepted phrase inside the answer. A number is never taken for
a different number: "9 times" does not count as "8 times". Inexact matches are flagged
"close" on the host console, and the host can change any match before or after
it is revealed.

## Develop

```sh
npm install
npm run dev          # API on :3210, web app with hot reload on :5173
npm test             # engine unit tests + server integration tests
npm run build && npm run test:e2e   # real browsers: host, TV and three phones
npm run typecheck
```

Without `DATABASE_URL` the server keeps everything in memory, which is what
development and the tests use. `npm run test:e2e` needs Playwright's browser
once: `npx playwright install chromium`. To run the store tests against a real
Postgres as well as the in-memory one, give them a throwaway database server:

```sh
docker run --rm -d -e POSTGRES_PASSWORD=test -p 127.0.0.1:55439:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55439/postgres npm test
```

```
packages/shared   types, validated contracts, and the game engine (pure functions)
apps/server       HTTP API, Socket.IO, rooms, persistence
apps/web          React app: join, phone controller, TV, host console, pack editor
e2e               Playwright tests
docs              research notes and architecture
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the pieces fit, the
state machine, the security model, and how to add a game mode.

## Third-party material

No code, artwork or audio from any other project or show is included. Sounds
and music are synthesised in the browser, and the tunes are BuzzOff's own. Fonts (Bricolage Grotesque, Figtree, JetBrains
Mono) are bundled under the SIL Open Font License. Runtime dependencies are
permissively licensed: React, Express, Socket.IO, pg, zod, multer, compression, qrcode
and three.js under MIT, wouter under the Unlicense. Survey points are informed by published
polls where one exists and estimated otherwise; no poll's wording or data is reproduced.
