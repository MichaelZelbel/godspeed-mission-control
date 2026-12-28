# What the one line does, step by step

You are reading the checklist behind `server/install.sh`. Until 2026-09-02 this
file was a script for an AI wizard that drove the second half of the install in
a conversation. There is no wizard any more: the whole install is deterministic
shell, built on the shared primitives in `kit-bootstrap`. It explains the
ChatGPT choice, asks whether a repository already holds your folder, asks for
a name when it has to make a new private one, and shows two codes. This page is
for a human reading along, or for finding which step broke.

## Phase 1, as root: the things only an administrator may do

1. **Tools.** `git`, `curl`, `xz`, `jq`, a C++ compiler (`build-essential`), and
   the GitHub tool `gh`. Installed by root because the assistant's account will
   not be allowed to install software, which is the point of that account. The
   compiler is for Hermes' own installer, which builds one small native part
   (its terminal helper) on the machine and, as `ai`, cannot install a compiler
   itself: on a fresh Ubuntu server without this step it stopped and printed
   `sudo apt install build-essential` (found 2026-09-05).
2. **The account.** `adduser ai`. Everything after root's phase runs as `ai`,
   which can reach almost nothing. On a server the leash cannot be a question,
   so it has to be the walls.
3. **Hermes, for that account.** Root runs Hermes' own installer as `ai`
   (`curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --commit 2e0157dd930767521e3f9ed1a7f61a7b59a0576d`, the commit named in `notebook/core/hermes-tested.json`). It
   brings its own Python and Node; `ripgrep` is optional and it says so. Its
   output is kept in `/home/ai/hermes-install.log`, and when it stops the
   installer names that file instead of sending you to run it again blind.
