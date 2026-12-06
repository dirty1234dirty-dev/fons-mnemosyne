import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ensureShadowGit,
  listSnapshots,
  restoreAsOf,
  shadowGitDir,
  snapshot,
  undoRange,
} from "../core/code.js";
import { sessionFile } from "../core/config.js";
import { getSession, regenerateSessionMarkdown, startSession } from "../core/sessions.js";
import { acquireLock, sleepSync } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function installMutationRenameFailure(options: {
  blocked: string[];
  marker: string;
  partialFile?: string;
  once?: boolean;
}): () => void {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-code-fault-"));
  const preload = path.join(scratch, "preload.cjs");
  fs.writeFileSync(
    preload,
    `const fs = require("node:fs");
const path = require("node:path");
const original = fs.renameSync;
const blocked = new Set(JSON.parse(process.env.FONS_TEST_BLOCKED));
const marker = process.env.FONS_TEST_MARKER;
const once = process.env.FONS_TEST_ONCE === "1";
const partialFile = process.env.FONS_TEST_PARTIAL_FILE;
fs.renameSync = function(from, to) {
  const name = path.basename(String(to));
  if (blocked.has(name) && (!once || !fs.existsSync(marker))) {
    const state = {};
    if (partialFile) {
      try { state.partial = fs.readFileSync(partialFile, "utf8"); } catch {}
    }
    fs.writeFileSync(marker, JSON.stringify(state));
    throw new Error("injected rename failure: " + name);
  }
  return original.apply(this, arguments);
};
`,
    "utf8",
  );
  const previous = {
    nodeOptions: process.env.NODE_OPTIONS,
    blocked: process.env.FONS_TEST_BLOCKED,
    marker: process.env.FONS_TEST_MARKER,
    partialFile: process.env.FONS_TEST_PARTIAL_FILE,
    once: process.env.FONS_TEST_ONCE,
  };
  process.env.NODE_OPTIONS = `${previous.nodeOptions ?? ""} --require="${preload.replaceAll("\\", "/")}"`.trim();
  process.env.FONS_TEST_BLOCKED = JSON.stringify(options.blocked);
  process.env.FONS_TEST_MARKER = options.marker;
  process.env.FONS_TEST_ONCE = options.once === false ? "0" : "1";
  if (options.partialFile) process.env.FONS_TEST_PARTIAL_FILE = options.partialFile;
  else delete process.env.FONS_TEST_PARTIAL_FILE;
  return () => {
    if (previous.nodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous.nodeOptions;
    if (previous.blocked === undefined) delete process.env.FONS_TEST_BLOCKED;
    else process.env.FONS_TEST_BLOCKED = previous.blocked;
    if (previous.marker === undefined) delete process.env.FONS_TEST_MARKER;
    else process.env.FONS_TEST_MARKER = previous.marker;
    if (previous.partialFile === undefined) delete process.env.FONS_TEST_PARTIAL_FILE;
    else process.env.FONS_TEST_PARTIAL_FILE = previous.partialFile;
    if (previous.once === undefined) delete process.env.FONS_TEST_ONCE;
    else process.env.FONS_TEST_ONCE = previous.once;
    fs.rmSync(scratch, { recursive: true, force: true });
  };
}

function installMutationWriteFailure(marker: string, workspaceRoot: string): () => void {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-code-write-fault-"));
  const preload = path.join(scratch, "preload.cjs");
  fs.writeFileSync(
    preload,
    `const fs = require("node:fs");
const path = require("node:path");
const originalOpen = fs.openSync;
const originalWrite = fs.writeFileSync;
const marker = process.env.FONS_TEST_WRITE_MARKER;
const workspaceRoot = path.resolve(process.env.FONS_TEST_WRITE_ROOT);
let mutationFile = false;
let failed = false;
fs.openSync = function(file) {
  const name = path.basename(String(file));
  mutationFile = path.dirname(path.resolve(String(file))) === workspaceRoot &&
    name.startsWith(".fons-mnemosyne-") && name.endsWith(".tmp");
  return originalOpen.apply(this, arguments);
};
fs.writeFileSync = function(target) {
  if (typeof target === "number" && mutationFile && !failed && !fs.existsSync(marker)) {
    mutationFile = false;
    failed = true;
    originalWrite.call(fs, marker, "{}");
    throw new Error("injected temporary-file write failure");
  }
  return originalWrite.apply(this, arguments);
};
`,
    "utf8",
  );
  const previousNodeOptions = process.env.NODE_OPTIONS;
  const previousMarker = process.env.FONS_TEST_WRITE_MARKER;
  const previousRoot = process.env.FONS_TEST_WRITE_ROOT;
  process.env.NODE_OPTIONS = `${previousNodeOptions ?? ""} --require="${preload.replaceAll("\\", "/")}"`.trim();
  process.env.FONS_TEST_WRITE_MARKER = marker;
  process.env.FONS_TEST_WRITE_ROOT = workspaceRoot;
  return () => {
    if (previousNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousNodeOptions;
    if (previousMarker === undefined) delete process.env.FONS_TEST_WRITE_MARKER;
    else process.env.FONS_TEST_WRITE_MARKER = previousMarker;
    if (previousRoot === undefined) delete process.env.FONS_TEST_WRITE_ROOT;
    else process.env.FONS_TEST_WRITE_ROOT = previousRoot;
    fs.rmSync(scratch, { recursive: true, force: true });
  };
}

test("disabled recording blocks code snapshots before Git or ledger writes", () => {
  const ws = makeWorkspace("fons-mnemosyne-code-disabled-");
  try {
    const headFile = path.join(shadowGitDir(ws.config), "HEAD");
    const headBefore = fs.existsSync(headFile);
    assert.throws(
      () => snapshot({ ...ws.config, disabled: true }, { force: true }),
      /Recording is disabled/,
    );
    assert.equal(fs.existsSync(headFile), headBefore);
    assert.equal(listSnapshots(ws.config).length, 0);
  } finally {
    ws.cleanup();
  }
});

test("shadow Git snapshots support as-of restore and range undo", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-");
  const app = path.join(ws.root, "app.txt");
  try {
    fs.writeFileSync(app, "one\n", "utf8");
    const first = snapshot(ws.config, { message: "first", force: true });
    const firstSnap = first.snapshot;
    assert.ok(firstSnap, first.reason);

    sleepSync(25);
    fs.writeFileSync(app, "two\n", "utf8");
    const second = snapshot(ws.config, { message: "second", force: true });
    const secondSnap = second.snapshot;
    assert.ok(secondSnap, second.reason);
    assert.notEqual(firstSnap.commit, secondSnap.commit);
    assert.deepEqual(firstSnap.files, ["app.txt"]);

    fs.writeFileSync(app, "three\n", "utf8");
    const later = path.join(ws.root, "later.txt");
    fs.writeFileSync(later, "created after target\n", "utf8");
    const asOf = restoreAsOf(ws.config, secondSnap.ts_utc);
    assert.equal(asOf.ok, true, asOf.message);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "two\n");
    assert.equal(fs.existsSync(later), false, "as-of restore must remove later-created files");

    const undo = undoRange(ws.config, firstSnap.ts_utc, secondSnap.ts_utc);
    assert.equal(undo.ok, true, undo.message);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "one\n");

    fs.writeFileSync(app, "four\n", "utf8");
    const backToFirst = restoreAsOf(ws.config, firstSnap.ts_utc);
    assert.equal(backToFirst.ok, true, backToFirst.message);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "one\n");

    const snapshots = listSnapshots(ws.config);
    assert.ok(snapshots.length >= 2);
    assert.ok(snapshots.some((entry) => entry.commit === firstSnap.commit));
    assert.ok(snapshots.some((entry) => entry.commit === secondSnap.commit));
  } finally {
    ws.cleanup();
  }
});

