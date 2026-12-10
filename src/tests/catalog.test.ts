import test from "node:test";
import assert from "node:assert/strict";
import { buildCatalog, catalogBucket, listSegmentCompactions } from "../core/catalog.js";
import { ensurePagesForSession } from "../core/pages.js";
import { startSession } from "../core/sessions.js";
import { startHttpServer } from "../server.js";
import { FonsMnemosyneClient } from "../client.js";
import { makeWorkspace } from "./helpers.js";

const TOKEN = "catalog-test-token-0123456789";

function seed(ws: ReturnType<typeof makeWorkspace>) {
  const ledger = startSession(ws.config, { title: "Catalog workspace" });
  ledger.append("user.message", {
    text: "Please refactor the TypeScript catalog module and add a unit test for the new API function in src/core/catalog.ts.",
  });
  ledger.append("assistant.message", {
    text: "Decision: keep catalog bucketing deterministic and local; files: src/core/catalog.ts.",
  });
  ledger.append("file.edit", {
    path: "src/core/catalog.ts",
    diff: "+ export function buildCatalog() {}\n",
  });
  ledger.append("user.message", {
    text: "新增商品：無線耳機 X200，售價 2990 元，請更新商品規格、庫存與商品目錄。",
  });
  ledger.append("assistant.message", {
    text: "Decision: store the product spec in the product catalog and keep the price in TWD.",
  });
  const pages = ensurePagesForSession(ws.config, ledger.meta, { force: true, maxPageTokens: 1 });
  return { ledger, pages };
}

test("catalog classifies pages by work type and time bucket", () => {
  const ws = makeWorkspace("fons-mnemosyne-catalog-");
  try {
    const { pages } = seed(ws);
    assert.equal(pages.length, 2);
    const types = pages.map((page) => page.work_type);
    assert.ok(types.includes("coding"), JSON.stringify(types));
    assert.ok(types.includes("product"), JSON.stringify(types));

    const all = buildCatalog(ws.config, { granularity: "day", limit: 50 });
    assert.equal(all.schema, 1);
    assert.equal(all.source_of_truth, "ledger");
    assert.equal(all.total_pages, 2);
    assert.equal(all.returned_pages, 2);
    assert.equal(all.truncated, false);
    assert.equal(all.buckets.length, 1);
    assert.equal(all.buckets[0].key, catalogBucket(pages[0].start_ts, "day").key);
    assert.equal(all.buckets[0].pages, 2);
    assert.ok(all.work_types.some((summary) => summary.work_type === "coding" && summary.pages === 1));
    assert.ok(all.work_types.some((summary) => summary.work_type === "product" && summary.pages === 1));
    assert.ok(all.buckets[0].entries.every((entry) => entry.event_ids.length > 0));
    assert.ok(all.buckets[0].entries.some((entry) => entry.files.includes("src/core/catalog.ts")));

    const coding = buildCatalog(ws.config, { workType: "code", granularity: "day" });
    assert.equal(coding.total_pages, 1);
    assert.equal(coding.work_types[0].work_type, "coding");
    assert.equal(coding.buckets[0].entries[0].work_type, "coding");

    const product = buildCatalog(ws.config, { workType: "product", query: "耳機" });
    assert.equal(product.total_pages, 1);
    assert.match(product.buckets[0].entries[0].title + product.buckets[0].entries[0].summary, /耳機|商品/);

    const emptyRange = buildCatalog(ws.config, { from: "2000-01-01", to: "2000-01-02" });
    assert.equal(emptyRange.total_pages, 0);
    assert.deepEqual(emptyRange.buckets, []);

    const limited = buildCatalog(ws.config, { limit: 1 });
    assert.equal(limited.returned_pages, 1);
    assert.equal(limited.truncated, true);
    assert.equal(limited.buckets[0].pages, 2);

    assert.deepEqual(listSegmentCompactions(ws.config), []);
  } finally {
    ws.cleanup();
  }
});

test("catalog validates granularity and work-type inputs", () => {
  const ws = makeWorkspace("fons-mnemosyne-catalog-validation-");
  try {
    seed(ws);
    assert.throws(
      () => buildCatalog(ws.config, { granularity: "year" as "day" }),
      /granularity must be one of/,
    );
    assert.throws(() => buildCatalog(ws.config, { workType: "nonsense" }), /Unknown work type/);
  } finally {
    ws.cleanup();
  }
});

test("HTTP catalog is exposed through the SDK with work-type and time filters", async () => {
  const ws = makeWorkspace("fons-mnemosyne-catalog-http-");
  const server = await startHttpServer(ws.config, { token: TOKEN, port: 0 });
  const client = new FonsMnemosyneClient({ baseUrl: `http://127.0.0.1:${server.port}`, token: TOKEN });
  try {
    seed(ws);
    const catalog = await client.catalog({ granularity: "day", work_type: "coding" });
    assert.equal(catalog.source_of_truth, "ledger");
    assert.equal(catalog.total_pages, 1);
    assert.equal(catalog.filters.work_types?.[0], "coding");
    assert.deepEqual(catalog.segment_compactions, []);

    const invalid = await client.catalog({ work_type: "nonsense" }).then(
      () => null,
      (error: unknown) => error,
    );
    assert.ok(invalid && typeof invalid === "object" && "status" in invalid);
    assert.equal((invalid as { status: number }).status, 400);
  } finally {
    await server.close();
    ws.cleanup();
  }
});
