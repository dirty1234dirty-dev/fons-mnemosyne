#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import type { FonsConfig } from "./core/types.js";
import { describeConfig, ensureWorkspace, getConfig, sessionFile } from "./core/config.js";
import {
  checkpointSession,
  closeSession,
  ensureSessionForExternal,
  getCurrentSession,
  getCurrentSessionId,
  getSession,
  getVerifiedSessionReadOnly,
  listSessions,
  listVisibleSessions,
  maybeGetSession,
  recoverOpenSessions,
  regenerateSessionMarkdown,
  startSession,
} from "./core/sessions.js";
import { ensurePagesForSession, getPage, listPagesForSession, loadAllPages, pageStats } from "./core/pages.js";
import { buildContext, getCoreMemory, search, setCoreMemory, appendCoreMemory } from "./core/search.js";
import { buildEvidenceBundle } from "./core/evidence.js";
import { buildHybridMemory, consolidateMemory } from "./core/memory.js";
import {
  buildCatalog,
  formatCatalogEntry,
  listSegmentCompactions,
  type CatalogGranularity,
} from "./core/catalog.js";
import { parseWorkTypeFilter, workTypeLabel } from "./core/worktypes.js";
import { applyForget, listTombstones, restoreForget, tombstoneSummary } from "./core/tombstones.js";
import {
  codeSnapshotStats,
  listSnapshots,
  projectGitHead,
  restoreAsOf,
  snapshot,
  undoRange,
} from "./core/code.js";
import {
  fileChangeHistory,
  getFileChange,
  listFileChanges,
  renderChange,
} from "./core/changes.js";
import { runDoctor } from "./core/doctor.js";
import { assertRecordingEnabled, assertValidEventType } from "./core/ledger.js";
import { compactOnWorkTypeSwitch } from "./core/segment.js";
import { exportSession } from "./core/export.js";
import { visibleSessionView } from "./core/visibility.js";
import {
  deleteDocument,
  documentsStats,
  getDocument,
  ingestDocuments,
  latestDocuments,
  searchDocuments,
} from "./core/documents.js";
import {
  archiveProduct,
  detectProductChanges,
  getProduct,
  latestProducts,
  productsStats,
  searchProducts,
  upsertProduct,
} from "./core/products.js";
import {
  archiveMemory,
  createMemory,
  getMemory,
  latestMemories,
  memoryStats,
  searchMemories,
  updateMemory,
} from "./core/memories.js";
import type { MemoryPatch, MemoryStatus } from "./core/memories.js";
import type { ProductInput } from "./core/products.js";
import { buildProfile } from "./core/profile.js";
import { buildGraph } from "./core/graph.js";
import type { AdaptationKind } from "./core/adaptation.js";
import {
  ADAPTATION_KINDS,
  confirmAdaptation,
  deleteAdaptation,
  dismissAdaptation,
  getAdaptationStatus,
  listAdaptation,
  proposeAdaptation,
  updateAdaptation,
} from "./core/adaptation.js";
import { startHttpServer } from "./server.js";
import { install } from "./install.js";
import {
  clip,
  dirExists,
  formatLocal,
  isBinaryBuffer,
  readTextFile,
  resolveTimeRangeInputs,
} from "./core/util.js";

interface CliValues {
  [key: string]: string | boolean | string[] | undefined;
}

let jsonRequested = false;

const OPTION_DEFS = {
  json: { type: "boolean" as const, default: false },
  quiet: { type: "boolean" as const, default: false },
  force: { type: "boolean" as const, default: false },
  apply: { type: "boolean" as const, default: false },
  confirm: { type: "boolean" as const, default: false },
  hard: { type: "boolean" as const, default: false },
  stdin: { type: "boolean" as const, default: false },
  open: { type: "boolean" as const, default: false },
  latest: { type: "boolean" as const, default: false },
  interrupted: { type: "boolean" as const, default: false },
  global: { type: "boolean" as const, default: false },
  title: { type: "string" as const },
  external: { type: "string" as const },
  agent: { type: "string" as const },
  model: { type: "string" as const },
  note: { type: "string" as const },
  summary: { type: "string" as const },
  "summary-file": { type: "string" as const },
  reason: { type: "string" as const },
  kind: { type: "string" as const },
  value: { type: "string" as const },
  "source-event": { type: "string" as const },
  session: { type: "string" as const },
  content: { type: "string" as const },
  dedupe: { type: "string" as const },
  limit: { type: "string" as const },
  from: { type: "string" as const },
  to: { type: "string" as const },
  at: { type: "string" as const },
  type: { type: "string" as const },
  budget: { type: "string" as const },
  "max-tokens": { type: "string" as const },
  format: { type: "string" as const },
  out: { type: "string" as const },
  mode: { type: "string" as const },
  paths: { type: "string" as const, multiple: true },
  path: { type: "string" as const },
  query: { type: "string" as const },
  message: { type: "string" as const },
  port: { type: "string" as const },
  host: { type: "string" as const },
  token: { type: "string" as const },
  space: { type: "string" as const },
  id: { type: "string" as const },
  name: { type: "string" as const },
  sku: { type: "string" as const },
  brand: { type: "string" as const },
  category: { type: "string" as const },
  details: { type: "string" as const },
  price: { type: "string" as const },
  currency: { type: "string" as const },
  spec: { type: "string" as const, multiple: true },
  alias: { type: "string" as const, multiple: true },
  tag: { type: "string" as const, multiple: true },
  "include-archived": { type: "boolean" as const, default: false },
  full: { type: "boolean" as const, default: false },
  all: { type: "boolean" as const, default: false },
  "include-deleted": { type: "boolean" as const, default: false },
  opencode: { type: "boolean" as const, default: false },
  "allow-remote": { type: "boolean" as const, default: false },
  "work-type": { type: "string" as const },
  granularity: { type: "string" as const },
  ensure: { type: "boolean" as const, default: false },
};

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  jsonRequested = argv.includes("--json");
  if (!argv.length || argv[0] === "help" || argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    return;
  }
  const cmd = argv[0];
  const subcommandCommands = new Set(["session", "sessions", "page", "pages", "core", "code", "changes", "change", "documents", "product", "products", "memory", "adaptation"]);
  const maybeSub =
    subcommandCommands.has(cmd) && argv[1] && !argv[1].startsWith("-") ? argv[1] : undefined;
  const sub = maybeSub;
  const rest = sub ? argv.slice(2) : argv.slice(1);
  const parsed = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: OPTION_DEFS,
  });
  const values = parsed.values as CliValues;
  const positionals = parsed.positionals;
  const config = getConfig();
  const json = Boolean(values.json);
  const diagnosticCommand =
    cmd === "doctor" ||
    cmd === "init" ||
    cmd === "install" ||
    cmd === "recover" ||
    ((cmd === "session" || cmd === "sessions") && sub === "recover");
  if (!diagnosticCommand && !config.disabled && dirExists(config.dataRoot)) {
    recoverOpenSessions(config, { force: true });
  }

  switch (cmd) {
    case "init":
      cmdInit(config, json);
      return;
    case "status":
      cmdStatus(config, json);
      return;
    case "doctor":
      cmdDoctor(config, json, Boolean(values.opencode));
      return;
    case "session":
    case "sessions":
      cmdSession(config, sub, values, positionals, json);
      return;
    case "record":
      cmdRecord(config, values, positionals, json);
      return;
    case "checkpoint":
      cmdCheckpoint(config, values, positionals, json);
      return;
    case "search":
      cmdSearch(config, values, positionals, json);
      return;
    case "context":
      cmdContext(config, values, positionals, json);
      return;
    case "catalog":
      cmdCatalog(config, values, positionals, json);
      return;
    case "memory":
      cmdMemory(config, sub, values, positionals, json);
      return;
    case "memories":
    case "memory-notes":
      cmdMemories(config, sub, values, positionals, json);
      return;
    case "adaptation":
      cmdAdaptation(config, sub, values, positionals, json);
      return;
    case "evidence":
      cmdEvidence(config, values, positionals, json);
      return;
    case "page":
    case "pages":
      cmdPage(config, sub, values, positionals, json);
      return;
    case "core":
      cmdCore(config, sub, values, positionals, json);
      return;
    case "forget":
      cmdForget(config, values, json);
      return;
    case "restore":
      cmdRestore(config, values, positionals, json);
      return;
    case "tombstones":
      cmdTombstones(config, json);
      return;
    case "code":
      cmdCode(config, sub, values, positionals, json);
      return;
    case "changes":
    case "change":
      cmdChanges(config, sub, values, positionals, json);
      return;
    case "export":
      cmdExport(config, values, positionals, json);
      return;
    case "ingest":
      cmdIngest(config, values, positionals, json);
      return;
    case "documents":
      cmdDocuments(config, sub, values, positionals, json);
      return;
    case "product":
    case "products":
      cmdProduct(config, sub, values, positionals, json);
      return;
    case "profile":
      cmdProfile(config, json);
      return;
    case "graph":
      cmdGraph(config, values, json);
      return;
    case "serve":
      await cmdServe(config, values, json);
      return;
    case "index":
      cmdIndex(config, values, json);
      return;
    case "recover":
      cmdRecover(config, values, json);
      return;
    case "install":
      await cmdInstall(config, values, json);
      return;
    default:
      throw new Error(`Unknown command: ${cmd}. Run "fons-mnemosyne help".`);
  }
}

function cmdInit(config: FonsConfig, json: boolean): void {
  assertRecordingEnabled(config);
  ensureWorkspace(config);
  if (json) {
    outputJson({ ok: true, ...describeConfig(config), core: getCoreMemory(config) });
    return;
  }
  console.log("Fons-Mnemosyne's initialized.");
  console.log(`  workspace : ${config.workspaceRoot}`);
  console.log(`  data      : ${config.dataRoot}`);
  console.log(`  sessions  : ${config.paths.sessions}`);
  console.log(`  core      : ${config.paths.core}`);
  console.log("");
  console.log("Next: use the CLI, SDK, HTTP API, or MCP. Run `fons-mnemosyne install` only for optional OpenCode integration.");
}