test("restore refuses worktree content that differs from the safety snapshot", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-safety-mismatch-");
  const app = path.join(ws.root, "app.txt");
  const originalRead = fs.readFileSync;
  try {
    fs.writeFileSync(app, "target\n", "utf8");
    const target = snapshot(ws.config, { message: "target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.writeFileSync(app, "current\n", "utf8");

    fs.readFileSync = ((file: fs.PathOrFileDescriptor, options?: unknown) => {
      if (path.resolve(String(file)) === app) {
        const value = "unrecorded-change\n";
        return options === "utf8" ? value : Buffer.from(value);
      }
      return originalRead(file, options as never);
    }) as typeof fs.readFileSync;

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.conflicts ?? "", /differs from the safety snapshot/);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "unrecorded-change\n");
  } finally {
    fs.readFileSync = originalRead;
    ws.cleanup();
  }
});

test("as-of restore refuses to touch files when no safety snapshot is available", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-safety-");
  const app = path.join(ws.root, "app.txt");
  try {
    fs.writeFileSync(app, "target\n", "utf8");
    const target = snapshot(ws.config, { message: "target", force: true });
    assert.ok(target.snapshot);
    fs.writeFileSync(app, "current\n", "utf8");
    ws.config.snapshotEnabled = false;

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.message, /no safety snapshot/i);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "current\n");
  } finally {
    ws.config.snapshotEnabled = true;
    ws.cleanup();
  }
});

