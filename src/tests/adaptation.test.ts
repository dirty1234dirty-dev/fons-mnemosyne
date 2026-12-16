import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ADAPTATION_KINDS,
  confirmAdaptation,
  deleteAdaptation,
  dismissAdaptation,
  getAdaptationStatus,
  listAdaptation,
  proposeAdaptation,
  rebuildAdaptationCore,
  updateAdaptation,
} from "../core/adaptation.js";
import type { AdaptationConfirmOptions, AdaptationProposalInput } from "../core/adaptation.js";
import { coreFile, sessionFile } from "../core/config.js";
import { RecordingDisabledError } from "../core/ledger.js";
import type { SessionLedger } from "../core/ledger.js";
import type { FonsEvent } from "../core/types.js";
import { buildProfile } from "../core/profile.js";
import { appendCoreMemory, buildContext, getCoreMemory, searchEvents, setCoreMemory } from "../core/search.js";
import { buildHybridMemory } from "../core/memory.js";
import { createRecorderManager } from "../recorder.js";
import { startSession } from "../core/sessions.js";
import { applyForget, listTombstones, restoreForget } from "../core/tombstones.js";
import { atomicWriteJson } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

function adaptationStateFile(root: string, dataRoot: string): string {
  return path.join(dataRoot, "state", "adaptation.json");
}

function append(ledger: SessionLedger, type: string, payload: Record<string, unknown>): FonsEvent {
  const event = ledger.append(type, payload);
  assert.ok(event);
  return event;
}

function proposal(eventId: string, overrides: Partial<AdaptationProposalInput> = {}): AdaptationProposalInput {
  return {
    kind: "response_style",
    value: "Keep replies concise.",
    reason: "The previous reply was longer than requested.",
    source_event_id: eventId,
    ...overrides,
  };
}

test("adaptation stays idle and read-only until an explicit user problem is proposed", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-idle-");
  try {
    const stateFile = adaptationStateFile(ws.root, ws.config.dataRoot);
    const corePath = coreFile(ws.config, "adaptation");
    const before = fs.readFileSync(corePath, "utf8");

    assert.deepEqual(getAdaptationStatus(ws.config), {
      schema: 1,
      mode: "problem_triggered",
      status: "idle",
      pending: 0,
      preferences: 0,
    });
    assert.deepEqual(listAdaptation(ws.config).candidates, []);
    const profile = buildProfile(ws.config, { ensure: false });
    assert.equal(profile.dynamic.adaptation.status, "idle");
    assert.match(profile.static.adaptation, /No confirmed preferences/);
    assert.doesNotMatch(buildContext(ws.config, "", { ensurePages: false }).markdown, /adaptation\.md/);
    assert.equal(buildHybridMemory(ws.config, "", { ensurePages: false }).sections.working.core_files["adaptation.md"], undefined);
    assert.equal(fs.existsSync(stateFile), false);
    assert.equal(fs.readFileSync(corePath, "utf8"), before);
  } finally {
    ws.cleanup();
  }
});

test("adaptation requires a visible user.message source and never infers a preference", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-source-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation source" });
    const assistant = append(ledger, "assistant.message", { text: "Assistant inferred a preference." });
    const stateFile = adaptationStateFile(ws.root, ws.config.dataRoot);

    assert.throws(
      () => proposeAdaptation(ws.config, proposal(assistant.event_id)),
      /explicit user\.message/,
    );
    assert.throws(
      () => proposeAdaptation(ws.config, proposal("evt_missing")),
      /Invalid adaptation source event/,
    );
    assert.equal(fs.existsSync(stateFile), false);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
  } finally {
    ws.cleanup();
  }
});

