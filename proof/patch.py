# patch.py <native|server> <start: public|candidate/x>: the scenario starts from that version and gets the owner's files.
import sys, pathlib
kind, start = sys.argv[1:3]
def once(p, a, b):
    s = p.read_text(encoding='utf-8'); assert s.count(a) == 1, (p, a, s.count(a)); p.write_text(s.replace(a, b), encoding='utf-8')
S = pathlib.Path('scenarios')
if kind == 'native':
    p = S/'update-keeps-everything.sh'
    once(p, '  owner_sets_threshold "$HERMES/config.yaml" "$OWNER_VALUE"\n', '  bash night/proof/owner-files.sh put "$ROOT" "$RUNNER_TEMP/owner.sha256" >&2 || fail "the owner\'s files could not be written"\n  owner_sets_threshold "$HERMES/config.yaml" "$OWNER_VALUE"\n')
    if start != 'public':
        once(S/'scenario-lib.sh', '  curl -fsSL https://godspeedmissioncontrol.com/install | bash ||\n', f'  curl -fsSL "$GH_RAW/{start}/install-godspeed.sh" | GODSPEED_STAGE_REF="{start}" GODSPEED_STAGE_RAW="$GH_RAW" bash ||\n')
else:
    p = S/'server-update-keeps-everything.sh'
    w = '/opt/data/full-candidate/workspace'
    once(p, '  rm -rf "$EVIDENCE.releases"\n', f'''  in_server sh -c 'cat >/tmp/owner-files.sh' <night/proof/owner-files.sh
  in_server_as_hermes bash /tmp/owner-files.sh put {w} /tmp/owner.sha256 >&2 || fail "the owner's files could not be written"
  in_server cat /tmp/owner.sha256 >"$RUNNER_TEMP/owner.sha256"
  rm -rf "$EVIDENCE.releases"
''')
    once(p, '  say "godspeed-update again, which the update installed"\n', f'''  in_server sh -c 'cat >/tmp/owner-files.sh' <night/proof/owner-files.sh
  in_server sh -c 'cat >/tmp/owner.sha256; chmod a+r /tmp/owner.sha256' <"$RUNNER_TEMP/owner.sha256"
  in_server_as_hermes bash /tmp/owner-files.sh check {w} /tmp/owner.sha256 >"$RUNNER_TEMP/owner-said.txt" 2>&1; cat "$RUNNER_TEMP/owner-said.txt" >&2
  say "godspeed-update again, which the update installed"
''')
    if start != 'public':
        once(p, '  curl -fsSL https://godspeedmissioncontrol.com/server >"$installer" ||\n', f'  curl -fsSL "$GH_RAW/{start}/docker/server/install.sh" >"$installer" ||\n')
        once(p, '  sudo GODSPEED_HOST=localhost GODSPEED_PUBLISH', f'  sudo GODSPEED_STAGE_REF="{start}" GODSPEED_STAGE_RAW="$GH_RAW" GODSPEED_HOST=localhost GODSPEED_PUBLISH')
