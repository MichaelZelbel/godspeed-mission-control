# mc-lib.sh: the few shell helpers the mc-* programs share. It is read with "." by a program
# that sits in the same folder; it is never run on its own. It sets no options and no
# variables of its own, so it cannot change how the program that reads it behaves.

# Is a rebase, a merge or a cherry-pick already going on in this folder? Then it is the
# person's own work in the middle, and a program running by itself must not pull, and must
# never abort it. It looks at the folder's git directory and calls no git at all (a linked
# worktree has a ".git" file that names its git directory).
# Usage: if mc_git_busy "$DIR"; then ...skip...; fi
mc_git_busy() {
  _mc_dir="$1/.git"
  if [ -f "$_mc_dir" ]; then
    _mc_dir="$(sed -n 's/^gitdir:[[:space:]]*//p' "$_mc_dir" | head -1 | tr -d '\r')"
    case "$_mc_dir" in /*|?:*) ;; *) _mc_dir="$1/$_mc_dir" ;; esac
  fi
  [ -d "$_mc_dir" ] || return 1
  for _mc_name in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
    [ -e "$_mc_dir/$_mc_name" ] && return 0
  done
  return 1
}

# One value from a KEY=value file such as ~/.godspeed/device.env. Takes the last line that
# sets it, drops the carriage return of a Windows file, the spaces at both ends and one pair
# of quotes around the whole value. The spaces and quotes inside stay: a folder such as
# "/Users/ann/My Godspeed" is one name. Usage: mc_env_value "$HOME/.godspeed/device.env" GODSPEED_DIR
mc_env_value() {
  [ -r "$1" ] || return 0
  sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}$2=//p" "$1" | tail -1 | tr -d '\r' \
    | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# KEY=value lines on standard input become `export KEY='value'` lines a shell can read back
# whatever the value holds, an apostrophe included: each ' inside becomes '\''.
mc_shell_exports() {
  sed -n "/^[A-Za-z_][A-Za-z0-9_]*=/{s/'/'\\\\''/g;s/^\\([A-Za-z_][A-Za-z0-9_]*\\)=\\(.*\\)\$/export \\1='\\2'/p;}"
}
