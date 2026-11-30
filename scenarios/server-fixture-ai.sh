# Sourced only by the Docker journeys with an explicit AI fixture.
server_fixture_prepare() {
  fixture_ai_requested || return 0
  [ "${GODSPEED_SCENARIO_REUSE_SERVER:-}" != 1 ] || fail 'fixture AI requires a fresh disposable Docker server'
  SERVER_FIXTURE_DIR=$(mktemp -d) || fail 'the Docker AI fixture directory could not be made'
  local dir=$SERVER_FIXTURE_DIR
  trap server_fixture_stop EXIT
  openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=openrouter.ai \
    -addext subjectAltName=DNS:openrouter.ai -days 1 -keyout "$dir/key.pem" -out "$dir/cert.pem" \
    >"$dir/certificate.log" 2>&1 || fail 'the Docker AI fixture certificate could not be made'
  cat >"$dir/compose.yaml" <<EOF_COMPOSE
services:
  godspeed:
    network_mode: none
    ports: !reset []
    extra_hosts:
      - "openrouter.ai:127.0.0.1"
    volumes:
      - "$dir/cert.pem:/tmp/scenario-ai-ca.pem:ro"
    environment:
      NODE_EXTRA_CA_CERTS: /tmp/scenario-ai-ca.pem
      SSL_CERT_FILE: /tmp/scenario-ai-ca.pem
      REQUESTS_CA_BUNDLE: /tmp/scenario-ai-ca.pem
      # A disconnected fixture cannot install optional tools from package servers.
      HERMES_DISABLE_LAZY_INSTALLS: "1"
      HERMES_LAZY_INSTALL_TARGET: ""
      NO_PROXY: "*"
      no_proxy: "*"
EOF_COMPOSE
  SERVER_FIXTURE_COMPOSE=(-f "$dir/compose.yaml")
  AI_URL=https://openrouter.ai/api/v1
  AI_MODEL=anthropic/claude-haiku-5.5
  GODSPEED_SCENARIO_AI_KEY="sk-or-v1-scenario-$("$NODE" -p 'require("node:crypto").randomBytes(32).toString("hex")')"
  SERVER_FIXTURE_CONFIG=$("$NODE" -e 'console.log(JSON.stringify({key:process.argv[1],model:process.argv[2],tls:true}))' \
    "$GODSPEED_SCENARIO_AI_KEY" "$AI_MODEL") || fail 'the Docker AI fixture credentials could not be made'
  printf '%s\n' 'fixture-only AI' >"$EVIDENCE/ai.txt"
  : >"$EVIDENCE/fixture-ai.log"
  server_fixture_recreate
}

server_fixture_recreate() {
  server_compose "${SERVER_FIXTURE_COMPOSE[@]}" "$@" up -d --no-deps --force-recreate godspeed >&2 ||
    fail 'the server could not restart with fixture AI trust'
  server_healthy 300 || fail 'the server is not healthy with fixture AI trust'
  server_fixture_start
}

server_fixture_start() {
  [ -n "${SERVER_FIXTURE_CONFIG:-}" ] || return 0
  local container isolation dir=$SERVER_FIXTURE_DIR
  container=$(server_container) && [ -n "$container" ] || fail 'the Docker AI fixture found no server'
  # Check the new container before passing it credentials, even on a Telegram recreation.
  isolation=$(sudo docker inspect -f '{{.HostConfig.NetworkMode}}{{range $name, $network := .NetworkSettings.Networks}} {{$name}}{{end}}' "$container") ||
    fail 'the Docker AI fixture could not inspect server networks'
  case "$isolation" in
    none|'none none') ;;
    *) fail 'the Docker AI fixture server has a network outside loopback' ;;
  esac
  printf '%s %s\n' "$container" "$isolation" >>"$EVIDENCE/fixture-network.txt" ||
    fail 'the Docker AI fixture isolation evidence could not be saved'
  SERVER_FIXTURE_CONTAINER=$container
  sudo docker exec "$container" mkdir -m 700 /tmp/scenario-ai &&
    sudo docker cp "$HERE/fixture-ai.mjs" "$container:/tmp/scenario-ai/fixture-ai.mjs" &&
    sudo docker cp "$HERE/fixture-first-day.mjs" "$container:/tmp/scenario-ai/fixture-first-day.mjs" &&
    sudo docker cp "$dir/key.pem" "$container:/tmp/scenario-ai/key.pem" &&
    sudo docker exec -i "$container" sh -c '
      cd /tmp/scenario-ai || exit 1
      cat >config.json
      : >matches
      node fixture-ai.mjs "$1" ready matches <config.json >server.log 2>&1 &
      echo "$!" >pid
    ' sh "$SCENARIO" <<<"$SERVER_FIXTURE_CONFIG" || fail 'the Docker AI fixture could not start'
  wait_for 10 'the isolated server AI fixture to listen over TLS' server_fixture_ready ||
    fail 'the Docker AI fixture did not start over trusted loopback TLS'
}

