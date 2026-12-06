import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sessionFile } from "../core/config.js";
import { SessionLedger } from "../core/ledger.js";
import {
  buildPagesForSession,
  ensurePagesForSession,
  getPage,
  listPagesForSession,
  loadAllPages,
  pageStats,
  pagesChecksum,
} from "../core/pages.js";
import { startSession } from "../core/sessions.js";
import { exportSession, sessionMarkdown } from "../core/export.js";
import { search } from "../core/search.js";
import { buildHybridMemory } from "../core/memory.js";
import { buildEvidenceBundle } from "../core/evidence.js";
import { runDoctor } from "../core/doctor.js";
import { applyForget, restoreForget } from "../core/tombstones.js";
import type { Page, SessionMeta } from "../core/types.js";
import { sha256, sleepSync } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

interface StorageSnapshotEntry {
  path: string;
  kind: "directory" | "file";
  size?: number;
  hash?: string;
  mtime_ms: number;
  ctime_ms: number;
}

function snapshotStorage(root: string): StorageSnapshotEntry[] {
  const entries: StorageSnapshotEntry[] = [];
  const visit = (directory: string) => {
    const stat = fs.statSync(directory);
    entries.push({
      path: path.relative(root, directory) || ".",
      kind: "directory",
      mtime_ms: stat.mtimeMs,
      ctime_ms: stat.ctimeMs,
    });
    for (const child of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const target = path.join(directory, child.name);
      if (child.isDirectory()) {
        visit(target);
      } else if (child.isFile()) {
        const contents = fs.readFileSync(target);
        const childStat = fs.statSync(target);
        entries.push({
          path: path.relative(root, target),
          kind: "file",
          size: contents.length,
          hash: sha256(contents),
          mtime_ms: childStat.mtimeMs,
          ctime_ms: childStat.ctimeMs,
        });
      }
    }
  };
  visit(root);
  return entries;
}

test("pages extract decisions, open loops, files, and persist to JSONL", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-");
  try {
    const ledger = startSession(ws.config, { title: "Pages test" });
    const user = ledger.append("user.message", {
      text: [
        "We decided to use SQLite for storage.",
        "TODO: add migration tests.",
        "The schema lives in src/db.ts.",
      ].join("\n"),
    });
    const assistant = ledger.append("assistant.message", {
      text: "I will implement the migration and indexes in src/db.ts.",
    });
    ledger.append("file.edit", {
      path: "src/db.ts",
      diff: "+ export const schema = 1;\n",
      additions: 1,
      deletions: 0,
    });
    ledger.append("checkpoint", {
      note: "Database decision recorded",
      summary: "SQLite event storage with migration tests pending.",
    });

    const pages = ensurePagesForSession(ws.config, ledger.meta, { force: true });
    assert.ok(pages.length >= 1);
    const page = pages[0];
    assert.ok(user && assistant);
    assert.ok(page.event_ids.includes(user.event_id));
    assert.ok(page.event_ids.includes(assistant.event_id));
    assert.match(page.decisions.join("\n"), /SQLite/);
    assert.match(page.open_loops.join("\n"), /migration tests/i);
    assert.ok(page.files.includes("src/db.ts"));
    assert.ok(page.tokens > 0);
    assert.ok(page.importance > 0.25);

    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    assert.ok(fs.existsSync(pagesFile));
    const loaded = loadAllPages(ws.config, { sessionId: ledger.meta.id });
    assert.equal(loaded.length, pages.length);
    assert.equal(loaded[0].id, page.id);
  } finally {
    ws.cleanup();
  }
});

test("page segmentation splits long or time-separated turns", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-split-");
  try {
    const ledger = startSession(ws.config, { title: "Segmentation" });
    ledger.append("user.message", { text: `alpha ${"x".repeat(200)}` });
    ledger.append("assistant.message", { text: `beta ${"y".repeat(200)}` });
    ledger.append("user.message", { text: `gamma ${"z".repeat(200)}` });
    ledger.append("assistant.message", { text: `delta ${"w".repeat(200)}` });

    const pages = buildPagesForSession(ws.config, ledger.meta, ledger.events, {
      maxPageTokens: 20,
      timeGapMs: 0,
    });
    assert.ok(pages.length >= 2);
    assert.equal(new Set(pages.map((page) => page.id)).size, pages.length);
    for (const page of pages) {
      assert.ok(page.event_ids.length > 0);
      assert.ok(page.start_ts <= page.end_ts);
    }
  } finally {
    ws.cleanup();
  }
});

