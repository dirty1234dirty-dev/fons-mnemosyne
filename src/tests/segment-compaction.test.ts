import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRecorderManager } from "../recorder.js";
import { buildContext } from "../core/search.js";
import { listSegmentCompactions } from "../core/catalog.js";
import { getSession, listSessions, regenerateSessionMarkdown, startSession } from "../core/sessions.js";
import { isSegmentCompactionPayload } from "../core/segment.js";
import { sessionFile } from "../core/config.js";
import { startHttpServer } from "../server.js";
import { FonsMnemosyneClient } from "../client.js";
import { makeWorkspace } from "./helpers.js";

const CODING_TEXT = (
  "Please implement the TypeScript module refactor and add a unit test for the new API function in src/core/catalog.ts. "
).repeat(8);

const PRODUCT_TEXT = (
  "新增商品：無線耳機 X200，售價 2990 元，請更新商品規格、庫存與商品目錄，並確認品牌與型號。"
).repeat(4);

function testConfig(ws: ReturnType<typeof makeWorkspace>) {
  return {
    ...ws.config,
    segmentCompaction: true,
    segmentMinEvents: 3,
    segmentMinTokens: 40,
    segmentMinConfidence: 0.4,
    segmentProactiveTokens: 0,
    segmentProactiveEvents: 0,
  };
}

function recordSegment(recorder: NonNullable<ReturnType<ReturnType<typeof createRecorderManager>["get"]>>, prefix: string) {
  for (let index = 0; index < 3; index++) {
    recorder.record({
      type: "user_message",
      messageId: `${prefix}-user-${index}`,
      text: `${CODING_TEXT} Step ${index + 1}.`,
    });
    recorder.record({
      type: "assistant_output",
      messageId: `${prefix}-assistant-${index}`,
      text: `Decision: implemented step ${index + 1} and kept the change local. ${CODING_TEXT}`,
    });
  }
}

function compactions(config: ReturnType<typeof testConfig>, sessionId: string) {
  return getSession(config, sessionId).events.filter((event) => {
    if (event.type !== "compaction") return false;
    return isSegmentCompactionPayload(event.payload as Record<string, unknown>);
  });
}

test("automatic work-type switch compression is reversible and token-accounted", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-compaction-");
  try {
    const config = testConfig(ws);
    const manager = createRecorderManager(config, "test-provider");
    const recorder = manager.get("segment-session");
    assert.ok(recorder);
    recordSegment(recorder, "coding");
    assert.equal(compactions(config, listSessions(config)[0].id).length, 0);

    recorder.record({
      type: "user_message",
      messageId: "product-user-1",
      text: PRODUCT_TEXT,
    });
    const sessionId = listSessions(config)[0].id;
    const ledger = getSession(config, sessionId);
    const switches = compactions(config, sessionId);
    assert.equal(switches.length, 1, JSON.stringify(ledger.events.map((event) => event.type)));
    const payload = switches[0].payload as Record<string, unknown>;
    assert.equal(payload.trigger, "work_type_switch");
    assert.equal(payload.from_work_type, "coding");
    assert.equal(payload.to_work_type, "product");
    assert.equal(payload.reversible, true);
    assert.ok(Number(payload.tokens_after) < Number(payload.tokens_before));
    assert.ok(Number(payload.event_count) >= 6);
    assert.ok(Array.isArray(payload.event_ids) && payload.event_ids.length >= 6);
    assert.ok(Number(payload.tokens_before) > Number(payload.tokens_after));
    assert.ok(Number(payload.ratio) < 1);
    assert.match(String(payload.summary), /Deterministic segment summary/);
    assert.match(String(payload.summary), /Reversible/);
    assert.ok(String(payload.summary).includes("catalog.ts") || String(payload.summary).includes("TypeScript"));
    assert.ok(ledger.events.some((event) => event.event_id === (payload.event_ids as string[])[0]));

    const context = buildContext(config, "", { sessionId, budget: 6000, ensurePages: false });
    assert.match(context.markdown, /Compressed prior segment/);
    assert.match(context.markdown, /Coding/);
    assert.match(context.markdown, new RegExp(switches[0].event_id));
    assert.ok(
      context.event_ids.length <= 2,
      `pre-switch transcript was not replaced by the summary: ${context.event_ids.join(",")}`,
    );

    const listed = listSegmentCompactions(config, { sessionId });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].from_work_type, "coding");
    assert.equal(listed[0].to_work_type, "product");

    const beforeReplay = ledger.events.length;
    recorder.record({
      type: "user_message",
      messageId: "product-user-1",
      text: PRODUCT_TEXT,
    });
    assert.equal(getSession(config, sessionId).events.length, beforeReplay);

    const reloaded = createRecorderManager(config, "test-provider").get("segment-session");
    assert.ok(reloaded);
    reloaded.record({
      type: "assistant_output",
      messageId: "product-assistant-a",
      text: `Decision: keep the product catalog deterministic. ${PRODUCT_TEXT}`,
    });
    reloaded.record({
      type: "assistant_output",
      messageId: "product-assistant-b",
      text: `Decision: keep the product catalog deterministic. ${PRODUCT_TEXT}`,
    });
    reloaded.record({
      type: "user_message",
      messageId: "coding-user-after-reload",
      text: CODING_TEXT,
    });
    const afterReload = compactions(config, sessionId);
    assert.equal(afterReload.length, 2);
    const second = afterReload[1].payload as Record<string, unknown>;
    assert.equal(second.from_work_type, "product");
    assert.equal(second.to_work_type, "coding");
  } finally {
    ws.cleanup();
  }
});

