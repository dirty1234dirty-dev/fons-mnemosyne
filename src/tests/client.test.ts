import test from "node:test";
import assert from "node:assert/strict";
import { FonsMnemosyneApiError, FonsMnemosyneClient } from "../client.js";

const TOKEN = "client-test-token-0123456789";

test("SDK preserves API status, code, and response body", async () => {
  const body = { error: "invalid query", code: "invalid_request", field: "query" };
  const client = new FonsMnemosyneClient({
    baseUrl: "http://memory.test/",
    token: TOKEN,
    fetchImpl: async () =>
      new Response(JSON.stringify(body), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
  });

  await assert.rejects(
    () => client.search("bad"),
    (error: unknown) => {
      assert.ok(error instanceof FonsMnemosyneApiError);
      assert.equal(error.status, 400);
      assert.equal(error.code, "invalid_request");
      assert.deepEqual(error.body, body);
      assert.match(error.message, /400: invalid query/);
      return true;
    },
  );
});

test("SDK forwards per-request AbortSignal and propagates cancellation", async () => {
  const controller = new AbortController();
  let observedSignal: AbortSignal | null | undefined;
  const client = new FonsMnemosyneClient({
    baseUrl: "http://memory.test",
    token: TOKEN,
    fetchImpl: async (_input, init) => {
      observedSignal = init?.signal;
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("The operation was aborted", "AbortError")),
          { once: true },
        );
      });
    },
  });

  const pending = client.status({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: unknown) => error instanceof Error && error.name === "AbortError");
  assert.equal(observedSignal, controller.signal);
});

test("SDK forwards structured record payloads without rewriting them", async () => {
  let requestBody: unknown;
  const client = new FonsMnemosyneClient({
    baseUrl: "http://memory.test",
    token: TOKEN,
    fetchImpl: async (_input, init) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ event_id: null, duplicate: true }), { status: 200 });
    },
  });
  const payload = { path: "src/example.ts", after: "export const value = 2;\n" };
  await client.record({ type: "file.edit", payload, dedupe_key: "structured-record" });
  assert.deepEqual(requestBody, { type: "file.edit", payload, dedupe_key: "structured-record" });
});

test("SDK forwards hybrid memory and consolidation options without transport fields", async () => {
  const requests: Array<{ url: string; body: unknown; signal: AbortSignal | null | undefined }> = [];
  const client = new FonsMnemosyneClient({
    baseUrl: "http://memory.test",
    token: TOKEN,
    fetchImpl: async (input, init) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body)),
        signal: init?.signal,
      });
      return new Response(JSON.stringify({ schema: 1, source_of_truth: "ledger" }), { status: 200 });
    },
  });
  const controller = new AbortController();

  await client.memory("ledger", {
    budget: 512,
    limit: 4,
    session_id: "ses_client_memory",
    from: "2026-11-01",
    to: "2026-11-29",
    signal: controller.signal,
  });
  await client.consolidateMemory({
    query: "ledger decisions",
    limit: 12,
    session_id: "ses_client_memory",
    signal: controller.signal,
  });

  assert.deepEqual(requests, [
    {
      url: "http://memory.test/v1/memory",
      body: {
        query: "ledger",
        budget: 512,
        limit: 4,
        session_id: "ses_client_memory",
        from: "2026-11-01",
        to: "2026-11-29",
      },
      signal: controller.signal,
    },
    {
      url: "http://memory.test/v1/memory/consolidate",
      body: {
        query: "ledger decisions",
        limit: 12,
        session_id: "ses_client_memory",
      },
      signal: controller.signal,
    },
  ]);
});

test("SDK strips transport-only options from JSON request bodies", async () => {
  let requestBody: unknown;
  const client = new FonsMnemosyneClient({
    baseUrl: "http://memory.test",
    token: TOKEN,
    fetchImpl: async (_input, init) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ scope: "memory", memory: [] }), { status: 200 });
    },
  });

  await client.search("ledger", { limit: 3, signal: new AbortController().signal });
  assert.deepEqual(requestBody, { query: "ledger", limit: 3 });
});
