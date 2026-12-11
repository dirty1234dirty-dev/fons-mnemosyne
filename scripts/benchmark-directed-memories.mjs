#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { getConfig, ensureWorkspace } from "../dist/core/config.js";
import { startSession, closeSession } from "../dist/core/sessions.js";
import { archiveMemory, createMemory, getMemory, searchMemories } from "../dist/core/memories.js";
import { buildContext } from "../dist/core/search.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_OUT = path.join(ROOT, "benchmarks", "latest-memories.json");
const LIMIT = 5;
const BUDGET = 3000;

function parseArgs(argv) {
  const values = { out: DEFAULT_OUT, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") values.out = path.resolve(argv[++i]);
    else if (arg === "--keep") values.keep = true;
    else if (arg === "--help") {
      process.stdout.write("Usage: node scripts/benchmark-directed-memories.mjs [--out FILE] [--keep]\n");
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return values;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function treeHash(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dir);
  files.sort();
  const hash = crypto.createHash("sha256");
  for (const file of files) {
    hash.update(path.relative(dir, file).split(path.sep).join("/"));
    hash.update(fs.readFileSync(file));
  }
  return hash.digest("hex");
}

function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

const TARGETS = [
  {
    key: "staging-freeze",
    category: "rules",
    title: "Staging deploy freeze",
    text: "No deploys to staging after 17:00 on Fridays; the release manager must approve hotfixes.",
    tags: ["deploy", "staging", "freeze"],
    query: "staging deploy freeze",
  },
  {
    key: "tailwind-tokens",
    category: "rules",
    title: "Tailwind dark mode tokens",
    text: "Use semantic color tokens in tailwind.config; never hard-code hex values in components.",
    tags: ["tailwind", "dark-mode", "tokens"],
    query: "tailwind dark mode tokens",
  },
  {
    key: "postgres-pool",
    category: "decision",
    title: "Postgres connection pool ceiling",
    text: "Cap the API pool at 20 connections per instance; pgBouncer handles fan-in.",
    tags: ["postgres", "pool"],
    query: "postgres connection pool",
  },
  {
    key: "acme-billing",
    category: "project",
    title: "Acme billing contact",
    text: "Acme's billing contact is Mei; invoices go to billing@acme.example.",
    tags: ["acme", "billing"],
    query: "acme billing contact",
  },
  {
    key: "release-rollback",
    category: "rules",
    title: "Release rollback checklist",
    text: "Tag the release, publish notes, verify raw package.json, then exercise rollback on staging.",
    tags: ["release", "rollback"],
    query: "release rollback checklist",
  },
  {
    key: "typescript-strict",
    category: "preference",
    title: "TypeScript strict everywhere",
    text: "The user requires strict mode and no implicit any in all new modules.",
    tags: ["typescript", "strict"],
    query: "typescript strict preference",
  },
  {
    key: "m8ven-review",
    category: "project",
    title: "M8ven listing response policy",
    text: "Reply to marketplace review threads within two business days.",
    tags: ["m8ven", "review"],
    query: "m8ven listing review policy",
  },
  {
    key: "gitbash-temp",
    category: "lesson",
    title: "Git Bash temp hygiene",
    text: "Sweep zcode-bash and cdp scratch directories at turn end; never touch project output.",
    tags: ["gitbash", "temp"],
    query: "git bash temp hygiene",
  },
  {
    key: "benchmark-hash",
    category: "lesson",
    title: "Benchmark identity hash",
    text: "Benchmarks embed the package version and dist/core tree hash; regenerate after core changes.",
    tags: ["benchmark", "hash"],
    query: "benchmark identity core hash",
  },
  {
    key: "no-force-push",
    category: "rules",
    title: "Never force-push main",
    text: "Branch protection requires pull requests; owner bypass is allowed but force-push is forbidden.",
    tags: ["git", "force-push"],
    query: "never force push main",
  },
  {
    key: "release-smoke",
    category: "skill",
    title: "Release smoke procedure",
    text: "Run npm test, then npm run test:package, then verify the release page and raw package.json. Validation: all three commands exit 0.",
    tags: ["release", "smoke", "procedure"],
    query: "release smoke procedure",
  },
];

const CONTRADICTIONS = [
  {
    key: "api-timeout",
    category: "decision",
    oldTitle: "API timeout is 30 seconds",
    oldText: "Set the API timeout to 30 seconds for every gateway call.",
    newTitle: "API timeout is 15 seconds",
    newText: "Set the API timeout to 15 seconds after the p95 latency review.",
    tags: ["api", "timeout"],
    query: "api timeout seconds",
  },
  {
    key: "deploy-window",
    category: "rules",
    oldTitle: "Deploy window is Friday",
    oldText: "Production deploys happen on Friday afternoons.",
    newTitle: "Deploy window is Tuesday",
    newText: "Production deploys moved to Tuesday mornings to avoid weekend risk.",
    tags: ["deploy", "window"],
    query: "deploy window day",
  },
  {
    key: "cache-ttl",
    category: "decision",
    oldTitle: "Cache TTL is 5 minutes",
    oldText: "Edge cache TTL is 5 minutes for product pages.",
    newTitle: "Cache TTL is 60 seconds",
    newText: "Edge cache TTL is 60 seconds for product pages after the stale-price incident.",
    tags: ["cache", "ttl"],
    query: "cache ttl product pages",
  },
];

const ARCHIVED = [
  {
    key: "legacy-php",
    category: "project",
    title: "Legacy PHP service owner",
    text: "The legacy PHP checker is owned by the platform team.",
    tags: ["php", "legacy"],
    query: "legacy php checker owner",
  },
  {
    key: "old-pricing",
    category: "decision",
    title: "Old pricing table",
    text: "The discontinued pricing table used five tiers.",
    tags: ["pricing", "discontinued"],
    query: "discontinued pricing tiers",
  },
];

const FILLERS = [
  ["preference", "Editor layout", "Use two-space indentation and wrap at 100 columns."],
  ["preference", "Commit style", "Prefer imperative subject lines without trailing periods."],
  ["preference", "Meeting cadence", "Weekly sync on Monday mornings; async notes otherwise."],
  ["project", "Oracle migration", "The oracle.key deploy key is limited to read-only fetches."],
  ["project", "Harbor registry", "Images are mirrored to Harbor before production rollout."],
  ["project", "Q4 roadmap", "Ship memory import, then revisit workspace analytics."],
  ["project", "Support rota", "Support rotation changes every second Wednesday."],
  ["rules", "Secrets policy", "Never print tokens; use ephemeral headers and rotate after exposure."],
  ["rules", "Dependency bumps", "Upgrade lockfiles in isolated pull requests with tests attached."],
  ["rules", "Issue labels", "Every bug report needs a reproduction and an environment line."],
  ["lesson", "Windows locking", "Locked temp trees should be skipped, not deleted recursively."],
  ["lesson", "Node test flags", "Use test concurrency defaults; isolate workspaces per test."],
  ["lesson", "JSONL torn writes", "A torn ledger line must fail closed before recovery proceeds."],
  ["lesson", "Snapshot cadence", "Snapshots are cheap after the first checkpoint; verify hashes."],
  ["decision", "Search ranking", "Keep BM25 plus graph and evidence scores deterministic."],
  ["decision", "HTTP errors", "Map not-found to 404 and archived memories to 409."],
  ["decision", "Benchmark budgets", "Context benchmarks use a 1200 token budget."],
  ["decision", "MCP annotations", "Every MCP tool declares read-only and destructive hints."],
  ["project", "Chrome profile cleanup", "CDP profile directories are the largest temp offender."],
  ["project", "Contributor wall", "The bot opens a pull request and squashes it after CI passes."],
  ["preference", "Report format", "Deliver absolute file links and measured exit codes."],
  ["rules", "Bilingual docs", "Every public README change lands in all four languages."],
  ["lesson", "Package smoke", "The consumer smoke test imports every documented subpath."],
  ["decision", "Versioning", "Benchmarks and tags share the package version."],
];

const CATEGORY_QUERIES = [
  { query: "release", category: "rules", expectKey: "release-rollback" },
  { query: "timeout", category: "decision", expectKey: "api-timeout" },
  { query: "smoke", category: "skill", expectKey: "release-smoke" },
];

const IRRELEVANT_QUERIES = ["quantum chromodynamics lattice", "zebra migration patterns"];

function buildFixture(config, sessionId) {
  const ids = new Map();
  const write = (input) => createMemory(config, input, { sessionId });
  for (const filler of FILLERS) {
    write({ category: filler[0], title: filler[1], text: filler[2], tags: [filler[0]] });
  }
  for (const target of TARGETS) {
    const result = write({
      category: target.category,
      title: target.title,
      text: target.text,
      tags: target.tags,
      source: "benchmark:directed-memories",
    });
    ids.set(target.key, result.memory.memory_id);
  }
  for (const pair of CONTRADICTIONS) {
    const older = write({
      category: pair.category,
      title: pair.oldTitle,
      text: pair.oldText,
      tags: pair.tags,
    });
    const newer = write({
      category: pair.category,
      title: pair.newTitle,
      text: pair.newText,
      tags: pair.tags,
      supersedes: older.memory.memory_id,
    });
    ids.set(`${pair.key}:old`, older.memory.memory_id);
    ids.set(pair.key, newer.memory.memory_id);
  }
  for (const item of ARCHIVED) {
    const result = write({
      category: item.category,
      title: item.title,
      text: item.text,
      tags: item.tags,
    });
    archiveMemory(config, result.memory.memory_id, { reason: "benchmark archive", sessionId });
    ids.set(item.key, result.memory.memory_id);
  }
  return ids;
}

function evaluate(config, ids) {
  let recallHits = 0;
  let top1Hits = 0;
  let reciprocal = 0;
  const latencies = [];
  const perQuery = [];
  for (const target of TARGETS) {
    const gold = ids.get(target.key);
    const started = performance.now();
    const hits = searchMemories(config, target.query, { limit: LIMIT });
    latencies.push(performance.now() - started);
    const rank = hits.findIndex((hit) => hit.memory.memory_id === gold);
    if (rank >= 0) recallHits += 1;
    if (rank === 0) top1Hits += 1;
    if (rank >= 0) reciprocal += 1 / (rank + 1);
    perQuery.push({
      type: "recall",
      query: target.query,
      gold,
      rank: rank >= 0 ? rank + 1 : null,
    });
  }
  const contradictionRows = [];
  let contradictionOk = 0;
  for (const pair of CONTRADICTIONS) {
    const gold = ids.get(pair.key);
    const older = ids.get(`${pair.key}:old`);
    const hits = searchMemories(config, pair.query, { limit: LIMIT });
    const rank = hits.findIndex((hit) => hit.memory.memory_id === gold);
    const oldStatus = getMemory(config, older).status;
    const newStatus = getMemory(config, gold).status;
    const leaked = hits.some((hit) => hit.memory.memory_id === older);
    const ok = rank >= 0 && oldStatus === "superseded" && newStatus === "active" && !leaked;
    if (ok) contradictionOk += 1;
    contradictionRows.push({
      type: "contradiction",
      query: pair.query,
      gold,
      rank: rank >= 0 ? rank + 1 : null,
      old_status: oldStatus,
      new_status: newStatus,
      old_returned: leaked,
    });
  }
  const archiveRows = [];
  let archiveOk = 0;
  for (const item of ARCHIVED) {
    const archivedId = ids.get(item.key);
    const hits = searchMemories(config, item.query, { limit: LIMIT });
    const leaked = hits.some((hit) => hit.memory.memory_id === archivedId);
    if (!leaked) archiveOk += 1;
    archiveRows.push({
      type: "archive",
      query: item.query,
      archived_id: archivedId,
      archived_returned: leaked,
    });
  }
  const categoryRows = [];
  let categoryOk = 0;
  for (const item of CATEGORY_QUERIES) {
    const gold = ids.get(item.expectKey);
    const hits = searchMemories(config, item.query, { limit: LIMIT, category: item.category });
    const rank = hits.findIndex((hit) => hit.memory.memory_id === gold);
    const allInCategory = hits.every((hit) => hit.memory.category === item.category);
    if (rank >= 0 && allInCategory) categoryOk += 1;
    categoryRows.push({
      type: "category",
      query: item.query,
      category: item.category,
      gold,
      rank: rank >= 0 ? rank + 1 : null,
      all_in_category: allInCategory,
    });
  }
  let contextHits = 0;
  const contextRows = [];
  for (const target of TARGETS) {
    const gold = ids.get(target.key);
    const bundle = buildContext(config, target.query, { budget: BUDGET, ensurePages: false });
    const hit = bundle.memory_ids.includes(gold);
    if (hit) contextHits += 1;
    contextRows.push({ type: "context-hit", query: target.query, gold, hit });
  }
  let overheadOk = 0;
  const overheadRows = [];
  for (const query of IRRELEVANT_QUERIES) {
    const bundle = buildContext(config, query, { budget: BUDGET, ensurePages: false });
    const noSection = !bundle.markdown.includes("## Directed memories");
    const ok = bundle.memory_ids.length === 0 && noSection;
    if (ok) overheadOk += 1;
    overheadRows.push({
      type: "context-overhead",
      query,
      memory_ids: bundle.memory_ids,
      section_present: !noSection,
    });
  }
  return {
    metrics: {
      recall_at_5: recallHits / TARGETS.length,
      top1_accuracy: top1Hits / TARGETS.length,
      mrr: reciprocal / TARGETS.length,
      supersede_accuracy: contradictionOk / CONTRADICTIONS.length,
      archive_exclusion: archiveOk / ARCHIVED.length,
      category_filter_accuracy: categoryOk / CATEGORY_QUERIES.length,
      context_hit_rate: contextHits / TARGETS.length,
      context_zero_overhead: overheadOk / IRRELEVANT_QUERIES.length,
      latency_p50_ms: Number(percentile(latencies, 0.5).toFixed(4)),
      latency_p95_ms: Number(percentile(latencies, 0.95).toFixed(4)),
    },
    queries: [...perQuery, ...contradictionRows, ...archiveRows, ...categoryRows, ...contextRows, ...overheadRows],
  };
}

const values = parseArgs(process.argv.slice(2));
const packageVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const code = {
  package_version: packageVersion,
  dist_core_sha256: treeHash(path.join(ROOT, "dist", "core")),
  node: process.version,
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-memories-bench-"));
const config = getConfig({
  workspaceRoot: root,
  dataRoot: path.join(root, ".fons-mnemosyne"),
  fsync: false,
  minSnapshotIntervalMs: 0,
});
ensureWorkspace(config);
const session = startSession(config, { title: "Directed memory benchmark" });
const startedAt = performance.now();
let report;
try {
  const ids = buildFixture(config, session.meta.id);
  const evaluation = evaluate(config, ids);
  const elapsed = performance.now() - startedAt;
  const checks = [
    ["recall_at_5", evaluation.metrics.recall_at_5 >= 0.9],
    ["top1_accuracy", evaluation.metrics.top1_accuracy >= 0.8],
    ["mrr", evaluation.metrics.mrr >= 0.85],
    ["supersede_accuracy", evaluation.metrics.supersede_accuracy === 1],
    ["archive_exclusion", evaluation.metrics.archive_exclusion === 1],
    ["category_filter_accuracy", evaluation.metrics.category_filter_accuracy === 1],
    ["context_hit_rate", evaluation.metrics.context_hit_rate >= 0.9],
    ["context_zero_overhead", evaluation.metrics.context_zero_overhead === 1],
  ].map(([name, ok]) => ({ name, ok }));
  report = {
    schema: 1,
    benchmark: "directed-memories-v1",
    generated_at: new Date().toISOString(),
    code,
    fixture: {
      target_memories: TARGETS.length,
      contradiction_pairs: CONTRADICTIONS.length,
      archived_memories: ARCHIVED.length,
      filler_memories: FILLERS.length,
      categories: [...new Set([...TARGETS, ...CONTRADICTIONS, ...ARCHIVED].map((item) => item.category))].sort(),
    },
    retrieval_limit: LIMIT,
    context_budget: BUDGET,
    fixture_build_ms: Number(elapsed.toFixed(4)),
    metrics: evaluation.metrics,
    checks,
    queries: evaluation.queries,
    accepted: checks.every((check) => check.ok),
    paid_commercial_baseline: "not_run",
    limitations: [
      "Deterministic synthetic fixtures; no LLM answer quality or human preference labels.",
      "Measures recall, contradiction handling, archive exclusion, and context overhead, not persona reasoning.",
    ],
  };
} finally {
  closeSession(config, session.meta.id, { reason: "benchmark complete" });
  fs.mkdirSync(path.dirname(values.out), { recursive: true });
  if (report) fs.writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
  if (!values.keep) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
process.stdout.write(
  `${JSON.stringify(
    {
      out: values.out,
      accepted: report.accepted,
      metrics: report.metrics,
      checks: report.checks.filter((check) => !check.ok),
    },
    null,
    2,
  )}\n`,
);
if (!report.accepted) process.exitCode = 1;
