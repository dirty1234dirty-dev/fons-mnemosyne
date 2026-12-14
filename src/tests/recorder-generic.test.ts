import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfig, sessionFile } from "../core/config.js";
import { RecordingDisabledError, SessionLedger } from "../core/ledger.js";
import { findByExternalId, getSession } from "../core/sessions.js";
import type { AppendEventOptions, FonsConfig, FonsEvent } from "../core/types.js";
import { createRecorderManager } from "../recorder.js";
import { makeWorkspace } from "./helpers.js";

function eventPayload(event: FonsEvent): Record<string, unknown> {
  assert.ok(event.payload && typeof event.payload === "object" && !Array.isArray(event.payload));
  return event.payload as Record<string, unknown>;
}

function readPersistedText(config: FonsConfig): string {
  const chunks: string[] = [];
  const visit = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) chunks.push(fs.readFileSync(full).toString("utf8"));
    }
  };
  visit(config.dataRoot);
  return chunks.join("\n");
}

function assertNoCanaries(config: FonsConfig, canaries: Record<string, string>): void {
  const persisted = readPersistedText(config);
  const leaked = Object.entries(canaries)
    .filter(([, canary]) => persisted.includes(canary))
    .map(([label]) => label)
    .sort();
  assert.deepEqual(leaked, [], "raw canaries persisted");
}

function hasRedactionMarker(event: FonsEvent): boolean {
  const serialized = JSON.stringify(event.payload) ?? "";
  return serialized.includes("[REDACTED]") || serialized.includes("[REDACTED_PRIVATE_FILE]");
}

function removeDirectoryLink(link: string): void {
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return;
    if (process.platform === "win32") fs.rmdirSync(link);
    else fs.unlinkSync(link);
  } catch {
    // Best-effort cleanup for an unsupported or already removed link.
  }
}

test("recorder identities are source-scoped instead of OpenCode-specific", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-generic-source-");
  try {
    const manager = createRecorderManager(ws.config);
    const generic = manager.get("shared-provider-session", { source: "generic" });
    const fake = manager.get("shared-provider-session", { source: "fake-provider" });

    assert.ok(generic);
    assert.ok(fake);
    assert.notEqual(generic, fake);
    assert.equal(generic.sourceSessionID, "shared-provider-session");
    assert.equal(fake.sourceSessionID, "shared-provider-session");
    assert.equal(generic.externalId, "generic:shared-provider-session");
    assert.equal(fake.externalId, "fake-provider:shared-provider-session");
    assert.equal(manager.getLast(), fake);
    assert.equal(manager.lastRecorderKey, "fake-provider:shared-provider-session");
    assert.equal(
      findByExternalId(ws.config, generic.externalId)?.meta.external_id,
      generic.externalId,
    );
    assert.equal(
      findByExternalId(ws.config, fake.externalId)?.meta.external_id,
      fake.externalId,
    );
  } finally {
    ws.cleanup();
  }
});

test("generic record covers commands, todos, compaction, errors, and hybrid context", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-generic-categories-");
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("category-session");
    assert.ok(recorder);
    recorder.record({
      type: "user_message",
      messageId: "category-user",
      text: "verify generic categories",
    });
    recorder.record({
      type: "command",
      name: "test",
      arguments: "unit",
      output: "all green",
      exitCode: 0,
      callId: "command-call",
    });
    recorder.record({
      type: "todo",
      todos: [{ id: "todo-1", content: "verify generic categories", status: "completed" }],
    });
    recorder.record({ type: "compaction", reason: "test compaction", context: "preserve this" });
    recorder.record({ type: "session_error", error: "recoverable session canary" });
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const command = ledger.events.find((event) => event.type === "note" && eventPayload(event).kind === "command");
    const todo = ledger.events.find((event) => event.type === "note" && eventPayload(event).kind === "todos");
    assert.equal(eventPayload(command as FonsEvent).output, "all green");
    assert.equal(eventPayload(command as FonsEvent).exit_code, 0);
    assert.deepEqual(eventPayload(todo as FonsEvent).todos, [
      { id: "todo-1", content: "verify generic categories", status: "completed" },
    ]);
    assert.equal(eventPayload(ledger.events.find((event) => event.type === "compaction") as FonsEvent).context, "preserve this");
    assert.match(String(eventPayload(ledger.events.find((event) => event.type === "error") as FonsEvent).message), /recoverable session canary/);
    const context = recorder.compactionContext();
    assert.match(context, /# Hybrid memory/);
    assert.match(context, /Graph provenance/);
  } finally {
    ws.cleanup();
  }
});

