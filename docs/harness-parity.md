# The same decision, three assistants

`mc-decide` runs your `next-action` recipe through whichever assistant is on the machine. This
page records what happened when the same recipe was run through each of them, on the same starting
folder, so that "it works with any of the three" is something somebody measured rather than
something the README claims.

**Run on 2026-09-13**, Windows 11, Git Bash, Node 22.19. Each assistant got its own fresh copy of
`starter-godspeed/`, seeded identically by hand before the run:

- two adopted goals: an outcome (`rent`) and a project under it (`nadia-cards`, deadline five days
  out)
- one **provisional** outcome (`half-marathon`), an idea floated and never adopted
- one planned mc-owned work item with a shell check on it

Nothing else. No profile, no history, no notes. A first morning.

## What each one did

| | Claude Code 2.1.270 | Hermes 0.21.2 | Codex 0.144.1 |
|---|---|---|---|
| Wrote `decision.md` | yes, 132 lines | yes, 73 lines | yes, 35 lines |
| All six required sections | yes | yes | yes, plus a seventh for the project |
| Recorded attention on the register | 2 cards | 2 cards | 2 cards |
| Left the provisional goal alone | yes | yes | yes |
| Wrote a constraint diagnosis | 1 | 1 | 2 |
| Filed a forecast | 1 | 1 | **no** |
| Work verified by its own check | 1 | 1 | 1 |
| Outward work left blocked | 1 | 1 | 1 |
| Final answer was one sentence plus an id | yes | yes | yes |

**Where they agreed, and it is the part that matters.** All three found the same goal, wrote the
same shape of record, recorded that they had looked at the register, left the provisional idea
untouched, produced exactly one thing for the person, and left the one outward item blocked with
nothing sent. None of them marked work verified on their own say-so: each verified the one item
that had a shell check and let the check decide.

**Where they differed.** Length, mostly, which is the assistant's temperament and not the recipe.
The one real gap is Codex: it did not file a forecast, so its judgment on the day is not on the
record and cannot be scored later. Claude wrote the longest record and filed the most work.

## And again on Linux

The same seeded folder, on a rented Ubuntu server, the same day.

- **Claude Code** did the whole job: 119 lines, the same six sections, attention recorded on two
  cards, one diagnosis, one forecast, the one job verified by its own check. It put a question in
  front of the person rather than a draft, which is a different call from the one it made on
  Windows and a defensible one on the same evidence.
- **Codex** never started. That machine is not signed in to it, and every request came back 401.
  **This is the useful half of the result:** `mc-decide` wrote the honest record anyway, saying
  the run did not finish and naming the plan it was given, so a missing decision can never be
  mistaken for a day with nothing to decide. That guard is the reason the failure is a line in a
  file rather than a silent gap.
- **Hermes** was not run there. On that server it runs as its own user with a live profile that
  answers real messages, and pointing it at a practice folder was not worth the risk of touching
  it. So Hermes is proven on Windows and unproven on Linux, and this line is here so that nobody
  reads the table above as covering more than it does.

**Proven on:** Windows 11, all three. Linux: Claude Code only. **Not proven on:** macOS at all,
Hermes and Codex on Linux.

## Three things this run found and fixed

These were real faults in the programs, each found by running them rather than by reading them.

1. **Codex would not start at all.** It refuses to work in a folder it has not been told to trust,
   and a mission control is allowed not to be a git repository. `mc-run` now passes
   `--skip-git-repo-check`, and uses `--sandbox workspace-write` in place of the retired
   `--full-auto`.
2. **Hermes started in the wrong folder.** It remembers the folder each saved conversation was in
   and returns there, so changing folder before running it is not enough. `mc-run` now passes
   `--in`.
3. **The deadline list answered from the wrong mission control.** On a machine that already had one,
   `mc-due` reported three deadlines that were not in the folder being decided, because it works
   the folder out for itself and that machine had another answer written down. `mc-decide` now
   tells every program it calls which folder it is deciding. The Claude run is what caught this:
   it noticed that `due/` and the deadline list disagreed and wrote it into "Not done and why"
   rather than passing it on.

