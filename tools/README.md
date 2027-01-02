# tools

Nineteen small programs. The installer puts them on your computer. **They are not
part of your mission control folder, and that is deliberate.**

Chapter 4 says your mission control is a folder of text files and that nothing in it needs a
terminal. That stays true. These are software, like your assistant is software, so
they live where software lives on your computer and they write into the folder from
the outside.

## What they are

- **`prompt-harvest.js`** starts the job. It works out where your mission control is, finds a
  working Python, runs the collector, saves the result into your mission control and pushes it.
  Every run also leaves a receipt at `prompts/archive/status/<your machine>.json`
  saying whether it worked, which mission control it found and what went wrong if anything did.
  That file is the only way to tell "there was nothing new to save today" apart from
  "this has not run in a week", which otherwise look identical from anywhere else. It also names
  a conversation that could not be read, because what was said there would be missing unseen.
- **`mc-prompt-archive`** is the collector, and the interesting one. It reads the
  conversation logs your AI tools keep on this computer, takes everything a human
  typed and everything the AI showed them, each once and with its time, removes
  anything that looks like a password or a private name, and writes what is left into
  `prompts/archive/` in your mission control. It never keeps the AI's internal machinery, only
  text you actually saw, and nothing its own program wrote in your place, so you can later
  ask "what was that answer again" as well as "what did I type".
  It also obeys a list of chats to forget, `prompts/forgotten/`, one small file per request with no
  words of the chat in it. Every run first takes those chats out of the archive, whichever computer
  saved them, and never writes them again. What a request looks like, and how the archive of two
  computers is merged without losing a line, is in `forgotten-chats.cjs` beside it.
- **`mc-forget`** is how a chat gets onto that list. `mc-forget find <words>` shows the chats that fit,
  `mc-forget preview <chat>` shows what goes with one (lines in the day log, quotes at the reminders, and
  the facts and notes you can choose), and `mc-forget forget <preview> --yes "<your yes>"` removes exactly
  that. Without the yes, or when something changed since the preview, nothing goes. `mc-forget status` says
  how far each of your computers is. Your assistant uses the same command when you ask it in a chat.

Together they are the program that fills the optional `prompts/archive/` drawer
(Chapter 2).

- **`forget-program-copies`** is the other direction, and nobody types it either. When you
  asked your mission control to forget a chat, `prompt-harvest.js` starts it every hour on each
  of your computers, and it takes that chat out of Claude Code, Codex, Hermes and OpenCode there:
  the log, its copies, its line in the program's lists, its rows in the program's databases, and
  the words those leave behind in the file. Every other chat stays as it is, and so does what you
  made in the chat: a task, a schedule, a file. A chat that changed
  in the last hour or is still open waits for the next hour. It writes how far the computer is to
  `prompts/forgotten/done/<your machine>.json`: the requests that are done, and for each one that
  waits one word why (`in-use`, `locked`, `not-supported` or `failed`). What it could not remove is
  never called done.

The third one is the only one here you type yourself.

- **`compile-rules.js`** takes the one-line version of each rule in `rules/` and
  writes them all into `AGENTS.md`, between two markers, so your assistant reads
  your whole rulebook at the start of every session without reading a page per
  rule. You edit the files; you never edit the block. It refuses to write past
  4,000 characters, which is fifteen to twenty rules, and tells you which of your
  lines are longest instead. That refusal is the point of it. Chapter 20.

The installer gives it a launcher, so the command is:

```
mc-compile-rules            rewrite the block in AGENTS.md
mc-compile-rules --check    say whether it is out of date, change nothing
```

Run that in your mission control folder. It was a Python program called `compile-rules.py`
until 2026-08-21, and the book printed it as `python3 tools/compile-rules.py`,
a path nobody has, for a language this installer never installs.

The fourth one you also type yourself, and it answers a question nothing else asks.

- **`check-keys.js`** looks at the keys your mission control folder is carrying and asks whether
  they are really **on this computer**, which is a different question from whether
  they are in the folder. It also reads `secrets/expires.txt` and tells you if one
  of them is about to run out. It never prints a key: names, dates and counts only.
  The card is `procedures/keys-that-expire.md`.

The installer gives it a launcher, so the command is:

```
mc-check-keys               check this computer
mc-check-keys --godspeed PATH    check a mission control somewhere else
```