test("disabled recorder manager fails before creating storage", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-recorder-disabled-"));
  try {
    const config = getConfig({
      workspaceRoot: root,
      dataRoot: path.join(root, ".fons-mnemosyne"),
      disabled: true,
      fsync: false,
    });
    assert.throws(() => createRecorderManager(config), RecordingDisabledError);
    assert.equal(fs.existsSync(config.dataRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("structured record persists provider output and actual file bodies with system timestamps", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-generic-record-");
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("structured-session");
    assert.ok(recorder);

    const sourceCreatedAt = new Date(Date.now() - 86_400_000).toISOString();
    const assistantInput = {
      type: "assistant_output" as const,
      messageId: "fake-message-output",
      partId: "fake-part-output",
      text: "structured assistant canary",
      sourceCreatedAt,
      // A provider cannot override ledger metadata, even if it sends extra fields.
      ts_utc: sourceCreatedAt,
    };
    recorder.record(assistantInput);
    recorder.record({
      type: "assistant_reasoning",
      messageId: "fake-message-output",
      partId: "fake-part-reasoning",
      text: "structured reasoning canary",
      sourceCreatedAt,
    });
    recorder.record({
      type: "user_message",
      messageId: "fake-message-user",
      text: "structured user canary",
      sourceCreatedAt,
    });
    recorder.record({
      type: "tool_call",
      callId: "fake-call-success",
      tool: "fake-tool",
      input: { value: "call canary" },
      sourceCreatedAt,
    });
    recorder.record({
      type: "tool_result",
      callId: "fake-call-success",
      tool: "fake-tool",
      output: "result canary",
      sourceCompletedAt: sourceCreatedAt,
    });
    recorder.record({
      type: "tool_call",
      callId: "fake-call-error",
      tool: "fake-tool",
      input: { value: "error call canary" },
    });
    recorder.record({
      type: "tool_error",
      callId: "fake-call-error",
      tool: "fake-tool",
      error: "tool error canary",
    });
    recorder.record({
      type: "file_add",
      path: "generic-added.txt",
      content: "added first line\nadded second line\n",
    });
    recorder.record({
      type: "file_modify",
      path: "generic-modified.txt",
      before: "old body\n",
      after: "new body\nadded detail\n",
    });
    recorder.record({
      type: "file_delete",
      path: "generic-deleted.txt",
      before: "deleted body\n",
    });
    recorder.record({
      type: "checkpoint",
      note: "structured generic checkpoint",
    });
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const assistant = ledger.events.find((event) => event.type === "assistant.message");
    assert.ok(assistant);
    assert.equal(eventPayload(assistant).text, "structured assistant canary");
    assert.equal(eventPayload(assistant).source_created_at, sourceCreatedAt);
    assert.equal("created_at" in eventPayload(assistant), false);
    assert.notEqual(assistant.ts_utc, sourceCreatedAt);

    const fileEvents = ledger.events.filter((event) => event.type === "file.edit");
    assert.equal(fileEvents.length, 3);
    const added = eventPayload(fileEvents[0]);
    const modified = eventPayload(fileEvents[1]);
    const deleted = eventPayload(fileEvents[2]);
    assert.equal(added.after_content, "added first line\nadded second line\n");
    assert.match(String(added.diff), /\+added second line/);
    assert.equal(modified.before_content, "old body\n");
    assert.equal(modified.after_content, "new body\nadded detail\n");
    assert.match(String(modified.diff), /-old body/);
    assert.match(String(modified.diff), /\+added detail/);
    assert.equal(deleted.before_content, "deleted body\n");
    assert.match(String(deleted.diff), /-deleted body/);

    for (const [index, event] of ledger.events.entries()) {
      assert.match(event.ts_utc, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.ok(Number.isFinite(Date.parse(event.ts_utc)));
      assert.equal(event.seq, index + 1);
      assert.match(event.event_id, /^evt_/);
      assert.ok(event.hash.length > 0);
      if (event.dedupe_key) {
        assert.equal(event.dedupe_key.startsWith("fake-provider:"), true);
      }
    }

    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const markdownFile = sessionFile(ws.config, ledger.meta.id, "session.md");
    assert.equal(fs.existsSync(pagesFile), true);
    assert.ok(fs.readFileSync(pagesFile, "utf8").trim().split("\n").length > 0);
    const markdown = fs.readFileSync(markdownFile, "utf8");
    assert.match(markdown, /structured assistant canary/);
    assert.match(markdown, /generic-modified\.txt/);
    assert.match(markdown, /added detail/);

    const closed = recorder.close({ reason: "fake provider test close" });
    assert.equal(closed.session.status, "closed");
    const closedLedger = getSession(ws.config, ledger.meta.id);
    assert.equal(closedLedger.lastEvent()?.type, "session.end");
    assert.match(fs.readFileSync(markdownFile, "utf8"), /session end/);
  } finally {
    ws.cleanup();
  }
});

test("failed appends do not poison recorder dedupe state", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-retry-");
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("retry-session");
    assert.ok(recorder);
    const originalAppend = SessionLedger.prototype.append;
    let failures = 1;
    t.mock.method(SessionLedger.prototype, "append", function (
      this: SessionLedger,
      type: Parameters<typeof originalAppend>[0],
      payload: Parameters<typeof originalAppend>[1],
      options: AppendEventOptions = {},
    ) {
      if (failures > 0 && type === "user.message") {
        failures--;
        throw new Error("transient append failure");
      }
      return originalAppend.call(this, type, payload, options);
    });
    const input = {
      type: "user_message" as const,
      messageId: "retry-message",
      text: "retry-canary",
    };
    assert.throws(() => recorder.record(input), /transient append failure/);
    recorder.record(input);
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const messages = ledger.events.filter(
      (event) => event.type === "user.message" && eventPayload(event).message_id === "retry-message",
    );
    assert.equal(messages.length, 1);
    assert.equal(eventPayload(messages[0]).text, "retry-canary");
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("watcher records every real transition and an uncached deletion", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-watcher-");
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("watcher-session");
    assert.ok(recorder);
    const watched = path.join(ws.root, "watched.txt");
    fs.writeFileSync(watched, "A", "utf8");
    recorder.onFileEdited(watched);
    fs.writeFileSync(watched, "B", "utf8");
    recorder.onFileEdited(watched);
    fs.writeFileSync(watched, "A", "utf8");
    recorder.onFileEdited(watched);
    fs.writeFileSync(watched, "B", "utf8");
    recorder.onFileEdited(watched);

    const neverSeen = path.join(ws.root, "never-seen.txt");
    recorder.onFileEdited(neverSeen);
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const changes = ledger.events.filter(
      (event) => event.type === "file.changed" && eventPayload(event).path === "watched.txt",
    );
    assert.deepEqual(
      changes.map((event) => eventPayload(event).change),
      ["added", "modified", "modified", "modified"],
    );
    assert.deepEqual(
      changes.map((event) => eventPayload(event).content),
      ["A", "B", "A", "B"],
    );
    const deletion = ledger.events.find(
      (event) => event.type === "file.changed" && eventPayload(event).path === "never-seen.txt",
    );
    assert.ok(deletion);
    assert.equal(eventPayload(deletion).change, "deleted");
    assert.match(String(eventPayload(deletion).content_omitted), /deleted before/);
  } finally {
    ws.cleanup();
  }
});

test("recorder does not record linked workspace paths or external target contents", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-linked-paths-");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-recorder-linked-outside-"));
  const link = path.join(ws.root, "linked");
  const externalCanary = "FAKE_EXTERNAL_TARGET_CANARY_7c2f";
  try {
    fs.writeFileSync(path.join(outside, "outside.txt"), externalCanary, "utf8");
    if (process.platform === "win32") fs.symlinkSync(outside, link, "junction");
    else fs.symlinkSync(outside, link, "dir");

    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("linked-session");
    assert.ok(recorder);
    const linkedFile = path.join(link, "outside.txt");

    assert.throws(
      () => recorder.record({ type: "file_add", path: linkedFile, content: externalCanary }),
      /linked workspace path/,
    );
    recorder.onFileEdited(linkedFile);
    const args = { filePath: linkedFile, content: externalCanary };
    recorder.beforeTool("write", "linked-call", args);
    recorder.afterTool("write", "linked-call", args, { output: externalCanary });
    const readArgs = { filePath: linkedFile };
    recorder.beforeTool("read", "linked-read-call", readArgs);
    recorder.afterTool("read", "linked-read-call", readArgs, { output: externalCanary });
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const recordedLinkedPath = ledger.events.some((event) => {
      if (event.type !== "file.edit" && event.type !== "file.changed") return false;
      const recorded = eventPayload(event).path;
      return typeof recorded === "string" && recorded.replace(/\\/g, "/") === "linked/outside.txt";
    });
    const persisted = readPersistedText(ws.config);
    const leaked = persisted.includes(externalCanary);
    assert.deepEqual(
      { recordedLinkedPath, leaked },
      { recordedLinkedPath: false, leaked: false },
      "linked workspace path or external contents persisted",
    );
  } finally {
    removeDirectoryLink(link);
    fs.rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    ws.cleanup();
  }
});