test("range undo refuses to touch files when no safety snapshot is available", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-undo-safety-");
  const app = path.join(ws.root, "app.txt");
  try {
    fs.writeFileSync(app, "one\n", "utf8");
    const first = snapshot(ws.config, { message: "first", force: true });
    assert.ok(first.snapshot);
    fs.writeFileSync(app, "two\n", "utf8");
    const second = snapshot(ws.config, { message: "second", force: true });
    assert.ok(second.snapshot);
    fs.writeFileSync(app, "three\n", "utf8");
    ws.config.snapshotEnabled = false;

    const result = undoRange(ws.config, first.snapshot.ts_utc, second.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.message, /no safety snapshot/i);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "three\n");
  } finally {
    ws.config.snapshotEnabled = true;
    ws.cleanup();
  }
});

test("as-of restore rolls back files when preparation fails midway", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-rollback-");
  const app = path.join(ws.root, "app.txt");
  const keep = path.join(ws.root, "keep.txt");
  const marker = path.join(ws.root, "mutation-failure.json");
  let cleanupFault = () => {};
  try {
    fs.writeFileSync(app, "target\n", "utf8");
    const target = snapshot(ws.config, { message: "target", force: true });
    assert.ok(target.snapshot);
    fs.writeFileSync(app, "current\n", "utf8");
    fs.writeFileSync(keep, "must-survive\n", "utf8");

    cleanupFault = installMutationRenameFailure({ blocked: ["app.txt"], marker });
    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(fs.existsSync(marker), true);
    assert.equal(result.ok, false);
    assert.match(result.message, /safety snapshot was restored/);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "current\n");
    assert.equal(fs.readFileSync(keep, "utf8").replace(/\r\n/g, "\n"), "must-survive\n");
  } finally {
    cleanupFault();
    fs.rmSync(marker, { force: true });
    ws.cleanup();
  }
});

test("failed temporary writes preserve the target and clean up scratch files", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-write-failure-");
  const app = path.join(ws.root, "app.txt");
  const marker = path.join(ws.root, "write-failure.json");
  let cleanupFault = () => {};
  try {
    fs.writeFileSync(app, "target\n", "utf8");
    const target = snapshot(ws.config, { message: "target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.writeFileSync(app, "current\n", "utf8");

    cleanupFault = installMutationWriteFailure(marker, ws.root);
    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(fs.existsSync(marker), true);
    assert.equal(result.ok, false);
    assert.match(result.message, /safety snapshot was restored/, result.conflicts);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "current\n");
    assert.deepEqual(
      fs.readdirSync(ws.root).filter((name) => name.startsWith(".fons-mnemosyne-") && name.endsWith(".tmp")),
      [],
    );
  } finally {
    cleanupFault();
    fs.rmSync(marker, { force: true });
    ws.cleanup();
  }
});

