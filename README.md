<p align="center">
  <img src="https://raw.githubusercontent.com/juanibosco/prod-review/main/assets/images/hero1.png" alt="prod-review — production readiness audit plugin for Claude Code" width="840">
</p>

<h1 align="center">prod-review</h1>

<p align="center">
  <strong>The production-readiness audit plugin for Claude Code.</strong><br>
  Nine specialized agents run in parallel, each scoring one area against a shared contract.<br>
  One weighted overall score. One deterministic go-live gate. One phased action plan.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-000000.svg" alt="MIT License">
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-da7756.svg" alt="Claude Code plugin">
  <img src="https://img.shields.io/badge/stack-NestJS%20%C2%B7%20TypeORM%20%C2%B7%20CF%20%C2%B7%20GCP%20%C2%B7%20PM2-E0234E.svg" alt="Stack">
  <img src="https://img.shields.io/badge/scoring-deterministic-2ea44f.svg" alt="Deterministic scoring">
  <img src="https://img.shields.io/badge/areas-9%20parallel-7c5cff.svg" alt="9 parallel areas">
</p>

> **One audit. Nine agents. One gate.** A codebase can have clean architecture yet no tested rollback, or excellent security yet zero CI. `prod-review` measures each area independently, scores deterministically from evidence — not vibes — and tells you exactly what blocks launch and what can wait.

---

## Why

Most pre-launch checklists are spreadsheets someone fills in once and forgets. They don't read your code, they don't distinguish critical blockers from nice-to-haves, and they give no concrete evidence for the findings they claim.

`prod-review` is a different kind of reviewer. It fans out nine specialized agents — each an expert in their domain — against your actual repo. Every finding requires `path:line` evidence or must be explicitly reported as `not_configured`. Absent observability, missing load tests, and no CI are findings, not silently skipped. A deterministic Node.js script then recomputes every score from those findings, so the overall number never depends on a model summing correctly.

Stack-tuned for **NestJS / TypeORM / Cloudflare / GCP App Engine / PM2-Ubuntu**, where the most common pre-launch gaps are deployment gaps (no tested rollback, no graceful shutdown, running as root) not code quality gaps.

## Install

### 1. Required — `claude-db` (hard dependency)

`claude-db` is the only hard dependency and auto-installs with `prod-review`. You need its marketplace registered first:

```text
claude plugin marketplace add Hainrixz/claude-db
claude plugin marketplace add juanibosco/prod-review
claude plugin install prod-review@juanibosco
```

### 2. Optional — `cyber-neo` (Security area)

The Security agent soft-invokes `cyber-neo` if it is installed, giving you a deeper OWASP-aligned analysis. Without it the agent performs its own security review and notes `skillUsed: false`.

```text
# Install if you have access (MIT, by mhenry)
claude plugin marketplace add mhenry/cyber-neo
claude plugin install cyber-neo@mhenry
```

### 3. Optional — `engineering:*` skills (Anthropic)

Several agents soft-invoke Anthropic's built-in engineering skills when available:

| Skill | Used by area |
|-------|-------------|
| `engineering:architecture` | Code & arch |
| `engineering:testing-strategy` | Testing |
| `engineering:incident-response` | Observability |
| `engineering:deploy-checklist` | CI/CD |
| `engineering:documentation` | Documentation |

These ship with Claude Code and require no separate install step. If your installation doesn't include them, every affected agent falls back to its own analysis and records `skillUsed: false` in the result — the audit still runs and scores correctly.

### Minimum install (Data area only)

If you only want the hard-dependency path:

```text
claude plugin marketplace add Hainrixz/claude-db
claude plugin marketplace add juanibosco/prod-review
claude plugin install prod-review@juanibosco
```

All nine areas run regardless of which optional skills are installed. The `skillUsed` flag in each area's result tells you which path was taken.

## Usage

```text
/prod-review:audit                    # full audit of the current repo
/prod-review:audit --area <key>       # re-run one area, update its block in today's report
/prod-review:audit --execute          # allow the load agent to run a real load test
```

