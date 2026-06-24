#!/usr/bin/env python3
"""
repo_inventory.py — single source-of-truth snapshot for the prod-review suite.

Runs ONCE in the orchestrator. Every area agent reads the emitted snapshot
(.prod-review/inventory.json) instead of re-walking the tree. Stack detection is
tuned for the webuuq stack (NestJS / TypeORM / Cloudflare / GCP / PM2-Ubuntu) but
degrades gracefully on any repo.

Usage:
    python scripts/repo_inventory.py [repo_root] [--out .prod-review/inventory.json]

Read-only. Never mutates the repo. Emits ISO-8601 UTC timestamps.
"""

import argparse
import json
import os
import re
import subprocess
from datetime import datetime, timezone

IGNORE_DIRS = {".git", "node_modules", "dist", "build", "coverage", ".next",
               ".turbo", "vendor", ".venv", "__pycache__", ".prod-review"}

# filename / glob signals -> stack or capability marker
SIGNAL_FILES = {
    "nestjs":       ["nest-cli.json"],
    "cloudflare":   ["wrangler.toml", "wrangler.json", "wrangler.jsonc"],
    "gcp_appengine":["app.yaml", "app.yml"],
    "gcp_cloudbuild":["cloudbuild.yaml", "cloudbuild.yml"],
    "pm2":          ["ecosystem.config.js", "ecosystem.config.cjs"],
    "docker":       ["Dockerfile", "docker-compose.yml", "docker-compose.yaml"],
    "ci_github":    [".github/workflows"],
    "ci_gitlab":    [".gitlab-ci.yml"],
    "load_k6":      ["k6.js"],
    "load_artillery":["artillery.yml", "artillery.yaml"],
    "docs":         ["README.md", "docs"],
    "env_example":  [".env.example", ".env.sample"],
}

# package.json dependency substrings -> capability marker
DEP_SIGNALS = {
    "nestjs": ["@nestjs/core"],
    "typeorm": ["typeorm"],
    "prisma": ["prisma", "@prisma/client"],
    "testing_jest": ["jest", "@nestjs/testing"],
    "testing_e2e": ["supertest", "@playwright/test", "cypress"],
    "load_k6": ["k6"],
    "load_artillery": ["artillery"],
    "obs_sentry": ["@sentry/node", "@sentry/nestjs"],
    "obs_otel": ["@opentelemetry/api", "@opentelemetry/sdk-node"],
    "obs_datadog": ["dd-trace"],
    "obs_prometheus": ["prom-client", "@willsoto/nestjs-prometheus"],
    "obs_pino": ["pino", "nestjs-pino"],
    "cloudflare": ["wrangler", "@cloudflare/workers-types"],
}


def run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=15).stdout.strip()
    except Exception:
        return ""


def walk(root):
    files = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in IGNORE_DIRS]
        for fn in filenames:
            rel = os.path.relpath(os.path.join(dirpath, fn), root).replace("\\", "/")
            files.append(rel)
    return files


def detect(root, files):
    fileset = set(files)
    present = lambda p: p in fileset or any(f == p or f.startswith(p + "/") for f in files)

    signals = {}
    for marker, names in SIGNAL_FILES.items():
        signals[marker] = any(present(n) for n in names)

    # package.json dependency scan
    deps = {}
    pkg_path = os.path.join(root, "package.json")
    if os.path.isfile(pkg_path):
        try:
            with open(pkg_path, "r", encoding="utf-8") as fh:
                pkg = json.load(fh)
            all_deps = {}
            all_deps.update(pkg.get("dependencies", {}))
            all_deps.update(pkg.get("devDependencies", {}))
            joined = " ".join(all_deps.keys())
            for marker, needles in DEP_SIGNALS.items():
                deps[marker] = any(n in all_deps or re.search(re.escape(n), joined) for n in needles)
        except Exception:
            pass

    counts = {
        "spec_files": sum(1 for f in files if f.endswith(".spec.ts") or f.endswith(".test.ts")),
        "e2e_files": sum(1 for f in files if ".e2e-spec.ts" in f or "/e2e/" in f),
        "migration_files": sum(1 for f in files if "/migration" in f.lower() and (f.endswith(".ts") or f.endswith(".js"))),
        "entity_files": sum(1 for f in files if f.endswith(".entity.ts")),
        "controller_files": sum(1 for f in files if f.endswith(".controller.ts")),
        "total_files": len(files),
    }

    stack = {
        "framework": "nestjs" if (signals.get("nestjs") or deps.get("nestjs")) else "unknown",
        "orm": "typeorm" if deps.get("typeorm") else ("prisma" if deps.get("prisma") else "unknown"),
        "deploy_targets": [t for t in ["cloudflare", "gcp_appengine", "gcp_cloudbuild", "pm2", "docker"] if signals.get(t)],
        "ci": [c for c in ["ci_github", "ci_gitlab"] if signals.get(c)],
    }
    return signals, deps, counts, stack


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("repo_root", nargs="?", default=".")
    ap.add_argument("--out", default=".prod-review/inventory.json")
    args = ap.parse_args()

    root = os.path.abspath(args.repo_root)
    files = walk(root)
    signals, deps, counts, stack = detect(root, files)

    snapshot = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "repoRoot": root,
        "repoName": os.path.basename(root),
        "gitSha": run(["git", "-C", root, "rev-parse", "--short", "HEAD"]),
        "gitBranch": run(["git", "-C", root, "rev-parse", "--abbrev-ref", "HEAD"]),
        "stack": stack,
        "signals": signals,
        "deps": deps,
        "counts": counts,
        # Cap the file list so the snapshot stays cheap to feed to every agent.
        "files": sorted(files)[:5000],
    }

    out_path = os.path.join(root, args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(snapshot, fh, indent=2)
    print(out_path)


if __name__ == "__main__":
    main()
