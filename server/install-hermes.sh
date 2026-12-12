#!/bin/bash
# Give your assistant a phone number.
#
# The server setup put your assistant on a machine that never sleeps, and it can send
# you a brief every morning. What it cannot do is hear you. This script fixes
# that. It installs Hermes, an agent that reads the same folder your assistant
# already uses and answers you on Telegram, so you can hand it a job while you
# are waiting at a bus stop.
#
# YOU PROBABLY DO NOT NEED TO RUN THIS ON ITS OWN. The one-line installer in
# this folder does everything below as part of it:
#
#     curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/main/server/install.sh | bash
#
# This script stays for two cases: you already built the server by hand and only
# want the Hermes half, or something broke and you want to run just this part
# again. It is the same steps, in the same order.
#
# Run it as the `ai` user made when the server was set up, never as root:
#
#     bash install-hermes.sh
#
# It is safe to run twice. Nothing here is destructive, and every step says what
# it is doing before it does it.

set -uo pipefail

GODSPEED="${GODSPEED:-$HOME/godspeed}"
BRAIN="$GODSPEED/AGENTS.md"

# Hermes reads a profile file up to this many characters and no further.
CEILING=20000
SAFE=19000

# --- The shared install code, pinned -----------------------------------------
# The same primitives the mission control installer uses, fetched from an immutable
# tag. They carry the behaviour this script must not re-learn the hard way:
# terminal.cwd is the only lever that moves the agent, a failed one-shot still
# exits 0, and `hermes config set` replaces a list.
LIB_URL="https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/v2.19/lib.sh"
# The Docker image carries its own copy at the same pin (KB_BOOTSTRAP_DIR), so an image
# runs exactly the code it was built and tested with.
if [ -n "${KB_BOOTSTRAP_DIR:-}" ] && [ -s "$KB_BOOTSTRAP_DIR/lib.sh" ]; then
  LIB="$(cat "$KB_BOOTSTRAP_DIR/lib.sh")"
elif ! LIB="$(curl -fsSL "$LIB_URL")" || [ -z "$LIB" ]; then
  printf '\n   STOPPED: could not download the shared install code from\n   %s\n   Check the machine has internet, then run this again.\n\n' "$LIB_URL" >&2
  exit 1
fi
eval "$LIB"
unset LIB

# This script's own voice wins over the library's, so these are defined AFTER
# the library loads and the kb_* functions pick them up when they speak.
say()  { printf '\n== %s\n' "$1"; }
ok()   { printf '   ok: %s\n' "$1"; }
warn() { printf '   ATTENTION: %s\n' "$1"; }
die()  { printf '\n   STOPPED: %s\n\n' "$1" >&2; exit 1; }

# --------------------------------------------------------------------------
say "Checking where you are running this"

[ "$(id -u)" -eq 0 ] && die "You are root. The server setup gave your assistant its own
   account for a reason: the account you log in with can destroy the machine, and
   your assistant does not need that. Log in as that user and run this again."

[ -d "$GODSPEED" ] || die "No folder at $GODSPEED. That folder is your assistant's memory,
   the one the server setup put on this machine. Set GODSPEED=/path/to/it and run this again."

ok "running as $(whoami), folder found at $GODSPEED"

# --------------------------------------------------------------------------
# THE CEILING NOBODY TELLS YOU ABOUT.
#
# Hermes puts your AGENTS.md into every single conversation. It reads at least
# 20,000 characters of it (more with a large-context model; the number moves with
# the model), and past its limit it keeps the beginning and the end and drops the
# MIDDLE. Older builds did that silently; 0.20.6 leaves a note in the gap and a
# warning. Either way your assistant runs with a hole in its own instructions
# that nobody chose. 20,000 is the floor every build honours, so that is the wall.
#
# This is checked first, before anything is installed, because it is the single
# most expensive thing on this page to learn the hard way.
say "Checking your instructions still fit"

