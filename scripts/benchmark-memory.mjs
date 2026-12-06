#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { getConfig } from "../dist/core/config.js";
import { ensurePagesForSession, loadAllPages } from "../dist/core/pages.js";
import { startSession, regenerateSessionMarkdown, recoverOpenSessions } from "../dist/core/sessions.js";
import { searchEvents, searchPages, buildContext } from "../dist/core/search.js";
import { buildEvidenceBundle } from "../dist/core/evidence.js";
import {
  buildHybridMemory,
  buildHybridMemoryAsync,
  consolidateMemory,
} from "../dist/core/memory.js";
import { applyForget, restoreForget } from "../dist/core/tombstones.js";
import { SessionLedger } from "../dist/core/ledger.js";
import { estimateTokens } from "../dist/core/util.js";
import { sessionFile } from "../dist/core/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_FIXTURE = path.join(ROOT, "benchmarks", "codeledger-v1.json");
const DEFAULT_OUT = path.join(ROOT, "benchmarks", "latest.json");
const MODES = ["bm25-events", "page-context", "evidence", "evidence-no-expansion", "evidence-no-conflicts"];
const BASELINES = ["bm25-events", "page-context"];
const BUDGET = 1200;
const LIMIT = 20;

function parseArgs(argv) {
  const values = { fixture: DEFAULT_FIXTURE, out: DEFAULT_OUT, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--fixture") values.fixture = path.resolve(argv[++i]);
    else if (arg === "--out") values.out = path.resolve(argv[++i]);
    else if (arg === "--keep") values.keep = true;
    else if (arg === "--help") {
      process.stdout.write("Usage: node scripts/benchmark-memory.mjs [--fixture FILE] [--out FILE] [--keep]\n");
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

const packageVersion = JSON.parse(
  fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;

function validateFixture(fixture) {
  const contradictionPrompts = new Map();
  for (const repository of fixture.repositories) {
    for (const query of repository.queries) {
      if (query.type !== "contradiction") continue;
      const prompt = query.query.trim().replace(/\s+/g, " ").toLowerCase();
      const signature = JSON.stringify({
        gold_keys: query.gold_keys ?? [],
        old_keys: query.old_keys ?? [],
        current_key: query.current_key ?? null,
      });
      const previous = contradictionPrompts.get(prompt);
      if (previous && previous !== signature) {
        throw new Error(`Ambiguous contradiction prompt: ${query.id}`);
      }
      contradictionPrompts.set(prompt, signature);
    }
  }
}

function canonicalPages(config, sessionId) {
  return loadAllPages(config, { ensure: false, sessionId })
    .map((page) => {
      const { created_at: _createdAt, ...rest } = page;
      return rest;
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function captureViews(config, sessionIds) {
  const views = new Map();
  for (const sessionId of sessionIds) {
    views.set(sessionId, {
      pages: canonicalPages(config, sessionId),
      markdown: fs.readFileSync(sessionFile(config, sessionId, "session.md"), "utf8"),
    });
  }
  return views;
}

function rebuildViews(config, sessionIds) {
  for (const sessionId of sessionIds) {
    for (const name of ["pages.jsonl", "session.md", "summary.md"]) {
      fs.rmSync(sessionFile(config, sessionId, name), { force: true });
    }
    fs.rmSync(path.join(config.paths.recovery, `${sessionId}.md`), { force: true });
    const ledger = SessionLedger.open(config, sessionId);
    ensurePagesForSession(config, ledger.meta, { force: true });
    regenerateSessionMarkdown(config, sessionId);
  }
  for (const name of ["latest.md", "index.json"]) {
    fs.rmSync(path.join(config.paths.recovery, name), { force: true });
  }
  recoverOpenSessions(config, { force: true });
}

function measureRebuildFidelity(config, sessionIds) {
  const before = captureViews(config, sessionIds);
  rebuildViews(config, sessionIds);
  const after = captureViews(config, sessionIds);
  let artifacts = 0;
  let matches = 0;
  for (const sessionId of sessionIds) {
    const oldView = before.get(sessionId);
    const newView = after.get(sessionId);
    artifacts += 2;
    if (JSON.stringify(oldView.pages) === JSON.stringify(newView.pages)) matches++;
    if (oldView.markdown === newView.markdown) matches++;
  }
  const ledgers = sessionIds.map((sessionId) => SessionLedger.open(config, sessionId).verify());
  return {
    artifacts,
    matches,
    fidelity: artifacts ? matches / artifacts : 1,
    hash_chains_ok: ledgers.every((result) => result.ok),
  };
}

function hybridDefect(bundle, expectedQuery, ledgerEventIds) {
  if (bundle.schema !== 1) return "schema";
  if (bundle.source_of_truth !== "ledger") return "source_of_truth";
  if (bundle.query !== expectedQuery) return "query_echo";
  if (bundle.budget !== BUDGET) return "budget_echo";
  if (!Number.isFinite(bundle.tokens) || bundle.tokens > bundle.budget + 32) return "token_budget";
  if (estimateTokens(bundle.markdown) !== bundle.tokens) return "token_census";
  if (!bundle.markdown.startsWith("# Hybrid memory")) return "markdown_header";
  const sections = bundle.sections;
  if (!sections || typeof sections !== "object") return "sections";
  for (const key of ["working", "episodic", "archival", "graph", "evidence", "recent_transcript"]) {
    const section = sections[key];
    if (!section || typeof section !== "object") return `missing_section:${key}`;
  }
  const graph = sections.graph;
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return "graph_shape";
  const nodeIds = new Set(bundle.graph_node_ids);
  if (nodeIds.size !== graph.nodes.length) return "graph_node_census";
  for (const node of graph.nodes) {
    if (!nodeIds.has(node.id)) return "graph_node_census";
    for (const sourceId of node.source_event_ids ?? []) {
      if (!ledgerEventIds.has(sourceId)) return "graph_node_source_outside_ledger";
    }
  }
  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) return "dangling_graph_edge";
    if (!ledgerEventIds.has(edge.event_id)) return "graph_edge_outside_ledger";
  }
  for (const eventId of bundle.citations) {
    if (!ledgerEventIds.has(eventId)) return "citation_outside_ledger";
  }
  if (bundle.event_ids.length > 0 && bundle.page_ids.length === 0 && bundle.document_ids.length === 0) {
    return "missing_provenance";
  }
  const compressed = bundle.compression;
  if (
    compressed.strategy !== "priority-extractive" ||
    !Number.isFinite(compressed.original_tokens) ||
    !Number.isFinite(compressed.compressed_tokens) ||
    compressed.compressed_tokens > compressed.original_tokens + 1
  ) {
    return "compression_stats";
  }
  if (
    bundle.retrieval.bm25 !== true ||
    bundle.retrieval.graph !== true ||
    !["bm25+graph+evidence", "bm25+graph+evidence+cosine"].includes(bundle.retrieval.rerank)
  ) {
    return "retrieval_provenance";
  }
  return null;
}

function consolidationSignature(report) {
  const { generated_at: _generatedAt, ...stable } = report;
  return JSON.stringify({
    ...stable,
    markdown: stable.markdown.replace(/^- Generated: .*$/m, "- Generated: <timestamp>"),
  });
}

function readLedgerBytes(config, sessionIds) {
  return sessionIds.flatMap((sessionId) =>
    ["events.jsonl", "meta.json"].map((name) =>
      fs.readFileSync(sessionFile(config, sessionId, name)),
    ),
  );
}

function sameBytes(left, right) {
  return left.length === right.length && left.every((buffer, index) => buffer.equals(right[index]));
}

async function measureHybridMemory(config, repository, sessionIds) {
  const ledgerEventIds = new Set(
    sessionIds.flatMap((sessionId) =>
      SessionLedger.open(config, sessionId).events.map((event) => event.event_id),
    ),
  );
  const failures = [];
  let checked = 0;
  let withProvenance = 0;
  let graphNodes = 0;
  let graphEdges = 0;
  for (const query of repository.queries) {
    if (query.type === "forget") continue;
    const bundle = buildHybridMemory(config, query.query, { budget: BUDGET, limit: LIMIT });
    checked++;
    if (bundle.event_ids.length > 0 || bundle.page_ids.length > 0 || bundle.document_ids.length > 0) {
      withProvenance++;
    }
    graphNodes += bundle.sections.graph.nodes.length;
    graphEdges += bundle.sections.graph.edges.length;
    const defect = hybridDefect(bundle, query.query, ledgerEventIds);
    if (defect) failures.push({ query_id: query.id, defect });
  }

  const sample = repository.queries.find((query) => query.type !== "forget");
  let fallbackOk = true;
  let fallbackWarning = false;
  if (sample) {
    const failingProvider = {
      name: "benchmark-failing-provider",
      async health() {
        return { ok: true };
      },
      async embed() {
        throw new Error("benchmark provider failure");
      },
    };
    const fallback = await buildHybridMemoryAsync(config, sample.query, {
      budget: BUDGET,
      limit: LIMIT,
      embeddingProvider: failingProvider,
    });
    fallbackWarning = fallback.warnings.some((warning) => /fallback|failed|unhealthy/i.test(warning));
    const defect = hybridDefect(fallback, sample.query, ledgerEventIds);
    fallbackOk =
      !defect &&
      fallback.retrieval.cosine === false &&
      fallbackWarning &&
      !fallback.warnings.some((warning) => /cosine|embedding/i.test(warning) && !/fallback|failed|unhealthy/i.test(warning));
    if (!fallbackOk) {
      failures.push({
        query_id: sample.id,
        defect:
          defect ??
          (fallback.retrieval.cosine
            ? "fallback_cosine_enabled"
            : fallbackWarning
              ? "fallback_invalid"
              : "fallback_warning_missing"),
      });
    }
  }

  const bytesBefore = readLedgerBytes(config, sessionIds);
  const first = consolidateMemory(config, { limit: 40 });
  const bytesAfterFirst = readLedgerBytes(config, sessionIds);
  const second = consolidateMemory(config, { limit: 40 });
  const bytesAfterSecond = readLedgerBytes(config, sessionIds);
  const consolidation = {
    deterministic: consolidationSignature(first) === consolidationSignature(second),
    pages_scanned: first.pages_scanned,
    ledger_unchanged:
      sameBytes(bytesBefore, bytesAfterFirst) && sameBytes(bytesBefore, bytesAfterSecond),
    citations_in_ledger: first.citations.every((eventId) => ledgerEventIds.has(eventId)),
    markdown_header: first.markdown.startsWith("# Local memory consolidation"),
    writes_ledger: first.writes_ledger,
    rebuildable: first.rebuildable,
    source_of_truth: first.source_of_truth,
  };
  return {
    queries_checked: checked,
    queries_with_provenance: withProvenance,
    graph_nodes_checked: graphNodes,
    graph_edges_checked: graphEdges,
    fallback_checked: Boolean(sample),
    fallback_warning: fallbackWarning,
    failures,
    consolidation,
    ok:
      checked > 0 &&
      withProvenance > 0 &&
      graphNodes > 0 &&
      fallbackOk &&
      failures.length === 0 &&
      consolidation.deterministic &&
      consolidation.pages_scanned > 0 &&
      consolidation.ledger_unchanged &&
      consolidation.citations_in_ledger &&
      consolidation.markdown_header &&
      consolidation.writes_ledger === false &&
      consolidation.rebuildable &&
      consolidation.source_of_truth === "ledger",
  };
}

function ingestRepository(repository, root) {
  const config = getConfig({
    workspaceRoot: root,
    dataRoot: path.join(root, ".fons-mnemosyne"),
    snapshotEnabled: false,
    fsync: false,
    minSnapshotIntervalMs: 0,
  });
  const eventByKey = new Map();
  const ledgersByKey = new Map();
  const sessionIds = [];
  for (const session of repository.sessions) {
    const ledger = startSession(config, { title: session.title, externalId: session.id });
    sessionIds.push(ledger.meta.id);
    let lastAppendMs = Date.now();
    for (const event of session.events) {
      while (Date.now() <= lastAppendMs) {
        // Distinct ledger timestamps make exact-event forget ranges unambiguous.
      }
      lastAppendMs = Date.now();
      const appended = ledger.append(event.type, event.payload, { dedupeKey: event.dedupe_key });
      if (!appended) throw new Error(`Duplicate benchmark dedupe key: ${event.dedupe_key}`);
      eventByKey.set(event.dedupe_key, appended);
      ledgersByKey.set(event.dedupe_key, ledger);
    }
    ensurePagesForSession(config, ledger.meta, { force: true });
    regenerateSessionMarkdown(config, ledger.meta.id);
  }
  for (const [dedupeKey, ledger] of ledgersByKey) {
    const event = repository.sessions.flatMap((session) => session.events)
      .find((item) => item.dedupe_key === dedupeKey);
    if (!event) throw new Error(`Missing replay event: ${dedupeKey}`);
    const replayed = ledger.append(event.type, event.payload, { dedupeKey: event.dedupe_key });
    if (replayed !== null) throw new Error(`Dedupe replay appended an event: ${dedupeKey}`);
  }
  return { config, eventByKey, sessionIds };
}

function resolveKeys(keys, eventByKey) {
  return (keys ?? [])
    .map((key) => eventByKey.get(key)?.event_id)
    .filter(Boolean);
}

function resolveGold(query, eventByKey) {
  return resolveKeys(query.gold_keys, eventByKey);
}

function supportText(markdown) {
  return markdown
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:-\s*)?Query:/.test(line))
    .join("\n");
}

function renderedCitationIds(markdown) {
  return [...new Set([...markdown.matchAll(/\bevt_[a-z0-9]+\b/g)].map((match) => match[0]))];
}

function queryAuditFields(query) {
  return {
    query_text: query.query,
    gold_keys: query.gold_keys ?? [],
    relevant_keys: query.relevant_keys ?? [],
    old_keys: query.old_keys ?? [],
    current_key: query.current_key ?? null,
    as_of_key: query.as_of_key ?? null,
    as_of_ts: query.as_of_ts ?? null,
    answer_canary: query.answer_canary ?? null,
    forbidden_token: query.forbidden_token ?? null,
    forget_key: query.forget_key ?? null,
    forgotten_canary: query.forgotten_canary ?? null,
  };
}

function runMode(config, mode, query) {
  const started = performance.now();
  const asOfMs = query.as_of_ts ? Date.parse(query.as_of_ts) : undefined;
  const timeOptions = asOfMs !== undefined ? { toMs: asOfMs } : {};
  const evidenceTimeOptions = query.as_of_ts ? { to: query.as_of_ts } : {};
  let markdown = "";
  let retrieved = [];
  let citations = [];
  let tokens = 0;
  if (mode === "bm25-events") {
    // Match the evidence excerpt window so supported accuracy is not an
    // artifact of a shorter baseline snippet.
    const hits = searchEvents(config, query.query, {
      limit: LIMIT,
      snippetChars: 740,
      ...timeOptions,
    });
    retrieved = hits.map((hit) => hit.id);
    citations = retrieved;
    markdown = [
      "# BM25 event context",
      "",
      ...hits.map((hit) => `${hit.title}\n${hit.snippet}\nSource: ${hit.id}`),
    ].join("\n\n");
    tokens = estimateTokens(markdown);
  } else if (mode === "page-context") {
    const context = buildContext(config, query.query, {
      budget: BUDGET,
      ...(query.as_of_ts ? { to: query.as_of_ts } : {}),
    });
    const pages = searchPages(config, query.query, { limit: 10, ...timeOptions });
    retrieved = [...new Set([
      ...pages.flatMap((page) => page.event_ids ?? []),
      ...context.event_ids,
    ])];
    citations = renderedCitationIds(context.markdown);
    markdown = context.markdown;
    tokens = context.tokens;
  } else {
    const bundle = buildEvidenceBundle(config, query.query, {
      budget: BUDGET,
      limit: LIMIT,
      expandQuery: mode !== "evidence-no-expansion",
      includeConflicts: mode !== "evidence-no-conflicts",
      ...evidenceTimeOptions,
    });
    retrieved = bundle.retrieved_event_ids;
    citations = bundle.citations;
    markdown = bundle.markdown;
    tokens = bundle.tokens;
  }
  return {
    mode,
    query_id: query.id,
    query_type: query.type,
    phase: "normal",
    markdown_hash: sha256(markdown),
    retrieved_event_ids: retrieved,
    citations,
    tokens,
    latency_ms: performance.now() - started,
    answer_text: markdown,
  };
}

function scoreRecord(record, query, goldIds, relevantIds, eventByKey) {
  const retrievedAll = new Set(record.retrieved_event_ids);
  const retrieved = new Set(record.retrieved_event_ids.slice(0, LIMIT));
  const citations = new Set(record.citations);
  const citationsAt20 = new Set([...citations].filter((id) => retrieved.has(id)));
  const outsideBoundary = [...citations].filter((id) => !retrievedAll.has(id));
  if (outsideBoundary.length) {
    throw new Error(
      `Citations outside retrieval boundary: ${record.mode} ${record.query_id} ${outsideBoundary.join(",")}`,
    );
  }
  const eventById = new Map([...eventByKey.values()].map((event) => [event.event_id, event]));
  const asOfMs = query.as_of_ts ? Date.parse(query.as_of_ts) : Infinity;
  const visibleAtAsOf = (id) => {
    const ts = Date.parse(eventById.get(id)?.ts_utc ?? "");
    return Number.isFinite(ts) && ts <= asOfMs;
  };
  const gold = new Set(goldIds.filter(visibleAtAsOf));
  const relevant = new Set(relevantIds.filter(visibleAtAsOf));
  const intersection = [...gold].filter((id) => retrieved.has(id));
  const citedGold = [...gold].filter((id) => citationsAt20.has(id));
  const relevantRetrieved = [...relevant].filter((id) => retrieved.has(id));
  const relevantCited = [...relevant].filter((id) => citationsAt20.has(id));
  const relevantCitedFull = [...relevant].filter((id) => citations.has(id));
  const payloadFor = (id) => JSON.stringify(eventById.get(id)?.payload ?? "");
  const canary = query.answer_canary ?? "";
  const canaryCitedGold = citedGold.filter((id) => payloadFor(id).includes(canary));
  const answerText = supportText(record.answer_text ?? "");
  const result = {
    ...record,
    gold_event_ids: [...gold],
    recall_at_20: gold.size ? intersection.length / gold.size : null,
    retrieval_precision_at_20: retrieved.size ? relevantRetrieved.length / retrieved.size : 0,
    evidence_precision_at_20: citationsAt20.size ? relevantCited.length / citationsAt20.size : 0,
    citation_precision: citations.size ? relevantCitedFull.length / citations.size : 0,
    answer_canary_found: query.answer_canary
      ? answerText.includes(query.answer_canary)
      : null,
    supported_correct:
      gold.size > 0 &&
      Boolean(canary) &&
      answerText.includes(canary) &&
      canaryCitedGold.length > 0,
    contradiction_exposure: null,
    abstention_correct: null,
    forget_leakage: null,
  };
  if (query.type === "contradiction") {
    const oldIds = (query.old_keys ?? [])
      .map((key) => eventByKey.get(key)?.event_id)
      .filter((id) => Boolean(id) && visibleAtAsOf(id));
    const candidateCurrent = query.current_key ? eventByKey.get(query.current_key)?.event_id : null;
    const currentId =
      candidateCurrent && visibleAtAsOf(candidateCurrent) ? candidateCurrent : null;
    result.contradiction_exposure =
      oldIds.every((id) => retrieved.has(id)) &&
      Boolean(currentId && citationsAt20.has(currentId)) &&
      record.has_conflict_marker === true &&
      answerText.includes(query.answer_canary);
  }
  if (query.type === "abstention") {
    const forbidden = query.forbidden_token?.toLowerCase() ?? "";
    const leakedIds = [...new Set([...retrieved, ...citations])].filter((id) =>
      payloadFor(id).toLowerCase().includes(forbidden),
    );
    result.abstention_correct =
      Boolean(forbidden) &&
      record.tokens > 0 &&
      !answerText.toLowerCase().includes(forbidden) &&
      leakedIds.length === 0;
  }
  return result;
}

function mean(values) {
  const valid = values.filter((value) => Number.isFinite(value));
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : 0;
}

function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function tau(records, allRecords, rebuildFidelity, forgetLeakage) {
  const answerable = records.filter(
    (record) => record.gold_event_ids.length > 0 && record.query_type !== "rebuild",
  );
  const contradictions = records.filter((record) => record.query_type === "contradiction");
  const abstentions = records.filter((record) => record.query_type === "abstention");
  const measured = records.filter((record) => !["forget", "rebuild"].includes(record.query_type));
  const tokens = allRecords
    .filter((record) => record.query_type !== "rebuild")
    .reduce((sum, record) => sum + record.tokens, 0);
  const utility = Math.max(
    0,
    0.35 * mean(answerable.map((record) => Number(record.supported_correct))) +
      0.2 * mean(answerable.map((record) => record.recall_at_20)) +
      0.15 * mean(answerable.map((record) => record.evidence_precision_at_20)) +
      0.1 * mean(contradictions.map((record) => Number(record.contradiction_exposure))) +
      0.1 * rebuildFidelity +
      0.1 * mean(abstentions.map((record) => Number(record.abstention_correct))) -
      0.2 * forgetLeakage,
  );
  return {
    tau_per_1000_tokens: tokens ? (utility * 1000) / tokens : 0,
    utility,
    tokens,
    supported_accuracy_proxy: mean(answerable.map((record) => Number(record.supported_correct))),
    recall_at_20: mean(answerable.map((record) => record.recall_at_20)),
    evidence_precision_at_20: mean(answerable.map((record) => record.evidence_precision_at_20)),
    contradiction_exposure: mean(contradictions.map((record) => Number(record.contradiction_exposure))),
    abstention_accuracy: mean(abstentions.map((record) => Number(record.abstention_correct))),
    latency_p50_ms: percentile(measured.map((record) => record.latency_ms), 50),
    latency_p95_ms: percentile(measured.map((record) => record.latency_ms), 95),
  };
}

function correctPer1000(records) {
  const measured = records.filter((record) => record.query_type !== "rebuild");
  const answerable = measured.filter((record) => record.gold_event_ids.length > 0);
  const tokens = measured.reduce((sum, record) => sum + record.tokens, 0);
  const correct = answerable.filter((record) => record.supported_correct).length;
  return tokens ? (correct * 1000) / tokens : 0;
}

function bootstrapDelta(left, right, iterations = 1000) {
  if (!left.length || left.length !== right.length) return null;
  let seed = 2166136261;
  for (const record of left) {
    for (const byte of Buffer.from(record.query_id)) seed = Math.imul(seed ^ byte, 16777619);
  }
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const deltas = [];
  for (let i = 0; i < iterations; i++) {
    const sampledLeft = [];
    const sampledRight = [];
    for (let j = 0; j < left.length; j++) {
      const index = Math.floor(random() * left.length);
      sampledLeft.push(left[index]);
      sampledRight.push(right[index]);
    }
    deltas.push(correctPer1000(sampledLeft) - correctPer1000(sampledRight));
  }
  deltas.sort((a, b) => a - b);
  return {
    metric: "supported_correct_per_1000_tokens_delta",
    lower_95: percentile(deltas, 2.5),
    upper_95: percentile(deltas, 97.5),
    iterations,
  };
}

function categoryDrop(evidenceRecords, baselineRecords) {
  const categories = [
    ...new Set(
      evidenceRecords
        .filter((record) => record.query_type !== "rebuild")
        .map((record) => record.query_type),
    ),
  ];
  let worst = 0;
  const byCategory = {};
  for (const category of categories) {
    const evidence = evidenceRecords.filter((record) => record.query_type === category);
    const baseline = baselineRecords.filter((record) => record.query_type === category);
    const delta = mean(evidence.map((record) => Number(record.supported_correct))) -
      mean(baseline.map((record) => Number(record.supported_correct)));
    byCategory[category] = delta;
    worst = Math.max(worst, -delta);
  }
  return { worst_drop: worst, by_category: byCategory };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fixtureRaw = fs.readFileSync(args.fixture, "utf8");
  const fixture = JSON.parse(fixtureRaw);
  if (fixture.schema !== 1 || !Array.isArray(fixture.repositories)) {
    throw new Error("Unsupported benchmark fixture schema");
  }
  validateFixture(fixture);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-codeledger-bench-"));
  const records = [];
  const eventMapRecords = [];
  const rebuildResults = [];
  const forgetResults = [];
  const restoreResults = [];
  const hybridResults = [];
  const hybridForgetResults = [];

  try {
    for (const repository of fixture.repositories) {
      const repoRoot = path.join(tempRoot, repository.id);
      fs.mkdirSync(repoRoot, { recursive: true });
      const { config, eventByKey, sessionIds } = ingestRepository(repository, repoRoot);
      for (const sessionId of sessionIds) {
        const ledger = SessionLedger.openReadOnly(config, sessionId);
        for (const event of ledger.events) {
          eventMapRecords.push({
            repository_id: repository.id,
            session_external_id: ledger.meta.external_id ?? null,
            fixture_key: event.dedupe_key ?? null,
            event_id: event.event_id,
            event_type: event.type,
            seq: event.seq,
            ts_utc: event.ts_utc,
            payload: event.payload,
            payload_sha256: sha256(JSON.stringify(event.payload)),
          });
        }
      }
      const rebuild = measureRebuildFidelity(config, sessionIds);
      rebuildResults.push({ repository_id: repository.id, ...rebuild });
      const hybrid = await measureHybridMemory(config, repository, sessionIds);
      hybridResults.push({ repository_id: repository.id, ...hybrid });

      for (const query of repository.queries) {
        if (query.type === "forget") continue;
        const gold = resolveGold(query, eventByKey);
        const relevant = resolveKeys(query.relevant_keys, eventByKey);
        const runtimeQuery = query.as_of_key
          ? { ...query, as_of_ts: eventByKey.get(query.as_of_key)?.ts_utc }
          : query;
        for (const mode of MODES) {
          const raw = runMode(config, mode, runtimeQuery);
          const record = {
            ...raw,
            ...queryAuditFields(runtimeQuery),
            repository_id: repository.id,
            answer_text: raw.answer_text,
            has_conflict_marker: /Decision conflict/.test(raw.answer_text),
          };
          records.push(scoreRecord(record, runtimeQuery, gold, relevant, eventByKey));
        }
      }

      for (const query of repository.queries.filter((item) => item.type === "forget")) {
        const forgotten = eventByKey.get(query.forget_key);
        if (!forgotten) throw new Error(`Unknown forget key: ${query.forget_key}`);
        const applied = applyForget(config, forgotten.ts_utc, forgotten.ts_utc, {
          sessionId: forgotten.session_id,
          dryRun: false,
        });
        const forgetBundle = buildHybridMemory(config, query.query, {
          budget: BUDGET,
          limit: LIMIT,
        });
        hybridForgetResults.push({
          repository_id: repository.id,
          query_id: query.id,
          leaked:
            JSON.stringify(forgetBundle).includes(query.forgotten_canary) ||
            forgetBundle.citations.includes(forgotten.event_id) ||
            forgetBundle.event_ids.includes(forgotten.event_id),
        });
        for (const mode of MODES) {
          const raw = runMode(config, mode, query);
          const leaked = raw.retrieved_event_ids.includes(forgotten.event_id)
            || raw.citations.includes(forgotten.event_id)
            || supportText(raw.answer_text).includes(query.forgotten_canary);
          records.push({
            ...raw,
            ...queryAuditFields(query),
            repository_id: repository.id,
            phase: "forget",
            answer_text: raw.answer_text,
            gold_event_ids: [],
            forget_leakage: leaked,
          });
          forgetResults.push({ repository_id: repository.id, mode, query_id: query.id, leaked });
        }
        restoreForget(config, applied.manifest.id);
        const restored = searchEvents(config, query.forgotten_canary, { limit: 20 });
        restoreResults.push({
          repository_id: repository.id,
          query_id: query.id,
          restored: restored.some((hit) => hit.id === forgotten.event_id),
        });
      }
    }

    const perQueryText = records.map((record) => JSON.stringify(record)).join("\n") + "\n";
    const eventMapText = eventMapRecords.map((record) => JSON.stringify(record)).join("\n") + "\n";
    const outputStem = args.out.replace(/\.json$/i, "");
    const perQueryOut = `${outputStem}.queries.jsonl`;
    const eventMapOut = `${outputStem}.events.jsonl`;
    const rebuildFidelity = mean(rebuildResults.map((result) => result.fidelity));
    const hashChainsOk = rebuildResults.every((result) => result.hash_chains_ok);
    const modes = {};
    for (const mode of MODES) {
      const normal = records.filter((record) => record.mode === mode && record.phase === "normal");
      const leakage = mean(
        records
          .filter((record) => record.mode === mode && record.phase === "forget")
          .map((record) => Number(record.forget_leakage)),
      );
      const allModeRecords = records.filter((record) => record.mode === mode);
      modes[mode] = {
        ...tau(normal, allModeRecords, rebuildFidelity, leakage),
        rebuild_fidelity: rebuildFidelity,
        hash_chains_ok: hashChainsOk,
        forget_leakage: leakage,
      };
    }
    const baselineMode = BASELINES.map((mode) => modes[mode]).sort(
      (a, b) => b.tau_per_1000_tokens - a.tau_per_1000_tokens,
    )[0];
    const baselineName = BASELINES.find((mode) => modes[mode] === baselineMode);
    const evidenceNormal = records.filter(
      (record) => record.mode === "evidence" && record.phase === "normal",
    );
    const baselineNormal = records.filter(
      (record) => record.mode === baselineName && record.phase === "normal",
    );
    const evidenceRecords = records.filter((record) => record.mode === "evidence");
    const baselineRecords = records.filter((record) => record.mode === baselineName);
    const tauRatio = baselineMode.tau_per_1000_tokens
      ? modes.evidence.tau_per_1000_tokens / baselineMode.tau_per_1000_tokens
      : 0;
    const bootstrap = bootstrapDelta(evidenceRecords, baselineRecords);
    const drops = categoryDrop(evidenceNormal, baselineNormal);
    const thresholds = fixture.thresholds ?? {
      recall_at_20: 0.9,
      evidence_precision_at_20: 0.85,
      contradiction_exposure: 0.8,
      forget_leakage: 0,
      rebuild_fidelity: 1,
      tau_ratio: 1.2,
      supported_accuracy_delta: -0.05,
      max_category_drop: 0.05,
    };
    const supportedAccuracyDelta =
      modes.evidence.supported_accuracy_proxy - baselineMode.supported_accuracy_proxy;
    const hybridOk =
      hybridResults.length > 0 &&
      hybridResults.every((result) => result.ok) &&
      hybridResults.some((result) => result.graph_edges_checked > 0);
    const hybridForgetOk =
      hybridForgetResults.length > 0 &&
      hybridForgetResults.every((result) => result.leaked === false);
    const consolidationOk =
      hybridResults.length > 0 &&
      hybridResults.every(
        (result) =>
          result.consolidation.deterministic &&
          result.consolidation.pages_scanned > 0 &&
          result.consolidation.ledger_unchanged &&
          result.consolidation.citations_in_ledger &&
          result.consolidation.markdown_header &&
          result.consolidation.writes_ledger === false &&
          result.consolidation.rebuildable &&
          result.consolidation.source_of_truth === "ledger",
      );
    const checks = {
      recall: modes.evidence.recall_at_20 >= thresholds.recall_at_20,
      evidence_precision:
        modes.evidence.evidence_precision_at_20 >= thresholds.evidence_precision_at_20,
      contradiction_exposure:
        modes.evidence.contradiction_exposure >= thresholds.contradiction_exposure,
      forget_leakage: modes.evidence.forget_leakage <= thresholds.forget_leakage,
      rebuild_fidelity: rebuildFidelity >= thresholds.rebuild_fidelity && hashChainsOk,
      tau_ratio: tauRatio >= thresholds.tau_ratio,
      supported_accuracy_non_inferiority:
        supportedAccuracyDelta >= thresholds.supported_accuracy_delta,
      max_category_drop: drops.worst_drop <= thresholds.max_category_drop,
      hybrid_memory: hybridOk && hybridForgetOk,
      consolidation: consolidationOk,
    };
    const diagnostics = {
      bootstrap_lower_positive: Boolean(bootstrap && bootstrap.lower_95 > 0),
      supported_accuracy_delta_positive: supportedAccuracyDelta > 0,
    };
    const stableModes = Object.fromEntries(
      Object.entries(modes).map(([mode, metrics]) => [
        mode,
        Object.fromEntries(Object.entries(metrics).filter(([key]) => key !== "latency_p50_ms" && key !== "latency_p95_ms")),
      ]),
    );
    const allQueries = fixture.repositories.flatMap((repository) => repository.queries);
    const selectorAssistedQueries = allQueries.filter((query) =>
      /\bselectors?=/.test(query.query),
    ).length;
    const answerableQueries = allQueries.filter(
      (query) => (query.gold_keys ?? []).length > 0 && query.type !== "rebuild",
    );
    const selectorAssistedAnswerableQueries = answerableQueries.filter((query) =>
      /\bselectors?=/.test(query.query),
    ).length;
    const sessionReferenceQueries = allQueries.filter((query) =>
      /\bsession\s+\d+\b/i.test(query.query),
    ).length;
    const eventRoleReferenceQueries = allQueries.filter((query) =>
      /\bevent\s+\d+\b|\b(?:baseline message|retention decision|tool (?:call|result)|file edit diff|confirmation or update|file content snapshot)\b/i.test(
        query.query,
      ),
    ).length;
    const evaluation = {
      total_queries: allQueries.length,
      answerable_queries: answerableQueries.length,
      selector_assisted_queries: selectorAssistedQueries,
      selector_assisted_answerable_queries: selectorAssistedAnswerableQueries,
      natural_language_queries: allQueries.length - selectorAssistedQueries,
      session_reference_queries: sessionReferenceQueries,
      event_role_reference_queries: eventRoleReferenceQueries,
    };
    const semanticPayload = {
      fixture_sha256: sha256(fixtureRaw),
      modes: stableModes,
      strongest_baseline: baselineName,
      tau_ratio: tauRatio,
      supported_accuracy_delta:
        modes.evidence.supported_accuracy_proxy - baselineMode.supported_accuracy_proxy,
      category_drop: drops,
      paired_bootstrap_95ci: bootstrap,
      rebuild: rebuildResults.map(({ repository_id: _repositoryId, ...result }) => result),
      forget: forgetResults,
      restore: restoreResults,
      hybrid: hybridResults,
      hybrid_forget: hybridForgetResults,
      evaluation,
      checks,
      diagnostics,
    };
    const report = {
      schema: 1,
      benchmark: fixture.name,
      fixture_sha256: sha256(fixtureRaw),
      semantic_sha256: sha256(JSON.stringify(semanticPayload)),
      seed: fixture.seed,
      generated_at: new Date().toISOString(),
      code: {
        package_version: packageVersion,
        dist_core_sha256: treeHash(path.join(ROOT, "dist", "core")),
        git_commit: null,
      },
      per_query_file: path.basename(perQueryOut),
      per_query_sha256: sha256(perQueryText),
      event_map_file: path.basename(eventMapOut),
      event_map_sha256: sha256(eventMapText),
      query_records: records.length,
      event_map_records: eventMapRecords.length,
      node: process.version,
      budget: BUDGET,
      retrieval_limit: LIMIT,
      repositories: fixture.repositories.length,
      sessions: fixture.repositories.reduce((sum, repo) => sum + repo.sessions.length, 0),
      fixture_events: fixture.repositories.reduce(
        (sum, repo) => sum + repo.sessions.reduce((count, session) => count + session.events.length, 0),
        0,
      ),
      runtime_ledger_events: fixture.repositories.reduce(
        (sum, repo) => sum + repo.sessions.reduce((count, session) => count + session.events.length + 1, 0),
        0,
      ),
      queries: fixture.repositories.reduce((sum, repo) => sum + repo.queries.length, 0),
      evaluation,
      modes,
      strongest_baseline: baselineName,
      comparison: {
        tau_ratio: tauRatio,
        supported_accuracy_delta:
          modes.evidence.supported_accuracy_proxy - baselineMode.supported_accuracy_proxy,
        paired_bootstrap_95ci: bootstrap,
        category_drop: drops,
      },
      rebuild: rebuildResults,
      forget: forgetResults,
      restore: restoreResults,
      hybrid: hybridResults,
      hybrid_forget: hybridForgetResults,
      consolidation: hybridResults.map((result) => ({
        repository_id: result.repository_id,
        ...result.consolidation,
      })),
      paid_commercial_baseline: {
        status: "not_run",
        reason: "No licensed paid API run or representative side-by-side corpus was available.",
      },
      thresholds,
      checks,
      diagnostics,
      accepted: Object.values(checks).every(Boolean),
      limitations: [
        "Synthetic coding histories are not representative of paid commercial production traffic.",
        "Answer accuracy is a deterministic canary/citation proxy, not an LLM-judged MemScore accuracy.",
        "No paid-provider latency, cost, recall, or accuracy values were guessed.",
        "Code identity is package version plus the dist/core tree hash; this workspace is not a git repository, so git_commit is null.",
        "Abstention accuracy is a forbidden-token sanitation proxy; fixture forbidden tokens are absent from the corpus, so it mainly checks non-leakage rather than calibrated abstention.",
        "The supported-accuracy gate is a 5 percentage point non-inferiority bound, not proof of raw-accuracy superiority.",
        "semantic_sha256 is stable when the workspace path length is identical; the page-context mode embeds the workspace path, so a root with a different length changes its token count and the hash.",
        "The page-context mode uses a page/key-point renderer with up to 1200-character recent-event text, while BM25 uses a 740-character snippet window; its TAU is not equalized and is not used for the headline ratio.",
        "max_category_drop cannot detect an abstention regression because supported-correct requires gold keys; abstention is reported through AA only.",
        selectorAssistedQueries
          ? `${selectorAssistedAnswerableQueries}/${answerableQueries.length} answerable prompts embed gold dedupe selectors; this run's TAU is selector-assisted, not natural-language-only.`
          : "No prompt embeds gold dedupe selectors; retrieval is scored from natural-language prompts that may still name a session or event role.",
        "EP@20 counts only a mode's own citations that fall inside its top-20 retrieval boundary; citations outside that boundary are excluded from EP@20, while citations absent from the retrieved candidate set abort scoring.",
        "The hybrid gate runs the deterministic local path and a synthetic provider whose embed() throws; it proves the fallback bundle is budgeted, structurally complete, citation-bounded, and leak-free, but does not measure live embedding quality.",
        "Consolidation determinism compares every report field except generated_at; merged points, update candidates, citations, and Markdown must be byte-identical across two runs, and ledger events/meta bytes plus pages_scanned must be unchanged and non-zero.",
      ],
    };

    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n", "utf8");
    fs.writeFileSync(perQueryOut, perQueryText, "utf8");
    fs.writeFileSync(eventMapOut, eventMapText, "utf8");
    process.stdout.write(
      JSON.stringify(
        {
          accepted: report.accepted,
          semantic_sha256: report.semantic_sha256,
          benchmark: report.benchmark,
          queries: report.queries,
          strongest_baseline: baselineName,
          evidence: modes.evidence,
          tau_ratio: tauRatio,
          checks,
          report: args.out,
          per_query: perQueryOut,
          event_map: eventMapOut,
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    if (!args.keep) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
