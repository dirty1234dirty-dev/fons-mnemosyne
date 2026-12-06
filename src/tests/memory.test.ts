import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sessionFile } from "../core/config.js";
import { ingestDocuments } from "../core/documents.js";
import {
  buildHybridMemory,
  buildHybridMemoryAsync,
  consolidateMemory,
} from "../core/memory.js";
import { ensurePagesForSession, loadAllPages } from "../core/pages.js";
import { startSession } from "../core/sessions.js";
import { applyForget } from "../core/tombstones.js";
import { atomicWrite } from "../core/util.js";
import type { EmbeddingProvider } from "../core/adapters.js";
import { makeWorkspace } from "./helpers.js";

type HybridBundle = ReturnType<typeof buildHybridMemory>;

function graphMarkdown(bundle: HybridBundle): string {
  const heading = "## Graph provenance";
  const start = bundle.markdown.indexOf(heading);
  assert.notEqual(start, -1);
  const contentStart = start + heading.length;
  const end = bundle.markdown.indexOf("\n\n## Evidence", contentStart);
  assert.notEqual(end, -1);
  return bundle.markdown.slice(contentStart, end);
}

function assertGraphParity(bundle: HybridBundle): void {
  const markdown = graphMarkdown(bundle);
  const nodeLines = markdown
    .split("\n")
    .filter((line) => new RegExp("^- \\[(?:session|file|decision|document)\\] `").test(line));
  const markdownNodeIds = nodeLines.map((line) => line.match(/^- \[[^\]]+\] `([^`]+)`/)?.[1]);
  assert.deepEqual(markdownNodeIds, bundle.sections.graph.nodes.map((node) => node.id));
  assert.deepEqual(
    [...bundle.graph_node_ids].sort(),
    bundle.sections.graph.nodes.map((node) => node.id).sort(),
  );

  const edgeLines = markdown
    .split("\n")
    .filter((line) => new RegExp("^- (?:touched|decided|ingested): `").test(line));
  const markdownEdges = edgeLines.map((line) => {
    const match = line.match(/^- (touched|decided|ingested): `([^`]+)` → `([^`]+)` · event `([^`]+)`$/);
    assert.ok(match, `invalid graph edge Markdown: ${line}`);
    return { kind: match[1], from: match[2], to: match[3], event_id: match[4] };
  });
  assert.deepEqual(
    markdownEdges,
    bundle.sections.graph.edges.map((edge) => ({
      kind: edge.kind,
      from: edge.from,
      to: edge.to,
      event_id: edge.event_id,
    })),
  );
  const nodeIds = new Set(bundle.sections.graph.nodes.map((node) => node.id));
  assert.ok(bundle.sections.graph.edges.every((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)));
}

test("hybrid memory combines all local layers with ledger provenance", () => {
  const ws = makeWorkspace("fons-mnemosyne-hybrid-layers-");
  try {
    atomicWrite(
      path.join(ws.config.paths.core, "project.md"),
      "# Project memory\n\n- Hybrid recall keeps the ledger authoritative.\n",
    );
    const ledger = startSession(ws.config, { title: "Hybrid recall" });
    const decision = ledger.append("user.message", {
      text: "Decision: use SQLite with WAL for local memory storage in src/db.ts.",
    });
    const todo = ledger.append("assistant.message", {
      text: "Next step: add migration coverage for SQLite storage.",
    });
    const file = ledger.append("file.edit", { path: "src/db.ts", diff: "+ SQLite storage" });
    assert.ok(decision && todo && file);
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const batch = ingestDocuments(
      ws.config,
      [{ name: "SQLite storage runbook", content: "SQLite storage uses WAL checkpoints.", space: "ops" }],
      { sessionId: ledger.meta.id },
    );
    const document = batch.results[0].document;

    const bundle = buildHybridMemory(ws.config, "SQLite storage", { budget: 4000, limit: 12 });
    assert.equal(bundle.schema, 1);
    assert.equal(bundle.source_of_truth, "ledger");
    assert.deepEqual(bundle.retrieval, {
      bm25: true,
      graph: true,
      cosine: false,
      rerank: "bm25+graph+evidence",
    });
    for (const heading of [
      "Working memory",
      "Episodic memory",
      "Archival memory",
      "Graph provenance",
      "Evidence",
      "Recent transcript",
    ]) {
      assert.match(bundle.markdown, new RegExp(heading));
    }
    assert.match(bundle.sections.working.core_files["project.md"] ?? "", /ledger authoritative/);
    assert.ok(bundle.sections.working.decisions.some((point) => /SQLite/.test(point.text)));
    assert.ok(bundle.sections.episodic.pages.length > 0);
    assert.ok(bundle.sections.episodic.pages.some((page) => page.key_points.some((point) => point.kind === "decision")));
    assert.ok(bundle.sections.archival.pages.length > 0);
    assert.ok(bundle.sections.archival.events.length > 0);
    assert.ok(bundle.sections.archival.documents.some((hit) => hit.doc_id === document.doc_id));
    assert.ok(bundle.sections.graph.nodes.length > 0);
    assert.ok(bundle.sections.graph.edges.length > 0);
    assertGraphParity(bundle);
    assertGraphParity(buildHybridMemory(ws.config, "SQLite storage", { budget: 512, limit: 12 }));
    assert.ok(bundle.sections.graph.nodes.some((node) => node.id === `session:${ledger.meta.id}`));
    assert.ok(bundle.sections.graph.nodes.some((node) => node.id === "file:src/db.ts"));
    assert.ok(bundle.sections.graph.nodes.some((node) => node.id === `document:${document.doc_id}`));
    assert.ok(bundle.sections.graph.nodes.some((node) => node.kind === "decision"));
    assert.ok(bundle.sections.evidence.citations.includes(decision.event_id));
    assert.ok(bundle.sections.recent_transcript.events.some((event) => event.event_id === decision.event_id));
    assert.ok(bundle.page_ids.length > 0);
    assert.ok(bundle.event_ids.includes(decision.event_id));
    assert.ok(bundle.document_ids.includes(document.doc_id));
    assert.ok(bundle.graph_node_ids.includes(`file:src/db.ts`));
    assert.ok(bundle.citations.includes(decision.event_id));
    assert.ok(bundle.tokens <= bundle.budget + 32);
    assert.equal(bundle.compression.strategy, "priority-extractive");
    assert.ok(bundle.compression.original_tokens > bundle.compression.compressed_tokens);
  } finally {
    ws.cleanup();
  }
});

test("priority points survive compression and markdown stays within budget", () => {
  const ws = makeWorkspace("fons-mnemosyne-hybrid-budget-");
  try {
    const ledger = startSession(ws.config, { title: "Compression priority" });
    const decision = ledger.append("user.message", {
      text: [
        "Decision: priority-decision-canary uses SQLite.",
        `${"generic-summary-canary ".repeat(300)}`,
        "TODO: priority-todo-canary adds migration tests.",
      ].join("\n"),
    });
    assert.ok(decision);
    ensurePagesForSession(ws.config, ledger.meta, { force: true });

    const bundle = buildHybridMemory(ws.config, "priority-decision-canary", { budget: 700, limit: 4 });
    assert.ok(bundle.tokens <= bundle.budget + 32);
    assert.match(bundle.markdown, /priority-decision-canary/);
    assert.match(bundle.markdown, /priority-todo-canary/);
    const page = bundle.sections.episodic.pages.find((item) => item.page_id === bundle.page_ids[0]);
    assert.ok(page);
    assert.ok(page.key_points.some((point) => point.kind === "decision" && /priority-decision-canary/.test(point.text)));
    assert.ok(page.key_points.some((point) => point.kind === "todo" && /priority-todo-canary/.test(point.text)));
    assert.ok(bundle.compression.original_tokens > bundle.compression.compressed_tokens);
  } finally {
    ws.cleanup();
  }
});

test("forgotten events and pages cannot re-enter hybrid memory", () => {
  const ws = makeWorkspace("fons-mnemosyne-hybrid-forget-");
  try {
    const ledger = startSession(ws.config, { title: "Hybrid forget" });
    const forgotten = ledger.append("user.message", {
      text: "Decision: forgotten-hybrid-canary is the secret storage value.",
    });
    ledger.append("assistant.message", { text: "visible-hybrid-canary remains available." });
    assert.ok(forgotten);
    const oldPages = ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const before = buildHybridMemory(ws.config, "forgotten-hybrid-canary", { budget: 1800 });
    assert.match(before.markdown, /forgotten-hybrid-canary/);

    applyForget(ws.config, forgotten.ts_utc, forgotten.ts_utc, {
      dryRun: false,
      sessionId: ledger.meta.id,
    });
    const after = buildHybridMemory(ws.config, "forgotten-hybrid-canary", { budget: 1800 });
    assert.doesNotMatch(after.markdown, /forgotten-hybrid-canary/);
    assert.doesNotMatch(JSON.stringify(after.sections), /forgotten-hybrid-canary/);
    assert.ok(!after.event_ids.includes(forgotten.event_id));
    assert.ok(oldPages.every((page) => !after.page_ids.includes(page.id)));
    assert.match(after.markdown, /visible-hybrid-canary/);
  } finally {
    ws.cleanup();
  }
});

test("consolidation dedupes key points and reports explicit updates with source unions", () => {
  const ws = makeWorkspace("fons-mnemosyne-hybrid-consolidate-");
  try {
    const first = startSession(ws.config, { title: "First SQLite decision" });
    const firstDecision = first.append("user.message", {
      text: "Decision: use SQLite for local storage.",
    });
    assert.ok(firstDecision);
    const firstPages = ensurePagesForSession(ws.config, first.meta, { force: true });

    const second = startSession(ws.config, { title: "Repeated SQLite decision" });
    const secondDecision = second.append("user.message", {
      text: "Decision: use SQLite for local storage.",
    });
    assert.ok(secondDecision);
    const secondPages = ensurePagesForSession(ws.config, second.meta, { force: true });

    const update = startSession(ws.config, { title: "PostgreSQL update" });
    const updateDecision = update.append("user.message", {
      text: "Decision: switch from SQLite to PostgreSQL for local storage.",
    });
    assert.ok(updateDecision);
    const updatePages = ensurePagesForSession(ws.config, update.meta, { force: true });
    const ledgersBefore = [first, second, update].map((ledger) =>
      fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl")),
    );

    const report = consolidateMemory(ws.config, { limit: 20 });
    const duplicate = report.merged_points.find((point) => point.text === "Decision: use SQLite for local storage.");
    assert.ok(duplicate);
    assert.deepEqual(duplicate.page_ids, [
      ...firstPages.map((page) => page.id),
      ...secondPages.map((page) => page.id),
    ].sort());
    assert.deepEqual(duplicate.event_ids, [firstDecision.event_id, secondDecision.event_id].sort());
    assert.equal(duplicate.sources.length, 2);
    const candidate = report.update_candidates.find((item) => item.current.event_id === updateDecision.event_id);
    assert.ok(candidate);
    assert.ok(candidate.historical.some((item) => item.event_id === firstDecision.event_id));
    assert.ok(candidate.historical.some((item) => item.event_id === secondDecision.event_id));
    assert.deepEqual(candidate.current.page_ids, updatePages.map((page) => page.id).sort());
    assert.equal(report.writes_ledger, false);
    assert.equal(report.rebuildable, true);

    const again = consolidateMemory(ws.config, { limit: 20 });
    assert.deepEqual(again.merged_points, report.merged_points);
    assert.deepEqual(again.update_candidates, report.update_candidates);
    assert.deepEqual(again.citations, report.citations);
    const ledgersAfter = [first, second, update].map((ledger) =>
      fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl")),
    );
    assert.deepEqual(ledgersAfter, ledgersBefore);
  } finally {
    ws.cleanup();
  }
});

test("async hybrid memory cosine-reranks without persisting embeddings", async () => {
  const ws = makeWorkspace("fons-mnemosyne-hybrid-cosine-");
  try {
    const ledger = startSession(ws.config, { title: "Semantic recall" });
    ledger.append("user.message", { text: "Decision: SQLite storage uses WAL mode." });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const batch = ingestDocuments(
      ws.config,
      [{ name: "SQLite operations", content: "SQLite storage checkpoint operations.", space: "ops" }],
      { sessionId: ledger.meta.id },
    );
    const inputsSeen: string[] = [];
    let healthCalls = 0;
    let embedCalls = 0;
    const provider: EmbeddingProvider = {
      name: "test-local-embeddings",
      async health() {
        healthCalls++;
        return { ok: true };
      },
      async embed(inputs) {
        embedCalls++;
        inputsSeen.push(...inputs);
        return inputs.map((input) => input === "SQLite" ? [1, 0] : input.includes("SQLite") ? [0.9, 0.1] : [0, 1]);
      },
    };

    const bundle = await buildHybridMemoryAsync(ws.config, "SQLite", {
      budget: 2400,
      embeddingProvider: provider,
    });
    assert.equal(healthCalls, 1);
    assert.equal(embedCalls, 1);
    assert.equal(inputsSeen[0], "SQLite");
    assert.ok(inputsSeen.some((input) => input.includes("SQLite operations")));
    assert.equal(bundle.retrieval.cosine, true);
    assert.equal(bundle.retrieval.rerank, "bm25+graph+evidence+cosine");
    assert.ok(bundle.sections.archival.documents.some((hit) => hit.doc_id === batch.results[0].document.doc_id));
    assert.ok(loadAllPages(ws.config, { ensure: false }).every((page) => page.embedding === undefined));
  } finally {
    ws.cleanup();
  }
});

test("async provider health and embedding failures fall back to local memory", async () => {
  const ws = makeWorkspace("fons-mnemosyne-hybrid-provider-fallback-");
  try {
    const ledger = startSession(ws.config, { title: "Provider fallback" });
    ledger.append("user.message", { text: "Decision: SQLite remains the local storage engine." });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const unhealthy: EmbeddingProvider = {
      name: "unhealthy-test",
      async health() { return { ok: false, detail: "offline" }; },
      async embed() { throw new Error("must not be called"); },
    };
    const brokenEmbed: EmbeddingProvider = {
      name: "broken-embed-test",
      async health() { return { ok: true }; },
      async embed() { throw new Error("offline"); },
    };
    for (const provider of [unhealthy, brokenEmbed]) {
      const bundle = await buildHybridMemoryAsync(ws.config, "SQLite", {
        budget: 1800,
        embeddingProvider: provider,
      });
      assert.equal(bundle.retrieval.cosine, false);
      assert.equal(bundle.retrieval.rerank, "bm25+graph+evidence");
      assert.ok(bundle.warnings.some((warning) => /fallback/.test(warning)));
      assert.match(bundle.markdown, /SQLite/);
      assert.ok(bundle.sections.episodic.pages.length > 0);
    }
  } finally {
    ws.cleanup();
  }
});
