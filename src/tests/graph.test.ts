import test from "node:test";
import assert from "node:assert/strict";
import { buildGraph } from "../core/graph.js";
import { ensurePagesForSession } from "../core/pages.js";
import { deleteDocument, ingestDocuments } from "../core/documents.js";
import { startSession } from "../core/sessions.js";
import { makeWorkspace } from "./helpers.js";

test("provenance graph links sessions to files, decisions, and documents", () => {
  const ws = makeWorkspace("fons-mnemosyne-graph-");
  try {
    const ledger = startSession(ws.config, { title: "Graph work" });
    ledger.append("user.message", { text: "Decision: adopt the provenance graph." });
    ledger.append("assistant.message", { text: "I updated src/app.ts with the new wiring." });
    ledger.append("file.edit", { path: "src/app.ts", diff: "+ wiring" });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const batch = ingestDocuments(
      ws.config,
      [{ name: "Graph runbook", content: "Graph nodes must cite their events.", space: "ops" }],
      { sessionId: ledger.meta.id },
    );
    const doc = batch.results[0].document;

    const graph = buildGraph(ws.config);
    const ids = new Set(graph.nodes.map((node) => node.id));
    assert.ok(ids.has(`session:${ledger.meta.id}`));
    assert.ok(ids.has("file:src/app.ts"));
    assert.ok(ids.has(`document:${doc.doc_id}`));
    assert.ok([...ids].some((id) => id.startsWith("decision:")));
    assert.ok(graph.edge_counts.touched >= 1);
    assert.ok(graph.edge_counts.ingested >= 1);
    assert.ok(graph.edge_counts.decided >= 1);
    assert.equal(graph.truncated, false);

    const fileNode = graph.nodes.find((node) => node.id === "file:src/app.ts");
    assert.ok(fileNode);
    assert.ok(fileNode.source_event_ids.length >= 1);
    const docEdge = graph.edges.find(
      (edge) => edge.kind === "ingested" && edge.to === `document:${doc.doc_id}`,
    );
    assert.ok(docEdge);
    assert.equal(docEdge.session_id, ledger.meta.id);

    deleteDocument(ws.config, doc.doc_id);
    const afterDelete = buildGraph(ws.config);
    assert.equal(afterDelete.nodes.some((node) => node.id === `document:${doc.doc_id}`), false);
    assert.equal(afterDelete.edges.some((edge) => edge.kind === "ingested"), false);
  } finally {
    ws.cleanup();
  }
});

test("graph limits are enforced and reported", () => {
  const ws = makeWorkspace("fons-mnemosyne-graph-limit-");
  try {
    const ledger = startSession(ws.config, { title: "Limited" });
    ledger.append("file.edit", { path: "a.ts", diff: "+a" });
    ledger.append("file.edit", { path: "b.ts", diff: "+b" });
    ledger.append("file.edit", { path: "c.ts", diff: "+c" });
    const graph = buildGraph(ws.config, { limit: 2, edgeLimit: 1 });
    assert.equal(graph.nodes.length, 2);
    assert.equal(graph.edges.length <= 1, true);
    assert.equal(graph.truncated, true);
  } finally {
    ws.cleanup();
  }
});