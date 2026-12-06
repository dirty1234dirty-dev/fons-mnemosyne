import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sessionFile } from "../core/config.js";
import { snapshot } from "../core/code.js";
import { SessionLedger } from "../core/ledger.js";
import {
  closeSession,
  ensureSessionForExternal,
  getSession,
  listSessions,
  listVisibleSessions,
  startSession,
} from "../core/sessions.js";
import { buildContext, getCoreMemory, setCoreMemory } from "../core/search.js";
import { applyForget, restoreForget } from "../core/tombstones.js";
import { buildHybridMemory } from "../core/memory.js";
import type { FonsEvent } from "../core/types.js";
import { buildProfile } from "../core/profile.js";
import { acquireLock, canonicalJson, sha256 } from "../core/util.js";
import { visibleSessionView } from "../core/visibility.js";
import { makeWorkspace } from "./helpers.js";

function coreModuleUrl(name: string): string {
  return new URL(`../core/${name}.js`, import.meta.url).href;
}

function runModuleChild(script: string, env: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`child timed out${stderr ? `: ${stderr.trim()}` : ""}`));
    }, 20_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`child exited ${code ?? "without status"}${stderr ? `: ${stderr.trim()}` : ""}`));
    });
  });
}

test("a durable first event remains discoverable when initial metadata publication fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-first-event-orphan-");
  try {
    const metaDir = ws.config.paths.sessions;
    let metaPublications = 0;
    const originalRename = fs.renameSync;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      const target = String(to);
      if (
        target.endsWith(`${path.sep}meta.json`) &&
        path.dirname(target).startsWith(metaDir + path.sep)
      ) {
        metaPublications++;
        if (metaPublications > 1) {
          throw Object.assign(new Error("simulated first-event metadata failure"), { code: "EIO" });
        }
      }
      return originalRename(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => startSession(ws.config, { title: "First event orphan" }),
      /simulated first-event metadata failure/,
    );
    t.mock.restoreAll();

    const listed = listSessions(ws.config);
    assert.equal(listed.length, 1, "the empty initial metadata must remain a valid session");
    assert.equal(listed[0].event_count, 0);
    const recovered = SessionLedger.open(ws.config, listed[0].id);
    assert.equal(recovered.meta.event_count, 1);
    assert.equal(recovered.events[0].type, "session.start");
    assert.equal(recovered.verify().ok, true);
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("concurrent external-session creation returns one durable session", async () => {
  const ws = makeWorkspace("fons-mnemosyne-external-create-race-");
  const barrier = path.join(ws.root, "external-create.go");
  const results = [path.join(ws.root, "external-create-1.json"), path.join(ws.root, "external-create-2.json")];
  const script = `
    import fs from "node:fs";
    import { getConfig } from ${JSON.stringify(coreModuleUrl("config"))};
    import { ensureSessionForExternal } from ${JSON.stringify(coreModuleUrl("sessions"))};
    const config = getConfig({
      workspaceRoot: process.env.FONS_TEST_ROOT,
      dataRoot: process.env.FONS_TEST_DATA,
      fsync: false,
      minSnapshotIntervalMs: 0,
    });
    const deadline = Date.now() + 10000;
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    fs.writeFileSync(process.env.FONS_TEST_RESULT + ".ready", "1", "utf8");
    while (!fs.existsSync(process.env.FONS_TEST_BARRIER) && Date.now() < deadline) {
      Atomics.wait(sleeper, 0, 0, 5);
    }
    if (!fs.existsSync(process.env.FONS_TEST_BARRIER)) throw new Error("creation barrier missing");
    const ledger = ensureSessionForExternal(config, "shared-external-id", { title: "Shared external" });
    fs.writeFileSync(process.env.FONS_TEST_RESULT, JSON.stringify({ id: ledger.meta.id }), "utf8");
  `;
  try {
    const children = results.map((result, index) => runModuleChild(script, {
      FONS_TEST_ROOT: ws.root,
      FONS_TEST_DATA: ws.config.dataRoot,
      FONS_TEST_BARRIER: barrier,
      FONS_TEST_RESULT: result,
      FONS_TEST_CHILD: String(index),
    }));
    const deadline = Date.now() + 15_000;
    while (!results.every((result) => fs.existsSync(`${result}.ready`))) {
      if (Date.now() > deadline) throw new Error("external-create children did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    fs.writeFileSync(barrier, "go", "utf8");
    await Promise.all(children);
    const ids = results.map((result) => (JSON.parse(fs.readFileSync(result, "utf8")) as { id: string }).id);
    assert.equal(ids[0], ids[1]);
    assert.equal(listSessions(ws.config).filter((meta) => meta.external_id === "shared-external-id").length, 1);
  } finally {
    fs.rmSync(barrier, { force: true });
    ws.cleanup();
  }
});

test("forget visibility covers events appended after impact snapshot", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-29T12:00:00.000Z") });
  const ws = makeWorkspace("fons-mnemosyne-forget-append-race-");
  try {
    const ledger = startSession(ws.config, { title: "Forget append race" });
    const first = ledger.append("user.message", { text: "forget-race-first" });
    assert.ok(first);
    t.mock.timers.tick(5);
    const rangeEnd = ledger.append("user.message", { text: "forget-race-range-end" });
    assert.ok(rangeEnd);
    let concurrent: FonsEvent | null = null;
    let injected = false;
    const originalRename = fs.renameSync;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (!injected && path.dirname(String(to)) === ws.config.paths.tombstones) {
        injected = true;
        concurrent = ledger.append("user.message", { text: "forget-race-concurrent-secret" });
      }
      return originalRename(from, to);
    }) as typeof fs.renameSync);

    const applied = applyForget(ws.config, first.ts_utc, rangeEnd.ts_utc, { dryRun: false });
    assert.equal(injected, true, "concurrent append interleaving was not injected");
    assert.ok(concurrent);
    const concurrentEvent = concurrent as FonsEvent;
    assert.equal(applied.manifest.event_ids.includes(concurrentEvent.event_id), false);
    const visible = visibleSessionView(ws.config, SessionLedger.openReadOnly(ws.config, ledger.meta.id));
    assert.equal(visible.events.some((event) => event.event_id === concurrentEvent.event_id), false);
    assert.equal(buildContext(ws.config, "forget-race-concurrent-secret").event_ids.includes(concurrentEvent.event_id), false);

    restoreForget(ws.config, applied.manifest.id);
    const restored = visibleSessionView(ws.config, SessionLedger.openReadOnly(ws.config, ledger.meta.id));
    assert.equal(restored.events.some((event) => event.event_id === concurrentEvent.event_id), true);
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("read-only verification rejects a foreign session chain even when hashes are recomputed", () => {
  const ws = makeWorkspace("fons-mnemosyne-foreign-chain-");
  try {
    const ledger = startSession(ws.config, { title: "Foreign chain" });
    const event = ledger.events[0];
    const { hash: _hash, ...base } = event;
    const foreign = { ...base, session_id: "ses_foreign", hash: "" };
    foreign.hash = sha256(canonicalJson(foreign));
    fs.writeFileSync(ledger.eventsFile, `${JSON.stringify(foreign)}\n`, "utf8");

    const verification = SessionLedger.openReadOnly(ws.config, ledger.meta.id)
      .verifyReadOnly({ checkMeta: false });
    assert.equal(verification.ok, false);
    assert.ok(verification.issues.some((issue) => issue.includes("foreign session id")));
  } finally {
    ws.cleanup();
  }
});

test("failed reaper-guard cleanup cannot leak the primary lock", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-reap-cleanup-failure-");
  const lockFile = path.join(ws.root, "reap-cleanup.lock");
  const reapFile = `${lockFile}.reap`;
  try {
    const release = acquireLock(lockFile);
    const originalRm = fs.rmSync;
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === reapFile) {
        throw Object.assign(new Error("simulated reaper cleanup failure"), { code: "EACCES" });
      }
      return (originalRm as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.rmSync);
    assert.throws(() => release(), /Failed to release lock:.*\.reap/);
    assert.equal(fs.existsSync(lockFile), false, "primary lock leaked after guard cleanup failure");
  } finally {
    t.mock.restoreAll();
    fs.rmSync(reapFile, { force: true });
    ws.cleanup();
  }
});

