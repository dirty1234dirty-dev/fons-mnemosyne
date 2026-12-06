import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  chunkDocumentText,
  deleteDocument,
  documentIdFor,
  documentsStats,
  getDocument,
  ingestDocuments,
  latestDocuments,
  loadDocumentIndex,
  resetDocumentCaches,
  searchDocuments,
} from "../core/documents.js";
import { getSession, startSession } from "../core/sessions.js";
import { applyForget, restoreForget } from "../core/tombstones.js";
import { sha256 } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

test("chunkDocumentText produces overlapping, deterministic, offset-accurate chunks", () => {
  const content = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
  const chunks = chunkDocumentText(content, 240, 40);
  assert.ok(chunks.length > 1);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks[chunks.length - 1].end, content.length);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    assert.equal(chunk.index, i);
    assert.equal(chunk.text, content.slice(chunk.start, chunk.end));
    assert.ok(chunk.end > chunk.start);
    if (i > 0) {
      assert.ok(chunk.start <= chunks[i - 1].end, "chunks must not leave gaps");
      assert.ok(chunk.start > chunks[i - 1].start, "chunks must advance");
    }
  }
  const again = chunkDocumentText(content, 240, 40);
  assert.deepEqual(again, chunks);
  assert.deepEqual(chunkDocumentText("", 240, 40), []);
  assert.throws(() => chunkDocumentText(content, 100), /at least 200/);
  assert.throws(() => chunkDocumentText(content, 240, 240), /smaller than chunk size/);
});

test("document ingest, versioning, delete, revive, and space isolation", () => {
  const ws = makeWorkspace("fons-mnemosyne-docs-");
  try {
    const batch = ingestDocuments(ws.config, [
      {
        name: "Quantum notes",
        content: "Quantum entanglement enables distributed key agreement across nodes.",
        space: "research",
      },
      {
        name: "Quantum mirror",
        content: "A duplicate title in another space.",
        space: "archive",
      },
      {
        name: "Groceries",
        content: "Milk, eggs, and a very long cucumber.",
        space: "notes",
        externalId: "grocery-list",
      },
    ]);
    assert.equal(batch.created_session, true);
    assert.equal(batch.results.length, 3);
    assert.equal(batch.results[0].document.version, 1);
    assert.equal(batch.results[0].document.rev, 1);
    assert.ok(batch.results[0].document.chunks >= 1);
    assert.equal(getSession(ws.config, batch.session_id).meta.status, "closed");

    assert.equal(latestDocuments(ws.config).length, 3);
    assert.equal(latestDocuments(ws.config, { space: "research" }).length, 1);
    assert.equal(documentsStats(ws.config).documents, 3);
    assert.deepEqual(documentsStats(ws.config).spaces, ["archive", "notes", "research"]);

    const idA = documentIdFor("research", "Quantum notes");
    const idB = documentIdFor("archive", "Quantum mirror");
    assert.notEqual(idA, idB);
    assert.equal(batch.results[0].document.doc_id, idA);
    assert.equal(batch.results[2].document.doc_id, documentIdFor("notes", "grocery-list"));

    const hits = searchDocuments(ws.config, "quantum entanglement");
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].doc_id, idA);
    assert.equal(hits[0].kind, "document");
    assert.ok(hits[0].snippet.toLowerCase().includes("quantum"));

    const scoped = searchDocuments(ws.config, "quantum", { space: "archive", limit: 5 });
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0].doc_id, idB);

    const unchanged = ingestDocuments(ws.config, [
      {
        name: "Quantum notes",
        content: "Quantum entanglement enables distributed key agreement across nodes.",
        space: "research",
      },
    ]);
    assert.equal(unchanged.results[0].unchanged, true);
    assert.equal(unchanged.results[0].document.version, 1);

    const updated = ingestDocuments(ws.config, [
      {
        name: "Quantum notes",
        content: "Quantum decoherence replaces the entanglement discussion entirely.",
        space: "research",
      },
    ]);
    assert.equal(updated.results[0].unchanged, false);
    assert.equal(updated.results[0].document.version, 2);
    assert.equal(updated.results[0].document.rev, 2);
    assert.equal(searchDocuments(ws.config, "decoherence")[0]?.doc_id, idA);

    const deleted = deleteDocument(ws.config, idA);
    assert.equal(deleted.status, "deleted");
    assert.equal(getSession(ws.config, deleted.session_id).meta.status, "closed");
    assert.equal(latestDocuments(ws.config).length, 2);
    assert.equal(latestDocuments(ws.config, { includeDeleted: true }).length, 3);
    assert.equal(searchDocuments(ws.config, "decoherence").length, 0);
    const deletedView = getDocument(ws.config, idA, { includeContent: true });
    assert.equal(deletedView.record.status, "deleted");
    assert.equal(deletedView.content, undefined);

    const revived = ingestDocuments(ws.config, [
      {
        name: "Quantum notes",
        content: "Quantum decoherence replaces the entanglement discussion entirely.",
        space: "research",
      },
    ]);
    assert.equal(revived.results[0].document.status, "active");
    assert.equal(revived.results[0].document.version, 3);
    assert.equal(searchDocuments(ws.config, "decoherence").length, 1);

    assert.throws(
      () => ingestDocuments(ws.config, [{ name: "bad", content: "x", space: "a/b" }]),
      /Invalid space/,
    );
    assert.throws(
      () => deleteDocument(ws.config, "not-a-doc-id"),
      /Invalid document id/,
    );
    assert.throws(
      () => deleteDocument(ws.config, idB, { space: "research" }),
      /is not in space/,
    );
  } finally {
    ws.cleanup();
  }
});

