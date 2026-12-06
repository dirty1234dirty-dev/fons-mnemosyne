#!/usr/bin/env node
/**
 * End-to-end demo on a throwaway workspace. It exercises the same core API
 * that the CLI, MCP server, and OpenCode plugin use.
 *
 *   npm run demo
 *   npm run demo -- --keep
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {
  applyForget,
  buildContext,
  confirmAdaptation,
  deleteAdaptation,
  ensurePagesForSession,
  ensureWorkspace,
  getAdaptationStatus,
  getConfig,
  listSnapshots,
  proposeAdaptation,
  restoreAsOf,
  restoreForget,
  search,
  snapshot,
  startSession,
} from "../dist/core/index.js";

const keep = process.argv.includes("--keep");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-demo-"));
const config = getConfig({
  workspaceRoot: root,
  dataRoot: path.join(root, ".fons-mnemosyne"),
  fsync: false,
  minSnapshotIntervalMs: 0,
});

function section(title) {
  console.log(`\n=== ${title} ===`);
}

function line(label, value) {
  console.log(`${label.padEnd(22)} ${value}`);
}

try {
  ensureWorkspace(config);
  section("Workspace");
  line("workspace", config.workspaceRoot);
  line("data root", config.dataRoot);

  const ledger = startSession(config, {
    title: "Fons-Mnemosyne's demo",
    agent: "demo",
    model: "local/demo",
  });
  line("session", ledger.meta.id);

  ledger.append("user.message", {
    text: [
      "We decided to use an append-only JSONL ledger for portability.",
      "TODO: add an embedding index later.",
      "The demo entry point is scripts/demo.mjs.",
    ].join("\n"),
  });
  ledger.append("assistant.message", {
    text: "I will build deterministic pages and verify the hash chain.",
  });
  fs.writeFileSync(path.join(root, "demo-app.js"), "export const version = 1;\n", "utf8");
  ledger.append("file.edit", {
    path: "demo-app.js",
    diff: "+export const version = 1;\n",
    additions: 1,
    deletions: 0,
  });
  ledger.checkpoint("Demo checkpoint", "JSONL ledger, deterministic pages, and recovery are working.");

  const adaptationSource = ledger.append("user.message", {
    text: "The previous reply was too long; keep demo replies concise.",
  });
  section("Problem-triggered adaptation");
  const adaptationCore = path.join(config.paths.core, "adaptation.md");
  const candidate = proposeAdaptation(config, {
    kind: "response_style",
    value: "Keep demo replies concise.",
    reason: "The user explicitly reported an overly long reply.",
    source_event_id: adaptationSource.event_id,
    source_session_id: ledger.meta.id,
  });
  line("candidate", candidate.status);
  assert.equal(candidate.status, "pending");
  assert.doesNotMatch(fs.readFileSync(adaptationCore, "utf8"), /Keep demo replies concise/);
  const confirmed = confirmAdaptation(config, candidate.id, { confirm: true });
  line("preference", confirmed.preference.value);
  assert.equal(getAdaptationStatus(config).status, "active");

  const pages = ensurePagesForSession(config, ledger.meta, { force: true });
  section("Pages");
  for (const page of pages) {
    line(page.id, `${page.tokens} tokens · ${page.title}`);
    if (page.decisions.length) line("  decisions", page.decisions.join(" | "));
    if (page.open_loops.length) line("  open loops", page.open_loops.join(" | "));
  }

  section("Search");
  for (const hit of search(config, "JSONL ledger", { limit: 3 })) {
    line(`[${hit.kind}] ${hit.score}`, hit.title ?? hit.id);
  }

  section("Context bundle");
  const context = buildContext(config, "ledger portability", { budget: 900 });
  line("estimated tokens", context.tokens);
  line("pages", context.page_ids.length);
  console.log(context.markdown.split("\n").slice(0, 12).join("\n"));

  section("Time-range forget");
  const from = ledger.events[0].ts_utc;
  const to = ledger.meta.last_event_at;
  const impact = applyForget(config, from, to, { reason: "demo", dryRun: true });
  line("dry-run events", impact.impact.events);
  line("dry-run pages", impact.impact.pages);
  line("search before", search(config, "JSONL ledger", { limit: 3 }).length);
  const applied = applyForget(config, from, to, { reason: "demo", dryRun: false });
  line("manifest", applied.manifest.id);
  line("search after", search(config, "JSONL ledger", { limit: 3 }).length);
  line("adaptation after forget", getAdaptationStatus(config).status);
  assert.equal(getAdaptationStatus(config).status, "idle");
  assert.doesNotMatch(fs.readFileSync(adaptationCore, "utf8"), /Keep demo replies concise/);
  restoreForget(config, applied.manifest.id);
  line("search restored", search(config, "JSONL ledger", { limit: 3 }).length);
  line("adaptation restored", getAdaptationStatus(config).status);
  assert.equal(getAdaptationStatus(config).status, "active");
  assert.match(fs.readFileSync(adaptationCore, "utf8"), /Keep demo replies concise/);
  deleteAdaptation(config, confirmed.preference.id);
  assert.equal(getAdaptationStatus(config).status, "idle");

  section("Code history");
  try {
    const first = snapshot(config, { sessionId: ledger.meta.id, message: "demo v1", force: true });
    if (!first.snapshot) {
      line("snapshot", `skipped: ${first.reason}`);
    } else {
      fs.writeFileSync(path.join(root, "demo-app.js"), "export const version = 2;\n", "utf8");
      snapshot(config, { sessionId: ledger.meta.id, message: "demo v2", force: true });
      const restored = restoreAsOf(config, first.snapshot.ts_utc);
      line("snapshots", listSnapshots(config).length);
      line("restore", restored.message);
      line(
        "demo-app.js",
        fs.readFileSync(path.join(root, "demo-app.js"), "utf8").trim(),
      );
    }
  } catch (error) {
    line("code history", `skipped: ${error instanceof Error ? error.message : String(error)}`);
  }

  section("Generated files");
  line("session.md", path.join(config.paths.sessions, ledger.meta.id, "session.md"));
  line("pages.jsonl", path.join(config.paths.sessions, ledger.meta.id, "pages.jsonl"));
  line("recovery", path.join(config.paths.recovery, "latest.md"));
} finally {
  if (keep) {
    console.log(`\nKept demo workspace: ${root}`);
  } else {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      console.log("\nDemo workspace removed. Re-run with --keep to inspect it.");
    } catch {
      console.log(`\nCould not remove demo workspace: ${root}`);
    }
  }
}