function cmdStatus(config: FonsConfig, json: boolean): void {
  const sessions = listSessions(config);
  const open = sessions.filter((s) => s.status === "open");
  const pages = pageStats(config);
  const code = codeSnapshotStats(config);
  const tombstones = tombstoneSummary(config);
  const documents = documentsStats(config);
  const currentId = getCurrentSessionId(config);
  const current = sessions.find((session) => session.id === currentId) ?? null;
  const status = {
    ...describeConfig(config),
    sessions: sessions.length,
    open_sessions: open.length,
    current_session: currentId,
    pages,
    documents,
    code,
    tombstones,
  };
  if (json) {
    outputJson(status);
    return;
  }
  console.log(`Workspace : ${config.workspaceRoot}`);
  console.log(`Data      : ${config.dataRoot}`);
  console.log(`Sessions  : ${sessions.length} (${open.length} open)`);
  console.log(`Current   : ${current ? `${current.id} · ${current.title}` : "—"}`);
  const pageInfo = pages as Record<string, number>;
  const codeInfo = code as Record<string, unknown>;
  const docInfo = documents as Record<string, unknown>;
  const lastSnapshot = code.last as { commit?: string } | null;
  const tombstoneInfo = tombstones as Record<string, number>;
  console.log(`Pages     : ${pageInfo.pages} pages, ${pageInfo.tokens} tokens, ${pageInfo.decisions} decisions, ${pageInfo.open_loops} open loops`);
  console.log(`Documents : ${String(docInfo.documents)} active, ${String(docInfo.chunks)} chunks, ${Array.isArray(docInfo.spaces) ? docInfo.spaces.length : 0} space(s)`);
  console.log(`Snapshots : ${String(codeInfo.snapshots)}${lastSnapshot ? ` · last ${String(lastSnapshot.commit).slice(0, 12)}` : ""}`);
  console.log(`Deletions : ${tombstoneInfo.applied} applied, ${tombstoneInfo.restored} restored`);
}

function cmdDoctor(config: FonsConfig, json: boolean, opencode: boolean): void {
  const report = runDoctor(config, { integration: opencode ? "opencode" : "none" });
  if (json) {
    outputJson(report);
  } else {
    console.log(`Fons-Mnemosyne's doctor — ${report.ok ? "OK" : "ISSUES FOUND"}`);
    for (const check of report.checks) {
      console.log(`  [${check.ok ? "ok" : "!!"}] ${check.name}: ${check.detail}`);
    }
    if (report.issues.length) {
      console.log("");
      console.log("Issues:");
      for (const issue of report.issues) console.log(`  - ${issue}`);
    }
  }
  if (!report.ok) process.exitCode = 2;
}

function cmdSession(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  switch (sub) {
    case "start": {
      assertRecordingEnabled(config);
      ensureWorkspace(config);
      const ledger = startSession(config, {
        title: str(values.title),
        externalId: str(values.external),
        agent: str(values.agent),
        model: str(values.model),
      });
      const markdown = regenerateSessionMarkdown(config, ledger.meta.id);
      const result = {
        session_id: ledger.meta.id,
        status: ledger.meta.status,
        title: ledger.meta.title,
        dir: ledger.dir,
        markdown,
      };
      if (json) outputJson(result);
      else {
        console.log(`Started ${ledger.meta.id}`);
        console.log(`  title    : ${ledger.meta.title}`);
        console.log(`  dir      : ${ledger.dir}`);
        console.log(`  markdown : ${markdown}`);
      }
      return;
    }
    case "list": {
      const all = listVisibleSessions(config).filter((s) => !values.open || s.status === "open");
      if (json) {
        outputJson(all);
        return;
      }
      if (!all.length) {
        console.log("No sessions yet.");
        return;
      }
      console.log("ID                          STATUS       STARTED            EVENTS  TITLE");
      for (const s of all) {
        console.log(
          `${s.id.padEnd(27)} ${s.status.padEnd(12)} ${formatLocal(s.started_at).padEnd(18)} ${String(
            s.event_count,
          ).padStart(6)}  ${clip(s.title, 60)}`,
        );
      }
      return;
    }
    case "show": {
      const sessionId = str(values.session) ?? positionals[0];
      if (!sessionId) throw new Error("session show requires a session id");
      const ledger = getVerifiedSessionReadOnly(config, sessionId);
      const view = visibleSessionView(config, ledger);
      const pages = listPagesForSession(config, ledger.meta.id, { ensure: false });
      const info = {
        meta: view.meta,
        event_count: view.events.length,
        pages: pages.map((p) => ({
          id: p.id,
          title: p.title,
          start_ts: p.start_ts,
          end_ts: p.end_ts,
          tokens: p.tokens,
          key_points: p.key_points.length,
        })),
        files: {
          events: path.join(ledger.dir, "events.jsonl"),
          markdown: sessionFile(config, ledger.meta.id, "session.md"),
        },
      };
      if (json) {
        outputJson({ ...info, events: view.events });
        return;
      }
      console.log(`Session ${ledger.meta.id}`);
      console.log(`  title      : ${view.meta.title}`);
      console.log(`  status     : ${view.meta.status}`);
      console.log(`  started    : ${view.meta.started_at} (${formatLocal(view.meta.started_at)})`);
      console.log(`  last event : ${view.meta.last_event_at}`);
      console.log(`  events     : ${view.events.length}`);
      console.log(`  checkpoints: ${view.meta.checkpoints}`);
      console.log(`  pages      : ${pages.length}`);
      console.log(`  dir        : ${ledger.dir}`);
      return;
    }
    case "current": {
      const sessionId = getCurrentSessionId(config);
      const current = sessionId
        ? visibleSessionView(config, getVerifiedSessionReadOnly(config, sessionId)).meta
        : null;
      if (json) outputJson(current);
      else if (!current) console.log("No current session.");
      else console.log(`${current.id} · ${current.title} · ${current.status}`);
      return;
    }
    case "checkpoint": {
      const sessionId = resolveSessionId(config, values, [], true);
      const note =
        str(values.note) ??
        (values.stdin ? readStdin() : positionals.join(" ").trim() || "manual checkpoint");
      const result = checkpointSession(config, sessionId, note, str(values.summary));
      let snap: ReturnType<typeof snapshot>;
      let pages: ReturnType<typeof ensurePagesForSession>;
      let markdownFile: string;
      try {
        snap = snapshot(config, { sessionId, message: "checkpoint" });
      } finally {
        pages = ensurePagesForSession(config, result.session, { force: true });
        markdownFile = regenerateSessionMarkdown(config, sessionId);
      }
      const out = {
        session_id: sessionId,
        event_id: result.event?.event_id,
        markdown: markdownFile,
        snapshot: snap.snapshot,
        snapshot_skipped: snap.skipped ? snap.reason : undefined,
        pages: pages.length,
      };
      if (json) outputJson(out);
      else {
        console.log(`Checkpoint ${result.event?.event_id ?? "(no event)"} in ${sessionId}`);
        console.log(`  markdown : ${markdownFile}`);
        console.log(`  pages    : ${pages.length}`);
        console.log(`  snapshot : ${snap.snapshot ? snap.snapshot.commit.slice(0, 12) : snap.reason ?? "—"}`);
      }
      return;
    }
    case "close": {
      const sessionId = resolveSessionId(config, values, positionals);
      let summary = str(values.summary);
      const summaryFile = str(values["summary-file"]);
      if (!summary && summaryFile) summary = readTextFile(summaryFile);
      if (!summary && values.stdin) summary = readStdin();
      // Snapshot while the session is still open so the final code state is
      // linked as a code.snapshot event before session.end.
      const snap = snapshot(config, { sessionId, message: "session close", force: true });
      const result = closeSession(config, sessionId, {
        summary,
        reason: str(values.reason),
        status: values.interrupted ? "interrupted" : "closed",
      });
      ensurePagesForSession(config, result.session, { force: true });
      const markdown = regenerateSessionMarkdown(config, sessionId);
      const out = {
        session_id: sessionId,
        status: result.session.status,
        markdown,
        snapshot: snap.snapshot,
      };
      if (json) outputJson(out);
      else {
        console.log(`Closed ${sessionId} (${result.session.status})`);
        console.log(`  markdown : ${markdown}`);
        console.log(`  snapshot : ${snap.snapshot ? snap.snapshot.commit.slice(0, 12) : snap.reason ?? "—"}`);
      }
      return;
    }
    case "recover":
    case "resume": {
      const results = recoverOpenSessions(config, {
        sessionId: str(values.session) ?? positionals[0],
        force: true,
      });
      if (json) {
        outputJson(results);
        return;
      }
      if (!results.length) {
        console.log("No open sessions to recover.");
        return;
      }
      if (values.latest) {
        const latest = results.find((r) => r.latest_file) ?? results[0];
        const file = latest.latest_file ?? latest.recovery_file;
        process.stdout.write(readTextFile(file));
        return;
      }
      console.log("Recovery views:");
      for (const r of results) {
        console.log(`  ${r.session_id}  ${r.status}  last=${formatLocal(r.last_event_at)}`);
        console.log(`    full     : ${r.full_markdown_file}`);
        console.log(`    recovery : ${r.recovery_file}`);
      }
      return;
    }
    default:
      throw new Error(`Unknown session command: ${sub ?? "(none)"}`);
  }
}

function cmdRecord(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const rawType = str(values.type) ?? positionals[0];
  if (!rawType) throw new Error("record requires an event type");
  const typeAliases: Record<string, string> = {
    user: "user.message",
    assistant: "assistant.message",
    tool: "tool.call",
    result: "tool.result",
    file: "file.edit",
    note: "note",
    error: "error",
  };
  const type = typeAliases[rawType] ?? rawType;
  const content =
    str(values.content) ??
    (values.stdin ? readStdin() : positionals.slice(1).join(" ").trim());
  if (!content) throw new Error("record requires --content or --stdin");
  assertRecordingEnabled(config);
  assertValidEventType(type);
  const sessionId = ensureSessionId(config, values, `manual ${type}`);
  const ledger = getSession(config, sessionId);
  let payload: unknown = { text: content };
  const trimmed = content.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      payload = JSON.parse(trimmed);
    } catch {
      payload = { text: content };
    }
  }
  const dedupeKey = str(values.dedupe);
  if (type === "user.message" && !ledger.hasDedupeKey(dedupeKey)) {
    const text = (payload as { text?: unknown } | null)?.text;
    if (typeof text === "string") compactOnWorkTypeSwitch(config, ledger, text);
  }
  const event = ledger.append(type, payload, { dedupeKey });
  if (type === "checkpoint") {
    regenerateSessionMarkdown(config, sessionId);
  }
  if (json) outputJson({ session_id: sessionId, event });
  else console.log(`Recorded ${event?.event_id ?? "(deduped)"} ${type} in ${sessionId}`);
}

