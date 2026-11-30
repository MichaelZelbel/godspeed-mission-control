# Sourced by the two native journeys that exercise the fresh and upgrade boundaries.
prepare_hermes_profile_evidence() {
  mkdir -m 700 "$EVIDENCE/hermes-profile" || fail "could not start the Hermes profile evidence"
}

verify_hermes_profile() {
  local snapshots="$EVIDENCE/hermes-profile" source python
  # The installed launcher can use a separate dependency runtime. Give the
  # pinned reader its own YAML dependency so interpreter discovery cannot pick
  # a Python that starts Hermes but cannot load the profile parser.
  python3 -m venv "$snapshots/reader-venv" ||
    fail "could not create the Hermes reader environment"
  python="$snapshots/reader-venv/bin/python"
  "$python" -m pip --disable-pip-version-check install --no-cache-dir 'ruamel.yaml==0.18.16' >&2 ||
    fail "could not install the strict reader's YAML dependency"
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
import json
from pathlib import Path
import sys
import tempfile
from pm.plugins_state import read_home_selection

# Project only scenario choices and the expected product selections into the
# Actions log. Positions come from the strict reader's full lists.
proof_plugins = {"proof-owner-first", "proof-owner-second", "proof-owner-opt-out",
                 "godspeed-headache", "godspeed-reply"}

def print_selection(phase, plugins):
    evidence = {"phase": phase, "strict_parse": "accepted"}
    for selection in ("enabled", "disabled"):
        evidence[selection] = [
            {"plugin": plugin, "position": position}
            for position, plugin in enumerate(plugins.get(selection, []), start=1)
            if plugin in proof_plugins
        ]
    print("Hermes profile evidence " + json.dumps(evidence))

snapshots = Path(sys.argv[1])
with tempfile.TemporaryDirectory(dir=snapshots) as scratch:
    home = Path(scratch)
    profile = home / "config.yaml"
    profile.write_bytes((snapshots / "historical-before.yaml").read_bytes())
    plugins = read_home_selection(home)["plugins"]
    assert plugins["enabled"] == ["proof-owner-first", "proof-owner-second"]
    print_selection("historical-before", plugins)
    profile.write_bytes((snapshots / "historical-after.yaml").read_bytes())
    try:
        read_home_selection(home)
    except ValueError as error:
        assert "could not parse plugin selection" in str(error)
        assert "duplicate key" in str(error.__cause__) and '"enabled"' in str(error.__cause__)
    else:
        raise AssertionError("the historical writer did not introduce duplicate enabled keys")
    print("Historical replay: strict-valid input, public wiring write, duplicate enabled key, strict reader rejection")
    print("Hermes profile evidence " + json.dumps({
        "phase": "historical-after",
        "strict_parse": "rejected",
        "reason": "duplicate enabled key",
    }))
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
        print_selection(phase, plugins)
PY
  ) >&2 || fail "Hermes v0.23.5 did not preserve the explicit choices at every installer boundary"
}
