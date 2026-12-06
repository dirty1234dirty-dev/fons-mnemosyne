import test from "node:test";
import assert from "node:assert/strict";
import {
  cosineSimilarity,
  normalizeEmbedding,
  type MemoryBlockAdapter,
  type TemporalGraphAdapter,
} from "../core/adapters.js";

test("embedding helpers normalize and compare finite equal-length vectors", () => {
  assert.deepEqual(normalizeEmbedding([3, 4]), [0.6, 0.8]);
  assert.ok(Math.abs(cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-12);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(Math.abs(cosineSimilarity([1, 0], [-1, 0]) + 1) < 1e-12);
});

test("embedding helpers reject invalid vectors", () => {
  assert.throws(() => normalizeEmbedding([]), /non-empty/);
  assert.throws(() => normalizeEmbedding([0, 0]), /magnitude/);
  assert.throws(() => normalizeEmbedding([1, Number.NaN]), /finite/);
  assert.throws(() => cosineSimilarity([1, 0], [1]), /equal lengths/);
  assert.throws(() => cosineSimilarity([1, 0], [1, Number.POSITIVE_INFINITY]), /finite/);
});

test("optional adapter contracts stay provider-neutral", async () => {
  const graph: TemporalGraphAdapter = {
    name: "local-graph-index",
    async health() { return { ok: true }; },
    async upsertEpisode() {},
    async search() { return []; },
    async deleteRange() {},
  };
  const blocks: MemoryBlockAdapter = {
    name: "local-blocks",
    async health() { return { ok: true }; },
    async getBlocks() { return { active: "ledger-backed" }; },
    async setBlock() {},
    async searchArchival() { return []; },
  };
  assert.equal((await graph.health()).ok, true);
  assert.deepEqual(await blocks.getBlocks(), { active: "ledger-backed" });
});