test("short, general, and same-type messages never trigger switch compression", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-guards-");
  try {
    const config = testConfig(ws);
    const manager = createRecorderManager(config, "test-provider");
    const recorder = manager.get("guard-session");
    assert.ok(recorder);
    recordSegment(recorder, "coding");
    const sessionId = listSessions(config)[0].id;
    for (const [index, text] of ["ok", "謝謝", "continue", "好"].entries()) {
      recorder.record({
        type: "user_message",
        messageId: `short-${index}`,
        text,
      });
    }
    recorder.record({
      type: "user_message",
      messageId: "coding-same-type",
      text: `${CODING_TEXT} Continue the same coding task.`,
    });
    assert.equal(compactions(config, sessionId).length, 0);
  } finally {
    ws.cleanup();
  }
});

test("switch compression can be disabled", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-disabled-");
  try {
    const config = { ...testConfig(ws), segmentCompaction: false };
    const manager = createRecorderManager(config, "test-provider");
    const recorder = manager.get("disabled-session");
    assert.ok(recorder);
    recordSegment(recorder, "coding");
    recorder.record({
      type: "user_message",
      messageId: "product-user",
      text: PRODUCT_TEXT,
    });
    const sessionId = listSessions(config)[0].id;
    assert.equal(compactions(config, sessionId).length, 0);
  } finally {
    ws.cleanup();
  }
});

test("HTTP records compress a work-type switch and skip deduped replays", async () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-http-");
  const token = "test-token-0123456789abcdef";
  const config = testConfig(ws);
  const server = await startHttpServer(config, { token, port: 0 });
  const client = new FonsMnemosyneClient({ baseUrl: `http://127.0.0.1:${server.port}`, token });
  try {
    const started = await client.startSession({ title: "HTTP switch" });
    for (let index = 0; index < 3; index++) {
      await client.record({ session_id: started.id, type: "user.message", content: `${CODING_TEXT} Step ${index + 1}.` });
      await client.record({ session_id: started.id, type: "assistant.message", content: `Decision: implemented step ${index + 1}. ${CODING_TEXT}` });
    }
    assert.equal(compactions(config, started.id).length, 0);

    const switched = await client.record({ session_id: started.id, type: "user.message", content: PRODUCT_TEXT, dedupe_key: "http-product-1" });
    assert.equal(switched.duplicate, false);
    const switches = compactions(config, started.id);
    assert.equal(switches.length, 1);
    const payload = switches[0].payload as Record<string, unknown>;
    assert.equal(payload.from_work_type, "coding");
    assert.equal(payload.to_work_type, "product");
    assert.equal(payload.reversible, true);

    const before = getSession(config, started.id).events.length;
    const replay = await client.record({ session_id: started.id, type: "user.message", content: PRODUCT_TEXT, dedupe_key: "http-product-1" });
    assert.equal(replay.duplicate, true);
    assert.equal(getSession(config, started.id).events.length, before);
    assert.equal(compactions(config, started.id).length, 1);
  } finally {
    await server.close();
    ws.cleanup();
  }
});