4. **The folder's path, before the service.** `hermes config set terminal.cwd
   /home/ai/godspeed`, as `ai`. The gateway copies this setting into its own
   environment once, when it starts, so it is written first. `terminal.cwd` is
   the only setting the agent's tools obey for their working folder; the old
   `workspace` key was a silent no-op.
5a. **Telegram, from one token.** Before the gateway service, so it starts with
   its ear attached. The reader makes a bot with BotFather and pastes the token
   (Enter skips; `KB_TELEGRAM_TOKEN` in the environment answers once,
   `KB_TELEGRAM_SKIP=1` skips without asking). `getMe` checks the token and names
   the bot. Then the installer makes a one-time code and shows the link
   `https://t.me/<bot>?start=<code>`; the reader opens it and presses Start, then
   presses Enter. The installer reads the bot's message log (`getUpdates`, up to a
   minute) for the private message that says exactly `/start <code>`, so a
   stranger who writes to the bot first is ignored, and writes three lines into `/home/ai/.hermes/.env`:
   `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS` (the sender's id) and
   `TELEGRAM_HOME_CHANNEL` (the chat's id, what `/sethome` would write). Hermes
   enables Telegram from the token's presence alone (`gateway/config_env.py`).
   On a second run with the token and the allowlist already there it says so and
   asks nothing; with a token but no hello it finishes the hello; a running
   gateway is stopped while the log is read and started again after, because
   Telegram hands the log to one reader at a time. The token is never printed.

5. **The gateway as a system service.** `kb_install_gateway`, which never starts
   Hermes as root: `ai` is the account that owns Hermes and can change every file
   of it, so a Hermes started by root would run whatever `ai` had left there. The
   account asks Hermes' own generator (`generate_systemd_unit(system=True,
   run_as_user="ai")` in `hermes_cli/gateway.py`) for the text of the service file,
   as `ai`, with no terminal of root's, no input, none of root's environment and a time
   limit (`kb_as_account`). Root then treats that text as untrusted and checks it line
   by line (`kb_gateway_unit_check`): only the sections and settings the generator
   writes, `User=` and `Group=` exactly once and exactly `ai`, programs only from
   `ai`'s own home or `/bin/kill`, no `+`, `!`, `@` or `:` in front of a program,
   `StandardOutput` and `StandardError` only `journal`, no `EnvironmentFile`, no
   continued lines, no `;` and no second command, arguments only plain words, no
   control characters, at most 16 KB. The account never gets a file root opened: root
   reads the text through a pipe, with a size and time limit. Anything else is refused in
   one sentence and nothing changes. Only then root writes
   `/etc/systemd/system/hermes-gateway.service` (owner root, mode 0644, through a
   temporary file in the same folder), reloads systemd, enables the service and
   restarts it, and asks systemd, not Hermes, whether it runs. It starts with the
   machine, no login needed, and came back fourteen seconds after a reboot on the test
   server. A second run changes nothing. There is one system gateway per machine,
   named `hermes-gateway.service`. A Hermes with no generator gets a service file root
   writes itself with the same content.
5b. **The agent cage** (added 2026-09-27). Downloads `agent-cage.sh` from
   `kit-bootstrap` at the tag `AGENT_CAGE_PIN` names, checks its SHA-256 against
   `AGENT_CAGE_SHA256` (both at the top of `install.sh`) and refuses to run a file
   that differs, then runs `install`, `watch-unit 'hermes-gateway*.service'`,
   `watch-unit 'hermes-dashboard*.service'` and `selftest`. Why: on 2026-09-21 an
   agent's search with an empty folder name searched the whole disk, outlived the
   connection that started it, and held a core for five days. After this, every
   agent command has a time limit that also ends what it started, one core at
   most, and a place behind the machine's own services. A failed self-test is
   said and does not stop the install. Safe to run again.
5c. **The watchdog, on root's clock** (`server/install-watchdog.sh`, added
   2026-09-06). Clones `hermes-self-devops-watchdog` at a pinned tag into
   `/opt/hermes-watchdog`, fetches its hash-verified floor, makes the `watchdog`
   profile for `ai` (own memory and sessions, the gateway's credential store),
   sets the conservative deny list on that profile and reads it back and tests
   it both ways, and writes one marked block into root's crontab: the floor
   every 5 minutes (root restarts a dead system unit once, no AI), the
   self-check every 30 minutes (one word from the second Hermes, through
   `sudo -n -u ai`), the deep check four times a day. The self-check and the
   deep check run through `agent-cage` (10 and 30 minutes at most); the floor
   does not, because it has no AI in it and must always get to run. Alerts go out as `ai`
   through `hermes send -t telegram`, so the reader's one bot, connected in
   step 5a, serves both Hermes. Then the floor runs once.
   Four times a day and not hourly: every run spends the reader's ChatGPT
   allowance, the same one the assistant works from.
6. **Hand over.** Root writes the choices it made into a small file in `ai`'s
   home, re-downloads this installer for `ai`, and switches accounts for good.

## Phase 2, as `ai`: everything else

7. **Hermes present.** `kb_install_hermes`: already there from step 3.
8. **The plan and sign-in.** The installer says that this route uses a ChatGPT
   account and its included Codex allowance, not an API key or a separate Codex
   subscription. Plus or higher is the practical choice for daily scheduled work.
   Then `kb_hermes_signin openai-codex` runs `hermes auth add
   openai-codex --type oauth --no-browser`. A code and an address appear; open
   the address on any device, type the code. The window is fifteen minutes and
   an expired attempt is safe to repeat. If Hermes finds a Codex CLI login on the
   machine it offers to import it and recommends against: OAuth refresh tokens
   are single-use, so two programs sharing one chain log each other out.
9. **The kit and the shared install code**, fetched to `~/teach-it-once-kit` and
   `~/.kit-bootstrap`, the latter pinned to the tag named in `install.sh`.
10. **Your folder.** If `~/godspeed` is already a git folder it is topped up, not
    replaced. Otherwise you are asked once for the repository's address; a
    GitHub address triggers `gh auth login` with a code (`ensure_gh_auth`), and
    Enter means a fresh folder from the book's starter rooms.
11. **The laptop installer, on the server.** `setup-godspeed.sh --godspeed ~/godspeed
    [--repo ...] --skip-prereqs --sources hermes`: starter rooms or top-up, one
    visible `skills/` room with `.claude/skills` and `.agents/skills` as links
    to it (and a count of reachable recipes that refuses to print success on
    zero), `terminal.cwd` set and PROVED by having Hermes read a marker file
    (or "could not check yet" before the sign-in), the eighteen deny rules,
    the kit's tools, and the prompt log's hourly job.
12. **Keys outside the folder.** `~/.mc-env` (mode 600) for the kit's plain
    keys, and `.env*` plus `.mc-env` in the folder's `.gitignore`, before
    anything writes a secret.
13. **The private GitHub home.** Every path runs `create-private-repo.sh`. An
    existing repository is pushed and checked. A fresh folder, or an existing
    local folder with no `origin`, gets a name prompt with `godspeed` as the default,
    a first commit, and a new private repository. The helper then checks that the
    branch arrived and asks GitHub to confirm the repository is private. A
    failure stops before any scheduled work is added.
14. **The morning brief, only if asked for.** `Send you a morning brief every
    day (y/n) [n]`. Opt-in since 2026-09-05. After a yes it asks the hour
    (07:00 unless changed), the time zone (the server's, or a city when the
    server says UTC), the language (13, by their own names), one field and what
    is at stake there (Enter skips), whether to connect Gmail now, and a
    calendar's secret address, read with nothing shown (Enter skips). No
    terminal means no. `KB_MORNING_BRIEF=yes` or `no` skips the first question,
    and `KB_BRIEF_HOUR`, `KB_BRIEF_ZONE`, `KB_BRIEF_LANGUAGE`, `KB_BRIEF_AREA`
    and `KB_BRIEF_STAKE` skip theirs. A server that has a brief already is asked
    nothing but a calendar, when its brief has none.
15. **The Hermes half**, `server/install-hermes.sh`: the `AGENTS.md` ceiling
    check (refuses at 20,000 characters, warns from 19,000), the folder proof
    again, and, when step 14 said yes, the morning brief: one run of
    `notebook/scripts/brief-setup.mjs` (with Node 22.19, downloaded and checked
    when the machine has none) saves the answers and makes the notebook's script
    brief, a Hermes job running `godspeed-morning-brief.py` at the chosen hour
    with `--timezone`, `--catch-up on`, `--workdir ~/godspeed` and
    `--deliver telegram`, and its collection half an hour before. The calendar's
    address reaches it on standard input, never on a command line. An earlier
    installer's AI job `morning-brief` becomes that brief at its own hour. The
    first brief is written at once when Telegram is connected. Because the root
    phase installed a system service, this script does not add a user service
    beside it. When step 14 said no, it prints one line saying so and schedules
    nothing.
15a. **The watchdog's self-check, once.** Root put the second Hermes on the
    clock before the sign-in existed, so now, as `ai`, `selftest.sh` asks it for
    one word with `NOTIFY` pointing nowhere and prints the truth: "the second
    Hermes answers" or the honest warning with the reason (measured 2026-09-06
    on the rig with the sign-in cancelled: "No inference provider"), and the
    note that the clock asks again every half hour.
16. **The register.** One `## Server watchdog` block appended to `procedures.md`
    whenever the watchdog is on the machine, and, only when the brief was
    scheduled, one `## Morning brief` block: rhythm, where it lands, where it
    lives, the off-switch. Then whatever this run wrote into the folder is
    committed and pushed, so the online copy is complete.
16a. **The first message.** When the three Telegram lines are in `~/.hermes/.env`,
    `hermes send -t telegram` as `ai` puts one message on the reader's phone: no
    model, no running gateway, exactly the path the morning brief's delivery and
    the watchdog's `notify.sh` take. The line says which bot it went to.
17. **What is left.** Printed, not done. The reader is back at root's prompt when
    this prints, and their assistant is a chat on their phone (or, when Telegram
    was skipped or the hello never came, the text says so and how the next run
    picks it up). Then the door line as root (`open-the-door.sh`) and the Hermes
    app on the reader's own computer ("Connect to existing Hermes" on its first
    screen). Until 2026-09-06 (evening) Telegram was left to the door's web page
    and the reader ended the server chapter with a running Hermes they could not talk to;
    before that, the closing text sent them into `su - ai` and `hermes gateway
    setup`, which a tester read as the installer not finishing its job.

