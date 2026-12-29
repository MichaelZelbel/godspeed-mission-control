#!/usr/bin/env bash
# Main's shared installer, followed by the integrated notebook connection.
#
# THIS IS THE DEVELOPMENT INSTALLER: it installs the newest commit of the v2 branch,
# so two runs a day apart can install different code. Readers use the published one,
# installers/install-godspeed.sh attached to the release with its checksum, which names
# one exact commit (README.md, "Linux or Mac"); install-godspeed.sh beside this file is that one too.
set -euo pipefail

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

# The shared installer adds Hermes here; keep it visible to the notebook hook.
export PATH="$HOME/.local/bin:$PATH"
ENGINE=https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/42c25fa5019a1e37ee518be89b511cf06f1bcf92/setup-godspeed.sh
STARTER=https://github.com/MichaelZelbel/godspeed-mission-control.git
KB_BRANCH=42c25fa5019a1e37ee518be89b511cf06f1bcf92
export KB_BRANCH
root=${GODSPEED_V2_INSTALL_DIR:-$HOME/godspeed-v2}
args=("$@")
for ((i=0;i<$#;i++)); do
  if [ "${args[i]}" = --beside ]; then export GODSPEED_INTEGRATED_BESIDE=1; fi
  if [ "${args[i]}" = --godspeed ]; then root=${args[i+1]:?Name the Godspeed folder}; fi
done
refuse_root_into_another_account "$root"
# main's newest commit (version 2 is developed on main since 9 October 2026), named exactly and resolved before anything is installed,
# so the hook and the code it installs are the same version.
GODSPEED_PRODUCT_REF=${GODSPEED_PRODUCT_REF:-$(git ls-remote https://github.com/MichaelZelbel/godspeed-mission-control.git refs/heads/main | cut -f1)}
[[ "$GODSPEED_PRODUCT_REF" =~ ^[0-9a-f]{40}$ ]] || { echo 'The development version could not be found on GitHub.' >&2; exit 1; }
export GODSPEED_PRODUCT_REF
# The Hermes this commit was tested with (notebook/core/hermes-tested.json), installed only when Hermes is not here yet.
hermes_json=$(curl -fsSL "https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/$GODSPEED_PRODUCT_REF/notebook/core/hermes-tested.json") || hermes_json=''
KB_HERMES_COMMIT=$(printf '%s' "$hermes_json" | tr -d '\n\r' | sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p')
if [[ "$KB_HERMES_COMMIT" =~ ^[0-9a-f]{40}$ ]]; then
  export KB_HERMES_COMMIT
elif ! command -v hermes >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/hermes" ]; then
  echo 'The Hermes version this commit was tested with could not be read.' >&2; exit 1
fi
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
  command -v git >/dev/null 2>&1 || { echo "Nothing else was installed, because Hermes needs Git, which is not on this computer and could not be installed. Install it (on Ubuntu or Debian: sudo apt-get install -y git), then paste the Godspeed line again." >&2; exit 1; }
  echo "Installing Hermes (the version this Godspeed was tested with)..." >&2
  hermes_log=$(mktemp)
  curl -fsSL https://hermes-agent.nousresearch.com/install.sh 2>/dev/null | bash -s -- --non-interactive --commit "$KB_HERMES_COMMIT" >"$hermes_log" 2>&1 || true
  if ! command -v hermes >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/hermes" ]; then
    said=$( { grep -v '^[[:space:]]*$' "$hermes_log" || true; } | tail -n 1 | tr -d '\033' | sed 's/\[[0-9;]*m//g'); rm -f "$hermes_log"
    { echo "Nothing else was installed, because Hermes (the version this Godspeed was tested with) could not be installed${said:+. Its installer said: $said}. Paste the Godspeed line again once that is fixed." >&2; exit 1; }
  fi
  rm -f "$hermes_log"
fi
echo "Development installer: version 2 at commit $GODSPEED_PRODUCT_REF (readers use the release installer)." >&2
SCRIPT=$(curl -fsSL "$ENGINE")
bash -c "$SCRIPT" setup-godspeed --starter-repo "$STARTER" --godspeed "$root" "$@"
hook=$(curl -fsSL "https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control/$GODSPEED_PRODUCT_REF/notebook/scripts/install-native-notebook.sh")
bash -c "$hook" install-native-notebook "$root"
