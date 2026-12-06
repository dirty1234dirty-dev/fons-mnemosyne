import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SessionLedger } from "../core/ledger.js";
import { isSessionMeta } from "../core/session-meta.js";
import {
  closeSession,
  getCurrentSessionId,
  getSession,
  recoverOpenSessions,
  setCurrentSession,
  startSession,
} from "../core/sessions.js";
import type { FonsConfig, SessionMeta } from "../core/types.js";
import { acquireLock } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

function coreModuleUrl(name: string): string {
  return new URL(`../core/${name}.js`, import.meta.url).href;
}

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  timedOut: boolean;
  error?: Error;
}

interface ManagedChild {
  child: ChildProcess;
  ready: Promise<void>;
  done: Promise<ChildResult>;
  stop: () => void;
}

function startModuleChild(
  script: string,
  env: Record<string, string>,
  timeoutMs = 10_000,
): ManagedChild {
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  let readySettled = false;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A child used only for a later file barrier may never need its ready promise.
  void ready.catch(() => {});

  const done = new Promise<ChildResult>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (result: ChildResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (!readySettled) {
        readySettled = true;
        rejectReady(
          new Error(
            `child exited before ready${result.stderr ? `: ${result.stderr.trim()}` : ""}`,
          ),
        );
      }
      resolve(result);
    };

    child.on("message", (message: unknown) => {
      if (message === "ready" && !readySettled) {
        readySettled = true;
        resolveReady();
      }
    });
    child.once("error", (error: Error) => {
      finish({ code: null, signal: null, stderr, timedOut: false, error });
    });
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      finish({ code, signal, stderr, timedOut: false });
    });
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, signal: null, stderr, timedOut: true });
    }, timeoutMs);
  });

  return {
    child,
    ready,
    done,
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    },
  };
}

function assertChildSucceeded(result: ChildResult, label: string): void {
  assert.equal(result.timedOut, false, `${label} timed out${result.stderr ? `: ${result.stderr}` : ""}`);
  assert.equal(result.error, undefined, `${label} failed to spawn: ${result.error?.message ?? ""}`);
  assert.equal(
    result.code,
    0,
    `${label} exited ${result.code ?? result.signal ?? "without a status"}${result.stderr ? `: ${result.stderr}` : ""}`,
  );
}

function waitForFileSync(file: string, timeoutMs: number): boolean {
  const deadline = Date.now() + timeoutMs;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  while (!fs.existsSync(file)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    Atomics.wait(sleeper, 0, 0, Math.min(20, remaining));
  }
  return true;
}

interface OwnerReleaseResult {
  elapsedMs: number;
  ownerIdentity: { dev: number; ino: number };
}

async function runOwnerReleaseAgainstActiveReaper(
  lockFile: string,
  beforeGo: () => void = () => {},
): Promise<OwnerReleaseResult> {
  const readyFile = `${lockFile}.owner-ready`;
  const goFile = `${lockFile}.owner-go`;
  const doneFile = `${lockFile}.owner-done`;
  const script = `
    import fs from "node:fs";
    import { acquireLock } from ${JSON.stringify(coreModuleUrl("util"))};
    const lockFile = process.env.FONS_TEST_LOCK;
    const readyFile = process.env.FONS_TEST_READY;
    const goFile = process.env.FONS_TEST_GO;
    const doneFile = process.env.FONS_TEST_DONE;
    const release = acquireLock(lockFile, { timeoutMs: 3000 });
    const identity = fs.statSync(lockFile);
    fs.writeFileSync(readyFile, JSON.stringify({ dev: identity.dev, ino: identity.ino }), "utf8");
    process.send?.("ready");
    const deadline = Date.now() + 5000;
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(goFile) && Date.now() < deadline) {
      Atomics.wait(sleeper, 0, 0, 5);
    }
    if (!fs.existsSync(goFile)) throw new Error("owner release was not started");
    const started = Date.now();
    release();
    fs.writeFileSync(doneFile, JSON.stringify({ elapsedMs: Date.now() - started }), "utf8");
  `;
  const owner = startModuleChild(script, {
    FONS_TEST_LOCK: lockFile,
    FONS_TEST_READY: readyFile,
    FONS_TEST_GO: goFile,
    FONS_TEST_DONE: doneFile,
  });
  let releaseReap: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    releaseReap = acquireLock(`${lockFile}.reap`, { timeoutMs: 1000 });
    await owner.ready;
    beforeGo();
    fs.writeFileSync(goFile, "go\n", "utf8");
    timer = setTimeout(() => {
      releaseReap?.();
      releaseReap = undefined;
    }, 200);
    const result = await owner.done;
    clearTimeout(timer);
    timer = undefined;
    releaseReap?.();
    releaseReap = undefined;
    assertChildSucceeded(result, "lock owner");
    const ownerIdentity = JSON.parse(fs.readFileSync(readyFile, "utf8")) as OwnerReleaseResult["ownerIdentity"];
    const releaseResult = JSON.parse(fs.readFileSync(doneFile, "utf8")) as { elapsedMs: number };
    return { elapsedMs: releaseResult.elapsedMs, ownerIdentity };
  } finally {
    if (timer) clearTimeout(timer);
    releaseReap?.();
    owner.stop();
    await owner.done;
  }
}

