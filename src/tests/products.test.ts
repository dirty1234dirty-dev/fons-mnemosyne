import test from "node:test";
import assert from "node:assert/strict";
import {
  archiveProduct,
  detectProductChanges,
  detectProductChangesInText,
  getProduct,
  latestProducts,
  productIdFor,
  productsStats,
  resetProductCaches,
  searchProducts,
  upsertProduct,
} from "../core/products.js";
import { assertValidEventType } from "../core/ledger.js";
import { getSession, startSession } from "../core/sessions.js";
import { applyForget, restoreForget } from "../core/tombstones.js";
import { makeWorkspace } from "./helpers.js";

test("product upsert merges fields, versions revisions, and archives", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-");
  try {
    const first = upsertProduct(ws.config, {
      sku: "X100",
      name: "無線耳機 X100",
      category: "Audio",
      summary: "旗艦降噪耳機",
      details: "支援主動降噪與空間音訊。",
      specs: { 顏色: "黑", 重量: "250g" },
      aliases: ["X100"],
      tags: ["audio", "wireless"],
      price: { amount: 2990, currency: "TWD" },
    });
    assert.equal(first.unchanged, false);
    assert.equal(first.created_session, true);
    assert.equal(first.product.product_id, productIdFor("catalog", "X100"));
    assert.equal(first.product.version, 1);
    assert.equal(first.product.rev, 1);
    assert.equal(getSession(ws.config, first.session_id).meta.status, "closed");

    const second = upsertProduct(ws.config, {
      sku: "X100",
      price: { amount: 2590, currency: "TWD" },
    });
    assert.equal(second.unchanged, false);
    assert.equal(second.product.version, 2);
    assert.equal(second.product.rev, 2);
    assert.equal(second.product.name, "無線耳機 X100");
    assert.equal(second.product.specs.顏色, "黑");
    assert.deepEqual(second.product.price, { amount: 2590, currency: "TWD" });

    const unchanged = upsertProduct(ws.config, {
      sku: "X100",
      price: { amount: 2590, currency: "TWD" },
    });
    assert.equal(unchanged.unchanged, true);

    const cleared = upsertProduct(ws.config, {
      sku: "X100",
      summary: null,
      specs: { 重量: null, 顏色: "白" },
    });
    assert.equal(cleared.product.summary, undefined);
    assert.equal(cleared.product.specs.重量, undefined);
    assert.equal(cleared.product.specs.顏色, "白");

    assert.equal(getProduct(ws.config, "X100").name, "無線耳機 X100");
    assert.equal(getProduct(ws.config, first.product.product_id).sku, "X100");
    assert.equal(latestProducts(ws.config).length, 1);
    assert.equal(productsStats(ws.config).products, 1);

    const archived = archiveProduct(ws.config, "X100", { reason: "停產" });
    assert.equal(archived.product.status, "archived");
    assert.equal(archived.product.rev, 4);
    assert.equal(archived.product.archived_reason, "停產");
    assert.equal(latestProducts(ws.config).length, 0);
    assert.equal(latestProducts(ws.config, { includeArchived: true }).length, 1);
    assert.equal(productsStats(ws.config).archived, 1);
    assert.equal(archiveProduct(ws.config, "X100").unchanged, true);
  } finally {
    ws.cleanup();
  }
});

test("product spaces isolate ids and search matches sku and specs", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-search-");
  try {
    upsertProduct(ws.config, {
      sku: "X100",
      name: "無線耳機 X100",
      space: "brand-a",
      specs: { 顏色: "紅色", 保固: "兩年" },
      price: { amount: 2990, currency: "TWD" },
    });
    upsertProduct(ws.config, {
      sku: "Y200",
      name: "有線耳機 Y200",
      space: "brand-b",
      specs: { 顏色: "藍色" },
    });
    assert.notEqual(productIdFor("brand-a", "X100"), productIdFor("brand-b", "X100"));
    assert.equal(latestProducts(ws.config, { space: "brand-a" }).length, 1);
    const bySku = searchProducts(ws.config, "X100");
    assert.equal(bySku[0]?.sku, "X100");
    assert.equal(bySku[0]?.matched_fields.includes("sku"), true);
    const bySpec = searchProducts(ws.config, "紅色");
    assert.equal(bySpec[0]?.sku, "X100");
    assert.equal(bySpec[0]?.matched_fields.some((field) => field.startsWith("spec:")), true);
    assert.equal(searchProducts(ws.config, "紅色", { space: "brand-b" }).length, 0);
    assert.throws(() => getProduct(ws.config, "Y200", { space: "brand-a" }), /not found/);
  } finally {
    ws.cleanup();
  }
});

test("natural-language detection finds Chinese price and spec changes", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-detect-zh-");
  try {
    upsertProduct(ws.config, {
      sku: "X100",
      name: "無線耳機 X100",
      aliases: ["X100"],
      specs: { 顏色: "黑" },
      price: { amount: 2990, currency: "TWD" },
    });
    const detection = detectProductChanges(
      ws.config,
      "X100 的顏色改為紅色，售價 NT$1,299",
      { space: "catalog" },
    );
    assert.equal(detection.classification, "product_change");
    assert.equal(detection.should_store, true);
    assert.ok(detection.confidence >= 0.8);
    const spec = detection.candidates.find((candidate) => candidate.kind === "spec");
    assert.equal(spec?.patch.specs?.顏色, "紅色");
    assert.equal(spec?.patch.sku, "X100");
    const price = detection.candidates.find((candidate) => candidate.kind === "price");
    assert.deepEqual(price?.patch.price, { amount: 1299, currency: "TWD" });
    assert.equal(price?.requires_confirmation, false);
  } finally {
    ws.cleanup();
  }
});

