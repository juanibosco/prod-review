#!/usr/bin/env node
/**
 * aggregate.mjs — deterministic scorer + report renderer for the prod-review suite.
 *
 * The spine skill describes the math; this script IS the math, so the overall score
 * never depends on the model summing correctly. Each area score is RECOMPUTED from its
 * findings' severities via the rubric — the agent only has to produce findings.
 *
 * Inputs: a directory of per-area result JSONs (default .prod-review/results/<key>.json),
 * each matching skills/production-readiness-review/references/area-result.schema.json.
 *
 * Usage:
 *   node scripts/aggregate.mjs [resultsDir] [--out-dir docs/prod-readiness] [--date YYYY-MM-DD]
 *   node scripts/aggregate.mjs --area sec        # re-run: replace one area, re-render today's report
 *
 * Writes:  <out-dir>/<date>.md            (human report)
 *          <out-dir>/<date>.results.json  (machine state, enables single-area re-run)
 * Read-only on the repo otherwise. Exits non-zero on contract violations.
 */

import fs from 'node:fs';
import path from 'node:path';

// --- canonical areas (single source of truth; weights MUST sum to 100) ---
const AREAS = [
  { key: 'code',   area: 'Code & arch',      weight: 15 },
  { key: 'data',   area: 'Data model',       weight: 12 },
  { key: 'sec',    area: 'Security',         weight: 15 },
  { key: 'test',   area: 'Testing',          weight: 12 },
  { key: 'load',   area: 'Stress / load',    weight: 8  },
  { key: 'obs',    area: 'Observability',    weight: 10 },
  { key: 'cicd',   area: 'CI/CD',            weight: 10 },
  { key: 'docs',   area: 'Documentation',    weight: 6  },
  { key: 'deploy', area: 'Deployment/infra', weight: 12 },
];
const WEIGHT = Object.fromEntries(AREAS.map(a => [a.key, a.weight]));
const LABEL  = Object.fromEntries(AREAS.map(a => [a.key, a.area]));
const ORDER  = AREAS.map(a => a.key);

const DEDUCTION = { critical: 25, high: 12, medium: 5, low: 2, info: 0 };
const SEV_RANK  = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const EFFORT_RANK = { S: 0, M: 1, L: 2 };

(function assertWeights() {
  const sum = AREAS.reduce((s, a) => s + a.weight, 0);
  if (sum !== 100) { fail(`area weights sum to ${sum}, must be 100`); }
})();

// --- args ---
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
const resultsDir = positional[0] || '.prod-review/results';
const outDir = opt('--out-dir', 'docs/prod-readiness');
const date = opt('--date', new Date().toISOString().slice(0, 10));
const onlyArea = opt('--area', null);

function fail(msg) { console.error(`[aggregate] ERROR: ${msg}`); process.exit(1); }
function warn(msg) { console.error(`[aggregate] warn: ${msg}`); }

// --- load + validate one area result ---
function validate(r, srcName) {
  const need = ['area', 'key', 'weight', 'score', 'skillUsed', 'findings', 'summary'];
  for (const k of need) if (!(k in r)) fail(`${srcName}: missing field "${k}"`);
  if (!WEIGHT[r.key]) fail(`${srcName}: unknown area key "${r.key}"`);
  if (!Array.isArray(r.findings)) fail(`${srcName}: findings must be an array`);
  for (const f of r.findings) {
    for (const k of ['id', 'title', 'severity', 'evidenceStatus', 'evidence', 'phase']) {
      if (!(k in f)) fail(`${srcName}: finding ${f.id || '?'} missing "${k}"`);
    }
    if (!(f.severity in DEDUCTION)) fail(`${srcName}: bad severity "${f.severity}" on ${f.id}`);
  }
  return r;
}

// --- deterministic score from findings ---
function scoreOf(findings) {
  const deduct = findings.reduce((s, f) => s + (DEDUCTION[f.severity] || 0), 0);
  return Math.max(0, Math.min(100, 100 - deduct));
}

// --- assign each finding to exactly one phase (critical always 0) ---
function phaseOf(f) {
  if (f.severity === 'critical') return 0;
  const p = Number(f.phase);
  return [0, 1, 2, 3].includes(p) ? p : (f.severity === 'high' ? 1 : f.severity === 'medium' ? 2 : 3);
}

function loadResults() {
  // Re-run: start from the persisted state, swap in the one re-scored area.
  if (onlyArea) {
    const statePath = path.join(outDir, `${date}.results.json`);
    if (!fs.existsSync(statePath)) fail(`--area given but no prior report at ${statePath}`);
    const prior = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const fresh = path.join(resultsDir, `${onlyArea}.json`);
    if (!fs.existsSync(fresh)) fail(`--area ${onlyArea}: ${fresh} not found`);
    const one = validate(JSON.parse(fs.readFileSync(fresh, 'utf8')), fresh);
    const map = Object.fromEntries(prior.areas.map(a => [a.key, a]));
    map[one.key] = one;
    return ORDER.filter(k => map[k]).map(k => map[k]);
  }
  if (!fs.existsSync(resultsDir)) fail(`results dir not found: ${resultsDir}`);
  const out = [];
  for (const key of ORDER) {
    const p = path.join(resultsDir, `${key}.json`);
    if (fs.existsSync(p)) out.push(validate(JSON.parse(fs.readFileSync(p, 'utf8')), p));
    else warn(`no result for area "${key}" — it will be omitted from the report`);
  }
  if (!out.length) fail('no area results found');
  return out;
}

