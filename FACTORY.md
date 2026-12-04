# Factory operations

This application runs on a pinned Archon SDLC source. See
[factory/MIGRATION.md](factory/MIGRATION.md) for installing and upgrading it.

Shared workflow gates own every decision. Inspect a run's identity and status
before responding to a declared gate.

Project runtime scenarios: `harness/END-TO-END.md`.
Holdout scenarios: outside this repository, on the factory server only (`/home/godspeed-forge/holdouts/godspeed-mission-control/HOLDOUT.md`, with its
`judges/` beside it), passed to the loop and the manager as their `holdout` input. Since
2026-11-14 the factory runs on Codex, and Cole Medin's README says: "The fence is a Claude Code
hook. A factory running Codex or Pi has no fence: keep its holdout outside the repository and pass
that path as the `holdout` input instead." The fence files stay for a switch back to Claude.
Ordinary checks: `python harness/ci.py`.

Record this application's tested source SHA, candidate, run IDs, coverage,
fresh-environment evidence and open integration limits here after testing.

## Open integration limits (2026-11-10, first trial)

- The notebook has no build-id endpoint, so `factory/runtime_host.py` and `harness/runtime.inputs.json`
  are not used yet; the app check follows `harness/RUNTIME.md` (passed as the loop's `runtime` input)
  and proves which code it ran by the checkout's `git rev-parse HEAD`.
- No holdout scenarios yet; the first trial issue is a test-tool change checked at light depth.
- The notebook's web pages need a frontend build and a whole install needs a throwaway machine;
  neither is covered by the journeys yet.

Holdout agents on Codex: this factory's manager runs on Codex, which cannot run the workflow's inline
`holdout-verifier` and `holdout-writer` agents, so it runs `godspeed-forge holdout verify` and
`godspeed-forge holdout write` (`--scenarios <the holdout input> --brief-file <dispatch text>`, see
`factory/WORKFLOW_POLICY.md` of the Forge), never `claude`. The scenarios are read only by the Codex process
that command starts. If it exits with 3 (Codex has reported its usage limit), report the scenarios as not
run, never as passed, and never fall back to Claude.

Hidden scenarios run once per release candidate: laps never get the `holdout` input, and the manager runs
the scenarios only on the commit its `holdout_run` input names (a full commit SHA; `none` means run none this
pass, and it never re-runs a commit it was handed before). `godspeed-forge holdout verify` takes that commit
as `--commit <holdout_run>` and refuses a second run of the same scenarios on the same commit (exit 4). If the
shared setup every scenario needs fails (building or starting the app, the browser, a fixture or a login),
stop at once and report every remaining scenario INCOMPLETE with that one cause. To have a commit checked,
run `python factory/consumer.py holdouts request <ref>`.
