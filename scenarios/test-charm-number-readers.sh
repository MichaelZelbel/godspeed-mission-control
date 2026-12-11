#!/usr/bin/env bash
# Checks the number readers of charm-challenge.sh on replies the AI worded in different ways.
# No Docker, no AI: the reader functions are cut out of the scenario and run on small texts.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Each reader is a function that starts at "name() {" and ends at the next line that is just "}".
for name in days_to_go_in days_to_go_at_start_in restarts_in longest_run_in; do
  sed -n "/^$name() {/,/^}/p" "$here/charm-challenge.sh" >>"$tmp/readers.sh"
done
# shellcheck disable=SC1091
source "$tmp/readers.sh"

failed=0
check() { # <reader> <expected, empty for nothing> <reply text>
  local reader=$1 expected=$2 got
  printf '%s\n' "$3" >"$tmp/reply.txt"
  got=$("$reader" "$tmp/reply.txt")
  if [ "$got" = "$expected" ]; then
    echo "ok   $reader -> '${got}'   $3" | cut -c1-110
  else
    echo "FAIL $reader gave '$got', wanted '$expected'   $3"
    failed=1
  fi
}

# Replies that failed on pull request 1490 although they were right.
start1="The Charm Challenge has started. It runs 21 days, with the finish on Friday, 1 January. Mission Control keeps the count, so you don't need to track it yourself."
status1="Your Charm Challenge is at the start line: 21 days to go, finishing on Friday 1 January. Your longest run so far is 0 days, and there have been no restarts."
check days_to_go_at_start_in 21 "$start1"
check restarts_in 0 "$status1"
check days_to_go_in 21 "$status1"

# The product's own words still read as before.
check days_to_go_in 21 "Charm Challenge started. 21 days to go, done on Friday 1 January."
check days_to_go_at_start_in 21 "Charm Challenge started. 21 days to go, done on Friday 1 January."
check days_to_go_in 12 "12 days to go, done on Friday. Longest run so far: 9 days. Restarts: 2."
check restarts_in 2 "12 days to go, done on Friday. Longest run so far: 9 days. Restarts: 2."
check restarts_in 0 "Restarts: 0."

# Other plain ways to say the same number.
check days_to_go_in 12 "You have 12 days left."
check days_to_go_in 12 "12 more days to finish."
check days_to_go_in 12 "12 days remaining, done on Friday."
check days_to_go_at_start_in 21 "It lasts 21 days."
check days_to_go_at_start_in 21 "A 21-day challenge, done on Friday."
check restarts_in 0 "Zero restarts so far."
check restarts_in 0 "You have not restarted."
check restarts_in 0 "You never restarted."
check restarts_in 0 "0 restarts."

# Replies that must still fail: a different number, or none at all.
check days_to_go_in "" "The challenge runs 21 days."
check days_to_go_in "" "Your Charm Challenge is going well."
check days_to_go_at_start_in "" "The Charm Challenge has started. Mission Control keeps the count."
check days_to_go_at_start_in 20 "20 days to go, and it runs 21 days."
check days_to_go_at_start_in 12 "It runs 12 days."
check days_to_go_in 11 "11 days left, not 21."
check restarts_in "" "Your longest run so far is 4 days."
check restarts_in "" "The challenge is going well."
check restarts_in 2 "Restarts: 2. Nothing else changed."
check restarts_in 10 "Restarts: 10."
check restarts_in "" "A piano restarts the song."

# Round two: the number before the word, spelled numbers, the card's JSON, the longest run.
day1="Your Charm Challenge is at day 1 of 21: 21 days to go, done on Monday 4 January. Your longest run so far is 3 days, with 1 restart."
check restarts_in 1 "$day1"
check longest_run_in 3 "$day1"
check days_to_go_in 21 "$day1"
check restarts_in 2 "That is 2 restarts so far."
check restarts_in 1 "1 restart so far"
check restarts_in 1 "with 1 restart, day 1"
check restarts_in 1 "You have one restart."
check restarts_in 2 "You have two restarts."
check restarts_in 3 "Three restarts so far."
check restarts_in 1 '{"restarts":1,"longest":3}'
check restarts_in 0 '{"restarts":0}'
check restarts_in 2 "Restarts: 2"
check restarts_in 0 "no restarts, day 1"
check restarts_in "" "Day 1 of 21, longest run 3 days."
check restarts_in "" "Someone restarts the song, day 2."
check restarts_in "" "Restarts are counted by Mission Control."
check longest_run_in 3 "Your longest run so far is 3 days."
check longest_run_in 3 "A longest run of 3 days."
check longest_run_in 3 "3 days is your longest run."
check longest_run_in 9 "Longest run so far: 9 days"
check longest_run_in "" "You are doing well, 3 days in."
check longest_run_in "" "Your longest run is going well."

if [ "$failed" = 0 ]; then echo "all number readers read as intended"; else echo "SOME CHECKS FAILED"; exit 1; fi
