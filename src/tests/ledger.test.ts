import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ensureSessionForExternal,
  recoverOpenSessions,
  regenerateSessionMarkdown,
  startSession,
} from "../core/sessions.js";
import { SessionLedger } from "../core/ledger.js";
import { acquireLock } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

test("ledger keeps a valid hash chain, dedupes, and maps external IDs", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-");
  try {
    const ledger = startSession(ws.config, {
      title: "Ledger test",
      externalId: "opencode-session-1",
      agent: "build",
      model: "test/model",
    });
    const sessionId = ledger.meta.id;

    ledger.append("user.message", { text: "We decided to use an append-only ledger." });
    const checkpoint = ledger.checkpoint("Ledger decision", "Append-only JSONL ledger.");
    assert.ok(checkpoint);

    const firstNote = ledger.append("note", { text: "dedupe me" }, { dedupeKey: "note-1" });
    const secondNote = ledger.append("note", { text: "dedupe me" }, { dedupeKey: "note-1" });
    assert.ok(firstNote);
    assert.equal(secondNote, null);
    assert.equal(ledger.meta.event_count, 4);

    const verification = ledger.verify();
    assert.equal(verification.ok, true, verification.issues.join("; "));
    assert.equal(verification.events, 4);

    for (let index = 0; index < ledger.events.length; index++) {
      const event = ledger.events[index];
      assert.equal(event.seq, index + 1);
      assert.equal(event.prev_hash, index === 0 ? "" : ledger.events[index - 1].hash);
    }

    const same = ensureSessionForExternal(ws.config, "opencode-session-1", {
      title: "Renamed session",
    });
    assert.equal(same.meta.id, sessionId);
    assert.equal(same.meta.title, "Renamed session");

    const markdownFile = path.join(ledger.dir, "session.md");
    fs.writeFileSync(markdownFile, "known-good markdown\n", "utf8");
    const eventsFile = path.join(ws.config.paths.sessions, sessionId, "events.jsonl");
    const lines = fs.readFileSync(eventsFile, "utf8").trimEnd().split("\n");
    const tampered = JSON.parse(lines[1]) as { payload: { text: string } };
    tampered.payload.text = "tampered";
    lines[1] = JSON.stringify(tampered);
    fs.writeFileSync(eventsFile, `${lines.join("\n")}\n`, "utf8");

    const opened = SessionLedger.open(ws.config, sessionId);
    const broken = opened.verify();
    assert.equal(broken.ok, false);
    assert.ok(broken.issues.some((issue) => issue.includes("hash mismatch")));
    assert.throws(
      () => opened.append("note", { text: "must not append" }),
      /broken hash chain/,
    );
    assert.throws(
      () => regenerateSessionMarkdown(ws.config, sessionId),
      /failed read-only verification/,
    );
    assert.equal(fs.readFileSync(markdownFile, "utf8"), "known-good markdown\n");
  } finally {
    ws.cleanup();
  }
});

test("failed first append leaves no publishable session and stale staging cannot poison startup", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-staged-create-");
  try {
    const originalAppend = SessionLedger.prototype.append;
    let failFirstAppend = true;
    t.mock.method(SessionLedger.prototype, "append", function (
      this: SessionLedger,
      ...args: Parameters<SessionLedger["append"]>
    ) {
      if (failFirstAppend) throw new Error("simulated first append failure");
      return originalAppend.apply(this, args);
    });

    assert.throws(
      () => startSession(ws.config, { title: "must not publish" }),
      /simulated first append failure/,
    );
    const entries = fs.readdirSync(ws.config.paths.sessions);
    assert.deepEqual(entries.filter((entry) => entry.startsWith("ses_")), []);
    assert.deepEqual(entries.filter((entry) => entry.startsWith(".staging-")), []);

    failFirstAppend = false;
    const staleStaging = path.join(ws.config.paths.sessions, ".staging-ses_crashed-deadbeef");
    fs.mkdirSync(staleStaging);
    fs.writeFileSync(path.join(staleStaging, "meta.json"), "{broken", "utf8");
    const ledger = startSession(ws.config, { title: "published after staging crash" });
    assert.equal(ledger.verify().ok, true);
    assert.equal(ledger.events[0]?.type, "session.start");
  } finally {
    ws.cleanup();
  }
});