server_fixture_ready() {
  in_server test -s /tmp/scenario-ai/ready &&
    in_server curl -fsS --cacert /tmp/scenario-ai-ca.pem --max-time 2 \
      -H "Authorization: Bearer $GODSPEED_SCENARIO_AI_KEY" "$AI_URL/models" >/dev/null
}

server_fixture_collect() {
  [ -n "${SERVER_FIXTURE_CONTAINER:-}" ] || return 0
  sudo docker exec "$SERVER_FIXTURE_CONTAINER" cat /tmp/scenario-ai/matches >"$SERVER_FIXTURE_DIR/matches.$SERVER_FIXTURE_CONTAINER" &&
    cat "$SERVER_FIXTURE_DIR"/matches.* >"$EVIDENCE/fixture-ai.log"
}

server_fixture_stop() {
  local container=${SERVER_FIXTURE_CONTAINER:-}
  if [ -n "$container" ]; then
    server_fixture_collect 2>/dev/null || true
    sudo docker exec "$container" sh -c '
      if [ -s /tmp/scenario-ai/pid ]; then
        kill "$(cat /tmp/scenario-ai/pid)" 2>/dev/null || true
      fi
    ' >/dev/null 2>&1 || true
  fi
  rm -rf -- "$SERVER_FIXTURE_DIR"
}

server_fixture_matches() {
  [ -n "${SERVER_FIXTURE_CONFIG:-}" ] || return 0
  server_fixture_ready && server_fixture_collect || fail 'the Docker AI fixture stopped before the journey ended'
  if grep -qx 'unmatched' "$EVIDENCE/fixture-ai.log"; then
    fail 'the Docker AI fixture rejected an unmatched request (see fixture-ai.log)'
  fi
  local entry
  for entry in settings setup-ready "$@"; do
    grep -Fxq "completion $entry" "$EVIDENCE/fixture-ai.log" || fail "the Docker AI fixture did not see $entry"
  done
}

server_fixture_telegram_setup() {
  need_the_ai_key 'the Telegram setup chat'
  printf 'services:\n  godspeed:\n    environment:\n      GODSPEED_TELEGRAM_API: "http://127.0.0.1:8081"\n      GODSPEED_TG_MODEL: %s\n' \
    "$(quoted_json "$AI_MODEL")" >"$EVIDENCE/.scenario-telegram-compose.yaml"
  server_fixture_collect || fail 'the Docker AI fixture log could not be kept'
  server_fixture_recreate -f "$EVIDENCE/.scenario-telegram-compose.yaml"
  "$NODE" "$HERE/server-telegram.mjs" setup --server "$(server_container)" --evidence "$EVIDENCE" --notebook-port "$INGEST_PORT" \
    --token "$SERVER_TELEGRAM_TOKEN" --owner "$SERVER_TELEGRAM_OWNER" \
    --ai-key "$GODSPEED_SCENARIO_AI_KEY" --ai-url "$AI_URL" --ai-model "$AI_MODEL" ||
    fail 'the installed Docker Telegram setup did not hand the bot to its gateway'
}
