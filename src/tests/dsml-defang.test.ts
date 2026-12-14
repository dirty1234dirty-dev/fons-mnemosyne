import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeWorkspace } from "./helpers.js";
import { createRecorderManager } from "../recorder.js";
import { findByExternalId, getSession, regenerateSessionMarkdown } from "../core/sessions.js";
import { sessionFile } from "../core/config.js";
import { buildHybridMemory } from "../core/memory.js";
import { buildContext } from "../core/search.js";
import { renderRecoveryMarkdown } from "../core/markdown.js";

test("leaked tool-call markup stays in the ledger but is defanged in every prompt-facing view", () => {
  const ws = makeWorkspace("fons-mnemosyne-dsml-defang-");
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("dsml-session");
    assert.ok(recorder);

    const leakedText =
      'Running the build output check now.</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
    const leakedReasoning =
      '<｜DSML｜invoke name="Bash">\n<｜DSML｜parameter name="command" string="true">ls</｜DSML｜parameter>\n</｜DSML｜invoke>';
    recorder.record({
      type: "user_message",
      messageId: "dsml-user",
      text: "check the build output",
    });
    recorder.record({
      type: "assistant_output",
      messageId: "dsml-assistant",
      partId: "dsml-assistant-text",
      text: leakedText,
    });
    recorder.record({
      type: "assistant_reasoning",
      messageId: "dsml-assistant",
      partId: "dsml-assistant-reasoning",
      text: leakedReasoning,
    });
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    regenerateSessionMarkdown(ws.config, ledger.meta.id);

    const rawLedger = fs.readFileSync(
      sessionFile(ws.config, ledger.meta.id, "events.jsonl"),
      "utf8",
    );
    assert.match(rawLedger, /DSML/);
    assert.match(rawLedger, /parameter name=/);

    const sessionMarkdown = fs.readFileSync(
      sessionFile(ws.config, ledger.meta.id, "session.md"),
      "utf8",
    );
    assert.doesNotMatch(sessionMarkdown, /DSML/i);
    assert.match(sessionMarkdown, /\[redacted tool-call markup\]/);

    const fresh = getSession(ws.config, ledger.meta.id);
    const recovery = renderRecoveryMarkdown(ws.config, fresh.meta, fresh.events);
    assert.doesNotMatch(recovery, /DSML/i);
    assert.match(recovery, /\[redacted tool-call markup\]/);

    const compaction = recorder.compactionContext();
    assert.doesNotMatch(compaction, /DSML/i);
    assert.match(compaction, /\[redacted tool-call markup\]/);

    const hybrid = buildHybridMemory(ws.config, "", { sessionId: ledger.meta.id });
    assert.doesNotMatch(hybrid.markdown, /DSML/i);
    assert.doesNotMatch(JSON.stringify(hybrid.sections), /DSML/i);
    assert.match(hybrid.markdown, /\[redacted tool-call markup\]/);

    const context = buildContext(ws.config, "", { sessionId: ledger.meta.id });
    assert.doesNotMatch(context.markdown, /DSML/i);
    assert.match(context.markdown, /\[redacted tool-call markup\]/);
  } finally {
    ws.cleanup();
  }
});