test("snapshot locking preserves live owners and replacement lock inodes", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-snapshot-lock-owner-");
  const lockFile = path.join(ws.config.paths.snapshots, ".lock");
  try {
    fs.writeFileSync(lockFile, `${process.pid}\n${Date.now()}\n`, "utf8");
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(lockFile, old, old);
    const liveIdentity = fs.statSync(lockFile);
    assert.throws(() => snapshot(ws.config, { force: true }), /Another snapshot is in progress/);
    const after = fs.statSync(lockFile);
    assert.equal(after.dev, liveIdentity.dev);
    assert.equal(after.ino, liveIdentity.ino, "a live old snapshot lock was reclaimed");
    fs.rmSync(lockFile, { force: true });

    fs.writeFileSync(path.join(ws.root, "snapshot-lock.txt"), "snapshot\n", "utf8");
    const replacement = path.join(ws.root, "snapshot-lock.replacement");
    const replacementContent = `${process.pid}\n${Date.now()}\nreplacement\n`;
    fs.writeFileSync(replacement, replacementContent, "utf8");
    let replaced = false;
    const originalWrite = fs.writeFileSync;
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (!replaced && String(file).endsWith("exclude")) {
        replaced = true;
        fs.rmSync(lockFile, { force: true });
        fs.renameSync(replacement, lockFile);
      }
      return (originalWrite as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.writeFileSync);
    const result = snapshot(ws.config, { force: true });
    assert.equal(replaced, true, "snapshot lock replacement interleaving was not injected");
    assert.ok(result.snapshot, result.reason);
    assert.equal(fs.readFileSync(lockFile, "utf8"), replacementContent, "snapshot release removed a replacement lock");
  } finally {
    t.mock.restoreAll();
    fs.rmSync(lockFile, { force: true });
    ws.cleanup();
  }
});