test("shadow snapshots untrack private exports and OpenCode config files", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-private-");
  const git = (args: string[]) =>
    execFileSync("git", ["--git-dir", shadowGitDir(ws.config), "--work-tree", ws.root, ...args], {
      cwd: ws.root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  try {
    fs.writeFileSync(path.join(ws.root, "app.txt"), "tracked\n", "utf8");
    fs.writeFileSync(path.join(ws.root, "READMe"), "private export\n", "utf8");
    fs.writeFileSync(path.join(ws.root, "opencode.json"), '{"apiKey":"private"}\n', "utf8");
    fs.writeFileSync(path.join(ws.root, ".env"), "TOKEN=private\n", "utf8");
    fs.writeFileSync(path.join(ws.root, ".envrc"), "private rc\n", "utf8");
    fs.writeFileSync(path.join(ws.root, ".env-prod"), "PROD=private\n", "utf8");
    ensureShadowGit(ws.config);
    git(["add", "-f", "--", "READMe", "opencode.json", ".env", ".envrc", ".env-prod", "app.txt"]);
    git(["commit", "-m", "seed private files"]);

    const result = snapshot(ws.config, { message: "exclude private files", force: true });
    assert.ok(result.snapshot, result.reason);
    const files = git(["ls-tree", "-r", "--name-only", "HEAD"]).split(/\r?\n/);
    assert.deepEqual(files, ["app.txt"]);
    assert.equal(fs.readFileSync(path.join(ws.root, "READMe"), "utf8"), "private export\n");
    assert.equal(
      fs.readFileSync(path.join(ws.root, "opencode.json"), "utf8"),
      '{"apiKey":"private"}\n',
    );
    assert.equal(fs.readFileSync(path.join(ws.root, ".envrc"), "utf8"), "private rc\n");
    assert.equal(fs.readFileSync(path.join(ws.root, ".env-prod"), "utf8"), "PROD=private\n");
  } finally {
    ws.cleanup();
  }
});

test("CLI code snapshot refreshes the explicitly targeted session", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-explicit-session-");
  try {
    const target = startSession(ws.config, { title: "Snapshot target" });
    startSession(ws.config, { title: "Current session" });
    fs.writeFileSync(path.join(ws.root, "explicit.txt"), "target snapshot\n", "utf8");
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../cli.js", import.meta.url)),
        "code",
        "snapshot",
        "--session",
        target.meta.id,
        "--message",
        "explicit target",
        "--json",
      ],
      {
        cwd: ws.root,
        encoding: "utf8",
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
          FONS_MNEMOSYNE_SNAPSHOT: "1",
        },
        windowsHide: true,
      },
    );
    const pages = fs
      .readFileSync(sessionFile(ws.config, target.meta.id, "pages.jsonl"), "utf8");
    assert.match(pages, /CODE_SNAPSHOT/);
    assert.match(pages, /explicit\.txt/);
    assert.match(
      fs.readFileSync(sessionFile(ws.config, target.meta.id, "session.md"), "utf8"),
      /explicit\.txt/,
    );
  } finally {
    ws.cleanup();
  }
});

test("CLI checkpoint rebuilds pages and Markdown when snapshotting fails", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-checkpoint-failure-");
  const snapshotLock = path.join(ws.config.paths.snapshots, ".lock");
  let releaseLock: (() => void) | undefined;
  try {
    const ledger = startSession(ws.config, { title: "Checkpoint failure" });
    releaseLock = acquireLock(snapshotLock);
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            fileURLToPath(new URL("../cli.js", import.meta.url)),
            "session",
            "checkpoint",
            "--session",
            ledger.meta.id,
            "--note",
            "CLI checkpoint despite snapshot lock",
            "--json",
          ],
          {
            cwd: ws.root,
            encoding: "utf8",
            env: {
              ...process.env,
              FONS_MNEMOSYNE_WORKSPACE: ws.root,
              FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
              FONS_MNEMOSYNE_SNAPSHOT: "1",
              FONS_MNEMOSYNE_MIN_SNAPSHOT_INTERVAL_MS: "0",
            },
            windowsHide: true,
          },
        ),
      /Another snapshot is in progress/,
    );
    releaseLock?.();
    releaseLock = undefined;
    assert.match(
      fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "pages.jsonl"), "utf8"),
      /CLI checkpoint despite snapshot lock/,
    );
    assert.match(
      fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "session.md"), "utf8"),
      /CLI checkpoint despite snapshot lock/,
    );
  } finally {
    releaseLock?.();
    ws.cleanup();
  }
});

