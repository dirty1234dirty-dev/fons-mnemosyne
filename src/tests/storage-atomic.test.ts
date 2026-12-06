import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SessionLedger } from "../core/ledger.js";
import type { FonsConfig, SessionMeta } from "../core/types.js";
import {
  acquireLock,
  appendJsonl,
  atomicWriteJson,
  nowIso,
  readJsonl,
} from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

const UTIL_URL = pathToFileURL(
  path.resolve(fileURLToPath(new URL("../core/util.js", import.meta.url))),
).href;

function createLedger(config: FonsConfig): SessionLedger {
  const startedAt = nowIso();
  const meta: SessionMeta = {
    schema: 1,
    id: "ses_storage_atomic",
    workspace_id: config.workspaceId,
    workspace_root: config.workspaceRoot,
    title: "儲存原子測試",
    started_at: startedAt,
    last_event_at: startedAt,
    status: "open",
    event_count: 0,
    last_seq: 0,
    last_hash: "",
    checkpoints: 0,
  };
  const ledger = SessionLedger.create(config, meta);
  ledger.append(
    "session.start",
    { title: meta.title, workspace: config.workspaceRoot },
    { internal: true },
  );
  return ledger;
}

function makeStale(file: string): void {
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(file, old, old);
}

function asBytes(data: Uint8Array | string): Buffer {
  return typeof data === "string"
    ? Buffer.from(data, "utf8")
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

type ReaperGuardChild = ChildProcess & {
  stdout: NonNullable<ChildProcess["stdout"]>;
  stderr: NonNullable<ChildProcess["stderr"]>;
};

function spawnReaperGuard(reapFile: string, holdMs: number, releaseGuard: boolean): ReaperGuardChild {
  const script = `
    import { acquireLock } from ${JSON.stringify(UTIL_URL)};
    const release = acquireLock(process.env.FONS_TEST_REAP, { timeoutMs: 5000 });
    process.stdout.write("ready\\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${holdMs});
    if (${releaseGuard ? "true" : "false"}) release();
  `;
  return spawn(process.execPath, ["--input-type=module", "--eval", script], {
    env: { ...process.env, FONS_TEST_REAP: reapFile },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  }) as ReaperGuardChild;
}

test("lock release waits for an active reaper before identity-unlinking", async () => {
  const ws = makeWorkspace("fons-mnemosyne-storage-release-wait-");
  const lockFile = path.join(ws.root, "release-wait.lock");
  const release = acquireLock(lockFile);
  const child = spawnReaperGuard(`${lockFile}.reap`, 150, true);
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const ready = once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const exited = once(child, "exit");
  try {
    const [readyChunk] = await ready;
    assert.match(String(readyChunk), /ready/);
    release();
    assert.equal(fs.existsSync(lockFile), false, "owner lock must not leak after the reaper exits");
    assert.equal(fs.existsSync(`${lockFile}.reap`), false);
    const [code] = await exited;
    assert.equal(code, 0, stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => undefined);
    ws.cleanup();
  }
});

test("lock release reclaims an exited reaper guard within a bounded wait", async () => {
  const ws = makeWorkspace("fons-mnemosyne-storage-release-exited-");
  const lockFile = path.join(ws.root, "release-exited.lock");
  const release = acquireLock(lockFile);
  const child = spawnReaperGuard(`${lockFile}.reap`, 0, false);
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const ready = once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const exited = once(child, "exit");
  try {
    const [readyChunk] = await ready;
    assert.match(String(readyChunk), /ready/);
    const [childCode] = await exited;
    assert.equal(childCode, 0, stderr);
    const started = Date.now();
    release();
    const elapsed = Date.now() - started;
    assert.equal(fs.existsSync(lockFile), false);
    assert.equal(fs.existsSync(`${lockFile}.reap`), false);
    assert.ok(elapsed < 5000, `release remained bounded (${elapsed}ms)`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => undefined);
    ws.cleanup();
  }
});

test("stale lock reaping leaves malformed, unreadable, and EPERM owners untouched", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-liveness-unknown-");
  try {
    const malformed = path.join(ws.root, "malformed.lock");
    const unreadable = path.join(ws.root, "unreadable.lock");
    const eperm = path.join(ws.root, "eperm.lock");
    fs.writeFileSync(malformed, "not-a-pid\n", "utf8");
    fs.writeFileSync(unreadable, "2147483647\n", "utf8");
    fs.writeFileSync(eperm, "424242\n", "utf8");
    for (const file of [malformed, unreadable, eperm]) makeStale(file);

    const originalRead = fs.readFileSync;
    t.mock.method(fs, "readFileSync", ((...args: unknown[]) => {
      if (String(args[0]) === unreadable) {
        throw Object.assign(new Error("simulated unreadable owner metadata"), { code: "EACCES" });
      }
      return Reflect.apply(originalRead, fs, args);
    }) as typeof fs.readFileSync);
    const originalKill = process.kill;
    t.mock.method(process, "kill", ((pid: number, signal?: string | number) => {
      if (pid === 424242) {
        throw Object.assign(new Error("simulated protected owner"), { code: "EPERM" });
      }
      return Reflect.apply(originalKill, process, [pid, signal]) as boolean;
    }) as typeof process.kill);

    for (const file of [malformed, unreadable, eperm]) {
      assert.throws(
        () => acquireLock(file, { timeoutMs: 20, staleMs: 1 }),
        /Timed out waiting for lock/,
      );
      assert.equal(fs.existsSync(file), true, "unknown or live owners must not be reaped");
    }
  } finally {
    ws.cleanup();
  }
});

