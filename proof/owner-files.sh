#!/usr/bin/env bash
# owner-files.sh put|check <workspace> <list file>: what a person wrote by hand, before and after an update.
set -euo pipefail
mode=$1 root=$2 list=$3
new=("observations/meine-notiz-fuer-später.md" "rules/my-own-rule.md" "skills/my-own-recipe/SKILL.md" "inbox/photo.png" "prompts/library/my prompt.md")
changed=("profile/about-me.md" "profile/people.md" "decisions.md" "skills/web-design/SKILL.md")
line='Written by the owner before the update: Grüße, 1.234,5 kg, "quotes" and $HOME stay.'
if [ "$mode" = put ]; then
  cd "$root"
  for f in "${new[@]}"; do mkdir -p "$(dirname "$f")"; printf -- '---\nname: mine\ndescription: my own\n---\n\n%s\n%s\n' "$f" "$line" >"$f"; done
  head -c 200000 /dev/urandom >inbox/photo.png
  for f in "${changed[@]}"; do [ -f "$f" ] && printf '\n%s\n' "$line" >>"$f" || echo "not in this version: $f"; done
  : >"$list"
  for f in "${new[@]}" "${changed[@]}"; do [ -f "$f" ] && sha256sum "$f" >>"$list"; done
  echo "the owner's files before the update:"; cat "$list"
else
  cd "$root"; bad=0
  while read -r sum f; do
    if [ ! -f "$f" ]; then echo "GONE    $f"; bad=1
    elif [ "$(sha256sum "$f" | cut -d' ' -f1)" = "$sum" ]; then echo "SAME    $f"
    elif grep -qF "$line" "$f"; then echo "KEPT    $f (the owner's line is there, the rest was brought up to date)"
    else echo "LOST    $f"; bad=1; fi
  done <"$list"
  [ "$bad" = 0 ] && echo "PASS every file the owner wrote is still there" || { echo "FAIL a file the owner wrote is gone or changed"; exit 1; }
fi