function cmdCheckpoint(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const sessionId = resolveSessionId(config, values, [], true);
  const note = str(values.note) ?? (positionals.join(" ").trim() || "manual checkpoint");
  const result = checkpointSession(config, sessionId, note, str(values.summary));
  let snap: ReturnType<typeof snapshot>;
  let pages: ReturnType<typeof ensurePagesForSession>;
  let markdownFile: string;
  try {
    snap = snapshot(config, { sessionId, message: "checkpoint" });
  } finally {
    pages = ensurePagesForSession(config, result.session, { force: true });
    markdownFile = regenerateSessionMarkdown(config, sessionId);
  }
  if (json) outputJson({ ...result, markdown_file: markdownFile, snapshot: snap, pages: pages.length });
  else {
    console.log(`Checkpoint ${result.event?.event_id ?? "(deduped)"} in ${sessionId}`);
    console.log(`  markdown : ${markdownFile}`);
    console.log(`  pages    : ${pages.length}`);
    console.log(`  snapshot : ${snap.snapshot ? snap.snapshot.commit.slice(0, 12) : snap.reason ?? "—"}`);
  }
}

function cmdSearch(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const query = positionals.join(" ").trim();
  if (!query) throw new Error("search requires a query");
  const range = resolveTimeRangeInputs(str(values.from), str(values.to));
  const type = str(values.type) ?? "all";
  const limit = numberOr(values.limit, 8);
  if (!["page", "event", "all", "document", "everything"].includes(type)) {
    throw new Error("search --type must be page, event, all, document, or everything");
  }
  if (type === "document" || type === "everything") {
    const fromMs = range.from ? Date.parse(range.from) : undefined;
    const toMs = range.to ? Date.parse(range.to) : undefined;
    const documents = searchDocuments(config, query, {
      limit,
      space: str(values.space),
      fromMs,
      toMs,
      persist: false,
    });
    if (type === "document") {
      if (json) outputJson(documents);
      else printDocumentHits(documents);
      return;
    }
    const memory = search(config, query, {
      limit,
      from: range.from,
      to: range.to,
      sessionId: str(values.session),
      type: "all",
      ensurePages: false,
      workType: str(values["work-type"]),
    });
    if (json) {
      outputJson({ memory, documents });
      return;
    }
    console.log("## Memory");
    console.log("");
    printMemoryHits(memory);
    console.log("## Documents");
    console.log("");
    printDocumentHits(documents);
    return;
  }
  const hits = search(config, query, {
    limit,
    from: range.from,
    to: range.to,
    sessionId: str(values.session),
    type: type as "page" | "event" | "all",
    ensurePages: false,
    workType: str(values["work-type"]),
  });
  if (json) {
    outputJson(hits);
    return;
  }
  printMemoryHits(hits);
}

function printMemoryHits(hits: ReturnType<typeof search>): void {
  if (!hits.length) {
    console.log("No matches.");
    return;
  }
  for (const hit of hits) {
    console.log(`[${hit.kind}] ${hit.score.toFixed(3)}  ${hit.ts ?? ""}`);
    console.log(`  ${hit.title ?? hit.id}`);
    console.log(`  ${hit.snippet}`);
    if (hit.event_ids?.length) console.log(`  source: ${hit.event_ids.slice(0, 6).join(", ")}`);
    console.log("");
  }
}

function printDocumentHits(hits: ReturnType<typeof searchDocuments>): void {
  if (!hits.length) {
    console.log("No document matches.");
    return;
  }
  for (const hit of hits) {
    console.log(`[document] ${hit.score.toFixed(3)}  ${hit.ts}`);
    console.log(`  ${hit.name} · ${hit.space} · v${hit.version} · chunk ${hit.chunk_index} · ${hit.doc_id}`);
    console.log(`  ${hit.snippet}`);
    console.log(`  source: ${hit.event_id}`);
    console.log("");
  }
}

function cmdContext(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const query = positionals.join(" ").trim();
  const range = resolveTimeRangeInputs(str(values.from), str(values.to));
  const bundle = buildContext(config, query, {
    budget: numberOr(values.budget, 3000),
    sessionId: str(values.session),
    from: range.from,
    to: range.to,
    ensurePages: false,
    workType: str(values["work-type"]),
  });
  const out = str(values.out);
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), bundle.markdown, "utf8");
  }
  if (json) outputJson(bundle);
  else process.stdout.write(bundle.markdown + "\n");
}

function cmdCatalog(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const range = resolveTimeRangeInputs(str(values.from), str(values.to));
  const workType = str(values["work-type"]);
  const workTypes = parseWorkTypeFilter(workType);
  const result = buildCatalog(config, {
    from: range.from,
    to: range.to,
    sessionId: str(values.session),
    workType,
    granularity: (str(values.granularity) ?? "day") as CatalogGranularity,
    limit: numberOr(values.limit, 200),
    ensurePages: Boolean(values.ensure),
    query: positionals.join(" ").trim() || str(values.query),
  });
  const compactions = listSegmentCompactions(config, {
    sessionId: str(values.session),
    from: range.from,
    to: range.to,
    limit: numberOr(values.limit, 200),
  }).filter((entry) => {
    if (!workTypes?.length) return true;
    return [entry.from_work_type, entry.to_work_type].some(
      (type) => type !== undefined && workTypes.includes(type),
    );
  });
  if (json) {
    outputJson({ ...result, segment_compactions: compactions });
    return;
  }
  console.log(
    `Catalog · ${result.granularity} · ${result.total_pages} pages · ${result.total_events} events · ~${result.total_tokens} tokens${result.truncated ? ` · showing ${result.returned_pages}` : ""}`,
  );
  if (result.filters.work_types?.length) {
    console.log(
      `Work type filter: ${result.filters.work_types.map((type) => workTypeLabel(type)).join(", ")}`,
    );
  }
  console.log("Work types:");
  if (!result.work_types.length) console.log("  (none)");
  for (const summary of result.work_types) {
    console.log(
      `  ${summary.label.padEnd(24)} ${summary.pages} pages · ${summary.events} events · ~${summary.tokens} tokens`,
    );
  }
  for (const bucket of result.buckets) {
    console.log("");
    console.log(
      `## ${bucket.label} · ${bucket.pages} pages · ${bucket.events} events · ~${bucket.tokens} tokens`,
    );
    if (!bucket.entries.length) {
      console.log("  (entries omitted by limit)");
      continue;
    }
    for (const entry of bucket.entries) {
      console.log(`  ${formatCatalogEntry(entry)}`);
      console.log(`    session: ${entry.session_id}${entry.files.length ? ` · files: ${entry.files.slice(0, 4).join(", ")}` : ""}`);
    }
  }
  if (compactions.length) {
    console.log("");
    console.log("## Compressed prior segments");
    for (const entry of compactions.slice(0, 10)) {
      console.log(
        `  ${formatLocal(entry.ts_utc)} · ${workTypeLabel(entry.from_work_type)} → ${workTypeLabel(entry.to_work_type)} · ${entry.event_count ?? "?"} events · ${entry.tokens_before ?? "?"} → ${entry.tokens_after ?? "?"} tokens · ${entry.event_id}`,
      );
      console.log(`    ${clip(entry.summary ?? "", 240)}`);
    }
  }
}

function cmdMemory(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const mode = sub ?? "hybrid";
  const query = positionals.join(" ").trim();
  const range = resolveTimeRangeInputs(str(values.from), str(values.to));
  const common = {
    query,
    sessionId: str(values.session),
    ...range,
    ensurePages: false,
    workType: str(values["work-type"]),
  };
  if (mode === "hybrid") {
    const bundle = buildHybridMemory(config, query, {
      ...common,
      budget: numberOr(values.budget, 3000),
      limit: numberOr(values.limit, 8),
    });
    const out = str(values.out);
    if (out) {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(path.resolve(out), bundle.markdown, "utf8");
    }
    if (json) outputJson(bundle);
    else process.stdout.write(bundle.markdown + "\n");
    return;
  }
  if (mode === "consolidate") {
    const report = consolidateMemory(config, {
      ...common,
      limit: numberOr(values.limit, 50),
    });
    const out = str(values.out);
    if (out) {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(path.resolve(out), report.markdown, "utf8");
    }
    if (json) outputJson(report);
    else process.stdout.write(report.markdown + "\n");
    return;
  }
  throw new Error("memory subcommand must be hybrid or consolidate");
}