test("closed-session rejection happens before oversized payload blob persistence", () => {
  const ws = makeWorkspace("fons-mnemosyne-closed-blob-guard-");
  try {
    const ledger = startSession(ws.config, { title: "Closed blob guard" });
    closeSession(ws.config, ledger.meta.id);
    const before = fs.readdirSync(ws.config.paths.blobs).sort();
    const strictConfig = { ...ws.config, blobThresholdBytes: 0, maxEventBytes: 32 };
    const closed = SessionLedger.open(strictConfig, ledger.meta.id);
    assert.throws(
      () => closed.append("note", { text: "must-not-persist".repeat(100) }),
      /is closed/,
    );
    assert.deepEqual(fs.readdirSync(ws.config.paths.blobs).sort(), before);
  } finally {
    ws.cleanup();
  }
});

test("close retry cannot replace the durable terminal summary with a later argument", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-close-summary-divergence-");
  try {
    const ledger = startSession(ws.config, { title: "Close summary divergence" });
    const summaryFile = sessionFile(ws.config, ledger.meta.id, "summary.md");
    const originalWrite = fs.writeFileSync;
    let failed = false;
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === summaryFile && !failed) {
        failed = true;
        throw Object.assign(new Error("simulated summary failure"), { code: "EACCES" });
      }
      return (originalWrite as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.writeFileSync);
    assert.throws(
      () => closeSession(ws.config, ledger.meta.id, { summary: "durable-A" }),
      /simulated summary failure/,
    );
    closeSession(ws.config, ledger.meta.id, { summary: "retry-B" });
    const closed = getSession(ws.config, ledger.meta.id);
    assert.equal(closed.meta.summary, "durable-A");
    assert.equal(fs.readFileSync(summaryFile, "utf8"), "durable-A");
    assert.equal(closed.events.filter((event) => event.type === "session.end").length, 1);
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("visible session listing omits tampered ledgers instead of failing open", () => {
  const ws = makeWorkspace("fons-mnemosyne-visible-list-verify-");
  try {
    const valid = startSession(ws.config, { title: "Valid visible" });
    const tampered = startSession(ws.config, { title: "Tampered hidden" });
    const event = tampered.events[0];
    event.payload = { title: "tampered" };
    fs.writeFileSync(tampered.eventsFile, `${JSON.stringify(event)}\n`, "utf8");
    const visible = listVisibleSessions(ws.config);
    assert.deepEqual(visible.map((meta) => meta.id), [valid.meta.id]);
  } finally {
    ws.cleanup();
  }
});

test("core writes serialize with forget through the adaptation lock", async () => {
  const ws = makeWorkspace("fons-mnemosyne-core-write-lock-");
  const ready = path.join(ws.root, "child-ready");
  const done = path.join(ws.root, "child-done");
  const script = `
import fs from "node:fs";
const { getConfig } = await import(${JSON.stringify(coreModuleUrl("config"))});
const { setCoreMemory } = await import(${JSON.stringify(coreModuleUrl("search"))});
const config = getConfig({
  workspaceRoot: process.env.FONS_TEST_ROOT,
  dataRoot: process.env.FONS_TEST_DATA,
  fsync: false,
});
fs.writeFileSync(process.env.FONS_TEST_READY, "ready");
setCoreMemory(config, "profile.md", "# User profile\\n\\n- locked-write\\n");
fs.writeFileSync(process.env.FONS_TEST_DONE, "done");
`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
    env: {
      ...process.env,
      FONS_TEST_ROOT: ws.root,
      FONS_TEST_DATA: ws.config.dataRoot,
      FONS_TEST_READY: ready,
      FONS_TEST_DONE: done,
    },
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const exited = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? -1));
  });
  const release = acquireLock(path.join(ws.config.paths.state, "adaptation.json.lock"));
  try {
    for (let attempt = 0; !fs.existsSync(ready) && attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(fs.existsSync(ready), true, stderr);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(fs.existsSync(done), false);
  } finally {
    release();
  }
  try {
    assert.equal(await exited, 0, stderr);
    assert.equal(fs.existsSync(done), true);
    assert.match(getCoreMemory(ws.config)["profile.md"], /locked-write/);
  } finally {
    ws.cleanup();
  }
});

