import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getConfig, sessionFile } from "../core/config.js";
import { ensurePagesForSession } from "../core/pages.js";
import { loadDocumentIndex } from "../core/documents.js";
import {
  checkpointSession,
  closeSession,
  ensureSessionForExternal,
  findByExternalId,
  getCurrentSessionId,
  getSession,
  listSessions,
  recoverOpenSessions,
  regenerateSessionMarkdown,
  setCurrentSession,
  clearCurrentSession,
  startSession,
} from "../core/sessions.js";
import { createRecorderManager } from "../recorder.js";
import { FonsMnemosynePlugin } from "../plugin.js";
import { makeWorkspace } from "./helpers.js";

test("interrupted sessions get a complete Markdown before a new session starts", () => {
  const ws = makeWorkspace("fons-mnemosyne-recover-");
  try {
    const ledger = startSession(ws.config, { title: "Interrupted" });
    ledger.append("user.message", { text: "Remember the blue lantern." });
    ledger.append("assistant.message", {
      text: "The blue lantern is recorded in the ledger.",
    });

    const results = recoverOpenSessions(ws.config, { force: true });
    assert.equal(results.length, 1);
    const full = fs.readFileSync(results[0].full_markdown_file, "utf8");
    assert.match(full, /blue lantern/);
    assert.match(full, /assistant/i);
    assert.match(full, /events\.jsonl/);

    // Starting a new session must materialize the old one, not truncate it.
    startSession(ws.config, { title: "Next" });
    const again = fs.readFileSync(
      sessionFile(ws.config, ledger.meta.id, "session.md"),
      "utf8",
    );
    assert.match(again, /blue lantern/);
  } finally {
    ws.cleanup();
  }
});

test("terminal interrupted sessions retain and regenerate their recovery view", () => {
  const ws = makeWorkspace("fons-mnemosyne-recover-terminal-interrupted-");
  try {
    const ledger = startSession(ws.config, { title: "Terminal interrupted" });
    ledger.append("user.message", { text: "terminal-interrupted-canary" });
    closeSession(ws.config, ledger.meta.id, { status: "interrupted", reason: "test crash" });
    const recoveryFile = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
    assert.equal(fs.existsSync(recoveryFile), true);
    assert.match(fs.readFileSync(recoveryFile, "utf8"), /terminal-interrupted-canary/);

    fs.rmSync(recoveryFile, { force: true });
    const results = recoverOpenSessions(ws.config, { force: true });
    assert.deepEqual(results.map((result) => result.session_id), [ledger.meta.id]);
    assert.equal(results[0].status, "interrupted");
    assert.match(fs.readFileSync(recoveryFile, "utf8"), /terminal-interrupted-canary/);
  } finally {
    ws.cleanup();
  }
});

test("strict recovery and startup reject invalid session entries while listing stays lenient", () => {
  for (const kind of ["file", "malformed-meta", "invalid-meta"] as const) {
    const ws = makeWorkspace(`fons-mnemosyne-strict-entry-${kind}-`);
    try {
      const valid = startSession(ws.config, { title: "Valid strict-entry fixture" });
      valid.append("note", { text: `valid-${kind}-canary` });
      const invalidId =
        kind === "file"
          ? "ses_not_a_directory"
          : kind === "malformed-meta"
            ? "ses_malformed_meta"
            : "ses_invalid_meta";
      const invalidPath = path.join(ws.config.paths.sessions, invalidId);
      let expected: RegExp;
      if (kind === "file") {
        fs.writeFileSync(invalidPath, "not a session directory\n", "utf8");
        expected = /Invalid session entry ses_not_a_directory: not a directory/;
      } else {
        fs.mkdirSync(invalidPath);
        if (kind === "malformed-meta") {
          fs.writeFileSync(path.join(invalidPath, "meta.json"), "{ invalid json\n", "utf8");
          expected = /Invalid session metadata for ses_malformed_meta/;
        } else {
          fs.writeFileSync(
            path.join(invalidPath, "meta.json"),
            JSON.stringify({ ...valid.meta, started_at: "not-a-date" }),
            "utf8",
          );
          expected = /Invalid session metadata for ses_invalid_meta/;
        }
      }

      assert.deepEqual(
        listSessions(ws.config).map((session) => session.id),
        [valid.meta.id],
        "lenient listing must continue omitting invalid ses_* entries",
      );
      assert.throws(() => recoverOpenSessions(ws.config, { force: true }), expected);
      assert.throws(() => startSession(ws.config, { title: "must not start" }), expected);

      const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
      const startup = spawnSync(process.execPath, [cli, "status", "--json"], {
        cwd: ws.root,
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
          FONS_MNEMOSYNE_DISABLE: "0",
          FONS_MNEMOSYNE_SNAPSHOT: "0",
        },
        encoding: "utf8",
        windowsHide: true,
      });
      assert.equal(startup.status, 1, startup.stderr);
      assert.match(startup.stderr, expected);
      assert.equal(getCurrentSessionId(ws.config), valid.meta.id);
      assert.equal(fs.existsSync(sessionFile(ws.config, valid.meta.id, "session.md")), false);
    } finally {
      ws.cleanup();
    }
  }
});

