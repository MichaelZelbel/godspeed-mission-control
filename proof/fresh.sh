#!/usr/bin/env bash
# A stranger's fresh Linux install of the commit: the line, the first goal, a note, a chat with an AI connected in Settings.
SCENARIO=fresh-install
. "$(dirname "$0")/scenario-lib.sh"
scenario_arguments "$@"
fresh_evidence; install_paths
install_the_stage_line "$EVIDENCE/trace.log"
need_node
want=$(json_value "$RAW_FILE" productCommit) || fail "the stage names no commit"
got=$(cat "$RUNTIME/version"); [ "$got" = "$want" ] || fail "it runs $got, the stage names $want"
grep -qF "KB_BRANCH=42c25fa5019a1e37ee518be89b511cf06f1bcf92" "$EVIDENCE/trace.log" || fail "the installer did not use the shared installer v2.21"
answers() { curl -fsS "http://127.0.0.1:$NOTEBOOK_PORT/health" >/dev/null 2>&1; }
wait_for 120 "the notebook to answer" answers || fail "the notebook does not answer"
post() { curl -sS -o "$3" -w '%{http_code}' --max-time 300 -X POST -H 'Content-Type: application/json' --data-binary "$2" "http://127.0.0.1:$NOTEBOOK_PORT$1"; }
[ "$(post /api/setup '{"goal":"Walk every morning","timezone":"Europe/Berlin","delivery":"notebook"}' "$EVIDENCE/setup.json")" = 200 ] || fail "the first goal was refused: $(cut -c1-200 "$EVIDENCE/setup.json")"
printf '%s\n' '{"title":"Meine erste Notiz","content":"Grüße aus Berlin"}' >"$EVIDENCE/note.json"
notebook_cli record save notes "$EVIDENCE/note.json" >&2 || fail "a note could not be saved"
notebook_cli export "$EVIDENCE/export.json" >&2 && grep -q 'Grüße aus Berlin' "$EVIDENCE/export.json" || fail "the note is not in the export"
sed "s#^const base=.*#const base='http://127.0.0.1:$NOTEBOOK_PORT';#" docker/full-candidate/test-chat-ai.mjs >"$EVIDENCE/chat.mjs"
sed -i 's#^const say=async.*#const say=async(conversation,more={})=>{const r=await post("/api/functions/conversation-chat",{message:"A wholly invented message.",conversation_id:conversation,request_id:randomUUID(),...more});console.log("ANSWER "+r.status+" "+JSON.stringify(r.body).slice(0,1500)+" ASKED "+JSON.stringify([first.seen,second.seen].map(l=>l.map(x=>[x.model,x.refused]))));return r.body;};#' "$EVIDENCE/chat.mjs"
diagnose() {
  say "---- diagnosis"; curl -sS "http://127.0.0.1:$NOTEBOOK_PORT/api/chat/options" | cut -c1-1500 >&2; echo >&2
  curl -sS "http://127.0.0.1:$NOTEBOOK_PORT/api/provider" | cut -c1-600 >&2; echo >&2
  json_value "$STATE/assistant.json" executable >&2; assistant_home; ls -la "$HERMES" "$HERMES/logs" >&2
  grep -v -i "key\|token\|secret" "$HERMES/config.yaml" | head -90 >&2
  for l in "$HERMES"/logs/*.log; do say "== $l"; tail -n 40 "$l" | cut -c1-400 >&2; done
  journalctl --user -n 120 --no-pager -o cat 2>/dev/null | cut -c1-300 >&2; sudo journalctl -u 'godspeed*' -u 'hermes*' -n 120 --no-pager -o cat 2>/dev/null | cut -c1-300 >&2
  systemctl --user list-units --all --no-pager 2>/dev/null | grep -i "hermes\|godspeed" >&2; ps aux | grep -i "hermes\|supervise\|native" | grep -v grep | cut -c1-200 >&2
}
"$NODE" "$EVIDENCE/chat.mjs" >&2 || { diagnose; fail "the chat did not answer with the AI connected in Settings"; }
[ -x "$HOME/.local/bin/godspeed-notebook" ] || fail "the command godspeed-notebook is not there"
(cd / && "$HOME/.local/bin/godspeed-notebook" addon list >"$EVIDENCE/addons.txt" 2>&1) || fail "godspeed-notebook addon list failed: $(tail -n 2 "$EVIDENCE/addons.txt")"
pass "the line installed ${got:0:12} with the shared installer v2.21; first goal, note, chat with two connected AIs and the command godspeed-notebook work"
