#!/usr/bin/env bash
# =============================================================================
# Teach It Once - the always-on server, in one line.
#
# This puts your folder on a machine that never
# sleeps, runs Hermes there as a service that starts with the machine, connects
# your Telegram bot to it, and puts the morning brief on Hermes' own clock.
#
# On the server you just rented, logged in as root, paste this:
#
#   curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/install.sh | bash
#
# It is safe to run twice. Nothing here deletes anything.
#
# What it does on its own, first as root and then as your assistant's account:
#   - installs what the machine is missing (git, curl, xz, jq, the GitHub tool)
#   - makes a separate account for your assistant, so it is never root
#   - installs Hermes for that account, tells it where your folder will be,
#     connects a Telegram bot of yours to it (one token pasted, one Start press from
#     your phone on a link with a one-time code; the id is read from the bot's own message log), and installs
#     its gateway as a system service (root's one job, done once)
#   - signs Hermes in to your ChatGPT account with a code you type on any device
#   - fetches your folder from GitHub, or starts a fresh one and creates its
#     private GitHub repository (a code again in either case)
#   - wires the folder exactly the way the laptop installer does, proves Hermes
#     can read it, and, if you say yes, puts the morning brief on Hermes' clock
#   - puts a watchdog on the machine's own clock (server/install-watchdog.sh):
#     a plain check that restarts a dead gateway, a second Hermes on the same
#     sign-in that reads the logs four times a day and reports to Telegram,
#     and a half-hourly proof that the second Hermes can still answer
#
# What it asks you: a Telegram bot token (Enter skips); whether a repository
# already holds your folder, and for a fresh godspeed what its new private repository
# should be called; whether to put the morning brief on the clock (opt-in). Plus
# two codes. What only you can do afterwards: paste server/open-the-door.sh, then
# point the Hermes app on your computer at the server.
#
# The by-hand version of all of this is in server/setup.md, for when something
# breaks and you want to know what it did.
# =============================================================================

# Not `set -e`: the shared primitives report a failure and return, and a
# half-wired server that says WHICH half beats one that quit on the first snag.
set -uo pipefail

KB_TAG="setup"
export KB_TAG

# This script's own address. reexec_as_user re-downloads it to hand it to the
# assistant's account, because a script arriving through a pipe has no file on
# disk to re-run. It reads the public stage, beta, which holds the version the
# maintainer promoted, so a merge into main does not reach this server's owner.
# Overridable so a test can hand it a local copy.
KB_SELF_URL="${KB_SELF_URL:-https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/install.sh}"
export KB_SELF_URL

# The pin is a full commit (or an immutable tag), never the moving v2 branch, so this installer
# runs exactly the code that passed its end-to-end runs until this line is edited. Everything
# that reads it takes either: the raw lib.sh address below, fetch_repo, KB_BRANCH for
# setup-godspeed.sh, open-the-door.sh's own copy of the line, and the Docker image, which reads
# this line. Until 28 October 2026 it was the tag v2.18, whose email note named book chapters and
# never asked the mail tool (product issue #81). The pin is past 8ac85e0, the commit the Windows,
# Mac and Linux setup moved to for that fix, and past the one after it that keeps the version 2
# notebook's Menerio import line off a server, which has no such notebook. 2.0.0-beta.11 pins
# kit-bootstrap main as merged for it (#3 and #4), the same commit its Windows setup is built with;
# 2.0.0-beta.15 pins main as merged for #5 (the old Windows folder names move; it changes only
# Windows files, so a server runs the same code as before), again the same as its Windows setup.
# 2.0.0-beta.41 pins the tag v2.19 (its commit): the only change from the commit before is that
# kb_install_hermes honours KB_HERMES_COMMIT, which this installer does not set because it installs
# Hermes itself, pinned, a few lines into phase 1. Since 28 December 2026 it pins main as merged for
# #11: when the setup goes on as the assistant's account, root no longer writes in that account's home.
# Later the same day it pins the tag v2.20 (its commit, #12): root never starts the assistant's program
# either (the gateway service file is written from text the account produced, after a check). Then the
# tag v2.21 (its commit, #13): a download that goes silent ends after two minutes instead of never.
KB_PIN="42c25fa5019a1e37ee518be89b511cf06f1bcf92"
LIB_URL="https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/$KB_PIN/lib.sh"

# The Hermes this Godspeed was tested with: the one file notebook/core/hermes-tested.json names it,
# and nothing else in this script names a Hermes version. Read from this checkout (the image's kit,
# or the kit this script sits in) when there is one, otherwise from the public stage, because a
# script arriving through a pipe has no file beside it. Prints the 40-character commit, or nothing.
HERMES_TESTED_URL="${HERMES_TESTED_URL:-${KB_SELF_URL%/server/install.sh}/notebook/core/hermes-tested.json}"
hermes_tested_commit() {
  local json="" here="" f
  if [ -f "${BASH_SOURCE[0]:-}" ]; then here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"; fi
  for f in "${KB_KIT_DIR:+$KB_KIT_DIR/notebook/core/hermes-tested.json}" "${here:+$here/../notebook/core/hermes-tested.json}"; do
    if [ -n "$f" ] && [ -s "$f" ]; then json="$(cat "$f")"; break; fi
  done
  [ -n "$json" ] || json="$(curl -fsSL "$HERMES_TESTED_URL" 2>/dev/null)" || true
  printf '%s' "$json" | tr -d '\n\r' | sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p'
}

# The agent cage (see "The agent cage" in phase 1): one file from kit-bootstrap at its
# own immutable tag, checked against this hash before it runs. A bump is these two lines;
# server/test-agent-cage.sh checks they still describe the same file.
AGENT_CAGE_PIN="agent-cage-v1.0.2"
AGENT_CAGE_SHA256="8b995b52a76220c94d9d8f25e9a406a0164e06c0a4da6cd0afd048353379bc9e"
AGENT_CAGE_URL="${AGENT_CAGE_URL:-https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/$AGENT_CAGE_PIN/agent-cage.sh}"
KIT_REPO="https://github.com/MichaelZelbel/godspeed-mission-control.git"
AI_USER="${AI_USER:-ai}"
GODSPEED="${GODSPEED:-}"            # settled below: the assistant's home + /godspeed unless told otherwise
GODSPEED_REPO="${GODSPEED_REPO:-}"  # a mission control you already keep on GitHub; empty means ask, or start fresh

# --- The shared groundwork ---------------------------------------------------
# Every one of our installers needs the same first hundred lines. They live in
# one repository now, so a fix reaches all of them. See kit-bootstrap/README.md.
#
# KB_CONTAINER=1 is the Docker image (docker/ in this repository). There the machine's half
# is already done by the image: no root, no systemd, no second account (the image runs as
# its own non-root user), a supervisor that keeps the gateway up, and the container's own
# CPU, memory and process limits in place of the agent cage. So only phase 2 runs, plus
# the Telegram stop that phase 1 owns on a plain server. The image carries the kit and
# kit-bootstrap at this file's pin (KB_KIT_DIR, KB_BOOTSTRAP_DIR), so it runs exactly the
# code it was built and tested with.
KB_CONTAINER="${KB_CONTAINER:-}"
if [ -n "${KB_BOOTSTRAP_DIR:-}" ] && [ -s "$KB_BOOTSTRAP_DIR/lib.sh" ]; then
  LIB="$(cat "$KB_BOOTSTRAP_DIR/lib.sh")"
elif ! LIB="$(curl -fsSL "$LIB_URL")" || [ -z "$LIB" ]; then
  echo "Could not download the installer's shared parts from:" >&2
  echo "  $LIB_URL" >&2
  echo "Check the machine has internet, then run this again." >&2
  exit 1
fi
eval "$LIB"
unset LIB

# --- Telegram, from one token --------------------------------------------------
# Hermes switches Telegram on by itself when TELEGRAM_BOT_TOKEN is in its env file
# (gateway/config_env.py, the credential-gated enable), reads who may talk to it
# from TELEGRAM_ALLOWED_USERS, and gives `hermes send -t telegram`, the morning
# brief and the watchdog their address from TELEGRAM_HOME_CHANNEL, the line that
# /sethome would otherwise write. So three lines in ~/.hermes/.env are the whole
# connection, and the reader's id comes from the bot's own message log after one
# "hi" from their phone, the way the other kits do it. No web page, no /sethome.
# Until 2026-09-06 this installer left Telegram to the door's web page, and the
# reader ended the server chapter with a running Hermes they could not talk to.
# The token is never printed and never logged; it only ever travels in the URL of
# a curl call whose errors are discarded.
telegram_api() { curl -fsS -m 15 "https://api.telegram.org/bot$1/$2" 2>/dev/null; }

# Everything in the assistant's own folder is written BY the assistant's account, never by root.
# That account can replace any file or folder in its home with a link to somewhere else; a root
# that writes, chowns or chmods there would follow the link and change a system file. So root
# starts the account and hands it the work. Runs a command as $1 (the account), or at once when
# this already is that account.
as_owner() {   # $1 account  then the command and its arguments; standard input is passed on
  local who="$1"; shift
  if [ "$(id -u)" = 0 ] && [ "$who" != "$(id -un)" ]; then
    su -s /bin/bash "$who" -c "$(printf '%q ' "$@")"
  else
    "$@"
  fi
}

# Runs as the account that owns the file. Standard input: the token, the user id and the chat id, one per line.
telegram_write_file() {   # $1 env file
  local env_file="$1" token="" uid="" cid=""
  IFS= read -r token; IFS= read -r uid; IFS= read -r cid
  mkdir -p "$(dirname "$env_file")" && touch "$env_file" || return 1
  chmod 600 "$env_file"
  sed -i '/^TELEGRAM_BOT_TOKEN=/d;/^TELEGRAM_ALLOWED_USERS=/d;/^TELEGRAM_HOME_CHANNEL=/d' "$env_file"
  {
    printf 'TELEGRAM_BOT_TOKEN=%s\n' "$token"
    printf 'TELEGRAM_ALLOWED_USERS=%s\n' "$uid"
    printf 'TELEGRAM_HOME_CHANNEL=%s\n' "$cid"
  } >> "$env_file"
}

telegram_write() {   # $1 env file  $2 owner  $3 token  $4 user id  $5 chat id
  printf '%s\n%s\n%s\n' "$3" "$4" "$5" \
    | as_owner "$2" bash -c "$(declare -f telegram_write_file); telegram_write_file \"\$1\"" _ "$1"
}

# Never "connected" when nothing was written: the assistant would start without its bot.
telegram_not_saved() { warn "the Telegram settings could not be saved in $1, so the assistant is not connected to Telegram yet. Check that the disk is not full, then run this one line again."; }

# A one-time code for the start link: 32 letters and digits, unguessable, never kept on disk.
telegram_start_code() { head -c 16 /dev/urandom 2>/dev/null | od -An -tx1 | tr -d ' \n'; }