test("CLI record compresses a work-type switch and skips --dedupe replays", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-cli-");
  try {
    const config = testConfig(ws);
    const session = startSession(config, { title: "CLI switch" });
    const cli = (...args: string[]) =>
      execFileSync(process.execPath, [fileURLToPath(new URL("../cli.js", import.meta.url)), "record", ...args, "--session", session.meta.id], {
        cwd: ws.root,
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: config.dataRoot,
          FONS_MNEMOSYNE_DISABLE: "0",
          FONS_MNEMOSYNE_SNAPSHOT: "0",
          FONS_MNEMOSYNE_SEGMENT_COMPACTION: "1",
          FONS_MNEMOSYNE_SEGMENT_MIN_EVENTS: "3",
          FONS_MNEMOSYNE_SEGMENT_MIN_TOKENS: "40",
          FONS_MNEMOSYNE_SEGMENT_MIN_CONFIDENCE: "0.4",
        },
        encoding: "utf8",
      });
    for (let index = 0; index < 3; index++) {
      cli("user", `${CODING_TEXT} Step ${index + 1}.`);
      cli("assistant", `Decision: implemented step ${index + 1}. ${CODING_TEXT}`);
    }
    assert.equal(compactions(config, session.meta.id).length, 0);

    cli("user", PRODUCT_TEXT, "--dedupe", "cli-product-1");
    const switches = compactions(config, session.meta.id);
    assert.equal(switches.length, 1);
    const payload = switches[0].payload as Record<string, unknown>;
    assert.equal(payload.from_work_type, "coding");
    assert.equal(payload.to_work_type, "product");
    assert.ok(Number(payload.tokens_after) < Number(payload.tokens_before));

    const before = getSession(config, session.meta.id).events.length;
    cli("user", PRODUCT_TEXT, "--dedupe", "cli-product-1");
    assert.equal(getSession(config, session.meta.id).events.length, before);
    assert.equal(compactions(config, session.meta.id).length, 1);
  } finally {
    ws.cleanup();
  }
});

test("proactive token threshold compacts a same-type segment before the next user message", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-proactive-tokens-");
  try {
    const config = {
      ...testConfig(ws),
      segmentProactiveTokens: 1200,
      segmentProactiveEvents: 0,
    };
    const manager = createRecorderManager(config, "test-provider");
    const recorder = manager.get("proactive-token-session");
    assert.ok(recorder);
    recordSegment(recorder, "coding");
    const sessionId = listSessions(config)[0].id;
    assert.equal(compactions(config, sessionId).length, 0);

    recorder.record({
      type: "user_message",
      messageId: "coding-next-turn",
      text: `${CODING_TEXT} Continue the same coding task.`,
    });
    const triggered = compactions(config, sessionId);
    assert.equal(triggered.length, 1);
    const payload = triggered[0].payload as Record<string, unknown>;
    assert.equal(payload.trigger, "proactive_size");
    assert.equal(payload.reason, "proactive_size");
    assert.equal(payload.proactive_reason, "tokens");
    assert.equal(payload.from_work_type, "coding");
    assert.equal(payload.to_work_type, "coding");
    assert.equal(payload.work_type, "coding");
    assert.equal(payload.reversible, true);
    assert.ok(Number(payload.tokens_before) >= 1200);
    assert.ok(Number(payload.tokens_after) < Number(payload.tokens_before));
    assert.ok(Array.isArray(payload.event_ids) && payload.event_ids.length >= 6);
    assert.match(String(payload.summary), /Deterministic segment summary/);
    assert.match(String(payload.summary), /Coding/);
    assert.doesNotMatch(String(payload.summary), / → /);

    const listed = listSegmentCompactions(config, { sessionId });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].trigger, "proactive_size");
    assert.equal(listed[0].proactive_reason, "tokens");

    const context = buildContext(config, "", { sessionId, budget: 6000, ensurePages: false });
    assert.match(context.markdown, /Compressed prior segment/);
    assert.match(context.markdown, /Trigger: Proactive size \(tokens\)/);
    assert.match(context.markdown, /Work type: Coding/);
    assert.match(context.markdown, new RegExp(triggered[0].event_id));

    regenerateSessionMarkdown(config, sessionId);
    const markdown = fs.readFileSync(sessionFile(config, sessionId, "session.md"), "utf8");
    assert.match(markdown, /Compressed prior segment/);
    assert.match(markdown, /Proactive size \(tokens\)/);
    assert.match(markdown, /Source events:/);
  } finally {
    ws.cleanup();
  }
});