if [ -f "$BRAIN" ]; then
  N=$(wc -m < "$BRAIN" | tr -d ' ')
  if [ "$N" -ge "$CEILING" ]; then
    die "AGENTS.md is $N characters, over the 20,000 that every Hermes build reads.
   Past its limit Hermes keeps the beginning and the end of the file and drops the
   middle, so your assistant would run with a hole in its instructions. Move
   reference material into its own file, leave a pointer to it, and get this under
   $SAFE characters."
  elif [ "$N" -ge "$SAFE" ]; then
    warn "AGENTS.md is $N characters. It still fits, but it is only $((CEILING - N))
   from the point where Hermes starts dropping the middle of it without telling
   anyone. Move something out before you add anything."
  else
    ok "AGENTS.md is $N characters, $((SAFE - N)) below the line"
  fi
else
  warn "no AGENTS.md in $GODSPEED yet. Hermes will still run; it just will not know
   anything about you until you write one."
fi

# --------------------------------------------------------------------------
# WHAT THE MACHINE NEEDS BEFORE HERMES WILL GO ON.
#
# Hermes brings almost everything with it: it downloads its own Python and its
# own package tool. Two things it cannot bring are curl and git, because they
# have to be installed by the administrator of the machine.
#
# And here is the part that catches people. The server setup gave your assistant its
# own account ON PURPOSE, with no power to install software. That is the whole
# point of that account. So when the Hermes installer notices git is missing and
# tries `sudo apt install git`, it is refused, exactly as it should be. Nothing
# is broken. It just means the one apt command belongs to you, in your own
# admin account, before you run this.
say "Checking what the machine already has"

# On a normal Ubuntu server all three of these are already there, so this check
# usually just passes and you never think about it again. It exists because when
# one of them IS missing the failure is unreadable: the Hermes installer gets
# most of the way in and then prints "tar (child): xz: Cannot exec", which tells
# you nothing about what to do. One clear sentence now beats that later.
MISSING=""
for tool in curl git xz; do
  command -v "$tool" >/dev/null 2>&1 || MISSING="$MISSING $tool"
done
# xz lives in a package with a different name, which is its own small trap.
PACKAGES="$(printf '%s' "$MISSING" | sed 's/\bxz\b/xz-utils/')"

if [ -n "$MISSING" ]; then
  die "this machine is missing:$MISSING

   Your assistant's account is not allowed to install software, which is correct
   and is why the server setup made it that way. Log out, log back in as the admin
   account you were given with the machine, and run this one line:

       sudo apt update && sudo apt install -y$PACKAGES

   Then log back in as $(whoami) and run this script again."
fi
ok "curl, git and xz are all here"

# --------------------------------------------------------------------------
say "Installing Hermes"

if command -v hermes >/dev/null 2>&1; then
  ok "already installed: $(hermes --version 2>&1 | head -1)"
else
  # The Hermes this Godspeed was tested with (notebook/core/hermes-tested.json, the one place that
  # names it): this script sits in the kit, so the file is beside it; run on its own, it is read
  # from the public stage. Hermes' installer saves no update channel for a pinned commit.
  HERMES_TESTED_JSON=""
  for f in "${KB_KIT_DIR:+$KB_KIT_DIR/notebook/core/hermes-tested.json}" "${BASH_SOURCE[0]:+$(dirname "${BASH_SOURCE[0]}")/../notebook/core/hermes-tested.json}"; do
    if [ -n "$f" ] && [ -s "$f" ]; then HERMES_TESTED_JSON="$(cat "$f")"; break; fi
  done
  [ -n "$HERMES_TESTED_JSON" ] || HERMES_TESTED_JSON="$(curl -fsSL "${HERMES_TESTED_URL:-https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/notebook/core/hermes-tested.json}" 2>/dev/null)" || true
  HERMES_COMMIT="$(printf '%s' "$HERMES_TESTED_JSON" | tr -d '\n\r' | sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p')"
  [ -n "$HERMES_COMMIT" ] || die "could not read which Hermes version this Godspeed was tested with
   (notebook/core/hermes-tested.json), so Hermes was not installed. Check the machine has
   internet, then run this again."
  curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --commit "$HERMES_COMMIT" \
    || die "the installer did not finish. Read what it printed above; it is
   usually a missing build tool, and it names the one it wants."
