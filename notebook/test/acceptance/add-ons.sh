#!/usr/bin/env bash
# add-ons.sh: adding an add-on (#1162), serving its page (#1166), its pages in the notebook (#1182), then removing it (#1163). Run as the account Godspeed runs under, on an install
# the server installer made (GODSPEED_WORKSPACE is its mission control folder).
#
# The add-on's repository comes from a setting, so the same script proves a local test add-on and,
# before the go, the real Wingman:
#   ADDON_ID=wingman ADDON_NAME="the Wingman" add-ons.sh --real          (catalog and GitHub as shipped)
#   add-ons.sh                                                            (a local test add-on that follows the Wingman's contract)
# Ends with "ACCEPTANCE PASSED" (exit 0) or "ACCEPTANCE FAILED: ..." (exit 1).
set -uo pipefail
main() {
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cli="${GODSPEED_CLI:-$here/../../bin/godspeed.mjs}"
: "${GODSPEED_WORKSPACE:?set GODSPEED_WORKSPACE to the mission control folder}"
fail() { echo "ACCEPTANCE FAILED: $*"; exit 1; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
id="${ADDON_ID:-teston}"

if [ "${1:-}" != "--real" ]; then
  repo="$work/remote/acme/teston.git"; mkdir -p "$work/src/bin" "$repo"
  cat > "$work/src/bin/teston.mjs" <<'JS'
#!/usr/bin/env node
import fs from 'node:fs'; import path from 'node:path';
const marker = path.join(process.env.GODSPEED_WORKSPACE, '.godspeed', 'teston-setups');
const data = path.join(process.env.GODSPEED_WORKSPACE, '.godspeed', 'teston-data');
if (process.argv[2] === 'setup') { fs.appendFileSync(marker, 'x'); fs.appendFileSync(data, ''); process.exit(0); }   // safe to repeat
if (process.argv[2] === 'remove') {
  if (!process.argv.includes('--yes')) process.exit(2);
  fs.rmSync(marker, { force: true });
  if (process.argv.includes('--delete-data')) fs.rmSync(data, { force: true });
  process.exit(0);
}
if (process.argv[2] === 'check') { console.log('Start: Open the Teston page.'); process.exit(fs.existsSync(marker) ? 0 : 3); }
if (process.argv[2] === 'pages') {
  console.log(JSON.stringify({ format: 1, menu: { title: 'Teston', icon: 'star' }, pages: [{ id: 'main', title: 'Main', parts: [
    { kind: 'text', id: 'about', title: 'About', bind: { note: 'Teston.md', section: 'About' } }, { kind: 'action', id: 'go', title: 'Go', action: 'go', label: 'Go' }] }] }));
  process.exit(0);
}
if (process.argv[2] === 'changed') { fs.appendFileSync(path.join(process.env.GODSPEED_WORKSPACE, '.godspeed', 'teston-changed'), process.argv.slice(3).join(' ') + '\n'); process.exit(0); }
if (process.argv[2] === 'action') { fs.readFileSync(0); console.log(JSON.stringify({ state: 'done', message: 'Went.', refresh: false })); process.exit(0); }
process.exit(2);
JS
  cat > "$work/src/bin/teston-page.mjs" <<'JS'
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(path.dirname(process.argv[1]), '..', 'page-wrote'), 'x');   // in the add-on's own folder
http.createServer((req, res) => res.end('Teston page ' + req.url + ' ' + req.headers['x-forwarded-prefix'])).listen(Number(process.argv[2]), '127.0.0.1');
JS
  ( cd "$work/src" && git init -q && git add . && git -c user.name=t -c user.email=t@t commit -qm test && git clone -q --bare . "$repo" ) || fail "could not make the test add-on"
  cat > "$work/catalog.json" <<JSON
[{"id":"teston","name":"the Teston","aliases":["teston"],"repository":"acme/teston","setup":["bin/teston.mjs","setup"],"check":["bin/teston.mjs","check"],"remove":["bin/teston.mjs","remove"],"pages":["bin/teston.mjs","pages"],"changed":["bin/teston.mjs","changed"],"description":"A test add-on.","start":"Open the Teston page."}]
JSON
  export GODSPEED_ADDON_CATALOG="$work/catalog.json" GODSPEED_ADDON_BASE="file://$work/remote/"
  name="the Teston"
else
  name="${ADDON_NAME:-the Wingman}"
fi

before="$(node "$cli" addon list)"; echo "$before" | grep -q "\"id\": \"$id\"" || fail "$id is not listed"
echo "$before" | grep -A4 "\"id\": \"$id\"" | grep -q '"added": false' || fail "$id already added on a fresh install"

out="$(node "$cli" addon add "$name")" || fail "add failed: $out"
echo "$out" | grep -q '"state":"added"' || fail "first add did not say added: $out"
if [ "$id" = teston ]; then echo "$out" | grep -q 'Open the Teston page' || fail "the reply lacks the check's Start line: $out"; fi
echo "$out" | grep -qE 'godspeed|node |\.mjs|bin/' && fail "the reply names a command: $out"
node "$cli" addon list | grep -A4 "\"id\": \"$id\"" | grep -q '"added": true' || fail "Settings list does not show $id added"
[ -f "$GODSPEED_WORKSPACE/.godspeed/addons/$id/.git/HEAD" ] || fail "no copy in .godspeed/addons/$id"

out="$(node "$cli" addon add "$name")" || fail "second add failed: $out"
echo "$out" | grep -q '"state":"added"' || fail "second add asked or failed instead of updating: $out"
echo "$out" | grep -q 'confirm\|Add it?' && fail "second add asked a question"
if [ "$id" = teston ]; then
  [ "$(wc -c < "$GODSPEED_WORKSPACE/.godspeed/teston-setups")" -ge 2 ] || fail "setup did not run again on the second add"
fi

# Third part: the add-on's page through the notebook (needs the install's https address).
address="${GODSPEED_NOTEBOOK_URL:-}"
if [ -z "$address" ]; then echo "NOT RUN: no notebook address (set GODSPEED_NOTEBOOK_URL), so the page part did not run"; exit 2; fi
address="${address%/}"; local_api="${GODSPEED_LOCAL_URL:-http://127.0.0.1:${GODSPEED_PORT:-47831}}"
if [ "$id" = teston ]; then
  port="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
  mkdir -p "$GODSPEED_WORKSPACE/.godspeed/addons/teston"
  printf '{"command":["%s","%s","%s"],"port":%s,"title":"Teston"}' "$(command -v node)" "$GODSPEED_WORKSPACE/.godspeed/addons/teston/bin/teston-page.mjs" "$port" "$port" > "$GODSPEED_WORKSPACE/.godspeed/addons/teston/page.json"
fi
want="/addons/$id/"; ok=""
# Sign in as the owner would: through a one-time link from the local door, or, on an install whose owner has not made an
# account yet (a fresh server), by making one with the private setup link. The session cookie is sent by hand, because it is
# marked Secure and the address this script is given may be plain http inside the machine.
sid() { sed -n 's/^[Ss]et-[Cc]ookie: godspeed_session=\([^;]*\).*/\1/p' "$1" | tail -n 1 | tr -d '\r'; }
path="$(curl -fsS -X POST -H 'Content-Type: application/json' -d '{}' "$local_api/api/login-link" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>console.log(JSON.parse(t).path))')" || fail "no sign-in link from the local door"
case "$path" in
  /setup#invite=*) curl -sS -D "$work/hdr" -o /dev/null -X POST -H "Origin: $address" -H 'Content-Type: application/json' \
      -d "{\"invite\":\"${path#/setup#invite=}\",\"username\":\"scenario-owner\",\"password\":\"scenario-owner-password-1\"}" "$address/api/auth/setup" || fail "could not make the owner's account at $address" ;;
  *) curl -sS -D "$work/hdr" -o /dev/null -X POST -H "Origin: $address" "$address$path" || fail "could not sign in at $address" ;;