test("document events are reserved and cannot be forged through generic appends", () => {
  const ws = makeWorkspace("fons-mnemosyne-docs-reserved-");
  try {
    const ledger = startSession(ws.config, { title: "Reserved" });
    assert.throws(
      () => ledger.append("document.ingest", { name: "fake" }),
      /reserved for the document library/,
    );
    assert.throws(
      () => ledger.append("document.delete", { doc_id: "doc_00000000000000000000" }),
      /reserved for the document library/,
    );
    assert.throws(
      () => ledger.append("session.end", { status: "closed" }),
      /reserved for session lifecycle/,
    );
    const note = ledger.append("note", { text: "normal notes still work" });
    assert.ok(note);
  } finally {
    ws.cleanup();
  }
});

test("forgetting a document removes it from search and restore brings it back", () => {
  const ws = makeWorkspace("fons-mnemosyne-docs-forget-");
  try {
    const batch = ingestDocuments(ws.config, [
      { name: "Retention memo", content: "Project halcyon retires in March.", space: "legal" },
    ]);
    assert.equal(searchDocuments(ws.config, "halcyon").length, 1);
    const meta = getSession(ws.config, batch.session_id).meta;
    const forget = applyForget(ws.config, meta.started_at, meta.last_event_at, {
      dryRun: false,
      reason: "test forget",
    });
    assert.equal(forget.dryRun, false);
    assert.equal(latestDocuments(ws.config).length, 0);
    assert.equal(searchDocuments(ws.config, "halcyon").length, 0);
    assert.equal(documentsStats(ws.config).events, 0);

    restoreForget(ws.config, forget.manifest.id);
    assert.equal(latestDocuments(ws.config).length, 1);
    assert.equal(searchDocuments(ws.config, "halcyon").length, 1);
  } finally {
    ws.cleanup();
  }
});