test("code snapshots are linked to the session ledger and final Markdown", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-ledger-");
  try {
    const ledger = startSession(ws.config, { title: "Code ledger" });
    fs.writeFileSync(path.join(ws.root, "app.txt"), "linked\n", "utf8");
    const result = snapshot(ws.config, {
      sessionId: ledger.meta.id,
      message: "linked snapshot",
      force: true,
    });
    assert.ok(result.snapshot, result.reason);

    const opened = getSession(ws.config, ledger.meta.id);
    const event = opened.events.find((entry) => entry.type === "code.snapshot");
    assert.ok(event, "snapshot should append a code.snapshot event");
    assert.equal(opened.meta.git_head, result.snapshot.commit);
    const payload = event.payload as Record<string, unknown>;
    assert.equal(payload.commit, result.snapshot.commit);
    assert.deepEqual(payload.files, ["app.txt"]);

    const markdownFile = regenerateSessionMarkdown(ws.config, ledger.meta.id);
    const markdown = fs.readFileSync(markdownFile, "utf8");
    assert.match(markdown, /code snapshot/i);
    assert.match(markdown, /app\.txt/);
  } finally {
    ws.cleanup();
  }
});

test("as-of restore rejects impossible dates and accepts local date-only cutoffs", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-date-only-");
  try {
    fs.writeFileSync(path.join(ws.root, "app.txt"), "still-here\n", "utf8");
    const created = snapshot(ws.config, { message: "date-only", force: true });
    assert.ok(created.snapshot);
    assert.throws(
      () => restoreAsOf(ws.config, "2026-02-30"),
      /Invalid timestamp/,
    );
    const now = new Date();
    const localDate = [
      String(now.getFullYear()).padStart(4, "0"),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-");
    const result = restoreAsOf(ws.config, localDate);
    assert.equal(result.ok, true, result.message);
  } finally {
    ws.cleanup();
  }
});

test("as-of restore preserves filenames with leading spaces", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-space-name-");
  const weird = path.join(ws.root, " leading.txt");
  const plain = path.join(ws.root, "leading.txt");
  try {
    fs.writeFileSync(weird, "weird-target\n", "utf8");
    fs.writeFileSync(plain, "plain-target\n", "utf8");
    const target = snapshot(ws.config, { message: "space target", force: true });
    assert.ok(target.snapshot, target.reason);
    assert.ok(target.snapshot.files.includes(" leading.txt"));
    fs.rmSync(weird);
    fs.writeFileSync(plain, "plain-current\n", "utf8");

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, true, result.message);
    assert.equal(fs.readFileSync(weird, "utf8").replace(/\r\n/g, "\n"), "weird-target\n");
    assert.equal(fs.readFileSync(plain, "utf8").replace(/\r\n/g, "\n"), "plain-target\n");
  } finally {
    ws.cleanup();
  }
});

test("as-of restore accepts valid filenames beginning with two dots", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-dotdot-name-");
  const file = path.join(ws.root, "..notes");
  try {
    fs.writeFileSync(file, "dotdot-target\n", "utf8");
    const target = snapshot(ws.config, { message: "dotdot target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.writeFileSync(file, "dotdot-current\n", "utf8");

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, true, result.message);
    assert.equal(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"), "dotdot-target\n");
  } finally {
    ws.cleanup();
  }
});

test("as-of restore refuses to recursively delete a directory occupying a tracked file path", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-dir-collision-");
  const tracked = path.join(ws.root, "collision.txt");
  try {
    fs.writeFileSync(tracked, "target\n", "utf8");
    const target = snapshot(ws.config, { message: "collision target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.rmSync(tracked);
    fs.mkdirSync(tracked);
    fs.writeFileSync(path.join(tracked, "keep.txt"), "must-survive\n", "utf8");
    snapshot(ws.config, { message: "collision current", force: true });

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.conflicts ?? "", /directory currently occupies/);
    assert.equal(
      fs.readFileSync(path.join(tracked, "keep.txt"), "utf8").replace(/\r\n/g, "\n"),
      "must-survive\n",
    );
  } finally {
    ws.cleanup();
  }
});

test("as-of restore removes later-created files after a rename", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-rename-");
  const oldFile = path.join(ws.root, "old.txt");
  const newFile = path.join(ws.root, "new.txt");
  try {
    fs.writeFileSync(oldFile, "old\n", "utf8");
    const first = snapshot(ws.config, { message: "rename first", force: true });
    assert.ok(first.snapshot);
    sleepSync(25);
    fs.renameSync(oldFile, newFile);
    const second = snapshot(ws.config, { message: "rename second", force: true });
    assert.ok(second.snapshot);

    const result = restoreAsOf(ws.config, first.snapshot.ts_utc);
    assert.equal(result.ok, true, result.message);
    assert.equal(fs.readFileSync(oldFile, "utf8").replace(/\r\n/g, "\n"), "old\n");
    assert.equal(fs.existsSync(newFile), false);
  } finally {
    ws.cleanup();
  }
});

