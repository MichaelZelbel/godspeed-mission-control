# Procedures: everything that runs on its own

## The routines your first goal starts

Every installation schedules the nightly cleanup before any goal. The first time you give your
mission control a goal, in the notebook's "Start with one goal" form or in the chat, it starts
ten other routines on the computer that runs your routines, on your own clock: the nightly goal
research, the daily round's two, deadline reminders, the weekly check-in and the coach's
reminders, the coaching talk preparation, Remember what you said, the nightly day log and the Now note. It does this once on each
computer that runs your routines: if you add a server later and let it run the routines, the server
gets the same ten, and your computer's stop. A routine you
later remove stays removed. A computer whose assistant already ran routines of its own before this
mission control came, or for another folder, gets none of these; a one-time reminder, and a
routine you asked for here, such as a morning brief, do not count.

All ten are listed in your notebook under Settings > Routines, each with what it does, when it
runs next, when it last ran and whether that worked. The nightly cleanup is listed there too; the
separate daily connection check is listed too and runs only while a connection or another routine
makes it useful. Pause "Nightly cleanup" or the connection check directly there, rather
than through an adopted mission control's routine
switches. "Pause" stops one until you press "Resume". You can also ask in the chat: "Pause the
deadline reminders", "Move the weekly check-in to Saturday at six".

Where the results go: on a server with Telegram, to your Telegram chat. On your own computer, to
your notebook, in the folder "From your routines", one note per run; a run with nothing to say
leaves no note. The computer has to be on for a routine to run; one it missed runs once when the
computer is back.

### Nightly goal research

Does: every night it researches each of your goals that is due, for up to two hours in all: who
leads the field, who got there from a start like yours, what is established and what was just
proven wrong, and chances with a closing date (the goal-research recipe, run by mc-research). It
only reads pages and writes files, and contacts nobody. When Claude Code runs it, that is enforced:
it gets only the tools it needs, whatever else your Claude Code settings allow, and it may write only
in goals/research/ and ideas/, never in a routine, script or recipe that runs later. It reads none of
your Claude Code settings, so it signs in through `claude login` or the environment. Hermes and Codex
cannot be given such a list, so with them it rests on the recipe's own words: on a computer that runs
Hermes, the night is guided by the recipe, not locked (Hermes could leave its terminal out, but the
recipe needs it for its own check, and its file tools would still reach the whole computer).
Rhythm: every day at 00:15, your time zone, well before the daily round picks the day's work at
05:30, so that choice already has the news.
Lands: each goal's research folder and one-page brief under goals/research/. A night that fell
short leaves a note saying so there, so a missing night never reads as a quiet one. It says
nothing to you.

### Coaching talk preparation

Does: every night it prepares each coaching talk of the next day, such as your weekly check-in
(the coach-prep recipe, run by mc-coach-prep). It reads the talk's area, your goal and its research,
the last talk, what changed and what you said, searches the web, and writes the talk's opening and
a talk card. When the talk opens, it opens with that opening, and the card goes with every message of
the talk. It only writes that preparation and contacts nobody; with Claude Code that is enforced, as
for the nightly research.
Rhythm: every day at 03:00, your time zone, after the nightly research and before the daily round
picks the day's work, with up to two hours.
Lands: coach/<area>/prep/<talk date>.md, and what each night did in routines/coach-prep/<date>/.
It says nothing to you. A talk it could not prepare opens from its brief, as before, and the
Routines list shows that run as failed.
Off-switch: Pause "Coaching talk preparation" under Settings > Routines.
Last checked: 2026-10-18, on a fresh Linux installation: the first goal made the routine at 03:00
and Hermes ran it, and the weekly check-in was prepared the day before, with a stand-in for the
model. A night prepared by a real model is still to be watched.

### Remember what you said

