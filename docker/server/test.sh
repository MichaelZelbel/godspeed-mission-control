#!/bin/bash
# The one-line server installer's test (docker/server/install.sh):
#
#   bash docker/server/test.sh          the parts that need no Docker: the sslip.io address, which
#                                       version the stage file names and the refusals around it,
#                                       the busy-port and certificate-timeout messages, the one
#                                       address the web ports are published on, the systems
#                                       it installs Docker on, waiting while the server installs
#                                       its own updates, Docker's installer tried three times with
#                                       a stand-in for get.docker.com, and godspeed-update with a
#                                       release stood in on this machine. Runs anywhere with bash and
#                                       python3; the waiting part needs Linux and perl, and the two
#                                       compose files are rendered where there is Docker.
#   sudo bash docker/server/test.sh e2e also the whole reader's path on THIS machine, as root:
#                                       install (Docker too, if missing) with GODSPEED_HOST=localhost
#                                       and a stage folder of its own naming the real image,
#                                       the printed link, a browser making the account and reaching
#                                       Connect Telegram (when node and playwright are here), then a
#                                       second run that keeps the account and hands out no new link.
#                                       Use a machine you can throw away: it takes ports 80 and 443
#                                       and leaves Docker installed. KEEP=1 leaves Godspeed running.
#
# Prints PASS or FAIL per check and exits 1 when any check failed.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
ROOT="$PWD"
FAILS=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; FAILS=$((FAILS+1)); }
check() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then pass "$what"; else fail "$what"; fi; }
# "expect_out WHAT PATTERN command...": the command's output (both streams) contains PATTERN.
expect_out() { local what="$1" pat="$2" out; shift 2; out="$("$@" 2>&1)"; if printf '%s' "$out" | grep -qE -- "$pat"; then pass "$what"; else fail "$what"; printf '      got: %s\n' "$out" | head -5; fi; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# Everything here runs as a test: the server's disk keeper then sweeps only temporary folders a check
# made and marked itself, never this machine's own /tmp (the C:\tmp incident, 8 December 2026).
export GODSPEED_TEST_RUN_DIR="$WORK"

# A file:// address for a folder, which is how every download here is pointed at this checkout or
# at a stage folder made below. On Git Bash curl is a Windows program and cannot open a POSIX
# path, so there the address names the Windows one.
file_url() {
  if command -v cygpath >/dev/null 2>&1; then printf 'file:///%s\n' "$(cygpath -m "$1" | sed 's#^/*##')"
  else printf 'file://%s\n' "$1"; fi
}
ROOT_URL="$(file_url "$ROOT")"

# --- Without Docker ---------------------------------------------------------------
lib() { GODSPEED_INSTALL_LIB=1 GODSPEED_DIR="$WORK/dir" bash -c "source '$ROOT/docker/server/install.sh'; $1"; }

check "the script parses" bash -n docker/server/install.sh
check "the add-on model proxy is installed without Node, and another installation's command is preserved" lib "GODSPEED_RAW=$ROOT_URL; GODSPEED_MODEL_COMMAND_DIR=$WORK/model-bin; mkdir -p \"\$GODSPEED_MODEL_COMMAND_DIR\"; install_model_command && test -s \"\$DIR/.godspeed/model.mjs\" && grep -q godspeed-docker \"\$DIR/.godspeed/model-host.json\" && bash -n \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-model\" && printf 'keep another installation\n' > \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-model\" && install_model_command && grep -qx 'keep another installation' \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-model\""
expect_out "a public address becomes <a-b-c-d>.sslip.io" '^203-0-113-7\.sslip\.io$' lib 'sslip_host 203.0.113.7'
check "an impossible address is refused" bash -c "! GODSPEED_INSTALL_LIB=1 bash -c 'source $ROOT/docker/server/install.sh; sslip_host 300.1.2.3'"
check "a home-network address is not taken as public" lib 'is_private_ipv4 192.168.1.20 && is_private_ipv4 10.0.0.5 && is_private_ipv4 172.20.1.1 && is_private_ipv4 100.101.102.103 && is_private_ipv4 127.0.0.1'
check "a public address is" lib '! is_private_ipv4 203.0.113.7 && ! is_private_ipv4 172.32.0.1 && ! is_private_ipv4 8.8.8.8'
expect_out "GODSPEED_HOST loses https://, a path and capitals" '^mission\.example\.com$' lib 'clean_host https://Mission.Example.com/'
check "GODSPEED_HOST with a space is refused" bash -c "! GODSPEED_INSTALL_LIB=1 bash -c 'source $ROOT/docker/server/install.sh; clean_host \"bad host\"'"
check "localhost gets Caddy's own certificate, sslip.io a real one" lib 'local_host localhost && ! local_host 203-0-113-7.sslip.io'

# The last words (16 October 2026): where it is, how to start talking to it, where to hear more.
newsletter='I write about what it does and what broke, free: https://michaelzelbel.substack.com/subscribe'
first_words="$(lib 'finished_words 203-0-113-7.sslip.io "/setup#invite=abc"')"
again_words="$(lib 'finished_words 203-0-113-7.sslip.io')"
check "a first install says where it is" grep -qx 'Your mission control is installed at https://203-0-113-7\.sslip\.io\.' <<<"$first_words"
check "and how to start talking to it: the private link" bash -c 'grep -qx "To talk to it, open this private link in your browser to make your account:" <<<"$1" && grep -qx "  https://203-0-113-7.sslip.io/setup#invite=abc" <<<"$1"' _ "$first_words"
check "and ends with the newsletter" test "$(sed '/^$/d' <<<"$first_words" | tail -1)" = "$newsletter"
check "a run with the account made says so and how to sign in" bash -c 'grep -q "up to date at https://203-0-113-7.sslip.io, and your account already exists\." <<<"$1" && grep -qx "To talk to it, sign in there with your username and password." <<<"$1"' _ "$again_words"
check "and hands out no link, the newsletter last" bash -c '! grep -q "invite=" <<<"$1" && [ "$(sed "/^\$/d" <<<"$1" | tail -1)" = "$2" ]' _ "$again_words" "$newsletter"

# A version to try before the stage names it (GODSPEED_IMAGE): only an image of this product, by a
# commit's tag or a digest.
sha=0123456789abcdef0123456789abcdef01234567
check "a commit's image or a digest of this product can be tried" lib "test_image ghcr.io/michaelzelbel/godspeed-mission-control:v2-sha-$sha && test_image ghcr.io/michaelzelbel/godspeed-mission-control@sha256:$sha${sha:0:24}"
check "anything else is refused" lib "! test_image docker.io/evil/image:latest && ! test_image ghcr.io/michaelzelbel/godspeed-mission-control:latest && ! test_image 'ghcr.io/michaelzelbel/godspeed-mission-control:v2-sha-$sha; rm -rf /'"

# --- Which version this line installs: the stage ---------------------------------------
# (25 October 2026.) Stage folders of our own, each ref a folder, so what is walked here is the
# whole way the installer goes: the base address, the ref, that ref's stage.json, and its reader
# stage/stage.sh beside it. "clean/beta" is this checkout's own stage file, so beta.6's real
# values; every other folder is that file with one thing changed.
STAGE_IMG="$(sh stage/stage.sh stage.json get serverEditions.server.image)"
STAGE_VER="$(sh stage/stage.sh stage.json get version)"
CANDIDATE_REF=candidate/2.0.0-beta.7
CANDIDATE_VER=2.0.0-beta.7
TRY_IMG="ghcr.io/michaelzelbel/godspeed-mission-control:v2-sha-$sha"
OTHER_IMG="ghcr.io/michaelzelbel/godspeed-mission-control@sha256:$sha${sha:0:24}"
COMMIT=dddddddddddddddddddddddddddddddddddddddd   # the immutable commit a browser link names
CODE=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

# make_stage <remote folder> <ref> [python statements changing d, the stage read from stage.json]
# A fixture the reader itself refuses would prove nothing, so each one is checked as it is made.
make_stage() {
  local dir="$WORK/$1/$2"
  mkdir -p "$dir/stage" && cp stage/stage.sh "$dir/stage/stage.sh" || return 1
  python3 - "$dir/stage.json" "${3:-}" <<'PY' || return 1
import json, sys
d = json.load(open('stage.json'))
if sys.argv[2]:
    exec(sys.argv[2])
with open(sys.argv[1], 'w', newline='\n') as f:
    json.dump(d, f, indent=2)
    f.write('\n')
PY
  sh stage/stage.sh "$dir/stage.json" check
}
check "the stage folders the next checks read are stage files both readers take" bash -c "
  $(declare -f make_stage)
  WORK='$WORK'
  make_stage clean beta &&
  make_stage clean '$CANDIDATE_REF' \"d['version']='$CANDIDATE_VER'; d['serverEditions']['server']['image']='$OTHER_IMG'\" &&
  make_stage own-withdrawn beta \"d['withdrawn']=[d['version']]\" &&
  make_stage public-withdrawn beta \"d['withdrawn']=['$CANDIDATE_VER']\" &&
  make_stage public-withdrawn '$CANDIDATE_REF' \"d['version']='$CANDIDATE_VER'\" &&
  make_stage clean '$COMMIT' \"d['version']='$CANDIDATE_VER'; d['serverEditions']['server']['image']='$OTHER_IMG'\" &&
  make_stage commit-withdrawn beta \"d['withdrawn']=['$CANDIDATE_VER']\" &&
  make_stage commit-withdrawn '$COMMIT' \"d['version']='$CANDIDATE_VER'\" &&
  make_stage no-stage beta && rm '$WORK/no-stage/beta/stage.json' &&
  make_stage malformed beta && printf 'not a stage file\n' > '$WORK/malformed/beta/stage.json'"

# run_stage <remote folder> <ref or -> <GODSPEED_IMAGE or -> <the .env an earlier run left, or ->
#           [GODSPEED_RAW given by hand, the shape the browser installer has, or -]
# The installer's own way from the base address to the settings it writes, as its own library:
# the same calls, in the same order, as main makes.
run_stage() {
  local root="$1" ref="$2" img="$3" env0="$4" raw="${5:--}" dir="$WORK/run"
  rm -rf "$dir" "$WORK/stage-work"; mkdir -p "$dir" || return 1
  [ "$env0" = - ] || printf '%s\n' "$env0" > "$dir/.env"
  local vars=(GODSPEED_INSTALL_LIB=1 "GODSPEED_DIR=$dir" "GODSPEED_STAGE_RAW=$(file_url "$WORK/$root")")
  [ "$ref" = - ] || vars+=("GODSPEED_STAGE_REF=$ref")
  [ "$img" = - ] || vars+=("GODSPEED_IMAGE=$img")
  [ "$raw" = - ] || vars+=("GODSPEED_RAW=$raw")
  env "${vars[@]}" bash -c "source '$ROOT/docker/server/install.sh'
    stage_setup
    read_stage '$WORK/stage-work'
    [ ! -f \"\$DIR/.env\" ] || TRY=\"\$(sed -n 's/^GODSPEED_IMAGE=//p' \"\$DIR/.env\" | tail -1)\"
    decide_image
    decide_publish
    write_env localhost $CODE"
}
env_line() { grep -qx "$1" "$WORK/run/.env"; }
# "refused WHAT PATTERN remote [ref [GODSPEED_RAW]]": the run stops, says that in one plain
# sentence, and leaves the install's settings unwritten.
refused() {
  local what="$1" pat="$2" out rc
  out="$(run_stage "$3" "${4:--}" - - "${5:--}" 2>&1)"; rc=$?
  if [ "$rc" -ne 0 ] && printf '%s' "$out" | grep -qE -- "$pat" \
     && [ "$(printf '%s\n' "$out" | grep -c .)" = 1 ] && [ ! -e "$WORK/run/.env" ]; then pass "$what"
  else fail "$what"; printf '      got (exit %s): %s\n' "$rc" "$out" | head -5; fi
}

# The same rule, and the same name for it, as the Mac and Linux line's install-godspeed.sh: the
# names git itself would take for a branch or a tag, and nothing a shell or a web address would
# read as something of its own.
check "a plain branch or tag name is the stage ref, anything else is refused" lib '
  ref_is_a_name beta && ref_is_a_name candidate/2.0.0-beta.7 && ref_is_a_name v2.0.0_rc-1 &&
  ref_is_a_name release-2.0 &&
  ! ref_is_a_name ../../etc/passwd && ! ref_is_a_name https://evil.example/x && ! ref_is_a_name -x &&
  ! ref_is_a_name "a b" && ! ref_is_a_name "x?y" && ! ref_is_a_name "a;rm -rf /" && ! ref_is_a_name beta/ &&
  ! ref_is_a_name a//b && ! ref_is_a_name beta.lock && ! ref_is_a_name a/b.lock && ! ref_is_a_name "" &&
  ! ref_is_a_name /x && ! ref_is_a_name a/.b && ! ref_is_a_name .hidden && ! ref_is_a_name x.'
expect_out "and the refusal says in one sentence what a stage ref looks like" \
  '^GODSPEED_STAGE_REF should be the name of a branch or a tag, like beta or candidate/2\.0\.0-beta\.7, and it is \.\./x\. Nothing was changed\.$' \
  lib 'GODSPEED_STAGE_REF=../x; stage_setup'
check "beta is the stage by default, and GODSPEED_STAGE_REF picks another" bash -c "
  { out=\$(GODSPEED_INSTALL_LIB=1 GODSPEED_STAGE_RAW=https://example.test/kit bash -c \"source '$ROOT/docker/server/install.sh'; stage_setup; printf '%s %s' \\\"\\\$GODSPEED_RAW\\\" \\\"\\\$GODSPEED_SELF_URL\\\"\")
    [ \"\$out\" = 'https://example.test/kit/beta https://example.test/kit/beta/docker/server/install.sh' ]; } &&
  [ \"\$(GODSPEED_INSTALL_LIB=1 GODSPEED_STAGE_RAW=https://example.test/kit GODSPEED_STAGE_REF=$CANDIDATE_REF bash -c \"source '$ROOT/docker/server/install.sh'; stage_setup; printf '%s' \\\"\\\$GODSPEED_RAW\\\"\")\" = https://example.test/kit/$CANDIDATE_REF ]"

run_stage clean - - - >/dev/null 2>&1
check "the image in .env is the stage file's" bash -c "
  $(declare -f env_line)
  WORK='$WORK'
  env_line 'GODSPEED_SERVER_IMAGE=$STAGE_IMG' && env_line 'GODSPEED_HOST=localhost' &&
  env_line 'GODSPEED_SETUP_CODE=$CODE' && ! grep -q '^GODSPEED_IMAGE=' '$WORK/run/.env'"
run_stage clean "$CANDIDATE_REF" - - >/dev/null 2>&1
check "and the stage file of the ref asked for decides it" bash -c "
  $(declare -f env_line)
  WORK='$WORK'
  env_line 'GODSPEED_SERVER_IMAGE=$OTHER_IMG'"
check "the downloaded compose file is left exactly as it is" bash -c "
  ! grep -q 'pin_image' docker/server/install.sh &&
  ! grep -qE 'sed -i' docker/server/install.sh docker/server/install-browser.sh &&
  [ \"\$(grep -c '^    image: ghcr' docker/hostinger/compose.yaml docker/server/browser-compose-traefik.yaml | grep -c ':0$')\" = 2 ] &&
  grep -qF 'image: \${GODSPEED_SERVER_IMAGE:-$STAGE_IMG}' docker/hostinger/compose.yaml &&
  grep -qF 'image: \${GODSPEED_SERVER_IMAGE:-$STAGE_IMG}' docker/server/browser-compose-traefik.yaml"

run_stage clean - "$TRY_IMG" - >/dev/null 2>&1
kept="$(cat "$WORK/run/.env" 2>/dev/null)"
check "GODSPEED_IMAGE still wins and is kept for later runs" bash -c "
  $(declare -f env_line)
  WORK='$WORK'
  env_line 'GODSPEED_SERVER_IMAGE=$TRY_IMG' && env_line 'GODSPEED_IMAGE=$TRY_IMG'"
run_stage clean - - "$kept" >/dev/null 2>&1
check "and a later run without it stays on that version" bash -c "
  $(declare -f env_line)
  WORK='$WORK'
  env_line 'GODSPEED_SERVER_IMAGE=$TRY_IMG' && env_line 'GODSPEED_IMAGE=$TRY_IMG'"
run_stage clean - release "$kept" >/dev/null 2>&1
check "GODSPEED_IMAGE=release goes back to the stage's image" bash -c "
  $(declare -f env_line)
  WORK='$WORK'
  env_line 'GODSPEED_SERVER_IMAGE=$STAGE_IMG' && ! grep -q '^GODSPEED_IMAGE=' '$WORK/run/.env'"
expect_out "a GODSPEED_IMAGE that names something else stops the run in one sentence" \
  'GODSPEED_IMAGE should name one version of Godspeed Mission Control' \
  run_stage clean - docker.io/evil/image:latest -

# The one address the web page is published on (GODSPEED_PUBLISH_ADDRESS, #1515): none by default,
# written to .env when asked, kept by a later run and by godspeed-update (which runs the installer
# with GODSPEED_IMAGE=release and nothing else of the kind), and gone again with "all".
run_stage clean - - - >/dev/null 2>&1
check "without GODSPEED_PUBLISH_ADDRESS, .env names no address: every address, as before" \
  bash -c "! grep -q '^GODSPEED_PUBLISH_ADDRESS' '$WORK/run/.env'"
GODSPEED_PUBLISH_ADDRESS=127.0.0.1 run_stage clean - - - >/dev/null 2>&1
kept="$(cat "$WORK/run/.env" 2>/dev/null)"
check "GODSPEED_PUBLISH_ADDRESS=127.0.0.1 is written to .env, and for compose.yaml the address with a colon" \
  bash -c "grep -qx 'GODSPEED_PUBLISH_ADDRESS=127.0.0.1' '$WORK/run/.env' && grep -qx 'GODSPEED_PUBLISH_PREFIX=127.0.0.1:' '$WORK/run/.env'"
run_stage clean - - "$kept" >/dev/null 2>&1
check "and a later run without it stays on that address" env_line 'GODSPEED_PUBLISH_ADDRESS=127.0.0.1'
run_stage clean - release "$kept" >/dev/null 2>&1
check "and so does godspeed-update's run of the installer" env_line 'GODSPEED_PUBLISH_ADDRESS=127.0.0.1'
check "godspeed-update passes no address of its own, so the kept one stands" bash -c "! grep -q 'GODSPEED_PUBLISH_ADDRESS' docker/server/update.sh"
GODSPEED_PUBLISH_ADDRESS=all run_stage clean - - "$kept" >/dev/null 2>&1
check "GODSPEED_PUBLISH_ADDRESS=all goes back to every address" bash -c "[ -s '$WORK/run/.env' ] && ! grep -q '^GODSPEED_PUBLISH_' '$WORK/run/.env'"
GODSPEED_PUBLISH_ADDRESS=0.0.0.0 run_stage clean - - "$kept" >/dev/null 2>&1
check "and so does 0.0.0.0, every address by another name" bash -c "[ -s '$WORK/run/.env' ] && ! grep -q '^GODSPEED_PUBLISH_' '$WORK/run/.env'"
expect_out "an address that is not one stops the run in one sentence, nothing changed" \
  '^GODSPEED_PUBLISH_ADDRESS should be one IPv4 address of this server, like 127\.0\.0\.1, or all\. Nothing was changed\.$' \
  lib 'GODSPEED_PUBLISH_ADDRESS="127.0.0.1:443"; decide_publish'
expect_out "compose reads the address from .env only, never from the environment the line was started in" '^none 127\.0\.0\.1$' \
  lib 'export GODSPEED_PUBLISH_ADDRESS=127.0.0.1 GODSPEED_PUBLISH_PREFIX=10.0.0.5:; decide_publish; printf "%s %s" "${GODSPEED_PUBLISH_ADDRESS:-}${GODSPEED_PUBLISH_PREFIX:-none}" "$PUBLISH"'
check "sudo is handed the setting with the others" grep -qE 'for v in .*GODSPEED_PUBLISH_ADDRESS' docker/server/install.sh
expect_out "the HTTPS wait asks the one address the page is published on" '^localhost:443:127\.0\.0\.9$' \
  lib 'PUBLISH=127.0.0.9; curl() { while [ "$#" -gt 0 ]; do [ "$1" = --resolve ] && printf "%s\n" "$2"; shift; done; }; https_ready localhost'
expect_out "and 127.0.0.1 when it is published on every address, as before" '^localhost:443:127\.0\.0\.1$' \
  lib 'curl() { while [ "$#" -gt 0 ]; do [ "$1" = --resolve ] && printf "%s\n" "$2"; shift; done; }; https_ready localhost'
check "compose.yaml publishes 80 and 443 behind the prefix .env names, none being \"80:80\" and \"443:443\"" \
  bash -c "grep -qxF '      - \"\${GODSPEED_PUBLISH_PREFIX:-}80:80\"' docker/hostinger/compose.yaml && grep -qxF '      - \"\${GODSPEED_PUBLISH_PREFIX:-}443:443\"' docker/hostinger/compose.yaml"

refused "a version on the stage's own withdrawn list is refused, nothing changed" \
  "^Godspeed Mission Control $STAGE_VER was taken back and cannot be installed\. .*nothing was changed\.$" own-withdrawn
refused "a version on the public stage's withdrawn list is refused, nothing changed" \
  "^Godspeed Mission Control $CANDIDATE_VER was taken back and cannot be installed\. .*nothing was changed\.$" public-withdrawn "$CANDIDATE_REF"
# A link to one immutable commit - the shape the browser installer is handed, GODSPEED_RAW given by
# hand - is held to the public stage's withdrawn list too, so a link saved before a version was
# taken back installs nothing afterwards. The public stage is read from the base address, never
# from the link's own commit, which could not know of a later withdrawal.
refused "a version the public stage took back after a link was made is refused, nothing changed" \
  "^Godspeed Mission Control $CANDIDATE_VER was taken back and cannot be installed\. .*nothing was changed\.$" \
  commit-withdrawn - "$(file_url "$WORK/commit-withdrawn/$COMMIT")"
run_stage clean - - - "$(file_url "$WORK/clean/$COMMIT")" >/dev/null 2>&1
check "and a link to a commit the public stage did not take back installs that commit's image" bash -c "
  $(declare -f env_line)
  WORK='$WORK'
  env_line 'GODSPEED_SERVER_IMAGE=$OTHER_IMG'"

refused "a malformed stage file is refused, nothing changed" \
  '^Which version to install could not be read: .* Nothing was changed\.$' malformed
refused "a missing stage file is refused, nothing changed" \
  '^Could not read which version to install from file.*stage\.json\. .*nothing was changed\.$' no-stage

# The two compose files the installers download, rendered by Docker itself with the settings the
# installer wrote: the godspeed service runs the stage's image, Caddy stays as pinned. Needs Docker
# (not every machine has it); the e2e part below renders them on a server that does.
if docker compose version >/dev/null 2>&1; then
  run_stage clean - - - >/dev/null 2>&1
  for f in docker/hostinger/compose.yaml docker/server/browser-compose-traefik.yaml; do
    rendered="$(docker compose -f "$f" --env-file "$WORK/run/.env" config 2>&1)"
    check "docker compose config of $f names the stage's image for godspeed, Caddy as pinned" \
      bash -c "printf '%s\n' \"\$1\" | grep -qF 'image: $STAGE_IMG' && printf '%s\n' \"\$1\" | grep -qE 'image: caddy:[0-9.]+-alpine@sha256:[0-9a-f]{64}' && ! printf '%s\n' \"\$1\" | grep -q 'GODSPEED_SERVER_IMAGE'" _ "$rendered"
  done
  # The web ports as Docker reads them (#1515): without an address exactly what "80:80" and
  # "443:443" gave before, every address; with GODSPEED_PUBLISH_ADDRESS in .env, both on that one.
  https_ports() { # <compose file> <.env>: the https service's ports, one "address port:target/protocol" a line, or Docker's own error
    local json
    json="$(docker compose -f "$1" --env-file "$2" config --format json 2>&1)" || { printf 'docker compose config: %s\n' "$json"; return 1; }
    printf '%s' "$json" | python3 -c '
import json, sys
for p in sorted(json.load(sys.stdin)["services"]["https"]["ports"], key=lambda p: p["target"]):
    print("%s %s:%s/%s" % (p.get("host_ip") or "every-address", p["published"], p["target"], p.get("protocol") or "tcp"))'
  }
  sed 's#\${GODSPEED_PUBLISH_PREFIX:-}##' docker/hostinger/compose.yaml > "$WORK/compose-before.yaml"
  check "the ports as they were before are the reference: 80:80 and 443:443" \
    bash -c "grep -qxF '      - \"80:80\"' '$WORK/compose-before.yaml' && grep -qxF '      - \"443:443\"' '$WORK/compose-before.yaml'"
  run_stage clean - - - >/dev/null 2>&1
  before="$(https_ports "$WORK/compose-before.yaml" "$WORK/run/.env")"
  every="$(https_ports docker/hostinger/compose.yaml "$WORK/run/.env")"
  ports_are() { # <what> <got> <wanted>: PASS, or FAIL with what Docker said
    if [ "$2" = "$3" ]; then pass "$1"; else fail "$1"; printf '%s\n' "$2" | head -5 | sed 's/^/      got: /'; fi
  }
  ports_are "the ports as they were before render as every address" "$before" "$(printf 'every-address 80:80/tcp\nevery-address 443:443/tcp')"
  ports_are "without an address Docker publishes both ports exactly as 80:80 and 443:443 did" "$every" "$before"
  GODSPEED_PUBLISH_ADDRESS=127.0.0.1 run_stage clean - - - >/dev/null 2>&1
  ports_are "with GODSPEED_PUBLISH_ADDRESS=127.0.0.1 in .env, both on 127.0.0.1 only" \
    "$(https_ports docker/hostinger/compose.yaml "$WORK/run/.env")" "$(printf '127.0.0.1 80:80/tcp\n127.0.0.1 443:443/tcp')"
else
  echo "SKIP  docker compose config of the two compose files (no Docker here)"
fi

# --- godspeed-update on the server (docker/server/update.sh, #456) --------------------------
# A release stood in on this machine (GitHub's Latest, its SHA256SUMS and its source archive, whose
# docker/server/install.sh is a stand-in that writes down how it was run) and stage folders of our
# own. Everything is decided on the server, from the release and its stage file alone.
check "the update command parses" bash -n docker/server/update.sh
ulib() { GODSPEED_UPDATE_LIB=1 bash -c "source '$ROOT/docker/server/update.sh'; $1"; }
check "versions are compared the way semantic versioning orders them" ulib '
  version_newer 2.0.0-beta.10 2.0.0-beta.9 && version_newer 2.0.0 2.0.0-rc.1 && version_newer 2.0.0-rc.1 2.0.0-beta.30 &&
  version_newer 2.0.0-beta.20.commit.abc1234 2.0.0-beta.20 && version_newer 2.1.0 2.0.9 &&
  ! version_newer 2.0.0-beta.20 2.0.0-beta.20 && ! version_newer 2.0.0-beta.9 2.0.0-beta.10 && ! version_newer 2.0.0-rc.1 2.0.0 && ! version_newer nonsense 2.0.0'
make_stage update-release "$CANDIDATE_REF" "d['version']='$CANDIDATE_VER'; d['serverEditions']['server']['image']='$OTHER_IMG'" >/dev/null 2>&1
make_stage update-release beta >/dev/null 2>&1
make_stage update-withdrawn "$CANDIDATE_REF" "d['version']='$CANDIDATE_VER'; d['serverEditions']['server']['image']='$OTHER_IMG'" >/dev/null 2>&1
make_stage update-withdrawn beta "d['withdrawn']=['$CANDIDATE_VER']" >/dev/null 2>&1
RELEASE="$WORK/release"
mkdir -p "$RELEASE/releases" "$RELEASE/download/$CANDIDATE_REF" "$WORK/archive/godspeed-mission-control/docker/server"
printf '{"tag_name": "%s", "draft": false, "prerelease": false}\n' "$CANDIDATE_REF" > "$RELEASE/releases/latest"
printf '#!/bin/bash\nprintf "%%s %%s %%s\\n" "$GODSPEED_STAGE_REF" "$GODSPEED_IMAGE" "$GODSPEED_DIR" > "%s"\n' "$WORK/installer-ran" > "$WORK/archive/godspeed-mission-control/docker/server/install.sh"
tar -czf "$RELEASE/download/$CANDIDATE_REF/Godspeed-v2-integrated-source.tar.gz" -C "$WORK/archive" godspeed-mission-control
sums() { printf '%s  Godspeed-v2-integrated-source.tar.gz\n' "${1:-$(sha256sum "$RELEASE/download/$CANDIDATE_REF/Godspeed-v2-integrated-source.tar.gz" | cut -d' ' -f1)}" > "$RELEASE/download/$CANDIDATE_REF/SHA256SUMS"; }
python3 -u -m http.server --bind 127.0.0.1 0 --directory "$RELEASE" > "$WORK/release.log" 2>&1 &
RELEASE_PID=$!
trap 'kill "$RELEASE_PID" 2>/dev/null; rm -rf "$WORK"' EXIT
for _ in $(seq 1 50); do RELEASE_PORT="$(sed -n 's/.* port \([0-9]*\) .*/\1/p' "$WORK/release.log" | head -1)"; [ -n "$RELEASE_PORT" ] && break; sleep 0.1; done
# One run of the command as the administrator, on a server whose .env names the image $1. A stand-in
# for docker answers which container runs and which image it uses: UPDATE_RUNNING, else $1.
mkdir -p "$WORK/ubin"
printf '#!/bin/bash\ncase "$1" in\n  ps) echo fakecontainer ;;\n  inspect) printf "%%s\n" "$FAKE_RUNNING" ;;\nesac\n' > "$WORK/ubin/docker"; chmod 755 "$WORK/ubin/docker"
update_run() { # <image in .env> <stage folder> [--check]
  rm -f "$WORK/installer-ran"; mkdir -p "$WORK/udir"
  export FAKE_RUNNING="${UPDATE_RUNNING-$1}" PATH="$WORK/ubin:$PATH"
  printf 'GODSPEED_HOST=localhost\nGODSPEED_SETUP_CODE=%s\nGODSPEED_SERVER_IMAGE=%s\n' "$CODE" "$1" > "$WORK/udir/.env"
  GODSPEED_UPDATE_LIB=1 GODSPEED_DIR="$WORK/udir" GODSPEED_SCENARIO_RELEASES_URL="http://127.0.0.1:$RELEASE_PORT" GODSPEED_STAGE_RAW="$(file_url "$WORK/$2")" \
    bash -c "source '$ROOT/docker/server/update.sh'; id() { echo 0; }; main ${3:-}" 2>&1
}
sums
out="$(update_run "$OTHER_IMG" update-release)"
check "a server that runs the newest release's image hears so, and nothing runs" bash -c 'grep -qx "You have the newest version, $2. Nothing was changed." <<<"$1" && [ ! -e "$3" ]' _ "$out" "$CANDIDATE_VER" "$WORK/installer-ran"
out="$(update_run "$STAGE_IMG" update-release --check)"
check "--check names the newest stable version and its notes, and changes nothing" bash -c 'grep -qx "Newest stable: $2" <<<"$1" && grep -qx "What changed: https://github.com/MichaelZelbel/godspeed-mission-control/releases/tag/candidate/$2" <<<"$1" && grep -qx "A newer version is ready. To install it, run: sudo godspeed-update" <<<"$1" && [ ! -e "$3" ]' _ "$out" "$CANDIDATE_VER" "$WORK/installer-ran"
# #1413: an install that stopped after writing the new image into .env (its download failed) must not make
# the server believe it has the newest version: the container that runs decides, not the .env line.
out="$(UPDATE_RUNNING="$STAGE_IMG" update_run "$OTHER_IMG" update-release --check)"
check "a server whose .env names the newest image but whose container runs an older one is offered the update" bash -c 'grep -qx "A newer version is ready. To install it, run: sudo godspeed-update" <<<"$1" && ! grep -q "newest version\." <<<"$1"' _ "$out"
out="$(UPDATE_RUNNING="$STAGE_IMG" update_run "$OTHER_IMG" update-release)"
check "and a plain update on it runs the installer" bash -c 'grep -qF "matched the checksum its release publishes" <<<"$1" && [ -e "$2" ]' _ "$out" "$WORK/installer-ran"
sums "$(printf '0%.0s' $(seq 1 64))"
out="$(update_run "$STAGE_IMG" update-release)"
check "a download whose checksum is not the published one is refused before any installer runs" bash -c 'grep -qF "does not match the checksum its release publishes, so nothing was installed. The version you have keeps running." <<<"$1" && [ ! -e "$2" ]' _ "$out" "$WORK/installer-ran"
sums
out="$(update_run "$STAGE_IMG" update-withdrawn)"
check "a version taken back is refused" bash -c 'grep -qF "$2 was taken back, so nothing was changed." <<<"$1" && [ ! -e "$3" ]' _ "$out" "$CANDIDATE_VER" "$WORK/installer-ran"
out="$(update_run "$STAGE_IMG" update-release)"
check "a newer release runs the install.sh out of its checked archive, at its tag and on the stage's image" bash -c 'grep -qF "matched the checksum its release publishes" <<<"$1" && [ "$(cat "$2")" = "$3 release $4" ]' _ "$out" "$WORK/installer-ran" "$CANDIDATE_REF" "$WORK/udir"
check "the update command is installed, and another installation's is kept" lib "GODSPEED_RAW=$ROOT_URL; GODSPEED_MODEL_COMMAND_DIR=$WORK/update-bin; install_update_command && test -s \"\$DIR/.godspeed/update.sh\" && bash -n \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-update\" && grep -qxF \"install=\$(printf %q \"\$DIR\")\" \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-update\" && printf 'keep another installation\n' > \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-update\" && install_update_command && grep -qx 'keep another installation' \"\$GODSPEED_MODEL_COMMAND_DIR/godspeed-update\""
check "a new version that does not start puts the one before back, with its compose file" lib "mkdir -p \"\$DIR\" && echo before > \"\$DIR/compose.yaml.before\" && echo after > \"\$DIR/compose.yaml\" && compose() { :; } && wait_healthy() { :; } && IMAGE=$OTHER_IMG TRY= PREVIOUS_IMAGE=$STAGE_IMG PREVIOUS_TRY= && put_back_previous localhost $CODE && grep -qx 'GODSPEED_SERVER_IMAGE=$STAGE_IMG' \"\$DIR/.env\" && grep -qx before \"\$DIR/compose.yaml\""
check "and a first install, or a run on the same image, has nothing to put back" lib "mkdir -p \"\$DIR\" && echo before > \"\$DIR/compose.yaml.before\" && IMAGE=$STAGE_IMG && ! PREVIOUS_IMAGE= put_back_previous localhost $CODE && PREVIOUS_IMAGE=$STAGE_IMG && ! put_back_previous localhost $CODE"

# #1413: the new image is pulled before .env or compose.yaml change, and any stop after they changed puts
# both back exactly. change_settings is the installer's own step, run with stand-ins for docker and compose.
# "chg_case <pull> <compose pull> <earlier files: yes|no> [pre-step]": prints what is left in the folder.
chg_case() {
  local d="$WORK/chg" pull="$1" cpull="$2" had="$3"
  rm -rf "$d"; mkdir -p "$d"
  if [ "$had" = yes ]; then
    printf 'GODSPEED_HOST=old.example.com\nGODSPEED_SETUP_CODE=%s\nGODSPEED_SERVER_IMAGE=%s\nGODSPEED_OWN_KEY=keep-me\n' "$CODE" "$STAGE_IMG" > "$d/.env"
    printf 'name: godspeed-mission-control\n# the old compose file\n' > "$d/compose.yaml"
    cp -p "$d/.env" "$WORK/chg.env"; cp -p "$d/compose.yaml" "$WORK/chg.compose"
  fi
  printf 'name: godspeed-mission-control\n# the new compose file\n' > "$d/compose.yaml.new"
  GODSPEED_INSTALL_LIB=1 GODSPEED_DIR="$d" bash -c "source '$ROOT/docker/server/install.sh'
    docker() { [ \"\$1\" != pull ] || { echo pulling \"\$@\" >> '$WORK/chg.calls'; [ '$pull' = ok ]; }; }
    compose() { echo \"compose \$*\" >> '$WORK/chg.calls'; [ \"\$1\" != pull ] || [ '$cpull' = ok ]; }
    IMAGE='$OTHER_IMG' TRY=
    ${4:-}
    change_settings old-host $CODE $([ "$had" = yes ] && echo no || echo yes)
    ${5:-}
    echo CHANGED=\$CHANGED" 2>&1
}
rm -f "$WORK/chg.calls"
out="$(chg_case fail ok yes)"
check "a download that fails changes nothing: .env and compose.yaml are as they were, nothing kept, and it says so" bash -c 'grep -q "The download did not finish\..*Nothing was changed\." <<<"$1" && cmp -s "$2/.env" "$3" && cmp -s "$2/compose.yaml" "$4" && [ ! -e "$2/compose.yaml.before" ] && [ ! -e "$2/.env.before" ] && [ ! -e "$2/compose.yaml.new" ]' _ "$out" "$WORK/chg" "$WORK/chg.env" "$WORK/chg.compose"
check "and the image it pulled first is the one the stage names" grep -qx "pulling pull -q $OTHER_IMG" "$WORK/chg.calls"
out="$(chg_case ok fail yes)"
check "a stop after the files were replaced puts both back exactly, and no compose.yaml.before is left" bash -c 'grep -q "The download did not finish" <<<"$1" && cmp -s "$2/.env" "$3" && cmp -s "$2/compose.yaml" "$4" && grep -qx "GODSPEED_OWN_KEY=keep-me" "$2/.env" && [ ! -e "$2/compose.yaml.before" ] && [ ! -e "$2/.env.before" ]' _ "$out" "$WORK/chg" "$WORK/chg.env" "$WORK/chg.compose"
out="$(chg_case ok ok yes 'write_env() { return 1; }')"
check "settings that cannot be written are put back too" bash -c 'grep -q "Could not write the settings" <<<"$1" && cmp -s "$2/.env" "$3" && cmp -s "$2/compose.yaml" "$4" && [ ! -e "$2/compose.yaml.before" ]' _ "$out" "$WORK/chg" "$WORK/chg.env" "$WORK/chg.compose"
out="$(chg_case ok fail no)"
check "on a first install a stop leaves no settings and no compose file behind" bash -c '[ ! -e "$2/.env" ] && [ ! -e "$2/compose.yaml" ] && [ ! -e "$2/compose.yaml.before" ]' _ "$out" "$WORK/chg"
out="$(chg_case ok ok yes)"
check "when everything works the new files are in place and the old ones kept until the new version runs" bash -c 'grep -qx "CHANGED=yes" <<<"$1" && grep -qx "GODSPEED_SERVER_IMAGE=$3" "$2/.env" && grep -q "the new compose file" "$2/compose.yaml" && grep -q "the old compose file" "$2/compose.yaml.before" && grep -qx "GODSPEED_SERVER_IMAGE=$4" "$2/.env.before"' _ "$out" "$WORK/chg" "$OTHER_IMG" "$STAGE_IMG"
# A stop after compose up -d (Ctrl-C or a dropped connection during the health wait): files and container
# stay together. An update goes back to the old version by renaming the kept files back and starting it again.
rm -f "$WORK/chg.calls"
out="$(chg_case ok ok yes "PREVIOUS_IMAGE='$STAGE_IMG'" 'UP=yes; stop interrupted')"
check "a stop during the health wait of an update puts .env and compose.yaml back and leaves nothing kept" bash -c 'cmp -s "$1/.env" "$2" && cmp -s "$1/compose.yaml" "$3" && grep -qx "GODSPEED_OWN_KEY=keep-me" "$1/.env" && [ ! -e "$1/.env.before" ] && [ ! -e "$1/compose.yaml.before" ]' _ "$WORK/chg" "$WORK/chg.env" "$WORK/chg.compose"
check "and starts the old version again with a second compose up" bash -c '[ "$(grep -c "^compose up -d" "$1")" = 1 ]' _ "$WORK/chg.calls"
rm -f "$WORK/chg.calls"
out="$(chg_case ok ok no "PREVIOUS_IMAGE=" 'UP=yes; stop interrupted')"
check "a stop during the health wait of a first install keeps the new files and leaves no kept copies" bash -c 'grep -qx "GODSPEED_SERVER_IMAGE=$3" "$1/.env" && grep -q "the new compose file" "$1/compose.yaml" && [ ! -e "$1/.env.before" ] && [ ! -e "$1/compose.yaml.before" ] && ! grep -q "^compose up" "$2"' _ "$WORK/chg" "$WORK/chg.calls" "$OTHER_IMG"
check "and once it runs they are removed" lib "DIR=$WORK/chg; CHANGED=yes; settings_done && [ \"\$CHANGED\" = no ] && [ ! -e $WORK/chg/compose.yaml.before ] && [ ! -e $WORK/chg/.env.before ]"

# #1413: the older Docker line (docker/install.sh) reads the public stage like the line above: the stage's
# commit gives compose.yaml, the stage's image is pinned by its digest in .env, a version taken back is
# refused, and its Docker install log is no longer a fixed path in /tmp.
STAGE_COMMIT="$(sh stage/stage.sh stage.json get productCommit)"
BASE_DIGEST="$(sed -n 's#^FROM ghcr.io/michaelzelbel/godspeed-mission-control@##p' docker/full-candidate/Dockerfile | head -1)"
mkdir -p "$WORK/clean/$STAGE_COMMIT/docker/full-candidate" "$WORK/clean/main/docker"
cp docker/full-candidate/Dockerfile "$WORK/clean/$STAGE_COMMIT/docker/full-candidate/Dockerfile"
for v in none two; do
  make_stage "dk-$v" beta >/dev/null 2>&1; mkdir -p "$WORK/dk-$v/$STAGE_COMMIT/docker/full-candidate"
done
grep -v '^FROM ghcr.io/michaelzelbel/godspeed-mission-control@' docker/full-candidate/Dockerfile > "$WORK/dk-none/$STAGE_COMMIT/docker/full-candidate/Dockerfile"
{ cat docker/full-candidate/Dockerfile; echo "FROM ghcr.io/michaelzelbel/godspeed-mission-control@sha256:$(printf 'a%.0s' $(seq 1 64))"; } > "$WORK/dk-two/$STAGE_COMMIT/docker/full-candidate/Dockerfile"
{ cat docker/compose.yaml; echo '# from the stage commit'; } > "$WORK/clean/$STAGE_COMMIT/docker/compose.yaml"
{ cat docker/compose.yaml; echo '# from the main branch'; } > "$WORK/clean/main/docker/compose.yaml"
dlib() { # <stage remote folder> <shell commands>; the Docker line's functions, its own folder
  rm -rf "$WORK/dkr"; mkdir -p "$WORK/dkr"
  GODSPEED_INSTALL_LIB=1 GODSPEED_DIR="$WORK/dkr" GODSPEED_STAGE_RAW="$(file_url "$WORK/$1")" bash -c "source '$ROOT/docker/install.sh'; $2" 2>&1
}
check "the Docker install line parses" bash -n docker/install.sh
printf 'GODSPEED_TELEGRAM_TOKEN=my-token\nGODSPEED_SERVER_IMAGE=ghcr.io/michaelzelbel/godspeed-mission-control:latest\nGODSPEED_PUBLIC_HOST=bot.example.com\n' > "$WORK/dkr.env"
out="$(dlib clean 'cp '"$WORK"'/dkr.env "$DIR/.env"; read_stage && read_base_image && put_files_in_place && echo "VERSION=$STAGE_VERSION"')"
check "the Docker line downloads compose.yaml from the stage's commit, not from main" bash -c 'grep -qx "# from the stage commit" "$1/compose.yaml" && ! grep -q "from the main branch" "$1/compose.yaml"' _ "$WORK/dkr"
check "and pins the Dockerfile's base image by its digest in .env under its own name, once, never the stage's server image" bash -c '[ "$(grep -c "^GODSPEED_DOCKER_IMAGE=" "$1/.env")" = 1 ] && grep -qx "GODSPEED_DOCKER_IMAGE=ghcr.io/michaelzelbel/godspeed-mission-control@$2" "$1/.env" && ! grep -qF "$3" "$1/.env" && [[ "$2" == sha256:* ]]' _ "$WORK/dkr" "$BASE_DIGEST" "$STAGE_IMG"
check "and leaves the server line's own setting alone" bash -c 'grep -qx "GODSPEED_SERVER_IMAGE=ghcr.io/michaelzelbel/godspeed-mission-control:latest" "$1/.env"' _ "$WORK/dkr"
check "and keeps the owner's other settings" bash -c 'grep -qx "GODSPEED_TELEGRAM_TOKEN=my-token" "$1/.env" && grep -qx "GODSPEED_PUBLIC_HOST=bot.example.com" "$1/.env"' _ "$WORK/dkr"
check "and says which version it installs" grep -qx "VERSION=$STAGE_VER" <<<"$out"
for v in none two; do
  out="$(dlib "dk-$v" 'read_stage; read_base_image; echo notreached')"
  check "a Dockerfile with $v matching base-image lines stops the line, nothing changed" bash -c 'grep -q "should name exactly one image to run, and it names" <<<"$1" && grep -q "Nothing was changed\." <<<"$1" && ! grep -q notreached <<<"$1" && [ -z "$(ls -A "$2")" ]' _ "$out" "$WORK/dkr"
done
out="$(dlib own-withdrawn 'read_stage; echo notreached' )"
check "a version that was taken back is refused, with nothing written" bash -c 'grep -q "was taken back and cannot be installed\..*nothing was changed\." <<<"$1" && ! grep -q notreached <<<"$1" && [ -z "$(ls -A "$2")" ]' _ "$out" "$WORK/dkr"
out="$(dlib no-stage 'read_stage; echo notreached')"
check "a stage file that cannot be read stops the line, nothing changed" bash -c 'grep -q "Could not read which version to install from .*nothing was changed\." <<<"$1" && ! grep -q notreached <<<"$1"' _ "$out"
out="$(GODSPEED_STAGE_REF='bad ref' dlib clean 'read_stage; echo notreached')"
check "a stage name that is not a branch or tag is refused" bash -c 'grep -q "GODSPEED_STAGE_REF should be the name of a branch or a tag" <<<"$1" && ! grep -q notreached <<<"$1"' _ "$out"
check "the compose file runs the image .env names, and still works with no .env" bash -c 'grep -qF "image: \${GODSPEED_DOCKER_IMAGE:-ghcr.io/michaelzelbel/godspeed-mission-control:\${GODSPEED_VERSION:-first-edition}}" docker/compose.yaml'
check "the Docker install log is no longer the fixed file in /tmp" bash -c '! grep -q "/tmp/godspeed-docker-install" docker/install.sh && grep -q "mktemp" docker/install.sh'

printf 'ID=ubuntu\nPRETTY_NAME="Ubuntu 24.04.5 LTS"\n' > "$WORK/ubuntu"
printf 'ID=linuxmint\nID_LIKE="ubuntu debian"\n' > "$WORK/mint"
printf 'ID=fedora\nPRETTY_NAME="Fedora Linux 42"\n' > "$WORK/fedora"
check "Ubuntu, Debian and their family get Docker installed" lib "os_supported $WORK/ubuntu && os_supported $WORK/mint"
check "another system is said by name" lib "! os_supported $WORK/fedora && [ \"\$(os_name $WORK/fedora)\" = 'Fedora Linux 42' ]"

# A new server busy installing its own updates (16 October 2026). Apt's lock files, held the way
# apt holds them (an fcntl lock, which flock cannot see), make the installer wait; a wait that
# runs out says so in one plain sentence. Needs Linux and perl, which every Debian and Ubuntu has.
hold_lock() {   # hold_lock FILE SECONDS, in the background; $locker is the program holding it
  rm -f "$1.ready"
  perl -MFcntl -e 'open(my $f, ">>", $ARGV[0]) or die "open: $!"; my $l = pack("ssx4qqix4", F_WRLCK, 0, 0, 0, 0);
    fcntl($f, F_SETLKW, $l) or die "lock: $!"; open(my $r, ">", "$ARGV[0].ready") and close $r; sleep $ARGV[1];' "$1" "$2" &
  locker=$!
  for _ in $(seq 1 50); do [ -e "$1.ready" ] && return 0; sleep 0.1; done
  return 1
}
if [ "$(uname -s)" = Linux ] && command -v perl >/dev/null 2>&1; then
  lock="$WORK/lists-lock"; : > "$lock"
  check "apt counts as free when nobody holds its locks" lib "APT_LOCKS='$WORK/missing $lock'; ! apt_busy"
  check "and a free apt is not waited for, nothing said" test -z "$(lib "APT_LOCKS='$lock'; wait_for_apt" 2>&1)"
  hold_lock "$lock" 30
  check "apt counts as busy while another program holds one of its locks" lib "APT_LOCKS='$WORK/missing $lock'; apt_busy"
  kill "$locker" 2>/dev/null; wait "$locker" 2>/dev/null
  check "and as free again once that program lets go" lib "APT_LOCKS='$lock'; ! apt_busy"

  hold_lock "$lock" 3
  t0=$SECONDS
  out="$(lib "APT_LOCKS='$lock'; APT_WAIT=20; wait_for_apt; echo free now" 2>&1)"
  waited=$((SECONDS - t0))
  wait "$locker" 2>/dev/null
  check "a busy apt is waited for, said in one line" test "$(grep -cx -- '- This server is still installing its own updates\. Waiting for them to finish (up to 1 minute)\.' <<<"$out")" = 1
  check "and the wait ends when the updates finish (after $waited s)" bash -c '[ "$(tail -1 <<<"$1")" = "free now" ] && [ "$2" -ge 2 ] && [ "$2" -lt 15 ]' _ "$out" "$waited"

  hold_lock "$lock" 30
  expect_out "a wait that runs out stops with one plain sentence" \
    '^This server is still busy installing its own updates\. Run this line again in a few minutes; nothing was changed\.$' \
    lib "APT_LOCKS='$lock'; APT_WAIT=2; wait_for_apt"
  check "and exits 1, without a stack trace" bash -c 'out="$(GODSPEED_INSTALL_LIB=1 GODSPEED_DIR="$1" bash -c "source \"$2\"; APT_LOCKS=\"$3\"; APT_WAIT=1; wait_for_apt" 2>&1)"; [ $? -eq 1 ] && ! grep -qiE "trace|line [0-9]+:" <<<"$out"' _ "$WORK/dir" "$ROOT/docker/server/install.sh" "$lock"
  kill "$locker" 2>/dev/null; wait "$locker" 2>/dev/null
else
  echo "SKIP  waiting for a busy apt (needs Linux and perl)"
fi

# Docker's installer meeting a busy apt: apt told to wait for a lock (the setting APT_CONFIG adds),
# three tries, and when none works the reader sees apt's own words without opening the log.
# A stand-in for get.docker.com, so no Docker is installed here.
mkdir -p "$WORK/dir"
cat > "$WORK/get-docker-busy.sh" <<'EOF'
echo "+ sh -c 'apt-get -qq update >/dev/null'"
echo "APT_CONFIG adds: $(cat "$APT_CONFIG")"
echo "E: Could not get lock /var/lib/apt/lists/lock. It is held by process 10 (perl)"
echo "E: Unable to lock directory /var/lib/apt/lists/"
exit 100
EOF
cat > "$WORK/get-docker-once.sh" <<EOF
[ -e "$WORK/tried-once" ] && { echo "Docker installed"; exit 0; }
: > "$WORK/tried-once"
echo "E: Could not get lock /var/lib/apt/lists/lock. It is held by process 10 (perl)"
exit 100
EOF
docker_from() { lib "APT_LOCKS='$WORK/missing'; DOCKER_URL='$(file_url "$WORK")/$1'; DOCKER_PAUSE=0; install_docker"; }
printf '%s\n' '2026-10-15T08:00:00Z install started' 'E: an error from an earlier run' > "$WORK/dir/install.log"
out="$(docker_from get-docker-busy.sh 2>&1)"; rc=$?
check "a Docker install that never works stops" test "$rc" -ne 0
check "with the sentence the reader knows" grep -qx 'Docker could not be installed. This is what went wrong:' <<<"$out"
check "and apt's own error lines under it, indented, each once" bash -c 'grep -qx "    E: Could not get lock /var/lib/apt/lists/lock. It is held by process 10 (perl)" <<<"$1" && grep -qx "    E: Unable to lock directory /var/lib/apt/lists/" <<<"$1" && [ "$(grep -c "Could not get lock" <<<"$1")" = 1 ]' _ "$out"
check "but nothing from an earlier run" bash -c '! grep -q "earlier run" <<<"$1"' _ "$out"
check "then where the whole story is" grep -qx "The whole story is in $WORK/dir/install.log." <<<"$out"
check "it was tried three times" test "$(grep -c 'installing Docker, try [0-9] of 3' "$WORK/dir/install.log")" = 3
check "each time with apt told to wait up to five minutes for a lock" test "$(grep -c 'APT_CONFIG adds: DPkg::Lock::Timeout "300";' "$WORK/dir/install.log")" = 3
check "and the downloaded installer and that setting are gone afterwards" bash -c "[ ! -e '$WORK/dir/get-docker.sh' ] && [ ! -e '$WORK/dir/apt-wait.conf' ]"
check "a try that meets a held lock is tried again, and the next one installs Docker" docker_from get-docker-once.sh
check "and the log says on which try" grep -q 'Docker installed on try 2$' "$WORK/dir/install.log"
printf '%s\n' one two three four five six seven > "$WORK/dir/install.log"
expect_out "without apt error lines, the last five lines are shown" '^    three$' lib 'stop_showing_log "Docker is installed but does not start." 0'
check "and no more" bash -c "! GODSPEED_INSTALL_LIB=1 GODSPEED_DIR='$WORK/dir' bash -c \"source '$ROOT/docker/server/install.sh'; stop_showing_log x 0\" 2>&1 | grep -qx '    two'"

# A port something else holds: one plain sentence, and the other program is left alone.
port="$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
python3 -c "import socket,time;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('0.0.0.0',$port));s.listen();time.sleep(30)" &
holder=$!
sleep 1
expect_out "a busy port stops with one sentence naming it" "Another program on this server already uses port $port.*nothing was changed" lib "check_ports $port"
check "and the program holding it still runs" kill -0 "$holder"
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
check "a free port passes" lib "check_ports $port"

# Published on one address (#1515). On some of GitHub's machines GitHub's own outbound-proxy holds
# 127.0.0.2:443, and on Linux that keeps any program from taking 443 on all addresses, though not on
# 127.0.0.1. ss's own lines first, in every shape it prints an address in, so this part runs
# anywhere: a normal install counts every listener, as before; one published on 127.0.0.1 counts
# only those on 127.0.0.1 itself (also IPv4-mapped or with an interface) or on all addresses.
ss_says() { # <local address:port>...: a stand-in for ss, listing one listener on each
  local l out=''
  for l in "$@"; do out+="LISTEN 0 4096 $l 0.0.0.0:* users:((\"holder\",pid=7,fd=3))"$'\n'; done
  printf 'ss() { printf %%s %q; }' "$out"
}
for shape in 127.0.0.2:443 0.0.0.0:443 '*:443' '[::]:443' 127.0.0.1:443 '127.0.0.1%lo:443' '[::ffff:127.0.0.1]:443'; do
  expect_out "a listener on $shape stops a normal install with the same sentence as before" \
    '^Another program on this server already uses port 443 \(holder\)\. Godspeed Mission Control needs ports 80 and 443' \
    lib "$(ss_says "$shape"); check_ports 443"
done
check "a listener on 127.0.0.2 does not stop an install published on 127.0.0.1" \
  lib "$(ss_says 127.0.0.2:443 '[::1]:443' 10.0.0.5:443); GODSPEED_PUBLISH_ADDRESS=127.0.0.1; decide_publish; check_ports 80 443"
for shape in 0.0.0.0:443 '*:443' '[::]:443' 127.0.0.1:443 '127.0.0.1%lo:443' '[::ffff:127.0.0.1]:443'; do
  expect_out "a listener on $shape does stop it, naming the address and the program" \
    '^Another program on this server already uses port 443 on 127\.0\.0\.1 \(holder\)\. ' \
    lib "$(ss_says 127.0.0.2:443 "$shape"); GODSPEED_PUBLISH_ADDRESS=127.0.0.1; decide_publish; check_ports 443"
done
# The same with real listeners, where this machine has ss and can listen on 127.0.0.2 (Linux).
if command -v ss >/dev/null 2>&1 && python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.2",0))' 2>/dev/null; then
  port="$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
  python3 -c "import socket,time;s=socket.socket();s.bind(('127.0.0.2',$port));s.listen();time.sleep(30)" &
  holder=$!
  sleep 1
  expect_out "a program on 127.0.0.2 stops a normal install exactly as before" \
    "^Another program on this server already uses port $port( \\(python3[^)]*\\))?\\. Godspeed Mission Control needs ports 80 and 443" lib "check_ports $port"
  check "and does not stop an install published on 127.0.0.1" lib "GODSPEED_PUBLISH_ADDRESS=127.0.0.1; decide_publish; check_ports $port"
  check "where the port really is free to take" python3 -c "import socket;s=socket.socket();s.bind(('127.0.0.1',$port));s.listen()"
  check "and the program holding 127.0.0.2 still runs" kill -0 "$holder"
  kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
  python3 -c "import socket,time;s=socket.socket();s.bind(('0.0.0.0',$port));s.listen();time.sleep(30)" &
  holder=$!
  sleep 1
  expect_out "a program on every address does stop an install published on 127.0.0.1" \
    "^Another program on this server already uses port $port on 127\\.0\\.0\\.1" lib "GODSPEED_PUBLISH_ADDRESS=127.0.0.1; decide_publish; check_ports $port"
  kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
else
  echo "SKIP  real listeners on 127.0.0.2 (no ss, or this machine cannot listen there)"
fi

# No certificate in time: what to open, and to run the line again. Nothing listens on that port.
expect_out "a certificate that never comes says: ports 80 and 443, then run again" \
  'could not get its security certificate for https://203-0-113-7\.sslip\.io within 1 minute\. .*ports 80 and 443.*run this line again' \
  lib "CERT_WAIT=2; HTTPS_PORT=$port; wait_certificate 203-0-113-7.sslip.io"
check "the certificate wait exits 1, without a stack trace" bash -c "! GODSPEED_INSTALL_LIB=1 bash -c 'source $ROOT/docker/server/install.sh; CERT_WAIT=1; HTTPS_PORT=$port; wait_certificate localhost' 2>&1 | grep -qiE 'trace|line [0-9]+:'"

# --- The server's own disk keeper (docker/server/disk-keeper.sh, 8 December 2026) ----------------
# Its daily timer, set up by the install: systemd's where there is systemd, a cron line elsewhere.
check "the server's disk keeper parses" bash -n docker/server/disk-keeper.sh
KB="$WORK/keeper"; mkdir -p "$KB/bin" "$KB/run-systemd"
printf '#!/bin/bash\nprintf "%%s\\n" "$*" >> "%s"\n' "$KB/systemctl-calls" > "$KB/bin/systemctl"; chmod 755 "$KB/bin/systemctl"
check "the install sets up its daily systemd timer, as root, from this folder" lib "PATH=$KB/bin:\$PATH; GODSPEED_RAW=$ROOT_URL; GODSPEED_SYSTEMD_DIR=$KB/units; GODSPEED_SYSTEMD_RUN=$KB/run-systemd; GODSPEED_CRON_DIR=$KB/cron; mkdir -p $KB/cron && echo old > $KB/cron/godspeed-disk-keeper && install_disk_keeper \
  && bash -n \"\$DIR/.godspeed/disk-keeper.sh\" && grep -qx 'OnCalendar=\*-\*-\* 03:20:00' $KB/units/godspeed-disk-keeper.timer && grep -qx 'Persistent=true' $KB/units/godspeed-disk-keeper.timer && grep -qxF \"ConditionPathExists=\$DIR/.godspeed/disk-keeper.sh\" $KB/units/godspeed-disk-keeper.service \
  && grep -qF \"ExecStart=\$(command -v bash) \\\"\$DIR/.godspeed/disk-keeper.sh\\\"\" $KB/units/godspeed-disk-keeper.service && grep -qF \"Environment=\\\"GODSPEED_DIR=\$DIR\\\"\" $KB/units/godspeed-disk-keeper.service \
  && grep -qx 'enable --now godspeed-disk-keeper.timer' $KB/systemctl-calls && [ ! -e $KB/cron/godspeed-disk-keeper ]"
check "and a cron line where the server has no systemd" lib "GODSPEED_RAW=$ROOT_URL; GODSPEED_SYSTEMD_RUN=$KB/no-systemd; GODSPEED_CRON_DIR=$KB/cron; install_disk_keeper && grep -qE '^20 3 \* \* \* root test -f .*/\.godspeed/disk-keeper\.sh && GODSPEED_DIR=.* .*bash .*/\.godspeed/disk-keeper\.sh >/dev/null 2>&1$' $KB/cron/godspeed-disk-keeper"
check "and it is set up after godspeed-update, so every install and update has it" bash -c "grep -A1 '^  install_update_command ||' docker/server/install.sh | grep -q '^  install_disk_keeper ||'"

# Its run, in a server of its own: a folder standing for /, a /proc of its own, a stand-in for Docker
# that only notes what it is asked, and one for setpriv that notes the account and runs the rest.
if [ "$(uname -s)" = Linux ] && [ "$(id -u)" != 0 ] && command -v python3 >/dev/null 2>&1; then
  KB="$(cd "$KB" && pwd -P)"; H="$KB/host" KD="$KB/dir" P="$KB/proc"   # real paths, the way the keeper reads them
  mkdir -p "$H/tmp" "$H/var/tmp" "$H/var/log" "$H/home/forge" "$KD" "$P/4242/fd"
  : > "$H/tmp/.godspeed-test-temp"; : > "$H/var/tmp/.godspeed-test-temp"
  printf 'GODSPEED_SERVER_IMAGE=ghcr.io/michaelzelbel/godspeed-mission-control@sha256:named\n' > "$KD/.env"; : > "$KD/compose.yaml"
  cat > "$KB/bin/docker" <<'DOCKER'
#!/bin/bash
printf '%s\n' "$*" >> "$KEEPER_CALLS"
case "$1 $2" in
  "ps -aq") echo c1 ;;
  "inspect -f") echo sha256:running ;;
  "image inspect") echo sha256:named ;;
  "image ls") printf '%s\n' \
    'sha256:running ghcr.io/michaelzelbel/godspeed-mission-control:<none> ghcr.io/michaelzelbel/godspeed-mission-control@sha256:running' \
    'sha256:named ghcr.io/michaelzelbel/godspeed-mission-control:<none> ghcr.io/michaelzelbel/godspeed-mission-control@sha256:named' \
    'sha256:old ghcr.io/michaelzelbel/godspeed-mission-control:v2-sha-old ghcr.io/michaelzelbel/godspeed-mission-control@sha256:old' ;;
  "system df") printf 'Images|2.5GB\nBuild Cache|1.5GB\nLocal Volumes|9GB\n' ;;
  "compose -p") cat > "$KEEPER_TOLD" ;;
esac
exit 0
DOCKER
  printf '#!/bin/bash\nprintf "%%s\\n" "$*" >> "$KEEPER_SETPRIV"\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n' > "$KB/bin/setpriv"
  chmod 755 "$KB/bin/docker" "$KB/bin/setpriv"
  old() { mkdir -p "$(dirname "$1")"; [ -e "$1" ] || printf 'x%.0s' $(seq 1 "${2:-100}") > "$1"; }
  # A file's change time cannot be set: it is always the real moment of the last change. So the keeper's
  # clock runs 40 days ahead (GODSPEED_NOW): what the test just made has a change time 40 days old, and
  # the access and modification times the test sets decide.
  CLOCK=$(( $(date +%s) + 40 * 86400 ))
  age() { find "$1" -depth -exec touch -h -d "@$((CLOCK - 10 * 86400))" {} +; }   # nothing in it for ten days
  fresh() { find "$1" -depth -exec touch -h -d "@$((CLOCK - 86400))" {} +; }    # used a day ago
  old "$H/tmp/old-checkout/a/b.txt" 5000; age "$H/tmp/old-checkout"
  old "$H/tmp/old-with-new/old.txt"; age "$H/tmp/old-with-new"; old "$H/tmp/old-with-new/new.txt"; fresh "$H/tmp/old-with-new/new.txt"
  old "$H/tmp/fresh/x"; fresh "$H/tmp/fresh"
  old "$H/tmp/systemd-private-abc/x"; age "$H/tmp/systemd-private-abc"
  ln -s /etc "$H/tmp/link-old"; touch -h -d '10 days ago' "$H/tmp/link-old"
  mkdir -p "$H/tmp/with-pipe"; mkfifo "$H/tmp/with-pipe/p"; age "$H/tmp/with-pipe"
  old "$H/tmp/busy/sub/f"; age "$H/tmp/busy"; ln -s "$H/tmp/busy/sub" "$P/4242/cwd"
  old "$H/var/tmp/open.log"; age "$H/var/tmp/open.log"; ln -s "$H/var/tmp/open.log (deleted)" "$P/4242/fd/3"
  old "$H/tmp/lib-old/x.so"; age "$H/tmp/lib-old"; printf '7f00-7f01 r-xp 00000000 08:01 42 %s\n' "$H/tmp/lib-old/x.so" > "$P/4242/maps"
  old "$H/tmp/unreadable/inner/f"; age "$H/tmp/unreadable"; chmod 000 "$H/tmp/unreadable/inner"
  old "$H/home/forge/work.bin" 3000
  keeper() { env PATH="$KB/bin:$PATH" GODSPEED_NOW="$CLOCK" GODSPEED_DIR="$KD" GODSPEED_HOST_ROOT="$H" GODSPEED_PROC="$P" KEEPER_CALLS="$KB/calls" KEEPER_TOLD="$KB/told.json" KEEPER_SETPRIV="$KB/setpriv-calls" "$@" bash "$ROOT/docker/server/disk-keeper.sh"; }
  out="$(keeper GODSPEED_DISK_PERCENT=70 2>&1)"
  check "an entry nothing in for a week goes" test ! -e "$H/tmp/old-checkout"
  check "one with anything newer in it stays, and so does a new one" test -e "$H/tmp/old-with-new/old.txt" -a -e "$H/tmp/fresh/x"
  check "the system's own entries, links and a folder holding a pipe stay" test -e "$H/tmp/systemd-private-abc/x" -a -L "$H/tmp/link-old" -a -p "$H/tmp/with-pipe/p"
  check "what a running program works in, has open or has mapped stays" test -e "$H/tmp/busy/sub/f" -a -e "$H/var/tmp/open.log" -a -e "$H/tmp/lib-old/x.so"
  chmod 700 "$H/tmp/unreadable/inner"
  check "a tree with a folder it cannot read stays" test -e "$H/tmp/unreadable/inner/f"
  check "and the test's own marks stay" test -e "$H/tmp/.godspeed-test-temp" -a -e "$H/var/tmp/.godspeed-test-temp"
  check "the log says what it freed and kept" bash -c 'grep -qE "the server.s temporary files: freed [0-9.]+ KB in 1 entry; kept .*in use" <<<"$1" && grep -q "written recently" <<<"$1" && grep -q "the system.s own" <<<"$1" && grep -q "not readable" <<<"$1"' _ "$out"
  check "an earlier Godspeed version no container uses goes, by its name" grep -qx 'image rm -- ghcr.io/michaelzelbel/godspeed-mission-control:v2-sha-old' "$KB/calls"
  check "never the one that runs or the one the install names" bash -c "! grep -qE 'image rm -- .*@sha256:(running|named)' '$KB/calls'"
  check "below 80% Docker's cache and images without a name stay" bash -c "! grep -qE '^(builder prune|image prune)' '$KB/calls'"
  check "the container hears the disk and what was freed, and below 85% no places" python3 -c "import json,sys; d=json.load(open(sys.argv[1])); sys.exit(not (d['format']==1 and d['percent']==70 and d['freed_week']>=5000 and d['places']==[]))" "$KB/told.json"
  check "through its own account in its own folder" grep -q 'exec -T --user hermes godspeed sh -c .* _ /opt/data/full-candidate/workspace/.godspeed$' "$KB/calls"
  : > "$KB/calls"
  old "$H/tmp/theirs/f" 2000; age "$H/tmp/theirs"
  out="$(keeper GODSPEED_DISK_PERCENT=90 GODSPEED_KEEPER_UID=0 2>&1)"
  check "as root, another account's tree goes as that account, never walked by root" bash -c "[ ! -e '$H/tmp/theirs' ] && grep -qx -- '--reuid=$(id -u) --regid=$(id -g) --clear-groups -- rm -rf --one-file-system -- $H/tmp/theirs' '$KB/setpriv-calls'"
  check "at 80% or more: Docker's build cache older than a week and its images without a name" bash -c "grep -qx 'builder prune -f --filter until=168h' '$KB/calls' && grep -qx 'image prune -f' '$KB/calls' && ! grep -qE 'volume|system prune|prune -a' '$KB/calls'"
  check "at 85% or more the container hears what holds the space here" python3 -c "import json,sys; d=json.load(open(sys.argv[1])); w=[p['what'] for p in d['places']]; sys.exit(not (d['percent']==90 and w[0]=='the programs Docker keeps on this server' and d['places'][0]['bytes']==2500000000 and 'the files of the account forge' in w and 'Docker\'s build cache' in w))" "$KB/told.json"
  : > "$KB/calls"; : > "$KD/compose.yaml.before"
  keeper GODSPEED_DISK_PERCENT=70 >/dev/null 2>&1
  check "while an install runs, no image is removed" bash -c "! grep -q '^image rm' '$KB/calls'"
  rm -f "$KD/compose.yaml.before"
  # The three times (9 December 2026). With the real clock, a tree whose files are ten days old by access
  # and modification time but were changed just now (what tar x leaves) is not old; and /var/tmp waits 30 days.
  old "$H/tmp/extracted/a" 100; find "$H/tmp/extracted" -depth -exec touch -h -d '10 days ago' {} +
  env PATH="$KB/bin:$PATH" GODSPEED_DIR="$KD" GODSPEED_HOST_ROOT="$H" GODSPEED_PROC="$P" KEEPER_CALLS="$KB/calls" KEEPER_TOLD="$KB/told.json" GODSPEED_DISK_PERCENT=70 GODSPEED_NOW="$(date +%s)" bash "$ROOT/docker/server/disk-keeper.sh" >/dev/null 2>&1
  check "a tree changed lately stays even when its access and modification times are ten days old" test -e "$H/tmp/extracted/a"
  rm -rf "$H/tmp/extracted"
  eight() { find "$1" -depth -exec touch -h -d "@$((CLOCK - 8 * 86400))" {} +; }
  old "$H/tmp/all-eight-days/a" 100; eight "$H/tmp/all-eight-days"
  old "$H/var/tmp/ten-days/a" 100; age "$H/var/tmp/ten-days"
  old "$H/var/tmp/thirty-five-days/a" 100; find "$H/var/tmp/thirty-five-days" -depth -exec touch -h -d "@$((CLOCK - 35 * 86400))" {} +
  old "$H/tmp/listed-only/sub/a" 100; age "$H/tmp/listed-only"; find "$H/tmp/listed-only" -type d -exec touch -a -h -d "@$((CLOCK - 86400))" {} +   # only the folders' access times are new
  keeper GODSPEED_DISK_PERCENT=70 >/dev/null 2>&1
  check "in /tmp an entry with all three times eight days old goes" test ! -e "$H/tmp/all-eight-days"
  check "an entry only its folders' access times are new in goes, as the keeper's own listing sets them" test ! -e "$H/tmp/listed-only"
  check "in /var/tmp a ten-day-old entry stays and one older than 30 days goes" test -e "$H/var/tmp/ten-days/a" -a ! -e "$H/var/tmp/thirty-five-days"
  # Under a test it sweeps only what a test made and marked: an unmarked folder, or this machine's own
  # /tmp when no other is given, stops it before anything. The second run could not remove a thing
  # even if that stop failed: it takes itself for an account that owns nothing and reads an empty /proc.
  mkdir -p "$KB/unmarked/tmp"; old "$KB/unmarked/tmp/old/f"; age "$KB/unmarked/tmp/old"; : > "$KB/calls"
  out="$(env PATH="$KB/bin:$PATH" GODSPEED_DIR="$KD" GODSPEED_HOST_ROOT="$KB/unmarked" GODSPEED_PROC="$P" KEEPER_CALLS="$KB/calls" GODSPEED_DISK_PERCENT=95 bash docker/server/disk-keeper.sh 2>&1)"; rc=$?
  check "under a test, a temporary folder the test did not mark stops it before anything" bash -c "[ $rc = 3 ] && [ -e '$KB/unmarked/tmp/old/f' ] && [ ! -s '$KB/calls' ] && grep -q 'marked with .godspeed-test-temp' <<<\"\$1\"" _ "$out"
  mkdir -p "$KB/empty-proc"
  out="$(env PATH="$KB/bin:$PATH" GODSPEED_DIR="$KD" GODSPEED_PROC="$KB/empty-proc" GODSPEED_KEEPER_UID=4242424 KEEPER_CALLS="$KB/calls" GODSPEED_DISK_PERCENT=95 bash docker/server/disk-keeper.sh 2>&1)"; rc=$?
  # (On Linux this test's folder, Godspeed's folder in it included, is inside /tmp: the guard names /tmp
  # all the same, before the keeper's own refusal of a folder that holds Godspeed's.)
  check "and so does this machine's own /tmp, left at its default" bash -c "[ $rc = 3 ] && grep -q 'given /tmp' <<<\"\$1\" && [ ! -s '$KB/calls' ]" _ "$out"
  mkdir -p "$KB/holds/tmp/godspeed" "$KB/holds/var/tmp"
  out="$(env PATH="$KB/bin:$PATH" GODSPEED_DIR="$KB/holds/tmp/godspeed" GODSPEED_HOST_ROOT="$KB/holds" GODSPEED_PROC="$KB/empty-proc" GODSPEED_KEEPER_UID=4242424 KEEPER_CALLS="$KB/calls" GODSPEED_DISK_PERCENT=95 bash docker/server/disk-keeper.sh 2>&1)"; rc=$?
  check "and an unmarked temporary folder that holds Godspeed's own folder is named by the guard too" bash -c "[ $rc = 3 ] && grep -qF 'given $KB/holds/tmp $KB/holds/var/tmp,' <<<\"\$1\" && [ ! -s '$KB/calls' ]" _ "$out"
  mkdir -p "$KB/bare" "$KB/elsewhere"
  out="$(env PATH="$KB/bin:$PATH" GODSPEED_DIR="$KD" GODSPEED_HOST_ROOT="$KB/bare" GODSPEED_PROC="$P" KEEPER_CALLS="$KB/calls" GODSPEED_DISK_PERCENT=95 bash docker/server/disk-keeper.sh 2>&1)"; rc=$?
  check "and so does a test that gives it no temporary folder at all, before Docker is asked anything" bash -c "[ $rc = 3 ] && grep -q 'no temporary folder at all' <<<\"\$1\" && [ ! -s '$KB/calls' ]" _ "$out"
  out="$(env PATH="$KB/bin:$PATH" GODSPEED_TEST_RUN_DIR="$KB/elsewhere" GODSPEED_DIR="$KD" GODSPEED_HOST_ROOT="$H" GODSPEED_PROC="$P" KEEPER_CALLS="$KB/calls" GODSPEED_DISK_PERCENT=95 bash docker/server/disk-keeper.sh 2>&1)"; rc=$?
  check "and a Docker that is not the test's own stand-in" bash -c "[ $rc = 3 ] && grep -q 'stand-in for Docker' <<<\"\$1\" && [ ! -s '$KB/calls' ]" _ "$out"
  out="$(env -u GODSPEED_TEST_RUN_DIR GODSPEED_NOW="$CLOCK" PATH="$KB/bin:$PATH" GODSPEED_DIR="$KD" GODSPEED_HOST_ROOT="$KB/unmarked" GODSPEED_PROC="$P" KEEPER_CALLS="$KB/calls" KEEPER_TOLD="$KB/told.json" GODSPEED_DISK_PERCENT=50 bash docker/server/disk-keeper.sh 2>&1)"
  check "outside a test the same folder is swept" test ! -e "$KB/unmarked/tmp/old"
else
  echo "SKIP  the server's disk keeper's run (needs Linux, python3 and an account other than root)"
fi

# With internet: the name really points back at the address, and this machine's address is found.
if command -v getent >/dev/null 2>&1 && getent hosts sslip.io >/dev/null 2>&1; then
  expect_out "sslip.io answers 203-0-113-7.sslip.io with 203.0.113.7" '^203\.0\.113\.7 ' getent ahostsv4 203-0-113-7.sslip.io
  expect_out "this machine's public IPv4 address is found" '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' lib public_ipv4
else
  echo "SKIP  sslip.io and the public address (no internet here)"
fi

if [ "${1:-}" != e2e ]; then
  [ "$FAILS" -eq 0 ] && echo "All checks passed." || echo "$FAILS check(s) failed."
  exit $((FAILS > 0))
fi

# --- The whole path, on this machine ------------------------------------------------
[ "$(id -u)" -eq 0 ] || { echo "e2e needs root: sudo bash docker/server/test.sh e2e"; exit 1; }
DIR="${GODSPEED_DIR:-/opt/godspeed-mission-control}"
# The reader's own way, with one thing pointed elsewhere: the stage lives in a folder here instead
# of on github.com. "beta" is this checkout, so the stage file is the real stage.json and the
# compose file, the helper files and the image all come from the one stage, as on a real server.
mkdir -p "$WORK/remote" && ln -sfn "$ROOT" "$WORK/remote/beta"
export GODSPEED_HOST=localhost GODSPEED_STAGE_RAW="$(file_url "$WORK/remote")"
E2E_STAGE_IMG="$(sh stage/stage.sh stage.json get serverEditions.server.image)"
command -v docker >/dev/null 2>&1 && had_docker=yes || had_docker=no
echo "Docker before the first run: $had_docker"
echo "The stage this install reads: $GODSPEED_STAGE_RAW/beta/stage.json, naming $E2E_STAGE_IMG"
curl -fsSL "$GODSPEED_STAGE_RAW/beta/docker/server/install.sh" | bash > "$WORK/run1.txt" 2>&1; rc1=$?   # the way the book prints it
echo "----- what the reader sees, first run -----"; cat "$WORK/run1.txt"; echo "-------------------------------------------"
check "the first run succeeds" test "$rc1" -eq 0
check "Docker is there afterwards" docker info
check ".env holds the address and a 64-character setup code, readable by root only" \
  bash -c "grep -qx 'GODSPEED_HOST=localhost' $DIR/.env && grep -qE '^GODSPEED_SETUP_CODE=[a-f0-9]{64}$' $DIR/.env && [ \"\$(stat -c %a $DIR/.env)\" = 600 ]"
check "compose.yaml is Hostinger's, byte for byte" cmp -s "$DIR/compose.yaml" docker/hostinger/compose.yaml
check ".env names the image the stage file names" grep -qx "GODSPEED_SERVER_IMAGE=$E2E_STAGE_IMG" "$DIR/.env"
check "and no version to try, since none was asked for" bash -c "! grep -q '^GODSPEED_IMAGE=' $DIR/.env"
check "docker compose config of the install names that image for godspeed, Caddy as pinned" bash -c "
  out=\"\$(docker compose -p godspeed-mission-control --project-directory '$DIR' -f '$DIR/compose.yaml' --env-file '$DIR/.env' config)\"
  printf '%s\n' \"\$out\" | grep -qF 'image: $E2E_STAGE_IMG' &&
  printf '%s\n' \"\$out\" | grep -qE 'image: caddy:[0-9.]+-alpine@sha256:[0-9a-f]{64}'"
link="$(grep -oE 'https://localhost/setup#invite=[a-f0-9]{64}' "$WORK/run1.txt" | head -1)"
check "it prints one private link" test -n "$link"
cid="$(docker compose -p godspeed-mission-control ps -q godspeed)"
check "the app is healthy" test "$(docker inspect -f '{{.State.Health.Status}}' "$cid")" = healthy
ran_image="$(docker inspect -f '{{index .RepoDigests 0}}' "$(docker inspect -f '{{.Image}}' "$cid")" 2>/dev/null)"
echo "The running container's image: $ran_image"
check "the container really runs the image the stage file names" test "$ran_image" = "$E2E_STAGE_IMG"
check "HTTPS answers" curl -fsSk https://localhost/health
invite_status() { curl -sk -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"invite\":\"${1##*#invite=}\"}" https://localhost/api/auth/invite; }
check "the server accepts the printed link" test "$(invite_status "$link")" = 200

# Run again before the account exists: a fresh link, and the first one stops working.
curl -fsSL "$GODSPEED_STAGE_RAW/beta/docker/server/install.sh" | bash > "$WORK/run-again.txt" 2>&1; rc=$?
echo "----- what the reader sees, run again before making the account -----"; cat "$WORK/run-again.txt"; echo "---------------------------------------------------------------------"
check "running it again before the account succeeds" test "$rc" -eq 0
fresh="$(grep -oE 'https://localhost/setup#invite=[a-f0-9]{64}' "$WORK/run-again.txt" | head -1)"
check "and prints a fresh link" test -n "$fresh" -a "$fresh" != "$link"
check "the earlier link no longer works" test "$(invite_status "$link")" = 401
check "the fresh one does" test "$(invite_status "$fresh")" = 200
link="$fresh"

# Port 80 held by another program (the HTTPS service stopped, a stand-in listening): one
# sentence, nothing changed, and the stand-in still runs.
dc() { docker compose -p godspeed-mission-control --project-directory "$DIR" -f "$DIR/compose.yaml" --env-file "$DIR/.env" "$@"; }
dc stop https >/dev/null 2>&1
python3 -m http.server 80 --bind 0.0.0.0 >/dev/null 2>&1 &
other=$!; sleep 1
curl -fsSL "$GODSPEED_STAGE_RAW/beta/docker/server/install.sh" | bash > "$WORK/run-busy.txt" 2>&1; rc=$?
echo "----- what the reader sees when port 80 is taken -----"; cat "$WORK/run-busy.txt"; echo "------------------------------------------------------"
check "a taken port 80 stops the run" test "$rc" -ne 0
check "with one sentence naming the port and the program" grep -q 'already uses port 80 (python3' "$WORK/run-busy.txt"
check "and the other program still runs" kill -0 "$other"
kill "$other"; wait "$other" 2>/dev/null
dc up -d >/dev/null 2>&1
for _ in $(seq 1 30); do curl -fsSk -o /dev/null https://localhost/health 2>/dev/null && break; sleep 2; done
if [ -n "${PLAYWRIGHT_NODE_PATH:-}" ] || node -e 'require("playwright")' >/dev/null 2>&1; then
  EVIDENCE="${EVIDENCE:-$WORK/evidence}"; mkdir -p "$EVIDENCE"
  if NODE_PATH="${PLAYWRIGHT_NODE_PATH:-${NODE_PATH:-}}" GODSPEED_VERIFY_ORIGIN=https://localhost GODSPEED_VERIFY_INVITATION_URL="$link" \
       node docker/full-candidate/test-browser.cjs "$cid" "$EVIDENCE"; then
    pass "the link makes the account, shows the recovery code, reaches Connect Telegram, and a made-up key is refused"
  else fail "the browser path from the link"; fi
else
  echo "SKIP  the browser path (no node with playwright here; set PLAYWRIGHT_NODE_PATH)"
fi
code1="$(sed -n 's/^GODSPEED_SETUP_CODE=//p' "$DIR/.env")"
curl -fsSL "$GODSPEED_STAGE_RAW/beta/docker/server/install.sh" | bash > "$WORK/run2.txt" 2>&1; rc2=$?
echo "----- what the reader sees, second run -----"; cat "$WORK/run2.txt"; echo "--------------------------------------------"
check "the second run succeeds" test "$rc2" -eq 0
if grep -q 'account already exists' "$WORK/run2.txt"; then
  check "with an account, the second run hands out no link" bash -c "! grep -q 'invite=' $WORK/run2.txt"
  code="$(sed -n 's/^GODSPEED_SETUP_CODE=//p' "$DIR/.env")"
  check "and the setup code can no longer make an owner" bash -c "curl -sk -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{\"token\":\"$code\"}' https://localhost/api/auth/bootstrap | grep -qx 409"
else
  check "without an account, the second run hands out a fresh link" grep -qE 'https://localhost/setup#invite=[a-f0-9]{64}' "$WORK/run2.txt"
fi
check "the setup code is the same after the second run" grep -qx "GODSPEED_SETUP_CODE=$code1" "$DIR/.env"
if [ "${KEEP:-}" != 1 ]; then
  dc down -v >/dev/null 2>&1
  rm -rf "$DIR"
fi
[ "$FAILS" -eq 0 ] && echo "All checks passed." || echo "$FAILS check(s) failed."
exit $((FAILS > 0))