telegram_hello() {   # $1 env file  $2 owner  $3 token  $4 bot username  $5 owner's Telegram id, when the QR way named it
  local env_file="$1" owner="$2" token="$3" bot="$4" named="${5:-}" upd="" last="" uid="" cid="" who="" code="" i
  # The onboarding service named the person who tapped "Create Bot": in a private chat their
  # chat id is their own id, so there is no first message to wait for.
  case "$named" in
    ''|*[!0-9]*) named="" ;;
  esac
  if [ -n "$named" ]; then
    telegram_write "$env_file" "$owner" "$token" "$named" "$named" || { telegram_not_saved "$env_file"; return 1; }
    ok "Telegram: @$bot answers the person who made it (id $named) and nobody else; a stranger gets a pairing code and waits for you"
    log "One last thing: open @$bot in Telegram and press Start (or send it \"hi\") once. A bot can only write to someone who has opened it, and the morning brief and the watchdog's alerts arrive in that chat."
    return 0
  fi
  # Not "whoever writes first": a bot's name can be found in Telegram's search by anybody, so a
  # stranger who writes in that minute would own the assistant. The owner is the one who sends
  # "/start <code>", the code made here and shown only on this screen (the link form of it is what
  # the Docker setup, docker/rootfs/usr/local/bin/godspeed-telegram-setup, shows too).
  code="$(telegram_start_code)" || code=""
  if [ -z "$code" ]; then
    warn "could not make a one-time code for the start link, so nobody can be paired safely. The token is kept. Run this one line again."
    telegram_write "$env_file" "$owner" "$token" "" "" || telegram_not_saved "$env_file"
    return 1
  fi
  cat <<HOW
   Now open this link on your phone and press Start:

     https://t.me/$bot?start=$code

   No Start button? Send @$bot this message instead: /start $code
   Only the person who sends that code can talk to your assistant, so a
   stranger who finds the bot gets nothing. The code works on this server only.
HOW
  ask "Press Enter once you have pressed Start" "" >/dev/null
  for i in $(seq 1 20); do
    upd="$(telegram_api "$token" 'getUpdates?timeout=0')" || upd=""
    last="$(printf '%s' "$upd" | jq -c --arg code "$code" '[.result[]? | select(.message.chat.type=="private") | select(((.message.text // "") | gsub("^\\s+|\\s+$";"")) == "/start " + $code) | .message] | last // empty' 2>/dev/null)"
    [ -n "$last" ] && break
    [ "$i" -eq 1 ] && log "Waiting for your Start in @$bot..."
    sleep 3
  done
  if [ -z "$last" ]; then
    warn "the start code has not reached @$bot yet, so the server does not know your number and nobody can talk to it. The token is kept. Open the link, press Start, then run this one line again; it makes a new link and picks up here."
    telegram_write "$env_file" "$owner" "$token" "" "" || telegram_not_saved "$env_file"
    return 1
  fi
  uid="$(printf '%s' "$last" | jq -r '.from.id')"
  cid="$(printf '%s' "$last" | jq -r '.chat.id')"
  who="$(printf '%s' "$last" | jq -r '.from.first_name // .from.username // "you"')"
  telegram_write "$env_file" "$owner" "$token" "$uid" "$cid" || { telegram_not_saved "$env_file"; return 1; }
  ok "Telegram: @$bot answers $who (id $uid) and nobody else; a stranger gets a pairing code and waits for you"
  ok "the morning brief and the watchdog's alerts land in that same chat"
  return 0
}

# --- Telegram by QR code (2.0.0-beta.44) -------------------------------------------
# Hermes 1.0 makes the bot itself: the person scans a QR code, Telegram opens, one tap on
# "Create Bot", and the token comes back here. This runs Hermes' own code with Hermes' own
# Python (notebook/assistant-files/telegram-pairing.py `terminal`, which draws the code on the
# screen and waits up to three minutes); nothing here speaks the onboarding service's protocol.
# When anything fails the BotFather way below follows, unchanged.
# Hermes' Python: KB_HERMES_PYTHON, else the one Hermes' launcher runs, else its own venv.
hermes_python() {
  local launcher="${HERMES_BIN:-}" real py="" line cand
  [ -n "$launcher" ] || launcher="$(kb_hermes_bin 2>/dev/null)" || launcher=""
  if [ -n "${KB_HERMES_PYTHON:-}" ]; then printf '%s' "$KB_HERMES_PYTHON"; return 0; fi
  if [ -n "$launcher" ] && [ -r "$launcher" ]; then
    real="$(readlink -f "$launcher" 2>/dev/null || printf '%s' "$launcher")"
    line="$(head -n1 "$real" 2>/dev/null)"
    case "$line" in
      '#!'*) cand="${line#\#!}"; cand="${cand%% *}"; case "$cand" in */env|*/sh|*/bash) ;; *) py="$cand" ;; esac ;;
    esac
    if [ -z "$py" ]; then
      cand="$(sed -n 's/^[[:space:]]*exec[[:space:]]\{1,\}"\{0,1\}\([^" ]*python[0-9.]*\)"\{0,1\}.*/\1/p' "$real" 2>/dev/null | head -1)"
      [ -n "$cand" ] && py="$cand"
    fi
    if [ -z "$py" ]; then
      for cand in "$(dirname "$real")/python3" "$(dirname "$real")/../../venv/bin/python3" "$(dirname "$real")/../../.venv/bin/python3"; do
        [ -x "$cand" ] && { py="$cand"; break; }
      done
    fi
  fi
  if [ -z "$py" ]; then
    for cand in "${HERMES_DIR:-$HOME/.hermes}/hermes-agent/venv/bin/python3" "${AI_HOME:-$HOME}/.hermes/hermes-agent/venv/bin/python3"; do
      [ -x "$cand" ] && { py="$cand"; break; }
    done
  fi
  if [ -z "$py" ] || [ ! -x "$py" ]; then return 1; fi
  printf '%s' "$py"
}
# The helper beside this script, in the kit, or from the public stage when run through a pipe.
telegram_pairing_helper() {
  local here="" f
  if [ -f "${BASH_SOURCE[0]:-}" ]; then here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"; fi
  for f in "${KB_TELEGRAM_PAIRING_HELPER:-}" "${KB_KIT_DIR:+$KB_KIT_DIR/notebook/assistant-files/telegram-pairing.py}" "${here:+$here/../notebook/assistant-files/telegram-pairing.py}"; do
    if [ -n "$f" ] && [ -s "$f" ]; then printf '%s' "$f"; return 0; fi
  done
  f="$(mktemp 2>/dev/null)" || return 1
  curl -fsSL "${KB_SELF_URL%/server/install.sh}/notebook/assistant-files/telegram-pairing.py" -o "$f" 2>/dev/null && [ -s "$f" ] && { printf '%s' "$f"; return 0; }
  rm -f "$f"; return 1
}
# Sets QUICK_TOKEN, QUICK_BOT and QUICK_OWNER (the last may be empty); returns 1 when the quick way did not work.
telegram_quick() {
  local py helper src out="" token="" me="" bot="" owner="${1:-}" hd="" rc=0
  QUICK_TOKEN=""; QUICK_BOT=""; QUICK_OWNER=""
  py="$(hermes_python)" || return 1
  helper="$(telegram_pairing_helper)" || return 1
  src="${KB_HERMES_SOURCE:-$(cd "$(dirname "$py")/../.." 2>/dev/null && pwd)}"
  [ -f "$src/hermes_cli/__init__.py" ] || src="${HERMES_DIR:-$HOME/.hermes}/hermes-agent"
  log "Making your bot the quick way: scan the code below with your phone's camera."
  # Hermes draws its code and progress on standard error (the screen); the one answer line is on standard output.
  if kb_is_root; then
    # Hermes' Python and its source belong to the assistant's account, which can change them, so
    # root never runs them. The account runs them; root hands it a copy of the helper that the
    # account cannot change. Three minutes for the scan, and the account gets no input.
    [ -n "$owner" ] || return 1
    hd="$(mktemp -d)" || return 1
    chmod 755 "$hd" && cp "$helper" "$hd/telegram-pairing.py" && chmod 644 "$hd/telegram-pairing.py" || { rm -rf "$hd"; return 1; }
    # Read through a pipe with a limit, so a child of the account that keeps the output open cannot hold root for ever.
    out="$(kb_as_account "$owner" 200 "$py" -B -I "$hd/telegram-pairing.py" "$src" terminal | timeout 215 head -c 65536; exit "${PIPESTATUS[0]}")"; rc=$?
    rm -rf "$hd"
    [ "$rc" -eq 0 ] || return 1
  else
    out="$("$py" -B -I "$helper" "$src" terminal)" || return 1
  fi
  token="$(printf '%s' "$out" | tail -n1 | jq -r '.token // empty' 2>/dev/null)"
  [ -n "$token" ] || return 1
  if me="$(telegram_api "$token" getMe)" && printf '%s' "$me" | grep -q '"ok":true'; then
    bot="$(printf '%s' "$me" | jq -r '.result.username // empty')"
  else
    warn "Telegram did not accept the token the quick way returned"; return 1
  fi
  QUICK_TOKEN="$token"; QUICK_BOT="$bot"
  QUICK_OWNER="$(printf '%s' "$out" | tail -n1 | jq -r '.owner_user_id // empty' 2>/dev/null)"
  return 0
}

# The stop itself. Returns 0 when Telegram is connected at the end of it.
connect_telegram() {   # $1 env file  $2 owner
  local env_file="$1" owner="$2" token="" me="" bot="" tries=0
  # A token from an earlier run that never got its hello: finish that first.
  token="$(sed -n 's/^TELEGRAM_BOT_TOKEN=//p' "$env_file" 2>/dev/null | head -1)"
  if [ -n "$token" ]; then
    if me="$(telegram_api "$token" getMe)" && printf '%s' "$me" | grep -q '"ok":true'; then
      bot="$(printf '%s' "$me" | jq -r '.result.username // empty')"
      ok "a bot token is already here: @$bot. What is missing is your Start on its link."
      telegram_hello "$env_file" "$owner" "$token" "$bot"
      return $?
    fi
    warn "the bot token kept here from an earlier run is no longer accepted by Telegram; asking for a fresh one"
    as_owner "$owner" bash -c 'sed -i "/^TELEGRAM_BOT_TOKEN=/d;/^TELEGRAM_ALLOWED_USERS=/d;/^TELEGRAM_HOME_CHANNEL=/d" "$1"' _ "$env_file" 2>/dev/null || true
  fi
  # The quick way first, unless a token was handed over in the environment (KB_TELEGRAM_TOKEN).
  if [ -z "${KB_TELEGRAM_TOKEN:-}" ] && telegram_quick "$owner"; then
    ok "your bot is made: @$QUICK_BOT"
    telegram_hello "$env_file" "$owner" "$QUICK_TOKEN" "$QUICK_BOT" "$QUICK_OWNER"
    local rc=$?; QUICK_TOKEN=""; return $rc
  fi
  if [ -z "${KB_TELEGRAM_TOKEN:-}" ]; then warn "the quick way did not work just now; the BotFather way follows"; fi
  cat <<'WHY'
   Your assistant needs an ear. On a server there is no screen, so the ear is a
   Telegram bot of your own: you write to it from your phone, your assistant
   answers from your folder, and the morning brief and the watchdog's alerts
   land in the same chat. Making the bot takes two minutes, on your phone:

     1. In Telegram, open the account called BotFather and send it /newbot.
     2. It asks for a display name (anything) and a username, which must end
        in "bot" and must be free. It answers with a long line of letters and
        numbers in the shape 123456789:ABCdef... That is the token, and the
        token is the bot: keep it to yourself.
     3. Paste the token here. Press Enter with nothing to skip Telegram for
        now; running this one line again asks again.
WHY
  while :; do
    if [ -n "${KB_TELEGRAM_TOKEN:-}" ]; then
      token="$KB_TELEGRAM_TOKEN"; KB_TELEGRAM_TOKEN=""   # from the environment, once
    else
      token="$(ask "Paste the bot token, or press Enter to skip" "")"
    fi
    if [ -z "$token" ]; then
      warn "Telegram skipped. Your assistant has no ear yet; run this one line again when you have a bot token, and it asks for it first."
      return 1
    fi
    case "$token" in
      *:*) ;;
      *) warn "that does not look like a bot token: BotFather's has a colon in it, 123456789:ABCdef... Paste the whole line (Enter skips)."; continue ;;
    esac
    case "$token" in
      *[!A-Za-z0-9:_-]*) warn "that does not look like a bot token: it has characters a token never has. Paste the whole line from BotFather (Enter skips)."; continue ;;
    esac
    if me="$(telegram_api "$token" getMe)" && printf '%s' "$me" | grep -q '"ok":true'; then
      bot="$(printf '%s' "$me" | jq -r '.result.username // empty')"
      ok "the token is good: your bot is @$bot"
      break
    fi
    tries=$((tries+1))
    if [ "$tries" -ge 3 ]; then
      warn "Telegram did not accept that token three times. Skipping Telegram for now; check the token against BotFather's message and run this one line again."
      return 1
    fi
    warn "Telegram did not accept that token. Check it against BotFather's message and paste it again (Enter skips)."
  done
  telegram_hello "$env_file" "$owner" "$token" "$bot"
}

