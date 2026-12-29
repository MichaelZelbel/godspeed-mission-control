#!/usr/bin/env bash
# Main's shared installer, followed by the integrated notebook connection.
#
# This file names no version of its own. It reads the version it installs from a stage file -
# stage.json at the top of this repository, which says the product commit, the kit-bootstrap
# commit and everything else one published version is made of - so a release writes that one file
# and never this one, and a merge that edits this file reaches nobody until a stage names it.
#
#   GODSPEED_STAGE_REF   the branch or tag of this repository whose stage file to install from;
#                        beta, the public stage, when nothing names another
#   GODSPEED_STAGE_RAW   where that ref's files are read from; raw.githubusercontent.com by
#                        default, a file:// folder in a test
#
# stage/stage.sh of the same ref is the reader: the same reader the rest of the kit uses, never a
# second parser of its own. Nothing is downloaded and nothing on this computer is changed until
# the stage file has been read, checked, and found not to name the version as taken back.
set -euo pipefail
# A Mac gets Git and Node.js from Homebrew, so Homebrew is checked first, before anything is
# downloaded. Until 18 October 2026 nothing checked, and a Mac without it ended with a broken
# install. One Homebrew just installed is often not on this window's PATH yet: it is used anyway.
# GODSPEED_BREW_PLACES names other places to look, for a test.
if [ "$(uname -s)" = Darwin ]; then
  for brew in ${GODSPEED_BREW_PLACES:-/opt/homebrew/bin/brew /usr/local/bin/brew}; do
    if ! command -v brew >/dev/null 2>&1 && [ -x "$brew" ]; then eval "$("$brew" shellenv)"; fi
  done
  if ! command -v brew >/dev/null 2>&1 && { ! command -v node >/dev/null 2>&1 || ! xcode-select -p >/dev/null 2>&1; }; then
    cat >&2 <<'BREW'

This Mac needs Homebrew first. Homebrew is the free program that installs the tools Godspeed
uses, Git and Node.js. Nothing was changed.

1. Open https://brew.sh and copy the line under "Install Homebrew".
2. Paste it into this Terminal window and press Return. It asks for your Mac password.
3. When it has finished, paste the Godspeed line again.

BREW
    exit 1
  fi
fi
stop() { printf '\n%s\n\n' "$1" >&2; exit 1; }

# Root never installs into another account's folder. Where the assistant has its own account (an
# `ai` that owns /home/ai/godspeed), an installer or update started as root with that folder, or
# with a link that leads to it, would turn its files and its services into root's, and root would
# then run programs the assistant can change. Only uid 0 is asked: nobody else is checked, so a Mac
# or a normal account never reaches the part that reads the owner. `stat -L` follows links; GNU's
# stat and the Mac's differ in their flags, so each is tried in turn.
refuse_root_into_another_account() { # <folder>
  [ "$(id -u)" = 0 ] && [ -e "$1" ] || return 0
  local uid owner
  uid=$(stat -L -c %u "$1" 2>/dev/null || stat -L -f %u "$1" 2>/dev/null) || return 0
  case $uid in '' | 0 | *[!0-9]*) return 0 ;; esac
  owner=$(stat -L -c %U "$1" 2>/dev/null || stat -L -f %Su "$1" 2>/dev/null) || owner=''
  case $owner in '' | UNKNOWN) owner="#$uid" ;; esac
  printf '\n%s\n\n' "Nothing was installed and nothing was changed, because the folder $1 belongs to the account $owner and this was started as root, which would hand its files and services to root. Run the same line as that account instead (for example: sudo -iu $owner, then paste the line again), or type godspeed-update as that account." >&2
  exit 1
}