test("ledger recovers stale meta and scans all dedupe keys after a crash window", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-stale-");
  try {
    const ledger = startSession(ws.config, { title: "Stale meta" });
    ledger.append("user.message", { text: "old" }, { dedupeKey: "old-key" });
    const metaFile = path.join(ws.config.paths.sessions, ledger.meta.id, "meta.json");
    const staleMeta = fs.readFileSync(metaFile, "utf8");

    const writer = SessionLedger.open(ws.config, ledger.meta.id);
    for (let index = 0; index < 205; index++) {
      writer.append("note", { text: `bulk-${index}` }, { dedupeKey: `bulk-${index}` });
    }
    const writerHead = writer.meta.last_hash;
    fs.writeFileSync(metaFile, staleMeta, "utf8");

    const duplicate = ledger.append("note", { text: "duplicate" }, { dedupeKey: "old-key" });
    const writerDuplicate = ledger.append(
      "note",
      { text: "duplicate writer key" },
      { dedupeKey: "bulk-0" },
    );
    assert.equal(duplicate, null);
    assert.equal(writerDuplicate, null);
    assert.equal(ledger.meta.event_count, 207);
    assert.equal(ledger.meta.last_seq, 207);
    assert.equal(ledger.meta.last_hash, writerHead);

    const appended = ledger.append("note", { text: "after stale meta" });
    assert.ok(appended);
    assert.equal(appended.seq, 208);
    assert.equal(appended.prev_hash, writerHead);
    const verification = ledger.verify();
    assert.equal(verification.ok, true, verification.issues.join("; "));
    assert.equal(verification.events, 208);
  } finally {
    ws.cleanup();
  }
});