test("recorder suppresses private files across watcher, file, and tool operations", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-private-paths-");
  const privateFiles = [
    { label: "env", relative: ".env", canary: "FAKE_PRIVATE_ENV_BODY_31aa" },
    { label: "env-local", relative: "config/.env.local", canary: "FAKE_PRIVATE_ENV_LOCAL_BODY_31aa" },
    { label: "opencode", relative: "opencode.json", canary: "FAKE_PRIVATE_OPENCODE_BODY_31aa" },
    { label: "opencode-backup", relative: "opencode.json.backup", canary: "FAKE_PRIVATE_OPENCODE_BACKUP_BODY_31aa" },
    { label: "readme", relative: "READMe", canary: "FAKE_PRIVATE_README_BODY_31aa" },
    { label: "credentials", relative: "credentials.json", canary: "FAKE_PRIVATE_CREDENTIALS_BODY_31aa" },
    { label: "secrets", relative: "secrets.yaml", canary: "FAKE_PRIVATE_SECRETS_BODY_31aa" },
    { label: "ssh-key", relative: ".ssh/id_ed25519", canary: "FAKE_PRIVATE_SSH_KEY_BODY_31aa" },
    { label: "pem", relative: "certs/private.pem", canary: "FAKE_PRIVATE_PEM_BODY_31aa" },
    { label: "key", relative: "certs/signing.key", canary: "FAKE_PRIVATE_KEY_BODY_31aa" },
  ];
  try {
    for (const file of privateFiles) {
      const absolute = path.join(ws.root, file.relative);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, file.canary, "utf8");
    }

    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("private-paths-session");
    assert.ok(recorder);
    for (const [index, file] of privateFiles.entries()) {
      recorder.onFileEdited(path.join(ws.root, file.relative));
      const recorded = recorder.record({ type: "file_add", path: file.relative, content: file.canary });
      assert.equal(recorded === null, true, "private file record was not suppressed");
      const callId = `private-call-${index}`;
      const args = { filePath: file.relative, content: file.canary };
      recorder.beforeTool("write", callId, args);
      recorder.afterTool("write", callId, args, {
        output: file.canary,
        title: file.canary,
        metadata: { nested: [file.canary] },
      });
      const readId = `private-read-${index}`;
      const readArgs = { filePath: file.relative };
      recorder.beforeTool("read", readId, readArgs);
      recorder.afterTool("read", readId, readArgs, { output: file.canary });
    }
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const privatePaths = new Set(privateFiles.map((file) => file.relative));
    const recordedPrivatePaths = ledger.events.filter((event) => {
      if (event.type !== "file.edit" && event.type !== "file.changed") return false;
      const recorded = eventPayload(event).path;
      return typeof recorded === "string" && privatePaths.has(recorded);
    });
    assert.equal(recordedPrivatePaths.length, 0, "private paths recorded");
    assert.equal(
      ledger.events.some((event) => event.type === "tool.call" && hasRedactionMarker(event)),
      true,
      "private tool calls were not marked redacted",
    );
    assertNoCanaries(
      ws.config,
      Object.fromEntries(privateFiles.map((file) => [file.label, file.canary])),
    );
  } finally {
    ws.cleanup();
  }
});

