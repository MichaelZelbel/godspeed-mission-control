#!/usr/bin/env bash
set -euo pipefail
evidence="$PWD/docker/hostinger/evidence"
mkdir -p "$evidence"
export GODSPEED_TEST_INSTALL_STATE
GODSPEED_TEST_INSTALL_STATE=$(mktemp -d)
export GODSPEED_TEST_INSTALL_CA="$GODSPEED_TEST_INSTALL_STATE/caddy-root.crt"
node --test docker/hostinger/installer/test.mjs
node docker/hostinger/installer/runner.mjs &
coordinator=$!
traefik=''
compose=(docker compose -f "$GODSPEED_TEST_INSTALL_STATE/compose.yaml")
cleanup() {
  local status=$? removal_status=0
  "${compose[@]}" logs > "$evidence/containers.log" 2>&1 || true
  if [ -f "$GODSPEED_TEST_INSTALL_STATE/compose.yaml" ]; then
    "${compose[@]}" down --volumes >/dev/null || removal_status=$?
  fi
  kill "$coordinator" 2>/dev/null || true
  wait "$coordinator" 2>/dev/null || true
  if [ -n "$traefik" ]; then
    docker logs "$traefik" > "$evidence/traefik.log" 2>&1 || true
    docker rm -f "$traefik" >/dev/null || removal_status=$((removal_status != 0 ? removal_status : $?))
  fi
  exit "$((status != 0 ? status : removal_status))"
}
trap cleanup EXIT
for attempt in $(seq 1 20); do
  if curl --silent --fail http://localhost:8794/godspeed-install/health >/dev/null; then break; fi
  sleep 1
done
node docker/hostinger/installer/prepare-test.mjs
"${compose[@]}" config --quiet
# No user environment fields are allowed in the generated deployment.
"${compose[@]}" config --variables --format json | node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{const names=Object.keys(JSON.parse(s)||{});if(names.length){console.error("Unexpected installation fields:",names.join(", "));process.exit(1);}})'
# A stand-in for the host-network Traefik that Hostinger's Docker template runs on 80 and 443:
# it passes HTTPS through to the server's own Caddy by its labels and sends plain HTTP to HTTPS.
traefik=$(docker run -d --network host \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  traefik:v3.8.0@sha256:00c9734983e74ae35a1fc18eaee9e9da13f3dde95c4e45b3b8c3b60e0dbd2d17 \
  --providers.docker=true --providers.docker.exposedbydefault=false \
  --entrypoints.web.address=:80 --entrypoints.web.http.redirections.entrypoint.to=websecure \
  --entrypoints.web.http.redirections.entrypoint.scheme=https \
  --entrypoints.websecure.address=:443)
"${compose[@]}" up -d --wait --wait-timeout 240
name=$("${compose[@]}" ps -q godspeed)
ca="$GODSPEED_TEST_INSTALL_CA"
ready=false
for attempt in $(seq 1 90); do
  if last=$(
    exec 2>&1
    if [ ! -s "$ca" ]; then
      "${compose[@]}" exec -T https cat /data/caddy/pki/authorities/local/root.crt > "$ca.tmp" &&
        mv "$ca.tmp" "$ca" || exit "$?"
    fi
    node docker/hostinger/installer/verify-test.mjs
  ); then
    ready=true
    break
  fi
  sleep 2
done
if ! "$ready"; then
  echo "The automatic invitation never became ready. Last check said: $last" >&2
  exit 1
fi
export GODSPEED_VERIFY_INVITATION_URL
GODSPEED_VERIFY_INVITATION_URL=$(cat "$GODSPEED_TEST_INSTALL_STATE/invitation.txt")
export GODSPEED_VERIFY_ORIGIN=https://localhost
# Traefik uses 301 for GET and a method-preserving 308 for POST.
for redirect in 'GET 301' 'POST 308'; do
  read -r method status <<< "$redirect"
  actual=$(curl --silent --show-error --request "$method" -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost/dashboard)
  expected="$status https://localhost/dashboard"
  if [ "$actual" != "$expected" ]; then
    echo "HTTP $method redirect: expected $expected, got $actual" >&2
    exit 1
  fi
done
runtime=$(mktemp -d)
playwright_package=$(cat docker/playwright-package.txt)
npm install --prefix "$runtime" --no-audit --no-fund "$playwright_package" >/dev/null
"$runtime/node_modules/.bin/playwright" install --with-deps chromium >/dev/null
export NODE_PATH="$runtime/node_modules"
node docker/full-candidate/test-browser.cjs "$name" "$evidence"
"${compose[@]}" restart godspeed >/dev/null
node docker/full-candidate/test-browser.cjs "$name" "$evidence" resumed
echo 'Private prepared deployment: zero setup fields, automatic account link, HTTPS, owner creation, return path, persistence and logout verified.'