test("operational CLI startup recovers interrupted sessions and fails closed on tampering", () => {
  const ws = makeWorkspace("fons-mnemosyne-cli-startup-recovery-");
  try {
    const ledger = startSession(ws.config, { title: "CLI startup recovery" });
    ledger.append("user.message", { text: "cli-startup-recovery-canary" });
    const markdownFile = sessionFile(ws.config, ledger.meta.id, "session.md");
    const recoveryFile = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
    const latestFile = path.join(ws.config.paths.recovery, "latest.md");
    fs.rmSync(markdownFile, { force: true });
    fs.rmSync(ws.config.paths.recovery, { recursive: true, force: true });
    const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
    const env = {
      ...process.env,
      FONS_MNEMOSYNE_WORKSPACE: ws.root,
      FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
      FONS_MNEMOSYNE_SNAPSHOT: "0",
    };

    const recovered = spawnSync(process.execPath, [cli, "status", "--json"], {
      cwd: ws.root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(fs.readFileSync(markdownFile, "utf8"), /cli-startup-recovery-canary/);
    assert.match(fs.readFileSync(recoveryFile, "utf8"), /cli-startup-recovery-canary/);
    assert.match(fs.readFileSync(latestFile, "utf8"), /cli-startup-recovery-canary/);

    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const tampered = fs
      .readFileSync(eventsFile, "utf8")
      .replace("cli-startup-recovery-canary", "forged-cli-startup-canary");
    fs.writeFileSync(eventsFile, tampered, "utf8");
    const markdownBefore = fs.readFileSync(markdownFile);
    const eventsBefore = fs.readFileSync(eventsFile);
    const failed = spawnSync(process.execPath, [cli, "status", "--json"], {
      cwd: ws.root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /verif|hash|broken/i);
    assert.doesNotMatch(failed.stdout, /forged-cli-startup-canary/);

    const doctor = spawnSync(process.execPath, [cli, "doctor", "--json"], {
      cwd: ws.root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(doctor.status, 2, doctor.stderr);
    const report = JSON.parse(doctor.stdout) as { ok: boolean };
    assert.equal(report.ok, false);
    assert.deepEqual(fs.readFileSync(eventsFile), eventsBefore);
    assert.deepEqual(fs.readFileSync(markdownFile), markdownBefore);
  } finally {
    ws.cleanup();
  }
});

test("CLI serve recovers before creating API token state", () => {
  const ws = makeWorkspace("fons-mnemosyne-cli-serve-recovery-");
  try {
    const ledger = startSession(ws.config, { title: "Serve recovery" });
    ledger.append("user.message", { text: "serve-recovery-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    fs.writeFileSync(
      eventsFile,
      fs.readFileSync(eventsFile, "utf8").replace("serve-recovery-canary", "forged-serve-canary"),
      "utf8",
    );
    fs.rmSync(ws.config.paths.state, { recursive: true, force: true });
    const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      FONS_MNEMOSYNE_WORKSPACE: ws.root,
      FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
      FONS_MNEMOSYNE_SNAPSHOT: "0",
    };
    delete env.FONS_MNEMOSYNE_API_TOKEN;

    const served = spawnSync(process.execPath, [cli, "serve", "--port", "0", "--json"], {
      cwd: ws.root,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
    });
    assert.equal(served.status, 1, served.stderr);
    assert.match(served.stderr, /verif|hash|broken/i);
    assert.equal(fs.existsSync(path.join(ws.config.paths.state, "api-token")), false);
  } finally {
    ws.cleanup();
  }
});

test("closing a session removes its stale recovery view and refreshes the aggregate", () => {
  const ws = makeWorkspace("fons-mnemosyne-close-recovery-");
  try {
    const first = startSession(ws.config, { title: "First open" });
    first.append("user.message", { text: "first-recovery-canary" });
    const second = startSession(ws.config, { title: "Second open" });
    second.append("user.message", { text: "second-recovery-canary" });
    recoverOpenSessions(ws.config, { force: true });

    closeSession(ws.config, first.meta.id);
    assert.equal(
      fs.existsSync(path.join(ws.config.paths.recovery, `${first.meta.id}.md`)),
      false,
    );
    assert.equal(
      getCurrentSessionId(ws.config),
      second.meta.id,
      "closing an older session must not clear the newer current session",
    );
    const latestFile = path.join(ws.config.paths.recovery, "latest.md");
    const indexFile = path.join(ws.config.paths.recovery, "index.json");
    assert.match(fs.readFileSync(latestFile, "utf8"), /second-recovery-canary/);
    assert.doesNotMatch(fs.readFileSync(latestFile, "utf8"), /first-recovery-canary/);
    assert.equal(JSON.parse(fs.readFileSync(indexFile, "utf8")).latest, second.meta.id);

    closeSession(ws.config, second.meta.id);
    assert.equal(getCurrentSessionId(ws.config), undefined);
    assert.equal(fs.existsSync(latestFile), false);
    assert.equal(fs.existsSync(indexFile), false);
  } finally {
    ws.cleanup();
  }
});

test("recovery does not resurrect a closed session from stale metadata", () => {
  const ws = makeWorkspace("fons-mnemosyne-recover-closed-meta-");
  try {
    const ledger = startSession(ws.config, { title: "Closed with stale meta" });
    ledger.append("user.message", { text: "closed-recovery-canary" });
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const openMeta = fs.readFileSync(metaFile, "utf8");
    const recoveryFile = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
    closeSession(ws.config, ledger.meta.id);
    fs.writeFileSync(metaFile, openMeta, "utf8");
    fs.rmSync(recoveryFile, { force: true });

    assert.deepEqual(recoverOpenSessions(ws.config, { force: true }), []);
    assert.equal(fs.existsSync(recoveryFile), false);
    assert.deepEqual(recoverOpenSessions(ws.config, { force: true }), []);
    assert.equal(fs.existsSync(recoveryFile), false);
  } finally {
    ws.cleanup();
  }
});

test("recovery reopens falsely terminal metadata from the verified ledger", () => {
  for (const status of ["closed", "interrupted"] as const) {
    const ws = makeWorkspace(`fons-mnemosyne-recover-false-${status}-`);
    try {
      const ledger = startSession(ws.config, { title: `False ${status} metadata` });
      ledger.append("note", { text: `false-${status}-canary` });
      const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
      const diskMeta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(
        metaFile,
        JSON.stringify({
          ...diskMeta,
          status,
          ended_at: diskMeta.last_event_at,
          close_reason: "stale terminal metadata",
          summary: "stale terminal summary",
        }),
        "utf8",
      );

      const results = recoverOpenSessions(ws.config, { force: true });
      assert.deepEqual(results.map((result) => result.session_id), [ledger.meta.id]);
      assert.equal(results[0].status, "open");
      const persisted = JSON.parse(fs.readFileSync(metaFile, "utf8")) as Record<string, unknown>;
      assert.equal(persisted.status, "open");
      assert.equal(persisted.ended_at, undefined);
      assert.equal(persisted.close_reason, undefined);
      assert.equal(persisted.summary, undefined);
      assert.equal(
        ledger.events.some((event) => event.type === "session.end"),
        false,
        "fixture must not contain a terminal ledger event",
      );
      assert.match(
        fs.readFileSync(path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`), "utf8"),
        new RegExp(`false-${status}-canary`),
      );
      const verification = getSession(ws.config, ledger.meta.id).verifyReadOnly();
      assert.equal(verification.ok, true, verification.issues.join("; "));
    } finally {
      ws.cleanup();
    }
  }
});

test("recovery persists the verified ledger tip over stale metadata", () => {
  const ws = makeWorkspace("fons-mnemosyne-recover-stale-tip-");
  try {
    const ledger = startSession(ws.config, { title: "Stale recovery tip" });
    const staleMeta = { ...ledger.meta };
    const appended = ledger.append("note", { text: "stale-tip-canary" });
    assert.ok(appended);
    const expectedTip = {
      event_count: ledger.meta.event_count,
      last_seq: ledger.meta.last_seq,
      last_hash: ledger.meta.last_hash,
      last_event_at: ledger.meta.last_event_at,
    };
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    fs.writeFileSync(metaFile, JSON.stringify(staleMeta), "utf8");

    const results = recoverOpenSessions(ws.config, { force: true });
    assert.deepEqual(results.map((result) => result.session_id), [ledger.meta.id]);
    const persisted = JSON.parse(fs.readFileSync(metaFile, "utf8")) as Record<string, unknown>;
    assert.deepEqual(
      {
        event_count: persisted.event_count,
        last_seq: persisted.last_seq,
        last_hash: persisted.last_hash,
        last_event_at: persisted.last_event_at,
      },
      expectedTip,
    );
    const verification = getSession(ws.config, ledger.meta.id).verifyReadOnly();
    assert.equal(verification.ok, true, verification.issues.join("; "));
  } finally {
    ws.cleanup();
  }
});

test("resuming by external ID selects the resumed open session as current", () => {
  const ws = makeWorkspace("fons-mnemosyne-external-resume-current-");
  try {
    const externalId = "opencode-resume-current";
    const original = startSession(ws.config, { title: "Original external", externalId });
    original.append("note", { text: "external-resume-canary" });
    const other = startSession(ws.config, { title: "Other current" });
    assert.equal(getCurrentSessionId(ws.config), other.meta.id);

    const resumed = ensureSessionForExternal(ws.config, externalId);
    assert.equal(resumed.meta.id, original.meta.id);
    assert.equal(getCurrentSessionId(ws.config), original.meta.id);

    const newest = startSession(ws.config, { title: "Newest current" });
    assert.equal(getCurrentSessionId(ws.config), newest.meta.id);
    const resumedByStart = startSession(ws.config, { externalId });
    assert.equal(resumedByStart.meta.id, original.meta.id);
    assert.equal(getCurrentSessionId(ws.config), original.meta.id);
    assert.equal(listSessions(ws.config).length, 3, "resuming must not create another session");
  } finally {
    ws.cleanup();
  }
});

test("scoped recovery keeps newer open sessions in the aggregate view", () => {
  const ws = makeWorkspace("fons-mnemosyne-scoped-recovery-aggregate-");
  try {
    const first = startSession(ws.config, { title: "Older open" });
    first.append("user.message", { text: "older-scoped-canary" });
    const second = startSession(ws.config, { title: "Newer open" });
    second.append("user.message", { text: "newer-scoped-canary" });

    const recovered = recoverOpenSessions(ws.config, {
      sessionId: first.meta.id,
      force: true,
    });
    assert.deepEqual(recovered.map((result) => result.session_id), [first.meta.id]);
    assert.equal(
      recovered[0].latest_file,
      path.join(ws.config.paths.recovery, "latest.md"),
    );
    assert.equal(
      recovered[0].latest_full_markdown_file,
      sessionFile(ws.config, second.meta.id, "session.md"),
    );
    const index = JSON.parse(
      fs.readFileSync(path.join(ws.config.paths.recovery, "index.json"), "utf8"),
    );
    assert.equal(index.latest, second.meta.id);
    assert.deepEqual(
      index.sessions.map((session: { session_id: string }) => session.session_id).sort(),
      [first.meta.id, second.meta.id].sort(),
    );
    assert.match(
      fs.readFileSync(path.join(ws.config.paths.recovery, "latest.md"), "utf8"),
      /newer-scoped-canary/,
    );
  } finally {
    ws.cleanup();
  }
});

test("scoped CLI latest reads the aggregate newest recovery", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-28T00:00:00.000Z") });
  const ws = makeWorkspace("fons-mnemosyne-scoped-cli-latest-");
  try {
    const first = startSession(ws.config, { title: "Older CLI open" });
    first.append("user.message", { text: "older-cli-canary" });
    t.mock.timers.tick(1000);
    const second = startSession(ws.config, { title: "Newer CLI open" });
    second.append("user.message", { text: "newer-cli-canary" });

    const output = execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../cli.js", import.meta.url)),
        "session",
        "recover",
        first.meta.id,
        "--latest",
      ],
      {
        cwd: ws.root,
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
          FONS_MNEMOSYNE_DISABLE: "0",
          FONS_MNEMOSYNE_SNAPSHOT: "0",
        },
        encoding: "utf8",
      },
    );
    assert.match(output, /newer-cli-canary/);
    assert.doesNotMatch(output, /older-cli-canary/);
  } finally {
    ws.cleanup();
  }
});

test("idle regenerates session.md even when the checkpoint throttle skips", () => {
  const ws = makeWorkspace("fons-mnemosyne-idle-");
  try {
    const manager = createRecorderManager(ws.config);
    const recorder = manager.get("ses_test_idle");
    assert.ok(recorder);

    const now = Date.now();
    const user = (id: string, text: string) =>
      ({
        id,
        sessionID: "ses_test_idle",
        role: "user",
        time: { created: now },
        agent: "build",
        model: { providerID: "test", modelID: "fake" },
        summary: undefined,
        system: undefined,
        text,
      }) as unknown as Parameters<typeof recorder.recordUser>[0];
    const parts = (messageID: string, text: string) =>
      [
        {
          type: "text",
          id: `p_${messageID}`,
          sessionID: "ses_test_idle",
          messageID,
          text,
        },
      ] as unknown as Parameters<typeof recorder.recordUser>[1];
    const assistant = (id: string, text: string) =>
      ({
        id,
        sessionID: "ses_test_idle",
        role: "assistant",
        time: { created: now, completed: now },
        parentID: "msg_u",
        modelID: "fake",
        providerID: "test",
        mode: "build",
        path: { cwd: ws.root, root: ws.root },
        cost: 0,
        tokens: {
          input: 1,
          output: 2,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        finish: "stop",
        text,
      }) as unknown as Parameters<typeof recorder.onMessageUpdated>[0];

    recorder.recordUser(user("msg_u1", "first"), parts("msg_u1", "first"));
    recorder.onPart({
      type: "text",
      id: "p_a1",
      sessionID: "ses_test_idle",
      messageID: "msg_a1",
      text: "first answer",
    } as never);
    recorder.onMessageUpdated(assistant("msg_a1", "first answer"));
    recorder.idle();

    recorder.recordUser(user("msg_u2", "second"), parts("msg_u2", "second"));
    recorder.onPart({
      type: "text",
      id: "p_a2",
      sessionID: "ses_test_idle",
      messageID: "msg_a2",
      text: "second answer",
    } as never);
    recorder.onMessageUpdated(assistant("msg_a2", "second answer"));
    // This idle is inside the 30s checkpoint throttle; it must still refresh
    // the complete Markdown with the second answer.
    recorder.idle();

    const ledger = findByExternalId(ws.config, recorder.externalId);
    assert.ok(ledger);
    const markdown = fs.readFileSync(
      sessionFile(ws.config, ledger.meta.id, "session.md"),
      "utf8",
    );
    assert.match(markdown, /second answer/);
    assert.match(markdown, /first answer/);
    assert.ok(getSession(ws.config, ledger.meta.id).events.length >= 4);
  } finally {
    ws.cleanup();
  }
});

test("checkpoint renders Markdown while the ledger lock is still held", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-checkpoint-lock-");
  try {
    const ledger = startSession(ws.config, { title: "Checkpoint lock" });
    ledger.append("note", { text: "before checkpoint" });
    const markdownFile = sessionFile(ws.config, ledger.meta.id, "session.md");
    const lockFile = path.join(ws.config.paths.sessions, ledger.meta.id, ".ledger.lock");
    const writeFileSync = fs.writeFileSync;
    let checked = false;
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === markdownFile) {
        checked = true;
        let lockHeld = false;
        try {
          const fd = fs.openSync(lockFile, "wx");
          fs.closeSync(fd);
          fs.rmSync(lockFile, { force: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") lockHeld = true;
          else throw error;
        }
        assert.equal(lockHeld, true, "Markdown render must run under the ledger lock");
      }
      return (writeFileSync as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.writeFileSync);

    const result = checkpointSession(ws.config, ledger.meta.id, "atomic render");
    assert.equal(checked, true);
    assert.equal(result.event?.type, "checkpoint");
    assert.match(fs.readFileSync(markdownFile, "utf8"), /atomic render/);
  } finally {
    ws.cleanup();
  }
});

test("disabled core session mutations fail before changing state", () => {
  const ws = makeWorkspace("fons-mnemosyne-core-disabled-");
  try {
    const ledger = startSession(ws.config, { title: "Disabled core" });
    const before = getSession(ws.config, ledger.meta.id).meta;
    const disabled = { ...ws.config, disabled: true };
    assert.throws(
      () => startSession(disabled, { title: "must not exist" }),
      /Recording is disabled/,
    );
    assert.throws(
      () => checkpointSession(disabled, ledger.meta.id, "must not write", "must not replace"),
      /Recording is disabled/,
    );
    assert.throws(
      () => closeSession(disabled, ledger.meta.id, { summary: "must not close" }),
      /Recording is disabled/,
    );
    assert.throws(
      () => recoverOpenSessions(disabled, { sessionId: ledger.meta.id, force: true }),
      /Recording is disabled/,
    );
    assert.throws(
      () => regenerateSessionMarkdown(disabled, ledger.meta.id),
      /Recording is disabled/,
    );
    const after = getSession(ws.config, ledger.meta.id).meta;
    assert.equal(after.event_count, before.event_count);
    assert.equal(after.status, "open");
    assert.equal(after.summary, before.summary);
    assert.equal(getCurrentSessionId(ws.config), ledger.meta.id);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")), false);
  } finally {
    ws.cleanup();
  }
});

test("disabled session start does not initialize a data root", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-start-disabled-"));
  try {
    const config = getConfig({
      workspaceRoot: root,
      dataRoot: path.join(root, ".fons-mnemosyne"),
      disabled: true,
      fsync: false,
    });
    assert.throws(() => startSession(config), /Recording is disabled/);
    assert.equal(fs.existsSync(config.dataRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("disabled CLI session start fails before initializing storage", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-cli-start-disabled-"));
  try {
    const dataRoot = path.join(root, ".fons-mnemosyne");
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../cli.js", import.meta.url)),
      "session",
      "start",
      "--json",
    ], {
      cwd: root,
      env: {
        ...process.env,
        FONS_MNEMOSYNE_WORKSPACE: root,
        FONS_MNEMOSYNE_HOME: dataRoot,
        FONS_MNEMOSYNE_DISABLE: "1",
        FONS_MNEMOSYNE_SNAPSHOT: "0",
      },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Recording is disabled/);
    assert.equal(fs.existsSync(dataRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("disabled CLI record does not report deduplication success", () => {
  const ws = makeWorkspace("fons-mnemosyne-cli-record-disabled-");
  try {
    const ledger = startSession(ws.config, { title: "Disabled CLI record" });
    const before = getSession(ws.config, ledger.meta.id).meta.event_count;
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../cli.js", import.meta.url)),
      "record",
      "note",
      "--content",
      "must not be recorded",
      "--dedupe",
      "disabled-cli-record",
      "--json",
    ], {
      cwd: ws.root,
      env: {
        ...process.env,
        FONS_MNEMOSYNE_WORKSPACE: ws.root,
        FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
        FONS_MNEMOSYNE_DISABLE: "1",
        FONS_MNEMOSYNE_SNAPSHOT: "0",
      },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Recording is disabled/);
    assert.doesNotMatch(result.stdout, /deduped/);
    assert.equal(getSession(ws.config, ledger.meta.id).meta.event_count, before);
  } finally {
    ws.cleanup();
  }
});

test("disabled core derived-state mutators fail before writing", () => {
  const ws = makeWorkspace("fons-mnemosyne-core-derived-disabled-");
  try {
    const ledger = startSession(ws.config, { title: "Derived disabled" });
    const currentFile = path.join(ws.config.paths.state, "current.json");
    const currentBefore = fs.readFileSync(currentFile, "utf8");
    const disabled = { ...ws.config, disabled: true };
    assert.throws(() => ensurePagesForSession(disabled, ledger.meta), /Recording is disabled/);
    assert.throws(() => loadDocumentIndex(disabled, { persist: true }), /Recording is disabled/);
    assert.throws(() => setCurrentSession(disabled, ledger.meta.id), /Recording is disabled/);
    assert.throws(() => clearCurrentSession(disabled), /Recording is disabled/);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl")), false);
    assert.equal(fs.existsSync(path.join(ws.config.paths.index, "documents.json")), false);
    assert.equal(fs.readFileSync(currentFile, "utf8"), currentBefore);
  } finally {
    ws.cleanup();
  }
});

test("disabled CLI session show reports torn evidence without repairing it", () => {
  const ws = makeWorkspace("fons-mnemosyne-cli-show-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "CLI read-only" });
    ledger.append("note", { text: "cli-readonly-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");
    const metaBefore = fs.readFileSync(metaFile, "utf8");
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL("../cli.js", import.meta.url)),
      "session",
      "show",
      ledger.meta.id,
      "--json",
    ], {
      cwd: ws.root,
      env: {
        ...process.env,
        FONS_MNEMOSYNE_WORKSPACE: ws.root,
        FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
        FONS_MNEMOSYNE_DISABLE: "1",
        FONS_MNEMOSYNE_SNAPSHOT: "0",
      },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /invalid JSON|verification/i);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl")), false);
  } finally {
    ws.cleanup();
  }
});

test("disabled CLI retrieval reads existing state without materializing caches", () => {
  const ws = makeWorkspace("fons-mnemosyne-cli-read-caches-");
  try {
    const ledger = startSession(ws.config, { title: "CLI read caches" });
    ledger.append("note", { text: "cli-cache-canary" });
    for (const args of [
      ["search", "cli-cache-canary", "--json"],
      ["context", "cli-cache-canary", "--json"],
      ["memory", "hybrid", "cli-cache-canary", "--json"],
      ["memory", "consolidate", "cli-cache-canary", "--json"],
      ["page", "list", "--json"],
      ["export", ledger.meta.id, "--json"],
      ["search", "cli-cache-canary", "--type", "document", "--json"],
    ]) {
      const result = spawnSync(process.execPath, [
        fileURLToPath(new URL("../cli.js", import.meta.url)),
        ...args,
      ], {
        cwd: ws.root,
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
          FONS_MNEMOSYNE_DISABLE: "1",
          FONS_MNEMOSYNE_SNAPSHOT: "0",
        },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
    }
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl")), false);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")), false);
    assert.equal(fs.existsSync(path.join(ws.config.paths.index, "documents.json")), false);
  } finally {
    ws.cleanup();
  }
});

test("CLI hybrid memory and consolidation read the ledger without creating pages", () => {
  const ws = makeWorkspace("fons-mnemosyne-cli-hybrid-memory-");
  try {
    const ledger = startSession(ws.config, { title: "CLI hybrid memory" });
    ledger.append("decision", { text: "Keep CLI hybrid memory ledger-authoritative." });
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const metaBefore = fs.readFileSync(metaFile, "utf8");
    const env = {
      ...process.env,
      FONS_MNEMOSYNE_WORKSPACE: ws.root,
      FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
      FONS_MNEMOSYNE_DISABLE: "1",
      FONS_MNEMOSYNE_SNAPSHOT: "0",
    };
    const cli = fileURLToPath(new URL("../cli.js", import.meta.url));

    const hybridResult = spawnSync(process.execPath, [
      cli,
      "memory",
      "hybrid",
      "CLI",
      "hybrid",
      "memory",
      "--budget",
      "768",
      "--json",
    ], { cwd: ws.root, env, encoding: "utf8", windowsHide: true });
    assert.equal(hybridResult.status, 0, hybridResult.stderr);
    const hybrid = JSON.parse(hybridResult.stdout) as {
      source_of_truth: string;
      query: string;
      markdown: string;
      sections: Record<string, unknown>;
    };
    assert.equal(hybrid.source_of_truth, "ledger");
    assert.equal(hybrid.query, "CLI hybrid memory");
    assert.match(hybrid.markdown, /ledger-authoritative/);
    assert.deepEqual(Object.keys(hybrid.sections).sort(), [
      "archival",
      "episodic",
      "evidence",
      "graph",
      "recent_transcript",
      "working",
    ]);

    const consolidationResult = spawnSync(process.execPath, [
      cli,
      "memory",
      "consolidate",
      "ledger-authoritative",
      "--json",
    ], { cwd: ws.root, env, encoding: "utf8", windowsHide: true });
    assert.equal(consolidationResult.status, 0, consolidationResult.stderr);
    const consolidation = JSON.parse(consolidationResult.stdout) as {
      source_of_truth: string;
      writes_ledger: boolean;
      pages_scanned: number;
    };
    assert.equal(consolidation.source_of_truth, "ledger");
    assert.equal(consolidation.writes_ledger, false);
    assert.equal(consolidation.pages_scanned, 0);
    assert.equal(fs.existsSync(pagesFile), false);
    assert.equal(fs.readFileSync(metaFile, "utf8"), metaBefore);
  } finally {
    ws.cleanup();
  }
});

test("recovery removes orphaned per-session views", () => {
  const ws = makeWorkspace("fons-mnemosyne-recover-orphan-view-");
  try {
    const orphan = path.join(ws.config.paths.recovery, "ses_deleted.md");
    fs.writeFileSync(orphan, "stale recovery\n", "utf8");
    assert.deepEqual(recoverOpenSessions(ws.config, { force: true }), []);
    assert.equal(fs.existsSync(orphan), false);
  } finally {
    ws.cleanup();
  }
});

test("disabled OpenCode plugin does not initialize memory state", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-plugin-disabled-"));
  try {
    const hooks = await FonsMnemosynePlugin({ directory: root }, { disabled: true });
    assert.deepEqual(hooks, {});
    assert.equal(fs.existsSync(path.join(root, ".fons-mnemosyne")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("complete session Markdown keeps full large outputs and reasoning", () => {
  const ws = makeWorkspace("fons-mnemosyne-complete-markdown-");
  try {
    const ledger = startSession(ws.config, { title: "Complete markdown" });
    const output = `${"tool-output-prefix ".repeat(4000)}tool-output-tail-canary`;
    const reasoning = `${"reasoning-prefix ".repeat(3000)}reasoning-tail-canary`;
    const diff = `+${"x".repeat(60_000)}\n+diff-tail-canary`;
    ledger.append("tool.result", { tool: "bash", call_id: "large-output", output });
    ledger.append("assistant.reasoning", { text: reasoning });
    ledger.append("file.edit", { path: "big.txt", diff, after_content: "tail" });
    const rendered = regenerateSessionMarkdown(ws.config, ledger.meta.id);
    const markdown = fs.readFileSync(rendered, "utf8");
    assert.match(markdown, /tool-output-tail-canary/);
    assert.match(markdown, /reasoning-tail-canary/);
    assert.match(markdown, /diff-tail-canary/);
    assert.match(markdown, /Full output from blob/);
  } finally {
    ws.cleanup();
  }
});
