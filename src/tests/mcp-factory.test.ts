import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer } from "../mcp.js";
import { getConfig, sessionFile } from "../core/config.js";
import { getSession, listSessions, startSession } from "../core/sessions.js";
import { getCoreMemory } from "../core/search.js";
import { listTombstones } from "../core/tombstones.js";
import { shadowGitDir } from "../core/code.js";
import { makeWorkspace } from "./helpers.js";

function textResult(result: unknown): string {
  const call = result as CallToolResult;
  return call.content.map((item) => (item.type === "text" ? item.text : "")).join("\n");
}

test("MCP module is import-safe and factory tools use the injected workspace", async () => {
  const ws = makeWorkspace("fons-mnemosyne-mcp-factory-");
  const server = createMcpServer(() => ws.config);
  const client = new Client({ name: "factory-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
      "fons_mnemosyne_adaptation_confirm",
      "fons_mnemosyne_adaptation_delete",
      "fons_mnemosyne_adaptation_dismiss",
      "fons_mnemosyne_adaptation_list",
      "fons_mnemosyne_adaptation_propose",
      "fons_mnemosyne_adaptation_status",
      "fons_mnemosyne_adaptation_update",
      "fons_mnemosyne_catalog",
      "fons_mnemosyne_change_history",
      "fons_mnemosyne_change_log",
      "fons_mnemosyne_change_show",
      "fons_mnemosyne_checkpoint",
      "fons_mnemosyne_code_history",
      "fons_mnemosyne_code_restore",
      "fons_mnemosyne_code_snapshot",
      "fons_mnemosyne_consolidate",
      "fons_mnemosyne_context",
      "fons_mnemosyne_core_append",
      "fons_mnemosyne_core_get",
      "fons_mnemosyne_core_set",
      "fons_mnemosyne_doctor",
      "fons_mnemosyne_document_ingest",
      "fons_mnemosyne_document_list",
      "fons_mnemosyne_document_search",
      "fons_mnemosyne_evidence",
      "fons_mnemosyne_export",
      "fons_mnemosyne_forget",
      "fons_mnemosyne_forget_memory",
      "fons_mnemosyne_memories",
      "fons_mnemosyne_memory",
      "fons_mnemosyne_memory_get",
      "fons_mnemosyne_page",
      "fons_mnemosyne_pages",
      "fons_mnemosyne_product_apply",
      "fons_mnemosyne_product_archive",
      "fons_mnemosyne_product_detect",
      "fons_mnemosyne_product_get",
      "fons_mnemosyne_product_list",
      "fons_mnemosyne_product_search",
      "fons_mnemosyne_record",
      "fons_mnemosyne_recover",
      "fons_mnemosyne_remember",
      "fons_mnemosyne_restore",
      "fons_mnemosyne_search",
      "fons_mnemosyne_session_close",
      "fons_mnemosyne_session_list",
      "fons_mnemosyne_session_markdown",
      "fons_mnemosyne_start_session",
      "fons_mnemosyne_status",
      "fons_mnemosyne_tombstones",
    ]);

    const status = JSON.parse(textResult(await client.callTool({ name: "fons_mnemosyne_status" }))) as Record<string, unknown>;
    assert.equal(status.workspaceRoot, ws.root);

    const doctorText = textResult(await client.callTool({ name: "fons_mnemosyne_doctor" }));
    const doctor = JSON.parse(doctorText) as {
      ok: boolean;
      checks: Array<{ name: string }>;
    };
    assert.equal(doctor.ok, true, doctorText);
    assert.equal(Array.isArray(doctor.checks), true, doctorText);
    assert.equal(doctor.checks.some((check) => check.name === "install"), false);

    const started = JSON.parse(
      textResult(
        await client.callTool({
          name: "fons_mnemosyne_start_session",
          arguments: { title: "In-memory MCP", external_id: "mcp:factory" },
        }),
      ),
    ) as { id: string; status: string };
    assert.equal(started.status, "open");
    const listed = JSON.parse(
      textResult(await client.callTool({ name: "fons_mnemosyne_session_list", arguments: { open_only: true } })),
    ) as Array<{ id: string }>;
    assert.deepEqual(listed.map((session) => session.id), [started.id]);

    const emptyChanges = JSON.parse(
      textResult(await client.callTool({ name: "fons_mnemosyne_change_log", arguments: {} })),
    ) as { total: number; changes: unknown[] };
    assert.equal(emptyChanges.total, 0);
    assert.deepEqual(emptyChanges.changes, []);

    const catalog = JSON.parse(
      textResult(await client.callTool({ name: "fons_mnemosyne_catalog", arguments: {} })),
    ) as { source_of_truth: string; total_pages: number; segment_compactions: unknown[] };
    assert.equal(catalog.source_of_truth, "ledger");
    assert.equal(catalog.total_pages, 0);
    assert.deepEqual(catalog.segment_compactions, []);

    const detection = JSON.parse(
      textResult(
        await client.callTool({
          name: "fons_mnemosyne_product_detect",
          arguments: { text: "新增商品：無線耳機 X200，售價 2990 元" },
        }),
      ),
    ) as { classification: string; should_store: boolean };
    assert.equal(detection.classification, "product_change");
    assert.equal(detection.should_store, true);
    const unconfirmed = await client.callTool({
      name: "fons_mnemosyne_product_apply",
      arguments: { text: "新增商品：無線耳機 X200，售價 2990 元" },
    });
    assert.equal(unconfirmed.isError, true);
    const applied = JSON.parse(
      textResult(
        await client.callTool({
          name: "fons_mnemosyne_product_apply",
          arguments: {
            text: "新增商品：無線耳機 X200，售價 2990 元",
            confirm: true,
            session_id: started.id,
          },
        }),
      ),
    ) as { applied: Array<{ sku: string }> };
    assert.equal(applied.applied[0]?.sku, "X200");
    const productList = JSON.parse(
      textResult(await client.callTool({ name: "fons_mnemosyne_product_list", arguments: {} })),
    ) as { products: Array<{ sku: string; price?: { amount: number } }> };
    assert.equal(productList.products[0]?.sku, "X200");
    assert.equal(productList.products[0]?.price?.amount, 2990);

    await client.callTool({
      name: "fons_mnemosyne_document_ingest",
      arguments: {
        session_id: started.id,
        name: "date-range document",
        content: "local day range canary",
        space: "ranges",
      },
    });
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const sameDay = JSON.parse(
      textResult(await client.callTool({
        name: "fons_mnemosyne_document_search",
        arguments: { query: "range canary", from: day, to: day },
      })),
    ) as { hits: unknown[] };
    assert.ok(sameDay.hits.length > 0, "date-only to must include the whole local day");

    for (const args of [
      { query: "range canary", from: "2026-02-30" },
      { query: "range canary", from: "2026-11-29", to: "2026-11-28" },
    ]) {
      const invalid = await client.callTool({
        name: "fons_mnemosyne_document_search",
        arguments: args,
      });
      assert.equal(invalid.isError, true);
    }
    const reversedHistory = await client.callTool({
      name: "fons_mnemosyne_code_history",
      arguments: { from: "2026-11-29", to: "2026-11-28" },
    });
    assert.equal(reversedHistory.isError, true);
  } finally {
    await client.close();
    await server.close();
    ws.cleanup();
  }
});

