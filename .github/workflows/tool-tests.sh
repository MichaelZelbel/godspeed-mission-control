#!/usr/bin/env bash
# Runs every tool test there is: tools/test-*.sh and tools/test-*.js. The pull request check
# (required.yml) and the check after a merge (tools-test.yml) both call it.
#
# WHY (28 December 2026). Both kept the same list of names by hand, and 19 tests were never put on
# it: the ones for the mail tool, which hands strangers' words to an assistant, for the hook that
# stops a post in the person's name, for the notebook sync, for Git calls nobody watches. They passed
# on somebody's computer once and could have broken unseen. A test that exists runs now.
#
# It lives here, beside the gate, because only a key with GitHub's `workflows` permission may change
# files in this folder. Usage: bash .github/workflows/tool-tests.sh [folder with the tests]
set -u
cd "$(dirname "$0")/../.." || exit 1
dir="${1:-tools}"
ran=0; failed=""
for t in "$dir"/test-*.sh "$dir"/test-*.js; do
  [ -f "$t" ] || continue
  echo "== $t"
  case "$t" in *.sh) run=bash ;; *) run=node ;; esac
  # Ten minutes is far more than the slowest needs; a test that waits for ever is a failed test.
  if timeout -k 10 600 "$run" "$t" </dev/null; then :; else echo "== $t FAILED (exit $?)"; failed="$failed $t"; fi
  ran=$((ran + 1))
done
echo
if [ "$ran" -eq 0 ]; then echo "No tool test was found in $dir."; exit 1; fi
if [ -n "$failed" ]; then echo "$ran tool tests ran. Failed:$failed"; exit 1; fi
echo "$ran tool tests ran, all passed."
