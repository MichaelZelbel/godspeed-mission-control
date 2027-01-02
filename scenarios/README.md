# scenarios

Not for you: nothing here is a program you type, and no installer puts any of it on your computer.

These are the **proving scenarios** a candidate runs before the maintainer is asked for "go"
(godspeed-dev, `releases/godspeed-2.0.0-beta.8-faster-chat/plan.md`,
`releases/godspeed-2.0.0-beta.12-reminders-in-the-notebook/plan.md` and
`releases/godspeed-2.0.0-beta.13-charm-video-notebook/plan.md`, "Proving scenarios"). The live
workflow currently gives each candidate and nightly scenario its own installation. The release-key
draft at `.github/workflow-drafts/scenarios.yml` changes that to one native and one Docker install,
resetting only mutable state between compatible checks and recording one result for every scenario;
update and move checks remain isolated because their behaviour is the installation transition
itself, and so do the checks of two computers, which need two installations. In the draft,
`-f only=` names scenarios of `scenario-catalog.tsv`, and a pooled scenario named alone still gets
its system's one install. That draft is not live until the release-key holder applies it. A
scenario run directly or selected on a pull request still installs on its own throwaway machine. Each scenario is one script
here, so that what it does can be read, run by hand and held to its own tests — which a step written
inside a workflow file cannot be. They live in a folder of their own for the same reason `stage/`
does: everything in `tools/` is copied onto every user's computer as a program, and these are not
programs for users.

`chat-tidy-at-night`, `disk-filling`, `missed-routine`, `deadline-closes-itself`, `held-by-a-claim` and `established-daily-trust` are not yet jobs of
that workflow: their jobs are written in the pull request that added them and are applied in the
release step. Until then they are run by hand, with the environment their rows below name. Remove this
paragraph when the jobs are in `.github/workflows/scenarios.yml`.

`notebook-assistant-journeys` is a maintained manual scenario. Run it on a throwaway native
scenario machine with `bash scenarios/notebook-assistant-journeys.sh <stage ref>`. It needs
Chromium at `/usr/bin/google-chrome`, `/usr/bin/chromium`, or `/usr/bin/chromium-browser`; set
`CHROME_PATH` to its executable when it is installed elsewhere. Its fixture is loopback-only and
the command retains the browser evidence described in the table below. The installed notebook must
be a native Linux systemd service, with either a usable user systemd session or permission to run
`sudo systemctl restart godspeed-integrated-notebook.service`. Evidence is kept under
`${GODSPEED_SCENARIO_WORK:-${RUNNER_TEMP:-/tmp}}/notebook-assistant-journeys`; set
`GODSPEED_SCENARIO_WORK=<kept folder>` to retain it somewhere durable.

`talk-preparation-installed` is a maintained manual scenario. Run it on a throwaway native scenario
machine with `bash scenarios/talk-preparation-installed.sh <stage ref>`. A full 40-character product
commit is also supported: the route first makes the same commit-stage fixture as the scenarios
workflow, so it installs that commit rather than the older frozen release named by the commit's
checked-in `stage.json`. It files a first goal through
the installed notebook, then presses Run now on the installed "Coaching talk preparation" routine
(`POST /api/jobs/run` with the id Settings lists) and judges the ready preparation the run wrote and
the coach's own gate accepts. Nothing in it writes a preparation or a seal. It needs a real model,
because the installed assistant writes the preparation: set `GODSPEED_SCENARIO_AI_KEY`,
`GODSPEED_SCENARIO_AI_URL` and `GODSPEED_SCENARIO_AI_MODEL` (without them it fails). It starts no
process of its own and sends nothing outward. Evidence is kept under
`${GODSPEED_SCENARIO_WORK:-${RUNNER_TEMP:-/tmp}}/talk-preparation-installed`.

