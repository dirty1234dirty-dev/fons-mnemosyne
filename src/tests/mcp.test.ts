import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sessionFile } from "../core/config.js";
import { makeWorkspace } from "./helpers.js";

type JsonObject = Record<string, unknown>;

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

test("MCP stdio session lifecycle uses the direct meta id and regenerates views", { timeout: 30_000 }, async (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }

  const ws = makeWorkspace("fons-mnemosyne-mcp-");
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  delete env.FONS_MNEMOSYNE_DISABLE;
  env.FONS_MNEMOSYNE_WORKSPACE = ws.root;
  env.FONS_MNEMOSYNE_HOME = ws.config.dataRoot;
  env.FONS_MNEMOSYNE_FSYNC = "0";
  env.FONS_MNEMOSYNE_SNAPSHOT = "1";
  env.FONS_MNEMOSYNE_MIN_SNAPSHOT_INTERVAL_MS = "0";

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../mcp.js", import.meta.url))],
    cwd: ws.root,
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "fons-mnemosyne-test", version: "1.0.0" });
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const text = result.content
      .map((item) => (item.type === "text" ? item.text : ""))
      .join("\n");
    assert.ok(text, `${name} did not return JSON text`);
    return JSON.parse(text) as unknown;
  };

  try {
    fs.writeFileSync(path.join(ws.root, "app.txt"), "mcp lifecycle\n", "utf8");
    fs.rmSync(ws.config.dataRoot, { recursive: true, force: true });
    await client.connect(transport);

    const listed = await client.listTools();
    const tools = new Map(listed.tools.map((tool) => [tool.name, tool]));
    assert.equal(tools.get("fons_mnemosyne_status")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_session_list")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_page")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_search")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_context")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_memory")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_memory")?.annotations?.idempotentHint, true);
    assert.equal(tools.get("fons_mnemosyne_consolidate")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_consolidate")?.annotations?.idempotentHint, true);
    assert.equal(tools.get("fons_mnemosyne_pages")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_session_markdown")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_export")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_evidence")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_start_session")?.annotations?.idempotentHint, false);
    assert.equal(tools.get("fons_mnemosyne_document_search")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_document_list")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_document_ingest")?.annotations?.readOnlyHint, false);
    assert.equal(tools.get("fons_mnemosyne_adaptation_status")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_adaptation_list")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_adaptation_propose")?.annotations?.readOnlyHint, false);
    assert.equal(tools.get("fons_mnemosyne_adaptation_confirm")?.annotations?.readOnlyHint, false);
    assert.equal(tools.get("fons_mnemosyne_adaptation_delete")?.annotations?.destructiveHint, true);

    assert.equal(tools.get("fons_mnemosyne_remember")?.annotations?.readOnlyHint, false);
    assert.equal(tools.get("fons_mnemosyne_remember")?.annotations?.idempotentHint, true);
    assert.equal(tools.get("fons_mnemosyne_memories")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_memory_get")?.annotations?.readOnlyHint, true);
    assert.equal(tools.get("fons_mnemosyne_forget_memory")?.annotations?.destructiveHint, true);

    assert.equal(listed.tools.length, 50);
    for (const tool of listed.tools) {
      const annotations = tool.annotations;
      assert.ok(annotations, `${tool.name} annotations`);
      for (const key of [
        "readOnlyHint",
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
      ] as const) {
        assert.equal(typeof annotations[key], "boolean", `${tool.name} ${key}`);
      }
      assert.equal(annotations.openWorldHint, false, `${tool.name} openWorldHint`);
      if (annotations.readOnlyHint) {
        assert.equal(annotations.destructiveHint, false, `${tool.name} destructive read-only`);
      }
      if (annotations.destructiveHint) {
        assert.equal(annotations.readOnlyHint, false, `${tool.name} destructive read-only`);
      }
    }

    const initialStatus = (await call("fons_mnemosyne_status")) as JsonObject;
    assert.equal(initialStatus.sessions, 0);
    const idleAdaptation = (await call("fons_mnemosyne_adaptation_status")) as JsonObject;
    assert.equal(idleAdaptation.status, "idle");
    assert.equal(fs.existsSync(ws.config.dataRoot), false);

    for (const arguments_ of [
      { type: "note" },
      { type: "note", content: "ambiguous", payload: { text: "ambiguous" } },
    ]) {
      const rejected = (await client.callTool({
        name: "fons_mnemosyne_record",
        arguments: arguments_,
      })) as CallToolResult;
      assert.equal(rejected.isError, true, "invalid structured input must fail before session creation");
    }
    const emptyMemory = (await call("fons_mnemosyne_memory", { query: "empty" })) as JsonObject;
    assert.equal(emptyMemory.source_of_truth, "ledger");
    const emptyDirected = (await call("fons_mnemosyne_memories")) as JsonObject;
    assert.deepEqual(emptyDirected.memories, []);
    assert.deepEqual((emptyDirected.stats as JsonObject).memories, 0);
    const memoryPrompt = await client.getPrompt({ name: "fons_mnemosyne_memory_contract" });
    const promptText = memoryPrompt.messages
      .map((message) => (typeof message.content === "object" && message.content.type === "text" ? message.content.text : ""))
      .join("\n");
    assert.match(promptText, /Capture deliberately/);
    assert.match(promptText, /supersedes/);
    const emptyConsolidation = (await call("fons_mnemosyne_consolidate")) as JsonObject;
    assert.equal(emptyConsolidation.writes_ledger, false);
    assert.equal((await call("fons_mnemosyne_status") as JsonObject).sessions, 0);
    assert.equal(fs.existsSync(ws.config.dataRoot), false, "read-only MCP tools initialized storage");

    const started = (await call("fons_mnemosyne_start_session", {
      title: "MCP lifecycle",
      external_id: "ses_mcp_test",
      agent: "test",
    })) as JsonObject;
    const sessionId = started.id;
    if (typeof sessionId !== "string") {
      assert.fail("fons_mnemosyne_start_session must return the session meta id directly");
    }
    assert.equal(started.session, undefined);
    assert.equal(started.status, "open");

    const adaptationSource = (await call("fons_mnemosyne_record", {
      session_id: sessionId,
      type: "user.message",
      content: "MCP user message",
      dedupe_key: "mcp-user",
    })) as JsonObject;
    await call("fons_mnemosyne_record", {
      session_id: sessionId,
      type: "assistant.message",
      content: "MCP assistant message",
      dedupe_key: "mcp-assistant",
    });
    assert.equal(typeof adaptationSource.event_id, "string");
    const adaptationCandidate = (await call("fons_mnemosyne_adaptation_propose", {
      kind: " response_style ",
      value: "  Keep   MCP replies\n concise.  ",
      reason: "  The user explicitly   requested\n concise replies.  ",
      source_event_id: ` ${adaptationSource.event_id} `,
      source_session_id: "   ",
    })) as JsonObject;
    assert.equal(adaptationCandidate.status, "pending");
    assert.equal(adaptationCandidate.value, "Keep MCP replies concise.");
    assert.equal(adaptationCandidate.reason, "The user explicitly requested concise replies.");
    assert.equal(adaptationCandidate.source_event_id, adaptationSource.event_id);
    assert.equal(adaptationCandidate.source_session_id, sessionId);
    assert.equal(typeof adaptationCandidate.id, "string");
    const oversizedAdaptation = (await client.callTool({
      name: "fons_mnemosyne_adaptation_propose",
      arguments: {
        kind: "response_style",
        value: "x".repeat(201),
        reason: "The normalized value is too long.",
        source_event_id: adaptationSource.event_id,
      },
    })) as CallToolResult;
    assert.equal(oversizedAdaptation.isError, true);
    const adaptationCore = path.join(ws.config.paths.core, "adaptation.md");
    assert.match(fs.readFileSync(adaptationCore, "utf8"), /No confirmed preferences/);
    const adaptationConfirmed = (await call("fons_mnemosyne_adaptation_confirm", {
      candidate_id: adaptationCandidate.id,
      confirm: true,
    })) as JsonObject;
    const adaptationPreference = adaptationConfirmed.preference as JsonObject;
    assert.equal(adaptationPreference.value, "Keep MCP replies concise.");
    assert.match(fs.readFileSync(adaptationCore, "utf8"), /Keep MCP replies concise/);
    await call("fons_mnemosyne_adaptation_update", {
      preference_id: adaptationPreference.id,
      value: "Keep MCP replies concise.",
      source_session_id: "   ",
    });
    await call("fons_mnemosyne_adaptation_delete", { preference_id: adaptationPreference.id });
    assert.equal(((await call("fons_mnemosyne_adaptation_status")) as JsonObject).status, "idle");
    const structuredPayload = {
      path: "src/mcp-example.ts",
      after: "export const mcp = true;\n",
      source: "generic-host",
    };
    const structured = (await call("fons_mnemosyne_record", {
      session_id: sessionId,
      type: "file.edit",
      payload: structuredPayload,
      dedupe_key: "mcp-structured",
    })) as JsonObject;
    assert.equal(typeof structured.event_id, "string");
    const remembered = (await call("fons_mnemosyne_remember", {
      session_id: sessionId,
      category: "preference",
      title: "Reply style",
      text: "Prefer concise MCP replies.",
      tags: ["style", "mcp"],
      source: "user",
    })) as JsonObject;
    const rememberedRecord = remembered.memory as JsonObject;
    const rememberedId = rememberedRecord.memory_id;
    assert.equal(typeof rememberedId, "string");
    if (typeof rememberedId !== "string") assert.fail("remember did not return a memory_id");
    assert.equal(rememberedRecord.category, "preference");
    assert.equal(rememberedRecord.version, 1);
    const revised = (await call("fons_mnemosyne_remember", {
      memory_id: rememberedId,
      text: "Prefer concise MCP replies with evidence.",
    })) as JsonObject;
    assert.equal((revised.memory as JsonObject).version, 2);
    const recalled = (await call("fons_mnemosyne_memories", { query: "concise" })) as JsonObject;
    const recalledHits = recalled.hits as JsonObject[];
    assert.equal((recalledHits[0]?.memory as JsonObject).memory_id, rememberedId);
    const fetchedMemory = (await call("fons_mnemosyne_memory_get", {
      memory_id: rememberedId,
    })) as JsonObject;
    assert.deepEqual(fetchedMemory.memory, revised.memory);
    const forgottenMemory = (await call("fons_mnemosyne_forget_memory", {
      memory_id: rememberedId,
      reason: "MCP test cleanup",
    })) as JsonObject;
    const forgottenRecord = forgottenMemory.memory as JsonObject;
    assert.equal(forgottenRecord.status, "archived");
    assert.equal(forgottenRecord.archived_reason, "MCP test cleanup");
    const activeMemories = (await call("fons_mnemosyne_memories")) as JsonObject;
    assert.deepEqual(activeMemories.memories, []);
    const allMemories = (await call("fons_mnemosyne_memories", { status: "all" })) as JsonObject;
    assert.equal((allMemories.memories as JsonObject[]).length, 1);

    const hybrid = (await call("fons_mnemosyne_memory", {
      query: "MCP assistant",
      budget: 768,
      session_id: sessionId,
    })) as JsonObject;
    assert.equal(hybrid.source_of_truth, "ledger");
    assert.match(String(hybrid.markdown), /MCP assistant/);
    const consolidated = (await call("fons_mnemosyne_consolidate", {
      query: "MCP assistant",
      session_id: sessionId,
    })) as JsonObject;
    assert.equal(consolidated.writes_ledger, false);
    const checkpoint = (await call("fons_mnemosyne_checkpoint", {
      session_id: sessionId,
      note: "MCP checkpoint note",
      summary: "MCP checkpoint summary",
    })) as JsonObject;
    assert.equal(typeof checkpoint.event_id, "string");
    assert.notEqual(checkpoint.snapshot_skipped, true);
    assert.ok(checkpoint.snapshot, "checkpoint should create a code snapshot");
    const checkpointMarkdownFile = checkpoint.markdown_file;
    assert.equal(typeof checkpointMarkdownFile, "string");
    if (typeof checkpointMarkdownFile !== "string") {
      assert.fail("checkpoint did not return a Markdown path");
    }
    const checkpointMarkdown = fs.readFileSync(checkpointMarkdownFile, "utf8");
    assert.match(checkpointMarkdown, /Code snapshot/);
    assert.match(checkpointMarkdown, /app\.txt/);

    const ingested = (await call("fons_mnemosyne_document_ingest", {
      session_id: sessionId,
      name: "MCP document",
      content: "MCP document canary text about the local ledger.",
      space: "mcp",
    })) as JsonObject;
    const document = ingested.document as JsonObject;
    assert.equal(document.version, 1);
    assert.equal(document.status, "active");
    const searchDocs = (await call("fons_mnemosyne_document_search", {
      query: "canary ledger",
      space: "mcp",
    })) as JsonObject;
    assert.ok(Array.isArray(searchDocs.hits) && searchDocs.hits.length >= 1);
    const listedDocs = (await call("fons_mnemosyne_document_list", {
      space: "mcp",
    })) as JsonObject;
    assert.equal((listedDocs.documents as unknown[]).length, 1);

    const snapshotLock = path.join(ws.config.paths.snapshots, ".lock");
    fs.writeFileSync(snapshotLock, "locked-by-test", "utf8");
    const failedCheckpoint = (await client.callTool({
      name: "fons_mnemosyne_checkpoint",
      arguments: {
        session_id: sessionId,
        note: "checkpoint despite snapshot lock",
      },
    })) as CallToolResult;
    assert.equal(failedCheckpoint.isError, true);
    fs.rmSync(snapshotLock, { force: true });
    const rebuiltPages = fs
      .readFileSync(sessionFile(ws.config, sessionId, "pages.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as JsonObject);
    assert.ok(
      rebuiltPages.some((page) => String(page.text).includes("checkpoint despite snapshot lock")),
      "checkpoint pages must be rebuilt even when the code snapshot fails",
    );

    const newer = (await call("fons_mnemosyne_start_session", {
      title: "MCP newer recovery",
      external_id: "ses_mcp_newer",
      agent: "test",
    })) as JsonObject;
    const newerId = newer.id;
    if (typeof newerId !== "string") {
      assert.fail("fons_mnemosyne_start_session must return the newer session id");
    }
    await call("fons_mnemosyne_record", {
      session_id: newerId,
      type: "user.message",
      content: "newer-mcp-recovery-canary",
      dedupe_key: "mcp-newer-recovery",
    });
    const scopedRecovery = (await call("fons_mnemosyne_recover", {
      session_id: sessionId,
      latest: true,
      full_markdown: true,
    })) as JsonObject;
    const scopedSessions = scopedRecovery.sessions as JsonObject[];
    assert.deepEqual(scopedSessions.map((session) => session.session_id), [sessionId]);
    assert.match(String(scopedRecovery.latest_markdown), /newer-mcp-recovery-canary/);
    assert.doesNotMatch(String(scopedRecovery.latest_markdown), /MCP user message/);
    assert.match(String(scopedRecovery.latest_full_markdown), /newer-mcp-recovery-canary/);

    fs.writeFileSync(path.join(ws.root, "app.txt"), "mcp close\n", "utf8");
    const closed = (await call("fons_mnemosyne_session_close", {
      session_id: sessionId,
      summary: "MCP close summary",
    })) as JsonObject;
    const closedSession = closed.session as JsonObject;
    assert.equal(closedSession.id, sessionId);
    assert.equal(closedSession.status, "closed");
    assert.notEqual(closed.snapshot_skipped, true);
    assert.ok(closed.snapshot, "close should create a final code snapshot");

    const events = fs
      .readFileSync(sessionFile(ws.config, sessionId, "events.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as JsonObject);
    const types = events.map((event) => event.type);
    const structuredEvent = events.find((event) => event.event_id === structured.event_id);
    assert.deepEqual(structuredEvent?.payload, structuredPayload);
    for (const expected of [
      "session.start",
      "user.message",
      "assistant.message",
      "checkpoint",
      "code.snapshot",
      "session.end",
    ]) {
      assert.ok(types.includes(expected), `missing ${expected}`);
    }
    assert.ok(types.filter((type) => type === "code.snapshot").length >= 2);
    assert.ok(
      types.lastIndexOf("code.snapshot") < types.indexOf("session.end"),
      "the final code snapshot must precede session.end",
    );

    const markdownFile = closed.markdown_file;
    assert.equal(typeof markdownFile, "string");
    if (typeof markdownFile !== "string") {
      assert.fail("close did not return a Markdown path");
    }
    const markdown = fs.readFileSync(markdownFile, "utf8");
    assert.match(markdown, /MCP user message/);
    assert.match(markdown, /MCP assistant message/);
    assert.match(markdown, /MCP checkpoint note/);
    assert.match(markdown, /MCP close summary/);
    assert.match(markdown, /app\.txt/);

    const pages = await call("fons_mnemosyne_pages", { session_id: sessionId });
    assert.ok(Array.isArray(pages));
    assert.ok(pages.length > 0);

    const evidence = (await call("fons_mnemosyne_evidence", {
      query: "MCP checkpoint",
      budget: 512,
      limit: 5,
    })) as JsonObject;
    assert.equal(typeof evidence.markdown, "string");
    assert.match(String(evidence.markdown), /MCP checkpoint/);
    assert.ok(Array.isArray(evidence.citations));
    assert.ok((evidence.citations as unknown[]).length > 0);

    const recovered = (await call("fons_mnemosyne_recover", {
      session_id: sessionId,
      force: true,
    })) as JsonObject;
    const recoveredSessions = recovered.sessions;
    assert.ok(Array.isArray(recoveredSessions));
    assert.equal(
      recoveredSessions.some(
        (item) => typeof item === "object" && item !== null && (item as JsonObject).session_id === sessionId,
      ),
      false,
    );
    const recoveryFile = path.join(ws.config.paths.recovery, `${sessionId}.md`);
    assert.equal(fs.existsSync(recoveryFile), false);
  } finally {
    await client.close().catch(() => {});
    ws.cleanup();
  }
});