function cmdAdaptation(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  switch (sub) {
    case "status": {
      const status = getAdaptationStatus(config);
      if (json) {
        outputJson(status);
        return;
      }
      console.log(
        `Adaptation · ${status.mode} · ${status.status} · ${status.pending} pending · ${status.preferences} preferences`,
      );
      return;
    }
    case "list": {
      const view = listAdaptation(config);
      if (json) {
        outputJson(view);
        return;
      }
      console.log(`Adaptation · ${view.mode} · ${view.status}`);
      console.log("Candidates:");
      if (!view.candidates.length) console.log("  No candidates.");
      for (const candidate of view.candidates) {
        console.log(`  ${candidate.id}  ${candidate.status}  ${candidate.kind}  ${clip(candidate.value, 100)}`);
      }
      console.log("Preferences:");
      if (!view.preferences.length) console.log("  No confirmed preferences.");
      for (const preference of view.preferences) {
        console.log(`  ${preference.id}  ${preference.kind}  ${clip(preference.value, 100)}`);
      }
      return;
    }
    case "propose": {
      const kind = str(values.kind);
      if (!kind || !(ADAPTATION_KINDS as readonly string[]).includes(kind)) {
        throw new Error(`adaptation propose --kind must be one of: ${ADAPTATION_KINDS.join(", ")}`);
      }
      const value = rawString(values.value);
      if (value === undefined) throw new Error("adaptation propose requires --value TEXT");
      const reason = rawString(values.reason);
      if (reason === undefined) throw new Error("adaptation propose requires --reason TEXT");
      const sourceEventId = str(values["source-event"]);
      if (!sourceEventId) throw new Error("adaptation propose requires --source-event EVENT_ID");
      const candidate = proposeAdaptation(config, {
        kind: kind as AdaptationKind,
        value,
        reason,
        source_event_id: sourceEventId,
        source_session_id: str(values.session),
      });
      if (json) {
        outputJson(candidate);
        return;
      }
      console.log(`Proposed ${candidate.id} · ${candidate.kind} · ${candidate.status}`);
      console.log(`  value : ${candidate.value}`);
      console.log(`  reason: ${candidate.reason}`);
      console.log(`  source: ${candidate.source_event_id} (${candidate.source_session_id})`);
      return;
    }
    case "confirm": {
      const candidateId = positionals[0];
      if (!candidateId) throw new Error("adaptation confirm requires a candidate id");
      if (values.confirm !== true) throw new Error("adaptation confirm requires --confirm");
      const result = confirmAdaptation(config, candidateId, {
        confirm: true,
        value: rawString(values.value),
      });
      if (json) {
        outputJson(result);
        return;
      }
      console.log(
        `Confirmed ${result.candidate.id} · preference ${result.preference.id} · ${result.preference.kind}`,
      );
      console.log(`  value: ${result.preference.value}`);
      return;
    }
    case "dismiss": {
      const candidateId = positionals[0];
      if (!candidateId) throw new Error("adaptation dismiss requires a candidate id");
      const candidate = dismissAdaptation(config, candidateId);
      if (json) {
        outputJson(candidate);
        return;
      }
      console.log(`Dismissed ${candidate.id} · ${candidate.kind} · ${candidate.status}`);
      return;
    }
    case "update": {
      const preferenceId = positionals[0];
      if (!preferenceId) throw new Error("adaptation update requires a preference id");
      const value = rawString(values.value);
      if (value === undefined) throw new Error("adaptation update requires --value TEXT");
      const preference = updateAdaptation(config, preferenceId, {
        value,
        source_event_id: str(values["source-event"]),
        source_session_id: str(values.session),
      });
      if (json) {
        outputJson(preference);
        return;
      }
      console.log(`Updated ${preference.id} · ${preference.kind}`);
      console.log(`  value: ${preference.value}`);
      return;
    }
    case "delete": {
      const preferenceId = positionals[0];
      if (!preferenceId) throw new Error("adaptation delete requires a preference id");
      const result = deleteAdaptation(config, preferenceId);
      if (json) {
        outputJson(result);
        return;
      }
      console.log(`Deleted preference ${result.id}.`);
      return;
    }
    default:
      throw new Error(`Unknown adaptation command: ${sub ?? "(none)"}`);
  }
}

function cmdEvidence(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const query = positionals.join(" ").trim();
  if (!query) throw new Error("evidence requires a query");
  const range = resolveTimeRangeInputs(str(values.from), str(values.to));
  const bundle = buildEvidenceBundle(config, query, {
    budget: numberOr(values.budget, 1200),
    limit: numberOr(values.limit, 12),
    sessionId: str(values.session),
    from: range.from,
    to: range.to,
  });
  const out = str(values.out);
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), bundle.markdown, "utf8");
  }
  if (json) outputJson(bundle);
  else process.stdout.write(bundle.markdown + "\n");
}

function cmdPage(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  switch (sub) {
    case "build": {
      assertRecordingEnabled(config);
      const sessionId = str(values.session);
      const maxPageTokens = numberOr(values["max-tokens"], 1400);
      if (sessionId) {
        const ledger = getSession(config, sessionId);
        const pages = ensurePagesForSession(config, ledger.meta, {
          force: true,
          maxPageTokens,
        });
        if (json) outputJson({ session_id: sessionId, pages: pages.length });
        else console.log(`Built ${pages.length} page(s) for ${sessionId}.`);
      } else {
        const sessions = listSessions(config);
        let total = 0;
        for (const meta of sessions) {
          const pages = ensurePagesForSession(config, meta, { force: true, maxPageTokens });
          total += pages.length;
        }
        if (json) outputJson({ sessions: sessions.length, pages: total });
        else console.log(`Built ${total} page(s) for ${sessions.length} session(s).`);
      }
      return;
    }
    case "list": {
      const pages = loadAllPages(config, {
        ensure: false,
        sessionId: str(values.session),
      }).slice(0, numberOr(values.limit, 50));
      if (json) {
        outputJson(pages);
        return;
      }
      if (!pages.length) {
        console.log("No pages.");
        return;
      }
      for (const page of pages) {
        console.log(`${page.id}  ${page.start_ts}  ${page.tokens}t  ${clip(page.title, 70)}`);
      }
      return;
    }
    case "show": {
      const id = positionals[0] ?? str(values.session);
      if (!id) throw new Error("page show requires a page id");
      const page = getPage(config, id, { ensure: false });
      if (!page) throw new Error(`Page not found: ${id}`);
      if (json) outputJson(page);
      else {
        console.log(`# ${page.title}`);
        console.log(`Page: ${page.id}`);
        console.log(`Session: ${page.session_id}`);
        console.log(`Time: ${page.start_ts} → ${page.end_ts}`);
        console.log(`Tokens: ${page.tokens} · Importance: ${page.importance}`);
        console.log("");
        console.log(page.summary);
        console.log("");
        for (const point of page.key_points) {
          console.log(`- [${point.kind}] ${point.text} (${point.event_ids.join(", ")})`);
        }
      }
      return;
    }
    default:
      throw new Error(`Unknown page command: ${sub ?? "(none)"}`);
  }
}

function cmdCore(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  if (sub === "list" || sub === undefined) {
    const memory = getCoreMemory(config);
    if (json) {
      outputJson(memory);
      return;
    }
    for (const [file, content] of Object.entries(memory)) {
      console.log(`${file}  ${content.length} chars`);
    }
    return;
  }
  const name = positionals[0];
  if (!name) throw new Error(`core ${sub} requires a file name`);
  if (sub === "get") {
    const content = getCoreMemory(config)[normalizeCoreName(name)];
    if (content === undefined) throw new Error(`Core memory file not found: ${name}`);
    if (json) outputJson({ name, content });
    else process.stdout.write(content);
    return;
  }
  if (sub === "set" || sub === "append") {
    const content = str(values.content) ?? (values.stdin ? readStdin() : positionals.slice(1).join(" "));
    if (!content) throw new Error(`core ${sub} requires --content or --stdin`);
    const file = sub === "set" ? setCoreMemory(config, name, content) : appendCoreMemory(config, name, content);
    if (json) outputJson({ ok: true, file });
    else console.log(`${sub === "set" ? "Wrote" : "Appended"} ${file}`);
    return;
  }
  throw new Error(`Unknown core command: ${sub}`);
}

function cmdForget(config: FonsConfig, values: CliValues, json: boolean): void {
  const from = str(values.from);
  const to = str(values.to);
  if (!from || !to) throw new Error("forget requires --from and --to (e.g. --from 2026-11-20 --to 2026-11-24)");
  const result = applyForget(config, from, to, {
    reason: str(values.reason),
    dryRun: !values.apply,
    hard: Boolean(values.hard),
    sessionId: str(values.session),
  });
  if (json) {
    outputJson(result);
    return;
  }
  printImpact(result.impact);
  console.log("");
  if (result.dryRun) {
    console.log("Dry run. Re-run with --apply to write the tombstone and rebuild pages.");
  } else {
    console.log(`Applied deletion manifest: ${result.manifest.id}`);
    console.log(`  file: ${path.join(config.paths.tombstones, `${result.manifest.id}.json`)}`);
    if (result.manifest.hard) {
      console.log("  note: --hard is recorded, but raw ledger events are retained in v0.1. Use crypto-shredding for true erasure.");
    }
  }
}

function cmdRestore(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  let manifestId: string | undefined = positionals[0];
  if (!manifestId && values.latest) {
    const latest = listTombstones(config).find((t) => t.status === "applied");
    manifestId = latest?.id;
  }
  if (!manifestId) throw new Error("restore requires a manifest id or --latest");
  const manifest = restoreForget(config, manifestId);
  if (json) outputJson(manifest);
  else
    console.log(
      `Restored ${manifest.id}. Rebuilt ${manifest.session_ids.length} session(s) and ${manifest.page_ids.length} page(s) of impact.`,
    );
}

function cmdTombstones(config: FonsConfig, json: boolean): void {
  const manifests = listTombstones(config);
  if (json) {
    outputJson(manifests);
    return;
  }
  if (!manifests.length) {
    console.log("No deletion manifests.");
    return;
  }
  for (const manifest of manifests) {
    console.log(
      `${manifest.id}  ${manifest.status.padEnd(9)}  ${manifest.from} → ${manifest.to}  events=${manifest.event_ids.length}  pages=${manifest.page_ids.length}`,
    );
  }
}