test("MCP factory recovers interrupted sessions before serving", async () => {
  const ws = makeWorkspace("fons-mnemosyne-mcp-factory-recover-");
  const ledger = startSession(ws.config, { title: "Interrupted before MCP factory" });
  ledger.append("user.message", { text: "mcp-startup-recovery-canary" });
  const markdown = sessionFile(ws.config, ledger.meta.id, "session.md");
  const recovery = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
  fs.rmSync(markdown, { force: true });
  fs.rmSync(recovery, { force: true });
  const server = createMcpServer(() => ws.config);
  try {
    assert.match(fs.readFileSync(markdown, "utf8"), /mcp-startup-recovery-canary/);
    assert.match(fs.readFileSync(recovery, "utf8"), /mcp-startup-recovery-canary/);
  } finally {
    await server.close();
    ws.cleanup();
  }
});

test("MCP factory fails closed on a torn ledger", () => {
  const ws = makeWorkspace("fons-mnemosyne-mcp-factory-recover-torn-");
  try {
    const ledger = startSession(ws.config, { title: "Torn before MCP factory" });
    ledger.append("note", { text: "valid-before-torn-factory" });
    fs.appendFileSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl"), '{"schema":1,"event_id":"torn"', "utf8");
    assert.throws(
      () => createMcpServer(() => ws.config),
      /cannot be recovered|failed read-only verification/,
    );
  } finally {
    ws.cleanup();
  }
});