test("recorder treats generic path aliases and external paths as private", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-path-aliases-");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-recorder-external-private-"));
  const canary = "FAKE_EXTERNAL_PRIVATE_BODY_47c2";
  try {
    fs.writeFileSync(path.join(ws.root, ".env"), canary, "utf8");
    const externalFile = path.join(outside, ".env");
    fs.writeFileSync(externalFile, canary, "utf8");
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("path-aliases-session");
    assert.ok(recorder);
    const cases = [
      { key: "path", value: ".env" },
      { key: "file", value: ".env" },
      { key: "paths", value: [".env"] },
      { key: "path", value: externalFile },
    ];
    for (const [index, entry] of cases.entries()) {
      const callId = `alias-call-${index}`;
      const input = { [entry.key]: entry.value };
      const call = recorder.record({ type: "tool_call", tool: "custom-tool", callId, input });
      const result = recorder.record({
        type: "tool_result",
        tool: "custom-tool",
        callId,
        output: canary,
        title: canary,
      });
      assert.equal(hasRedactionMarker(call as FonsEvent), true, `${entry.key} call was not redacted`);
      assert.equal(hasRedactionMarker(result as FonsEvent), true, `${entry.key} result was not redacted`);
    }
    const ordinary = recorder.record({
      type: "tool_call",
      tool: "custom-tool",
      callId: "ordinary-path-call",
      input: { path: "src/index.ts" },
    });
    assert.equal(hasRedactionMarker(ordinary as FonsEvent), false, "ordinary path was over-redacted");
    recorder.flush();
    assertNoCanaries(ws.config, { external: canary });
  } finally {
    fs.rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    ws.cleanup();
  }
});