test("stale lock reaping removes an explicitly ESRCH-dead owner", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-liveness-esrch-");
  try {
    const lockFile = path.join(ws.root, "dead.lock");
    const deadPid = 2147483647;
    fs.writeFileSync(lockFile, `${deadPid}\n`, "utf8");
    makeStale(lockFile);
    const originalKill = process.kill;
    t.mock.method(process, "kill", ((pid: number, signal?: string | number) => {
      if (pid === deadPid) {
        throw Object.assign(new Error("simulated exited owner"), { code: "ESRCH" });
      }
      return Reflect.apply(originalKill, process, [pid, signal]) as boolean;
    }) as typeof process.kill);

    const release = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    release();
    assert.equal(fs.existsSync(lockFile), false);
  } finally {
    ws.cleanup();
  }
});

test("appendJsonl completes positive short writes and rejects zero writes", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-append-short-");
  try {
    const file = path.join(ws.root, "append.jsonl");
    const originalWrite = fs.writeSync;
    let writes = 0;
    let rejectZero = false;
    t.mock.method(fs, "writeSync", ((
      fd: number,
      data: Uint8Array | string,
      offset?: number,
      length?: number,
      position?: number,
    ) => {
      if (rejectZero) return 0;
      if (++writes <= 3) {
        return Reflect.apply(originalWrite, fs, [fd, data, offset, 1, position]) as number;
      }
      return Reflect.apply(originalWrite, fs, [fd, data, offset, length, position]) as number;
    }) as typeof fs.writeSync);

    const value = { text: "完整中文 😀" };
    appendJsonl(file, value, true);
    assert.deepEqual(readJsonl(file, { strict: true }), [value]);

    rejectZero = true;
    const zeroFile = path.join(ws.root, "zero.jsonl");
    assert.throws(() => appendJsonl(zeroFile, value, true), /Short write/);
    assert.equal(fs.statSync(zeroFile).size, 0);
  } finally {
    ws.cleanup();
  }
});

test("ledger short writes throw before metadata or in-memory state advances", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-ledger-short-");
  try {
    const ledger = createLedger({ ...ws.config, fsync: true });
    const metaBefore = fs.readFileSync(ledger.metaFile, "utf8");
    const eventsBefore = fs.readFileSync(ledger.eventsFile, "utf8");
    const originalWrite = fs.writeSync;
    let eventWrites = 0;
    t.mock.method(fs, "writeSync", ((
      fd: number,
      data: Uint8Array | string,
      offset?: number,
      length?: number,
      position?: number,
    ) => {
      if (asBytes(data).includes(Buffer.from('"event_id"'))) {
        eventWrites++;
        if (eventWrites === 1) {
          return Reflect.apply(originalWrite, fs, [fd, data, offset, 1, position]) as number;
        }
        return 0;
      }
      return Reflect.apply(originalWrite, fs, [fd, data, offset, length, position]) as number;
    }) as typeof fs.writeSync);

    assert.throws(() => ledger.append("note", { text: "短寫不得確認" }), /Short write/);
    assert.equal(eventWrites, 2, "the second write must observe the first write's offset");
    assert.equal(fs.readFileSync(ledger.metaFile, "utf8"), metaBefore);
    assert.equal(fs.readFileSync(ledger.eventsFile, "utf8"), `${eventsBefore}{`);
    assert.equal(ledger.meta.event_count, 1);
    assert.equal(ledger.meta.last_seq, 1);
    assert.equal(ledger.events.length, 1);
    assert.equal(ledger.lastEvent()?.type, "session.start");
  } finally {
    ws.cleanup();
  }
});