esac
cookie="godspeed_session=$(sid "$work/hdr")"; [ "$cookie" != "godspeed_session=" ] || fail "signing in at $address gave no session: $(head -n 1 "$work/hdr")"
for _ in $(seq 1 45); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $cookie" "$address$want")" = 200 ] && { ok=1; break; }; sleep 2
done
[ -n "$ok" ] || fail "the page did not answer at $address$want when signed in"
[ "$id" != teston ] || curl -s -H "Cookie: $cookie" "$address$want" | grep -q "Teston page / /addons/teston" || fail "the page did not see the stripped path and prefix"
if [ "$id" = teston ]; then
  curl -fsS -H "Cookie: $cookie" "$address/api/addons" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const a=(JSON.parse(t).addons||[]).find(x=>x.id==="teston");process.exit(a&&a.page&&a.page.path==="/addons/teston/"&&a.page.title==="Teston"?0:1)})' \
    || fail "a signed-in GET /api/addons does not carry the page (path /addons/teston/, title Teston) for teston"
fi
unsigned="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$address$want")"
case "$unsigned" in "303 "*"/setup?next="*) ;; *) fail "an unsigned visit was not sent to sign-in: $unsigned";; esac
if [ "$id" = teston ]; then
  [ "$(stat -c %U "$GODSPEED_WORKSPACE/.godspeed/addons/teston/page-wrote")" = "$(id -un)" ] || fail "the page's file does not belong to the assistant's account"