test("candidate proposal is deduplicated, bounded per problem, and excluded from core memory", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-proposal-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation proposal" });
    const source = append(ledger, "user.message", { text: "Please answer more briefly." });
    const corePath = coreFile(ws.config, "adaptation");
    const before = fs.readFileSync(corePath, "utf8");

    const first = proposeAdaptation(ws.config, proposal(source.event_id));
    const duplicate = proposeAdaptation(ws.config, proposal(source.event_id));
    assert.equal(duplicate.id, first.id);
    assert.equal(first.status, "pending");
    assert.equal(first.source_session_id, ledger.meta.id);
    assert.equal(listAdaptation(ws.config).candidates.length, 1);
    assert.equal(getAdaptationStatus(ws.config).status, "pending");
    assert.throws(
      () => proposeAdaptation(ws.config, proposal(source.event_id, { kind: "language", value: "Traditional Chinese" })),
      /Only one adaptation candidate is allowed per user problem/,
    );
    assert.equal(fs.readFileSync(corePath, "utf8"), before);

    const dismissed = dismissAdaptation(ws.config, first.id);
    assert.equal(dismissed.status, "dismissed");
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.equal(fs.readFileSync(corePath, "utf8"), before);
  } finally {
    ws.cleanup();
  }
});

test("only explicit confirmation writes a compact preference to managed core memory", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-confirm-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation confirmation" });
    const source = append(ledger, "user.message", { text: "Your answers are too long; keep them concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    const corePath = coreFile(ws.config, "adaptation");

    assert.throws(
      () => confirmAdaptation(ws.config, candidate.id, { confirm: false } as unknown as AdaptationConfirmOptions),
      /requires confirm=true/,
    );
    assert.equal(listAdaptation(ws.config).candidates[0].status, "pending");
    assert.match(fs.readFileSync(corePath, "utf8"), /No confirmed preferences/);

    const confirmed = confirmAdaptation(ws.config, candidate.id, { confirm: true });
    assert.equal(confirmed.candidate.status, "confirmed");
    assert.equal(confirmed.preference.kind, "response_style");
    const core = fs.readFileSync(corePath, "utf8");
    assert.match(core, /- \*\*response_style\*\*: Keep replies concise\./);
    assert.doesNotMatch(core, /previous reply was longer/);
    assert.doesNotMatch(core, new RegExp(source.event_id));
    assert.doesNotMatch(core, new RegExp(candidate.created_at));
    assert.equal(getAdaptationStatus(ws.config).status, "active");
    assert.equal(buildProfile(ws.config, { ensure: false }).dynamic.adaptation.preferences, 1);
  } finally {
    ws.cleanup();
  }
});

test("generic core writes cannot bypass adaptation confirmation", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-managed-core-");
  try {
    const corePath = coreFile(ws.config, "adaptation");
    const before = fs.readFileSync(corePath, "utf8");
    assert.throws(() => setCoreMemory(ws.config, "adaptation", "Fabricated preference"), /managed by/);
    assert.throws(() => setCoreMemory(ws.config, "ADAPTATION", "Fabricated preference"), /managed by/);
    assert.throws(() => appendCoreMemory(ws.config, "adaptation.md", "Fabricated preference"), /managed by/);
    assert.equal(fs.readFileSync(corePath, "utf8"), before);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
  } finally {
    ws.cleanup();
  }
});

test("failed core review publication rolls back state and restores previous derived core", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-rollback-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation rollback" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    const reviewPath = path.join(ws.config.paths.state, "core-memory-review.json");
    const corePath = coreFile(ws.config, "adaptation");
    const idleCore = fs.readFileSync(corePath, "utf8");
    const failAfterReviewPublish = () => {
      const renameSync = fs.renameSync;
      let published = false;
      return t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
        if (String(to) === reviewPath) {
          if (published) throw new Error("simulated review publication failure");
          const renamed = renameSync(from, to);
          published = true;
          throw new Error("simulated review publication failure");
        }
        return renameSync(from, to);
      }) as typeof fs.renameSync);
    };

    const confirmFailure = failAfterReviewPublish();
    assert.throws(
      () => confirmAdaptation(ws.config, candidate.id, { confirm: true }),
      /simulated review publication failure/,
    );
    confirmFailure.mock.restore();
    assert.equal(listAdaptation(ws.config).candidates[0].status, "pending");
    assert.equal(getAdaptationStatus(ws.config).preferences, 0);
    assert.equal(fs.readFileSync(corePath, "utf8"), idleCore);
    assert.equal(fs.existsSync(reviewPath), false);

    const confirmed = confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const activeCore = fs.readFileSync(corePath, "utf8");
    const activeReview = fs.readFileSync(reviewPath);
    const updateFailure = failAfterReviewPublish();
    assert.throws(
      () => updateAdaptation(ws.config, confirmed.preference.id, { value: "Must not publish." }),
      /simulated review publication failure/,
    );
    updateFailure.mock.restore();
    assert.equal(getAdaptationStatus(ws.config).status, "active");
    assert.equal(listAdaptation(ws.config).preferences[0].value, "Keep replies concise.");
    assert.equal(fs.readFileSync(corePath, "utf8"), activeCore);
    assert.deepEqual(fs.readFileSync(reviewPath), activeReview);
  } finally {
    ws.cleanup();
  }
});