function metaTip(meta: SessionMeta): Pick<SessionMeta, "event_count" | "last_seq" | "last_hash"> {
  return {
    event_count: meta.event_count,
    last_seq: meta.last_seq,
    last_hash: meta.last_hash,
  };
}

function markOld(file: string): void {
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(file, old, old);
}

function readMeta(config: FonsConfig, sessionId: string): SessionMeta {
  return JSON.parse(
    fs.readFileSync(path.join(config.paths.sessions, sessionId, "meta.json"), "utf8"),
  ) as SessionMeta;
}

test("lock release waits for an active reaper and removes its exact published lock", async () => {
  const ws = makeWorkspace("fons-mnemosyne-regression-release-wait-");
  const lockFile = path.join(ws.root, "release-wait.lock");
  try {
    const result = await runOwnerReleaseAgainstActiveReaper(lockFile);
    assert.ok(
      result.elapsedMs >= 150,
      `release returned before the active reaper guard was released (${result.elapsedMs}ms)`,
    );
    assert.equal(fs.existsSync(lockFile), false, "release must remove the inode it published");

    const reacquire = acquireLock(lockFile, { timeoutMs: 500 });
    reacquire();
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    ws.cleanup();
  }
});

test("lock release preserves a replacement inode while an active reaper serializes handoff", async () => {
  const ws = makeWorkspace("fons-mnemosyne-regression-release-inode-");
  const lockFile = path.join(ws.root, "release-inode.lock");
  const replacementFile = `${lockFile}.replacement`;
  let replacementIdentity: { dev: number; ino: number } | undefined;
  try {
    const result = await runOwnerReleaseAgainstActiveReaper(lockFile, () => {
      const originalIdentity = fs.statSync(lockFile);
      fs.writeFileSync(replacementFile, `${process.pid}\n${Date.now()}\n`, "utf8");
      const candidateIdentity = fs.statSync(replacementFile);
      assert.ok(
        candidateIdentity.dev !== originalIdentity.dev || candidateIdentity.ino !== originalIdentity.ino,
        "replacement fixture must have a distinct inode",
      );
      fs.renameSync(replacementFile, lockFile);
      replacementIdentity = {
        dev: fs.statSync(lockFile).dev,
        ino: fs.statSync(lockFile).ino,
      };
    });
    assert.ok(
      result.elapsedMs >= 150,
      `release returned before the active reaper guard was released (${result.elapsedMs}ms)`,
    );
    assert.ok(replacementIdentity);
    const currentIdentity = fs.statSync(lockFile);
    assert.equal(currentIdentity.dev, replacementIdentity.dev);
    assert.equal(currentIdentity.ino, replacementIdentity.ino, "release removed a replacement lock");

    fs.rmSync(lockFile, { force: true });
    const reacquire = acquireLock(lockFile, { timeoutMs: 500 });
    reacquire();
  } finally {
    ws.cleanup();
  }
});

