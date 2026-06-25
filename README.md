# Production Readiness Review (prod-review)

A Claude Code **plugin** that runs a parallel, multi-area production-readiness audit of a
repo and produces a single weighted score plus a phased go-live plan. Tuned for the webuuq
stack: **NestJS / TypeORM / Cloudflare / GCP App Engine / PM2-Ubuntu**.

## How it works

```
/prod-review:audit
  → repo_inventory.py runs once  → .prod-review/inventory.json (shared snapshot)
  → 9 area agents run in parallel (≤7 concurrency), each returns the SAME contract
  → production-readiness-review skill aggregates → weighted score + go-live gate + phases
  → docs/prod-readiness/YYYY-MM-DD.md  (dated, diffable artifact)
```

### Areas & weights (sum 100)
| Area | Key | Weight | Reuses (soft-invoke if installed) |
|------|-----|-------:|-----------------------------------|
| Code & arch | `code` | 15 | `engineering:architecture`, `code-review`, `tech-debt` |
| Data model | `data` | 12 | `claude-db:audit` (**hard dependency**) |
| Security | `sec` | 15 | `cyber-neo` (MIT) |
| Testing | `test` | 12 | `engineering:testing-strategy` |
| Stress / load | `load` | 8 | own — readiness, optional `--execute` |
| Observability | `obs` | 10 | `engineering:incident-response` (partial) |
| CI/CD (pipeline) | `cicd` | 10 | `engineering:deploy-checklist` |
| Documentation | `docs` | 6 | `engineering:documentation` |
| Deployment/infra | `deploy` | 12 | own — CF / App Engine / PM2, health, rollback, backups, cutover |

> **CI/CD ≠ Deployment.** Pipeline and deploy-target are separate areas.

## Reuse model (important)

The suite **owns** its agents and prompts. It declares a hard `dependencies` link to only
**`claude-db`** (a genuinely-published plugin in the `claude-db` marketplace), which
auto-installs. Every other reused skill (`cyber-neo`, the `engineering:*` skills) is
**soft-invoked**: an agent calls it *if it is installed on the user's machine*, otherwise it
performs the analysis directly and sets `"skillUsed": false`. This keeps the suite portable
and self-contained while still benefiting from those skills where present, with attribution.

### Cross-marketplace dependency
`claude-db` lives in a different marketplace, so `marketplace.json` lists it in
`allowCrossMarketplaceDependenciesOn`. The dependency is declared **unversioned** (bare) on
purpose: pinned semver ranges resolve against upstream git tags named `claude-db--v<ver>`,
which we do not control — an unmatched tag would disable this plugin. Revisit pinning only
once `claude-db` tags releases with that convention.

## The scoring contract
Every agent returns one JSON object matching
[`area-result.schema.json`](skills/production-readiness-review/references/area-result.schema.json):
weighted score, findings with severity + **evidence** (`path:line` or the literal
`NO EVIDENCE FOUND`), effort, and phase. Absent artifacts (no load tests, no rollback) are
reported as `not_configured` and scored down — never invented, never silently passed.

Scoring is **deterministic**: `scripts/aggregate.mjs` recomputes every area score from its
findings' severities (critical −25, high −12, medium −5, low −2), so the overall number does
not depend on the model doing arithmetic. It also applies the go-live gate (any critical →
NO-GO) and writes both `docs/prod-readiness/<date>.md` and a `<date>.results.json` that lets
`--area <key>` re-score a single area without re-running the rest.

## Usage
```bash
/prod-review:audit                 # full audit of the cwd
/prod-review:audit --area sec      # re-run only Security; update that block in today's report
/prod-review:audit --execute       # allow the load agent to run a real test (needs LOADTEST_TARGET_URL)
```

### Load testing (`--execute`) — safety policy
Running real load against a live system is the suite's only outward-facing, potentially
disruptive action, so it is gated:

- **Opt-in only:** needs both `--execute` and `LOADTEST_TARGET_URL`. Default is readiness
  (static review + generated k6/artillery script, no traffic).
- **Staging/preview targets only:** the host must match `*.staging.*`, `*staging*`,
  `*-preview.*`, `*.preview.*`, `*.workers.dev`, or `localhost`. Anything else is refused.
- **Prod needs double-confirm:** a non-staging target runs only with `LOADTEST_ALLOW_PROD=1`
  **and** two explicit user confirmations. Otherwise it refuses.
- **Confirm before firing:** the agent echoes target + intensity and waits for go-ahead.
- **Creds via env only** (`LOADTEST_*`, e.g. `LOADTEST_AUTH_TOKEN`) — never from the repo,
  never logged, never written to artifacts.
- **Intensity:** default 200 VUs over 5m, override with `LOADTEST_VUS` / `LOADTEST_DURATION`.
- **Artifacts:** results land in `.prod-review/loadtest/` (gitignored); a blocked run is
  reported as a `not_configured` finding, not skipped.

## Local development
```bash
/plugin marketplace add .    # register this repo as a local marketplace
# iterate on agents in .claude/agents/ then migrate into agents/ — delete the local copy,
# since a local .claude/agents/<name> shadows the plugin's agent of the same name.
```

## Install (teammates)
```bash
claude plugin marketplace add juanibosco/prod-review
claude plugin install prod-review@juanibosco
# claude-db auto-installs as a dependency, provided the user has the claude-db
# marketplace added (named exactly "claude-db").
```

## Status / TODO
- [x] Marketplace `name` = `juanibosco`, repo = `juanibosco/prod-review`, single-repo layout.
- [x] Load-test `--execute` policy: staging/preview only, prod double-confirm, env-only creds, 200 VU / 5m default.
- [ ] Confirm `claude-db` marketplace name on teammates' machines matches `claude-db`.
- [ ] End-to-end dry-run against a real NestJS repo.

## Attribution
- `claude-db` — Enrique Rocha (dependency).
- `cyber-neo` — mhenry, MIT (soft-invoked).
- `engineering:*` — Anthropic skills (soft-invoked where installed).