test("adaptation state publication failures roll back the candidate and core", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-state-rollback-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation state rollback" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    const statePath = path.join(ws.config.paths.state, "adaptation.json");
    const corePath = coreFile(ws.config, "adaptation");
    const idleCore = fs.readFileSync(corePath, "utf8");
    const renameSync = fs.renameSync;
    let published = false;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === statePath) {
        if (published) throw new Error("simulated adaptation state publication failure");
        const renamed = renameSync(from, to);
        published = true;
        throw new Error("simulated adaptation state publication failure");
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => confirmAdaptation(ws.config, candidate.id, { confirm: true }),
      /simulated adaptation state publication failure/,
    );
    assert.equal(listAdaptation(ws.config).candidates[0].status, "pending");
    assert.equal(getAdaptationStatus(ws.config).preferences, 0);
    assert.equal(fs.readFileSync(corePath, "utf8"), idleCore);
  } finally {
    ws.cleanup();
  }
});

test("system contract stays instruction-only and omits idle adaptation and core memory dumps", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-contract-");
  try {
    const manager = createRecorderManager(ws.config);
    const idle = manager.get("idle-contract");
    assert.ok(idle);
    const idleContract = idle.systemContract();
    assert.match(idleContract, /Problem-triggered adaptation/);
    assert.doesNotMatch(idleContract, /Core memory · adaptation\.md/);

    const ledger = startSession(ws.config, { title: "Adaptation contract source" });
    const source = append(ledger, "user.message", { text: "Please keep answers concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id, {
      value: "_No confirmed preferences._",
    }));
    confirmAdaptation(ws.config, candidate.id, { confirm: true });

    const active = manager.get("active-contract");
    assert.ok(active);
    const activeContract = active.systemContract();
    assert.doesNotMatch(activeContract, /Core memory · /);
    assert.match(activeContract, /pull-only and relevance-gated/);
    assert.match(activeContract, /Trigger one small targeted recall/);
    assert.match(activeContract, /Proactive compaction/);
    assert.match(activeContract, /8000 tokens or 40 events/);
    assert.match(buildContext(ws.config, "", { ensurePages: false }).markdown, /\*\*response_style\*\*: _No confirmed preferences\._/);
    assert.match(
      buildHybridMemory(ws.config, "", { ensurePages: false }).markdown,
      /\*\*response_style\*\*: _No confirmed preferences\._/,
    );
    assert.doesNotMatch(activeContract, /previous reply was longer/);
    assert.doesNotMatch(activeContract, new RegExp(source.event_id));
  } finally {
    ws.cleanup();
  }
});

