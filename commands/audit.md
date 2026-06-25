---
description: Run a parallel production-readiness audit (9 areas) and produce a dated, scored, phased report.
argument-hint: "[--area <key>] [--execute] [path]"
---

# /prod-review:audit — orchestrator

You are orchestrating a production-readiness audit. Areas, weights, the scoring
contract, severity rubric, evidence rule, and aggregation logic all live in the
**`production-readiness-review`** skill — load it first and treat it as the source of truth.

## Arguments
- `path` (optional) — repo root. Default: current working directory.
- `--area <key>` — run a single area only (`code|data|sec|test|load|obs|cicd|docs|deploy`)
  and update just that area's block in the latest dated report.
- `--execute` — allow the **load** agent to run a real load test, subject to its safety
  policy (staging/preview targets only; prod needs `LOADTEST_ALLOW_PROD=1` + double-confirm;
  creds via `LOADTEST_*` env; default 200 VUs / 5m via `LOADTEST_VUS`/`LOADTEST_DURATION`).
  Requires `LOADTEST_TARGET_URL`; absent it, the load area stays readiness-only. Surface the
  agent's target+intensity confirmation to the user before it fires.

## Steps

1. **Inventory once.** Run `python "${CLAUDE_PLUGIN_ROOT}/scripts/repo_inventory.py" <path>`.
   This writes `.prod-review/inventory.json`. Do NOT let agents re-walk the tree —
   pass them this snapshot path.

2. **Fan out.** Launch one subagent per area, in parallel, using the matching
   `agents/<key>.md`. Concurrency ceiling is **7** — if running all 9, group the two
   lightest (`docs`+`obs`, or `docs`+`cicd`) into combined launches, or run 7 then 2.
   Heavy areas (`code`, `sec`, `deploy`) use the strong model per their frontmatter;
   the rest use Sonnet. Give every agent:
   - the inventory snapshot path,
   - its area key + weight,
   - the scoring contract + evidence rule (from the skill),
   - the `--execute` flag state for `load`.
   With `--area`, launch only that one.

3. **Collect.** Each agent returns a single JSON object matching
   `skills/production-readiness-review/references/area-result.schema.json`. Write each to
   `.prod-review/results/<key>.json` (e.g. `.prod-review/results/sec.json`). If one is
   malformed or missing required fields, re-run that area once.

4. **Aggregate deterministically.** Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/aggregate.mjs"`. This script — NOT the model —
   recomputes each area score from its findings' severities (rubric), computes
   `overall = round(Σ score×weight / Σ weight)`, applies the go-live gate, builds the
   four-phase plan, and renders the report. Do not hand-sum; trust the script. The
   `production-readiness-review` skill defines the contract the script enforces; read it if
   a result is rejected so you can fix the offending agent output and re-run.

5. **Artifact.** The script writes `docs/prod-readiness/YYYY-MM-DD.md` plus a machine-state
   `YYYY-MM-DD.results.json`. For a single area, write the new `.prod-review/results/<key>.json`
   then run `node "${CLAUDE_PLUGIN_ROOT}/scripts/aggregate.mjs" --area <key>` — it reloads the
   day's persisted state, swaps just that area, and recomputes overall + gate.

6. **Summarize to the user:** overall score, gate verdict, count of Phase 0 blockers,
   and the report path. Keep it short — the detail is in the file.

## Evidence discipline (enforce on every agent)
Agents must never invent. Absent artifacts (no load tests, no dashboards, no rollback
runbook) are reported as `not_configured` findings and scored down — not skipped, not
hallucinated.