function cmdCode(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  switch (sub) {
    case "snapshot": {
      const sessionId = str(values.session) ?? getCurrentSession(config)?.id;
      const result = snapshot(config, {
        sessionId,
        message: str(values.message),
        force: true,
      });
      if (result.snapshot) refreshSessionViews(config, sessionId);
      if (json) outputJson(result);
      else if (result.snapshot) {
        console.log(`Snapshot ${result.snapshot.commit.slice(0, 12)} · ${result.snapshot.files.length} files · +${result.snapshot.additions}/-${result.snapshot.deletions}`);
      } else {
        console.log(`Snapshot skipped: ${result.reason}`);
      }
      return;
    }
    case "list": {
      const range = resolveTimeRangeInputs(str(values.from), str(values.to));
      const fromMs = range.from ? Date.parse(range.from) : undefined;
      const toMs = range.to ? Date.parse(range.to) : undefined;
      const snapshots = listSnapshots(config, fromMs, toMs);
      if (json) {
        outputJson(snapshots);
        return;
      }
      if (!snapshots.length) {
        console.log("No snapshots.");
        return;
      }
      for (const snap of snapshots) {
        console.log(`${snap.commit.slice(0, 12)}  ${snap.ts_utc}  ${snap.files.length} files  +${snap.additions}/-${snap.deletions}  ${snap.message}`);
      }
      return;
    }
    case "restore": {
      const mode = (str(values.mode) ?? "as-of") as "as-of" | "undo";
      const paths = Array.isArray(values.paths) ? values.paths : [];
      if (mode === "as-of") {
        const at = str(values.at) ?? str(values.to);
        if (!at) throw new Error("code restore --mode as-of requires --at or --to");
        const restoreOptions = { sessionId: getCurrentSession(config)?.id };
        const result = restoreAsOf(config, at, paths, restoreOptions);
        if (result.ok) refreshSessionViews(config);
        if (json) outputJson(result);
        else console.log(result.message);
        if (!result.ok) process.exitCode = 3;
      } else if (mode === "undo") {
        const from = str(values.from);
        const to = str(values.to);
        if (!from || !to) throw new Error("code restore --mode undo requires --from and --to");
        const restoreOptions = { sessionId: getCurrentSession(config)?.id };
        const result = undoRange(config, from, to, paths, restoreOptions);
        if (result.ok) refreshSessionViews(config);
        if (json) outputJson(result);
        else console.log(result.message);
        if (!result.ok) process.exitCode = 3;
      } else {
        throw new Error(`Unknown restore mode: ${mode}`);
      }
      return;
    }
    case "head": {
      const head = projectGitHead(config.workspaceRoot);
      if (json) outputJson({ head });
      else console.log(head ?? "(not a git repository or no commits)");
      return;
    }
    default:
      throw new Error(`Unknown code command: ${sub ?? "(none)"}`);
  }
}

function cmdChanges(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const sessionId = str(values.session);
  const from = str(values.from);
  const to = str(values.to);
  const limit = numberOr(values.limit, 50);
  const includeContent = Boolean(values.full);
  switch (sub ?? "list") {
    case "list": {
      const result = listFileChanges(config, {
        sessionId,
        from,
        to,
        path: str(values.path),
        query: str(values.query),
        limit,
        includeContent,
      });
      if (json) {
        outputJson(result);
        return;
      }
      if (!result.changes.length) {
        console.log("No file changes recorded for this filter.");
        return;
      }
      for (const change of result.changes) {
        console.log(
          `${change.event_id.slice(0, 14)}  ${change.ts_utc}  ${change.change.padEnd(8)}  ${change.path}  +${change.additions}/-${change.deletions}${change.superseded ? "  (superseded)" : ""}${change.current_state ? `  (${change.current_state})` : ""}`,
        );
        if (includeContent) {
          console.log(renderChange(change, { includeContent: true }));
        } else if (change.hunks.length) {
          console.log(`  hunks: ${change.hunks.map((hunk) => `-${hunk.before_start},${hunk.before_lines} +${hunk.after_start},${hunk.after_lines}`).join("; ")}`);
        }
      }
      if (result.truncated) {
        console.log(`Showing ${result.returned} of ${result.total}; raise --limit to see more.`);
      }
      return;
    }
    case "show": {
      const eventId = positionals[0] ?? str(values.id);
      if (!eventId) throw new Error("changes show requires an event ID");
      const change = getFileChange(config, eventId, { sessionId });
      if (!change) throw new Error(`Change not found: ${eventId}${sessionId ? ` in session ${sessionId}` : ""}`);
      if (json) {
        outputJson(change);
        return;
      }
      console.log(renderChange(change, { includeContent: true }));
      return;
    }
    case "file": {
      const file = positionals[0] ?? str(values.path);
      if (!file) throw new Error("changes file requires a workspace-relative path");
      const result = fileChangeHistory(config, file, {
        sessionId,
        from,
        to,
        limit,
        includeContent,
      });
      if (json) {
        outputJson(result);
        return;
      }
      if (!result.changes.length) {
        console.log(`No recorded changes for ${file}.`);
        return;
      }
      for (const change of result.changes) {
        console.log(
          `${change.event_id.slice(0, 14)}  ${change.ts_utc}  ${change.change.padEnd(8)}  +${change.additions}/-${change.deletions}  session=${change.session_id}${change.message_id ? `  message=${change.message_id}` : ""}`,
        );
        if (includeContent) console.log(renderChange(change, { includeContent: true }));
      }
      if (result.truncated) {
        console.log(`Showing ${result.returned} of ${result.total}; raise --limit to see more.`);
      }
      return;
    }
    default:
      throw new Error(`Unknown changes command: ${sub ?? "(none)"}`);
  }
}

function cmdExport(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const sessionId = str(values.session) ?? positionals[0];
  const format = (str(values.format) ?? "md").toLowerCase();
  const result = exportSession(config, sessionId, format);
  const out = str(values.out);
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), result.content, "utf8");
    if (json) outputJson({ ok: true, out: path.resolve(out), session_id: result.session_id, format });
    else console.log(`Wrote ${path.resolve(out)}`);
    return;
  }
  if (json) {
    outputJson({ session_id: result.session_id, format, content: result.content });
  } else {
    process.stdout.write(result.content);
  }
}

function cmdIndex(config: FonsConfig, values: CliValues, json: boolean): void {
  const sessions = listSessions(config);
  let pages = 0;
  for (const meta of sessions) {
    pages += ensurePagesForSession(config, meta, {
      force: Boolean(values.force),
      maxPageTokens: numberOr(values["max-tokens"], 1400),
    }).length;
  }
  const recovery = recoverOpenSessions(config, { force: true });
  if (json) outputJson({ sessions: sessions.length, pages, recovery });
  else {
    console.log(`Indexed ${sessions.length} session(s), ${pages} page(s).`);
    if (recovery.length) console.log(`Recovery views: ${recovery.length}`);
  }
}

function cmdRecover(config: FonsConfig, values: CliValues, json: boolean): void {
  const results = recoverOpenSessions(config, { force: true });
  if (json) {
    outputJson(results);
    return;
  }
  if (!results.length) {
    console.log("No open sessions to recover.");
    return;
  }
  if (values.latest) {
    const latest = results.find((r) => r.latest_file) ?? results[0];
    process.stdout.write(readTextFile(latest.latest_file ?? latest.recovery_file));
    return;
  }
  for (const r of results) {
    console.log(`${r.session_id}  ${r.status}`);
    console.log(`  full     : ${r.full_markdown_file}`);
    console.log(`  recovery : ${r.recovery_file}`);
  }
}

async function cmdInstall(config: FonsConfig, values: CliValues, json: boolean): Promise<void> {
  const result = await install(config, {
    global: Boolean(values.global),
    writeConfig: true,
  });
  if (json) outputJson(result);
  else {
    console.log(result.message);
    for (const file of result.files) console.log(`  ${file}`);
    if (result.notes.length) {
      console.log("");
      for (const note of result.notes) console.log(`  note: ${note}`);
    }
  }
}

function printImpact(impact: ReturnType<typeof applyForget>["impact"]): void {
  console.log(`Time range: ${impact.from} → ${impact.to}`);
  console.log(`  sessions      : ${impact.sessions}`);
  console.log(`  events        : ${impact.events}`);
  console.log(`  pages         : ${impact.pages}`);
  console.log(`  files         : ${impact.files}`);
  console.log(`  code snapshots: ${impact.code_snapshots}`);
  if (impact.warnings.length) {
    console.log("");
    console.log("Warnings:");
    for (const warning of impact.warnings) console.log(`  - ${warning}`);
  }
}

function refreshSessionViews(config: FonsConfig, sessionId?: string): void {
  const session = sessionId
    ? maybeGetSession(config, sessionId)?.meta
    : getCurrentSession(config);
  if (!session || session.status !== "open") return;
  try {
    ensurePagesForSession(config, session, { force: true });
    regenerateSessionMarkdown(config, session.id);
  } catch {
    // The code operation result is authoritative; derived-view refresh is
    // best-effort and will happen again on the next checkpoint/idle.
  }
}

function resolveSessionId(
  config: FonsConfig,
  values: CliValues,
  positionals: string[],
  create = false,
): string {
  const explicit = str(values.session) ?? positionals[0];
  if (explicit) return explicit;
  const current = getCurrentSession(config);
  if (current) return current.id;
  const latest = listSessions(config)[0];
  if (latest) return latest.id;
  if (create) {
    return startSession(config, { title: `Manual · ${new Date().toISOString()}` }).meta.id;
  }
  throw new Error("No session specified and no current/last session exists.");
}

function ensureSessionId(config: FonsConfig, values: CliValues, title: string): string {
  const explicit = str(values.session);
  if (explicit) return explicit;
  const current = getCurrentSession(config);
  if (current) return current.id;
  const ledger = startSession(config, { title: `Manual · ${title}` });
  return ledger.meta.id;
}

function resolveLedger(config: FonsConfig, sessionId?: string) {
  const id = sessionId ?? getCurrentSession(config)?.id ?? listSessions(config)[0]?.id;
  if (!id) throw new Error("No session found.");
  return getSession(config, id);
}

function readStdin(): string {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function rawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function str(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  return undefined;
}

function numberOr(value: unknown, fallback: number): number {
  const raw = Array.isArray(value) ? value[value.length - 1] : value;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeCoreName(name: string): string {
  return name.endsWith(".md") ? name : `${name}.md`;
}

function outputJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

const INGEST_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".json",
  ".jsonl",
  ".csv",
  ".tsv",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".log",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".ps1",
  ".sql",
  ".html",
  ".css",
  ".xml",
  ".vue",
  ".svelte",
]);
const INGEST_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".fons-mnemosyne",
  "dist",
  "build",
  "target",
  ".next",
  ".cache",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
]);
const INGEST_MAX_FILE_BYTES = 5 * 1024 * 1024;
const INGEST_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