test("MCP doctor diagnoses a fresh root without initializing it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-mcp-doctor-fresh-"));
  const dataRoot = path.join(root, ".fons-mnemosyne");
  const config = getConfig({ workspaceRoot: root, dataRoot, fsync: false });
  const server = createMcpServer(() => config);
  const client = new Client({ name: "factory-doctor-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: "fons_mnemosyne_doctor", arguments: {} });
    assert.equal(result.isError, undefined);
    const report = JSON.parse(textResult(result)) as {
      ok: boolean;
      checks: Array<{ name: string; ok: boolean }>;
    };
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "core_memory")?.ok, false);
    assert.equal(fs.existsSync(dataRoot), false);
  } finally {
    await client.close();
    await server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("MCP disabled recording fails instead of returning deduplicated success", async () => {
  const ws = makeWorkspace("fons-mnemosyne-mcp-disabled-");
  const ledger = startSession(ws.config, { title: "Disabled MCP" });
  const before = ledger.meta.event_count;
  const headFile = path.join(shadowGitDir(ws.config), "HEAD");
  const headBefore = fs.existsSync(headFile);
  const gitHeadBefore = getSession(ws.config, ledger.meta.id).meta.git_head;
  const server = createMcpServer(() => ({ ...ws.config, disabled: true }));
  const client = new Client({ name: "factory-disabled-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({
      name: "fons_mnemosyne_record",
      arguments: {
        session_id: ledger.meta.id,
        type: "note",
        content: "must not be recorded",
        dedupe_key: "disabled-mcp-record",
      },
    });
    assert.equal(result.isError, true);
    assert.match(textResult(result), /Recording is disabled/);
    assert.equal(getSession(ws.config, ledger.meta.id).meta.event_count, before);

    const checkpoint = await client.callTool({
      name: "fons_mnemosyne_checkpoint",
      arguments: {
        session_id: ledger.meta.id,
        note: "must not snapshot or rebuild",
        summary: "must not replace",
      },
    });
    assert.equal(checkpoint.isError, true);
    assert.match(textResult(checkpoint), /Recording is disabled/);
    assert.equal(getSession(ws.config, ledger.meta.id).meta.event_count, before);
    assert.equal(
      fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")),
      false,
    );
    assert.equal(
      fs.existsSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl")),
      false,
    );

    const started = await client.callTool({
      name: "fons_mnemosyne_start_session",
      arguments: { title: "must not start", external_id: "mcp:disabled:new" },
    });
    assert.equal(started.isError, true);
    assert.match(textResult(started), /Recording is disabled/);
    assert.deepEqual(listSessions(ws.config).map((session) => session.id), [ledger.meta.id]);

    const coreBefore = getCoreMemory(ws.config);
    for (const [name, args] of [
      ["fons_mnemosyne_core_set", { name: "profile.md", content: "must not replace" }],
      ["fons_mnemosyne_core_append", { name: "profile.md", content: "must not append" }],
      ["fons_mnemosyne_forget", { from: "2000-01-01", to: "2100-01-01", apply: true }],
      ["fons_mnemosyne_restore", { latest: true }],
      ["fons_mnemosyne_recover", { session_id: ledger.meta.id, force: true }],
      ["fons_mnemosyne_code_snapshot", {}],
    ] as const) {
      const blocked = await client.callTool({ name, arguments: args });
      assert.equal(blocked.isError, true, name);
      assert.match(textResult(blocked), /Recording is disabled/, name);
    }
    assert.deepEqual(getCoreMemory(ws.config), coreBefore);
    assert.equal(listTombstones(ws.config).length, 0);
    assert.equal(fs.existsSync(headFile), headBefore);
    assert.equal(getSession(ws.config, ledger.meta.id).meta.git_head, gitHeadBefore);

    const readTools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
    for (const name of [
      "fons_mnemosyne_search",
      "fons_mnemosyne_context",
      "fons_mnemosyne_pages",
      "fons_mnemosyne_session_markdown",
      "fons_mnemosyne_export",
    ]) {
      assert.equal(readTools.get(name)?.annotations?.readOnlyHint, true, name);
    }
    for (const [name, args] of [
      ["fons_mnemosyne_search", { query: "disabled" }],
      ["fons_mnemosyne_context", { query: "disabled" }],
      ["fons_mnemosyne_pages", { session_id: ledger.meta.id }],
      ["fons_mnemosyne_session_markdown", { session_id: ledger.meta.id }],
      ["fons_mnemosyne_export", { session_id: ledger.meta.id }],
      ["fons_mnemosyne_document_search", { query: "disabled" }],
    ] as const) {
      const read = await client.callTool({ name, arguments: args });
      assert.equal(read.isError, undefined, name);
    }
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl")), false);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")), false);
    assert.equal(fs.existsSync(path.join(ws.config.paths.index, "documents.json")), false);
  } finally {
    await client.close();
    await server.close();
    ws.cleanup();
  }
});
