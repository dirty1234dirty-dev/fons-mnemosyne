import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { sessionFile } from "../core/config.js";
import {
  closeSession,
  getCurrentSessionId,
  getSession,
  listSessions,
  recoverOpenSessions,
  setCurrentSession,
  startSession,
} from "../core/sessions.js";
import { acquireLock, atomicWriteJson, nowIso, readJsonl } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

interface WorkerMessage {
  type: string;
  [key: string]: unknown;
}

function observeWorker(worker: Worker): { waitFor: (type: string) => Promise<WorkerMessage> } {
  const messages: WorkerMessage[] = [];
  const waiters: Array<{
    type: string;
    resolve: (message: WorkerMessage) => void;
    reject: (error: Error) => void;
  }> = [];
  let failure: Error | undefined;
  let exited = false;

  const fail = (error: Error): void => {
    failure ??= error;
    for (const waiter of waiters.splice(0)) waiter.reject(error);
  };

  worker.on("message", (message: WorkerMessage) => {
    if (message.type === "worker-error") {
      fail(new Error(String(message.message)));
      return;
    }
    const waiterIndex = waiters.findIndex((waiter) => waiter.type === message.type);
    if (waiterIndex >= 0) {
      const [waiter] = waiters.splice(waiterIndex, 1);
      waiter?.resolve(message);
    } else {
      messages.push(message);
    }
  });
  worker.on("error", fail);
  worker.once("exit", (code) => {
    exited = true;
    if ((code ?? -1) !== 0) {
      fail(new Error(`Worker exited with code ${code ?? -1}`));
    } else if (waiters.length) {
      fail(new Error("Worker exited before expected message"));
    }
  });

  return {
    waitFor(type: string): Promise<WorkerMessage> {
      const index = messages.findIndex((entry) => entry.type === type);
      if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
      if (failure) return Promise.reject(failure);
      if (exited) return Promise.reject(new Error(`Worker exited before ${type} message`));
      return new Promise((resolve, reject) => {
        waiters.push({ type, resolve, reject });
      });
    },
  };
}

function workerExit(worker: Worker): Promise<number> {
  return new Promise((resolve) => {
    worker.once("exit", (code) => resolve(code ?? -1));
  });
}

test("recovery releases earlier session locks when a later lock acquisition fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-recovery-lock-rollback-");
  try {
    const ledgers = [
      startSession(ws.config, { title: "Lock rollback first" }),
      startSession(ws.config, { title: "Lock rollback second" }),
    ];
    const [first, second] = ledgers
      .map((ledger) => ledger.meta.id)
      .sort((a, b) => a.localeCompare(b));
    const firstLock = path.join(ws.config.paths.sessions, first, ".ledger.lock");
    const secondLock = path.join(ws.config.paths.sessions, second, ".ledger.lock");
    const recoveryLock = path.join(ws.config.paths.state, ".recovery.lock");
    const linkSync = fs.linkSync;

    t.mock.method(fs, "linkSync", ((existingPath: fs.PathLike, newPath: fs.PathLike) => {
      if (String(newPath) === secondLock) {
        throw Object.assign(new Error("controlled lock acquisition failure"), { code: "EIO" });
      }
      return linkSync(existingPath, newPath);
    }) as typeof fs.linkSync);

    assert.throws(
      () => recoverOpenSessions(ws.config, { force: true }),
      /controlled lock acquisition failure/,
    );
    assert.equal(fs.existsSync(firstLock), false, "the first acquired ledger lock leaked");
    assert.equal(fs.existsSync(recoveryLock), false, "the workspace recovery lock leaked");

    const releaseFirst = acquireLock(firstLock, { timeoutMs: 0 });
    releaseFirst();
    const releaseRecovery = acquireLock(recoveryLock, { timeoutMs: 0 });
    releaseRecovery();
  } finally {
    ws.cleanup();
  }
});