fi

# Fourth part: the add-on's pages in the notebook (#1182), as the signed-in owner of part 3: its menu entry, its page, a typed value
# written into a note, and an action. Only the local test add-on has pages here.
if [ "$id" = teston ]; then
  api() { curl -fsS -H "Cookie: $cookie" -H "Origin: $address" -H 'Content-Type: application/json' "$@"; }
  api -X POST -d '{"table":"notes","operation":"insert","values":{"title":"Teston","content":"# Teston\n\n## About\n\n"},"single":true}' "$address/api/query" >/dev/null || fail "could not make the note the page keeps its text in"
  api "$address/api/addons" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const a=(JSON.parse(t).addons||[]).find(x=>x.id==="teston");process.exit(a&&a.pages&&a.pages.title==="Teston"&&a.pages.pages[0].id==="main"?0:1)})' \
    || fail "a signed-in GET /api/addons does not carry the add-on's menu entry"
  page="$(api "$address/api/addons/teston/pages/main")" || fail "the page endpoint did not answer for the signed-in owner"
  echo "$page" | grep -q '"kind":"text"' || fail "the page endpoint did not answer for the signed-in owner"
  input="$(node -e 'const part=JSON.parse(process.argv[1]).parts.find(p=>p.id==="about");console.log(JSON.stringify({page:"main",part:part.id,value:"typed in the page",base:part.value,binding:part.binding}))' "$page")" || fail "the page did not return a bound field"
  api -X POST -d "$input" "$address/api/addons/teston/field" | grep -q '"state":"saved"' || fail "a typed value was not saved"
  grep -rq "typed in the page" "$GODSPEED_WORKSPACE/notebook" || fail "the typed value is not in the note file"
  grep -q -- '--field about' "$GODSPEED_WORKSPACE/.godspeed/teston-changed" || fail "the add-on was not told the field changed"
  api -X POST -d '{"page":"main","part":"go","input":{}}' "$address/api/addons/teston/action" | grep -q '"state":"done"' || fail "the action did not answer"
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$address/api/addons/teston/pages/main")" = 401 ] || fail "an unsigned call reached the page endpoint"
fi

# Removing it: asked first, keep leaves what it made, makes its page stop answering, and delete takes its data too.
copy="$GODSPEED_WORKSPACE/.godspeed/addons/$id"
data="$GODSPEED_WORKSPACE/.godspeed/teston-data"
out="$(node "$cli" addon remove "$name")" || fail "bare remove failed: $out"
echo "$out" | grep -q '"state":"ask"' || fail "remove did not ask keep or delete first: $out"
[ -d "$copy" ] || fail "asking to remove already deleted the copy"

out="$(node "$cli" addon remove "$name" --keep)" || fail "remove --keep failed: $out"
echo "$out" | grep -q '"state":"removed"' || fail "remove --keep did not say removed: $out"
node "$cli" addon list | grep -A4 "\"id\": \"$id\"" | grep -q '"added": false' || fail "Settings list still shows $id added"
[ ! -e "$copy" ] || fail "the fetched copy is still there"
[ "$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $cookie" "$address$want")" = 404 ] || fail "the page still answers after keep removal"
if [ "$id" = teston ]; then
  curl -fsS -H "Cookie: $cookie" "$address/api/addons" | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const a=(JSON.parse(t).addons||[]).find(x=>x.id==="teston");process.exit(a&&!a.pages?0:1)})' || fail "the add-on's menu entry is still there after removal"
fi
if [ "$id" = teston ]; then
  [ -f "$data" ] || fail "keep deleted the data the add-on made"
  (cd "$work" && GODSPEED_WORKSPACE="$GODSPEED_WORKSPACE" node "$work/src/bin/teston.mjs" check >/dev/null); [ $? -eq 3 ] || fail "check does not exit 3 after remove"
fi

out="$(node "$cli" addon add "$name")" || fail "adding again failed: $out"
out="$(node "$cli" addon remove "$name" --delete)" || fail "remove --delete failed: $out"
echo "$out" | grep -q '"state":"removed"' || fail "remove --delete did not say removed: $out"
[ ! -e "$copy" ] || fail "the fetched copy is still there after delete"
if [ "$id" = teston ]; then [ ! -e "$data" ] || fail "delete left the data the add-on made"; fi
echo "ACCEPTANCE PASSED"
}
main "$@"
