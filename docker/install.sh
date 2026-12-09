#!/bin/bash
# =============================================================================
# Godspeed Mission Control in Docker, in one line.
#
# On the server you rented, logged in as root (or as a user who may run docker):
#
#   curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/beta/docker/install.sh | bash
#
# What it does: installs Docker if the machine has none, puts compose.yaml in
# /opt/godspeed-mission-control (or ~/godspeed-mission-control without root), starts the
# container, and runs setup inside it, which asks for your Telegram bot and shows two
# sign-in codes. Safe to run again: it updates the image and re-runs setup, which keeps
# what is done.
#
# Which version: the stage file of this line's stage (stage.json at GODSPEED_STAGE_REF, by default
# the branch beta) names the commit whose compose.yaml is used and the image that runs, pinned by
# its digest in .env (GODSPEED_DOCKER_IMAGE), so docker compose pull gets that same image until the next run of this line.
# A change merged into main reaches nobody until the stage moves. GODSPEED_STAGE_REF=<branch or
# tag> reads another stage, the way docker/server/install.sh does.
#
# The container is the whole difference from server/install.sh: your assistant runs
# inside it, as a non-root account, with a CPU and memory limit, and cannot reach the
# rest of the server. docker/README.md has the details.
# =============================================================================
# Everything is inside functions and the last line calls main, so a download that breaks off
# halfway runs nothing at all.

GODSPEED_STAGE_REF="${GODSPEED_STAGE_REF:-beta}"
GODSPEED_STAGE_RAW="${GODSPEED_STAGE_RAW:-https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control}"
GODSPEED_STAGE_RAW="${GODSPEED_STAGE_RAW%/}"
STAGE_PUBLIC_REF=beta                    # the stage everybody gets, whose withdrawn list also counts
if [ "$(id -u)" -eq 0 ]; then DIR="${GODSPEED_DIR:-/opt/godspeed-mission-control}"; else DIR="${GODSPEED_DIR:-$HOME/godspeed-mission-control}"; fi

say()  { printf '\n== %s\n' "$1"; }
ok()   { printf '   ok: %s\n' "$1"; }
die()  { printf '\n   STOPPED: %s\n\n' "$1" >&2; exit 1; }

# The name of a branch or tag and nothing else (git's own rules for a ref name, narrowed to
# letters, digits, dot, underscore, hyphen and slash), the same rule as docker/server/install.sh.
ref_is_a_name() { # <ref>
  case $1 in '' | -* | /* | */ | *//* | *..* | *. | *[!A-Za-z0-9._/-]*) return 1 ;; esac
  local rest=$1 part
  while :; do
    case $rest in
      */*) part=${rest%%/*}; rest=${rest#*/} ;;
      *)   part=$rest;       rest='' ;;
    esac
    case $part in '' | .* | *.lock) return 1 ;; esac
    [ -n "$rest" ] || return 0
  done
}

STAGE_DIR=""       # where the stage file being installed and its reader were put
STAGE_VERSION=""   # the version that stage file names
STAGE_COMMIT=""    # the commit whose compose.yaml belongs to that version
BASE_IMAGE=""      # the image this line runs, by digest: what the server image is built on
stage_get() { sh "$STAGE_DIR/stage.sh" "$STAGE_DIR/stage.json" get "$1"; }