test("missing events.jsonl fails verification and recovery before any events load", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-missing-events-");
  try {
    const ledger = startSession(ws.config, { title: "Missing events file" });
    fs.rmSync(ledger.eventsFile);
    const metaBefore = fs.readFileSync(ledger.metaFile, "utf8");

    const readOnly = SessionLedger.openReadOnly(ws.config, ledger.meta.id);
    assert.equal(readOnly.events.length, 0, "missing fixture must start with no loaded events");
    const verification = readOnly.verifyReadOnly({ checkMeta: false });
    assert.equal(verification.ok, false);
    assert.equal(verification.events, 0);
    assert.ok(verification.issues.includes("events.jsonl is missing"));

    assert.throws(
      () => recoverOpenSessions(ws.config, { force: true }),
      /failed read-only verification: events\.jsonl is missing/,
    );
    assert.throws(() => startSession(ws.config, { title: "must not start" }), /events\.jsonl is missing/);
    const writable = SessionLedger.open(ws.config, ledger.meta.id);
    assert.throws(() => writable.append("note", { text: "must not recreate history" }), /broken hash chain/);
    assert.equal(fs.existsSync(ledger.eventsFile), false, "writable open recreated missing history");
    assert.equal(fs.readFileSync(ledger.metaFile, "utf8"), metaBefore);
    assert.equal(fs.existsSync(path.join(ledger.dir, "session.md")), false);
    assert.equal(
      fs.existsSync(path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`)),
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("zero-byte events.jsonl fails closed without rewriting metadata", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-empty-events-");
  try {
    const ledger = startSession(ws.config, { title: "Empty events file" });
    fs.writeFileSync(ledger.eventsFile, "", "utf8");
    const metaBefore = fs.readFileSync(ledger.metaFile, "utf8");

    const readOnly = SessionLedger.openReadOnly(ws.config, ledger.meta.id);
    const verification = readOnly.verifyReadOnly({ checkMeta: false });
    assert.equal(verification.ok, false);
    assert.ok(verification.issues.includes("events.jsonl is empty"));
    assert.throws(
      () => recoverOpenSessions(ws.config, { force: true }),
      /failed read-only verification: events\.jsonl is empty/,
    );

    const writable = SessionLedger.open(ws.config, ledger.meta.id);
    assert.equal(writable.verify().ok, false);
    assert.throws(() => writable.append("note", { text: "must not append" }), /broken hash chain/);
    assert.equal(fs.readFileSync(ledger.eventsFile, "utf8"), "");
    assert.equal(fs.readFileSync(ledger.metaFile, "utf8"), metaBefore);
  } finally {
    ws.cleanup();
  }
});

test("ledger repairs torn UTF-8 tails without corrupting the previous event", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-repair-");
  try {
    const ledger = startSession(ws.config, { title: "Torn write" });
    ledger.append("user.message", { text: "中文與 emoji 😀" });
    const eventsFile = path.join(ws.config.paths.sessions, ledger.meta.id, "events.jsonl");
    const raw = fs.readFileSync(eventsFile, "utf8");
    fs.writeFileSync(eventsFile, raw.trimEnd(), "utf8");

    const reopened = SessionLedger.open(ws.config, ledger.meta.id);
    reopened.append("note", { text: "after newline repair" });
    const newlineVerification = reopened.verify();
    assert.equal(newlineVerification.ok, true, newlineVerification.issues.join("; "));

    fs.appendFileSync(
      eventsFile,
      '{"schema":1,"event_id":"torn","payload":{"text":"未完成',
      "utf8",
    );
    const repaired = SessionLedger.open(ws.config, ledger.meta.id);
    const verification = repaired.verify();
    assert.equal(verification.ok, true, verification.issues.join("; "));
    assert.equal(verification.events, 3);
    assert.equal(
      (repaired.events[1].payload as { text: string }).text,
      "中文與 emoji 😀",
    );
    repaired.append("note", { text: "after torn-tail repair" });
    assert.equal(repaired.verify().ok, true);
  } finally {
    ws.cleanup();
  }
});

test("ledger stays consistent when the meta write fails after the event is durable", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-meta-failure-");
  try {
    const ledger = startSession(ws.config, { title: "Meta failure" });
    const metaFile = path.join(ws.config.paths.sessions, ledger.meta.id, "meta.json");
    const renameSync = fs.renameSync;
    let failures = 2;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === metaFile && failures > 0) {
        failures--;
        throw Object.assign(new Error("simulated meta rename failure"), { code: "EACCES" });
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => ledger.append("note", { text: "durable" }, { dedupeKey: "meta-failure" }),
      /simulated meta rename failure/,
    );
    assert.equal(fs.existsSync(metaFile), true, "failed atomic replace must preserve old meta");
    const committed = ledger.lastEvent();
    assert.ok(committed);
    assert.equal(committed.type, "note");
    const reopened = SessionLedger.open(ws.config, ledger.meta.id);
    assert.equal(reopened.meta.last_seq, committed.seq);
    assert.equal(reopened.meta.last_hash, committed.hash);
    assert.equal(
      ledger.append("note", { text: "retry" }, { dedupeKey: "meta-failure" }),
      null,
    );
    const next = ledger.append("note", { text: "next" });
    assert.ok(next);
    assert.equal(next.seq, committed.seq + 1);
    assert.equal(next.prev_hash, committed.hash);
    const verification = ledger.verify();
    assert.equal(verification.ok, true, verification.issues.join("; "));
  } finally {
    ws.cleanup();
  }
});

test("ledger lock treats Windows EPERM as transient contention", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-lock-");
  try {
    const lockFile = path.join(ws.root, ".ledger.lock");
    fs.writeFileSync(lockFile, "2147483647\n", "utf8");
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(lockFile, old, old);
    const linkSync = fs.linkSync;
    let failedOnce = false;
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lockFile && !failedOnce) {
        failedOnce = true;
        throw Object.assign(new Error("simulated Windows lock contention"), { code: "EPERM" });
      }
      return (linkSync as (...values: unknown[]) => void)(from, to);
    }) as typeof fs.linkSync);
    const release = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    release();
    assert.equal(failedOnce, true);
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    ws.cleanup();
  }
});

test("lock publication exposes only fully initialized owner metadata", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-lock-publish-");
  try {
    const lockFile = path.join(ws.root, "publish.lock");
    const linkSync = fs.linkSync;
    let checked = false;
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lockFile) {
        assert.match(fs.readFileSync(String(from), "utf8"), new RegExp(`^${process.pid}\\n`));
        assert.equal(fs.existsSync(lockFile), false);
        checked = true;
      }
      return (linkSync as (...values: unknown[]) => void)(from, to);
    }) as typeof fs.linkSync);
    const release = acquireLock(lockFile);
    assert.equal(checked, true);
    release();
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    ws.cleanup();
  }
});

test("orphaned stale-lock reaper guards are reclaimable", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-reap-orphan-");
  try {
    const lockFile = path.join(ws.root, "orphan.lock");
    const reapFile = `${lockFile}.reap`;
    fs.writeFileSync(lockFile, "2147483647\n", "utf8");
    fs.writeFileSync(reapFile, "2147483647\n", "utf8");
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(lockFile, old, old);
    fs.utimesSync(reapFile, old, old);

    const release = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    release();
    assert.equal(fs.existsSync(lockFile), false);
    assert.equal(fs.existsSync(reapFile), false);
  } finally {
    ws.cleanup();
  }
});

test("lock publication rejects zero-byte short writes", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-lock-short-write-");
  try {
    const lockFile = path.join(ws.root, "short.lock");
    t.mock.method(fs, "writeSync", (() => 0) as typeof fs.writeSync);
    assert.throws(() => acquireLock(lockFile), /Short write/);
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    ws.cleanup();
  }
});

test("lock publication retries Windows EPERM after the owner releases", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-lock-eperm-release-");
  try {
    const lockFile = path.join(ws.root, "eperm-release.lock");
    fs.writeFileSync(lockFile, "2147483647\n", "utf8");
    const linkSync = fs.linkSync;
    let failedOnce = false;
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lockFile && !failedOnce) {
        failedOnce = true;
        fs.rmSync(lockFile, { force: true });
        throw Object.assign(new Error("simulated owner release race"), { code: "EPERM" });
      }
      return (linkSync as (...values: unknown[]) => void)(from, to);
    }) as typeof fs.linkSync);
    const release = acquireLock(lockFile, { timeoutMs: 500 });
    release();
    assert.equal(failedOnce, true);
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    ws.cleanup();
  }
});

test("lock release waits for an active reaper guard without racing its identity check", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-lock-release-guard-");
  try {
    const lockFile = path.join(ws.root, "release-guard.lock");
    const release = acquireLock(lockFile);
    const releaseReap = acquireLock(`${lockFile}.reap`);
    const started = Date.now();
    assert.throws(() => release(), /Timed out waiting for lock/);
    assert.ok(Date.now() - started < 5000, "release must remain bounded while a reaper is active");
    assert.equal(fs.existsSync(lockFile), true, "release must not unlink during reaper handoff");
    releaseReap();
    fs.rmSync(lockFile, { force: true });
  } finally {
    ws.cleanup();
  }
});

test("stale reaper guard chains cannot exhaust the stack", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-lock-reap-depth-");
  try {
    const lockFile = path.join(ws.root, "depth.lock");
    fs.writeFileSync(lockFile, "2147483647\n", "utf8");
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(lockFile, old, old);
    let guard = `${lockFile}.reap`;
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(guard, "2147483647\n", "utf8");
      fs.utimesSync(guard, old, old);
      guard += ".reap";
    }
    const started = Date.now();
    assert.throws(() => acquireLock(lockFile, { timeoutMs: 50, staleMs: 1 }), /Timed out/);
    assert.ok(Date.now() - started < 2000);
  } finally {
    ws.cleanup();
  }
});

test("stale lock reclamation never creates simultaneous owners", async () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-reap-race-");
  const utilUrl = pathToFileURL(path.resolve(fileURLToPath(new URL("../core/util.js", import.meta.url)))).href;
  const script = `
    import fs from "node:fs";
    import { acquireLock } from ${JSON.stringify(utilUrl)};
    while (!fs.existsSync(process.env.FONS_TEST_BARRIER)) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
    const release = acquireLock(process.env.FONS_TEST_LOCK, { timeoutMs: 5000, staleMs: 1 });
    fs.appendFileSync(process.env.FONS_TEST_LOG, "start\\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
    fs.appendFileSync(process.env.FONS_TEST_LOG, "end\\n");
    release();
  `;
  try {
    for (let round = 0; round < 5; round++) {
      const lockFile = path.join(ws.root, `race-${round}.lock`);
      const barrier = path.join(ws.root, `race-${round}.barrier`);
      const log = path.join(ws.root, `race-${round}.log`);
      fs.writeFileSync(lockFile, "999999\n", "utf8");
      const children = [0, 1].map(() => spawn(process.execPath, ["--input-type=module", "--eval", script], {
        env: {
          ...process.env,
          FONS_TEST_LOCK: lockFile,
          FONS_TEST_BARRIER: barrier,
          FONS_TEST_LOG: log,
        },
        stdio: ["ignore", "ignore", "pipe"],
      }));
      fs.writeFileSync(barrier, "go\n", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("exit", (code) => {
          if (code === 0) resolve(0);
          else reject(new Error(stderr || `lock contender exited ${code}`));
        });
      })));
      assert.deepEqual(exits, [0, 0]);
      assert.equal(
        fs.readFileSync(log, "utf8").trim().split("\n").join(","),
        "start,end,start,end",
      );
      assert.equal(fs.existsSync(`${lockFile}.reap`), false);
    }
  } finally {
    ws.cleanup();
  }
});

test("ledger recovers closed status when session.end survives a meta crash", () => {
  const ws = makeWorkspace("fons-mnemosyne-ledger-close-crash-");
  try {
    const ledger = startSession(ws.config, { title: "Close crash" });
    const metaFile = path.join(ws.config.paths.sessions, ledger.meta.id, "meta.json");
    const staleMeta = fs.readFileSync(metaFile, "utf8");
    const ended = ledger.close("interrupted", "survived summary", "crash reason");
    assert.ok(ended);
    fs.writeFileSync(metaFile, staleMeta, "utf8");

    const reopened = SessionLedger.openReadOnly(ws.config, ledger.meta.id);
    assert.equal(reopened.meta.status, "interrupted");
    assert.equal(reopened.meta.ended_at, ended.ts_utc);
    assert.equal(reopened.meta.close_reason, "crash reason");
    assert.equal(reopened.meta.summary, "survived summary");
    assert.throws(() => reopened.append("note", { text: "too late" }), /is interrupted/);
    assert.equal(SessionLedger.open(ws.config, ledger.meta.id).verify().ok, true);
  } finally {
    ws.cleanup();
  }
});
