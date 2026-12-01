#!/usr/bin/env bash
set -euo pipefail
evidence="$PWD/docker/hostinger/evidence"
mkdir -p "$evidence"
export GODSPEED_TEST_INSTALL_STATE
GODSPEED_TEST_INSTALL_STATE=$(mktemp -d)
node --test docker/hostinger/installer/test.mjs
node docker/hostinger/installer/runner.mjs &
coordinator=$!
compose=(docker compose -f "$GODSPEED_TEST_INSTALL_STATE/compose.yaml")
cleanup() {
  "${compose[@]}" logs > "$evidence/containers.log" 2>&1 || true
  "${compose[@]}" down --volumes >/dev/null 2>&1 || true
  kill "$coordinator" 2>/dev/null || true
  docker logs godspeed-test-traefik > "$evidence/traefik.log" 2>&1 || true
  docker rm -f godspeed-test-traefik >/dev/null 2>&1 || true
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
docker run -d --name godspeed-test-traefik --network host \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  traefik:v3.8.0@sha256:00c9734983e74ae35a1fc18eaee9e9da13f3dde95c4e45b3b8c3b60e0dbd2d17 \
  --providers.docker=true --providers.docker.exposedbydefault=false \
  --entrypoints.web.address=:80 --entrypoints.web.http.redirections.entrypoint.to=websecure \
  --entrypoints.web.http.redirections.entrypoint.scheme=https \
  --entrypoints.websecure.address=:443 --log.level=DEBUG >/dev/null
"${compose[@]}" up -d --wait --wait-timeout 240
name=$("${compose[@]}" ps -q godspeed)
last=''
for attempt in $(seq 1 90); do
  if last=$(node docker/hostinger/installer/verify-test.mjs 2>&1); then break; fi
  sleep 2
done
if ! test -s "$GODSPEED_TEST_INSTALL_STATE/invitation.txt"; then
  echo "DIAG curl health:"; curl -vk --max-time 10 https://localhost/health 2>&1 | tail -15
  echo "DIAG curl 127:"; curl -vk --max-time 10 --resolve localhost:443:127.0.0.1 https://localhost/health 2>&1 | tail -5
  echo "DIAG http:"; curl -s -o /dev/null -w '%{http_code}\n' http://localhost/dashboard
  echo "DIAG traefik routers:"; docker logs godspeed-test-traefik 2>&1 | tail -20
  docker inspect "$("${compose[@]}" ps -q https)" --format '{{json .Config.Labels}}'
  echo "DIAG job:"; cat "$GODSPEED_TEST_INSTALL_STATE"/jobs/*.json | sed -E 's/[a-f0-9]{64}/X/g'
  echo "DIAG real code:"; code=$(node -e 'const fs=require("fs"),d=process.argv[1];for(const f of fs.readdirSync(d)){const j=JSON.parse(fs.readFileSync(d+"/"+f));if(j.bootstrap)console.log(j.bootstrap)}' "$GODSPEED_TEST_INSTALL_STATE/jobs")
  envcode=$(docker exec "$name" sh -c 'cat /opt/data/full-candidate/.install-setup-code 2>/dev/null; echo; tr "\0" "\n" < /proc/1/environ | grep -c GODSPEED_ACCESS_TOKEN; ps -ef | head -20' 2>&1)
  echo "file vs job same: $( [ "$(echo "$envcode" | head -1)" = "$code" ] && echo yes || echo no )"; echo "$envcode" | tail -n +2 | sed -E 's/[a-f0-9]{64}/X/g'
  curl -sk -X POST -H 'content-type: application/json' -d "{\"token\":\"$code\"}" https://localhost/api/auth/bootstrap -w ' %{http_code}\n' | sed -E 's/[a-f0-9]{64}/X/g'
  docker logs "$name" 2>&1 | grep -iE "setup|bootstrap|access|token|auth" | tail -15 | sed -E 's/[a-f0-9]{64}/X/g'
  echo "DIAG bootstrap via node:"; node -e 'const https=require("https");const r=https.request("https://localhost/api/auth/bootstrap",{method:"POST",headers:{"content-type":"application/json"},rejectUnauthorized:false,timeout:10000},res=>{let b="";res.on("data",c=>b+=c);res.on("end",()=>console.log(res.statusCode,b.slice(0,300)))});r.on("error",e=>console.log("err",e.message));r.end("{\"token\":\"x\"}")'
fi
test -s "$GODSPEED_TEST_INSTALL_STATE/invitation.txt" || { echo "The automatic invitation never became ready. Last check said: $last" >&2; exit 1; }
export GODSPEED_VERIFY_INVITATION_URL
GODSPEED_VERIFY_INVITATION_URL=$(cat "$GODSPEED_TEST_INSTALL_STATE/invitation.txt")
export GODSPEED_VERIFY_ORIGIN=https://localhost
test "$(curl --silent -o /dev/null -w '%{http_code}' http://localhost/dashboard)" = 308
runtime=$(mktemp -d)
npm install --prefix "$runtime" --no-audit --no-fund playwright@1.65.1 >/dev/null
"$runtime/node_modules/.bin/playwright" install --with-deps chromium >/dev/null
export NODE_PATH="$runtime/node_modules"
node docker/full-candidate/test-browser.cjs "$name" "$evidence"
"${compose[@]}" restart godspeed >/dev/null
node docker/full-candidate/test-browser.cjs "$name" "$evidence" resumed
echo 'Private prepared deployment: zero setup fields, automatic account link, HTTPS, owner creation, return path, persistence and logout verified.'