Does: reads only qualifying messages you typed in prompts/archive/, never their answers, notes or
mail. At most seven days are read on its first run. It asks the AI you connected to Godspeed to
return quote-backed facts and events as JSON, then checks every quote against the archived message,
refuses redacted or private material, and files only evidenced items. It never sends a request when
you have not connected an AI.
Rhythm: every day at 03:40, your time zone, after prompt harvesting and before the daily fact
closing. It says nothing to you.
Lands: in your notebook as dated facts and timeline events; with no notebook connected it files nothing and the messages stay unread. Its portable read position, pending work and dated receipts live under
routines/remember-what-you-said/ so another computer that runs your routines continues safely.
Facts and events retain the exact supporting quote and archive source.
Off-switch: Pause "Remember what you said" under Settings > Routines.

### Nightly day log

Does: reads both sides of your chats with your assistant in prompts/archive/ (what you typed and the
reply you were shown) for each finished day of your own time zone, and asks the AI you connected to
Godspeed for a short log: what you decided, what got done (by you or by the assistant) and what is
still open. Every item must quote the words it comes from, and an item that says you decided or did
something must quote your own words, never the assistant's. It drops anything naming an employer or
client or holding a credential, and skips whole any exchange holding a term you asked to be redacted.
A day of 100 exchanges takes at most four requests, and at most three days are written per night.
Rhythm: every day at 04:20, your time zone, after Remember what you said (03:40) and off 04:00. The
first night logs yesterday only; each night it also rebuilds any of the last three days whose
exchanges changed. It skips the night when your OpenRouter spending today is above your daily limit,
and does nothing when no AI is connected.
Lands: one note per day in your notebook, folder "Day log", named day-log-YYYY-MM-DD, marked so that
automatic note processing never proposes facts from it. It sends nothing and contacts nobody.
Off-switch: Pause "Nightly day log" under Settings > Routines.

### Now note

Does: writes one short note of what is going on right now, so every chat with your assistant starts
knowing it: deadlines past their last day and still open, the last days of the next 7 days (a day you
would like something done by is a target, never called late), your calendar's entries of the next 7
days (titles only), adopted goals whose date passed or with 14 days without progress, and what the
last days' day logs left open. At most 1,500 characters; a section that does not fit ends in "+N more".
It uses no AI and runs even when the day log was skipped.
Rhythm: every day at 04:50, your time zone. It says nothing to you.
Lands: the note is a record in your notebook (notebook/_system/now_note/), which syncs; the calendar
part stays in .godspeed/now-calendar.json on this computer and never leaves it. Claude Code and Codex read both at the start of
every session (the hook .claude/hooks/now-note.js), and the assistant's Hermes gives it on the first
turn of a chat, after each rebuild and after a pause of 3 hours or more. Nothing is sent anywhere.
Lives: Hermes' schedule on the computer that runs your routines.
Off-switch: Pause "Now note" under Settings > Routines. To see it once by hand: `godspeed-now-note --print`.

### Daily round

Does: every morning it picks the work for today on up to three of your goals and files it (the
next-action recipe, run by mc-decide). Twice a day it does that work, one piece at a time, and
checks each result (the work-item recipe, run by mc-work-run).
Rhythm: "Daily round: choose today's work" every day at 05:30; "Daily round: do the work" every
day at 10:00 and 16:00. Your time zone.
Lands: the day's record in routines/next-action/<date>/decision.md and the work in work/. You get
the record's one line for you ("For you today"), or nothing on a day that needs nothing from you.
Daily round sends its own message even when the notebook morning brief is switched on.
Lives: Hermes' schedule on the computer that runs your routines, working in this folder.
May: read this folder, research on the web, write files here. Anything that reaches another
person, costs money or signs you up waits for your yes.
Off-switch: Pause "Daily round: choose today's work" and "Daily round: do the work" under
Settings > Routines, or pause the goal.
Last checked: 2026-10-09, made by a real Hermes from the notebook's first-goal setup on a test
computer; the morning choice run end to end with a stand-in for the model. A real day's run with
a model is still to be watched.

### Deadline reminders

Does: runs mc-due check, which closes what proves itself done, then mc-due today, and tells you
the dates that need a mention today: at most three, the most pressing first.
Rhythm: every day at 08:00, your time zone. Silent on a day with nothing to say.
Lands: a message to you (Telegram, or a note in "From your routines" on a computer). It sends its
own message even when the notebook morning brief is switched on.
Lives: Hermes' schedule on the computer that runs your routines. No model is used.
May: read the reminders in your notebook and write the closing moment of a thing that proved
itself done.
Off-switch: Pause "Deadline reminders" under Settings > Routines.
Last checked: 2026-10-09, run once by a real Hermes on a test computer with a practice date and no
morning brief, and its reply kept as a note.