test("stale reaping preserves unreadable and unknown owners but reclaims explicit ESRCH owners", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-stale-owner-");
  const unreadableLock = path.join(ws.root, "unreadable.lock");
  const unknownLock = path.join(ws.root, "unknown.lock");
  const deadLock = path.join(ws.root, "dead.lock");
  const deadPid = 424_242;
  try {
    fs.writeFileSync(unreadableLock, "unreadable-owner\n", "utf8");
    markOld(unreadableLock);
    const originalRead = fs.readFileSync;
    t.mock.method(fs, "readFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === unreadableLock) {
        throw Object.assign(new Error("simulated unreadable lock owner"), { code: "EACCES" });
      }
      return (originalRead as (...values: unknown[]) => string | Buffer)(file, ...args);
    }) as typeof fs.readFileSync);
    assert.throws(
      () => acquireLock(unreadableLock, { timeoutMs: 50, staleMs: 1 }),
      /Timed out/,
    );
    assert.equal((originalRead as (...values: unknown[]) => string | Buffer)(unreadableLock, "utf8"), "unreadable-owner\n");
    t.mock.restoreAll();

    for (const [index, metadata] of ["", "not-a-pid\n", "0\n"].entries()) {
      const lockFile = index === 0 ? unknownLock : `${unknownLock}.${index}`;
      fs.writeFileSync(lockFile, metadata, "utf8");
      markOld(lockFile);
      assert.throws(
        () => acquireLock(lockFile, { timeoutMs: 50, staleMs: 1 }),
        /Timed out/,
      );
      assert.equal(fs.existsSync(lockFile), true, "unknown owner metadata must not be reclaimed");
      assert.equal(fs.readFileSync(lockFile, "utf8"), metadata);
    }

    fs.writeFileSync(deadLock, `${deadPid}\n`, "utf8");
    markOld(deadLock);
    const originalKill = process.kill;
    t.mock.method(process, "kill", ((pid: number) => {
      if (pid === deadPid) {
        throw Object.assign(new Error("simulated dead lock owner"), { code: "ESRCH" });
      }
      return originalKill(pid, 0);
    }) as typeof process.kill);
    const release = acquireLock(deadLock, { timeoutMs: 500, staleMs: 1 });
    release();
    assert.equal(fs.existsSync(deadLock), false, "an explicitly dead owner may be reclaimed");
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("recovery releases earlier sorted session locks when a later acquisition fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-recovery-lock-leak-");
  try {
    const first = startSession(ws.config, { title: "Recovery lock first" });
    const second = startSession(ws.config, { title: "Recovery lock second" });
    const ordered = [first, second].sort((a, b) => a.meta.id.localeCompare(b.meta.id));
    const earlier = ordered[0];
    const later = ordered[1];
    const earlierLock = path.join(earlier.dir, ".ledger.lock");
    const laterLock = path.join(later.dir, ".ledger.lock");
    const originalLink = fs.linkSync;
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === laterLock) {
        throw Object.assign(new Error("simulated later session lock failure"), { code: "EIO" });
      }
      return originalLink(from, to);
    }) as typeof fs.linkSync);

    assert.throws(
      () => recoverOpenSessions(ws.config, { force: true }),
      /simulated later session lock failure/,
    );
    assert.equal(fs.existsSync(earlierLock), false, "earlier acquired lock leaked");
    assert.equal(fs.existsSync(laterLock), false);

    const reacquire = acquireLock(earlierLock, { timeoutMs: 250 });
    reacquire();
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("zero and short event writes throw without advancing the acknowledged metadata tip", (t) => {
  for (const shortBytes of [0, 1]) {
    const ws = makeWorkspace(`fons-mnemosyne-regression-short-event-${shortBytes}-`);
    try {
      const original = startSession(ws.config, { title: `Short event ${shortBytes}` });
      original.append("note", { text: "before injected short write" });
      const writer = SessionLedger.open({ ...ws.config, fsync: true }, original.meta.id);
      const beforeMeta = { ...writer.meta };
      const beforeMetaRaw = fs.readFileSync(writer.metaFile, "utf8");
      const beforeEventCount = writer.events.length;
      let eventFd: number | undefined;
      let eventWrites = 0;
      let eventWriteObserved = false;
      const originalOpen = fs.openSync;
      const originalClose = fs.closeSync;
      const originalWrite = fs.writeSync;
      t.mock.method(fs, "openSync", ((file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
        const fd = (originalOpen as (...values: unknown[]) => number)(file, flags, mode);
        if (String(file) === writer.eventsFile && flags === "a") eventFd = fd;
        return fd;
      }) as typeof fs.openSync);
      t.mock.method(fs, "closeSync", ((fd: number) => {
        try {
          return (originalClose as (...values: unknown[]) => void)(fd);
        } finally {
          if (fd === eventFd) eventFd = undefined;
        }
      }) as typeof fs.closeSync);
      t.mock.method(fs, "writeSync", ((fd: number, ...args: unknown[]) => {
        if (fd !== eventFd) {
          return (originalWrite as (...values: unknown[]) => number)(fd, ...args);
        }
        eventWriteObserved = true;
        if (shortBytes === 0) return 0;
        if (++eventWrites > 1) return 0;
        const data = args[0] as string | Uint8Array;
        const offset = typeof args[1] === "number" ? args[1] : 0;
        const requested = typeof args[2] === "number" ? args[2] : data.length - offset;
        const length = Math.min(shortBytes, requested);
        const position = typeof args[3] === "number" ? args[3] : null;
        return (originalWrite as (...values: unknown[]) => number)(
          fd,
          data,
          offset,
          length,
          position,
        );
      }) as typeof fs.writeSync);

      assert.throws(
        () => writer.append("note", { text: "must not be acknowledged" }),
        /short write/i,
      );
      assert.equal(eventWriteObserved, true, "event write fault was not injected");
      assert.deepEqual(metaTip(writer.meta), metaTip(beforeMeta));
      assert.equal(writer.events.length, beforeEventCount);
      assert.equal(fs.readFileSync(writer.metaFile, "utf8"), beforeMetaRaw);

      t.mock.restoreAll();
      const retried = writer.append("note", { text: "after short write" });
      assert.ok(retried);
      assert.equal(retried.seq, beforeMeta.last_seq + 1);
      assert.equal(retried.prev_hash, beforeMeta.last_hash);
      assert.equal(writer.verify().ok, true);
    } finally {
      t.mock.restoreAll();
      ws.cleanup();
    }
  }
});

