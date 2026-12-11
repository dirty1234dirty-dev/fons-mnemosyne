import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { startHttpServer, type RunningServer } from "../server.js";
import { FonsMnemosyneClient } from "../client.js";
import { getSession, startSession } from "../core/sessions.js";
import { sessionFile } from "../core/config.js";
import { ingestDocuments } from "../core/documents.js";
import { runDoctor } from "../core/doctor.js";
import { makeWorkspace } from "./helpers.js";

const TOKEN = "test-token-0123456789abcdef";

async function withServer(
  options: { bodyLimitBytes?: number } = {},
  run: (ctx: { ws: ReturnType<typeof makeWorkspace>; server: RunningServer; base: string; client: FonsMnemosyneClient }) => Promise<void>,
): Promise<void> {
  const ws = makeWorkspace("fons-mnemosyne-server-");
  const server = await startHttpServer(ws.config, { token: TOKEN, port: 0, ...options });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    await run({ ws, server, base, client: new FonsMnemosyneClient({ baseUrl: base, token: TOKEN }) });
  } finally {
    await server.close();
    ws.cleanup();
  }
}

function auth(token = TOKEN): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

test("HTTP session lifecycle and record dedupe share the core ledger", async () => {
  await withServer({}, async ({ client, ws }) => {
    const started = await client.startSession({ title: "SDK lifecycle", external_id: "sdk:lifecycle" });
    assert.equal(started.status, "open");
    assert.equal((await client.session(started.id)).id, started.id);
    assert.deepEqual((await client.sessions({ open: true })).map((session) => session.id), [started.id]);

    const first = await client.record({
      session_id: started.id,
      type: "note",
      content: "idempotent SDK record",
      dedupe_key: "sdk-record-1",
    });
    const duplicate = await client.record({
      session_id: started.id,
      type: "note",
      content: "idempotent SDK record",
      dedupe_key: "sdk-record-1",
    });
    assert.equal(first.duplicate, false);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.event_id, null);
    assert.equal(getSession(ws.config, started.id).meta.event_count, 2);
    const noteHits = await client.search("idempotent SDK record", { scope: "memory" });
    assert.ok(noteHits.memory && noteHits.memory.some((hit) => hit.snippet.includes("idempotent SDK record")));

    const checkpoint = await client.checkpointSession(started.id, { note: "SDK checkpoint" });
    assert.equal(checkpoint.session.id, started.id);
    assert.equal(checkpoint.event?.type, "checkpoint");
    assert.ok(checkpoint.markdown_file.endsWith("session.md"));

    const recovered = await client.recover({ sessionId: started.id, latest: true });
    assert.deepEqual(recovered.sessions.map((session) => session.session_id), [started.id]);
    assert.match(recovered.latest_markdown ?? "", /SDK checkpoint/);

    const closed = await client.closeSession(started.id, { summary: "SDK done" });
    assert.equal(closed.session.status, "closed");
    assert.equal(runDoctor(ws.config).ok, true);
    assert.equal((await client.sessions({ open: true })).length, 0);
    const closedEventCount = getSession(ws.config, started.id).meta.event_count;
    await assert.rejects(
      () => client.closeSession(started.id, { summary: "must not replace summary" }),
      (error: unknown) =>
        error instanceof Error && "status" in error && error.status === 409 && "code" in error && error.code === "session_closed",
    );
    await assert.rejects(
      () => client.checkpointSession(started.id, { note: "too late", summary: "must not mutate" }),
      (error: unknown) =>
        error instanceof Error && "status" in error && error.status === 409 && "code" in error && error.code === "session_closed",
    );
    const afterRejectedWrites = getSession(ws.config, started.id).meta;
    assert.equal(afterRejectedWrites.event_count, closedEventCount);
    assert.equal(afterRejectedWrites.summary, "SDK done");
    await assert.rejects(
      () => client.record({ session_id: started.id, content: "too late" }),
      (error: unknown) => error instanceof Error && "status" in error && error.status === 409,
    );
  });
});