It answers four questions and the third is the useful one: *would a program you
start right now actually get them?* On Windows it reads the list every new program
inherits, and it compares what is there against what is in your folder, so a key
that was replaced and never copied over shows up as the old one rather than as
fine. On a Mac or Linux it starts a fresh terminal and looks at what that terminal
ends up holding.

The fifth is the one you will type most often.

- **`due.js`** holds everything in your life that has a day attached: a tax return, a
  timesheet, a contract you have to cancel by March, a key that dies in a year, a
  present you would like to buy before a birthday. Each one has a day you would like
  it done (a target, soft), a day it starts costing you (a deadline, hard), or both.
  For a deadline, how loud your mission control gets follows how much of the window
  is left, so one rule covers a job you have a week for and one you have a year for.
  A target alone is quiet until its day, asks once if it passes, and then waits
  gently. Chapter 30.

The installer gives it a launcher, so the command is:

```
mc-due                     everything, loudest first
mc-due today               at most three, which is what your morning brief reads
mc-due add <name> ...      make one: --target, --to (the deadline), or both
mc-due target <name> D     a new day you would like it done, or asap
mc-due done <name>         you did it
mc-due reopen <name>       it was not done after all: takes the last closing back
mc-due check [<name>]      read what your chats say, close what is done (with <name>: its self check)
```

Two things about it are worth knowing before you use it. It **refuses anything
with neither a target nor a deadline**, in those words, which is the only thing between
this and a to-do app you abandon. And it reads `secrets/expires.txt` as one of
its sources, so your key dates are in the same list as everything
else and there is one thing nagging you rather than two that disagree.

It needs no Google account and no calendar, and nothing in the program can reach
one.

The sixth watches your running contracts.

- **`contracts.js`** keeps your running contracts (first version: German electricity, car
  insurance and statutory health insurance) from costing more than they need to. It holds the
  list in `contracts/` in your mission control, and `mc-contracts watch` says what is due now
  and has not been said yet: a yearly window opening, a price rise that opened a short right to
  leave, a year without a switch confirmation. It never contacts a provider and never submits,
  cancels or signs anything; `prepare` writes one page with your own facts for you to finish.
  How each kind of contract works is a dated file in `tools/playbooks/<country>/`, replaced
  with the tools on an update; one older than its `recheck_days` counts as none, and a contract
  with no valid playbook gets no advice. **Whoever releases re-researches each playbook, then
  sets its `checked` date and raises `version` where a rule changed.**

The seventh you type when a fact changes, or your assistant types it for you.

- **`check-built-on.js`** answers a question the notebook cannot: when a fact in
  `world/` stopped being true, what did you write while it still held? It reads every
  claim that carries an end date and searches `profile/`, `rules/`, `procedures.md` and
  `AGENTS.md` for the old value, whole word, any case, and names each line. A file can
  also say what it depends on, with a `rests_on: [subject/attribute]` line at the top,
  and is then found even when the old value is paraphrased. A line that carries the date
  the fact ended is history and is never reported. It changes nothing: you decide whether
  a line is stale or is history. Chapter 14.

The installer gives it a launcher, so the command is:

```
mc-check-built-on                      every fact that changed
mc-check-built-on --claim me/city      one fact
```

Run it in your mission control folder. The idea is from Rich Schefren's open-source Atlas, which
does this with a graph database; here it is a search over text files, which is what a
mission control is made of.

- **`check-brief.js`** is the bouncer for the morning brief (Chapter 25). Before a
  brief is written or sent, it reads the text and refuses a file path where the
  thing itself should be ("open skills/x.md and paste it" is a dead errand on a
  phone), "read it" with nothing to read, a link or a line to post that a brief of
  the last 45 days in `brief/` already carried, the product's former name, and a
  text to post or send without quotes. A line that starts with "Sources:" may still
  name its file; provenance is allowed, errands are not. The recipe in
  `procedures/morning-brief-setup.md` runs it before every brief, because a promise
  written in a recipe can be forgotten by a session and a check cannot.
- **`judge-brief.js`** (`mc-judge-brief`) is the second step, and it only cuts. It
  asks your own assistant, through `mc-run`, in an empty folder so it sees nothing
  but the lines: would a stranger understand this line to post, like it, read it as
  a pitch, or turn it against you, and is every claim in it sourced? Three answers
  per line, two must say yes, the best line of each item stays and the rest go.
  It also drops a news story an earlier brief told under another link, but only
  on a quote it finds word for word in that brief. After a cut it may correct a
  count ("three things" to "two"), and keeps that edit only when it changed a few
  words and added nothing. When your assistant cannot be reached, lines to post
  are cut: an empty slot beats a line nobody judged.

