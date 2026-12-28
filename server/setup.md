# Build the always-on server by hand

**You probably do not need this page.** The normal way is one line, pasted into
the server as the login you were given:

```
curl -fsSL https://godspeedmissioncontrol.com/server | bash
```

That installs the current public version, the stage `beta`, which changes only
when the maintainer releases one; `GODSPEED_STAGE_REF` installs another stage,
for example `candidate/2.0.0-beta.7`, and a version that was taken back is
refused. It does everything below, explains the ChatGPT choice, asks whether a
repository already holds your folder, and makes a checked private GitHub
repository when the answer is no. It shows you two codes to type on your phone.
`steps/build-the-server.md` is the step-by-step account of what it does.

This page is the same thing done by hand. Two reasons to read it: you want to
know what the one line actually did, or something has broken and you are trying
to find which part. Every step here was run on the book's test server, an
Ubuntu 24.04 machine, on Hermes 0.21.0.

---

## 1. Rent the machine

Any small Linux server will do. The path used for this book is Hostinger KVM 2
with Ubuntu. On 5 September 2026 its German page lists 7.99 euros a month for
the first term and 14.99 euros a month on renewal for two years, with the term
paid in advance. Read both current prices before buying. You get an address and
a way to log in.

## 2. Make a user that is not the boss

```
adduser ai
```

Everything after this happens as `ai`, except the one root step in section 5.
The account you were given can destroy the machine; your assistant does not need
that. This is the same instinct as the red lines: draw the boundary while nothing
is at stake.

It matters more here than on your laptop. On your laptop the leash is a
question: it asks, you answer. On a server at three in the morning there is
nobody to answer, so the leash cannot be a question. **It has to be the walls.**
Hermes helps: a scheduled job that reaches for a dangerous command is refused,
not left waiting for a click.

## 3. Install Hermes, as `ai`

```
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --commit 2e0157dd930767521e3f9ed1a7f61a7b59a0576d
```

The `--commit` pins the Hermes this Godspeed was tested with (Hermes 1.0.0; the one installer script reads it from `notebook/core/hermes-tested.json`), so a Hermes released tomorrow does not reach a server you build today. `hermes update` still offers newer releases when you choose to take them.

Run this as `ai`, not with `sudo`. It installs into the home folder of whoever
runs it (`~/.local/bin/hermes`), brings its own Python and Node, and needs
`curl`, `git`, `xz` and a C++ compiler on the machine, which root installs if
they are missing (`apt install build-essential` for the compiler; it builds one
small native part, Hermes' terminal helper, and without it the installer stops
and asks for exactly that line). It will mention that `ripgrep` is absent and
that file search falls back to `grep`; that is fine.

## 4. Sign in with no browser on the machine

```
hermes auth add openai-codex --type oauth --no-browser
```

Not `hermes login`, which is deprecated and says so. The command prints exactly
this shape:

```
To continue, follow these steps:

  1. Open this URL in your browser:
     https://auth.openai.com/codex/device

  2. Enter this code:
     XXXX-XXXXX

Waiting for sign-in... (press Ctrl+C to cancel)
```

Open the address on any device, type the code, approve. No browser on the
server, no credential copied from another machine. The code lasts fifteen
minutes, measured; an expired attempt writes nothing and is safe to repeat. If
Hermes finds a Codex CLI login on the machine it offers to import it and
recommends against, in its own words: a separate login is recommended, because
two programs sharing one sign-in log each other out.

Then check, and set the model the book uses:

```
hermes auth list
hermes model
```

## 4a. Telegram, from one token

The one-line installer does this as root, after `terminal.cwd` and before the gateway service,
so the gateway starts with Telegram already in its settings. Hermes switches Telegram on by itself
when `TELEGRAM_BOT_TOKEN` is in its env file (`gateway/config_env.py`, the credential-gated
enable), reads who may talk to it from `TELEGRAM_ALLOWED_USERS`, and gives `hermes send -t
telegram`, the morning brief's delivery and the watchdog's alerts their address from
`TELEGRAM_HOME_CHANNEL`, the line `/sethome` would otherwise write. By hand, as root:

