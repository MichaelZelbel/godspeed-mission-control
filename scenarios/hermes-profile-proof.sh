# Sourced by the two native journeys that exercise the fresh and upgrade boundaries.
seed_hermes_profile() {
  mkdir -m 700 "$EVIDENCE/hermes-profile" || fail "could not start the Hermes profile evidence"
  "$NODE" --input-type=module - "$HERE" "$1" <<'JS' || fail "could not seed explicit Hermes plugin choices"
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const [here,home]=process.argv.slice(2);
const {parseDocument}=await import(pathToFileURL(path.join(here,'../notebook/vendor/yaml/index.mjs')));
const file=path.join(home,'config.yaml');
fs.mkdirSync(home,{recursive:true});
const doc=parseDocument(fs.existsSync(file)?fs.readFileSync(file,'utf8'):'{}',{merge:true});
if(doc.errors.length)throw doc.errors[0];
const selection=doc.toJS()?.plugins||{};
doc.setIn(['plugins','enabled'],[...new Set(['proof-owner-first','proof-owner-second',...(selection.enabled||[])])]);
doc.setIn(['plugins','disabled'],[...new Set(['godspeed-headache','proof-owner-opt-out',...(selection.disabled||[])])]);
doc.contents.flow=false;
doc.get('plugins',true).flow=false;
const tmp=file+'.scenario.tmp';
fs.writeFileSync(tmp,doc.toString(),{flag:'wx',mode:0o600});
fs.renameSync(tmp,file);
JS
}

verify_hermes_profile() {
  local snapshots="$EVIDENCE/hermes-profile" source python
  python=$("$NODE" --input-type=module - "$HERE" "$STATE/assistant.json" <<'JS'
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const [here,file]=process.argv.slice(2);
const {hermesPythons}=await import(pathToFileURL(path.join(here,'../notebook/core/runtime.mjs')));
const {pythons}=hermesPythons(JSON.parse(fs.readFileSync(file,'utf8')));
if(pythons[0])console.log(pythons[0]);
JS
  ) || fail "could not find the installed Hermes Python"
  [ -n "$python" ] || fail "the installed Hermes has no Python for the strict profile reader"
  source="$snapshots/reader"
  git -c advice.detachedHead=false clone -q --depth 1 --branch v0.23.5 https://github.com/NousResearch/hermes-agent.git "$source" >&2 ||
    fail "could not obtain the Hermes v0.23.5 strict reader"
  [ "$(git -C "$source" rev-parse HEAD)" = a428f5344f777ccafe389c79d5b09384abef1437 ] ||
    fail "the Hermes v0.23.5 reader commit changed"
  mkdir -p "$snapshots/merge-home" "$snapshots/merge-workspace" || fail "could not prepare the merge-key profile"
  cat >"$snapshots/merge-home/config.yaml" <<'YAML'
choices: &choices {enabled: [proof-owner-first, proof-owner-second], disabled: [godspeed-headache, proof-owner-opt-out]}
plugins:
  <<: *choices
YAML
  cp "$snapshots/merge-home/config.yaml" "$snapshots/merge-before.yaml"
  "$NODE" "$HERE/../notebook/scripts/repair-hermes-plugin-selection.mjs" "$snapshots/merge-home" ||
    fail "early repair rejected the healthy merge-key profile"
  cmp "$snapshots/merge-before.yaml" "$snapshots/merge-home/config.yaml" ||
    fail "early repair rewrote the healthy merge-key profile"
  cp "$snapshots/merge-home/config.yaml" "$snapshots/merge-repaired.yaml"
  GODSPEED_WORKSPACE="$snapshots/merge-workspace" "$NODE" "$HERE/../notebook/scripts/wire-assistant.mjs" "$snapshots/merge-home" >&2 ||
    fail "wiring rejected the healthy merge-key profile"
  cp "$snapshots/merge-home/config.yaml" "$snapshots/merge-wired.yaml"
  # Replay the writer from the failed public line against a separate home. A
  # column-zero comment ends its plugins scan before the existing enabled list.
  local historical="$snapshots/historical" writer=16fb948d547d449c6e8caef6d2a54ace51171179
  mkdir -p "$historical/kit" "$historical/home" "$historical/workspace" ||
    fail "could not prepare the historical Hermes writer replay"
  curl -fsSL --max-time 120 "https://codeload.github.com/MichaelZelbel/godspeed-mission-control/tar.gz/$writer" -o "$historical/product.tar.gz" &&
    tar -xzf "$historical/product.tar.gz" --strip-components=1 -C "$historical/kit" ||
    fail "could not obtain the historical Hermes writer"
  cat >"$historical/home/config.yaml" <<'YAML'
plugins:
  clone_timeout_seconds: 300
# Catalog settings
  enabled: [proof-owner-first, proof-owner-second]
  disabled: [godspeed-headache, proof-owner-opt-out]
YAML
  cp "$historical/home/config.yaml" "$snapshots/historical-before.yaml"
  GODSPEED_WORKSPACE="$historical/workspace" "$NODE" "$historical/kit/notebook/scripts/wire-assistant.mjs" "$historical/home" >&2 ||
    fail "could not replay the historical Hermes writer"
  cp "$historical/home/config.yaml" "$snapshots/historical-after.yaml"
  (cd "$source" && "$python" - "$snapshots" <<'PY'
from pathlib import Path
import sys
import tempfile
from pm.plugins_state import read_home_selection

snapshots = Path(sys.argv[1])
with tempfile.TemporaryDirectory(dir=snapshots) as scratch:
    home = Path(scratch)
    profile = home / "config.yaml"
    profile.write_bytes((snapshots / "historical-before.yaml").read_bytes())
    assert read_home_selection(home)["plugins"]["enabled"] == ["proof-owner-first", "proof-owner-second"]
    profile.write_bytes((snapshots / "historical-after.yaml").read_bytes())
    try:
        read_home_selection(home)
    except ValueError as error:
        assert "could not parse plugin selection" in str(error)
        assert "duplicate key" in str(error.__cause__) and '"enabled"' in str(error.__cause__)
    else:
        raise AssertionError("the historical writer did not introduce duplicate enabled keys")
    print("Historical replay: strict-valid input, public wiring write, duplicate enabled key, strict reader rejection")
    for phase in ("before-repair", "before-speech", "after-speech", "after-wiring",
                  "merge-before", "merge-repaired", "merge-wired"):
        profile.write_bytes((snapshots / (phase + ".yaml")).read_bytes())
        plugins = read_home_selection(home)["plugins"]
        assert plugins["enabled"][:2] == ["proof-owner-first", "proof-owner-second"], phase
        assert {"godspeed-headache", "proof-owner-opt-out"} <= set(plugins["disabled"]), phase
        print(f"Hermes v0.23.5 strict parse {phase}: ordered opt-ins and both opt-outs preserved")
        if phase == "merge-wired":
            assert "godspeed-reply" in plugins["enabled"], phase
            assert "godspeed-headache" not in plugins["enabled"], phase
PY
  ) >&2 || fail "Hermes v0.23.5 did not preserve the explicit choices at every installer boundary"
}