test("proactive event budget compacts on recorder idle and thresholds can be disabled", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-proactive-idle-");
  const wsDisabled = makeWorkspace("fons-mnemosyne-segment-proactive-off-");
  try {
    const config = {
      ...testConfig(ws),
      segmentProactiveTokens: 0,
      segmentProactiveEvents: 6,
    };
    const manager = createRecorderManager(config, "test-provider");
    const recorder = manager.get("proactive-idle-session");
    assert.ok(recorder);
    recordSegment(recorder, "coding");
    const sessionId = listSessions(config)[0].id;
    assert.equal(compactions(config, sessionId).length, 0);

    recorder.idle();
    const triggered = compactions(config, sessionId);
    assert.equal(triggered.length, 1);
    const payload = triggered[0].payload as Record<string, unknown>;
    assert.equal(payload.trigger, "proactive_size");
    assert.equal(payload.proactive_reason, "events");
    assert.ok(Number(payload.tokens_after) < Number(payload.tokens_before));

    const idleContext = buildContext(config, "", { sessionId, budget: 6000, ensurePages: false });
    assert.match(idleContext.markdown, /Compressed prior segment/);
    assert.match(idleContext.markdown, /Proactive size \(events\)/);
    assert.match(idleContext.markdown, new RegExp(triggered[0].event_id));
    for (const sourceId of payload.event_ids as string[]) {
      assert.equal(idleContext.event_ids.includes(sourceId), false);
    }
    assert.ok(
      idleContext.event_ids.length <= 2 &&
        idleContext.event_ids.every(
          (id) => id === triggered[0].event_id || !(payload.event_ids as string[]).includes(id),
        ),
      `idle compaction still replayed pre-compaction transcript: ${idleContext.event_ids.join(",")}`,
    );

    recorder.idle();
    assert.equal(compactions(config, sessionId).length, 1);

    const disabled = {
      ...testConfig(wsDisabled),
      segmentProactiveTokens: 0,
      segmentProactiveEvents: 0,
    };
    const disabledManager = createRecorderManager(disabled, "test-provider");
    const disabledRecorder = disabledManager.get("proactive-disabled-session");
    assert.ok(disabledRecorder);
    recordSegment(disabledRecorder, "coding");
    disabledRecorder.idle();
    const disabledSessionId = listSessions(disabled)[0].id;
    assert.equal(compactions(disabled, disabledSessionId).length, 0);
  } finally {
    ws.cleanup();
    wsDisabled.cleanup();
  }
});

test("work-type switch takes precedence when both switch and proactive thresholds match", () => {
  const ws = makeWorkspace("fons-mnemosyne-segment-proactive-precedence-");
  try {
    const config = {
      ...testConfig(ws),
      segmentProactiveTokens: 1200,
      segmentProactiveEvents: 6,
    };
    const manager = createRecorderManager(config, "test-provider");
    const recorder = manager.get("proactive-precedence-session");
    assert.ok(recorder);
    recordSegment(recorder, "coding");
    recorder.record({
      type: "user_message",
      messageId: "product-precedence",
      text: PRODUCT_TEXT,
    });
    const sessionId = listSessions(config)[0].id;
    const triggered = compactions(config, sessionId);
    assert.equal(triggered.length, 1);
    const payload = triggered[0].payload as Record<string, unknown>;
    assert.equal(payload.trigger, "work_type_switch");
    assert.equal(payload.from_work_type, "coding");
    assert.equal(payload.to_work_type, "product");
    assert.equal(payload.proactive_reason, undefined);
  } finally {
    ws.cleanup();
  }
});