test("writable append refuses interior NOT-JSON corruption without changing evidence", () => {
  const ws = makeWorkspace("fons-mnemosyne-regression-interior-json-");
  try {
    const ledger = startSession(ws.config, { title: "Interior JSON corruption" });
    ledger.append("note", { text: "first valid event" });
    ledger.append("note", { text: "second valid event" });
    const eventsFile = path.join(ledger.dir, "events.jsonl");
    const lines = fs.readFileSync(eventsFile, "utf8").trimEnd().split("\n");
    const corrupted = [lines[0], "NOT-JSON", ...lines.slice(1)].join("\n") + "\n";
    fs.writeFileSync(eventsFile, corrupted, "utf8");
    const metaBefore = fs.readFileSync(ledger.metaFile, "utf8");
    const eventCountBefore = ledger.events.length;
    const tipBefore = metaTip(ledger.meta);

    assert.throws(
      () => ledger.append("note", { text: "must not follow corrupt evidence" }),
      /JSON|corrupt/i,
    );
    assert.equal(fs.readFileSync(eventsFile, "utf8"), corrupted);
    assert.equal(fs.readFileSync(ledger.metaFile, "utf8"), metaBefore);
    assert.equal(ledger.events.length, eventCountBefore);
    assert.deepEqual(metaTip(ledger.meta), tipBefore);
  } finally {
    ws.cleanup();
  }
});

