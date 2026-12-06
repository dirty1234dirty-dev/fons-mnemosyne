import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { coreFile, sessionFile } from "../core/config.js";
import { ensurePagesForSession } from "../core/pages.js";
import {
  appendCoreMemory,
  buildContext,
  getCoreMemory,
  search,
  searchEvents,
  searchPages,
  setCoreMemory,
} from "../core/search.js";
import { coreMemoryReviewFile } from "../core/visibility.js";
import { startSession } from "../core/sessions.js";
import { sessionMarkdown } from "../core/export.js";
import { makeWorkspace } from "./helpers.js";

test("BM25 search ranks relevant pages and builds a bounded context", () => {
  const ws = makeWorkspace("fons-mnemosyne-search-");
  try {
    const database = startSession(ws.config, { title: "Database work" });
    database.append("user.message", {
      text: "We decided to use SQLite with WAL mode for the event store. Migration tooling is still pending.",
    });
    database.append("assistant.message", {
      text: "I will add the SQLite migration, indexes, and a backup test.",
    });
    ensurePagesForSession(ws.config, database.meta, { force: true });

    const garden = startSession(ws.config, { title: "Garden notes" });
    garden.append("user.message", {
      text: "The tomato garden needs watering and compost this weekend.",
    });
    garden.append("assistant.message", {
      text: "Water the tomatoes every morning and turn the compost.",
    });
    ensurePagesForSession(ws.config, garden.meta, { force: true });

    const hits = search(ws.config, "sqlite migration", { limit: 5 });
    assert.ok(hits.length > 0);
    const pageHits = hits.filter((hit) => hit.kind === "page");
    const sqliteHit = pageHits.find((hit) => /sqlite/i.test(hit.page?.text ?? ""));
    assert.ok(sqliteHit, "expected a SQLite page hit");
    const gardenHit = pageHits.find((hit) => /tomato/i.test(hit.page?.text ?? ""));
    if (gardenHit) {
      assert.ok(sqliteHit.score > gardenHit.score);
    }

    const eventHits = searchEvents(ws.config, "tomato", { limit: 3 });
    assert.ok(eventHits.length > 0);
    assert.match(eventHits[0].snippet, /tomato/i);

    const context = buildContext(ws.config, "sqlite migration", { budget: 1200 });
    assert.match(context.markdown, /## Core memory/);
    assert.match(context.markdown, /## Relevant pages/);
    assert.match(context.markdown, /sqlite/i);
    assert.ok(context.page_ids.length > 0);
    assert.ok(context.tokens > 0);
  } finally {
    ws.cleanup();
  }
});

test("as-of page retrieval excludes pages that continue past the cutoff", () => {
  const ws = makeWorkspace("fons-mnemosyne-search-as-of-");
  try {
    const ledger = startSession(ws.config, { title: "As-of page boundary" });
    const first = ledger.append("user.message", {
      text: "as-of-boundary-start-canary uses SQLite for storage.",
    });
    ledger.append("user.message", {
      text: "as-of-boundary-future-canary switches storage to PostgreSQL.",
    });
    assert.ok(first);
    const pages = ensurePagesForSession(ws.config, ledger.meta, { force: true });
    assert.ok(
      pages.some((page) => page.end_ts > first.ts_utc),
      "expected a page spanning the as-of cutoff",
    );

    const toMs = Date.parse(first.ts_utc);
    const hits = searchPages(ws.config, "storage", { limit: 10, toMs });
    assert.equal(hits.length, 0);
    const context = buildContext(ws.config, "storage", {
      budget: 1200,
      to: first.ts_utc,
    });
    assert.doesNotMatch(context.markdown, /as-of-boundary-future-canary/);
  } finally {
    ws.cleanup();
  }
});

test("search honors session and time filters", () => {
  const ws = makeWorkspace("fons-mnemosyne-search-filter-");
  try {
    const first = startSession(ws.config, { title: "First" });
    const firstEvent = first.append("user.message", { text: "alpha release checklist" });
    ensurePagesForSession(ws.config, first.meta, { force: true });

    const second = startSession(ws.config, { title: "Second" });
    second.append("user.message", { text: "beta release checklist" });
    ensurePagesForSession(ws.config, second.meta, { force: true });

    const scoped = search(ws.config, "release checklist", {
      sessionId: first.meta.id,
      limit: 10,
    });
    assert.ok(scoped.length > 0);
    assert.ok(scoped.every((hit) => hit.session_id === first.meta.id));

    assert.ok(firstEvent);
    const at = firstEvent.ts_utc;
    const inRange = search(ws.config, "release checklist", {
      from: at,
      to: at,
      limit: 10,
    });
    assert.ok(inRange.some((hit) => hit.kind === "event"));
    assert.ok(inRange.every((hit) => hit.session_id === first.meta.id));
  } finally {
    ws.cleanup();
  }
});

test("search, context, and exports fail closed on a hash-broken ledger", () => {
  const ws = makeWorkspace("fons-mnemosyne-search-broken-");
  try {
    const ledger = startSession(ws.config, { title: "Broken ledger" });
    ledger.append("user.message", { text: "hash-broken-cache-canary uses SQLite." });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });

    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const original = fs.readFileSync(eventsFile, "utf8");
    fs.writeFileSync(
      eventsFile,
      original.replace("hash-broken-cache-canary", "forged-cache-canary"),
      "utf8",
    );

    const eventHits = searchEvents(ws.config, "forged-cache-canary", { limit: 10 });
    assert.equal(eventHits.length, 0);
    const pageHits = searchPages(ws.config, "forged-cache-canary", { limit: 10 });
    assert.equal(pageHits.length, 0);
    const mixed = search(ws.config, "forged-cache-canary", { limit: 10 });
    assert.equal(mixed.length, 0);
    const context = buildContext(ws.config, "forged-cache-canary", { budget: 1200 });
    const contextBody = context.markdown
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:-\s*)?Query:/.test(line))
      .join("\n");
    assert.doesNotMatch(contextBody, /forged-cache-canary/);
    assert.doesNotMatch(contextBody, /hash-broken-cache-canary/);
    assert.doesNotMatch(contextBody, /\bevt_[a-z0-9]+\b/);
    assert.throws(() => sessionMarkdown(ws.config, ledger.meta.id), /verif|hash|broken/i);
    assert.equal(fs.readFileSync(eventsFile, "utf8").includes("forged-cache-canary"), true);
  } finally {
    ws.cleanup();
  }
});