# Which version this run installs, before anything is installed, downloaded or changed: the stage
# file of GODSPEED_STAGE_REF, refused when it cannot be read, and refused when the version it names
# was taken back, by its own withdrawn list or by the public stage's. The answer must be exactly
# "no", so every failure fails closed. The same steps and words as docker/server/install.sh.
read_stage() {
  local work reason answer public public_url base
  ref_is_a_name "$GODSPEED_STAGE_REF" \
    || die "GODSPEED_STAGE_REF should be the name of a branch or a tag, like beta or candidate/2.0.0-beta.7, and it is $GODSPEED_STAGE_REF. Nothing was changed."
  base="$GODSPEED_STAGE_RAW/$GODSPEED_STAGE_REF"
  work="$(mktemp -d)" || die "Could not make a temporary folder to read which version to install in. Nothing was changed."
  STAGE_DIR="$work"
  { curl -fsSL "$base/stage.json" -o "$work/stage.json" 2>/dev/null \
      && curl -fsSL "$base/stage/stage.sh" -o "$work/stage.sh" 2>/dev/null; } \
    || { rm -rf "$work"; die "Could not read which version to install from $base/stage.json. Check that this server can reach github.com, or name another stage with GODSPEED_STAGE_REF; nothing was changed."; }
  reason="$(sh "$work/stage.sh" "$work/stage.json" check 2>&1)" \
    || { rm -rf "$work"; die "Which version to install could not be read: $reason Nothing was changed."; }
  STAGE_VERSION="$(stage_get version)"
  STAGE_COMMIT="$(stage_get productCommit)" \
    || { rm -rf "$work"; die "The stage file at $base/stage.json names no commit to install. Nothing was changed."; }
  # The public stage's withdrawn list counts as well, so a saved link to another stage installs
  # nothing that was taken back since.
  public="$work/stage.json"
  public_url="$GODSPEED_STAGE_RAW/$STAGE_PUBLIC_REF/stage.json"
  if [ "$base" != "$GODSPEED_STAGE_RAW/$STAGE_PUBLIC_REF" ]; then
    curl -fsSL "$public_url" -o "$work/public.json" 2>/dev/null \
      || { rm -rf "$work"; die "Could not read the stage everybody gets from $public_url, which says whether $STAGE_VERSION was taken back. Check that this server can reach github.com, then run this line again; nothing was changed."; }
    public="$work/public.json"
  fi
  answer="$(sh "$work/stage.sh" withdrawn "$work/stage.json" "$public" "$STAGE_VERSION" 2>&1)"
  case "$answer" in
    no) ;;
    yes) rm -rf "$work"
         die "Godspeed Mission Control $STAGE_VERSION was taken back and cannot be installed. Run this line again without GODSPEED_STAGE_REF to install the version everybody gets; nothing was changed." ;;
    *)   rm -rf "$work"
         die "Whether Godspeed Mission Control $STAGE_VERSION was taken back could not be read: $answer Nothing was changed." ;;
  esac
}

# The image of this line is not the stage's server image (that one is set up through its web page and
# cannot run from docker/compose.yaml). It is the image the server image is built on, the single
# FROM line of docker/full-candidate/Dockerfile at the stage's commit, which names it by digest.
# Nothing is changed when that file does not hold exactly one such line.
read_base_image() {
  local url="$GODSPEED_STAGE_RAW/$STAGE_COMMIT/docker/full-candidate/Dockerfile" file lines count
  file="$(mktemp)" || die "Could not make a temporary file to read which image to run. Nothing was changed."
  curl -fsSL "$url" -o "$file" 2>/dev/null \
    || { rm -f "$file"; die "Could not read which image to run from $url. Check that this server can reach github.com, then run this line again; nothing was changed."; }
  lines="$(grep -E '^FROM ghcr\.io/michaelzelbel/godspeed-mission-control@sha256:[0-9a-f]{64}([[:space:]]|$)' "$file" | tr -d '\r')" || lines=""
  rm -f "$file"
  count="$(printf '%s' "$lines" | grep -c .)" || count=0
  [ "$count" -eq 1 ] \
    || die "The file at $url should name exactly one image to run, and it names $count. Nothing was changed."
  BASE_IMAGE="$(printf '%s' "$lines" | sed 's/^FROM //; s/[[:space:]].*$//')"
}

# The image goes into .env as GODSPEED_DOCKER_IMAGE, which compose.yaml reads (the server line's own
# GODSPEED_SERVER_IMAGE is never touched), and every other line of the owner's .env stays as it is.
pin_image() {
  local keep="$DIR/.env.new"
  ( umask 077
    { [ ! -f "$DIR/.env" ] || grep -v '^GODSPEED_DOCKER_IMAGE=' "$DIR/.env" || true
      printf 'GODSPEED_DOCKER_IMAGE=%s\n' "$BASE_IMAGE"
    } > "$keep" ) || return 1
  mv -f "$keep" "$DIR/.env" && chmod 600 "$DIR/.env"
}

install_docker() {
  local log
  log="$(mktemp)" || die "Could not make a temporary file for Docker's installer. Nothing was changed."
  echo "   Installing Docker with Docker's own installer (get.docker.com)..."
  curl -fsSL https://get.docker.com | sh >"$log" 2>&1 \
    || die "Docker's installer did not finish. What it said is in $log."
  rm -f "$log"
  systemctl enable --now docker >/dev/null 2>&1 || true
}