# The Godspeed folder is known first of all, so root can be turned away before anything is read or
# installed (Git, Hermes, the shared installer, the notebook).
root=${GODSPEED_V2_INSTALL_DIR:-$HOME/godspeed-v2}
args=("$@")
for ((i=0;i<$#;i++)); do
  if [ "${args[i]}" = --beside ]; then export GODSPEED_INTEGRATED_BESIDE=1; fi
  if [ "${args[i]}" = --godspeed ]; then root=${args[i+1]:?Name the Godspeed folder}; fi
done
refuse_root_into_another_account "$root"

# ------------------------------------------------------------------------------ which stage
STAGE_REF=${GODSPEED_STAGE_REF:-beta}
PUBLIC_STAGE_REF=beta
STAGE_RAW=${GODSPEED_STAGE_RAW:-https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control}
STAGE_RAW=${STAGE_RAW%/}
# The name of a branch or tag and nothing else. These are git's own rules for a ref name, written
# out here because git is not on the computer yet when this runs: every part between the slashes
# holds something, starts with no dot and ends in no ".lock", and the whole name holds no "..", no
# slash at either end, no two slashes in a row and no dot at the end. The characters are narrowed
# further to letters, digits, dot, underscore, hyphen and slash, which leaves out the space, the
# control characters and everything a shell or a web address would read as something of its own.
# installers/install-godspeed.sh holds this same rule, because it has to judge a ref before it may
# fetch anything from that ref.
ref_is_a_name() { # <ref>: true when it could be the name of a branch or tag
  case $1 in '' | -* | /* | */ | *//* | *..* | *. | *[!A-Za-z0-9._/-]*) return 1 ;; esac
  _rest=$1
  while :; do
    case $_rest in
      */*) _part=${_rest%%/*}; _rest=${_rest#*/} ;;
      *)   _part=$_rest;       _rest='' ;;
    esac
    case $_part in '' | .* | *.lock) return 1 ;; esac
    [ -n "$_rest" ] || return 0
  done
}
ref_is_a_name "$STAGE_REF" \
  || stop "Nothing was installed and nothing on this computer was changed, because GODSPEED_STAGE_REF=$STAGE_REF is not the name of a branch or tag of Godspeed Mission Control."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

unreadable() { # <address> <the reader's own reason, or nothing>
  if [ -n "$2" ]; then
    stop "Nothing was installed and nothing on this computer was changed, because the version list of Godspeed Mission Control at $1 could not be read: ${2%.}."
  fi
  stop "Nothing was installed and nothing on this computer was changed, because the version list of Godspeed Mission Control at $1 could not be read."
}

# These three reads say nothing of their own: curl's "(22) ... 404" before a sentence of ours would
# only make a reader look for a fault of their own, so its talking is turned off and what went
# wrong is said in the one sentence below it.
READER=$work/stage.sh
reader_url=$STAGE_RAW/$STAGE_REF/stage/stage.sh
curl -fsL "$reader_url" -o "$READER" 2>/dev/null \
  || stop "Nothing was installed and nothing on this computer was changed, because the reader of the version list of Godspeed Mission Control could not be read from $reader_url."

stage_url=$STAGE_RAW/$STAGE_REF/stage.json
curl -fsL "$stage_url" -o "$work/stage.json" 2>/dev/null || unreadable "$stage_url" ''
public_url=$STAGE_RAW/$PUBLIC_STAGE_REF/stage.json
if [ "$STAGE_REF" = "$PUBLIC_STAGE_REF" ]; then
  # The stage asked for is the public one: one read is enough.
  cp "$work/stage.json" "$work/public.json"
else
  curl -fsL "$public_url" -o "$work/public.json" 2>/dev/null || unreadable "$public_url" ''
fi

# Checked before it is believed, and the reader's own sentence is folded into one sentence of
# ours with the name of the folder this run downloaded into taken back out of it.
check_stage() { # <file> <address>
  local why
  if ! why=$(sh "$READER" "$1" check 2>&1); then
    unreadable "$2" "${why//$work\//}"
  fi
}
check_stage "$work/stage.json" "$stage_url"
[ "$STAGE_REF" = "$PUBLIC_STAGE_REF" ] || check_stage "$work/public.json" "$public_url"

version=$(sh "$READER" "$work/stage.json" get version) || unreadable "$stage_url" ''

# A version taken back is never installed, whichever of the two stage files says so, and the
# answer has to be exactly "no": every other answer, and every failure, stops here.
answer=$(sh "$READER" withdrawn "$work/stage.json" "$work/public.json") || unreadable "$stage_url" ''
[ "$answer" = no ] || stop "Nothing was installed and nothing on this computer was changed, because Godspeed Mission Control $version was taken back; running the line without GODSPEED_STAGE_REF installs the version that is current now."

# ------------------------------------------------------------------- what the stage file says
product=$(sh "$READER" "$work/stage.json" get productCommit) || unreadable "$stage_url" ''
engine_commit=$(sh "$READER" "$work/stage.json" get kitBootstrap.unixEngineCommit) || unreadable "$stage_url" ''