test("recorder restores private-call suppression and handles missing call records", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-private-restart-");
  const canary = "FAKE_PRIVATE_RESTART_BODY_58d3";
  const publicBody = "FAKE_PUBLIC_RESTART_BODY_58d3";
  try {
    fs.writeFileSync(path.join(ws.root, ".env"), canary, "utf8");
    fs.writeFileSync(path.join(ws.root, "public.txt"), publicBody, "utf8");
    const firstManager = createRecorderManager(ws.config, "fake-provider");
    const first = firstManager.get("private-restart-session");
    assert.ok(first);
    const args = { filePath: ".env" };
    first.beforeTool("read", "restart-call", args);
    first.record({
      type: "tool_call",
      tool: "read",
      callId: "safe-restart-call",
      input: { filePath: "public.txt" },
    });
    first.flush();
    firstManager.dispose();

    const secondManager = createRecorderManager(ws.config, "fake-provider");
    const second = secondManager.get("private-restart-session");
    assert.ok(second);
    second.afterTool("read", "restart-call", args, { output: canary, title: canary });
    second.afterTool("read", "missing-call", args, {
      output: canary,
      title: canary,
      metadata: { nested: canary },
    });
    second.record({
      type: "tool_result",
      tool: "read",
      callId: "generic-missing-result",
      output: canary,
      title: canary,
      metadata: { nested: canary },
    });
    second.record({
      type: "tool_result",
      tool: "read",
      callId: "generic-empty-input",
      input: {},
      output: canary,
    });
    second.record({
      type: "tool_error",
      tool: "read",
      callId: "generic-missing-error",
      error: canary,
      metadata: { nested: canary },
    });
    second.record({
      type: "tool_result",
      tool: "read",
      callId: "safe-restart-call",
      output: publicBody,
      title: "public.txt",
    });
    second.record({
      type: "tool_result",
      tool: "read",
      callId: "generic-public-result",
      input: { filePath: "public.txt" },
      output: publicBody,
      title: "public.txt",
    });
    second.flush();

    const ledger = findByExternalId(ws.config, second.externalId);
    assert.ok(ledger);
    const results = ledger.events.filter((event) => event.type === "tool.result");
    assert.equal(results.length, 6);
    for (const callId of ["restart-call", "missing-call", "generic-missing-result", "generic-empty-input"]) {
      const event = results.find((entry) => eventPayload(entry).call_id === callId);
      assert.ok(event, `missing result for ${callId}`);
      assert.equal(hasRedactionMarker(event), true, `private result leaked for ${callId}`);
    }
    for (const callId of ["safe-restart-call", "generic-public-result"]) {
      const event = results.find((entry) => eventPayload(entry).call_id === callId);
      assert.ok(event, `missing result for ${callId}`);
      assert.equal(eventPayload(event).output, publicBody);
      assert.equal(hasRedactionMarker(event), false, `public result was over-redacted for ${callId}`);
    }
    const errors = ledger.events.filter((event) => event.type === "tool.error");
    assert.equal(errors.length, 1);
    assert.equal(hasRedactionMarker(errors[0]), true);
    assertNoCanaries(ws.config, { privateRestart: canary });
  } finally {
    ws.cleanup();
  }
});