test("preference update and delete require visible provenance and rebuild compact core memory", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-update-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation update" });
    const firstSource = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(firstSource.event_id));
    const confirmed = confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const correction = append(ledger, "user.message", { text: "Actually, include the key tradeoffs." });

    const updated = updateAdaptation(ws.config, confirmed.preference.id, {
      value: "Be concise but include key tradeoffs.",
      source_event_id: correction.event_id,
      source_session_id: ledger.meta.id,
    });
    assert.equal(updated.source_event_id, correction.event_id);
    assert.equal(updated.confirmed_at, confirmed.preference.confirmed_at);
    const corePath = coreFile(ws.config, "adaptation");
    assert.match(fs.readFileSync(corePath, "utf8"), /Be concise but include key tradeoffs/);
    assert.doesNotMatch(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);

    assert.deepEqual(deleteAdaptation(ws.config, updated.id), { id: updated.id, deleted: true });
    assert.match(fs.readFileSync(corePath, "utf8"), /No confirmed preferences/);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.throws(() => updateAdaptation(ws.config, updated.id, { value: "Cannot revive deleted data." }), /not found/);
  } finally {
    ws.cleanup();
  }
});

test("forget hides adaptation candidates and preferences, and restore rebuilds them", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-forget-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation forget" });
    const source = append(ledger, "user.message", { text: "Use concise replies." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const corePath = coreFile(ws.config, "adaptation");
    assert.match(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);

    const forgotten = applyForget(ws.config, source.ts_utc, source.ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    assert.equal(forgotten.dryRun, false);
    assert.deepEqual(listAdaptation(ws.config).candidates, []);
    assert.deepEqual(listAdaptation(ws.config).preferences, []);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.doesNotMatch(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);
    assert.throws(
      () => proposeAdaptation(ws.config, proposal(source.event_id)),
      /forgotten event/,
    );

    restoreForget(ws.config, forgotten.manifest.id);
    assert.equal(listAdaptation(ws.config).preferences.length, 1);
    assert.match(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);

    fs.writeFileSync(corePath, "stale derived core\n", "utf8");
    restoreForget(ws.config, forgotten.manifest.id);
    assert.match(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);
  } finally {
    ws.cleanup();
  }
});

test("session and workspace time-range tombstones hide adaptation sources without event or session ID lists", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-range-only-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation range-only forget" });
    const source = append(ledger, "user.message", { text: "Use concise replies." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const corePath = coreFile(ws.config, "adaptation");

    const forgotten = applyForget(ws.config, source.ts_utc, source.ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    const manifestFile = path.join(ws.config.paths.tombstones, `${forgotten.manifest.id}.json`);
    const rangeOnly = {
      ...forgotten.manifest,
      event_ids: [],
      impact: {
        ...forgotten.manifest.impact!,
        events: 0,
        event_ids: [],
      },
    };
    atomicWriteJson(manifestFile, rangeOnly);
    rebuildAdaptationCore(ws.config);

    assert.deepEqual(listAdaptation(ws.config).candidates, []);
    assert.deepEqual(listAdaptation(ws.config).preferences, []);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.doesNotMatch(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);
    assert.throws(() => proposeAdaptation(ws.config, proposal(source.event_id)), /forgotten event/);

    restoreForget(ws.config, forgotten.manifest.id);
    assert.equal(listAdaptation(ws.config).preferences.length, 1);
    assert.match(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);

    const workspaceForgotten = applyForget(ws.config, source.ts_utc, source.ts_utc, { dryRun: false });
    const workspaceManifestFile = path.join(ws.config.paths.tombstones, `${workspaceForgotten.manifest.id}.json`);
    const workspaceRangeOnly = {
      ...workspaceForgotten.manifest,
      session_ids: [],
      event_ids: [],
      impact: {
        ...workspaceForgotten.manifest.impact!,
        sessions: 0,
        events: 0,
        session_ids: [],
        event_ids: [],
      },
    };
    atomicWriteJson(workspaceManifestFile, workspaceRangeOnly);
    rebuildAdaptationCore(ws.config);

    assert.deepEqual(listAdaptation(ws.config).candidates, []);
    assert.deepEqual(listAdaptation(ws.config).preferences, []);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.doesNotMatch(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);
    assert.throws(() => proposeAdaptation(ws.config, proposal(source.event_id)), /forgotten event/);

    restoreForget(ws.config, workspaceForgotten.manifest.id);
    assert.equal(listAdaptation(ws.config).preferences.length, 1);
    assert.match(fs.readFileSync(corePath, "utf8"), /Keep replies concise/);
  } finally {
    ws.cleanup();
  }
});

test("failed forget publication rolls back the manifest and derived views", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-forget-rollback-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation forget rollback" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const forgotten = append(ledger, "user.message", { text: "Forget this unrelated problem." });
    const reviewPath = path.join(ws.config.paths.state, "core-memory-review.json");
    fs.rmSync(reviewPath, { force: true });
    fs.mkdirSync(reviewPath);

    assert.throws(() => applyForget(ws.config, forgotten.ts_utc, forgotten.ts_utc, { dryRun: false }));
    assert.deepEqual(listTombstones(ws.config), []);
    assert.equal(getAdaptationStatus(ws.config).status, "active");
    assert.match(getCoreMemory(ws.config)["adaptation.md"], /Keep replies concise/);
  } finally {
    ws.cleanup();
  }
});