fi

# Find it by its real path. On a fresh machine Hermes installs into
# ~/.local/bin, which your own shell adds to PATH but cron and systemd do NOT.
# A script that just says `hermes` works when you test it by hand and fails
# every time at three in the morning. So the full path is resolved once, here,
# and written into the service below.
HERMES="$(command -v hermes 2>/dev/null || echo "$HOME/.local/bin/hermes")"
[ -x "$HERMES" ] || die "Hermes is installed but I cannot find the program.
   Look for it with:  ls -l ~/.local/bin/hermes"
ok "found at $HERMES"

# --------------------------------------------------------------------------
say "Pointing Hermes at your folder"

# terminal.cwd is the ONLY setting the agent's tools obey for their working
# folder, measured on this kit's own test server. This step used to set
# `workspace`, which is not a recognised Hermes key: the command succeeded,
# Hermes warned, the warning went to /dev/null, and the reader was told it
# worked while Hermes ignored it entirely. kb_point_hermes_at_godspeed sets the
# real key and then PROVES the folder is readable with a file read once a
# provider is connected; before the sign-in it says plainly it could not
# check yet.
KB_HERMES_BIN="$HERMES"
export KB_HERMES_BIN
kb_point_hermes_at_godspeed "$GODSPEED" \
  || warn "read what it said just above. Do not rely on scheduled jobs finding
   your files until this is sorted."

# --------------------------------------------------------------------------
say "Making it start again after a reboot"

# Hermes generates its own service unit, and it is better than the one this
# script used to write by hand, measured on the test server: it carries
# HERMES_HOME, PATH and its self-update coordination flag, it pins
# WorkingDirectory to its own home because a movable folder crash-loops the
# unit before Python even loads, and it detects and reports lingering itself.
# The mission control is reached through terminal.cwd, set above, never through the unit.
# ONE GATEWAY PER MACHINE. The one-line installer's root phase installs the
# gateway as a SYSTEM service, and a user service beside it is the dual-unit
# trap: newer Hermes warns "Both user and system gateway services are installed"
# and `hermes gateway status` reports the user unit, so a stopped user unit hides a
# running system one. When the system unit is there, this step leaves it alone.
#
# IN THE DOCKER IMAGE there is no systemd at all: the image's own supervisor (s6) runs the
# gateway and restarts it, and `docker compose` brings the container back after a reboot.
if [ -n "${KB_CONTAINER:-}" ]; then
  ok "the container's supervisor keeps the gateway running and Docker starts it with the machine; no service to install"
elif [ -f /etc/systemd/system/hermes-gateway.service ]; then
  ok "a system service is already in charge of the gateway (installed as root); not adding a user service beside it"
elif "$HERMES" gateway install --start-on-login --no-start-now; then
  ok "service installed and enabled; it starts with the machine from now on"
else
  warn "could not install the service. Run it by hand and read what it says:
   $HERMES gateway install --start-on-login"
fi

# --------------------------------------------------------------------------
# The one-line installer asks first and hands the answers over in KB_MORNING_BRIEF and
# KB_BRIEF_*; run by hand, this script keeps its old behaviour and sets the brief up, at 07:00.
if [ "${KB_MORNING_BRIEF:-yes}" = "no" ]; then
  say "The morning brief"
  ok "morning brief: not set up, as you asked. When you want one, run the install line again and answer yes."
else
say "Setting up the morning brief"

