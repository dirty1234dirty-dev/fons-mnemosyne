#!/usr/bin/env node
/**
 * Local document benchmark: ingest 10,001 documents (one above the
 * commercial self-host cap) with no LLM or embedding key, then measure
 * index build time, retrieval recall, and query latency.
 *
 * Evidence is written to benchmarks/latest-documents.json. This benchmark
 * measures the local implementation only; it is not a side-by-side with the
 * paid hosted service (paid_commercial_baseline: not_run).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { getConfig, ensureWorkspace } from "../dist/core/config.js";
import {
  documentIdFor,
  documentsStats,
  ingestDocuments,
  latestDocuments,
  loadDocumentIndex,
  searchDocuments,
} from "../dist/core/documents.js";
import { closeSession, startSession } from "../dist/core/sessions.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const OUT = path.join(ROOT, "benchmarks", "latest-documents.json");
const TOTAL = Number(process.env.FONS_MNEMOSYNE_BENCH_DOCS ?? 10_001);
const BATCH = 200;
const QUERIES = 100;
const LIMIT = 20;

const FILLER =
  "Quarterly planning note covering staffing, budget lines, vendor reviews, " +
  "release readiness, and the handover checklist for the operations team.";

function makeDoc(i) {
  const name = `Report ${String(i).padStart(5, "0")} · topic ${i % 50}`;
  const content =
    `Archive record ${i}. Topic ${i % 50} discusses schedule ${i} and budget ${i}. ` +
    `Unique marker kw${i} identifies this record. ${FILLER}`;
  return { name, content, space: `space-${i % 8}`, externalId: `bench-${i}` };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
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

const packageVersion = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-docs-bench-"));
const report = {
  generated_at: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    os_release: os.release(),
    cpus: os.cpus().length,
  },
  code: {
    package_version: packageVersion,
    dist_core_sha256: treeHash(path.join(ROOT, "dist", "core")),
    git_commit: null,
  },
  configuration: {
    documents: TOTAL,
    batch_size: BATCH,
    queries: QUERIES,
    limit: LIMIT,
    fsync: true,
    snapshot: false,
    llm_key_required: false,
    embedding_key_required: false,
    network_required: false,
  },
  claims: {
    commercial_self_host_document_cap: 10_000,
    documents_ingested: 0,
    above_self_host_cap: false,
    offline_ingest: true,
  },
  ingest: null,
  index: null,
  retrieval: null,
  limitations: [
    "Local benchmark only; not a side-by-side with a paid commercial service (not_run).",
    "Synthetic English documents; no PDF/OCR, images, or cloud connectors.",
    "Queries are unique `record kwN` markers; recall@20 is an infrastructure smoke test, not semantic retrieval quality.",
    "Retrieval is BM25 over deterministic chunks, not embedding-based hybrid search.",
    "Query latency is warm in-process (the index is prebuilt and cached); cold load/session verification is excluded.",
    "The workspace is not a git repository, so code identity is package version + dist/core tree hash, not a commit.",
    "Wall-clock timings are machine-dependent and not a guarantee.",
  ],
  paid_commercial_baseline: "not_run",
  ok: false,
};

const started = performance.now();
let sessionId = null;
let queryRecords = [];
let perQueryText = "";
try {
  const config = getConfig({
    workspaceRoot: root,
    dataRoot: path.join(root, ".fons-mnemosyne"),
    fsync: true,
    snapshotEnabled: false,
    minSnapshotIntervalMs: 0,
  });
  ensureWorkspace(config);
  const ledger = startSession(config, { title: "Document benchmark", tags: ["benchmark"] });
  sessionId = ledger.meta.id;

  const ingestStart = performance.now();
  let batchCount = 0;
  let unchanged = 0;
  for (let offset = 0; offset < TOTAL; offset += BATCH) {
    const inputs = [];
    for (let i = offset; i < Math.min(TOTAL, offset + BATCH); i++) inputs.push(makeDoc(i));
    const result = ingestDocuments(config, inputs, { sessionId });
    for (const entry of result.results) if (entry.unchanged) unchanged++;
    batchCount++;
  }
  const ingestMs = performance.now() - ingestStart;

  closeSession(config, sessionId, { summary: "Document benchmark complete." });
  const ingest = {
    elapsed_ms: Math.round(ingestMs),
    docs_per_second: Math.round(TOTAL / (ingestMs / 1000)),
    batches: batchCount,
    unchanged_documents: unchanged,
    library_session: sessionId,
  };

  const indexStart = performance.now();
  const index = loadDocumentIndex(config, { force: true, persist: true });
  const indexMs = performance.now() - indexStart;
  const indexFile = path.join(config.paths.index, "documents.json");
  const indexBytes = fs.statSync(indexFile).size;
  const chunkCount = index.documents.reduce((sum, doc) => sum + doc.chunks.length, 0);
  const indexReport = {
    elapsed_ms: Math.round(indexMs),
    documents: index.documents.length,
    chunks: chunkCount,
    bytes: indexBytes,
    docs_per_second: Math.round(index.documents.length / (indexMs / 1000)),
    revision: index.revision,
  };

  const docs = latestDocuments(config);
  const stats = documentsStats(config);
  report.claims.documents_ingested = docs.length;
  report.claims.above_self_host_cap = docs.length > 10_000;
  report.claims.document_stats = stats;

  if (docs.length !== TOTAL) {
    throw new Error(`Expected ${TOTAL} documents, found ${docs.length}`);
  }
  if (unchanged !== 0) throw new Error(`Unexpected unchanged ingest results: ${unchanged}`);
  if (chunkCount !== index.documents.length) {
    throw new Error(`Chunk count mismatch: ${chunkCount} chunks for ${index.documents.length} documents`);
  }

  const queryIndexes = [];
  const step = Math.max(1, Math.floor(TOTAL / QUERIES));
  for (let i = 0; i < TOTAL && queryIndexes.length < QUERIES; i += step) queryIndexes.push(i);

  const latencies = [];
  let hits = 0;
  const misses = [];
  for (const i of queryIndexes) {
    const query = `record kw${i}`;
    const expected = documentIdFor(`space-${i % 8}`, `bench-${i}`);
    const start = performance.now();
    const results = searchDocuments(config, query, { limit: LIMIT });
    const latencyMs = performance.now() - start;
    latencies.push(latencyMs);
    const hit = results.some((result) => result.doc_id === expected);
    if (hit) hits++;
    else misses.push({ query, expected, got: results.slice(0, 3).map((result) => result.doc_id) });
    queryRecords.push({
      query,
      expected,
      hit,
      latency_ms: Number(latencyMs.toFixed(4)),
      got: results.slice(0, LIMIT).map((result) => result.doc_id),
    });
  }
  latencies.sort((a, b) => a - b);
  perQueryText = queryRecords.map((record) => JSON.stringify(record)).join("\n") + "\n";
  const retrieval = {
    queries: queryIndexes.length,
    recall_at_20: hits / queryIndexes.length,
    misses: misses.slice(0, 10),
    per_query_file: "latest-documents.queries.jsonl",
    per_query_sha256: crypto.createHash("sha256").update(perQueryText).digest("hex"),
    latency_ms: {
      median: Number(percentile(latencies, 50).toFixed(2)),
      p95: Number(percentile(latencies, 95).toFixed(2)),
      max: Number(latencies[latencies.length - 1]?.toFixed(2) ?? 0),
      mean: Number((latencies.reduce((sum, value) => sum + value, 0) / latencies.length).toFixed(2)),
    },
  };

  report.ingest = ingest;
  report.index = indexReport;
  report.retrieval = retrieval;
  report.total_elapsed_ms = Math.round(performance.now() - started);
  report.memory_mb = Math.round(process.memoryUsage().rss / (1024 * 1024));

  if (retrieval.recall_at_20 < 0.99) {
    throw new Error(`Recall@20 below 0.99: ${retrieval.recall_at_20}`);
  }
  if (!report.claims.above_self_host_cap) {
    throw new Error("Document count did not exceed the 10,000 self-host cap");
  }
  report.ok = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Temp cleanup is best-effort on Windows.
  }
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, "utf8");
const perQueryOut = OUT.replace(/\.json$/i, ".queries.jsonl");
fs.writeFileSync(
  perQueryOut,
  perQueryText,
  "utf8",
);
console.log(JSON.stringify(report, null, 2));