function mediaTypeFor(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".md" || ext === ".markdown") return "text/markdown";
  if (ext === ".json" || ext === ".jsonl") return "application/json";
  if (ext === ".csv" || ext === ".tsv") return "text/csv";
  if (ext === ".html") return "text/html";
  if (ext === ".xml") return "application/xml";
  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".hpp", ".cs", ".rb", ".php", ".sh", ".ps1", ".sql", ".css", ".vue", ".svelte"].includes(ext)) {
    return "text/x-code";
  }
  return "text/plain";
}

function collectIngestFiles(root: string): string[] {
  const stat = fs.lstatSync(root);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to ingest a symbolic link: ${root}`);
  if (stat.isFile()) {
    if (stat.size > INGEST_MAX_FILE_BYTES) throw new Error(`File is too large: ${root}`);
    return [root];
  }
  if (!stat.isDirectory()) throw new Error(`Not a file or directory: ${root}`);
  const files: string[] = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (INGEST_SKIP_DIRS.has(entry.name)) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!INGEST_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      try {
        if (fs.statSync(full).size > INGEST_MAX_FILE_BYTES) continue;
      } catch {
        continue;
      }
      files.push(full);
    }
  }
  return files.sort();
}

function cmdIngest(config: FonsConfig, values: CliValues, positionals: string[], json: boolean): void {
  const space = str(values.space);
  const explicitId = str(values.id);
  const inputs: Array<{ name: string; content: string; space?: string; externalId?: string; mediaType?: string }> = [];
  let totalBytes = 0;

  if (values.stdin) {
    const name = str(values.name);
    if (!name) throw new Error("ingest --stdin requires --name NAME");
    if (positionals.length) throw new Error("ingest --stdin does not take file paths");
    const content = readStdin().replace(/^\uFEFF/, "");
    totalBytes = Buffer.byteLength(content, "utf8");
    if (totalBytes > INGEST_MAX_FILE_BYTES) throw new Error("stdin document is too large");
    inputs.push({ name, content, space, externalId: explicitId, mediaType: "text/plain" });
  } else {
    if (!positionals.length) throw new Error("ingest requires file paths or --stdin --name NAME");
    const files: string[] = [];
    for (const target of positionals) files.push(...collectIngestFiles(path.resolve(target)));
    if (!files.length) throw new Error("No ingestable files found");
    if (explicitId && files.length !== 1) throw new Error("--id can only be used with a single file");
    for (const file of files) {
      const buffer = fs.readFileSync(file);
      if (isBinaryBuffer(buffer)) {
        if (files.length === 1) throw new Error(`File appears binary: ${file}`);
        continue;
      }
      totalBytes += buffer.length;
      if (totalBytes > INGEST_MAX_TOTAL_BYTES) {
        throw new Error(`Ingest batch is too large (max ${INGEST_MAX_TOTAL_BYTES} bytes per run)`);
      }
      const inside =
        file.startsWith(config.workspaceRoot + path.sep) || file === config.workspaceRoot;
      const relative = inside ? path.relative(config.workspaceRoot, file) : file;
      const externalId = explicitId ?? relative.split(path.sep).join("/");
      inputs.push({
        name: inside ? relative.split(path.sep).join("/") : path.basename(file),
        content: buffer.toString("utf8").replace(/^\uFEFF/, ""),
        space,
        externalId,
        mediaType: mediaTypeFor(file),
      });
    }
  }
  if (!inputs.length) throw new Error("No ingestable files found");

  // Keep the document lock scope bounded: each batch folds and appends under
  // the global lock, so very large directories are split at the API limit.
  const batchSize = 200;
  const results: ReturnType<typeof ingestDocuments>["results"] = [];
  let sessionId = "";
  let createdSession = false;
  for (let offset = 0; offset < inputs.length; offset += batchSize) {
    const result = ingestDocuments(config, inputs.slice(offset, offset + batchSize));
    results.push(...result.results);
    sessionId = result.session_id;
    createdSession = createdSession || result.created_session;
  }
  const created = results.filter((entry) => !entry.unchanged).length;
  const unchanged = results.length - created;
  if (json) {
    outputJson({
      session_id: sessionId,
      created_session: createdSession,
      batches: Math.ceil(inputs.length / batchSize),
      documents: results.length,
      created,
      unchanged,
      results,
    });
    return;
  }
  console.log(`Ingested ${created} new, ${unchanged} unchanged document(s).`);
  console.log(`  session : ${sessionId}${createdSession ? " (library session, closed)" : ""}`);
  for (const entry of results.slice(0, 20)) {
    console.log(
      `  ${entry.unchanged ? "=" : "+"} ${entry.document.doc_id}  ${entry.document.space}  ${entry.document.name}`,
    );
  }
  if (results.length > 20) console.log(`  … ${results.length - 20} more`);
}

function cmdDocuments(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  switch (sub) {
    case "list": {
      const includeDeleted = Boolean(values.all || values["include-deleted"]);
      const documents = latestDocuments(config, {
        space: str(values.space),
        includeDeleted,
      }).slice(0, numberOr(values.limit, 50));
      if (json) {
        outputJson({ documents, stats: documentsStats(config) });
        return;
      }
      if (!documents.length) {
        console.log("No documents.");
        return;
      }
      for (const doc of documents) {
        console.log(
          `${doc.doc_id}  ${doc.status === "deleted" ? "[deleted] " : ""}${doc.space}  v${doc.version}  ${doc.chunks} chunk(s)  ${doc.name}`,
        );
      }
      return;
    }
    case "show": {
      const docId = positionals[0];
      if (!docId) throw new Error("documents show requires a document id");
      const result = getDocument(config, docId, {
        space: str(values.space),
        includeContent: Boolean(values.full),
      });
      if (json) {
        outputJson(result);
        return;
      }
      const record = result.record;
      console.log(`Document : ${record.doc_id}`);
      console.log(`Name     : ${record.name}`);
      console.log(`Space    : ${record.space}`);
      console.log(`Status   : ${record.status}`);
      console.log(`Version  : ${record.version}`);
      console.log(`Bytes    : ${record.bytes}`);
      console.log(`Chunks   : ${record.chunks}`);
      console.log(`SHA-256  : ${record.sha256}`);
      console.log(`Event    : ${record.event_id} (${record.session_id})`);
      console.log(`Time     : ${record.ts_utc}`);
      if (record.deleted_at) console.log(`Deleted  : ${record.deleted_at} (${record.deleted_event_id})`);
      if (result.content !== undefined) {
        console.log("");
        process.stdout.write(result.content);
        if (!result.content.endsWith("\n")) process.stdout.write("\n");
      }
      return;
    }
    case "delete": {
      const docId = positionals[0];
      if (!docId) throw new Error("documents delete requires a document id");
      const record = deleteDocument(config, docId, { space: str(values.space) });
      if (json) {
        outputJson(record);
        return;
      }
      console.log(`Deleted ${record.doc_id} (${record.name}) at ${record.deleted_at}.`);
      return;
    }
    default:
      throw new Error("documents requires list, show, or delete");
  }
}

function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function pairMap(value: unknown, flag: string): Record<string, string> | undefined {
  const entries = listOf(value);
  if (!entries.length) return undefined;
  const out: Record<string, string> = {};
  for (const entry of entries) {
    const at = entry.indexOf("=");
    if (at <= 0) throw new Error(`Expected key=value for ${flag}, got "${entry}"`);
    out[entry.slice(0, at).trim()] = entry.slice(at + 1).trim();
  }
  return out;
}

function cmdMemories(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  const status = str(values.status) as MemoryStatus | "all" | undefined;
  switch (sub ?? "list") {
    case "list": {
      const query = positionals.join(" ").trim();
      const limit = numberOr(values.limit, 50);
      if (query) {
        const hits = searchMemories(config, query, {
          category: str(values.category),
          status,
          limit,
        });
        if (json) {
          outputJson({ query, hits, stats: memoryStats(config) });
          return;
        }
        if (!hits.length) {
          console.log("No memories.");
          return;
        }
        for (const hit of hits) {
          const memory = hit.memory;
          console.log(
            `${memory.memory_id}  [${memory.status}] ${memory.category}  ${memory.title}  v${memory.version}  score ${hit.score}`,
          );
        }
        return;
      }
      const memories = latestMemories(config, {
        category: str(values.category),
        status,
        limit,
      });
      if (json) {
        outputJson({ memories, stats: memoryStats(config) });
        return;
      }
      if (!memories.length) {
        console.log("No memories.");
        return;
      }
      for (const memory of memories) {
        const tags = memory.tags.length ? `  #${memory.tags.join(" #")}` : "";
        console.log(
          `${memory.memory_id}  [${memory.status}] ${memory.category}  ${memory.title}  v${memory.version}${tags}`,
        );
      }
      return;
    }
    case "add":
    case "create": {
      const title = str(values.title);
      const text = values.stdin ? readStdin().trim() : str(values.text);
      if (!title) throw new Error("memories add requires --title");
      if (!text) throw new Error("memories add requires --text or --stdin");
      const result = createMemory(
        config,
        {
          category: str(values.category),
          title,
          text,
          tags: listOf(values.tag),
          source: str(values.source),
          supersedes: str(values.supersedes),
        },
        { sessionId: str(values.session) },
      );
      if (json) {
        outputJson(result);
        return;
      }
      const memory = result.memory;
      console.log(
        `${result.unchanged ? "Unchanged" : "Saved"} ${memory.memory_id}  ${memory.category}  ${memory.title}  v${memory.version}`,
      );
      console.log(`  session : ${result.session_id}${result.created_session ? " (memory session, closed)" : ""}`);
      return;
    }
    case "update": {
      const memoryId = positionals[0];
      if (!memoryId) throw new Error("memories update requires a memory_id");
      const patch: MemoryPatch = {};
      if (values.category !== undefined) patch.category = str(values.category);
      if (values.title !== undefined) patch.title = str(values.title);
      if (values.text !== undefined) patch.text = values.stdin ? readStdin().trim() : str(values.text);
      if (values.tag !== undefined) patch.tags = listOf(values.tag);
      if (values.source !== undefined) patch.source = str(values.source) ?? null;
      if (values.supersedes !== undefined) patch.supersedes = str(values.supersedes) ?? null;
      const result = updateMemory(config, memoryId, patch, { sessionId: str(values.session) });
      if (json) {
        outputJson(result);
        return;
      }
      const memory = result.memory;
      console.log(
        `${result.unchanged ? "Unchanged" : "Updated"} ${memory.memory_id}  ${memory.category}  ${memory.title}  v${memory.version}`,
      );
      return;
    }
    case "show": {
      const memoryId = positionals[0];
      if (!memoryId) throw new Error("memories show requires a memory_id");
      const memory = getMemory(config, memoryId);
      if (json) {
        outputJson({ memory });
        return;
      }
      console.log(`${memory.memory_id}  [${memory.status}] ${memory.category}  ${memory.title}  v${memory.version}`);
      console.log(`  created : ${memory.ts_utc}  session ${memory.session_id}`);
      if (memory.tags.length) console.log(`  tags    : ${memory.tags.join(", ")}`);
      if (memory.source) console.log(`  source  : ${memory.source}`);
      if (memory.supersedes) console.log(`  replaces: ${memory.supersedes}`);
      if (memory.archived_reason) console.log(`  archived: ${memory.archived_reason}`);
      console.log(`  evidence: ${memory.event_id}`);
      console.log("");
      console.log(memory.text);
      return;
    }
    case "archive":
    case "forget": {
      const memoryId = positionals[0];
      if (!memoryId) throw new Error("memories archive requires a memory_id");
      const result = archiveMemory(config, memoryId, {
        reason: str(values.reason),
        sessionId: str(values.session),
      });
      if (json) {
        outputJson(result);
        return;
      }
      console.log(
        `${result.unchanged ? "Unchanged" : "Archived"} ${result.memory.memory_id}  ${result.memory.title}`,
      );
      return;
    }
    default:
      throw new Error("memories requires list, add, update, show, or archive");
  }
}