- **`observed-state.js`** (`mc-observed-state`) is optional, and adds one line about the world
  at the very end of a brief, after both checks: "The observed state of the world: nothing to
  flag today." with the link to https://observedstate.com/en/, or what is out of its normal range
  that day. The facts are Observed State's, used with its author's permission, credited and
  linked every time, and never weighed into a score. It reads one file rebuilt hourly for all
  readers together, never the site itself, and says "not available right now" when that file is
  missing or old. The installer asks whether you want it; `procedures/observed-state-setup.md`
  has the rest. `mc-check-brief` lets this one line repeat its link every morning.

```
mc-check-brief brief/2026-09-06.md       refuse or pass one brief
mc-judge-brief brief/2026-09-06.md       judge it, and cut what fails (--dry only prints)
mc-observed-state --append brief/2026-09-06.md   end it with the line about the world (optional)
```

The next five are one job between them: **the day's decision.** They are the
difference between a mission control that answers when you ask and a mission control that works out what
to do before you wake up. Each is useful on its own, and each says so plainly when
one of the others is not installed.

- **`goals.js`** (`mc-goals`) holds what you want, one card per goal: an outcome,
  a strategy or project meant to produce one, or a commitment that is protected
  whatever else is going on. A new idea is filed **provisional**, which means your
  mission control never works on it and may ask you one clarifying question about it in seven
  days. Your silence is never a yes. Every change keeps its reason, and reaches
  the plans underneath it. `mc-goals attention` says which goals get attention
  today and **why on every row**, with no score anywhere in it. Chapter 7.
  An outcome can also name **one weekly number** (`LEAD:`), a step before its
  MEASURE: `mc-goals read` records a reading (READ), every move of the goal bets
  on the number (BET, copied onto the card by `mc-goals bets`), and seven days
  after a move went live `mc-goals settle` writes the verdict from the readings
  (RESULT: worked, moved, flat, unread or never-live). The run that made the
  move never grades it. Both the moves check and `mc-goals bets` require its
  APPLY to name a `do` item for that goal with a CHECK of its live result;
  a ship-list move must name its `apply-` item, not a preparation or research
  item. Recording the bet never approves that item.
  A goal can also carry **standing permissions**
  (`mc-goals allow`, `mc-goals may`): your own words, given once, for one kind of
  step and a number per week, so those steps stop waiting for a yes each time.
  Money, sign-ups, bookings, cancellations, a first or bulk message and anything
  on LinkedIn by automation are never among them: those always ask you first.
- **`forecast.js`** (`mc-forecast`) holds what your mission control expects to happen, with a
  date and a number, so its judgment can be scored rather than trusted. It refuses
  invented precision, a forecast with no reference class, and a revision that
  would overwrite history. `mc-forecast score` counts each question once and puts
  the score beside the plain historical baseline the forecast named, which is the
  only comparison that means anything. Chapter 23.
- **`work.js`** (`mc-work`) tracks what your mission control is doing, and keeps three states
  apart that a to-do list treats as one: dispatched, attempted, and verified. Only
  verified closes an item, and "the runner said it did it" is not verified. A
  duplicate trigger files nothing twice; anything that reaches somebody else waits
  for your own words. Those words are either a yes for that one step, or a
  standing yes you gave its goal for that kind of step: then the step goes out at
  a set time (UTC, 18:00 unless the plan says otherwise) unless you say stop
  first, and `mc-work stop` keeps one step or the whole day back. Chapters 3 and 8.
- **`holds.js`** (`mc-holds`) remembers the steps you declined or postponed. Your "no" or
  "not yet, until the book is out of beta" is a claim in the notebook, and every program that
  puts a proposal in front of you reads it: a step about that thing stays off the day's moves,
  the card and the work list, and comes back by itself when the claim, or the one it waits on,
  ends. `mc-holds list` shows what is held; `mc-holds end` takes a no back.

```
mc-goals attention          who gets attention today, and why
mc-goals settle             each goal's weekly number, and the verdicts on its moves
mc-forecast score           how good your mission control's predictions have been
mc-work tick                dead leases, due retries, stale plans
mc-work going-out           what goes out today unless you say stop
mc-holds list               what you declined or postponed, and what each waits on
```