# =============================================================================
# PHASE 1 - as root: the things only an administrator may do
# =============================================================================
if [ -n "$KB_CONTAINER" ] && kb_is_root; then
  die "In the Docker image this runs as the assistant's account, never as root. Start it with:
   docker compose exec godspeed godspeed-setup"
fi
if kb_is_root; then
  say "Setting up the machine"

  need_tools git curl xz jq
  ok "git, curl, xz and jq are here"

  # Hermes' own installer builds one small native part (its terminal helper,
  # node-pty) and needs a C++ compiler for it. A fresh Ubuntu server has none,
  # and the assistant's account may not install one, so root does it here.
  # Found on the 2026-09-05 run: without it the Hermes installer stopped,
  # printed "sudo apt install build-essential", and this script died a line later.
  if ! command -v g++ >/dev/null 2>&1; then
    log "Installing the compiler Hermes' installer needs (build-essential)..."
    if [ "${KB_APT_UPDATED:-0}" -eq 0 ]; then
      apt-get update -y >/dev/null 2>&1 || warn "Could not refresh the software list; trying the install anyway."
      KB_APT_UPDATED=1
    fi
    DEBIAN_FRONTEND=noninteractive apt-get install -y build-essential >/dev/null 2>&1 \
      || die "Could not install build-essential, which Hermes' installer needs. Run
   'sudo apt install build-essential' by hand, read what it says, then run this again."
  fi
  ok "a C++ compiler is here, for the one part of Hermes that is built on the machine"

  # age locks the mission control's credentials and the Gmail app password (the book's Chapters
  # 31 and 32). The assistant's account cannot install it later, so root does it here. Until
  # 2026-09-30 only the Docker image had it, and connecting Gmail on a plain server stopped after
  # the app password was typed, with advice (run the installer again) that could not help.
  if ! command -v age >/dev/null 2>&1 || ! command -v age-keygen >/dev/null 2>&1; then
    log "Installing age, the small program that locks your credentials..."
    if [ "${KB_APT_UPDATED:-0}" -eq 0 ]; then
      apt-get update -y >/dev/null 2>&1 || warn "Could not refresh the software list; trying the install anyway."
      KB_APT_UPDATED=1
    fi
    DEBIAN_FRONTEND=noninteractive apt-get install -y age >/dev/null 2>&1 \
      || warn "Could not install age. Gmail and the notebook need it later: run 'apt install age' as root first."
  fi
  command -v age >/dev/null 2>&1 && ok "age is here, to lock your credentials"

  # Installed now, as root, because the assistant's account will not be allowed
  # to install software - and that is the point of that account, not a problem
  # with it.
  ensure_gh

  say "Making an account for your assistant"
  cat <<'WHY'
   The login you were given with this machine can destroy it. Your assistant
   does not need that, and on a server there is nobody awake at 3am to ask
   "are you sure?". So it gets its own account with its own home folder, and
   the safety comes from how little that account can reach.
WHY
  if ! id -u "$AI_USER" >/dev/null 2>&1; then
    adduser --disabled-password --gecos "" "$AI_USER" >/dev/null \
      || die "Could not create the account '$AI_USER'."
    ok "made the account '$AI_USER'"
  else
    ok "the account '$AI_USER' is already here"
  fi
  AI_HOME="$(getent passwd "$AI_USER" | cut -d: -f6)"
  [ -n "$AI_HOME" ] && [ -d "$AI_HOME" ] || die "The account '$AI_USER' has no home folder."
  GODSPEED="${GODSPEED:-$AI_HOME/godspeed}"

  # Hermes is installed FOR the assistant's account, by root, before the account
  # takes over. Root has to be the one to install the gateway as a system service
  # a few lines down, and the service needs the binary to exist first.
  say "Installing Hermes for that account"
  HERMES_BIN="$AI_HOME/.local/bin/hermes"
  if [ -x "$HERMES_BIN" ]; then
    ok "already installed: $(su - "$AI_USER" -c "'$HERMES_BIN' --version" 2>/dev/null | head -1)"
  else
    # Its output is kept, not thrown away: when it stops, the reason is in the log
    # and the reader is told where, instead of being sent to run it again blind.
    HERMES_LOG="$AI_HOME/hermes-install.log"
    # Pinned to the Hermes this Godspeed was tested with, so two installs a day apart run the
    # same Hermes. Hermes' own installer takes the commit (and saves no update channel, so
    # `hermes update` keeps offering newer stable releases).
    HERMES_COMMIT="$(hermes_tested_commit)"
    [ -n "$HERMES_COMMIT" ] || die "could not read which Hermes version this Godspeed was tested with
   (notebook/core/hermes-tested.json), so Hermes was not installed. Check the machine has
   internet, then run this one line again."
    # The redirect is made by the assistant's account, inside su: made by this shell (root) it would
    # follow a link the account left at that name and overwrite whatever it points to.
    su - "$AI_USER" -c "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash -s -- --commit $HERMES_COMMIT > $(printf '%q' "$HERMES_LOG") 2>&1" \
      || die "the Hermes installer did not finish for '$AI_USER'. Its output is in
   $HERMES_LOG; the last lines say why. Fix that, then run this one line again."
    [ -x "$HERMES_BIN" ] || die "the Hermes installer ran but left no program at $HERMES_BIN.
   Its output is in $HERMES_LOG; the last lines say what it still needed."
    ok "installed: $(su - "$AI_USER" -c "'$HERMES_BIN' --version" 2>/dev/null | head -1)"
  fi

  # THE ORDER HERE IS LOAD-BEARING. The gateway copies terminal.cwd into its own
  # environment once, when it starts (agent/runtime_cwd.py: "bridged once ... at
  # gateway/cron startup"). A gateway started before the folder is set works in
  # the wrong place until somebody restarts it, and a Telegram message would land
  # in the assistant's home rather than the mission control. So the folder's path is written
  # first, the service second, even though the folder itself arrives later.
  say "Telling Hermes where your folder will be"
  if su - "$AI_USER" -c "'$HERMES_BIN' config set terminal.cwd '$GODSPEED'" >/dev/null 2>&1; then
    ok "godspeed: Hermes will work in $GODSPEED"
  else
    warn "godspeed: could not set terminal.cwd for '$AI_USER'. The next phase tries again."
  fi

  # THE ORDER HERE IS LOAD-BEARING TOO. Telegram goes into Hermes' env file
  # BEFORE the gateway service is installed, so on a first run the gateway
  # starts with its ear already attached and nothing needs restarting. On a
  # second run the service is already up: it is stopped while the bot's message
  # log is read (a running gateway holds that log; Telegram hands it to one
  # reader at a time) and started again when the lines are written.
  say "Connecting your Telegram bot"
  AI_ENV="$AI_HOME/.hermes/.env"
  as_owner "$AI_USER" mkdir -p "$AI_HOME/.hermes"
  if grep -q '^TELEGRAM_BOT_TOKEN=.' "$AI_ENV" 2>/dev/null && grep -q '^TELEGRAM_ALLOWED_USERS=[0-9]' "$AI_ENV" 2>/dev/null; then
    ok "Telegram is already connected on this server; not asking again"
  elif [ "${KB_TELEGRAM_SKIP:-}" = "1" ]; then
    warn "Telegram skipped, as asked (KB_TELEGRAM_SKIP=1)"
  else
    GATEWAY_WAS_UP=""
    if systemctl is-active --quiet hermes-gateway 2>/dev/null; then
      systemctl stop hermes-gateway >/dev/null 2>&1 && GATEWAY_WAS_UP=1
    fi
    connect_telegram "$AI_ENV" "$AI_USER" || true
    if [ -n "$GATEWAY_WAS_UP" ]; then
      if systemctl start hermes-gateway >/dev/null 2>&1; then
        ok "the gateway is running again, with Telegram in its settings"
      else
        warn "the gateway did not start again: systemctl status hermes-gateway"
      fi
    fi
  fi

  say "Installing the gateway as a system service"
  cat <<'WHY'
   The timer that sends your morning brief lives inside this service, and the
   messenger answers from it. As a system service it starts when the machine
   does, with nobody logged in, and comes back after a reboot on its own.
   This is the one thing on this page that has to be done as root.
WHY
  KB_HERMES_BIN="$HERMES_BIN"
  export KB_HERMES_BIN
  kb_install_gateway "$AI_USER" || true

  # --- The agent cage ----------------------------------------------------------
  # Before the watchdog, because the watchdog's AI lines are written to run through
  # it. On 2026-09-21 one search an AI agent started on a server ran with an empty
  # folder name, searched the whole disk forever, outlived the connection that
  # started it, and held a processor core for five days until the hosting company
  # slowed the machine down. So every command an agent runs here gets a time limit
  # that also ends whatever it started, one core at most, and a place behind the
  # machine's own services. One file from kit-bootstrap, at a pinned tag, checked
  # against its hash (AGENT_CAGE_PIN and AGENT_CAGE_SHA256 at the top). A file that
  # does not match is never run. Safe to run again: install and watch-unit refresh.
  say "Putting a cage around your assistant's commands"
  cat <<'WHY'
   An assistant that works on a server will one day start a command that never
   ends. Closing the chat does not stop it, and it can keep the machine busy for
   days. So every command your assistant runs gets a time limit that also ends
   everything it started, at most one processor core, and a place behind the
   machine's own services.