function cmdProduct(
  config: FonsConfig,
  sub: string | undefined,
  values: CliValues,
  positionals: string[],
  json: boolean,
): void {
  switch (sub) {
    case "detect":
    case "apply": {
      const text = values.stdin ? readStdin() : positionals.join(" ");
      if (!text.trim()) throw new Error(`${sub} requires text, or --stdin`);
      const detection = detectProductChanges(config, text, { space: str(values.space) });
      const shouldApply = sub === "apply" || Boolean(values.apply);
      const applied: Array<{
        kind: string;
        sku: string;
        product_id: string;
        unchanged: boolean;
      }> = [];
      const skipped: string[] = [];
      if (shouldApply) {
        for (const candidate of detection.candidates) {
          if (!candidate.should_store && !values.confirm) {
            skipped.push(`${candidate.kind}: needs confirmation`);
            continue;
          }
          if (candidate.requires_confirmation && !values.confirm) {
            skipped.push(`${candidate.kind}: needs --confirm`);
            continue;
          }
          const sku = candidate.patch.sku;
          if (!sku) {
            skipped.push(`${candidate.kind}: no sku`);
            continue;
          }
          if (candidate.kind === "archive") {
            const result = archiveProduct(config, sku, {
              space: candidate.patch.space,
              reason: str(values.reason),
              sessionId: str(values.session),
            });
            applied.push({
              kind: "archive",
              sku,
              product_id: result.product.product_id,
              unchanged: result.unchanged,
            });
          } else {
            const result = upsertProduct(
              config,
              { ...candidate.patch, sku } as ProductInput,
              { sessionId: str(values.session) },
            );
            applied.push({
              kind: candidate.kind,
              sku,
              product_id: result.product.product_id,
              unchanged: result.unchanged,
            });
          }
        }
      }
      if (json) {
        outputJson({ detection, applied, skipped });
        return;
      }
      console.log(`Classification : ${detection.classification}`);
      console.log(`Store          : ${detection.should_store ? "yes" : "no"}`);
      console.log(`Confidence     : ${detection.confidence}`);
      console.log(`Catalog        : ${detection.catalog_size} product(s)`);
      for (const reason of detection.reasons) console.log(`  · ${reason}`);
      for (const candidate of detection.candidates) {
        console.log(
          `  ${candidate.kind}  conf=${candidate.confidence}  store=${candidate.should_store}  confirm=${candidate.requires_confirmation}  ${candidate.text}`,
        );
        for (const reason of candidate.reasons) console.log(`    - ${reason}`);
      }
      for (const entry of applied) {
        console.log(
          `  applied ${entry.kind} ${entry.sku} (${entry.product_id})${entry.unchanged ? " [unchanged]" : ""}`,
        );
      }
      for (const entry of skipped) console.log(`  skipped ${entry}`);
      return;
    }
    case "add":
    case "upsert": {
      const sku = str(values.sku);
      if (!sku) throw new Error("product add requires --sku");
      const priceAmount = values.price !== undefined ? Number(str(values.price)) : undefined;
      if (priceAmount !== undefined && !Number.isFinite(priceAmount)) {
        throw new Error("--price must be a number");
      }
      const input: ProductInput = {
        sku,
        name: str(values.name),
        space: str(values.space),
        category: str(values.category),
        brand: str(values.brand),
        summary: str(values.summary),
        details: str(values.details),
        specs: pairMap(values.spec, "--spec"),
        aliases: listOf(values.alias),
        tags: listOf(values.tag),
        price:
          priceAmount === undefined
            ? undefined
            : { amount: priceAmount, currency: str(values.currency) ?? "TWD" },
        changeNote: str(values.note),
      };
      const result = upsertProduct(config, input, { sessionId: str(values.session) });
      if (json) {
        outputJson(result);
        return;
      }
      const product = result.product;
      console.log(
        `${result.unchanged ? "Unchanged" : "Saved"} ${product.product_id}  ${product.space}/${product.sku}  v${product.version} (rev ${product.rev})`,
      );
      console.log(`  session : ${result.session_id}${result.created_session ? " (catalog session, closed)" : ""}`);
      return;
    }
    case "list": {
      const includeArchived = Boolean(values.all || values["include-archived"]);
      const products = latestProducts(config, {
        space: str(values.space),
        includeArchived,
      }).slice(0, numberOr(values.limit, 50));
      if (json) {
        outputJson({ products, stats: productsStats(config) });
        return;
      }
      if (!products.length) {
        console.log("No products.");
        return;
      }
      for (const product of products) {
        console.log(
          `${product.product_id}  ${product.status === "archived" ? "[archived] " : ""}${product.space}/${product.sku}  v${product.version}  ${product.name}`,
        );
      }
      return;
    }
    case "show": {
      const ref = positionals[0];
      if (!ref) throw new Error("product show requires a product id or sku");
      const product = getProduct(config, ref, { space: str(values.space) });
      if (json) {
        outputJson(product);
        return;
      }
      console.log(`Product  : ${product.product_id}`);
      console.log(`SKU      : ${product.sku}`);
      console.log(`Name     : ${product.name}`);
      console.log(`Space    : ${product.space}`);
      console.log(`Status   : ${product.status}`);
      console.log(`Version  : ${product.version} (rev ${product.rev})`);
      if (product.category) console.log(`Category : ${product.category}`);
      if (product.brand) console.log(`Brand    : ${product.brand}`);
      if (product.price) console.log(`Price    : ${product.price.amount} ${product.price.currency}`);
      if (product.summary) console.log(`Summary  : ${product.summary}`);
      if (product.details) console.log(`Details  : ${product.details}`);
      for (const [key, value] of Object.entries(product.specs)) console.log(`Spec     : ${key} = ${value}`);
      if (product.aliases.length) console.log(`Aliases  : ${product.aliases.join(", ")}`);
      if (product.tags.length) console.log(`Tags     : ${product.tags.join(", ")}`);
      console.log(`Event    : ${product.event_id} (${product.session_id})`);
      console.log(`Time     : ${product.ts_utc}`);
      if (product.archived_at) {
        console.log(`Archived : ${product.archived_at}${product.archived_reason ? ` (${product.archived_reason})` : ""}`);
      }
      return;
    }
    case "search": {
      const query = positionals.join(" ").trim();
      if (!query) throw new Error("product search requires a query");
      const hits = searchProducts(config, query, {
        space: str(values.space),
        limit: numberOr(values.limit, 20),
        includeArchived: Boolean(values.all || values["include-archived"]),
      });
      if (json) {
        outputJson({ query, hits });
        return;
      }
      if (!hits.length) {
        console.log("No matching products.");
        return;
      }
      for (const hit of hits) {
        console.log(
          `${hit.score.toFixed(2)}  ${hit.product_id}  ${hit.space}/${hit.sku}  ${hit.name}`,
        );
        if (hit.matched_fields.length) console.log(`  fields: ${hit.matched_fields.join(", ")}`);
        console.log(`  ${clip(hit.snippet.replace(/\s+/g, " "), 200)}`);
      }
      return;
    }
    case "archive": {
      const ref = positionals[0];
      if (!ref) throw new Error("product archive requires a product id or sku");
      const result = archiveProduct(config, ref, {
        space: str(values.space),
        reason: str(values.reason),
        sessionId: str(values.session),
      });
      if (json) {
        outputJson(result);
        return;
      }
      console.log(
        `${result.unchanged ? "Already archived" : "Archived"} ${result.product.product_id} (${result.product.sku}) at rev ${result.product.rev}.`,
      );
      return;
    }
    default:
      throw new Error("product requires detect, apply, add, list, show, search, or archive");
  }
}

function cmdProfile(config: FonsConfig, json: boolean): void {
  const profile = buildProfile(config, { ensure: false });
  if (json) {
    outputJson(profile);
    return;
  }
  console.log(`Profile · ${profile.static.workspace.name} (${profile.static.workspace.id})`);
  console.log("");
  console.log(`Documents : ${profile.dynamic.documents.count} across ${profile.dynamic.documents.spaces.length} space(s)`);
  console.log(`Sessions  : ${profile.dynamic.sessions.total} (${profile.dynamic.sessions.open} open)`);
  if (profile.dynamic.recent_files.length) {
    console.log(`Files     : ${profile.dynamic.recent_files.slice(0, 8).join(", ")}`);
  }
  console.log("");
  console.log("## User");
  console.log(clip(profile.static.user || "_not recorded_", 1500));
  console.log("");
  console.log("## Project");
  console.log(clip(profile.static.project || "_not recorded_", 1500));
  console.log("");
  console.log("## Active");
  console.log(clip(profile.dynamic.active || "_none_", 1500));
  if (profile.dynamic.decisions.length) {
    console.log("");
    console.log("## Decisions");
    for (const decision of profile.dynamic.decisions.slice(0, 8)) {
      console.log(`- ${decision.text} (page ${decision.page_id})`);
    }
  }
  if (profile.dynamic.open_loops.length) {
    console.log("");
    console.log("## Open loops");
    for (const loop of profile.dynamic.open_loops.slice(0, 8)) {
      console.log(`- ${loop.text} (page ${loop.page_id})`);
    }
  }
}