test("as-of restore treats scoped paths literally", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-literal-");
  const one = path.join(ws.root, "one.txt");
  const two = path.join(ws.root, "two.txt");
  const bracket = path.join(ws.root, "a[1].txt");
  try {
    for (const file of [one, two, bracket]) fs.writeFileSync(file, "before\n", "utf8");
    const target = snapshot(ws.config, { message: "literal target", force: true });
    const targetSnap = target.snapshot;
    assert.ok(targetSnap);
    for (const file of [one, two, bracket]) fs.writeFileSync(file, "after\n", "utf8");

    const star = restoreAsOf(ws.config, targetSnap.ts_utc, ["*"]);
    assert.equal(star.ok, true, star.message);
    assert.deepEqual(star.files, []);
    assert.throws(
      () => restoreAsOf(ws.config, targetSnap.ts_utc, [""]),
      /empty path/i,
    );
    assert.throws(
      () => undoRange(ws.config, targetSnap.ts_utc, targetSnap.ts_utc, [""]),
      /empty path/i,
    );
    for (const file of [one, two, bracket]) {
      assert.equal(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"), "after\n");
    }

    const scoped = restoreAsOf(ws.config, targetSnap.ts_utc, ["a[1].txt"]);
    assert.equal(scoped.ok, true, scoped.message);
    assert.deepEqual(scoped.files, ["a[1].txt"]);
    assert.equal(fs.readFileSync(bracket, "utf8").replace(/\r\n/g, "\n"), "before\n");
    assert.equal(fs.readFileSync(one, "utf8").replace(/\r\n/g, "\n"), "after\n");
    assert.equal(fs.readFileSync(two, "utf8").replace(/\r\n/g, "\n"), "after\n");
  } finally {
    ws.cleanup();
  }
});

test("range undo refuses a rename that crosses an untracked junction", (t) => {
  if (!hasGit() || process.platform !== "win32") {
    t.skip("git and Windows junctions are required");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-undo-junction-");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-code-undo-outside-"));
  const link = path.join(ws.root, "linked");
  const rootFile = path.join(ws.root, "a.txt");
  const outsideVictim = path.join(outside, "a.txt");
  try {
    fs.writeFileSync(rootFile, "inside-original\n", "utf8");
    const before = snapshot(ws.config, { message: "rename before", force: true });
    assert.ok(before.snapshot);
    sleepSync(25);
    fs.mkdirSync(link);
    fs.renameSync(rootFile, path.join(link, "a.txt"));
    const after = snapshot(ws.config, { message: "rename after", force: true });
    assert.ok(after.snapshot);

    fs.rmSync(link, { recursive: true, force: true });
    fs.writeFileSync(outsideVictim, "outside-victim\n", "utf8");
    execFileSync("cmd", ["/c", "mklink", "/J", link, outside], {
      stdio: "ignore",
      windowsHide: true,
    });

    const result = undoRange(ws.config, before.snapshot.ts_utc, after.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.conflicts ?? result.message, /linked|refused|junction/i);
    assert.equal(
      fs.readFileSync(outsideVictim, "utf8").replace(/\r\n/g, "\n"),
      "outside-victim\n",
    );
  } finally {
    try {
      if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) fs.rmdirSync(link);
    } catch {
      // Best-effort test cleanup.
    }
    try {
      fs.rmSync(outside, { recursive: true, force: true });
    } catch {
      // Best-effort test cleanup.
    }
    ws.cleanup();
  }
});