test("natural-language detection rejects orders and unattributed prices", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-detect-negative-");
  try {
    const order = detectProductChangesInText("客戶問訂單什麼時候到，退款要幾天", []);
    assert.equal(order.classification, "not_product_change");
    assert.equal(order.should_store, false);

    const priceOnly = detectProductChangesInText("價格改成 500 元", []);
    assert.equal(priceOnly.classification, "ambiguous");
    assert.equal(priceOnly.should_store, false);
    assert.equal(priceOnly.candidates[0]?.requires_confirmation, true);
    assert.match(priceOnly.candidates[0]?.reasons.join(" "), /no product could be identified/);
  } finally {
    ws.cleanup();
  }
});

test("natural-language detection extracts new products and archive intent", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-detect-new-");
  try {
    const created = detectProductChangesInText("新增商品：無線耳機 X200，售價 2990 元", []);
    assert.equal(created.classification, "product_change");
    const candidate = created.candidates.find((item) => item.kind === "new_product");
    assert.equal(candidate?.patch.name, "無線耳機 X200");
    assert.equal(candidate?.patch.sku, "X200");
    assert.equal(candidate?.requires_confirmation, true);

    upsertProduct(ws.config, { sku: "X100", name: "無線耳機 X100" });
    const archived = detectProductChanges(ws.config, "X100 停產了", { space: "catalog" });
    assert.equal(archived.classification, "product_change");
    assert.equal(archived.candidates[0]?.kind, "archive");
    assert.equal(archived.candidates[0]?.archive, true);
    assert.equal(archived.candidates[0]?.patch.sku, "X100");
    assert.equal(archived.candidates[0]?.should_store, true);
  } finally {
    ws.cleanup();
  }
});

test("English detection handles sku, price, and spec changes", () => {
  const recorded = {
    schema: 1 as const,
    product_id: "prd_00000000000000000000",
    sku: "SKU-7788",
    name: "Trail Bottle",
    space: "catalog",
    specs: { color: "black" },
    aliases: ["bottle 7788"],
    tags: [],
    status: "active" as const,
    version: 1,
    rev: 1,
    ts_utc: "2026-01-01T00:00:00.000Z",
    event_id: "evt_1",
    session_id: "ses_1",
  };
  const detection = detectProductChangesInText(
    "SKU-7788 color changed to blue, price USD 49.99",
    [recorded],
  );
  assert.equal(detection.classification, "product_change");
  const spec = detection.candidates.find((candidate) => candidate.kind === "spec");
  assert.equal(spec?.patch.specs?.color, "blue");
  const price = detection.candidates.find((candidate) => candidate.kind === "price");
  assert.deepEqual(price?.patch.price, { amount: 49.99, currency: "USD" });
});

test("product events are reserved and forget/restore controls visibility", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-forget-");
  try {
    assert.throws(() => assertValidEventType("product.upsert"), /reserved for the product catalog/);
    assert.throws(() => assertValidEventType("product.archive"), /reserved for the product catalog/);

    const session = startSession(ws.config, { title: "Catalog session" });
    upsertProduct(
      ws.config,
      { sku: "Z900", name: "可遺忘商品", space: "catalog" },
      { sessionId: session.meta.id },
    );
    assert.equal(latestProducts(ws.config).length, 1);

    const refreshed = getSession(ws.config, session.meta.id);
    const forgot = applyForget(ws.config, session.meta.started_at, refreshed.meta.last_event_at, {
      dryRun: false,
      reason: "test product forget",
    });
    resetProductCaches();
    assert.equal(latestProducts(ws.config).length, 0);
    assert.equal(searchProducts(ws.config, "Z900").length, 0);

    restoreForget(ws.config, forgot.manifest.id);
    resetProductCaches();
    assert.equal(latestProducts(ws.config).length, 1);
    assert.equal(searchProducts(ws.config, "Z900").length, 1);
  } finally {
    ws.cleanup();
  }
});

test("product validation rejects invalid sku, price, and specs", () => {
  const ws = makeWorkspace("fons-mnemosyne-products-validation-");
  try {
    assert.throws(() => upsertProduct(ws.config, { sku: " ", name: "x" }), /sku is required/);
    assert.throws(
      () => upsertProduct(ws.config, { sku: "A", name: "x", price: { amount: -1, currency: "TWD" } }),
      /price amount/,
    );
    assert.throws(
      () => upsertProduct(ws.config, { sku: "A", name: "x", price: { amount: 1, currency: "TW" } }),
      /currency/,
    );
    assert.throws(
      () => upsertProduct(ws.config, { sku: "A", name: "x", specs: { "bad:key": "v" } }),
      /invalid characters/,
    );
  } finally {
    ws.cleanup();
  }
});