test("recovery lock serializes passes before a newer session can start", {
  timeout: 15_000,
}, async (t) => {
  const ws = makeWorkspace("fons-mnemosyne-recovery-serialized-");
  t.after(() => ws.cleanup());
  const sessionsPath = fileURLToPath(new URL("../core/sessions.js", import.meta.url));
  const utilPath = fileURLToPath(new URL("../core/util.js", import.meta.url));
  const recoveryLock = path.join(ws.config.paths.state, ".recovery.lock");
  const control = new Int32Array(new SharedArrayBuffer(4));
  const firstSource = `
    const { parentPort, workerData } = require("node:worker_threads");
    const { pathToFileURL } = require("node:url");
    (async () => {
      const { acquireLock } = await import(pathToFileURL(workerData.utilPath).href);
      const release = acquireLock(workerData.recoveryLock);
      parentPort.postMessage({ type: "first-holding" });
      Atomics.wait(workerData.control, 0, 0);
      release();
      parentPort.postMessage({ type: "first-done" });
    })().catch((error) => {
      parentPort.postMessage({ type: "worker-error", message: error instanceof Error ? error.message : String(error) });
      process.exitCode = 1;
    });
  `;
  const secondSource = `
    const { parentPort, workerData } = require("node:worker_threads");
    const { pathToFileURL } = require("node:url");
    (async () => {
      const { startSession, recoverOpenSessions } = await import(pathToFileURL(workerData.sessionsPath).href);
      parentPort.postMessage({ type: "second-ready" });
      const ledger = startSession(workerData.config, { title: "Newer open session" });
      ledger.append("user.message", { text: "newer-open-canary" });
      recoverOpenSessions(workerData.config, { force: true });
      parentPort.postMessage({ type: "second-done", sessionId: ledger.meta.id });
    })().catch((error) => {
      parentPort.postMessage({ type: "worker-error", message: error instanceof Error ? error.message : String(error) });
      process.exitCode = 1;
    });
  `;

  const first = new Worker(firstSource, {
    eval: true,
    workerData: { recoveryLock, utilPath, control },
  });
  const firstInbox = observeWorker(first);
  const firstExit = workerExit(first);
  let second: Worker | undefined;
  let secondInbox: ReturnType<typeof observeWorker> | undefined;
  let secondExit: Promise<number> | undefined;
  let newerSessionId: string | undefined;

  try {
    await firstInbox.waitFor("first-holding");
    second = new Worker(secondSource, {
      eval: true,
      workerData: { config: ws.config, sessionsPath },
    });
    secondInbox = observeWorker(second);
    secondExit = workerExit(second);
    await secondInbox.waitFor("second-ready");
    let secondCompleted = false;
    const secondDone = secondInbox.waitFor("second-done").then((message) => {
      secondCompleted = true;
      return message;
    });
    void secondDone.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(secondCompleted, false, "a newer session entered during an active recovery pass");

    Atomics.store(control, 0, 2);
    Atomics.notify(control, 0);
    const [done] = await Promise.all([secondDone, firstInbox.waitFor("first-done")]);
    newerSessionId = String(done.sessionId);
    assert.deepEqual(await Promise.all([firstExit, secondExit]), [0, 0]);
  } finally {
    Atomics.store(control, 0, 2);
    Atomics.notify(control, 0);
    await Promise.all([firstExit, ...(secondExit ? [secondExit] : [])]);
  }

  const sessionId = newerSessionId;
  assert.ok(sessionId, "the second worker did not report its session id");
  const recoveryFile = path.join(ws.config.paths.recovery, `${sessionId}.md`);
  const indexFile = path.join(ws.config.paths.recovery, "index.json");
  const latestFile = path.join(ws.config.paths.recovery, "latest.md");
  assert.equal(fs.existsSync(recoveryFile), true, "the newer open session lost its recovery view");
  assert.equal(JSON.parse(fs.readFileSync(indexFile, "utf8")).latest, sessionId);
  assert.match(fs.readFileSync(latestFile, "utf8"), /newer-open-canary/);
});