test("failed core target publication restores previous content", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-core-target-rollback-");
  try {
    const target = coreFile(ws.config, "notes");
    setCoreMemory(ws.config, "notes", "Original notes.");
    const before = fs.readFileSync(target);
    const reviewPath = coreMemoryReviewFile(ws.config);
    const reviewBefore = fs.readFileSync(reviewPath);
    const renameSync = fs.renameSync;
    let published = false;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === target) {
        if (published) throw new Error("simulated core target publication failure");
        const renamed = renameSync(from, to);
        published = true;
        throw new Error("simulated core target publication failure");
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => setCoreMemory(ws.config, "notes", "Must not remain published."),
      /simulated core target publication failure/,
    );
    assert.deepEqual(fs.readFileSync(target), before);
    assert.deepEqual(fs.readFileSync(reviewPath), reviewBefore);
    assert.equal(getCoreMemory(ws.config)["notes.md"], "Original notes.\n");
  } finally {
    ws.cleanup();
  }
});

test("failed core review publication restores previous target and review", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-core-review-rollback-");
  try {
    const target = coreFile(ws.config, "notes");
    const reviewPath = coreMemoryReviewFile(ws.config);
    setCoreMemory(ws.config, "notes", "Original notes.");
    const before = fs.readFileSync(target);
    const reviewBefore = fs.readFileSync(reviewPath);
    const renameSync = fs.renameSync;
    let published = false;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === reviewPath) {
        if (published) throw new Error("simulated core review publication failure");
        const renamed = renameSync(from, to);
        published = true;
        throw new Error("simulated core review publication failure");
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => appendCoreMemory(ws.config, "notes", "Must not remain published."),
      /simulated core review publication failure/,
    );
    assert.deepEqual(fs.readFileSync(target), before);
    assert.deepEqual(fs.readFileSync(reviewPath), reviewBefore);
    assert.equal(getCoreMemory(ws.config)["notes.md"], "Original notes.\n");
  } finally {
    ws.cleanup();
  }
});

