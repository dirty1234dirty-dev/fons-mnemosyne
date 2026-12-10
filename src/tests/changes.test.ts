import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  fileChangeHistory,
  getFileChange,
  listFileChanges,
  renderChange,
} from "../core/changes.js";
import { startSession } from "../core/sessions.js";
import { sha256 } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

function write(root: string, file: string, content: string): void {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
}

test("lists recorded file changes across sessions and filters by session, path, message, and query", () => {
  const ws = makeWorkspace("fons-mnemosyne-changes-");
  try {
    write(ws.root, "src/a.ts", "one\ntwo\n");
    const first = startSession(ws.config, { title: "first conversation" });
    first.append("tool.call", { tool: "edit", call_id: "call-1", message_id: "msg-1" });
    const a = first.append("file.edit", {
      path: "src/a.ts",
      change: "modified",
      tool: "edit",
      call_id: "call-1",
      before_content: "one\n",
      after_content: "one\ntwo\n",
      before_hash: sha256("one\n"),
      after_hash: sha256("one\ntwo\n"),
      diff: "@@ -1,1 +1,2 @@\n one\n+two\n",
      additions: 1,
      deletions: 0,
    });

    const second = startSession(ws.config, { title: "second conversation" });
    const b = second.append("file.edit", {
      path: "src/b.ts",
      change: "added",
      tool: "write",
      before_content: "",
      after_content: "export const b = 1;\n",
      after_hash: sha256("export const b = 1;\n"),
      diff: "@@ -0,0 +1,1 @@\n+export const b = 1;\n",
      additions: 1,
      deletions: 0,
    });
    assert.ok(a && b);

    const all = listFileChanges(ws.config);
    assert.equal(all.total, 2);
    assert.equal(all.changes.length, 2);
    assert.deepEqual(all.sessions.sort(), [first.meta.id, second.meta.id].sort());

    const onlyFirst = listFileChanges(ws.config, { sessionId: first.meta.id });
    assert.equal(onlyFirst.total, 1);
    assert.equal(onlyFirst.changes[0].event_id, a.event_id);
    assert.equal(onlyFirst.changes[0].message_id, "msg-1");
    assert.equal(onlyFirst.changes[0].session_title, "first conversation");
    assert.equal(onlyFirst.changes[0].current_state, "matches_after");

    const byPath = listFileChanges(ws.config, { path: "./src/a.ts" });
    assert.equal(byPath.total, 1);
    assert.equal(byPath.changes[0].event_id, a.event_id);

    const byQuery = listFileChanges(ws.config, { query: "two" });
    assert.equal(byQuery.total, 1);
    assert.equal(byQuery.changes[0].event_id, a.event_id);
    assert.deepEqual(byQuery.changes[0].hunks, [
      { before_start: 1, before_lines: 1, after_start: 1, after_lines: 2 },
    ]);

    const missing = listFileChanges(ws.config, { sessionId: "ses_does_not_exist" });
    assert.equal(missing.total, 0);
  } finally {
    ws.cleanup();
  }
});

test("marks older changes superseded and reports current-file drift", () => {
  const ws = makeWorkspace("fons-mnemosyne-changes-drift-");
  try {
    write(ws.root, "src/f.ts", "v2\n");
    const session = startSession(ws.config, { title: "edit twice" });
    const first = session.append("file.edit", {
      path: "src/f.ts",
      change: "modified",
      before_content: "v1\n",
      after_content: "v2\n",
      after_hash: sha256("v2\n"),
      diff: "@@ -1,1 +1,1 @@\n-v1\n+v2\n",
    });
    const second = session.append("file.edit", {
      path: "src/f.ts",
      change: "modified",
      before_content: "v2\n",
      after_content: "v3\n",
      after_hash: sha256("v3\n"),
      diff: "@@ -1,1 +1,1 @@\n-v2\n+v3\n",
    });
    assert.ok(first && second);
    write(ws.root, "src/f.ts", "v3\n");

    const beforeDrift = listFileChanges(ws.config, { path: "src/f.ts" });
    const older = beforeDrift.changes.find((change) => change.event_id === first.event_id);
    const latest = beforeDrift.changes.find((change) => change.event_id === second.event_id);
    assert.ok(older && latest);
    assert.equal(older.superseded, true);
    assert.equal(older.superseded_by, second.event_id);
    assert.equal(latest.superseded, false);
    assert.equal(latest.current_state, "matches_after");

    write(ws.root, "src/f.ts", "manually changed\n");
    const afterDrift = listFileChanges(ws.config, { path: "src/f.ts" });
    const drifted = afterDrift.changes.find((change) => change.event_id === second.event_id);
    assert.equal(drifted?.current_state, "differs");
  } finally {
    ws.cleanup();
  }
});

test("change_show returns exact before/after and file history is chronological", () => {
  const ws = makeWorkspace("fons-mnemosyne-changes-show-");
  try {
    write(ws.root, "lib/one.ts", "alpha\nbeta\n");
    const session = startSession(ws.config, { title: "history" });
    const first = session.append("file.edit", {
      path: "lib/one.ts",
      change: "modified",
      before_content: "alpha\n",
      after_content: "alpha\nbeta\n",
      diff: "@@ -1,1 +1,2 @@\n alpha\n+beta\n",
    });
    const second = session.append("file.edit", {
      path: "lib/one.ts",
      change: "modified",
      before_content: "alpha\nbeta\n",
      after_content: "alpha\ngamma\n",
      diff: "@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma\n",
    });
    assert.ok(first && second);

    const shown = getFileChange(ws.config, first.event_id);
    assert.ok(shown);
    assert.equal(shown.before_content, "alpha\n");
    assert.equal(shown.after_content, "alpha\nbeta\n");
    assert.equal(shown.has_before, true);
    assert.equal(shown.has_after, true);
    assert.equal(shown.superseded, true);

    const unknown = getFileChange(ws.config, "evt_missing");
    assert.equal(unknown, null);

    const history = fileChangeHistory(ws.config, "lib/one.ts");
    assert.equal(history.total, 2);
    assert.equal(history.changes[0].event_id, first.event_id);
    assert.equal(history.changes[1].event_id, second.event_id);

    const rendered = renderChange(shown, { includeContent: true });
    assert.match(rendered, /lib\/one\.ts/);
    assert.match(rendered, /@@ -1,1 \+1,2 @@/);
    assert.match(rendered, /\+beta/);
    assert.match(rendered, new RegExp(first.event_id));
  } finally {
    ws.cleanup();
  }
});

test("watcher deletions are retrievable and verify against a missing file", () => {
  const ws = makeWorkspace("fons-mnemosyne-changes-delete-");
  try {
    const session = startSession(ws.config, { title: "watcher" });
    const event = session.append("file.changed", {
      path: "tmp/gone.txt",
      source: "file.watcher",
      change: "deleted",
      before_content: "bye\n",
      before_hash: sha256("bye\n"),
      content: null,
      diff: "@@ -1,1 +0,0 @@\n-bye\n",
    });
    assert.ok(event);
    const change = getFileChange(ws.config, event.event_id);
    assert.ok(change);
    assert.equal(change.change, "deleted");
    assert.equal(change.source, "watcher");
    assert.equal(change.has_after, false);
    assert.equal(change.current_state, "matches_after");
  } finally {
    ws.cleanup();
  }
});