test("as-of restore refuses to traverse an untracked junction", (t) => {
  if (!hasGit() || process.platform !== "win32") {
    t.skip("git and Windows junctions are required");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-junction-");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-code-outside-"));
  const link = path.join(ws.root, "linked");
  const outsideVictim = path.join(outside, "victim.txt");
  try {
    fs.mkdirSync(link);
    fs.writeFileSync(path.join(link, "victim.txt"), "inside-target\n", "utf8");
    const target = snapshot(ws.config, { message: "junction target", force: true });
    assert.ok(target.snapshot, target.reason);

    fs.rmSync(link, { recursive: true, force: true });
    fs.writeFileSync(outsideVictim, "outside-current\n", "utf8");
    execFileSync("cmd", ["/c", "mklink", "/J", link, outside], {
      stdio: "ignore",
      windowsHide: true,
    });
    const safety = snapshot(ws.config, { message: "junction current", force: true });
    assert.ok(safety.snapshot ?? safety.reason === "no changes");

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.conflicts ?? result.message, /linked|refused|junction/i);
    assert.equal(
      fs.readFileSync(outsideVictim, "utf8").replace(/\r\n/g, "\n"),
      "outside-current\n",
    );
  } finally {
    try {
      if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) fs.rmdirSync(link);
    } catch {
      // Best-effort test cleanup.
    }
    try {
      fs.rmSync(outside, { recursive: true, force: true });
    } catch {
      // Best-effort test cleanup.
    }
    ws.cleanup();
  }
});

test("as-of rollback attempts every rename and still restores safety files", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-multi-rollback-");
  const first = path.join(ws.root, "first-file.txt");
  const second = path.join(ws.root, "second-file.txt");
  const marker = path.join(ws.root, "mutation-failure.json");
  let cleanupFault = () => {};
  try {
    fs.writeFileSync(first, "first-target\n", "utf8");
    fs.writeFileSync(second, "second-target\n", "utf8");
    const target = snapshot(ws.config, { message: "multi target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.writeFileSync(first, "first-current\n", "utf8");
    fs.writeFileSync(second, "second-current\n", "utf8");

    cleanupFault = installMutationRenameFailure({
      blocked: ["first-file.txt", "second-file.txt"],
      marker,
      once: false,
    });

    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    assert.equal(result.ok, false);
    assert.match(result.conflicts ?? "", /first-file\.txt/);
    assert.match(result.conflicts ?? "", /second-file\.txt/);
    assert.equal(fs.readFileSync(first, "utf8").replace(/\r\n/g, "\n"), "first-current\n");
    assert.equal(fs.readFileSync(second, "utf8").replace(/\r\n/g, "\n"), "second-current\n");
  } finally {
    cleanupFault();
    fs.rmSync(marker, { force: true });
    ws.cleanup();
  }
});

test("as-of restore rolls back a partially mutated worktree", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-partial-rollback-");
  const first = path.join(ws.root, "z-success.txt");
  const second = path.join(ws.root, "a-fail.txt");
  const marker = path.join(ws.root, "mutation-failure.json");
  let cleanupFault = () => {};
  try {
    fs.writeFileSync(first, "first-target\n", "utf8");
    fs.writeFileSync(second, "second-target\n", "utf8");
    const target = snapshot(ws.config, { message: "partial target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.writeFileSync(first, "first-current\n", "utf8");
    fs.writeFileSync(second, "second-current\n", "utf8");

    cleanupFault = installMutationRenameFailure({
      blocked: ["a-fail.txt"],
      marker,
      partialFile: "z-success.txt",
    });
    const result = restoreAsOf(ws.config, target.snapshot.ts_utc);
    const failure = JSON.parse(fs.readFileSync(marker, "utf8")) as { partial?: string };
    assert.equal(failure.partial, "first-target\n");
    assert.equal(result.ok, false);
    assert.match(result.message, /safety snapshot was restored/);
    assert.equal(fs.readFileSync(first, "utf8").replace(/\r\n/g, "\n"), "first-current\n");
    assert.equal(fs.readFileSync(second, "utf8").replace(/\r\n/g, "\n"), "second-current\n");
  } finally {
    cleanupFault();
    fs.rmSync(marker, { force: true });
    ws.cleanup();
  }
});

test("restore and undo never mutate the real repository index", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-real-index-");
  const app = path.join(ws.root, "app.txt");
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: ws.root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    }).trim();
  try {
    git(["init"]);
    git(["config", "user.name", "Code Restore Test"]);
    git(["config", "user.email", "code-restore@example.invalid"]);
    fs.writeFileSync(app, "one\n", "utf8");
    git(["add", "--", "app.txt"]);
    git(["commit", "-m", "real base"]);
    const first = snapshot(ws.config, { message: "first", force: true });
    assert.ok(first.snapshot, first.reason);

    sleepSync(25);
    fs.writeFileSync(app, "two\n", "utf8");
    const second = snapshot(ws.config, { message: "second", force: true });
    assert.ok(second.snapshot, second.reason);

    fs.writeFileSync(app, "three\n", "utf8");
    const indexFile = path.join(ws.root, ".git", "index");
    const indexBefore = crypto.createHash("sha256").update(fs.readFileSync(indexFile)).digest("hex");
    const headBefore = git(["rev-parse", "HEAD"]);

    const restored = restoreAsOf(ws.config, second.snapshot.ts_utc);
    assert.equal(restored.ok, true, restored.message);
    const indexAfterRestore = crypto.createHash("sha256").update(fs.readFileSync(indexFile)).digest("hex");
    assert.equal(indexAfterRestore, indexBefore);

    const undone = undoRange(ws.config, first.snapshot.ts_utc, second.snapshot.ts_utc);
    assert.equal(undone.ok, true, undone.message);
    const indexAfterUndo = crypto.createHash("sha256").update(fs.readFileSync(indexFile)).digest("hex");
    assert.equal(indexAfterUndo, indexBefore);
    assert.equal(git(["rev-parse", "HEAD"]), headBefore);
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "one\n");
  } finally {
    ws.cleanup();
  }
});