### Weekly check-in

Does: a short coaching talk about your goal, which your mission control starts. It is the coach
area "Weekly check-in" (coach/weekly-check-in/), gentle in tone, and it serves your first goal.
"Coach reminders and habit check" sends the one reminder after a talk you did not answer, and the
evening habit check once you agree on a habit.
Rhythm: Sundays at 18:00 your time, from the Sunday after your first goal. Both are looked at every
15 minutes; the talk starts a model only when it is due.
Lands: on a server, in Telegram. On your own computer the talk waits for you: the next time you
write in the chat, your assistant brings it up. The talk's record is in
coach/weekly-check-in/talks/.
Lives: Hermes' schedule on the computer that runs your routines.
May: read what the talk's area may read, and write the talk's record and habits you agree to.
Off-switch: Pause "Weekly check-in" under Settings > Routines, or say "Pause the weekly
check-in".
Last checked: 2026-10-09, both schedules run once by a real Hermes on a test computer (no talk due,
so both stayed quiet); the talk waiting in the chat tested without Telegram. A talk opened by a
model is still to be watched.

### Nightly cleanup

Does: frees disk space from what can always be made again, so the disk never fills up with
leftovers. In this order, logging what each step freed: temporary files nobody changed for 7 days
that no running program has open (your own temporary folder on a computer; on a server also /tmp
and /var/tmp); the assistant's old request dumps, session transcripts and routine outputs and your
routines' old run files after 30 days (the files of a chat the assistant still lists, the newest
output of each routine and the work routine's undo copy stay); the morning brief's rehearsal copies
after 7 days and copies made before updates beyond the newest three; and what an installed add-on
declared it can make again, past that add-on's own age rule. On a server whose disk is still 80%
full after that it also removes Docker's build cache older than a week and its unnamed images (never
a volume, a container or an image in use) and npm's and bun's download caches. It never follows a
link or leaves a file system, and touches nothing else: no note, database, configuration, key,
skill or newest backup.
Rhythm: every day at 02:45 your time. It runs on every installation. On a server the daily
connection check also runs it at once when the disk is 80% full. On a server installed with the
one-line Docker install, Godspeed runs in a container and this cleanup reaches only the container;
a second one with the same rules runs as root on the server itself once a day (around 03:20 server
time, from /opt/godspeed-mission-control/.godspeed/disk-keeper.sh), for the server's /tmp and
/var/tmp, the images of earlier Godspeed versions, and Docker's cache while the disk is 80% full,
and leaves its figures where the daily check reads them.
Lands: nowhere; it says nothing and only writes what it freed, per step, and the disk before and
after to the routine's log.
Lives: Hermes' schedule on the computer that runs your routines.
Off-switch: Pause "Nightly cleanup" under Settings > Routines.
Last checked: 2026-12-08, every step in the notebook's tests on throwaway folders on Windows and
Linux; not yet watched on a real server.

### Daily connection check