test("hidden pending candidates do not consume the visible proposal limit", async () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-visible-limit-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation visible limit" });
    const candidates = [];
    const sources = [];
    for (let index = 0; index < 8; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const source = append(ledger, "user.message", { text: `Correct behavior ${index}.` });
      sources.push(source);
      candidates.push(proposeAdaptation(ws.config, proposal(source.event_id, {
        value: `Use correction workflow ${index}.`,
      })));
    }
    const forgotten = applyForget(ws.config, sources[0].ts_utc, sources[0].ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    assert.equal(getAdaptationStatus(ws.config).pending, 7);

    await new Promise((resolve) => setTimeout(resolve, 2));
    const replacementSource = append(ledger, "user.message", { text: "Correct another behavior." });
    const replacement = proposeAdaptation(ws.config, proposal(replacementSource.event_id, { value: "Use replacement workflow." }));
    assert.equal(getAdaptationStatus(ws.config).pending, 8);

    await new Promise((resolve) => setTimeout(resolve, 2));
    const excessSource = append(ledger, "user.message", { text: "Correct one behavior too many." });
    assert.throws(
      () => proposeAdaptation(ws.config, proposal(excessSource.event_id, { value: "Use excess workflow." })),
      /Too many pending adaptation candidates/,
    );
    assert.throws(
      () => restoreForget(ws.config, forgotten.manifest.id),
      /too many pending candidates/,
    );
    assert.equal(
      listTombstones(ws.config).find((manifest) => manifest.id === forgotten.manifest.id)?.status,
      "applied",
    );
    assert.equal(getAdaptationStatus(ws.config).pending, 8);
    dismissAdaptation(ws.config, replacement.id);
    restoreForget(ws.config, forgotten.manifest.id);
    assert.equal(getAdaptationStatus(ws.config).pending, 8);
  } finally {
    ws.cleanup();
  }
});

test("a forgotten preference can be replaced and restored without corrupting adaptation state", async () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-replace-forgotten-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation forgotten replacement" });
    const firstSource = append(ledger, "user.message", { text: "Use concise replies." });
    const first = proposeAdaptation(ws.config, proposal(firstSource.event_id, { value: "Use the old style." }));
    const firstConfirmed = confirmAdaptation(ws.config, first.id, { confirm: true });
    const forgotten = applyForget(ws.config, firstSource.ts_utc, firstSource.ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    assert.equal(getAdaptationStatus(ws.config).status, "idle");

    await new Promise((resolve) => setTimeout(resolve, 2));
    const secondSource = append(ledger, "user.message", { text: "Use a newer concise style." });
    const second = proposeAdaptation(ws.config, proposal(secondSource.event_id, { value: "Use the new style." }));
    const secondConfirmed = confirmAdaptation(ws.config, second.id, { confirm: true });
    assert.equal(getAdaptationStatus(ws.config).status, "active");
    assert.deepEqual(listAdaptation(ws.config).preferences.map((preference) => preference.value), ["Use the new style."]);

    restoreForget(ws.config, forgotten.manifest.id);
    assert.equal(getAdaptationStatus(ws.config).status, "active");
    assert.deepEqual(listAdaptation(ws.config).preferences.map((preference) => preference.value), ["Use the new style."]);
    assert.match(fs.readFileSync(coreFile(ws.config, "adaptation"), "utf8"), /Use the new style/);
    assert.doesNotMatch(fs.readFileSync(coreFile(ws.config, "adaptation"), "utf8"), /Use the old style/);

    const forgottenReplacement = applyForget(ws.config, secondSource.ts_utc, secondSource.ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    restoreForget(ws.config, forgottenReplacement.manifest.id);
    assert.equal(getAdaptationStatus(ws.config).status, "active");

    deleteAdaptation(ws.config, secondConfirmed.preference.id);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.deepEqual(listAdaptation(ws.config).preferences, []);
    assert.notEqual(secondConfirmed.preference.id, firstConfirmed.preference.id);
  } finally {
    ws.cleanup();
  }
});