test("page cache refreshes when new ledger events arrive", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-cache-");
  try {
    const ledger = startSession(ws.config, { title: "Page cache" });
    ledger.append("user.message", { text: "first-cache-marker" });
    const initialPages = ensurePagesForSession(ws.config, ledger.meta);
    assert.equal(initialPages.length, 1);

    sleepSync(5);
    ledger.append("user.message", { text: "second-cache-marker" });
    const hits = search(ws.config, "second-cache-marker", { type: "page", limit: 5 });
    assert.ok(
      hits.some((hit) => hit.page?.text.includes("second-cache-marker")),
      "page search must rebuild a visible but outdated page cache",
    );
    const refreshed = loadAllPages(ws.config, { sessionId: ledger.meta.id });
    assert.ok(refreshed.some((page) => page.text.includes("second-cache-marker")));
    assert.notEqual(refreshed[0].id, initialPages[0].id);
  } finally {
    ws.cleanup();
  }
});

test("read-only page retrieval excludes stale caches without writing files or indexes", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-stale-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Read-only stale pages" });
    ledger.append("user.message", { text: "Decision: fresh-page-canary uses SQLite." });
    const pages = ensurePagesForSession(ws.config, ledger.meta);
    const pageId = pages[0].id;
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const pagesBuilt = fs.readFileSync(pagesFile, "utf8");

    const freshBefore = snapshotStorage(ws.config.dataRoot);
    assert.equal(loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }).length, 1);
    assert.equal(getPage(ws.config, pageId, { ensure: false })?.id, pageId);
    assert.equal(pageStats(ws.config).pages, 1);
    assert.deepEqual(snapshotStorage(ws.config.dataRoot), freshBefore);

    ledger.append("note", { text: "late-ledger-tip-canary" });
    const staleBefore = snapshotStorage(ws.config.dataRoot);
    assert.deepEqual(loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }), []);
    assert.equal(getPage(ws.config, pageId, { ensure: false }), null);
    assert.deepEqual(listPagesForSession(ws.config, ledger.meta.id, { ensure: false }), []);
    assert.equal(pageStats(ws.config).pages, 0);
    assert.deepEqual(search(ws.config, "fresh-page-canary", { type: "page", ensurePages: false }), []);
    const hybrid = buildHybridMemory(ws.config, "fresh-page-canary", {
      budget: 1200,
      ensurePages: false,
    });
    assert.ok(!hybrid.page_ids.includes(pageId));
    assert.ok(!hybrid.sections.episodic.pages.some((page) => page.page_id === pageId));
    assert.equal(fs.readFileSync(pagesFile, "utf8"), pagesBuilt);
    assert.deepEqual(snapshotStorage(ws.config.dataRoot), staleBefore);
    assert.equal(fs.existsSync(path.join(ledger.dir, ".ledger.lock")), false);
  } finally {
    ws.cleanup();
  }
});

test("read-only page retrieval validates sequence, hash, and checksum provenance", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-provenance-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Read-only page provenance" });
    ledger.append("note", { text: "page-provenance-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const originalMeta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as SessionMeta;
    const cases: Array<{ name: string; patch: Partial<SessionMeta> }> = [
      { name: "sequence", patch: { pages_built_seq: originalMeta.last_seq - 1 } },
      { name: "hash", patch: { pages_built_hash: "not-the-ledger-tip" } },
      { name: "checksum", patch: { pages_built_checksum: "not-the-page-checksum" } },
      {
        name: "missing build metadata",
        patch: { pages_built_seq: undefined, pages_built_hash: undefined, pages_built_checksum: undefined },
      },
    ];
    for (const entry of cases) {
      fs.writeFileSync(metaFile, JSON.stringify({ ...originalMeta, ...entry.patch }, null, 2) + "\n", "utf8");
      const before = snapshotStorage(ws.config.dataRoot);
      assert.deepEqual(
        loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }),
        [],
        entry.name,
      );
      assert.deepEqual(snapshotStorage(ws.config.dataRoot), before, entry.name);
    }

    fs.writeFileSync(metaFile, JSON.stringify(originalMeta, null, 2) + "\n", "utf8");
    const page = JSON.parse(fs.readFileSync(pagesFile, "utf8").trim()) as Page;
    page.title += " tampered";
    fs.writeFileSync(pagesFile, JSON.stringify(page) + "\n", "utf8");
    const tamperedBefore = snapshotStorage(ws.config.dataRoot);
    assert.deepEqual(loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }), []);
    assert.deepEqual(snapshotStorage(ws.config.dataRoot), tamperedBefore);
  } finally {
    ws.cleanup();
  }
});