Does: early every morning it makes one harmless call to each network connection you set up: the AI
your routines and chat use, Telegram, the GitHub sync, Gmail, and the mission control's own mailbox
when a tracker rule uses it. An AI you connected for the notebook alone, with "Use it for the daily
routines and the chat too" unticked, is not called. After Health Auto Export has sent its first
accepted upload, it also reads that local receipt; it does not call your phone. When a sign-in,
key or credit is refused, it tells you once and sets a deadline, and that deadline closes itself the first
morning the connection works again. If the phone has sent no health data for 36 hours, it tells you
once and sets a deadline; the next accepted upload closes it. Any other failure (the network, a service
being down) sends you nothing: from the second morning in a row it is one repair item, shown in
Settings, which the first working check closes. It also reads Hermes' local jobs list. An enabled routine on
an interval or a cron schedule Godspeed creates that missed its time is noted as broken and shown in
Settings > Routines, and you get no message about it. So is a routine that failed: the daily round,
the nightly goal research and the coaching talk preparation after one failed run, any other after two
in a row. Its next good run clears that. Other Hermes cron schedules are not noted for a missed run,
only for failed ones. When everything works, it sends nothing. It runs no AI of its own.
On a server it also reads how full the local disk is; at 80% full it frees space at once the way the
nightly cleanup does, and if the disk is still 85% full after that, it tells you once a week what it
already freed, what holds the space now and that the one thing left is a bigger disk. It sets no
deadline for it.
Rhythm: it joins the ten starting routines and the nightly cleanup at the notebook's next scheduling round after your first goal.
Every day at 05:00 your time, earlier when a morning brief set before 05:30 needs it first.
It starts running when Telegram or Gmail is connected, a tracker has a mail rule, Health Auto
Export has sent an accepted upload, another routine is active, or this is a server install, and
waits paused while none is; once one of them is in place, it resumes by itself, unless you paused
or resumed it yourself.
Lands: in your Telegram chat when your assistant has Telegram connected, otherwise in your notebook.
Lives: Hermes' schedule on the computer that runs your routines.
May: make one harmless call to each network connection, read the phone's local accepted-upload
receipt, Hermes' local jobs list, or the server disk's local fullness, and set or close the deadline
that goes with it.
Off-switch: Pause "Daily connection check" under Settings > Routines.
Last checked: 2026-11-05, source tests (2.0.0-beta.17); its first run on a real install is the
release's scenario "connection-check".

## Notebook service and private file synchronization

The installer can start a separate notebook service at sign-in on Windows or through the isolated Docker Compose project on a server. Its supervisor checks the notebook identity and scheduler progress, restarts only its own unhealthy notebook process, and stops retrying after five failed restarts. The installed stop command or stopping the separate Compose project turns it off.

Once private file synchronization is explicitly configured, the notebook checks it once a minute and after a durable file change. Automatic, manual and notebook connector requests share one synchronization worker. Slow Git network requests run in that worker without holding the local writer lock. Local commits and incoming changes retain the lock, and edits made during upload remain pending for the next cycle. Stopping the notebook terminates the synchronization process tree. File conflicts keep the original and both edited versions; a binary file retains exact bytes and can be resolved by choosing a saved version.

These are installation mechanisms, not adopted personal goals. Personal routines are the ten first-goal routines above, the nightly cleanup scheduled before a goal, and the ones you add in the chat or under Settings > Routines; their owner, next run, last run and pause state remain visible there. No routine is claimed tested merely because this description is packaged.

## Goal decisions and approved local work

Does: consumes adopted goals, saved decisions, exact local approvals and checked results. Decisions receive the latest actual report and the current saved deliverable; earlier defects remain history. Selecting the identical completed local edit gets one bounded correction, then fails without queuing another write if repeated. Waiting uses the newest decision by date rather than filename, so unchanged evidence stays quiet until its next check. When the user selects waiting for a separate report, a verified local change remains waiting until an actual later report or a changed goal direction is saved.
Rhythm: with the original assistant, the daily round above runs it; the saved routine controls determine cadence, time zone, owner and pause state.
Lands: goal decisions, work results, tool evidence and forecasts in the notebook.
Lives: the notebook scheduler in the selected installation.
May: read visible knowledge and change only the approved local target. An approved worker must deliver the result without requesting the same approval again. Each attempt distinguishes required source reads from producing the result. A premature result gets one missing-read correction; repeated failures retain their receipts and stop before changing the target. After model calls, result and failure recording wait for an active file writer to finish without repeating the task or holding the writer lock during the model request.
Off-switch: pause Goal decision and Goal work in routine controls, or pause the goal.
Last checked: 2026-10-04, source regressions check required source selection, bounded correction and waiting for a separate report. Installed acceptance remains required.

## Morning briefing and rehearsal