test("interior malformed JSON blocks writable refresh and append but read-only verification reports it", () => {
  const ws = makeWorkspace("fons-mnemosyne-storage-interior-json-");
  try {
    const ledger = createLedger(ws.config);
    ledger.append("note", { text: "完整事件" });
    const original = fs.readFileSync(ledger.eventsFile, "utf8");
    const lines = original.trimEnd().split("\n");
    lines[1] = "x".repeat(Buffer.byteLength(lines[1], "utf8"));
    const corrupted = `${lines.join("\n")}\n`;
    fs.writeFileSync(ledger.eventsFile, corrupted, "utf8");
    const changedTime = new Date(Date.now() + 2000);
    fs.utimesSync(ledger.eventsFile, changedTime, changedTime);
    assert.equal(fs.statSync(ledger.eventsFile).size, Buffer.byteLength(original, "utf8"));
    const metaBefore = fs.readFileSync(ledger.metaFile, "utf8");

    assert.throws(() => SessionLedger.open(ws.config, ledger.meta.id), /Invalid JSON/);
    assert.throws(() => ledger.append("note", { text: "禁止追加" }), /Invalid JSON/);
    assert.equal(fs.readFileSync(ledger.eventsFile, "utf8"), corrupted);
    assert.equal(fs.readFileSync(ledger.metaFile, "utf8"), metaBefore);

    const readOnly = SessionLedger.openReadOnly(ws.config, ledger.meta.id);
    const verification = readOnly.verifyReadOnly();
    assert.equal(verification.ok, false);
    assert.ok(verification.issues.some((issue) => issue.includes("invalid JSON at line 2")));
    assert.equal(fs.readFileSync(ledger.eventsFile, "utf8"), corrupted);
    assert.equal(fs.readFileSync(ledger.metaFile, "utf8"), metaBefore);
  } finally {
    ws.cleanup();
  }
});

test("writable refresh still repairs a torn final line before strict JSON parsing", () => {
  const ws = makeWorkspace("fons-mnemosyne-storage-torn-tail-");
  try {
    const ledger = createLedger(ws.config);
    ledger.append("note", { text: "尾行修復" });
    fs.appendFileSync(ledger.eventsFile, '{"torn":"未完成', "utf8");

    const appended = ledger.append("note", { text: "修復後追加" });
    assert.ok(appended);
    assert.equal(ledger.verify().ok, true);
    assert.equal(ledger.events.length, 3);
  } finally {
    ws.cleanup();
  }
});

test("atomicWrite preserves old metadata continuously when publication fails", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-atomic-failure-");
  try {
    const dir = path.join(ws.root, "atomic");
    fs.mkdirSync(dir);
    const file = path.join(dir, "meta.json");
    const old = `${JSON.stringify({ version: 1 }, null, 2)}\n`;
    fs.writeFileSync(file, old, "utf8");
    const originalRename = fs.renameSync;
    let attempts = 0;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === file) {
        attempts++;
        assert.equal(fs.readFileSync(file, "utf8"), old, "old metadata must never be renamed away");
        throw Object.assign(new Error("simulated metadata publication failure"), { code: "EACCES" });
      }
      return Reflect.apply(originalRename, fs, [from, to]) as void;
    }) as typeof fs.renameSync);

    assert.throws(() => atomicWriteJson(file, { version: 2 }), /simulated metadata publication failure/);
    assert.equal(attempts, 2, "publication gets one bounded retry");
    assert.equal(fs.readFileSync(file, "utf8"), old);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["meta.json"]);
  } finally {
    ws.cleanup();
  }
});

test("atomicWrite retries transient publication without moving the old target", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-atomic-retry-");
  try {
    const dir = path.join(ws.root, "atomic");
    fs.mkdirSync(dir);
    const file = path.join(dir, "meta.json");
    const old = `${JSON.stringify({ version: 1 }, null, 2)}\n`;
    fs.writeFileSync(file, old, "utf8");
    const originalRename = fs.renameSync;
    let attempts = 0;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === file) {
        attempts++;
        assert.equal(fs.readFileSync(file, "utf8"), old);
        if (attempts === 1) {
          throw Object.assign(new Error("simulated transient publication failure"), { code: "EPERM" });
        }
      }
      return Reflect.apply(originalRename, fs, [from, to]) as void;
    }) as typeof fs.renameSync);

    atomicWriteJson(file, { version: 2 });
    assert.equal(attempts, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 2 });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["meta.json"]);
  } finally {
    ws.cleanup();
  }
});