# The Hermes this version was tested with, from the product commit this stage names (the one file,
# notebook/core/hermes-tested.json, that names it). The shared installer installs exactly that
# commit when Hermes is not on this computer yet, so two people who install a day apart run the
# same Hermes; a Hermes already here is left as it is. Read before anything is installed.
hermes_url=https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/$product/notebook/core/hermes-tested.json
KB_HERMES_COMMIT=''
if curl -fsL "$hermes_url" -o "$work/hermes-tested.json" 2>/dev/null; then
  KB_HERMES_COMMIT=$(tr -d '\n\r' < "$work/hermes-tested.json" | sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p')
fi
if [ -n "$KB_HERMES_COMMIT" ]; then
  export KB_HERMES_COMMIT
elif ! command -v hermes >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/hermes" ]; then
  # Only a computer that has no Hermes yet needs the number; one that has it keeps the one it has.
  stop "Nothing was installed and nothing on this computer was changed, because the Hermes version this Godspeed was tested with could not be read from $hermes_url."
fi
export GODSPEED_PRODUCT_REF=$product
export GODSPEED_STARTER_REF=$product
# The shared installer adds Hermes here; keep it visible to the notebook hook.
export PATH="$HOME/.local/bin:$PATH"
# Hermes, pinned, before the shared installer runs. The shared installer's own Hermes step only
# honours the pin from kit-bootstrap v2.19, and a stage may still name an older one, so this
# installs the tested Hermes here when none is on this computer (the same test the shared
# installer uses); it then finds Hermes already here and leaves it alone. Stops, rather than
# going on unpinned, when it cannot.
if [ -n "${KB_HERMES_COMMIT:-}" ] && ! command -v hermes >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/hermes" ]; then
  # Hermes' installer needs Git, and the shared installer that adds Git runs after this, so a
  # fresh Ubuntu desktop (which has no Git) gets it here the way the shared installer does it:
  # apt-get, through sudo unless this is root. A Mac's Git comes from Hermes' own installer,
  # through the Homebrew checked above.
  if ! command -v git >/dev/null 2>&1 && [ "$(uname -s)" != Darwin ] && command -v apt-get >/dev/null 2>&1; then
    echo "Installing Git (Hermes needs it)..." >&2
    as_root=sudo; [ "$(id -u)" -ne 0 ] || as_root=''
    { $as_root apt-get update -y >/dev/null && $as_root apt-get install -y git >/dev/null; } || true
  fi
  command -v git >/dev/null 2>&1 || stop "Nothing else was installed, because Hermes needs Git, which is not on this computer and could not be installed. Install it (on Ubuntu or Debian: sudo apt-get install -y git), then paste the Godspeed line again."
  echo "Installing Hermes (the version this Godspeed was tested with)..." >&2
  hermes_log=$(mktemp)
  curl -fsSL https://hermes-agent.nousresearch.com/install.sh 2>/dev/null | bash -s -- --non-interactive --commit "$KB_HERMES_COMMIT" >"$hermes_log" 2>&1 || true
  if ! command -v hermes >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/hermes" ]; then
    said=$( { grep -v '^[[:space:]]*$' "$hermes_log" || true; } | tail -n 1 | tr -d '\033' | sed 's/\[[0-9;]*m//g'); rm -f "$hermes_log"
    stop "Nothing else was installed, because Hermes (the version this Godspeed was tested with) could not be installed${said:+. Its installer said: $said}. Paste the Godspeed line again once that is fixed."
  fi
  rm -f "$hermes_log"
fi
ENGINE=https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/$engine_commit/setup-godspeed.sh
STARTER=https://github.com/MichaelZelbel/godspeed-mission-control.git
KB_BRANCH=$engine_commit
export KB_BRANCH
SCRIPT=$(curl -fsSL "$ENGINE")
bash -c "$SCRIPT" setup-godspeed --starter-repo "$STARTER" --godspeed "$root" "$@"
hook=$(curl -fsSL "https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/$product/notebook/scripts/install-native-notebook.sh")
bash -c "$hook" install-native-notebook "$root"
# What this computer got: the stage file it was installed from, as it was read, and the ref it
# was read from, beside the notebook's own record of the commit it runs. Nothing reads these two
# yet; they are here so a person, a support answer and the proving scenarios can see which
# version, kit-bootstrap commit and starter commit this computer was installed with. An update the
# Update now button started (GODSPEED_UPDATE_MODE=prepare, notebook/core/update.mjs) has only got
# the new version ready: its files wait in .godspeed/update until the new notebook answers.
kept=$root/.godspeed
[ "${GODSPEED_UPDATE_MODE:-}" != prepare ] || kept=$root/.godspeed/update
mkdir -p "$kept"
cp "$work/stage.json" "$kept/stage.json"
printf '%s\n' "$STAGE_REF" > "$kept/stage-ref"
