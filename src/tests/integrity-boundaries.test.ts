import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { getConfig, sessionFile } from "../core/config.js";
import { undoRange, snapshot } from "../core/code.js";
import { runDoctor } from "../core/doctor.js";
import {
  RecordingDisabledError,
  SessionLedger,
  verifyAllSessions,
} from "../core/ledger.js";
import { ensurePagesForSession, loadAllPages } from "../core/pages.js";
import { assertSessionMeta, isSessionMeta } from "../core/session-meta.js";
import {
  listSessions,
  sessionEventsInRange,
  sessionStats,
  startSession,
} from "../core/sessions.js";
import type { FonsConfig, SessionMeta } from "../core/types.js";
import { createMcpServer } from "../mcp.js";
import { makeWorkspace } from "./helpers.js";

const CLI_PATH = fileURLToPath(new URL("../cli.js", import.meta.url));
const MCP_PATH = fileURLToPath(new URL("../mcp.js", import.meta.url));

function readMeta(config: FonsConfig, sessionId: string): SessionMeta {
  return JSON.parse(fs.readFileSync(sessionFile(config, sessionId, "meta.json"), "utf8")) as SessionMeta;
}

function writeMeta(config: FonsConfig, sessionId: string, meta: unknown): void {
  fs.writeFileSync(sessionFile(config, sessionId, "meta.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
}

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

test("session metadata validation is strict and cycle-free", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-meta-");
  try {
    const ledger = startSession(ws.config, { title: "Metadata validation" });
    const meta = readMeta(ws.config, ledger.meta.id);
    assert.equal(isSessionMeta(meta, ledger.meta.id), true);
    assert.doesNotThrow(() => assertSessionMeta(meta, ledger.meta.id));
    assert.equal(
      isSessionMeta(
        {
          ...meta,
          ended_at: meta.last_event_at,
          pages_built_at: meta.last_event_at,
          pages_built_seq: meta.last_seq,
          pages_built_hash: meta.last_hash,
          pages_built_checksum: "checksum",
          recovered_at: meta.last_event_at,
          tags: ["integrity"],
        },
        meta.id,
      ),
      true,
    );

    const invalidMetas: unknown[] = [
      { ...meta, id: "wrong-id" },
      { ...meta, started_at: "not-a-date" },
      { ...meta, started_at: meta.started_at.replace(/\.\d{3}Z$/, "Z") },
      { ...meta, last_event_at: "2026-01-01" },
      { ...meta, status: "bogus" },
      { ...meta, checkpoints: -1 },
      { ...meta, event_count: 1.5 },
      { ...meta, title: "   " },
      { ...meta, last_hash: "" },
      { ...meta, ended_at: "yesterday" },
      { ...meta, pages_built_seq: -1 },
      { ...meta, pages_built_at: "2026-01-01" },
      { ...meta, pages_built_hash: 42 },
      { ...meta, tags: ["valid", 42] },
    ];
    for (const invalid of invalidMetas) {
      assert.equal(isSessionMeta(invalid, meta.id), false);
      assert.throws(() => assertSessionMeta(invalid, meta.id), /metadata/i);
    }
  } finally {
    ws.cleanup();
  }
});

test("doctor and verifyAllSessions surface invalid metadata omitted by listSessions", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-doctor-meta-");
  try {
    const ledger = startSession(ws.config, { title: "Invalid metadata" });
    ledger.append("note", { text: "invalid-meta-canary" });
    const invalid = {
      ...readMeta(ws.config, ledger.meta.id),
      started_at: "not-a-date",
      status: "bogus",
      checkpoints: -1,
    };
    writeMeta(ws.config, ledger.meta.id, invalid);
    const metaBefore = fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "meta.json"), "utf8");

    assert.deepEqual(listSessions(ws.config), []);
    assert.throws(() => SessionLedger.openReadOnly(ws.config, ledger.meta.id), /metadata/i);
    const verification = verifyAllSessions(ws.config).find((entry) => entry.session_id === ledger.meta.id);
    assert.equal(verification?.ok, false);
    assert.match(verification?.issues.join("; ") ?? "", /metadata/i);

    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "ledger")?.ok, false);
    assert.match(report.issues.join("; "), /metadata/i);
    assert.equal(fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "meta.json"), "utf8"), metaBefore);
  } finally {
    ws.cleanup();
  }
});

