import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildProfile } from "../core/profile.js";
import { ensurePagesForSession } from "../core/pages.js";
import { ingestDocuments } from "../core/documents.js";
import { startSession } from "../core/sessions.js";
import { atomicWrite } from "../core/util.js";
import { makeWorkspace } from "./helpers.js";

test("profile recent_files follows newest pages first and caps at twenty", () => {
  const ws = makeWorkspace("fons-mnemosyne-profile-files-");
  try {
    const older = startSession(ws.config, { title: "Older files" });
    for (let i = 0; i < 15; i++) {
      older.append("file.edit", { path: `old/file-${i}.txt`, diff: `+old ${i}` });
    }
    ensurePagesForSession(ws.config, older.meta, { force: true });

    const newer = startSession(ws.config, { title: "Newer files" });
    for (let i = 0; i < 15; i++) {
      newer.append("file.edit", { path: `new/file-${i}.txt`, diff: `+new ${i}` });
    }
    ensurePagesForSession(ws.config, newer.meta, { force: true });

    const profile = buildProfile(ws.config);
    assert.equal(profile.dynamic.recent_files.length, 20);
    assert.ok(profile.dynamic.recent_files.slice(0, 15).every((file) => file.startsWith("new/")));
    assert.ok(profile.dynamic.recent_files.slice(15).every((file) => file.startsWith("old/")));
  } finally {
    ws.cleanup();
  }
});

test("profile bundle combines core files, decisions, loops, documents, and sources", () => {
  const ws = makeWorkspace("fons-mnemosyne-profile-");
  try {
    atomicWrite(path.join(ws.config.paths.core, "profile.md"), "# User profile\n\n- Name: Ada\n");
    atomicWrite(path.join(ws.config.paths.core, "project.md"), "# Project memory\n\n- Stack: TypeScript\n");
    atomicWrite(path.join(ws.config.paths.core, "active.md"), "# Active work\n\n- Ship the v0.2 platform\n");

    const ledger = startSession(ws.config, { title: "Profile work" });
    ledger.append("user.message", { text: "Decision: use SQLite for the local index." });
    ledger.append("assistant.message", { text: "Next step: add the export command." });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    ingestDocuments(
      ws.config,
      [{ name: "Ops runbook", content: "Restart the daemon nightly.", space: "ops" }],
      { sessionId: ledger.meta.id },
    );

    const profile = buildProfile(ws.config);
    assert.equal(profile.schema, 1);
    assert.equal(profile.static.workspace.name, ws.config.workspaceName);
    assert.match(profile.static.user, /Ada/);
    assert.match(profile.static.project, /TypeScript/);
    assert.match(profile.dynamic.active, /v0\.2/);
    assert.ok(profile.dynamic.decisions.some((item) => /SQLite/.test(item.text)));
    assert.ok(profile.dynamic.open_loops.some((item) => /export command/i.test(item.text)));
    assert.equal(profile.dynamic.documents.count, 1);
    assert.deepEqual(profile.dynamic.documents.spaces, ["ops"]);
    assert.equal(profile.dynamic.sessions.total, 1);
    assert.equal(profile.dynamic.sessions.open, 1);
    assert.ok(profile.sources.core_files.includes("profile.md"));
    assert.ok(profile.sources.page_ids.length > 0);
    assert.equal(profile.sources.document_ids.length, 1);
  } finally {
    ws.cleanup();
  }
});