test("close retry after summary-write failure finalizes without a duplicate session.end", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-close-retry-");
  try {
    const ledger = startSession(ws.config, { title: "Close retry" });
    ledger.append("user.message", { text: "close-retry-canary" });
    const summaryFile = sessionFile(ws.config, ledger.meta.id, "summary.md");
    const writeFileSync = fs.writeFileSync;
    let failSummary = true;

    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (failSummary && String(file) === summaryFile) {
        failSummary = false;
        throw new Error("controlled summary-write failure");
      }
      return (writeFileSync as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.writeFileSync);

    assert.throws(
      () => closeSession(ws.config, ledger.meta.id, { summary: "durable close summary" }),
      /controlled summary-write failure/,
    );
    const afterFailure = getSession(ws.config, ledger.meta.id);
    assert.equal(afterFailure.meta.status, "closed");
    assert.equal(afterFailure.events.filter((event) => event.type === "session.end").length, 1);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")), false);

    const retried = closeSession(ws.config, ledger.meta.id);
    const finalized = getSession(ws.config, ledger.meta.id);
    assert.equal(retried.session.status, "closed");
    assert.equal(finalized.events.filter((event) => event.type === "session.end").length, 1);
    assert.equal(fs.readFileSync(summaryFile, "utf8"), "durable close summary");
    assert.match(
      fs.readFileSync(retried.markdown_file, "utf8"),
      /Status \| \*\*closed\*\*[\s\S]*close-retry-canary/,
    );
    const pages = readJsonl<{ text: string }>(
      sessionFile(ws.config, ledger.meta.id, "pages.jsonl"),
      { strict: true },
    );
    assert.equal(pages.length, 1);
    assert.match(pages[0].text, /close-retry-canary/);
    assert.equal(
      fs.existsSync(path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`)),
      false,
    );
    assert.equal(fs.existsSync(path.join(ws.config.paths.recovery, "latest.md")), false);
    assert.equal(fs.existsSync(path.join(ws.config.paths.recovery, "index.json")), false);
    assert.equal(getCurrentSessionId(ws.config), undefined);
  } finally {
    ws.cleanup();
  }
});

test("current-session CAS preserves an open session selected during metadata revalidation", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-current-cas-");
  try {
    const closed = startSession(ws.config, { title: "Closed selection" });
    closeSession(ws.config, closed.meta.id, { summary: "closed selection summary" });
    const open = startSession(ws.config, { title: "Concurrent open selection" });
    setCurrentSession(ws.config, closed.meta.id);

    const currentFile = path.join(ws.config.paths.state, "current.json");
    const closedMetaFile = sessionFile(ws.config, closed.meta.id, "meta.json");
    const readFileSync = fs.readFileSync;
    let selectedClosed = false;
    let injected = false;

    t.mock.method(fs, "readFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      const result = (readFileSync as (...values: unknown[]) => unknown)(file, ...args);
      const name = String(file);
      if (!selectedClosed && name === currentFile) {
        try {
          selectedClosed = JSON.parse(String(result)).session_id === closed.meta.id;
        } catch {
          selectedClosed = false;
        }
      }
      if (selectedClosed && !injected && name === closedMetaFile) {
        injected = true;
        atomicWriteJson(currentFile, {
          session_id: open.meta.id,
          updated_at: nowIso(),
        });
      }
      return result;
    }) as typeof fs.readFileSync);

    recoverOpenSessions(ws.config, { force: true });
    assert.equal(injected, true, "the concurrent selection was not injected");
    assert.equal(getCurrentSessionId(ws.config), open.meta.id);
    assert.equal(fs.existsSync(path.join(ws.config.paths.state, ".current.lock")), false);
  } finally {
    ws.cleanup();
  }
});

test("recovery locking keeps torn ledgers fatal to new-session startup", () => {
  const ws = makeWorkspace("fons-mnemosyne-recovery-strict-");
  try {
    const ledger = startSession(ws.config, { title: "Torn recovery ledger" });
    ledger.append("note", { text: "strict-recovery-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile);

    assert.throws(
      () => startSession(ws.config, { title: "Must not start" }),
      /failed read-only verification|cannot be recovered/,
    );
    assert.deepEqual(listSessions(ws.config).map((session) => session.id), [ledger.meta.id]);
    assert.deepEqual(fs.readFileSync(eventsFile), eventsBefore);
    assert.equal(fs.existsSync(sessionFile(ws.config, ledger.meta.id, "session.md")), false);
    const release = acquireLock(path.join(ws.config.paths.state, ".recovery.lock"), {
      timeoutMs: 0,
    });
    release();
  } finally {
    ws.cleanup();
  }
});