test("read-only verification reports invalid metadata when events.jsonl is missing", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-missing-events-");
  try {
    const ledger = startSession(ws.config, { title: "Missing events" });
    const readOnly = SessionLedger.openReadOnly(ws.config, ledger.meta.id);
    writeMeta(ws.config, ledger.meta.id, {
      ...readMeta(ws.config, ledger.meta.id),
      checkpoints: -1,
    });
    fs.rmSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl"));

    const verification = readOnly.verifyReadOnly();
    assert.equal(verification.ok, false);
    assert.ok(verification.issues.some((issue) => /meta\.json|metadata/i.test(issue)));
    const all = verifyAllSessions(ws.config).find((entry) => entry.session_id === ledger.meta.id);
    assert.equal(all?.ok, false);
    assert.match(all?.issues.join("; ") ?? "", /metadata/i);
  } finally {
    ws.cleanup();
  }
});

test("ensure:false page reads reject broken ledgers without writing", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-pages-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Broken page ledger" });
    ledger.append("note", { text: "cached-but-unverifiable-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const pagesBefore = fs.readFileSync(pagesFile, "utf8");
    const metaBefore = fs.readFileSync(metaFile, "utf8");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");

    assert.deepEqual(loadAllPages(ws.config, { ensure: false, sessionId: ledger.meta.id }), []);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);
    assert.equal(fs.readFileSync(pagesFile, "utf8"), pagesBefore);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
    assert.equal(fs.existsSync(path.join(ledger.dir, ".ledger.lock")), false);
  } finally {
    ws.cleanup();
  }
});

test("session stats and range reads do not repair torn ledgers or rewrite metadata", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-stats-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Read-only stats" });
    const event = ledger.append("user.message", { text: "range-read-canary" });
    assert.ok(event);
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    fs.writeFileSync(metaFile, JSON.stringify(ledger.meta), "utf8");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");
    const metaBefore = fs.readFileSync(metaFile, "utf8");
    const at = Date.parse(event.ts_utc);

    assert.deepEqual(sessionEventsInRange(ws.config, ledger.meta, at, at), []);
    assert.equal(sessionStats(ws.config, ledger.meta).id, ledger.meta.id);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
  } finally {
    ws.cleanup();
  }
});

test("doctor counts a malformed page once even when it has several problems", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-page-count-");
  try {
    const ledger = startSession(ws.config, { title: "Page diagnostic count" });
    ledger.append("note", { text: "page-count-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const page = JSON.parse(fs.readFileSync(pagesFile, "utf8").split(/\r?\n/)[0]) as Record<string, unknown>;
    page.session_id = `${ledger.meta.id}-wrong`;
    page.title = "";
    page.summary = "";
    fs.writeFileSync(pagesFile, JSON.stringify(page) + "\n", "utf8");

    const check = runDoctor(ws.config).checks.find((entry) => entry.name === "pages");
    assert.equal(check?.ok, false);
    assert.match(check?.detail ?? "", /1 invalid/);
    assert.doesNotMatch(check?.detail ?? "", /[2-9]\d* invalid/);
  } finally {
    ws.cleanup();
  }
});

test("disabled ledger open, reload, verify, create, update, and CLI page build do not mutate", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-disabled-ledger-");
  try {
    const ledger = startSession(ws.config, { title: "Disabled ledger" });
    ledger.append("note", { text: "disabled-ledger-canary" });
    ensurePagesForSession(ws.config, ledger.meta);
    const disabled = { ...ws.config, disabled: true };
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const metaBefore = fs.readFileSync(metaFile, "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");
    const pagesBefore = fs.readFileSync(pagesFile, "utf8");

    assert.throws(
      () => SessionLedger.create(disabled, { ...ledger.meta, title: "must not replace" }),
      RecordingDisabledError,
    );
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);

    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const tornBefore = fs.readFileSync(eventsFile, "utf8");
    const opened = SessionLedger.open(disabled, ledger.meta.id);
    opened.reload();
    assert.equal(opened.verify().ok, false);
    assert.throws(() => opened.updateMeta({ title: "must not update" }), RecordingDisabledError);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), tornBefore);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
    assert.equal(fs.readFileSync(pagesFile, "utf8"), pagesBefore);
    assert.equal(fs.existsSync(path.join(ledger.dir, ".ledger.lock")), false);

    const cli = spawnSync(
      process.execPath,
      [CLI_PATH, "page", "build", "--session", ledger.meta.id, "--json"],
      {
        cwd: ws.root,
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
          FONS_MNEMOSYNE_DISABLE: "1",
          FONS_MNEMOSYNE_SNAPSHOT: "0",
        },
        encoding: "utf8",
      },
    );
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /Recording is disabled/);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), tornBefore);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
    assert.equal(fs.readFileSync(pagesFile, "utf8"), pagesBefore);
  } finally {
    ws.cleanup();
  }
});