test("failed metadata publication never opens a missing or invalid meta.json window", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-meta-crash-hole-");
  try {
    const ledger = startSession(ws.config, { title: "Metadata crash hole" });
    const oldRaw = fs.readFileSync(ledger.metaFile, "utf8");
    const observations: Array<{ exists: boolean; valid: boolean }> = [];
    const observe = (): void => {
      let exists = false;
      let valid = false;
      try {
        const raw = fs.readFileSync(ledger.metaFile, "utf8");
        exists = true;
        valid = isSessionMeta(JSON.parse(raw), ledger.meta.id);
      } catch {
        // Record the exact crash-hole state rather than hiding it.
      }
      observations.push({ exists, valid });
    };
    let publicationFailures = 0;
    const originalRename = fs.renameSync;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      const touchesMeta = String(from) === ledger.metaFile || String(to) === ledger.metaFile;
      if (touchesMeta) observe();
      if (String(to) === ledger.metaFile) {
        publicationFailures++;
        throw Object.assign(new Error("simulated metadata publication failure"), { code: "EACCES" });
      }
      const result = originalRename(from, to);
      if (touchesMeta) observe();
      return result;
    }) as typeof fs.renameSync);

    assert.throws(
      () => ledger.updateMeta({ title: "Metadata publication replacement" }),
      /simulated metadata publication failure/,
    );
    assert.ok(publicationFailures > 0, "metadata publication fault was not injected");
    assert.ok(observations.length > 0);
    assert.ok(
      observations.every((observation) => observation.exists && observation.valid),
      `meta.json was absent or invalid during publication: ${JSON.stringify(observations)}`,
    );

    const finalRaw = fs.readFileSync(ledger.metaFile, "utf8");
    const finalMeta = JSON.parse(finalRaw) as SessionMeta;
    assert.equal(isSessionMeta(finalMeta, ledger.meta.id), true);
    assert.ok(
      finalRaw === oldRaw || finalMeta.title === "Metadata publication replacement",
      "failed publication must leave either the complete old meta or the complete new meta",
    );
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("recovery revalidation preserves a newer open session view and aggregate index", async (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-newer-recovery-");
  const readyFile = path.join(ws.root, "newer-child-ready");
  const triggerFile = path.join(ws.root, "newer-child-trigger");
  const doneFile = path.join(ws.root, "newer-child-done");
  const script = `
    import fs from "node:fs";
    import { getConfig } from ${JSON.stringify(coreModuleUrl("config"))};
    import { startSession, recoverOpenSessions } from ${JSON.stringify(coreModuleUrl("sessions"))};
    process.send?.("ready");
    const deadline = Date.now() + 10000;
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(process.env.FONS_TEST_TRIGGER) && Date.now() < deadline) {
      Atomics.wait(sleeper, 0, 0, 10);
    }
    if (!fs.existsSync(process.env.FONS_TEST_TRIGGER)) throw new Error("recovery trigger missing");
    Atomics.wait(sleeper, 0, 0, 20);
    const config = getConfig({
      workspaceRoot: process.env.FONS_TEST_ROOT,
      dataRoot: process.env.FONS_TEST_DATA,
      fsync: false,
      minSnapshotIntervalMs: 0,
    });
    const newer = startSession(config, { title: "Newer concurrent recovery" });
    newer.append("note", { text: "newer-recovery-race-canary" });
    recoverOpenSessions(config, { force: true });
    fs.writeFileSync(process.env.FONS_TEST_DONE, JSON.stringify({ sessionId: newer.meta.id }), "utf8");
  `;
  const child = startModuleChild(script, {
    FONS_TEST_ROOT: ws.root,
    FONS_TEST_DATA: ws.config.dataRoot,
    FONS_TEST_TRIGGER: triggerFile,
    FONS_TEST_DONE: doneFile,
  }, 15_000);
  try {
    const older = startSession(ws.config, { title: "Older recovery snapshot" });
    older.append("note", { text: "older-recovery-race-canary" });
    await child.ready;

    let paused = false;
    const originalReaddir = fs.readdirSync;
    t.mock.method(fs, "readdirSync", ((...args: unknown[]) => {
      const entries = (originalReaddir as (...values: unknown[]) => unknown)(...args);
      if (!paused && String(args[0]) === ws.config.paths.sessions) {
        paused = true;
        fs.writeFileSync(triggerFile, "go\n", "utf8");
        assert.equal(
          waitForFileSync(triggerFile, 1000),
          true,
          "newer session child was not triggered",
        );
      }
      return entries;
    }) as typeof fs.readdirSync);

    recoverOpenSessions(ws.config, { sessionId: older.meta.id, force: true });
    assert.equal(paused, true, "stale session-list snapshot interleaving was not injected");
    assertChildSucceeded(await child.done, "newer recovery session");
    const { sessionId: newerId } = JSON.parse(fs.readFileSync(doneFile, "utf8")) as { sessionId: string };
    const newerRecovery = path.join(ws.config.paths.recovery, `${newerId}.md`);
    const newerFull = path.join(ws.config.paths.sessions, newerId, "session.md");
    assert.equal(fs.existsSync(newerRecovery), true, "newer per-session recovery view was deleted");
    assert.match(fs.readFileSync(newerRecovery, "utf8"), /newer-recovery-race-canary/);
    assert.match(fs.readFileSync(newerFull, "utf8"), /newer-recovery-race-canary/);

    const index = JSON.parse(
      fs.readFileSync(path.join(ws.config.paths.recovery, "index.json"), "utf8"),
    ) as { latest: string; sessions: Array<{ session_id: string }> };
    assert.equal(index.latest, newerId);
    assert.deepEqual(
      index.sessions.map((session) => session.session_id).sort(),
      [older.meta.id, newerId].sort(),
    );
    assert.match(
      fs.readFileSync(path.join(ws.config.paths.recovery, "latest.md"), "utf8"),
      /newer-recovery-race-canary/,
    );
  } finally {
    t.mock.restoreAll();
    child.stop();
    await child.done;
    ws.cleanup();
  }
});