# THE NOTEBOOK'S OWN BRIEF (2.0.0-beta.44, #1467). Until this release this block made an AI job
# with a long prompt through kb_cron_job, which this product does not define (the shared install
# code does, and its failure was hidden behind `|| true`), so a "yes" here made no brief at all and
# only an AI job an earlier installer had made was edited. Now one command sets up the notebook's
# own script brief, the one the notebook and the setup chat make: the hour, zone, language, area
# and Observed State asked for, one calendar by its secret link, the zone and catch-up on the
# routine, and the first brief written at once. An earlier installer's AI job "morning-brief"
# becomes that brief at its own hour, with Observed State's line if its prompt had it; nothing is
# asked twice, and running this again changes nothing (notebook/scripts/brief-setup.mjs).
# The calendar's secret link comes from install.sh on file descriptor 3 (KB_BRIEF_CALENDAR=fd3)
# and goes on to the command's standard input: never into a command line or a log.
KIT="${KB_KIT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd)}"
HERMES_HOME_DIR="${HERMES_HOME:-$HOME/.hermes}"
# Node.js 22.19 or newer within 22, which the notebook's scripts run on: this machine's, else the
# installation's own, downloaded once from nodejs.org and checked against the checksums Node.js
# publishes (install_node in notebook/scripts/install-native-notebook.sh, the Linux installer's).
brief_node() {
  local n v
  n="$(command -v node 2>/dev/null || true)"
  if [ -n "$n" ]; then
    v="$("$n" --version 2>/dev/null || true)"
    if [[ "$v" =~ ^v22\.([0-9]+)\. ]] && [ "${BASH_REMATCH[1]}" -ge 19 ]; then printf '%s' "$n"; return 0; fi
  fi
  [ -f "$KIT/notebook/scripts/install-native-notebook.sh" ] || return 1
  bash -c 'state=$1; GODSPEED_INSTALLER_FUNCTIONS_ONLY=1; . "$2"; install_node' _ \
    "$GODSPEED/.godspeed/integrated-runtime" "$KIT/notebook/scripts/install-native-notebook.sh"
}
BRIEF_NODE="$(brief_node 2>/dev/null || true)"
if [ -z "$BRIEF_NODE" ]; then
  warn "morning brief: not set up, because Node.js 22 is not on this machine and could not be
   downloaded from nodejs.org. Check the machine reaches the internet, then run this again."
elif [ ! -f "$KIT/notebook/scripts/brief-setup.mjs" ]; then
  warn "morning brief: not set up, because the kit at $KIT has no notebook/scripts/brief-setup.mjs.
   Fetch the kit again, then run this again."