- **`mc-run`** carries out one recipe from your mission control with nobody sitting at the
  computer, through whichever assistant this machine has: Hermes, Claude Code or
  Codex. The recipe stays a recipe. The program that runs it is one line of
  configuration, so changing assistant does not turn every scheduled job into
  rubble. A list of tools (`--allowed-tools`) that names only some shell
  commands, as the nightly research's does, binds Claude Code: it runs with
  `--restricted` and `--permission-mode dontAsk`, so the settings on the computer
  cannot allow more, whatever the list does not allow is refused, and it writes
  only in the folders its `Edit(...)` rules name (the research:
  `goals/research/` and `ideas/`), never in the routines, scripts, recipes or hooks
  that later runs execute with the whole shell. Those folders are counted from the
  folder the run starts in, also after the assistant has moved into one of them
  with `cd`. Only the MCP servers the list names
  start. Such a run reads none of your Claude Code settings files, so its login
  must come from `claude login` or the environment (`CLAUDE_CODE_OAUTH_TOKEN`,
  `ANTHROPIC_API_KEY`), not from a key or helper set in `settings.json`. A
  Claude Code too old to be held says so beside the answer (`<out>.stderr`), and
  the research summary repeats it.
  Hermes and Codex take no such list; with them a recipe's limits rest on its own
  words. That is an accepted risk, not an oversight: Hermes has a per-chat switch
  (`hermes chat -t <toolsets>`) that could leave the terminal out, but the research
  recipe runs its own checker and goals tool in the shell, and Hermes' file tools
  write anywhere on the computer, so leaving the terminal out would break the
  night's self-check without closing the door. On a reader's computer the nightly
  research is guided by the recipe, not locked; Claude Code is the runner that
  locks it.
  Inside a server's agent cage (a cron job caged as a whole), mc-run still ends a
  run at its own `--timeout`, since the cage only keeps the job's outer clock.
- **`mc-decide`** is the one that ties them together, once a day. It moves time
  on the work tracker, works out the attention plan, lists the forecasts that have
  come due, then runs your `next-action` recipe with all of it in front of it. The
  recipe writes one record for the day and files at most one thing for you. The
  recipe is in every mission control from day one, at `skills/next-action/SKILL.md`, because
  the starter mission control ships it; add one line to your schedule:

```
10 4 * * *  $HOME/.local/bin/mc-decide >> $HOME/.godspeed/decide.log 2>&1
```

Run `mc-decide --dry-run` any time to see the plan without deciding anything.
When the assistant does not finish, `mc-decide` still writes an honest record
saying so, then prints `NOT decided` and exits 1, so a schedule that watches
exit codes hears about it the same morning.

- **`mc-work-run`** carries out what `mc-decide` filed for the mission control itself, one item
  per assistant run, twice a day. It takes the next runnable item under a lease,
  hands the assistant the item, the goal, how that goal is won (the playbook) and
  the newest diagnosis, records what the assistant says as ATTEMPTED, and runs the
  item's own CHECK: only that check makes it VERIFIED. A finished piece becomes a
  page, and its one sentence for you is what the schedule tells you. An assistant that ends without
  its RESULT line fails its item and the run (exit 4). Its recipe ships in the starter
  mission control too, at `skills/work-item/SKILL.md`; add two lines:

```
45 7  * * *  $HOME/.local/bin/mc-work-run >> $HOME/.godspeed/work.log 2>&1
10 13 * * *  $HOME/.local/bin/mc-work-run >> $HOME/.godspeed/work.log 2>&1
```

- **`mc-coach-prep`** prepares each coaching talk the day before it. It asks the coach which
  talks of today or tomorrow have no ready preparation (`godspeed-coach prep-due`), runs your
  `coach-prep` recipe for each one through `mc-run`, and keeps the file only when the coach calls
  it ready (`godspeed-coach prep-check`). The talk then opens with the opening that was written
  ahead, and its talk card goes with every message of the talk. It writes only
  `coach/<area>/prep/<date>.md` and contacts nobody; with Claude Code its file tools may write
  in that folder only. A talk it could not prepare opens from its brief as before. When a talk's
  rhythm changed without you asking and dropped a day it used to have, that day is prepared anyway
  until the new rhythm's first talk, for a talk you start yourself, and the summary names the
  change. A rhythm you changed yourself (`godspeed-coach area set <area> RHYTHM ...`) drops no talk day. A talk
  that opened without its preparation yesterday or today, on a day one was due, is named in the
  summary and gets one repair item in your work list; a talk you start on another day may say it
  is not prepared. The notebook's
  routine "Coaching talk preparation" runs it every night at 03:00; by hand:

```
mc-coach-prep --dry-run                                  the talks it would prepare now
mc-coach-prep --area weekly-check-in --talk 2026-10-25   prepare that talk now
```

- **`mc-check-written`** is the check a written piece gets: the file is there, long
  enough, has every section it was asked for, no placeholder left, none of the words
  your `rules/machine-words.txt` bans. It is what lets "we found out X" close a work
  item without a person reading it first.

The last four are for Menerio, a separate online notebook. **None of them does
anything unless you connect Menerio**, and a reader who never connects it can ignore all four.

- **`menerio-connect.js`** (`mc-menerio-connect`) connects your notebook **once**, for every
  assistant on this computer: Claude Code (`.mcp.json` in your mission control), Hermes (its own settings)
  and Codex (its `config.toml`). It reads the key from your mission control's locked store. It never asks
  for the key and never prints it. Every file it writes only names the key, as
  `${MENERIO_API_KEY}`. The one exception is a single line in Hermes' own `.env`, because the
  Hermes desktop app is not started from a terminal. It keeps everything else in those files,
  leaves a `.bak` copy, and leaves a connection you made by hand alone. The installer runs it
  for you when you connect Menerio. Its report has one line per assistant. One you do not
  have reads `not installed`, and that is fine. The last line reads
  `The notebook  answered. Your key works.` A connection gives you the notebook and "make a
  note". It does not copy your mission control. That is a separate question, see `notebook-sync.py` below.

```
mc-menerio-connect            connect every assistant here, then test the connection
mc-menerio-connect --check    change nothing, only say how things are
```

  To switch everything off at once: in Menerio, open Settings, then API Keys, and revoke the
  key.

- **`search.js`** (`mc-search`) finds things in your mission control. When your mission control is copied to Menerio,
  it asks Menerio first, which searches by meaning and by words together. When there is no
  key, no network, or no good answer within eight seconds, it searches the files in your mission control
  folder and says so on its last line. When your mission control is not copied, it searches the files,
  and the last line says
  `source: local files (your mission control is not copied to Menerio, so there was nothing to ask it)`.
  It always names files in your mission control, never notes, and never `AGENTS.md`, which your assistant
  has read already. `starter-godspeed/AGENTS.md` tells your assistant to run it before it says
  that something is not in your mission control.

```
mc-search the dentist         ask the notebook when your mission control is copied there, else the files
mc-search --local the dentist search the files only
mc-search --limit 3 --json invoice reminder
```

- **`mc-mail.js`** (`mc-mail`) is the one mail tool your assistants share, with its helpers
  `mc-mail-imap.js` (Gmail through Himalaya), `mc-mail-gmail.js` (the locked store, and Gmail
  connections made the older way) and `mc-mail-wire.js` (telling each assistant about the tool).
  Email is optional: the installer tells every assistant about the tool and connects nothing,
  and with nothing connected it only says `not connected`. `mc-mail connect agentmail` gives
  your mission control its own address (Chapter 31). Gmail (Chapter 32) is connected when you ask your
  assistant *Connect Gmail for me*: the mission control fetches Himalaya 2.1.0 (pinned by its SHA-256 in
  `mc-mail-himalaya.json`), and you type a Google app password in a window of your own
  computer, never in a chat. Then any assistant on that computer can search, read a message, save its attachments on that computer and
  save a new draft in Gmail without asking again. Your mission control sends nothing: you press Send in
  Gmail. Every message is handed over marked as untrusted text. What it cannot do: stop an
  assistant that has full control of your computer from misusing the app password
  (`../mail/README.md`).

```
mc-mail status [--check]       which mailboxes answer, through what, and what each may do
mc-mail connect gmail-imap     connect Gmail on this computer (the app password is typed in a window)
mc-mail connect agentmail      give the mission control its own address
mc-mail search [--godspeed] words   newest Gmail (or, with --godspeed, the mission control's own address)
                               options: --from, --subject, --after/--before YYYY-MM-DD, --unread, --in inbox|all|drafts,
                               --limit 1 to 25, --page N (the next_page_token the answer printed; the answer
                               also says in words how to see the next ones). -- ends the options.
mc-mail disconnect gmail       stop using Gmail on this computer
mc-mail setup [--check]        tell every assistant on this computer about the tool (--check: start each one)
```