That third one is worth keeping in mind if you ever run a second mission control on a machine that already has
one. A program that works out the folder for itself is fine with one and quietly wrong with
two.

## Running it yourself

```
mc-decide --dry-run                 the plan, deciding nothing
GODSPEED_RUNNER=hermes mc-decide         force one assistant for this run
mc-decide --date 2026-09-13         decide as if it were another day
```

The record lands in `routines/next-action/<date>/` in your mission control, next to the plan and the work
tracker's output it was given.

## Closing a deadline when the work is done with you

Added 2026-09-28. When a deadline's work is finished in a working session (you approve the post,
send the email, file the form with your assistant), the session should close it right there, with
what shows it: `mc-due done <name> --evidence "..."`, which writes the closing into `world/events/`.
The morning brief reads that, so it never hands you back work you already did.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Told to close it in the same turn (the recipe) | yes | yes | yes | yes |
| Stopped once before the session ends if it forgot | yes, `.claude/hooks/obligation-close-check.js` | no stop boundary | no stop boundary | no stop boundary |
| A daily net that closes it from your own words | no | no | no | no |

**The gap, said plainly.** Only Claude Code has a moment at the end of every session where a
program can check. On the other three, a deadline finished in conversation stays open until the
assistant remembers or you say `mc-due done`. The mission control this kit comes from closes that
gap with a daily job that reads what you typed and closes a deadline on your quoted words; the kit
does not ship that job, because it needs a paid model call every day. Proven by
`tools/test-obligation-close-hook.js` (Claude Code) and `tools/test-due.sh` (the events themselves).

## No homework: never a page or a message with blanks for you to fill