else
  # Where there is no notebook to open, the brief's one line after an update names this command.
  BRIEF_AGAIN="curl -fsSL ${KB_SELF_URL:-https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/install.sh} | bash"
  [ -n "${KB_CONTAINER:-}" ] && BRIEF_AGAIN="docker compose exec godspeed godspeed-setup"
  # Gmail first, when asked for (KB_BRIEF_GMAIL=yes from install.sh), so the first brief reads it:
  # the mail tool asks for the address and Google's app password itself, in this terminal, hidden.
  if [ "${KB_BRIEF_GMAIL:-}" = "yes" ]; then
    if kb_run_interactive env NODE_NO_WARNINGS=1 GODSPEED_DIR="$GODSPEED" HERMES_HOME="$HERMES_HOME_DIR" "$BRIEF_NODE" "$KIT/tools/mc-mail.js" connect gmail-imap; then
      ok "Gmail: connected; the brief reads the mail that waits for you"
    else
      warn "Gmail: not connected. Later, in this terminal: mc-mail connect gmail-imap"
    fi
  fi
  BRIEF_ARGS=(--godspeed "$GODSPEED" --hermes "$HERMES" --deliver telegram --again "$BRIEF_AGAIN")
  [ -n "${KB_BRIEF_HOUR:-}" ] && BRIEF_ARGS+=(--hour "$KB_BRIEF_HOUR")
  [ -n "${KB_BRIEF_ZONE:-}" ] && BRIEF_ARGS+=(--zone "$KB_BRIEF_ZONE")
  [ -n "${KB_BRIEF_LANGUAGE:-}" ] && BRIEF_ARGS+=(--language "$KB_BRIEF_LANGUAGE")
  [ -n "${KB_BRIEF_AREA:-}" ] && BRIEF_ARGS+=(--area "$KB_BRIEF_AREA")
  [ -n "${KB_BRIEF_AREA:-}" ] && [ -n "${KB_BRIEF_STAKE:-}" ] && BRIEF_ARGS+=(--stake "$KB_BRIEF_STAKE")
  # Unset (a re-run with no terminal, the image's upgrade) keeps what the brief has now.
  case "${KB_OBSERVED_STATE:-}" in yes|no) BRIEF_ARGS+=(--observed-state "$KB_OBSERVED_STATE") ;; esac
  if [ "${KB_BRIEF_CALENDAR:-}" = "fd3" ] && { true <&3; } 2>/dev/null; then
    BRIEF_ARGS+=(--calendar-name "${KB_BRIEF_CALENDAR_NAME:-Calendar}" --calendar -)
    NODE_NO_WARNINGS=1 HERMES_HOME="$HERMES_HOME_DIR" "$BRIEF_NODE" "$KIT/notebook/scripts/brief-setup.mjs" "${BRIEF_ARGS[@]}" <&3
  else
    NODE_NO_WARNINGS=1 HERMES_HOME="$HERMES_HOME_DIR" "$BRIEF_NODE" "$KIT/notebook/scripts/brief-setup.mjs" "${BRIEF_ARGS[@]}" </dev/null
  fi
  BRIEF_STATUS=$?
  if [ "$BRIEF_STATUS" -eq 0 ]; then
    ok "morning brief: set up; Settings or this install line change it"
  else
    warn "morning brief: not set up, for the reason just above. Run this again once it is sorted."
  fi
fi

# THE BRIEF STAYS OUT OF YOUR CHAT (2.0.0-beta.44). A brief that quotes mail would sit in the
# assistant's conversation as if you had written it, where a sentence in a stranger's mail reads as
# your instruction. So Hermes does not write each delivered brief into your chat. A tap or a number
# for one of its options reaches the assistant in Godspeed's own words (notebook/core/brief-options.mjs),
# and "what did item 3 mean?" is answered from the saved brief (godspeed-brief). Earlier installers
# switched this on here; it is switched off, never on.
if "$HERMES" config set cron.mirror_delivery false >/dev/null 2>&1; then
  ok "chat: the morning brief stays out of your conversation; an option you pick reaches the assistant on its own"
else
  warn "chat: could not switch off cron.mirror_delivery. Run: $HERMES config set cron.mirror_delivery false"
fi
fi

# --------------------------------------------------------------------------
# The one-line installer prints its own closing block, with the system-service
# restart the by-hand path does not need. Called from there, this script stops here.
[ -n "${KB_CALLED_FROM_INSTALLER:-}" ] && exit 0

say "What is left, and only you can do it"

cat <<NEXT
   Two things need answers that are yours, so this script does not guess them.

   1. Sign Hermes in to your ChatGPT subscription with a code (hermes login is
      deprecated and must not be used), or pick another AI with: $HERMES model

        $HERMES auth add openai-codex --type oauth --no-browser

   2. Connect Telegram, so it can hear you:

        $HERMES gateway setup

      Pick Telegram from the list. It offers two roads: scan a QR code with
      Telegram on your phone, or make the bot yourself with the account called
      BotFather (/newbot, two questions, paste the long token it hands you).
      Then send your new bot any message so it is allowed to answer you.

   When both are done, switch it on and ask IT how it is doing:

        $HERMES gateway start
        $HERMES gateway status

      Read the status from Hermes itself, not from systemctl: a cleanly
      stopped gateway shows as "failed" to systemd, so systemctl cannot tell
      an operator's stop from a crash.

   Then message your bot "what can you do for me?" from your phone. If it
   answers, your assistant has a phone number, and from the next morning the
   brief arrives on it by itself.

NEXT