test("a hidden confirmed candidate without its updated preference remains readable and idle", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-hidden-orphan-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation hidden orphan" });
    const firstSource = append(ledger, "user.message", { text: "Use concise replies." });
    const candidate = proposeAdaptation(ws.config, proposal(firstSource.event_id));
    const confirmed = confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const correction = append(ledger, "user.message", { text: "Keep the concise preference." });
    updateAdaptation(ws.config, confirmed.preference.id, {
      value: "Keep the concise preference.",
      source_event_id: correction.event_id,
    });
    const forgotten = applyForget(ws.config, firstSource.ts_utc, firstSource.ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    assert.equal(getAdaptationStatus(ws.config).status, "active");

    deleteAdaptation(ws.config, confirmed.preference.id);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    restoreForget(ws.config, forgotten.manifest.id);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.deepEqual(listAdaptation(ws.config).preferences, []);
  } finally {
    ws.cleanup();
  }
});

test("a corrupt range-only source ledger fails closed", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-corrupt-range-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation corrupt range source" });
    const source = append(ledger, "user.message", { text: "Use concise replies." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    confirmAdaptation(ws.config, candidate.id, { confirm: true });
    const forgotten = applyForget(ws.config, source.ts_utc, source.ts_utc, {
      sessionId: ledger.meta.id,
      dryRun: false,
    });
    const manifestFile = path.join(ws.config.paths.tombstones, `${forgotten.manifest.id}.json`);
    const manifest = {
      ...forgotten.manifest,
      event_ids: [],
      impact: { ...forgotten.manifest.impact!, events: 0, event_ids: [] },
    };
    atomicWriteJson(manifestFile, manifest);
    fs.appendFileSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl"), '{"schema":1,"event_id":"torn"', "utf8");

    assert.throws(() => getAdaptationStatus(ws.config), /Unable to verify adaptation source session/);
    assert.throws(() => listAdaptation(ws.config), /Unable to verify adaptation source session/);
  } finally {
    ws.cleanup();
  }
});

test("disabled recording permits idle reads but rejects every adaptation mutation", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-disabled-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation disabled" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    ws.config.disabled = true;

    assert.equal(getAdaptationStatus(ws.config).status, "idle");
    assert.deepEqual(listAdaptation(ws.config).candidates, []);
    assert.throws(
      () => proposeAdaptation(ws.config, proposal(source.event_id)),
      RecordingDisabledError,
    );
    assert.equal(fs.existsSync(adaptationStateFile(ws.root, ws.config.dataRoot)), false);
  } finally {
    ws.cleanup();
  }
});

test("malformed adaptation state fails closed without resetting user data", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-corrupt-");
  try {
    const stateFile = adaptationStateFile(ws.root, ws.config.dataRoot);
    atomicWriteJson(stateFile, { schema: 1, candidates: "broken", preferences: [] });
    const before = fs.readFileSync(stateFile, "utf8");
    assert.throws(() => getAdaptationStatus(ws.config), /Invalid adaptation state/);
    assert.throws(() => listAdaptation(ws.config), /Invalid adaptation state/);
    assert.equal(fs.readFileSync(stateFile, "utf8"), before);
  } finally {
    ws.cleanup();
  }
});