Does: collects selected obligations, watch observations and health records, reads the complete morning note method, checks the written note, and allows one correction before delivery. A rehearsal uses a retained separate copy, including file date evidence for native obligation checks.
Rhythm: not started by your first goal; switch it on in the chat ("Switch on my morning brief") or under Settings > Routines. It opens with the daily round's line for today and carries your dates.
Lands: on Home in the notebook, and in Telegram when that is connected. The brief as sent stays on this computer for 30 days and is no note; check receipts and rehearsal copies remain in the installation's private runtime folder.
Lives: the notebook scheduler in the selected installation.
May: collect enabled sources, keep the checked brief on this computer and mark included watch findings shown. Rehearsals may change their own copies and send nothing.
Off-switch: pause Morning brief or Brief rehearsal in routine controls.
Last checked: 2026-10-04, source regressions check one rewrite, retained failed checks and rehearsal isolation. Complete collector, final cut and delivery acceptance remains unfinished.

## Structural system review

Does: scores actual context, connections, installed methods and cadence separately, retains evidence and the three highest structural gaps, and compares the previous retained baseline. With a connected assistant, it reads actual recent messages and rules and requires exact source quotes for proposed corrections. Missing memory, peer or comparator evidence stays explicitly unverified.
Rhythm: not scheduled by this template; enable Audit through normal routine controls.
Lands: a dated notebook review, source-check failures and retained previous reports.
Lives: the notebook scheduler in the selected installation.
May: inspect this workspace, visible records and configured connection metadata. Credentials never enter the report. It changes no rules, accounts, other assistant stores or paused routines. An unsupported finding gets one correction before the review fails.
Off-switch: pause Audit in routine controls.
Last checked: 2026-10-04, source tests check four layers, observed connection freshness, retained baselines, credential exclusion, quoted findings, shipped-default exclusion and quiet repeats despite healthy receipt advances. The installed review exposed false default-method credit; corrected installed acceptance and broader system-review scope remain required.

## Personal AI radar

Does: fetches the selected visible watch topics marked radar, checks exact current source quotes and novelty, and retains at most one proposal with an empty user verdict. A quiet run retains its reason. Three wholly unreadable runs produce one warning; later successful reading resolves it.
Rhythm: not scheduled by this template; enable Radar through normal controls and configure the intended source topics.
Lands: source observations, radar run logs and a checked notebook proposal.
Lives: the notebook scheduler in the selected installation.
May: perform read-only public source requests and save local evidence. Credentials in source URLs are rejected and redacted. It never publishes, chooses a verdict or implements its proposed change. One unsupported response gets one correction before failure is retained.
Off-switch: pause Radar in routine controls.
Last checked: 2026-10-04, source regressions use actual local HTTP bytes and check quote rejection, novelty, blind-run warnings and credential exclusion. Installed execution, verdict lifecycle and separate trial implementation remain required.

<!--
The register (Chapter 24). One block per procedure.

The rule: never run a procedure you cannot see and stop. No procedure
exists unless it has a block in this file, and that includes the ones
outside this folder: the email auto-reply, the phone's bedtime routine,
the recurring payment order at the bank.

This file records jobs; it does not start them. Copying it to another
computer installs no schedule. Record only a job you inspected in the
scheduler, and mark a planned one "not scheduled" until it is saved there.

Copy this shape, one block per procedure, below this comment:

## (Name of the procedure)

Does: (what it does and which skill it uses, in your own words).
Rhythm: (schedule, named time zone and next run, or "not scheduled").
Lands: (where the result waits, and where its run history is).
Lives: (which tool runs it, on which computer, in which working folder).
May: (what it may read, change or send).
Off-switch: (the exact pause or removal control, with the job's real name).
Last checked: (date, what was tested, and what is still untested).

Filled example:

## Morning brief

Does: runs godspeed-brief, which saves the notebook's "Your morning briefing" before I start work;
      skill: skills/morning-brief/SKILL.md.
Rhythm: daily at 07:00, Europe/Berlin; next run tomorrow 07:00.
Lands: the note "Your morning briefing" in the notebook; run history in Hermes.
Lives: Hermes cron, on this laptop, in C:\Users\<you>\godspeed.
May: read the notebook, save that one note, send nothing.
Off-switch: hermes cron pause morning-brief, or hermes cron remove morning-brief.
Last checked: 2026-09-02, one manual run and one timed test; phone delivery untested.

The example lives inside this comment on purpose. An empty template row
sitting in the open reads like a real procedure, and a register you
cannot trust at a glance is worse than no register.
-->