function compute(areas) {
  // normalize: recompute score, attach weight + phase, keep model's score for cross-check
  for (const a of areas) {
    a.weight = WEIGHT[a.key];
    a.area = a.area || LABEL[a.key];
    const recomputed = scoreOf(a.findings);
    if (typeof a.score === 'number' && a.score !== recomputed) {
      warn(`${a.key}: reported score ${a.score} != recomputed ${recomputed} (using recomputed)`);
    }
    a.score = recomputed;
    a.blockers = a.findings.filter(f => f.severity === 'critical').map(f => f.id);
    for (const f of a.findings) f._phase = phaseOf(f);
  }
  const totalWeight = areas.reduce((s, a) => s + a.weight, 0);
  const overall = Math.round(areas.reduce((s, a) => s + a.score * a.weight, 0) / totalWeight);

  const allFindings = areas.flatMap(a => a.findings.map(f => ({ ...f, areaKey: a.key, areaLabel: a.area })));
  const hasCritical = allFindings.some(f => f.severity === 'critical');
  const hasHigh = allFindings.some(f => f.severity === 'high');
  const gate = hasCritical ? 'NO-GO' : (overall >= 80 && !hasHigh ? 'GO' : 'GO-WITH-RISKS');

  const phase = n => allFindings.filter(f => f._phase === n)
    .sort((x, y) => (SEV_RANK[x.severity] - SEV_RANK[y.severity]) ||
                    ((EFFORT_RANK[x.effort] ?? 9) - (EFFORT_RANK[y.effort] ?? 9)));

  return { overall, gate, totalWeight, areas, phases: [phase(0), phase(1), phase(2), phase(3)], allFindings };
}

function render({ overall, gate, areas, phases, allFindings }) {
  const meta = JSON.parse(fs.existsSync('.prod-review/inventory.json')
    ? fs.readFileSync('.prod-review/inventory.json', 'utf8') : '{}');
  const byKey = Object.fromEntries(areas.map(a => [a.key, a]));
  const cell = (k, fn, dflt = '—') => byKey[k] ? fn(byKey[k]) : dflt;
  const yn = b => (b ? 'yes' : 'no');

  const scoreRows = ORDER.map(k => {
    const w = WEIGHT[k];
    return `| ${LABEL[k]} | ${w} | ${cell(k, a => a.score)} | ${cell(k, a => Math.round(a.score * w / 100))} | ` +
           `${cell(k, a => yn(a.skillUsed))} | ${cell(k, a => a.blockers.length || '')} |`;
  }).join('\n');

  const phaseList = (arr, withRec = true) => arr.length
    ? arr.map(f => `- **[${f.severity}] ${f.id} ${f.title}**` +
        (withRec && f.recommendation ? ` — ${f.recommendation}` : '') +
        ` _(effort ${f.effort || '?'}, ${f.areaLabel}${f.evidence ? `, ${f.evidence}` : ''})_`).join('\n')
    : '_none_';

  const detail = ORDER.filter(k => byKey[k]).map(k => {
    const a = byKey[k];
    const rows = a.findings.length
      ? a.findings.map(f => `| ${f.id} | ${f.severity} | ${f.title} | ${f.evidence} | ${f.recommendation || ''} | ${f.effort || ''} | ${f._phase} |`).join('\n')
      : '| — | — | _no findings_ | — | — | — | — |';
    return `### ${a.area} — ${a.score}/100${a.skillUsed ? '' : ' _(skill not installed; analyzed directly)_'}\n${a.summary}\n\n` +
      `| id | severity | finding | evidence | rec | effort | phase |\n|----|----|----|----|----|:--:|:--:|\n${rows}`;
  }).join('\n\n');

  const totalBlockers = allFindings.filter(f => f.severity === 'critical').length;

  return `# Production Readiness Report — ${meta.repoName || path.basename(process.cwd())}

- **Date:** ${date}
- **Commit:** ${meta.gitSha || 'unknown'}
- **Stack:** ${meta.stack ? `${meta.stack.framework}/${meta.stack.orm}, targets: ${(meta.stack.deploy_targets || []).join(', ') || 'none'}` : 'unknown'}
- **Overall score:** **${overall}/100**
- **Go-live gate:** **${gate}**

> Gate: any critical → NO-GO. Else overall ≥ 80 and no high → GO. Else GO-WITH-RISKS.

## Scorecard

| Area | Weight | Score | Weighted | Skill used | Blockers |
|------|-------:|------:|---------:|:----------:|:--------:|
${scoreRows}
| **Overall** | **100** | | **${overall}** | | ${totalBlockers} |

## Phased go-live plan

### Phase 0 — Blockers (pre-launch)
${phaseList(phases[0])}

### Phase 1 — Hardening (launch week)
${phaseList(phases[1])}

### Phase 2 — Should-fix (first month)
${phaseList(phases[2], false)}

### Phase 3 — Backlog
${phaseList(phases[3], false)}

## Per-area detail

${detail}

---
_Generated by scripts/aggregate.mjs. Re-run one area: \`/prod-review:audit --area <key>\` →
\`node scripts/aggregate.mjs --area <key>\` updates only that block and recomputes overall + gate._
`;
}

// --- main ---
const computed = compute(loadResults());
const report = render(computed);
fs.mkdirSync(outDir, { recursive: true });
const mdPath = path.join(outDir, `${date}.md`);
const statePath = path.join(outDir, `${date}.results.json`);
fs.writeFileSync(mdPath, report);
fs.writeFileSync(statePath, JSON.stringify({ date, overall: computed.overall, gate: computed.gate, areas: computed.areas }, null, 2));
console.log(`${mdPath}\noverall=${computed.overall} gate=${computed.gate}`);