test("range undo preserves binary file bytes", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-binary-undo-");
  const app = path.join(ws.root, "binary.bin");
  const before = Buffer.from([0, 255, 1, 128, 10, 13]);
  const after = Buffer.from([9, 0, 254, 127, 2, 3]);
  try {
    fs.writeFileSync(app, before);
    const first = snapshot(ws.config, { message: "binary first", force: true });
    assert.ok(first.snapshot, first.reason);
    sleepSync(25);
    fs.writeFileSync(app, after);
    const second = snapshot(ws.config, { message: "binary second", force: true });
    assert.ok(second.snapshot, second.reason);

    const result = undoRange(ws.config, first.snapshot.ts_utc, second.snapshot.ts_utc);
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(fs.readFileSync(app), before);
  } finally {
    ws.cleanup();
  }
});

test("undoRange rejects impossible dates before mutating the worktree", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-undo-date-");
  const app = path.join(ws.root, "app.txt");
  try {
    fs.writeFileSync(app, "one\n", "utf8");
    const first = snapshot(ws.config, { message: "undo date first", force: true });
    assert.ok(first.snapshot);
    fs.writeFileSync(app, "two\n", "utf8");
    const second = snapshot(ws.config, { message: "undo date second", force: true });
    assert.ok(second.snapshot);
    const secondSnap = second.snapshot;
    assert.throws(
      () => undoRange(ws.config, "2026-02-30", secondSnap.ts_utc),
      /Invalid range/,
    );
    assert.equal(fs.readFileSync(app, "utf8").replace(/\r\n/g, "\n"), "two\n");
  } finally {
    ws.cleanup();
  }
});

test("restore ties safety and post-restore snapshots to the active session", (t) => {
  if (!hasGit()) {
    t.skip("git is not installed");
    return;
  }
  const ws = makeWorkspace("fons-mnemosyne-code-restore-session-");
  const app = path.join(ws.root, "session-app.txt");
  try {
    fs.writeFileSync(app, "one\n", "utf8");
    const target = snapshot(ws.config, { message: "target", force: true });
    assert.ok(target.snapshot, target.reason);
    fs.writeFileSync(app, "two\n", "utf8");
    const ledger = startSession(ws.config, { title: "Restore provenance" });
    const result = restoreAsOf(ws.config, target.snapshot.ts_utc, [], {
      sessionId: ledger.meta.id,
    });
    assert.equal(result.ok, true, result.message);

    const session = getSession(ws.config, ledger.meta.id);
    const linked = session.events.filter((event) => event.type === "code.snapshot");
    assert.ok(linked.length >= 1);
    const committed = listSnapshots(ws.config).filter((entry) => entry.session_id === ledger.meta.id);
    assert.ok(committed.length >= 1);
    const snapshotIds = new Set(linked.map((event) => (event.payload as Record<string, unknown>).snapshot_id));
    assert.ok(committed.some((entry) => snapshotIds.has(entry.id)));
  } finally {
    ws.cleanup();
  }
});