## The second line, `open-the-server.sh`'s sibling: `open-the-door.sh`

Run as root after the install. It installs Tailscale if it is missing and runs
`tailscale up` (prints a sign-in address and waits), reads the private address
with `tailscale ip -4`, asks for a username (default `ai`), generates a password
unless `DOOR_PASSWORD` is set, replaces the three `HERMES_DASHBOARD_BASIC_AUTH_*`
lines in `/home/ai/.hermes/.env`, writes `/etc/systemd/system/hermes-dashboard.service`
(`User=ai`, no `EnvironmentFile` because systemd would read it as root and Hermes loads `.env` itself, `hermes dashboard --host <address> --port 9119 --no-open`, and
since 2026-09-17 the same sandbox lines the author's own unit carries: no new privileges,
the system read-only, `/home/ai` the only writable home, a private `/tmp`),
enables and starts it, waits up to three minutes for `/api/status` (the first
start builds the web page), refuses to continue unless the answer carries
`"auth_required":true`, and prints the address, username and password with the
two next steps: the web page (where **Channels** shows the bot the first line
connected and takes a second person), and the app's **Settings > Gateways >
Remote gateway**. `DOOR_HOST=<address>` skips Tailscale;
the 2026-09-05 check used the box's own address that way.

## What a working run looks like

The brief arrives on your phone at the hour chosen in step 14 (07:00 unless
changed), and `hermes cron runs` shows a completed run with `source=builtin`,
which is the clock, not a hand. A morning that fails is a listed line in
`hermes cron incidents`, with the one sentence that says why.
