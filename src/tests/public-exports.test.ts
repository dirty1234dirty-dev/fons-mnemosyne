import test from "node:test";
import assert from "node:assert/strict";
import {
  ADAPTATION_KINDS,
  ADAPTATION_MODE,
  buildHybridMemory,
  confirmAdaptation,
  consolidateMemory,
  createMemory,
  deleteAdaptation,
  dismissAdaptation,
  getAdaptationStatus,
  getConfig,
  isMemoryId,
  isSessionMeta,
  latestMemories,
  listAdaptation,
  memoryStats,
  normalizeMemoryCategory,
  proposeAdaptation,
  rebuildAdaptationCore,
  runDoctor,
  updateAdaptation,
} from "fons-mnemosyne";
import type {
  ConsolidationReport,
  EvidenceBundle,
  HybridMemoryBundle,
  SearchOptions,
  AdaptationCandidate,
  AdaptationCandidateStatus,
  AdaptationConfirmOptions,
  AdaptationKind,
  AdaptationPreference,
  AdaptationProposalInput,
  AdaptationState,
  AdaptationStatus,
  AdaptationStatusView,
  AdaptationUpdateInput,
  AdaptationView,
  FonsConfig,
  MemoryRecord,
  MemorySearchHit,
  MemoryWriteResult,
} from "fons-mnemosyne";
import { buildHybridMemory as buildHybridMemorySubpath } from "fons-mnemosyne/memory";
import type { SessionMeta } from "fons-mnemosyne/types";
import type { Plugin } from "fons-mnemosyne/opencode";
import { createRecorderManager } from "fons-mnemosyne/recorder";
import type { EmbeddingProvider, MemoryBlockAdapter, TemporalGraphAdapter } from "fons-mnemosyne/adapters";
import { FonsMnemosyneClient } from "fons-mnemosyne/client";
import { makeWorkspace } from "./helpers.js";

test("published subpaths expose runtime APIs and declarations", () => {
  const ws = makeWorkspace("fons-mnemosyne-public-exports-");
  try {
    const config: FonsConfig = getConfig({ workspaceRoot: ws.root, dataRoot: ws.config.dataRoot });
    const search: SearchOptions = { limit: 2, type: "all" };
    const session: SessionMeta | undefined = undefined;
    const plugin: Plugin | undefined = undefined;
    const embedding: EmbeddingProvider | undefined = undefined;
    const graphAdapter: TemporalGraphAdapter | undefined = undefined;
    const blockAdapter: MemoryBlockAdapter | undefined = undefined;
    const evidence: EvidenceBundle | undefined = undefined;
    const hybrid: HybridMemoryBundle | undefined = undefined;
    const consolidation: ConsolidationReport | undefined = undefined;
    const adaptationInput: AdaptationProposalInput | undefined = undefined;
    const adaptationStatus: AdaptationStatusView | undefined = undefined;
    const adaptationView: AdaptationView | undefined = undefined;
    const adaptationState: AdaptationState | undefined = undefined;
    const adaptationCandidate: AdaptationCandidate | undefined = undefined;
    const adaptationCandidateStatus: AdaptationCandidateStatus | undefined = undefined;
    const adaptationPreference: AdaptationPreference | undefined = undefined;
    const adaptationKind: AdaptationKind | undefined = undefined;
    const adaptationStatusValue: AdaptationStatus | undefined = undefined;
    const adaptationConfirm: AdaptationConfirmOptions | undefined = undefined;
    const adaptationUpdate: AdaptationUpdateInput | undefined = undefined;
    const memoryRecord: MemoryRecord | undefined = undefined;
    const memoryHit: MemorySearchHit | undefined = undefined;
    const memoryWrite: MemoryWriteResult | undefined = undefined;
    const client = new FonsMnemosyneClient({ baseUrl: "http://127.0.0.1:1", token: "public-types-token" });
    assert.equal(search.limit, 2);
    assert.equal(session, undefined);
    assert.equal(plugin, undefined);
    assert.equal(embedding, undefined);
    assert.equal(graphAdapter, undefined);
    assert.equal(blockAdapter, undefined);
    assert.equal(evidence, undefined);
    assert.equal(hybrid, undefined);
    assert.equal(consolidation, undefined);
    assert.equal(adaptationInput, undefined);
    assert.equal(adaptationStatus, undefined);
    assert.equal(adaptationView, undefined);
    assert.equal(adaptationState, undefined);
    assert.equal(adaptationCandidate, undefined);
    assert.equal(adaptationCandidateStatus, undefined);
    assert.equal(adaptationPreference, undefined);
    assert.equal(adaptationKind, undefined);
    assert.equal(adaptationStatusValue, undefined);
    assert.equal(adaptationConfirm, undefined);
    assert.equal(adaptationUpdate, undefined);
    assert.equal(memoryRecord, undefined);
    assert.equal(memoryHit, undefined);
    assert.equal(memoryWrite, undefined);
    assert.equal(typeof createMemory, "function");
    assert.equal(typeof latestMemories, "function");
    assert.equal(typeof memoryStats, "function");
    assert.equal(isMemoryId("mem_abc123"), true);
    assert.equal(isMemoryId("mem_ABC"), false);
    assert.equal(normalizeMemoryCategory("user_preference"), "preference");
    assert.equal(ADAPTATION_MODE, "problem_triggered");
    assert.deepEqual(ADAPTATION_KINDS, ["language", "response_style", "workflow", "naming", "memory_boundary"]);
    assert.equal(typeof createRecorderManager, "function");
    assert.equal(typeof buildHybridMemory, "function");
    assert.equal(buildHybridMemorySubpath, buildHybridMemory);
    assert.equal(typeof consolidateMemory, "function");
    assert.equal(typeof getAdaptationStatus, "function");
    assert.equal(typeof listAdaptation, "function");
    assert.equal(typeof proposeAdaptation, "function");
    assert.equal(typeof confirmAdaptation, "function");
    assert.equal(typeof dismissAdaptation, "function");
    assert.equal(typeof updateAdaptation, "function");
    assert.equal(typeof deleteAdaptation, "function");
    assert.equal(typeof rebuildAdaptationCore, "function");
    assert.equal(typeof isSessionMeta, "function");
    assert.equal(typeof client.status, "function");
    assert.equal(typeof runDoctor, "function");
    assert.equal(config.workspaceRoot, ws.root);
  } finally {
    ws.cleanup();
  }
});