WHY
  CAGE_TMP="$(mktemp)"
  CAGE_LOG="$(mktemp)"   # not a name made up in /tmp: any account on the machine could have left a link there
  if ! curl -fsSL "$AGENT_CAGE_URL" -o "$CAGE_TMP" 2>/dev/null || [ ! -s "$CAGE_TMP" ]; then
    warn "could not download the agent cage from $AGENT_CAGE_URL.
   Everything else still runs, without the cage. Run this one line again later."
  elif [ "$(sha256sum "$CAGE_TMP" | cut -d' ' -f1)" != "$AGENT_CAGE_SHA256" ]; then
    warn "REFUSED: the agent cage downloaded from $AGENT_CAGE_URL is not the file
   this installer was checked against (its SHA-256 differs from $AGENT_CAGE_SHA256).
   It was NOT run. Everything else still runs, without the cage. Tell the author."
  else
    install -m 0755 "$CAGE_TMP" /usr/local/sbin/agent-cage.sh
    if bash /usr/local/sbin/agent-cage.sh install; then
      # The gateway runs what the assistant types in Telegram; the dashboard (from
      # server/open-the-door.sh) runs what it types in the app. A glob is matched on
      # every patrol, so naming the dashboard before it exists is fine.
      bash /usr/local/sbin/agent-cage.sh watch-unit 'hermes-gateway*.service' >/dev/null || true
      bash /usr/local/sbin/agent-cage.sh watch-unit 'hermes-dashboard*.service' >/dev/null || true
      ok "agent cage $AGENT_CAGE_PIN installed and watching the gateway and the dashboard"
      if bash /usr/local/sbin/agent-cage.sh selftest >"$CAGE_LOG" 2>&1; then
        ok "the cage stopped a runaway test command, as it should"
        rm -f "$CAGE_LOG"
      else
        warn "the agent cage's self-test did not pass. Everything else still runs.
   What it said is in $CAGE_LOG; run 'agent-cage.sh selftest' as root to see it again."
      fi
    else
      warn "the agent cage did not install (read what it printed above). Everything else still runs."
    fi
  fi
  rm -f "$CAGE_TMP"   # $CAGE_LOG stays, the warning above names it

  # --- The watchdog ------------------------------------------------------------
  # Root's half lives in its own script, so a server built by hand can add it
  # alone, and so the test rig can run it alone. It is fetched from beside this
  # installer's own address, which is the same GitHub folder for a reader and a
  # local file for the rig. Its self-check runs once more at the end of phase 2,
  # after the sign-in, as the assistant's account.
  say "Putting a watchdog on the machine"
  cat <<'WHY'
   One day something stops: the gateway dies at three in the morning, or the
   sign-in runs out and every job with it. So the machine gets a patrol of its
   own, on the machine's clock rather than Hermes' clock, which stops when
   Hermes does. A plain check with no AI in it restarts a dead gateway. A
   second Hermes, sharing your ChatGPT sign-in and on a short leash, reads the
   logs four times a day and tells your Telegram only when something broke or
   was repaired. And every half hour a one-word question proves that second
   Hermes can still answer at all.
WHY
  WATCHDOG_INSTALL_URL="${WATCHDOG_INSTALL_URL:-${KB_SELF_URL%/*}/install-watchdog.sh}"
  if WD_SCRIPT="$(curl -fsSL "$WATCHDOG_INSTALL_URL")" && [ -n "$WD_SCRIPT" ]; then
    AI_USER="$AI_USER" bash -c "$WD_SCRIPT" \
      || warn "the watchdog reported a problem above. Everything else still runs; add it later with:
   curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/install-watchdog.sh | bash"
  else
    warn "could not download the watchdog's installer from $WATCHDOG_INSTALL_URL. Everything else still runs; add it later with:
   curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/install-watchdog.sh | bash"
  fi

  # `su -` starts the next phase with a clean environment, so the choices made
  # here travel in a small file the next phase reads once and deletes.
  CARRY="$AI_HOME/.kit-bootstrap-env"
  {
    printf 'GODSPEED=%q\n' "$GODSPEED"
    printf 'GODSPEED_REPO=%q\n' "$GODSPEED_REPO"
    printf 'AI_USER=%q\n' "$AI_USER"
    printf 'KB_SKIP_GODSPEED_PROOF=%q\n' "${KB_SKIP_GODSPEED_PROOF:-}"
    printf 'KB_SYNC_SOURCES=%q\n' "${KB_SYNC_SOURCES:-hermes}"
    printf 'KB_MORNING_BRIEF=%q\n' "${KB_MORNING_BRIEF:-}"
    printf 'KB_OBSERVED_STATE=%q\n' "${KB_OBSERVED_STATE:-}"
    # The brief's answers given to the root run, only those given: one left out is asked next.
    for v in KB_BRIEF_HOUR KB_BRIEF_ZONE KB_BRIEF_LANGUAGE KB_BRIEF_AREA KB_BRIEF_STAKE; do
      [ -n "${!v+x}" ] && printf '%s=%q\n' "$v" "${!v}"
    done
  } | as_owner "$AI_USER" bash -c 'umask 077; cat > "$1"' _ "$CARRY"   # written by the account, not by root

  # Hands the rest of this script to that account and does not come back.
  reexec_as_user "$AI_USER"
fi

# =============================================================================
# PHASE 2 - as the assistant's account: everything else
# =============================================================================
if [ -f "$HOME/.kit-bootstrap-env" ]; then
  # shellcheck disable=SC1090
  . "$HOME/.kit-bootstrap-env"
  rm -f "$HOME/.kit-bootstrap-env"
fi
GODSPEED="${GODSPEED:-$HOME/godspeed}"
KIT_DIR="${KB_KIT_DIR:-$HOME/teach-it-once-kit}"
BOOTSTRAP_DIR="${KB_BOOTSTRAP_DIR:-$HOME/.kit-bootstrap}"
export PATH="$HOME/.local/bin:$PATH"
KB_HERMES_BIN="${KB_HERMES_BIN:-$(command -v hermes 2>/dev/null || printf '%s' "$HOME/.local/bin/hermes")}"
export KB_HERMES_BIN
# Where Hermes keeps its settings and keys. ~/.hermes on a plain server; the image sets
# HERMES_HOME=/opt/data, the one volume that survives an upgrade.
HERMES_DIR="${HERMES_HOME:-$HOME/.hermes}"

# If someone ran this as an ordinary user on a machine that is missing the
# basics, say the useful thing rather than failing on a permission error.
MISSING=""
for t in git curl xz jq; do
  command -v "$t" >/dev/null 2>&1 || MISSING="$MISSING $t"
done
if [ -n "$MISSING" ]; then
  PACKAGES="$(printf '%s' "$MISSING" | sed 's/\bxz\b/xz-utils/')"
  die "This machine is missing:$MISSING

   Your account is not allowed to install software, which is correct. Log out,
   log back in as the administrator account you were given with the machine,
   and run this same one-line command there. It will install these, make your
   assistant's account, and carry on by itself."
fi

say "Installing your assistant"
kb_install_hermes || die "Hermes is not on this machine and could not be installed. Read what it printed above."

# In the image, the Telegram stop phase 1 owns on a plain server. Same order rule: a
# running gateway holds the bot's message log (Telegram hands it to one reader at a
# time), so it is stopped while the reader's first message is read. The end of this
# script starts it again with everything in place.
if [ -n "$KB_CONTAINER" ]; then
  say "Connecting your Telegram bot"
  mkdir -p "$HERMES_DIR"
  if grep -q '^TELEGRAM_BOT_TOKEN=.' "$HERMES_DIR/.env" 2>/dev/null && grep -q '^TELEGRAM_ALLOWED_USERS=[0-9]' "$HERMES_DIR/.env" 2>/dev/null; then
    ok "Telegram is already connected here; not asking again"
  elif [ "${KB_TELEGRAM_SKIP:-}" = "1" ]; then
    warn "Telegram skipped, as asked (KB_TELEGRAM_SKIP=1)"
  else
    "$(kb_hermes_bin)" gateway stop >/dev/null 2>&1 || true
    connect_telegram "$HERMES_DIR/.env" "$(id -un)" || true
  fi
fi

# The sign-in. A device code: open the address on any device, type the code.
# This path uses ChatGPT's included Codex allowance, not an API bill.
# `hermes login` is deprecated and is never used here. A code that runs out is
# safe to repeat, and this whole script is safe to run again.
say "Signing your assistant in"
cat <<'PLAN'
   This route uses your ChatGPT account, not an API key and not a separate
   Codex subscription. A ChatGPT plan with Codex access is enough to try it.
   For a mission control that works every day, Plus or higher is the practical choice so
   a small allowance does not stop scheduled work. Current plan details:
   https://learn.chatgpt.com/docs/pricing
PLAN
# KB_SIGNIN_SKIP=1 leaves the sign-in for later: the image's build test runs the whole
# installer with nobody there to type a code.
if [ "${KB_SIGNIN_SKIP:-}" = "1" ]; then
  warn "sign-in skipped, as asked (KB_SIGNIN_SKIP=1). Later: $(kb_hermes_bin) auth add openai-codex --type oauth --no-browser"
else
kb_hermes_signin openai-codex \
  || warn "Hermes is not signed in yet. Everything below still gets set up, and
   the folder check will say it could not check yet. When you are ready:
   $(kb_hermes_bin) auth add openai-codex --type oauth --no-browser
   then run this one line again."
fi

# --- The kit, and the shared install code ------------------------------------
say "Getting the book's files"

fetch_repo() {
  local url="$1" dir="$2" branch="${3:-}" name="$4"
  if [ -d "$dir/.git" ]; then
    # These are cached software checkouts, separate from the owner's workspace.
    # Fetching a version and checking it out also works after the public source
    # starts with fresh history. Keep the old commit reachable for recovery.
    local old
    [ -z "$(git -C "$dir" status --porcelain)" ] \
      || die "$name has local edits in $dir. Save them before updating."
    old=$(git -C "$dir" rev-parse HEAD) || die "Could not read the current version of $name."
    git -C "$dir" fetch -q --depth 1 origin "${branch:-HEAD}" \
      || die "Could not download the requested version of $name."
    git -C "$dir" update-ref "refs/godspeed-before-update/$old" "$old" \
      && git -C "$dir" -c advice.detachedHead=false checkout -q --detach FETCH_HEAD \
      || die "Could not update $name. Its previous commit is retained."
    # Only the version just replaced is kept reachable; the ones earlier updates kept go
    # (21 October 2026: until then every update kept one more and none was ever let go).
    git -C "$dir" for-each-ref --format='%(refname)' refs/godspeed-before-update/ 2>/dev/null \
      | while IFS= read -r kept; do
          [ "$kept" = "refs/godspeed-before-update/$old" ] || git -C "$dir" update-ref -d "$kept" >/dev/null 2>&1 || true
        done
    ok "$name updated"
  else
    if [ -n "$branch" ]; then
      git init -q "$dir" \
        && git -C "$dir" remote add origin "$url" \
        && git -C "$dir" fetch -q --depth 1 origin "$branch" \
        && git -C "$dir" -c advice.detachedHead=false checkout -q --detach FETCH_HEAD \
        || die "Could not download $name from $url"
    else
      git clone --depth 1 "$url" "$dir" >/dev/null 2>&1 || die "Could not download $name from $url"
    fi
    ok "$name downloaded"
  fi
}

if [ -n "$KB_CONTAINER" ] && [ -n "${KB_KIT_DIR:-}" ] && [ -n "${KB_BOOTSTRAP_DIR:-}" ]; then
  ok "the book's kit and the shared install code came with the image"
else
  fetch_repo "$KIT_REPO" "$KIT_DIR" "" "the book's kit"
  fetch_repo "https://github.com/MichaelZelbel/kit-bootstrap.git" "$BOOTSTRAP_DIR" "$KB_PIN" "the shared install code"
fi

[ -f "$KIT_DIR/server/install-hermes.sh" ] || die "The kit downloaded but server/install-hermes.sh is missing from it."
[ -f "$BOOTSTRAP_DIR/setup-godspeed.sh" ] || die "The shared install code downloaded but setup-godspeed.sh is missing from it."

# --- Your folder -------------------------------------------------------------
say "Your folder"