1. In Telegram, **BotFather**, `/newbot`, a display name and a username ending in `bot`; it
   answers with the token, `123456789:ABC...`. Check it: `curl -s
   https://api.telegram.org/bot<token>/getMe` answers `"ok":true` and the bot's username.
2. Make a one-time code (`head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'`), open
   `https://t.me/<bot username>?start=<code>` on your own phone and press Start (or send the
   bot `/start <code>`). Never rely on "the first message wins": anybody can find a bot by its
   name. Then read your id from the bot's own message log: `curl -s
   https://api.telegram.org/bot<token>/getUpdates`, in the message whose text is exactly
   `/start <code>`: `"from":{"id":<you>` and `"chat":{"id":<the chat>` (the same number for a
   private chat). Do this while the gateway is not running: a running gateway holds that log
   and Telegram hands it to one reader at a time (`systemctl stop hermes-gateway` first,
   `start` after).
3. Three lines in `/home/ai/.hermes/.env` (mode 600, owned by `ai`):

```
TELEGRAM_BOT_TOKEN=<token>
TELEGRAM_ALLOWED_USERS=<your id>
TELEGRAM_HOME_CHANNEL=<the chat id>
```

The proof, as `ai`, at the end: `hermes send -t telegram "hello"` puts a message on your phone
with no model and no running gateway involved; the installer sends one the same way as its last
step. Never paste the token anywhere else; `hermes send` and the watchdog reuse it from there.

## 5. The folder's path first, then the gateway, as root

Two steps, in this order, and the order is the point. The gateway copies
`terminal.cwd` into its own environment once, when it starts, so the folder's
path is written before the service exists:

```
sudo -u ai -H /home/ai/.local/bin/hermes config set terminal.cwd /home/ai/godspeed
```