test("close retry after summary failure finalizes derived state without duplicate session.end", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-close-retry-");
  try {
    const ledger = startSession(ws.config, { title: "Close finalization retry" });
    ledger.append("note", { text: "close retry canary" });
    const summaryFile = path.join(ledger.dir, "summary.md");
    const markdownFile = path.join(ledger.dir, "session.md");
    const recoveryFile = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
    const summary = "close-retry-summary";
    let failSummary = true;
    const originalWrite = fs.writeFileSync;
    t.mock.method(fs, "writeFileSync", ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(file) === summaryFile && failSummary) {
        failSummary = false;
        throw Object.assign(new Error("simulated derived summary failure"), { code: "EACCES" });
      }
      return (originalWrite as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.writeFileSync);

    assert.throws(
      () => closeSession(ws.config, ledger.meta.id, { summary, reason: "retry reason" }),
      /simulated derived summary failure/,
    );
    assert.equal(failSummary, false, "derived summary fault was not injected");

    closeSession(ws.config, ledger.meta.id, { summary, reason: "retry reason" });
    const closed = getSession(ws.config, ledger.meta.id);
    assert.equal(closed.meta.status, "closed");
    assert.equal(closed.meta.summary, summary);
    assert.equal(closed.meta.close_reason, "retry reason");
    assert.equal(closed.events.filter((event) => event.type === "session.end").length, 1);
    assert.equal(fs.readFileSync(summaryFile, "utf8"), summary);
    assert.match(fs.readFileSync(markdownFile, "utf8"), /close-retry-summary/);
    assert.equal(fs.existsSync(recoveryFile), false);
    assert.equal(getCurrentSessionId(ws.config), undefined);
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

test("closed-session current cleanup cannot erase a concurrently selected open session", async (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-current-cas-");
  const signalFile = path.join(ws.root, "select-current-signal");
  const doneFile = path.join(ws.root, "select-current-done");
  const script = `
    import fs from "node:fs";
    import { getConfig } from ${JSON.stringify(coreModuleUrl("config"))};
    import { setCurrentSession } from ${JSON.stringify(coreModuleUrl("sessions"))};
    process.send?.("ready");
    const deadline = Date.now() + 10000;
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(process.env.FONS_TEST_SIGNAL) && Date.now() < deadline) {
      Atomics.wait(sleeper, 0, 0, 10);
    }
    if (!fs.existsSync(process.env.FONS_TEST_SIGNAL)) throw new Error("selection signal missing");
    const config = getConfig({
      workspaceRoot: process.env.FONS_TEST_ROOT,
      dataRoot: process.env.FONS_TEST_DATA,
      fsync: false,
      minSnapshotIntervalMs: 0,
    });
    setCurrentSession(config, process.env.FONS_TEST_SESSION);
    fs.writeFileSync(process.env.FONS_TEST_DONE, "selected\\n", "utf8");
  `;
  const older = startSession(ws.config, { title: "Older closed current" });
  const newer = startSession(ws.config, { title: "Newer open current" });
  const child = startModuleChild(script, {
    FONS_TEST_ROOT: ws.root,
    FONS_TEST_DATA: ws.config.dataRoot,
    FONS_TEST_SIGNAL: signalFile,
    FONS_TEST_DONE: doneFile,
    FONS_TEST_SESSION: newer.meta.id,
  }, 15_000);
  try {
    setCurrentSession(ws.config, older.meta.id);
    await child.ready;

    const currentFile = path.join(ws.config.paths.state, "current.json");
    let selectionSignaled = false;
    const originalRm = fs.rmSync;
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === currentFile && !selectionSignaled) {
        selectionSignaled = true;
        fs.writeFileSync(signalFile, "select\n", "utf8");
        // A lock-based CAS may make the child wait until this cleanup exits.
        // The bounded pause still injects the race for an unlocked read/rm pair.
        waitForFileSync(doneFile, 750);
      }
      return (originalRm as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.rmSync);

    closeSession(ws.config, older.meta.id);
    assert.equal(selectionSignaled, true, "current cleanup interleaving was not injected");
    assertChildSucceeded(await child.done, "concurrent current-session selection");
    assert.equal(getCurrentSessionId(ws.config), newer.meta.id);
    assert.equal(readMeta(ws.config, newer.meta.id).status, "open");
  } finally {
    t.mock.restoreAll();
    child.stop();
    await child.done;
    ws.cleanup();
  }
});

test("failed post-publication lock acknowledgement removes the published live lock", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-lock-publication-");
  const lockFile = path.join(ws.root, "failed-publication.lock");
  let candidate: string | undefined;
  const originalLink = fs.linkSync;
  const originalRm = fs.rmSync;
  try {
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lockFile) {
        candidate = String(from);
        originalLink(from, to);
        throw Object.assign(new Error("simulated post-publication failure"), { code: "EIO" });
      }
      return originalLink(from, to);
    }) as typeof fs.linkSync);
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (candidate && String(file) === candidate) {
        throw Object.assign(new Error("simulated candidate cleanup failure"), { code: "EACCES" });
      }
      return (originalRm as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.rmSync);

    assert.throws(
      () => acquireLock(lockFile, { timeoutMs: 500 }),
      /simulated post-publication failure/,
    );
    assert.ok(candidate, "lock candidate was not observed");
    assert.equal(
      fs.existsSync(lockFile),
      false,
      "failed publication left a live lock at the public lock path",
    );
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});