test("recorder redacts private and credential-shaped streamed patch notes", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-patch-privacy-");
  const canaries = {
    filename: "FAKE_PATCH_FILENAME_CANARY_69e4",
    hash: "FAKE_PATCH_HASH_CANARY_69e4",
  };
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("patch-privacy-session");
    assert.ok(recorder);
    recorder.onPart({
      type: "patch",
      id: "private-patch",
      messageID: "private-patch-message",
      hash: "private-hash",
      files: [".env", "public.txt"],
    });
    recorder.onPart({
      type: "patch",
      id: "safe-patch",
      messageID: "safe-patch-message",
      hash: `token=${canaries.hash}`,
      files: [`password=${canaries.filename}`],
    });
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const notes = ledger.events.filter(
      (event) => event.type === "note" && eventPayload(event).kind === "patch",
    );
    assert.equal(notes.length, 2);
    assert.deepEqual(eventPayload(notes[0]).files, ["[REDACTED_PRIVATE_FILE]"]);
    assert.equal(JSON.stringify(eventPayload(notes[0])).includes(".env"), false);
    assert.equal(JSON.stringify(eventPayload(notes[0])).includes("public.txt"), false);
    assert.equal(hasRedactionMarker(notes[1]), true);
    assertNoCanaries(ws.config, canaries);
  } finally {
    ws.cleanup();
  }
});

test("recorder recursively redacts credential-shaped tool inputs, outputs, and errors", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-redaction-");
  const canaries = {
    bearer: "FAKE_BEARER_TOKEN_CANARY_82bd",
    authorizationBasic: "FAKE_BASIC_AUTH_CANARY_82bd",
    apiKey: "FAKE_API_KEY_CANARY_82bd",
    password: "FAKE_PASSWORD_CANARY_82bd",
    secret: "FAKE_SECRET_CANARY_82bd",
    secretAssignment: "FAKE_SECRET_ASSIGNMENT_CANARY_82bd",
    clientSecret: "FAKE_CLIENT_SECRET_CANARY_82bd",
    quotedClientSecret: "FAKE_QUOTED_CLIENT_SECRET_CANARY_82bd",
    quotedApiKey: "FAKE_QUOTED_API_KEY_CANARY_82bd",
    accessToken: "FAKE_ACCESS_TOKEN_CANARY_82bd",
    urlUsername: "FAKE_URL_USER_CANARY_82bd",
    urlPassword: "FAKE_URL_PASSWORD_CANARY_82bd",
    queryToken: "FAKE_QUERY_TOKEN_CANARY_82bd",
    queryApiKey: "FAKE_QUERY_API_KEY_CANARY_82bd",
    querySignature: "FAKE_QUERY_SIGNATURE_CANARY_82bd",
    queryPassword: "FAKE_QUERY_PASSWORD_CANARY_82bd",
    querySecret: "FAKE_QUERY_SECRET_CANARY_82bd",
    queryCredential: "FAKE_QUERY_CREDENTIAL_CANARY_82bd",
    awsAccessKey: "AKIAFAKECANARY123456",
    stripeKey: "sk_test_FAKE_CANARY_1234567890",
    githubToken: "ghp_FAKECANARY1234567890",
    jwt: "eyJFAKE.eyJFAKE.FAKE_SIGNATURE",
  };
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("redaction-session");
    assert.ok(recorder);
    const nested = {
      headers: { Authorization: `Bearer ${canaries.bearer}` },
      nested: [
        { apiKey: canaries.apiKey, password: canaries.password, secret: canaries.secret },
        { text: `Authorization: Basic ${canaries.authorizationBasic}` },
        { text: `secret=${canaries.secretAssignment}` },
        { text: `client_secret=${canaries.clientSecret}; access_token=${canaries.accessToken}` },
        { text: `"client_secret": "${canaries.quotedClientSecret}"` },
        { text: `'api_key': '${canaries.quotedApiKey}'` },
        { url: `https://${canaries.urlUsername}:${canaries.urlPassword}@example.invalid/path` },
        {
          url: `https://example.invalid/path?access_token=${canaries.queryToken}&api_key=${canaries.queryApiKey}&signature=${canaries.querySignature}&password=${canaries.queryPassword}&secret=${canaries.querySecret}&credential=${canaries.queryCredential}`,
        },
        { text: `${canaries.awsAccessKey} ${canaries.stripeKey} ${canaries.githubToken} ${canaries.jwt}` },
      ],
    };
    const call = recorder.record({
      type: "tool_call",
      callId: "redaction-call",
      tool: "fake-tool",
      input: nested,
    });
    const result = recorder.record({
      type: "tool_result",
      callId: "redaction-result",
      tool: "fake-tool",
      output: nested,
    });
    const error = recorder.record({
      type: "tool_error",
      callId: "redaction-error",
      tool: "fake-tool",
      error: nested,
      metadata: nested,
    });
    assert.ok(call);
    assert.ok(result);
    assert.ok(error);
    assert.equal(hasRedactionMarker(call), true, "tool input was not redacted");
    assert.equal(hasRedactionMarker(result), true, "tool output was not redacted");
    assert.equal(hasRedactionMarker(error), true, "tool error was not redacted");
    recorder.flush();
    assertNoCanaries(ws.config, canaries);
  } finally {
    ws.cleanup();
  }
});