if [ -d "$GODSPEED/.git" ]; then
  ok "a folder is already at $GODSPEED; it will be brought up to date, not replaced"
  if ! git -C "$GODSPEED" remote get-url origin >/dev/null 2>&1; then
    say "This mission control has no online copy yet; the installer will make a private one"
  fi
elif [ -z "$GODSPEED_REPO" ]; then
  cat <<'ASK'
   Two ways to start, and the installer needs to know which:
     1. This server joins a mission control you already have, on your laptop or elsewhere.
        Paste the address of its private GitHub copy (the one that ends in
        .git, or the https://github.com/you/name form).
     2. This server is your first machine. Press Enter, and the installer
        starts a fresh folder here from the book's starter rooms; your other
        computers can pick it up later.
ASK
  GODSPEED_REPO="$(ask "Paste the address, or press Enter for a fresh folder" "")"
fi

if [ -n "$GODSPEED_REPO" ] && [ ! -d "$GODSPEED/.git" ]; then
  case "$GODSPEED_REPO" in
    *github.com*)
      say "Connecting this machine to GitHub"
      ensure_gh_auth
      ;;
  esac
fi

# The same installer the laptop runs, from the pinned copy just fetched: the
# starter rooms (or a top-up of the folder that arrived), one visible skills room
# with the links pointing at it, terminal.cwd PROVED by a file read once a
# provider is connected, the leash, the kit's tools, and the prompt log's own
# clock. On a server the prompt log reads Hermes, because Hermes is what runs here.
say "Setting the folder up the way the laptop installer does"
SETUP_ARGS=(--godspeed "$GODSPEED" --skip-prereqs --sources "${KB_SYNC_SOURCES:-hermes}")
[ -n "$GODSPEED_REPO" ] && SETUP_ARGS+=(--repo "$GODSPEED_REPO")
# The shared code at this pin no longer asks the install-count question (gone since 27 October
# 2026), so KB_INSTALL_COUNT_SKIP, which kept the tag v2.18 from asking it, is not passed any more.
KB_BRANCH="$KB_PIN" bash "$BOOTSTRAP_DIR/setup-godspeed.sh" "${SETUP_ARGS[@]}" \
  || warn "the folder setup reported a problem above. Read it; everything below still runs."

# --- The keys go where the folder is not --------------------------------------
# Done BEFORE anything writes a secret. The morning job commits and pushes the
# folder, and `git add -A` means everything, so a key inside the folder travels.
say "Putting the keys where the folder is not"
umask 077
touch "$HOME/.mc-env"
chmod 600 "$HOME/.mc-env"
umask 022
if [ -d "$GODSPEED" ]; then
  grep -qxF '.env*'    "$GODSPEED/.gitignore" 2>/dev/null || echo '.env*'    >> "$GODSPEED/.gitignore"
  grep -qxF '.mc-env' "$GODSPEED/.gitignore" 2>/dev/null || echo '.mc-env' >> "$GODSPEED/.gitignore"
fi
ok "plain keys live in $HOME/.mc-env, outside the folder, and the folder ignores any that stray in"

say "Giving your mission control a checked private GitHub home"
ensure_gh_auth
# KB_REPO_NAME names a fresh folder's repository without the question (a test, or
# anyone scripting the install); empty means ask.
bash "$KIT_DIR/server/create-private-repo.sh" "$GODSPEED" "${KB_REPO_NAME:-}" \
  || die "the private GitHub repository was not created or checked. Read the reason above, then run this installer again."
GODSPEED_REPO="$(git -C "$GODSPEED" remote get-url origin 2>/dev/null || true)"