Then the service. Root never starts Hermes: `ai` owns it and can change every
file of it, so a Hermes started by root would run whatever `ai` left there. So
`ai` writes the text of the service file with Hermes' own generator, you read it,
and only then root puts it in place. First the text, as `ai`, into a file of
yours (this is one paste; it uses Hermes' own Python):

```
UNIT=$(mktemp); PYF=$(mktemp); cat > "$PYF" <<'PY'
import contextlib, sys
sys.path.insert(0, "/home/ai/.hermes/hermes-agent")
with contextlib.redirect_stdout(sys.stderr):
    from hermes_cli import gateway as g
    text = g.generate_systemd_unit(system=True, run_as_user="ai")
    g._prepare_service_launcher(system=True, run_as_user="ai")
sys.stdout.write(text)
PY
chmod 644 "$PYF"
setsid -w timeout 120 runuser -u ai -- env -i HOME=/home/ai PATH=/home/ai/.local/bin:/usr/bin:/bin \
  /home/ai/.hermes/hermes-agent/venv/bin/python3 -I "$PYF" > "$UNIT" < /dev/null
cat "$UNIT"
```

`setsid`, `env -i` and `< /dev/null` keep root's terminal and environment away from
the program. Read the text it printed. It is right when all of this is true, and if
one thing is not, stop and do not install it:

- `User=ai` and `Group=ai` each appear once.
- Every `ExecStart`, `ExecStop` and `ExecStopPost` line starts with a program under
  `/home/ai/` (an optional single `-` in front is fine), and `ExecReload` is
  `/bin/kill -USR1 $MAINPID`. Nothing has `+`, `!` or `@` in front of a program.
- `StandardOutput` and `StandardError` are `journal`, and there is no
  `EnvironmentFile` line.

Then root writes it and asks systemd whether it runs:

```
install -m 0644 -o root -g root "$UNIT" /etc/systemd/system/hermes-gateway.service
rm -f "$UNIT" "$PYF"
loginctl enable-linger ai
systemctl daemon-reload
systemctl enable hermes-gateway.service
systemctl restart hermes-gateway.service
systemctl show hermes-gateway.service -p LoadState,ActiveState,SubState
```

`ActiveState=active` is running. (Never `hermes gateway status` as root: that would
start Hermes as root. As `ai`, `hermes gateway status` is fine.)

Hermes writes a better unit than you would by hand (it carries `HERMES_HOME`,
`PATH`, its self-update flag, `WantedBy=multi-user.target`, and pins
`WorkingDirectory` to its own home on purpose, because a movable folder
crash-loops the unit before Python loads). It starts with the machine, no login
needed, and came back fourteen seconds after a reboot on the
test server. One system gateway per machine: do not also install a user unit,
or `hermes gateway status` reports the wrong one.

`terminal.cwd` is the ONLY setting the agent's tools obey for their working
folder. An earlier version of this page set `workspace`, which is not a
recognised Hermes key: the command succeeded, Hermes ignored it, and the
assistant knew your house rules and still could not open the folder they
describe.

## 5a. The agent cage, as root

An assistant that works on a server will one day start a command that never ends. On
2026-09-21 one did: a search whose folder name came out empty searched the whole disk,
kept going after the connection that started it was closed, and held a processor core
for five days until the hosting company slowed the machine down. Closing the chat does
not stop a command. The cage does: every command an agent runs gets a time limit that
also ends everything it started, at most one processor core, and a place behind the
machine's own services. It is one file from the public `kit-bootstrap` repository, at a
fixed tag, and you check its fingerprint before you run it. Do this before the watchdog
(section 9a), because the watchdog's AI lines are written to run through it.

```bash
curl -fsSL -o /usr/local/sbin/agent-cage.sh https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/agent-cage-v1.0.2/agent-cage.sh
echo "8b995b52a76220c94d9d8f25e9a406a0164e06c0a4da6cd0afd048353379bc9e  /usr/local/sbin/agent-cage.sh" | sha256sum -c -
bash /usr/local/sbin/agent-cage.sh install
bash /usr/local/sbin/agent-cage.sh watch-unit 'hermes-gateway*.service'
bash /usr/local/sbin/agent-cage.sh watch-unit 'hermes-dashboard*.service'
bash /usr/local/sbin/agent-cage.sh selftest
```

If `sha256sum -c` does not say `OK`, stop and do not run the file. `install` puts
`agent-cage` in `/usr/local/bin` (run anything as `agent-cage --max 30m -- command`),
a patrol that every ten minutes stops busy leftovers of closed sessions and busy
children of the two watched services, and `agent.slice`, where every caged command
lives and which together may use at most three quarters of the machine. `selftest`
starts a runaway command on purpose and proves it is stopped. All of it is safe to run
again. `agent-cage.sh check` says whether every piece is still in place;
`agent-cage.sh uninstall` removes it.

## 6. Give the server your folder

**The short way**, which is what the one-line installer does: install the
GitHub tool as root (`apt install gh`, or the instructions at cli.github.com),
then, back as `ai`:

```
gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key
gh auth setup-git
gh repo clone YOUR-NAME/YOUR-REPO mission control
```

`gh auth login` shows a short code and a web address. Open the address on your
phone, type the code, approve. No token to create, no key to paste anywhere.

If you have no repository yet, the one-line installer does this for you. By hand,
start from the book's starter rooms and make one:

```
git clone --depth 1 --branch beta https://github.com/MichaelZelbel/godspeed-mission-control.git ~/teach-it-once-kit
cp -R ~/teach-it-once-kit/starter-godspeed/. ~/godspeed/
cd ~/godspeed && git init -b main && git add -A && git commit -m "My folder"
gh repo create YOUR-REPO --private --source . --push
```

**The long way**, a deploy key, if you would rather not put a GitHub login on a
rented machine at all: `ssh-keygen -t ed25519`, paste the public half under the
repository's **Settings**, **Deploy keys** with write access, and
`git clone git@github.com:YOUR-NAME/YOUR-REPO.git mission control`.

## 7. Wire the folder the way the laptop is wired

```
git clone --depth 1 --branch v2.20 https://github.com/MichaelZelbel/kit-bootstrap.git ~/.kit-bootstrap
KB_BRANCH=v2.20 bash ~/.kit-bootstrap/setup-godspeed.sh --godspeed ~/godspeed --skip-prereqs --sources hermes
```

This is the same script the laptop installer runs. It tops the folder up with
any starter room it lacks, makes the visible `skills/` the one real room with
`.claude/skills` and `.agents/skills` as links to it (and counts what is
reachable rather than trusting itself), sets `terminal.cwd` and PROVES it by
having Hermes read a marker file, adds the eighteen deny rules, installs the
kit's tools, and puts the prompt log on an hourly clock. Read what it prints.

## 8. Put the keys where the folder is not

```
umask 077 && touch ~/.mc-env && chmod 600 ~/.mc-env
cd ~/godspeed && printf '.env*\n.mc-env\n' >> .gitignore
```

Both halves. The morning job commits and pushes, and `git add -A` means
everything. Hermes' own secrets (its sign-in, the Telegram token) live in its own
home, never in the folder. See `three-traps.md` for what happens if you skip this.

## 9. The morning brief, on Hermes' clock (optional)

The one-line installer asks before it does this (`Send you a morning brief
every day (y/n) [n]`), and after a yes asks its hour, time zone, language, one
field, Gmail and a calendar. By hand, run the script with your answers in front
of it, or with `KB_MORNING_BRIEF=no` for everything but the brief:

```
KB_BRIEF_HOUR=07:00 KB_BRIEF_ZONE=Europe/Vienna KB_BRIEF_LANGUAGE=en \
  GODSPEED=~/godspeed bash ~/teach-it-once-kit/server/install-hermes.sh
```

That script checks the `AGENTS.md` ceiling (it refuses at 20,000 characters and
warns from 19,000), points Hermes at the folder and proves it again, leaves the
gateway to the system service from section 5, and sets the brief up with one
command, which you can also run on its own:

```
HERMES_HOME=~/.hermes node ~/teach-it-once-kit/notebook/scripts/brief-setup.mjs \
  --godspeed ~/godspeed --hermes "$(command -v hermes)" --deliver telegram \
  --hour 07:00 --zone Europe/Vienna --language en
```

It makes the notebook's script brief, a Hermes job that runs
`godspeed-morning-brief.py` at that hour in that zone, with `--catch-up on` and
`--workdir ~/godspeed`, and writes the first one at once when Telegram is
connected. Run again with the same answers, it changes nothing. A calendar is
added by its secret address on standard input, never on the command line:
`read -rs LINK` takes it with nothing shown, then `printf '%s\n' "$LINK" |` in
front of the command and `--calendar-name Work --calendar -` at its end.
The clock lives inside the gateway: a scheduled job fires only while
`hermes cron status` says the gateway is running, and a slot it was down for
runs once, late, when it is back.

## 9a. The watchdog, on the machine's clock

The one-line installer does this as root, between the gateway service and the hand-over. By hand
it is one line, as root, and it is safe to run again:

```bash
curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/install-watchdog.sh | bash
```

What it builds, and why it is on root's crontab and not on `hermes cron`: the gateway's clock stops
when the gateway does, which is exactly when a watchdog must run. It clones
`hermes-self-devops-watchdog` at a pinned tag into `/opt/hermes-watchdog`, fetches the
hash-verified floor, creates the `watchdog` profile for `ai` (own memory and sessions, the
gateway's sign-in), sets the conservative deny list on that profile and reads it back and tests it
both ways, and writes one block between `# teach-it-once:watchdog start` and `end` markers in
root's crontab: `floor/quick-check.sh` every 5 minutes (root restarts a dead system unit once),
`templates/selftest.sh` every 30 minutes (asks the second Hermes for one word through
`OPERATOR_CMD`, alerts SELF-HEALING IS DOWN when it cannot), and
`templates/run-prompt.sh six-hour-deep-check` four times a day. The self-check and the deep
check run through `agent-cage --max 10m --` and `agent-cage --max 30m --` (section 5a; without
the cage, plain `timeout` with the same limits); the floor stays uncaged, because it has no AI
in it and must restart the gateway even when the cage's share of the machine is full. Alerts go out through
`hermes send -t telegram` as `ai` (`SEND_CMD`, `SEND_HOME`), to the bot's home channel, the
`TELEGRAM_HOME_CHANNEL` line section 4a wrote. Logs: `/var/log/hermes-watchdog/`. Off-switch:
delete the block from root's crontab.

## 10. The door: a private address and Hermes' web page

The quick way is one more pasted line, as root:

```
curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/open-the-door.sh | bash
```

By hand, the same four things. Tailscale: `curl -fsSL https://tailscale.com/install.sh | sh`,
then `tailscale up` (prints a sign-in address), then `tailscale ip -4` for the private address.
The three lines Hermes' documentation names, appended to `/home/ai/.hermes/.env` (mode 600,
owned by `ai`): `HERMES_DASHBOARD_BASIC_AUTH_USERNAME`, `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD`,
`HERMES_DASHBOARD_BASIC_AUTH_SECRET` (`openssl rand -base64 32`). A unit
`/etc/systemd/system/hermes-dashboard.service` with `User=ai`,
`EnvironmentFile=/home/ai/.hermes/.env` and
`ExecStart=/home/ai/.local/bin/hermes dashboard --host <private address> --port 9119 --no-open`,
and the protections a service on a network address should have (`NoNewPrivileges=true`,
`ProtectSystem=full`, `ProtectHome=read-only` with `ReadWritePaths=/home/ai`, `PrivateTmp=true`,
`ProtectKernelTunables=true`, `ProtectKernelModules=true`, `ProtectControlGroups=true`),
enabled and started. And the check: `curl -s http://<private address>:9119/api/status` must
contain `"auth_required":true`. Hermes' auth gate is on for any address that is not loopback, and
the page fails closed without a password or OAuth provider, so never bind it to a public address
with only a password; the documentation's answer for a public address is `hermes dashboard
register` (Nous OAuth).

## 11. A second person on the bot, from the web page

Telegram itself was connected in section 4a, by the installer. To let a second person write to
the bot: open `http://<private address>:9119` from a computer on the same Tailscale network, sign
in, and under **Channels** choose **Telegram**; add their numeric Telegram id (from
**userinfobot**) to the allowed users. The page's own **Restart gateway** button cannot make it
live here: this server's gateway runs as a system service, and `ai`, the account the page runs
as, was made without the right to restart one (the same reason the watchdog runs on root's
clock, section 5a). Make it live as root instead: the same second id, comma-separated, on the
`TELEGRAM_ALLOWED_USERS` line in `/home/ai/.hermes/.env`, then `systemctl restart hermes-gateway`.
A stranger who writes to the bot gets a pairing code; `hermes pairing approve telegram <code>` as
`ai` lets them in.

## 12. Register it, and check it

Add the procedure to `procedures.md` (the one-line installer appends the block
itself), with "where it runs" filled in properly at last: the server. Then the
three commands worth remembering:

```
hermes gateway status     # is my assistant awake? (never systemctl is-active: a clean stop reads "failed" there)
hermes cron status        # will the clock fire? gateway running, ticker heartbeat, next run
hermes cron list          # every job, its schedule, its last and next run
hermes cron runs          # what fired, when, and whether the clock (builtin) or a hand (direct) did it
hermes cron incidents     # anything that broke, with the stored output
```

## What a working run looks like

The brief arrives on your phone at the hour you chose (07:00 unless you changed
it), and `hermes cron runs` shows the run with `source=builtin`. Just the brief.
No keys.
