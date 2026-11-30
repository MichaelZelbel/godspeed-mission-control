# Sourced only by scenarios with a deterministic AI route.
fixture_ai_requested() { [ "${GODSPEED_SCENARIO_AI_FIXTURE:-}" = 1 ]; }

fixture_ai_clear_inputs() {
  fixture_ai_requested || return 0
  unset GODSPEED_SCENARIO_AI_KEY GODSPEED_SCENARIO_AI_URL GODSPEED_SCENARIO_AI_MODEL     GODSPEED_SCENARIO_AI_FREE_MODEL GODSPEED_MODEL_URL GODSPEED_MODEL_KEY GODSPEED_MODEL     OPENROUTER_API_KEY ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY GOOGLE_API_KEY
  AI_URL='' AI_MODEL=''
}

fixture_ai_start() { # [translation cases]
  local ready=$EVIDENCE/.fixture-port config
  config=$("$NODE" -e '
const {randomUUID}=require("node:crypto");
process.stdout.write(JSON.stringify({key:"scenario-"+randomUUID(), model:"scenario/fixture"}));') ||
    fail "the fixture AI credentials could not be made"
  FIXTURE_AI_LOG=$EVIDENCE/fixture-ai.log
  : >"$FIXTURE_AI_LOG"
  if [ "$#" -eq 0 ]; then
    "$NODE" "$HERE/fixture-ai.mjs" "$SCENARIO" "$ready" "$FIXTURE_AI_LOG" <<<"$config" &
  else
    python3 "$HERE/telegram-through-hermes.py" serve --cases "$1" --ready "$ready"       --match-log "$FIXTURE_AI_LOG" <<<"$config" &
  fi
  FIXTURE_AI_PID=$!
  if ! declare -F update_cleanup >/dev/null; then
    trap 'fixture_ai_stop' EXIT
  fi
  # wait_for does not sample after its final sleep.
  wait_for 10 "the fixture AI to listen on loopback" test -s "$ready" ||
    { test -s "$ready" && kill -0 "$FIXTURE_AI_PID" 2>/dev/null; } ||
    fail "the fixture AI did not start"
  FIXTURE_AI_URL="http://127.0.0.1:$(cat "$ready")/v1"
  AI_URL=$FIXTURE_AI_URL
  FIXTURE_AI_MODEL=$(printf '%s' "$config" | "$NODE" -pe 'JSON.parse(require("fs").readFileSync(0)).model')
  AI_MODEL=$FIXTURE_AI_MODEL
  GODSPEED_SCENARIO_AI_KEY=$(printf '%s' "$config" | "$NODE" -pe 'JSON.parse(require("fs").readFileSync(0)).key')
  export GODSPEED_SCENARIO_AI_KEY
  printf '%s\n' 'fixture-only AI' >"$EVIDENCE/ai.txt"
}

fixture_ai_stop() {
  [ -n "${FIXTURE_AI_PID:-}" ] || return 0
  kill "$FIXTURE_AI_PID" 2>/dev/null || true
  wait "$FIXTURE_AI_PID" 2>/dev/null || true
}

fixture_ai_require_matches() {
  fixture_ai_requested || return 0
  kill -0 "$FIXTURE_AI_PID" 2>/dev/null || fail "the fixture AI stopped before the journey ended"
  if grep -qx 'unmatched' "$FIXTURE_AI_LOG"; then
    fail "the fixture AI rejected an unmatched request (see fixture-ai.log)"
  fi
  local entry
  for entry in "$@"; do
    grep -Fxq "completion $entry" "$FIXTURE_AI_LOG" || fail "the fixture AI did not see $entry"
  done
}