# compose.yaml from the commit the stage names, and the stage's image in .env. An earlier compose.yaml
# that differs is kept beside the new one.
put_files_in_place() {
  local compose_url="$GODSPEED_STAGE_RAW/$STAGE_COMMIT/docker/compose.yaml"
  curl -fsSL "$compose_url" -o "$DIR/compose.yaml.new" || { rm -f "$DIR/compose.yaml.new"; die "could not download compose.yaml from $compose_url"; }
  if [ -f "$DIR/compose.yaml" ] && ! cmp -s "$DIR/compose.yaml.new" "$DIR/compose.yaml"; then
    cp "$DIR/compose.yaml" "$DIR/compose.yaml.$(date +%Y%m%d-%H%M%S)"
    ok "your earlier compose.yaml is kept beside the new one"
  fi
  mv -f "$DIR/compose.yaml.new" "$DIR/compose.yaml"
  pin_image || return 1
  ok "compose.yaml is in $DIR, running $BASE_IMAGE"
}

# (9 December 2026) With a Telegram bot token and no owner named, only the start link the server
# makes takes the bot (anybody can find a bot's name in Telegram's search). The link is in the
# setup's log, which can take a few seconds to appear after the container is healthy; if it never
# does, this says where to look and never stops the install.
show_bot_link() {
  # One check inside the container (so the token is never copied out): a token, no named owner, no
  # claim yet and no bot already connected. Anything else has no new link to show.
  docker compose exec -T godspeed sh -c '[ -n "$GODSPEED_TELEGRAM_TOKEN" ] && [ -z "$GODSPEED_TELEGRAM_OWNER" ] && ! grep -q "\"owner_id\"" /opt/data/.godspeed/telegram-setup.json 2>/dev/null && ! grep -q "^TELEGRAM_BOT_TOKEN=" /opt/data/.env 2>/dev/null' >/dev/null 2>&1 || return 0
  local link="" _
  for _ in $(seq 1 10); do
    link="$(docker compose exec -T godspeed sh -c "grep -ho 'https://t\.me/[^ ]*' /opt/data/logs/godspeed-telegram-setup.log 2>/dev/null | tail -n 1" 2>/dev/null | tr -d '\r' || true)"
    [ -n "$link" ] && break
    sleep 2
  done
  if [ -n "$link" ]; then
    say "Your Telegram bot"
    echo "   Open this link in Telegram and press Start. Only that link makes you the owner:"
    echo "     $link"
  else
    echo "   You gave a Telegram bot token, and the link that makes you its owner is not in the server's log yet. Run, in $DIR:"
    echo "     docker compose logs godspeed | grep t.me"
  fi
  return 0
}

main() {
  set -euo pipefail
  # Which version, before anything is installed, downloaded or changed.
  read_stage
  read_base_image
  say "Godspeed Mission Control $STAGE_VERSION, the version the $GODSPEED_STAGE_REF line names"

  say "Docker"
  if ! command -v docker >/dev/null 2>&1; then
    [ "$(id -u)" -eq 0 ] || die "Docker is not on this machine, and installing it needs the administrator.
   Log in as root and run this same line again."
    install_docker
  fi
  docker info >/dev/null 2>&1 || die "Docker is installed but does not answer. As root: systemctl start docker
   Without root, your account needs to be in the docker group: usermod -aG docker $(id -un)"
  docker compose version >/dev/null 2>&1 || die "Docker is here but its compose plugin is not. As root: apt install docker-compose-plugin"
  ok "$(docker --version)"

  say "The container"
  mkdir -p "$DIR"
  cd "$DIR"
  put_files_in_place || die "could not put the version into $DIR"
  docker compose pull -q
  docker compose up -d
  printf '   waiting for your assistant to start'
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' godspeed 2>/dev/null)" = healthy ] && break
    printf '.'; sleep 3
  done
  echo
  [ "$(docker inspect -f '{{.State.Health.Status}}' godspeed 2>/dev/null)" = healthy ] \
    || die "the container did not come up. Read: cd $DIR && docker compose logs"
  ok "running"
  show_bot_link

  say "Setting it up"
  # Setup asks questions, so it needs the keyboard even though this script came through a pipe.
  if { : < /dev/tty; } 2>/dev/null; then
    docker compose exec godspeed godspeed-setup < /dev/tty
  else
    echo "   There is no keyboard here to answer setup's questions. Run this, in $DIR:"
    echo "     docker compose exec godspeed godspeed-setup"
  fi
}

[ "${GODSPEED_INSTALL_LIB:-}" = 1 ] || main "$@"