test("forget quarantines unprovenanced core memory until restore or explicit rewrite", () => {
  const ws = makeWorkspace("fons-mnemosyne-core-memory-forget-");
  try {
    const ledger = startSession(ws.config, { title: "Core memory forget" });
    const event = ledger.append("user.message", { text: "core-forget-event" });
    assert.ok(event);
    setCoreMemory(ws.config, "profile.md", "# User profile\n\n- core-forget-secret\n");
    const applied = applyForget(ws.config, event.ts_utc, event.ts_utc, { dryRun: false });
    assert.doesNotMatch(JSON.stringify(getCoreMemory(ws.config)), /core-forget-secret/);
    assert.doesNotMatch(buildContext(ws.config, "profile").markdown, /core-forget-secret/);
    assert.doesNotMatch(JSON.stringify(buildProfile(ws.config, { ensure: false })), /core-forget-secret/);
    assert.doesNotMatch(JSON.stringify(buildHybridMemory(ws.config, "profile", { ensurePages: false })), /core-forget-secret/);

    restoreForget(ws.config, applied.manifest.id);
    assert.match(JSON.stringify(getCoreMemory(ws.config)), /core-forget-secret/);

    const reapplied = applyForget(ws.config, event.ts_utc, event.ts_utc, { dryRun: false });
    setCoreMemory(ws.config, "profile.md", "# User profile\n\n- Reviewed safe fact\n");
    assert.match(JSON.stringify(getCoreMemory(ws.config)), /Reviewed safe fact/);
    assert.doesNotMatch(JSON.stringify(getCoreMemory(ws.config)), /core-forget-secret/);
    restoreForget(ws.config, reapplied.manifest.id);
  } finally {
    ws.cleanup();
  }
});