test("corrupt adaptation state hides stale derived core from every context reader", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-corrupt-core-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation corrupt core" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    confirmAdaptation(ws.config, candidate.id, { confirm: true });
    assert.match(getCoreMemory(ws.config)["adaptation.md"], /Keep replies concise/);

    const stateFile = adaptationStateFile(ws.root, ws.config.dataRoot);
    atomicWriteJson(stateFile, { schema: 1, candidates: "broken", preferences: [] });
    const before = fs.readFileSync(stateFile, "utf8");
    assert.equal(getCoreMemory(ws.config)["adaptation.md"], undefined);
    assert.doesNotMatch(buildContext(ws.config, "", { ensurePages: false }).markdown, /Keep replies concise/);
    assert.throws(() => buildProfile(ws.config, { ensure: false }), /Invalid adaptation state/);
    assert.equal(fs.readFileSync(stateFile, "utf8"), before);
  } finally {
    ws.cleanup();
  }
});

test("one user problem cannot create another candidate after dismissal", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-source-unique-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation source uniqueness" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    dismissAdaptation(ws.config, candidate.id);
    assert.throws(
      () => proposeAdaptation(ws.config, proposal(source.event_id, { value: "Use a different style." })),
      /Only one adaptation candidate is allowed per user problem/,
    );
    assert.equal(listAdaptation(ws.config).candidates.length, 1);
  } finally {
    ws.cleanup();
  }
});

test("public confirmation rejects null overrides and adaptation kinds are immutable", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-public-boundary-");
  try {
    assert.equal(Object.isFrozen(ADAPTATION_KINDS), true);
    assert.throws(() => (ADAPTATION_KINDS as unknown as string[]).push("evil"), TypeError);
    const ledger = startSession(ws.config, { title: "Adaptation public boundary" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    assert.throws(
      () => confirmAdaptation(ws.config, candidate.id, { confirm: true, value: null as unknown as string }),
      /Invalid adaptation value/,
    );
    assert.equal(listAdaptation(ws.config).candidates[0].status, "pending");
  } finally {
    ws.cleanup();
  }
});

test("pending-backed and fabricated preferences are rejected before exposure", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-fabricated-preference-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation fabricated preference" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const candidate = proposeAdaptation(ws.config, proposal(source.event_id));
    const stateFile = adaptationStateFile(ws.root, ws.config.dataRoot);
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
      candidates: Array<Record<string, unknown>>;
      preferences: Array<Record<string, unknown>>;
    };
    const preference = {
      id: "adp_fabricated",
      candidate_id: candidate.id,
      kind: candidate.kind,
      value: "Fabricated preference.",
      confirmed_at: candidate.created_at,
      updated_at: candidate.created_at,
      source_event_id: source.event_id,
      source_session_id: ledger.meta.id,
    };
    atomicWriteJson(stateFile, { ...state, preferences: [preference] });
    assert.throws(() => listAdaptation(ws.config), /Invalid adaptation preference source/);

    atomicWriteJson(stateFile, {
      ...state,
      preferences: [{ ...preference, candidate_id: "adp_missing" }],
    });
    assert.throws(() => getAdaptationStatus(ws.config), /Invalid adaptation preference source/);
  } finally {
    ws.cleanup();
  }
});