test("page cache revision survives an append during the build", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-pages-cache-race-");
  try {
    const ledger = startSession(ws.config, { title: "Page cache race" });
    ledger.append("user.message", { text: "prebuild-cache-marker" });
    ensurePagesForSession(ws.config, ledger.meta);

    const original = SessionLedger.prototype.updateMeta;
    let injected = false;
    t.mock.method(SessionLedger.prototype, "updateMeta", function (
      this: SessionLedger,
      patch: Partial<SessionMeta>,
    ) {
      if (!injected && patch.pages_built_seq !== undefined) {
        injected = true;
        const concurrent = SessionLedger.open(ws.config, ledger.meta.id);
        concurrent.append("user.message", { text: "injected-during-cache-build-marker" });
      }
      return original.call(this, patch);
    });

    const built = ensurePagesForSession(ws.config, ledger.meta, { force: true });
    assert.ok(injected);
    assert.ok(
      built.every((page) => !page.text.includes("injected-during-cache-build-marker")),
      JSON.stringify(built.map((page) => ({ ids: page.event_ids, text: page.text }))),
    );
    const refreshed = ensurePagesForSession(ws.config, ledger.meta);
    assert.ok(refreshed.some((page) => page.text.includes("injected-during-cache-build-marker")));
    const meta = SessionLedger.open(ws.config, ledger.meta.id).meta;
    assert.equal(meta.pages_built_seq, meta.last_seq);
    assert.equal(meta.pages_built_hash, meta.last_hash);
  } finally {
    ws.cleanup();
  }
});

test("Markdown and overview exports use existing state without rebuilding stale pages", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-cache-views-");
  try {
    const ledger = startSession(ws.config, { title: "Page cache views" });
    ledger.append("user.message", { text: "initial-view-marker" });
    ensurePagesForSession(ws.config, ledger.meta);
    ledger.append("user.message", {
      text: "Decision: use late-view-decision-marker for the cache view.",
    });
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const pagesBefore = fs.readFileSync(pagesFile, "utf8");

    assert.match(sessionMarkdown(ws.config, ledger.meta.id), /late-view-decision-marker/);
    const overview = JSON.parse(exportSession(ws.config, undefined, "json").content) as {
      pages: { decisions: number };
    };
    assert.equal(overview.pages.decisions, 0);
    assert.equal(fs.readFileSync(pagesFile, "utf8"), pagesBefore);
    assert.equal(SessionLedger.openReadOnly(ws.config, ledger.meta.id).meta.pages_built_seq, 2);
  } finally {
    ws.cleanup();
  }
});

test("note events are searchable, citable, and obey forget and restore", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-note-");
  try {
    const ledger = startSession(ws.config, { title: "Note page" });
    const note = ledger.append("note", { text: "note-only-retrieval-canary" });
    assert.ok(note);

    const pages = ensurePagesForSession(ws.config, ledger.meta);
    assert.equal(pages[0].schema, 2);
    assert.match(pages[0].text, /NOTE: note-only-retrieval-canary/);
    assert.ok(search(ws.config, "note-only-retrieval-canary", { type: "page" }).length > 0);
    const evidence = buildEvidenceBundle(ws.config, "note-only-retrieval-canary", {
      budget: 512,
      limit: 5,
    });
    assert.ok(evidence.citations.includes(note.event_id));

    const forgotten = applyForget(ws.config, note.ts_utc, note.ts_utc, { dryRun: false });
    assert.equal(forgotten.manifest.status, "applied");
    assert.equal(search(ws.config, "note-only-retrieval-canary").length, 0);
    assert.ok(loadAllPages(ws.config, { sessionId: ledger.meta.id }).every((page) => !page.text.includes("note-only-retrieval-canary")));

    restoreForget(ws.config, forgotten.manifest.id);
    assert.ok(search(ws.config, "note-only-retrieval-canary", { type: "page" }).length > 0);
  } finally {
    ws.cleanup();
  }
});

