import test from "node:test";
import assert from "node:assert/strict";
import {
  detectWorkType,
  pageMatchesWorkTypes,
  parseWorkTypeFilter,
  summarizeWorkSegment,
} from "../core/worktypes.js";

test("work-type classifier separates bilingual coding, debugging, and planning", () => {
  const debugging = detectWorkType(
    "請幫我修復這個 TypeScript 編譯錯誤，測試失敗而且有 stack trace，請排查根因。",
  );
  assert.equal(debugging.work_type, "debugging");
  assert.ok(debugging.confidence >= 0.5, JSON.stringify(debugging));
  assert.ok(debugging.signals.length > 0);

  const coding = detectWorkType(
    "Please refactor the TypeScript module, add a unit test, and implement the new API function in src/core/catalog.ts.",
  );
  assert.equal(coding.work_type, "coding");
  assert.ok(coding.confidence >= 0.5);

  const planning = detectWorkType(
    "幫我規劃下一季的產品路線圖與里程碑，設計架構並排出優先級。",
  );
  assert.equal(planning.work_type, "planning");
  assert.ok(planning.confidence >= 0.5);
});

test("work-type classifier covers research, writing, product, operations, and data", () => {
  assert.equal(
    detectWorkType("研究 Supermemory 與 Headroom 的壓縮論文，做 benchmark 並比較差異。").work_type,
    "research",
  );
  assert.equal(
    detectWorkType("請撰寫 README 公告，並把中文文案翻譯成英文草稿。").work_type,
    "writing",
  );
  assert.equal(
    detectWorkType("新增商品：無線耳機 X200，售價 2990 元，更新商品規格與庫存目錄。").work_type,
    "product",
  );
  assert.equal(
    detectWorkType("部署到 Docker 伺服器，設定 nginx 監控與每日備份。").work_type,
    "operations",
  );
  assert.equal(
    detectWorkType("查詢資料庫表格，匯出 CSV 並產生統計報表。").work_type,
    "data",
  );
});

test("short and mixed messages do not trigger a work-type switch", () => {
  for (const text of ["ok", "好", "謝謝", "fix 它", "continue", "hello there"]) {
    const detection = detectWorkType(text);
    assert.equal(detection.work_type, "general", `${text} => ${JSON.stringify(detection)}`);
    assert.ok(["empty", "short", "fallback", "mixed"].includes(detection.reason));
  }
  assert.equal(detectWorkType("").reason, "empty");
  assert.equal(detectWorkType("The weather is nice today.").work_type, "general");
});

test("work-type filters accept friendly aliases and reject typos", () => {
  assert.deepEqual(parseWorkTypeFilter("code,bug"), ["coding", "debugging"]);
  assert.deepEqual(parseWorkTypeFilter(["docs", "ops"]), ["writing", "operations"]);
  assert.equal(parseWorkTypeFilter(""), undefined);
  assert.throws(() => parseWorkTypeFilter("not-a-type"), /Unknown work type/);
  assert.equal(
    pageMatchesWorkTypes(
      { title: "Fix crash", summary: "tests failed", text: "stack trace follows", work_type: "debugging" },
      ["debugging"],
    ),
    true,
  );
  assert.equal(
    pageMatchesWorkTypes(
      { title: "Fix crash", summary: "tests failed", text: "stack trace follows", work_type: "debugging" },
      ["product"],
    ),
    false,
  );
});

test("segment summaries are deterministic, extractive, and retain anchors", () => {
  const items = [
    {
      event_id: "ev_1",
      seq: 1,
      type: "user.message",
      ts_utc: "2026-01-01T00:00:00.000Z",
      text: "Please refactor src/core/catalog.ts and add a unit test for the catalog bucket function. ".repeat(6),
    },
    {
      event_id: "ev_2",
      seq: 2,
      type: "assistant.message",
      ts_utc: "2026-01-01T00:01:00.000Z",
      text: "Decision: keep the work-type classifier deterministic and local. ".repeat(6),
    },
    {
      event_id: "ev_3",
      seq: 3,
      type: "file.edit",
      ts_utc: "2026-01-01T00:02:00.000Z",
      text: `src/core/catalog.ts\n${"+ export function buildCatalog() {}".repeat(8)}`,
      files: ["src/core/catalog.ts"],
    },
  ];
  const first = summarizeWorkSegment(items, "coding", "product");
  const second = summarizeWorkSegment(items, "coding", "product");
  assert.deepEqual(first, second);
  assert.ok(first.summary.includes("Coding → Product catalog"));
  assert.ok(first.summary.includes("Reversible"));
  assert.ok(first.requests[0]?.includes("catalog bucket"));
  assert.ok(first.key_points.some((point) => point.startsWith("request:")));
  assert.ok(first.files.includes("src/core/catalog.ts"));
  assert.ok(first.tokens_before > first.tokens_after);
});