All agents are **read-only** by default. Only `--execute` enables outbound traffic, and only against staging/preview hosts. See [Load testing policy](#load-testing---execute-policy).

### Per-area examples

Run the full suite once, then re-run individual areas as you fix things:

```text
# You refactored the DDD layer — re-score architecture only
/prod-review:audit --area code

# You added migrations and fixed bigint signedness — re-score data model
/prod-review:audit --area data

# You rotated secrets and added rate limiting — re-score security
/prod-review:audit --area sec

# You added controller tests and wired up a real-DB test suite — re-score testing
/prod-review:audit --area test

# You want to check load readiness; run a real test against staging
LOADTEST_TARGET_URL=https://api.staging.myapp.com /prod-review:audit --area load --execute

# You added Sentry, structured logging, and a /metrics endpoint — re-score observability
/prod-review:audit --area obs

# You added a GitHub Actions pipeline — re-score CI/CD
/prod-review:audit --area cicd

# You updated the README, added ADRs, and fixed the OpenAPI spec — re-score docs
/prod-review:audit --area docs

# You added a rollback runbook, graceful shutdown, and a readiness probe — re-score deployment
/prod-review:audit --area deploy
```

Each re-run replaces only that area's block in today's `docs/prod-readiness/YYYY-MM-DD.md` and recomputes overall + gate. Other areas are preserved.

## Nine areas, one gate

The audit covers nine areas with weights that sum to 100. A deterministic script — not the model — computes each score and the overall:

| Area | Key | Weight | Reuses (soft-invoke if installed) |
|------|-----|-------:|-----------------------------------|
| Code & arch | `code` | 15 | `engineering:architecture`, `code-review`, `tech-debt` |
| Data model | `data` | 12 | `claude-db:audit` (**hard dependency**) |
| Security | `sec` | 15 | `cyber-neo` (MIT) |
| Testing | `test` | 12 | `engineering:testing-strategy` |
| Stress / load | `load` | 8 | own — readiness, optional `--execute` |
| Observability | `obs` | 10 | `engineering:incident-response` (partial) |
| CI/CD | `cicd` | 10 | `engineering:deploy-checklist` |
| Documentation | `docs` | 6 | `engineering:documentation` |
| Deployment/infra | `deploy` | 12 | own — CF / App Engine / PM2, health, rollback, backups, cutover |

> **CI/CD ≠ Deployment.** Pipeline health and deploy-target health are separate areas with separate scores.

### Go-live gate

| Result | Condition |
|--------|-----------|
| **NO-GO** | Any `critical` finding anywhere |
| **GO** | Overall ≥ 80 and no `high` findings |
| **GO-WITH-RISKS** | Everything else |

The gate is evaluated from the findings directly — no model involved.

## How it works

Three deterministic steps:

1. **Inventory once.** `scripts/repo_inventory.py` walks the repo and writes `.prod-review/inventory.json` — stack signals, dependency flags, file counts, capped file list. No agent re-walks the tree.

2. **Fan out.** Nine agents run in parallel (≤7 concurrency), each receiving the inventory snapshot, the scoring contract, and the evidence rule. Heavy areas (`code`, `sec`, `deploy`) use a strong model; the rest use Sonnet. Each returns one JSON object matching `area-result.schema.json`.

3. **Aggregate deterministically.** `scripts/aggregate.mjs` recomputes every area score from its findings' severities — it never trusts the model's self-reported number — computes `overall = round(Σ score×weight / Σ weight)`, applies the gate, and renders the phased plan.

## Scoring rubric

Start at 100, subtract per finding, clamp to [0, 100]:

| Severity | Deduction | Meaning |
|----------|----------:|---------|
| `critical` | 25 | Go-live blocker; unsafe in prod |
| `high` | 12 | Serious; fix before/just after launch |
| `medium` | 5 | Should fix; not launch-blocking |
| `low` | 2 | Minor / hygiene |
| `info` | 0 | Observation, no deduction |

## Evidence rule

Every finding carries one of three evidence statuses:

- **`found`** — real artifact; `evidence` must be `path:line` or a quoted config key.
- **`not_configured`** — the thing is absent (no load tests, no dashboards, no rollback runbook). This is itself a finding, usually `medium`/`high`, scored accordingly. `evidence` is `"NO EVIDENCE FOUND"`.
- **`not_applicable`** — genuinely N/A for this stack; no deduction.

Absent artifacts are **never skipped, never invented**. A repo with no load tests gets a `not_configured` finding in the load area, not a pass.

## Phased plan

Every finding lands in one of four phases, ordered so blockers are clear and quick wins surface first:

- **Phase 0 — Blockers (pre-launch):** all `critical` + any `high` tagged phase 0.
- **Phase 1 — Hardening (launch week):** remaining `high`.
- **Phase 2 — Should-fix (first month):** `medium`.
- **Phase 3 — Backlog:** `low` and `info`.

Within each phase, items are sorted by severity then effort (S → M → L).

## Output

Two files per run:

```text
docs/prod-readiness/YYYY-MM-DD.md           # human report (versionable, diffable)
docs/prod-readiness/YYYY-MM-DD.results.json # machine state (enables --area re-run)
```

`docs/prod-readiness/` is intentionally **not gitignored** — dated reports are useful artifacts to version and diff over time. The transient `.prod-review/` dir (inventory, per-area JSON, load test artifacts) is gitignored.

## Single-area re-run

After fixing a critical finding, re-run only that area:

```text
/prod-review:audit --area deploy
```

This replaces only the `deploy` block in today's report and recomputes overall + gate. All other area scores are preserved from the machine-state file. Useful for tightening one area before re-running the full suite.

## Reuse model

The suite owns its agents and prompts. It declares a hard `dependencies` link only to **`claude-db`** (a genuinely-published plugin), which auto-installs. Every other skill (`cyber-neo`, `engineering:*`) is **soft-invoked**: an agent uses it if installed on the user's machine, otherwise analyzes directly and notes `skillUsed: false`. This keeps the suite portable and self-contained while benefiting from those skills where present.

The `claude-db` dependency is declared **unversioned** (bare) on purpose: pinned semver ranges resolve against upstream git tags named `claude-db--v<ver>`, which we do not control. An unmatched tag would disable this plugin. Revisit pinning once `claude-db` tags releases with that convention.

## Load testing (`--execute`) policy

Running real load against a live system is the only outward-facing, potentially disruptive action in the suite. It is gated:

- **Opt-in only:** requires both `--execute` and `LOADTEST_TARGET_URL`. Default mode is readiness-only — static review + generated k6/artillery script, no traffic.
- **Staging/preview hosts only:** the target must match `*.staging.*`, `*staging*`, `*-preview.*`, `*.preview.*`, `*.workers.dev`, or `localhost`. Anything else is refused.
- **Prod needs double confirmation:** a non-staging target only runs with `LOADTEST_ALLOW_PROD=1` **and** two explicit user confirmations.
- **Creds via env only:** `LOADTEST_AUTH_TOKEN`, etc. — never from the repo, never logged, never written to artifacts.
- **Default intensity:** 200 VUs / 5m. Override with `LOADTEST_VUS` / `LOADTEST_DURATION`.
- **Artifacts:** results land in `.prod-review/loadtest/` (gitignored). A blocked or skipped run is reported as a `not_configured` finding, not silently passed.

## Project structure

```text
.claude-plugin/          plugin.json + marketplace.json
commands/
  audit.md               ← /prod-review:audit orchestrator
agents/                  one agent per area (code, data, sec, test, load, obs, cicd, docs, deploy)
skills/
  production-readiness-review/
    SKILL.md             spine skill (areas, weights, contract, rubric)
    references/
      area-result.schema.json   shared contract every agent must return
      report-template.md        report structure reference
scripts/
  aggregate.mjs          deterministic scorer + report renderer
  repo_inventory.py      one-shot stack snapshot fed to all agents
docs/prod-readiness/     dated audit reports (versionable; not gitignored)
.gitignore               .prod-review/ gitignored (transient); docs/ not
```

## Attribution

`prod-review` is original work. It reuses three external skills — one as a hard dependency, two as optional enhancements — without copying their prompts, branding, or scoring logic.

| Plugin / skill | Author | License | Role in this suite |
|---|---|---|---|
| [`claude-db`](https://github.com/Hainrixz/claude-db) | Enrique Rocha ([tododeia.com](https://tododeia.com)) | MIT | **Hard dependency.** Powers the Data model area via `claude-db:audit`. Auto-installs with this plugin. |
| `cyber-neo` | mhenry | MIT | **Soft-invoked.** Security agent calls it when installed; falls back to own analysis otherwise. |
| `engineering:architecture`, `engineering:testing-strategy`, `engineering:incident-response`, `engineering:deploy-checklist`, `engineering:documentation` | Anthropic | — | **Soft-invoked.** Five agents use the matching Anthropic skill when available; fall back to own analysis otherwise. |

## About

Built by **[juanibosco](https://github.com/juanibosco/prod-review)** — MIT-licensed, built for teams running NestJS on Cloudflare and GCP who need a repeatable, evidence-backed pre-launch audit they can version and diff over time.

Issues and PRs welcome.

## License

[MIT](LICENSE)