function cmdGraph(config: FonsConfig, values: CliValues, json: boolean): void {
  const graph = buildGraph(config, { limit: numberOr(values.limit, 200), ensure: false });
  if (json) {
    outputJson(graph);
    return;
  }
  const nodes = graph.node_counts;
  const edges = graph.edge_counts;
  console.log(`Graph · ${graph.nodes.length} node(s), ${graph.edges.length} edge(s)${graph.truncated ? " (truncated)" : ""}`);
  console.log(
    `  nodes: ${Object.entries(nodes)
      .map(([kind, count]) => `${kind}=${count}`)
      .join(" ")}`,
  );
  console.log(
    `  edges: ${Object.entries(edges)
      .map(([kind, count]) => `${kind}=${count}`)
      .join(" ")}`,
  );
  for (const edge of graph.edges.slice(-20)) {
    console.log(`  ${edge.ts}  ${edge.kind}  ${edge.from} -> ${edge.to}`);
  }
}

function resolveApiToken(config: FonsConfig, explicit?: string): { token: string; file?: string } {
  if (explicit) {
    if (explicit.length < 16) throw new Error("API token must be at least 16 characters");
    return { token: explicit };
  }
  const fromEnv = process.env.FONS_MNEMOSYNE_API_TOKEN?.trim();
  if (fromEnv) {
    if (fromEnv.length < 16) {
      throw new Error("FONS_MNEMOSYNE_API_TOKEN must be at least 16 characters");
    }
    return { token: fromEnv };
  }
  const file = path.join(config.paths.state, "api-token");
  if (fs.existsSync(file)) {
    const token = fs.readFileSync(file, "utf8").trim();
    if (token.length < 16) throw new Error(`Invalid API token file: ${file}`);
    return { token, file };
  }
  const token = crypto.randomBytes(24).toString("hex");
  fs.mkdirSync(config.paths.state, { recursive: true });
  fs.writeFileSync(file, token + "\n", { encoding: "utf8", mode: 0o600 });
  return { token, file };
}

async function cmdServe(config: FonsConfig, values: CliValues, json: boolean): Promise<void> {
  const resolved = resolveApiToken(config, str(values.token));
  const port = values.port !== undefined ? Number(str(values.port) ?? values.port) : 7437;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
  const host = str(values.host) ?? "127.0.0.1";
  const running = await startHttpServer(config, {
    token: resolved.token,
    host,
    port,
    allowRemote: Boolean(values["allow-remote"]),
  });
  const url = `http://${host}:${running.port}`;
  const info = {
    url,
    dashboard: `${url}/ui`,
    host,
    port: running.port,
    token_file: resolved.file ?? null,
    workspace: config.workspaceRoot,
    data: config.dataRoot,
  };
  if (json) outputJson(info);
  else {
    console.log("Fons-Mnemosyne's local API");
    console.log(`  url       : ${url}`);
    console.log(`  dashboard : ${url}/ui`);
    if (resolved.file) console.log(`  token file: ${resolved.file}`);
    else console.log("  token     : from environment or --token (not printed)");
    console.log("  press Ctrl+C to stop");
  }
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      void running.close().then(resolve, resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

function printHelp(): void {
  const help = `fons-mnemosyne — Fons-Mnemosyne's CLI

Usage:
  fons-mnemosyne <command> [subcommand] [options]

Core:
  init                         Initialize .fons-mnemosyne and core memory files
  status                       Show workspace, sessions, pages, snapshots
  doctor [--opencode]            Check core health; optionally check OpenCode installation
  install [--global]             Wire the optional OpenCode plugin, skill, and MCP server

Sessions:
  session start [--title T] [--external ID] [--agent A] [--model M]
  session list [--open] [--json]
  session show [ID] [--json]
  session current [--json]
  session checkpoint [ID] [--note TEXT] [--summary TEXT] [--stdin]
  session close [ID] [--summary TEXT] [--summary-file PATH] [--reason TEXT] [--interrupted]
  session recover [ID] [--latest] [--json]

Recording:
  record <type> --content TEXT | --stdin [--session ID] [--dedupe KEY]
      types: user, assistant, tool, result, file, note, error, or a raw type

Memory:
  search <query> [--limit N] [--from DATE] [--to DATE] [--session ID] [--space S] [--type page|event|all|document|everything] [--work-type TYPE]
  context [query] [--budget N] [--from DATE] [--to DATE] [--session ID] [--work-type TYPE] [--out FILE]
  catalog [query] [--granularity hour|day|week|month] [--from DATE] [--to DATE] [--session ID] [--work-type TYPE] [--limit N] [--ensure] [--json]
  memory hybrid [query] [--budget N] [--limit N] [--from DATE] [--to DATE] [--session ID] [--work-type TYPE] [--out FILE]
  memories list [query] [--category C] [--status active|archived|superseded|all] [--limit N] [--json]
  memories add --title T (--text T | --stdin) [--category C] [--tag T...] [--source S] [--supersedes ID] [--json]
  memories update <memory-id> [--title T] [--text T | --stdin] [--category C] [--tag T...] [--source S] [--supersedes ID] [--json]
  memories show <memory-id> [--json]
  memories archive <memory-id> [--reason TEXT] [--json]
  memory consolidate [query] [--limit N] [--from DATE] [--to DATE] [--session ID] [--work-type TYPE] [--out FILE]
  evidence <query> [--budget N] [--limit N] [--from DATE] [--to DATE] [--session ID] [--out FILE]
  page build [--session ID] [--max-tokens N] [--force]
  page list [--session ID] [--limit N]
  page show <page-id>
  core list | get <name> | set <name> --content TEXT | append <name> --content TEXT

Adaptation (problem-triggered):
  adaptation status [--json]
  adaptation list [--json]
  adaptation propose --kind KIND --value TEXT --reason TEXT --source-event EVENT_ID [--session SESSION_ID] [--json]
  adaptation confirm CANDIDATE_ID --confirm [--value TEXT] [--json]
  adaptation dismiss CANDIDATE_ID [--json]
  adaptation update PREFERENCE_ID --value TEXT [--source-event EVENT_ID] [--session SESSION_ID] [--json]
  adaptation delete PREFERENCE_ID [--json]
      kinds: language, response_style, workflow, naming, memory_boundary

Documents:
  ingest <path...> | --stdin --name NAME [--space S] [--id ID] [--json]
  documents list [--space S] [--limit N] [--all] [--json]
  documents show <doc-id> [--full] [--json]
  documents delete <doc-id> [--space S]

Products (catalog store for product specs, prices, and details):
  product detect <text> [--space S] [--apply] [--confirm] [--json]
  product apply <text> [--space S] [--confirm] [--json]
  product add --sku SKU [--name N] [--price N] [--currency TWD] [--spec key=value...]
      [--alias A...] [--tag T...] [--category C] [--brand B] [--summary S] [--details D]
      [--space S] [--session ID] [--json]
  product list [--space S] [--limit N] [--include-archived] [--json]
  product show <product-id|sku> [--space S] [--json]
  product search <query> [--space S] [--limit N] [--include-archived] [--json]
  product archive <product-id|sku> [--space S] [--reason TEXT] [--json]

Local platform:
  profile [--json]
  graph [--limit N] [--json]
  serve [--port N] [--host H] [--token T] [--allow-remote]

Time ranges:
  forget --from DATE --to DATE [--session ID] [--reason TEXT] [--apply] [--hard]
  restore <manifest-id> | --latest
  tombstones

Code:
  code snapshot [--session ID] [--message TEXT]
  code list [--from DATE] [--to DATE]
  code restore --mode as-of --at DATE [--paths PATH...]
  code restore --mode undo --from DATE --to DATE [--paths PATH...]
  code head

File changes (per-turn before/after, linked to sessions and events):
  changes list [--session ID] [--path PATH] [--query TEXT] [--from DATE] [--to DATE] [--limit N] [--full] [--json]
  changes show <event-id> [--session ID] [--json]
  changes file <path> [--session ID] [--from DATE] [--to DATE] [--limit N] [--full] [--json]

Export:
  export [ID] [--format md|json] [--out FILE]

Environment:
  FONS_MNEMOSYNE_HOME               Data directory (default: <workspace>/.fons-mnemosyne)
  FONS_MNEMOSYNE_WORKSPACE          Workspace root (default: cwd)
  FONS_MNEMOSYNE_DISABLE=1          Disable recording
  FONS_MNEMOSYNE_SNAPSHOT=0         Disable shadow Git snapshots
  FONS_MNEMOSYNE_FSYNC=0            Disable fsync on each event
  FONS_MNEMOSYNE_SEGMENT_COMPACTION=0  Disable automatic work-type switch compression
  FONS_MNEMOSYNE_SEGMENT_MIN_EVENTS  Minimum events before a segment is compressed (default: 6)
  FONS_MNEMOSYNE_SEGMENT_MIN_TOKENS  Minimum estimated tokens before compression (default: 300)
  FONS_MNEMOSYNE_SEGMENT_MIN_CONFIDENCE  Classifier confidence needed to switch (default: 0.55)
  FONS_MNEMOSYNE_API_TOKEN          API bearer token for fons-mnemosyne serve (used when --token is absent)
`;
  console.log(help);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  if (jsonRequested) {
    process.stderr.write(JSON.stringify({ error: { message } }) + "\n");
  } else {
    process.stderr.write(`fons-mnemosyne: ${message}\n`);
  }
  process.exitCode = 1;
});