test("HTTP structured records persist complete role-specific payloads", async () => {
  await withServer({}, async ({ client, ws }) => {
    const started = await client.startSession({ title: "Structured HTTP recording" });
    const payload = {
      path: "src/example.ts",
      before: "export const value = 1;\n",
      after: "export const value = 2;\n",
      diff: "-export const value = 1;\n+export const value = 2;\n",
      source: "generic-host",
    };
    const recorded = await client.record({
      session_id: started.id,
      type: "file.edit",
      payload,
    });
    assert.equal(recorded.duplicate, false);
    assert.ok(recorded.ts_utc && new Date(recorded.ts_utc).toISOString() === recorded.ts_utc);
    const event = getSession(ws.config, started.id).lastEvent("file.edit");
    assert.deepEqual(event?.payload, payload);
  });
});

test("HTTP hybrid memory and consolidation remain ledger-authoritative and read-only", async () => {
  await withServer({}, async ({ client, ws }) => {
    const started = await client.startSession({ title: "Hybrid HTTP memory" });
    await client.record({
      session_id: started.id,
      type: "decision",
      content: "Use the verified ledger as the hybrid memory source of truth.",
    });
    const metaBefore = fs.readFileSync(sessionFile(ws.config, started.id, "meta.json"), "utf8");
    const pagesFile = sessionFile(ws.config, started.id, "pages.jsonl");

    const memory = await client.memory("verified ledger", {
      budget: 768,
      limit: 4,
      session_id: started.id,
    });
    assert.equal(memory.source_of_truth, "ledger");
    assert.equal(memory.retrieval.bm25, true);
    assert.equal(memory.retrieval.graph, true);
    assert.equal(memory.retrieval.cosine, false);
    assert.deepEqual(Object.keys(memory.sections).sort(), [
      "archival",
      "episodic",
      "evidence",
      "graph",
      "recent_transcript",
      "working",
    ]);
    assert.match(memory.markdown, /verified ledger/);
    assert.ok(memory.event_ids.length > 0);
    assert.equal(fs.existsSync(pagesFile), false, "hybrid memory materialized pages");

    const consolidated = await client.consolidateMemory({
      query: "verified ledger",
      limit: 10,
      session_id: started.id,
    });
    assert.equal(consolidated.source_of_truth, "ledger");
    assert.equal(consolidated.writes_ledger, false);
    assert.equal(consolidated.rebuildable, true);
    assert.equal(consolidated.pages_scanned, 0, "consolidation materialized missing pages");
    assert.deepEqual(consolidated.event_ids, []);
    assert.equal(fs.existsSync(pagesFile), false, "read routes materialized pages");
    assert.equal(fs.readFileSync(sessionFile(ws.config, started.id, "meta.json"), "utf8"), metaBefore);
  });
});