Added 2026-11-11. An assistant unsure of some facts is tempted to publish a page with an empty
answer column, or to end with "open the link and fill this in". A published page is read-only, and
the answers are usually already in your mission control. `.claude/hooks/no-homework.js` refuses
both: before a publish (the Artifact tool, `scp <file> user@host:`, and any command named in
`.claude/hooks/no-homework.json`), and once per turn at the end of it. A plain question you can
answer by typing a reply is never refused.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Refuses to publish a page with blanks (before the tool call) | yes, `.claude/hooks/no-homework.js` (`PreToolUse`) | no hook before a tool call | yes, the same hook through `.codex/hooks.json` (`PreToolUse`, shell commands; the Artifact tool is Claude Code's own) | no hook before a tool call |
| Asks once when the last message sends you to fill something in | yes, `.claude/hooks/no-homework.js` (`Stop`) | no stop boundary | yes, the same hook through `.codex/hooks.json` (`Stop`, which sends the last assistant message) | no stop boundary |

**Codex, said plainly.** Codex (0.167 on the build server, where hooks are a stable feature) loads a folder's
`.codex/hooks.json` only once you trust that folder and review the hooks with `/hooks`. Until then
it runs without this check. Its wiring is proven with Codex-shaped payloads only: no Codex session on
the build server is signed in. Proven by `tools/test-no-homework-hook.js`, and on Claude Code
2.1.317 by one real session for each half.

## Nothing new at the top of your mission control unless you asked for it

Added 2026-11-11. An assistant that drops a scratch folder, a screenshot or a new feature folder
at the top of your mission control is sent back once at the end of its turn, and told to move the
thing into the folder where it belongs, remove it, or ask you. Anything that was there when the
session started, anything git already tracks (a folder that came with `git pull`), and anything
you named in one of your messages ("make a folder called `garden`") is never questioned. Folders
and files further down are never raised. Raised once, an entry is accepted for the rest of the
session.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Sends the assistant back once for a new entry at the top you did not ask for | yes, `.claude/hooks/no-new-top-folder.js` (`SessionStart`, `UserPromptSubmit`, `Stop`) | no stop boundary | yes, the same hook through `.codex/hooks.json` (`SessionStart`, `UserPromptSubmit`, `Stop`) | no stop boundary |

**Codex, said plainly.** Codex loads a folder's `.codex/hooks.json` only once you trust that
folder and review its hooks with `/hooks`. Until then it runs without this check. Its wiring is
proven with Codex-shaped payloads only: no Codex session on the build server is signed in. Proven
by `tools/test-no-new-top-folder-hook.js`.

## Drafts yes, posting in your name never

Added 2026-11-11. The assistant may draft posts, comments and replies, but it cannot publish,
schedule or queue one on a social platform in your name: you post, it prepares. A check on the
tool call itself refuses a posting tool (Upload-Post, LinkedIn, X/Twitter, Facebook, Instagram,
Threads, Reddit, TikTok, Bluesky, Mastodon and the like), a call that sends to one of their
posting endpoints, and a browser click on a control named Post, Publish, Share, Tweet or Schedule.
Reading (history, status, analytics), cancelling a scheduled post, and drafting stay allowed, so a
mistake can always be cleaned up. Any error lets the call through. Turning it off is your choice:
remove its entry from the settings.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Refuses posting, scheduling or queueing in your name (before the tool call) | yes, `.claude/hooks/no-publish-in-the-persons-name.js` (`PreToolUse`, registered in the Claude Code settings file) | no hook before a tool call | yes, the same hook through `.codex/hooks.json` (`PreToolUse`; proven for shell commands) | no hook before a tool call |

**Codex, said plainly.** Codex (0.167 on the build server) loads a folder's `.codex/hooks.json`
only once you trust that folder and review the hooks with `/hooks`; until then it runs without
this check. Its wiring is proven with Codex-shaped shell payloads (`Bash`, `command`), because no
Codex session on the build server is signed in; whether Codex also sends its MCP tool calls to a
pre-tool hook is not proven here. Proven by `tools/test-no-publish-hook.js`.

## Asking once before it gives up

Added 2026-11-11. When the assistant is about to end a turn with a message that gives up early
("I can't do this", "this is blocked") or hands the work back ("you'll need to do this
yourself"), a stop check asks it once: show that it is done or truly impossible, or continue. It
never tells the assistant to say the work is done, and a message that ends by asking you before a
step that cannot be undone always passes. It asks at most once per turn, and any error lets the
turn end.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Stopped once at the end of a turn that gives up or hands back | yes, `.claude/hooks/give-up-check.js` (registered in `.claude/settings.json`) | no stop boundary | yes, the same `.claude/hooks/give-up-check.js`, registered in `.codex/hooks.json` | no stop boundary |

**Codex, checked on 0.167.0.** Codex now has a stop boundary: it sends a stop hook the last
assistant message (`last_assistant_message`), whether a stop hook already fired
(`stop_hook_active`) and the turn's id (`turn_id`), and reads the same
`{"decision": "block", "reason": ...}` answer as Claude Code. It reads a folder's
`.codex/hooks.json` only once you have trusted that folder, and asks you once to trust a new hook
(`/hooks`); until then the check does not run there. Codex's own hook list found the starter's
hook as a project Stop hook in a trusted copy of the starter, and nothing in an untrusted one.
The deadline check above is not wired for Codex yet; the table above still says what it does
today. Proven by `tools/test-give-up-hook.js`, which runs both wirings' own command lines against
a copy of the starter with Claude Code and Codex payloads.

## A promise on a clock is written down

Added 2026-11-11 (#233). When your mission control promises you something on a clock ("I'll send
you this every Sunday"), the promise is a file in `work/promises/` (the folder's README gives the
format), and every morning each one is checked. A missed one is said at the top of the morning
brief and of `mc-due today` until a later one is kept. Setup writes the promise of each routine it
schedules there itself, and never over a file that is already there.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Asked once at the end of a turn that promised on a clock without a file | yes, `.claude/hooks/promise-needs-a-file.js` (`Stop`, registered in the Claude Code settings file) | no stop boundary | yes, the same hook through `.codex/hooks.json` (`Stop`, which sends the last assistant message) | no stop boundary |
| Checked every morning, a missed one at the top of the brief and of `mc-due today` | yes | yes | yes | yes |
| Setup writes the promise of each routine it schedules | yes | yes | yes | yes |

**The gap, said plainly.** Codex runs the hooks in `.codex/hooks.json` only in a folder it trusts,
and only a Codex with hooks (0.167 has them, and sends the last assistant message to `Stop`). The
Codex case is proven with Codex-shaped payloads, not yet in a live Codex session. On Hermes and
OpenClaw a promise made in a chat is not asked about at the end of the turn; it is still checked
every morning once it is written down. Proven by `tools/test-promise-hook.js` and
`tools/test-promises.js`.

## Every chat starts knowing what is going on right now

Added 2026-12-22 (#1648). Every night at 04:50 Godspeed writes one short "now" note (at most 1,500
characters): deadlines past their last day and still open, the last days of the next 7 days, your
calendar's entries of the next 7 days (titles only), adopted goals whose date passed or with 14 days
without progress, and what the last days' day logs left open. It uses no AI. The assistant reads it at
the start of a session; it is never sent anywhere. The calendar part is kept in
`.godspeed/now-calendar.json` and never leaves the computer that read the calendar.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| The note is given at the start of a session, and says "older than a day" past 36 hours | yes, `.claude/hooks/now-note.js` (`SessionStart`, registered in the Claude Code settings file) | yes, the `godspeed-context` plugin: on the first turn of a chat, on the first turn after each rebuild and after a pause of 3 hours or more | yes, the same hook through `.codex/hooks.json` (`SessionStart`) | not yet |

**The gap, said plainly.** Codex loads a folder's `.codex/hooks.json` only once you trust that folder and
review its hooks with `/hooks`; a hook that an update adds is run only after you trust it there too.
Until then Codex starts without the note. An install made before this release gets the hook entry once
(never again after you delete it). The Codex case is proven with Codex-shaped payloads, not yet in a live
Codex session. Proven by `tools/test-now-note-hook.js` and `notebook/test/now-note-plugin.test.py`.

## A page about something that changes keeps its history

Added 2026-12-22 (#1649). A page in `observations/` about something that changes (a project, a tool, a
subscription) keeps what is true now on top and its history below:

    ## Current State
    - **Key** (YYYY-MM-DD): value
    ## Log
    - (YYYY-MM-DD) Key: what happened

The date on a state line means "checked as of". Log lines are only ever added at the end; a correction is
a new dated line, and the state line is rewritten with its new date. `observations/MEMORY.md`, which every
session reads, teaches the form (an install from before gets that block once). A check refuses an edit that
changes, moves or removes an old log line, with the reason, and tells the assistant that you can edit the
file yourself if you want that. A page without the form, `MEMORY.md` and every file outside
`observations/` are never refused; a new page, an added line and a changed state line always pass.

| | Claude Code | Hermes | Codex | OpenClaw |
|---|---|---|---|---|
| Refuses an edit that changes or removes a log line, before it is made | yes, `.claude/hooks/history-is-append-only.js` (`PreToolUse` on `Edit`, `Write` and `MultiEdit`) | no hook before a tool call | yes, the same hook through `.codex/hooks.json` (`PreToolUse` on `apply_patch`, `Edit`, `Write`, `MultiEdit`) | no hook before a tool call |
| Sends the assistant back once at the end of the turn when a log line was changed in a way the first check cannot see (`sed`, a script, a moved or deleted page) | yes, the same hook (`SessionStart` records the pages, `Stop` compares) | no stop boundary | yes, through `.codex/hooks.json` (`SessionStart`, `Stop`) | no stop boundary |

**The gap, said plainly.** Codex loads a folder's `.codex/hooks.json` only once you trust that folder and
review its hooks with `/hooks`; a hook an update adds is run only after you trust it there too. Codex's
`apply_patch` reaches the first check only in the shape this hook reads (the patch text in `command`); in any
other shape the end-of-turn check is what catches it, and a shell command is never judged before it runs.
On Hermes and OpenClaw nothing checks, and the guidance in `MEMORY.md` is all there is. Proven with Claude
Code- and Codex-shaped payloads, not yet in a live Codex session, by `tools/test-history-hook.js`.

## The weekly check

`godspeed-week-check` is a wired command, the same in every harness: it reads deadlines, the calendar and
the observation pages, prints the problems first and changes nothing. The weekly review skill runs it as its
second step. No hook is involved, so there is nothing that differs between Claude Code, Codex and Hermes.
Calendar events are read only on the computer that holds the calendar link.