test("CLI adaptation requires explicit confirmation and uses the shared core state", () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-cli-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation CLI" });
    const source = append(ledger, "user.message", { text: "Please be concise." });
    const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
    const env = {
      ...process.env,
      FONS_MNEMOSYNE_WORKSPACE: ws.root,
      FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
      FONS_MNEMOSYNE_FSYNC: "0",
    };
    const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], {
      cwd: ws.root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });

    const idle = run(["adaptation", "status", "--json"]);
    assert.equal(idle.status, 0, idle.stderr);
    assert.equal((JSON.parse(idle.stdout) as { status: string }).status, "idle");
    assert.equal(fs.existsSync(adaptationStateFile(ws.root, ws.config.dataRoot)), false);

    const proposed = run([
      "adaptation", "propose", "--kind", " response_style ", "--value", "  Keep   replies\n concise.  ",
      "--reason", "  The user requested   shorter replies.  ", "--source-event", ` ${source.event_id} `,
      "--session", ` ${ledger.meta.id} `, "--json",
    ]);
    assert.equal(proposed.status, 0, proposed.stderr);
    const candidate = JSON.parse(proposed.stdout) as { id: string; status: string; value: string; source_event_id: string };
    assert.equal(candidate.status, "pending");
    assert.equal(candidate.value, "Keep replies concise.");
    assert.equal(candidate.source_event_id, source.event_id);

    const oversized = run([
      "adaptation", "propose", "--kind", "response_style", "--value", `${" ".repeat(4000)}x`,
      "--reason", "The user explicitly requested shorter replies.", "--source-event", source.event_id, "--json",
    ]);
    assert.equal(oversized.status, 1);

    const emptyOverride = run(["adaptation", "confirm", candidate.id, "--confirm", "--value", "", "--json"]);
    assert.equal(emptyOverride.status, 1);
    assert.equal(listAdaptation(ws.config).candidates[0].status, "pending");

    const rejected = run(["adaptation", "confirm", candidate.id, "--json"]);
    assert.equal(rejected.status, 1);
    assert.equal(listAdaptation(ws.config).candidates[0].status, "pending");

    const confirmed = run(["adaptation", "confirm", candidate.id, "--confirm", "--json"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);
    const result = JSON.parse(confirmed.stdout) as { preference: { id: string } };
    assert.equal(getAdaptationStatus(ws.config).status, "active");

    const emptyUpdate = run(["adaptation", "update", result.preference.id, "--value", "", "--json"]);
    assert.equal(emptyUpdate.status, 1);
    assert.equal(listAdaptation(ws.config).preferences[0].value, "Keep replies concise.");

    const deleted = run(["adaptation", "delete", result.preference.id, "--json"]);
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(getAdaptationStatus(ws.config).status, "idle");
  } finally {
    ws.cleanup();
  }
});

test("concurrent problem-triggered proposals serialize without losing candidates", async () => {
  const ws = makeWorkspace("fons-mnemosyne-adaptation-concurrent-");
  try {
    const ledger = startSession(ws.config, { title: "Adaptation concurrency" });
    const sources = Array.from({ length: 3 }, (_, index) =>
      append(ledger, "user.message", { text: `Please correct behavior ${index}.` }),
    );
    const moduleUrl = pathToFileURL(fileURLToPath(new URL("../core/adaptation.js", import.meta.url))).href;
    const configModuleUrl = pathToFileURL(fileURLToPath(new URL("../core/config.js", import.meta.url))).href;

    await Promise.all(sources.map((source, index) => new Promise<void>((resolve, reject) => {
      const worker = new Worker(
        `const { workerData } = require("node:worker_threads");
        Promise.all([import(workerData.adaptationModule), import(workerData.configModule)]).then(([adaptation, config]) => {
          const cfg = config.getConfig({ workspaceRoot: workerData.root, dataRoot: workerData.dataRoot, fsync: false });
          adaptation.proposeAdaptation(cfg, {
            kind: "workflow",
            value: "Use correction workflow " + workerData.index + ".",
            reason: "The user explicitly corrected the workflow.",
            source_event_id: workerData.eventId,
            source_session_id: workerData.sessionId,
          });
        }).then(() => {}, (error) => { throw error; });`,
        {
          eval: true,
          workerData: {
            adaptationModule: moduleUrl,
            configModule: configModuleUrl,
            root: ws.root,
            dataRoot: ws.config.dataRoot,
            eventId: source.event_id,
            sessionId: ledger.meta.id,
            index,
          },
        },
      );
      worker.once("error", reject);
      worker.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`worker exited ${code}`)));
    })));

    const candidates = listAdaptation(ws.config).candidates;
    assert.equal(candidates.length, 3);
    assert.equal(new Set(candidates.map((candidate) => candidate.id)).size, 3);
    assert.equal(getAdaptationStatus(ws.config).pending, 3);
  } finally {
    ws.cleanup();
  }
});