test("forget, re-ingest, and restore keep revisions monotonic", () => {
  const ws = makeWorkspace("fons-mnemosyne-docs-forget-rev-");
  try {
    const first = ingestDocuments(ws.config, [
      { name: "Ledger memo", content: "Zephyr retention policy is active.", space: "legal" },
    ]);
    const docId = first.results[0].document.doc_id;
    const meta = getSession(ws.config, first.session_id).meta;
    const forget = applyForget(ws.config, meta.started_at, meta.last_event_at, {
      dryRun: false,
      reason: "forget before re-ingest",
    });
    assert.equal(searchDocuments(ws.config, "zephyr").length, 0);

    const second = ingestDocuments(ws.config, [
      { name: "Ledger memo", content: "Zephyr retention policy is active.", space: "legal" },
    ]);
    assert.equal(second.results[0].document.doc_id, docId);
    assert.equal(second.results[0].document.version, 2);
    assert.equal(second.results[0].document.rev, 2);

    restoreForget(ws.config, forget.manifest.id);
    const restored = getDocument(ws.config, docId, { includeContent: true });
    assert.equal(restored.record.version, 2);
    assert.equal(restored.record.rev, 2);
    assert.equal(restored.record.status, "active");
    assert.match(restored.content ?? "", /Zephyr/);
    assert.equal(searchDocuments(ws.config, "zephyr").length, 1);

    const third = ingestDocuments(ws.config, [
      { name: "Ledger memo", content: "Zephyr retention policy was revised.", space: "legal" },
    ]);
    assert.equal(third.results[0].document.version, 3);
    assert.equal(third.results[0].document.rev, 3);
  } finally {
    ws.cleanup();
  }
});

test("document index rebuilds from the ledger and rejects tampered blobs", () => {
  const ws = makeWorkspace("fons-mnemosyne-docs-index-");
  try {
    const content = "Integrity hinges on the content addressed blob store.";
    const blobFile = path.join(ws.config.paths.blobs, `${sha256(content)}.txt`);
    fs.mkdirSync(ws.config.paths.blobs, { recursive: true });
    fs.writeFileSync(blobFile, "corrupt pre-existing blob", "utf8");
    const batch = ingestDocuments(ws.config, [{ name: "Integrity", content, space: "core" }]);
    const doc = batch.results[0].document;
    assert.equal(fs.readFileSync(blobFile, "utf8"), content);
    resetDocumentCaches();
    const first = loadDocumentIndex(ws.config, { persist: true });
    assert.equal(first.documents.length, 1);
    assert.equal(first.documents[0].chunks[0].text, content);

    const indexFile = path.join(ws.config.paths.index, "documents.json");
    assert.equal(fs.existsSync(indexFile), true);
    fs.rmSync(indexFile);
    resetDocumentCaches();
    const rebuilt = loadDocumentIndex(ws.config, { persist: true });
    assert.equal(rebuilt.revision, first.revision);
    assert.equal(rebuilt.documents.length, 1);

    const stored = JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
      documents: Array<{ record: { name: string }; chunks: Array<{ text: string }> }>;
    };
    stored.documents[0].record.name = "Fabricated";
    stored.documents[0].chunks[0].text = "Fabricated snippet";
    fs.writeFileSync(indexFile, JSON.stringify(stored), "utf8");
    resetDocumentCaches();
    const rebuiltFromTamper = searchDocuments(ws.config, "integrity");
    assert.equal(rebuiltFromTamper[0]?.name, "Integrity");
    assert.doesNotMatch(rebuiltFromTamper[0]?.snippet ?? "", /Fabricated/);

    assert.equal(doc.sha256, sha256(content));
    assert.equal(fs.existsSync(blobFile), true);
    fs.writeFileSync(blobFile, "tampered content", "utf8");
    assert.throws(() => getDocument(ws.config, doc.doc_id, { includeContent: true }), /integrity/);
    assert.throws(() => loadDocumentIndex(ws.config, { force: true, persist: false }), /integrity/);
    resetDocumentCaches();
    assert.throws(() => searchDocuments(ws.config, "integrity"), /integrity/);
    fs.writeFileSync(blobFile, content, "utf8");

    const metaFile = path.join(ws.config.paths.sessions, batch.session_id, "meta.json");
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as Record<string, unknown>;
    meta.event_count = Number(meta.event_count) + 1;
    fs.writeFileSync(metaFile, JSON.stringify(meta), "utf8");
    resetDocumentCaches();
    assert.throws(() => searchDocuments(ws.config, "integrity"), /verification|meta event count/);
  } finally {
    ws.cleanup();
  }
});