The workflow verdict covers its selected jobs. The default candidate run selects the release group.
Use the [per-release Hermes rollback dispatch](#hermes-rollback-release-check) to get its own verdict.
The scenario fixtures are loopback-only and contain only made-up people, workouts and messages.

| script | what it proves |
| --- | --- |
| `settings-on-install.sh` | a fresh install carries the faster-chat settings, and a value the owner set stays theirs |
| `night-tidy.sh` (no workflow job yet) | the night chat tidy-up summarises the owner's chat and touches nothing else (the routine is back for installs with a chat app connected; not run on a candidate between 27 October 2026, when the tidy-up left 2.0.0-beta.8, and its return) |
| `voice.sh` | a voice note is understood and answered, with the ElevenLabs permission and without it |
| `update-keeps-everything.sh` | an update from the current public version with the stage's own `godspeed-update`, from a download it checked against the release's `SHA256SUMS`, then the line, then Update now in Settings, keeps records, settings and the chat; GitHub's releases stand in on the machine (`update-keeps-everything-release.sh`) |
| `reminder-closed-elsewhere.sh` | a reminder closed on one computer is closed on the other, both ways of syncing, with no Git run by anyone |
| `reminders-move-keeps-everything.sh` | the move of the reminders into the notebook keeps every one of them and loses none of the old files (an update from the last version before that move, `BEFORE_THE_MOVE`, because the public version has it already) |
| `two-machines-move-at-once.sh` | two computers that move the same reminders before either syncs end with every reminder and every closing exactly once |
| `late-reminder-file.sh` | a reminder or a closing written the old way after the move is still taken in, once, and one changed on both sides waits as one review item |
| `closed-offline-on-both.sh` | one reminder closed on two computers while they were apart is closed on both, with two closing moments and no conflict |
| `forget-a-chat.sh` | a chat forgotten on the page Past chats of one computer, while the other one was off with words nobody had saved yet, is in no file, no search and no AI program of either after one hourly run on each, and not after two more; the other chats stay, and the page says "coming" and then "done" for the computer that was off. The day log that quoted it is written by the stand-in AI, always: this scenario has no key |
| `reminder-from-settings.sh` | a reminder saved in Settings on a fresh install is a page in the notebook, is said at 08:00 and is in the brief's input |
| `charm-challenge.sh` | the Charm Challenge start to finish: started with the right end date, the one line the morning brief is given and the note the brief then wrote with it, five first vents in a row, each in a new conversation of the notebook's chat and each answered with the one question the program asks (the card holds one question inside each vent's time, in a conversation of its own, and a kept answer in it), "no" changing nothing, "yes" and "charm slip" starting over, and the card on the Trackers shelf saying the same numbers as the chat |
| `no-video-skills-by-default.sh` | a fresh install lists none of the video skills, the video add-on's own setup brings all of them, and `video-finishing` captions the add-on's sample clip |
| `update-removes-only-unchanged-skills.sh` | an update from the current public version removes a video skill only where Godspeed put it there unchanged: the one the reader changed stays, and an install with the video add-on keeps them all |
| `briefing-breaks-a-rule.sh` | a fresh install whose voice rules ban a word that a line the morning brief must carry contains still gets its morning briefing saved and delivered, without that line, and the problem reported as a repair item |
| `windows-old-names-move.ps1` | an install from 2.0.0-beta.10 (PowerShell, a Windows runner, a candidate only) moves to the folder names without "Full Alpha" on the next update, with everything in them, and nothing a person sees still names it; with a folder held open the old install keeps working and the setup says it will try again, and the next update moves it. Run `pwsh -NoProfile -File scenarios/windows-old-names-move.ps1 <stage ref> [held]`; its checking part, `--check <folder>`, runs under pwsh anywhere |
| `telegram-language.sh` | through the installed assistant's own outgoing hook and Telegram send path, a reply written in the other language than the message it answers is sent in the message's language (three English journal messages with a German draft, English, German, English in one chat, a cron delivery left alone); the builder's copy runs it with `GODSPEED_SCENARIO_PRODUCT` and a Hermes it can run |
| `telegram-stickers.sh` | through the installed assistant's own outgoing hook and Telegram send path, with a stand-in for the Telegram Bot API, the Speedy stickers arrive as stickers and never as tags: an English reply ending in `[[sticker:done]]` reaches Telegram as the Speedy done sticker and then the words without the tag, a German draft to an English message reaches it in English with the sticker and no tag, a reply without a tag sends no sticker, a reply whose steps run twice sends one sticker, a waiting step's yes/no question comes with the silent "copy" sticker and its buttons (a second one within ten minutes with none), and a morning brief run by Hermes' own `cron tick` with no gateway (the installed routine script, the product's own job) comes with the silent "morning" sticker, once a day, and then the words the routine kept, and with Stickers set to Off in Settings a reply ending in `[[sticker:done]]` reaches it as its words without the tag and no sticker (a question and the morning brief bring none either). Cases are lines of `telegram-stickers-cases.json` (and `telegram-stickers-off-cases.json` for the Off pass), the stand-in's sticker set is `telegram-stickers-set.json`; the builder's copy runs it like `telegram-language.sh`, with `GODSPEED_SCENARIO_PRODUCT` and a Hermes it can run |
| `brief-asked-in-chat.sh` | with the Charm Challenge running and the Morning brief routine run, "today's brief" asked in the notebook's chat is answered with the saved briefing's Charm line word for word, a seeded sentence that breaks a writing rule is absent from the briefing and the answer and its repair item is listed, and asking again saves no second briefing note |
| `brief-mornings-in-six-cities.sh` | on one Docker server with the Telegram stand-in and its own AI stand-in, the brief's routine is set two to three minutes ahead of the local time of Los Angeles, Sao Paulo, Berlin, Mumbai, Tokyo and Sydney in turn and run by Hermes' own scheduler; each brief's job carries the city's zone, exactly one brief arrives at most 3 minutes after the set minute, in its language's labels from `brief-words.json`, with the closing line last and the text the notebook kept |
| `notebook-assistant-journeys.sh` | through installed Chromium and the production notebook UI, Settings saves Another service across navigation, reload and restart; Timeline saves and edits with and without AI; and every dashboard/chat/pop-out reports no-AI, connected, refused, recovered and unreachable states consistently at desktop and phone widths, including old tabs and direct HTTP agreement. It retains redacted state, request/reply, clipping, restart and screenshot evidence and stops only its own browser and loopback fixture |
| `talk-preparation-installed.sh` | after a first goal is filed through the installed notebook, Run now on the installed Coaching talk preparation routine ends ok and writes a ready preparation, dated at the run, that `godspeed-coach prep-check` accepts; the routine's own summary names it, no process of the route's own is left and the AI key is not in the evidence |
| `talk-prep-honest.sh` | a fixture person with one health area serving three goals and naming research domains: a preparation whose review leaves a goal uncovered is refused by the real seal and the installed gate, and the talk opens with the one sentence naming what is missing and no line claiming a research duration; a preparation covering all three goals, routes recorded in full, with a passing review sealed by the real seal opens the talk from its own opening |
| `phone-health-days.sh` | on the Docker server install, made-up Health Auto Export uploads (overlapping windows, a day re-sent, a workout sent twice, a run and a slow "run") leave exact day records, a second paired notebook shows the same days after a sync, and a wrong token answers 404 and stores nothing |
| `incomplete-day.sh` | a day whose last point is 19:55 is briefed as stopping at 19:55, with no short-day wording and its protein count unknown; after a protein number is given by hand the next briefing counts it |
| `phone-goes-quiet.sh` | 37 hours past the last upload the connection check sends one message and files one deadline, a second run sends nothing, an upload closes the deadline |
| `mail-count.sh` | a tracker rule set up in the chat ("count the mails from <sender> that say new order") is counted by the daily routine from headers only: exactly the orders, once each, the marker in every body nowhere, and no mail call on an install with no rule |
| `talk-on-talk-day.sh` | on a talk day, with last week's talk open and unanswered, asking for the talk opens today's from its sealed preparation, names last week's once and closes it as not held |
| `first-day.sh` | on a fresh Docker server with the dedicated test AI and made-up emergency-kit goal, the installed research, choice and work routines make one verified practical checklist; its sparse-data morning brief is saved, delivered through the installed Telegram gateway and returned word-for-word to `today's brief` |
| `brief-after-the-computer-was-off.sh` | on a Docker server in Europe/Berlin whose computer "was off since yesterday morning" (the brief's next run written two due times into the past, as `missed-routine.sh` writes a routine's clock), Hermes's own scheduler runs the brief once, the brief collects its calendar first (only it can: the collection routine does not run in that time, and the check fails if it did), its first line is the late line of the words table with the last due time and the time it was written, and its next run is tomorrow at the set time; the brief two minutes later, on time, has no late line. Its calendar is served over HTTPS by `brief-sources-fixture.mjs` inside the server, with a certificate from a test authority made for the run |
| `brief-a-week-of-mornings.sh` | on a fresh Docker server on the notebook's frozen clock, eight mornings (days 1 to 7 and day 9, 07:00 in Europe/Berlin) with invented mail, a calendar and a maker's feed: each brief tells that day's mail, event and story and none of an earlier day's; the second button of day 1's keyboard in Telegram becomes `brief_answers`' own record (`via: button`) and reaches the chat AI as Godspeed's words with no mail; on day 9 no collected item is older than seven days while day 1's brief is kept, and no collected item's words are in any synced file |
| `no-question-he-cannot-judge.sh` | through the advertised Docker Telegram route, five situations are replayed by a fixture asker: a quiet restart, a bundle of questions, an optional extra and the reminders afterwards send the owner nothing and leave nothing waiting; the one real yes is a single question in words, and his plain "approve" is approved with one reply that only confirms; no message tells him to type `approve <id>` or shows a hex id of six or more |
| `plain-yes.sh` | through the same installed Docker gateway: with one step waiting a plain "yes" approves it; with two waiting it gets one question naming both and approves neither, and the answer naming one approves only that one; a Yes button approves its own step and No rejects its own; a "yes" with nothing waiting approves nothing |
| `what-was-that.sh` | through the same installed Docker gateway: a queued notice said by its routine is recorded where the chat reads it, with the facts it was written from, and "what is this about?" asked in a new conversation is answered with what the report was about |
| `brief-failures-say-so.sh` | on a Docker server with the brief in German and every connection stand-in: a refused Gmail sign-in and two dead calendars are named in the brief's closing line and by the connection check; an AI account out of credit still gets the owner a prewritten sentence with no AI call, and the chat carries it once; a blocked bot gets the brief sent again once after 10 and once after 30 minutes and no more |
| `brief-real-news-and-feeds.sh` | on a Docker server with the real AI (a candidate only), two real feeds (ITmedia AI+ in Japanese, etnews in Korean) and five real web searches in two areas: both feeds are read in their own script, every search is read or named in the closing line, and each brief (English, Japanese, Korean, or all 13 on a candidate) is within its language's limit, cites a feed or search link under Sources, carries no English label of another language, and ends with its closing line; `lengths.json` is kept for the Japanese limit |
| `connection-check.sh` | through the same installed Docker gateway: the Daily connection check sends nothing, opens no deadline and rings no bell while Telegram's key is valid, tells the owner once and opens one deadline when Telegram refuses it, and closes the deadline when the key is valid again |
| `chat-tidy-at-night.sh` | a made-up conversation past the limit is made shorter in the assistant's database by the Night chat tidy-up, started by hand, and its log says tidied; the next message is answered with no summary in front; a conversation under the limit is byte-for-byte as it was |
| `disk-filling.sh` | on the Docker server install, with a small file system over the data folder: week-old junk in the temporary folder and in a folder an add-on listed in its disk-keeper.json brings it to 86%, and the cleanup routine run by hand takes it back under 80%, leaving what is young, in use, the system's own, outside the declared folder or the person's (of the 40-day-old files the request dump, transcript and routine output go; the note, both chats, the backup, the listed session's file and each routine's newest output stay); the next daily connection check says nothing, opens no deadline and closes a "Make room on your server" deadline an earlier version opened; at 88% of files nothing may remove it says one message naming the biggest and a bigger disk, opens no deadline, and the next run says nothing |
| `missed-routine.sh` | not yet on the installed server's Telegram path, so acting ends at once in a FAIL line that says so; its checking part is held by `test-scenarios.sh`. Once moved: with one routine whose time passed without a run, one that failed twice and one that failed once, the owner's chat gets nothing and the daily connection check files one repair item for each of the first two and none for the third, a second run files nothing more, and a good run of each closes its item |
| `deadline-closes-itself.sh` | not yet on the installed server's Telegram path, so acting ends at once in a FAIL line that says so; its checking part is held by `test-scenarios.sh`. Once moved: a deadline on the AI's key closes on the next deadline run after the key is replaced in Settings, a deadline about Telegram closes when the connection check passes, and neither key's value is in any log, record or evidence file |
| `held-by-a-claim.sh` | a step the person postponed until the book is out of beta (a world claim written with `mc-holds`) is kept off the real daily decision's moves, its card and the work register, with the claim named in the decision's output, while a step about someone else stays; once the book's beta claim ends the next decision proposes it again. The decision's assistant is a stand-in and it needs no key; `GODSPEED_SCENARIO_PRODUCT=<a checkout> bash scenarios/held-by-a-claim.sh local` runs it against a checkout |
| `established-daily-trust.sh` | on a throwaway native install with an established workspace: a draft whose headings and length pass its work check but which misses part of its done-means stays attempted and its card names the missing part, a matching draft is verified, and with an old seven-item approval list in the workspace the morning note names only the two live proposals of the current decision. The assistant and the content reader are local stand-ins, so it needs no key; run it with `bash scenarios/established-daily-trust.sh <stage ref>` until its job and its row in `scenario-catalog.tsv` (both written in pull request #710's description) are applied |
| `workouts-from-hevy.sh` (a workflow job) | Docker and Linux installs reject a made-up Hevy key, then import made-up workouts through Settings; their one hourly routine updates a changed workout and removes a deleted one without keeping the key elsewhere |
| `day-becomes-facts.sh` (a workflow job) | the nightly remembered-facts routine turns an invented day's move and doctor into dated source-linked facts, leaves the manually confirmed older city current, ignores machine/`track` messages, and makes no second-copy records |
| `server-update-keeps-everything.sh` (a workflow job) | a Docker server from today's public `/server` line updates with the stage's own `godspeed-update`, from a checked download, to the image the stage names, healthy, with the owner's goal kept; the command run again changes nothing |
| `hermes-update-rollback.sh` (a workflow job) | the notebook's 04:15 path keeps a good local Hermes release, rolls a broken one back with one notice, and leaves a release under a day old alone |

## Where there is no network

`GODSPEED_SCENARIO_PRODUCT=<a checkout> GODSPEED_SCENARIO_MODES=folder bash scenarios/reminder-closed-elsewhere.sh local`
runs the folder half of `reminder-closed-elsewhere` against a checkout instead of the install line: the
installation steps are done by `local_install_into` in `scenario-lib.sh`. The workflow never sets
either variable. A run from a checkout never touches the machine it runs on: without
`GODSPEED_SCENARIO_ROOT` it works in a fresh folder under its work folder (not `~/godspeed-v2`), it refuses a
root that already exists and is not empty, and Git reads a settings file of the run's own with no system
settings (`isolate_local_run`). A sync round that has to end
synced (`sync_round`) is asked again until `GODSPEED_SCENARIO_ROUND_DEADLINE` seconds (180) have passed.

## How one is run

```
bash scenarios/voice.sh candidate/2.0.0-beta.8   the whole scenario, on a throwaway machine
bash scenarios/voice.sh --check <folder>         only the checking part, against a folder
```

The one argument is the stage ref: a branch or tag of this repository holding `stage.json`, which
is what the scenarios workflow is started with (`beta`, `main`, `candidate/2.0.0-beta.8`). Each
scenario installs the way a stranger does, through the one line the `linux-install` job runs
(`scenario-lib.sh` keeps it, character for character), and ends with exactly one line on its own
output:

```
PASS voice: a key that may transcribe had the voice note understood by ElevenLabs Scribe ...
FAIL voice: ELEVENLABS_TEST_KEY_STT is not in this job's environment, so ...
```

Exit 0 or 1, and the line is appended to the run's summary as well. Everything else it says goes to
the error stream, which is the step's log. **A scenario that cannot run fails**: a download that
failed, a secret that is not set, a routine that was never made. The workflow verdict covers the
jobs selected for that dispatch.

### Hermes rollback release check

Once per release, dispatch the Hermes rollback scenario with the release candidate tag as both the
workflow ref and the stage. The default candidate dispatch leaves out this weekly job.

```bash
gh workflow run scenarios.yml --ref "$candidate" -f stage="$candidate" -f only=hermes-update-rollback
```

Set `candidate` to the release candidate tag, such as `candidate/2.0.0-beta.48.7`. Keep the scenario
verdict and its evidence for the kept good release, the exact restored checkout, working chat, and
the single pending bell.

When the tested Hermes commit changes, run `python3 scenarios/hermes-update-rollback-generate.py`
to regenerate the execution ledger fixture from that commit.

## The two parts, and why

A scenario does the thing (install, act) and then judges what it found. The doing needs a throwaway
machine; the judging needs nothing but files. So the acting part writes what it saw into an
**evidence folder** as plain files — a settings file as it was, the routine's own log, the rows of a
conversation, what Settings answered — and the checking part reads only that folder. `--check` is
that second part on its own, which is how `scenarios/test-scenarios.sh` holds every scenario to one
prepared folder that should pass and one per failure it names, with no machine and no network. The
header of each script lists the files it keeps.

Settings files are read by a small reader of these scripts' own (`config_value` in
`scenario-lib.sh`), not by importing the product's own reader, so a scenario is never the change
checking itself.