test("HTTP read endpoints do not repair a torn ledger", async () => {
  await withServer({}, async ({ client, ws }) => {
    const ledger = startSession(ws.config, { title: "Read-only torn ledger" });
    ledger.append("note", { text: "valid-before-torn-tail" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    fs.appendFileSync(eventsFile, '{"schema":1,"event_id":"torn"', "utf8");
    const before = fs.readFileSync(eventsFile, "utf8");

    await client.sessions();
    await assert.rejects(() => client.status());
    assert.equal(fs.readFileSync(eventsFile, "utf8"), before);
  });
});

test("HTTP startup recovers interrupted sessions before listening", async () => {
  const ws = makeWorkspace("fons-mnemosyne-server-recover-");
  const ledger = startSession(ws.config, { title: "Interrupted before HTTP startup" });
  ledger.append("user.message", { text: "http-startup-recovery-canary" });
  const markdown = sessionFile(ws.config, ledger.meta.id, "session.md");
  const recovery = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
  fs.rmSync(markdown, { force: true });
  fs.rmSync(recovery, { force: true });
  const server = await startHttpServer(ws.config, { token: TOKEN, port: 0 });
  try {
    assert.match(fs.readFileSync(markdown, "utf8"), /http-startup-recovery-canary/);
    assert.match(fs.readFileSync(recovery, "utf8"), /http-startup-recovery-canary/);
  } finally {
    await server.close();
    ws.cleanup();
  }
});

test("HTTP startup fails closed on a torn ledger", async () => {
  const ws = makeWorkspace("fons-mnemosyne-server-recover-torn-");
  try {
    const ledger = startSession(ws.config, { title: "Torn before HTTP startup" });
    ledger.append("note", { text: "valid-before-torn-startup" });
    fs.appendFileSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl"), '{"schema":1,"event_id":"torn"', "utf8");
    await assert.rejects(
      () => startHttpServer(ws.config, { token: TOKEN, port: 0 }),
      /cannot be recovered|failed read-only verification/,
    );
  } finally {
    ws.cleanup();
  }
});

test("HTTP disabled recording is not reported as deduplication", async () => {
  const ws = makeWorkspace("fons-mnemosyne-server-disabled-");
  const ledger = startSession(ws.config, { title: "Disabled recording" });
  const ingested = ingestDocuments(ws.config, [
    { name: "disabled-delete.md", content: "must remain active", space: "disabled" },
  ], { sessionId: ledger.meta.id });
  const document = ingested.results[0].document;
  const beforeDisabledWrites = getSession(ws.config, ledger.meta.id).meta.event_count;
  const server = await startHttpServer(
    { ...ws.config, disabled: true },
    { token: TOKEN, port: 0 },
  );
  const client = new FonsMnemosyneClient({
    baseUrl: `http://127.0.0.1:${server.port}`,
    token: TOKEN,
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/v1/records`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: ledger.meta.id,
        content: "must not be recorded",
        dedupe_key: "disabled-record",
      }),
    });
    assert.equal(response.status, 503);
    const body = await response.json() as { code: string; duplicate?: boolean };
    assert.equal(body.code, "recording_disabled");
    assert.equal(body.duplicate, undefined);
    assert.equal(getSession(ws.config, ledger.meta.id).meta.event_count, beforeDisabledWrites);

    const isDisabled = (error: unknown) =>
      error instanceof Error && "status" in error && error.status === 503 &&
      "code" in error && error.code === "recording_disabled";
    await assert.rejects(
      () => client.startSession({ title: "must not start" }),
      isDisabled,
    );
    await assert.rejects(
      () => client.ingest({ name: "must-not-ingest.md", content: "disabled", space: "disabled" }),
      isDisabled,
    );
    await assert.rejects(
      () => client.deleteDocument(document.doc_id, { space: "disabled" }),
      isDisabled,
    );
    await assert.rejects(
      () => client.recover({ sessionId: ledger.meta.id, force: true }),
      isDisabled,
    );
    assert.deepEqual((await client.sessions()).map((session) => session.id), [ledger.meta.id]);
    const disabledMemory = await client.memory("must remain active", { session_id: ledger.meta.id });
    assert.equal(disabledMemory.source_of_truth, "ledger");
    const disabledConsolidation = await client.consolidateMemory({ session_id: ledger.meta.id });
    assert.equal(disabledConsolidation.writes_ledger, false);
    const documents = await client.documents({ space: "disabled" });
    assert.equal(documents.documents.length, 1);
    assert.equal(documents.documents[0].status, "active");
  } finally {
    await server.close();
    ws.cleanup();
  }
});

test("HTTP read routes do not materialize pages or document indexes", async () => {
  const ws = makeWorkspace("fons-mnemosyne-server-readonly-derived-");
  const ledger = startSession(ws.config, { title: "Read-only derived state" });
  ledger.append("user.message", { text: "readonly-route-canary" });
  ingestDocuments(ws.config, [
    { name: "readonly-route.md", content: "readonly-route-canary document", space: "readonly" },
  ], { sessionId: ledger.meta.id });
  const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
  const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
  const documentIndex = path.join(ws.config.paths.index, "documents.json");
  fs.rmSync(pagesFile, { force: true });
  fs.rmSync(documentIndex, { force: true });
  const metaBefore = fs.readFileSync(metaFile, "utf8");
  const server = await startHttpServer(
    { ...ws.config, disabled: true },
    { token: TOKEN, port: 0 },
  );
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const login = await fetch(`${base}/ui?token=${encodeURIComponent(TOKEN)}`, { redirect: "manual" });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    const requests = [
      fetch(`${base}/v1/profile`, { headers: auth() }),
      fetch(`${base}/v1/graph`, { headers: auth() }),
      fetch(`${base}/v1/search`, {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify({ query: "readonly-route-canary", scope: "all" }),
      }),
      fetch(`${base}/v1/context`, {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify({ query: "readonly-route-canary" }),
      }),
      fetch(`${base}/v1/memory`, {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify({ query: "readonly-route-canary" }),
      }),
      fetch(`${base}/v1/memory/consolidate`, {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify({ query: "readonly-route-canary" }),
      }),
      fetch(`${base}/ui?q=readonly-route-canary`, { headers: { cookie } }),
    ];
    for (const response of await Promise.all(requests)) assert.equal(response.status, 200);
    assert.equal(fs.existsSync(pagesFile), false);
    assert.equal(fs.existsSync(documentIndex), false);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
  } finally {
    await server.close();
    ws.cleanup();
  }
});

test("HTTP normalizes date-only ranges and rejects reversed ranges consistently", async () => {
  await withServer({}, async ({ base, client }) => {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    for (const path of ["/v1/search", "/v1/context", "/v1/evidence", "/v1/memory", "/v1/memory/consolidate"]) {
      const valid = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify({ query: "ledger", from: day, to: day }),
      });
      assert.equal(valid.status, 200, path);

      const reversed = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { ...auth(), "Content-Type": "application/json" },
        body: JSON.stringify({ query: "ledger", from: "2026-11-29", to: "2026-11-28" }),
      });
      assert.equal(reversed.status, 400, path);
      assert.equal((await reversed.json()).code, "invalid_time_range");
    }
    assert.equal((await client.search("ledger", { from: day, to: day })).scope, "memory");
  });
});

test("HTTP shutdown allows an active request to finish", async () => {
  const ws = makeWorkspace("fons-mnemosyne-server-shutdown-");
  const server = await startHttpServer(ws.config, { token: TOKEN, port: 0 });
  let closing: Promise<void> | undefined;
  try {
    const received = new Promise<void>((resolve) => server.server.once("request", () => resolve()));
    const response = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port: server.port,
        path: "/v1/search",
        method: "POST",
        headers: {
          ...auth(),
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength('{"query":"graceful shutdown"}'),
        },
      }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      request.on("error", reject);
      request.flushHeaders();
      request.write('{"query":"');
      void received.then(() => {
        closing = server.close();
        request.end('graceful shutdown"}');
      }).catch(reject);
    });
    const completed = await response;
    assert.equal(completed.status, 200, completed.body);
    assert.ok(closing);
    await closing;
  } catch (error) {
    if (!closing) await server.close().catch(() => {});
    throw error;
  } finally {
    ws.cleanup();
  }
});

test("server requires bearer auth and reports health", async () => {
  await withServer({}, async ({ base, client }) => {
    const unauthorized = await fetch(`${base}/health`);
    assert.equal(unauthorized.status, 401);
    const wrong = await fetch(`${base}/health`, { headers: auth("wrong-token-0123456789") });
    assert.equal(wrong.status, 401);

    const health = await client.health();
    assert.equal(health.ok, true);
    assert.equal(health.service, "fons-mnemosyne-local");

    const status = await client.status();
    assert.ok(status.documents);
    assert.ok(status.workspace);

    await assert.rejects(
      () => new FonsMnemosyneClient({ baseUrl: base, token: "bad-token-000000000" }).health(),
      /401: Unauthorized/,
    );
  });
});

test("ingest, list, show, search, and delete documents over HTTP", async () => {
  await withServer({}, async ({ client, ws }) => {
    const ledger = startSession(ws.config, { title: "API session" });
    ledger.append("user.message", { text: "Alpha payload notes for the API test." });

    const ingested = await client.ingest({
      name: "API manual",
      content: "The alpha payload is stored as a content-addressed blob.",
      space: "manuals",
    });
    assert.equal(ingested.created_session, false);
    assert.equal(ingested.session_id, ledger.meta.id);
    const doc = ingested.results[0].document;
    assert.equal(doc.version, 1);

    const list = await client.documents({ space: "manuals" });
    assert.equal(list.documents.length, 1);
    assert.equal((list.stats as Record<string, unknown>).documents, 1);

    const shown = await client.document(doc.doc_id, { includeContent: true });
    assert.match(shown.content ?? "", /content-addressed blob/);

    const search = await client.search("alpha payload", { scope: "documents" });
    assert.equal(search.scope, "documents");
    assert.ok(search.documents && search.documents.length >= 1);
    assert.equal(search.documents[0].doc_id, doc.doc_id);

    const all = await client.search("alpha payload", { scope: "all" });
    assert.ok(all.memory && all.memory.length >= 1);
    assert.ok(all.documents && all.documents.length >= 1);

    const removed = await client.deleteDocument(doc.doc_id);
    assert.equal(removed.document.status, "deleted");
    const after = await client.search("alpha payload", { scope: "documents" });
    assert.equal(after.documents?.length, 0);
  });
});

test("server rejects malformed requests with precise status codes", async () => {
  await withServer({ bodyLimitBytes: 512 }, async ({ base, client, ws }) => {
    const notFound = await fetch(`${base}/nope`, { headers: auth() });
    assert.equal(notFound.status, 404);

    const noQuery = await fetch(`${base}/v1/search`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(noQuery.status, 400);

    const wrongType = await fetch(`${base}/v1/records`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "text/plain" },
      body: "hello",
    });
    assert.equal(wrongType.status, 415);

    const invalidJson = await fetch(`${base}/v1/records`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: "{not json",
    });
    assert.equal(invalidJson.status, 400);

    const reserved = await fetch(`${base}/v1/records`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ type: "document.ingest", content: "forged" }),
    });
    assert.equal(reserved.status, 400);
    assert.match(await reserved.text(), /managed by \/v1\/ingest/);

    const lifecycle = await fetch(`${base}/v1/records`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ type: "session.end", content: "forged" }),
    });
    assert.equal(lifecycle.status, 400);
    assert.match(await lifecycle.text(), /session lifecycle/);

    const jsonPrefix = await fetch(`${base}/v1/search`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/jsonx" },
      body: JSON.stringify({ query: "x" }),
    });
    assert.equal(jsonPrefix.status, 415);

    const structuredJson = await fetch(`${base}/v1/search`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/vnd.api+json" },
      body: JSON.stringify({ query: "x" }),
    });
    assert.equal(structuredJson.status, 200);

    const badEncoding = await fetch(`${base}/v1/documents/%E0%A4%A`, { headers: auth() });
    assert.equal(badEncoding.status, 400);

    const failedIngest = await fetch(`${base}/v1/ingest`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "   ", content: "x" }),
    });
    assert.equal(failedIngest.status, 400);
    const afterFailure = await client.status();
    const sessionsInfo = afterFailure.sessions as Record<string, unknown>;
    assert.equal(sessionsInfo.open, 0);

    const partialBatch = await fetch(`${base}/v1/ingest`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({
        documents: [
          { name: "valid first", content: "should not commit", space: "ok" },
          { name: "invalid second", content: "x", space: "bad/space" },
        ],
      }),
    });
    assert.equal(partialBatch.status, 400);
    assert.equal((await client.documents()).documents.length, 0);

    const oversized = await fetch(`${base}/v1/ingest`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ name: "big", content: "x".repeat(2048) }),
    });
    assert.equal(oversized.status, 413);

    await assert.rejects(
      () => client.document("not-a-document-id"),
      /400: Invalid document id/,
    );
  });
});

test("server maps missing documents and invalid spaces to 400/404", async () => {
  await withServer({}, async ({ client }) => {
    const missing = `doc_${"0".repeat(20)}`;
    await assert.rejects(() => client.document(missing), /404: Document not found/);
    await assert.rejects(
      () => client.search("x", { scope: "documents", space: "bad/space" }),
      /400: Invalid space/,
    );
    await assert.rejects(
      () => client.ingest({ name: "bad", content: "x", space: "bad/space" }),
      /400: Invalid space/,
    );
  });
});

test("token-gated dashboard escapes HTML and refuses cross-origin framing", async () => {
  await withServer({}, async ({ base, client }) => {
    await client.ingest({
      name: "<script>alert('xss')</script>",
      content: "Dashboard entry with <b>markup</b>.",
      space: "ui",
    });

    const denied = await fetch(`${base}/ui`);
    assert.equal(denied.status, 401);

    const login = await fetch(`${base}/ui?token=${encodeURIComponent(TOKEN)}`, {
      method: "GET",
      redirect: "manual",
    });
    assert.equal(login.status, 303);
    assert.match(login.headers.get("set-cookie") ?? "", /fons_mnemosyne_ui=/);
    assert.match(login.headers.get("set-cookie") ?? "", /HttpOnly/);
    assert.match(login.headers.get("set-cookie") ?? "", /SameSite=Strict/);

    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
    const dashboard = await fetch(`${base}/ui?q=markup`, { headers: { cookie } });
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const html = await dashboard.text();
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script>alert/);
  });
});

test("server refuses weak tokens and non-loopback hosts by default", async () => {
  const ws = makeWorkspace("fons-mnemosyne-server-guard-");
  try {
    await assert.rejects(
      () => startHttpServer(ws.config, { token: "short", port: 0 }),
      /at least 16 characters/,
    );
    await assert.rejects(
      () => startHttpServer(ws.config, { token: TOKEN, host: "0.0.0.0", port: 0 }),
      /loopback-only/,
    );
  } finally {
    ws.cleanup();
  }
});

test("HTTP adaptation is idle by default and requires explicit confirmation", async () => {
  await withServer({}, async ({ base, client, ws }) => {
    assert.equal((await client.adaptationStatus()).status, "idle");
    assert.deepEqual((await client.adaptation()).candidates, []);
    assert.equal(fs.existsSync(path.join(ws.config.paths.state, "adaptation.json")), false);

    const started = await client.startSession({ title: "Adaptation API" });
    const source = await client.record({
      session_id: started.id,
      type: "user.message",
      content: "Please keep replies concise.",
    });
    assert.ok(source.event_id);
    const candidate = await client.proposeAdaptation({
      kind: " response_style " as "response_style",
      value: "  Keep   replies\n concise.  ",
      reason: "  The user   requested\n shorter replies.  ",
      source_event_id: ` ${source.event_id} `,
      source_session_id: ` ${started.id} `,
    });
    assert.equal(candidate.status, "pending");
    assert.equal(candidate.value, "Keep replies concise.");
    assert.equal(candidate.reason, "The user requested shorter replies.");
    assert.equal(candidate.source_event_id, source.event_id);
    assert.equal(candidate.source_session_id, started.id);
    assert.equal((await client.adaptationStatus()).status, "pending");

    const oversized = await fetch(`${base}/v1/adaptation/candidates`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "response_style",
        value: "x".repeat(201),
        reason: "The normalized value is too long.",
        source_event_id: source.event_id,
      }),
    });
    assert.equal(oversized.status, 400);

    const duplicateSource = await fetch(`${base}/v1/adaptation/candidates`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "response_style",
        value: "Use a different style.",
        reason: "The same problem must not create another candidate.",
        source_event_id: source.event_id,
      }),
    });
    assert.equal(duplicateSource.status, 409);

    const nullValue = await fetch(`${base}/v1/adaptation/candidates/${encodeURIComponent(candidate.id)}/confirm`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true, value: null }),
    });
    assert.equal(nullValue.status, 400);
    assert.equal((await client.adaptation()).candidates[0].status, "pending");

    const rejected = await fetch(`${base}/v1/adaptation/candidates/${encodeURIComponent(candidate.id)}/confirm`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: false }),
    });
    assert.equal(rejected.status, 400);
    assert.equal((await client.adaptation()).candidates[0].status, "pending");

    const confirmed = await client.confirmAdaptation(candidate.id, { confirm: true });
    assert.equal(confirmed.preference.value, "Keep replies concise.");
    assert.equal((await client.adaptationStatus()).status, "active");
    await assert.rejects(() => client.dismissAdaptation("adp_missing"), /404: Adaptation candidate not found/);

    const correction = await client.record({
      session_id: started.id,
      type: "user.message",
      content: "Include the key tradeoffs too.",
    });
    assert.ok(correction.event_id);
    const updated = await client.updateAdaptation(confirmed.preference.id, {
      value: "  Be   concise\nand include key tradeoffs.  ",
      source_event_id: correction.event_id,
    });
    assert.equal(updated.value, "Be concise and include key tradeoffs.");
    assert.equal(updated.source_event_id, correction.event_id);
    assert.deepEqual(await client.deleteAdaptation(updated.id), { id: updated.id, deleted: true });
    assert.equal((await client.adaptationStatus()).status, "idle");
  });
});

test("HTTP directed memory routes create, search, revise, and archive", async () => {
  await withServer({}, async ({ client, base }) => {
    const started = await client.startSession({ title: "HTTP directed memory" });
    const created = await client.rememberMemory({
      category: "preference",
      title: "Reply tone",
      text: "Keep replies concise and technical.",
      tags: ["style"],
      session_id: started.id,
    });
    assert.equal(created.unchanged, false);
    assert.equal(created.memory.status, "active");
    assert.equal(created.memory.category, "preference");
    const memoryId = created.memory.memory_id;

    const duplicate = await client.rememberMemory({
      title: "Reply tone",
      text: "Keep replies concise and technical.",
      category: "preference",
      tags: ["style"],
      session_id: started.id,
    });
    assert.equal(duplicate.unchanged, true);
    assert.equal(duplicate.memory.memory_id, memoryId);

    const listed = await client.memories();
    assert.equal(listed.memories.length, 1);
    assert.equal(listed.stats.active, 1);
    const found = await client.searchMemories("concise");
    assert.equal(found.query, "concise");
    assert.equal(found.hits[0]?.memory.memory_id, memoryId);
    assert.equal((await client.memoryRecord(memoryId)).memory.title, "Reply tone");

    const updated = await client.updateMemoryRecord(memoryId, {
      text: "Keep replies concise, technical, and evidence-backed.",
      session_id: started.id,
    });
    assert.equal(updated.memory.version, 2);
    assert.equal(updated.memory.rev, 2);

    const invalidAction = await fetch(`${base}/v1/memories`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ action: "explode" }),
    });
    assert.equal(invalidAction.status, 400);
    const invalidCategory = await fetch(`${base}/v1/memories`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", title: "x", text: "y", category: "bogus" }),
    });
    assert.equal(invalidCategory.status, 400);
    const oversizedTitle = await fetch(`${base}/v1/memories`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ action: "update", memory_id: memoryId, title: "x".repeat(201) }),
    });
    assert.equal(oversizedTitle.status, 400);

    const archived = await client.archiveMemoryRecord(memoryId, {
      reason: "Superseded by review",
      session_id: started.id,
    });
    assert.equal(archived.memory.status, "archived");
    assert.equal((await client.memories()).memories.length, 0);
    assert.equal((await client.memories({ status: "all" })).memories.length, 1);

    const frozenUpdate = await fetch(`${base}/v1/memories`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/json" },
      body: JSON.stringify({ action: "update", memory_id: memoryId, text: "edit archived" }),
    });
    assert.equal(frozenUpdate.status, 409);

    await assert.rejects(() => client.memoryRecord("mem_missing"), /404: Memory not found: mem_missing/);
    await assert.rejects(() => client.rememberMemory({ title: "", text: "y" }), /400/);
  });
});