function leaveCandidateAfterCleanupFailure(
  t: TestContext,
  lockFile: string,
): { candidate: string; metadata: string } {
  let candidate: string | undefined;
  const originalLink = fs.linkSync;
  const originalRm = fs.rmSync;
  try {
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lockFile) {
        candidate = String(from);
        throw Object.assign(new Error("simulated candidate publication failure"), { code: "EIO" });
      }
      return originalLink(from, to);
    }) as typeof fs.linkSync);
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (candidate && String(file) === candidate) {
        throw Object.assign(new Error("simulated candidate cleanup failure"), { code: "EACCES" });
      }
      return (originalRm as (...values: unknown[]) => void)(file, ...args);
    }) as typeof fs.rmSync);
    assert.throws(
      () => acquireLock(lockFile, { timeoutMs: 500 }),
      /simulated candidate publication failure/,
    );
    assert.ok(candidate, "failed candidate path was not observed");
    return { candidate, metadata: fs.readFileSync(candidate, "utf8") };
  } finally {
    t.mock.restoreAll();
  }
}

test("lock candidate sweeping removes stale dead owners but preserves live and unknown candidates", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-regression-lock-candidates-");
  const lockFile = path.join(ws.root, "candidate-sweep.lock");
  try {
    const { candidate, metadata } = leaveCandidateAfterCleanupFailure(t, lockFile);
    assert.equal(fs.existsSync(lockFile), false);

    fs.writeFileSync(candidate, metadata, "utf8");
    markOld(candidate);
    const releaseLive = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    releaseLive();
    assert.equal(fs.existsSync(candidate), true, "a live candidate was swept");

    const deadPid = 424_243;
    const deadMetadata = metadata.replace(String(process.pid), String(deadPid));
    assert.notEqual(deadMetadata, metadata, "candidate metadata did not contain its owner pid");
    fs.writeFileSync(candidate, deadMetadata, "utf8");
    markOld(candidate);
    const originalKill = process.kill;
    t.mock.method(process, "kill", ((pid: number) => {
      if (pid === deadPid) {
        throw Object.assign(new Error("simulated dead candidate owner"), { code: "ESRCH" });
      }
      return originalKill(pid, 0);
    }) as typeof process.kill);
    const releaseDead = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    releaseDead();
    assert.equal(fs.existsSync(candidate), false, "a stale candidate with an ESRCH owner was preserved");
    t.mock.restoreAll();

    fs.writeFileSync(candidate, "unknown-owner\n", "utf8");
    markOld(candidate);
    const releaseUnknown = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    releaseUnknown();
    assert.equal(fs.existsSync(candidate), true, "an unknown-owner candidate was swept");
  } finally {
    t.mock.restoreAll();
    ws.cleanup();
  }
});