test("recorder redacts user, assistant, reasoning, and command persistence", () => {
  const ws = makeWorkspace("fons-mnemosyne-recorder-text-redaction-");
  const canaries = {
    userBearer: "FAKE_USER_BEARER_CANARY_45e1",
    userPassword: "FAKE_USER_PASSWORD_CANARY_45e1",
    assistantApiKey: "FAKE_ASSISTANT_API_KEY_CANARY_45e1",
    providerUserBearer: "FAKE_PROVIDER_USER_BEARER_CANARY_45e1",
    providerAssistantPassword: "FAKE_PROVIDER_ASSISTANT_PASSWORD_CANARY_45e1",
    reasoningSecret: "FAKE_REASONING_SECRET_CANARY_45e1",
    commandPassword: "FAKE_COMMAND_PASSWORD_CANARY_45e1",
    commandToken: "FAKE_COMMAND_TOKEN_CANARY_45e1",
    commandPasswordSeparate: "FAKE_COMMAND_PASSWORD_SEPARATE_CANARY_45e1",
    commandApiKeySeparate: "FAKE_COMMAND_API_KEY_SEPARATE_CANARY_45e1",
    commandOutputSecret: "FAKE_COMMAND_OUTPUT_SECRET_CANARY_45e1",
  };
  try {
    const manager = createRecorderManager(ws.config, "fake-provider");
    const recorder = manager.get("text-redaction-session");
    assert.ok(recorder);
    recorder.record({
      type: "user_message",
      messageId: "direct-user",
      text: `Bearer ${canaries.userBearer}; password=${canaries.userPassword}`,
    });
    recorder.record({
      type: "assistant_output",
      messageId: "direct-assistant",
      text: `api_key=${canaries.assistantApiKey}`,
    });
    recorder.recordUser(
      { id: "provider-user", role: "user", time: { created: Date.now() } },
      [{
        type: "text",
        messageID: "provider-user",
        text: `Bearer ${canaries.providerUserBearer}`,
      }],
    );
    recorder.onPart({
      type: "text",
      messageID: "provider-assistant",
      id: "provider-assistant-text",
      text: `password=${canaries.providerAssistantPassword}`,
    });
    recorder.onPart({
      type: "reasoning",
      messageID: "provider-assistant",
      id: "provider-assistant-reasoning",
      text: `secret=${canaries.reasoningSecret}`,
    });
    recorder.flushAssistant("provider-assistant");
    recorder.record({
      type: "command",
      name: "deploy",
      arguments: `--password=${canaries.commandPassword} --token=${canaries.commandToken} --password ${canaries.commandPasswordSeparate} --api-key ${canaries.commandApiKeySeparate}`,
      output: { nested: { secret: canaries.commandOutputSecret } },
      exitCode: 0,
    });
    recorder.flush();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    assert.equal(ledger.events.filter((event) => event.type === "user.message").length, 2);
    assert.equal(ledger.events.filter((event) => event.type === "assistant.message").length, 2);
    assert.equal(ledger.events.filter((event) => event.type === "assistant.reasoning").length, 1);
    assert.equal(
      ledger.events.some((event) => event.type === "note" && eventPayload(event).kind === "command" && hasRedactionMarker(event)),
      true,
      "command payload was not redacted",
    );
    assertNoCanaries(ws.config, canaries);
  } finally {
    ws.cleanup();
  }
});