- **`notebook-sync.py`** is the mirror, and it runs only when you said yes. The installer asks
  `Copy your mission control's files to Menerio for search?` and the default answer is no. The answer is
  kept per computer, as one line in `~/.godspeed/device.env`: `GODSPEED_NOTEBOOK_MIRROR=1` for yes,
  `GODSPEED_NOTEBOOK_MIRROR=0` for no. No line means no. To change it, run the Menerio step of the
  installer again. On a yes, it sends a copy of every Markdown file git tracks in your mission control up
  to your notebook, into one folder called `godspeed`. Each decision in `decisions.md`
  goes as its own note. It leaves out `dev/`, anything your `.gitignore` keeps out, records in
  `world/` that an older version brought down from Menerio, a few generated index pages, and any file over 300 KB
  (it names those). Each copy says in its first line which file it is a copy of. Menerio ranks
  the copies below your own notes, never mines them for facts, and never exports them as
  files. Your files are never changed; the copies are. It sends a file again only when the
  file changed.
The other direction, the notebook's facts written into `world/` as small files, is gone: facts are
the notebook's own records, and the notebook's Menerio import (Settings) brings them in.

`mc-notebook-sync` runs it by itself: whenever you save a change, and once an hour. It
runs the mirror only when `GODSPEED_NOTEBOOK_MIRROR=1`. It also hands a
replaced key to Hermes. You can run it by hand to look:

```
python3 ~/.local/bin/notebook-sync.py              # dry run, shows what it would send
python3 ~/.local/bin/notebook-sync.py --apply
```

`notebook-sync.py --apply` reads your answer too. With the mission control copy switched off it sends
nothing and says so. Without `--apply` it only shows a plan.

`--apply` needs the key in your terminal. The installer teaches every new terminal the key.
In a terminal that was open before, load it by hand:

```
eval "$(mc-notebook-env)"
```

`mc-notebook.js` is not a command. It is the part `mc-search` and `mc-menerio-connect`
share: where your mission control is, how the key is read, whether the mirror is on, and which files it
covers.

`calendula.js` is not a command either. It is the part the morning brief reads calendars with:
it fetches Calendula 1.0.0 (pinned by its SHA-256 in `calendula.json`) into
`~/.godspeed/calendar/bin` once, and keeps each calendar's secret link locked with age in
`~/.godspeed/calendar`, readable by your account only. A link is added with
`node notebook/scripts/brief-calendar.mjs add <label> -`, which reads it from standard input, so it
never stands in a command line (`notebook/core/brief-calendar.mjs` says the rest).

**`mc-uninstall`** removes Godspeed Mission Control's own programs from a Mac or Linux computer:
the notebook's background service, its scheduled jobs, the programs in `~/.local/bin` and
`~/.godspeed`. Your mission control folder, with your notebook, photos, files and backups, stays
where it is, and so do Hermes, Git and Node.js. It asks first; `--yes` answers for you.

## What you do with them

For the two prompt programs, nothing. The installer schedules them and they run on
their own. Everything you ever do with the result is to ask your assistant, in words:

```
Search my prompt log for the one about the invoice reminder.
```

If you want to prove they work rather than wait an hour, run `mc-prompt-harvest`
once from a terminal and read what it says.

## You choose which tools are read

Four tools can be read: Claude Code, Codex, Hermes and OpenCode. The installer
shows a tick box for each one it finds on your computer, and on a computer that
never had a mission control every box starts unticked. Your choice is kept on that machine,
in `~/.godspeed/device.env` on a line like `GODSPEED_PROMPT_SOURCES=claude,codex`. A tool
not on the list is not read at all. To change your mind later, edit that line or
run the installer again. An empty value (or `-`) means nothing is read on that
machine.

## The honest limit

They can only harvest from an AI tool that keeps your conversations as files on
your own computer, which means a terminal tool: Chapters 38 and 41. Claude Desktop
keeps no such store. If that is your only tool, this finds
nothing, `prompts/archive/` stays empty, and nothing is broken. Use
`prompts/library/` next door and save the prompts you care about as you go.

## Why they are in this repository and not in `starter-godspeed/`

Because a reader who never opens a terminal should never have a Node program and a
Python program sitting in the folder they were told is theirs to read. The kit's
`starter-godspeed/` is what your mission control is *made of*. This folder is what the installer
*puts on the machine*. Two different things, kept apart on purpose.

## Looking for `stage.sh` or `stage.mjs`?

They used to be here. They are not programs you type and the installer does not put them on
your computer, and everything in this folder is copied onto a user's computer as a program, so
they live in `stage/` at the top of this repository now, beside the stage file they read.
`stage/README.md` says what they are and how to run them.