test("disabled CLI init refuses before creating storage", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-integrity-init-disabled-"));
  try {
    const config = getConfig({
      workspaceRoot: root,
      dataRoot: path.join(root, ".fons-mnemosyne"),
      disabled: true,
      fsync: false,
    });
    const result = spawnSync(process.execPath, [CLI_PATH, "init", "--json"], {
      cwd: root,
      env: {
        ...process.env,
        FONS_MNEMOSYNE_WORKSPACE: root,
        FONS_MNEMOSYNE_HOME: config.dataRoot,
        FONS_MNEMOSYNE_DISABLE: "1",
        FONS_MNEMOSYNE_SNAPSHOT: "0",
      },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Recording is disabled/);
    assert.equal(fs.existsSync(config.dataRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("disabled undo refuses a no-op range before reporting success", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-integrity-undo-disabled-");
  try {
    fs.writeFileSync(path.join(ws.root, "app.txt"), "unchanged\n", "utf8");
    const created = snapshot(ws.config, { message: "undo boundary", force: true });
    const createdSnapshot = created.snapshot;
    assert.ok(createdSnapshot, created.reason);
    const indexFile = path.join(ws.config.paths.snapshots, "index.jsonl");
    const stateFile = path.join(ws.config.paths.state, "last-snapshot.json");
    const indexBefore = fs.readFileSync(indexFile, "utf8");
    const stateBefore = fs.readFileSync(stateFile, "utf8");
    const appBefore = fs.readFileSync(path.join(ws.root, "app.txt"), "utf8");

    assert.throws(
      () => undoRange(
        { ...ws.config, disabled: true },
        createdSnapshot.ts_utc,
        createdSnapshot.ts_utc,
      ),
      RecordingDisabledError,
    );
    assert.equal(fs.readFileSync(indexFile, "utf8"), indexBefore);
    assert.equal(fs.readFileSync(stateFile, "utf8"), stateBefore);
    assert.equal(fs.readFileSync(path.join(ws.root, "app.txt"), "utf8"), appBefore);
  } finally {
    ws.cleanup();
  }
});

test("new sessions refuse to start until interrupted recovery succeeds", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-recovery-gate-");
  try {
    const ledger = startSession(ws.config, { title: "Interrupted recovery gate" });
    ledger.append("note", { text: "recovery-gate-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");
    const markdownFile = sessionFile(ws.config, ledger.meta.id, "session.md");

    assert.throws(() => startSession(ws.config, { title: "must wait" }), /failed read-only verification|cannot be recovered/);
    assert.deepEqual(listSessions(ws.config).map((session) => session.id), [ledger.meta.id]);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);
    assert.equal(fs.existsSync(markdownFile), false);
  } finally {
    ws.cleanup();
  }
});

test("MCP startup fails instead of serving a torn recovery ledger", () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-mcp-recovery-");
  try {
    const ledger = startSession(ws.config, { title: "MCP recovery failure" });
    ledger.append("note", { text: "mcp-recovery-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");
    const child = spawnSync(process.execPath, [MCP_PATH], {
      cwd: ws.root,
      env: {
        ...process.env,
        FONS_MNEMOSYNE_WORKSPACE: ws.root,
        FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
        FONS_MNEMOSYNE_DISABLE: "0",
        FONS_MNEMOSYNE_SNAPSHOT: "0",
      },
      encoding: "utf8",
      timeout: 20_000,
    });

    assert.equal(child.status, 1);
    assert.equal(child.stdout, "");
    assert.match(child.stderr, /failed read-only verification|cannot be recovered/);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")), false);
  } finally {
    ws.cleanup();
  }
});

test("MCP record and document ingest advertise non-idempotent writes", async () => {
  const ws = makeWorkspace("fons-mnemosyne-integrity-mcp-annotations-");
  const server = createMcpServer(() => ws.config);
  const client = new Client({ name: "integrity-annotations-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
    for (const name of ["fons_mnemosyne_record", "fons_mnemosyne_document_ingest"]) {
      assert.equal(tools.get(name)?.annotations?.readOnlyHint, false, name);
      assert.equal(tools.get(name)?.annotations?.idempotentHint, false, name);
    }
  } finally {
    await client.close();
    await server.close();
    ws.cleanup();
  }
});