test("failed core target rollback removes uncommitted content when restoration fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-core-target-discard-");
  try {
    const target = coreFile(ws.config, "notes");
    setCoreMemory(ws.config, "notes", "Original notes.");
    const reviewPath = coreMemoryReviewFile(ws.config);
    const reviewBefore = fs.readFileSync(reviewPath);
    const renameSync = fs.renameSync;
    const writeFileSync = fs.writeFileSync;
    const rmSync = fs.rmSync;
    const publicationError = new Error("simulated core target publication failure");
    const restoreError = new Error("simulated core target restore failure");
    let published = false;
    let discarded: string | undefined;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === target) {
        if (!published) {
          renameSync(from, to);
          published = true;
        }
        throw publicationError;
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === target) throw restoreError;
      return Reflect.apply(writeFileSync, fs, [file, ...args]) as void;
    }) as typeof fs.writeFileSync);
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === target) discarded = fs.readFileSync(target, "utf8");
      return Reflect.apply(rmSync, fs, [file, ...args]) as void;
    }) as typeof fs.rmSync);

    assert.throws(
      () => setCoreMemory(ws.config, "notes", "Must not remain published."),
      (error: unknown) => error === publicationError,
    );
    assert.equal(published, true, "target publication fault was not injected");
    assert.equal(discarded, "Must not remain published.\n");
    assert.equal(fs.existsSync(target), false);
    assert.deepEqual(fs.readFileSync(reviewPath), reviewBefore);
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("failed core target rollback quarantines uncommitted content when removal fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-core-target-quarantine-");
  try {
    const target = coreFile(ws.config, "notes");
    setCoreMemory(ws.config, "notes", "Original notes.");
    const reviewPath = coreMemoryReviewFile(ws.config);
    const reviewBefore = fs.readFileSync(reviewPath);
    const renameSync = fs.renameSync;
    const writeFileSync = fs.writeFileSync;
    const rmSync = fs.rmSync;
    const publicationError = new Error("simulated core target publication failure");
    const restoreError = new Error("simulated core target restore failure");
    const removeError = new Error("simulated core target removal failure");
    let published = false;
    let quarantined: string | undefined;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === target) {
        if (!published) {
          renameSync(from, to);
          published = true;
        }
        throw publicationError;
      }
      if (String(from) === target) {
        const renamed = renameSync(from, to);
        quarantined = String(to);
        return renamed;
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === target) throw restoreError;
      return Reflect.apply(writeFileSync, fs, [file, ...args]) as void;
    }) as typeof fs.writeFileSync);
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === target) throw removeError;
      return Reflect.apply(rmSync, fs, [file, ...args]) as void;
    }) as typeof fs.rmSync);

    assert.throws(
      () => setCoreMemory(ws.config, "notes", "Must not remain published."),
      (error: unknown) => error === publicationError,
    );
    assert.equal(published, true, "target publication fault was not injected");
    assert.equal(fs.existsSync(target), false);
    assert.ok(quarantined, "expected the uncommitted target to be quarantined");
    assert.match(path.basename(quarantined), /^\.notes\.md\.[0-9a-f-]+\.failed$/);
    assert.equal(fs.readFileSync(quarantined, "utf8"), "Must not remain published.\n");
    assert.deepEqual(fs.readFileSync(reviewPath), reviewBefore);
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("failed core target rollback reports AggregateError when discard also fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-core-target-incomplete-");
  try {
    const target = coreFile(ws.config, "notes");
    setCoreMemory(ws.config, "notes", "Original notes.");
    const reviewPath = coreMemoryReviewFile(ws.config);
    const reviewBefore = fs.readFileSync(reviewPath);
    const renameSync = fs.renameSync;
    const writeFileSync = fs.writeFileSync;
    const rmSync = fs.rmSync;
    const publicationError = new Error("simulated core target publication failure");
    const restoreError = new Error("simulated core target restore failure");
    const removeError = new Error("simulated core target removal failure");
    const quarantineError = new Error("simulated core target quarantine failure");
    let published = false;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === target) {
        if (!published) {
          renameSync(from, to);
          published = true;
        }
        throw publicationError;
      }
      if (String(from) === target) throw quarantineError;
      return renameSync(from, to);
    }) as typeof fs.renameSync);
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === target) throw restoreError;
      return Reflect.apply(writeFileSync, fs, [file, ...args]) as void;
    }) as typeof fs.writeFileSync);
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === target) throw removeError;
      return Reflect.apply(rmSync, fs, [file, ...args]) as void;
    }) as typeof fs.rmSync);

    assert.throws(
      () => setCoreMemory(ws.config, "notes", "Must not remain published."),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.match(error.message, /rollback was incomplete/);
        assert.equal(error.errors.length, 3);
        assert.equal(error.errors[0], publicationError);
        assert.equal(error.errors[1], restoreError);
        const discardError = error.errors[2];
        assert.ok(discardError instanceof AggregateError);
        assert.match(discardError.message, /Failed to remove or quarantine/);
        assert.equal(discardError.errors[0], removeError);
        assert.equal(discardError.errors[1], quarantineError);
        return true;
      },
    );
    assert.equal(published, true, "target publication fault was not injected");
    assert.equal(fs.readFileSync(target, "utf8"), "Must not remain published.\n");
    assert.deepEqual(fs.readFileSync(reviewPath), reviewBefore);
    assert.deepEqual(
      fs.readdirSync(path.dirname(target)).filter((name) => name.endsWith(".failed")),
      [],
    );
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("dedupe selectors rank events without appearing in snippets", () => {
  const ws = makeWorkspace("fons-mnemosyne-search-selector-snippet-");
  try {
    const ledger = startSession(ws.config, { title: "Selector snippets" });
    const event = ledger.append(
      "user.message",
      { text: "selector-hidden-canary documents the cache decision." },
      { dedupeKey: "hidden-selector-key" },
    );
    assert.ok(event);
    const hits = searchEvents(ws.config, "hidden-selector-key", { limit: 5 });
    assert.ok(hits.some((hit) => hit.id === event.event_id));
    assert.ok(hits.every((hit) => !hit.snippet.includes("hidden-selector-key")));
  } finally {
    ws.cleanup();
  }
});