test("page cache schema migration rebuilds pre-note-fix pages", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-schema-");
  try {
    const ledger = startSession(ws.config, { title: "Page schema migration" });
    ledger.append("note", { text: "legacy-cache-note-canary" });
    const pages = ensurePagesForSession(ws.config, ledger.meta);
    const legacyPages = pages.map((page) => ({
      ...page,
      schema: 1,
      text: page.text.replace("\nNOTE: legacy-cache-note-canary", ""),
    })) as unknown as Page[];
    fs.writeFileSync(
      sessionFile(ws.config, ledger.meta.id, "pages.jsonl"),
      legacyPages.map((page) => JSON.stringify(page)).join("\n") + "\n",
      "utf8",
    );
    ledger.updateMeta({ pages_built_checksum: pagesChecksum(legacyPages) });

    const pagesCheck = runDoctor(ws.config).checks.find((check) => check.name === "pages");
    assert.equal(pagesCheck?.ok, false);
    const rebuilt = ensurePagesForSession(ws.config, ledger.meta);
    assert.ok(rebuilt.every((page) => page.schema === 2));
    assert.ok(rebuilt.some((page) => page.text.includes("NOTE: legacy-cache-note-canary")));
  } finally {
    ws.cleanup();
  }
});

test("doctor rejects malformed page cache lines", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-malformed-");
  try {
    const ledger = startSession(ws.config, { title: "Malformed page cache" });
    ledger.append("note", { text: "malformed-page-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    fs.appendFileSync(
      sessionFile(ws.config, ledger.meta.id, "pages.jsonl"),
      "{not-json}\n",
      "utf8",
    );
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    const pagesCheck = report.checks.find((check) => check.name === "pages");
    assert.equal(pagesCheck?.ok, false);
    assert.match(pagesCheck?.detail ?? "", /Invalid JSON/);
  } finally {
    ws.cleanup();
  }
});

test("runtime page reads rebuild malformed caches and ignore invalid records safely", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-runtime-invalid-");
  try {
    const ledger = startSession(ws.config, { title: "Invalid runtime pages" });
    ledger.append("note", { text: "runtime-page-canary" });
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    fs.writeFileSync(pagesFile, "null\n{not-json}\n", "utf8");

    assert.deepEqual(loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }), []);
    assert.equal(pageStats(ws.config).pages, 0);
    const rebuilt = ensurePagesForSession(ws.config, ledger.meta);
    assert.ok(rebuilt.some((page) => page.text.includes("runtime-page-canary")));
    assert.doesNotMatch(fs.readFileSync(pagesFile, "utf8"), /not-json|null/);
  } finally {
    ws.cleanup();
  }
});

test("nested key-point shape is validated before pages are served", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-key-points-");
  try {
    const ledger = startSession(ws.config, { title: "Invalid key points" });
    ledger.append("note", { text: "key-point-schema-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const page = JSON.parse(fs.readFileSync(pagesFile, "utf8").split("\n")[0]) as Record<string, unknown>;
    page.key_points = [null];
    fs.writeFileSync(pagesFile, `${JSON.stringify(page)}\n`, "utf8");

    assert.deepEqual(loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }), []);
    assert.doesNotThrow(() => search(ws.config, "canary", { ensurePages: false }));
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "pages")?.ok, false);
  } finally {
    ws.cleanup();
  }
});

test("doctor rejects stale and empty page caches even when no pages remain", () => {
  const ws = makeWorkspace("fons-mnemosyne-pages-doctor-stale-");
  try {
    const ledger = startSession(ws.config, { title: "Stale doctor pages" });
    ledger.append("note", { text: "stale-doctor-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    ledger.append("note", { text: "new-tip-without-page-rebuild" });

    const stale = runDoctor(ws.config).checks.find((check) => check.name === "pages");
    assert.equal(stale?.ok, false);

    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    fs.writeFileSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl"), "", "utf8");
    const empty = runDoctor(ws.config).checks.find((check) => check.name === "pages");
    assert.equal(empty?.ok, false);
  } finally {
    ws.cleanup();
  }
});

test("doctor reports malformed tombstone and snapshot indexes without crashing", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-indexes-");
  try {
    fs.writeFileSync(path.join(ws.config.paths.tombstones, "bad.json"), "null\n", "utf8");
    fs.writeFileSync(path.join(ws.config.paths.snapshots, "index.jsonl"), "{not-json}\n", "utf8");
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "tombstones")?.ok, false);
    assert.equal(report.checks.find((check) => check.name === "code_history")?.ok, false);
  } finally {
    ws.cleanup();
  }
});