# --- The morning brief, only if asked for -------------------------------------
# Chapter 25's job is a good first job for a reader who has been through Part V,
# and noise for one whose server is the first machine in the system. So it is
# opt-in, and the default is no (2026-09-05). KB_MORNING_BRIEF=yes|no
# set in the environment skips the question; with no terminal the answer is no.
#
# SAY WHAT IT IS BEFORE ASKING (2026-10-02): what the message is, what it is made from, then
# the plain question.
#
# THE NEW BRIEF'S QUESTIONS, ASKED ONCE (2.0.0-beta.44, #1467). After the yes: the hour (07:00
# unless another is given), the city (Enter keeps this server's zone; a server on UTC is asked,
# since UTC is nobody's morning), the language (the 13, by their own names), one field to follow and
# what is at stake there (Enter skips), Gmail now (in this terminal, as the chat's recipe does), a
# calendar's secret address (it stays hidden, Enter skips) and Observed State's line.
# KB_BRIEF_HOUR, KB_BRIEF_ZONE, KB_BRIEF_LANGUAGE, KB_BRIEF_AREA and KB_BRIEF_STAKE skip their
# questions; with no terminal the defaults hold. Until this release the brief came at 06:00 on the
# server's zone, nobody was asked anything else, and the "yes" made no brief at all
# (install-hermes.sh says why). Someone who has a brief already (an earlier installer's, or the
# notebook's) is asked nothing again but, if it has none, a calendar's address: the brief keeps its
# hour, zone, language and line about the world, and moves over to the new brief by itself.
brief_zone() {
  local z="${HERMES_TIMEZONE:-}"
  [ -n "$z" ] || z="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
  [ -n "$z" ] || z="$(readlink /etc/localtime 2>/dev/null | sed -n 's#.*/zoneinfo/##p')"
  [ -n "$z" ] || z="${TZ:-}"
  [ -n "$z" ] || z="$(date +%Z 2>/dev/null || true)"
  case "$z" in ""|Etc/UTC|Etc/Universal|Universal|UCT|Zulu) z="UTC" ;; esac
  printf '%s' "$z"
}
# This machine's Node.js 22 (22.19 or newer), or the one an earlier run downloaded for the brief.
brief_node_here() {
  local n v f
  n="$(command -v node 2>/dev/null || true)"
  if [ -n "$n" ]; then
    v="$("$n" --version 2>/dev/null || true)"
    if [[ "$v" =~ ^v22\.([0-9]+)\. ]] && [ "${BASH_REMATCH[1]}" -ge 19 ]; then printf '%s' "$n"; return 0; fi
  fi
  for f in "$GODSPEED"/.godspeed/integrated-runtime/runtime/node-v22.*/bin/node; do
    [ -x "$f" ] && { printf '%s' "$f"; return 0; }
  done
  return 1
}
# Is a brief here already, and a calendar in it: one line, "brief=yes calendar=no". Before this
# version neither a calendar nor Node.js was needed, so without Node.js an earlier installer's job
# is the brief.
brief_here() {
  local node
  if node="$(brief_node_here)" && [ -f "$KIT_DIR/notebook/scripts/brief-setup.mjs" ] \
     && NODE_NO_WARNINGS=1 HERMES_HOME="$HERMES_DIR" "$node" "$KIT_DIR/notebook/scripts/brief-setup.mjs" --status --godspeed "$GODSPEED" 2>/dev/null; then
    return 0
  fi
  if grep -qE '"name"[[:space:]]*:[[:space:]]*"(morning-brief|Morning brief)"' "$HERMES_DIR/cron/jobs.json" 2>/dev/null; then
    echo "brief=yes calendar=no"
  else
    echo "brief=no calendar=no"
  fi
}
# BEGIN zone-words (generated from notebook/core/zone-words.json by notebook/scripts/sync-zone-words.mjs; do not edit by hand)
# A word with its accents taken off, in the case it came in: Zürich is Zurich, Brasília is Brasilia.
brief_unaccent() {
  local t="$1" p
  for p in "À:A" "Á:A" "Â:A" "Ã:A" "Ä:A" "Å:A" "Ç:C" "È:E" "É:E" "Ê:E" "Ë:E" "Ì:I" "Í:I" "Î:I" "Ï:I" "Ñ:N" "Ò:O" "Ó:O" "Ô:O" "Õ:O" "Ö:O" "Ø:O" "Ù:U" "Ú:U" "Û:U" "Ü:U" "Ý:Y" "ß:s" "à:a" "á:a" "â:a" "ã:a" "ä:a" "å:a" "ç:c" "è:e" "é:e" "ê:e" "ë:e" "ì:i" "í:i" "î:i" "ï:i" "ñ:n" "ò:o" "ó:o" "ô:o" "õ:o" "ö:o" "ø:o" "ù:u" "ú:u" "û:u" "ü:u" "ý:y" "ÿ:y" "Ā:A" "ā:a" "Ă:A" "ă:a" "Ą:A" "ą:a" "Ć:C" "ć:c" "Ĉ:C" "ĉ:c" "Ċ:C" "ċ:c" "Č:C" "č:c" "Ď:D" "ď:d" "Đ:D" "đ:d" "Ē:E" "ē:e" "Ĕ:E" "ĕ:e" "Ė:E" "ė:e" "Ę:E" "ę:e" "Ě:E" "ě:e" "Ĝ:G" "ĝ:g" "Ğ:G" "ğ:g" "Ġ:G" "ġ:g" "Ģ:G" "ģ:g" "Ĥ:H" "ĥ:h" "Ĩ:I" "ĩ:i" "Ī:I" "ī:i" "Ĭ:I" "ĭ:i" "Į:I" "į:i" "İ:I" "ı:i" "Ĵ:J" "ĵ:j" "Ķ:K" "ķ:k" "Ĺ:L" "ĺ:l" "Ļ:L" "ļ:l" "Ľ:L" "ľ:l" "Ł:L" "ł:l" "Ń:N" "ń:n" "Ņ:N" "ņ:n" "Ň:N" "ň:n" "Ō:O" "ō:o" "Ŏ:O" "ŏ:o" "Ő:O" "ő:o" "Ŕ:R" "ŕ:r" "Ŗ:R" "ŗ:r" "Ř:R" "ř:r" "Ś:S" "ś:s" "Ŝ:S" "ŝ:s" "Ş:S" "ş:s" "Š:S" "š:s" "Ţ:T" "ţ:t" "Ť:T" "ť:t" "Ũ:U" "ũ:u" "Ū:U" "ū:u" "Ŭ:U" "ŭ:u" "Ů:U" "ů:u" "Ű:U" "ű:u" "Ų:U" "ų:u" "Ŵ:W" "ŵ:w" "Ŷ:Y" "ŷ:y" "Ÿ:Y" "Ź:Z" "ź:z" "Ż:Z" "ż:z" "Ž:Z" "ž:z"; do
    t="${t//"${p%%:*}"/${p#*:}}"
  done
  printf '%s' "$t"
}
# The key a word has in the table: lower case, unaccented, spaces, dots, apostrophes and dashes as one underscore.
brief_fold() {
  local t sep=" ._'-"
  t="$(brief_unaccent "$1")"
  t="${t,,}"
  t="${t//[$sep]/_}"
  while [[ "$t" == *__* ]]; do t="${t//__/_}"; done
  t="${t#_}"; t="${t%_}"
  printf '%s' "$t"
}
# The zone of a folded city or country word, or nothing.
brief_zone_word() {
  case "$1" in
    algeria|algerie|algerien|annaba|argelia|constantine|oran) printf '%s' 'Africa/Algiers'; return 0 ;;
    agypten|alexandria|aswan|egipto|egypt|egypte|giza|hurghada|\
    luxor|mansoura|port_said|sharm_el_sheikh|suez|tanta) printf '%s' 'Africa/Cairo'; return 0 ;;
    agadir|fes|fez|kenitra|maroc|marokko|marrakech|marrakesh|\
    marruecos|meknes|morocco|oujda|rabat|sale|tanger|tangier|\
    tetouan) printf '%s' 'Africa/Casablanca'; return 0 ;;
    sfax|sousse|tunesien|tunez|tunisia|tunisie) printf '%s' 'Africa/Tunis'; return 0 ;;
    argentina|bariloche|la_plata|mar_del_plata|rosario) printf '%s' 'America/Argentina/Buenos_Aires'; return 0 ;;
    paraguay) printf '%s' 'America/Asuncion'; return 0 ;;
    barranquilla|bucaramanga|cali|cartagena|colombia|medellin) printf '%s' 'America/Bogota'; return 0 ;;
    boise) printf '%s' 'America/Boise'; return 0 ;;
    cancun) printf '%s' 'America/Cancun'; return 0 ;;
    venezuela) printf '%s' 'America/Caracas'; return 0 ;;
    austin|dallas|fort_worth|houston|kansas_city|memphis|milwaukee|minneapolis|\
    nashville|new_orleans|oklahoma_city|omaha|saint_louis|san_antonio|st_louis) printf '%s' 'America/Chicago'; return 0 ;;
    costa_rica) printf '%s' 'America/Costa_Rica'; return 0 ;;
    albuquerque|salt_lake_city) printf '%s' 'America/Denver'; return 0 ;;
    calgary) printf '%s' 'America/Edmonton'; return 0 ;;
    natal|sao_luis|teresina) printf '%s' 'America/Fortaleza'; return 0 ;;
    guatemala) printf '%s' 'America/Guatemala'; return 0 ;;
    cuba) printf '%s' 'America/Havana'; return 0 ;;
    bolivia|bolivie|cochabamba|santa_cruz_de_la_sierra) printf '%s' 'America/La_Paz'; return 0 ;;
    arequipa|chiclayo|cusco|cuzco|perou|peru|trujillo) printf '%s' 'America/Lima'; return 0 ;;
    fresno|las_vegas|oakland|portland|sacramento|san_diego|san_francisco|san_jose|\
    seattle) printf '%s' 'America/Los_Angeles'; return 0 ;;
    merida) printf '%s' 'America/Merida'; return 0 ;;
    cdmx|ciudad_de_mexico|guadalajara|leon|mexico_city|puebla|queretaro|toluca) printf '%s' 'America/Mexico_City'; return 0 ;;
    monterrey) printf '%s' 'America/Monterrey'; return 0 ;;
    uruguay) printf '%s' 'America/Montevideo'; return 0 ;;
    atlanta|baltimore|boston|buffalo|charlotte|cincinnati|cleveland|columbus|\
    jacksonville|miami|new_york_city|nyc|orlando|philadelphia|pittsburgh|raleigh|\
    richmond|tampa|virginia_beach|washington|washington_dc) printf '%s' 'America/New_York'; return 0 ;;
    panama) printf '%s' 'America/Panama'; return 0 ;;
    puerto_rico) printf '%s' 'America/Puerto_Rico'; return 0 ;;
    antofagasta|chile|concepcion|valparaiso|vina_del_mar) printf '%s' 'America/Santiago'; return 0 ;;
    dominican_republic|republica_dominicana|santo_domingo) printf '%s' 'America/Santo_Domingo'; return 0 ;;
    belo_horizonte|brasilia|campinas|curitiba|florianopolis|goiania|niteroi|porto_alegre|\
    ribeirao_preto|rio|rio_de_janeiro|salvador|santos|sao_paulo|vitoria) printf '%s' 'America/Sao_Paulo'; return 0 ;;
    tijuana) printf '%s' 'America/Tijuana'; return 0 ;;
    hamilton|montreal|ottawa|quebec|quebec_city) printf '%s' 'America/Toronto'; return 0 ;;
    victoria_bc) printf '%s' 'America/Vancouver'; return 0 ;;
    bahrain|manama) printf '%s' 'Asia/Bahrain'; return 0 ;;
    sri_lanka) printf '%s' 'Asia/Colombo'; return 0 ;;
    abu_dhabi|ajman|al_ain|emirates|emiratos_arabes_unidos|emirats_arabes_unis|fujairah|ras_al_khaimah|\
    sharjah|uae|united_arab_emirates|vae) printf '%s' 'Asia/Dubai'; return 0 ;;
    bandar_lampung|bandung|bekasi|bogor|depok|jogja|malang|medan|\
    padang|palembang|pekanbaru|semarang|solo|surabaya|surakarta|tangerang|\
    yogyakarta) printf '%s' 'Asia/Jakarta'; return 0 ;;
    ambon|papua) printf '%s' 'Asia/Jayapura'; return 0 ;;
    faisalabad|islamabad|lahore|pakistan|rawalpindi) printf '%s' 'Asia/Karachi'; return 0 ;;
    ahmedabad|bangalore|bengaluru|bharat|bhopal|bombay|calcutta|chandigarh|\
    chennai|cochin|coimbatore|delhi|gurgaon|gurugram|hyderabad|inde|\
    india|indien|indore|jaipur|kanpur|kochi|lucknow|madras|\
    mumbai|nagpur|new_delhi|noida|patna|pune|surat|thiruvananthapuram|\
    visakhapatnam) printf '%s' 'Asia/Kolkata'; return 0 ;;
    kuwait_city) printf '%s' 'Asia/Kuwait'; return 0 ;;
    bali|balikpapan|banjarmasin|denpasar|kupang|manado|mataram) printf '%s' 'Asia/Makassar'; return 0 ;;
    pontianak) printf '%s' 'Asia/Pontianak'; return 0 ;;
    doha|qatar) printf '%s' 'Asia/Qatar'; return 0 ;;
    abha|arabia_saudita|arabie_saoudite|dammam|jedda|jeddah|jiddah|khobar|\
    ksa|madinah|makkah|mecca|medina|saudi|saudi_arabia|saudi_arabien|\
    tabuk|taif) printf '%s' 'Asia/Riyadh'; return 0 ;;
    busan|changwon|corea_del_sur|coree_du_sud|daegu|daejeon|gwangju|incheon|\
    jeju|korea|republic_of_korea|seongnam|south_korea|sudkorea|suwon|ulsan) printf '%s' 'Asia/Seoul'; return 0 ;;
    chiba|fukuoka|hiroshima|japan|japon|kanazawa|kawasaki|kitakyushu|\
    kobe|kyoto|nagoya|naha|nara|nihon|niigata|nippon|\
    okayama|okinawa|osaka|saitama|sapporo|sendai|yokohama) printf '%s' 'Asia/Tokyo'; return 0 ;;
    acores|azores|ponta_delgada) printf '%s' 'Atlantic/Azores'; return 0 ;;
    canarias|canary_islands|gran_canaria|lanzarote|las_palmas|tenerife) printf '%s' 'Atlantic/Canary'; return 0 ;;
    funchal|madeira) printf '%s' 'Atlantic/Madeira'; return 0 ;;
    cairns|gold_coast|townsville) printf '%s' 'Australia/Brisbane'; return 0 ;;
    canberra|newcastle_nsw|wollongong) printf '%s' 'Australia/Sydney'; return 0 ;;
    almere|arnhem|breda|delft|den_haag|eindhoven|groningen|haarlem|\
    holland|maastricht|nederland|netherlands|niederlande|nijmegen|paises_bajos|pays_bas|\
    rotterdam|the_hague|the_netherlands|tilburg|utrecht) printf '%s' 'Europe/Amsterdam'; return 0 ;;
    aachen|alemanha|alemania|allemagne|augsburg|bielefeld|bochum|bonn|\
    bremen|cologne|deutschland|dortmund|dresden|duisburg|duitsland|dusseldorf|\
    essen|frankfurt|freiburg|germania|germany|hamburg|hannover|hanover|\
    heidelberg|karlsruhe|kiel|koln|leipzig|lubeck|mainz|mannheim|\
    munchen|munich|munster|nuremberg|nurnberg|stuttgart|wiesbaden|wuppertal) printf '%s' 'Europe/Berlin'; return 0 ;;
    antwerp|antwerpen|anvers|belgica|belgie|belgien|belgique|belgium|\
    bruges|brugge|brussel|bruxelles|charleroi|gand|gent|ghent|\
    leuven|liege|louvain|luik|namur) printf '%s' 'Europe/Brussels'; return 0 ;;
    cork|galway|ireland|irland|irlanda|irlande|limerick) printf '%s' 'Europe/Dublin'; return 0 ;;
    adana|ankara|antalya|bursa|eskisehir|gaziantep|izmir|kayseri|\
    konya|mersin|trabzon|turkei|turkey|turkiye|turquia|turquie) printf '%s' 'Europe/Istanbul'; return 0 ;;
    aveiro|braga|coimbra|faro|lisboa|porto|portugal|setubal) printf '%s' 'Europe/Lisbon'; return 0 ;;
    belfast|birmingham|bristol|britain|cambridge|cardiff|edinburgh|england|\
    glasgow|great_britain|leeds|leicester|liverpool|manchester|newcastle_upon_tyne|northern_ireland|\
    nottingham|oxford|scotland|sheffield|southampton|uk|united_kingdom|wales) printf '%s' 'Europe/London'; return 0 ;;
    alicante|barcelona|bilbao|espagne|espana|gijon|granada|ibiza|\
    malaga|mallorca|marbella|murcia|palma|palma_de_mallorca|san_sebastian|sevilla|\
    seville|spain|spanien|valencia|valladolid|vigo|zaragoza) printf '%s' 'Europe/Madrid'; return 0 ;;
    angers|avignon|bordeaux|cannes|dijon|france|francia|frankreich|\
    grenoble|le_havre|lille|lyon|marseille|montpellier|nantes|nice|\
    reims|rennes|strasbourg|toulouse) printf '%s' 'Europe/Paris'; return 0 ;;
    bari|bologna|brescia|catania|firenze|florence|genoa|genova|\
    italia|italie|italien|italy|milan|milano|modena|naples|\
    napoli|padova|padua|palermo|parma|roma|torino|trieste|\
    turin|venezia|venice|verona) printf '%s' 'Europe/Rome'; return 0 ;;
    austria|autriche|graz|innsbruck|klagenfurt|linz|osterreich|salzburg|\
    wien) printf '%s' 'Europe/Vienna'; return 0 ;;
    basel|bern|berne|geneva|geneve|genf|lausanne|lucerne|\
    lugano|luzern|sankt_gallen|schweiz|st_gallen|suisse|svizzera|switzerland|\
    winterthur) printf '%s' 'Europe/Zurich'; return 0 ;;
    christchurch|hamilton_nz|neuseeland|new_zealand|wellington) printf '%s' 'Pacific/Auckland'; return 0 ;;
    hawai|hawaii) printf '%s' 'Pacific/Honolulu'; return 0 ;;
  esac
  return 1
}
# END zone-words
# A city, a country or a zone's name, as the zone, or nothing. Cities and countries come from the
# table above, the one notebook/core/zone-words.json holds (the notebook and the Telegram setup read
# it too); a zone's name or a city the zone database names is looked up in /usr/share/zoneinfo.
# Accents are folded (Zürich, Brasília). Only letters, spaces, dots, dashes and apostrophes are
# looked up, so nothing typed is read as a pattern.
brief_find_zone() {
  local t key zone f
  t="$(brief_unaccent "$1")"
  [ "${#t}" -le 80 ] || return 1
  [[ "$t" =~ ^[A-Za-z][A-Za-z\ ._\'/-]*$ ]] || return 1
  if [[ "$t" != */* ]]; then
    key="$(brief_fold "$t")"
    if zone="$(brief_zone_word "$key")"; then printf '%s' "$zone"; return 0; fi
  fi
  t="${t// /_}"
  if [[ "$t" == */* ]] && [ -f "/usr/share/zoneinfo/$t" ]; then printf '%s' "$t"; return 0; fi
  [[ "$t" == */* ]] && return 1
  f="$(find /usr/share/zoneinfo/Africa /usr/share/zoneinfo/America /usr/share/zoneinfo/Asia \
        /usr/share/zoneinfo/Atlantic /usr/share/zoneinfo/Australia /usr/share/zoneinfo/Europe \
        /usr/share/zoneinfo/Indian /usr/share/zoneinfo/Pacific -type f -iname "$t" 2>/dev/null | sort | head -1)"
  [ -n "$f" ] || return 1
  printf '%s' "${f#/usr/share/zoneinfo/}"
}
# The zone the brief's hour is read in, or nothing for this server's own.
ask_brief_zone() {
  local z city zone
  z="$(brief_zone)"
  have_tty || return 0
  if [ "$z" != "UTC" ]; then
    city="$(ask "Which city do you live in? Enter keeps this server's time zone, $z" "")"
  else
    city="$(ask "Which city do you live in, like London or Vienna" "")"
  fi
  while [ -n "$city" ]; do
    if zone="$(brief_find_zone "$city")"; then printf '%s' "$zone"; return 0; fi
    city="$(ask "I do not know the time zone of $city. Type the nearest big city, like London or Vienna, or press Enter for $z" "")"
  done
}
BRIEF_CODES=(en es pt fr de it nl hi ja ko id tr ar)
BRIEF_NAMES=(English "Español" "Português" "Français" Deutsch Italiano Nederlands "हिन्दी" "日本語" "한국어" "Bahasa Indonesia" "Türkçe" "العربية")
ask_brief_language() {
  local i answer
  have_tty || { printf 'en'; return 0; }
  kb_tell ""
  kb_tell "   The language your brief is written in:"
  for i in "${!BRIEF_NAMES[@]}"; do kb_tell "     $((i + 1)). ${BRIEF_NAMES[$i]}"; done
  while :; do
    answer="$(ask "Type its number" "1")"
    if [[ "$answer" =~ ^[0-9]+$ ]] && [ "$answer" -ge 1 ] && [ "$answer" -le "${#BRIEF_CODES[@]}" ]; then
      printf '%s' "${BRIEF_CODES[$((answer - 1))]}"; return 0
    fi
    for i in "${!BRIEF_CODES[@]}"; do [ "$answer" = "${BRIEF_CODES[$i]}" ] && { printf '%s' "$answer"; return 0; }; done
    kb_tell "   Type a number from 1 to ${#BRIEF_CODES[@]}."
  done
}
BRIEF_HERE="$(brief_here)"
BRIEF_NEW=no
if [ "${KB_MORNING_BRIEF:-}" != "no" ] && [ "${BRIEF_HERE#brief=yes}" != "$BRIEF_HERE" ]; then
  KB_MORNING_BRIEF=yes
  ok "morning brief: you have one already; it keeps its hour, time zone and language"
elif [ "${KB_MORNING_BRIEF:-}" != "yes" ] && [ "${KB_MORNING_BRIEF:-}" != "no" ]; then
  cat <<'ASK'

   YOUR MORNING BRIEF
   One short message on Telegram every morning: what is on your calendar
   today, the mail that waits for your answer, what is due, and what is new
   in the field you follow. You choose its hour and its language now, and
   can change them later. How it works: https://godspeedmissioncontrol.com/guide/morning-brief

   Say no if you do not want it yet. Nothing is sent, and you can switch it
   on later by running this same install line again.

ASK
  if ask_yes "Send you a morning brief every day" "n"; then
    KB_MORNING_BRIEF=yes
    BRIEF_NEW=yes
  else
    KB_MORNING_BRIEF=no
  fi
elif [ "${KB_MORNING_BRIEF:-}" = "yes" ]; then
  BRIEF_NEW=yes
fi
export KB_MORNING_BRIEF

if [ "$BRIEF_NEW" = "yes" ]; then
  if [ -z "${KB_BRIEF_HOUR+x}" ]; then
    KB_BRIEF_HOUR="$(ask "What time should it come, like 07:00" "07:00")"
    while ! [[ "$KB_BRIEF_HOUR" =~ ^([01]?[0-9]|2[0-3]):[0-5][0-9]$ ]]; do
      KB_BRIEF_HOUR="$(ask "Write the hour like 07:00 or 18:30" "07:00")"
    done
  fi
  [ -n "${KB_BRIEF_ZONE+x}" ] || KB_BRIEF_ZONE="$(ask_brief_zone)"
  [ -n "${KB_BRIEF_LANGUAGE+x}" ] || KB_BRIEF_LANGUAGE="$(ask_brief_language)"
  if [ -z "${KB_BRIEF_AREA+x}" ]; then
    KB_BRIEF_AREA="$(ask "One field you want the news of, in your own words, like personal AI (Enter skips)" "")"
    if [ -n "$KB_BRIEF_AREA" ] && [ -z "${KB_BRIEF_STAKE+x}" ]; then
      KB_BRIEF_STAKE="$(ask "What is at stake for you there, in a few words (Enter skips)" "")"
    fi
  fi
  if have_tty && ask_yes "Connect your Gmail now, so the brief can read the mail that waits for you (it never sends)" "n"; then
    KB_BRIEF_GMAIL=yes
  fi
fi
export KB_BRIEF_HOUR="${KB_BRIEF_HOUR:-}" KB_BRIEF_ZONE="${KB_BRIEF_ZONE:-}" KB_BRIEF_LANGUAGE="${KB_BRIEF_LANGUAGE:-}" \
       KB_BRIEF_AREA="${KB_BRIEF_AREA:-}" KB_BRIEF_STAKE="${KB_BRIEF_STAKE:-}" KB_BRIEF_GMAIL="${KB_BRIEF_GMAIL:-}"

# A calendar by its secret address, for a new brief and for one that has none yet. It is read
# with the terminal's echo off, kept only in this shell, and handed to install-hermes.sh on file
# descriptor 3: never in the environment, a command line or a log.
BRIEF_CALENDAR=""
if [ "$KB_MORNING_BRIEF" = "yes" ] && [ "${BRIEF_HERE#*calendar=yes}" = "$BRIEF_HERE" ] && have_tty; then
  cat <<'ASK'

   YOUR CALENDAR (OPTIONAL)
   The brief can read one calendar by its secret address in iCal format:
   copy it from your calendar's settings. It is locked away on this server
   and never shown. More calendars can be added later.

ASK
  while :; do
    BRIEF_CALENDAR="$(ask_secret "Paste your calendar's secret address, or press Enter to skip")"
    case "$BRIEF_CALENDAR" in ""|https://*|webcal://*|webcals://*) break ;; esac
    kb_tell "   That is not a calendar's secret address: it starts with https:// or webcal://. Try again, or press Enter to skip."
  done
fi

# --- One line about the world, optional, only with a morning brief -------------
# Observed State (observedstate.com, by Angel Cabrera) agreed on 2026-10-01 that Godspeed Mission
# Control may offer its daily line, off unless the reader switches it on, credited and linked
# every time, and never weighed into a score (mc-observed-state has the whole story).
# KB_OBSERVED_STATE=yes|no skips the question. Unset with no terminal (a re-run from the image's
# upgrade, a script) it stays unset, and the brief keeps whatever it has now. Someone who has a
# brief already is not asked again.
if [ "$BRIEF_NEW" = "yes" ] && [ "${KB_OBSERVED_STATE:-}" != "yes" ] && [ "${KB_OBSERVED_STATE:-}" != "no" ] && have_tty; then
  cat <<'ASK'

   ONE LINE ABOUT THE WORLD (OPTIONAL)
   Your morning brief can end with one line from Observed State, a free
   website that checks air traffic at 30 airports, the internet in 52
   countries and big earthquakes, each against its own normal:

     The observed state of the world: nothing to flag today. https://observedstate.com/en/

   On a day something is out of the ordinary, the line names it instead.
   The link opens the whole overview. Nothing about you is sent anywhere.

ASK
  if ask_yes "Add that line to your morning brief" "n"; then
    KB_OBSERVED_STATE=yes
  else
    KB_OBSERVED_STATE=no
  fi
fi
export KB_OBSERVED_STATE="${KB_OBSERVED_STATE:-}"

# --- The Hermes half: the ceiling, the folder proof, the brief ----------------
# One script, shared with readers who built the server by hand, so there is
# exactly one copy of these steps to fix. It checks the AGENTS.md ceiling, points
# Hermes at the folder and proves it with a file read, leaves the gateway to the
# system service from the root phase, and, when asked for, sets up the morning
# brief (notebook/scripts/brief-setup.mjs).
if [ "$KB_MORNING_BRIEF" = "yes" ]; then
  say "The morning brief, on Hermes' clock"
else
  say "Checking Hermes against your folder"
fi
if [ -n "$BRIEF_CALENDAR" ]; then
  KB_BRIEF_CALENDAR=fd3 KB_CALLED_FROM_INSTALLER=1 GODSPEED="$GODSPEED" bash "$KIT_DIR/server/install-hermes.sh" 3< <(printf '%s\n' "$BRIEF_CALENDAR") \
    || warn "the Hermes half reported a problem above. Read it before trusting the clock."
else
  KB_CALLED_FROM_INSTALLER=1 GODSPEED="$GODSPEED" bash "$KIT_DIR/server/install-hermes.sh" \
    || warn "the Hermes half reported a problem above. Read it before trusting the clock."
fi
BRIEF_CALENDAR=""

# --- The watchdog's self-check, once, now -------------------------------------------
# Root put the second Hermes on the clock before the sign-in existed. Now the
# sign-in is here (or was skipped), so ask that second Hermes for one word, as
# this account, and print the truth. Nothing is sent: NOTIFY points nowhere.
if [ -x /opt/hermes-watchdog/templates/selftest.sh ] && [ -d "$HOME/.hermes/profiles/watchdog" ]; then
  say "Asking the second Hermes, the watchdog, to answer one word"
  WD_STATE="$HOME/.local/state/hermes-watchdog"
  mkdir -p "$WD_STATE"
  # Through the cage when it is here, like every other AI run on this machine.
  WD_CAGE=()
  [ -x /usr/local/bin/agent-cage ] && WD_CAGE=(/usr/local/bin/agent-cage --max 10m --)
  if HERMES_BIN="$(kb_hermes_bin)" WATCHDOG_HOME="$HOME/.hermes/profiles/watchdog" LOG_FILE="$WD_STATE/selftest.log" \
     STATE_DIR="$WD_STATE" NOTIFY=/nonexistent PROBE_TIMEOUT=180 \
     "${WD_CAGE[@]}" bash /opt/hermes-watchdog/templates/selftest.sh >/dev/null 2>&1; then
    ok "watchdog: the second Hermes answers, on the same sign-in as your assistant"
  else
    warn "watchdog: the second Hermes could not answer yet ($(tail -1 "$WD_STATE/selftest.log" 2>/dev/null | sed 's/^[^|]*| //' | cut -c1-160)).
   It will once the sign-in is done; the self-check on the clock asks again every half hour."
  fi
fi

# --- The register --------------------------------------------------------------
# Nothing runs unlisted. One block, written once, if the folder has the file and
# not the block, and only when the job was put on the clock.
# The starter's own register carries a "## Morning brief" EXAMPLE inside a comment, so
# the test is for the server's line, not the heading.
if [ "$KB_MORNING_BRIEF" = "yes" ] && [ -f "$GODSPEED/procedures.md" ] && ! grep -q 'Lives: Hermes cron, the server' "$GODSPEED/procedures.md"; then
  cat >> "$GODSPEED/procedures.md" <<REG

## Morning brief

Does: reads my calendar, my mail, my fields' news and my goals and writes today's brief.
Rhythm: daily, at the hour I chose. Lands: my phone, and the notebook in this folder.
Lives: Hermes cron, the server.   Off-switch: hermes cron list, then hermes cron pause <its id>, on the server.
Last checked: $(date +%F).
REG
  ok "register: the morning brief has its block in procedures.md"
fi
if [ -f "$GODSPEED/procedures.md" ] && [ -x /opt/hermes-watchdog/floor/quick-check.sh ] && ! grep -q '^## Server watchdog' "$GODSPEED/procedures.md"; then
  cat >> "$GODSPEED/procedures.md" <<REG

## Server watchdog

Does: keeps Hermes alive on the server. Every five minutes a plain check restarts the gateway if it died; every half hour it proves the second Hermes can answer; four times a day the second Hermes reads the logs and reports.
Rhythm: 5 min, 30 min, 6 h.       Lands: my Telegram, only when something broke or was repaired.
Lives: the machine's own clock (root's crontab), the server.
Off-switch: as root on the server, crontab -e, delete the lines between the two "teach-it-once:watchdog" markers.
Last checked: $(date +%F).
REG
  ok "register: the watchdog has its block in procedures.md"
fi
if [ -n "$KB_CONTAINER" ] && [ -f "$GODSPEED/procedures.md" ] && ! grep -q '^## Container patrol' "$GODSPEED/procedures.md"; then
  cat >> "$GODSPEED/procedures.md" <<REG

## Container patrol

Does: keeps the assistant from wearing the server out. The container may use at most the CPU, memory and number of processes set in compose.yaml; inside it, every ten minutes, a patrol stops any command the assistant started that has run for over an hour while keeping a processor core busy, and tells my Telegram once a day when the container stays near its CPU limit for an hour.
Rhythm: every 10 min.             Lands: my Telegram, only when something was stopped or stays busy.
Lives: the godspeed-patrol service inside the container.
Off-switch: GODSPEED_PATROL=off in compose.yaml, then docker compose up -d. The container's limits stay either way.
Last checked: $(date +%F).
REG
  ok "register: the container patrol has its block in procedures.md"
fi

# --- The first message, sent the way the brief and the alerts will be sent -----------
# `hermes send` needs no model and no running gateway for Telegram: it reads the
# token and the home channel from ~/.hermes/.env, which is exactly the path the
# morning brief's delivery and the watchdog's notify.sh take. A message on the
# reader's phone at the end of the run is the proof that path is open.
TELEGRAM_STATE="none"
if grep -q '^TELEGRAM_HOME_CHANNEL=[-0-9]' "$HERMES_DIR/.env" 2>/dev/null; then
  TELEGRAM_STATE="connected"
  say "Sending you the first message"
  BOT_TOKEN="$(sed -n 's/^TELEGRAM_BOT_TOKEN=//p' "$HERMES_DIR/.env" | head -1)"
  BOT_NAME="$(curl -fsS -m 15 "https://api.telegram.org/bot$BOT_TOKEN/getMe" 2>/dev/null | jq -r '.result.username // "your bot"')"
  unset BOT_TOKEN
  # A question anybody can try and understand the answer to; "what is in my folder?" (until
  # 16 October 2026) asked about a folder the reader had not seen yet.
  if printf '%s\n' "Your server is set up, and this is your assistant's chat. Write to me here from anywhere: try \"what can you do for me?\"" \
     | "$(kb_hermes_bin)" send -t telegram -s "Teach It Once" -q >/dev/null 2>&1; then
    ok "sent to @$BOT_NAME: look at your phone. That message went the way the morning brief and the watchdog's alerts will go"
  else
    warn "Hermes could not send to Telegram yet; the three lines are in $HERMES_DIR/.env. Read: $(kb_hermes_bin) send -t telegram test"
  fi
elif grep -q '^TELEGRAM_BOT_TOKEN=.' "$HERMES_DIR/.env" 2>/dev/null; then
  TELEGRAM_STATE="nohello"
fi

# --- No install count ------------------------------------------------------------
# Until 27 October 2026 this installer asked whether the server may report that the install
# worked, and after a yes it put a daily job on the clock that reported the first morning brief
# (mc-install-count). Both are gone. A server set up before then loses that job on its next run:
# the line on the clock with its comment, the program, its log and its entry in procedures.md.
# Every other line on the clock and every other entry stays, and nothing is said about it.
# Old answers in ~/.godspeed/device.env are read by nothing.
retire_install_count() {
  local procs="${1:-}" cur kept
  if command -v crontab >/dev/null 2>&1 && cur="$(crontab -l 2>/dev/null)"; then
    case "$cur" in
      *mc-install-count*)
        kept="$(printf '%s\n' "$cur" | grep -v -e 'mc-install-count' \
                 -e '# Count once that the first morning brief arrived' \
                 -e '# Tell .* once that the first morning brief arrived')"
        { [ -z "$kept" ] || printf '%s\n' "$kept"; } | crontab - 2>/dev/null || true ;;
    esac
  fi
  rm -f "$HOME/.local/bin/mc-install-count" "$HOME/.godspeed/install-count.log"
  if [ -n "$procs" ] && grep -q '^## Install count[[:space:]]*$' "$procs" 2>/dev/null; then
    # The entry runs to the next "## " heading. Blank lines are held back until a line follows
    # them, so the entry leaves no gap where it was and none at the end of the file.
    awk '/^## Install count[[:space:]]*$/ { skip = 1; next }
         skip && /^## / { skip = 0 }
         skip { next }
         /^[[:space:]]*$/ { held = held $0 "\n"; next }
         { printf "%s", held; held = ""; print }' "$procs" > "$procs.tmp.$$" \
      && mv "$procs.tmp.$$" "$procs" || rm -f "$procs.tmp.$$"
  fi
  return 0
}
retire_install_count "$GODSPEED/procedures.md"

# The private copy was pushed before the register line and the Hermes half wrote
# into the folder, so send what changed since. Quiet when there is nothing new or
# no online copy; a push that fails is said, not hidden, and breaks nothing.
if git -C "$GODSPEED" remote get-url origin >/dev/null 2>&1 \
   && [ -n "$(git -C "$GODSPEED" status --porcelain 2>/dev/null)" ]; then
  if git -C "$GODSPEED" add -A >/dev/null 2>&1 \
     && git -C "$GODSPEED" commit -q -m "Set up the always-on server" >/dev/null 2>&1 \
     && git -C "$GODSPEED" push -q origin HEAD >/dev/null 2>&1; then
    ok "pushed: the online copy has everything this run wrote into your folder"
  else
    warn "the last changes to the folder were not pushed. Ask your assistant to commit and push the folder, or run: git -C $GODSPEED add -A && git -C $GODSPEED commit -m 'Set up the server' && git -C $GODSPEED push"
  fi
fi

# --- The image's ending ----------------------------------------------------------
# The gateway reads terminal.cwd and the Telegram lines once, when it starts, so it is
# started again now that both are in place. Then the image's own closing words: no
# Tailscale line and no watchdog paragraph, because neither is part of the image.
if [ -n "$KB_CONTAINER" ]; then
  say "Starting your assistant with everything in place"
  if "$(kb_hermes_bin)" gateway restart >/dev/null 2>&1 || "$(kb_hermes_bin)" gateway start >/dev/null 2>&1; then
    ok "the gateway is running, in $GODSPEED, and the container's supervisor restarts it if it ever stops"
  else
    warn "the gateway did not start. Read: docker compose logs godspeed"
  fi
  case "$TELEGRAM_STATE" in
    connected) C_EAR="Your assistant is running and your Telegram bot is its ear: write to it
   from anywhere and it answers from your folder." ;;
    nohello)   C_EAR="Your assistant is running, but nobody can talk to it yet: your first
   message to the bot never arrived. Write to the bot, then run setup again." ;;
    *)         C_EAR="Your assistant is running, but it has no ear yet: Telegram was
   skipped. Run setup again when you have a bot token from BotFather." ;;
  esac
  cat <<NEXT

   $C_EAR

   Everything lives in one Docker volume: your folder, Hermes' settings, the
   sign-ins. The container cannot reach the rest of this server, and it may use
   at most the CPU and memory set in compose.yaml. It can still use every account
   you connect to it, so connect only what you want it to act on.

   Run setup again at any time; it keeps what is done:
     docker compose exec godspeed godspeed-setup
   Update to the newest version:
     docker compose pull && docker compose up -d
NEXT
  exit 0
fi

# --- What is left, and only you can do it ------------------------------------
say "What is left, and only you can do it"
# When this block prints, the reader is back at the administrator's prompt: the
# hand-over ran the assistant's phase and returned. The door does
# everything below from a web page, so this text sends the reader there and not
# into the terminal: one more pasted line as root, then a browser and the app.
# (Until 2026-09-06 it sent them into `su - ai`, `hermes gateway setup` and a
# systemctl restart; a tester read that as the installer not finishing its job.)
cat <<NEXT
$(case "$TELEGRAM_STATE" in
  connected) cat <<'T'

   Your assistant is running, and it has a phone number. Hermes' gateway is a
   service on this machine, working in your folder, and it comes back after a
   reboot on its own. Your bot on Telegram is its ear: write to it from
   wherever you are and it answers from your folder. Nothing more is typed
   here tonight; from now on your assistant is a chat on your phone.
T
  ;;
  nohello) cat <<'T'

   Your assistant is running, but nobody can talk to it yet: the bot token is
   here and your Start on the bot's link never arrived. Paste this one line again;
   it shows a new link, you press Start on it, and it picks up at that step.
T
  ;;
  *) cat <<'T'

   Your assistant is running, but it has no ear yet: Telegram was skipped.
   When you have a bot token from BotFather, paste this one line again; it
   asks for the token first and leaves everything else as it is.
T
  ;;
esac)

   What is left puts this server on your desk. Only one more line is typed
   here.

   1. As the administrator, paste this second line. It puts this server
      on your private Tailscale network (make a free account at tailscale.com
      first), runs Hermes' own web page as a service, and prints the page's
      address, a username and a password:

        curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/server/open-the-door.sh | bash

   2. Install the Hermes app on your computer. On its first screen choose
      "Connect to existing Hermes" (or later: Settings, Gateways, Remote
      gateway), give it that address, and sign in with the username and
      password from step 1. The app then works on this server, in your folder.

   A watchdog is on this machine's clock: a plain check restarts a dead
   gateway, and a second Hermes on your sign-in reads the logs four times a
   day. You hear from it on the same bot, only when something broke or was
   repaired, or when it cannot answer at all.
$(if [ "$KB_MORNING_BRIEF" = "yes" ]; then cat <<BRIEF

   Your morning brief arrives on your bot every day at the hour you chose.
   If the server was off at that time, it comes once, late, when the
   server is back. How to change it: https://godspeedmissioncontrol.com/guide/morning-brief
BRIEF
else cat <<'BRIEF'

   You chose no morning brief, so nothing is sent each morning. When you
   want one, run this same install line again and answer yes when it asks.
BRIEF
fi)

NEXT