test("stale candidate sweeping removes dead candidates but spares live and unknown candidates", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-candidate-sweep-");
  try {
    const dir = path.join(ws.root, "locks");
    fs.mkdirSync(dir);
    const lockFile = path.join(dir, "sweep.lock");
    const deadPid = 2147483647;
    const dead = `${lockFile}.init.${deadPid}.deadbeefdead`;
    const live = `${lockFile}.init.${process.pid}.feedfacecafe`;
    const unknown = `${lockFile}.init.${deadPid}.badbadbadbad`;
    fs.writeFileSync(dead, `${deadPid}\n${Date.now()}\n`, "utf8");
    fs.writeFileSync(live, `${process.pid}\n${Date.now()}\n`, "utf8");
    fs.writeFileSync(unknown, "malformed-owner\n", "utf8");
    for (const candidate of [dead, live, unknown]) makeStale(candidate);

    const originalKill = process.kill;
    t.mock.method(process, "kill", ((pid: number, signal?: string | number) => {
      if (pid === deadPid) {
        throw Object.assign(new Error("simulated exited candidate owner"), { code: "ESRCH" });
      }
      return Reflect.apply(originalKill, process, [pid, signal]) as boolean;
    }) as typeof process.kill);

    const release = acquireLock(lockFile, { timeoutMs: 500, staleMs: 1 });
    try {
      assert.equal(fs.existsSync(dead), false);
      assert.equal(fs.existsSync(live), true);
      assert.equal(fs.existsSync(unknown), true);
    } finally {
      release();
    }
  } finally {
    ws.cleanup();
  }
});

test("lock candidate cleanup retries transient unlink failures", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-candidate-cleanup-");
  try {
    const dir = path.join(ws.root, "locks");
    fs.mkdirSync(dir);
    const lockFile = path.join(dir, "cleanup.lock");
    const originalRm = fs.rmSync;
    let failures = 2;
    t.mock.method(fs, "rmSync", ((file: fs.PathLike, options?: fs.RmOptions) => {
      if (String(file).includes(".init.") && failures > 0) {
        failures--;
        throw Object.assign(new Error("simulated candidate unlink failure"), { code: "EBUSY" });
      }
      return Reflect.apply(originalRm, fs, [file, options]) as void;
    }) as typeof fs.rmSync);

    const release = acquireLock(lockFile);
    release();
    assert.equal(failures, 0);
    assert.equal(fs.existsSync(lockFile), false);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes(".init.")), []);
  } finally {
    ws.cleanup();
  }
});

test("lock candidate content is validated before hard-link publication", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-candidate-content-");
  try {
    const dir = path.join(ws.root, "locks");
    fs.mkdirSync(dir);
    const lockFile = path.join(dir, "content.lock");
    const originalLink = fs.linkSync;
    let publications = 0;
    t.mock.method(fs, "linkSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === lockFile) publications++;
      return Reflect.apply(originalLink, fs, [from, to]) as void;
    }) as typeof fs.linkSync);
    const originalRead = fs.readSync;
    t.mock.method(fs, "readSync", ((...args: unknown[]) => {
      const read = Reflect.apply(originalRead, fs, args) as number;
      const target = args[1] as Uint8Array;
      const offset = args[2] as number;
      target.fill(0, offset, offset + read);
      return read;
    }) as typeof fs.readSync);

    assert.throws(() => acquireLock(lockFile), /Incomplete lock metadata/);
    assert.equal(publications, 0);
    assert.equal(fs.existsSync(lockFile), false);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    ws.cleanup();
  }
});

test("lock candidate inode identity is validated before hard-link publication", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-storage-candidate-inode-");
  try {
    const dir = path.join(ws.root, "locks");
    fs.mkdirSync(dir);
    const lockFile = path.join(dir, "inode.lock");
    const originalStat = fs.statSync;
    let spoofed = false;
    t.mock.method(fs, "statSync", ((...args: unknown[]) => {
      const current = Reflect.apply(originalStat, fs, args) as fs.Stats;
      if (!spoofed && String(args[0]).includes(".init.")) {
        spoofed = true;
        return { ...current, dev: current.dev + 1 } as fs.Stats;
      }
      return current;
    }) as typeof fs.statSync);

    assert.throws(() => acquireLock(lockFile), /identity changed before publication/);
    assert.equal(spoofed, true);
    assert.equal(fs.existsSync(lockFile), false);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    ws.cleanup();
  }
});