## Credentials for live scenario routes

These credentials apply to the live routes. The eight [deterministic AI
journeys](#deterministic-ai-on-disposable-runners) use synthetic credentials.
Set live credentials in the job environment.

| scenario | environment | what it is |
| --- | --- | --- |
| `update-keeps-everything` | `GODSPEED_SCENARIO_AI_KEY` | the owner's chat with the assistant needs an AI model; `GODSPEED_SCENARIO_AI_URL` and `GODSPEED_SCENARIO_AI_MODEL` say which |
| `night-tidy` | `GODSPEED_SCENARIO_AI_KEY` | summarising a chat needs one too; the same two say which |
| `voice` | `ELEVENLABS_TEST_KEY_STT` | a test key ElevenLabs lets transcribe |
| `voice` | `ELEVENLABS_TEST_KEY_NO_STT` | a test key it refuses that permission |
| `charm-challenge` | `GODSPEED_SCENARIO_AI_KEY` | the owner's own chat has to be answered by a model, because that is where a vent is noticed; the same two say which |
| `brief-asked-in-chat` | optional in the builder's copy | the Morning brief is written by the configured model when a key is supplied; without one, a local stand-in makes the public saved-brief route executable |
| `talk-preparation-installed` | `GODSPEED_SCENARIO_AI_KEY` | the installed assistant writes the preparation with the model Settings connects; `GODSPEED_SCENARIO_AI_URL` and `GODSPEED_SCENARIO_AI_MODEL` say which. No stand-in: a missing key fails |
| `talk-prep-honest` | `GODSPEED_SCENARIO_AI_KEY` | the talk the owner asks for in the chat is opened by a model; the same two say which. Coverage is never judged by it: the preparations, the run records and the reviews are fixtures sealed by the coach's own commands |
| `telegram-language` | `GODSPEED_SCENARIO_AI_KEY` | required, as for every scenario that runs the real model; the seven texts of `telegram-language-cases.json` are translated by that model (the stand-in answers only when `GODSPEED_SCENARIO_AI_FIXTURE=1`; with neither the key nor the flag it fails) |
| `telegram-stickers` | `GODSPEED_SCENARIO_AI_KEY` | the one German draft of `telegram-stickers-cases.json` is translated by the connected model; the stand-in only with `GODSPEED_SCENARIO_AI_FIXTURE=1`, and with neither key nor flag it fails |
| `incomplete-day` | `GODSPEED_SCENARIO_AI_KEY` | a model writes the briefings the scenario reads; it judges only what a briefing says of a day, never the numbers |
| `mail-count` | `GODSPEED_SCENARIO_AI_KEY` | the chat that sets the rule up is the real assistant, so it needs a model |
| `talk-on-talk-day` | `GODSPEED_SCENARIO_AI_KEY` | the talk the owner asks for is opened by a model; the preparations are fixtures sealed by the coach's own commands |
| `first-day`, `no-question-he-cannot-judge`, `plain-yes`, `what-was-that` | `GODSPEED_SCENARIO_AI_KEY` | the installed Docker Telegram setup checks the dedicated test account before its supervised gateway receives the made-up owner messages; the same two variables select it. The bot and recipient stay local fixtures. |
| `connection-check` | none | it proves the installed daily connection routine and gateway with the setup's existing no-sign-in branch; it does not ask the assistant for a model answer. |
| `chat-tidy-at-night`, `deadline-closes-itself` | `GODSPEED_SCENARIO_AI_KEY` | the tidied chat and the next message need a model; Settings' own replacement of a key tests the new key with one; the same two say which. `missed-routine` and `disk-filling` need none |
| `day-becomes-facts` | `GODSPEED_SCENARIO_AI_KEY` | the installed remembered-facts routine extracts from the invented archive with the scenario AI; the same URL and model variables say which. The workouts and Hermes fixtures need no real account or key. |

### Deterministic AI on disposable runners

Set `GODSPEED_SCENARIO_AI_FIXTURE=1` with the usual stage argument for
`update-keeps-everything`, `briefing-breaks-a-rule`, `brief-asked-in-chat`,
`talk-prep-honest`, `telegram-language`, `telegram-stickers`, `plain-yes`, `what-was-that`,
`first-day`, `no-question-he-cannot-judge` or `day-becomes-facts`. Invoke the scenario directly on a clean, disposable runner with
no real model credentials or existing assistant state.

```sh
GODSPEED_SCENARIO_AI_FIXTURE=1 bash scenarios/briefing-breaks-a-rule.sh <stage-ref>
```

The acting part uses a fresh loopback provider and synthetic credentials.
For the Docker journeys the provider listens inside the installed container
on loopback TLS. The container is recreated in Docker’s loopback-only network mode with a
private certificate. Each recreation is checked before credentials are handed
over, and `fixture-network.txt` records that check.
`ai.txt` labels the evidence as fixture-only and `fixture-ai.log` contains
request classes and matched branches. The scenario fails if an expected
match is missing or the fixture records an `unmatched` request. Expected
account and model catalog reads have their own log entries. Pass the evidence
folder to the same script with `--check` to replay the product judgment without
starting a provider.

### Who gets the paid AI

The paid test account is capped, and it has to have something left when a version is about to be
released, the one moment its answers decide anything. So `.github/workflows/scenarios.yml` hands the key
`GODSPEED_SCENARIO_AI_KEY` (read from the repository secret `GODSPEED_CANDIDATE_AI_KEY`) to a job only in a run whose `stage` input is a candidate (`candidate/...`).
Every other run (the night, the week, a pull request, a hand-started run on a branch, on main or on another
stage) gives the jobs no key at all and `GODSPEED_SCENARIO_AI_FIXTURE=1`, so they run on the stand-in AI
above and cannot spend anything. `scenarios/test-paid-ai-routing.mjs` fails when a job in the workflow holds
the key without that condition. A candidate with no key, or a dead one, FAILS its AI scenarios; it never falls
back to the stand-in. The scenarios that need a real AI to write something a person reads
(`brief-real-news-and-feeds` and `charm-challenge`) have no stand-in and run on a candidate only; off a
candidate their jobs are left out and the verdict says so in one line.

On a candidate, an AI scenario that already passed on the same tag and commit is not run again, whether the
workflow is started a second time, run with `all` or named in `only` (`reuse-earlier-pass.mjs`: the same
workflow, the same run title `scenarios candidate/<version>`, the same head commit, an earlier run or an
earlier attempt of this one, the job ended `success`). The summary names the run it passed in. A job that
failed, was cancelled or never ran runs again; any doubt keeps it in.

`GODSPEED_SCENARIO_AI_URL` and `GODSPEED_SCENARIO_AI_MODEL` have no default: a scenario that needs an AI fails with a plain sentence naming whichever is missing. The capped OpenRouter test account runs at `https://openrouter.ai/api/v1` with `anthropic/claude-haiku-5.5`, set as repository variables, and the key is the secret `GODSPEED_SCENARIO_AI_KEY`. The scenarios refuse a model that is not a small Claude Haiku model. Their Docker Telegram setup chooses OpenRouter for that URL (or Anthropic for `https://api.anthropic.com/v1`) and verifies that the installed assistant uses the configured model.

The reminder scenarios do their reminder work entirely on the runner. "Two computers" are two
installations on the one machine, each with its own mission control folder, its own port
(`GODSPEED_PORT`) and its own device identity, joined through one bare Git repository on that
machine standing in for the private GitHub repository, which Git is told to use for that address.
The product still checks the address is a private GitHub one, and the answer api.github.com gives
for a repository nobody can see, 404, is given on that machine for the stand-in owner
(`stand_in_answers_privacy` in `scenario-lib.sh`).

One proof is deliberately live: after both computers are updated, `two-machines-move-at-once` runs
`github-privacy-live.mjs` (`live_github_privacy` in `scenario-lib.sh`). The workflow supplies its
read-only token as `GODSPEED_SCENARIO_GITHUB_TOKEN`, and the scenario adds it only to this request,
not to the installed product. Through the updated product's own `FileSync.verifyRemote`, a public
repository (`octocat/Hello-World`) has to be refused as publicly readable, and one nobody has has to
be taken as private. A missing token, a skipped request, or any answer that does not verify those
two results fails. Responses that cannot verify privacy are retried 3 times over about 2 minutes,
then fail the scenario with GitHub's status and rate-limit headers in the FAIL line.

`voice.sh` also takes `ELEVENLABS_TEST_VOICE_ID` (a public ElevenLabs voice by default) and sends
`voice-note.wav`, the short recording kept beside it. No chat account of any kind is needed: the
voice note goes through the two halves of the assistant that a voice note in a chat goes through.

The two video scenarios need no key either, and they ask one thing of the network beyond the
install: the video add-on's own setup fetches HyperFrames' pinned release, ffmpeg and the speech
model, because that is what a reader's setup does. They run it from the install's own carried copy
of the add-on (`mc_video_on`), so what runs is the commit the stage pins.

`charm-challenge.sh` moves a clock. A twenty-one day count cannot be
watched starting over on one machine in one job while every day is today, so it sets `GODSPEED_NOW`
on the notebook's own service and starts it again, which is the product's own frozen clock for a
rehearsal (`notebook/core/tracker-operations.mjs`). It counts the days in UTC and says so if the
machine it runs on is not. It also reads each thing where the notebook itself holds it: the owner's
chat over the notebook's own chat, the line the morning brief is given through the same call
`core/briefing.mjs` makes, the morning brief itself run as Settings runs it (the routine turned on
and the notebook's own run of what is due) and the note it wrote, and the Trackers shelf's own list
and the card's own numbers. The day it runs the brief is the day the clock has moved to, so the
routine is due whether the install had made it already or not.

`hermes-update-rollback.sh` also moves the installed notebook service clock, to 04:15 for each
nightly Hermes update decision it rehearses.

## Where they find the assistant, and its chat store

The assistant's settings and its chat store are in its own home, which is the one the install
recorded in `.godspeed/assistant.json`: `~/.hermes` on a stranger's machine, and
`.godspeed/integrated-runtime/hermes` only on one installed beside another assistant (`--beside`).
The scenarios read it from there after every run of a line (`assistant_home` in `scenario-lib.sh`)
and never name a folder by hand.

A fresh install has no chat store yet: the assistant makes `state.db` the first time it keeps a
conversation. So the two scenarios that seed a chat have the assistant keep one conversation of its
own first, through its own command and with the AI the scenario connected, and seed the chat beside
it (`assistant_keeps_a_conversation`).

## The other files here

- `scenario-lib.sh` — the part they share: the one verdict line, the install lines, the install's
  own paths, and the readers the checking parts use. For the reminder scenarios it also holds the
  per-computer forms of all of that (`due_on`, `sync_on`, `notebook_on`, `install_the_stage_line_into`,
  and `install_the_line_of_into` for one named version, the last one before the reminders moved into
  the notebook among them: `BEFORE_THE_MOVE`), the two stand-ins for the private GitHub repository -
  `stand_in_github`, which tells Git that the GitHub address leads to a bare repository here, and
  `stand_in_github_over_ssh` (an empty repository; the mission control carries the ignore lines itself) for a mission control that is its own repository, where the product
  reads the address back out of that repository and so has to be given a GitHub one - the `git` that
  writes down every call with the step it was made in (`git_calls_shim`), the readers of the
  notebook's reminder pages and closing moments, of the review queue a sync difference waits in
  (`reviews_of`, `conflicts/`) and of the notebook's own review queue a suggestion waits in
  (`queued_reviews_of`, `notebook/_system/review_queue/`), and the set of reminders the old version
  wrote (`seed_the_old_set`), which three of them start from. For the two video scenarios it holds the
  names of the video skills the release plan takes out of the default set (`VIDEO_SKILLS`, and
  `VIDEO_SKILLS_KEEP` for the ones about web pages and pictures, which stay), the reader's skills
  folder as a list of names (`skills_of`, `skills_present`, `skills_missing`) and the video add-on's
  own program as the install carries it (`mc_video_on`).
- `night-tidy-chat.mjs` — the assistant's own chat store, seeded, re-timed and read back. It writes
  the schema it finds (the newest row of a table is the template for a new one), and never invents
  the two tables the assistant owns.
- `stand-in-channel.py` — a stand-in for the assistant's control channel, for the one case a real
  assistant cannot show: a resume that answers with a different conversation.
- `voice-through-hermes.py` — a voice note through the installed assistant's own transcription, run
  with the assistant's own Python.
- `test-scenarios.sh` — their gate: `bash scenarios/test-scenarios.sh` from the root of a checkout.
- `scenario-gate.tsv` and `pick-run.sh` — which jobs can hold up a release. The file names every job of
  `.github/workflows/scenarios.yml` as `release` (install, update, first day, chat and Telegram, morning
  brief, reminders: 17 jobs) or `weekly` (the other 15). The night and a candidate run (a hand-started run with a
  stage) pick only the `release` jobs (a candidate can add everything with `-f all=true`); the Mac and Windows
  members of the gate still run only on a candidate. Every job runs once a week:
  `.github/workflows/scenarios-weekly.yml` dispatches `scenarios.yml` on main with `all=true` (titled
  "scenarios main, the week", and not a `schedule` run, so the factory's planner does not plan its failures
  into a release). A weekly failure is filed by `report-night.mjs` as `Weekly test failed: <name>` with the
  labels `bug`, `scenario-failure` and `weekly-test`, never `priority`. `test-report-night.mjs` fails
  when a job is in neither group or in both.
- `report-night.mjs` — the report after the nightly run of main (02:30 UTC; the release gate's Linux and Docker jobs only):
  when the shared stage fails it opens or updates one `Nightly shared stage failed: stage` issue and
  opens no issues for the scenario jobs that were skipped because of it;
  for each scenario that ran and failed it opens one issue `Nightly scenario failed: <name>`
  (labels `bug`, `scenario-failure` (made if missing), and `archon-triage`), or adds the night to the
  one already open;
  for each that passed with an issue open it comments the run link and closes it. Its tests are
  `test-report-night.mjs` (`node --test`, against a stand-in for GitHub), run by `test-scenarios.sh`.
  The live invocation can recover stage and scenario conclusions from the run's jobs when no
  verdict or result input reaches it.

## Which stage a run proves

`stage-for-run.sh <stage or ''> <commit> <folder>` answers it for `.github/workflows/scenarios.yml`.
A stage given (a candidate's tag, `beta`) is that stage, read from GitHub: nothing is made. No stage
given, which is the night on main, is **this commit**: a stage file made the way godspeed-dev's
`freeze.mjs` makes a candidate's (the commit as product commit, kit-bootstrap, Windows setup and
withdrawn list carried from `beta`, add-ons pinned as `third-party/addons/sources.json` holds them,
the server image the commit's own `v2-sha-<commit>`, or the newest first-parent ancestor's within 50
when CI built none for it), written with the commit's files into a folder the jobs read as
`file://`. Main's own `stage.json` is never read by a night, because it names whatever version was
frozen last.

A selected server scenario on a same-repository pull request is the exception: its `pr-image` job publishes
only `pr-<number>-<head-sha>`, resolves that tag to an immutable `ghcr.io/...@sha256:...` image, and
passes that opaque digest to its stage job. The stage accepts only that digest for the product's
server image and does not look for a `v2-sha-*` image or an ancestor if it is absent or malformed.
That PR-image proof supports exactly one public-stage server edition; a second edition is rejected
without fallback.
Every other run keeps the ordinary image policy above. Its cases are in `test-scenarios.sh`.

Only the stage's own ref is read from that folder. A scenario that first installs an older version
(`BEFORE_THE_MOVE`, `WITH_THE_VIDEO_SKILLS`) reads it from GitHub, as it always has
(`install_the_line_of_into` in `scenario-lib.sh`).

## Docker Telegram evidence

`server-lib.sh` installs the frozen `/server` stage and `server-telegram.mjs` drives the installed
notebook setup, `godspeed-telegram-setup`, supervised Hermes gateway and routine APIs. The only stand-in
is the candidate image's local `fake-telegram.py` Bot API. It records ordered, redacted requests and
messages; `run.json` brackets each inbound owner action or routine run, `runner.json` proves the gateway
state, and the scenario keeps its notebook snapshots plus a manifest. The four repaired Telegram
scenarios also retain `steps.tsv`, with a short PASS or FAIL verdict for each visible interaction. The
four former Linux emulator
scenarios and `first-day.sh` therefore fail when the packaged Telegram dependency, setup or gateway is
missing rather than installing one after the fact. `scenario-asker.py` remains the image's installed fixture
routine that opens waiting steps through `godspeed-step`; its flag table is the only place that names
the flags of tickets 01 and 04.
